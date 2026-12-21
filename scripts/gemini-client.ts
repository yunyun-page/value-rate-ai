/**
 * ValueRate AI — Gemini API 클라이언트 (티어별 레이트 리밋 · 폴백 체인 · 재시도 정책)
 *
 * - 미들급 ('mid'): gemini-4-hydrogen → gemini-helium → gemini-3.8-flash → gemini-3.6-flash
 *   각 모델: 5 RPM / 20 RPD / 250k TPM
 *   한도 초과(429/quota) 오류 시 즉시 다음 모델로 폴백
 * - FL급 ('fl'): gemini-3.5-flash-lite
 *   15 RPM / 500 RPD / 250k TPM
 * - 한도 이외 오류(5xx, 네트워크 등): 10초 간격 최대 3회 재시도
 */
import type { z } from 'zod';

export type GeminiTier = 'fl' | 'mid';

export interface GeminiModelSpec {
  id: string;
  rpm: number;
  rpd: number;
  tpm: number;
}

export const DEFAULT_MID_MODELS: readonly GeminiModelSpec[] = [
  { id: 'gemini-4-hydrogen', rpm: 5, rpd: 20, tpm: 250_000 },
  { id: 'gemini-helium', rpm: 5, rpd: 20, tpm: 250_000 },
  { id: 'gemini-3.8-flash', rpm: 5, rpd: 20, tpm: 250_000 },
  { id: 'gemini-3.6-flash', rpm: 5, rpd: 20, tpm: 250_000 },
];

export const DEFAULT_FL_MODELS: readonly GeminiModelSpec[] = [
  { id: 'gemini-3.5-flash-lite', rpm: 15, rpd: 500, tpm: 250_000 },
];

export interface GeminiClientOptions {
  apiKey?: string;
  midModels?: readonly GeminiModelSpec[];
  flModels?: readonly GeminiModelSpec[];
  maxRetries?: number;
  retryDelayMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
  nowFn?: () => number;
  invokeFn?: (model: string, prompt: string) => Promise<string>;
}

export interface GeminiAttemptError {
  model: string;
  attempt: number;
  kind: 'quota' | 'non-retryable' | 'transient';
  error: string;
}

export interface GeminiUsageSummary {
  flCalls: number;
  midCalls: number;
  byModel: Record<string, number>;
  exhaustedModels: string[];
  errors: GeminiAttemptError[];
}

export type GeminiTextResult =
  | { ok: true; text: string; model: string }
  | { ok: false; error: string; exhausted: boolean };

export type GeminiJsonResult<T> =
  | { ok: true; data: T; model: string }
  | { ok: false; error: string; exhausted: boolean };

interface ModelRuntimeState {
  windowEntries: { ts: number; tokens: number }[];
  rpdUsed: number;
  rpdInFlight: number;
  exhausted: boolean;
  degradedUntil: number;
}

function parseModelOverride(
  envVal: string | undefined,
  fallback: readonly GeminiModelSpec[]
): readonly GeminiModelSpec[] {
  const raw = (envVal ?? '').trim();
  if (!raw) return fallback;
  const base = fallback[0] ?? { id: 'gemini-3.5-flash-lite', rpm: 5, rpd: 20, tpm: 250_000 };
  const ids = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (ids.length === 0) return fallback;
  return ids.map((id) => ({
    id,
    rpm: base.rpm,
    rpd: base.rpd,
    tpm: base.tpm,
  }));
}

export function isQuotaOrRateLimitError(err: unknown): boolean {
  if (typeof err === 'object' && err !== null) {
    const status = (err as { status?: unknown }).status;
    if (status === 429) return true;
    const code = String((err as { code?: unknown }).code ?? '');
    if (code.includes('429') || /resource_exhausted/i.test(code)) return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /429|resource_exhausted|quota|rate.?limit|too many requests/i.test(msg);
}

export function isNonRetryableClientError(err: unknown): boolean {
  if (isQuotaOrRateLimitError(err)) return false;
  if (typeof err === 'object' && err !== null) {
    const status = Number((err as { status?: unknown }).status);
    if (status === 400 || status === 401 || status === 403 || status === 404) return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(400|401|403|404)\b|INVALID_ARGUMENT|NOT_FOUND|PERMISSION_DENIED|UNAUTHENTICATED/i.test(msg);
}

function formatGeminiError(err: unknown): string {
  const parts: string[] = [];
  if (typeof err === 'object' && err !== null) {
    const status = (err as { status?: unknown }).status;
    const code = (err as { code?: unknown }).code;
    if (status !== undefined) parts.push(`status=${String(status)}`);
    if (code !== undefined) parts.push(`code=${String(code)}`);
  }
  const base = err instanceof Error ? err.message : String(err);
  if (parts.length > 0 && !base.includes(parts[0])) {
    return `${parts.join(' ')} ${base}`.slice(0, 300);
  }
  return base.slice(0, 300);
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.5);
}

function stripJsonFence(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export class GeminiClient {
  private readonly apiKey: string;
  private readonly midModels: readonly GeminiModelSpec[];
  private readonly flModels: readonly GeminiModelSpec[];
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly nowFn: () => number;
  private readonly customInvokeFn?: (model: string, prompt: string) => Promise<string>;
  private sdkClient: {
    models: { generateContent: (req: unknown) => Promise<{ text?: string }> };
  } | null = null;
  private readonly states = new Map<string, ModelRuntimeState>();
  private readonly modelLocks = new Map<string, Promise<void>>();
  private readonly callsByModel: Record<string, number> = {};
  private readonly errors: GeminiAttemptError[] = [];
  private flCalls = 0;
  private midCalls = 0;

  constructor(options: GeminiClientOptions = {}) {
    this.apiKey = (
      options.apiKey ??
      process.env.GEMINI_API_KEY ??
      process.env.GOOGLE_GENERATIVE_AI_API_KEY ??
      ''
    ).trim();
    this.midModels =
      options.midModels ?? parseModelOverride(process.env.GEMINI_MODELS_MID, DEFAULT_MID_MODELS);
    this.flModels =
      options.flModels ?? parseModelOverride(process.env.GEMINI_MODELS_FL, DEFAULT_FL_MODELS);
    this.maxRetries = options.maxRetries ?? 3;
    this.retryDelayMs = options.retryDelayMs ?? 10_000;
    this.sleepFn = options.sleepFn ?? defaultSleep;
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.customInvokeFn = options.invokeFn;
  }

  private getState(modelId: string): ModelRuntimeState {
    let s = this.states.get(modelId);
    if (!s) {
      s = { windowEntries: [], rpdUsed: 0, rpdInFlight: 0, exhausted: false, degradedUntil: 0 };
      this.states.set(modelId, s);
    }
    return s;
  }

  private async withModelLock<T>(modelId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.modelLocks.get(modelId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => next);
    this.modelLocks.set(modelId, chained);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.modelLocks.get(modelId) === chained) {
        this.modelLocks.delete(modelId);
      }
    }
  }

  private pruneWindow(state: ModelRuntimeState, now: number): number {
    const cutoff = now - 60_000;
    state.windowEntries = state.windowEntries.filter((e) => e.ts > cutoff);
    return state.windowEntries.reduce((sum, e) => sum + e.tokens, 0);
  }

  private getWindowWaitMs(
    spec: GeminiModelSpec,
    state: ModelRuntimeState,
    estTokens: number,
    now: number
  ): number {
    const windowTokens = this.pruneWindow(state, now);
    const rpmOk = state.windowEntries.length < spec.rpm;
    const tpmOk =
      state.windowEntries.length === 0 || windowTokens + estTokens <= spec.tpm;
    if (rpmOk && tpmOk) return 0;
    const oldest = state.windowEntries[0];
    if (!oldest) return 0;
    return Math.max(0, 60_000 - (now - oldest.ts) + 250);
  }

  private pushWindowEntry(
    state: ModelRuntimeState,
    ts: number,
    tokens: number
  ): () => void {
    const entry = { ts, tokens };
    state.windowEntries.push(entry);
    return () => {
      const idx = state.windowEntries.indexOf(entry);
      if (idx !== -1) {
        state.windowEntries.splice(idx, 1);
      }
    };
  }

  private tryReserveWindowSlot(
    spec: GeminiModelSpec,
    state: ModelRuntimeState,
    estTokens: number,
    now: number
  ): { reserved: true; rollback: () => void } | { reserved: false; waitMs: number } {
    const waitMs = this.getWindowWaitMs(spec, state, estTokens, now);
    if (waitMs > 0) {
      return { reserved: false, waitMs };
    }
    return {
      reserved: true,
      rollback: this.pushWindowEntry(state, now, estTokens),
    };
  }

  private async reserveWindowSlotForModel(
    spec: GeminiModelSpec,
    state: ModelRuntimeState,
    estTokens: number
  ): Promise<() => void> {
    for (let guard = 0; guard < 5; guard++) {
      const now = this.nowFn();
      const reservation = this.tryReserveWindowSlot(spec, state, estTokens, now);
      if (reservation.reserved) {
        return reservation.rollback;
      }
      await this.sleepFn(reservation.waitMs);
    }
    const now = this.nowFn();
    const reservation = this.tryReserveWindowSlot(spec, state, estTokens, now);
    if (reservation.reserved) {
      return reservation.rollback;
    }
    return this.pushWindowEntry(state, now, estTokens);
  }

  private trySelectAndReserveReadyModel(
    models: readonly GeminiModelSpec[],
    triedModelIds: ReadonlySet<string>,
    hasHealthyModel: boolean,
    estTokens: number
  ): {
    selection: { spec: GeminiModelSpec; state: ModelRuntimeState; rollback: () => void } | null;
    lastError?: string;
    hasEligible: boolean;
    sawEligible: boolean;
    earliestWaitMs: number;
  } {
    const now = this.nowFn();
    let lastError: string | undefined;
    let earliestWaitMs = Infinity;
    let hasEligible = false;
    let sawEligible = false;

    for (const spec of models) {
      if (triedModelIds.has(spec.id)) continue;
      const state = this.getState(spec.id);
      if (state.exhausted || state.rpdUsed >= spec.rpd) {
        state.exhausted = true;
        lastError = `${spec.id}: RPD/quota exhausted`;
        continue;
      }
      if (state.rpdUsed + state.rpdInFlight >= spec.rpd) {
        lastError = `${spec.id}: RPD limit reached (${spec.rpd})`;
        continue;
      }
      if (hasHealthyModel && state.degradedUntil > now) {
        lastError = `${spec.id}: transient cooldown active`;
        continue;
      }
      hasEligible = true;
      sawEligible = true;

      const reservation = this.tryReserveWindowSlot(spec, state, estTokens, now);
      if (reservation.reserved) {
        return {
          selection: { spec, state, rollback: reservation.rollback },
          hasEligible,
          sawEligible,
          earliestWaitMs,
        };
      }
      earliestWaitMs = Math.min(earliestWaitMs, reservation.waitMs);
    }

    return { selection: null, lastError, hasEligible, sawEligible, earliestWaitMs };
  }

  private async selectAndReserveModel(
    models: readonly GeminiModelSpec[],
    triedModelIds: ReadonlySet<string>,
    hasHealthyModel: boolean,
    estTokens: number
  ): Promise<{
    selection: { spec: GeminiModelSpec; state: ModelRuntimeState; rollback: () => void } | null;
    lastError?: string;
    sawEligible: boolean;
  }> {
    let lastError: string | undefined;
    let sawEligible = false;

    for (let guard = 0; guard < 5; guard++) {
      const attempt = this.trySelectAndReserveReadyModel(
        models,
        triedModelIds,
        hasHealthyModel,
        estTokens
      );
      if (attempt.sawEligible) sawEligible = true;
      if (attempt.lastError) lastError = attempt.lastError;
      if (attempt.selection) {
        return { selection: attempt.selection, lastError, sawEligible };
      }
      if (!attempt.hasEligible) {
        return { selection: null, lastError, sawEligible };
      }
      await this.sleepFn(Number.isFinite(attempt.earliestWaitMs) ? attempt.earliestWaitMs : 0);
    }

    const finalAttempt = this.trySelectAndReserveReadyModel(
      models,
      triedModelIds,
      hasHealthyModel,
      estTokens
    );
    if (finalAttempt.sawEligible) sawEligible = true;
    if (finalAttempt.lastError) lastError = finalAttempt.lastError;
    if (finalAttempt.selection) {
      return { selection: finalAttempt.selection, lastError, sawEligible };
    }
    const now = this.nowFn();
    for (const spec of models) {
      if (triedModelIds.has(spec.id)) continue;
      const state = this.getState(spec.id);
      if (state.exhausted || state.rpdUsed >= spec.rpd) {
        state.exhausted = true;
        continue;
      }
      if (hasHealthyModel && state.degradedUntil > now) continue;
      return {
        selection: {
          spec,
          state,
          rollback: this.pushWindowEntry(state, now, estTokens),
        },
        lastError,
        sawEligible: true,
      };
    }
    return { selection: null, lastError, sawEligible };
  }

  private async invoke(model: string, prompt: string): Promise<string> {
    if (this.customInvokeFn) {
      return this.customInvokeFn(model, prompt);
    }
    if (!this.apiKey) {
      throw new Error('GEMINI_API_KEY is not configured');
    }
    if (!this.sdkClient) {
      const mod = await import('@google/genai');
      const Ctor = (
        mod as {
          GoogleGenAI: new (opts: { apiKey: string }) => {
            models: { generateContent: (req: unknown) => Promise<{ text?: string }> };
          };
        }
      ).GoogleGenAI;
      this.sdkClient = new Ctor({ apiKey: this.apiKey });
    }
    const result = await this.sdkClient.models.generateContent({
      model,
      contents: prompt,
      config: { responseMimeType: 'application/json' },
    });
    return result.text ?? '';
  }

  async generateText(tier: GeminiTier, prompt: string): Promise<GeminiTextResult> {
    const models = tier === 'mid' ? this.midModels : this.flModels;
    const maxChars = Math.floor(240_000 * 3.5);
    const safePrompt = prompt.length > maxChars ? prompt.slice(0, maxChars) : prompt;
    const estTokens = estimateTokens(safePrompt);

    let lastError = 'No Gemini models available for tier';
    let allExhausted = true;
    const nowStart = this.nowFn();
    const hasHealthyModel = models.some((spec) => {
      const s = this.getState(spec.id);
      return !s.exhausted && s.rpdUsed + s.rpdInFlight < spec.rpd && s.degradedUntil <= nowStart;
    });

    const triedModelIds = new Set<string>();

    while (true) {
      const fast = this.trySelectAndReserveReadyModel(
        models,
        triedModelIds,
        hasHealthyModel,
        estTokens
      );
      const picked =
        fast.selection || !fast.hasEligible
          ? { selection: fast.selection, lastError: fast.lastError, sawEligible: fast.sawEligible }
          : await this.selectAndReserveModel(models, triedModelIds, hasHealthyModel, estTokens);
      if (picked.sawEligible) {
        allExhausted = false;
      }
      if (!picked.selection) {
        if (picked.lastError) {
          lastError = picked.lastError;
        }
        break;
      }

      const { spec, state } = picked.selection;
      let rollback = picked.selection.rollback;
      triedModelIds.add(spec.id);

      let hitQuotaOnModel = false;
      let transientExhaustedOnModel = false;
      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        let reservation: { ok: true } | { ok: false; error: string };
        if (attempt === 0) {
          if (state.exhausted || state.rpdUsed >= spec.rpd) {
            rollback();
            state.exhausted = true;
            reservation = { ok: false, error: `${spec.id}: RPD limit reached (${spec.rpd})` };
          } else if (state.rpdUsed + state.rpdInFlight >= spec.rpd) {
            rollback();
            reservation = { ok: false, error: `${spec.id}: RPD limit reached (${spec.rpd})` };
          } else {
            state.rpdInFlight++;
            if (tier === 'mid') this.midCalls++;
            else this.flCalls++;
            this.callsByModel[spec.id] = (this.callsByModel[spec.id] ?? 0) + 1;
            reservation = { ok: true };
          }
        } else {
          reservation = await this.withModelLock(spec.id, async () => {
            if (state.exhausted || state.rpdUsed >= spec.rpd) {
              state.exhausted = true;
              return { ok: false as const, error: `${spec.id}: RPD limit reached (${spec.rpd})` };
            }
            if (state.rpdUsed + state.rpdInFlight >= spec.rpd) {
              return { ok: false as const, error: `${spec.id}: RPD limit reached (${spec.rpd})` };
            }
            rollback = await this.reserveWindowSlotForModel(spec, state, estTokens);
            if (state.exhausted || state.rpdUsed >= spec.rpd) {
              rollback();
              state.exhausted = true;
              return { ok: false as const, error: `${spec.id}: RPD limit reached (${spec.rpd})` };
            }
            if (state.rpdUsed + state.rpdInFlight >= spec.rpd) {
              rollback();
              return { ok: false as const, error: `${spec.id}: RPD limit reached (${spec.rpd})` };
            }
            state.rpdInFlight++;
            if (tier === 'mid') this.midCalls++;
            else this.flCalls++;
            this.callsByModel[spec.id] = (this.callsByModel[spec.id] ?? 0) + 1;
            return { ok: true as const };
          });
        }

        if (!reservation.ok) {
          hitQuotaOnModel = true;
          lastError = reservation.error;
          break;
        }

        try {
          const text = await this.invoke(spec.id, safePrompt);
          state.rpdInFlight = Math.max(0, state.rpdInFlight - 1);
          state.rpdUsed++;
          if (state.rpdUsed >= spec.rpd) {
            state.exhausted = true;
          }
          state.degradedUntil = 0;
          return { ok: true, text, model: spec.id };
        } catch (err) {
          state.rpdInFlight = Math.max(0, state.rpdInFlight - 1);
          const msg = formatGeminiError(err);
          const kind: GeminiAttemptError['kind'] = isQuotaOrRateLimitError(err)
            ? 'quota'
            : isNonRetryableClientError(err)
              ? 'non-retryable'
              : 'transient';
          if (this.errors.length < 30) {
            this.errors.push({ model: spec.id, attempt: attempt + 1, kind, error: msg });
          }
          if (!this.customInvokeFn) {
            console.warn(`[GeminiClient] ${spec.id} attempt ${attempt + 1} (${kind}): ${msg}`);
          }
          lastError = `${spec.id}: ${msg}`;
          if (kind === 'quota') {
            state.rpdUsed++;
            state.exhausted = true;
            hitQuotaOnModel = true;
            break;
          }
          if (kind === 'non-retryable') {
            break;
          }
          if (attempt < this.maxRetries) {
            await this.sleepFn(this.retryDelayMs);
          } else {
            transientExhaustedOnModel = true;
          }
        }
      }

      if (transientExhaustedOnModel) {
        state.degradedUntil = this.nowFn() + 5 * 60_000;
      }
      if (hitQuotaOnModel) {
        continue;
      }
    }

    const exhaustedNow =
      allExhausted || models.every((spec) => this.getState(spec.id).exhausted);
    return { ok: false, error: lastError, exhausted: exhaustedNow };
  }

  async generateJson<T>(
    tier: GeminiTier,
    prompt: string,
    schema: z.ZodType<T>
  ): Promise<GeminiJsonResult<T>> {
    const res = await this.generateText(tier, prompt);
    if (!res.ok) return res;
    try {
      const parsedJson = JSON.parse(stripJsonFence(res.text));
      const validated = schema.safeParse(parsedJson);
      if (!validated.success) {
        return {
          ok: false,
          error: `${res.model}: schema validation failed (${validated.error.issues[0]?.message ?? 'invalid'})`,
          exhausted: false,
        };
      }
      return { ok: true, data: validated.data, model: res.model };
    } catch (err) {
      return {
        ok: false,
        error: `${res.model}: JSON parse failed (${err instanceof Error ? err.message : String(err)})`,
        exhausted: false,
      };
    }
  }

  getUsageSummary(): GeminiUsageSummary {
    const exhaustedModels = [...this.states.entries()]
      .filter(([, state]) => state.exhausted)
      .map(([id]) => id);
    return {
      flCalls: this.flCalls,
      midCalls: this.midCalls,
      byModel: { ...this.callsByModel },
      exhaustedModels,
      errors: [...this.errors],
    };
  }
}
