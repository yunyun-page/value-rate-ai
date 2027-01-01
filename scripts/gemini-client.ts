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
  maxOutputTokens?: number;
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
  /** 단일 API 요청 타임아웃(ms). 0 이하 또는 비유한 값이면 타임아웃을 적용하지 않는다. */
  requestTimeoutMs?: number;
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
  /** RPM/TPM 일시 제한으로 재시도한 횟수 */
  rateLimitHits: number;
  /** 일일 한도 소진(로컬 RPD 도달 또는 daily 429)으로 모델을 비활성화한 횟수 */
  dailyQuotaHits: number;
  /** 클라이언트 내부에서 대기(sleep)한 누적 시간(ms) */
  totalSleepMs: number;
  /** 모델별 로컬 RPD 사용량 추정치 */
  rpdUsedByModel: Record<string, number>;
  /** 응답 usageMetadata 로 집계한 실제 토큰 사용량(제공된 경우) */
  tokens: {
    requests: number;
    promptTokens: number;
    candidateTokens: number;
    cachedTokens: number;
  };
  /** 오류 종류별 전체 실패 시도 횟수(errors 배열 30건 상한과 무관하게 누적) */
  errorCounts: {
    quota: number;
    nonRetryable: number;
    transient: number;
  };
  /** errors 배열 상한(30건)을 초과해 목록에서 생략된 실패 건수 */
  errorsOmitted: number;
  /** 401/403 등으로 클라이언트가 치명 오류 상태가 된 경우 그 오류 메시지 */
  fatalError: string | null;
  /** 치명 오류 이후 API 호출 없이 즉시 실패 처리된 요청 수 */
  fatalSkippedCalls: number;
}

export interface GeminiSdkResponse {
  text?: string;
  candidates?: Array<{ finishReason?: string }>;
  promptFeedback?: { blockReason?: string };
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    cachedContentTokenCount?: number;
    totalTokenCount?: number;
  };
}

/** 단일 요청이 제한 시간 안에 끝나지 않았을 때 사용하는 오류(같은 모델 재시도 없이 다음 모델로 폴백) */
export class GeminiRequestTimeoutError extends Error {
  constructor(model: string, timeoutMs: number) {
    super(`${model}: request timed out after ${timeoutMs}ms`);
    this.name = 'GeminiRequestTimeoutError';
  }
}

/** 응답이 비어 있거나 안전 정책 등으로 차단되었을 때 사용하는 오류(호출 성공으로 집계하지 않는다) */
export class GeminiEmptyResponseError extends Error {
  constructor(model: string, detail: string) {
    super(`${model}: empty or blocked response (${detail})`);
    this.name = 'GeminiEmptyResponseError';
  }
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
const MAX_LOGGED_ATTEMPT_ERRORS = 30;
const MAX_PROMPT_TOKENS = 240_000;
const CHARS_PER_ESTIMATED_TOKEN = 3;
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const RPD_INFLIGHT_POLL_MS = 250;
const RPD_INFLIGHT_WAIT_ATTEMPTS = 40;
const BLOCKED_FINISH_REASONS = new Set([
  'SAFETY',
  'RECITATION',
  'PROHIBITED_CONTENT',
  'SPII',
  'BLOCKLIST',
  'IMAGE_SAFETY',
]);

/** 400/401/403/404 등 클라이언트 오류의 HTTP 상태 코드를 추출한다. */
function extractErrorStatus(err: unknown): number | undefined {
  if (typeof err === 'object' && err !== null) {
    for (const key of ['status', 'code'] as const) {
      const raw = (err as Record<string, unknown>)[key];
      const num =
        typeof raw === 'number'
          ? raw
          : typeof raw === 'string' && /^\d{3}$/.test(raw.trim())
            ? Number(raw)
            : NaN;
      if (Number.isInteger(num) && num >= 100 && num < 600) return num;
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  const match = /\b(400|401|403|404)\b/.exec(msg);
  return match ? Number(match[1]) : undefined;
}

export function parseModelOverride(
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
  const entries = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (entries.length === 0) return fallback;
  const seen = new Set<string>();
  const specs: GeminiModelSpec[] = [];
  for (const entry of entries) {
    const atIndex = entry.indexOf('@');
    const id = (atIndex === -1 ? entry : entry.slice(0, atIndex)).trim();
    const quotaRaw = atIndex === -1 ? '' : entry.slice(atIndex + 1).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const known = fallback.find((spec) => spec.id === id);
    if (known && quotaRaw.length === 0) {
      specs.push(known);
      continue;
    }
    // 선택적으로 `id@rpm/rpd/tpm` 형식으로 실제 할당량을 지정할 수 있다.
    const entryBase = known ?? base;
    const quotaParts = quotaRaw.length > 0 ? quotaRaw.split('/').map((p) => Number(p.trim())) : [];
    const rawRpm = quotaParts[0];
    const rawRpd = quotaParts[1];
    const rawTpm = quotaParts[2];
    const rpm = rawRpm !== undefined && Number.isFinite(rawRpm) && rawRpm > 0 ? rawRpm : entryBase.rpm;
    const rpd = rawRpd !== undefined && Number.isFinite(rawRpd) && rawRpd > 0 ? rawRpd : entryBase.rpd;
    const tpm = rawTpm !== undefined && Number.isFinite(rawTpm) && rawTpm > 0 ? rawTpm : entryBase.tpm;
    specs.push({
      id,
      rpm,
      rpd,
      tpm,
      ...(entryBase.minIntervalMs !== undefined ? { minIntervalMs: entryBase.minIntervalMs } : {}),
    });
  }
  return specs.length > 0 ? specs : fallback;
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
  // 빈/차단 응답과 요청 타임아웃은 같은 모델에서 재시도하지 않고 다음 모델로 넘긴다.
  if (err instanceof GeminiEmptyResponseError || err instanceof GeminiRequestTimeoutError) return true;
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

/**
 * SDK 응답에서 본문 텍스트를 꺼내고, 빈 응답이나 안전 정책 차단은 성공으로 취급하지 않고 예외를 던진다.
 */
export function extractGeminiResponseText(model: string, response: GeminiSdkResponse): string {
  const text = typeof response?.text === 'string' ? response.text : '';
  const finishReason = response?.candidates?.[0]?.finishReason;
  const blockReason = response?.promptFeedback?.blockReason;
  const blockedByFeedback =
    typeof blockReason === 'string' && blockReason.length > 0 && blockReason !== 'BLOCK_REASON_UNSPECIFIED';
  const blockedByFinish = typeof finishReason === 'string' && BLOCKED_FINISH_REASONS.has(finishReason);
  if (blockedByFeedback || blockedByFinish || text.trim().length === 0) {
    throw new GeminiEmptyResponseError(
      model,
      `finishReason=${finishReason ?? 'unknown'}${blockReason ? `, blockReason=${blockReason}` : ''}`
    );
  }
  return text;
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
    models: { generateContent: (req: unknown) => Promise<GeminiSdkResponse> };
  } | null = null;
  private readonly states = new Map<string, ModelRuntimeState>();
  private readonly modelLocks = new Map<string, Promise<void>>();
  private readonly callsByModel: Record<string, number> = {};
  private readonly errors: GeminiAttemptError[] = [];
  private readonly errorCounts = { quota: 0, nonRetryable: 0, transient: 0 };
  private errorsOmitted = 0;
  private fatalSkippedCalls = 0;
  private readonly requestTimeoutMs: number;
  private readonly tokenUsage = { requests: 0, promptTokens: 0, candidateTokens: 0, cachedTokens: 0 };
  private rateLimitHits = 0;
  private dailyQuotaHits = 0;
  private totalSleepMs = 0;
  private fatalError: string | null = null;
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
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  private async sleep(ms: number): Promise<void> {
    if (ms > 0) this.totalSleepMs += ms;
    await this.sleepFn(ms);
  }

  private async withRequestTimeout<T>(promise: Promise<T>, model: string): Promise<T> {
    const timeoutMs = this.requestTimeoutMs;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
    // 타임아웃 이후 원본 요청이 늦게 reject 되어도 unhandled rejection 이 되지 않도록 흡수한다.
    promise.catch(() => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new GeminiRequestTimeoutError(model, timeoutMs)), timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private recordSdkUsage(response: GeminiSdkResponse): void {
    const usage = response.usageMetadata;
    if (!usage) return;
    this.tokenUsage.requests++;
    this.tokenUsage.promptTokens += usage.promptTokenCount ?? 0;
    this.tokenUsage.candidateTokens += usage.candidatesTokenCount ?? 0;
    this.tokenUsage.cachedTokens += usage.cachedContentTokenCount ?? 0;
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
      await this.sleep(step.waitMs);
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
      await this.sleep(Number.isFinite(attempt.earliestWaitMs) ? attempt.earliestWaitMs : 0);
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

  private async waitForRpdCapacity(
    spec: GeminiModelSpec,
    state: ModelRuntimeState
  ): Promise<'available' | 'exhausted' | 'timeout'> {
    for (let i = 0; i < RPD_INFLIGHT_WAIT_ATTEMPTS; i++) {
      if (state.exhausted || state.rpdUsed >= spec.rpd) return 'exhausted';
      if (state.rpdUsed + state.rpdInFlight < spec.rpd) return 'available';
      await this.sleep(RPD_INFLIGHT_POLL_MS);
    }
    if (state.exhausted || state.rpdUsed >= spec.rpd) return 'exhausted';
    if (state.rpdUsed + state.rpdInFlight < spec.rpd) return 'available';
    return 'timeout';
  }

  private async invoke(
    model: string,
    prompt: string,
    options?: GeminiGenerateOptions
  ): Promise<string> {
    return this.callLimiter.run(async () => {
      if (this.customInvokeFn) {
        return this.withRequestTimeout(this.customInvokeFn(model, prompt, options), model);
      }
      if (!this.apiKey) {
        throw new Error('GEMINI_API_KEY is not configured');
      }
      if (!this.sdkClient) {
        const mod = await import('@google/genai');
        const Ctor = (
          mod as {
            GoogleGenAI: new (opts: { apiKey: string }) => {
              models: { generateContent: (req: unknown) => Promise<GeminiSdkResponse> };
            };
          }
        ).GoogleGenAI;
        this.sdkClient = new Ctor({ apiKey: this.apiKey });
      }
      const systemInstruction = options?.systemInstruction?.trim();
      const result = await this.withRequestTimeout(
        this.sdkClient.models.generateContent({
          model,
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            ...(systemInstruction ? { systemInstruction } : {}),
            maxOutputTokens: options?.maxOutputTokens ?? 8192,
          },
        }),
        model
      );
      this.recordSdkUsage(result);
      return extractGeminiResponseText(model, result);
    });
  }

  async generateText(
    tier: GeminiTier,
    prompt: string,
    options?: GeminiGenerateOptions
  ): Promise<GeminiTextResult> {
    const models = tier === 'mid' ? this.midModels : this.flModels;
    if (this.fatalError) {
      this.fatalSkippedCalls++;
      return { ok: false, error: this.fatalError, exhausted: true };
    }
    const maxChars = MAX_PROMPT_TOKENS * CHARS_PER_ESTIMATED_TOKEN;
    const safePrompt = prompt.length > maxChars ? prompt.slice(0, maxChars) : prompt;
    if (prompt.length > maxChars && !this.customInvokeFn) {
      console.warn(
        `[GeminiClient] prompt truncated: ${prompt.length} -> ${maxChars} chars (MAX_PROMPT_TOKENS=${MAX_PROMPT_TOKENS})`
      );
    }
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
        await this.sleep(waitMs);
      }

      let hitQuotaOnModel = false;
      let transientExhaustedOnModel = false;
      let rateLimitExhaustedOnModel = false;
      let fatalOnClient = false;
      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        let reservation: { ok: true } | { ok: false; error: string };
        if (attempt === 0) {
          if (state.exhausted || state.rpdUsed >= spec.rpd) {
            rollback();
            state.exhausted = true;
            reservation = { ok: false, error: `${spec.id}: RPD limit reached (${spec.rpd})` };
          } else if (state.rpdUsed + state.rpdInFlight >= spec.rpd) {
            rollback();
            // 다른 동시 호출이 RPD 슬롯을 점유 중인 경계 상황: 호출이 끝나 rpdUsed가 확정될 때까지 잠깐 대기한다.
            const waited = await this.waitForRpdCapacity(spec, state);
            if (waited === 'available') {
              const reslotted = this.tryReserveWindowSlot(spec, state, estTokens, this.nowFn(), false);
              if (reslotted.reserved) {
                rollback = reslotted.rollback;
                state.rpdInFlight++;
                reservation = { ok: true };
              } else {
                reservation = { ok: false, error: `${spec.id}: RPD limit reached (${spec.rpd})` };
              }
            } else {
              if (waited === 'exhausted') state.exhausted = true;
              reservation = { ok: false, error: `${spec.id}: RPD limit reached (${spec.rpd})` };
            }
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
          let quotaDetails = isQuota ? parseGeminiQuotaDetails(err) : undefined;
          if (
            quotaDetails &&
            quotaDetails.scope === 'rate-limit' &&
            quotaDetails.retryDelayMs !== undefined &&
            quotaDetails.retryDelayMs > MAX_RETRY_DELAY_MS
          ) {
            // 분 단위 윈도우(최대 60초)보다 긴 retryDelay 는 일일 한도 소진으로 간주한다.
            quotaDetails = { ...quotaDetails, scope: 'daily' };
          }
          const msg = formatGeminiError(err, quotaDetails);
          const kind: GeminiAttemptError['kind'] = isQuota
            ? 'quota'
            : isNonRetryableClientError(err)
              ? 'non-retryable'
              : 'transient';
          if (kind === 'quota') this.errorCounts.quota++;
          else if (kind === 'non-retryable') this.errorCounts.nonRetryable++;
          else this.errorCounts.transient++;
          if (this.errors.length < MAX_LOGGED_ATTEMPT_ERRORS) {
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
          } else {
            this.errorsOmitted++;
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
              this.dailyQuotaHits++;
              state.rpdUsed++;
              state.exhausted = true;
              hitQuotaOnModel = true;
              break;
            }
            this.rateLimitHits++;
            // RPM/TPM 일시 제한: 일일 소진으로 오인하지 않고 retryDelay/짧은 백오프 후 같은 모델 재시도
            if (attempt < this.maxRetries) {
              const delayMs =
                details.retryDelayMs !== undefined
                  ? Math.min(Math.max(0, details.retryDelayMs), MAX_RETRY_DELAY_MS)
                  : Math.min(this.rateLimitDelayMs * 2 ** attempt, MAX_RETRY_DELAY_MS);
              await this.sleep(delayMs);
              continue;
            }
            rateLimitExhaustedOnModel = true;
            break;
          }
          if (kind === 'non-retryable') {
            const status = extractErrorStatus(err);
            if (status === 401 || status === 403) {
              // 인증/권한 오류는 클라이언트 전체에 치명적이므로 이후 호출을 즉시 실패시킨다.
              this.fatalError = lastError;
              fatalOnClient = true;
            } else if (status === 404) {
              // 존재하지 않거나 단종된 모델은 이번 실행에서 비활성화한다.
              state.exhausted = true;
            } else if (err instanceof GeminiRequestTimeoutError || err instanceof GeminiEmptyResponseError) {
              state.degradedUntil = this.nowFn() + 60_000;
            }
            break;
          }
          if (attempt < this.maxRetries) {
            await this.sleep(this.transientRetryDelayMs());
          } else {
            transientExhaustedOnModel = true;
          }
        }
      }

      if (fatalOnClient) {
        return { ok: false, error: lastError, exhausted: true };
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
    const rpdUsedByModel: Record<string, number> = {};
    for (const [id, state] of this.states.entries()) {
      if (state.rpdUsed > 0) rpdUsedByModel[id] = state.rpdUsed;
    }
    return {
      flCalls: this.flCalls,
      midCalls: this.midCalls,
      byModel: { ...this.callsByModel },
      exhaustedModels,
      errors: [...this.errors],
      rateLimitHits: this.rateLimitHits,
      dailyQuotaHits: this.dailyQuotaHits,
      totalSleepMs: this.totalSleepMs,
      rpdUsedByModel,
      tokens: { ...this.tokenUsage },
      errorCounts: { ...this.errorCounts },
      errorsOmitted: this.errorsOmitted,
      fatalError: this.fatalError,
      fatalSkippedCalls: this.fatalSkippedCalls,
    };
  }
}
