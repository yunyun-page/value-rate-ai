import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  BenchmarkMetricSchema,
  BriefingDeltaSchema,
  BriefingSchema,
  BriefingsDatasetSchema,
  CacheWriteTtlSchema,
  ChangeEventSchema,
  ChangesDataSchema,
  CorrectionEntrySchema,
  CorrectionsDatasetSchema,
  EmpiricalProfileSchema,
  IsoDateTimeSchema,
  ModelBenchmarksSchema,
  ModelHostPricingSchema,
  ModelModalitySchema,
  ModelPerformanceTierSchema,
  ModelSchema,
  ModelsDatasetSchema,
  NativePricingSchema,
  OffPeakPricingSchema,
  OffPeakScheduleWindowSchema,
  OfficialPricingSchema,
  PlanQuotaWindowSchema,
  PlanSchema,
  PlansDatasetSchema,
  PresetImpactSchema,
  PriceHistoryEntrySchema,
  PriceHistoryListSchema,
  PricingProvenanceSchema,
  ServiceTierPricingSchema,
  StructuredPriceChangeSchema,
  StructuredPriceDeltaPercentSchema,
  StructuredPriceRatesSchema,
  TaskPresetSchema,
  TaskPresetsDatasetSchema,
  type Briefing,
  type ChangeEvent,
  type ChangesData,
  type CorrectionEntry,
  type Model,
  type ModelPerformanceTier,
  type OffPeakPricing,
  type OffPeakScheduleWindow,
  type Plan,
  type PricingProvenance,
  type TaskPreset,
} from '../../../../shared/schema';
import {
  allowedModalitiesForPreset,
  batchCostPerTaskFromPreset,
  batchCostPerTaskUsd,
  calcSupplyCostPerIntelligence,
  calcValueIndex,
  costPerTaskFromPreset,
  intelligenceForPreset,
  markParetoOptimal,
  offPeakCostPerTaskUsd,
  presetTotalTokens,
  supplyCostUsdForModel,
  valueRateBreakdownForPreset,
} from '../../../../shared/pricing';
import { selectBestSupplyEndpoint } from '../../../../packages/pricing-core/src/router';
import {
  evaluateTwoTierRouting,
  solveWorkload,
  type EvaluatedModel,
} from '../../../../shared/optimizer';
import {
  getMedianLeadTimeHours,
  getModelProvenanceSummary,
  getTaskPresets,
  getVerifiedBriefings,
  getVerifiedCorrections,
  getVerifiedModels,
  getVerifiedPlans,
} from './data';
import changelogJson from '../../../../data/changelog.json';
import fxJson from '../../../../data/fx.json';

export const SITE_URL = 'https://valuerate-ai.yunyun.page';
export const API_SCHEMA_VERSION = '1.1.0';

export interface ApiEnvelope<T> {
  schemaVersion: string;
  generatedAt: string;
  latestVerifiedAt: string;
  data: T;
}

export function createApiEnvelopeSchema<T extends z.ZodTypeAny>(dataSchema: T) {
  return z.object({
    schemaVersion: z.string().min(1),
    generatedAt: IsoDateTimeSchema,
    latestVerifiedAt: IsoDateTimeSchema,
    data: dataSchema,
  });
}

export function computeLatestVerifiedAt(timestamps: string[]): string {
  const valid = timestamps.filter((t) => typeof t === 'string' && t.length > 0).sort();
  return valid.at(-1) ?? new Date().toISOString();
}

export function getOverallLatestVerifiedAt(
  models: Model[] = getVerifiedModels(),
  plans: Plan[] = getVerifiedPlans(),
  briefings: Briefing[] = getVerifiedBriefings()
): string {
  return computeLatestVerifiedAt([
    ...models.map((m) => m.pricingProvenance.verifiedAt),
    ...plans.map((p) => p.lastVerifiedAt),
    ...briefings.map((b) => b.detectedAt),
  ]);
}

export function createApiEnvelope<T>(
  data: T,
  latestVerifiedAt: string,
  generatedAt: string = new Date().toISOString()
): ApiEnvelope<T> {
  return {
    schemaVersion: API_SCHEMA_VERSION,
    generatedAt,
    latestVerifiedAt,
    data,
  };
}

export function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

export function xmlResponse(xml: string, contentType = 'application/xml; charset=utf-8'): Response {
  return new Response(xml, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Access-Control-Allow-Origin': '*',
    },
  });
}

export function textResponse(text: string): Response {
  return new Response(text, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

export interface RankingEntry {
  rank: number | null;
  supplyRank?: number | null;
  modelId: string;
  apiModelId: string;
  name: string;
  provider: string;
  modality: Model['modality'];
  performanceTier: ModelPerformanceTier;
  isReasoning: boolean;
  valueScore: number | null;
  performanceScore: number | null;
  costScore: number | null;
  costPerTask: number | null;
  costPerTaskUsd: number | null;
  batchCostPerTaskUsd: number | null;
  supplyCost100mUsd?: number | null;
  costPerIntelligenceUsd?: number | null;
  valueIndex?: number | null;
  offPeakCostPerTaskUsd?: number | null;
  offPeakPricing?: OffPeakPricing | null;
  effectiveRatePer1M: number | null;
  metric: 'coding' | 'reasoning' | 'general' | null;
  usedGeneralFallback: boolean;
  isPareto: boolean;
  pricingProvenance: PricingProvenance;
  sourceUrls: string[];
  lastVerifiedAt: string;
}

export interface PresetRankings {
  presetId: string;
  label: string;
  description: string | null;
  modality: TaskPreset['modality'];
  allowedModalities: string[];
  tokenProfile: {
    inputTokens: number;
    cachedInputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
  audioMinutes: number | null;
  imageCount: number | null;
  videoSeconds: number | null;
  paretoModelIds: string[];
  rankings: RankingEntry[];
}

export interface RankingsData {
  presets: PresetRankings[];
}

export interface RouterPolicyCandidate {
  modelId: string;
  apiModelId: string;
  name: string;
  provider: string;
  modality: Model['modality'];
  performanceTier: ModelPerformanceTier;
  isReasoning: boolean;
  costPerTask: number | null;
  costPerTaskUsd: number | null;
  batchCostPerTaskUsd: number | null;
  supplyCost100mUsd?: number | null;
  costPerIntelligenceUsd?: number | null;
  valueIndex?: number | null;
  offPeakCostPerTaskUsd?: number | null;
  offPeakPricing?: OffPeakPricing | null;
  offPeakScheduleUtc?: OffPeakScheduleWindow[] | null;
  valueScore: number | null;
  performanceScore: number | null;
  costScore: number | null;
  isPareto: boolean;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  longContextThreshold: number | null;
  batchDiscountPercent: number | null;
  pricingProvenance: PricingProvenance;
  lastVerifiedAt: string;
}

export interface BatchRouterPolicy {
  bestValue: RouterPolicyCandidate | null;
  lowestCost: RouterPolicyCandidate | null;
  highestPerformance: RouterPolicyCandidate | null;
  paretoFrontier: RouterPolicyCandidate[];
  fallbackChain: RouterPolicyCandidate[];
  byTier: Record<ModelPerformanceTier, RouterPolicyCandidate | null>;
}

export interface TwoTierPolicyEntry {
  id: string;
  label: string;
  primaryTrafficRatio: number;
  fallbackTrafficRatio: number;
  monthlyRuns: number;
  useBatchDiscount: boolean;
  primary: RouterPolicyCandidate;
  fallback: RouterPolicyCandidate;
  blendedCostPerTaskUsd: number;
  blendedMonthlyUsd: number;
  singleFallbackMonthlyUsd: number;
  savingsUsd: number;
  savingsPercent: number | null;
  blendedScore: number | null;
  providerDiverse: boolean;
  providers: string[];
}

export interface PresetRouterPolicy {
  presetId: string;
  label: string;
  allowedModalities: string[];
  bestValue: RouterPolicyCandidate | null;
  lowestCost: RouterPolicyCandidate | null;
  highestPerformance: RouterPolicyCandidate | null;
  paretoFrontier: RouterPolicyCandidate[];
  fallbackChain: RouterPolicyCandidate[];
  byTier: Record<ModelPerformanceTier, RouterPolicyCandidate | null>;
  batchPolicy: BatchRouterPolicy | null;
  offPeakPolicy: BatchRouterPolicy | null;
  twoTierPolicies: TwoTierPolicyEntry[];
  unbenchmarkedPriced: RouterPolicyCandidate[];
}

export interface RouterPolicyData {
  presets: Record<string, PresetRouterPolicy>;
}

export const RankingEntrySchema = z.object({
  rank: z.number().int().positive().nullable(),
  supplyRank: z.number().int().positive().nullable().optional(),
  modelId: z.string().min(1),
  apiModelId: z.string().min(1),
  name: z.string().min(1),
  provider: z.string().min(1),
  modality: ModelModalitySchema,
  performanceTier: ModelPerformanceTierSchema,
  isReasoning: z.boolean(),
  valueScore: z.number().min(0).max(100).nullable(),
  performanceScore: z.number().min(0).max(100).nullable(),
  costScore: z.number().min(0).max(100).nullable(),
  costPerTask: z.number().min(0).nullable(),
  costPerTaskUsd: z.number().min(0).nullable(),
  batchCostPerTaskUsd: z.number().min(0).nullable(),
  supplyCost100mUsd: z.number().min(0).nullable().optional(),
  costPerIntelligenceUsd: z.number().min(0).nullable().optional(),
  valueIndex: z.number().min(0).nullable().optional(),
  offPeakCostPerTaskUsd: z.number().min(0).nullable().optional(),
  offPeakPricing: OffPeakPricingSchema.nullable().optional(),
  effectiveRatePer1M: z.number().min(0).nullable(),
  metric: BenchmarkMetricSchema.nullable(),
  usedGeneralFallback: z.boolean(),
  isPareto: z.boolean(),
  pricingProvenance: PricingProvenanceSchema,
  sourceUrls: z.array(z.string().url()).min(1),
  lastVerifiedAt: IsoDateTimeSchema,
});

export const PresetRankingsSchema = z.object({
  presetId: z.string().min(1),
  label: z.string().min(1),
  description: z.string().nullable(),
  modality: ModelModalitySchema,
  allowedModalities: z.array(z.string().min(1)).min(1),
  tokenProfile: z.object({
    inputTokens: z.number().int().nonnegative(),
    cachedInputTokens: z.number().int().min(0),
    outputTokens: z.number().int().nonnegative(),
    totalTokens: z.number().int().nonnegative(),
  }),
  audioMinutes: z.number().positive().nullable(),
  imageCount: z.number().int().positive().nullable(),
  videoSeconds: z.number().positive().nullable(),
  paretoModelIds: z.array(z.string().min(1)),
  rankings: z.array(RankingEntrySchema),
});

export const RankingsDataSchema = z.object({
  presets: z.array(PresetRankingsSchema).min(1),
});

export const RouterPolicyCandidateSchema = z.object({
  modelId: z.string().min(1),
  apiModelId: z.string().min(1),
  name: z.string().min(1),
  provider: z.string().min(1),
  modality: ModelModalitySchema,
  performanceTier: ModelPerformanceTierSchema,
  isReasoning: z.boolean(),
  costPerTask: z.number().min(0).nullable(),
  costPerTaskUsd: z.number().min(0).nullable(),
  batchCostPerTaskUsd: z.number().min(0).nullable(),
  supplyCost100mUsd: z.number().min(0).nullable().optional(),
  costPerIntelligenceUsd: z.number().min(0).nullable().optional(),
  valueIndex: z.number().min(0).nullable().optional(),
  offPeakCostPerTaskUsd: z.number().min(0).nullable().optional(),
  offPeakPricing: OffPeakPricingSchema.nullable().optional(),
  offPeakScheduleUtc: z.array(OffPeakScheduleWindowSchema).nullable().optional(),
  valueScore: z.number().min(0).max(100).nullable(),
  performanceScore: z.number().min(0).max(100).nullable(),
  costScore: z.number().min(0).max(100).nullable(),
  isPareto: z.boolean(),
  contextWindow: z.number().int().positive().nullable(),
  maxOutputTokens: z.number().int().positive().nullable(),
  longContextThreshold: z.number().min(0).nullable(),
  batchDiscountPercent: z.number().min(0).max(100).nullable(),
  pricingProvenance: PricingProvenanceSchema,
  lastVerifiedAt: IsoDateTimeSchema,
});

export const BatchRouterPolicySchema = z.object({
  bestValue: RouterPolicyCandidateSchema.nullable(),
  lowestCost: RouterPolicyCandidateSchema.nullable(),
  highestPerformance: RouterPolicyCandidateSchema.nullable(),
  paretoFrontier: z.array(RouterPolicyCandidateSchema),
  fallbackChain: z.array(RouterPolicyCandidateSchema),
  byTier: z.object({
    frontier: RouterPolicyCandidateSchema.nullable(),
    balanced: RouterPolicyCandidateSchema.nullable(),
    economy: RouterPolicyCandidateSchema.nullable(),
  }),
});

export const TwoTierPolicyEntrySchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  primaryTrafficRatio: z.number().min(0).max(1),
  fallbackTrafficRatio: z.number().min(0).max(1),
  monthlyRuns: z.number().int().positive(),
  useBatchDiscount: z.boolean(),
  primary: RouterPolicyCandidateSchema,
  fallback: RouterPolicyCandidateSchema,
  blendedCostPerTaskUsd: z.number().min(0),
  blendedMonthlyUsd: z.number().min(0),
  singleFallbackMonthlyUsd: z.number().min(0),
  savingsUsd: z.number(),
  savingsPercent: z.number().nullable(),
  blendedScore: z.number().min(0).max(100).nullable(),
  providerDiverse: z.boolean(),
  providers: z.array(z.string().min(1)).min(1),
});

export const PresetRouterPolicySchema = z.object({
  presetId: z.string().min(1),
  label: z.string().min(1),
  allowedModalities: z.array(z.string().min(1)).min(1),
  bestValue: RouterPolicyCandidateSchema.nullable(),
  lowestCost: RouterPolicyCandidateSchema.nullable(),
  highestPerformance: RouterPolicyCandidateSchema.nullable(),
  paretoFrontier: z.array(RouterPolicyCandidateSchema),
  fallbackChain: z.array(RouterPolicyCandidateSchema),
  byTier: z.object({
    frontier: RouterPolicyCandidateSchema.nullable(),
    balanced: RouterPolicyCandidateSchema.nullable(),
    economy: RouterPolicyCandidateSchema.nullable(),
  }),
  batchPolicy: BatchRouterPolicySchema.nullable(),
  offPeakPolicy: BatchRouterPolicySchema.nullable(),
  twoTierPolicies: z.array(TwoTierPolicyEntrySchema),
  unbenchmarkedPriced: z.array(RouterPolicyCandidateSchema),
});

export const RouterPolicyDataSchema = z.object({
  presets: z.record(z.string(), PresetRouterPolicySchema),
});

export const ModelsApiResponseSchema = createApiEnvelopeSchema(ModelsDatasetSchema);
export const PlansApiResponseSchema = createApiEnvelopeSchema(PlansDatasetSchema);
export const PresetsApiResponseSchema = createApiEnvelopeSchema(TaskPresetsDatasetSchema);
export const BriefingsApiResponseSchema = createApiEnvelopeSchema(BriefingsDatasetSchema);
export const ChangesApiResponseSchema = createApiEnvelopeSchema(ChangesDataSchema);

export const HistoryDataSchema = z.object({
  models: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      provider: z.string().min(1),
      entries: PriceHistoryListSchema,
    })
  ),
  plans: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      vendor: z.string().min(1),
      entries: PriceHistoryListSchema,
    })
  ),
});
export type HistoryData = z.infer<typeof HistoryDataSchema>;
export const HistoryApiResponseSchema = createApiEnvelopeSchema(HistoryDataSchema);
export const CorrectionsApiResponseSchema = createApiEnvelopeSchema(CorrectionsDatasetSchema);

export const IndexDatasetEntrySchema = z.object({
  id: z.string().min(1),
  path: z.string().min(1),
  hash: z.string().min(8),
  bytes: z.number().int().min(0),
  recordCount: z.number().int().min(0),
  latestVerifiedAt: IsoDateTimeSchema,
});
export const IndexManifestDataSchema = z.object({
  datasets: z.array(IndexDatasetEntrySchema),
  medianLeadTimeHours: z.number().min(0).nullable(),
  provenanceSummary: z.object({
    total: z.number().int().min(0),
    firstPartyDoc: z.number().int().min(0),
    multiCatalog: z.number().int().min(0),
    singleCatalog: z.number().int().min(0),
    staticSeed: z.number().int().min(0),
  }),
});
export type IndexManifestData = z.infer<typeof IndexManifestDataSchema>;
export const IndexApiResponseSchema = createApiEnvelopeSchema(IndexManifestDataSchema);

export const RankingsApiResponseSchema = createApiEnvelopeSchema(RankingsDataSchema);
export const RouterPolicyApiResponseSchema = createApiEnvelopeSchema(RouterPolicyDataSchema);

export function buildModelsPayload(
  models: Model[] = getVerifiedModels(),
  generatedAt?: string
): ApiEnvelope<Model[]> {
  return createApiEnvelope(
    models,
    computeLatestVerifiedAt(models.map((m) => m.pricingProvenance.verifiedAt)),
    generatedAt
  );
}

export function buildPlansPayload(
  plans: Plan[] = getVerifiedPlans(),
  generatedAt?: string
): ApiEnvelope<Plan[]> {
  return createApiEnvelope(
    plans,
    computeLatestVerifiedAt(plans.map((p) => p.lastVerifiedAt)),
    generatedAt
  );
}

export function buildPresetsPayload(
  presets: TaskPreset[] = getTaskPresets(),
  models: Model[] = getVerifiedModels(),
  plans: Plan[] = getVerifiedPlans(),
  generatedAt?: string
): ApiEnvelope<TaskPreset[]> {
  return createApiEnvelope(
    presets,
    computeLatestVerifiedAt([
      ...models.map((m) => m.pricingProvenance.verifiedAt),
      ...plans.map((p) => p.lastVerifiedAt),
    ]),
    generatedAt
  );
}

export function buildBriefingsPayload(
  briefings: Briefing[] = getVerifiedBriefings(),
  generatedAt?: string
): ApiEnvelope<Briefing[]> {
  return createApiEnvelope(
    briefings,
    computeLatestVerifiedAt(briefings.map((b) => b.detectedAt)),
    generatedAt
  );
}

export function buildHistoryPayload(
  models: Model[] = getVerifiedModels(),
  plans: Plan[] = getVerifiedPlans(),
  generatedAt?: string
): ApiEnvelope<HistoryData> {
  const data: HistoryData = {
    models: models.map((m) => ({
      id: m.id,
      name: m.name,
      provider: m.provider,
      entries: m.priceHistory ?? [],
    })),
    plans: plans.map((p) => ({
      id: p.id,
      name: p.name,
      vendor: p.vendor,
      entries: p.priceHistory ?? [],
    })),
  };
  return createApiEnvelope(
    data,
    computeLatestVerifiedAt([
      ...models.map((m) => m.pricingProvenance.verifiedAt),
      ...plans.map((p) => p.lastVerifiedAt),
    ]),
    generatedAt
  );
}

export function buildCorrectionsPayload(
  corrections: CorrectionEntry[] = getVerifiedCorrections(),
  generatedAt?: string
): ApiEnvelope<CorrectionEntry[]> {
  return createApiEnvelope(
    corrections,
    computeLatestVerifiedAt(corrections.map((c) => c.resolvedAt ?? c.detectedAt)),
    generatedAt
  );
}

function sha256Prefix(value: string, length = 16): string {
  return createHash('sha256').update(value, 'utf8').digest('hex').slice(0, length);
}

function datasetManifestEntry(
  id: string,
  path: string,
  payload: unknown,
  recordCount: number,
  latestVerifiedAt: string
): IndexManifestData['datasets'][number] {
  const body = JSON.stringify(payload);
  return {
    id,
    path,
    hash: sha256Prefix(body),
    bytes: Buffer.byteLength(body, 'utf8'),
    recordCount,
    latestVerifiedAt,
  };
}

export function buildIndexPayload(
  models: Model[] = getVerifiedModels(),
  plans: Plan[] = getVerifiedPlans(),
  presets: TaskPreset[] = getTaskPresets(),
  briefings: Briefing[] = getVerifiedBriefings(),
  corrections: CorrectionEntry[] = getVerifiedCorrections(),
  generatedAt?: string
): ApiEnvelope<IndexManifestData> {
  const modelsPayload = buildModelsPayload(models);
  const plansPayload = buildPlansPayload(plans);
  const presetsPayload = buildPresetsPayload(presets, models, plans);
  const briefingsPayload = buildBriefingsPayload(briefings);
  const changesPayload = buildChangesPayload(briefings);
  const historyPayload = buildHistoryPayload(models, plans);
  const correctionsPayload = buildCorrectionsPayload(corrections);
  const provenance = getModelProvenanceSummary(models);
  const latestVerifiedAt = getOverallLatestVerifiedAt(models, plans, briefings);

  const changelogItems = Array.isArray(changelogJson) ? changelogJson : [];
  const changelogPayload = createApiEnvelope(
    changelogItems,
    computeLatestVerifiedAt(
      changelogItems
        .map((c) => (typeof (c as { detectedAt?: string }).detectedAt === 'string' ? (c as { detectedAt: string }).detectedAt : ''))
        .filter(Boolean)
    ),
    generatedAt
  );
  const fxUpdatedAt =
    typeof (fxJson as { updatedAt?: string }).updatedAt === 'string'
      ? (fxJson as { updatedAt: string }).updatedAt
      : latestVerifiedAt;
  const fxPayload = createApiEnvelope(fxJson, fxUpdatedAt, generatedAt);

  const data: IndexManifestData = {
    datasets: [
      datasetManifestEntry('models', '/api/v1/models.json', modelsPayload, models.length, modelsPayload.latestVerifiedAt),
      datasetManifestEntry('plans', '/api/v1/plans.json', plansPayload, plans.length, plansPayload.latestVerifiedAt),
      datasetManifestEntry('presets', '/api/v1/presets.json', presetsPayload, presets.length, presetsPayload.latestVerifiedAt),
      datasetManifestEntry('briefings', '/api/v1/briefings.json', briefingsPayload, briefings.length, briefingsPayload.latestVerifiedAt),
      datasetManifestEntry('changes', '/api/v1/changes.json', changesPayload, changesPayload.data.changes.length, changesPayload.latestVerifiedAt),
      datasetManifestEntry('history', '/api/v1/history.json', historyPayload, historyPayload.data.models.length + historyPayload.data.plans.length, historyPayload.latestVerifiedAt),
      datasetManifestEntry('corrections', '/api/v1/corrections.json', correctionsPayload, corrections.length, correctionsPayload.latestVerifiedAt),
      datasetManifestEntry('changelog', '/api/v1/changelog.json', changelogPayload, changelogItems.length, changelogPayload.latestVerifiedAt),
      datasetManifestEntry('fx', '/api/v1/fx.json', fxPayload, Object.keys((fxJson as { rates?: Record<string, number> }).rates ?? {}).length, fxUpdatedAt),
    ],
    medianLeadTimeHours: getMedianLeadTimeHours(models),
    provenanceSummary: {
      total: provenance.total,
      firstPartyDoc: provenance['first-party-doc'],
      multiCatalog: provenance['multi-catalog'],
      singleCatalog: provenance['single-catalog'],
      staticSeed: provenance['static-seed'],
    },
  };

  return createApiEnvelope(data, latestVerifiedAt, generatedAt);
}

export function buildChangesPayload(
  briefings: Briefing[] = getVerifiedBriefings(),
  generatedAt?: string
): ApiEnvelope<ChangesData> {
  const changes: ChangeEvent[] = [...briefings]
    .sort((a, b) => b.detectedAt.localeCompare(a.detectedAt))
    .filter(
      (b) =>
        b.type === 'price-drop' ||
        b.type === 'price-increase' ||
        (b.metricsDelta?.priceChanges && b.metricsDelta.priceChanges.length > 0) ||
        (b.metricsDelta?.presetImpacts && b.metricsDelta.presetImpacts.length > 0)
    )
    .map((b) => ({
      id: b.id,
      date: b.date,
      detectedAt: b.detectedAt,
      type: b.type,
      severity: b.severity,
      title: b.title,
      summary: b.summary,
      relatedModelIds: b.relatedModelIds,
      relatedPlanIds: b.relatedPlanIds,
      verifiedBy: b.verifiedBy,
      sourceUrls: b.sourceUrls,
      priceChanges: b.metricsDelta?.priceChanges ?? [],
      presetImpacts: b.metricsDelta?.presetImpacts ?? [],
    }));

  return createApiEnvelope(
    { changes },
    computeLatestVerifiedAt(
      changes.length > 0
        ? changes.map((c) => c.detectedAt)
        : briefings.map((b) => b.detectedAt)
    ),
    generatedAt
  );
}

function sortRankingEntries(a: RankingEntry, b: RankingEntry): number {
  if (a.valueScore !== null && b.valueScore !== null && a.valueScore !== b.valueScore) {
    return b.valueScore - a.valueScore;
  }
  if ((a.valueScore === null) !== (b.valueScore === null)) {
    return a.valueScore === null ? 1 : -1;
  }
  if (a.costPerTask !== null && b.costPerTask !== null && a.costPerTask !== b.costPerTask) {
    return a.costPerTask - b.costPerTask;
  }
  if ((a.costPerTask === null) !== (b.costPerTask === null)) {
    return a.costPerTask === null ? 1 : -1;
  }
  if (
    a.performanceScore !== null &&
    b.performanceScore !== null &&
    a.performanceScore !== b.performanceScore
  ) {
    return b.performanceScore - a.performanceScore;
  }
  return a.name.localeCompare(b.name);
}

export function computePresetRankings(
  models: Model[],
  preset: TaskPreset
): PresetRankings {
  const allowedModalities = allowedModalitiesForPreset(preset);
  const eligible = models.filter(
    (m) => m.status === 'active' && allowedModalities.includes(m.modality)
  );
  const paretoMap = markParetoOptimal(
    eligible,
    preset,
    (m) => costPerTaskFromPreset(m, preset),
    (m) => intelligenceForPreset(m, preset.id)
  );

  const taskInput =
    preset.modality === 'text'
      ? {
          inputTokens: preset.inputTokens,
          cachedInputTokens: preset.cachedInputTokens,
          outputTokens: preset.outputTokens,
        }
      : null;

  const unsorted: RankingEntry[] = eligible.map((model) => {
    const breakdown = valueRateBreakdownForPreset(model, preset);
    const batchCost = batchCostPerTaskFromPreset(model, preset);
    const offPeakCost = taskInput ? offPeakCostPerTaskUsd(model, taskInput) : null;
    const supplyCost100mUsd =
      preset.modality === 'text' ? supplyCostUsdForModel(model).supplyCostUsd : null;
    const costPerIntelligenceUsd =
      preset.modality === 'text'
        ? calcSupplyCostPerIntelligence(supplyCost100mUsd, model.benchmarks.general)
        : null;
    const valueIndex =
      preset.modality === 'text'
        ? calcValueIndex(model.benchmarks.general, supplyCost100mUsd)
        : null;
    return {
      rank: null,
      modelId: model.id,
      apiModelId: model.apiModelId,
      name: model.name,
      provider: model.provider,
      modality: model.modality,
      performanceTier: model.performanceTier,
      isReasoning: model.isReasoning,
      valueScore: breakdown.valueScore,
      performanceScore: breakdown.performanceScore,
      costScore: breakdown.costScore,
      costPerTask: breakdown.costPerTask,
      costPerTaskUsd: breakdown.costPerTask,
      batchCostPerTaskUsd: batchCost,
      ...(preset.modality === 'text' ? { supplyCost100mUsd, costPerIntelligenceUsd, valueIndex } : {}),
      ...(offPeakCost !== null ? { offPeakCostPerTaskUsd: offPeakCost } : {}),
      ...(model.officialPricing.offPeakPricing
        ? { offPeakPricing: model.officialPricing.offPeakPricing }
        : {}),
      effectiveRatePer1M: breakdown.effectiveRatePer1M,
      metric: breakdown.metric,
      usedGeneralFallback: breakdown.usedGeneralFallback,
      isPareto: paretoMap.get(model.id) ?? false,
      pricingProvenance: model.pricingProvenance,
      sourceUrls: model.sourceUrls,
      lastVerifiedAt: model.lastVerifiedAt,
    };
  });

  const sorted = [...unsorted].sort(sortRankingEntries);
  let nextRank = 1;
  const rankings = sorted.map((entry) => {
    if (entry.valueScore !== null) {
      return { ...entry, rank: nextRank++ };
    }
    return entry;
  });

  if (preset.modality === 'text') {
    const supplyOrder = rankings
      .filter((r) => r.valueIndex != null)
      .sort((a, b) => (b.valueIndex as number) - (a.valueIndex as number));
    const supplyRankMap = new Map<string, number>();
    supplyOrder.forEach((r, idx) => supplyRankMap.set(r.modelId, idx + 1));
    for (const r of rankings) {
      r.supplyRank = supplyRankMap.get(r.modelId) ?? null;
    }
  }

  const paretoModelIds = rankings.filter((r) => r.isPareto).map((r) => r.modelId);

  return {
    presetId: preset.id,
    label: preset.label,
    description: preset.description,
    modality: preset.modality,
    allowedModalities,
    tokenProfile: {
      inputTokens: preset.inputTokens,
      cachedInputTokens: preset.cachedInputTokens,
      outputTokens: preset.outputTokens,
      totalTokens: presetTotalTokens(preset),
    },
    audioMinutes: preset.audioMinutes ?? null,
    imageCount: preset.imageCount ?? null,
    videoSeconds: preset.videoSeconds ?? null,
    paretoModelIds,
    rankings,
  };
}

export function buildRankingsPayload(
  models: Model[] = getVerifiedModels(),
  presets: TaskPreset[] = getTaskPresets(),
  generatedAt?: string
): ApiEnvelope<RankingsData> {
  const presetRankings = presets.map((preset) => computePresetRankings(models, preset));
  return createApiEnvelope(
    { presets: presetRankings },
    computeLatestVerifiedAt(models.map((m) => m.pricingProvenance.verifiedAt)),
    generatedAt
  );
}

function toRouterCandidate(entry: RankingEntry, model: Model): RouterPolicyCandidate {
  const offPeakPricing = model.officialPricing.offPeakPricing ?? null;
  return {
    modelId: entry.modelId,
    apiModelId: entry.apiModelId,
    name: entry.name,
    provider: entry.provider,
    modality: entry.modality,
    performanceTier: entry.performanceTier,
    isReasoning: entry.isReasoning,
    costPerTask: entry.costPerTask,
    costPerTaskUsd: entry.costPerTaskUsd,
    batchCostPerTaskUsd: entry.batchCostPerTaskUsd,
    ...(entry.offPeakCostPerTaskUsd != null
      ? { offPeakCostPerTaskUsd: entry.offPeakCostPerTaskUsd }
      : {}),
    ...(offPeakPricing ? { offPeakPricing } : {}),
    valueScore: entry.valueScore,
    performanceScore: entry.performanceScore,
    costScore: entry.costScore,
    isPareto: entry.isPareto,
    contextWindow: model.contextWindow,
    maxOutputTokens: model.maxOutputTokens,
    longContextThreshold: model.officialPricing.longContextThreshold,
    batchDiscountPercent: model.officialPricing.batchDiscountPercent,
    pricingProvenance: model.pricingProvenance,
    lastVerifiedAt: model.lastVerifiedAt,
  };
}

function evaluatedToRouterCandidate(
  ev: EvaluatedModel,
  model: Model,
  batchCost: number | null,
  offPeakCost: number | null
): RouterPolicyCandidate {
  const offPeakPricing = model.officialPricing.offPeakPricing ?? null;
  return {
    modelId: model.id,
    apiModelId: model.apiModelId,
    name: model.name,
    provider: model.provider,
    modality: model.modality,
    performanceTier: model.performanceTier,
    isReasoning: model.isReasoning,
    costPerTask: ev.baseCostPerTaskUsd,
    costPerTaskUsd: ev.baseCostPerTaskUsd,
    batchCostPerTaskUsd: batchCost,
    ...(offPeakCost !== null ? { offPeakCostPerTaskUsd: offPeakCost } : {}),
    ...(offPeakPricing ? { offPeakPricing } : {}),
    valueScore: ev.compositeScore,
    performanceScore: ev.benchmarkScore,
    costScore: ev.costEfficiencyScore,
    isPareto: ev.isPareto,
    contextWindow: model.contextWindow,
    maxOutputTokens: model.maxOutputTokens,
    longContextThreshold: model.officialPricing.longContextThreshold,
    batchDiscountPercent: model.officialPricing.batchDiscountPercent,
    pricingProvenance: model.pricingProvenance,
    lastVerifiedAt: model.lastVerifiedAt,
  };
}

/**
 * Deterministic provider-diverse ordering: preserves priority rank while avoiding
 * consecutive duplicate providers whenever another provider remains available.
 */
function orderWithProviderDiversity(
  candidates: RouterPolicyCandidate[]
): RouterPolicyCandidate[] {
  const deduped: RouterPolicyCandidate[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    if (seen.has(c.modelId)) continue;
    seen.add(c.modelId);
    deduped.push(c);
  }

  const remaining = [...deduped];
  const ordered: RouterPolicyCandidate[] = [];
  while (remaining.length > 0) {
    const lastProvider = ordered.at(-1)?.provider ?? null;
    const nextIdx =
      lastProvider === null
        ? 0
        : remaining.findIndex((c) => c.provider !== lastProvider);
    const pickIdx = nextIdx >= 0 ? nextIdx : 0;
    const [picked] = remaining.splice(pickIdx, 1);
    ordered.push(picked);
  }
  return ordered;
}

const MAX_FALLBACK_CHAIN_LENGTH = 10;

function buildTextPresetPolicySection(
  models: Model[],
  presets: TaskPreset[],
  preset: TaskPreset,
  useBatchDiscount: boolean,
  useOffPeakPricing = false
): {
  bestValue: RouterPolicyCandidate | null;
  lowestCost: RouterPolicyCandidate | null;
  highestPerformance: RouterPolicyCandidate | null;
  paretoFrontier: RouterPolicyCandidate[];
  fallbackChain: RouterPolicyCandidate[];
  byTier: Record<ModelPerformanceTier, RouterPolicyCandidate | null>;
  feasibleById: Map<string, RouterPolicyCandidate>;
} {
  const baseQuery = {
    presetId: preset.id,
    inputTokens: preset.inputTokens,
    cachedInputTokens: preset.cachedInputTokens,
    outputTokens: preset.outputTokens,
    monthlyRuns: preset.runsPerMonthHeavy,
    useBatchDiscount,
    useOffPeakPricing,
    minScore: null,
    maxMonthlyBudgetUsd: null,
    directBenchmarkOnly: false,
  };

  const compositeResult = solveWorkload(models, [], presets, {
    ...baseQuery,
    objective: 'composite',
  });
  const minCostResult = solveWorkload(models, [], presets, {
    ...baseQuery,
    objective: 'min-cost',
  });
  const maxQualityResult = solveWorkload(models, [], presets, {
    ...baseQuery,
    objective: 'max-quality',
  });

  const taskInput = {
    inputTokens: preset.inputTokens,
    cachedInputTokens: preset.cachedInputTokens,
    outputTokens: preset.outputTokens,
  };

  const modelsById = new Map(models.map((m) => [m.id, m]));

  const toCandidate = (ev: EvaluatedModel): RouterPolicyCandidate => {
    const fullModel = modelsById.get(ev.model.id);
    if (!fullModel) {
      throw new Error(`Model not found for evaluated candidate: ${ev.model.id}`);
    }
    const batchCost = useBatchDiscount
      ? ev.costPerTaskUsd
      : batchCostPerTaskUsd(fullModel, taskInput);
    const offPeakCost =
      useOffPeakPricing && ev.appliedOffPeak
        ? ev.costPerTaskUsd
        : offPeakCostPerTaskUsd(fullModel, taskInput);
    return evaluatedToRouterCandidate(ev, fullModel, batchCost, offPeakCost);
  };

  const compositeCandidates = compositeResult.feasible.map(toCandidate);
  const feasibleById = new Map<string, RouterPolicyCandidate>(
    compositeCandidates.map((c) => [c.modelId, c])
  );

  const paretoFrontier = compositeCandidates.filter((c) => c.isPareto);
  const fallbackChainLimit = Math.max(MAX_FALLBACK_CHAIN_LENGTH, paretoFrontier.length);
  const fallbackChain = orderWithProviderDiversity([
    ...paretoFrontier,
    ...compositeCandidates,
  ]).slice(0, fallbackChainLimit);

  const pickByTier = (tier: ModelPerformanceTier): RouterPolicyCandidate | null =>
    compositeCandidates.find((c) => c.performanceTier === tier) ?? null;

  return {
    bestValue: compositeResult.recommended ? toCandidate(compositeResult.recommended) : null,
    lowestCost: minCostResult.recommended ? toCandidate(minCostResult.recommended) : null,
    highestPerformance: maxQualityResult.recommended
      ? toCandidate(maxQualityResult.recommended)
      : null,
    paretoFrontier,
    fallbackChain,
    byTier: {
      frontier: pickByTier('frontier'),
      balanced: pickByTier('balanced'),
      economy: pickByTier('economy'),
    },
    feasibleById,
  };
}

function buildCanonicalTwoTierPolicies(
  models: Model[],
  presets: TaskPreset[],
  preset: TaskPreset,
  section: ReturnType<typeof buildTextPresetPolicySection>
): TwoTierPolicyEntry[] {
  const frontierTarget = section.byTier.frontier ?? section.highestPerformance;
  if (!frontierTarget) return [];

  const specs: Array<{
    id: string;
    label: string;
    primary: RouterPolicyCandidate | null;
    fallback: RouterPolicyCandidate | null;
    primaryTrafficRatio: number;
  }> = [
    {
      id: 'economy-to-frontier-80-20',
      label: '80/20 Economy → Frontier',
      primary: section.byTier.economy ?? section.lowestCost,
      fallback: frontierTarget,
      primaryTrafficRatio: 0.8,
    },
    {
      id: 'balanced-to-frontier-80-20',
      label: '80/20 Balanced → Frontier',
      primary: section.byTier.balanced,
      fallback: frontierTarget,
      primaryTrafficRatio: 0.8,
    },
  ];

  const entries: TwoTierPolicyEntry[] = [];
  const seenPairs = new Set<string>();

  for (const spec of specs) {
    if (!spec.primary || !spec.fallback) continue;
    if (spec.primary.modelId === spec.fallback.modelId) continue;

    const pairKey = `${spec.primary.modelId}->${spec.fallback.modelId}@${spec.primaryTrafficRatio}`;
    if (seenPairs.has(pairKey)) continue;

    const twoTier = evaluateTwoTierRouting(models, [], presets, {
      workload: {
        presetId: preset.id,
        inputTokens: preset.inputTokens,
        cachedInputTokens: preset.cachedInputTokens,
        outputTokens: preset.outputTokens,
        monthlyRuns: preset.runsPerMonthHeavy,
        useBatchDiscount: false,
      },
      primaryModelId: spec.primary.modelId,
      fallbackModelId: spec.fallback.modelId,
      primaryTrafficRatio: spec.primaryTrafficRatio,
    });

    if (
      !twoTier ||
      twoTier.blendedCostPerTaskUsd === null ||
      twoTier.blendedMonthlyUsd === null ||
      twoTier.fallbackMonthlyUsd === null ||
      twoTier.savingsUsd === null
    ) {
      continue;
    }

    seenPairs.add(pairKey);
    const providers = Array.from(new Set([spec.primary.provider, spec.fallback.provider]));
    entries.push({
      id: spec.id,
      label: spec.label,
      primaryTrafficRatio: twoTier.primaryTrafficRatio,
      fallbackTrafficRatio: twoTier.fallbackTrafficRatio,
      monthlyRuns: preset.runsPerMonthHeavy,
      useBatchDiscount: false,
      primary: spec.primary,
      fallback: spec.fallback,
      blendedCostPerTaskUsd: twoTier.blendedCostPerTaskUsd,
      blendedMonthlyUsd: twoTier.blendedMonthlyUsd,
      singleFallbackMonthlyUsd: twoTier.fallbackMonthlyUsd,
      savingsUsd: twoTier.savingsUsd,
      savingsPercent: twoTier.savingsPercent,
      blendedScore: twoTier.blendedScore,
      providerDiverse: spec.primary.provider !== spec.fallback.provider,
      providers,
    });
  }

  return entries;
}

export function buildRouterPolicyPayload(
  models: Model[] = getVerifiedModels(),
  presets: TaskPreset[] = getTaskPresets(),
  generatedAt?: string
): ApiEnvelope<RouterPolicyData> {
  const policyByPreset: Record<string, PresetRouterPolicy> = {};
  const modelById = new Map<string, Model>(models.map((m) => [m.id, m]));
  const batchEligibleModels = models.filter(
    (m) =>
      m.officialPricing.batchDiscountPercent !== null &&
      m.officialPricing.batchDiscountPercent > 0
  );
  const offPeakEligibleModels = models.filter((m) => m.officialPricing.offPeakPricing != null);

  for (const preset of presets) {
    const allowedModalities = allowedModalitiesForPreset(preset);

    if (preset.modality === 'text') {
      const standard = buildTextPresetPolicySection(models, presets, preset, false, false);
      const batch =
        batchEligibleModels.length > 0
          ? buildTextPresetPolicySection(batchEligibleModels, presets, preset, true, false)
          : null;
      const offPeak =
        offPeakEligibleModels.length > 0
          ? buildTextPresetPolicySection(offPeakEligibleModels, presets, preset, false, true)
          : null;
      const hasBatchCandidates = batch !== null && batch.fallbackChain.length > 0;
      const hasOffPeakCandidates = offPeak !== null && offPeak.fallbackChain.length > 0;

      const { rankings } = computePresetRankings(models, preset);
      const unbenchmarkedPriced = rankings
        .filter((r) => r.costPerTaskUsd !== null && r.performanceScore === null)
        .sort(
          (a, b) =>
            (a.costPerTaskUsd as number) - (b.costPerTaskUsd as number) ||
            a.name.localeCompare(b.name)
        )
        .map((r) => toRouterCandidate(r, modelById.get(r.modelId)!));

      const twoTierPolicies = buildCanonicalTwoTierPolicies(models, presets, preset, standard);

      policyByPreset[preset.id] = {
        presetId: preset.id,
        label: preset.label,
        allowedModalities,
        bestValue: standard.bestValue,
        lowestCost: standard.lowestCost,
        highestPerformance: standard.highestPerformance,
        paretoFrontier: standard.paretoFrontier,
        fallbackChain: standard.fallbackChain,
        byTier: standard.byTier,
        batchPolicy:
          hasBatchCandidates && batch
            ? {
                bestValue: batch.bestValue,
                lowestCost: batch.lowestCost,
                highestPerformance: batch.highestPerformance,
                paretoFrontier: batch.paretoFrontier,
                fallbackChain: batch.fallbackChain,
                byTier: batch.byTier,
              }
            : null,
        offPeakPolicy: hasOffPeakCandidates && offPeak
          ? {
              bestValue: offPeak.bestValue,
              lowestCost: offPeak.lowestCost,
              highestPerformance: offPeak.highestPerformance,
              paretoFrontier: offPeak.paretoFrontier,
              fallbackChain: offPeak.fallbackChain,
              byTier: offPeak.byTier,
            }
          : null,
        twoTierPolicies,
        unbenchmarkedPriced,
      };
      continue;
    }

    // Non-text presets (audio, image, video): use native unit pricing from computePresetRankings.
    // Emit batchPolicy whenever at least one eligible model discloses a batch discount.
    const { rankings } = computePresetRankings(models, preset);
    const toCandidate = (entry: RankingEntry) =>
      toRouterCandidate(entry, modelById.get(entry.modelId)!);

    const scored = rankings.filter((r) => r.valueScore !== null);
    const priced = [...rankings]
      .filter((r) => r.costPerTaskUsd !== null)
      .sort(
        (a, b) =>
          (a.costPerTaskUsd as number) - (b.costPerTaskUsd as number) ||
          (b.performanceScore ?? -1) - (a.performanceScore ?? -1) ||
          a.name.localeCompare(b.name)
      );
    const benchmarked = [...rankings]
      .filter((r) => r.performanceScore !== null)
      .sort(
        (a, b) =>
          (b.performanceScore as number) - (a.performanceScore as number) ||
          (a.costPerTaskUsd ?? Number.POSITIVE_INFINITY) -
            (b.costPerTaskUsd ?? Number.POSITIVE_INFINITY) ||
          a.name.localeCompare(b.name)
      );

    const paretoFrontier = rankings.filter((r) => r.isPareto).map(toCandidate);
    const fallbackChainLimit = Math.max(MAX_FALLBACK_CHAIN_LENGTH, paretoFrontier.length);
    const fallbackChain = orderWithProviderDiversity([
      ...paretoFrontier,
      ...scored.map(toCandidate),
      ...priced.map(toCandidate),
    ]).slice(0, fallbackChainLimit);

    const pickByTier = (tier: ModelPerformanceTier): RouterPolicyCandidate | null => {
      const match =
        scored.find((r) => r.performanceTier === tier) ??
        priced.find((r) => r.performanceTier === tier) ??
        null;
      return match ? toCandidate(match) : null;
    };

    const hasNonTextBatchDiscount = rankings.some((r) => r.batchCostPerTaskUsd !== null);
    let batchPolicy: BatchRouterPolicy | null = null;
    if (hasNonTextBatchDiscount) {
      const effectiveBatchCost = (entry: RankingEntry): number | null =>
        entry.batchCostPerTaskUsd ?? entry.costPerTaskUsd;
      const eligibleModels = models.filter(
        (m) => m.status === 'active' && allowedModalities.includes(m.modality)
      );
      const batchParetoMap = markParetoOptimal(
        eligibleModels,
        preset,
        (m) => batchCostPerTaskFromPreset(m, preset) ?? costPerTaskFromPreset(m, preset),
        (m) => intelligenceForPreset(m, preset.id)
      );
      const batchPriced = [...rankings]
        .filter((r) => effectiveBatchCost(r) !== null)
        .sort(
          (a, b) =>
            (effectiveBatchCost(a) as number) - (effectiveBatchCost(b) as number) ||
            (b.performanceScore ?? -1) - (a.performanceScore ?? -1) ||
            a.name.localeCompare(b.name)
        );
      const batchBenchmarked = [...rankings]
        .filter((r) => r.performanceScore !== null)
        .sort(
          (a, b) =>
            (b.performanceScore as number) - (a.performanceScore as number) ||
            (effectiveBatchCost(a) ?? Number.POSITIVE_INFINITY) -
              (effectiveBatchCost(b) ?? Number.POSITIVE_INFINITY) ||
            a.name.localeCompare(b.name)
        );
      const toBatchCandidate = (entry: RankingEntry): RouterPolicyCandidate => ({
        ...toCandidate(entry),
        isPareto: batchParetoMap.get(entry.modelId) ?? false,
      });
      const batchParetoFrontier = batchPriced
        .filter((r) => batchParetoMap.get(r.modelId))
        .map(toBatchCandidate);
      const batchFallbackChain = orderWithProviderDiversity([
        ...batchParetoFrontier,
        ...scored.map(toBatchCandidate),
        ...batchPriced.map(toBatchCandidate),
      ]);
      const pickBatchByTier = (tier: ModelPerformanceTier): RouterPolicyCandidate | null => {
        const match =
          scored.find((r) => r.performanceTier === tier) ??
          batchPriced.find((r) => r.performanceTier === tier) ??
          null;
        return match ? toBatchCandidate(match) : null;
      };
      batchPolicy = {
        bestValue: scored[0] ? toBatchCandidate(scored[0]) : null,
        lowestCost: batchPriced[0] ? toBatchCandidate(batchPriced[0]) : null,
        highestPerformance: batchBenchmarked[0] ? toBatchCandidate(batchBenchmarked[0]) : null,
        paretoFrontier: batchParetoFrontier,
        fallbackChain: batchFallbackChain,
        byTier: {
          frontier: pickBatchByTier('frontier'),
          balanced: pickBatchByTier('balanced'),
          economy: pickBatchByTier('economy'),
        },
      };
    }

    policyByPreset[preset.id] = {
      presetId: preset.id,
      label: preset.label,
      allowedModalities,
      bestValue: scored[0] ? toCandidate(scored[0]) : null,
      lowestCost: priced[0] ? toCandidate(priced[0]) : null,
      highestPerformance: benchmarked[0] ? toCandidate(benchmarked[0]) : null,
      paretoFrontier,
      fallbackChain,
      byTier: {
        frontier: pickByTier('frontier'),
        balanced: pickByTier('balanced'),
        economy: pickByTier('economy'),
      },
      batchPolicy,
      offPeakPolicy: null,
      twoTierPolicies: [],
      unbenchmarkedPriced: [],
    };
  }

  return createApiEnvelope(
    { presets: policyByPreset },
    computeLatestVerifiedAt(models.map((m) => m.pricingProvenance.verifiedAt)),
    generatedAt
  );
}

type JsonSchemaObject = Record<string, unknown>;

const OPENAPI_COMPONENT_DESCRIPTIONS: Record<string, string> = {
  OfficialPricing:
    'Official 1st-party API pricing per 1M tokens in USD (and optional native unit pricing). Any undisclosed rate is strictly null.',
  NativePricing:
    'Native per-unit pricing for non-text modalities (audio minutes, images, video seconds) or token rates.',
  OffPeakScheduleWindow:
    'Structured UTC off-peak schedule rule (daysOfWeek 0-6, startMinuteUtc 0-1439, endMinuteUtc 1-1440; supports midnight wrap-around when startMinuteUtc > endMinuteUtc).',
  OffPeakPricing:
    'Optional off-peak discounted API pricing per 1M tokens in USD alongside the active UTC schedule window and structured scheduleUtc rules.',
  PricingProvenance:
    'Pricing verification tier, catalog/document sources, pricing source URL, and verification timestamp.',
  ModelBenchmarks: 'Normalized 0-100 benchmark scores. Unmeasured scores are strictly null.',
  BatchRouterPolicy:
    'Batch-discounted routing picks computed via shared/optimizer.ts with useBatchDiscount=true.',
  TwoTierPolicyEntry:
    'Precomputed two-tier primary-to-fallback routing split from evaluateTwoTierRouting.',
  ModelsEnvelope: 'Verified models response envelope.',
  PlansEnvelope: 'Verified plans response envelope.',
  PresetsEnvelope: 'Task presets response envelope.',
  BriefingsEnvelope: 'Verified briefings response envelope.',
  StructuredPriceRates: 'Numeric before/after per-1M token pricing rates in USD (null if undisclosed).',
  StructuredPriceDeltaPercent: 'Signed percentage deltas between before and after rates (null if baseline is 0 or undisclosed).',
  StructuredPriceChange: 'Structured numeric model price change record with currency, unit, before/after rates, and signed percent deltas.',
  PresetImpact: 'Computed task preset cost delta percent and previous/new Pareto leader shift caused by a pricing event.',
  ChangeEvent: 'Structured machine-readable pricing drift event with numeric priceChanges and presetImpacts.',
  ChangesData: 'List of structured pricing drift change events sorted newest-first.',
  ChangesEnvelope: 'Structured pricing drift changes response envelope.',
  RankingsEnvelope: 'Precomputed rankings response envelope.',
  RouterPolicyEnvelope: 'Precomputed router policy response envelope.',
};

function normalizeOpenApiSchemaNode(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(normalizeOpenApiSchemaNode);
  }
  if (!node || typeof node !== 'object') {
    return node;
  }

  const record = node as JsonSchemaObject;
  const out: JsonSchemaObject = {};

  for (const [key, value] of Object.entries(record)) {
    if (key === '$schema' || key === '$id') {
      continue;
    }
    out[key] = normalizeOpenApiSchemaNode(value);
  }

  // Collapse simple nullable primitive unions emitted by Zod v4 (`anyOf: [{ type: 'number', ... }, { type: 'null' }]`)
  // into OpenAPI 3.1.0 type arrays (`type: ['number', 'null']`) when no enum/const/$ref/composition keywords conflict.
  if (Array.isArray(out.anyOf) && out.anyOf.length === 2) {
    const branches = out.anyOf as JsonSchemaObject[];
    const nullIndex = branches.findIndex(
      (b) => b && typeof b === 'object' && b.type === 'null' && Object.keys(b).length === 1
    );
    if (nullIndex !== -1) {
      const other = branches[nullIndex === 0 ? 1 : 0];
      if (
        other &&
        typeof other === 'object' &&
        typeof other.type === 'string' &&
        other.type !== 'null' &&
        !('enum' in other) &&
        !('const' in other) &&
        !('$ref' in other) &&
        !('anyOf' in other) &&
        !('oneOf' in other) &&
        !('allOf' in other)
      ) {
        const { anyOf: _removed, ...outerRest } = out;
        return {
          ...outerRest,
          ...other,
          type: [other.type, 'null'],
        };
      }
    }
  }

  return out;
}

function generateOpenApiComponentSchemas(): Record<string, JsonSchemaObject> {
  const registry = z.registry<{ id: string }>();

  registry.add(NativePricingSchema, { id: 'NativePricing' });
  registry.add(OffPeakScheduleWindowSchema, { id: 'OffPeakScheduleWindow' });
  registry.add(OffPeakPricingSchema, { id: 'OffPeakPricing' });
  registry.add(ServiceTierPricingSchema, { id: 'ServiceTierPricing' });
  registry.add(CacheWriteTtlSchema, { id: 'CacheWriteTtl' });
  registry.add(OfficialPricingSchema, { id: 'OfficialPricing' });
  registry.add(ModelHostPricingSchema, { id: 'ModelHostPricing' });
  registry.add(EmpiricalProfileSchema, { id: 'EmpiricalProfile' });
  registry.add(PriceHistoryEntrySchema, { id: 'PriceHistoryEntry' });
  registry.add(PlanQuotaWindowSchema, { id: 'PlanQuotaWindow' });
  registry.add(CorrectionEntrySchema, { id: 'CorrectionEntry' });
  registry.add(PricingProvenanceSchema, { id: 'PricingProvenance' });
  registry.add(ModelBenchmarksSchema, { id: 'ModelBenchmarks' });
  registry.add(ModelSchema, { id: 'Model' });
  registry.add(PlanSchema, { id: 'Plan' });
  registry.add(TaskPresetSchema, { id: 'TaskPreset' });
  registry.add(StructuredPriceRatesSchema, { id: 'StructuredPriceRates' });
  registry.add(StructuredPriceDeltaPercentSchema, { id: 'StructuredPriceDeltaPercent' });
  registry.add(StructuredPriceChangeSchema, { id: 'StructuredPriceChange' });
  registry.add(PresetImpactSchema, { id: 'PresetImpact' });
  registry.add(BriefingDeltaSchema, { id: 'BriefingDelta' });
  registry.add(BriefingSchema, { id: 'Briefing' });
  registry.add(ChangeEventSchema, { id: 'ChangeEvent' });
  registry.add(ChangesDataSchema, { id: 'ChangesData' });
  registry.add(RankingEntrySchema, { id: 'RankingEntry' });
  registry.add(PresetRankingsSchema, { id: 'PresetRankings' });
  registry.add(RankingsDataSchema, { id: 'RankingsData' });
  registry.add(RouterPolicyCandidateSchema, { id: 'RouterPolicyCandidate' });
  registry.add(BatchRouterPolicySchema, { id: 'BatchRouterPolicy' });
  registry.add(TwoTierPolicyEntrySchema, { id: 'TwoTierPolicyEntry' });
  registry.add(PresetRouterPolicySchema, { id: 'PresetRouterPolicy' });
  registry.add(RouterPolicyDataSchema, { id: 'RouterPolicyData' });
  registry.add(ModelsDatasetSchema, { id: 'ModelsList' });
  registry.add(PlansDatasetSchema, { id: 'PlansList' });
  registry.add(TaskPresetsDatasetSchema, { id: 'PresetsList' });
  registry.add(BriefingsDatasetSchema, { id: 'BriefingsList' });
  registry.add(ModelsApiResponseSchema, { id: 'ModelsEnvelope' });
  registry.add(PlansApiResponseSchema, { id: 'PlansEnvelope' });
  registry.add(PresetsApiResponseSchema, { id: 'PresetsEnvelope' });
  registry.add(BriefingsApiResponseSchema, { id: 'BriefingsEnvelope' });
  registry.add(ChangesApiResponseSchema, { id: 'ChangesEnvelope' });
  registry.add(HistoryApiResponseSchema, { id: 'HistoryEnvelope' });
  registry.add(CorrectionsApiResponseSchema, { id: 'CorrectionsEnvelope' });
  registry.add(IndexApiResponseSchema, { id: 'IndexEnvelope' });
  registry.add(RankingsApiResponseSchema, { id: 'RankingsEnvelope' });
  registry.add(RouterPolicyApiResponseSchema, { id: 'RouterPolicyEnvelope' });

  const generated = z.toJSONSchema(registry, {
    target: 'draft-2020-12',
    io: 'output',
    uri: (id) => `#/components/schemas/${id}`,
  });

  const schemas: Record<string, JsonSchemaObject> = {};
  for (const [name, rawSchema] of Object.entries(generated.schemas)) {
    const normalized = normalizeOpenApiSchemaNode(rawSchema) as JsonSchemaObject;
    const description = OPENAPI_COMPONENT_DESCRIPTIONS[name];
    if (description && !normalized.description) {
      normalized.description = description;
    }
    if (
      name.endsWith('Envelope') &&
      normalized.properties &&
      typeof normalized.properties === 'object' &&
      'schemaVersion' in normalized.properties
    ) {
      const props = normalized.properties as Record<string, JsonSchemaObject>;
      props.schemaVersion = {
        ...props.schemaVersion,
        example: API_SCHEMA_VERSION,
      };
    }
    schemas[name] = normalized;
  }

  return schemas;
}

export function buildOpenApiDocument(
  latestVerifiedAt: string = getOverallLatestVerifiedAt(),
  generatedAt: string = new Date().toISOString(),
  presets: TaskPreset[] = getTaskPresets()
) {
  const presetCount = presets.length;

  const jsonGetOp = (
    operationId: string,
    summary: string,
    description: string,
    responseSchemaRef: string
  ) => ({
    get: {
      operationId,
      summary,
      description,
      responses: {
        '200': {
          description: 'Static JSON payload served from Cloudflare Pages CDN with CORS enabled.',
          headers: {
            'Access-Control-Allow-Origin': {
              description: 'Wildcard CORS header for browser and autonomous agent clients.',
              schema: { type: 'string', enum: ['*'] },
            },
          },
          content: {
            'application/json': {
              schema: { $ref: responseSchemaRef },
            },
          },
        },
      },
    },
  });

  return {
    openapi: '3.1.0',
    info: {
      title: 'ValueRate AI Static API',
      version: API_SCHEMA_VERSION,
      summary:
        'Provenance-tracked AI model pricing (first-party-doc, multi-catalog, single-catalog, static-seed), subscription plans, benchmarks, and Pareto rankings.',
      description:
        'Static machine-readable JSON endpoints compiled at build time from ValueRate AI datasets. Every model, ranking entry, and router candidate exposes a four-tier pricingProvenance record (first-party-doc, multi-catalog, single-catalog, static-seed). Undisclosed or unverified pricing and benchmark fields are strictly preserved as null (no estimation).',
      contact: {
        name: 'ValueRate AI',
        url: SITE_URL,
      },
    },
    'x-schema-version': API_SCHEMA_VERSION,
    'x-generated-at': generatedAt,
    'x-latest-verified-at': latestVerifiedAt,
    servers: [
      {
        url: SITE_URL,
        description: 'Production Cloudflare Pages static CDN',
      },
    ],
    paths: {
      '/api/v1/models.json': jsonGetOp(
        'getModels',
        'List verified AI models',
        'Returns all verified AI models with official API pricing, pricing provenance, benchmarks, and metadata. Undisclosed pricing and benchmark values are null.',
        '#/components/schemas/ModelsEnvelope'
      ),
      '/api/v1/plans.json': jsonGetOp(
        'getPlans',
        'List tracked AI subscription plans',
        'Returns all tracked AI subscription plans sourced from 1st-party vendor pages with monthly/annual pricing, quota policies, credit allowances, and included model IDs.',
        '#/components/schemas/PlansEnvelope'
      ),
      '/api/v1/presets.json': jsonGetOp(
        'getPresets',
        'List task token presets',
        `Returns the ${presetCount} canonical workload presets used for cost-per-task and ValueRate score calculations.`,
        '#/components/schemas/PresetsEnvelope'
      ),
      '/api/v1/briefings.json': jsonGetOp(
        'getBriefings',
        'List pricing and catalog change briefings',
        'Returns pricing and catalog change briefings with verifiedBy provenance metadata (tier1-api, tier2-llm-doc, seed-audit) and optional structured priceChanges/presetImpacts, sorted newest-first by detectedAt.',
        '#/components/schemas/BriefingsEnvelope'
      ),
      '/api/v1/changes.json': jsonGetOp(
        'getChanges',
        'List structured pricing drift change events',
        'Returns machine-readable pricing drift records with numeric before/after rates, signed percent deltas (priceChanges), and per-preset cost and Pareto leader impacts (presetImpacts), sorted newest-first by detectedAt.',
        '#/components/schemas/ChangesEnvelope'
      ),
      '/api/v1/history.json': jsonGetOp(
        'getHistory',
        'Get model and plan price history timeline entries',
        'Returns half-open [from, to) price history spans for models and plans when recorded (empty arrays otherwise).',
        '#/components/schemas/HistoryEnvelope'
      ),
      '/api/v1/corrections.json': jsonGetOp(
        'getCorrections',
        'List public pricing/data corrections',
        'Returns publicly logged corrections and conflict resolutions with official source links.',
        '#/components/schemas/CorrectionsEnvelope'
      ),
      '/api/v1/index.json': jsonGetOp(
        'getIndexManifest',
        'Get dataset manifest with hashes and provenance summary',
        'Returns per-dataset SHA-256 hash prefixes, byte sizes, record counts, median new-model lead time, and provenance tier counts for conditional cache revalidation.',
        '#/components/schemas/IndexEnvelope'
      ),
      '/api/v1/rankings.json': jsonGetOp(
        'getRankings',
        'Get precomputed cost-per-task, supply cost per intelligence index, and ValueRate rankings',
        `Returns precomputed valueRateBreakdownForPreset, markParetoOptimal, and standard supply metrics (supplyCost100mUsd, costPerIntelligenceUsd, supplyRank under 100M input / 97% cache / 100:1 input:output ratio using Artificial Analysis Intelligence Index) across all ${presetCount} task presets for active models.`,
        '#/components/schemas/RankingsEnvelope'
      ),
      '/api/v1/changelog.json': {
        get: {
          operationId: 'getChangelog',
          summary: 'Get automated and manual pricing/plan changelog entries',
          description: 'Returns chronological price, plan, and endpoint changelog entries.',
          responses: {
            '200': {
              description: 'Changelog JSON array.',
              content: { 'application/json': { schema: { type: 'object' } } },
            },
          },
        },
      },
      '/api/v1/fx.json': {
        get: {
          operationId: 'getFxRates',
          summary: 'Get USD/KRW reference FX snapshot',
          description: 'Returns the base USD exchange-rate snapshot used for multi-currency display.',
          responses: {
            '200': {
              description: 'FX rates JSON envelope.',
              content: { 'application/json': { schema: { type: 'object' } } },
            },
          },
        },
      },
      '/api/v1/models.csv': {
        get: {
          operationId: 'getModelsCsv',
          summary: 'Export verified models as CSV',
          description: 'CSV export including official/OpenRouter rates, Artificial Analysis scores, 100M supply cost, cost per intelligence point, and OpenRouter host count.',
          responses: {
            '200': {
              description: 'CSV dataset of models.',
              content: { 'text/csv': { schema: { type: 'string' } } },
            },
          },
        },
      },
      '/api/v1/plans.csv': {
        get: {
          operationId: 'getPlansCsv',
          summary: 'Export verified subscription plans as CSV',
          description: 'CSV export of all tracked AI subscription plans across coding agents, IDEs, and model vendors.',
          responses: {
            '200': {
              description: 'CSV dataset of plans.',
              content: { 'text/csv': { schema: { type: 'string' } } },
            },
          },
        },
      },
      '/api/v1/router-policy.json': jsonGetOp(
        'getRouterPolicy',
        'Get precomputed LLM router policies',
        `Returns per-preset Pareto leaders, lowest-cost picks, highest-performance picks, tier picks, and deterministic fallback chains with pricingProvenance across all ${presetCount} task presets.`,
        '#/components/schemas/RouterPolicyEnvelope'
      ),
      '/api/v1/openapi.json': {
        get: {
          operationId: 'getOpenApiSpec',
          summary: 'Get OpenAPI 3.1.0 specification',
          description: 'Returns this OpenAPI 3.1.0 JSON document.',
          responses: {
            '200': {
              description: 'OpenAPI 3.1.0 JSON document.',
              content: {
                'application/json': {
                  schema: { type: 'object' },
                },
              },
            },
          },
        },
      },
    },
    components: {
      schemas: generateOpenApiComponentSchemas(),
    },
  };
}

export function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function buildRssXml(
  briefings: Briefing[] = getVerifiedBriefings(),
  buildDate: Date = new Date()
): string {
  const latestDetected = briefings[0]?.detectedAt
    ? new Date(briefings[0].detectedAt)
    : buildDate;

  const itemsXml = briefings
    .map((b) => {
      const deltaLine = b.metricsDelta
        ? ` | ${b.metricsDelta.label}: ${b.metricsDelta.before ?? 'undisclosed'} -> ${b.metricsDelta.after}`
        : '';
      const sourcesLine = ` | Sources: ${b.sourceUrls.join(', ')}`;
      const fullDescription = `${b.summary}${deltaLine}${sourcesLine}`;
      const itemLink = `${SITE_URL}/briefings#${encodeURIComponent(b.id)}`;
      const pubDate = new Date(b.detectedAt).toUTCString();

      const priceChanges = b.metricsDelta?.priceChanges ?? [];
      const presetImpacts = b.metricsDelta?.presetImpacts ?? [];
      const driftLines: string[] = [];
      if (priceChanges.length > 0 || presetImpacts.length > 0) {
        driftLines.push(
          '      <vr:drift xmlns:vr="https://valuerate-ai.yunyun.page/ns/drift/1.0">'
        );
        for (const pc of priceChanges) {
          const attrs = [
            `modelId="${escapeXml(pc.modelId)}"`,
            `currency="${escapeXml(pc.currency)}"`,
            `unit="${escapeXml(pc.unit)}"`,
            pc.before.inputPer1M !== null ? `beforeInputPer1M="${pc.before.inputPer1M}"` : null,
            pc.after.inputPer1M !== null ? `afterInputPer1M="${pc.after.inputPer1M}"` : null,
            pc.deltaPercent.input !== null ? `inputDeltaPercent="${pc.deltaPercent.input}"` : null,
            pc.before.cachedInputPer1M !== null
              ? `beforeCachedInputPer1M="${pc.before.cachedInputPer1M}"`
              : null,
            pc.after.cachedInputPer1M !== null
              ? `afterCachedInputPer1M="${pc.after.cachedInputPer1M}"`
              : null,
            pc.deltaPercent.cachedInput !== null
              ? `cachedInputDeltaPercent="${pc.deltaPercent.cachedInput}"`
              : null,
            pc.before.outputPer1M !== null ? `beforeOutputPer1M="${pc.before.outputPer1M}"` : null,
            pc.after.outputPer1M !== null ? `afterOutputPer1M="${pc.after.outputPer1M}"` : null,
            pc.deltaPercent.output !== null ? `outputDeltaPercent="${pc.deltaPercent.output}"` : null,
          ]
            .filter(Boolean)
            .join(' ');
          driftLines.push(`        <vr:priceChange ${attrs} />`);
        }
        for (const impact of presetImpacts) {
          const attrs = [
            `presetId="${escapeXml(impact.presetId)}"`,
            impact.costDeltaPercent !== null
              ? `costDeltaPercent="${impact.costDeltaPercent}"`
              : null,
            impact.previousParetoLeader !== null
              ? `previousParetoLeader="${escapeXml(impact.previousParetoLeader)}"`
              : null,
            impact.newParetoLeader !== null
              ? `newParetoLeader="${escapeXml(impact.newParetoLeader)}"`
              : null,
            `paretoLeaderChanged="${impact.paretoLeaderChanged}"`,
          ]
            .filter(Boolean)
            .join(' ');
          driftLines.push(`        <vr:presetImpact ${attrs} />`);
        }
        driftLines.push('      </vr:drift>');
      }

      return [
        '    <item>',
        `      <title>${escapeXml(b.title)}</title>`,
        `      <link>${escapeXml(itemLink)}</link>`,
        `      <guid isPermaLink="false">${escapeXml(b.id)}</guid>`,
        `      <pubDate>${escapeXml(pubDate)}</pubDate>`,
        `      <category>${escapeXml(b.type)}</category>`,
        `      <category>${escapeXml(b.severity)}</category>`,
        `      <description>${escapeXml(fullDescription)}</description>`,
        ...driftLines,
        '    </item>',
      ].join('\n');
    })
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    '  <channel>',
    '    <title>ValueRate AI — Pricing &amp; Model Briefings</title>',
    `    <link>${SITE_URL}/briefings</link>`,
    '    <description>Provenance-tracked AI model pricing changes (first-party-doc, multi-catalog, single-catalog, static-seed), new releases, subscription plan updates, and deprecation briefings from ValueRate AI.</description>',
    '    <language>ko</language>',
    `    <lastBuildDate>${escapeXml(latestDetected.toUTCString())}</lastBuildDate>`,
    `    <atom:link href="${SITE_URL}/rss.xml" rel="self" type="application/rss+xml" />`,
    itemsXml,
    '  </channel>',
    '</rss>',
    '',
  ].join('\n');
}

export function buildAtomFeedXml(
  briefings: Briefing[] = getVerifiedBriefings(),
  corrections: CorrectionEntry[] = getVerifiedCorrections(),
  buildDate: Date = new Date()
): string {
  const updatedSource = [
    ...briefings.map((b) => b.detectedAt),
    ...corrections.map((c) => c.resolvedAt ?? c.detectedAt),
  ]
    .filter(Boolean)
    .sort()
    .at(-1);
  const updated = updatedSource ? new Date(updatedSource) : buildDate;

  const briefingEntries = briefings.map((b) => {
    const link = `${SITE_URL}/briefings#${encodeURIComponent(b.id)}`;
    return [
      '  <entry>',
      `    <title>${escapeXml(b.title)}</title>`,
      `    <id>${escapeXml(link)}</id>`,
      `    <link href="${escapeXml(link)}" />`,
      `    <updated>${escapeXml(new Date(b.detectedAt).toISOString())}</updated>`,
      `    <category term="${escapeXml(b.type)}" />`,
      `    <summary>${escapeXml(`${b.summary} | Sources: ${b.sourceUrls.join(', ')}`)}</summary>`,
      '  </entry>',
    ].join('\n');
  });

  const correctionEntries = corrections.map((c) => {
    const link = `${SITE_URL}/corrections#${encodeURIComponent(c.id)}`;
    const body = `${c.targetType}:${c.targetId} ${c.field} — ${c.reportedValue} → ${c.officialValue} (${c.status})`;
    return [
      '  <entry>',
      `    <title>${escapeXml(`Correction: ${c.targetId} ${c.field}`)}</title>`,
      `    <id>${escapeXml(link)}</id>`,
      `    <link href="${escapeXml(link)}" />`,
      `    <updated>${escapeXml(new Date(c.resolvedAt ?? c.detectedAt).toISOString())}</updated>`,
      '    <category term="correction" />',
      `    <summary>${escapeXml(body)}</summary>`,
      '  </entry>',
    ].join('\n');
  });

  const entries = [...briefingEntries, ...correctionEntries].join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    '  <title>ValueRate AI — Pricing Changes &amp; Corrections</title>',
    `  <link href="${SITE_URL}/feed.xml" rel="self" />`,
    `  <link href="${SITE_URL}/briefings" />`,
    `  <updated>${escapeXml(updated.toISOString())}</updated>`,
    '  <id>urn:valuerate-ai:feed</id>',
    '  <author><name>ValueRate AI</name></author>',
    entries,
    '</feed>',
    '',
  ].join('\n');
}

export function buildSitemapXml(
  models: Model[] = getVerifiedModels(),
  plans: Plan[] = getVerifiedPlans(),
  presets: TaskPreset[] = getTaskPresets()
): string {
  const today = new Date().toISOString().slice(0, 10);
  const staticPaths = [
    '/',
    '/models',
    '/plans',
    '/calculator',
    '/compare',
    '/briefings',
    '/trust',
    '/corrections',
    '/en/',
  ];
  const detailPaths = [
    ...models.filter((m) => m.status !== 'retired').map((m) => `/models/${m.id}`),
    ...plans.map((p) => `/plans/${p.id}`),
  ];
  const activeTextModels = models.filter((m) => m.status === 'active' && m.modality === 'text');
  const textPresets = presets.filter((p) => p.modality === 'text');
  const pairPaths: string[] = [];
  const seenPairs = new Set<string>();
  for (const preset of textPresets) {
    const ranked = [...activeTextModels].sort((a, b) => {
      const primaryMetric = (preset as { primaryMetric?: string }).primaryMetric ?? 'general';
      const score = (m: typeof a) => {
        const supply = selectBestSupplyEndpoint(m).costUsd ?? supplyCostUsdForModel(m).supplyCostUsd;
        const intel =
          primaryMetric === 'coding'
            ? (m.benchmarks.coding ?? m.benchmarks.general ?? null)
            : primaryMetric === 'reasoning'
              ? (m.benchmarks.reasoning ?? m.benchmarks.general ?? null)
              : (m.benchmarks.general ?? null);
        return calcSupplyCostPerIntelligence(supply, intel) ?? Number.POSITIVE_INFINITY;
      };
      const ca = score(a);
      const cb = score(b);
      if (ca !== cb) return ca - cb;
      return a.name.localeCompare(b.name);
    });
    const top = ranked.slice(0, 4);
    for (let i = 0; i < top.length; i++) {
      for (let j = i + 1; j < top.length; j++) {
        const ids = [top[i].id, top[j].id].sort();
        const key = `${ids[0]}-vs-${ids[1]}`;
        if (!seenPairs.has(key)) {
          seenPairs.add(key);
          pairPaths.push(`/compare/${key}`);
        }
      }
    }
  }
  const urls = [...staticPaths, ...detailPaths, ...pairPaths]
    .map(
      (path) =>
        `  <url><loc>${escapeXml(`${SITE_URL}${path}`)}</loc><lastmod>${today}</lastmod></url>`
    )
    .join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    urls,
    '</urlset>',
    '',
  ].join('\n');
}

export function buildLlmsTxt(
  models: Model[] = getVerifiedModels(),
  plans: Plan[] = getVerifiedPlans(),
  presets: TaskPreset[] = getTaskPresets(),
  briefings: Briefing[] = getVerifiedBriefings()
): string {
  const latestVerifiedAt = getOverallLatestVerifiedAt(models, plans, briefings);
  const activeModelsCount = models.filter((m) => m.status === 'active').length;
  const activePlansCount = plans.filter((p) => p.status === 'active').length;
  const provenance = getModelProvenanceSummary(models);
  const presetIds = presets.map((p) => p.id).join(', ');

  return [
    '# ValueRate AI',
    '',
    '> Primary benchmark metric: **Supply Cost per Intelligence Index Point** (`supplyCost100mUsd / aaIntelligenceIndex`, lower is better) under 100M input tokens (3M uncached + 97M cached, 97% cache hit rate) and 1M output tokens (100:1 input:output ratio).',
    '> Benchmarks: **Artificial Analysis Intelligence Index**. Pricing: **OpenRouter Public API** (+ per-provider `/endpoints` and ZDR metadata).',
    '> All machine-readable endpoints are compiled statically at build time, served with `Access-Control-Allow-Origin: *`, and preserve `null` for any undisclosed or unverified pricing/benchmark field.',
    '',
    '## Machine-Readable API Endpoints (v1)',
    '',
    `- [Verified Models (${models.length} total, ${activeModelsCount} active)](${SITE_URL}/api/v1/models.json): Official/OpenRouter API pricing per 1M tokens, per-provider \`hosts[]\` (ZDR, quantization, uptime, TPS), \`pricingProvenance\`, Artificial Analysis benchmarks, and 1st-party \`sourceUrls\`.`,
    `- [Verified Subscription Plans (${plans.length} total, ${activePlansCount} active)](${SITE_URL}/api/v1/plans.json): Monthly/annual prices, quota types, credit allowances, overage policies, and included models.`,
    `- [Task Presets (${presets.length} workloads)](${SITE_URL}/api/v1/presets.json): Canonical workload profiles (tokens and native modality units, light/heavy monthly runs) for: ${presetIds}.`,
    `- [Verified Briefings (${briefings.length} entries)](${SITE_URL}/api/v1/briefings.json): Automated price drops, price increases, new models, plan updates, quota changes, and deprecations sorted newest-first.`,
    `- [Structured Drift Changes](${SITE_URL}/api/v1/changes.json): Machine-readable numeric \`priceChanges\` and \`presetImpacts\` (cost delta percent and Pareto leader shifts) for automated budget and drift governance.`,
    `- [Precomputed Rankings](${SITE_URL}/api/v1/rankings.json): Precomputed \`supplyCost100mUsd\`, \`costPerIntelligenceUsd\`, \`supplyRank\` (ascending $/pt), \`costPerTask\`, \`valueScore\`, \`performanceScore\`, and \`isPareto\` flags across all ${presets.length} presets.`,
    `- [LLM Router Policy](${SITE_URL}/api/v1/router-policy.json): Per-preset \`bestValue\`, \`lowestCost\`, \`highestPerformance\`, \`paretoFrontier\`, \`fallbackChain\`, and tier picks for automated routing.`,
    `- [Price History](${SITE_URL}/api/v1/history.json): Half-open [from, to) price history spans for models and plans.`,
    `- [Changelog](${SITE_URL}/api/v1/changelog.json): Chronological price, plan, and endpoint change timeline.`,
    `- [FX Rates](${SITE_URL}/api/v1/fx.json): USD/KRW reference exchange rate snapshot.`,
    `- [Public Corrections](${SITE_URL}/api/v1/corrections.json): Publicly logged pricing/data corrections with official source URLs.`,
    `- [Dataset Manifest](${SITE_URL}/api/v1/index.json): Per-dataset SHA-256 hash prefixes, byte sizes, record counts, median new-model lead time, and provenance summary for conditional caching.`,
    `- [OpenAPI 3.1.0 Specification](${SITE_URL}/api/v1/openapi.json): Complete Zod-generated machine-readable schema for all \`/api/v1/*.json\` endpoints and nullable pricing fields.`,
    '',
    '## Client-Side Optimization & Routing Policy',
    '',
    `- \`WorkloadOptimizer\` (${SITE_URL}/calculator): Interactive constraint optimizer supporting \`min-cost\`, \`max-quality\`, and \`composite\` objectives, budget/quality bounds, batch discount toggles, and single vs. two-tier traffic splitting.`,
    `- \`RoutingPolicy\` (schema v${API_SCHEMA_VERSION}): Client-exported deterministic JSON routing policy (\`mode\`: \`single\` or \`two-tier\`) containing workload profile, constraints, \`primary\`/\`fallback\` endpoints with \`trafficRatio\`, and blended cost/savings summary.`,
    '',
    '## Feeds & Discovery',
    '',
    `- [RSS 2.0 Feed](${SITE_URL}/rss.xml): Pricing and catalog change briefings for CI pipelines and feed readers.`,
    `- [Atom Feed](${SITE_URL}/feed.xml): Atom feed of briefings and pricing corrections.`,
    `- [llms.txt](${SITE_URL}/llms.txt): This plain-text capability index.`,
    '',
    '## Response Envelope & Data Policies',
    '',
    `- Schema version: \`${API_SCHEMA_VERSION}\``,
    `- Latest verified watermark: \`${latestVerifiedAt}\``,
    '- Standard JSON envelope: `{ "schemaVersion", "generatedAt", "latestVerifiedAt", "data" }`',
    '- Update cadence: Daily automated sync at 00:00 UTC + weekly catalog audit.',
    `- Pricing provenance (${provenance.total} models): \`first-party-doc\`: ${provenance['first-party-doc']}, \`multi-catalog\`: ${provenance['multi-catalog']}, \`single-catalog\`: ${provenance['single-catalog']}, \`static-seed\`: ${provenance['static-seed']}.`,
    '- Source URL policy: All `sourceUrls` enforce the 1st-party domain whitelist (secondary blogs, reviews, and forums are rejected); pricing verification tiers are disclosed per model in `pricingProvenance`.',
    '- Null policy: Undisclosed or unverified pricing and benchmark numbers are strictly `null` (never estimated).',
    '',
    '## Human-Readable Pages',
    '',
    `- [Task Leaderboard](${SITE_URL}/)`,
    `- [All Models](${SITE_URL}/models)`,
    `- [Subscription Plans](${SITE_URL}/plans)`,
    `- [Breakeven Calculator & WorkloadOptimizer](${SITE_URL}/calculator)`,
    `- [Model Compare](${SITE_URL}/compare)`,
    `- [Daily Briefings](${SITE_URL}/briefings)`,
    `- [Trust & Provenance Dashboard](${SITE_URL}/trust)`,
    `- [Public Corrections Log](${SITE_URL}/corrections)`,
    `- [English Overview](${SITE_URL}/en/)`,
    `- [Sitemap](${SITE_URL}/sitemap.xml)`,
    '',
    '## Agent & Developer Surfaces',
    '',
    `- MCP server: \`packages/mcp\` (@value-rate/mcp) exposes search_models, get_task_cost, compare_plans, breakeven, solve_workload, and get_changes using the same shared engine as the web app.`,
    `- SDK & CLI: \`packages/sdk\` (@value-rate/sdk, \`value-rate\` bin) for snapshot loading, pricing, breakeven, optimizer, drift, and router export.`,
    `- CSV: ${SITE_URL}/api/v1/models.csv, ${SITE_URL}/api/v1/plans.csv.`,
    '',
  ].join('\n');
}

export function buildDatasetJsonLd(
  latestVerifiedAt: string = getOverallLatestVerifiedAt(),
  presets: TaskPreset[] = getTaskPresets()
) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    name: 'ValueRate AI — AI Model Pricing Provenance & Subscription Plan Ledger',
    description: `Provenance-tracked AI model API pricing (four-tier pricingProvenance: first-party-doc, multi-catalog, single-catalog, static-seed), OpenRouter host pricing, Artificial Analysis Intelligence Index benchmarks, supply cost per intelligence point (100M input · 97% cache · 100:1 input:output) across all ${presets.length} task presets, Pareto leaders, and subscription plan catalog updated daily.`,
    url: SITE_URL,
    version: API_SCHEMA_VERSION,
    dateModified: latestVerifiedAt,
    isAccessibleForFree: true,
    creator: {
      '@type': 'Organization',
      name: 'ValueRate AI',
      url: SITE_URL,
    },
    distribution: [
      {
        '@type': 'DataDownload',
        name: 'Tracked AI Models with Pricing Provenance (JSON)',
        encodingFormat: 'application/json',
        contentUrl: `${SITE_URL}/api/v1/models.json`,
      },
      {
        '@type': 'DataDownload',
        name: 'AI Subscription Plans (JSON)',
        encodingFormat: 'application/json',
        contentUrl: `${SITE_URL}/api/v1/plans.json`,
      },
      {
        '@type': 'DataDownload',
        name: `Task Presets (${presets.length} Workloads, JSON)`,
        encodingFormat: 'application/json',
        contentUrl: `${SITE_URL}/api/v1/presets.json`,
      },
      {
        '@type': 'DataDownload',
        name: 'Pricing & Catalog Briefings (JSON)',
        encodingFormat: 'application/json',
        contentUrl: `${SITE_URL}/api/v1/briefings.json`,
      },
      {
        '@type': 'DataDownload',
        name: 'Structured Pricing Drift & Preset Impacts (JSON)',
        encodingFormat: 'application/json',
        contentUrl: `${SITE_URL}/api/v1/changes.json`,
      },
      {
        '@type': 'DataDownload',
        name: 'Precomputed Cost-per-Task & ValueRate Rankings (JSON)',
        encodingFormat: 'application/json',
        contentUrl: `${SITE_URL}/api/v1/rankings.json`,
      },
      {
        '@type': 'DataDownload',
        name: 'LLM Router Policy & Pareto Frontier (JSON)',
        encodingFormat: 'application/json',
        contentUrl: `${SITE_URL}/api/v1/router-policy.json`,
      },
      {
        '@type': 'DataDownload',
        name: 'OpenAPI 3.1.0 Specification (JSON)',
        encodingFormat: 'application/openapi+json',
        contentUrl: `${SITE_URL}/api/v1/openapi.json`,
      },
      {
        '@type': 'DataDownload',
        name: 'Pricing & Model Briefings Feed (RSS 2.0)',
        encodingFormat: 'application/rss+xml',
        contentUrl: `${SITE_URL}/rss.xml`,
      },
      {
        '@type': 'DataDownload',
        name: 'Price History (JSON)',
        encodingFormat: 'application/json',
        contentUrl: `${SITE_URL}/api/v1/history.json`,
      },
      {
        '@type': 'DataDownload',
        name: 'Public Corrections (JSON)',
        encodingFormat: 'application/json',
        contentUrl: `${SITE_URL}/api/v1/corrections.json`,
      },
      {
        '@type': 'DataDownload',
        name: 'Dataset Manifest (JSON)',
        encodingFormat: 'application/json',
        contentUrl: `${SITE_URL}/api/v1/index.json`,
      },
      {
        '@type': 'DataDownload',
        name: 'Model CSV',
        encodingFormat: 'text/csv',
        contentUrl: `${SITE_URL}/api/v1/models.csv`,
      },
    ],
  };
}
