/**
 * ValueRate AI — Gemini API 클라이언트 (티어별 레이트 리밋 · 폴백 체인 · 재시도 정책)
 *
 * - 미들급 ('mid'): gemini-4-hydrogen → gemini-helium → gemini-3.8-flash → gemini-3.6-flash
 *   각 모델: 5 RPM / 20 RPD / 250k TPM
 *   일일 한도(RPD) 소진 시 즉시 다음 모델로 폴백
 * - FL급 ('fl'): gemini-3.5-flash-lite
 *   10 RPM(보수적) / 500 RPD / 250k TPM / 최소 750ms stagger
 * - 429 처리: quotaMetric/quotaId가 PerDay이면 일일 소진(exhausted)으로 표시하고 다음 모델로 폴백,
 *   그 외 RPM/TPM 일시 제한은 RetryInfo.retryDelay 또는 짧은 백오프 후 같은 모델을 재시도
 * - 한도 이외 오류(5xx, 네트워크 등): 10초 간격 최대 3회 재시도
 * - 전역 동시 호출 상한(DEFAULT_GEMINI_CONCURRENCY)으로 Tier1/Tier2 중첩 시 호출 집중 완화
 */
import type { z } from 'zod';
import {
  DEFAULT_GEMINI_CONCURRENCY,
  createConcurrencyLimiter,
  type ConcurrencyLimiter,
} from './concurrency';

export type GeminiTier = 'fl' | 'mid';

export interface GeminiModelSpec {
  id: string;
  rpm: number;
  rpd: number;
  tpm: number;
  /** 동일 모델의 연속 호출 시작 시각 사이 최소 간격(ms). 버스트 완화용 */
  minIntervalMs?: number;
}

export const DEFAULT_MID_MODELS: readonly GeminiModelSpec[] = [
  { id: 'gemini-4-hydrogen', rpm: 5, rpd: 20, tpm: 250_000 },
  { id: 'gemini-helium', rpm: 5, rpd: 20, tpm: 250_000 },
  { id: 'gemini-3.8-flash', rpm: 5, rpd: 20, tpm: 250_000 },
  { id: 'gemini-3.6-flash', rpm: 5, rpd: 20, tpm: 250_000 },
];

export const DEFAULT_FL_MODELS: readonly GeminiModelSpec[] = [
  // Google 무료 티어 15 RPM을 그대로 쓰지 않고 보수적 10 RPM + 750ms stagger로 버스트를 완화한다.
  { id: 'gemini-3.5-flash-lite', rpm: 10, rpd: 500, tpm: 250_000, minIntervalMs: 750 },
];

export interface GeminiGenerateOptions {
  systemInstruction?: string;
}

export interface GeminiClientOptions {
  apiKey?: string;
  midModels?: readonly GeminiModelSpec[];
  flModels?: readonly GeminiModelSpec[];
  maxRetries?: number;
  retryDelayMs?: number;
  /** 일시적(503/네트워크) 오류 재시도 백오프 지터 비율(0~1, 기본 0.2). 서버 RetryInfo/429 윈도우 대기에는 적용하지 않는다. 0이면 고정 지연. */
  retryJitterRatio?: number;
  /** 지터 난수 생성기(테스트 결정성 주입용, 기본 Math.random) */
  randomFn?: () => number;
  /** 429 RPM/TPM 일시 제한 시 기본 백오프(ms). RetryInfo.retryDelay가 있으면 우선 사용 */
  rateLimitDelayMs?: number;
  /** 전체 Gemini API 동시 호출 상한(큐잉) */
  maxConcurrentCalls?: number;
  sleepFn?: (ms: number) => Promise<void>;
  nowFn?: () => number;
  invokeFn?: (model: string, prompt: string, options?: GeminiGenerateOptions) => Promise<string>;
}

export interface GeminiAttemptError {
  model: string;
  attempt: number;
  kind: 'quota' | 'non-retryable' | 'transient';
  error: string;
  quotaScope?: 'daily' | 'rate-limit';
  quotaMetric?: string;
  quotaId?: string;
  retryDelayMs?: number;
}

export interface GeminiQuotaDetails {
  scope: 'daily' | 'rate-limit';
  quotaMetric?: string;
  quotaId?: string;
  quotaValue?: string;
  retryDelayRaw?: string;
  retryDelayMs?: number;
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
  lastDispatchAt?: number;
}

interface ModelSelection {
  spec: GeminiModelSpec;
  state: ModelRuntimeState;
  rollback: () => void;
  waitMs: number;
}

const DEFAULT_RATE_LIMIT_BACKOFF_MS = 1_500;
const MAX_RETRY_DELAY_MS = 60_000;
const MAX_ERROR_MESSAGE_CHARS = 1_500;
const MAX_PROMPT_TOKENS = 240_000;
const CHARS_PER_ESTIMATED_TOKEN = 3;

function parseModelOverride(
  envVal: string | undefined,
  fallback: readonly GeminiModelSpec[]
): readonly GeminiModelSpec[] {
  const raw = (envVal ?? '').trim();
  if (!raw) return fallback;
  const base = fallback[0] ?? {
    id: 'gemini-3.5-flash-lite',
    rpm: 10,
    rpd: 500,
    tpm: 250_000,
    minIntervalMs: 750,
  };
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
    ...(base.minIntervalMs !== undefined ? { minIntervalMs: base.minIntervalMs } : {}),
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

function parseDurationMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0, Math.round(value));
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const simple = /^(\d+(?:\.\d+)?)\s*(ms|s)?$/i.exec(trimmed);
    if (simple) {
      const amount = Number(simple[1]);
      const unit = (simple[2] ?? 's').toLowerCase();
      return Math.max(0, Math.round(unit === 'ms' ? amount : amount * 1000));
    }
    const minSec = /^(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/i.exec(trimmed);
    if (minSec && (minSec[1] || minSec[2])) {
      const minutes = minSec[1] ? Number(minSec[1]) : 0;
      const seconds = minSec[2] ? Number(minSec[2]) : 0;
      return Math.max(0, Math.round((minutes * 60 + seconds) * 1000));
    }
  }
  if (value && typeof value === 'object') {
    const obj = value as { seconds?: unknown; nanos?: unknown };
    if (typeof obj.seconds === 'number' || typeof obj.nanos === 'number') {
      const seconds = typeof obj.seconds === 'number' ? obj.seconds : 0;
      const nanos = typeof obj.nanos === 'number' ? obj.nanos : 0;
      return Math.max(0, Math.round(seconds * 1000 + nanos / 1_000_000));
    }
  }
  return undefined;
}

interface ExtractedQuotaFields {
  quotaMetric?: string;
  quotaId?: string;
  quotaValue?: string;
  retryDelayRaw?: string;
  retryDelayMs?: number;
}

function extractQuotaFields(value: unknown): ExtractedQuotaFields {
  const found: ExtractedQuotaFields = {};
  const seen = new Set<unknown>();

  const visit = (node: unknown, depth: number): void => {
    if (node === null || node === undefined || depth > 12) return;
    if (typeof node === 'string') {
      const trimmed = node.trim();
      if (
        (trimmed.startsWith('{') || trimmed.startsWith('[')) &&
        trimmed.length <= 100_000
      ) {
        try {
          visit(JSON.parse(trimmed), depth + 1);
        } catch {
          // not standalone JSON; ignore
        }
      }
      return;
    }
    if (typeof node !== 'object') return;
    if (seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    const obj = node as Record<string, unknown>;
    for (const [key, val] of Object.entries(obj)) {
      if (key === 'quotaMetric' && typeof val === 'string' && !found.quotaMetric) {
        found.quotaMetric = val;
      } else if (key === 'quotaId' && typeof val === 'string' && !found.quotaId) {
        found.quotaId = val;
      } else if (
        key === 'quotaValue' &&
        (typeof val === 'string' || typeof val === 'number') &&
        !found.quotaValue
      ) {
        found.quotaValue = String(val);
      } else if (key === 'retryDelay' && found.retryDelayMs === undefined) {
        const ms = parseDurationMs(val);
        if (ms !== undefined) {
          found.retryDelayMs = ms;
          found.retryDelayRaw =
            typeof val === 'string' ? val : JSON.stringify(val);
        }
      }
      visit(val, depth + 1);
    }
  };

  visit(value, 0);
  return found;
}

function extractQuotaFieldsFromText(text: string): ExtractedQuotaFields {
  const stringField = (key: string): string | undefined => {
    const re = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`);
    const match = re.exec(text);
    return match ? match[1].replace(/\\"/g, '"') : undefined;
  };
  const quotaMetric = stringField('quotaMetric');
  const quotaId = stringField('quotaId');
  const quotaValue = stringField('quotaValue');
  const retryDelayRaw = stringField('retryDelay');
  if (!quotaMetric && !quotaId && !quotaValue && !retryDelayRaw) return {};
  const retryDelayMs = retryDelayRaw !== undefined ? parseDurationMs(retryDelayRaw) : undefined;
  return { quotaMetric, quotaId, quotaValue, retryDelayRaw, retryDelayMs };
}

export function parseGeminiQuotaDetails(err: unknown): GeminiQuotaDetails {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const fromMessage = extractQuotaFields(rawMessage);
  const fromErrorObject =
    typeof err === 'object' && err !== null ? extractQuotaFields(err) : {};
  const fromRegex = extractQuotaFieldsFromText(rawMessage);

  const quotaMetric =
    fromMessage.quotaMetric ?? fromErrorObject.quotaMetric ?? fromRegex.quotaMetric;
  const quotaId = fromMessage.quotaId ?? fromErrorObject.quotaId ?? fromRegex.quotaId;
  const quotaValue = fromMessage.quotaValue ?? fromErrorObject.quotaValue ?? fromRegex.quotaValue;
  const retryDelayRaw =
    fromMessage.retryDelayRaw ?? fromErrorObject.retryDelayRaw ?? fromRegex.retryDelayRaw;
  const retryDelayMs =
    fromMessage.retryDelayMs ?? fromErrorObject.retryDelayMs ?? fromRegex.retryDelayMs;

  const haystack = `${quotaMetric ?? ''} ${quotaId ?? ''} ${rawMessage}`.toLowerCase();
  const scope: GeminiQuotaDetails['scope'] = /per[-_\s]?day|daily|perday/.test(haystack)
    ? 'daily'
    : 'rate-limit';

  return {
    scope,
    ...(quotaMetric !== undefined ? { quotaMetric } : {}),
    ...(quotaId !== undefined ? { quotaId } : {}),
    ...(quotaValue !== undefined ? { quotaValue } : {}),
    ...(retryDelayRaw !== undefined ? { retryDelayRaw } : {}),
    ...(retryDelayMs !== undefined ? { retryDelayMs } : {}),
  };
}

function formatGeminiError(err: unknown, quota?: GeminiQuotaDetails): string {
  const parts: string[] = [];
  if (typeof err === 'object' && err !== null) {
    const status = (err as { status?: unknown }).status;
    const code = (err as { code?: unknown }).code;
    if (status !== undefined) parts.push(`status=${String(status)}`);
    if (code !== undefined) parts.push(`code=${String(code)}`);
  }
  if (quota) {
    parts.push(`quotaScope=${quota.scope}`);
    if (quota.quotaMetric) parts.push(`quotaMetric=${quota.quotaMetric}`);
    if (quota.quotaId) parts.push(`quotaId=${quota.quotaId}`);
    if (quota.quotaValue) parts.push(`quotaValue=${quota.quotaValue}`);
    if (quota.retryDelayRaw !== undefined) {
      parts.push(`retryDelay=${quota.retryDelayRaw}`);
    } else if (quota.retryDelayMs !== undefined) {
      parts.push(`retryDelayMs=${quota.retryDelayMs}`);
    }
  }
  const base = err instanceof Error ? err.message : String(err);
  const prefix = parts.filter((part) => !base.includes(part)).join(' ');
  const combined = prefix ? `${prefix} ${base}` : base;
  return combined.length > MAX_ERROR_MESSAGE_CHARS
    ? `${combined.slice(0, MAX_ERROR_MESSAGE_CHARS)}…`
    : combined;
}

export function estimateTokens(text: string): number {
  // 보수적 추정: 영문/JSON 혼합 기준 약 3 chars/token (기존 3.5에서 상향)
  return Math.ceil(text.length / CHARS_PER_ESTIMATED_TOKEN);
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
  private readonly retryJitterRatio: number;
  private readonly randomFn: () => number;
  private readonly rateLimitDelayMs: number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly nowFn: () => number;
  private readonly callLimiter: ConcurrencyLimiter;
  private readonly customInvokeFn?: (
    model: string,
    prompt: string,
    options?: GeminiGenerateOptions
  ) => Promise<string>;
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
    const jitterRatio = options.retryJitterRatio ?? 0.2;
    this.retryJitterRatio =
      Number.isFinite(jitterRatio) && jitterRatio > 0 ? Math.min(1, jitterRatio) : 0;
    this.randomFn = options.randomFn ?? Math.random;
    this.rateLimitDelayMs = options.rateLimitDelayMs ?? DEFAULT_RATE_LIMIT_BACKOFF_MS;
    this.sleepFn = options.sleepFn ?? defaultSleep;
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.callLimiter = createConcurrencyLimiter(
      options.maxConcurrentCalls ?? DEFAULT_GEMINI_CONCURRENCY
    );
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
    const tpmOk = state.windowEntries.length === 0 || windowTokens + estTokens <= spec.tpm;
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
    state.windowEntries.sort((a, b) => a.ts - b.ts);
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
    now: number,
    enforceStagger: boolean
  ):
    | { reserved: true; rollback: () => void; staggerWaitMs: number }
    | { reserved: false; waitMs: number } {
    const windowWaitMs = this.getWindowWaitMs(spec, state, estTokens, now);
    if (windowWaitMs > 0) {
      return { reserved: false, waitMs: windowWaitMs };
    }

    let scheduledAt = now;
    const minIntervalMs = spec.minIntervalMs ?? 0;
    if (
      enforceStagger &&
      minIntervalMs > 0 &&
      state.lastDispatchAt !== undefined &&
      state.lastDispatchAt + minIntervalMs > now
    ) {
      scheduledAt = state.lastDispatchAt + minIntervalMs;
    }
    const staggerWaitMs = Math.max(0, scheduledAt - now);
    const rollback = this.pushWindowEntry(state, scheduledAt, estTokens);
    state.lastDispatchAt =
      enforceStagger && minIntervalMs > 0
        ? scheduledAt
        : Math.max(state.lastDispatchAt ?? now, now);
    return { reserved: true, rollback, staggerWaitMs };
  }

  private pushForcedWindowEntry(
    spec: GeminiModelSpec,
    state: ModelRuntimeState,
    estTokens: number,
    now: number,
    enforceStagger: boolean
  ): () => void {
    const minIntervalMs = spec.minIntervalMs ?? 0;
    let scheduledAt = now;
    if (
      enforceStagger &&
      minIntervalMs > 0 &&
      state.lastDispatchAt !== undefined &&
      state.lastDispatchAt + minIntervalMs > now
    ) {
      scheduledAt = state.lastDispatchAt + minIntervalMs;
    }
    const rollback = this.pushWindowEntry(state, scheduledAt, estTokens);
    state.lastDispatchAt =
      enforceStagger && minIntervalMs > 0
        ? scheduledAt
        : Math.max(state.lastDispatchAt ?? now, now);
    return rollback;
  }

  private async reserveWindowSlotForModel(
    tier: GeminiTier,
    spec: GeminiModelSpec,
    state: ModelRuntimeState,
    estTokens: number,
    enforceStagger: boolean
  ): Promise<{ ok: true; rollback: () => void } | { ok: false; error: string }> {
    type GuardStep =
      | { status: 'reserved'; rollback: () => void }
      | { status: 'wait'; waitMs: number }
      | { status: 'exhausted'; error: string };

    const tryAcquireLocked = (allowForced: boolean): GuardStep => {
      if (state.exhausted || state.rpdUsed >= spec.rpd) {
        state.exhausted = true;
        return { status: 'exhausted', error: `${spec.id}: RPD limit reached (${spec.rpd})` };
      }
      if (state.rpdUsed + state.rpdInFlight >= spec.rpd) {
        return { status: 'exhausted', error: `${spec.id}: RPD limit reached (${spec.rpd})` };
      }
      const now = this.nowFn();
      const reservation = this.tryReserveWindowSlot(
        spec,
        state,
        estTokens,
        now,
        enforceStagger
      );
      if (reservation.reserved) {
        state.rpdInFlight++;
        if (tier === 'mid') this.midCalls++;
        else this.flCalls++;
        this.callsByModel[spec.id] = (this.callsByModel[spec.id] ?? 0) + 1;
        return { status: 'reserved', rollback: reservation.rollback };
      }
      if (allowForced) {
        const rollback = this.pushForcedWindowEntry(spec, state, estTokens, now, enforceStagger);
        state.rpdInFlight++;
        if (tier === 'mid') this.midCalls++;
        else this.flCalls++;
        this.callsByModel[spec.id] = (this.callsByModel[spec.id] ?? 0) + 1;
        return { status: 'reserved', rollback };
      }
      return { status: 'wait', waitMs: reservation.waitMs };
    };

    for (let guard = 0; guard < 5; guard++) {
      const step = await this.withModelLock(spec.id, async () => tryAcquireLocked(false));
      if (step.status === 'reserved') {
        return { ok: true, rollback: step.rollback };
      }
      if (step.status === 'exhausted') {
        return { ok: false, error: step.error };
      }
      await this.sleepFn(step.waitMs);
    }

    const finalStep = await this.withModelLock(spec.id, async () => tryAcquireLocked(true));
    if (finalStep.status === 'reserved') {
      return { ok: true, rollback: finalStep.rollback };
    }
    return {
      ok: false,
      error:
        finalStep.status === 'exhausted'
          ? finalStep.error
          : `${spec.id}: RPD limit reached (${spec.rpd})`,
    };
  }

  private trySelectAndReserveReadyModel(
    models: readonly GeminiModelSpec[],
    triedModelIds: ReadonlySet<string>,
    hasHealthyModel: boolean,
    estTokens: number
  ): {
    selection: ModelSelection | null;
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

      const reservation = this.tryReserveWindowSlot(spec, state, estTokens, now, true);
      if (reservation.reserved) {
        return {
          selection: {
            spec,
            state,
            rollback: reservation.rollback,
            waitMs: reservation.staggerWaitMs,
          },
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
    selection: ModelSelection | null;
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
      const waitMs = 0;
      const rollback = this.pushForcedWindowEntry(spec, state, estTokens, now, true);
      return {
        selection: { spec, state, rollback, waitMs },
        lastError,
        sawEligible: true,
      };
    }
    return { selection: null, lastError, sawEligible };
  }

  private async invoke(
    model: string,
    prompt: string,
    options?: GeminiGenerateOptions
  ): Promise<string> {
    return this.callLimiter.run(async () => {
      if (this.customInvokeFn) {
        return this.customInvokeFn(model, prompt, options);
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
      const systemInstruction = options?.systemInstruction?.trim();
      const result = await this.sdkClient.models.generateContent({
        model,
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          ...(systemInstruction ? { systemInstruction } : {}),
        },
      });
      return result.text ?? '';
    });
  }

  async generateText(
    tier: GeminiTier,
    prompt: string,
    options?: GeminiGenerateOptions
  ): Promise<GeminiTextResult> {
    const models = tier === 'mid' ? this.midModels : this.flModels;
    const maxChars = MAX_PROMPT_TOKENS * CHARS_PER_ESTIMATED_TOKEN;
    const safePrompt = prompt.length > maxChars ? prompt.slice(0, maxChars) : prompt;
    const systemInstruction = options?.systemInstruction?.trim();
    const estTokens =
      estimateTokens(safePrompt) + (systemInstruction ? estimateTokens(systemInstruction) : 0);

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

      const { spec, state, waitMs } = picked.selection;
      let rollback = picked.selection.rollback;
      triedModelIds.add(spec.id);

      if (waitMs > 0) {
        await this.sleepFn(waitMs);
      }

      let hitQuotaOnModel = false;
      let transientExhaustedOnModel = false;
      let rateLimitExhaustedOnModel = false;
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
          const retryReservation = await this.reserveWindowSlotForModel(
            tier,
            spec,
            state,
            estTokens,
            false
          );
          if (retryReservation.ok) {
            rollback = retryReservation.rollback;
            reservation = { ok: true };
          } else {
            reservation = retryReservation;
          }
        }

        if (!reservation.ok) {
          hitQuotaOnModel = true;
          lastError = reservation.error;
          break;
        }

        try {
          const text = await this.invoke(spec.id, safePrompt, options);
          state.rpdInFlight = Math.max(0, state.rpdInFlight - 1);
          state.rpdUsed++;
          if (state.rpdUsed >= spec.rpd) {
            state.exhausted = true;
          }
          state.degradedUntil = 0;
          return { ok: true, text, model: spec.id };
        } catch (err) {
          state.rpdInFlight = Math.max(0, state.rpdInFlight - 1);
          const isQuota = isQuotaOrRateLimitError(err);
          const quotaDetails = isQuota ? parseGeminiQuotaDetails(err) : undefined;
          const msg = formatGeminiError(err, quotaDetails);
          const kind: GeminiAttemptError['kind'] = isQuota
            ? 'quota'
            : isNonRetryableClientError(err)
              ? 'non-retryable'
              : 'transient';
          if (this.errors.length < 30) {
            this.errors.push({
              model: spec.id,
              attempt: attempt + 1,
              kind,
              error: msg,
              ...(quotaDetails
                ? {
                    quotaScope: quotaDetails.scope,
                    ...(quotaDetails.quotaMetric
                      ? { quotaMetric: quotaDetails.quotaMetric }
                      : {}),
                    ...(quotaDetails.quotaId ? { quotaId: quotaDetails.quotaId } : {}),
                    ...(quotaDetails.retryDelayMs !== undefined
                      ? { retryDelayMs: quotaDetails.retryDelayMs }
                      : {}),
                  }
                : {}),
            });
          }
          if (!this.customInvokeFn) {
            const structured = quotaDetails
              ? ` quotaScope=${quotaDetails.scope}` +
                (quotaDetails.quotaMetric ? ` quotaMetric=${quotaDetails.quotaMetric}` : '') +
                (quotaDetails.quotaId ? ` quotaId=${quotaDetails.quotaId}` : '') +
                (quotaDetails.retryDelayRaw !== undefined
                  ? ` retryDelay=${quotaDetails.retryDelayRaw}`
                  : quotaDetails.retryDelayMs !== undefined
                    ? ` retryDelayMs=${quotaDetails.retryDelayMs}`
                    : '')
              : '';
            console.warn(
              `[GeminiClient] ${spec.id} attempt ${attempt + 1} (${kind}${structured}): ${msg}`
            );
          }
          lastError = `${spec.id}: ${msg}`;

          if (kind === 'quota') {
            const details = quotaDetails ?? { scope: 'rate-limit' as const };
            if (details.scope === 'daily') {
              state.rpdUsed++;
              state.exhausted = true;
              hitQuotaOnModel = true;
              break;
            }
            // RPM/TPM 일시 제한: 일일 소진으로 오인하지 않고 retryDelay/짧은 백오프 후 같은 모델 재시도
            if (attempt < this.maxRetries) {
              const delayMs =
                details.retryDelayMs !== undefined
                  ? Math.min(Math.max(0, details.retryDelayMs), MAX_RETRY_DELAY_MS)
                  : Math.min(this.rateLimitDelayMs * 2 ** attempt, MAX_RETRY_DELAY_MS);
              await this.sleepFn(delayMs);
              continue;
            }
            rateLimitExhaustedOnModel = true;
            break;
          }
          if (kind === 'non-retryable') {
            break;
          }
          if (attempt < this.maxRetries) {
            await this.sleepFn(this.transientRetryDelayMs());
          } else {
            transientExhaustedOnModel = true;
          }
        }
      }

      if (transientExhaustedOnModel) {
        state.degradedUntil = this.nowFn() + 5 * 60_000;
      }
      if (rateLimitExhaustedOnModel) {
        state.degradedUntil = this.nowFn() + 60_000;
      }
      if (hitQuotaOnModel) {
        continue;
      }
    }

    const exhaustedNow =
      allExhausted || models.every((spec) => this.getState(spec.id).exhausted);
    return { ok: false, error: lastError, exhausted: exhaustedNow };
  }

  private transientRetryDelayMs(): number {
    if (this.retryJitterRatio <= 0) return this.retryDelayMs;
    const sample = this.randomFn();
    const r = Number.isFinite(sample) ? Math.min(1, Math.max(0, sample)) : 0.5;
    const factor = 1 - this.retryJitterRatio + 2 * this.retryJitterRatio * r;
    return Math.round(this.retryDelayMs * factor);
  }

  async generateJson<T>(
    tier: GeminiTier,
    prompt: string,
    schema: z.ZodType<T>,
    options?: GeminiGenerateOptions
  ): Promise<GeminiJsonResult<T>> {
    const res = await this.generateText(tier, prompt, options);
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
