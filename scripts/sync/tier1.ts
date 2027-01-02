import { prefetchStructuredCatalogs, prefetchJsonIsolated, AA_URL, AA_HOST_POLICY, MODELS_DEV_URL, OPENROUTER_URL, LITELLM_URL, VERCEL_GATEWAY_URL, GENAI_PRICES_URL, MODEL_DEV_TO_OPENROUTER_PROVIDER, OWN_FAMILY_SLUG_PATTERNS, UNSAFE_MODEL_SLUG_RE, EPOCH_SOURCE_URL, normalizeLiteLlmProvider, normalizeVercelProvider, officialSourceForProvider, DEFAULT_TIER1_UNCHANGED_RETRY_CAP, DEFAULT_UNVERIFIED_QUOTE_RETRY_CAP, getUnverifiedQuoteRetryStatus, recordUnverifiedQuoteAttempt, clearUnverifiedQuoteRetry, type FetchFn, type SourceFailure, type SourceFingerprintMap, type UnverifiedQuoteRetryTracker, type DocFetchCache, type DocFetchResult, type PrefetchedCatalogsResult, type PrefetchedJsonResult } from './sources';
import { lookupBenchmarkEntry, applyBenchmarkScoresWithPrecedence, normalizeBenchmarkKey, parseFirstPartyModelCardBenchmarks, roundPrice, BENCHMARK_ALIASES, stripDateStampSuffix, type EpochBenchmarkEntry } from './benchmarks';
import { z } from 'zod';
import {
  ModelsDatasetSchema,
  isFirstPartyUrl,
  isFreeApiModelId,
  normalizeProviderName,
  type Model,
} from '../../shared/schema';
import {
  ModelDocExtractionBatchSchema,
  buildModelExtractionPrompt,
  collectModelEvidenceRequirements,
  normalizePositiveInt,
  reconcileOffPeakPricing,
  resolveUpdatedUnitNote,
  verifyDeprecationQuote,
  verifyExtractedQuoteDetailed,
  verifyTierQualifierQuote,
} from '../../shared/doc-extraction';
import {
  createDetailedEvidenceQuoteVerifier,
  formatEvidenceFailureList,
  formatEvidenceQuoteFailure,
  summarizeEvidenceSource,
  type EvidenceQuoteVerifier,
} from '../../shared/evidence';
import { filterOwnedModelsForUrl } from '../../shared/ownership';
import { getModelAuditUrlsForProvider } from '../../shared/audit-registry';
import { expectedNativeUnitForModality } from '../../shared/pricing';
import {
  buildCatalogProvenance,
  buildFirstPartyDocProvenance,
  type CatalogSourceId,
} from '../../shared/provenance';
import { DEFAULT_HTTP_CONCURRENCY, mapWithConcurrency } from '../concurrency';
import { GeminiClient, type GeminiJsonResult } from '../gemini-client';
export interface PriceConflict {
  modelId: string;
  name: string;
  modelsDevPrice: { inputPer1M: number; outputPer1M: number };
  altSource: string;
  altPrice: { inputPer1M: number; outputPer1M: number };
  blocking?: boolean;
}


export interface LiteLlmEnrichment {
  canonicalId: string;
  key: string;
  inputPer1M: number | null;
  outputPer1M: number | null;
  cachedInputPer1M: number | null;
  cacheWriteInputPer1M: number | null;
  batchDiscountPercent: number | null;
  longContextThreshold: number | null;
  longContextInputPer1M: number | null;
  longContextCachedInputPer1M: number | null;
  longContextCacheWriteInputPer1M: number | null;
  longContextOutputPer1M: number | null;
  score: number;
}


export interface GenAiPricesEntry {
  canonicalId: string;
  key: string;
  inputPer1M: number | null;
  outputPer1M: number | null;
  cachedInputPer1M: number | null;
  cacheWriteInputPer1M: number | null;
  longContextThreshold: number | null;
  longContextInputPer1M: number | null;
  longContextCachedInputPer1M: number | null;
  longContextCacheWriteInputPer1M: number | null;
  longContextOutputPer1M: number | null;
}


export const FIRST_PARTY_MODEL_DEV_PROVIDERS = [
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


export function isOwnFamilyModelSlug(canonicalProvider: string, slug: string): boolean {
  if (!slug || UNSAFE_MODEL_SLUG_RE.test(slug)) return false;
  const re = OWN_FAMILY_SLUG_PATTERNS.get(canonicalProvider.toLowerCase());
  return re ? re.test(slug) : false;
}


export interface CatalogPricingEntry {
  canonicalId: string;
  provider: string;
  modelSlug: string;
  name: string;
  key: string;
  inputPer1M: number | null;
  cachedInputPer1M: number | null;
  cacheWriteInputPer1M: number | null;
  outputPer1M: number | null;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  reasoning: boolean;
  releaseDate: string | null;
  outputsText: boolean;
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


export function isWithinTolerance(a: number, b: number, pct = 0.1): boolean {
  if (a === 0 && b === 0) return true;
  const max = Math.max(Math.abs(a), Math.abs(b));
  if (max === 0) return true;
  return Math.abs(a - b) / max <= pct;
}

interface MislabelCandidate {
  inputPer1M: number | null;
  outputPer1M: number | null;
}

/**
 * off-peak mislabel 서명 검출: models.dev(md)가 standing off-peak 할인 단가를
 * base로 노출했는지 판정한다. alt가 md의 정확한 할인율 배수로 균일 일치하면
 * (input/output 같은 factor, 1% rel tol) mislabel로 본다.
 * - standing offPeakPricing.discountPercent(D)가 있으면 factor = 1 - D/100 우선
 * - 없으면 균일 factor가 0.25/0.5/0.75에 해당하고 다른 alt 출처 하나가
 *   alt와 15% 내로 합의하면 mislabel로 본다 (단일 카탈로그 오탐 방지).
 */
export function offPeakMislabelFactor(
  model: Model,
  md: MislabelCandidate | null,
  alt: MislabelCandidate | null,
  corroborators: Array<MislabelCandidate | null> = []
): number | null {
  if (
    !md ||
    !alt ||
    md.inputPer1M === null ||
    md.outputPer1M === null ||
    alt.inputPer1M === null ||
    alt.outputPer1M === null ||
    md.inputPer1M <= 0 ||
    md.outputPer1M <= 0 ||
    alt.inputPer1M <= 0 ||
    alt.outputPer1M <= 0
  ) {
    return null;
  }
  const fIn = md.inputPer1M / alt.inputPer1M;
  const fOut = md.outputPer1M / alt.outputPer1M;
  const uniform =
    Math.abs(fIn - fOut) / Math.max(fIn, fOut) <= 0.01 && fIn > 0 && fIn < 1;
  if (!uniform) return null;
  const off = model.officialPricing.offPeakPricing;
  const D = off?.discountPercent;
  if (D !== null && D !== undefined && D > 0 && D < 100) {
    const expected = 1 - D / 100;
    if (Math.abs(fIn - expected) / expected <= 0.01) return fIn;
    return null;
  }
  const clean = [0.25, 0.5, 0.75].find((c) => Math.abs(fIn - c) / c <= 0.01);
  if (clean === undefined) return null;
  const corroborated = corroborators.some(
    (c) =>
      c &&
      c.inputPer1M !== null &&
      c.outputPer1M !== null &&
      c.inputPer1M > 0 &&
      c.outputPer1M > 0 &&
      isWithinTolerance(alt.inputPer1M!, c.inputPer1M, 0.15) &&
      isWithinTolerance(alt.outputPer1M!, c.outputPer1M, 0.15)
  );
  return corroborated ? fIn : null;
}


export function inferTier(general: number | null, inputPer1M: number | null): Model['performanceTier'] {
  if ((general !== null && general >= 85) || (inputPer1M !== null && inputPer1M >= 3)) {
    return 'frontier';
  }
  if (inputPer1M !== null && inputPer1M <= 0.35) {
    return 'economy';
  }
  return 'balanced';
}


export function toDisplayName(raw: string): string {
  return raw.includes(':') ? raw.split(':').slice(1).join(':').trim() : raw.trim();
}


export interface StructuredCatalogResult {
  priceConflicts: PriceConflict[];
  informationalPriceConflicts: PriceConflict[];
}


export async function runStructuredPricingCatalogs(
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
        const canonicalProv = MODEL_DEV_TO_OPENROUTER_PROVIDER.get(provId) ?? provId;
        for (const [mid, raw] of Object.entries(prov.models)) {
          if (!isOwnFamilyModelSlug(canonicalProv, mid)) continue;
          if (isDerivativeModelSlug(mid)) continue;
          const cost = (raw.cost ?? {}) as Record<string, unknown>;
          const limit = (raw.limit ?? {}) as Record<string, unknown>;
          const input = pickNumber(cost, ['input']);
          const output = pickNumber(cost, ['output']);
          const cached = pickNumber(cost, ['cache_read']);
          const cacheWrite = pickNumber(cost, ['cache_write']);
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
            cacheWriteInputPer1M: cacheWrite !== null && cacheWrite >= 0 ? roundPrice(cacheWrite) : null,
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
        const rawCacheWrite = pickNumber(pricing, ['input_cache_write']);
        const input = rawPrompt !== null && rawPrompt >= 0 ? roundPrice(rawPrompt * 1_000_000) : null;
        const output = rawCompletion !== null && rawCompletion >= 0 ? roundPrice(rawCompletion * 1_000_000) : null;
        const cached = rawCache !== null && rawCache >= 0 ? roundPrice(rawCache * 1_000_000) : null;
        const cacheWrite = rawCacheWrite !== null && rawCacheWrite >= 0 ? roundPrice(rawCacheWrite * 1_000_000) : null;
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
          cacheWriteInputPer1M: cacheWrite,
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
        let prov = normalizeLiteLlmProvider(String(raw.litellm_provider ?? ''));
        const slug = (rawKey.includes('/') ? rawKey.split('/').pop()! : rawKey).toLowerCase();
        if (!prov || !isOwnFamilyModelSlug(prov, slug)) {
          // 공급사 패밀리 오매핑 폴백(dashscope/deepseek-* 등): slug 기반 패밀리 재검출
          const familyFromSlug = [...OWN_FAMILY_SLUG_PATTERNS.entries()].find(([, re]) => re.test(slug))?.[0];
          if (familyFromSlug && isOwnFamilyModelSlug(familyFromSlug, slug)) prov = familyFromSlug;
        }
        if (!prov) continue;
        if (isDerivativeModelSlug(slug)) continue;
        const rawIn = pickNumber(raw, ['input_cost_per_token']);
        const rawOut = pickNumber(raw, ['output_cost_per_token']);
        const rawCache = pickNumber(raw, ['cache_read_input_token_cost']);
        const rawCacheWrite = pickNumber(raw, ['cache_creation_input_token_cost']);
        const rawBatch = pickNumber(raw, ['input_cost_per_token_batches']);
        const rawAbove200k = pickNumber(raw, ['input_cost_per_token_above_200k_tokens']);
        const rawOutAbove200k = pickNumber(raw, ['output_cost_per_token_above_200k_tokens']);
        const rawCacheAbove200k = pickNumber(raw, ['cache_read_input_token_cost_above_200k_tokens']);
        const rawCacheWriteAbove200k = pickNumber(raw, ['cache_creation_input_token_cost_above_200k_tokens']);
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
        const longContextCacheWriteInputPer1M =
          longContextThreshold !== null && rawCacheWriteAbove200k !== null && rawCacheWriteAbove200k >= 0
            ? roundPrice(rawCacheWriteAbove200k * 1_000_000)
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
          cacheWriteInputPer1M: rawCacheWrite !== null && rawCacheWrite >= 0 ? roundPrice(rawCacheWrite * 1_000_000) : null,
          batchDiscountPercent,
          longContextThreshold,
          longContextInputPer1M,
          longContextCachedInputPer1M,
          longContextCacheWriteInputPer1M,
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
        const rawCacheWrite = pickNumber(pricing, ['input_cache_write']);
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
          cacheWriteInputPer1M: rawCacheWrite !== null && rawCacheWrite >= 0 ? roundPrice(rawCacheWrite * 1_000_000) : null,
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
            const cacheWrite = readMtok(prices.cache_write_mtok);
            const canonicalId = `${canonicalProv}/${slug}`;
            const key = normalizeBenchmarkKey(String(raw.name ?? slug));
            const entry: GenAiPricesEntry = {
              canonicalId,
              key,
              inputPer1M: inp.base !== null ? roundPrice(inp.base) : null,
              outputPer1M: out.base !== null ? roundPrice(out.base) : null,
              cachedInputPer1M: cache.base !== null ? roundPrice(cache.base) : null,
              cacheWriteInputPer1M: cacheWrite.base !== null ? roundPrice(cacheWrite.base) : null,
              longContextThreshold: inp.tierStart,
              longContextInputPer1M: inp.tierStart !== null ? inp.tierPrice : null,
              longContextCachedInputPer1M: inp.tierStart !== null ? cache.tierPrice : null,
              longContextCacheWriteInputPer1M: inp.tierStart !== null ? cacheWrite.tierPrice : null,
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
    model: Pick<Model, 'apiModelId' | 'name'>,
    allowDatedFallback = false
  ): CatalogPricingEntry | null => {
    const cleanApi = model.apiModelId.toLowerCase().replace(/:free$/i, '');
    if (byId.has(cleanApi)) return byId.get(cleanApi)!;
    const altDash = cleanApi.replace(/\./g, '-');
    if (byId.has(altDash)) return byId.get(altDash)!;
    const nameKey = normalizeBenchmarkKey(model.name);
    if (nameKey && byKey.has(nameKey)) return byKey.get(nameKey)!;
    const alias = BENCHMARK_ALIASES.get(nameKey);
    if (alias && byKey.has(alias)) return byKey.get(alias)!;
    const slugKey = normalizeBenchmarkKey(cleanApi.split('/').pop() ?? cleanApi);
    if (slugKey && byKey.has(slugKey)) return byKey.get(slugKey)!;
    if (allowDatedFallback) {
      // dated 접미사 폴백(vercel-gateway 조회만): deepseek-v4.1-flash-1214 → deepseek v4 1 flash
      const datedStripped = slugKey ? slugKey.replace(/\s+\d{4,}$/, '') : null;
      if (datedStripped && datedStripped !== slugKey && byKey.has(datedStripped)) {
        return byKey.get(datedStripped)!;
      }
      const nameStripped = nameKey ? nameKey.replace(/\s+\d{4,}$/, '') : null;
      if (nameStripped && nameStripped !== nameKey && byKey.has(nameStripped)) {
        return byKey.get(nameStripped)!;
      }
    }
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
    const datedStripped = slugKey ? slugKey.replace(/\s+\d{4,}$/, '') : null;
    if (datedStripped && datedStripped !== slugKey && byKey.has(datedStripped)) {
      return byKey.get(datedStripped)!;
    }
    const nameKey = normalizeBenchmarkKey(model.name);
    if (nameKey && byKey.has(nameKey)) return byKey.get(nameKey)!;
    const nameStripped = nameKey ? nameKey.replace(/\s+\d{4,}$/, '') : null;
    if (nameStripped && nameStripped !== nameKey && byKey.has(nameStripped)) {
      return byKey.get(nameStripped)!;
    }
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
    const vgHit = findEntry(vgEntries, vgByKey, model, true);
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
    // models.dev off-peak mislabel: 어느 대체 출처와 균일 할인율 서명이면 채택 보류
    const mdMislabeled =
      mdHit !== null &&
      [lmHit, vgHit, gpHit].some((alt) =>
        offPeakMislabelFactor(
          model,
          mdHit,
          alt,
          [lmHit, vgHit, gpHit].filter((a) => a !== alt)
        ) !== null
      );

    // :free 변형 모델 및 단가가 null인 모델은 잔존 카탈로그 출처(multi-catalog/single-catalog)를 정리한다
    if (
      p.inputPer1M === null &&
      p.outputPer1M === null &&
      (isFreeVariant || model.modality !== 'text') &&
      (model.pricingProvenance.tier === 'multi-catalog' ||
        model.pricingProvenance.tier === 'single-catalog')
    ) {
      model.pricingProvenance = {
        tier: 'static-seed',
        sources: ['static-seed'],
        pricingSourceUrl: null,
        verifiedAt: nowIso,
      };
      changed = true;
    }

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
        if (mdHasPaid && mdHit && !mdMislabeled) {
          p.inputPer1M = mdHit.inputPer1M;
          p.outputPer1M = mdHit.outputPer1M;
          if (p.cachedInputPer1M === null) {
            p.cachedInputPer1M = mdHit.cachedInputPer1M ?? vgHit?.cachedInputPer1M ?? orHit?.cachedInputPer1M ?? null;
          }
          if (p.cacheWriteInputPer1M === null) {
            p.cacheWriteInputPer1M =
              mdHit.cacheWriteInputPer1M ??
              vgHit?.cacheWriteInputPer1M ??
              orHit?.cacheWriteInputPer1M ??
              lmHit?.cacheWriteInputPer1M ??
              gpHit?.cacheWriteInputPer1M ??
              null;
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
          if (p.cacheWriteInputPer1M === null) {
            p.cacheWriteInputPer1M =
              vgHit.cacheWriteInputPer1M ??
              orHit?.cacheWriteInputPer1M ??
              lmHit?.cacheWriteInputPer1M ??
              gpHit?.cacheWriteInputPer1M ??
              null;
          }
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
          if (p.cacheWriteInputPer1M === null) {
            p.cacheWriteInputPer1M =
              orHit.cacheWriteInputPer1M ??
              lmHit?.cacheWriteInputPer1M ??
              gpHit?.cacheWriteInputPer1M ??
              null;
          }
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
        !mdMislabeled &&
        model.status === 'active' &&
        model.modality === 'text' &&
        model.pricingProvenance.tier !== 'first-party-doc'
      ) {
        const inputChanged = Math.abs(p.inputPer1M - mdHit.inputPer1M!) > 0.001;
        const outputChanged = Math.abs(p.outputPer1M - mdHit.outputPer1M!) > 0.001;
        if (inputChanged || outputChanged) {
          p.inputPer1M = mdHit.inputPer1M;
          p.outputPer1M = mdHit.outputPer1M;
          const offPeakRec = reconcileOffPeakPricing(model);
          if (offPeakRec.warning) notes.push(offPeakRec.warning);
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
          !mdMislabeled &&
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
          const nextCache = mdMislabeled
            ? vgHit?.cachedInputPer1M ??
              orHit?.cachedInputPer1M ??
              lmHit?.cachedInputPer1M ??
              gpHit?.cachedInputPer1M ??
              mdHit?.cachedInputPer1M ??
              null
            : mdHit?.cachedInputPer1M ??
              vgHit?.cachedInputPer1M ??
              orHit?.cachedInputPer1M ??
              lmHit?.cachedInputPer1M ??
              gpHit?.cachedInputPer1M ??
              null;
          if (nextCache !== null) {
            p.cachedInputPer1M = nextCache;
            changed = true;
            if (!basePriceChanged) updatedPricingCount++;
          }
        }

        // 캐시 쓰기 단가(cacheWriteInputPer1M) 독립 동기화 및 누락 보강
        if (
          mdHasPaid &&
          mdHit &&
          mdHit.cacheWriteInputPer1M !== null &&
          model.status === 'active' &&
          model.pricingProvenance.tier !== 'first-party-doc'
        ) {
          if (
            p.cacheWriteInputPer1M === null ||
            Math.abs(p.cacheWriteInputPer1M - mdHit.cacheWriteInputPer1M) > 0.001
          ) {
            p.cacheWriteInputPer1M = mdHit.cacheWriteInputPer1M;
            changed = true;
            if (!basePriceChanged) updatedPricingCount++;
          }
        } else if (p.cacheWriteInputPer1M === null) {
          const nextCacheWrite = mdMislabeled
            ? vgHit?.cacheWriteInputPer1M ??
              orHit?.cacheWriteInputPer1M ??
              lmHit?.cacheWriteInputPer1M ??
              gpHit?.cacheWriteInputPer1M ??
              mdHit?.cacheWriteInputPer1M ??
              null
            : mdHit?.cacheWriteInputPer1M ??
              vgHit?.cacheWriteInputPer1M ??
              orHit?.cacheWriteInputPer1M ??
              lmHit?.cacheWriteInputPer1M ??
              gpHit?.cacheWriteInputPer1M ??
              null;
          if (nextCacheWrite !== null) {
            p.cacheWriteInputPer1M = nextCacheWrite;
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
      const candidateLcCacheWrite = lmHit?.longContextCacheWriteInputPer1M ?? gpHit?.longContextCacheWriteInputPer1M ?? null;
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
      if (p.longContextCacheWriteInputPer1M === null && candidateLcCacheWrite !== null) {
        p.longContextCacheWriteInputPer1M = candidateLcCacheWrite;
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
      const offPeakMislabels: string[] = [];
      for (const [altSource, alt] of alts) {
        if (!alt || alt.inputPer1M === null || alt.outputPer1M === null || alt.inputPer1M <= 0 || alt.outputPer1M <= 0) continue;
        // off-peak mislabel 서명: alt가 models.dev의 정확한 할인율 배수(균일)로 일치하면
        // models.dev가 off-peak 단가를 base로 노출한 외부 오류 → 충돌 격리에서 제외하고
        // models.dev 채택을 막는다 (DeepSeek V4 2배 거짓 양성 재발 방지).
        const corroborators = alts
          .filter(([src]) => src !== altSource)
          .map(([, a]) => a);
        if (offPeakMislabelFactor(model, mdHit, alt, corroborators) !== null) {
          offPeakMislabels.push(altSource);
          continue;
        }
        if (!isWithinTolerance(mdHit.inputPer1M!, alt.inputPer1M, 0.15) || !isWithinTolerance(mdHit.outputPer1M!, alt.outputPer1M, 0.15)) {
          mismatchedAlts.push([altSource, { inputPer1M: alt.inputPer1M, outputPer1M: alt.outputPer1M }]);
        }
      }
      if (offPeakMislabels.length > 0) {
        notes.push(
          `[offPeakMislabel] ${model.id}: models.dev 단가가 off-peak 할인 단가로 식별됨(출처 ${offPeakMislabels.join(',')} 대비 균일 할인율 일치) — 채택 보류`
        );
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

    if (
      verifiedByCatalog &&
      (model.pricingProvenance.tier === 'multi-catalog' ||
        model.pricingProvenance.tier === 'single-catalog')
    ) {
      model.pricingProvenance = { ...model.pricingProvenance, verifiedAt: nowIso };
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
  const existingApiIds = new Set(models.map((m) => m.apiModelId.toLowerCase()));
  const existingKeys = new Set<string>();
  const registerExistingKey = (raw: string | null | undefined) => {
    if (!raw) return;
    const norm = normalizeBenchmarkKey(raw);
    if (norm) {
      existingKeys.add(norm);
      const stripped = stripDateStampSuffix(norm);
      if (stripped) existingKeys.add(stripped);
      const alias = BENCHMARK_ALIASES.get(norm);
      if (alias) existingKeys.add(alias);
    }
  };
  for (const m of models) {
    // :free 미과금 변형은 동일 모델의 유료 SKU 별도 편입을 차단하지 않는다
    if (
      isFreeApiModelId(m.apiModelId) &&
      m.officialPricing.inputPer1M === null &&
      m.officialPricing.outputPer1M === null
    ) {
      continue;
    }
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
    const baseModelId = targetId.replace(/[^a-z0-9.]+/g, '-').replace(/(^-|-$)/g, '');
    if (!baseModelId) continue;
    const existingFreeWithSameId = models.find(
      (m) =>
        m.id === baseModelId &&
        isFreeApiModelId(m.apiModelId) &&
        m.officialPricing.inputPer1M === null &&
        m.officialPricing.outputPer1M === null
    );
    const modelId = existingFreeWithSameId ? `${baseModelId}-paid` : baseModelId;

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
        ...(epochHit
          ? {
              provenance: {
                ...(epochHit.general !== null
                  ? {
                      general: {
                        source: 'epoch-ai' as const,
                        sourceUrl: EPOCH_SOURCE_URL,
                        verifiedAt: nowIso,
                      },
                    }
                  : {}),
                ...(epochHit.coding !== null
                  ? {
                      coding: {
                        source: 'epoch-ai' as const,
                        sourceUrl: EPOCH_SOURCE_URL,
                        verifiedAt: nowIso,
                      },
                    }
                  : {}),
                ...(epochHit.reasoning !== null
                  ? {
                      reasoning: {
                        source: 'epoch-ai' as const,
                        sourceUrl: EPOCH_SOURCE_URL,
                        verifiedAt: nowIso,
                      },
                    }
                  : {}),
              },
            }
          : {}),
      },
      contextWindow: ctxWin,
      maxOutputTokens: mdHit?.maxOutputTokens ?? vgHit?.maxOutputTokens ?? orHit?.maxOutputTokens ?? null,
      officialPricing: {
        inputPer1M: pricing.inputPer1M,
        outputPer1M: pricing.outputPer1M,
        cachedInputPer1M: mdHit?.cachedInputPer1M ?? vgHit?.cachedInputPer1M ?? orHit?.cachedInputPer1M ?? lmHit?.cachedInputPer1M ?? gpHit?.cachedInputPer1M ?? null,
        cacheWriteInputPer1M: mdHit?.cacheWriteInputPer1M ?? vgHit?.cacheWriteInputPer1M ?? orHit?.cacheWriteInputPer1M ?? lmHit?.cacheWriteInputPer1M ?? gpHit?.cacheWriteInputPer1M ?? null,
        longContextThreshold,
        longContextInputPer1M:
          longContextThreshold !== null
            ? (lmHit?.longContextInputPer1M ?? gpHit?.longContextInputPer1M ?? null)
            : null,
        longContextCachedInputPer1M:
          longContextThreshold !== null
            ? (lmHit?.longContextCachedInputPer1M ?? gpHit?.longContextCachedInputPer1M ?? null)
            : null,
        longContextCacheWriteInputPer1M:
          longContextThreshold !== null
            ? (lmHit?.longContextCacheWriteInputPer1M ?? gpHit?.longContextCacheWriteInputPer1M ?? null)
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
  return { priceConflicts, informationalPriceConflicts };
}


export function pickNumber(entry: Record<string, unknown>, keys: string[]): number | null {
  for (const k of keys) {
    if (!Object.hasOwn(entry, k)) continue;
    const v = entry[k];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v;
    if (typeof v === 'string') {
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0) return n;
    }
  }
  return null;
}


export function clampScore(v: number | null): number | null {
  if (v === null) return null;
  return Math.min(100, Math.max(0, v));
}


export async function runArtificialAnalysis(
  models: Model[],
  fetchFn: FetchFn,
  timeoutMs: number,
  failures: SourceFailure[],
  warnings: string[],
  notes: string[],
  nowIso: string,
  addedModelIds: string[],
  updatedModelIds: string[],
  prefetchedAa?: Promise<PrefetchedJsonResult> | null
): Promise<void> {
  const aaKey = (process.env.ARTIFICIAL_ANALYSIS_API_KEY ?? '').trim();
  if (!aaKey) {
    const warnMsg =
      'Artificial Analysis API 키 미설정 — 벤치마크 수집 생략 (ARTIFICIAL_ANALYSIS_API_KEY 시크릿을 설정하세요)';
    warnings.push(warnMsg);
    notes.push(warnMsg);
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
  for (const m of models) {
    byKey.set(m.id, m);
    byKey.set(m.apiModelId.toLowerCase().replace(/:free$/i, ''), m);
  }
  const nameIndex = new Map<string, Model>();
  for (const m of models) {
    const rawKey = m.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const normName = normalizeBenchmarkKey(m.name);
    const normSlug = normalizeBenchmarkKey(m.apiModelId.split('/').pop() ?? m.apiModelId);
    for (const k of [rawKey, normName, normSlug]) {
      if (k && !nameIndex.has(k)) nameIndex.set(k, m);
    }
  }
  for (const raw of list) {
    if (typeof raw !== 'object' || raw === null) continue;
    const entry = raw as Record<string, unknown>;
    const nameRaw = String(entry.name ?? entry.model_name ?? entry.slug ?? entry.id ?? '');
    if (!nameRaw) continue;
    const slugRaw = String(entry.slug ?? '');
    const creator = (entry.model_creator ?? {}) as Record<string, unknown>;
    const providerRaw = String(entry.provider ?? entry.organization ?? entry.vendor ?? creator.name ?? '');
    const pricingObj = (entry.pricing ?? {}) as Record<string, unknown>;
    const evalsObj = (entry.evaluations ?? {}) as Record<string, unknown>;
    const input = pickNumber(pricingObj, ['input', 'input_per_million', 'input_price_per_million', 'price_1m_input_tokens', 'prompt']);
    const cached = pickNumber(pricingObj, ['cached_input', 'input_cache_read', 'cached']);
    const output = pickNumber(pricingObj, ['output', 'output_per_million', 'output_price_per_million', 'price_1m_output_tokens', 'completion']);
    const benchGeneral = clampScore(
      pickNumber(evalsObj, ['artificial_analysis_intelligence_index', 'intelligence_index']) ??
        pickNumber(entry, ['intelligence_index', 'intelligence', 'general_score'])
    );
    const benchCoding = clampScore(
      pickNumber(evalsObj, ['artificial_analysis_coding_index', 'coding_index']) ??
        pickNumber(entry, ['coding_index', 'coding_score'])
    );
    const benchReasoning = clampScore(
      pickNumber(evalsObj, ['artificial_analysis_math_index', 'reasoning_index', 'gpqa']) ??
        pickNumber(entry, ['reasoning_index', 'reasoning_score'])
    );
    const major = /openai|anthropic|x-?ai|google|meta|deepseek|qwen|z\.?ai|mistral|cohere/i.test(providerRaw + ' ' + nameRaw);
    const existing =
      byKey.get(nameRaw.toLowerCase().replace(/[^a-z0-9]+/g, '-')) ??
      (slugRaw ? byKey.get(slugRaw.toLowerCase()) : undefined) ??
      nameIndex.get(nameRaw.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()) ??
      nameIndex.get(normalizeBenchmarkKey(nameRaw)) ??
      (slugRaw ? nameIndex.get(normalizeBenchmarkKey(slugRaw)) : undefined);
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
      const benchChanged = applyBenchmarkScoresWithPrecedence(existing, {
        general: benchGeneral,
        coding: benchCoding,
        reasoning: benchReasoning,
        source: 'artificial-analysis',
        sourceUrl: AA_URL,
        verifiedAt: nowIso,
      });
      if (benchChanged) changed = true;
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
      const hasAnyAaBench = benchGeneral !== null || benchCoding !== null || benchReasoning !== null;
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
          sourceUrl: hasAnyAaBench ? AA_URL : null,
          ...(hasAnyAaBench
            ? {
                provenance: {
                  ...(benchGeneral !== null
                    ? {
                        general: {
                          source: 'artificial-analysis' as const,
                          sourceUrl: AA_URL,
                          verifiedAt: nowIso,
                        },
                      }
                    : {}),
                  ...(benchCoding !== null
                    ? {
                        coding: {
                          source: 'artificial-analysis' as const,
                          sourceUrl: AA_URL,
                          verifiedAt: nowIso,
                        },
                      }
                    : {}),
                  ...(benchReasoning !== null
                    ? {
                        reasoning: {
                          source: 'artificial-analysis' as const,
                          sourceUrl: AA_URL,
                          verifiedAt: nowIso,
                        },
                      }
                    : {}),
                },
              }
            : {}),
        },
        contextWindow: null,
        maxOutputTokens: null,
        officialPricing: {
          inputPer1M: input,
          outputPer1M: output,
          cachedInputPer1M: cached,
          cacheWriteInputPer1M: null,
          longContextThreshold: null,
          longContextInputPer1M: null,
          longContextCachedInputPer1M: null,
          longContextCacheWriteInputPer1M: null,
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
      try {
        const validated = ModelsDatasetSchema.parse([newModel]);
        models.push(validated[0]);
        if (!addedModelIds.includes(slug)) addedModelIds.push(slug);
      } catch (err) {
        warnings.push(
          `Artificial Analysis 신규 모델 스키마 검증 실패 (${slug}): ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  }
  notes.push(`Artificial Analysis Data API 수집 완료 (항목 ${list.length}개)`);
}


export function collectTier1ModelUrls(models: readonly Model[]): string[] {
  const registryUrls = models
    .filter((m) => m.status !== 'retired')
    .flatMap((m) => getModelAuditUrlsForProvider(m.provider));
  return [...new Set([...registryUrls, ...models.flatMap((m) => m.sourceUrls)])].filter(
    (u) =>
      isFirstPartyUrl(u) &&
      !/epoch\.ai|artificialanalysis\.ai|swebench\.com|livebench\.ai|lmarena\.ai|arena\.ai/i.test(u)
  );
}


export function selectInitialTier1RetryUrls(
  modelUrls: readonly string[],
  models: Model[],
  fingerprints: SourceFingerprintMap,
  maxUnchangedRetries: number,
  hasGeminiClient: boolean
): Set<string> {
  const retryUrls = new Set<string>();
  if (!hasGeminiClient || maxUnchangedRetries <= 0) return retryUrls;
  for (const url of modelUrls) {
    if (retryUrls.size >= maxUnchangedRetries) break;
    if (!fingerprints[url]) continue;
    const urlModels = filterOwnedModelsForUrl(models, url, 'provider');
    const hasUnverifiedActiveModel = urlModels.some(
      (m) => m.status === 'active' && m.pricingProvenance.tier !== 'first-party-doc'
    );
    if (hasUnverifiedActiveModel) {
      retryUrls.add(url);
    }
  }
  return retryUrls;
}


export async function runTier1Models(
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
  let unchangedRetriesReserved = 0;
  let unchangedRetriesCapped = 0;

  type Tier1TaskResult = {
    url: string;
    fetchRes: DocFetchResult;
    urlModels: Model[];
    bypassedUnchanged?: boolean;
    cappedUnchanged?: boolean;
    unverifiedRetrySkipped?: boolean;
    unverifiedRetryBackoffSkipped?: boolean;
    unverifiedRetryAfterMs?: number;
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
      const canRetryUnchanged = Boolean(
        geminiClient &&
          hasUnverifiedActiveModel &&
          Object.hasOwn(fingerprints, url) &&
          fingerprints[url] &&
          maxUnchangedRetries > 0
      );
      let reservedUnchangedSlot = false;
      if (canRetryUnchanged && unchangedRetriesReserved < maxUnchangedRetries) {
        unchangedRetriesReserved++;
        reservedUnchangedSlot = true;
      }
      const releaseReservedSlot = () => {
        if (reservedUnchangedSlot) {
          unchangedRetriesReserved--;
          reservedUnchangedSlot = false;
        }
      };

      let fetchRes = await docCache.fetchForSource('tier1-doc', url, {
        returnTextOnUnchanged: reservedUnchangedSlot,
      });
      if (!fetchRes.ok || !geminiClient) {
        releaseReservedSlot();
        return { url, fetchRes, urlModels };
      }

      let bypassedUnchanged = false;
      let cappedUnchanged = false;
      if (!fetchRes.changed) {
        if (!reservedUnchangedSlot && canRetryUnchanged && unchangedRetriesReserved < maxUnchangedRetries) {
          unchangedRetriesReserved++;
          reservedUnchangedSlot = true;
          if (!fetchRes.text) {
            fetchRes = await docCache.fetchForSource('tier1-doc', url, {
              returnTextOnUnchanged: true,
            });
            if (!fetchRes.ok) {
              releaseReservedSlot();
              return { url, fetchRes, urlModels };
            }
          }
        }
      }

      if (!fetchRes.changed) {
        if (reservedUnchangedSlot && fetchRes.text && fetchRes.pendingFingerprint) {
          bypassedUnchanged = true;
        } else {
          releaseReservedSlot();
          if (hasUnverifiedActiveModel && (unchangedRetriesReserved >= maxUnchangedRetries || maxUnchangedRetries <= 0)) {
            cappedUnchanged = true;
          }
          return { url, fetchRes, urlModels, cappedUnchanged };
        }
      } else {
        releaseReservedSlot();
      }

      if (!fetchRes.text || !fetchRes.pendingFingerprint) {
        return { url, fetchRes, urlModels };
      }

      const retryStatus = getUnverifiedQuoteRetryStatus(
        retryTracker,
        url,
        fetchRes.pendingFingerprint.contentHash,
        maxUnverifiedQuoteRetries,
        nowIso
      );
      if (retryStatus.capped || retryStatus.backoffSkipped) {
        return {
          url,
          fetchRes,
          urlModels,
          unverifiedRetrySkipped: retryStatus.capped,
          unverifiedRetryBackoffSkipped: retryStatus.backoffSkipped,
          unverifiedRetryAfterMs: retryStatus.retryAfterMs,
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
      unverifiedRetryBackoffSkipped,
      unverifiedRetryAfterMs,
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
    if (unverifiedRetryBackoffSkipped) {
      const minutes = Math.max(1, Math.ceil((unverifiedRetryAfterMs ?? 0) / 60_000));
      notes.push(
        `Tier1 근거 인용 미검증 백오프 대기 — 추출 생략: ${url} (실패 ${unverifiedRetryAttempts ?? 0}회, 재시도까지 약 ${minutes}분)`
      );
      continue;
    }
    if (bypassedUnchanged) {
      if (res.pendingFingerprint) {
        fingerprints[url] = res.pendingFingerprint;
        fingerprintChanged = true;
      }
      for (const m of urlModels) {
        if (
          m.status === 'active' &&
          m.pricingProvenance.tier === 'first-party-doc' &&
          m.pricingProvenance.pricingSourceUrl === url
        ) {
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
          if (
            m.status === 'active' &&
            m.pricingProvenance.tier === 'first-party-doc' &&
            m.pricingProvenance.pricingSourceUrl === url
          ) {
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
    // 1차 공식 모델 카드 폴백 벤치마크 추출 (LLM 없이 결정적 파싱, 상위 우선순위 점수 덮어쓰기 금지)
    const cardBenchCandidates = urlModels.filter(
      (m) =>
        m.modality === 'text' &&
        (m.benchmarks.general === null ||
          m.benchmarks.coding === null ||
          m.benchmarks.reasoning === null)
    );
    if (cardBenchCandidates.length > 0) {
      const cardScores = parseFirstPartyModelCardBenchmarks(text, url, cardBenchCandidates);
      for (const target of cardBenchCandidates) {
        const cardHit = cardScores.get(target.id);
        if (!cardHit) continue;
        const benchChanged = applyBenchmarkScoresWithPrecedence(target, {
          general: cardHit.general,
          coding: cardHit.coding,
          reasoning: cardHit.reasoning,
          source: 'first-party-card',
          sourceUrl: cardHit.sourceUrl,
          verifiedAt: nowIso,
        });
        if (benchChanged) {
          target.lastVerifiedAt = nowIso;
          if (!updatedModelIds.includes(target.id)) updatedModelIds.push(target.id);
        }
      }
    }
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

    const verifyQuoteDetailed = createDetailedEvidenceQuoteVerifier(text);
    const verifyQuote: EvidenceQuoteVerifier = (quote, expected) =>
      verifyQuoteDetailed(quote, expected).ok;
    const verificationFailures: string[] = [];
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
      const hasModelPayload =
        entry.inputPer1M !== null ||
        entry.cachedInputPer1M !== null ||
        entry.outputPer1M !== null ||
        (entry.nativePricingRateUsd !== null && entry.nativePricingRateUsd !== undefined) ||
        (entry.contextWindow !== null && entry.contextWindow !== target.contextWindow) ||
        (entry.maxOutputTokens !== null && entry.maxOutputTokens !== target.maxOutputTokens) ||
        entry.isDeprecatedOrRetired;
      if (!hasModelPayload) {
        const quoteCheck = verifyQuoteDetailed(entry.evidenceQuote);
        if (quoteCheck.ok) {
          anyVerified = true;
        } else {
          verificationFailures.push(`${entry.modelId}=${formatEvidenceQuoteFailure(quoteCheck)}`);
        }
        continue;
      }
      const expectedRequirements = collectModelEvidenceRequirements(entry, target, {
        includeChangedSpecs: true,
      });
      const quoteCheck = verifyExtractedQuoteDetailed(
        verifyQuoteDetailed,
        entry.evidenceQuote,
        expectedRequirements
      );
      if (!quoteCheck.ok) {
        verificationFailures.push(`${entry.modelId}=${formatEvidenceQuoteFailure(quoteCheck)}`);
        continue;
      }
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
          const rawQualifier = entry.nativePricingTierQualifier?.trim() || null;
          const verifiedQualifier =
            rawQualifier &&
            (rawQualifier === curNp?.tierQualifier ||
              verifyTierQualifierQuote(verifyQuote, entry.evidenceQuote, rawQualifier))
              ? rawQualifier
              : null;
          const nextQualifier = verifiedQualifier ?? curNp?.tierQualifier ?? null;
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
            target.pricingProvenance = { ...target.pricingProvenance, verifiedAt: nowIso };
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
        const offPeakRec = reconcileOffPeakPricing(target, {
          inputPer1M: entry.offPeakInputPer1M ?? null,
          outputPer1M: entry.offPeakOutputPer1M ?? null,
          cachedInputPer1M: entry.offPeakCachedInputPer1M ?? null,
          windowUtc: entry.offPeakWindowUtc ?? null,
          discountPercent: entry.offPeakDiscountPercent ?? null,
        });
        if (offPeakRec.changed) {
          changed = true;
        }
        if (offPeakRec.warning) {
          notes.push(offPeakRec.warning);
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
      const nextContextWindow = normalizePositiveInt(entry.contextWindow);
      if (nextContextWindow !== null) {
        if (nextContextWindow !== target.contextWindow) {
          target.contextWindow = nextContextWindow;
          changed = true;
        } else {
          confirmedExisting = true;
        }
      }
      const nextMaxOutputTokens = normalizePositiveInt(entry.maxOutputTokens);
      if (nextMaxOutputTokens !== null && nextMaxOutputTokens !== target.maxOutputTokens) {
        target.maxOutputTokens = nextMaxOutputTokens;
        changed = true;
      }
      if (
        entry.isDeprecatedOrRetired &&
        target.status !== 'retired' &&
        verifyDeprecationQuote(verifyQuote, entry.evidenceQuote)
      ) {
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
      const failureSuffix =
        verificationFailures.length > 0
          ? ` [${formatEvidenceFailureList(verificationFailures)}] (${summarizeEvidenceSource(text)})`
          : '';
      notes.push(
        `Tier1 검증된 근거 인용 없음 — 해시 저장 보류: ${url} (${parsed.model})${retrySuffix}${failureSuffix}`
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

