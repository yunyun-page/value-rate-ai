/**
 * ValueRate AI — 일일 동기화 파이프라인 (GitHub Actions daily-sync)
 *
 * Tier 1: 제조사 공식 모델 단가·컨텍스트·단종 여부 (공식 모델 카탈로그/문서)
 * Tier 2: 화이트리스트 공식 /pricing 및 한도 안내 페이지 → LLM Structured Output으로
 *         구독 요금제(PlanSchema) 검증·갱신
 *
 * 안전장치:
 * - 개별 소스 실패(403/429/타임아웃)는 기존 데이터를 유지하고 실패 로그만 기록한다 (실패 격리).
 * - 가격 50% 이상 급변 / 전체 항목 30% 이상 동시 변경 / retired 전환 / 구독료·한도 급변 시
 *   자동 커밋을 중단하고(requiresReview) Diff 요약을 리포트 파일로 남긴다.
 * - 문서에서 확인되지 않은 수치는 추측하지 않고 null을 유지한다.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { z } from 'zod';
import {
  BriefingsDatasetSchema,
  ModelsDatasetSchema,
  PlansDatasetSchema,
  PlanDocExtractionSchema,
  isFirstPartyUrl,
  isFreeApiModelId,
  normalizeProviderName,
  type Briefing,
  type Model,
  type Plan,
} from '../shared/schema';
import {
  ModelDocExtractionBatchSchema,
  PlanDocExtractionBatchSchema,
  buildModelExtractionPrompt,
  buildPlanExtractionPrompt,
  collectModelExpectedValues,
  collectPlanExpectedValues,
  resolveUpdatedUnitNote,
  verifyExtractedQuote,
} from '../shared/doc-extraction';
import { createEvidenceQuoteVerifier, type EvidenceQuoteVerifier } from '../shared/evidence';
import { normalizeHtmlToText, readBoundedResponseText } from '../shared/html';
import { filterOwnedModelsForUrl } from '../shared/ownership';
import { getModelAuditUrlsForProvider } from '../shared/audit-registry';
import { expectedNativeUnitForModality } from '../shared/pricing';
import {
  buildCatalogProvenance,
  buildFirstPartyDocProvenance,
  formatProvenanceSummaryLine,
  summarizePricingProvenance,
  type CatalogSourceId,
  type ProvenanceCounts,
} from '../shared/provenance';
import {
  createDomainHostPolicy,
  createExactOriginPolicy,
  firstPartyHostPolicy,
  safeFetch,
  type HostPolicy,
} from '../shared/safe-fetch';
import {
  DEFAULT_HTTP_CONCURRENCY,
  createConcurrencyLimiter,
  mapWithConcurrency,
} from './concurrency';
import { GeminiClient, type GeminiJsonResult, type GeminiUsageSummary } from './gemini-client';

export {
  createEvidenceQuoteVerifier,
  normalizeEvidenceText,
  verifyEvidenceQuote,
} from '../shared/evidence';

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface SourceFailure {
  source: string;
  url: string;
  error: string;
}

export interface PriceJump {
  modelId: string;
  field: 'inputPer1M' | 'outputPer1M' | 'cachedInputPer1M' | 'nativePricing.rateUsd';
  before: number | null;
  after: number | null;
  changePercent: number | null;
}

export interface PlanPriceJump {
  planId: string;
  field?:
    | 'monthlyPriceUsd'
    | 'annualMonthlyPriceUsd'
    | 'monthlyCreditAllowanceUsd'
    | 'overageCreditMultiplier';
  before: number | null;
  after: number | null;
  changePercent: number | null;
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

interface UnverifiedQuoteRetryTracker {
  state: UnverifiedQuoteRetryState;
  changed: boolean;
}

function loadUnverifiedQuoteRetryState(rootDir: string): UnverifiedQuoteRetryState {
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

function getUnverifiedQuoteRetryStatus(
  tracker: UnverifiedQuoteRetryTracker,
  url: string,
  contentHash: string,
  cap: number
): { attempts: number; capped: boolean } {
  const rec = tracker.state[url];
  if (!rec || rec.contentHash !== contentHash) {
    return { attempts: 0, capped: false };
  }
  return { attempts: rec.attempts, capped: cap > 0 && rec.attempts >= cap };
}

function recordUnverifiedQuoteAttempt(
  tracker: UnverifiedQuoteRetryTracker,
  url: string,
  contentHash: string,
  nowIso: string
): number {
  const prev = tracker.state[url];
  const attempts = prev && prev.contentHash === contentHash ? prev.attempts + 1 : 1;
  tracker.state[url] = { contentHash, attempts, lastAttemptAt: nowIso };
  tracker.changed = true;
  return attempts;
}

function clearUnverifiedQuoteRetry(tracker: UnverifiedQuoteRetryTracker, url: string): void {
  if (Object.prototype.hasOwnProperty.call(tracker.state, url)) {
    delete tracker.state[url];
    tracker.changed = true;
  }
}

export interface PriceConflict {
  modelId: string;
  name: string;
  modelsDevPrice: { inputPer1M: number; outputPer1M: number };
  altSource: string;
  altPrice: { inputPer1M: number; outputPer1M: number };
  blocking?: boolean;
}

export interface SyncReport {
  dryRun: boolean;
  ranAt: string;
  failures: SourceFailure[];
  priceJumps: PriceJump[];
  planPriceJumps: PlanPriceJump[];
  quotaChanges: string[];
  retiredTransitions: string[];
  changedCount: number;
  totalCount: number;
  requiresReview: boolean;
  reviewReasons: string[];
  addedModelIds: string[];
  updatedModelIds: string[];
  updatedPlanIds: string[];
  tier2Notes: string[];
  provenanceCounts?: ProvenanceCounts;
  priceConflictsCount?: number;
  priceConflicts?: PriceConflict[];
  informationalPriceConflictsCount?: number;
  informationalPriceConflicts?: PriceConflict[];
  geminiUsage?: GeminiUsageSummary;
}

export const DEFAULT_TIER1_UNCHANGED_RETRY_CAP = 5;
export const DEFAULT_UNVERIFIED_QUOTE_RETRY_CAP = 3;

export interface RunSyncOptions {
  dryRun?: boolean;
  offline?: boolean;
  fetchFn?: FetchFn;
  now?: Date;
  plans?: Plan[];
  models?: Model[];
  briefings?: Briefing[];
  fingerprints?: SourceFingerprintMap;
  geminiClient?: GeminiClient;
  rootDir?: string;
  timeoutMs?: number;
  concurrency?: number;
  maxTier1UnchangedRetries?: number;
  maxUnverifiedQuoteRetries?: number;
}

/**
 * Artificial Analysis 공식 Data API 수집 (벤치마크 + 주요 모델 공식 단가)
 * API 키(ARTIFICIAL_ANALYSIS_API_KEY)가 설정된 경우에만 호출해 401 실패 로그를 방지한다.
 */
const AA_URL = 'https://artificialanalysis.ai/api/v2/language/models';
const EPOCH_ZIP_URL = 'https://epoch.ai/data/benchmark_data.zip';
const EPOCH_SOURCE_URL = 'https://epoch.ai/data/eci';
const MODELS_DEV_URL = 'https://models.dev/api.json';
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/models';
const LITELLM_URL = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const VERCEL_GATEWAY_URL = 'https://ai-gateway.vercel.sh/v1/models';
const GENAI_PRICES_URL = 'https://raw.githubusercontent.com/pydantic/genai-prices/main/prices/data.json';

const AA_HOST_POLICY = createExactOriginPolicy('https://artificialanalysis.ai');
const EPOCH_HOST_POLICY = createDomainHostPolicy(['epoch.ai'], { allowSubdomains: true });
const MODELS_DEV_HOST_POLICY = createDomainHostPolicy(['models.dev'], { allowSubdomains: true });
const OPENROUTER_HOST_POLICY = createDomainHostPolicy(['openrouter.ai'], { allowSubdomains: true });
const RAW_GITHUB_HOST_POLICY = createDomainHostPolicy(['raw.githubusercontent.com'], { allowSubdomains: false });
const VERCEL_GATEWAY_HOST_POLICY = createDomainHostPolicy(['ai-gateway.vercel.sh'], { allowSubdomains: false });

const SummaryEnrichmentSchema = z.object({
  summary: z.string().min(10).max(320),
  highlights: z.array(z.string().min(2).max(40)).min(1).max(4),
});

const BatchSummaryEnrichmentRawSchema = z.union([
  z.record(z.string(), z.unknown()),
  z.array(z.unknown()),
]);

const FinalReviewSchema = z.object({
  approved: z.boolean(),
  issues: z.array(z.string()).default([]),
});

export function hashNormalizedContent(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function normalizeLiteLlmProvider(raw: string): string | null {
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

function normalizeVercelProvider(raw: string): string | null {
  const p = raw.trim().toLowerCase();
  if (p === 'alibaba' || p === 'qwen') return 'qwen';
  if (p === 'xai' || p === 'x-ai') return 'x-ai';
  if (p === 'zai' || p === 'z-ai') return 'z-ai';
  if (p === 'mistral' || p === 'mistralai') return 'mistralai';
  if (p === 'moonshot' || p === 'moonshotai') return 'moonshotai';
  if (OWN_FAMILY_SLUG_PATTERNS[p]) return p;
  return null;
}

interface LiteLlmEnrichment {
  canonicalId: string;
  key: string;
  inputPer1M: number | null;
  outputPer1M: number | null;
  cachedInputPer1M: number | null;
  batchDiscountPercent: number | null;
  longContextThreshold: number | null;
  longContextInputPer1M: number | null;
  longContextCachedInputPer1M: number | null;
  longContextOutputPer1M: number | null;
  score: number;
}

interface GenAiPricesEntry {
  canonicalId: string;
  key: string;
  inputPer1M: number | null;
  outputPer1M: number | null;
  cachedInputPer1M: number | null;
  longContextThreshold: number | null;
  longContextInputPer1M: number | null;
  longContextCachedInputPer1M: number | null;
  longContextOutputPer1M: number | null;
}

const CODING_BENCHES = [
  'FrontierSWE',
  'FrontierCode',
  'MirrorCode',
  'Terminal Bench',
  'Aider polyglot',
  'GSO-Bench',
  'APEX-Agents',
] as const;

const REASONING_BENCHES = [
  'GPQA diamond',
  'OTIS Mock AIME 2024-2025',
  'FrontierMath-Tiers-1-3-v2-Private',
  'FrontierMath-Tier-4-v2-Private',
  'ARC-AGI-2',
  'CritPt v2',
  'SimpleBench',
  'HLE',
] as const;

const LAB_PREFIXES = [
  'openai',
  'anthropic',
  'google deepmind',
  'google',
  'meta ai',
  'meta',
  'deepseek',
  'spacexsi',
  'xai',
  'x ai',
  'z ai',
  'zai',
  'alibaba',
  'qwen',
  'minimax',
  'mistral ai',
  'mistralai',
  'mistral',
  'cohere',
  'moonshot',
  'moonshotai',
] as const;

const FIRST_PARTY_MODEL_DEV_PROVIDERS = [
  'openai',
  'anthropic',
  'google',
  'deepseek',
  'xai',
  'zai',
  'alibaba',
  'minimax',
  'cohere',
  'meta',
  'mistral',
  'moonshotai',
] as const;

const PROVIDER_OFFICIAL_SOURCE_URLS: Record<string, string> = {
  openai: 'https://platform.openai.com/docs/pricing',
  anthropic: 'https://www.anthropic.com/pricing',
  google: 'https://ai.google.dev/gemini-api/docs/pricing',
  'google deepmind': 'https://ai.google.dev/gemini-api/docs/pricing',
  deepseek: 'https://api-docs.deepseek.com/quick_start/pricing',
  xai: 'https://docs.x.ai/docs/models',
  'x-ai': 'https://docs.x.ai/docs/models',
  zai: 'https://docs.z.ai/guides/overview/pricing',
  'z-ai': 'https://docs.z.ai/guides/overview/pricing',
  'z.ai': 'https://docs.z.ai/guides/overview/pricing',
  alibaba: 'https://www.alibabacloud.com/help/en/model-studio/models',
  qwen: 'https://www.alibabacloud.com/help/en/model-studio/models',
  minimax: 'https://platform.minimax.io/docs/pricing/overview',
  cohere: 'https://cohere.com/pricing',
  meta: 'https://www.llama.com/models/',
  'meta ai': 'https://www.llama.com/models/',
  mistral: 'https://mistral.ai/pricing',
  mistralai: 'https://mistral.ai/pricing',
  'mistral ai': 'https://mistral.ai/pricing',
  moonshotai: 'https://platform.moonshot.ai/docs/pricing/chat',
  moonshot: 'https://platform.moonshot.ai/docs/pricing/chat',
  'moonshot ai': 'https://platform.moonshot.ai/docs/pricing/chat',
};

const MODEL_DEV_TO_OPENROUTER_PROVIDER: Record<string, string> = {
  openai: 'openai',
  anthropic: 'anthropic',
  google: 'google',
  deepseek: 'deepseek',
  xai: 'x-ai',
  zai: 'z-ai',
  alibaba: 'qwen',
  minimax: 'minimax',
  cohere: 'cohere',
  meta: 'meta',
  mistral: 'mistralai',
  moonshotai: 'moonshotai',
};

const OWN_FAMILY_SLUG_PATTERNS: Record<string, RegExp> = {
  openai: /^(gpt-|o[13456]|codex)/i,
  anthropic: /^claude-/i,
  google: /^(gemini-|gemma-|nano-banana)/i,
  deepseek: /^deepseek-/i,
  'x-ai': /^grok-/i,
  'z-ai': /^glm-/i,
  qwen: /^qwen/i,
  minimax: /^minimax-/i,
  cohere: /^(command|transcribe)/i,
  meta: /^(llama|muse)/i,
  mistralai: /^(mistral|mixtral|codestral|devstral|magistral|pixtral|ministral)/i,
  moonshotai: /^kimi-/i,
};

export function isOwnFamilyModelSlug(canonicalProvider: string, slug: string): boolean {
  const re = OWN_FAMILY_SLUG_PATTERNS[canonicalProvider.toLowerCase()];
  return re ? re.test(slug) : false;
}

const BENCHMARK_ALIASES: Record<string, string> = {
  'nano banana 3': 'gemini nano banana 3',
  'gemini nano banana 3': 'nano banana 3',
  'glm 5 3 flash': 'glm 5 3 flash',
  'muse ember 1 1': 'muse ember 1 1',
  'qwen3 8 max': 'qwen 3 8 max',
  'qwen 3 8 max': 'qwen3 8 max',
};

export interface EpochBenchmarkEntry {
  displayName: string;
  key: string;
  eci: number | null;
  date: string | null;
  org: string | null;
  general: number | null;
  coding: number | null;
  reasoning: number | null;
}

export interface CatalogPricingEntry {
  canonicalId: string;
  provider: string;
  modelSlug: string;
  name: string;
  key: string;
  inputPer1M: number | null;
  cachedInputPer1M: number | null;
  outputPer1M: number | null;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  reasoning: boolean;
  releaseDate: string | null;
  outputsText: boolean;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function roundPrice(v: number): number {
  return Math.round(v * 1_000_000) / 1_000_000;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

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

export function parseCsvLine(line: string): string[] {
  const res: string[] = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (inQ && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQ = !inQ;
      }
    } else if (c === ',' && !inQ) {
      res.push(cur);
      cur = '';
    } else {
      cur += c;
    }
  }
  res.push(cur);
  return res;
}

/**
 * 엄격한 모델 키 정규화:
 * - 콜론(:) 앞의 제공사 접두어 제거
 * - 선행 연구소/제조사 이름 제거
 * - 구두점/버전 점을 공백으로 통일
 * - `:free`, `(free)` 제거
 * - pro/mini/lite/flash/nano/economy 등 티어 접미사는 절대 제거하지 않음
 */
export function normalizeBenchmarkKey(raw: string): string {
  let s = raw.toLowerCase().trim();
  const colonIdx = s.indexOf(':');
  if (colonIdx > 0 && colonIdx < 40 && !s.startsWith('http')) {
    const after = s.slice(colonIdx + 1).trim();
    if (after && !/^(free|batch|tee|exacto|extended)$/i.test(after)) {
      s = after;
    }
  }
  s = s.replace(/:(free|batch|tee|exacto|extended)\b/g, ' ');
  s = s.replace(/\(free\)/g, ' ');
  s = s.replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
  for (const prefix of LAB_PREFIXES) {
    if (s.startsWith(`${prefix} `) && s.length > prefix.length + 2) {
      s = s.slice(prefix.length + 1).trim();
      break;
    }
  }
  return s;
}

function stripDateStampSuffix(key: string): string {
  return key.replace(/\s+\d{4}$/, '').replace(/\s+preview$/, '').trim();
}

export function lookupBenchmarkEntry(
  index: Map<string, EpochBenchmarkEntry>,
  model: Pick<Model, 'name' | 'apiModelId' | 'id'>
): EpochBenchmarkEntry | null {
  const candidates = [
    normalizeBenchmarkKey(model.name),
    normalizeBenchmarkKey(model.apiModelId.split('/').pop() ?? model.apiModelId),
  ];
  for (const c of candidates) {
    if (!c) continue;
    const direct = index.get(c);
    if (direct) return direct;
    const alias = BENCHMARK_ALIASES[c];
    if (alias && index.has(alias)) return index.get(alias)!;
    const stripped = stripDateStampSuffix(c);
    if (stripped !== c && index.has(stripped)) return index.get(stripped)!;
  }
  return null;
}

export function parseEpochBenchmarkData(
  eciCsv: string,
  processedCsv: string
): Map<string, EpochBenchmarkEntry> {
  const entriesByDisplay = new Map<string, EpochBenchmarkEntry>();

  const eciLines = eciCsv.trim().split(/\r?\n/);
  for (const line of eciLines.slice(1)) {
    if (!line.trim()) continue;
    const cols = parseCsvLine(line);
    const displayName = (cols[1] || cols[0] || '').trim();
    const eci = Number(cols[2]);
    if (!displayName || !Number.isFinite(eci)) continue;
    const date = (cols[5] || '').trim() || null;
    const org = (cols[6] || '').trim() || null;
    const key = normalizeBenchmarkKey(displayName);
    const general = round1(clamp((eci - 110) * (100 / 70), 0, 100));
    entriesByDisplay.set(displayName, {
      displayName,
      key,
      eci,
      date,
      org,
      general,
      coding: null,
      reasoning: null,
    });
  }

  const benchMax = new Map<string, number>();
  const modelScores = new Map<string, Map<string, number>>();
  const procLines = processedCsv.trim().split(/\r?\n/);
  for (const line of procLines.slice(1)) {
    if (!line.trim()) continue;
    const cols = parseCsvLine(line);
    const perf = Number(cols[2]);
    const bench = (cols[3] || '').trim();
    const modelName = (cols[7] || cols[5] || '').trim();
    if (!bench || !modelName || !Number.isFinite(perf) || perf < 0) continue;
    const curMax = benchMax.get(bench) ?? 0;
    if (perf > curMax) benchMax.set(bench, perf);
    let mMap = modelScores.get(modelName);
    if (!mMap) {
      mMap = new Map<string, number>();
      modelScores.set(modelName, mMap);
    }
    const prev = mMap.get(bench);
    if (prev === undefined || perf > prev) mMap.set(bench, perf);
  }

  const avgNormalized = (mMap: Map<string, number>, benches: readonly string[]): number | null => {
    const vals: number[] = [];
    for (const b of benches) {
      const perf = mMap.get(b);
      const maxB = benchMax.get(b);
      if (perf !== undefined && maxB !== undefined && maxB > 0) {
        vals.push(Math.min(100, (perf / maxB) * 95));
      }
    }
    if (vals.length === 0) return null;
    return round1(vals.reduce((sum, v) => sum + v, 0) / vals.length);
  };

  for (const [modelName, mMap] of modelScores) {
    const coding = avgNormalized(mMap, CODING_BENCHES);
    const reasoning = avgNormalized(mMap, REASONING_BENCHES);
    if (coding === null && reasoning === null) continue;
    const existing = entriesByDisplay.get(modelName);
    if (existing) {
      existing.coding = coding;
      existing.reasoning = reasoning;
    } else {
      entriesByDisplay.set(modelName, {
        displayName: modelName,
        key: normalizeBenchmarkKey(modelName),
        eci: null,
        date: null,
        org: null,
        general: null,
        coding,
        reasoning,
      });
    }
  }

  const index = new Map<string, EpochBenchmarkEntry>();
  for (const entry of entriesByDisplay.values()) {
    const keys = [entry.key, stripDateStampSuffix(entry.key)];
    for (const k of keys) {
      if (!k) continue;
      const prev = index.get(k);
      if (!prev) {
        index.set(k, entry);
      } else {
        // Keep the entry with more information (or higher/newer ECI if equal)
        const prevScore =
          (prev.general !== null ? 2 : 0) +
          (prev.coding !== null ? 1 : 0) +
          (prev.reasoning !== null ? 1 : 0);
        const curScore =
          (entry.general !== null ? 2 : 0) +
          (entry.coding !== null ? 1 : 0) +
          (entry.reasoning !== null ? 1 : 0);
        if (curScore > prevScore || (curScore === prevScore && (entry.date ?? '') > (prev.date ?? ''))) {
          index.set(k, entry);
        }
      }
    }
  }
  return index;
}

type PrefetchedJsonResult<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; failure: SourceFailure };

type PrefetchedEpochZipResult =
  | { ok: true; buffer: Buffer }
  | { ok: false; failure: SourceFailure };

type PrefetchedCatalogsResult = [
  PrefetchedJsonResult<Record<string, { models?: Record<string, Record<string, unknown>> }>>,
  PrefetchedJsonResult<{ data?: Record<string, unknown>[] }>,
  PrefetchedJsonResult<Record<string, Record<string, unknown>>>,
  PrefetchedJsonResult<{ data?: Record<string, unknown>[] }>,
  PrefetchedJsonResult<Array<{ id?: string; models?: Array<Record<string, unknown>> }>>,
];

async function prefetchJsonIsolated<T>(
  source: string,
  url: string,
  fetchFn: FetchFn,
  timeoutMs: number,
  headers?: Record<string, string>,
  hostPolicy: HostPolicy = firstPartyHostPolicy
): Promise<PrefetchedJsonResult<T>> {
  return fetchIsolatedJson<T>(source, url, fetchFn, timeoutMs, headers, undefined, hostPolicy);
}

async function prefetchEpochZip(
  fetchFn: FetchFn,
  timeoutMs: number
): Promise<PrefetchedEpochZipResult> {
  const res = await fetchIsolatedBuffer(
    'tier1-epoch-benchmarks',
    EPOCH_ZIP_URL,
    fetchFn,
    timeoutMs,
    MAX_ZIP_DOWNLOAD_BYTES,
    EPOCH_HOST_POLICY,
    undefined,
    'ZIP response'
  );
  if (!res.ok) return res;
  return { ok: true, buffer: res.data };
}

function prefetchStructuredCatalogs(
  fetchFn: FetchFn,
  timeoutMs: number
): Promise<PrefetchedCatalogsResult> {
  return Promise.all([
    prefetchJsonIsolated<Record<string, { models?: Record<string, Record<string, unknown>> }>>('tier1-modelsdev', MODELS_DEV_URL, fetchFn, timeoutMs, { Accept: 'application/json' }, MODELS_DEV_HOST_POLICY),
    prefetchJsonIsolated<{ data?: Record<string, unknown>[] }>('tier1-openrouter', OPENROUTER_URL, fetchFn, timeoutMs, { Accept: 'application/json' }, OPENROUTER_HOST_POLICY),
    prefetchJsonIsolated<Record<string, Record<string, unknown>>>('tier1-litellm', LITELLM_URL, fetchFn, timeoutMs, { Accept: 'application/json' }, RAW_GITHUB_HOST_POLICY),
    prefetchJsonIsolated<{ data?: Record<string, unknown>[] }>('tier1-vercel-gateway', VERCEL_GATEWAY_URL, fetchFn, timeoutMs, { Accept: 'application/json' }, VERCEL_GATEWAY_HOST_POLICY),
    prefetchJsonIsolated<Array<{ id?: string; models?: Array<Record<string, unknown>> }>>('tier1-genai-prices', GENAI_PRICES_URL, fetchFn, timeoutMs, { Accept: 'application/json' }, RAW_GITHUB_HOST_POLICY),
  ]);
}

async function runEpochBenchmarks(
  models: Model[],
  fetchFn: FetchFn,
  timeoutMs: number,
  failures: SourceFailure[],
  notes: string[],
  nowIso: string,
  updatedModelIds: string[],
  prefetchedZip?: Promise<PrefetchedEpochZipResult>
): Promise<Map<string, EpochBenchmarkEntry>> {
  const empty = new Map<string, EpochBenchmarkEntry>();
  const zipRes = await (prefetchedZip ?? prefetchEpochZip(fetchFn, timeoutMs));
  if (!zipRes.ok) {
    failures.push(zipRes.failure);
    return empty;
  }
  let index: Map<string, EpochBenchmarkEntry>;
  try {
    const extracted = extractZipFiles(zipRes.buffer, [
      'epoch_capabilities_index/eci_scores.csv',
      'epoch_capabilities_index/processed_data_for_eci.csv',
    ]);
    const eciCsv = extracted['epoch_capabilities_index/eci_scores.csv'];
    const procCsv = extracted['epoch_capabilities_index/processed_data_for_eci.csv'];
    if (!eciCsv || !procCsv) {
      notes.push('Epoch AI ZIP 내부 필수 CSV 누락 (격리)');
      return empty;
    }
    index = parseEpochBenchmarkData(eciCsv, procCsv);
  } catch (err) {
    failures.push({
      source: 'tier1-epoch-benchmarks',
      url: EPOCH_ZIP_URL,
      error: err instanceof Error ? err.message : String(err),
    });
    return empty;
  }

  let matchedCount = 0;
  for (const model of models) {
    const hit = lookupBenchmarkEntry(index, model);
    if (!hit) continue;
    matchedCount++;
    let changed = false;
    const b = model.benchmarks;
    const diffOrFill = (cur: number | null, next: number | null): boolean =>
      next !== null && (cur === null || Math.abs(cur - next) >= 0.1);
    if (diffOrFill(b.general, hit.general)) {
      b.general = hit.general;
      changed = true;
    }
    if (diffOrFill(b.coding, hit.coding)) {
      b.coding = hit.coding;
      changed = true;
    }
    if (diffOrFill(b.reasoning, hit.reasoning)) {
      b.reasoning = hit.reasoning;
      changed = true;
    }
    if ((b.general !== null || b.coding !== null || b.reasoning !== null) && b.sourceUrl !== EPOCH_SOURCE_URL) {
      b.sourceUrl = EPOCH_SOURCE_URL;
      changed = true;
    }
    if (changed) {
      model.lastVerifiedAt = nowIso;
      if (!updatedModelIds.includes(model.id)) updatedModelIds.push(model.id);
    }
  }
  notes.push(`Epoch AI Benchmarking Hub 동기화 완료 (모델 매칭 ${matchedCount}/${models.length}개)`);
  return index;
}

export function isDerivativeModelSlug(slug: string): boolean {
  return /(:free|:batch|:tee|:exacto|:extended|-healthcare|-legal|-preview-|-exp-|-thinking|-instruct|-highspeed|-decision-|-fast$|-live-|-duplex-|-audio|-tts|-realtime|-transcribe|-image|-search|-deep-research|-vision|-chat-latest|-latest|-202\d{5}|-\d{4}-\d{2}-\d{2}|-\d{4}(?:-|$)|-batch$|-tee$|-exacto$)/i.test(slug);
}

export function meetsDynamicAutoAddCriteria(params: {
  canonicalProvider: string;
  slug: string;
  outputsText: boolean;
  inputPer1M: number | null;
  outputPer1M: number | null;
  releaseDate: string | null;
  epochHit: EpochBenchmarkEntry | null;
  epochCutoffDate: string;
  releaseCutoffDate: string;
}): boolean {
  if (!isOwnFamilyModelSlug(params.canonicalProvider, params.slug)) return false;
  if (isDerivativeModelSlug(params.slug)) return false;
  if (!params.outputsText) return false;
  if (params.inputPer1M === null || params.outputPer1M === null) return false;
  if (params.inputPer1M <= 0 || params.outputPer1M <= 0) return false;
  if (officialSourceForProvider(params.canonicalProvider) === null) return false;

  const hasRecentEpoch =
    params.epochHit !== null &&
    params.epochHit.eci !== null &&
    params.epochHit.eci >= 150 &&
    (params.epochHit.date ?? params.releaseDate ?? '') >= params.epochCutoffDate;

  const isBrandNewRelease =
    params.releaseDate !== null && params.releaseDate >= params.releaseCutoffDate;

  return hasRecentEpoch || isBrandNewRelease;
}

function isWithinTolerance(a: number, b: number, pct = 0.1): boolean {
  if (a === 0 && b === 0) return true;
  const max = Math.max(Math.abs(a), Math.abs(b));
  if (max === 0) return true;
  return Math.abs(a - b) / max <= pct;
}

function officialSourceForProvider(provider: string): string | null {
  const key = provider.trim().toLowerCase();
  return PROVIDER_OFFICIAL_SOURCE_URLS[key] ?? null;
}

function inferTier(general: number | null, inputPer1M: number | null): Model['performanceTier'] {
  if ((general !== null && general >= 85) || (inputPer1M !== null && inputPer1M >= 3)) {
    return 'frontier';
  }
  if (inputPer1M !== null && inputPer1M <= 0.35) {
    return 'economy';
  }
  return 'balanced';
}

function toDisplayName(raw: string): string {
  return raw.includes(':') ? raw.split(':').slice(1).join(':').trim() : raw.trim();
}

interface StructuredCatalogResult {
  descriptions: Map<string, string>;
  priceConflicts: PriceConflict[];
  informationalPriceConflicts: PriceConflict[];
}

async function runStructuredPricingCatalogs(
  models: Model[],
  epochIndex: Map<string, EpochBenchmarkEntry>,
  fetchFn: FetchFn,
  timeoutMs: number,
  failures: SourceFailure[],
  notes: string[],
  now: Date,
  nowIso: string,
  addedModelIds: string[],
  updatedModelIds: string[],
  verifiedModelIds: string[],
  prefetchedCatalogs?: Promise<PrefetchedCatalogsResult>
): Promise<StructuredCatalogResult> {
  const [mdRes, orRes, lmRes, vgRes, gpRes] = await (
    prefetchedCatalogs ?? prefetchStructuredCatalogs(fetchFn, timeoutMs)
  );

  const mdEntries = new Map<string, CatalogPricingEntry>();
  const mdByKey = new Map<string, CatalogPricingEntry>();
  if (!mdRes.ok) {
    failures.push(mdRes.failure);
  } else {
    try {
      const payload = mdRes.data;
      for (const provId of FIRST_PARTY_MODEL_DEV_PROVIDERS) {
        const prov = payload?.[provId];
        if (!prov?.models) continue;
        const canonicalProv = MODEL_DEV_TO_OPENROUTER_PROVIDER[provId] ?? provId;
        for (const [mid, raw] of Object.entries(prov.models)) {
          if (!isOwnFamilyModelSlug(canonicalProv, mid)) continue;
          if (isDerivativeModelSlug(mid)) continue;
          const cost = (raw.cost ?? {}) as Record<string, unknown>;
          const limit = (raw.limit ?? {}) as Record<string, unknown>;
          const input = pickNumber(cost, ['input']);
          const output = pickNumber(cost, ['output']);
          const cached = pickNumber(cost, ['cache_read']);
          const contextWindow = pickNumber(limit, ['context']);
          const maxOutputTokens = pickNumber(limit, ['output']);
          const name = String(raw.name ?? mid);
          const canonicalId = `${canonicalProv}/${mid}`.toLowerCase();
          const releaseDate =
            typeof raw.release_date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(raw.release_date)
              ? raw.release_date.slice(0, 10)
              : null;
          const modOut = (raw.modalities as { output?: unknown } | undefined)?.output;
          const outputsText = !Array.isArray(modOut) || modOut.includes('text');
          const entry: CatalogPricingEntry = {
            canonicalId,
            provider: provId,
            modelSlug: mid.toLowerCase(),
            name,
            key: normalizeBenchmarkKey(name),
            inputPer1M: input !== null ? roundPrice(input) : null,
            cachedInputPer1M: cached !== null ? roundPrice(cached) : null,
            outputPer1M: output !== null ? roundPrice(output) : null,
            contextWindow: contextWindow !== null && contextWindow > 0 ? Math.round(contextWindow) : null,
            maxOutputTokens: maxOutputTokens !== null && maxOutputTokens > 0 ? Math.round(maxOutputTokens) : null,
            reasoning: Boolean(raw.reasoning),
            releaseDate,
            outputsText,
          };
          mdEntries.set(canonicalId, entry);
          const slugKey = normalizeBenchmarkKey(mid);
          if (entry.key && !mdByKey.has(entry.key)) mdByKey.set(entry.key, entry);
          if (slugKey && !mdByKey.has(slugKey)) mdByKey.set(slugKey, entry);
        }
      }
      notes.push(`models.dev 공개 카탈로그 수집 완료 (제조사 항목 ${mdEntries.size}개)`);
    } catch (err) {
      failures.push({
        source: 'tier1-modelsdev',
        url: MODELS_DEV_URL,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const orEntries = new Map<string, CatalogPricingEntry>();
  const orByKey = new Map<string, CatalogPricingEntry>();
  if (!orRes.ok) {
    failures.push(orRes.failure);
  } else {
    try {
      const payload = orRes.data;
      const list = Array.isArray(payload?.data) ? payload.data : [];
      for (const raw of list) {
        const id = String(raw.id ?? '').toLowerCase();
        if (!id || id.startsWith('~') || isDerivativeModelSlug(id)) continue;
        const pricing = (raw.pricing ?? {}) as Record<string, unknown>;
        const rawPrompt = pickNumber(pricing, ['prompt']);
        const rawCompletion = pickNumber(pricing, ['completion']);
        const rawCache = pickNumber(pricing, ['input_cache_read']);
        const input = rawPrompt !== null && rawPrompt >= 0 ? roundPrice(rawPrompt * 1_000_000) : null;
        const output = rawCompletion !== null && rawCompletion >= 0 ? roundPrice(rawCompletion * 1_000_000) : null;
        const cached = rawCache !== null && rawCache >= 0 ? roundPrice(rawCache * 1_000_000) : null;
        const contextWindow = pickNumber(raw, ['context_length']);
        const topProvider = (raw.top_provider ?? {}) as Record<string, unknown>;
        const maxOutputTokens = pickNumber(topProvider, ['max_completion_tokens']);
        const [prov = 'unknown', ...rest] = id.split('/');
        const slug = rest.join('/');
        const name = String(raw.name ?? id);
        const key = normalizeBenchmarkKey(name);
        const releaseDate =
          typeof raw.created === 'number' && Number.isFinite(raw.created) && raw.created > 0
            ? new Date(raw.created * 1000).toISOString().slice(0, 10)
            : null;
        const arch = (raw.architecture ?? {}) as Record<string, unknown>;
        const outMods = Array.isArray(arch.output_modalities) ? arch.output_modalities : null;
        const modStr = typeof arch.modality === 'string' ? arch.modality : '';
        const outputsText = outMods
          ? outMods.includes('text')
          : !modStr || modStr.includes('->text') || modStr.endsWith('text');
        const entry: CatalogPricingEntry = {
          canonicalId: id,
          provider: prov,
          modelSlug: slug,
          name,
          key,
          inputPer1M: input,
          cachedInputPer1M: cached,
          outputPer1M: output,
          contextWindow: contextWindow !== null && contextWindow > 0 ? Math.round(contextWindow) : null,
          maxOutputTokens: maxOutputTokens !== null && maxOutputTokens > 0 ? Math.round(maxOutputTokens) : null,
          reasoning: Array.isArray(raw.supported_parameters)
            ? raw.supported_parameters.includes('reasoning')
            : false,
          releaseDate,
          outputsText,
        };
        orEntries.set(id, entry);
        const slugKey = normalizeBenchmarkKey(slug);
        if (key && !orByKey.has(key)) orByKey.set(key, entry);
        if (slugKey && !orByKey.has(slugKey)) orByKey.set(slugKey, entry);
      }
      notes.push(`OpenRouter 공개 카탈로그 수집 완료 (항목 ${orEntries.size}개)`);
    } catch (err) {
      failures.push({
        source: 'tier1-openrouter',
        url: OPENROUTER_URL,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const lmById = new Map<string, LiteLlmEnrichment>();
  const lmByKey = new Map<string, LiteLlmEnrichment>();
  if (!lmRes.ok) {
    failures.push(lmRes.failure);
  } else {
    try {
      const payload = lmRes.data;
      for (const [rawKey, raw] of Object.entries(payload ?? {})) {
        if (!raw || typeof raw !== 'object') continue;
        const prov = normalizeLiteLlmProvider(String(raw.litellm_provider ?? ''));
        if (!prov) continue;
        const slug = (rawKey.includes('/') ? rawKey.split('/').pop()! : rawKey).toLowerCase();
        if (!isOwnFamilyModelSlug(prov, slug) || isDerivativeModelSlug(slug)) continue;
        const rawIn = pickNumber(raw, ['input_cost_per_token']);
        const rawOut = pickNumber(raw, ['output_cost_per_token']);
        const rawCache = pickNumber(raw, ['cache_read_input_token_cost']);
        const rawBatch = pickNumber(raw, ['input_cost_per_token_batches']);
        const rawAbove200k = pickNumber(raw, ['input_cost_per_token_above_200k_tokens']);
        const rawOutAbove200k = pickNumber(raw, ['output_cost_per_token_above_200k_tokens']);
        const rawCacheAbove200k = pickNumber(raw, ['cache_read_input_token_cost_above_200k_tokens']);
        let batchDiscountPercent: number | null = null;
        if (rawIn !== null && rawIn > 0 && rawBatch !== null && rawBatch > 0 && rawBatch < rawIn) {
          const pct = Math.round((1 - rawBatch / rawIn) * 100);
          if (pct >= 1 && pct <= 95) batchDiscountPercent = pct;
        }
        const longContextThreshold = rawAbove200k !== null && rawAbove200k > 0 ? 200_000 : null;
        const longContextInputPer1M =
          longContextThreshold !== null && rawAbove200k !== null && rawAbove200k >= 0
            ? roundPrice(rawAbove200k * 1_000_000)
            : null;
        const longContextOutputPer1M =
          longContextThreshold !== null && rawOutAbove200k !== null && rawOutAbove200k >= 0
            ? roundPrice(rawOutAbove200k * 1_000_000)
            : null;
        const longContextCachedInputPer1M =
          longContextThreshold !== null && rawCacheAbove200k !== null && rawCacheAbove200k >= 0
            ? roundPrice(rawCacheAbove200k * 1_000_000)
            : null;
        const canonicalId = `${prov}/${slug}`;
        const key = normalizeBenchmarkKey(slug);
        const directScore =
          (batchDiscountPercent !== null ? 2 : 0) +
          (longContextThreshold !== null ? 2 : 0) +
          (/^(openai|anthropic|gemini|deepseek|xai|mistral|cohere)$/i.test(String(raw.litellm_provider ?? '')) ? 3 : 0);
        const entry: LiteLlmEnrichment = {
          canonicalId,
          key,
          inputPer1M: rawIn !== null && rawIn >= 0 ? roundPrice(rawIn * 1_000_000) : null,
          outputPer1M: rawOut !== null && rawOut >= 0 ? roundPrice(rawOut * 1_000_000) : null,
          cachedInputPer1M: rawCache !== null && rawCache >= 0 ? roundPrice(rawCache * 1_000_000) : null,
          batchDiscountPercent,
          longContextThreshold,
          longContextInputPer1M,
          longContextCachedInputPer1M,
          longContextOutputPer1M,
          score: directScore,
        };
        const prevId = lmById.get(canonicalId);
        if (!prevId || entry.score > prevId.score) lmById.set(canonicalId, entry);
        if (key) {
          const prevKey = lmByKey.get(key);
          if (!prevKey || entry.score > prevKey.score) lmByKey.set(key, entry);
        }
      }
      notes.push(`LiteLLM 가격/할증 카탈로그 수집 완료 (1차 항목 ${lmById.size}개)`);
    } catch (err) {
      failures.push({
        source: 'tier1-litellm',
        url: LITELLM_URL,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const vgEntries = new Map<string, CatalogPricingEntry>();
  const vgByKey = new Map<string, CatalogPricingEntry>();
  const descriptions = new Map<string, string>();
  if (!vgRes.ok) {
    failures.push(vgRes.failure);
  } else {
    try {
      const payload = vgRes.data;
      const list = Array.isArray(payload?.data) ? payload.data : [];
      for (const raw of list) {
        const rawId = String(raw.id ?? '').toLowerCase();
        const [rawProv = '', ...rest] = rawId.split('/');
        const slug = rest.join('/');
        const canonicalProv = normalizeVercelProvider(String(raw.owned_by ?? rawProv)) ?? normalizeVercelProvider(rawProv);
        if (!canonicalProv || !slug) continue;
        if (!isOwnFamilyModelSlug(canonicalProv, slug) || isDerivativeModelSlug(slug)) continue;
        const pricing = (raw.pricing ?? {}) as Record<string, unknown>;
        const rawIn = pickNumber(pricing, ['input']);
        const rawOut = pickNumber(pricing, ['output']);
        const rawCache = pickNumber(pricing, ['input_cache_read']);
        const contextWindow = pickNumber(raw, ['context_window']);
        const maxOutputTokens = pickNumber(raw, ['max_tokens']);
        const name = String(raw.name ?? slug);
        const key = normalizeBenchmarkKey(name);
        const ts = pickNumber(raw, ['released', 'created']);
        const releaseDate = ts !== null && ts > 0 ? new Date(ts * 1000).toISOString().slice(0, 10) : null;
        const outMods = (raw.modalities as { output?: unknown } | undefined)?.output;
        const outputsText = !Array.isArray(outMods) || outMods.includes('text');
        const tags = Array.isArray(raw.tags) ? raw.tags.map(String) : [];
        const canonicalId = `${canonicalProv}/${slug}`;
        const entry: CatalogPricingEntry = {
          canonicalId,
          provider: canonicalProv,
          modelSlug: slug,
          name,
          key,
          inputPer1M: rawIn !== null && rawIn >= 0 ? roundPrice(rawIn * 1_000_000) : null,
          cachedInputPer1M: rawCache !== null && rawCache >= 0 ? roundPrice(rawCache * 1_000_000) : null,
          outputPer1M: rawOut !== null && rawOut >= 0 ? roundPrice(rawOut * 1_000_000) : null,
          contextWindow: contextWindow !== null && contextWindow > 0 ? Math.round(contextWindow) : null,
          maxOutputTokens: maxOutputTokens !== null && maxOutputTokens > 0 ? Math.round(maxOutputTokens) : null,
          reasoning: tags.includes('reasoning'),
          releaseDate,
          outputsText,
        };
        vgEntries.set(canonicalId, entry);
        const slugKey = normalizeBenchmarkKey(slug);
        if (key && !vgByKey.has(key)) vgByKey.set(key, entry);
        if (slugKey && !vgByKey.has(slugKey)) vgByKey.set(slugKey, entry);
        if (typeof raw.description === 'string' && raw.description.trim()) {
          descriptions.set(canonicalId, raw.description.trim());
          if (key && !descriptions.has(key)) descriptions.set(key, raw.description.trim());
        }
      }
      notes.push(`Vercel AI Gateway 수집 완료 (1차 항목 ${vgEntries.size}개)`);
    } catch (err) {
      failures.push({
        source: 'tier1-vercel-gateway',
        url: VERCEL_GATEWAY_URL,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const gpById = new Map<string, GenAiPricesEntry>();
  const gpByKey = new Map<string, GenAiPricesEntry>();
  if (!gpRes.ok) {
    failures.push(gpRes.failure);
  } else {
    try {
      const payload = gpRes.data;
      if (Array.isArray(payload)) {
        for (const provObj of payload) {
          const canonicalProv = normalizeVercelProvider(String(provObj?.id ?? ''));
          if (!canonicalProv || !Array.isArray(provObj?.models)) continue;
          for (const raw of provObj.models) {
            const slug = String(raw.id ?? '').toLowerCase();
            if (!slug || !isOwnFamilyModelSlug(canonicalProv, slug) || isDerivativeModelSlug(slug)) continue;
            const prices = (raw.prices ?? {}) as Record<string, unknown>;
            const readMtok = (v: unknown): { base: number | null; tierStart: number | null; tierPrice: number | null } => {
              if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
                return { base: v, tierStart: null, tierPrice: null };
              }
              if (v && typeof v === 'object') {
                const obj = v as { base?: unknown; tiers?: Array<{ start?: unknown; price?: unknown }> };
                const base = typeof obj.base === 'number' && Number.isFinite(obj.base) ? obj.base : null;
                const firstTier = Array.isArray(obj.tiers) ? obj.tiers[0] : null;
                const startRaw = firstTier?.start ?? null;
                const priceRaw = firstTier?.price ?? null;
                const tierStart = typeof startRaw === 'number' && Number.isFinite(startRaw) && startRaw > 0 ? Math.round(startRaw) : null;
                const tierPrice = typeof priceRaw === 'number' && Number.isFinite(priceRaw) && priceRaw >= 0 ? roundPrice(priceRaw) : null;
                return { base, tierStart, tierPrice };
              }
              return { base: null, tierStart: null, tierPrice: null };
            };
            const inp = readMtok(prices.input_mtok);
            const out = readMtok(prices.output_mtok);
            const cache = readMtok(prices.cache_read_mtok);
            const canonicalId = `${canonicalProv}/${slug}`;
            const key = normalizeBenchmarkKey(String(raw.name ?? slug));
            const entry: GenAiPricesEntry = {
              canonicalId,
              key,
              inputPer1M: inp.base !== null ? roundPrice(inp.base) : null,
              outputPer1M: out.base !== null ? roundPrice(out.base) : null,
              cachedInputPer1M: cache.base !== null ? roundPrice(cache.base) : null,
              longContextThreshold: inp.tierStart,
              longContextInputPer1M: inp.tierStart !== null ? inp.tierPrice : null,
              longContextCachedInputPer1M: inp.tierStart !== null ? cache.tierPrice : null,
              longContextOutputPer1M: inp.tierStart !== null ? out.tierPrice : null,
            };
            gpById.set(canonicalId, entry);
            if (key && !gpByKey.has(key)) gpByKey.set(key, entry);
          }
        }
      }
      notes.push(`pydantic/genai-prices 수집 완료 (1차 항목 ${gpById.size}개)`);
    } catch (err) {
      failures.push({
        source: 'tier1-genai-prices',
        url: GENAI_PRICES_URL,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const findEntry = (
    byId: Map<string, CatalogPricingEntry>,
    byKey: Map<string, CatalogPricingEntry>,
    model: Pick<Model, 'apiModelId' | 'name'>
  ): CatalogPricingEntry | null => {
    const cleanApi = model.apiModelId.toLowerCase().replace(/:free$/i, '');
    if (byId.has(cleanApi)) return byId.get(cleanApi)!;
    const altDash = cleanApi.replace(/\./g, '-');
    if (byId.has(altDash)) return byId.get(altDash)!;
    const nameKey = normalizeBenchmarkKey(model.name);
    if (nameKey && byKey.has(nameKey)) return byKey.get(nameKey)!;
    const alias = BENCHMARK_ALIASES[nameKey];
    if (alias && byKey.has(alias)) return byKey.get(alias)!;
    const slugKey = normalizeBenchmarkKey(cleanApi.split('/').pop() ?? cleanApi);
    if (slugKey && byKey.has(slugKey)) return byKey.get(slugKey)!;
    return null;
  };

  const findGeneric = <T,>(
    byId: Map<string, T>,
    byKey: Map<string, T>,
    model: Pick<Model, 'apiModelId' | 'name'>
  ): T | null => {
    const cleanApi = model.apiModelId.toLowerCase().replace(/:free$/i, '');
    if (byId.has(cleanApi)) return byId.get(cleanApi)!;
    const altDash = cleanApi.replace(/\./g, '-');
    if (byId.has(altDash)) return byId.get(altDash)!;
    const slugKey = normalizeBenchmarkKey(cleanApi.split('/').pop() ?? cleanApi);
    if (slugKey && byKey.has(slugKey)) return byKey.get(slugKey)!;
    const nameKey = normalizeBenchmarkKey(model.name);
    if (nameKey && byKey.has(nameKey)) return byKey.get(nameKey)!;
    return null;
  };

  // 1) 기존 모델 누락 단가·컨텍스트·최대출력·배치할인·장문할증 보강 + 카탈로그 단가(models.dev) 변경 동기화
  let filledPricingCount = 0;
  let updatedPricingCount = 0;
  let enrichedMetaCount = 0;
  const priceConflicts: PriceConflict[] = [];
  const informationalPriceConflicts: PriceConflict[] = [];
  const matchesCatalogPrice = (
    entry: { inputPer1M: number | null; outputPer1M: number | null } | null,
    curIn: number,
    curOut: number
  ): boolean =>
    entry !== null &&
    entry.inputPer1M !== null &&
    entry.outputPer1M !== null &&
    Math.abs(curIn - entry.inputPer1M) <= 0.001 &&
    Math.abs(curOut - entry.outputPer1M) <= 0.001;

  for (const model of models) {
    const mdHit = findEntry(mdEntries, mdByKey, model);
    const vgHit = findEntry(vgEntries, vgByKey, model);
    const orHit = findEntry(orEntries, orByKey, model);
    const lmHit = findGeneric(lmById, lmByKey, model);
    const gpHit = findGeneric(gpById, gpByKey, model);
    if (!mdHit && !vgHit && !orHit && !lmHit && !gpHit) continue;
    let changed = false;
    let basePriceChanged = false;
    let verifiedByCatalog = false;
    const p = model.officialPricing;
    const isFreeVariant = isFreeApiModelId(model.apiModelId);

    const mdHasPaid = mdHit !== null && mdHit.inputPer1M !== null && mdHit.outputPer1M !== null && (mdHit.inputPer1M > 0 || mdHit.outputPer1M > 0);
    const orHasPaid = orHit !== null && orHit.inputPer1M !== null && orHit.outputPer1M !== null && (orHit.inputPer1M > 0 || orHit.outputPer1M > 0);
    const vgHasPaid = vgHit !== null && vgHit.inputPer1M !== null && vgHit.outputPer1M !== null && (vgHit.inputPer1M > 0 || vgHit.outputPer1M > 0);

    // :free 변형 모델 및 비텍스트 모델은 유료 토큰 카탈로그 단가를 덮어쓰지 않고 비가격 메타데이터만 보강한다
    if (!isFreeVariant && model.modality === 'text') {
      const agreeingMdSources = (): CatalogSourceId[] => {
        const agreedSources: CatalogSourceId[] = ['models.dev'];
        if (
          mdHit &&
          orHasPaid &&
          orHit &&
          isWithinTolerance(mdHit.inputPer1M!, orHit.inputPer1M!, 0.1) &&
          isWithinTolerance(mdHit.outputPer1M!, orHit.outputPer1M!, 0.1)
        ) {
          agreedSources.push('openrouter');
        }
        if (
          mdHit &&
          vgHasPaid &&
          vgHit &&
          isWithinTolerance(mdHit.inputPer1M!, vgHit.inputPer1M!, 0.1) &&
          isWithinTolerance(mdHit.outputPer1M!, vgHit.outputPer1M!, 0.1)
        ) {
          agreedSources.push('vercel-ai-gateway');
        }
        return agreedSources;
      };

      // Stage 1: 누락 기본 단가(inputPer1M/outputPer1M) 보강
      if (p.inputPer1M === null || p.outputPer1M === null) {
        if (mdHasPaid && mdHit) {
          p.inputPer1M = mdHit.inputPer1M;
          p.outputPer1M = mdHit.outputPer1M;
          if (p.cachedInputPer1M === null) {
            p.cachedInputPer1M = mdHit.cachedInputPer1M ?? vgHit?.cachedInputPer1M ?? orHit?.cachedInputPer1M ?? null;
          }
          const built = buildCatalogProvenance(agreeingMdSources(), nowIso);
          p.unitNote = built.unitNote;
          model.pricingProvenance = built.provenance;
          changed = true;
          basePriceChanged = true;
          filledPricingCount++;
        } else if (vgHasPaid && vgHit) {
          p.inputPer1M = vgHit.inputPer1M;
          p.outputPer1M = vgHit.outputPer1M;
          if (p.cachedInputPer1M === null) p.cachedInputPer1M = vgHit.cachedInputPer1M;
          const built = buildCatalogProvenance(['vercel-ai-gateway'], nowIso);
          p.unitNote = built.unitNote;
          model.pricingProvenance = built.provenance;
          changed = true;
          basePriceChanged = true;
          filledPricingCount++;
        } else if (orHasPaid && orHit) {
          p.inputPer1M = orHit.inputPer1M;
          p.outputPer1M = orHit.outputPer1M;
          if (p.cachedInputPer1M === null) p.cachedInputPer1M = orHit.cachedInputPer1M;
          const built = buildCatalogProvenance(['openrouter'], nowIso);
          p.unitNote = built.unitNote;
          model.pricingProvenance = built.provenance;
          changed = true;
          basePriceChanged = true;
          filledPricingCount++;
        }
      }

      // Stage 2: 활성 비-first-party-doc 텍스트 모델의 기본 단가(models.dev) 갱신
      if (
        !basePriceChanged &&
        p.inputPer1M !== null &&
        p.outputPer1M !== null &&
        mdHasPaid &&
        mdHit &&
        model.status === 'active' &&
        model.modality === 'text' &&
        model.pricingProvenance.tier !== 'first-party-doc'
      ) {
        const inputChanged = Math.abs(p.inputPer1M - mdHit.inputPer1M!) > 0.001;
        const outputChanged = Math.abs(p.outputPer1M - mdHit.outputPer1M!) > 0.001;
        if (inputChanged || outputChanged) {
          p.inputPer1M = mdHit.inputPer1M;
          p.outputPer1M = mdHit.outputPer1M;
          const built = buildCatalogProvenance(agreeingMdSources(), nowIso);
          p.unitNote = built.unitNote;
          model.pricingProvenance = built.provenance;
          changed = true;
          basePriceChanged = true;
          updatedPricingCount++;
        }
      }

      // Stage 3: 캐시 입력 단가(cachedInputPer1M) 독립 동기화 및 누락 보강
      if (p.inputPer1M !== null && p.outputPer1M !== null) {
        if (
          mdHasPaid &&
          mdHit &&
          mdHit.cachedInputPer1M !== null &&
          model.status === 'active' &&
          model.pricingProvenance.tier !== 'first-party-doc'
        ) {
          if (
            p.cachedInputPer1M === null ||
            Math.abs(p.cachedInputPer1M - mdHit.cachedInputPer1M) > 0.001
          ) {
            p.cachedInputPer1M = mdHit.cachedInputPer1M;
            changed = true;
            if (!basePriceChanged) updatedPricingCount++;
          }
        } else if (p.cachedInputPer1M === null) {
          const nextCache =
            mdHit?.cachedInputPer1M ??
            vgHit?.cachedInputPer1M ??
            orHit?.cachedInputPer1M ??
            lmHit?.cachedInputPer1M ??
            null;
          if (nextCache !== null) {
            p.cachedInputPer1M = nextCache;
            changed = true;
            if (!basePriceChanged) updatedPricingCount++;
          }
        }
      }

      // Stage 4: 카탈로그 단가 교차 검증(verifiedByCatalog) — 변경 없는 정상 상태에서도 lastVerifiedAt 갱신
      if (p.inputPer1M !== null && p.outputPer1M !== null) {
        const mdMatches = matchesCatalogPrice(mdHit, p.inputPer1M, p.outputPer1M);
        const vgMatches = matchesCatalogPrice(vgHit, p.inputPer1M, p.outputPer1M);
        const orMatches = matchesCatalogPrice(orHit, p.inputPer1M, p.outputPer1M);
        if (mdMatches || vgMatches || orMatches) {
          verifiedByCatalog = true;
          const agreed = (mdMatches && (orMatches || vgMatches)) || (orMatches && vgMatches);
          if (model.status === 'caution' && agreed) {
            model.status = 'active';
            model.cautionReason = null;
            changed = true;
          }
        }
      }
    }

    if (model.contextWindow === null) {
      const nextCtx = mdHit?.contextWindow ?? vgHit?.contextWindow ?? orHit?.contextWindow ?? null;
      if (nextCtx !== null) {
        model.contextWindow = nextCtx;
        changed = true;
      }
    }
    if (model.maxOutputTokens === null) {
      const nextMax = mdHit?.maxOutputTokens ?? vgHit?.maxOutputTokens ?? orHit?.maxOutputTokens ?? null;
      if (nextMax !== null) {
        model.maxOutputTokens = nextMax;
        changed = true;
      }
    }
    if (p.batchDiscountPercent === null && lmHit?.batchDiscountPercent != null) {
      p.batchDiscountPercent = lmHit.batchDiscountPercent;
      changed = true;
      enrichedMetaCount++;
    }
    const candidateThreshold = lmHit?.longContextThreshold ?? gpHit?.longContextThreshold ?? null;
    if (
      p.longContextThreshold === null &&
      candidateThreshold !== null &&
      model.contextWindow !== null &&
      candidateThreshold < model.contextWindow
    ) {
      p.longContextThreshold = candidateThreshold;
      changed = true;
      enrichedMetaCount++;
    }
    if (p.longContextThreshold !== null) {
      const candidateLcIn = lmHit?.longContextInputPer1M ?? gpHit?.longContextInputPer1M ?? null;
      const candidateLcCache = lmHit?.longContextCachedInputPer1M ?? gpHit?.longContextCachedInputPer1M ?? null;
      const candidateLcOut = lmHit?.longContextOutputPer1M ?? gpHit?.longContextOutputPer1M ?? null;
      if (p.longContextInputPer1M === null && candidateLcIn !== null) {
        p.longContextInputPer1M = candidateLcIn;
        changed = true;
        enrichedMetaCount++;
      }
      if (p.longContextCachedInputPer1M === null && candidateLcCache !== null) {
        p.longContextCachedInputPer1M = candidateLcCache;
        changed = true;
        enrichedMetaCount++;
      }
      if (p.longContextOutputPer1M === null && candidateLcOut !== null) {
        p.longContextOutputPer1M = candidateLcOut;
        changed = true;
        enrichedMetaCount++;
      }
    }

    // 1차 카탈로그 간 15% 이상 단가 충돌 기록 (first-party-doc 제외, 기본 단가 변경분만 검토 차단)
    if (!isFreeVariant && mdHasPaid && mdHit && model.pricingProvenance.tier !== 'first-party-doc') {
      const alts: Array<[string, { inputPer1M: number | null; outputPer1M: number | null } | null]> = [
        ['litellm', lmHit],
        ['vercel-gateway', vgHit],
        ['genai-prices', gpHit],
      ];
      const mismatchedAlts: Array<[string, { inputPer1M: number; outputPer1M: number }]> = [];
      for (const [altSource, alt] of alts) {
        if (!alt || alt.inputPer1M === null || alt.outputPer1M === null || alt.inputPer1M <= 0 || alt.outputPer1M <= 0) continue;
        if (!isWithinTolerance(mdHit.inputPer1M!, alt.inputPer1M, 0.15) || !isWithinTolerance(mdHit.outputPer1M!, alt.outputPer1M, 0.15)) {
          mismatchedAlts.push([altSource, { inputPer1M: alt.inputPer1M, outputPer1M: alt.outputPer1M }]);
        }
      }
      if (mismatchedAlts.length > 0) {
        const [altSource, altPrice] = mismatchedAlts[0];
        // 기본 단가가 바뀌었거나, 대체 출처 2개 이상이 models.dev와 불일치하면 검토를 차단한다
        const blocking = basePriceChanged || mismatchedAlts.length >= 2;
        const conflict: PriceConflict = {
          modelId: model.id,
          name: model.name,
          modelsDevPrice: { inputPer1M: mdHit.inputPer1M!, outputPer1M: mdHit.outputPer1M! },
          altSource,
          altPrice,
          blocking,
        };
        if (blocking) {
          priceConflicts.push(conflict);
        } else {
          informationalPriceConflicts.push(conflict);
        }
      }
    }

    if (changed) {
      model.lastVerifiedAt = nowIso;
      if (!updatedModelIds.includes(model.id)) updatedModelIds.push(model.id);
    } else if (verifiedByCatalog) {
      model.lastVerifiedAt = nowIso;
      if (!verifiedModelIds.includes(model.id)) verifiedModelIds.push(model.id);
    }
  }
  notes.push(
    `카탈로그 단가 보강 (${filledPricingCount}개) · 카탈로그 단가 갱신 (${updatedPricingCount}개) · 배치/장문 할증 보강 (${enrichedMetaCount}건)`
  );
  if (priceConflicts.length > 0) {
    notes.push(`출처 간 15%+ 단가 충돌 감지 — 검토 필요 (${priceConflicts.length}개 모델)`);
  }
  if (informationalPriceConflicts.length > 0) {
    notes.push(
      `출처 간 15%+ 단가 차이 참고 (${informationalPriceConflicts.length}개 미변경 모델): ${informationalPriceConflicts
        .slice(0, 10)
        .map((c) => `${c.modelId}(${c.altSource})`)
        .join(', ')}`
    );
  }

  // 2) 규칙 기반 신규 1차 모델 동적 편입 (특정 모델 ID 하드코딩 없음)
  const epochCutoffDate = new Date(now.getTime() - 120 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const releaseCutoffDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  const existingIds = new Set(models.map((m) => m.id));
  const existingApiIds = new Set(models.map((m) => m.apiModelId.toLowerCase().replace(/:free$/i, '')));
  const existingKeys = new Set<string>();
  const registerExistingKey = (raw: string | null | undefined) => {
    if (!raw) return;
    const norm = normalizeBenchmarkKey(raw);
    if (norm) {
      existingKeys.add(norm);
      const stripped = stripDateStampSuffix(norm);
      if (stripped) existingKeys.add(stripped);
      const alias = BENCHMARK_ALIASES[norm];
      if (alias) existingKeys.add(alias);
    }
  };
  for (const m of models) {
    registerExistingKey(m.name);
    const slug = m.apiModelId.split('/').pop() ?? m.apiModelId;
    registerExistingKey(slug);
  }

  const candidateList: CatalogPricingEntry[] = [...mdEntries.values()];
  for (const vgEntry of vgEntries.values()) {
    if (!mdEntries.has(vgEntry.canonicalId)) {
      candidateList.push(vgEntry);
    }
  }
  for (const orEntry of orEntries.values()) {
    if (!mdEntries.has(orEntry.canonicalId) && !vgEntries.has(orEntry.canonicalId)) {
      candidateList.push(orEntry);
    }
  }

  for (const candidate of candidateList) {
    const [canonicalProvider = '', ...rest] = candidate.canonicalId.split('/');
    const slug = rest.join('/');
    if (!canonicalProvider || !slug) continue;

    const mdHit =
      mdEntries.get(candidate.canonicalId) ??
      mdEntries.get(candidate.canonicalId.replace(/\./g, '-')) ??
      mdByKey.get(candidate.key) ??
      null;
    const vgHit =
      vgEntries.get(candidate.canonicalId) ??
      vgEntries.get(candidate.canonicalId.replace(/\./g, '-')) ??
      vgByKey.get(candidate.key) ??
      null;
    const orHit =
      orEntries.get(candidate.canonicalId) ??
      orEntries.get(candidate.canonicalId.replace(/\./g, '-')) ??
      orByKey.get(candidate.key) ??
      null;
    const lmHit =
      lmById.get(candidate.canonicalId) ??
      lmById.get(candidate.canonicalId.replace(/\./g, '-')) ??
      lmByKey.get(normalizeBenchmarkKey(slug)) ??
      null;
    const gpHit =
      gpById.get(candidate.canonicalId) ??
      gpById.get(candidate.canonicalId.replace(/\./g, '-')) ??
      gpByKey.get(normalizeBenchmarkKey(slug)) ??
      null;

    const mdHasPaid =
      mdHit !== null &&
      mdHit.inputPer1M !== null &&
      mdHit.outputPer1M !== null &&
      (mdHit.inputPer1M > 0 || mdHit.outputPer1M > 0);
    const vgHasPaid =
      vgHit !== null &&
      vgHit.inputPer1M !== null &&
      vgHit.outputPer1M !== null &&
      (vgHit.inputPer1M > 0 || vgHit.outputPer1M > 0);
    const pricing = mdHasPaid && mdHit ? mdHit : (vgHasPaid && vgHit ? vgHit : (orHit ?? candidate));
    const targetId = pricing.canonicalId;
    const targetSlug = pricing.modelSlug;
    const modelId = targetId.replace(/[^a-z0-9.]+/g, '-').replace(/(^-|-$)/g, '');
    if (!modelId) continue;

    const epochHit = lookupBenchmarkEntry(epochIndex, {
      name: pricing.name,
      apiModelId: targetId,
      id: modelId,
    });
    const releaseDate = mdHit?.releaseDate ?? vgHit?.releaseDate ?? orHit?.releaseDate ?? pricing.releaseDate;
    const outputsText = mdHit ? mdHit.outputsText : pricing.outputsText;

    if (
      !meetsDynamicAutoAddCriteria({
        canonicalProvider,
        slug: targetSlug,
        outputsText,
        inputPer1M: pricing.inputPer1M,
        outputPer1M: pricing.outputPer1M,
        releaseDate,
        epochHit,
        epochCutoffDate,
        releaseCutoffDate,
      })
    ) {
      continue;
    }

    const displayName = epochHit?.displayName || toDisplayName(pricing.name);
    const dedupKeys = [
      normalizeBenchmarkKey(displayName),
      stripDateStampSuffix(normalizeBenchmarkKey(displayName)),
      normalizeBenchmarkKey(targetSlug),
      stripDateStampSuffix(normalizeBenchmarkKey(targetSlug)),
    ];
    if (epochHit) {
      dedupKeys.push(epochHit.key, stripDateStampSuffix(epochHit.key));
    }
    if (
      existingApiIds.has(targetId) ||
      existingIds.has(modelId) ||
      dedupKeys.some((k) => k && existingKeys.has(k))
    ) {
      continue;
    }

    const sourceUrl = officialSourceForProvider(canonicalProvider);
    if (!sourceUrl) continue;
    const normalizedProvider = normalizeProviderName(canonicalProvider);
    if (!normalizedProvider) continue;

    const catalogSources: CatalogSourceId[] = [];
    if (mdHit === pricing && mdHit.inputPer1M !== null && mdHit.outputPer1M !== null) {
      catalogSources.push('models.dev');
      if (
        orHit &&
        orHit.inputPer1M !== null &&
        orHit.outputPer1M !== null &&
        isWithinTolerance(mdHit.inputPer1M, orHit.inputPer1M, 0.1) &&
        isWithinTolerance(mdHit.outputPer1M, orHit.outputPer1M, 0.1)
      ) {
        catalogSources.push('openrouter');
      }
      if (
        vgHit &&
        vgHit.inputPer1M !== null &&
        vgHit.outputPer1M !== null &&
        isWithinTolerance(mdHit.inputPer1M, vgHit.inputPer1M, 0.1) &&
        isWithinTolerance(mdHit.outputPer1M, vgHit.outputPer1M, 0.1)
      ) {
        catalogSources.push('vercel-ai-gateway');
      }
    } else if (vgHit === pricing) {
      catalogSources.push('vercel-ai-gateway');
    } else {
      catalogSources.push('openrouter');
    }
    const builtCatalog = buildCatalogProvenance(catalogSources, nowIso);

    const ctxWin = mdHit?.contextWindow ?? vgHit?.contextWindow ?? orHit?.contextWindow ?? null;
    const rawThreshold = lmHit?.longContextThreshold ?? gpHit?.longContextThreshold ?? null;
    const longContextThreshold = ctxWin !== null && rawThreshold !== null && rawThreshold < ctxWin ? rawThreshold : null;
    const hasEpochEci = epochHit !== null && epochHit.eci !== null;
    const newModel: Model = {
      id: modelId,
      apiModelId: targetId,
      name: displayName,
      provider: normalizedProvider,
      modality: 'text',
      status: 'active',
      performanceTier: inferTier(epochHit?.general ?? null, pricing.inputPer1M),
      isReasoning: Boolean(
        mdHit?.reasoning ||
          vgHit?.reasoning ||
          orHit?.reasoning ||
          (epochHit?.reasoning !== null && epochHit?.reasoning !== undefined && epochHit.reasoning >= 60)
      ),
      benchmarks: {
        general: epochHit?.general ?? null,
        coding: epochHit?.coding ?? null,
        reasoning: epochHit?.reasoning ?? null,
        sourceUrl: epochHit ? EPOCH_SOURCE_URL : null,
      },
      contextWindow: ctxWin,
      maxOutputTokens: mdHit?.maxOutputTokens ?? vgHit?.maxOutputTokens ?? orHit?.maxOutputTokens ?? null,
      officialPricing: {
        inputPer1M: pricing.inputPer1M,
        outputPer1M: pricing.outputPer1M,
        cachedInputPer1M: mdHit?.cachedInputPer1M ?? vgHit?.cachedInputPer1M ?? orHit?.cachedInputPer1M ?? null,
        longContextThreshold,
        longContextInputPer1M:
          longContextThreshold !== null
            ? (lmHit?.longContextInputPer1M ?? gpHit?.longContextInputPer1M ?? null)
            : null,
        longContextCachedInputPer1M:
          longContextThreshold !== null
            ? (lmHit?.longContextCachedInputPer1M ?? gpHit?.longContextCachedInputPer1M ?? null)
            : null,
        longContextOutputPer1M:
          longContextThreshold !== null
            ? (lmHit?.longContextOutputPer1M ?? gpHit?.longContextOutputPer1M ?? null)
            : null,
        batchDiscountPercent: lmHit?.batchDiscountPercent ?? null,
        unitNote: builtCatalog.unitNote,
      },
      pricingProvenance: builtCatalog.provenance,
      highlights: hasEpochEci
        ? [
            `Epoch ECI ${epochHit!.eci!.toFixed(1)}`,
            epochHit!.coding !== null ? `코딩 벤치 ${epochHit!.coding.toFixed(1)}` : '종합 성능 검증',
            ctxWin ? `${Math.round(ctxWin / 1000)}K Context` : 'API 카탈로그 등재',
          ]
        : [
            '신규 모델 등재',
            pricing.reasoning ? '추론 지원' : '공개 API 카탈로그 등재',
            ctxWin ? `${Math.round(ctxWin / 1000)}K Context` : '카탈로그 단가 확인',
          ],
      summary: hasEpochEci
        ? `${displayName}. Epoch AI Benchmarking Hub 성능 데이터와 공개 API 카탈로그 단가가 함께 확보되어 자동 편입된 모델입니다.`
        : `${displayName}. 공개 API 카탈로그에 신규 등재되어 단가·스펙이 자동 편입된 모델입니다 (벤치마크 집계 대기).`,
      cautionReason: null,
      sourceUrls: epochHit ? [sourceUrl, EPOCH_SOURCE_URL] : [sourceUrl],
      lastVerifiedAt: nowIso,
    };

    const validated = ModelsDatasetSchema.parse([newModel]);
    models.push(validated[0]);
    existingIds.add(modelId);
    existingApiIds.add(targetId);
    for (const k of dedupKeys) {
      if (k) existingKeys.add(k);
    }
    if (!addedModelIds.includes(modelId)) addedModelIds.push(modelId);
  }
  notes.push(`신규 모델 자동 편입 완료 (${addedModelIds.length}개 모델)`);
  return { descriptions, priceConflicts, informationalPriceConflicts };
}

function pickNumber(entry: Record<string, unknown>, keys: string[]): number | null {
  for (const k of keys) {
    const v = entry[k];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v;
    if (typeof v === 'string') {
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0) return n;
    }
  }
  return null;
}

function clampScore(v: number | null): number | null {
  if (v === null) return null;
  return Math.min(100, Math.max(0, v));
}

async function runArtificialAnalysis(
  models: Model[],
  fetchFn: FetchFn,
  timeoutMs: number,
  failures: SourceFailure[],
  notes: string[],
  nowIso: string,
  addedModelIds: string[],
  updatedModelIds: string[],
  prefetchedAa?: Promise<PrefetchedJsonResult> | null
): Promise<void> {
  const aaKey = (process.env.ARTIFICIAL_ANALYSIS_API_KEY ?? '').trim();
  if (!aaKey) {
    notes.push('Artificial Analysis API 키 미설정 — 생략 (ARTIFICIAL_ANALYSIS_API_KEY)');
    return;
  }
  const res = await (
    prefetchedAa ??
    prefetchJsonIsolated('tier1-artificialanalysis', AA_URL, fetchFn, timeoutMs, {
      Accept: 'application/json',
      'x-api-key': aaKey,
    }, AA_HOST_POLICY)
  );
  if (!res.ok) {
    failures.push(res.failure);
    return;
  }
  const payload = res.data;
  const list = Array.isArray(payload) ? payload : Array.isArray((payload as { data?: unknown })?.data) ? (payload as { data: unknown[] }).data : null;
  if (!list) {
    notes.push('Artificial Analysis 응답 구조 미인식 (격리)');
    return;
  }
  const byKey = new Map<string, Model>();
  for (const m of models) byKey.set(m.id, m);
  const nameIndex = new Map<string, Model>();
  for (const m of models) {
    const key = m.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
    if (!nameIndex.has(key)) nameIndex.set(key, m);
  }
  for (const raw of list) {
    if (typeof raw !== 'object' || raw === null) continue;
    const entry = raw as Record<string, unknown>;
    const nameRaw = String(entry.name ?? entry.model_name ?? entry.id ?? '');
    if (!nameRaw) continue;
    const providerRaw = String(entry.provider ?? entry.organization ?? entry.vendor ?? '');
    const input = pickNumber(entry.pricing as Record<string, unknown> ?? {}, ['input', 'input_per_million', 'input_price_per_million', 'prompt']);
    const cached = pickNumber(entry.pricing as Record<string, unknown> ?? {}, ['cached_input', 'input_cache_read', 'cached']);
    const output = pickNumber(entry.pricing as Record<string, unknown> ?? {}, ['output', 'output_per_million', 'output_price_per_million', 'completion']);
    const benchGeneral = clampScore(pickNumber(entry, ['intelligence_index', 'intelligence', 'general_score']));
    const benchCoding = clampScore(pickNumber(entry, ['coding_index', 'coding_score']));
    const benchReasoning = clampScore(pickNumber(entry, ['reasoning_index', 'reasoning_score']));
    const major = /openai|anthropic|x-?ai|google|meta|deepseek|qwen|z\.?ai|mistral|cohere/i.test(providerRaw + ' ' + nameRaw);
    const existing =
      byKey.get(nameRaw.toLowerCase().replace(/[^a-z0-9]+/g, '-')) ??
      nameIndex.get(nameRaw.toLowerCase().replace(/[^a-z0-9]+/g, ' '));
    if (existing) {
      let changed = false;
      if (!isFreeApiModelId(existing.apiModelId) && existing.modality === 'text') {
        let filledPrice = false;
        if (input !== null && existing.officialPricing.inputPer1M === null) {
          existing.officialPricing.inputPer1M = input;
          changed = true;
          filledPrice = true;
        }
        if (cached !== null && existing.officialPricing.cachedInputPer1M === null) {
          existing.officialPricing.cachedInputPer1M = cached;
          changed = true;
          filledPrice = true;
        }
        if (output !== null && existing.officialPricing.outputPer1M === null) {
          existing.officialPricing.outputPer1M = output;
          changed = true;
          filledPrice = true;
        }
        if (filledPrice && existing.pricingProvenance.tier === 'static-seed') {
          const builtAa = buildCatalogProvenance(['artificial-analysis'], nowIso);
          existing.pricingProvenance = builtAa.provenance;
          existing.officialPricing.unitNote = builtAa.unitNote;
        }
      }
      if (benchGeneral !== null && existing.benchmarks.general === null) {
        existing.benchmarks.general = benchGeneral;
        changed = true;
      }
      if (benchCoding !== null && existing.benchmarks.coding === null) {
        existing.benchmarks.coding = benchCoding;
        changed = true;
      }
      if (benchReasoning !== null && existing.benchmarks.reasoning === null) {
        existing.benchmarks.reasoning = benchReasoning;
        changed = true;
      }
      if (existing.benchmarks.sourceUrl === null) {
        existing.benchmarks.sourceUrl = AA_URL;
        changed = true;
      }
      if (changed) {
        existing.lastVerifiedAt = nowIso;
        if (!updatedModelIds.includes(existing.id)) updatedModelIds.push(existing.id);
      }
    } else if (major && (input !== null || output !== null)) {
      const slug = nameRaw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
      if (!slug || models.some((m) => m.id === slug)) continue;
      const normalizedProvider = normalizeProviderName(providerRaw);
      if (!normalizedProvider) continue;
      const builtAa = buildCatalogProvenance(['artificial-analysis'], nowIso);
      const newModel: Model = {
        id: slug,
        apiModelId: nameRaw,
        name: nameRaw,
        provider: normalizedProvider,
        modality: 'text',
        status: 'active',
        performanceTier: 'balanced',
        isReasoning: false,
        benchmarks: {
          general: benchGeneral,
          coding: benchCoding,
          reasoning: benchReasoning,
          sourceUrl: AA_URL,
        },
        contextWindow: null,
        maxOutputTokens: null,
        officialPricing: {
          inputPer1M: input,
          outputPer1M: output,
          cachedInputPer1M: cached,
          longContextThreshold: null,
          longContextInputPer1M: null,
          longContextCachedInputPer1M: null,
          longContextOutputPer1M: null,
          batchDiscountPercent: null,
          unitNote: builtAa.unitNote,
        },
        pricingProvenance: builtAa.provenance,
        highlights: ['Data API 동기화'],
        summary: `${normalizedProvider}의 ${nameRaw}. Artificial Analysis Data API에서 동기화되었습니다.`,
        cautionReason: null,
        sourceUrls: [AA_URL],
        lastVerifiedAt: nowIso,
      };
      const validated = ModelsDatasetSchema.parse([newModel]);
      models.push(validated[0]);
      if (!addedModelIds.includes(slug)) addedModelIds.push(slug);
    }
  }
  notes.push(`Artificial Analysis Data API 수집 완료 (항목 ${list.length}개)`);
}

function loadFingerprints(rootDir: string): SourceFingerprintMap {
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

type CachedDocFetchResult =
  | {
      ok: true;
      changed: boolean;
      text: string | null;
      pendingFingerprint?: SourceFingerprint;
      unchangedFingerprint?: SourceFingerprint;
    }
  | { ok: false; error: string };

type DocFetchResult =
  | {
      ok: true;
      changed: boolean;
      text: string | null;
      pendingFingerprint?: SourceFingerprint;
      unchangedFingerprint?: SourceFingerprint;
    }
  | { ok: false; failure: SourceFailure };

interface DocFetchCache {
  fetch(url: string, options?: { returnTextOnUnchanged?: boolean }): Promise<CachedDocFetchResult>;
  fetchForSource(
    source: string,
    url: string,
    options?: { returnTextOnUnchanged?: boolean }
  ): Promise<DocFetchResult>;
  prefetch(urls: readonly string[], concurrency: number): Promise<void>;
}

function collectTier1ModelUrls(models: readonly Model[]): string[] {
  const registryUrls = models
    .filter((m) => m.status !== 'retired')
    .flatMap((m) => getModelAuditUrlsForProvider(m.provider));
  return [...new Set([...registryUrls, ...models.flatMap((m) => m.sourceUrls)])].filter(
    (u) => isFirstPartyUrl(u) && !/epoch\.ai|artificialanalysis\.ai/i.test(u)
  );
}

async function fetchDocumentWithFingerprintSnapshot(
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
        return { ok: true, changed: false, text: null };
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
        text: returnTextOnUnchanged ? text : null,
        pendingFingerprint: returnTextOnUnchanged
          ? {
              etag: etag ?? prev.etag ?? null,
              lastModified: lastModified ?? prev.lastModified ?? null,
              contentHash,
              lastCheckedAt: nowIso,
            }
          : undefined,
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

function createDocFetchCache(
  initialFingerprints: SourceFingerprintMap,
  fetchFn: FetchFn,
  timeoutMs: number,
  nowIso: string,
  concurrency: number
): DocFetchCache {
  const snapshot: SourceFingerprintMap = JSON.parse(JSON.stringify(initialFingerprints));
  const limiter = createConcurrencyLimiter(concurrency);
  const entries = new Map<string, Promise<CachedDocFetchResult>>();

  const fetch = (
    url: string,
    options?: { returnTextOnUnchanged?: boolean }
  ): Promise<CachedDocFetchResult> => {
    // 재추출 재시도는 조건부 헤더 없이 본문이 필요하므로 캐시 키를 분리한다
    const key = options?.returnTextOnUnchanged ? `${url}::retry` : url;
    let promise = entries.get(key);
    if (!promise) {
      promise = limiter.run(() =>
        fetchDocumentWithFingerprintSnapshot(url, snapshot[url], fetchFn, timeoutMs, nowIso, options)
      );
      entries.set(key, promise);
    }
    return promise;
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
    async prefetch(urls: readonly string[], prefetchConcurrency: number): Promise<void> {
      await mapWithConcurrency(urls, prefetchConcurrency, (url) => fetch(url));
    },
  };
}

async function runTier1Models(
  models: Model[],
  docCache: DocFetchCache,
  failures: SourceFailure[],
  notes: string[],
  nowIso: string,
  updatedModelIds: string[],
  verifiedModelIds: string[],
  fingerprints: SourceFingerprintMap,
  geminiClient: GeminiClient | null,
  concurrency = DEFAULT_HTTP_CONCURRENCY,
  maxUnchangedRetries = DEFAULT_TIER1_UNCHANGED_RETRY_CAP,
  retryTracker: UnverifiedQuoteRetryTracker = { state: {}, changed: false },
  maxUnverifiedQuoteRetries = DEFAULT_UNVERIFIED_QUOTE_RETRY_CAP
): Promise<boolean> {
  const modelUrls = collectTier1ModelUrls(models);
  let fingerprintChanged = false;
  let skippedUnchanged = 0;
  let unchangedRetriesUsed = 0;
  let unchangedRetriesCapped = 0;

  type Tier1TaskResult = {
    url: string;
    fetchRes: DocFetchResult;
    urlModels: Model[];
    bypassedUnchanged?: boolean;
    cappedUnchanged?: boolean;
    unverifiedRetrySkipped?: boolean;
    unverifiedRetryAttempts?: number;
    flFallbackError?: string;
    flExhaustedSkippedMid?: boolean;
    parsed?: GeminiJsonResult<z.infer<typeof ModelDocExtractionBatchSchema>>;
  };

  const taskResults = await mapWithConcurrency<string, Tier1TaskResult>(
    modelUrls,
    concurrency,
    async (url) => {
      const urlModels = filterOwnedModelsForUrl(models, url, 'provider');
      const hasUnverifiedActiveModel = urlModels.some(
        (m) => m.status === 'active' && m.pricingProvenance.tier !== 'first-party-doc'
      );
      const wantsUnchangedText = Boolean(
        geminiClient &&
          hasUnverifiedActiveModel &&
          fingerprints[url] &&
          maxUnchangedRetries > 0 &&
          unchangedRetriesUsed < maxUnchangedRetries
      );
      const fetchRes = await docCache.fetchForSource('tier1-doc', url, {
        returnTextOnUnchanged: wantsUnchangedText,
      });
      if (!fetchRes.ok || !geminiClient) {
        return { url, fetchRes, urlModels };
      }

      let bypassedUnchanged = false;
      let cappedUnchanged = false;
      if (!fetchRes.changed) {
        if (hasUnverifiedActiveModel && fetchRes.text && unchangedRetriesUsed < maxUnchangedRetries) {
          unchangedRetriesUsed++;
          bypassedUnchanged = true;
        } else {
          if (hasUnverifiedActiveModel && (unchangedRetriesUsed >= maxUnchangedRetries || maxUnchangedRetries <= 0)) {
            cappedUnchanged = true;
          }
          return { url, fetchRes, urlModels, cappedUnchanged };
        }
      }

      if (!fetchRes.text || !fetchRes.pendingFingerprint) {
        return { url, fetchRes, urlModels };
      }

      const retryStatus = getUnverifiedQuoteRetryStatus(
        retryTracker,
        url,
        fetchRes.pendingFingerprint.contentHash,
        maxUnverifiedQuoteRetries
      );
      if (retryStatus.capped) {
        return {
          url,
          fetchRes,
          urlModels,
          unverifiedRetrySkipped: true,
          unverifiedRetryAttempts: retryStatus.attempts,
        };
      }

      const prompt = buildModelExtractionPrompt({
        url,
        models: urlModels,
        documentText: fetchRes.text,
        maxTextChars: 40000,
        includeCurrentValues: false,
      });

      let flFallbackError: string | undefined;
      let flExhaustedSkippedMid = false;
      let parsed = await geminiClient.generateJson('fl', prompt, ModelDocExtractionBatchSchema);
      if (!parsed.ok) {
        flFallbackError = parsed.error;
        if (parsed.exhausted) {
          // FL 일일 한도 소진 시 모든 페이지가 mid로 폴백되어 mid RPD까지 연쇄 소진되는 것을 방지
          flExhaustedSkippedMid = true;
        } else {
          parsed = await geminiClient.generateJson('mid', prompt, ModelDocExtractionBatchSchema);
        }
      }
      return {
        url,
        fetchRes,
        urlModels,
        bypassedUnchanged,
        flFallbackError,
        flExhaustedSkippedMid,
        parsed,
      };
    }
  );

  for (const item of taskResults) {
    const {
      url,
      fetchRes: res,
      urlModels,
      bypassedUnchanged,
      cappedUnchanged,
      unverifiedRetrySkipped,
      unverifiedRetryAttempts,
      flFallbackError,
      flExhaustedSkippedMid,
      parsed,
    } = item;
    if (!res.ok) {
      failures.push(res.failure);
      continue;
    }
    if (unverifiedRetrySkipped) {
      notes.push(
        `Tier1 근거 인용 미검증 재시도 상한 도달 — 추출 생략: ${url} (${unverifiedRetryAttempts}/${maxUnverifiedQuoteRetries})`
      );
      continue;
    }
    if (bypassedUnchanged) {
      if (res.pendingFingerprint) {
        fingerprints[url] = res.pendingFingerprint;
        fingerprintChanged = true;
      }
      for (const m of urlModels) {
        if (m.status === 'active' && m.pricingProvenance.tier === 'first-party-doc') {
          m.lastVerifiedAt = nowIso;
          m.pricingProvenance = { ...m.pricingProvenance, verifiedAt: nowIso };
          if (!verifiedModelIds.includes(m.id)) verifiedModelIds.push(m.id);
        }
      }
      notes.push(`Tier1 미검증 모델 재추출 (해시 동일): ${url}`);
    } else if (!res.changed || !res.text || !res.pendingFingerprint) {
      if (res.unchangedFingerprint) {
        fingerprints[url] = res.unchangedFingerprint;
        fingerprintChanged = true;
      }
      if (!res.changed) {
        for (const m of urlModels) {
          if (m.status === 'active' && m.pricingProvenance.tier === 'first-party-doc') {
            m.lastVerifiedAt = nowIso;
            m.pricingProvenance = { ...m.pricingProvenance, verifiedAt: nowIso };
            if (!verifiedModelIds.includes(m.id)) verifiedModelIds.push(m.id);
          }
        }
      }
      if (cappedUnchanged) unchangedRetriesCapped++;
      skippedUnchanged++;
      continue;
    }
    const text = res.text;
    if (!text) continue;
    if (!geminiClient) {
      // LLM 미설정 시 해시를 저장하지 않아 키 설정 후 다음 실행에서 자동 추출되도록 한다
      notes.push(`Tier1 문서 수집 OK (LLM 미설정 — 추출 및 해시 저장 생략): ${url}`);
      continue;
    }
    if (flExhaustedSkippedMid) {
      notes.push(`Tier1 FL 일일 한도 소진 — 미들급 폴백 생략: ${url} (${flFallbackError})`);
    } else if (flFallbackError) {
      notes.push(`Tier1 FL 추출 실패 — 미들급 폴백 재시도: ${url} (${flFallbackError})`);
    }
    if (!parsed || !parsed.ok) {
      // LLM 추출 실패 시 해시를 저장하지 않아 다음 실행에서 재시도하도록 한다
      failures.push({ source: 'tier1-llm', url, error: parsed ? parsed.error : 'LLM extraction missing' });
      continue;
    }

    const verifyQuote = createEvidenceQuoteVerifier(text);
    let anyVerified = false;
    for (const entry of parsed.data.results) {
      const entryKey = normalizeBenchmarkKey(entry.modelId);
      const exactTarget = urlModels.find((m) => m.id === entry.modelId || m.apiModelId === entry.modelId);
      const nameMatches = !exactTarget && entryKey
        ? urlModels.filter((m) => normalizeBenchmarkKey(m.name) === entryKey)
        : [];
      const target = exactTarget ?? (nameMatches.length === 1 ? nameMatches[0] : undefined);
      if (!target) {
        notes.push(`Tier1 출처 미소유 모델 무시: ${entry.modelId} via ${url}`);
        continue;
      }
      const expectedPrices = collectModelExpectedValues(entry, target);
      if (!verifyExtractedQuote(verifyQuote, entry.evidenceQuote, expectedPrices)) continue;
      anyVerified = true;
      const p = target.officialPricing;
      let changed = false;
      let confirmedExisting = false;
      if (target.modality !== 'text') {
        const expectedUnit = expectedNativeUnitForModality(target.modality);
        if (
          entry.nativePricingUnit === expectedUnit &&
          entry.nativePricingRateUsd !== null &&
          entry.nativePricingRateUsd !== undefined
        ) {
          const curNp = p.nativePricing ?? null;
          const nextQualifier = entry.nativePricingTierQualifier?.trim() || curNp?.tierQualifier || null;
          const nativeChanged =
            !curNp ||
            curNp.unit !== expectedUnit ||
            curNp.rateUsd !== entry.nativePricingRateUsd ||
            curNp.tierQualifier !== nextQualifier;
          const provenanceUpgrade =
            target.pricingProvenance.tier !== 'first-party-doc' ||
            target.pricingProvenance.pricingSourceUrl !== url;
          if (nativeChanged) {
            p.nativePricing = {
              unit: expectedUnit,
              rateUsd: entry.nativePricingRateUsd,
              tierQualifier: nextQualifier,
              sourceUrl: isFirstPartyUrl(url) ? url : (curNp?.sourceUrl ?? null),
            };
          }
          if (nativeChanged || provenanceUpgrade) {
            target.pricingProvenance = buildFirstPartyDocProvenance(url, nowIso);
            p.unitNote = resolveUpdatedUnitNote(
              target.modality,
              p.unitNote,
              '1차 공식 문서 LLM 추출 단가 (인용 검증)'
            );
            changed = true;
          } else {
            confirmedExisting = true;
          }
        }
      } else if (!isFreeApiModelId(target.apiModelId)) {
        const hasVerifiedDocPrice =
          entry.inputPer1M !== null ||
          entry.cachedInputPer1M !== null ||
          entry.outputPer1M !== null;
        if (entry.inputPer1M !== null && entry.inputPer1M !== p.inputPer1M) {
          p.inputPer1M = entry.inputPer1M;
          changed = true;
        }
        if (entry.cachedInputPer1M !== null && entry.cachedInputPer1M !== p.cachedInputPer1M) {
          p.cachedInputPer1M = entry.cachedInputPer1M;
          changed = true;
        }
        if (entry.outputPer1M !== null && entry.outputPer1M !== p.outputPer1M) {
          p.outputPer1M = entry.outputPer1M;
          changed = true;
        }
        // 1차 공식 문서 인용이 검증되면 기존 카탈로그 단가와 숫자가 같더라도 출처 티어를 first-party-doc로 승격한다
        if (hasVerifiedDocPrice) {
          target.pricingProvenance = buildFirstPartyDocProvenance(url, nowIso);
          p.unitNote = resolveUpdatedUnitNote(
            target.modality,
            p.unitNote,
            '1차 공식 문서 LLM 추출 단가 (인용 검증)'
          );
          changed = true;
        }
      }
      if (entry.contextWindow !== null) {
        if (entry.contextWindow !== target.contextWindow) {
          target.contextWindow = entry.contextWindow;
          changed = true;
        } else {
          confirmedExisting = true;
        }
      }
      if (
        entry.maxOutputTokens !== null &&
        Number.isInteger(entry.maxOutputTokens) &&
        entry.maxOutputTokens > 0 &&
        entry.maxOutputTokens !== target.maxOutputTokens
      ) {
        target.maxOutputTokens = entry.maxOutputTokens;
        changed = true;
      }
      if (entry.isDeprecatedOrRetired && target.status !== 'retired') {
        target.status = 'retired';
        target.cautionReason = target.cautionReason ?? '공식 문서 단종 확인 (Tier 1)';
        changed = true;
      }
      if (changed) {
        target.lastVerifiedAt = nowIso;
        if (!updatedModelIds.includes(target.id)) updatedModelIds.push(target.id);
      } else if (confirmedExisting) {
        target.lastVerifiedAt = nowIso;
        if (!verifiedModelIds.includes(target.id)) verifiedModelIds.push(target.id);
      }
    }
    if (anyVerified) {
      if (res.changed && res.pendingFingerprint) {
        fingerprints[url] = res.pendingFingerprint;
        fingerprintChanged = true;
      }
      clearUnverifiedQuoteRetry(retryTracker, url);
    } else if (res.changed) {
      const attempts = res.pendingFingerprint
        ? recordUnverifiedQuoteAttempt(
            retryTracker,
            url,
            res.pendingFingerprint.contentHash,
            nowIso
          )
        : 0;
      const retrySuffix =
        attempts > 0 && maxUnverifiedQuoteRetries > 0
          ? ` (재시도 ${attempts}/${maxUnverifiedQuoteRetries})`
          : '';
      notes.push(
        `Tier1 검증된 근거 인용 없음 — 해시 저장 보류: ${url} (${parsed.model})${retrySuffix}`
      );
    }
  }
  if (unchangedRetriesCapped > 0) {
    notes.push(`Tier1 미검증 모델 재추출 상한 도달 (${unchangedRetriesCapped}개 URL 생략, 캡 ${maxUnchangedRetries}건)`);
  }
  if (skippedUnchanged > 0) {
    notes.push(`Tier1 변경 없음 스킵 (${skippedUnchanged}개 URL — AI 호출 0회)`);
  }
  return fingerprintChanged;
}

type PlanExtractionWithId = z.infer<typeof PlanDocExtractionSchema> & {
  url: string;
  planId: string;
};

async function runTier2Plans(
  plans: Plan[],
  docCache: DocFetchCache,
  failures: SourceFailure[],
  notes: string[],
  nowIso: string,
  verifiedPlanIds: string[],
  fingerprints: SourceFingerprintMap,
  geminiClient: GeminiClient | null,
  concurrency = DEFAULT_HTTP_CONCURRENCY,
  retryTracker: UnverifiedQuoteRetryTracker = { state: {}, changed: false },
  maxUnverifiedQuoteRetries = DEFAULT_UNVERIFIED_QUOTE_RETRY_CAP
): Promise<{
  extractions: Map<string, PlanExtractionWithId>;
  fingerprintChanged: boolean;
  updatedFingerprints: SourceFingerprintMap;
}> {
  const extractions = new Map<string, PlanExtractionWithId>();
  const docUrls = [...new Set(plans.flatMap((p) => p.sourceUrls))].filter(isFirstPartyUrl);
  let fingerprintChanged = false;
  let skippedUnchanged = 0;
  const updatedFingerprints: SourceFingerprintMap = {};

  const fetchResults = await mapWithConcurrency(docUrls, concurrency, async (url) => ({
    url,
    res: await docCache.fetchForSource('tier2-doc', url),
  }));

  const changedPages: Array<{ url: string; text: string; pendingFingerprint: SourceFingerprint }> = [];
  for (const { url, res } of fetchResults) {
    if (!res.ok) {
      failures.push(res.failure);
      continue;
    }
    if (!res.changed || !res.text || !res.pendingFingerprint) {
      if (res.unchangedFingerprint) {
        fingerprints[url] = res.unchangedFingerprint;
        fingerprintChanged = true;
      }
      if (!res.changed) {
        for (const plan of plans) {
          if (plan.status === 'active' && plan.sourceUrls.includes(url)) {
            plan.lastVerifiedAt = nowIso;
            if (!verifiedPlanIds.includes(plan.id)) verifiedPlanIds.push(plan.id);
          }
        }
      }
      skippedUnchanged++;
      continue;
    }
    if (!geminiClient) {
      // LLM 미설정 시 해시를 저장하지 않아 키 설정 후 다음 실행에서 자동 추출되도록 한다
      notes.push(`Tier2 문서 수집 OK (LLM 미설정 — 추출 및 해시 저장 생략): ${url}`);
      continue;
    }
    changedPages.push({ url, text: res.text, pendingFingerprint: res.pendingFingerprint });
  }
  if (skippedUnchanged > 0) {
    notes.push(`Tier2 변경 없음 스킵 (${skippedUnchanged}개 URL — AI 호출 0회)`);
  }
  if (!geminiClient || changedPages.length === 0) {
    return { extractions, fingerprintChanged, updatedFingerprints };
  }

  const extractionPages: Array<{
    url: string;
    text: string;
    pendingFingerprint: SourceFingerprint;
  }> = [];
  for (const page of changedPages) {
    const retryStatus = getUnverifiedQuoteRetryStatus(
      retryTracker,
      page.url,
      page.pendingFingerprint.contentHash,
      maxUnverifiedQuoteRetries
    );
    if (retryStatus.capped) {
      notes.push(
        `Tier2 근거 인용 미검증 재시도 상한 도달 — 추출 생략: ${page.url} (${retryStatus.attempts}/${maxUnverifiedQuoteRetries})`
      );
      continue;
    }
    extractionPages.push(page);
  }
  if (extractionPages.length === 0) {
    return { extractions, fingerprintChanged, updatedFingerprints };
  }

  const plansByUrl = new Map<string, Plan[]>();
  for (const p of extractionPages) {
    plansByUrl.set(
      p.url,
      plans.filter((pl) => pl.sourceUrls.includes(p.url))
    );
  }
  type PageEvaluation = {
    entries: PlanExtractionWithId[];
    verifiedCount: number;
    valid: boolean;
  };

  const evaluatePageResults = (
    results: z.infer<typeof PlanDocExtractionBatchSchema>['results'],
    pageUrl: string,
    targetPlans: Plan[],
    verifyQuote: EvidenceQuoteVerifier
  ): PageEvaluation => {
    const entries: PlanExtractionWithId[] = [];
    let seen = false;
    let hasInvalid = false;
    let verifiedCount = 0;

    for (const item of results) {
      if (item.url !== pageUrl) continue;
      const targetPlan = targetPlans.find((pl) => pl.id === item.planId);
      if (!targetPlan) continue;
      seen = true;
      const expectedValues = collectPlanExpectedValues(item);
      const quoteVerified = verifyExtractedQuote(verifyQuote, item.evidenceQuote, expectedValues);
      if (quoteVerified) verifiedCount++;
      const hasAnyValue =
        item.monthlyPriceUsd !== null ||
        item.annualMonthlyPriceUsd !== null ||
        item.quotaSummary !== null ||
        (item.overagePolicy !== null && item.overagePolicy !== 'unknown') ||
        item.monthlyCreditAllowanceUsd !== null ||
        item.overageCreditMultiplier !== null ||
        item.isDeprecatedOrRetired;
      if (hasAnyValue && !quoteVerified) {
        hasInvalid = true;
      } else {
        entries.push({
          url: item.url,
          planId: item.planId,
          monthlyPriceUsd: item.monthlyPriceUsd,
          annualMonthlyPriceUsd: item.annualMonthlyPriceUsd,
          quotaSummary: item.quotaSummary,
          overagePolicy: item.overagePolicy,
          monthlyCreditAllowanceUsd: item.monthlyCreditAllowanceUsd,
          overageCreditMultiplier: item.overageCreditMultiplier,
          isDeprecatedOrRetired: item.isDeprecatedOrRetired,
          evidenceQuote: item.evidenceQuote,
        });
      }
    }
    return {
      entries,
      verifiedCount,
      valid: seen && !hasInvalid,
    };
  };

  type Tier2PageOutcome = {
    page: { url: string; text: string; pendingFingerprint: SourceFingerprint };
    flError?: string;
    flExhaustedSkippedMid?: boolean;
    flEval?: PageEvaluation;
    midError?: string;
    midEval?: PageEvaluation;
  };

  const pageOutcomes = await mapWithConcurrency<
    { url: string; text: string; pendingFingerprint: SourceFingerprint },
    Tier2PageOutcome
  >(extractionPages, concurrency, async (page) => {
    const targetPlans = plansByUrl.get(page.url) ?? [];
    const prompt = buildPlanExtractionPrompt({
      url: page.url,
      plans: targetPlans,
      documentText: page.text,
      includeUrlField: true,
      maxTextChars: 14000,
    });
    const verifyQuote = createEvidenceQuoteVerifier(page.text);
    const flRes = await geminiClient.generateJson('fl', prompt, PlanDocExtractionBatchSchema);
    let flError: string | undefined;
    let flExhaustedSkippedMid = false;
    let flEval: PageEvaluation | undefined;
    let needsMidRetry = false;

    if (!flRes.ok) {
      flError = flRes.error;
      if (flRes.exhausted) {
        // FL 일일 한도 소진 시 mid 폴백을 생략해 mid RPD 연쇄 소진을 방지
        flExhaustedSkippedMid = true;
      } else {
        needsMidRetry = true;
      }
    } else {
      flEval = evaluatePageResults(flRes.data.results, page.url, targetPlans, verifyQuote);
      needsMidRetry = !flEval.valid;
    }

    if (!needsMidRetry) {
      return { page, flError, flExhaustedSkippedMid, flEval };
    }

    const midRes = await geminiClient.generateJson('mid', prompt, PlanDocExtractionBatchSchema);
    if (!midRes.ok) {
      return { page, flError, flExhaustedSkippedMid, flEval, midError: midRes.error };
    }
    const midEval = evaluatePageResults(midRes.data.results, page.url, targetPlans, verifyQuote);
    return { page, flError, flExhaustedSkippedMid, flEval, midEval };
  });

  const applyPageEvaluation = (
    page: { url: string; pendingFingerprint: SourceFingerprint },
    evaluation: PageEvaluation
  ): boolean => {
    for (const entry of evaluation.entries) {
      extractions.set(entry.planId, entry);
    }
    if (evaluation.valid) {
      if (evaluation.verifiedCount > 0) {
        fingerprints[page.url] = page.pendingFingerprint;
        updatedFingerprints[page.url] = page.pendingFingerprint;
        fingerprintChanged = true;
        clearUnverifiedQuoteRetry(retryTracker, page.url);
      }
      return true;
    }
    return false;
  };

  const recordUnverifiedPageAttempt = (
    page: { url: string; pendingFingerprint: SourceFingerprint }
  ): void => {
    const attempts = recordUnverifiedQuoteAttempt(
      retryTracker,
      page.url,
      page.pendingFingerprint.contentHash,
      nowIso
    );
    const retrySuffix =
      maxUnverifiedQuoteRetries > 0
        ? ` (재시도 ${attempts}/${maxUnverifiedQuoteRetries})`
        : '';
    notes.push(`Tier2 검증된 근거 인용 없음 — 해시 저장 보류: ${page.url}${retrySuffix}`);
  };

  for (const outcome of pageOutcomes) {
    const { page, flError, flExhaustedSkippedMid, flEval, midError, midEval } = outcome;
    if (flExhaustedSkippedMid) {
      notes.push(`Tier2 FL 일일 한도 소진 — 미들급 폴백 생략: ${page.url} (${flError})`);
      failures.push({
        source: 'tier2-llm',
        url: page.url,
        error: flError ?? 'FL quota exhausted',
      });
      continue;
    }
    if (flError !== undefined) {
      notes.push(`Tier2 FL 추출 실패 — 미들급 폴백 재시도: ${page.url} (${flError})`);
    } else if (flEval) {
      applyPageEvaluation(page, flEval);
    }

    if (midError !== undefined) {
      // LLM 추출 실패 시 해시를 저장하지 않아 다음 실행에서 재시도하도록 한다
      failures.push({
        source: 'tier2-llm',
        url: page.url,
        error: midError,
      });
    } else if (midEval) {
      if (!applyPageEvaluation(page, midEval)) {
        notes.push(`Tier2 근거 인용 미검증으로 폐기: ${page.url}`);
        recordUnverifiedPageAttempt(page);
      } else if (midEval.verifiedCount === 0) {
        recordUnverifiedPageAttempt(page);
      }
    } else if (flEval && flEval.verifiedCount === 0) {
      recordUnverifiedPageAttempt(page);
    }
  }
  return { extractions, fingerprintChanged, updatedFingerprints };
}

function extractSummaryEntriesByModelId(raw: unknown, targets: Model[]): Map<string, unknown> {
  const entries = new Map<string, unknown>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item && typeof item === 'object' && typeof (item as { modelId?: unknown }).modelId === 'string') {
        entries.set((item as { modelId: string }).modelId, item);
      }
    }
    return entries;
  }
  if (!raw || typeof raw !== 'object') {
    return entries;
  }
  const obj = raw as Record<string, unknown>;
  if (Array.isArray(obj.results)) {
    for (const item of obj.results) {
      if (item && typeof item === 'object' && typeof (item as { modelId?: unknown }).modelId === 'string') {
        entries.set((item as { modelId: string }).modelId, item);
      }
    }
    return entries;
  }
  if (
    targets.length === 1 &&
    'summary' in obj &&
    'highlights' in obj &&
    !(targets[0].id in obj)
  ) {
    entries.set(targets[0].id, obj);
    return entries;
  }
  if (obj.summaries && typeof obj.summaries === 'object' && !Array.isArray(obj.summaries)) {
    for (const [k, v] of Object.entries(obj.summaries as Record<string, unknown>)) {
      entries.set(k, v);
    }
    return entries;
  }
  for (const [k, v] of Object.entries(obj)) {
    entries.set(k, v);
  }
  return entries;
}

async function runSummaryEnrichment(
  models: Model[],
  addedModelIds: string[],
  descriptions: Map<string, string>,
  geminiClient: GeminiClient | null,
  notes: string[],
  nowIso: string,
  enrichedSummaryModelIds: string[]
): Promise<void> {
  if (!geminiClient) return;
  const isBoilerplate = (summary: string) =>
    summary.includes('자동 편입된 모델입니다') || summary.includes('공식 모델 카탈로그에 등재된 모델입니다');

  const targets = models
    .filter((m) => addedModelIds.includes(m.id) || isBoilerplate(m.summary))
    .slice(0, 10);
  if (targets.length === 0) return;

  const payload = targets.map((model) => {
    const key = normalizeBenchmarkKey(model.name);
    const desc = descriptions.get(model.apiModelId.toLowerCase()) ?? descriptions.get(key) ?? null;
    return {
      modelId: model.id,
      name: model.name,
      provider: model.provider,
      modality: model.modality,
      isReasoning: model.isReasoning,
      contextWindow: model.contextWindow,
      maxOutputTokens: model.maxOutputTokens,
      officialPricing: model.officialPricing,
      benchmarks: model.benchmarks,
      vendorDescription: desc,
    };
  });

  const prompt = [
    'Write a concise factual Korean summary (1-2 sentences) and up to 3 short Korean highlight tags for each AI model below.',
    'Return ONLY a JSON object keyed by each exact modelId: {"<modelId>":{"summary":"...","highlights":["...","...","..."]}}',
    'Use ONLY the verified facts below. Never invent benchmark scores, prices, or features.',
    JSON.stringify(payload),
  ].join('\n');

  const res = await geminiClient.generateJson('fl', prompt, BatchSummaryEnrichmentRawSchema);
  if (!res.ok) return;

  const entriesByModelId = extractSummaryEntriesByModelId(res.data, targets);
  let enriched = 0;
  for (const model of targets) {
    const rawEntry = entriesByModelId.get(model.id);
    if (!rawEntry) continue;
    const validated = SummaryEnrichmentSchema.safeParse(rawEntry);
    if (!validated.success) continue;
    model.summary = validated.data.summary.trim();
    const cleanedHighlights = validated.data.highlights.map((h) => h.trim()).filter(Boolean).slice(0, 4);
    if (cleanedHighlights.length > 0) {
      model.highlights = cleanedHighlights;
    }
    model.lastVerifiedAt = nowIso;
    if (!enrichedSummaryModelIds.includes(model.id)) {
      enrichedSummaryModelIds.push(model.id);
    }
    enriched++;
  }
  if (enriched > 0) {
    notes.push(`FL급 한국어 요약·특징 보강 완료 (${enriched}개 모델)`);
  }
}

function slugifyBriefingId(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 60);
}

export function generateModelBriefings(
  beforeModels: Model[],
  afterModels: Model[],
  addedModelIds: string[],
  existingBriefings: Briefing[],
  nowDate: string,
  nowIso: string
): Briefing[] {
  const existingIds = new Set(existingBriefings.map((b) => b.id));
  const out: Briefing[] = [];

  for (const id of addedModelIds) {
    const model = afterModels.find((m) => m.id === id);
    if (!model) continue;
    const bId = `brief-${nowDate}-new-${slugifyBriefingId(model.id)}`;
    if (existingIds.has(bId)) continue;
    existingIds.add(bId);
    const priceLabel =
      model.officialPricing.inputPer1M !== null && model.officialPricing.outputPer1M !== null
        ? `$${model.officialPricing.inputPer1M} / $${model.officialPricing.outputPer1M} per 1M`
        : '단가 미공개';
    out.push({
      id: bId,
      date: nowDate,
      detectedAt: nowIso,
      type: 'new-model',
      severity: 'info',
      title: `${model.name} 카탈로그 신규 편입`,
      summary: `${model.provider}의 ${model.name} 모델이 공개 API 카탈로그 동기화를 통해 신규 편입되었습니다.`,
      relatedPlanIds: [],
      relatedModelIds: [model.id],
      metricsDelta: {
        label: 'Input / Output 1M 단가',
        before: null,
        after: priceLabel,
      },
      verifiedBy: 'tier1-api',
      sourceUrls: model.sourceUrls.slice(0, 2),
    });
  }

  const beforeMap = new Map(beforeModels.map((m) => [m.id, m]));
  for (const model of afterModels) {
    const prev = beforeMap.get(model.id);
    if (!prev) continue;
    const bIn = prev.officialPricing.inputPer1M;
    const aIn = model.officialPricing.inputPer1M;
    const bOut = prev.officialPricing.outputPer1M;
    const aOut = model.officialPricing.outputPer1M;
    if (bIn === null || aIn === null || bOut === null || aOut === null) continue;
    if (bIn === aIn && bOut === aOut) continue;
    const inPct = bIn === 0 ? (aIn > 0 ? 100 : 0) : Math.abs(((aIn - bIn) / bIn) * 100);
    const outPct = bOut === 0 ? (aOut > 0 ? 100 : 0) : Math.abs(((aOut - bOut) / bOut) * 100);
    if (inPct < 10 && outPct < 10) continue;
    const bId = `brief-${nowDate}-price-${slugifyBriefingId(model.id)}`;
    if (existingIds.has(bId)) continue;
    existingIds.add(bId);
    const isDrop = aIn <= bIn && aOut <= bOut && (aIn < bIn || aOut < bOut);
    const isIncrease = aIn >= bIn && aOut >= bOut && (aIn > bIn || aOut > bOut);
    const actionLabel = isDrop ? '인하' : isIncrease ? '인상' : '변동';
    out.push({
      id: bId,
      date: nowDate,
      detectedAt: nowIso,
      type: isDrop ? 'price-drop' : 'price-increase',
      severity: isDrop ? 'signal' : 'caution',
      title: `${model.name} API 단가 ${actionLabel} 감지`,
      summary: `카탈로그/문서 동기화에서 ${model.name}의 입력/출력 1M 단가 ${actionLabel}이 감지되었습니다.`,
      relatedPlanIds: [],
      relatedModelIds: [model.id],
      metricsDelta: {
        label: 'Input / Output 1M 단가',
        before: `$${bIn} / $${bOut}`,
        after: `$${aIn} / $${aOut}`,
      },
      verifiedBy: 'tier1-api',
      sourceUrls: model.sourceUrls.slice(0, 2),
    });
  }

  return out;
}

async function runMidTierFinalReview(
  params: {
    beforeModels: Model[];
    afterModels: Model[];
    beforePlans: Plan[];
    afterPlans: Plan[];
    addedModelIds: string[];
    updatedModelIds: string[];
    enrichedSummaryModelIds: string[];
    updatedPlanIds: string[];
    priceConflicts: PriceConflict[];
  },
  geminiClient: GeminiClient | null,
  notes: string[]
): Promise<{ approved: boolean; issues: string[] }> {
  if (!geminiClient) {
    notes.push('미들급 최종 검수 불가 (GEMINI_API_KEY 미설정 — fail-closed 수동 검토 전환)');
    return {
      approved: false,
      issues: ['GEMINI_API_KEY 미설정으로 최종 QA 검수를 수행할 수 없음'],
    };
  }
  const beforeModelMap = new Map(params.beforeModels.map((m) => [m.id, m]));
  const beforePlanMap = new Map(params.beforePlans.map((p) => [p.id, p]));
  const diffPayload = {
    addedModels: params.addedModelIds.slice(0, 20).map((id) => {
      const m = params.afterModels.find((x) => x.id === id);
      return m
        ? {
            id: m.id,
            name: m.name,
            apiModelId: m.apiModelId,
            pricing: m.officialPricing,
            contextWindow: m.contextWindow,
            maxOutputTokens: m.maxOutputTokens,
            summary: m.summary,
            highlights: m.highlights,
          }
        : { id };
    }),
    updatedModels: params.updatedModelIds.slice(0, 20).map((id) => {
      const prev = beforeModelMap.get(id);
      const cur = params.afterModels.find((x) => x.id === id);
      return {
        id,
        beforePricing: prev?.officialPricing ?? null,
        afterPricing: cur?.officialPricing ?? null,
        beforeContextWindow: prev?.contextWindow ?? null,
        afterContextWindow: cur?.contextWindow ?? null,
        beforeMaxOutputTokens: prev?.maxOutputTokens ?? null,
        afterMaxOutputTokens: cur?.maxOutputTokens ?? null,
        beforeSummary: prev?.summary ?? null,
        afterSummary: cur?.summary ?? null,
      };
    }),
    enrichedSummaries: params.enrichedSummaryModelIds.slice(0, 15).map((id) => {
      const cur = params.afterModels.find((x) => x.id === id);
      return cur ? { id, name: cur.name, summary: cur.summary, highlights: cur.highlights } : { id };
    }),
    updatedPlans: params.updatedPlanIds.slice(0, 20).map((id) => {
      const prev = beforePlanMap.get(id);
      const cur = params.afterPlans.find((x) => x.id === id);
      return {
        id,
        name: cur?.name ?? id,
        before: prev
          ? {
              monthlyPriceUsd: prev.monthlyPriceUsd,
              annualMonthlyPriceUsd: prev.annualMonthlyPriceUsd,
              quotaType: prev.quotaType,
              quotaSummary: prev.quotaSummary,
              monthlyCreditAllowanceUsd: prev.monthlyCreditAllowanceUsd ?? null,
              overageCreditMultiplier: prev.overageCreditMultiplier ?? null,
              status: prev.status,
            }
          : null,
        after: cur
          ? {
              monthlyPriceUsd: cur.monthlyPriceUsd,
              annualMonthlyPriceUsd: cur.annualMonthlyPriceUsd,
              quotaType: cur.quotaType,
              quotaSummary: cur.quotaSummary,
              monthlyCreditAllowanceUsd: cur.monthlyCreditAllowanceUsd ?? null,
              overageCreditMultiplier: cur.overageCreditMultiplier ?? null,
              status: cur.status,
            }
          : null,
      };
    }),
    priceConflicts: params.priceConflicts.slice(0, 15),
  };

  const prompt = [
    'You are the final QA reviewer for an AI model pricing ledger.',
    'Check the diff below for: (1) 1K vs 1M unit mistakes, (2) swapped input/output prices, (3) obvious duplicate or derivative model additions, (4) fabricated numbers in summaries/highlights, (5) wrong subscription plan prices or quotas.',
    'Return ONLY JSON: {"approved":boolean,"issues":["..."]}',
    'Approve if everything looks plausible and consistent. Set approved=false only for concrete suspicious issues.',
    JSON.stringify(diffPayload),
  ].join('\n');

  const res = await geminiClient.generateJson('mid', prompt, FinalReviewSchema);
  if (!res.ok) {
    notes.push(`미들급 최종 검수 실패 — fail-closed 수동 검토 전환 (${res.error})`);
    return {
      approved: false,
      issues: [`최종 QA 호출/스키마 실패: ${res.error}`],
    };
  }
  notes.push(`미들급 최종 검수 완료 (${res.model}: ${res.data.approved ? '통과' : `보류 ${res.data.issues.length}건`})`);
  return res.data;
}

async function fetchIsolatedWithReader<T>(
  source: string,
  url: string,
  fetchFn: FetchFn,
  timeoutMs: number,
  readBody: (response: Response, signal: AbortSignal) => Promise<T>,
  hostPolicy: HostPolicy = firstPartyHostPolicy,
  headers?: Record<string, string>
): Promise<{ ok: true; data: T } | { ok: false; failure: SourceFailure }> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await safeFetch(url, {
        fetchFn,
        signal: controller.signal,
        headers: { 'User-Agent': 'ValueRateAI-Sync/1.0', ...(headers ?? {}) },
        hostPolicy,
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        return {
          ok: false,
          failure: { source, url, error: `HTTP ${response.status} ${response.statusText}` },
        };
      }
      const data = await readBody(response, controller.signal);
      return { ok: true, data };
    } finally {
      clearTimeout(timer);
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

async function fetchIsolatedBuffer(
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

async function fetchIsolatedJson<T = unknown>(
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

function loadDatasets(rootDir: string) {
  const plans = PlansDatasetSchema.parse(
    JSON.parse(readFileSync(resolve(rootDir, 'data/plans.json'), 'utf-8'))
  );
  const models = ModelsDatasetSchema.parse(
    JSON.parse(readFileSync(resolve(rootDir, 'data/models.json'), 'utf-8'))
  );
  const briefings = BriefingsDatasetSchema.parse(
    JSON.parse(readFileSync(resolve(rootDir, 'data/briefings.json'), 'utf-8'))
  );
  return { plans, models, briefings };
}

function evaluatePriceTransition(
  before: number | null,
  after: number | null
): { isJump: boolean; changePercent: number | null } {
  if (before === after) return { isJump: false, changePercent: null };
  const beforePos = before !== null && before > 0;
  const afterPos = after !== null && after > 0;
  if (!beforePos && afterPos) {
    return { isJump: true, changePercent: null };
  }
  if (beforePos && !afterPos) {
    return { isJump: true, changePercent: 100 };
  }
  if (beforePos && afterPos) {
    const changePercent = Math.abs(((after - before) / before) * 100);
    return { isJump: changePercent >= 50, changePercent };
  }
  return { isJump: false, changePercent: null };
}

export function detectPriceJumps(before: Model[], after: Model[]): PriceJump[] {
  const beforeMap = new Map(before.map((m) => [m.id, m]));
  const jumps: PriceJump[] = [];
  for (const model of after) {
    const prev = beforeMap.get(model.id);
    if (!prev) continue;
    const fields = ['inputPer1M', 'outputPer1M', 'cachedInputPer1M'] as const;
    for (const field of fields) {
      const b = prev.officialPricing[field];
      const a = model.officialPricing[field];
      const transition = evaluatePriceTransition(b, a);
      if (transition.isJump) {
        jumps.push({
          modelId: model.id,
          field,
          before: b,
          after: a,
          changePercent: transition.changePercent,
        });
      }
    }
    const prevNativeRate = prev.officialPricing.nativePricing?.rateUsd ?? null;
    const nextNativeRate = model.officialPricing.nativePricing?.rateUsd ?? null;
    const nativeTransition = evaluatePriceTransition(prevNativeRate, nextNativeRate);
    if (nativeTransition.isJump) {
      jumps.push({
        modelId: model.id,
        field: 'nativePricing.rateUsd',
        before: prevNativeRate,
        after: nextNativeRate,
        changePercent: nativeTransition.changePercent,
      });
    }
  }
  return jumps;
}

export function detectPlanPriceJumps(before: Plan[], after: Plan[]): PlanPriceJump[] {
  const beforeMap = new Map(before.map((p) => [p.id, p]));
  const jumps: PlanPriceJump[] = [];
  for (const plan of after) {
    const prev = beforeMap.get(plan.id);
    if (!prev) continue;
    const fields = [
      'monthlyPriceUsd',
      'annualMonthlyPriceUsd',
      'monthlyCreditAllowanceUsd',
      'overageCreditMultiplier',
    ] as const;
    for (const field of fields) {
      const b = prev[field] ?? null;
      const a = plan[field] ?? null;
      const transition = evaluatePriceTransition(b, a);
      if (transition.isJump) {
        jumps.push({
          planId: plan.id,
          field,
          before: b,
          after: a,
          changePercent: transition.changePercent,
        });
      }
    }
  }
  return jumps;
}

export function detectRetiredTransitions(before: Model[], after: Model[]): string[] {
  const beforeMap = new Map(before.map((m) => [m.id, m]));
  return after
    .filter((m) => m.status === 'retired' && beforeMap.get(m.id)?.status !== 'retired')
    .map((m) => m.id);
}

export function evaluateReviewGate(params: {
  priceJumps: PriceJump[];
  planPriceJumps: PlanPriceJump[];
  quotaChanges: string[];
  retiredTransitions: string[];
  priceConflicts?: PriceConflict[];
  changedCount: number;
  totalCount: number;
}): { requiresReview: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const formatChangePct = (pct: number | null) =>
    pct === null ? '기준값 0/미설정' : `${pct.toFixed(1)}%`;
  if (params.priceJumps.length > 0) {
    reasons.push(
      `모델 가격 50% 이상 급변 ${params.priceJumps.length}건: ${params.priceJumps
        .map((j) => `${j.modelId}.${j.field} ${j.before}→${j.after} (${formatChangePct(j.changePercent)})`)
        .join(', ')}`
    );
  }
  if (params.planPriceJumps.length > 0) {
    reasons.push(
      `구독료 50% 이상 급변 ${params.planPriceJumps.length}건: ${params.planPriceJumps
        .map(
          (j) =>
            `${j.planId}${j.field ? `.${j.field}` : ''} ${j.before}→${j.after} (${formatChangePct(j.changePercent)})`
        )
        .join(', ')}`
    );
  }
  const priceConflicts = (params.priceConflicts ?? []).filter((c) => c.blocking !== false);
  if (priceConflicts.length > 0) {
    reasons.push(
      `교차 출처 가격 충돌(>=15%) ${priceConflicts.length}건: ${priceConflicts
        .slice(0, 5)
        .map(
          (c) =>
            `${c.modelId} (models.dev $${c.modelsDevPrice.inputPer1M}/$${c.modelsDevPrice.outputPer1M} vs ${c.altSource} $${c.altPrice.inputPer1M}/$${c.altPrice.outputPer1M})`
        )
        .join(', ')}`
    );
  }
  if (params.quotaChanges.length > 0) {
    reasons.push(`공식 한도 변경 감지: ${params.quotaChanges.join(', ')}`);
  }
  if (params.totalCount > 0 && params.changedCount / params.totalCount > 0.3) {
    reasons.push(
      `전체 항목의 30% 이상 동시 변경: ${params.changedCount}/${params.totalCount}`
    );
  }
  if (params.retiredTransitions.length > 0) {
    reasons.push(`retired 전환 발생: ${params.retiredTransitions.join(', ')}`);
  }
  return { requiresReview: reasons.length > 0, reasons };
}

export async function runSync(options: RunSyncOptions = {}): Promise<{
  report: SyncReport;
  plans: Plan[];
  models: Model[];
  briefings: Briefing[];
}> {
  const dryRun = options.dryRun ?? false;
  const offline = options.offline ?? false;
  const fetchFn: FetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 15000;
  const concurrency = options.concurrency ?? DEFAULT_HTTP_CONCURRENCY;
  const now = options.now ?? new Date();
  const nowIso = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const rootDir = options.rootDir ?? process.cwd();

  const loaded =
    options.plans && options.models && options.briefings
      ? { plans: options.plans, models: options.models, briefings: options.briefings }
      : loadDatasets(rootDir);

  const plans: Plan[] = JSON.parse(JSON.stringify(loaded.plans));
  const models: Model[] = JSON.parse(JSON.stringify(loaded.models));
  const briefings: Briefing[] = JSON.parse(JSON.stringify(loaded.briefings));

  const failures: SourceFailure[] = [];
  const tier2Notes: string[] = [];
  const addedModelIds: string[] = [];
  const updatedModelIds: string[] = [];
  const verifiedModelIds: string[] = [];
  const enrichedSummaryModelIds: string[] = [];
  const updatedPlanIds: string[] = [];
  const verifiedPlanIds: string[] = [];
  const quotaChanges: string[] = [];
  const newBriefings: Briefing[] = [];
  const existingBriefingIds = new Set(briefings.map((b) => b.id));
  const fingerprints: SourceFingerprintMap = options.fingerprints
    ? JSON.parse(JSON.stringify(options.fingerprints))
    : loadFingerprints(rootDir);
  const unverifiedRetryTracker: UnverifiedQuoteRetryTracker = {
    state: loadUnverifiedQuoteRetryState(rootDir),
    changed: false,
  };
  const maxUnverifiedQuoteRetries =
    options.maxUnverifiedQuoteRetries ?? DEFAULT_UNVERIFIED_QUOTE_RETRY_CAP;
  let fingerprintChanged = false;
  let priceConflicts: PriceConflict[] = [];
  let informationalPriceConflicts: PriceConflict[] = [];
  const geminiApiKey = ((process.env.GEMINI_API_KEY ?? process.env.GOOGLE_GENERATIVE_AI_API_KEY) ?? '').trim();
  const geminiClient = options.geminiClient ?? (geminiApiKey ? new GeminiClient({ apiKey: geminiApiKey }) : null);
  const nowDate = nowIso.slice(0, 10);

  if (offline) {
    tier2Notes.push('오프라인 모드: 네트워크 소스를 모두 건너뜁니다.');
  } else {
    // ---------- 독립 원격 소스 동시 프리페치 + 실행 단위 공유 URL 캐시 ----------
    const docCache = createDocFetchCache(fingerprints, fetchFn, timeoutMs, nowIso, concurrency);
    const initialModelUrls = collectTier1ModelUrls(models);
    const aaKey = (process.env.ARTIFICIAL_ANALYSIS_API_KEY ?? '').trim();

    const aaPrefetchPromise = aaKey
      ? prefetchJsonIsolated('tier1-artificialanalysis', AA_URL, fetchFn, timeoutMs, {
          Accept: 'application/json',
          'x-api-key': aaKey,
        }, AA_HOST_POLICY)
      : null;
    const epochPrefetchPromise = prefetchEpochZip(fetchFn, timeoutMs);
    const catalogsPrefetchPromise = prefetchStructuredCatalogs(fetchFn, timeoutMs);
    const tier1DocPrefetchPromise = docCache.prefetch(initialModelUrls, concurrency);

    // ---------- Tier 2 (독립 스테이지)와 모델 스테이지 병렬 실행 ----------
    const t2Failures: SourceFailure[] = [];
    const t2Notes: string[] = [];
    const t2FingerprintsSnapshot: SourceFingerprintMap = JSON.parse(JSON.stringify(fingerprints));

    const tier2Promise = runTier2Plans(
      plans,
      docCache,
      t2Failures,
      t2Notes,
      nowIso,
      verifiedPlanIds,
      t2FingerprintsSnapshot,
      geminiClient,
      concurrency,
      unverifiedRetryTracker,
      maxUnverifiedQuoteRetries
    );

    const modelStagesPromise = (async () => {
      // ---------- Tier 1-A: Artificial Analysis 공식 Data API (API 키 설정 시) ----------
      await runArtificialAnalysis(
        models,
        fetchFn,
        timeoutMs,
        failures,
        tier2Notes,
        nowIso,
        addedModelIds,
        updatedModelIds,
        aaPrefetchPromise
      );

      // ---------- Tier 1-B: Epoch AI Benchmarking Hub (무인증 공개 데이터) ----------
      const epochIndex = await runEpochBenchmarks(
        models,
        fetchFn,
        timeoutMs,
        failures,
        tier2Notes,
        nowIso,
        updatedModelIds,
        epochPrefetchPromise
      );

      // ---------- Tier 1-C: 5중 구조화 카탈로그 (models.dev · OpenRouter · LiteLLM · Vercel · genai-prices) ----------
      const catalogRes = await runStructuredPricingCatalogs(
        models,
        epochIndex,
        fetchFn,
        timeoutMs,
        failures,
        tier2Notes,
        now,
        nowIso,
        addedModelIds,
        updatedModelIds,
        verifiedModelIds,
        catalogsPrefetchPromise
      );

      // ---------- Tier 1: 제조사 공식 모델 문서 (해시 변경분만 FL 추출, 실패 시 미들급 폴백) ----------
      const t1Changed = await runTier1Models(
        models,
        docCache,
        failures,
        tier2Notes,
        nowIso,
        updatedModelIds,
        verifiedModelIds,
        fingerprints,
        geminiClient,
        concurrency,
        options.maxTier1UnchangedRetries ?? DEFAULT_TIER1_UNCHANGED_RETRY_CAP,
        unverifiedRetryTracker,
        maxUnverifiedQuoteRetries
      );
      await tier1DocPrefetchPromise;

      return { catalogRes, t1Changed };
    })();

    const [{ catalogRes, t1Changed }, t2Res] = await Promise.all([
      modelStagesPromise,
      tier2Promise,
    ]);
    priceConflicts = catalogRes.priceConflicts;
    informationalPriceConflicts = catalogRes.informationalPriceConflicts;
    fingerprintChanged = fingerprintChanged || t1Changed || t2Res.fingerprintChanged;
    failures.push(...t2Failures);
    tier2Notes.push(...t2Notes);
    Object.assign(fingerprints, t2Res.updatedFingerprints);

    const extractions = t2Res.extractions;
    for (const [planId, extraction] of extractions) {
      const plan = plans.find((p) => p.id === planId && p.sourceUrls.includes(extraction.url));
      if (!plan) continue;

      if (extraction.isDeprecatedOrRetired) {
        if (plan.status !== 'retired') {
          plan.status = 'retired';
          plan.cautionReason = plan.cautionReason ?? '공식 문서 단종 확인 (Tier 2)';
          plan.lastVerifiedAt = nowIso;
          if (!updatedPlanIds.includes(plan.id)) updatedPlanIds.push(plan.id);
          tier2Notes.push(`retired 전환 후보 감지 (수동 확인 게이트): ${plan.id} via ${extraction.url}`);
          const bId = `brief-${nowDate}-${plan.id}-retire`;
          if (!existingBriefingIds.has(bId)) {
            existingBriefingIds.add(bId);
            newBriefings.push({
              id: bId,
              date: nowDate,
              detectedAt: nowIso,
              type: 'deprecation',
              severity: 'caution',
              title: `${plan.vendor} ${plan.name} 요금제 종료 감지`,
              summary: `공식 문서 구조화 추출로 ${plan.vendor} ${plan.name}의 단종이 확인되어 상태를 retired로 전환했습니다.`,
              relatedPlanIds: [plan.id],
              relatedModelIds: [],
              metricsDelta: {
                label: '플랜 운영 상태',
                before: 'active',
                after: 'retired',
              },
              verifiedBy: 'tier2-llm-doc',
              sourceUrls: [extraction.url],
            });
          }
        }
        continue;
      }

      if (
        extraction.monthlyPriceUsd === null &&
        extraction.annualMonthlyPriceUsd === null &&
        extraction.quotaSummary === null &&
        (extraction.overagePolicy === null || extraction.overagePolicy === 'unknown') &&
        extraction.monthlyCreditAllowanceUsd === null &&
        extraction.overageCreditMultiplier === null
      ) {
        continue;
      }

      const before = plan.monthlyPriceUsd;
      const beforeAnnual = plan.annualMonthlyPriceUsd;
      const beforeQuotaType = plan.quotaType;
      const beforeQuota = plan.quotaSummary;
      const beforeOveragePolicy = plan.overagePolicy;
      const beforeCredit = plan.monthlyCreditAllowanceUsd;
      const beforeOverageMult = plan.overageCreditMultiplier;
      let planChanged = false;
      let confirmedCurrentValue = false;
      let structuredQuotaChanged = false;

      if (extraction.monthlyPriceUsd !== null) {
        if (extraction.monthlyPriceUsd !== before) {
          if (plan.priceTier === 'free' && extraction.monthlyPriceUsd !== 0) {
            tier2Notes.push(`Tier2 무료 플랜 유료 가격 무시: ${plan.id} (${extraction.monthlyPriceUsd})`);
          } else {
            plan.monthlyPriceUsd = extraction.monthlyPriceUsd;
            planChanged = true;
          }
        } else {
          confirmedCurrentValue = true;
        }
      }
      if (extraction.annualMonthlyPriceUsd !== null) {
        if (extraction.annualMonthlyPriceUsd !== beforeAnnual) {
          plan.annualMonthlyPriceUsd = extraction.annualMonthlyPriceUsd;
          planChanged = true;
        } else {
          confirmedCurrentValue = true;
        }
      }
      if (extraction.overagePolicy !== null && extraction.overagePolicy !== 'unknown') {
        if (extraction.overagePolicy !== beforeOveragePolicy) {
          plan.overagePolicy = extraction.overagePolicy;
          planChanged = true;
          structuredQuotaChanged = true;
        } else {
          confirmedCurrentValue = true;
        }
      }
      if (extraction.monthlyCreditAllowanceUsd !== null) {
        if (extraction.monthlyCreditAllowanceUsd !== beforeCredit) {
          if (plan.quotaType === 'undisclosed') {
            plan.quotaType = 'credits';
          }
          plan.monthlyCreditAllowanceUsd = extraction.monthlyCreditAllowanceUsd;
          planChanged = true;
          structuredQuotaChanged = true;
        } else {
          confirmedCurrentValue = true;
        }
      }
      if (extraction.overageCreditMultiplier !== null) {
        if (extraction.overageCreditMultiplier !== beforeOverageMult) {
          plan.overageCreditMultiplier = extraction.overageCreditMultiplier;
          planChanged = true;
          structuredQuotaChanged = true;
        } else {
          confirmedCurrentValue = true;
        }
      }
      if (beforeQuotaType !== plan.quotaType) {
        structuredQuotaChanged = true;
      }

      const trimmedQuota =
        extraction.quotaSummary !== null && extraction.quotaSummary.trim().length > 0
          ? extraction.quotaSummary.trim()
          : null;
      if (trimmedQuota !== null) {
        if (beforeQuota !== null && trimmedQuota === beforeQuota.trim()) {
          confirmedCurrentValue = true;
        } else if (beforeQuota === null || structuredQuotaChanged) {
          if (plan.quotaType === 'undisclosed') {
            plan.quotaType = /credit/i.test(trimmedQuota) ? 'credits' : 'rolling-window';
          }
          plan.quotaSummary = trimmedQuota;
          planChanged = true;
        } else {
          confirmedCurrentValue = true;
          tier2Notes.push(
            `Tier2 quotaSummary 문구 차이 보존 (구조화 한도 변경 없음): ${plan.id} — 기존 유지, 추출="${trimmedQuota}"`
          );
        }
      }

      if (!planChanged) {
        if (confirmedCurrentValue) {
          plan.lastVerifiedAt = nowIso;
          if (!verifiedPlanIds.includes(plan.id)) verifiedPlanIds.push(plan.id);
        }
        continue;
      }
      plan.lastVerifiedAt = nowIso;
      if (!updatedPlanIds.includes(plan.id)) updatedPlanIds.push(plan.id);
      const priceChanged = before !== plan.monthlyPriceUsd;
      const quotaChanged = beforeQuota !== plan.quotaSummary || structuredQuotaChanged;
      if (quotaChanged && !quotaChanges.includes(plan.id)) quotaChanges.push(plan.id);
      if (priceChanged || quotaChanged) {
        const bId = `brief-${nowDate}-${plan.id}-${priceChanged ? 'price' : 'quota'}`;
        if (!existingBriefingIds.has(bId)) {
          existingBriefingIds.add(bId);
          const quotaDelta =
            beforeQuota !== plan.quotaSummary
              ? {
                  label: '공식 한도 요약',
                  before: beforeQuota ?? '미공개',
                  after: plan.quotaSummary ?? '미공개',
                }
              : beforeCredit !== plan.monthlyCreditAllowanceUsd
                ? {
                    label: '월 포함 크레딧',
                    before: beforeCredit === null ? '미공개' : `$${beforeCredit}`,
                    after:
                      plan.monthlyCreditAllowanceUsd === null
                        ? '미공개'
                        : `$${plan.monthlyCreditAllowanceUsd}`,
                  }
                : beforeOveragePolicy !== plan.overagePolicy
                  ? {
                      label: '초과 과금 정책',
                      before: beforeOveragePolicy,
                      after: plan.overagePolicy,
                    }
                  : {
                      label: '초과 크레딧 배수',
                      before: beforeOverageMult === null ? '미공개' : `${beforeOverageMult}x`,
                      after:
                        plan.overageCreditMultiplier === null
                          ? '미공개'
                          : `${plan.overageCreditMultiplier}x`,
                    };
          newBriefings.push({
            id: bId,
            date: nowDate,
            detectedAt: nowIso,
            type: priceChanged ? 'plan-price-change' : 'quota-change',
            severity: 'info',
            title: `${plan.vendor} ${plan.name} ${priceChanged ? '구독료' : '한도'} 변경 감지`,
            summary: `공식 문서 구조화 추출로 ${plan.vendor} ${plan.name}의 ${priceChanged ? '구독료' : '공식 한도 요약'}이 갱신되었습니다.`,
            relatedPlanIds: [plan.id],
            relatedModelIds: [],
            metricsDelta: priceChanged
              ? {
                  label: '월 요금',
                  before: `$${before}`,
                  after: `$${plan.monthlyPriceUsd}`,
                }
              : quotaDelta,
            verifiedBy: 'tier2-llm-doc',
            sourceUrls: [extraction.url],
          });
        }
      }
    }
    // ---------- FL급 한국어 요약·특징 보강 (30% 수치 변경 게이트와 분리) ----------
    await runSummaryEnrichment(
      models,
      addedModelIds,
      catalogRes.descriptions,
      geminiClient,
      tier2Notes,
      nowIso,
      enrichedSummaryModelIds
    );

    // ---------- 신규 모델·단가 변동 브리핑 자동 발행 ----------
    newBriefings.push(
      ...generateModelBriefings(loaded.models, models, addedModelIds, [...newBriefings, ...briefings], nowDate, nowIso)
    );
  }

  // ---------- 이상치 가드 + 미들급 최종 검수 ----------
  const beforeModels = loaded.models;
  const beforePlans = loaded.plans;
  const priceJumps = detectPriceJumps(beforeModels, models);
  const planPriceJumps = detectPlanPriceJumps(beforePlans, plans);
  const retiredTransitions = [
    ...detectRetiredTransitions(beforeModels, models),
    ...plans
      .filter((p) => p.status === 'retired' && beforePlans.find((x) => x.id === p.id)?.status !== 'retired')
      .map((p) => `plan:${p.id}`),
  ];
  const changedTotal = new Set([...addedModelIds, ...updatedModelIds, ...updatedPlanIds]).size;
  const totalCount = beforeModels.length + beforePlans.length;
  const gate = evaluateReviewGate({
    priceJumps,
    planPriceJumps,
    quotaChanges,
    retiredTransitions,
    priceConflicts,
    changedCount: changedTotal,
    totalCount,
  });

  if (!offline && (changedTotal > 0 || enrichedSummaryModelIds.length > 0)) {
    const midReview = await runMidTierFinalReview(
      {
        beforeModels,
        afterModels: models,
        beforePlans,
        afterPlans: plans,
        addedModelIds,
        updatedModelIds,
        enrichedSummaryModelIds,
        updatedPlanIds,
        priceConflicts,
      },
      geminiClient,
      tier2Notes
    );
    if (!midReview.approved) {
      gate.requiresReview = true;
      const reasonText =
        midReview.issues.length > 0 ? midReview.issues.join(' / ') : '상세 사유 미기재';
      gate.reasons.push(`미들급 최종 검수 보류: ${reasonText}`);
    }
  }

  const provenanceCounts = summarizePricingProvenance(models);
  tier2Notes.push(formatProvenanceSummaryLine(provenanceCounts));

  const report: SyncReport = {
    dryRun,
    ranAt: nowIso,
    failures,
    priceJumps,
    planPriceJumps,
    quotaChanges,
    retiredTransitions,
    changedCount: changedTotal,
    totalCount,
    requiresReview: gate.requiresReview,
    reviewReasons: gate.reasons,
    addedModelIds,
    updatedModelIds,
    updatedPlanIds,
    tier2Notes,
    provenanceCounts,
    priceConflictsCount: priceConflicts.length,
    ...(priceConflicts.length > 0 ? { priceConflicts: priceConflicts.slice(0, 10) } : {}),
    informationalPriceConflictsCount: informationalPriceConflicts.length,
    ...(informationalPriceConflicts.length > 0
      ? { informationalPriceConflicts: informationalPriceConflicts.slice(0, 10) }
      : {}),
    ...(geminiClient ? { geminiUsage: geminiClient.getUsageSummary() } : {}),
  };

  const finalBriefings = [...newBriefings, ...briefings];
  PlansDatasetSchema.parse(plans);
  ModelsDatasetSchema.parse(models);
  BriefingsDatasetSchema.parse(finalBriefings);
  if (!dryRun) {
    mkdirSync(resolve(rootDir, 'data'), { recursive: true });
    if (updatedPlanIds.length > 0 || verifiedPlanIds.length > 0) {
      writeFileSync(resolve(rootDir, 'data/plans.json'), `${JSON.stringify(plans, null, 2)}\n`, 'utf-8');
    }
    if (
      addedModelIds.length > 0 ||
      updatedModelIds.length > 0 ||
      enrichedSummaryModelIds.length > 0 ||
      verifiedModelIds.length > 0
    ) {
      writeFileSync(resolve(rootDir, 'data/models.json'), `${JSON.stringify(models, null, 2)}\n`, 'utf-8');
    }
    if (newBriefings.length > 0) {
      writeFileSync(
        resolve(rootDir, 'data/briefings.json'),
        `${JSON.stringify(finalBriefings, null, 2)}\n`,
        'utf-8'
      );
    }
    if (fingerprintChanged) {
      writeFileSync(
        resolve(rootDir, 'data/source-fingerprints.json'),
        `${JSON.stringify(fingerprints, null, 2)}\n`,
        'utf-8'
      );
    }
    if (unverifiedRetryTracker.changed) {
      writeFileSync(
        resolve(rootDir, 'data/unverified-quote-retries.json'),
        `${JSON.stringify(unverifiedRetryTracker.state, null, 2)}\n`,
        'utf-8'
      );
    }
  }

  return { report, plans, models, briefings: finalBriefings };
}

const isMain =
  import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` ||
  process.argv[1]?.endsWith('sync.ts') ||
  process.argv[1]?.endsWith('sync.js');

if (isMain) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const offline = args.includes('--offline');
  const { report } = await runSync({ dryRun, offline });
  const summary = {
    ...report,
    failures: report.failures.slice(0, 20),
    failuresTotal: report.failures.length,
  };
  console.log(JSON.stringify(summary, null, 2));

  mkdirSync(resolve(process.cwd(), 'reports'), { recursive: true });
  writeFileSync(
    resolve(process.cwd(), 'reports/sync-report.json'),
    `${JSON.stringify(summary, null, 2)}\n`,
    'utf-8'
  );
  if (process.env.GITHUB_OUTPUT) {
    const reasonsLine = report.reviewReasons.join(' | ').replace(/[\r\n]+/g, ' ').slice(0, 600);
    writeFileSync(
      process.env.GITHUB_OUTPUT,
      `requires_review=${report.requiresReview}\nchanged_count=${report.changedCount}\nfailures=${report.failures.length}\nreview_reasons=${reasonsLine}\n`,
      { encoding: 'utf-8', flag: 'a' }
    );
  }
  if (report.requiresReview && !dryRun) {
    console.error('[REVIEW REQUIRED] 이상치 가드로 자동 커밋을 중단합니다. reports/sync-report.json 확인 후 PR로 처리하세요.');
    process.exitCode = 2;
  }
}
