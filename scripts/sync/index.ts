import { readFileSync } from 'node:fs';
import { type Briefing,
  type Model,
  type ModelAliasEntry,
  type Plan,
} from '../../shared/schema';
import {
  isBoolEqual,
  isPriceEqual,
  isTextEqual,
  resolveFieldAcrossUrls,
} from '../../shared/doc-extraction';
import { resolve } from 'node:path';
import { formatProvenanceSummaryLine, summarizePricingProvenance } from '../../shared/provenance';
import { DEFAULT_HTTP_CONCURRENCY } from '../concurrency';
import { GeminiClient } from '../gemini-client';
import {
  applyOpenRouterPricing,
  type OpenRouterCatalogPayload,
} from '../openrouter-sync';
import {
  AA_HOST_POLICY,
  AA_URL,
  createDocFetchCache,
  loadDatasets,
  loadFingerprints,
  loadUnverifiedQuoteRetryState,
  pruneExpiredUnverifiedQuoteRetries,
  prefetchEpochZip,
  prefetchJsonIsolated,
  prefetchPublicFallbackBenchmarks,
  prefetchStructuredCatalogs,
  DEFAULT_TIER1_UNCHANGED_RETRY_CAP,
  DEFAULT_UNVERIFIED_QUOTE_RETRY_CAP,
  type ConditionalFetchMeta,
  type FallbackBenchmarkPrefetchHandle,
  type FetchFn,
  type PrefetchedCatalogsResult,
  type PrefetchedEpochZipResult,
  type SourceFailure,
  type SourceFingerprintMap,
  type UnverifiedQuoteRetryTracker,
} from './sources';
import {
  hasActiveTextModelMissingBenchmarks,
  runEpochBenchmarks,
  runPublicFallbackBenchmarks,
} from './benchmarks';
import {
  collectTier1ModelUrls,
  runArtificialAnalysis,
  runStructuredPricingCatalogs,
  runTier1Models,
  selectInitialTier1RetryUrls,
  type PriceConflict,
} from './tier1';
import { runTier2Plans } from './tier2-docs';
import { generateModelBriefings, runSummaryEnrichment } from './briefings';
import {
  detectOveragePolicyChanges,
  detectPlanPriceJumps,
  detectPriceJumps,
  detectRetiredTransitions,
  detectTierQualifierChanges,
  evaluateReviewGate,
  runMidTierFinalReview,
} from './gates';
import { partitionSyncDatasets, type QuarantineOverlay } from './quarantine';
import { finalizeSyncOutputs, type SyncReport, type SyncSourceFetchMetric, type UnscoredActiveModel } from './report';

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
  catalogCacheDir?: string | null;
  alignOpenRouter?: boolean;
  aliases?: ModelAliasEntry[];
}

const CATALOG_SOURCE_IDS = [
  'tier1-modelsdev',
  'tier1-openrouter',
  'tier1-litellm',
  'tier1-vercel-gateway',
  'tier1-genai-prices',
] as const;

function loadAliases(rootDir: string): ModelAliasEntry[] {
  return JSON.parse(readFileSync(resolve(rootDir, 'data/aliases.json'), 'utf8')) as ModelAliasEntry[];
}

function toSourceFetchMetric(
  source: string,
  res: { ok: true; meta?: ConditionalFetchMeta } | { ok: false }
): SyncSourceFetchMetric {
  return {
    source,
    status: res.ok ? (res.meta?.status ?? 200) : null,
    durationMs: res.ok ? (res.meta?.durationMs ?? 0) : 0,
    downloadedBytes: res.ok ? (res.meta?.downloadedBytes ?? 0) : 0,
    notModified: res.ok ? (res.meta?.notModified ?? false) : false,
    fromCache: res.ok ? (res.meta?.fromCache ?? false) : false,
  };
}

/**
 * Artificial Analysis 공식 Data API 수집 (벤치마크 + 주요 모델 공식 단가)
 * API 키(ARTIFICIAL_ANALYSIS_API_KEY)가 설정된 경우에만 호출해 401 실패 로그를 방지한다.
 */

export async function runSync(options: RunSyncOptions = {}): Promise<{
  report: SyncReport;
  plans: Plan[];
  models: Model[];
  briefings: Briefing[];
  quarantine: QuarantineOverlay | null;
}> {
  const dryRun = options.dryRun ?? false;
  const offline = options.offline ?? false;
  const alignOpenRouter = options.alignOpenRouter ?? false;
  const fetchFn: FetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 15000;
  const concurrency = options.concurrency ?? DEFAULT_HTTP_CONCURRENCY;
  const startedAtMs = performance.now();
  const now = options.now ?? new Date();
  const nowIso = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const rootDir = options.rootDir ?? process.cwd();
  // Mock fetchFn only unit tests must not read/write a shared on-disk cache by default.
  const catalogCacheDir =
    options.catalogCacheDir !== undefined
      ? (options.catalogCacheDir ?? undefined)
      : options.rootDir !== undefined || options.fetchFn === undefined
        ? resolve(rootDir, '.sync-state/catalog-cache')
        : undefined;
  const stageDurations: Record<string, { durationMs: number }> = {};
  const trackStage = <T>(name: string, work: Promise<T>): Promise<T> => {
    const stageStartedAt = performance.now();
    return work.finally(() => {
      stageDurations[name] = {
        durationMs: Math.round((performance.now() - stageStartedAt) * 100) / 100,
      };
    });
  };
  let settledCatalogsPromise: Promise<PrefetchedCatalogsResult> | null = null;
  let settledEpochPromise: Promise<PrefetchedEpochZipResult> | null = null;

  const loaded =
    options.plans && options.models && options.briefings
      ? { plans: options.plans, models: options.models, briefings: options.briefings }
      : loadDatasets(rootDir);

  const plans: Plan[] = JSON.parse(JSON.stringify(loaded.plans));
  const models: Model[] = JSON.parse(JSON.stringify(loaded.models));
  const briefings: Briefing[] = JSON.parse(JSON.stringify(loaded.briefings));

  const failures: SourceFailure[] = [];
  const warnings: string[] = [];
  const tier2Notes: string[] = [];
  const addedModelIds: string[] = [];
  const updatedModelIds: string[] = [];
  const verifiedModelIds: string[] = [];
  const enrichedSummaryModelIds: string[] = [];
  const suspiciousSummaryIssues: string[] = [];
  const updatedPlanIds: string[] = [];
  const verifiedPlanIds: string[] = [];
  const quotaChanges: string[] = [];
  const newBriefings: Briefing[] = [];
  const existingBriefingIds = new Set(briefings.map((b) => b.id));
  const fingerprints: SourceFingerprintMap = options.fingerprints
    ? JSON.parse(JSON.stringify(options.fingerprints))
    : loadFingerprints(rootDir);
  const initialFingerprints: SourceFingerprintMap = JSON.parse(JSON.stringify(fingerprints));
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
    const maxTier1UnchangedRetries =
      options.maxTier1UnchangedRetries ?? DEFAULT_TIER1_UNCHANGED_RETRY_CAP;
    const initialModelUrls = collectTier1ModelUrls(models);
    const initialRetryUrls = selectInitialTier1RetryUrls(
      initialModelUrls,
      models,
      fingerprints,
      maxTier1UnchangedRetries,
      Boolean(geminiClient)
    );
    const aaKey = (process.env.ARTIFICIAL_ANALYSIS_API_KEY ?? '').trim();

    const aaPrefetchPromise = aaKey
      ? prefetchJsonIsolated('tier1-artificialanalysis', AA_URL, fetchFn, timeoutMs, {
          Accept: 'application/json',
          'x-api-key': aaKey,
        }, AA_HOST_POLICY)
      : null;
    const epochPrefetchPromise = prefetchEpochZip(fetchFn, timeoutMs, { cacheDir: catalogCacheDir });
    const catalogsPrefetchPromise = prefetchStructuredCatalogs(fetchFn, timeoutMs, {
      cacheDir: catalogCacheDir,
    });
    settledEpochPromise = epochPrefetchPromise;
    settledCatalogsPromise = catalogsPrefetchPromise;
    const fallbackPrefetchHandle: FallbackBenchmarkPrefetchHandle | null =
      hasActiveTextModelMissingBenchmarks(models)
        ? (() => {
            const controller = new AbortController();
            return {
              promise: prefetchPublicFallbackBenchmarks(fetchFn, timeoutMs, controller.signal),
              abort: () => controller.abort(),
            };
          })()
        : null;
    const tier1DocPrefetchPromise = docCache.prefetch(initialModelUrls, concurrency, {
      retryUrls: initialRetryUrls,
    });

    // ---------- Tier 2 (독립 스테이지)와 모델 스테이지 병렬 실행 ----------
    const t2Failures: SourceFailure[] = [];
    const t2Notes: string[] = [];
    const t2FingerprintsSnapshot: SourceFingerprintMap = JSON.parse(JSON.stringify(fingerprints));

    const tier2Promise = trackStage(
      'tier2-plans',
      runTier2Plans(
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
      )
    );

    const modelStagesPromise = (async () => {
      // ---------- Tier 1-A: Epoch AI Benchmarking Hub (우선순위 1, 무인증 공개 데이터) ----------
      const epochIndex = await trackStage(
        'epoch-benchmarks',
        runEpochBenchmarks(
          models,
          fetchFn,
          timeoutMs,
          failures,
          tier2Notes,
          nowIso,
          updatedModelIds,
          epochPrefetchPromise
        )
      );

      // ---------- Tier 1-B: 5중 구조화 카탈로그 (models.dev · OpenRouter · LiteLLM · Vercel · genai-prices) ----------
      const catalogRes = await trackStage(
        'structured-catalogs',
        runStructuredPricingCatalogs(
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
        )
      );

      // ---------- Tier 1-C: Artificial Analysis 공식 Data API (우선순위 2, API 키 설정 시) ----------
      await trackStage(
        'artificial-analysis',
        runArtificialAnalysis(
          models,
          fetchFn,
          timeoutMs,
          failures,
          warnings,
          tier2Notes,
          nowIso,
          addedModelIds,
          updatedModelIds,
          aaPrefetchPromise
        )
      );

      // ---------- Tier 1-D: 공용 폴백 벤치마크 피드 (우선순위 3: SWE-bench · LiveBench · Arena) ----------
      await trackStage(
        'fallback-benchmarks',
        runPublicFallbackBenchmarks(
          models,
          fetchFn,
          timeoutMs,
          warnings,
          tier2Notes,
          nowIso,
          updatedModelIds,
          fallbackPrefetchHandle
        )
      );

      // ---------- Tier 1-E: 제조사 공식 모델 문서 (1차 모델 카드 폴백 벤치마크 + 해시 변경분 가격 추출) ----------
      const t1Changed = await trackStage(
        'tier1-models',
        runTier1Models(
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
          maxTier1UnchangedRetries,
          unverifiedRetryTracker,
          maxUnverifiedQuoteRetries
        )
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
    for (const [planId, rawExtractions] of extractions) {
      const plan = plans.find((p) => p.id === planId);
      if (!plan) continue;
      const planExtractions = rawExtractions.filter((e) => plan.sourceUrls.includes(e.url));
      if (planExtractions.length === 0) continue;

      const sourceUrls = [...new Set(planExtractions.map((e) => e.url))];
      let hasConflict = false;
      const recordFieldConflict = <T>(
        field: string,
        values: ReadonlyArray<{ url: string; value: T }>
      ): void => {
        hasConflict = true;
        const detail = values.map((v) => `${v.url}=${String(v.value)}`).join(', ');
        tier2Notes.push(`Tier2 다중 URL 충돌로 기존 값 유지: ${plan.id}.${field} (${detail})`);
      };

      const retiredResolved = resolveFieldAcrossUrls(
        planExtractions.map((e) => ({ url: e.url, value: e.isDeprecatedOrRetired })),
        isBoolEqual
      );
      if (retiredResolved.status === 'conflict') {
        recordFieldConflict(
          'isDeprecatedOrRetired',
          retiredResolved.values.map((v) => ({
            url: v.url,
            value: v.value ? 'retired' : 'active',
          }))
        );
      } else if (retiredResolved.status === 'agreed' && retiredResolved.value) {
        if (plan.status !== 'retired') {
          plan.status = 'retired';
          plan.cautionReason = plan.cautionReason ?? '공식 문서 단종 확인 (Tier 2)';
          plan.lastVerifiedAt = nowIso;
          if (!updatedPlanIds.includes(plan.id)) updatedPlanIds.push(plan.id);
          tier2Notes.push(
            `retired 전환 후보 감지 (수동 확인 게이트): ${plan.id} via ${sourceUrls.join(', ')}`
          );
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
              sourceUrls,
            });
          }
        }
        continue;
      }

      const monthlyResolved = resolveFieldAcrossUrls(
        planExtractions.map((e) => ({ url: e.url, value: e.monthlyPriceUsd })),
        isPriceEqual
      );
      const annualResolved = resolveFieldAcrossUrls(
        planExtractions.map((e) => ({ url: e.url, value: e.annualMonthlyPriceUsd })),
        isPriceEqual
      );
      const overageResolved = resolveFieldAcrossUrls(
        planExtractions.map((e) => ({
          url: e.url,
          value: e.overagePolicy !== null && e.overagePolicy !== 'unknown' ? e.overagePolicy : null,
        })),
        isTextEqual
      );
      const creditAllowanceResolved = resolveFieldAcrossUrls(
        planExtractions.map((e) => ({ url: e.url, value: e.monthlyCreditAllowanceUsd })),
        isPriceEqual
      );
      const overageMultResolved = resolveFieldAcrossUrls(
        planExtractions.map((e) => ({ url: e.url, value: e.overageCreditMultiplier })),
        isPriceEqual
      );
      const quotaResolved = resolveFieldAcrossUrls(
        planExtractions.map((e) => ({
          url: e.url,
          value:
            e.quotaSummary !== null && e.quotaSummary.trim().length > 0
              ? e.quotaSummary.trim()
              : null,
        })),
        isTextEqual
      );

      if (
        monthlyResolved.status === 'absent' &&
        annualResolved.status === 'absent' &&
        quotaResolved.status === 'absent' &&
        overageResolved.status === 'absent' &&
        creditAllowanceResolved.status === 'absent' &&
        overageMultResolved.status === 'absent'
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

      if (monthlyResolved.status === 'conflict') {
        recordFieldConflict('monthlyPriceUsd', monthlyResolved.values);
      } else if (monthlyResolved.status === 'agreed') {
        const docVal = monthlyResolved.value;
        if (!isPriceEqual(before, docVal)) {
          if (plan.priceTier === 'free' && docVal !== 0) {
            tier2Notes.push(`Tier2 무료 플랜 유료 가격 무시: ${plan.id} (${docVal})`);
          } else {
            plan.monthlyPriceUsd = docVal;
            planChanged = true;
          }
        } else {
          confirmedCurrentValue = true;
        }
      }
      if (annualResolved.status === 'conflict') {
        recordFieldConflict('annualMonthlyPriceUsd', annualResolved.values);
      } else if (annualResolved.status === 'agreed') {
        const docVal = annualResolved.value;
        if (beforeAnnual !== null && isPriceEqual(beforeAnnual, docVal)) {
          confirmedCurrentValue = true;
        } else if (plan.priceTier === 'free' && docVal !== 0) {
          tier2Notes.push(`Tier2 무료 플랜 유료 연간 가격 무시: ${plan.id} (${docVal})`);
        } else {
          plan.annualMonthlyPriceUsd = docVal;
          planChanged = true;
        }
      }
      if (overageResolved.status === 'conflict') {
        recordFieldConflict('overagePolicy', overageResolved.values);
      } else if (overageResolved.status === 'agreed') {
        const docVal = overageResolved.value;
        if (docVal !== beforeOveragePolicy) {
          plan.overagePolicy = docVal;
          planChanged = true;
          structuredQuotaChanged = true;
        } else {
          confirmedCurrentValue = true;
        }
      }
      if (creditAllowanceResolved.status === 'conflict') {
        recordFieldConflict('monthlyCreditAllowanceUsd', creditAllowanceResolved.values);
      } else if (creditAllowanceResolved.status === 'agreed') {
        const docVal = creditAllowanceResolved.value;
        if (beforeCredit !== null && isPriceEqual(beforeCredit, docVal)) {
          confirmedCurrentValue = true;
        } else {
          if (plan.quotaType === 'undisclosed') {
            plan.quotaType = 'credits';
          }
          plan.monthlyCreditAllowanceUsd = docVal;
          planChanged = true;
          structuredQuotaChanged = true;
        }
      }
      if (overageMultResolved.status === 'conflict') {
        recordFieldConflict('overageCreditMultiplier', overageMultResolved.values);
      } else if (overageMultResolved.status === 'agreed') {
        const docVal = overageMultResolved.value;
        if (beforeOverageMult !== null && isPriceEqual(beforeOverageMult, docVal)) {
          confirmedCurrentValue = true;
        } else {
          plan.overageCreditMultiplier = docVal;
          planChanged = true;
          structuredQuotaChanged = true;
        }
      }
      if (beforeQuotaType !== plan.quotaType) {
        structuredQuotaChanged = true;
      }

      if (quotaResolved.status === 'conflict') {
        recordFieldConflict('quotaSummary', quotaResolved.values);
      } else if (quotaResolved.status === 'agreed') {
        const trimmedQuota = quotaResolved.value;
        if (beforeQuota !== null && isTextEqual(trimmedQuota, beforeQuota)) {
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
        if (confirmedCurrentValue && !hasConflict) {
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
            sourceUrls,
          });
        }
      }
    }
    // ---------- FL급 한국어 요약·특징 보강 (30% 수치 변경 게이트와 분리) ----------
    await trackStage(
      'summary-enrichment',
      runSummaryEnrichment(
        models,
        addedModelIds,
        geminiClient,
        tier2Notes,
        nowIso,
        enrichedSummaryModelIds,
        suspiciousSummaryIssues
      )
    );

    // ---------- 신규 모델·단가 변동 브리핑 자동 발행 ----------
    newBriefings.push(
      ...generateModelBriefings(
        loaded.models,
        models,
        addedModelIds,
        [...newBriefings, ...briefings],
        nowDate,
        nowIso,
        'presets' in loaded && Array.isArray(loaded.presets) ? loaded.presets : []
      )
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
  const tierQualifierChanges = detectTierQualifierChanges(beforeModels, models);
  const overagePolicyChanges = detectOveragePolicyChanges(beforePlans, plans);
  const changedTotal = new Set([...addedModelIds, ...updatedModelIds, ...updatedPlanIds]).size;
  const totalCount = beforeModels.length + beforePlans.length;
  const gate = evaluateReviewGate({
    priceJumps,
    planPriceJumps,
    quotaChanges,
    retiredTransitions,
    priceConflicts,
    suspiciousSummaryIssues,
    tierQualifierChanges,
    overagePolicyChanges,
    changedCount: changedTotal,
    totalCount,
  });

  const hasEntityQuarantine =
    !gate.globalBlocked &&
    (gate.quarantinedModelIds.length > 0 || gate.quarantinedPlanIds.length > 0);

  const partitioned = hasEntityQuarantine
    ? partitionSyncDatasets({
        beforeModels,
        afterModels: models,
        beforePlans,
        afterPlans: plans,
        beforeBriefings: briefings,
        newBriefings,
        addedModelIds,
        updatedModelIds,
        enrichedSummaryModelIds,
        verifiedModelIds,
        updatedPlanIds,
        verifiedPlanIds,
        priceConflicts,
        initialFingerprints,
        afterFingerprints: fingerprints,
        quarantinedModelIds: gate.quarantinedModelIds,
        quarantinedPlanIds: gate.quarantinedPlanIds,
      })
    : null;

  const reviewModels = partitioned ? partitioned.cleanModels : models;
  const reviewPlans = partitioned ? partitioned.cleanPlans : plans;
  const reviewAddedModelIds = partitioned ? partitioned.cleanAddedModelIds : addedModelIds;
  const reviewUpdatedModelIds = partitioned ? partitioned.cleanUpdatedModelIds : updatedModelIds;
  const reviewEnrichedSummaryModelIds = partitioned
    ? partitioned.cleanEnrichedSummaryModelIds
    : enrichedSummaryModelIds;
  const reviewUpdatedPlanIds = partitioned ? partitioned.cleanUpdatedPlanIds : updatedPlanIds;
  const reviewPriceConflicts = partitioned ? partitioned.cleanPriceConflicts : priceConflicts;
  const cleanChangedTotal = new Set([
    ...reviewAddedModelIds,
    ...reviewUpdatedModelIds,
    ...reviewUpdatedPlanIds,
  ]).size;

  if (!offline && (cleanChangedTotal > 0 || reviewEnrichedSummaryModelIds.length > 0)) {
    const midReview = await trackStage(
      'mid-tier-review',
      runMidTierFinalReview(
        {
          beforeModels,
          afterModels: reviewModels,
          beforePlans,
          afterPlans: reviewPlans,
          addedModelIds: reviewAddedModelIds,
          updatedModelIds: reviewUpdatedModelIds,
          enrichedSummaryModelIds: reviewEnrichedSummaryModelIds,
          updatedPlanIds: reviewUpdatedPlanIds,
          priceConflicts: reviewPriceConflicts,
        },
        geminiClient,
        tier2Notes
      )
    );
    if (!midReview.approved) {
      gate.requiresReview = true;
      gate.globalBlocked = true;
      const reasonText =
        midReview.issues.length > 0 ? midReview.issues.join(' / ') : '상세 사유 미기재';
      const midReason = `미들급 최종 검수 보류: ${reasonText}`;
      gate.globalReasons.push(midReason);
      gate.reasons.push(midReason);
    }
  }

  const useQuarantineSplit = Boolean(partitioned && !gate.globalBlocked);
  const outputModels = useQuarantineSplit && partitioned ? partitioned.cleanModels : models;
  const outputPlans = useQuarantineSplit && partitioned ? partitioned.cleanPlans : plans;
  const outputNewBriefings = useQuarantineSplit && partitioned ? partitioned.cleanNewBriefings : newBriefings;
  const outputBriefings = [...outputNewBriefings, ...briefings];
  const outputFingerprints = useQuarantineSplit && partitioned ? partitioned.cleanFingerprints : fingerprints;
  const outputFingerprintChanged =
    useQuarantineSplit && partitioned ? partitioned.cleanFingerprintChanged : fingerprintChanged;

  const outputAddedModelIds = useQuarantineSplit && partitioned ? partitioned.cleanAddedModelIds : addedModelIds;
  let outputUpdatedModelIds =
    useQuarantineSplit && partitioned ? partitioned.cleanUpdatedModelIds : updatedModelIds;
  const outputEnrichedSummaryModelIds =
    useQuarantineSplit && partitioned ? partitioned.cleanEnrichedSummaryModelIds : enrichedSummaryModelIds;
  const outputVerifiedModelIds =
    useQuarantineSplit && partitioned ? partitioned.cleanVerifiedModelIds : verifiedModelIds;
  const outputUpdatedPlanIds =
    useQuarantineSplit && partitioned ? partitioned.cleanUpdatedPlanIds : updatedPlanIds;
  const outputVerifiedPlanIds =
    useQuarantineSplit && partitioned ? partitioned.cleanVerifiedPlanIds : verifiedPlanIds;

  const quarantineOverlay: QuarantineOverlay | null =
    useQuarantineSplit && partitioned
      ? {
          generatedAt: nowIso,
          globalBlocked: false,
          reviewReasons: gate.entityReasons,
          quarantinedModelIds: gate.quarantinedModelIds,
          quarantinedPlanIds: gate.quarantinedPlanIds,
          models: partitioned.quarantinedModels,
          plans: partitioned.quarantinedPlans,
          briefings: partitioned.quarantinedNewBriefings,
          fingerprints: partitioned.quarantinedFingerprints,
        }
      : null;

  if (quarantineOverlay) {
    tier2Notes.push(
      `개별 엔티티 격리 적용: models=[${quarantineOverlay.quarantinedModelIds.join(', ')}], plans=[${quarantineOverlay.quarantinedPlanIds.join(', ')}], cleanChanged=${cleanChangedTotal}`
    );
  }

  if (alignOpenRouter && !dryRun && !offline && !gate.globalBlocked) {
    try {
      const catalogs = settledCatalogsPromise ? await settledCatalogsPromise : null;
      const openRouterRes = catalogs?.[1];
      if (openRouterRes?.ok) {
        const aliases = options.aliases ?? loadAliases(rootDir);
        const summary = await trackStage(
          'openrouter-pricing',
          applyOpenRouterPricing({
            models: outputModels,
            aliases,
            catalog: openRouterRes.data as unknown as OpenRouterCatalogPayload,
            nowIso,
            fetchFn,
            endpointTimeoutMs: Math.min(timeoutMs, 10_000),
            zdrTimeoutMs: Math.min(timeoutMs, 12_000),
          })
        );
        tier2Notes.push(
          `OpenRouter 표준 라우팅 정렬: matchedHosts=${summary.matchedHosts} updatedBasePrices=${summary.updatedBasePrices} updatedBaseFromEndpoints=${summary.updatedBaseFromEndpoints} subHosts=${summary.totalSubHosts}`
        );
        const alignedModelIds = summary.matchedModelIds.filter(
          (id) => !outputUpdatedModelIds.includes(id)
        );
        if (alignedModelIds.length > 0) {
          outputUpdatedModelIds = [...outputUpdatedModelIds, ...alignedModelIds];
        }
      } else {
        const reason =
          openRouterRes && !openRouterRes.ok
            ? openRouterRes.failure.error
            : 'OpenRouter 카탈로그 없음';
        warnings.push(`OpenRouter 표준 라우팅 가격 정렬 생략: ${reason}`);
      }
    } catch (err) {
      warnings.push(
        `OpenRouter 표준 라우팅 가격 정렬 실패: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  const provenanceCounts = summarizePricingProvenance(outputModels);
  tier2Notes.push(formatProvenanceSummaryLine(provenanceCounts));

  const unscoredActiveModels: UnscoredActiveModel[] = outputModels
    .filter(
      (m) =>
        m.status === 'active' &&
        m.modality === 'text' &&
        m.benchmarks.general === null &&
        m.benchmarks.coding === null &&
        m.benchmarks.reasoning === null
    )
    .map((m) => ({
      modelId: m.id,
      apiModelId: m.apiModelId,
      name: m.name,
      provider: m.provider,
      performanceTier: m.performanceTier,
      newlyAdded: outputAddedModelIds.includes(m.id),
    }));

  const newlyAddedUnscored = unscoredActiveModels.filter((m) => m.newlyAdded);
  if (newlyAddedUnscored.length > 0) {
    const ids = newlyAddedUnscored.map((m) => m.modelId).join(', ');
    const warnMsg = `신규 자동 편입 모델 중 벤치마크 미매칭 ${newlyAddedUnscored.length}개: ${ids}`;
    warnings.push(warnMsg);
    tier2Notes.push(warnMsg);
  }

  const settledCatalogs = settledCatalogsPromise ? await settledCatalogsPromise : null;
  const catalogFetchMetrics = settledCatalogs
    ? CATALOG_SOURCE_IDS.map((source, index) =>
        toSourceFetchMetric(source, settledCatalogs[index])
      )
    : [];
  const epochFetchMetric = settledEpochPromise
    ? toSourceFetchMetric('tier1-epoch-benchmarks', await settledEpochPromise)
    : null;
  const allFetchMetrics = [
    ...catalogFetchMetrics,
    ...(epochFetchMetric ? [epochFetchMetric] : []),
  ];
  const geminiSummary = geminiClient ? geminiClient.getUsageSummary() : null;

  const report: SyncReport = {
    dryRun,
    ranAt: nowIso,
    failures,
    warnings,
    unscoredActiveModels,
    priceJumps,
    planPriceJumps,
    quotaChanges,
    retiredTransitions,
    changedCount: changedTotal,
    totalCount,
    requiresReview: gate.requiresReview,
    reviewReasons: gate.reasons,
    globalBlocked: gate.globalBlocked,
    quarantinedModelIds: gate.quarantinedModelIds,
    quarantinedPlanIds: gate.quarantinedPlanIds,
    cleanChangedCount: gate.globalBlocked ? 0 : cleanChangedTotal,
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
    ...(geminiSummary ? { geminiUsage: geminiSummary } : {}),
    metrics: {
      durationMs: Math.round((performance.now() - startedAtMs) * 100) / 100,
      stages: stageDurations,
      prefetches: {
        catalogs: catalogFetchMetrics,
        epochZip: epochFetchMetric,
      },
      totals: {
        prefetchDownloadedBytes: allFetchMetrics.reduce((sum, m) => sum + m.downloadedBytes, 0),
        notModifiedCount: allFetchMetrics.filter((m) => m.notModified).length,
        cacheHitCount: allFetchMetrics.filter((m) => m.fromCache).length,
      },
      llm: {
        enabled: geminiClient !== null,
        flCalls: geminiSummary?.flCalls ?? 0,
        midCalls: geminiSummary?.midCalls ?? 0,
        totalCalls: (geminiSummary?.flCalls ?? 0) + (geminiSummary?.midCalls ?? 0),
      },
    },
  };

  if (!offline) {
    pruneExpiredUnverifiedQuoteRetries(unverifiedRetryTracker, nowIso);
  }

  finalizeSyncOutputs(rootDir, dryRun, tier2Notes, {
    outputPlans,
    outputModels,
    outputBriefings,
    outputFingerprints,
    outputFingerprintChanged,
    unverifiedRetryTracker,
    quarantineOverlay,
    outputUpdatedPlanIds,
    outputVerifiedPlanIds,
    outputAddedModelIds,
    outputUpdatedModelIds,
    outputEnrichedSummaryModelIds,
    outputVerifiedModelIds,
    outputNewBriefings,
  });

  return {
    report,
    plans: outputPlans,
    models: outputModels,
    briefings: outputBriefings,
    quarantine: quarantineOverlay,
  };
}

