import { readFileSync, existsSync, mkdirSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import {
  BriefingsDatasetSchema,
  ModelsDatasetSchema,
  PlansDatasetSchema,
  TaskPresetsDatasetSchema,
} from '../../shared/schema';
import { normalizeHtmlToText, readBoundedResponseText } from '../../shared/html';
import {
  createDomainHostPolicy,
  createExactOriginPolicy,
  firstPartyHostPolicy,
  safeFetch,
  type HostPolicy,
} from '../../shared/safe-fetch';
import { createConcurrencyLimiter, mapWithConcurrency } from '../concurrency';
export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;


export interface SourceFailure {
  source: string;
  url: string;
  error: string;
}


export interface SourceFingerprint {
  etag?: string | null;
  lastModified?: string | null;
  contentHash: string;
  lastCheckedAt: string;
}


export type SourceFingerprintMap = Record<string, SourceFingerprint>;


export interface UnverifiedQuoteRetryRecord {
  contentHash: string;
  attempts: number;
  lastAttemptAt: string;
}


export type UnverifiedQuoteRetryState = Record<string, UnverifiedQuoteRetryRecord>;


export interface UnverifiedQuoteRetryTracker {
  state: UnverifiedQuoteRetryState;
  changed: boolean;
}


export function loadUnverifiedQuoteRetryState(rootDir: string): UnverifiedQuoteRetryState {
  const path = resolve(rootDir, 'data/unverified-quote-retries.json');
  if (!existsSync(path)) return {};
  try {
    const raw = JSON.parse(readFileSync(path, 'utf-8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: UnverifiedQuoteRetryState = {};
    for (const [url, value] of Object.entries(raw as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') continue;
      const rec = value as Partial<UnverifiedQuoteRetryRecord>;
      if (
        typeof rec.contentHash !== 'string' ||
        typeof rec.attempts !== 'number' ||
        !Number.isFinite(rec.attempts)
      ) {
        continue;
      }
      out[url] = {
        contentHash: rec.contentHash,
        attempts: Math.max(0, Math.floor(rec.attempts)),
        lastAttemptAt: typeof rec.lastAttemptAt === 'string' ? rec.lastAttemptAt : '',
      };
    }
    return out;
  } catch {
    return {};
  }
}


export const DEFAULT_UNVERIFIED_QUOTE_RETRY_CAP = 3;

export const DEFAULT_UNVERIFIED_QUOTE_BASE_BACKOFF_MS = 30 * 60_000;

export const DEFAULT_UNVERIFIED_QUOTE_MAX_BACKOFF_MS = 6 * 60 * 60_000;

export const DEFAULT_UNVERIFIED_QUOTE_CAP_COOLDOWN_MS = 24 * 60 * 60_000;

export const UNVERIFIED_QUOTE_RETRY_RECORD_TTL_MS = 30 * 24 * 60 * 60_000;


export interface UnverifiedQuoteRetryPolicy {
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  capCooldownMs?: number;
}


export interface UnverifiedQuoteRetryStatus {
  attempts: number;
  capped: boolean;
  backoffSkipped: boolean;
  retryAfterMs: number;
}


function resolveRetryPolicyNumbers(policy?: UnverifiedQuoteRetryPolicy) {
  const valid = (v: number | undefined, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback;
  return {
    baseBackoffMs: valid(policy?.baseBackoffMs, DEFAULT_UNVERIFIED_QUOTE_BASE_BACKOFF_MS),
    maxBackoffMs: valid(policy?.maxBackoffMs, DEFAULT_UNVERIFIED_QUOTE_MAX_BACKOFF_MS),
    capCooldownMs: valid(policy?.capCooldownMs, DEFAULT_UNVERIFIED_QUOTE_CAP_COOLDOWN_MS),
  };
}


function elapsedSinceLastAttemptMs(lastAttemptAt: string, nowIso: string | undefined): number {
  const lastMs = Date.parse(lastAttemptAt);
  if (!Number.isFinite(lastMs)) return Number.POSITIVE_INFINITY;
  const nowMs = nowIso !== undefined ? Date.parse(nowIso) : Date.now();
  if (!Number.isFinite(nowMs)) return Number.POSITIVE_INFINITY;
  return Math.max(0, nowMs - lastMs);
}


export function getUnverifiedQuoteRetryStatus(
  tracker: UnverifiedQuoteRetryTracker,
  url: string,
  contentHash: string,
  cap: number,
  nowIso?: string,
  policy?: UnverifiedQuoteRetryPolicy
): UnverifiedQuoteRetryStatus {
  const rec = Object.hasOwn(tracker.state, url) ? tracker.state[url] : undefined;
  if (!rec || rec.contentHash !== contentHash) {
    return { attempts: 0, capped: false, backoffSkipped: false, retryAfterMs: 0 };
  }

  const { baseBackoffMs, maxBackoffMs, capCooldownMs } = resolveRetryPolicyNumbers(policy);
  const elapsedMs = elapsedSinceLastAttemptMs(rec.lastAttemptAt, nowIso);

  if (cap > 0 && rec.attempts >= cap) {
    if (elapsedMs >= capCooldownMs) {
      return { attempts: rec.attempts, capped: false, backoffSkipped: false, retryAfterMs: 0 };
    }
    return {
      attempts: rec.attempts,
      capped: true,
      backoffSkipped: false,
      retryAfterMs: Math.max(0, capCooldownMs - elapsedMs),
    };
  }

  const backoffMs = Math.min(
    maxBackoffMs,
    baseBackoffMs * 2 ** Math.min(20, Math.max(0, rec.attempts - 1))
  );
  if (backoffMs > 0 && elapsedMs < backoffMs) {
    return {
      attempts: rec.attempts,
      capped: false,
      backoffSkipped: true,
      retryAfterMs: backoffMs - elapsedMs,
    };
  }

  return { attempts: rec.attempts, capped: false, backoffSkipped: false, retryAfterMs: 0 };
}


export function recordUnverifiedQuoteAttempt(
  tracker: UnverifiedQuoteRetryTracker,
  url: string,
  contentHash: string,
  nowIso: string,
  policy?: UnverifiedQuoteRetryPolicy
): number {
  const prev = Object.hasOwn(tracker.state, url) ? tracker.state[url] : undefined;
  const { capCooldownMs } = resolveRetryPolicyNumbers(policy);
  const continueCycle =
    prev &&
    prev.contentHash === contentHash &&
    elapsedSinceLastAttemptMs(prev.lastAttemptAt, nowIso) < capCooldownMs;
  const attempts = continueCycle ? prev.attempts + 1 : 1;
  tracker.state[url] = { contentHash, attempts, lastAttemptAt: nowIso };
  tracker.changed = true;
  return attempts;
}


export function clearUnverifiedQuoteRetry(tracker: UnverifiedQuoteRetryTracker, url: string): void {
  if (Object.prototype.hasOwnProperty.call(tracker.state, url)) {
    delete tracker.state[url];
    tracker.changed = true;
  }
}


export function pruneExpiredUnverifiedQuoteRetries(
  tracker: UnverifiedQuoteRetryTracker,
  nowIso: string,
  maxAgeMs = UNVERIFIED_QUOTE_RETRY_RECORD_TTL_MS
): number {
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) return 0;
  let removed = 0;
  for (const [url, rec] of Object.entries(tracker.state)) {
    const lastMs = Date.parse(rec.lastAttemptAt);
    if (!Number.isFinite(lastMs) || nowMs - lastMs > maxAgeMs) {
      delete tracker.state[url];
      removed++;
    }
  }
  if (removed > 0) tracker.changed = true;
  return removed;
}


export const DEFAULT_TIER1_UNCHANGED_RETRY_CAP = 5;


/**
 * Artificial Analysis 공식 Data API 수집 (벤치마크 + 주요 모델 공식 단가)
 * API 키(ARTIFICIAL_ANALYSIS_API_KEY)가 설정된 경우에만 호출해 401 실패 로그를 방지한다.
 */
export const AA_URL = 'https://artificialanalysis.ai/api/v2/language/models';

export const EPOCH_ZIP_URL = 'https://epoch.ai/data/benchmark_data.zip';

export const EPOCH_SOURCE_URL = 'https://epoch.ai/data/eci';

export const SWEBENCH_LEADERBOARD_URL = 'https://www.swebench.com/';

export const SWEBENCH_SOURCE_URL = 'https://www.swebench.com/';

export const LIVEBENCH_SOURCE_URL = 'https://livebench.ai/';

export const ARENA_SOURCE_URL = 'https://lmarena.ai/';

export const MODELS_DEV_URL = 'https://models.dev/api.json';

export const OPENROUTER_URL = 'https://openrouter.ai/api/v1/models';

export const LITELLM_URL = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';

export const VERCEL_GATEWAY_URL = 'https://ai-gateway.vercel.sh/v1/models';

export const GENAI_PRICES_URL = 'https://raw.githubusercontent.com/pydantic/genai-prices/main/prices/data.json';


export const AA_HOST_POLICY = createExactOriginPolicy('https://artificialanalysis.ai');

const EPOCH_HOST_POLICY = createDomainHostPolicy(['epoch.ai'], { allowSubdomains: true });

const SWEBENCH_HOST_POLICY = createDomainHostPolicy(['swebench.com'], { allowSubdomains: true });

const LIVEBENCH_HOST_POLICY = createDomainHostPolicy(['livebench.ai'], { allowSubdomains: true });

const ARENA_HOST_POLICY = createDomainHostPolicy(['lmarena.ai', 'arena.ai'], { allowSubdomains: true });

const MODELS_DEV_HOST_POLICY = createDomainHostPolicy(['models.dev'], { allowSubdomains: true });

const OPENROUTER_HOST_POLICY = createDomainHostPolicy(['openrouter.ai'], { allowSubdomains: true });

const RAW_GITHUB_HOST_POLICY = createDomainHostPolicy(['raw.githubusercontent.com'], { allowSubdomains: false });

const VERCEL_GATEWAY_HOST_POLICY = createDomainHostPolicy(['ai-gateway.vercel.sh'], { allowSubdomains: false });

/**
 * 결정적 벤치마크 출처 우선순위 (낮을수록 우선순위 높음)
 * 1) Epoch AI Benchmarking Hub
 * 2) Artificial Analysis Data API
 * 3) 공용 폴백 피드 (SWE-bench -> LiveBench -> Arena -> 1차 모델 카드)
 */

export function hashNormalizedContent(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}


export function normalizeLiteLlmProvider(raw: string): string | null {
  const p = raw.trim().toLowerCase();
  if (p === 'openai') return 'openai';
  if (p === 'anthropic') return 'anthropic';
  if (p === 'gemini' || p === 'vertex_ai' || p === 'vertex_ai-language-models' || p === 'google') return 'google';
  if (p === 'deepseek') return 'deepseek';
  if (p === 'xai' || p === 'x-ai') return 'x-ai';
  if (p === 'mistral' || p === 'mistralai') return 'mistralai';
  if (p === 'cohere' || p === 'cohere_chat') return 'cohere';
  if (p === 'meta' || p === 'meta_llama') return 'meta';
  if (p === 'dashscope' || p === 'qwen' || p === 'alibaba') return 'qwen';
  if (p === 'minimax') return 'minimax';
  if (p === 'zai' || p === 'z-ai' || p === 'zhipu') return 'z-ai';
  if (p === 'moonshot' || p === 'moonshotai') return 'moonshotai';
  return null;
}


export function normalizeVercelProvider(raw: string): string | null {
  const p = raw.trim().toLowerCase();
  if (p === 'alibaba' || p === 'qwen') return 'qwen';
  if (p === 'xai' || p === 'x-ai') return 'x-ai';
  if (p === 'zai' || p === 'z-ai') return 'z-ai';
  if (p === 'mistral' || p === 'mistralai') return 'mistralai';
  if (p === 'moonshot' || p === 'moonshotai') return 'moonshotai';
  if (OWN_FAMILY_SLUG_PATTERNS.has(p)) return p;
  return null;
}


export const PROVIDER_OFFICIAL_SOURCE_URLS: ReadonlyMap<string, string> = new Map([
  ['openai', 'https://platform.openai.com/docs/pricing'],
  ['anthropic', 'https://www.anthropic.com/pricing'],
  ['google', 'https://ai.google.dev/gemini-api/docs/pricing'],
  ['google deepmind', 'https://ai.google.dev/gemini-api/docs/pricing'],
  ['deepseek', 'https://api-docs.deepseek.com/quick_start/pricing'],
  ['xai', 'https://docs.x.ai/docs/models'],
  ['x-ai', 'https://docs.x.ai/docs/models'],
  ['zai', 'https://docs.z.ai/guides/overview/pricing'],
  ['z-ai', 'https://docs.z.ai/guides/overview/pricing'],
  ['z.ai', 'https://docs.z.ai/guides/overview/pricing'],
  ['alibaba', 'https://www.alibabacloud.com/help/en/model-studio/models'],
  ['qwen', 'https://www.alibabacloud.com/help/en/model-studio/models'],
  ['minimax', 'https://platform.minimax.io/docs/pricing/overview'],
  ['cohere', 'https://cohere.com/pricing'],
  ['meta', 'https://www.llama.com/models/'],
  ['meta ai', 'https://www.llama.com/models/'],
  ['mistral', 'https://mistral.ai/pricing'],
  ['mistralai', 'https://mistral.ai/pricing'],
  ['mistral ai', 'https://mistral.ai/pricing'],
  ['moonshotai', 'https://platform.moonshot.ai/docs/pricing/chat'],
  ['moonshot', 'https://platform.moonshot.ai/docs/pricing/chat'],
  ['moonshot ai', 'https://platform.moonshot.ai/docs/pricing/chat'],
]);


export const MODEL_DEV_TO_OPENROUTER_PROVIDER: ReadonlyMap<string, string> = new Map([
  ['openai', 'openai'],
  ['anthropic', 'anthropic'],
  ['google', 'google'],
  ['deepseek', 'deepseek'],
  ['xai', 'x-ai'],
  ['zai', 'z-ai'],
  ['alibaba', 'qwen'],
  ['minimax', 'minimax'],
  ['cohere', 'cohere'],
  ['meta', 'meta'],
  ['mistral', 'mistralai'],
  ['moonshotai', 'moonshotai'],
]);


export const OWN_FAMILY_SLUG_PATTERNS: ReadonlyMap<string, RegExp> = new Map([
  ['openai', /^(gpt-|o[13456]|codex)/i],
  ['anthropic', /^claude-/i],
  ['google', /^(gemini-|gemma-|nano-banana)/i],
  ['deepseek', /^deepseek-/i],
  ['x-ai', /^grok-/i],
  ['z-ai', /^glm-/i],
  ['qwen', /^qwen/i],
  ['minimax', /^minimax-/i],
  ['cohere', /^(command|transcribe)/i],
  ['meta', /^(llama|muse)/i],
  ['mistralai', /^(mistral|mixtral|codestral|devstral|magistral|pixtral|ministral)/i],
  ['moonshotai', /^kimi-/i],
]);


export const UNSAFE_MODEL_SLUG_RE = /[\x00-\x1f\x7f\u0085\u2028\u2029\s]/;


export const MAX_CATALOG_JSON_BYTES = 16 * 1024 * 1024;

export const MAX_ZIP_DOWNLOAD_BYTES = 25 * 1024 * 1024;

export const MAX_ZIP_ENTRY_BYTES = 20 * 1024 * 1024;

export const MAX_ZIP_TOTAL_BYTES = 32 * 1024 * 1024;


export interface ExtractZipOptions {
  maxEntryBytes?: number;
  maxTotalBytes?: number;
}


function createAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  return new DOMException(
    typeof signal.reason === 'string' ? signal.reason : 'The operation was aborted.',
    'AbortError'
  );
}


export async function readResponseBufferWithLimit(
  response: Response,
  maxBytes: number,
  signal?: AbortSignal,
  label = 'Response'
): Promise<Buffer> {
  if (signal?.aborted) {
    await response.body?.cancel().catch(() => {});
    throw createAbortError(signal);
  }

  const contentLengthHeader = response.headers?.get('content-length') ?? null;
  if (contentLengthHeader !== null && contentLengthHeader.trim() !== '') {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      await response.body?.cancel().catch(() => {});
      throw new Error(
        `${label} Content-Length (${contentLength} bytes) exceeds limit of ${maxBytes} bytes`
      );
    }
  }

  if (response.body) {
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;

    let onAbort: (() => void) | null = null;
    let abortPromise: Promise<never> | null = null;

    if (signal) {
      abortPromise = new Promise<never>((_resolve, reject) => {
        onAbort = () => {
          const err = createAbortError(signal);
          reject(err);
          reader.cancel(err).catch(() => {});
        };
        if (signal.aborted) {
          onAbort();
        } else {
          signal.addEventListener('abort', onAbort, { once: true });
        }
      });
      abortPromise.catch(() => {});
    }

    try {
      while (true) {
        const { done, value } = abortPromise
          ? await Promise.race([reader.read(), abortPromise])
          : await reader.read();
        if (signal?.aborted) {
          throw createAbortError(signal);
        }
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`${label} size exceeds limit of ${maxBytes} bytes`);
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort);
      }
      reader.releaseLock();
    }
    return Buffer.concat(chunks, total);
  }

  let onAbort: (() => void) | null = null;
  let abortPromise: Promise<never> | null = null;
  if (signal) {
    abortPromise = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(createAbortError(signal));
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
    abortPromise.catch(() => {});
  }

  try {
    if (typeof response.arrayBuffer === 'function') {
      const ab = abortPromise
        ? await Promise.race([response.arrayBuffer(), abortPromise])
        : await response.arrayBuffer();
      if (signal?.aborted) {
        throw createAbortError(signal);
      }
      if (ab.byteLength > maxBytes) {
        throw new Error(
          `${label} size (${ab.byteLength} bytes) exceeds limit of ${maxBytes} bytes`
        );
      }
      return Buffer.from(ab);
    }

    const raw = abortPromise
      ? await Promise.race([response.text(), abortPromise])
      : await response.text();
    if (signal?.aborted) {
      throw createAbortError(signal);
    }
    const byteLength = Buffer.byteLength(raw, 'utf8');
    if (byteLength > maxBytes) {
      throw new Error(
        `${label} size (${byteLength} bytes) exceeds limit of ${maxBytes} bytes`
      );
    }
    return Buffer.from(raw, 'utf8');
  } finally {
    if (signal && onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}


export function extractZipFiles(
  buf: Buffer,
  wanted: string[],
  options: ExtractZipOptions = {}
): Record<string, string> {
  const maxEntryBytes = options.maxEntryBytes ?? MAX_ZIP_ENTRY_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? MAX_ZIP_TOTAL_BYTES;
  const out: Record<string, string> = {};
  const wantedSet = new Set(wanted);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) {
    throw new Error('ZIP End-of-Central-Directory signature not found');
  }
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const cdCount = buf.readUInt16LE(eocd + 10);
  if (cdOffset > eocd || cdOffset > buf.length) {
    throw new Error(`ZIP central directory offset (${cdOffset}) is out of bounds`);
  }
  let p = cdOffset;
  let totalExtractedBytes = 0;
  for (let i = 0; i < cdCount; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) {
      throw new Error(`ZIP central directory entry ${i} is out of bounds or invalid`);
    }
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const nextOffset = p + 46 + nameLen + extraLen + commentLen;
    if (nextOffset > buf.length) {
      throw new Error(`ZIP central directory entry ${i} exceeds archive bounds`);
    }
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p = nextOffset;
    if (!wantedSet.has(name)) continue;

    if (localOffset + 30 > buf.length) {
      throw new Error(
        `ZIP local file header offset (${localOffset}) for "${name}" is out of bounds`
      );
    }
    if (buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(
        `ZIP local file header signature invalid for "${name}" at offset ${localOffset}`
      );
    }
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    if (dataStart > buf.length || compSize > buf.length - dataStart) {
      throw new Error(`ZIP entry data range for "${name}" exceeds archive bounds`);
    }

    const remainingBytes = maxTotalBytes - totalExtractedBytes;
    const entryLimit = Math.min(maxEntryBytes, remainingBytes);
    if (uncompSize > maxEntryBytes) {
      throw new Error(
        `ZIP entry "${name}" uncompressed size (${uncompSize} bytes) exceeds per-entry limit of ${maxEntryBytes} bytes`
      );
    }
    if (uncompSize > remainingBytes) {
      throw new Error(
        `ZIP entry "${name}" uncompressed size (${uncompSize} bytes) exceeds total extraction limit of ${maxTotalBytes} bytes`
      );
    }

    const comp = buf.subarray(dataStart, dataStart + compSize);
    let raw: Buffer | null = null;
    if (method === 8) {
      try {
        raw = inflateRawSync(comp, { maxOutputLength: Math.max(1, entryLimit) });
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError) {
          throw new Error(
            `ZIP entry "${name}" decompressed size exceeds limit of ${entryLimit} bytes`
          );
        }
        throw err;
      }
      if (raw.length > entryLimit) {
        throw new Error(
          `ZIP entry "${name}" decompressed size (${raw.length} bytes) exceeds limit of ${entryLimit} bytes`
        );
      }
    } else if (method === 0) {
      if (comp.length > maxEntryBytes) {
        throw new Error(
          `ZIP entry "${name}" stored size (${comp.length} bytes) exceeds per-entry limit of ${maxEntryBytes} bytes`
        );
      }
      if (comp.length > remainingBytes) {
        throw new Error(
          `ZIP entry "${name}" stored size (${comp.length} bytes) exceeds total extraction limit of ${maxTotalBytes} bytes`
        );
      }
      raw = comp;
    }

    if (raw) {
      totalExtractedBytes += raw.length;
      out[name] = raw.toString('utf8');
    }
  }
  return out;
}


export interface ConditionalFetchMeta {
  status: number;
  durationMs: number;
  downloadedBytes: number;
  notModified: boolean;
  fromCache: boolean;
}

export interface ConditionalFetchOptions {
  cacheDir?: string;
}


export type PrefetchedJsonResult<T = unknown> =
  | { ok: true; data: T; meta?: ConditionalFetchMeta }
  | { ok: false; failure: SourceFailure };


export type PrefetchedEpochZipResult =
  | { ok: true; buffer: Buffer; meta?: ConditionalFetchMeta }
  | { ok: false; failure: SourceFailure };


export type PrefetchedCatalogsResult = [
  PrefetchedJsonResult<Record<string, { models?: Record<string, Record<string, unknown>> }>>,
  PrefetchedJsonResult<{ data?: Record<string, unknown>[] }>,
  PrefetchedJsonResult<Record<string, Record<string, unknown>>>,
  PrefetchedJsonResult<{ data?: Record<string, unknown>[] }>,
  PrefetchedJsonResult<Array<{ id?: string; models?: Array<Record<string, unknown>> }>>,
];


export async function prefetchJsonIsolated<T>(
  source: string,
  url: string,
  fetchFn: FetchFn,
  timeoutMs: number,
  headers?: Record<string, string>,
  hostPolicy: HostPolicy = firstPartyHostPolicy
): Promise<PrefetchedJsonResult<T>> {
  return fetchIsolatedJson<T>(source, url, fetchFn, timeoutMs, headers, undefined, hostPolicy);
}


export async function prefetchEpochZip(
  fetchFn: FetchFn,
  timeoutMs: number,
  options?: ConditionalFetchOptions
): Promise<PrefetchedEpochZipResult> {
  const res = await fetchConditionalParsed(
    'tier1-epoch-benchmarks',
    EPOCH_ZIP_URL,
    fetchFn,
    timeoutMs,
    MAX_ZIP_DOWNLOAD_BYTES,
    EPOCH_HOST_POLICY,
    {},
    'ZIP response',
    (buf) => buf,
    options?.cacheDir,
    'tier1-epoch-benchmarks'
  );
  if (!res.ok) return res;
  return { ok: true, buffer: res.data, meta: res.meta };
}


export type PrefetchedFallbackFeedResult =
  | { ok: true; data: string }
  | { ok: false; failure: SourceFailure };


export type PrefetchedPublicFallbackBenchmarksResult = {
  sweUrl: string;
  liveUrl: string | null;
  arenaUrl: string | null;
  sweRes: PrefetchedFallbackFeedResult;
  liveRes: PrefetchedFallbackFeedResult | null;
  arenaRes: PrefetchedFallbackFeedResult | null;
};


export type FallbackBenchmarkPrefetchHandle = {
  promise: Promise<PrefetchedPublicFallbackBenchmarksResult>;
  abort: () => void;
};


function getConfiguredFallbackFeedUrls(): {
  sweUrl: string;
  liveUrl: string | null;
  arenaUrl: string | null;
} {
  const sweUrl = (process.env.SWEBENCH_LEADERBOARD_URL ?? '').trim() || SWEBENCH_LEADERBOARD_URL;
  const liveUrl = (process.env.LIVEBENCH_TABLE_URL ?? '').trim() || null;
  const arenaUrl = (process.env.ARENA_LEADERBOARD_URL ?? '').trim() || null;
  return { sweUrl, liveUrl, arenaUrl };
}


export function prefetchPublicFallbackBenchmarks(
  fetchFn: FetchFn,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<PrefetchedPublicFallbackBenchmarksResult> {
  const { sweUrl, liveUrl, arenaUrl } = getConfiguredFallbackFeedUrls();

  const fetchFeedText = (
    sourceId: string,
    url: string,
    hostPolicy: HostPolicy,
    headers: Record<string, string>
  ): Promise<PrefetchedFallbackFeedResult> =>
    fetchIsolatedWithReader(
      sourceId,
      url,
      fetchFn,
      timeoutMs,
      async (response, readSignal) => {
        const buf = await readResponseBufferWithLimit(
          response,
          MAX_CATALOG_JSON_BYTES,
          readSignal,
          'Benchmark feed'
        );
        return new TextDecoder('utf-8').decode(buf);
      },
      hostPolicy,
      headers,
      signal
    );

  return Promise.all([
    fetchFeedText('tier1-swebench', sweUrl, SWEBENCH_HOST_POLICY, {
      Accept: 'text/html,application/json',
    }),
    liveUrl
      ? fetchFeedText('tier1-livebench', liveUrl, LIVEBENCH_HOST_POLICY, {
          Accept: 'text/csv,application/json',
        })
      : Promise.resolve(null),
    arenaUrl
      ? fetchFeedText('tier1-arena', arenaUrl, ARENA_HOST_POLICY, {
          Accept: 'application/json,text/csv',
        })
      : Promise.resolve(null),
  ]).then(([sweRes, liveRes, arenaRes]) => ({
    sweUrl,
    liveUrl,
    arenaUrl,
    sweRes,
    liveRes,
    arenaRes,
  }));
}


export function prefetchStructuredCatalogs(
  fetchFn: FetchFn,
  timeoutMs: number,
  options?: ConditionalFetchOptions
): Promise<PrefetchedCatalogsResult> {
  const fetchCatalog = <T>(
    source: string,
    url: string,
    hostPolicy: HostPolicy
  ): Promise<PrefetchedJsonResult<T>> =>
    fetchConditionalParsed<T>(
      source,
      url,
      fetchFn,
      timeoutMs,
      MAX_CATALOG_JSON_BYTES,
      hostPolicy,
      { Accept: 'application/json' },
      'JSON response',
      (buf) => JSON.parse(new TextDecoder('utf-8').decode(buf)) as T,
      options?.cacheDir,
      source
    );

  return Promise.all([
    fetchCatalog<Record<string, { models?: Record<string, Record<string, unknown>> }>>('tier1-modelsdev', MODELS_DEV_URL, MODELS_DEV_HOST_POLICY),
    fetchCatalog<{ data?: Record<string, unknown>[] }>('tier1-openrouter', OPENROUTER_URL, OPENROUTER_HOST_POLICY),
    fetchCatalog<Record<string, Record<string, unknown>>>('tier1-litellm', LITELLM_URL, RAW_GITHUB_HOST_POLICY),
    fetchCatalog<{ data?: Record<string, unknown>[] }>('tier1-vercel-gateway', VERCEL_GATEWAY_URL, VERCEL_GATEWAY_HOST_POLICY),
    fetchCatalog<Array<{ id?: string; models?: Array<Record<string, unknown>> }>>('tier1-genai-prices', GENAI_PRICES_URL, RAW_GITHUB_HOST_POLICY),
  ]);
}


interface ConditionalCacheEntry {
  body: Buffer;
  etag: string | null;
  lastModified: string | null;
}

interface ConditionalCacheMetaFile {
  url: string;
  etag: string | null;
  lastModified: string | null;
}

interface FetchedBodyPayload {
  status: number;
  etag: string | null;
  lastModified: string | null;
  body: Buffer | null;
}

function readConditionalCacheEntry(
  cacheDir: string,
  cacheKey: string,
  url: string,
  maxBytes: number
): ConditionalCacheEntry | null {
  try {
    const metaRaw = JSON.parse(
      readFileSync(resolve(cacheDir, `${cacheKey}.meta.json`), 'utf-8')
    ) as Partial<ConditionalCacheMetaFile> | null;
    if (!metaRaw || metaRaw.url !== url) return null;
    const etag = typeof metaRaw.etag === 'string' && metaRaw.etag !== '' ? metaRaw.etag : null;
    const lastModified =
      typeof metaRaw.lastModified === 'string' && metaRaw.lastModified !== ''
        ? metaRaw.lastModified
        : null;
    if (!etag && !lastModified) return null;
    const body = readFileSync(resolve(cacheDir, `${cacheKey}.body`));
    if (body.byteLength === 0 || body.byteLength > maxBytes) return null;
    return { body, etag, lastModified };
  } catch {
    return null;
  }
}

function writeFileAtomicSync(targetPath: string, content: Buffer | string): void {
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmpPath, content);
    renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Ignore temp cleanup failure.
    }
    throw err;
  }
}

function persistConditionalCacheEntry(
  cacheDir: string,
  cacheKey: string,
  meta: ConditionalCacheMetaFile,
  body: Buffer
): void {
  try {
    const bodyPath = resolve(cacheDir, `${cacheKey}.body`);
    const metaPath = resolve(cacheDir, `${cacheKey}.meta.json`);
    if (!meta.etag && !meta.lastModified) {
      rmSync(bodyPath, { force: true });
      rmSync(metaPath, { force: true });
      return;
    }
    mkdirSync(cacheDir, { recursive: true });
    writeFileAtomicSync(bodyPath, body);
    writeFileAtomicSync(
      metaPath,
      JSON.stringify({ url: meta.url, etag: meta.etag, lastModified: meta.lastModified })
    );
  } catch {
    // Cache persistence is best-effort and must never fail a sync run.
  }
}

async function fetchConditionalParsed<T>(
  source: string,
  url: string,
  fetchFn: FetchFn,
  timeoutMs: number,
  maxBytes: number,
  hostPolicy: HostPolicy,
  headers: Record<string, string>,
  label: string,
  parse: (buf: Buffer) => T,
  cacheDir?: string,
  cacheKey?: string
): Promise<{ ok: true; data: T; meta: ConditionalFetchMeta } | { ok: false; failure: SourceFailure }> {
  const startedAt = performance.now();
  const elapsedMs = () => Math.round((performance.now() - startedAt) * 100) / 100;
  const cached =
    cacheDir && cacheKey
      ? readConditionalCacheEntry(cacheDir, cacheKey, url, maxBytes)
      : null;

  const runOnce = (conditional: boolean) => {
    const conditionalHeaders: Record<string, string> = {};
    if (conditional && cached) {
      if (cached.etag) conditionalHeaders['If-None-Match'] = cached.etag;
      else if (cached.lastModified) conditionalHeaders['If-Modified-Since'] = cached.lastModified;
    }
    return fetchIsolatedWithReader<FetchedBodyPayload>(
      source,
      url,
      fetchFn,
      timeoutMs,
      async (response, signal) => {
        if (response.status === 304) {
          return {
            status: 304,
            etag: response.headers.get('etag'),
            lastModified: response.headers.get('last-modified'),
            body: null,
          };
        }
        const body = await readResponseBufferWithLimit(response, maxBytes, signal, label);
        return {
          status: response.status,
          etag: response.headers.get('etag'),
          lastModified: response.headers.get('last-modified'),
          body,
        };
      },
      hostPolicy,
      { ...headers, ...conditionalHeaders },
      undefined,
      { allowNotModified: true }
    );
  };

  const finishFresh = (
    payload: FetchedBodyPayload
  ): { ok: true; data: T; meta: ConditionalFetchMeta } | { ok: false; failure: SourceFailure } => {
    if (!payload.body) {
      return {
        ok: false,
        failure: { source, url, error: `${label} returned empty body (HTTP ${payload.status})` },
      };
    }
    let data: T;
    try {
      data = parse(payload.body);
    } catch (err) {
      return {
        ok: false,
        failure: { source, url, error: err instanceof Error ? err.message : String(err) },
      };
    }
    if (cacheDir && cacheKey) {
      persistConditionalCacheEntry(
        cacheDir,
        cacheKey,
        { url, etag: payload.etag, lastModified: payload.lastModified },
        payload.body
      );
    }
    return {
      ok: true,
      data,
      meta: {
        status: payload.status,
        durationMs: elapsedMs(),
        downloadedBytes: payload.body.byteLength,
        notModified: false,
        fromCache: false,
      },
    };
  };

  const first = await runOnce(Boolean(cached && (cached.etag || cached.lastModified)));
  if (!first.ok) return first;

  if (first.data.status === 304) {
    if (cached) {
      try {
        const data = parse(cached.body);
        return {
          ok: true,
          data,
          meta: {
            status: 304,
            durationMs: elapsedMs(),
            downloadedBytes: 0,
            notModified: true,
            fromCache: true,
          },
        };
      } catch {
        // Corrupted cached JSON body: fall back to unconditional refetch.
      }
    }
    const retry = await runOnce(false);
    if (!retry.ok) return retry;
    return finishFresh(retry.data);
  }

  return finishFresh(first.data);
}


export function officialSourceForProvider(provider: string): string | null {
  const key = provider.trim().toLowerCase();
  return PROVIDER_OFFICIAL_SOURCE_URLS.get(key) ?? null;
}


export function loadFingerprints(rootDir: string): SourceFingerprintMap {
  const path = resolve(rootDir, 'data/source-fingerprints.json');
  if (!existsSync(path)) return {};
  try {
    const raw = JSON.parse(readFileSync(path, 'utf-8'));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      return raw as SourceFingerprintMap;
    }
    return {};
  } catch {
    return {};
  }
}


export type CachedDocFetchResult =
  | {
      ok: true;
      changed: boolean;
      text: string | null;
      pendingFingerprint?: SourceFingerprint;
      unchangedFingerprint?: SourceFingerprint;
    }
  | { ok: false; error: string };


export type DocFetchResult =
  | {
      ok: true;
      changed: boolean;
      text: string | null;
      pendingFingerprint?: SourceFingerprint;
      unchangedFingerprint?: SourceFingerprint;
    }
  | { ok: false; failure: SourceFailure };


export interface DocFetchCache {
  fetch(url: string, options?: { returnTextOnUnchanged?: boolean }): Promise<CachedDocFetchResult>;
  fetchForSource(
    source: string,
    url: string,
    options?: { returnTextOnUnchanged?: boolean }
  ): Promise<DocFetchResult>;
  prefetch(
    urls: readonly string[],
    concurrency: number,
    options?: { retryUrls?: ReadonlySet<string> }
  ): Promise<void>;
}


export async function fetchDocumentWithFingerprintSnapshot(
  url: string,
  prev: SourceFingerprint | undefined,
  fetchFn: FetchFn,
  timeoutMs: number,
  nowIso: string,
  options?: { returnTextOnUnchanged?: boolean }
): Promise<CachedDocFetchResult> {
  const returnTextOnUnchanged = Boolean(options?.returnTextOnUnchanged);
  const headers: Record<string, string> = { 'User-Agent': 'ValueRateAI-Sync/1.0' };
  if (!returnTextOnUnchanged) {
    if (prev?.etag) headers['If-None-Match'] = prev.etag;
    if (prev?.lastModified) headers['If-Modified-Since'] = prev.lastModified;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    let html: string;
    try {
      response = await safeFetch(url, {
        fetchFn,
        signal: controller.signal,
        headers,
        hostPolicy: firstPartyHostPolicy,
      });
      if (response.status === 304) {
        return {
          ok: true,
          changed: false,
          text: null,
          unchangedFingerprint:
            prev && prev.lastCheckedAt !== nowIso ? { ...prev, lastCheckedAt: nowIso } : undefined,
        };
      }
      if (!response.ok) {
        return {
          ok: false,
          error: `HTTP ${response.status} ${response.statusText}`,
        };
      }
      html = await readBoundedResponseText(response, undefined, controller.signal);
    } finally {
      clearTimeout(timer);
    }

    const text = normalizeHtmlToText(html, 60000);
    const contentHash = hashNormalizedContent(text);
    const etag = response.headers.get('etag');
    const lastModified = response.headers.get('last-modified');
    if (prev?.contentHash === contentHash) {
      return {
        ok: true,
        changed: false,
        text,
        pendingFingerprint: {
          etag: etag ?? prev.etag ?? null,
          lastModified: lastModified ?? prev.lastModified ?? null,
          contentHash,
          lastCheckedAt: nowIso,
        },
        unchangedFingerprint: prev.lastCheckedAt !== nowIso ? { ...prev, lastCheckedAt: nowIso } : undefined,
      };
    }
    return {
      ok: true,
      changed: true,
      text,
      pendingFingerprint: {
        etag: etag ?? prev?.etag ?? null,
        lastModified: lastModified ?? prev?.lastModified ?? null,
        contentHash,
        lastCheckedAt: nowIso,
      },
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}


export function createDocFetchCache(
  initialFingerprints: SourceFingerprintMap,
  fetchFn: FetchFn,
  timeoutMs: number,
  nowIso: string,
  concurrency: number
): DocFetchCache {
  const snapshot: SourceFingerprintMap = JSON.parse(JSON.stringify(initialFingerprints));
  const limiter = createConcurrencyLimiter(concurrency);
  const entries = new Map<string, Promise<CachedDocFetchResult>>();
  const unconditionalUrls = new Set<string>();

  const fetch = (
    url: string,
    options?: { returnTextOnUnchanged?: boolean }
  ): Promise<CachedDocFetchResult> => {
    const returnTextOnUnchanged = Boolean(options?.returnTextOnUnchanged);
    const basePromise = entries.get(url);

    if (!returnTextOnUnchanged) {
      if (basePromise) return basePromise;
      const promise = limiter.run(() =>
        fetchDocumentWithFingerprintSnapshot(url, snapshot[url], fetchFn, timeoutMs, nowIso, {
          returnTextOnUnchanged: false,
        })
      );
      entries.set(url, promise);
      return promise;
    }

    if (!basePromise) {
      const promise = limiter.run(() =>
        fetchDocumentWithFingerprintSnapshot(url, snapshot[url], fetchFn, timeoutMs, nowIso, {
          returnTextOnUnchanged: true,
        })
      );
      entries.set(url, promise);
      unconditionalUrls.add(url);
      return promise;
    }

    if (unconditionalUrls.has(url)) {
      return basePromise;
    }

    const retryKey = `${url}::retry`;
    const existingRetry = entries.get(retryKey);
    if (existingRetry) return existingRetry;

    // 기본 캐시가 HTTP 304(본문 없음)인 경우에만 조건부 헤더 없는 폴백 GET을 1회 수행한다
    const retryPromise = basePromise.then((baseRes) => {
      if (!baseRes.ok || baseRes.changed || baseRes.text !== null) {
        return baseRes;
      }
      return limiter.run(() =>
        fetchDocumentWithFingerprintSnapshot(url, snapshot[url], fetchFn, timeoutMs, nowIso, {
          returnTextOnUnchanged: true,
        })
      );
    });
    entries.set(retryKey, retryPromise);
    return retryPromise;
  };

  return {
    fetch,
    async fetchForSource(
      source: string,
      url: string,
      options?: { returnTextOnUnchanged?: boolean }
    ): Promise<DocFetchResult> {
      const res = await fetch(url, options);
      if (!res.ok) {
        return {
          ok: false,
          failure: { source, url, error: res.error },
        };
      }
      return res;
    },
    async prefetch(
      urls: readonly string[],
      prefetchConcurrency: number,
      options?: { retryUrls?: ReadonlySet<string> }
    ): Promise<void> {
      const retryUrls = options?.retryUrls;
      await mapWithConcurrency(urls, prefetchConcurrency, (url) =>
        fetch(url, retryUrls?.has(url) ? { returnTextOnUnchanged: true } : undefined)
      );
    },
  };
}


export async function fetchIsolatedWithReader<T>(
  source: string,
  url: string,
  fetchFn: FetchFn,
  timeoutMs: number,
  readBody: (response: Response, signal: AbortSignal) => Promise<T>,
  hostPolicy: HostPolicy = firstPartyHostPolicy,
  headers?: Record<string, string>,
  externalSignal?: AbortSignal,
  options?: { allowNotModified?: boolean }
): Promise<{ ok: true; data: T } | { ok: false; failure: SourceFailure }> {
  try {
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort(externalSignal?.reason);
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort(externalSignal.reason);
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const timer = controller.signal.aborted
      ? null
      : setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await safeFetch(url, {
        fetchFn,
        signal: controller.signal,
        headers: { 'User-Agent': 'ValueRateAI-Sync/1.0', ...(headers ?? {}) },
        hostPolicy,
      });
      if (!response.ok && !(options?.allowNotModified && response.status === 304)) {
        await response.body?.cancel().catch(() => {});
        return {
          ok: false,
          failure: { source, url, error: `HTTP ${response.status} ${response.statusText}` },
        };
      }
      const data = await readBody(response, controller.signal);
      return { ok: true, data };
    } finally {
      if (timer !== null) clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  } catch (err) {
    return {
      ok: false,
      failure: {
        source,
        url,
        error: err instanceof Error ? err.message : String(err),
      },
    };
  }
}


export async function fetchIsolatedBuffer(
  source: string,
  url: string,
  fetchFn: FetchFn,
  timeoutMs: number,
  maxBytes: number,
  hostPolicy: HostPolicy = firstPartyHostPolicy,
  headers?: Record<string, string>,
  label = 'Response'
): Promise<{ ok: true; data: Buffer } | { ok: false; failure: SourceFailure }> {
  return fetchIsolatedWithReader(
    source,
    url,
    fetchFn,
    timeoutMs,
    (response, signal) => readResponseBufferWithLimit(response, maxBytes, signal, label),
    hostPolicy,
    headers
  );
}


export async function fetchIsolatedJson<T = unknown>(
  source: string,
  url: string,
  fetchFn: FetchFn,
  timeoutMs: number,
  headers?: Record<string, string>,
  maxBytes = MAX_CATALOG_JSON_BYTES,
  hostPolicy: HostPolicy = firstPartyHostPolicy
): Promise<{ ok: true; data: T } | { ok: false; failure: SourceFailure }> {
  return fetchIsolatedWithReader(
    source,
    url,
    fetchFn,
    timeoutMs,
    async (response, signal) => {
      const buf = await readResponseBufferWithLimit(
        response,
        maxBytes,
        signal,
        'JSON response'
      );
      return JSON.parse(new TextDecoder('utf-8').decode(buf)) as T;
    },
    hostPolicy,
    headers
  );
}


export function loadDatasets(rootDir: string) {
  const plans = PlansDatasetSchema.parse(
    JSON.parse(readFileSync(resolve(rootDir, 'data/plans.json'), 'utf-8'))
  );
  const models = ModelsDatasetSchema.parse(
    JSON.parse(readFileSync(resolve(rootDir, 'data/models.json'), 'utf-8'))
  );
  const briefings = BriefingsDatasetSchema.parse(
    JSON.parse(readFileSync(resolve(rootDir, 'data/briefings.json'), 'utf-8'))
  );
  const presetsPath = resolve(rootDir, 'data/task-presets.json');
  const presets = existsSync(presetsPath)
    ? TaskPresetsDatasetSchema.parse(JSON.parse(readFileSync(presetsPath, 'utf-8')))
    : [];
  return { plans, models, briefings, presets };
}

