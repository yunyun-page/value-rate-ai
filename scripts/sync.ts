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
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { z } from 'zod';
import {
  BriefingsDatasetSchema,
  ModelsDatasetSchema,
  PlansDatasetSchema,
  PlanDocExtractionSchema,
  isFirstPartyUrl,
  type Briefing,
  type Model,
  type Plan,
} from '../shared/schema';
import { verifyEvidenceQuote } from '../shared/evidence';

export { normalizeEvidenceText, verifyEvidenceQuote } from '../shared/evidence';

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface SourceFailure {
  source: string;
  url: string;
  error: string;
}

export interface PriceJump {
  modelId: string;
  field: 'inputPer1M' | 'outputPer1M' | 'cachedInputPer1M';
  before: number;
  after: number;
  changePercent: number;
}

export interface PlanPriceJump {
  planId: string;
  before: number;
  after: number;
  changePercent: number;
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
}

export interface RunSyncOptions {
  dryRun?: boolean;
  offline?: boolean;
  fetchFn?: FetchFn;
  now?: Date;
  plans?: Plan[];
  models?: Model[];
  briefings?: Briefing[];
  rootDir?: string;
  timeoutMs?: number;
}

/**
 * Tier 2: 화이트리스트 공식 요금제·한도 문서 본문을 가져와 LLM Structured Output으로
 * 구독료·한도 변경분만 추출한다. 키가 없으면 문서 수집 가능 여부만 기록하고,
 * 어떤 경우에도 확인되지 않은 값을 채우지 않는다(null 유지).
 */
/**
 * Tier 1: 제조사 공식 모델 단가·컨텍스트·단종 여부 (공식 가격 문서 + LLM 구조화 추출)
 */
const ModelDocExtractionSchema = z.object({
  results: z.array(
    z.object({
      modelId: z.string(),
      inputPer1M: z.number().min(0).nullable(),
      cachedInputPer1M: z.number().min(0).nullable(),
      outputPer1M: z.number().min(0).nullable(),
      contextWindow: z.number().int().nullable(),
      maxOutputTokens: z.number().int().nullable(),
      isDeprecatedOrRetired: z.boolean(),
      evidenceQuote: z.string().nullable(),
    }).passthrough()
  ),
});

/**
 * Artificial Analysis 공식 Data API 수집 (벤치마크 + 주요 모델 공식 단가)
 * API 키(ARTIFICIAL_ANALYSIS_API_KEY)가 설정된 경우에만 호출해 401 실패 로그를 방지한다.
 */
const AA_URL = 'https://artificialanalysis.ai/api/v2/language/models';
const EPOCH_ZIP_URL = 'https://epoch.ai/data/benchmark_data.zip';
const EPOCH_SOURCE_URL = 'https://epoch.ai/data/eci';
const MODELS_DEV_URL = 'https://models.dev/api.json';
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/models';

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
  openai: 'https://platform.openai.com/docs/models',
  anthropic: 'https://www.anthropic.com/pricing',
  google: 'https://ai.google.dev/gemini-api/docs/pricing',
  'google deepmind': 'https://ai.google.dev/gemini-api/docs/pricing',
  deepseek: 'https://api-docs.deepseek.com/quick_start/pricing',
  xai: 'https://docs.grok.com',
  'x-ai': 'https://docs.grok.com',
  zai: 'https://docs.z.ai',
  'z-ai': 'https://docs.z.ai',
  'z.ai': 'https://docs.z.ai',
  alibaba: 'https://qwen.ai',
  qwen: 'https://qwen.ai',
  minimax: 'https://platform.minimax.io/docs/pricing/overview',
  cohere: 'https://cohere.com/pricing',
  meta: 'https://ai.meta.com',
  'meta ai': 'https://ai.meta.com',
  mistral: 'https://mistral.ai/pricing',
  mistralai: 'https://mistral.ai/pricing',
  moonshotai: 'https://platform.moonshot.ai',
  moonshot: 'https://platform.moonshot.ai',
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

export function extractZipFiles(buf: Buffer, wanted: string[]): Record<string, string> {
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
  let p = cdOffset;
  for (let i = 0; i < cdCount; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;
    if (!wantedSet.has(name)) continue;
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const comp = buf.subarray(dataStart, dataStart + compSize);
    const raw = method === 8 ? inflateRawSync(comp) : method === 0 ? comp : null;
    if (raw) {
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

async function runEpochBenchmarks(
  models: Model[],
  fetchFn: FetchFn,
  timeoutMs: number,
  failures: SourceFailure[],
  notes: string[],
  nowIso: string,
  updatedModelIds: string[]
): Promise<Map<string, EpochBenchmarkEntry>> {
  const empty = new Map<string, EpochBenchmarkEntry>();
  const res = await fetchIsolated('tier1-epoch-benchmarks', EPOCH_ZIP_URL, fetchFn, timeoutMs);
  if (!res.ok) {
    failures.push(res.failure);
    return empty;
  }
  let index: Map<string, EpochBenchmarkEntry>;
  try {
    const buf = Buffer.from(await res.response.arrayBuffer());
    const extracted = extractZipFiles(buf, [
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
  return /(:free|:batch|:tee|:exacto|:extended|-healthcare|-legal|-preview-|-exp-|-thinking|-instruct|-highspeed|-audio|-tts|-realtime|-transcribe|-image|-search|-deep-research|-vision|-chat-latest|-latest|-202\d{5}|-\d{4}-\d{2}-\d{2}|-\d{4}$)/i.test(slug);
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
  if (params.inputPer1M <= 0 && params.outputPer1M <= 0) return false;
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
  updatedModelIds: string[]
): Promise<void> {
  const [mdRes, orRes] = await Promise.all([
    fetchIsolated('tier1-modelsdev', MODELS_DEV_URL, fetchFn, timeoutMs, { Accept: 'application/json' }),
    fetchIsolated('tier1-openrouter', OPENROUTER_URL, fetchFn, timeoutMs, { Accept: 'application/json' }),
  ]);

  const mdEntries = new Map<string, CatalogPricingEntry>();
  const mdByKey = new Map<string, CatalogPricingEntry>();
  if (!mdRes.ok) {
    failures.push(mdRes.failure);
  } else {
    try {
      const payload = (await mdRes.response.json()) as Record<string, { models?: Record<string, Record<string, unknown>> }>;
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
      notes.push(`models.dev 공식 스펙 수집 완료 (1차 제조사 항목 ${mdEntries.size}개)`);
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
      const payload = (await orRes.response.json()) as { data?: Record<string, unknown>[] };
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

  // 1) 기존 모델 누락 단가·컨텍스트·최대출력 보강 + 1차 공식 단가(models.dev) 변경 동기화
  let filledPricingCount = 0;
  let updatedPricingCount = 0;
  for (const model of models) {
    const mdHit = findEntry(mdEntries, mdByKey, model);
    const orHit = findEntry(orEntries, orByKey, model);
    if (!mdHit && !orHit) continue;
    let changed = false;
    const p = model.officialPricing;

    const mdHasPaid = mdHit !== null && mdHit.inputPer1M !== null && mdHit.outputPer1M !== null && (mdHit.inputPer1M > 0 || mdHit.outputPer1M > 0);
    const orHasPaid = orHit !== null && orHit.inputPer1M !== null && orHit.outputPer1M !== null && (orHit.inputPer1M > 0 || orHit.outputPer1M > 0);

    if (p.inputPer1M === null || p.outputPer1M === null) {
      if (mdHasPaid && orHasPaid && mdHit && orHit) {
        const agreed =
          isWithinTolerance(mdHit.inputPer1M!, orHit.inputPer1M!, 0.1) &&
          isWithinTolerance(mdHit.outputPer1M!, orHit.outputPer1M!, 0.1);
        p.inputPer1M = mdHit.inputPer1M;
        p.outputPer1M = mdHit.outputPer1M;
        if (p.cachedInputPer1M === null) {
          p.cachedInputPer1M = mdHit.cachedInputPer1M ?? orHit.cachedInputPer1M;
        }
        p.unitNote = agreed
          ? '1차 공식 스펙(models.dev) · 공개 카탈로그(OpenRouter) 교차 검증 단가'
          : 'models.dev 공식 스펙 동기화 단가';
        changed = true;
        filledPricingCount++;
      } else if (mdHasPaid && mdHit) {
        p.inputPer1M = mdHit.inputPer1M;
        p.outputPer1M = mdHit.outputPer1M;
        if (p.cachedInputPer1M === null) p.cachedInputPer1M = mdHit.cachedInputPer1M;
        p.unitNote = 'models.dev 공식 스펙 동기화 단가';
        changed = true;
        filledPricingCount++;
      } else if (orHasPaid && orHit) {
        p.inputPer1M = orHit.inputPer1M;
        p.outputPer1M = orHit.outputPer1M;
        if (p.cachedInputPer1M === null) p.cachedInputPer1M = orHit.cachedInputPer1M;
        p.unitNote = 'OpenRouter 0% 패스스루 카탈로그 동기화 단가';
        changed = true;
        filledPricingCount++;
      }
    } else if (mdHasPaid && mdHit && model.status === 'active' && model.modality === 'text') {
      const inputChanged = Math.abs(p.inputPer1M - mdHit.inputPer1M!) > 0.001;
      const outputChanged = Math.abs(p.outputPer1M - mdHit.outputPer1M!) > 0.001;
      if (inputChanged || outputChanged) {
        const agreed =
          orHasPaid &&
          orHit !== null &&
          isWithinTolerance(mdHit.inputPer1M!, orHit.inputPer1M!, 0.1) &&
          isWithinTolerance(mdHit.outputPer1M!, orHit.outputPer1M!, 0.1);
        p.inputPer1M = mdHit.inputPer1M;
        p.outputPer1M = mdHit.outputPer1M;
        if (
          mdHit.cachedInputPer1M !== null &&
          (p.cachedInputPer1M === null || Math.abs(p.cachedInputPer1M - mdHit.cachedInputPer1M) > 0.001)
        ) {
          p.cachedInputPer1M = mdHit.cachedInputPer1M;
        }
        p.unitNote = agreed
          ? '1차 공식 스펙(models.dev) · 공개 카탈로그(OpenRouter) 교차 검증 단가'
          : 'models.dev 공식 스펙 동기화 단가';
        changed = true;
        updatedPricingCount++;
      } else if (p.cachedInputPer1M === null) {
        const nextCache = mdHit.cachedInputPer1M ?? orHit?.cachedInputPer1M ?? null;
        if (nextCache !== null) {
          p.cachedInputPer1M = nextCache;
          changed = true;
        }
      }
    } else if (p.cachedInputPer1M === null) {
      const nextCache = mdHit?.cachedInputPer1M ?? orHit?.cachedInputPer1M ?? null;
      if (nextCache !== null) {
        p.cachedInputPer1M = nextCache;
        changed = true;
      }
    }

    if (model.contextWindow === null) {
      const nextCtx = mdHit?.contextWindow ?? orHit?.contextWindow ?? null;
      if (nextCtx !== null) {
        model.contextWindow = nextCtx;
        changed = true;
      }
    }
    if (model.maxOutputTokens === null) {
      const nextMax = mdHit?.maxOutputTokens ?? orHit?.maxOutputTokens ?? null;
      if (nextMax !== null) {
        model.maxOutputTokens = nextMax;
        changed = true;
      }
    }
    if (changed) {
      model.lastVerifiedAt = nowIso;
      if (!updatedModelIds.includes(model.id)) updatedModelIds.push(model.id);
    }
  }
  notes.push(`카탈로그 단가 보강 완료 (${filledPricingCount}개) · 1차 공식 단가 갱신 (${updatedPricingCount}개)`);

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
    }
  };
  for (const m of models) {
    registerExistingKey(m.name);
    const slug = m.apiModelId.split('/').pop() ?? m.apiModelId;
    registerExistingKey(slug);
  }

  const candidateList: CatalogPricingEntry[] = [...mdEntries.values()];
  for (const orEntry of orEntries.values()) {
    if (!mdEntries.has(orEntry.canonicalId)) {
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
    const orHit =
      orEntries.get(candidate.canonicalId) ??
      orEntries.get(candidate.canonicalId.replace(/\./g, '-')) ??
      orByKey.get(candidate.key) ??
      null;

    const mdHasPaid =
      mdHit !== null &&
      mdHit.inputPer1M !== null &&
      mdHit.outputPer1M !== null &&
      (mdHit.inputPer1M > 0 || mdHit.outputPer1M > 0);
    const pricing = mdHasPaid && mdHit ? mdHit : (orHit ?? candidate);
    const targetId = pricing.canonicalId;
    const targetSlug = pricing.modelSlug;
    const modelId = targetId.replace(/[^a-z0-9.]+/g, '-').replace(/(^-|-$)/g, '');
    if (!modelId) continue;

    const epochHit = lookupBenchmarkEntry(epochIndex, {
      name: pricing.name,
      apiModelId: targetId,
      id: modelId,
    });
    const releaseDate = mdHit?.releaseDate ?? orHit?.releaseDate ?? pricing.releaseDate;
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

    const mdAgreed =
      mdHit &&
      orHit &&
      mdHit.inputPer1M !== null &&
      orHit.inputPer1M !== null &&
      mdHit.outputPer1M !== null &&
      orHit.outputPer1M !== null &&
      isWithinTolerance(mdHit.inputPer1M, orHit.inputPer1M, 0.1) &&
      isWithinTolerance(mdHit.outputPer1M, orHit.outputPer1M, 0.1);

    const hasEpochEci = epochHit !== null && epochHit.eci !== null;
    const newModel: Model = {
      id: modelId,
      apiModelId: targetId,
      name: displayName,
      provider: canonicalProvider,
      modality: 'text',
      status: 'active',
      performanceTier: inferTier(epochHit?.general ?? null, pricing.inputPer1M),
      isReasoning: Boolean(
        mdHit?.reasoning ||
          orHit?.reasoning ||
          (epochHit?.reasoning !== null && epochHit?.reasoning !== undefined && epochHit.reasoning >= 60)
      ),
      benchmarks: {
        general: epochHit?.general ?? null,
        coding: epochHit?.coding ?? null,
        reasoning: epochHit?.reasoning ?? null,
        sourceUrl: epochHit ? EPOCH_SOURCE_URL : null,
      },
      contextWindow: mdHit?.contextWindow ?? orHit?.contextWindow ?? null,
      maxOutputTokens: mdHit?.maxOutputTokens ?? orHit?.maxOutputTokens ?? null,
      officialPricing: {
        inputPer1M: pricing.inputPer1M,
        outputPer1M: pricing.outputPer1M,
        cachedInputPer1M: mdHit?.cachedInputPer1M ?? orHit?.cachedInputPer1M ?? null,
        longContextThreshold: null,
        batchDiscountPercent: null,
        unitNote: mdAgreed
          ? '1차 공식 스펙(models.dev) · 공개 카탈로그(OpenRouter) 교차 검증 단가'
          : mdHit === pricing
            ? 'models.dev 공식 스펙 동기화 단가'
            : 'OpenRouter 0% 패스스루 카탈로그 동기화 단가',
      },
      highlights: hasEpochEci
        ? [
            `Epoch ECI ${epochHit!.eci!.toFixed(1)}`,
            epochHit!.coding !== null ? `코딩 벤치 ${epochHit!.coding.toFixed(1)}` : '종합 성능 검증',
            pricing.contextWindow ? `${Math.round(pricing.contextWindow / 1000)}K Context` : 'API 카탈로그 등재',
          ]
        : [
            '신규 공식 출시',
            pricing.reasoning ? '추론 지원' : '1차 API 카탈로그 등재',
            pricing.contextWindow ? `${Math.round(pricing.contextWindow / 1000)}K Context` : '공식 단가 확인',
          ],
      summary: hasEpochEci
        ? `${displayName}. Epoch AI Benchmarking Hub 성능 데이터와 검증된 API 단가가 함께 확보되어 자동 편입된 모델입니다.`
        : `${displayName}. 1차 공식 카탈로그에 신규 등재되어 단가·스펙이 자동 편입된 모델입니다 (벤치마크 집계 대기).`,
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
  updatedModelIds: string[]
): Promise<void> {
  const aaKey = (process.env.ARTIFICIAL_ANALYSIS_API_KEY ?? '').trim();
  if (!aaKey) {
    notes.push('Artificial Analysis API 키 미설정 — 생략 (ARTIFICIAL_ANALYSIS_API_KEY)');
    return;
  }
  const res = await fetchIsolated('tier1-artificialanalysis', AA_URL, fetchFn, timeoutMs, {
    Accept: 'application/json',
    'x-api-key': aaKey,
  });
  if (!res.ok) {
    failures.push(res.failure);
    return;
  }
  let payload: unknown;
  try {
    payload = await res.response.json();
  } catch (err) {
    failures.push({
      source: 'tier1-artificialanalysis',
      url: AA_URL,
      error: err instanceof Error ? err.message : String(err),
    });
    return;
  }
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
      if (input !== null && existing.officialPricing.inputPer1M === null) {
        existing.officialPricing.inputPer1M = input;
        changed = true;
      }
      if (cached !== null && existing.officialPricing.cachedInputPer1M === null) {
        existing.officialPricing.cachedInputPer1M = cached;
        changed = true;
      }
      if (output !== null && existing.officialPricing.outputPer1M === null) {
        existing.officialPricing.outputPer1M = output;
        changed = true;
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
      const newModel: Model = {
        id: slug,
        apiModelId: nameRaw,
        name: nameRaw,
        provider: providerRaw || 'unknown',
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
          batchDiscountPercent: null,
          unitNote: 'Artificial Analysis 공식 Data API 동기화 단가',
        },
        highlights: ['공식 Data API 동기화'],
        summary: `${providerRaw}의 ${nameRaw}. Artificial Analysis 공식 Data API에서 동기화되었습니다.`,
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

async function runTier1Models(
  models: Model[],
  fetchFn: FetchFn,
  timeoutMs: number,
  failures: SourceFailure[],
  notes: string[],
  nowIso: string,
  updatedModelIds: string[]
): Promise<void> {
  const modelUrls = [...new Set(models.flatMap((m) => m.sourceUrls))]
    .filter(isFirstPartyUrl)
    .slice(0, 12);
  const apiKey = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  let genAI: unknown = null;
  if (apiKey) {
    try {
      const mod = await import('@google/genai');
      genAI = new (mod as { GoogleGenAI: new (opts: { apiKey: string }) => unknown }).GoogleGenAI({
        apiKey,
      });
    } catch (err) {
      notes.push(`Tier1 LLM 클라이언트 로드 실패(격리): ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  for (const url of modelUrls) {
    const res = await fetchIsolated('tier1-doc', url, fetchFn, timeoutMs);
    if (!res.ok) {
      failures.push(res.failure);
      continue;
    }
    let text = '';
    try {
      const html = await res.response.text();
      text = html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .slice(0, 60000);
    } catch (err) {
      failures.push({ source: 'tier1-doc', url, error: err instanceof Error ? err.message : String(err) });
      continue;
    }
    if (!genAI) {
      notes.push(`Tier1 문서 수집 OK (LLM 미설정 — 추출 생략): ${url}`);
      continue;
    }
    try {
      const client = genAI as { models: { generateContent: (req: unknown) => Promise<{ text?: string }> } };
      const prompt = [
        'You extract per-1M-token USD pricing facts from an official model pricing document.',
        'Return ONLY JSON matching: {"results":[{"modelId":"...","inputPer1M":number|null,"cachedInputPer1M":number|null,"outputPer1M":number|null,"contextWindow":number|null,"maxOutputTokens":number|null,"isDeprecatedOrRetired":boolean,"evidenceQuote":string|null}]}',
        'Use null for anything not explicitly stated. Never guess. Include an evidenceQuote for any non-null value.',
        `Document URL: ${url}`,
        text,
      ].join('\n');
      const result = await client.models.generateContent({
        model: process.env.GEMINI_MODEL ?? 'gemini-2.5-flash',
        contents: prompt,
        config: { responseMimeType: 'application/json' },
      });
      const parsed = ModelDocExtractionSchema.safeParse(JSON.parse(result.text ?? ''));
      if (!parsed.success) {
        notes.push(`Tier1 추출 스키마 검증 실패(격리): ${url}`);
        continue;
      }
      for (const entry of parsed.data.results) {
        if (!entry.evidenceQuote || !verifyEvidenceQuote(text, entry.evidenceQuote)) continue;
        const target = models.find((m) => m.id === entry.modelId || m.apiModelId === entry.modelId);
        if (!target) continue;
        const p = target.officialPricing;
        let changed = false;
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
        if (entry.contextWindow !== null && entry.contextWindow !== target.contextWindow) {
          target.contextWindow = entry.contextWindow;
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
        }
      }
    } catch (err) {
      failures.push({ source: 'tier1-llm', url, error: err instanceof Error ? err.message : String(err) });
    }
  }
}

async function runTier2Plans(
  plans: Plan[],
  fetchFn: FetchFn,
  timeoutMs: number,
  failures: SourceFailure[],
  notes: string[]
): Promise<Map<string, z.infer<typeof PlanDocExtractionSchema>>> {
  const extractions = new Map<string, z.infer<typeof PlanDocExtractionSchema>>();
  const planUrls = plans.flatMap((p) => p.sourceUrls);
  const docUrls = [...new Set(planUrls.slice(0, 12))]
    .filter(isFirstPartyUrl)
    .slice(0, 12);

  const apiKey = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  let genAI: unknown = null;
  if (apiKey) {
    try {
      const mod = await import('@google/genai');
      genAI = new (mod as { GoogleGenAI: new (opts: { apiKey: string }) => unknown }).GoogleGenAI({
        apiKey,
      });
    } catch (err) {
      notes.push(`Tier2 LLM 클라이언트 로드 실패(격리): ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  for (const url of docUrls) {
    const res = await fetchIsolated('tier2-doc', url, fetchFn, timeoutMs);
    if (!res.ok) {
      failures.push(res.failure);
      continue;
    }
    let text = '';
    try {
      const html = await res.response.text();
      text = html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/\s+/g, ' ')
        .slice(0, 60000);
    } catch (err) {
      failures.push({ source: 'tier2-doc', url, error: err instanceof Error ? err.message : String(err) });
      continue;
    }
    if (!genAI) {
      notes.push(`Tier2 문서 수집 OK (LLM 미설정 — 추출 생략): ${url}`);
      continue;
    }
    try {
      const client = genAI as {
        models: {
          generateContent: (req: unknown) => Promise<{ text?: string }>;
        };
      };
      const prompt = [
        'You extract subscription plan pricing facts from an official provider pricing page.',
        'Return ONLY JSON matching this shape:',
        '{"monthlyPriceUsd":number|null,"annualMonthlyPriceUsd":number|null,"quotaSummary":string|null,"overagePolicy":string|null,"isDeprecatedOrRetired":boolean,"evidenceQuote":string|null}',
        'Use null for anything not explicitly stated. Never guess. Include an evidenceQuote for any non-null value.',
        `Document URL: ${url}`,
        text,
      ].join('\n');
      const result = await client.models.generateContent({
        model: process.env.GEMINI_MODEL ?? 'gemini-2.5-flash',
        contents: prompt,
        config: { responseMimeType: 'application/json' },
      });
      const raw = result.text ?? '';
      const parsed = PlanDocExtractionSchema.safeParse(JSON.parse(raw));
      if (parsed.success) {
        const quoteVerified = verifyEvidenceQuote(text, parsed.data.evidenceQuote);
        const hasAnyValue =
          parsed.data.monthlyPriceUsd !== null ||
          parsed.data.annualMonthlyPriceUsd !== null ||
          parsed.data.quotaSummary !== null ||
          parsed.data.isDeprecatedOrRetired;
        if (hasAnyValue && !quoteVerified) {
          notes.push(`Tier2 근거 인용 미검증으로 폐기: ${url}`);
        } else {
          extractions.set(url, parsed.data);
        }
      } else {
        notes.push(`Tier2 추출 스키마 검증 실패(격리): ${url}`);
      }
    } catch (err) {
      failures.push({
        source: 'tier2-llm',
        url,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return extractions;
}

async function fetchIsolated(
  source: string,
  url: string,
  fetchFn: FetchFn,
  timeoutMs: number,
  headers?: Record<string, string>
): Promise<{ ok: true; response: Response } | { ok: false; failure: SourceFailure }> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchFn(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'ValueRateAI-Sync/1.0', ...(headers ?? {}) },
      });
      if (!response.ok) {
        return {
          ok: false,
          failure: { source, url, error: `HTTP ${response.status} ${response.statusText}` },
        };
      }
      return { ok: true, response };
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
      if (b === null || a === null || b === 0) continue;
      const changePercent = Math.abs(((a - b) / b) * 100);
      if (changePercent >= 50) {
        jumps.push({ modelId: model.id, field, before: b, after: a, changePercent });
      }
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
    const b = prev.monthlyPriceUsd;
    const a = plan.monthlyPriceUsd;
    if (b === 0) continue;
    const changePercent = Math.abs(((a - b) / b) * 100);
    if (changePercent >= 50) {
      jumps.push({ planId: plan.id, before: b, after: a, changePercent });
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
  changedCount: number;
  totalCount: number;
}): { requiresReview: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (params.priceJumps.length > 0) {
    reasons.push(
      `모델 가격 50% 이상 급변 ${params.priceJumps.length}건: ${params.priceJumps
        .map((j) => `${j.modelId}.${j.field} ${j.before}→${j.after} (${j.changePercent.toFixed(1)}%)`)
        .join(', ')}`
    );
  }
  if (params.planPriceJumps.length > 0) {
    reasons.push(
      `구독료 50% 이상 급변 ${params.planPriceJumps.length}건: ${params.planPriceJumps
        .map((j) => `${j.planId} ${j.before}→${j.after} (${j.changePercent.toFixed(1)}%)`)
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
  const fetchFn: FetchFn = options.fetchFn ?? ((url, init) => fetch(url, init));
  const timeoutMs = options.timeoutMs ?? 15000;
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
  const updatedPlanIds: string[] = [];
  const quotaChanges: string[] = [];
  const newBriefings: Briefing[] = [];

  if (offline) {
    tier2Notes.push('오프라인 모드: 네트워크 소스를 모두 건너뜁니다.');
  } else {
    // ---------- Tier 1-A: Artificial Analysis 공식 Data API (API 키 설정 시) ----------
    await runArtificialAnalysis(
      models,
      fetchFn,
      timeoutMs,
      failures,
      tier2Notes,
      nowIso,
      addedModelIds,
      updatedModelIds
    );

    // ---------- Tier 1-B: Epoch AI Benchmarking Hub (무인증 공개 데이터) ----------
    const epochIndex = await runEpochBenchmarks(
      models,
      fetchFn,
      timeoutMs,
      failures,
      tier2Notes,
      nowIso,
      updatedModelIds
    );

    // ---------- Tier 1-C: models.dev · OpenRouter 구조화 단가·스펙 카탈로그 ----------
    await runStructuredPricingCatalogs(
      models,
      epochIndex,
      fetchFn,
      timeoutMs,
      failures,
      tier2Notes,
      now,
      nowIso,
      addedModelIds,
      updatedModelIds
    );

    // ---------- Tier 1: 제조사 공식 모델 단가·컨텍스트·단종 ----------
    await runTier1Models(models, fetchFn, timeoutMs, failures, tier2Notes, nowIso, updatedModelIds);

    // ---------- Tier 2: 구독 요금제 공식 문서 ----------
    const extractions = await runTier2Plans(plans, fetchFn, timeoutMs, failures, tier2Notes);
    const nowDate = nowIso.slice(0, 10);
    for (const [url, extraction] of extractions) {
      if (extraction.isDeprecatedOrRetired) {
        for (const plan of plans) {
          if (plan.sourceUrls.includes(url) && plan.status !== 'retired') {
            plan.status = 'retired';
            plan.cautionReason = plan.cautionReason ?? '공식 문서 단종 확인 (Tier 2)';
            plan.lastVerifiedAt = nowIso;
            updatedPlanIds.push(plan.id);
            tier2Notes.push(`retired 전환 후보 감지 (수동 확인 게이트): ${plan.id} via ${url}`);
            newBriefings.push({
              id: `brief-${nowDate}-${plan.id}-retire`,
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
              sourceUrls: [url],
            });
          }
        }
        continue;
      }
      if (extraction.monthlyPriceUsd !== null || extraction.annualMonthlyPriceUsd !== null || extraction.quotaSummary !== null) {
        for (const plan of plans) {
          if (!plan.sourceUrls.includes(url)) continue;
          const before = plan.monthlyPriceUsd;
          const beforeAnnual = plan.annualMonthlyPriceUsd;
          const beforeQuota = plan.quotaSummary;
          if (extraction.monthlyPriceUsd !== null && extraction.monthlyPriceUsd !== plan.monthlyPriceUsd) {
            plan.monthlyPriceUsd = extraction.monthlyPriceUsd;
          }
          if (extraction.annualMonthlyPriceUsd !== null && extraction.annualMonthlyPriceUsd !== beforeAnnual) {
            plan.annualMonthlyPriceUsd = extraction.annualMonthlyPriceUsd;
          }
          if (extraction.quotaSummary !== null && extraction.quotaSummary !== beforeQuota) {
            plan.quotaSummary = extraction.quotaSummary;
          }
          plan.lastVerifiedAt = nowIso;
          updatedPlanIds.push(plan.id);
          const priceChanged = before !== plan.monthlyPriceUsd;
          const quotaChanged =
            extraction.quotaSummary !== null && extraction.quotaSummary !== beforeQuota;
          if (quotaChanged && !quotaChanges.includes(plan.id)) quotaChanges.push(plan.id);
          if (priceChanged || quotaChanged) {
            newBriefings.push({
              id: `brief-${nowDate}-${plan.id}-${priceChanged ? 'price' : 'quota'}`,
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
                : {
                    label: '공식 한도 요약',
                    before: beforeQuota ?? '미공개',
                    after: plan.quotaSummary ?? '미공개',
                  },
              verifiedBy: 'tier2-llm-doc',
              sourceUrls: [url],
            });
          }
        }
      }
    }
  }

  // ---------- 이상치 가드 ----------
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
    changedCount: changedTotal,
    totalCount,
  });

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
  };

  const finalBriefings = [...newBriefings, ...briefings];
  PlansDatasetSchema.parse(plans);
  ModelsDatasetSchema.parse(models);
  BriefingsDatasetSchema.parse(finalBriefings);
  if (!dryRun) {
    mkdirSync(resolve(rootDir, 'data'), { recursive: true });
    writeFileSync(resolve(rootDir, 'data/plans.json'), `${JSON.stringify(plans, null, 2)}\n`, 'utf-8');
    writeFileSync(resolve(rootDir, 'data/models.json'), `${JSON.stringify(models, null, 2)}\n`, 'utf-8');
    writeFileSync(
      resolve(rootDir, 'data/briefings.json'),
      `${JSON.stringify(finalBriefings, null, 2)}\n`,
      'utf-8'
    );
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
    writeFileSync(
      process.env.GITHUB_OUTPUT,
      `requires_review=${report.requiresReview}\nchanged_count=${report.changedCount}\nfailures=${report.failures.length}\n`,
      { encoding: 'utf-8', flag: 'a' }
    );
  }
  if (report.requiresReview && !dryRun) {
    console.error('[REVIEW REQUIRED] 이상치 가드로 자동 커밋을 중단합니다. reports/sync-report.json 확인 후 PR로 처리하세요.');
    process.exitCode = 2;
  }
}
