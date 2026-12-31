/**
 * Pure TypeScript domain types for ValueRate AI (zero runtime dependencies).
 * Kept structurally aligned with Zod schemas in shared/schema.ts.
 */

export type ModelProvider =
  | 'OpenAI'
  | 'Anthropic'
  | 'Google DeepMind'
  | 'Meta AI'
  | 'DeepSeek'
  | 'Qwen'
  | 'Z.ai'
  | 'xAI'
  | 'Cohere'
  | 'MiniMax'
  | 'Mistral AI'
  | 'Moonshot AI'
  | 'Tencent';

export type RecordStatus = 'active' | 'caution' | 'retired';

export type PlanCategory = 'general' | 'coding' | 'multimodal' | 'team';

export type PriceTier = 'free' | 'budget' | 'standard' | 'power' | 'team';

export type QuotaType =
  | 'rolling-window'
  | 'credits'
  | 'fast-slow-pool'
  | 'unlimited'
  | 'undisclosed';

export type OveragePolicy =
  | 'hard-cap'
  | 'slow-queue'
  | 'payg-api'
  | 'topup-credits'
  | 'unknown';

export type QuotaWindow = '5h' | 'daily' | 'weekly' | 'monthly';
export type QuotaUnit = 'requests' | 'tokens' | 'credits' | 'usd' | 'energy_kwh';
export type QuotaBasis = 'published' | 'estimated';

export interface PlanQuotaWindow {
  window: QuotaWindow;
  limit: number;
  unit: QuotaUnit;
  basis: QuotaBasis;
  shared?: boolean;
  sourceUrl?: string | null;
  note?: string | null;
}

export interface PriceHistoryEntry {
  from: string;
  to: string | null;
  inputPer1M?: number | null;
  outputPer1M?: number | null;
  cachedInputPer1M?: number | null;
  cacheWriteInputPer1M?: number | null;
  monthlyPriceUsd?: number | null;
  annualMonthlyPriceUsd?: number | null;
  note?: string | null;
  sourceUrl?: string | null;
}

export type QuantizationType =
  | 'native'
  | 'bf16'
  | 'fp16'
  | 'fp8'
  | 'int8'
  | 'fp4'
  | 'int4'
  | 'unknown';

export type EndpointRouter = 'official' | 'openrouter' | 'direct_serverless';

export type EffortLevel = 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export type MeteringType =
  | '5h_rolling'
  | 'weekly_cap'
  | 'monthly_credit_pool'
  | 'rate_limited_unlimited';

export type LimitRiskLevel = 'low' | 'medium' | 'high';

export type MeasurementType = 'official' | 'measured' | 'community' | 'estimated';

export interface PlanLimitRiskBase {
  steady: LimitRiskLevel;
  bursty: LimitRiskLevel;
}

export interface PlanPerks {
  apiCreditRebateUsd?: number;
  storageTb?: number;
  storageValuationUsdPerTb?: number;
  includesCodingAgent?: boolean;
  notes?: string[];
}

export interface PlanRegionalPrice {
  webUsd?: number;
  appStoreUsd?: number;
  localCurrency?: string;
  localAmount?: number;
}

export interface ModelEffortBenchmark {
  effort: EffortLevel;
  overallScore?: number;
  codingScore?: number;
  reasoningScore?: number;
  agentScore?: number;
  taskCostUsd?: number | null;
  reasoningTokenMultiplier: number;
  avgTimePerTaskMin?: number;
  isScoreConfirmed: boolean;
}

export interface FxRates {
  base: 'USD';
  rates: Record<string, number>;
  updatedAt: string;
  source: string;
}

export interface ChangelogEntry {
  id: string;
  date: string;
  detectedAt: string;
  category: 'official-price' | 'router-street' | 'plan' | 'new-model' | 'endpoint';
  targetType: 'model' | 'plan' | 'endpoint';
  targetId: string;
  title: string;
  summary: string;
  deltaPct?: number | null;
  sourceUrl?: string;
}

export interface ModelAliasEntry {
  canonicalId: string;
  openrouter?: string[];
  litellm?: string[];
  genaiPrices?: string[];
}

export interface Plan {
  id: string;
  vendor: string;
  name: string;
  category: PlanCategory;
  priceTier: PriceTier;
  monthlyPriceUsd: number;
  annualMonthlyPriceUsd: number | null;
  quotaType: QuotaType;
  quotaSummary: string | null;
  quotaWindows?: PlanQuotaWindow[];
  sharedQuota?: boolean;
  overagePolicy: OveragePolicy;
  monthlyCreditAllowanceUsd: number | null;
  overageCreditMultiplier: number | null;
  promotionPriceUsd?: number | null;
  promotionEndsAt?: string | null;
  listPriceUsd?: number | null;
  priceHistory?: PriceHistoryEntry[];
  meteringType?: MeteringType;
  limitRiskBase?: PlanLimitRiskBase;
  apiValueMultiplier?: number | null;
  valueMeasurementType?: MeasurementType;
  perks?: PlanPerks;
  regionalPrices?: Record<string, PlanRegionalPrice>;
  includedModelIds: string[];
  bestForTasks: string[];
  status: RecordStatus;
  cautionReason: string | null;
  sourceUrls: string[];
  lastVerifiedAt: string;
}

export type ModelModality = 'text' | 'audio' | 'image' | 'video';

export type BenchmarkSourceId =
  | 'epoch-ai'
  | 'artificial-analysis'
  | 'swebench'
  | 'livebench'
  | 'arena'
  | 'first-party-card';

export interface BenchmarkMetricProvenance {
  source: BenchmarkSourceId;
  sourceUrl: string;
  verifiedAt: string;
}

export interface ModelBenchmarkProvenance {
  general?: BenchmarkMetricProvenance | null;
  coding?: BenchmarkMetricProvenance | null;
  reasoning?: BenchmarkMetricProvenance | null;
}

export interface ModelBenchmarks {
  general: number | null;
  coding: number | null;
  reasoning: number | null;
  sourceUrl: string | null;
  provenance?: ModelBenchmarkProvenance;
}

export type ModelPerformanceTier = 'frontier' | 'balanced' | 'economy';

export type PricingProvenanceTier =
  | 'first-party-doc'
  | 'multi-catalog'
  | 'single-catalog'
  | 'static-seed';

export interface PricingProvenance {
  tier: PricingProvenanceTier;
  sources: string[];
  pricingSourceUrl: string | null;
  verifiedAt: string;
}

export type NativePricingUnit =
  | 'per_1m_tokens'
  | 'per_audio_minute'
  | 'per_image'
  | 'per_video_second';

export interface NativePricing {
  unit: NativePricingUnit;
  rateUsd: number | null;
  tierQualifier?: string | null;
  sourceUrl?: string | null;
}

export interface OffPeakScheduleWindow {
  daysOfWeek: number[];
  startMinuteUtc: number;
  endMinuteUtc: number;
}

export interface OffPeakPricing {
  inputPer1M: number | null;
  outputPer1M: number | null;
  cachedInputPer1M: number | null;
  windowUtc: string;
  discountPercent: number | null;
  scheduleUtc?: OffPeakScheduleWindow[];
}

export interface ServiceTierPricing {
  tier: string;
  inputPer1M: number | null;
  cachedInputPer1M: number | null;
  outputPer1M: number | null;
  note?: string | null;
}

export interface CacheWriteTtl {
  ttl: string;
  pricePer1M: number;
}

export interface OfficialPricing {
  inputPer1M: number | null;
  outputPer1M: number | null;
  cachedInputPer1M: number | null;
  cacheWriteInputPer1M: number | null;
  longContextThreshold: number | null;
  longContextInputPer1M: number | null;
  longContextCachedInputPer1M: number | null;
  longContextCacheWriteInputPer1M: number | null;
  longContextOutputPer1M: number | null;
  batchDiscountPercent: number | null;
  unitNote: string | null;
  nativePricing?: NativePricing | null;
  offPeakPricing?: OffPeakPricing | null;
  serviceTiers?: ServiceTierPricing[];
  cacheWriteByTtl?: CacheWriteTtl[];
  cacheStoragePerHourUsd?: number | null;
}

export interface ModelHostPricing {
  hostId: string;
  hostName: string;
  hostType: 'first-party' | 'cloud' | 'gateway' | 'reseller';
  available: boolean;
  router?: EndpointRouter;
  provider?: string;
  inputPer1M: number | null;
  cachedInputPer1M: number | null;
  cacheWriteInputPer1M?: number | null;
  outputPer1M: number | null;
  perRequestFeeUsd?: number;
  platformFeePct?: number;
  zdr?: boolean;
  quantization?: QuantizationType;
  isFreeTier?: boolean;
  freeRateLimitNote?: string;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  tps?: number | null;
  ttftMs?: number | null;
  uptimePct?: number | null;
  provenanceTier?: PricingProvenanceTier | 'host-catalog';
  pricingSourceUrl?: string | null;
  verifiedAt: string;
}

export interface EmpiricalProfile {
  source: 'artificial-analysis' | 'measured';
  taskCostUsd: number | null;
  outputTokensPerTask: number | null;
  outputSpeedTps: number | null;
  timeToFirstAnswerTokenSec: number | null;
  avgTimePerTaskMin?: number | null;
  aaInputPer1M?: number | null;
  aaCachedInputPer1M?: number | null;
  aaOutputPer1M?: number | null;
  measuredAt: string;
  sourceUrl: string | null;
}

export interface Model {
  id: string;
  apiModelId: string;
  name: string;
  provider: ModelProvider;
  modality: ModelModality;
  status: RecordStatus;
  performanceTier: ModelPerformanceTier;
  isReasoning: boolean;
  benchmarks: ModelBenchmarks;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  officialPricing: OfficialPricing;
  pricingProvenance: PricingProvenance;
  highlights: string[];
  summary: string;
  cautionReason: string | null;
  sourceUrls: string[];
  lastVerifiedAt: string;
  firstSeenAt?: string;
  empiricalProfile?: EmpiricalProfile | null;
  hosts?: ModelHostPricing[];
  priceHistory?: PriceHistoryEntry[];
  openWeights?: boolean;
  knowledgeCutoff?: string;
  effortBenchmarks?: ModelEffortBenchmark[];
  selfHostEstMonthlyUsd?: number | null;
}

export interface TaskPreset {
  id: string;
  label: string;
  description: string | null;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  cacheWriteTokens?: number;
  turnsPerRun?: number;
  contextGrowthPerTurn?: number;
  reasoningTokenMultiplier?: number;
  audioMinutes?: number | null;
  imageCount?: number | null;
  videoSeconds?: number | null;
  runsPerMonthLight: number;
  runsPerMonthHeavy: number;
  modality: ModelModality;
}

export type BriefingType =
  | 'price-drop'
  | 'price-increase'
  | 'new-model'
  | 'plan-price-change'
  | 'quota-change'
  | 'deprecation'
  | 'promotion-start'
  | 'promotion-end';

export type BriefingSeverity = 'signal' | 'info' | 'caution';

export interface StructuredPriceRates {
  inputPer1M: number | null;
  cachedInputPer1M: number | null;
  outputPer1M: number | null;
}

export interface StructuredPriceDeltaPercent {
  input: number | null;
  cachedInput: number | null;
  output: number | null;
}

export interface StructuredPriceChange {
  modelId: string;
  currency: 'USD';
  unit: NativePricingUnit;
  before: StructuredPriceRates;
  after: StructuredPriceRates;
  deltaPercent: StructuredPriceDeltaPercent;
}

export interface PresetImpact {
  presetId: string;
  costDeltaPercent: number | null;
  previousParetoLeader: string | null;
  newParetoLeader: string | null;
  paretoLeaderChanged: boolean;
}

export interface BriefingDelta {
  label: string;
  before: string | null;
  after: string;
  priceChanges?: StructuredPriceChange[];
  presetImpacts?: PresetImpact[];
}

export interface Briefing {
  id: string;
  date: string;
  detectedAt: string;
  type: BriefingType;
  severity: BriefingSeverity;
  title: string;
  summary: string;
  relatedPlanIds: string[];
  relatedModelIds: string[];
  metricsDelta: BriefingDelta | null;
  verifiedBy: 'tier1-api' | 'tier2-llm-doc' | 'seed-audit';
  sourceUrls: string[];
}

export interface ChangeEvent {
  id: string;
  date: string;
  detectedAt: string;
  type: BriefingType;
  severity: BriefingSeverity;
  title: string;
  summary: string;
  relatedModelIds: string[];
  relatedPlanIds: string[];
  verifiedBy: 'tier1-api' | 'tier2-llm-doc' | 'seed-audit';
  sourceUrls: string[];
  priceChanges: StructuredPriceChange[];
  presetImpacts: PresetImpact[];
}

export interface ChangesData {
  changes: ChangeEvent[];
}

export interface CorrectionEntry {
  id: string;
  date: string;
  detectedAt: string;
  targetType: 'model' | 'plan';
  targetId: string;
  field: string;
  reportedValue: string;
  officialValue: string;
  sourceUrl: string;
  status: 'open' | 'resolved';
  resolutionNote?: string | null;
  resolvedAt?: string | null;
}

export type OptimizationObjective = 'min-cost' | 'max-quality' | 'composite';

export type BenchmarkMetric = 'coding' | 'reasoning' | 'general';

export interface RoutingPolicyEndpoint {
  modelId: string;
  apiModelId: string;
  modelName: string;
  provider: string;
  trafficRatio: number;
  costPerTaskUsd: number;
  estimatedMonthlyUsd: number;
  benchmarkScore: number | null;
  benchmarkMetric: BenchmarkMetric | null;
  usedGeneralFallback: boolean;
}

export interface RoutingPolicyPortfolioAllocation {
  workloadId: string;
  presetId: string;
  label: string;
  monthlyRuns: number;
  minScore: number | null;
  weight: number;
  useBatchDiscount: boolean;
  endpoint: RoutingPolicyEndpoint;
}

export interface RoutingPolicy {
  schemaVersion: '1.0.0';
  generatedAt: string;
  workload: {
    presetId: string;
    inputTokens: number;
    cachedInputTokens: number;
    outputTokens: number;
    cacheWriteTokens?: number;
    turnsPerRun?: number;
    contextGrowthPerTurn?: number;
    reasoningTokenMultiplier?: number;
    audioMinutes?: number | null;
    imageCount?: number | null;
    videoSeconds?: number | null;
    monthlyRuns: number;
    useBatchDiscount: boolean;
    useOffPeakPricing: boolean;
  };
  constraints: {
    objective: OptimizationObjective;
    minScore: number | null;
    maxMonthlyBudgetUsd: number | null;
    directBenchmarkOnly: boolean;
    performanceWeight: number;
    costWeight: number;
    allowedProviders?: string[];
    blockedProviders?: string[];
    minProvenanceTier?: PricingProvenanceTier | null;
    excludeReasoningModels?: boolean;
    requireDistinctFallbackProvider?: boolean;
  };
  mode: 'single' | 'two-tier' | 'portfolio';
  primary: RoutingPolicyEndpoint;
  fallback: RoutingPolicyEndpoint | null;
  portfolio?: {
    sharedMonthlyBudgetUsd: number | null;
    totalMonthlyApiUsd: number;
    workloads: RoutingPolicyPortfolioAllocation[];
  };
  summary: {
    blendedCostPerTaskUsd: number;
    blendedMonthlyUsd: number;
    singleFallbackMonthlyUsd: number | null;
    savingsUsd: number | null;
    savingsPercent: number | null;
  };
}
