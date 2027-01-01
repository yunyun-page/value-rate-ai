import type {
  BenchmarkMetric,
  Model,
  ModelBenchmarks,
  OfficialPricing,
  OptimizationObjective,
  Plan,
  PricingProvenance,
  PricingProvenanceTier,
  RoutingPolicy,
  RoutingPolicyEndpoint,
  RoutingPolicyPortfolioAllocation,
  TaskPreset,
} from './schema';
import {
  allowedModalitiesForPreset,
  checkModelTokenLimits,
  computeCostEfficiencyScore,
  computeValueRateScore,
  costPerTaskFromPreset,
  DEFAULT_PERFORMANCE_WEIGHT,
  effectiveTaskTotalTokens,
  intelligenceDetailForPreset,
  isModelFeasibleForTask,
  markParetoOptimal,
  normalizeValueRateWeights,
  resolveTaskCost,
  type ModelTokenLimitCheck,
  type PresetCostInput,
  type TaskCostInput,
} from './pricing.js';
import {
  breakevenForPlan,
  comparePortfolioAgainstPlans,
  resolvePlanBaseMonthlyPrice,
  type BillingCycle,
  type CalculatorPlan,
  type CalculatorPreset,
  type PlanQuotaWarningType,
  type PortfolioPlanComparison,
} from './calculator.js';
import { CANONICAL_MODEL_PROVIDERS, normalizeProviderName } from './providers.js';

export type {
  OptimizationObjective,
  PlanQuotaWarningType,
  PortfolioPlanComparison,
  PricingProvenanceTier,
  RoutingPolicy,
  RoutingPolicyEndpoint,
  RoutingPolicyPortfolioAllocation,
};

export const PROVENANCE_TIER_RANK: Record<PricingProvenanceTier, number> = {
  'static-seed': 1,
  'single-catalog': 2,
  'multi-catalog': 3,
  'first-party-doc': 4,
};

const VALID_PROVENANCE_TIERS = new Set<PricingProvenanceTier>([
  'first-party-doc',
  'multi-catalog',
  'single-catalog',
  'static-seed',
]);

export function meetsProvenanceTier(
  tier: PricingProvenanceTier | null | undefined,
  minTier: PricingProvenanceTier | null | undefined
): boolean {
  if (!minTier) return true;
  if (!tier) return false;
  return PROVENANCE_TIER_RANK[tier] >= PROVENANCE_TIER_RANK[minTier];
}

export function normalizeProviderFilterList(providers?: readonly string[]): string[] {
  if (!providers || providers.length === 0) return [];
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of providers) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const canonical = normalizeProviderName(trimmed) ?? trimmed;
    if (!seen.has(canonical)) {
      seen.add(canonical);
      normalized.push(canonical);
    }
  }
  return normalized;
}

export type OptimizerModelInput = Pick<
  Model,
  | 'id'
  | 'apiModelId'
  | 'name'
  | 'provider'
  | 'modality'
  | 'status'
  | 'performanceTier'
  | 'contextWindow'
  | 'maxOutputTokens'
> &
  Partial<Pick<Model, 'isReasoning'>> & {
    benchmarks: Pick<ModelBenchmarks, 'general' | 'coding' | 'reasoning'>;
    officialPricing: Pick<
      OfficialPricing,
      | 'inputPer1M'
      | 'cachedInputPer1M'
      | 'outputPer1M'
      | 'longContextThreshold'
      | 'longContextInputPer1M'
      | 'longContextCachedInputPer1M'
      | 'longContextOutputPer1M'
      | 'batchDiscountPercent'
    > &
      Partial<
        Pick<
          OfficialPricing,
          | 'cacheWriteInputPer1M'
          | 'longContextCacheWriteInputPer1M'
          | 'nativePricing'
          | 'offPeakPricing'
          | 'serviceTiers'
          | 'cacheWriteByTtl'
          | 'cacheStoragePerHourUsd'
        >
      >;
    pricingProvenance?: Pick<PricingProvenance, 'tier' | 'sources' | 'verifiedAt'>;
  };

export type OptimizerPlanInput = CalculatorPlan & Pick<Plan, 'status'>;

export type OptimizerPresetInput = Pick<
  TaskPreset,
  | 'id'
  | 'label'
  | 'inputTokens'
  | 'cachedInputTokens'
  | 'outputTokens'
  | 'turnsPerRun'
  | 'contextGrowthPerTurn'
  | 'cacheWriteTokens'
  | 'reasoningTokenMultiplier'
  | 'audioMinutes'
  | 'imageCount'
  | 'videoSeconds'
  | 'runsPerMonthLight'
  | 'runsPerMonthHeavy'
  | 'modality'
>;

export interface WorkloadProfile extends TaskCostInput {
  presetId: string;
  monthlyRuns: number;
  useBatchDiscount: boolean;
  useOffPeakPricing?: boolean;
  audioMinutes?: number | null;
  imageCount?: number | null;
  videoSeconds?: number | null;
}

export interface GovernanceConstraints {
  /** 허용할 제공사 목록 (비어 있으면 제한 없음) */
  allowedProviders?: string[];
  /** 차단할 제공사 목록 (비어 있으면 제한 없음) */
  blockedProviders?: string[];
  /** 최소 단가 출처 신뢰도 등급 (null이면 제한 없음) */
  minProvenanceTier?: PricingProvenanceTier | null;
  /** 추론 모델(isReasoning: true) 제외 (저지연 대화용 명시적 필터) */
  excludeReasoningModels?: boolean;
  /** 2-티어 라우팅 시 Primary와 Fallback 제공사가 서로 달라야 함 */
  requireDistinctFallbackProvider?: boolean;
}

export interface OptimizerQuery extends WorkloadProfile, GovernanceConstraints {
  objective: OptimizationObjective;
  /** 최소 벤치마크 품질 하한 (0–100, null이면 비활성) */
  minScore: number | null;
  /** 월간 최대 API 예산 상한 (USD, null이면 비활성) */
  maxMonthlyBudgetUsd: number | null;
  /** 전용 벤치마크만 허용 (general 대체 점수 제외) */
  directBenchmarkOnly: boolean;
  /** 종합 가성비 점수에서 성능 가중치 (0–1, 기본값 0.65) */
  performanceWeight?: number;
  /** 종합 가성비 점수에서 비용 가중치 (0–1, 미지정 시 1 - performanceWeight) */
  costWeight?: number;
}

export type ExclusionReason =
  | 'missing-pricing'
  | 'missing-benchmark'
  | 'general-fallback'
  | 'below-quality-floor'
  | 'above-budget-cap'
  | 'exceeds-context-window'
  | 'exceeds-max-output'
  | 'provider-not-allowed'
  | 'provider-blocked'
  | 'below-provenance-tier'
  | 'reasoning-model-excluded';

export function evaluateModelGovernance(
  model: Pick<OptimizerModelInput, 'provider' | 'pricingProvenance' | 'isReasoning'>,
  constraints?: GovernanceConstraints
): ExclusionReason[] {
  if (!constraints) return [];
  const reasons: ExclusionReason[] = [];
  const canonicalModelProvider = normalizeProviderName(model.provider) ?? model.provider;

  const allowed = normalizeProviderFilterList(constraints.allowedProviders);
  if (allowed.length > 0 && !allowed.includes(canonicalModelProvider)) {
    reasons.push('provider-not-allowed');
  }

  const blocked = normalizeProviderFilterList(constraints.blockedProviders);
  if (blocked.length > 0 && blocked.includes(canonicalModelProvider)) {
    reasons.push('provider-blocked');
  }

  if (
    constraints.minProvenanceTier &&
    !meetsProvenanceTier(model.pricingProvenance?.tier, constraints.minProvenanceTier)
  ) {
    reasons.push('below-provenance-tier');
  }

  if (constraints.excludeReasoningModels && model.isReasoning === true) {
    reasons.push('reasoning-model-excluded');
  }

  return reasons;
}

export interface EvaluatedModel<M extends OptimizerModelInput = OptimizerModelInput> {
  model: M;
  costPerTaskUsd: number;
  monthlyApiUsd: number;
  baseCostPerTaskUsd: number;
  batchDiscountAppliedPercent: number;
  appliedOffPeak: boolean;
  offPeakDiscountAppliedPercent: number;
  appliedLongContext: boolean;
  longContextRatesUndisclosed: boolean;
  cacheWriteRatesUndisclosed: boolean;
  benchmarkScore: number | null;
  benchmarkMetric: BenchmarkMetric | null;
  usedGeneralFallback: boolean;
  costEfficiencyScore: number | null;
  compositeScore: number | null;
  isPareto: boolean;
  /** 예산 상한 대비 여유 금액 (maxMonthlyBudgetUsd - monthlyApiUsd), 예산 상한 없으면 null */
  marginBelowBudgetUsd: number | null;
  /** 품질 하한 대비 여유 점수 (benchmarkScore - minScore), 품질 하한 없으면 null */
  marginAboveQualityFloor: number | null;
}

export interface ExcludedModelInfo<M extends OptimizerModelInput = OptimizerModelInput> {
  model: M;
  reasons: ExclusionReason[];
  costPerTaskUsd: number | null;
  monthlyApiUsd: number | null;
  appliedLongContext: boolean;
  longContextRatesUndisclosed: boolean;
  cacheWriteRatesUndisclosed: boolean;
  benchmarkScore: number | null;
  benchmarkMetric: BenchmarkMetric | null;
  usedGeneralFallback: boolean;
  /** 품질 하한 미달 폭 (양수일수록 더 부족) */
  scoreShortfall: number | null;
  /** 예산 상한 초과 폭 (양수일수록 더 초과) */
  budgetOverageUsd: number | null;
}

export interface InfeasibilityDiagnostic<M extends OptimizerModelInput = OptimizerModelInput> {
  /** 가장 근접했으나 탈락한 후보 모델 (단가·점수가 검증된 후보 기준) */
  closestCandidate: ExcludedModelInfo<M> | null;
  /** 가장 근접한 후보를 탈락시킨 핵심 제약 */
  primaryEliminatingConstraint: ExclusionReason | null;
  /** 사용자에게 표시할 한국어 진단 설명 */
  summary: string;
  /** 제약별 탈락 모델 수 집계 */
  countsByReason: Record<ExclusionReason, number>;
}

export interface PlanComparison<P extends OptimizerPlanInput = OptimizerPlanInput> {
  plan: P;
  apiMonthlyUsd: number;
  /** 크레딧 한도 초과 시 추가 충전 비용까지 합산한 실질 월 구독 비용 */
  planMonthlyUsd: number;
  /** planMonthlyUsd의 별칭 (크레딧 한도 초과 시 추가 충전 비용 포함 실질 월 구독 비용) */
  effectiveMonthlyPlanUsd: number;
  /** 선택된 결제 주기 기준 기본 월 구독료 (월간 또는 연간 월 환산) */
  baseMonthlyPriceUsd: number;
  overageCostUsd: number;
  capExhausted: boolean;
  quotaWarningType: PlanQuotaWarningType;
  usedAnnualRate: boolean;
  /** planMonthlyUsd - apiMonthlyUsd (양수면 API가 저렴, 음수면 구독이 저렴) */
  apiSavingsVsPlanUsd: number;
  subscriptionCheaper: boolean;
  includesPrimaryModel: boolean;
}

export interface OptimizationResult<
  M extends OptimizerModelInput = OptimizerModelInput,
  P extends OptimizerPlanInput = OptimizerPlanInput,
  T extends OptimizerPresetInput = OptimizerPresetInput,
> {
  preset: T;
  isCostOnlyMode: boolean;
  normalizedWeights: { performanceWeight: number; costWeight: number };
  /** 제약 조건을 모두 통과하고 목적 함수 기준으로 정렬된 모델 목록 */
  feasible: EvaluatedModel<M>[];
  /** 최적 추천 모델 (feasible[0] ?? null) */
  recommended: EvaluatedModel<M> | null;
  /** 제약 또는 데이터 미공개로 제외된 모델 목록 (투명 표기용) */
  excluded: ExcludedModelInfo<M>[];
  /** feasible가 비어 있을 때의 원인 진단 */
  infeasibility: InfeasibilityDiagnostic<M> | null;
  /** 추천 모델(있을 경우)과 활성 유료 구독 플랜 비교 */
  planComparisons: PlanComparison<P>[];
  /** 전체 활성 대상 모달리티 모델 수 */
  totalEvaluatedCount: number;
}

export interface TwoTierRoutingInput {
  workload: WorkloadProfile;
  primaryModelId: string;
  fallbackModelId: string;
  /** Primary 모델로 라우팅할 트래픽 비율 (0–1, 예: 0.8 = 80/20) */
  primaryTrafficRatio: number;
  /** 선택적 운영 거버넌스 제약 (미지정 시 workload에 포함된 제약 필드를 자동 참조) */
  constraints?: GovernanceConstraints;
}

export interface TwoTierRoutingResult<
  M extends OptimizerModelInput = OptimizerModelInput,
  P extends OptimizerPlanInput = OptimizerPlanInput,
> {
  primary: M;
  fallback: M;
  primaryTrafficRatio: number;
  fallbackTrafficRatio: number;
  primaryCostPerTaskUsd: number | null;
  fallbackCostPerTaskUsd: number | null;
  primaryMonthlyUsd: number | null;
  fallbackMonthlyUsd: number | null;
  primaryAppliedLongContext: boolean;
  primaryLongContextRatesUndisclosed: boolean;
  primaryCacheWriteRatesUndisclosed: boolean;
  fallbackAppliedLongContext: boolean;
  fallbackLongContextRatesUndisclosed: boolean;
  fallbackCacheWriteRatesUndisclosed: boolean;
  primaryExceedsContextWindow: boolean;
  primaryExceedsMaxOutput: boolean;
  fallbackExceedsContextWindow: boolean;
  fallbackExceedsMaxOutput: boolean;
  hasLimitViolation: boolean;
  primaryPolicyViolations: ExclusionReason[];
  fallbackPolicyViolations: ExclusionReason[];
  sameProviderFallbackViolation: boolean;
  hasPolicyViolation: boolean;
  blendedCostPerTaskUsd: number | null;
  blendedMonthlyUsd: number | null;
  /** 100% Fallback(프론티어 단일) 사용 대비 월간 절감액 (USD) */
  savingsUsd: number | null;
  /** 100% Fallback(프론티어 단일) 사용 대비 절감률 (0–100%) */
  savingsPercent: number | null;
  primaryScore: number | null;
  primaryMetric: BenchmarkMetric | null;
  primaryUsedGeneralFallback: boolean;
  fallbackScore: number | null;
  fallbackMetric: BenchmarkMetric | null;
  fallbackUsedGeneralFallback: boolean;
  blendedScore: number | null;
  planComparisons: PlanComparison<P>[];
}

export { checkModelTokenLimits, isModelFeasibleForTask };
export type { ModelTokenLimitCheck };

function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

export interface EffectiveTaskCost {
  effective: number | null;
  base: number | null;
  discountAppliedPercent: number;
  appliedOffPeak: boolean;
  offPeakDiscountAppliedPercent: number;
  appliedLongContext: boolean;
  longContextRatesUndisclosed: boolean;
  cacheWriteRatesUndisclosed: boolean;
}

function normalizeTaskFromWorkload(workload: WorkloadProfile): TaskCostInput {
  return {
    inputTokens: Math.max(0, Math.floor(workload.inputTokens)),
    cachedInputTokens: Math.max(0, Math.floor(workload.cachedInputTokens)),
    outputTokens: Math.max(0, Math.floor(workload.outputTokens)),
    cacheWriteTokens: Math.max(0, Math.floor(workload.cacheWriteTokens ?? 0)),
    turnsPerRun: Math.max(1, Math.floor(workload.turnsPerRun ?? 1)),
    contextGrowthPerTurn: Math.max(0, Math.floor(workload.contextGrowthPerTurn ?? 0)),
    reasoningTokenMultiplier:
      workload.reasoningTokenMultiplier !== undefined &&
      Number.isFinite(workload.reasoningTokenMultiplier)
        ? Math.max(1, workload.reasoningTokenMultiplier)
        : 1,
  };
}

function buildPresetCostInput(preset: OptimizerPresetInput, workload: WorkloadProfile): PresetCostInput {
  const task = normalizeTaskFromWorkload(workload);
  return {
    modality: preset.modality,
    inputTokens: task.inputTokens,
    cachedInputTokens: task.cachedInputTokens,
    outputTokens: task.outputTokens,
    cacheWriteTokens: task.cacheWriteTokens,
    turnsPerRun: task.turnsPerRun,
    contextGrowthPerTurn: task.contextGrowthPerTurn,
    reasoningTokenMultiplier: task.reasoningTokenMultiplier,
    audioMinutes: workload.audioMinutes ?? preset.audioMinutes ?? null,
    imageCount: workload.imageCount ?? preset.imageCount ?? null,
    videoSeconds: workload.videoSeconds ?? preset.videoSeconds ?? null,
  };
}

export function effectiveCostPerTaskUsd(
  model: OptimizerModelInput,
  task: TaskCostInput,
  useBatchDiscount: boolean,
  preset?: PresetCostInput,
  useOffPeakPricing = false
): EffectiveTaskCost {
  if (preset && preset.modality !== 'text') {
    const base = costPerTaskFromPreset(model, preset);
    if (base === null) {
      return {
        effective: null,
        base: null,
        discountAppliedPercent: 0,
        appliedOffPeak: false,
        offPeakDiscountAppliedPercent: 0,
        appliedLongContext: false,
        longContextRatesUndisclosed: false,
        cacheWriteRatesUndisclosed: false,
      };
    }
    if (!useBatchDiscount) {
      return {
        effective: base,
        base,
        discountAppliedPercent: 0,
        appliedOffPeak: false,
        offPeakDiscountAppliedPercent: 0,
        appliedLongContext: false,
        longContextRatesUndisclosed: false,
        cacheWriteRatesUndisclosed: false,
      };
    }
    const discount = model.officialPricing.batchDiscountPercent ?? null;
    const batch = costPerTaskFromPreset(model, preset, { executionMode: 'batch' });
    if (discount === null || discount <= 0 || batch === null) {
      return {
        effective: base,
        base,
        discountAppliedPercent: 0,
        appliedOffPeak: false,
        offPeakDiscountAppliedPercent: 0,
        appliedLongContext: false,
        longContextRatesUndisclosed: false,
        cacheWriteRatesUndisclosed: false,
      };
    }
    return {
      effective: batch,
      base,
      discountAppliedPercent: discount,
      appliedOffPeak: false,
      offPeakDiscountAppliedPercent: 0,
      appliedLongContext: false,
      longContextRatesUndisclosed: false,
      cacheWriteRatesUndisclosed: false,
    };
  }

  const baseResolved = resolveTaskCost(model, task, {
    executionMode: 'standard',
    pricingWindow: 'standard',
  });
  if (baseResolved.costPerTask === null) {
    return {
      effective: null,
      base: null,
      discountAppliedPercent: 0,
      appliedOffPeak: false,
      offPeakDiscountAppliedPercent: 0,
      appliedLongContext: baseResolved.appliedLongContext,
      longContextRatesUndisclosed: baseResolved.longContextRatesUndisclosed,
      cacheWriteRatesUndisclosed: baseResolved.cacheWriteRatesUndisclosed,
    };
  }
  if (!useBatchDiscount && !useOffPeakPricing) {
    return {
      effective: baseResolved.costPerTask,
      base: baseResolved.costPerTask,
      discountAppliedPercent: 0,
      appliedOffPeak: false,
      offPeakDiscountAppliedPercent: 0,
      appliedLongContext: baseResolved.appliedLongContext,
      longContextRatesUndisclosed: baseResolved.longContextRatesUndisclosed,
      cacheWriteRatesUndisclosed: baseResolved.cacheWriteRatesUndisclosed,
    };
  }
  const effectiveResolved = resolveTaskCost(model, task, {
    executionMode: useBatchDiscount ? 'batch' : 'standard',
    pricingWindow: useOffPeakPricing ? 'off-peak' : 'standard',
  });
  return {
    effective: effectiveResolved.costPerTask,
    base: baseResolved.costPerTask,
    discountAppliedPercent: effectiveResolved.appliedBatchDiscountPercent ?? 0,
    appliedOffPeak: effectiveResolved.appliedOffPeak,
    offPeakDiscountAppliedPercent: effectiveResolved.appliedOffPeakDiscountPercent ?? 0,
    appliedLongContext: effectiveResolved.appliedLongContext,
    longContextRatesUndisclosed: effectiveResolved.longContextRatesUndisclosed,
    cacheWriteRatesUndisclosed: effectiveResolved.cacheWriteRatesUndisclosed,
  };
}

const PLAN_COMPARISON_PRESET: CalculatorPreset = {
  id: 'plan-comparison',
  modality: 'text',
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  audioMinutes: null,
  imageCount: null,
  videoSeconds: null,
};

const EMPTY_PRICED_MODEL_PRICING = {
  inputPer1M: null,
  cachedInputPer1M: null,
  outputPer1M: null,
} as const;

export function compareAgainstPlans<P extends OptimizerPlanInput>(
  apiMonthlyUsd: number,
  plans: P[],
  requiredModelIds?: string | readonly string[],
  billingCycle: BillingCycle = 'monthly'
): PlanComparison<P>[] {
  const normalizedRequiredIds = Array.from(
    new Set(
      (typeof requiredModelIds === 'string'
        ? [requiredModelIds]
        : requiredModelIds ?? []
      ).filter((id) => id.length > 0)
    )
  );
  const hasRequiredModels = normalizedRequiredIds.length > 0;

  return plans
    .filter(
      (p) =>
        p.status === 'active' &&
        resolvePlanBaseMonthlyPrice(p, billingCycle).baseMonthlyPriceUsd > 0
    )
    .map((plan) => {
      const includesAllRequired =
        hasRequiredModels &&
        normalizedRequiredIds.every((id) => plan.includedModelIds.includes(id));
      const modelRef = {
        id: includesAllRequired ? normalizedRequiredIds[0] : '',
        modality: 'text' as const,
        officialPricing: EMPTY_PRICED_MODEL_PRICING,
      };
      const breakeven = breakevenForPlan(
        modelRef,
        plan,
        {
          preset: PLAN_COMPARISON_PRESET,
          monthlyRuns: 1,
          billingCycle,
        },
        apiMonthlyUsd
      );
      const planMonthlyUsd = breakeven.effectiveMonthlyPlanUsd;
      const apiSavingsVsPlanUsd = planMonthlyUsd - apiMonthlyUsd;
      const subscriptionCheaper =
        requiredModelIds !== undefined
          ? includesAllRequired && breakeven.subscriptionCheaper
          : apiMonthlyUsd > planMonthlyUsd;

      return {
        plan,
        apiMonthlyUsd,
        planMonthlyUsd,
        effectiveMonthlyPlanUsd: breakeven.effectiveMonthlyPlanUsd,
        baseMonthlyPriceUsd: breakeven.baseMonthlyPriceUsd,
        overageCostUsd: breakeven.overageCostUsd,
        capExhausted: breakeven.capExhausted,
        quotaWarningType: breakeven.quotaWarningType,
        usedAnnualRate: breakeven.usedAnnualRate,
        apiSavingsVsPlanUsd,
        subscriptionCheaper,
        includesPrimaryModel: includesAllRequired,
      };
    })
    .sort((a, b) => a.planMonthlyUsd - b.planMonthlyUsd || a.plan.id.localeCompare(b.plan.id));
}

export function selectReferencePlanComparison(
  planComparisons: PlanComparison[]
): PlanComparison | null {
  const eligible = planComparisons.filter((p) => p.includesPrimaryModel);
  if (eligible.length === 0) return null;
  return (
    eligible.find((p) => Math.abs(p.planMonthlyUsd - 20) < 0.01) ??
    eligible[0] ??
    null
  );
}

export function selectCheapestIncludedModelForPreset(
  models: Model[],
  plan: Plan | null,
  preset: TaskPreset | undefined
): { model: Model; cost: number } | null {
  if (!plan || !preset) return null;
  const allowedModalities = allowedModalitiesForPreset(preset);
  return (
    models
      .filter(
        (m) =>
          m.status === 'active' &&
          plan.includedModelIds.includes(m.id) &&
          allowedModalities.includes(m.modality)
      )
      .map((m) => ({ model: m, cost: costPerTaskFromPreset(m, preset) }))
      .filter((r): r is { model: Model; cost: number } => r.cost !== null)
      .sort((a, b) => a.cost - b.cost || a.model.name.localeCompare(b.model.name))[0] ?? null
  );
}

const PROVENANCE_TIER_KO_LABELS: Record<PricingProvenanceTier, string> = {
  'first-party-doc': '1차 공식 문서',
  'multi-catalog': '복수 카탈로그 이상',
  'single-catalog': '단일 카탈로그 이상',
  'static-seed': '정적 시드 이상',
};

function buildInfeasibilityDiagnostic<M extends OptimizerModelInput>(
  excluded: ExcludedModelInfo<M>[],
  query: OptimizerQuery
): InfeasibilityDiagnostic<M> {
  const countsByReason: Record<ExclusionReason, number> = {
    'missing-pricing': 0,
    'missing-benchmark': 0,
    'general-fallback': 0,
    'below-quality-floor': 0,
    'above-budget-cap': 0,
    'exceeds-context-window': 0,
    'exceeds-max-output': 0,
    'provider-not-allowed': 0,
    'provider-blocked': 0,
    'below-provenance-tier': 0,
    'reasoning-model-excluded': 0,
  };

  for (const item of excluded) {
    for (const reason of item.reasons) {
      countsByReason[reason] += 1;
    }
  }

  // First prefer candidates with both verified pricing and verified benchmark,
  // falling back to candidates with verified pricing (e.g. non-text budget caps or limit-only exclusions)
  const fullCandidates = excluded.filter(
    (e) => e.monthlyApiUsd !== null && e.benchmarkScore !== null
  );
  const pricedCandidates = excluded.filter((e) => e.monthlyApiUsd !== null);
  const constraintCandidates = fullCandidates.length > 0 ? fullCandidates : pricedCandidates;

  let closestCandidate: ExcludedModelInfo<M> | null = null;
  let primaryEliminatingConstraint: ExclusionReason | null = null;

  if (constraintCandidates.length > 0) {
    // Score closeness by normalized distance to violated constraints
    const scored = constraintCandidates.map((c) => {
      const scoreGap = c.scoreShortfall !== null ? c.scoreShortfall / 100 : 0;
      const budgetGap =
        c.budgetOverageUsd !== null
          ? query.maxMonthlyBudgetUsd && query.maxMonthlyBudgetUsd > 0
            ? c.budgetOverageUsd / query.maxMonthlyBudgetUsd
            : c.budgetOverageUsd
          : 0;
      const fallbackPenalty = c.reasons.includes('general-fallback') ? 0.25 : 0;
      const limitPenalty =
        (c.reasons.includes('exceeds-context-window') ? 0.5 : 0) +
        (c.reasons.includes('exceeds-max-output') ? 0.5 : 0);
      const governancePenalty =
        (c.reasons.includes('provider-not-allowed') ? 0.35 : 0) +
        (c.reasons.includes('provider-blocked') ? 0.35 : 0) +
        (c.reasons.includes('below-provenance-tier') ? 0.3 : 0) +
        (c.reasons.includes('reasoning-model-excluded') ? 0.3 : 0);
      const distance = scoreGap + budgetGap + fallbackPenalty + limitPenalty + governancePenalty;
      return { candidate: c, distance };
    });

    scored.sort(
      (a, b) =>
        a.distance - b.distance ||
        (a.candidate.monthlyApiUsd ?? Number.POSITIVE_INFINITY) -
          (b.candidate.monthlyApiUsd ?? Number.POSITIVE_INFINITY) ||
        a.candidate.model.id.localeCompare(b.candidate.model.id)
    );

    closestCandidate = scored[0].candidate;
    // Choose the most specific constraint that eliminated this closest candidate
    if (closestCandidate.reasons.includes('exceeds-context-window')) {
      primaryEliminatingConstraint = 'exceeds-context-window';
    } else if (closestCandidate.reasons.includes('exceeds-max-output')) {
      primaryEliminatingConstraint = 'exceeds-max-output';
    } else if (closestCandidate.reasons.includes('provider-blocked')) {
      primaryEliminatingConstraint = 'provider-blocked';
    } else if (closestCandidate.reasons.includes('provider-not-allowed')) {
      primaryEliminatingConstraint = 'provider-not-allowed';
    } else if (closestCandidate.reasons.includes('below-provenance-tier')) {
      primaryEliminatingConstraint = 'below-provenance-tier';
    } else if (closestCandidate.reasons.includes('reasoning-model-excluded')) {
      primaryEliminatingConstraint = 'reasoning-model-excluded';
    } else if (
      closestCandidate.reasons.includes('general-fallback') &&
      closestCandidate.reasons.length === 1
    ) {
      primaryEliminatingConstraint = 'general-fallback';
    } else if (
      query.objective === 'max-quality' &&
      closestCandidate.reasons.includes('above-budget-cap')
    ) {
      primaryEliminatingConstraint = 'above-budget-cap';
    } else if (
      query.objective === 'min-cost' &&
      closestCandidate.reasons.includes('below-quality-floor')
    ) {
      primaryEliminatingConstraint = 'below-quality-floor';
    } else if (closestCandidate.reasons.includes('above-budget-cap')) {
      primaryEliminatingConstraint = 'above-budget-cap';
    } else if (closestCandidate.reasons.includes('below-quality-floor')) {
      primaryEliminatingConstraint = 'below-quality-floor';
    } else {
      primaryEliminatingConstraint = closestCandidate.reasons[0] ?? null;
    }
  } else if (excluded.length > 0) {
    closestCandidate = excluded[0];
    primaryEliminatingConstraint = closestCandidate.reasons[0] ?? null;
  }

  let summary = '현재 제약 조건을 모두 만족하는 검증 모델이 없습니다.';
  if (closestCandidate && primaryEliminatingConstraint) {
    const name = closestCandidate.model.name;
    if (primaryEliminatingConstraint === 'exceeds-context-window') {
      const limitText =
        closestCandidate.model.contextWindow !== null
          ? `${closestCandidate.model.contextWindow.toLocaleString()} tok`
          : '미공개';
      summary = `가장 근접한 후보인 ${name}은(는) 최대 컨텍스트 창(${limitText})을 초과해 탈락했습니다.`;
    } else if (primaryEliminatingConstraint === 'exceeds-max-output') {
      const limitText =
        closestCandidate.model.maxOutputTokens !== null
          ? `${closestCandidate.model.maxOutputTokens.toLocaleString()} tok`
          : '미공개';
      summary = `가장 근접한 후보인 ${name}은(는) 최대 출력 토큰 한도(${limitText})를 초과해 탈락했습니다.`;
    } else if (primaryEliminatingConstraint === 'provider-not-allowed') {
      const allowedList = normalizeProviderFilterList(query.allowedProviders).join(', ');
      summary = `가장 근접한 후보인 ${name}(${closestCandidate.model.provider})은(는) 허용 제공사 목록(${allowedList})에 포함되지 않아 탈락했습니다.`;
    } else if (primaryEliminatingConstraint === 'provider-blocked') {
      summary = `가장 근접한 후보인 ${name}(${closestCandidate.model.provider})은(는) 차단 제공사 정책에 의해 제외되었습니다.`;
    } else if (primaryEliminatingConstraint === 'below-provenance-tier') {
      const requiredLabel = query.minProvenanceTier
        ? PROVENANCE_TIER_KO_LABELS[query.minProvenanceTier]
        : '지정 등급';
      summary = `가장 근접한 후보인 ${name}은(는) 최소 단가 신뢰도 기준(${requiredLabel})을 충족하지 못해 탈락했습니다.`;
    } else if (primaryEliminatingConstraint === 'reasoning-model-excluded') {
      summary = `가장 근접한 후보인 ${name}은(는) 추론 모델(isReasoning)이어서 '추론 모델 제외' 정책으로 탈락했습니다.`;
    } else if (primaryEliminatingConstraint === 'above-budget-cap') {
      summary = `가장 근접한 후보인 ${name}은(는) 월 $${(closestCandidate.monthlyApiUsd ?? 0).toFixed(2)}로 예산 상한($${(query.maxMonthlyBudgetUsd ?? 0).toFixed(2)}/월)을 $${(closestCandidate.budgetOverageUsd ?? 0).toFixed(2)} 초과해 탈락했습니다.`;
    } else if (primaryEliminatingConstraint === 'below-quality-floor') {
      summary = `가장 근접한 후보인 ${name}은(는) 벤치마크 ${(closestCandidate.benchmarkScore ?? 0).toFixed(1)}점으로 품질 하한(${(query.minScore ?? 0).toFixed(1)}점)에 ${(closestCandidate.scoreShortfall ?? 0).toFixed(1)}점 미달해 탈락했습니다.`;
    } else if (primaryEliminatingConstraint === 'general-fallback') {
      summary = `가장 근접한 후보인 ${name}은(는) 전용 벤치마크가 없어 종합(general) 대체 점수(${(closestCandidate.benchmarkScore ?? 0).toFixed(1)}점)만 보유해 '전용 벤치마크만' 제약으로 탈락했습니다.`;
    } else if (primaryEliminatingConstraint === 'missing-benchmark') {
      summary = `이 프리셋에 검증된 벤치마크 점수가 확보된 활성 모델이 부족합니다.`;
    } else if (primaryEliminatingConstraint === 'missing-pricing') {
      summary = `이 프리셋에 공식 API 단가가 공개된 활성 모델이 부족합니다.`;
    }
  }

  return {
    closestCandidate,
    primaryEliminatingConstraint,
    summary,
    countsByReason,
  };
}

/**
 * 결정적(deterministic) 클라이언트 측 제약 최적화 솔버.
 * - 활성 모델 중 선택 프리셋의 모달리티에 해당하는 모델만 평가한다.
 * - 공식 단가 또는 벤치마크(텍스트 프리셋)가 null이면 추측하지 않고 excluded에 명시적으로 기록한다.
 * - 텍스트 프리셋은 contextWindow·maxOutputTokens 한도를 검증하며, 비텍스트 프리셋은 네이티브 단가 기준 비용 최적화 모드로 동작한다.
 */
export function solveWorkload<
  M extends OptimizerModelInput,
  P extends OptimizerPlanInput,
  T extends OptimizerPresetInput,
>(
  models: M[],
  plans: P[],
  presets: T[],
  query: OptimizerQuery
): OptimizationResult<M, P, T> {
  const preset = presets.find((p) => p.id === query.presetId) ?? presets[0];
  const isCostOnlyMode = preset.modality !== 'text';
  const allowedModalities = allowedModalitiesForPreset(preset);
  const normalizedWeights = normalizeValueRateWeights({
    performanceWeight: query.performanceWeight,
    costWeight: query.costWeight,
  });

  const task = normalizeTaskFromWorkload(query);
  const presetCostInput = buildPresetCostInput(preset, query);
  const monthlyRuns = Math.max(1, Math.floor(query.monthlyRuns));
  const totalTokens = effectiveTaskTotalTokens(task, false);

  const candidates = models.filter(
    (m) => m.status === 'active' && allowedModalities.includes(m.modality)
  );

  // Pre-compute cost, limits, and intelligence for Pareto calculation over valid models
  const costMap = new Map<string, number | null>();
  const scoreMap = new Map<string, number | null>();
  const evaluatedMeta = new Map<
    string,
    {
      effectiveCost: number | null;
      baseCost: number | null;
      discountAppliedPercent: number;
      appliedOffPeak: boolean;
      offPeakDiscountAppliedPercent: number;
      appliedLongContext: boolean;
      longContextRatesUndisclosed: boolean;
      cacheWriteRatesUndisclosed: boolean;
      exceedsContextWindow: boolean;
      exceedsMaxOutput: boolean;
      governanceReasons: ExclusionReason[];
      monthlyUsd: number | null;
      score: number | null;
      metric: BenchmarkMetric | null;
      usedGeneralFallback: boolean;
    }
  >();

  for (const model of candidates) {
    const costInfo = effectiveCostPerTaskUsd(
      model,
      task,
      query.useBatchDiscount,
      presetCostInput,
      Boolean(query.useOffPeakPricing)
    );
    const limits = checkModelTokenLimits(model, task, preset);
    const governanceReasons = evaluateModelGovernance(model, query);
    const detail = isCostOnlyMode ? null : intelligenceDetailForPreset(model, preset.id);
    const monthlyUsd =
      costInfo.effective !== null ? costInfo.effective * monthlyRuns : null;
    const isDirectDisqualified =
      !isCostOnlyMode &&
      query.directBenchmarkOnly &&
      detail !== null &&
      detail.usedGeneralFallback;
    const isLimitDisqualified = limits.exceedsContextWindow || limits.exceedsMaxOutput;
    const isGovernanceDisqualified = governanceReasons.length > 0;

    evaluatedMeta.set(model.id, {
      effectiveCost: costInfo.effective,
      baseCost: costInfo.base,
      discountAppliedPercent: costInfo.discountAppliedPercent,
      appliedOffPeak: costInfo.appliedOffPeak,
      offPeakDiscountAppliedPercent: costInfo.offPeakDiscountAppliedPercent,
      appliedLongContext: costInfo.appliedLongContext,
      longContextRatesUndisclosed: costInfo.longContextRatesUndisclosed,
      cacheWriteRatesUndisclosed: costInfo.cacheWriteRatesUndisclosed,
      exceedsContextWindow: limits.exceedsContextWindow,
      exceedsMaxOutput: limits.exceedsMaxOutput,
      governanceReasons,
      monthlyUsd,
      score: detail?.score ?? null,
      metric: detail?.metric ?? null,
      usedGeneralFallback: detail?.usedGeneralFallback ?? false,
    });

    const ineligibleForPareto =
      isCostOnlyMode || isDirectDisqualified || isLimitDisqualified || isGovernanceDisqualified;
    costMap.set(model.id, ineligibleForPareto ? null : costInfo.effective);
    scoreMap.set(model.id, ineligibleForPareto ? null : (detail?.score ?? null));
  }

  const paretoMap = isCostOnlyMode
    ? new Map<string, boolean>()
    : markParetoOptimal(
        candidates,
        preset,
        (m) => costMap.get(m.id) ?? null,
        (m) => scoreMap.get(m.id) ?? null
      );

  const feasible: EvaluatedModel<M>[] = [];
  const excluded: ExcludedModelInfo<M>[] = [];

  for (const model of candidates) {
    const meta = evaluatedMeta.get(model.id)!;
    const reasons: ExclusionReason[] = [...meta.governanceReasons];

    if (meta.effectiveCost === null || meta.monthlyUsd === null) {
      reasons.push('missing-pricing');
    }
    if (meta.exceedsContextWindow) {
      reasons.push('exceeds-context-window');
    }
    if (meta.exceedsMaxOutput) {
      reasons.push('exceeds-max-output');
    }

    let scoreShortfall: number | null = null;
    if (!isCostOnlyMode) {
      if (meta.score === null || meta.metric === null) {
        reasons.push('missing-benchmark');
      } else if (query.directBenchmarkOnly && meta.usedGeneralFallback) {
        reasons.push('general-fallback');
      }

      if (query.minScore !== null && meta.score !== null && meta.score < query.minScore) {
        reasons.push('below-quality-floor');
        scoreShortfall = roundTo(query.minScore - meta.score, 2);
      }
    }

    let budgetOverageUsd: number | null = null;
    if (
      query.maxMonthlyBudgetUsd !== null &&
      meta.monthlyUsd !== null &&
      meta.monthlyUsd > query.maxMonthlyBudgetUsd + 1e-9
    ) {
      reasons.push('above-budget-cap');
      budgetOverageUsd = roundTo(meta.monthlyUsd - query.maxMonthlyBudgetUsd, 4);
    }

    if (reasons.length > 0) {
      excluded.push({
        model,
        reasons,
        costPerTaskUsd: meta.effectiveCost,
        monthlyApiUsd: meta.monthlyUsd,
        appliedLongContext: meta.appliedLongContext,
        longContextRatesUndisclosed: meta.longContextRatesUndisclosed,
        cacheWriteRatesUndisclosed: meta.cacheWriteRatesUndisclosed,
        benchmarkScore: meta.score,
        benchmarkMetric: meta.metric,
        usedGeneralFallback: meta.usedGeneralFallback,
        scoreShortfall,
        budgetOverageUsd,
      });
      continue;
    }

    // Feasible model — cost is guaranteed non-null; benchmark is non-null for text presets, null for cost-only non-text presets
    const costEfficiencyScore = isCostOnlyMode
      ? null
      : (computeCostEfficiencyScore(meta.effectiveCost!, totalTokens) ?? 0);
    const compositeScore = isCostOnlyMode
      ? null
      : (computeValueRateScore(meta.score!, meta.effectiveCost!, totalTokens, normalizedWeights) ??
          0);

    feasible.push({
      model,
      costPerTaskUsd: meta.effectiveCost!,
      monthlyApiUsd: meta.monthlyUsd!,
      baseCostPerTaskUsd: meta.baseCost!,
      batchDiscountAppliedPercent: meta.discountAppliedPercent,
      appliedOffPeak: meta.appliedOffPeak,
      offPeakDiscountAppliedPercent: meta.offPeakDiscountAppliedPercent,
      appliedLongContext: meta.appliedLongContext,
      longContextRatesUndisclosed: meta.longContextRatesUndisclosed,
      cacheWriteRatesUndisclosed: meta.cacheWriteRatesUndisclosed,
      benchmarkScore: meta.score,
      benchmarkMetric: meta.metric,
      usedGeneralFallback: meta.usedGeneralFallback,
      costEfficiencyScore,
      compositeScore,
      isPareto: isCostOnlyMode ? false : (paretoMap.get(model.id) ?? false),
      marginBelowBudgetUsd:
        query.maxMonthlyBudgetUsd !== null
          ? Math.max(0, query.maxMonthlyBudgetUsd - meta.monthlyUsd!)
          : null,
      marginAboveQualityFloor:
        !isCostOnlyMode && query.minScore !== null && meta.score !== null
          ? Math.max(0, meta.score - query.minScore)
          : null,
    });
  }

  feasible.sort((a, b) => {
    if (isCostOnlyMode) {
      if (a.monthlyApiUsd !== b.monthlyApiUsd) return a.monthlyApiUsd - b.monthlyApiUsd;
      return a.model.id.localeCompare(b.model.id);
    }
    const scoreA = a.benchmarkScore ?? -1;
    const scoreB = b.benchmarkScore ?? -1;
    const compA = a.compositeScore ?? -1;
    const compB = b.compositeScore ?? -1;
    if (query.objective === 'min-cost') {
      if (a.monthlyApiUsd !== b.monthlyApiUsd) return a.monthlyApiUsd - b.monthlyApiUsd;
      if (scoreA !== scoreB) return scoreB - scoreA;
      if (compA !== compB) return compB - compA;
      return a.model.id.localeCompare(b.model.id);
    }
    if (query.objective === 'max-quality') {
      if (scoreA !== scoreB) return scoreB - scoreA;
      if (a.monthlyApiUsd !== b.monthlyApiUsd) return a.monthlyApiUsd - b.monthlyApiUsd;
      if (compA !== compB) return compB - compA;
      return a.model.id.localeCompare(b.model.id);
    }
    // composite
    if (compA !== compB) return compB - compA;
    if (a.monthlyApiUsd !== b.monthlyApiUsd) return a.monthlyApiUsd - b.monthlyApiUsd;
    if (scoreA !== scoreB) return scoreB - scoreA;
    return a.model.id.localeCompare(b.model.id);
  });

  const recommended = feasible[0] ?? null;
  const infeasibility =
    feasible.length === 0 ? buildInfeasibilityDiagnostic(excluded, query) : null;
  const planComparisons = recommended
    ? compareAgainstPlans(recommended.monthlyApiUsd, plans, recommended.model.id)
    : [];

  return {
    preset,
    isCostOnlyMode,
    normalizedWeights,
    feasible,
    recommended,
    excluded,
    infeasibility,
    planComparisons,
    totalEvaluatedCount: candidates.length,
  };
}

/**
 * 2-티어 라우팅(Primary 경량/저비용 + Fallback 프론티어)의 혼합 비용 및 절감액을 계산한다.
 */
export function evaluateTwoTierRouting<
  M extends OptimizerModelInput,
  P extends OptimizerPlanInput,
  T extends OptimizerPresetInput,
>(
  models: M[],
  plans: P[],
  presets: T[],
  input: TwoTierRoutingInput
): TwoTierRoutingResult<M, P> | null {
  const primary = models.find((m) => m.id === input.primaryModelId);
  const fallback = models.find((m) => m.id === input.fallbackModelId);
  if (!primary || !fallback) return null;

  const preset = presets.find((p) => p.id === input.workload.presetId) ?? presets[0];
  const task = normalizeTaskFromWorkload(input.workload);
  const presetCostInput = buildPresetCostInput(preset, input.workload);
  const monthlyRuns = Math.max(1, Math.floor(input.workload.monthlyRuns));
  const primaryTrafficRatio = Math.max(0, Math.min(1, input.primaryTrafficRatio));
  const fallbackTrafficRatio = roundTo(1 - primaryTrafficRatio, 6);

  const primaryLimits = checkModelTokenLimits(primary, task, preset);
  const fallbackLimits = checkModelTokenLimits(fallback, task, preset);
  const hasLimitViolation =
    primaryLimits.exceedsContextWindow ||
    primaryLimits.exceedsMaxOutput ||
    fallbackLimits.exceedsContextWindow ||
    fallbackLimits.exceedsMaxOutput;

  const effectiveConstraints: GovernanceConstraints | undefined =
    input.constraints ?? (input.workload as GovernanceConstraints);
  const primaryPolicyViolations = evaluateModelGovernance(primary, effectiveConstraints);
  const fallbackPolicyViolations = evaluateModelGovernance(fallback, effectiveConstraints);
  const primaryCanonicalProvider = normalizeProviderName(primary.provider) ?? primary.provider;
  const fallbackCanonicalProvider = normalizeProviderName(fallback.provider) ?? fallback.provider;
  const sameProviderFallbackViolation =
    Boolean(effectiveConstraints?.requireDistinctFallbackProvider) &&
    primaryCanonicalProvider === fallbackCanonicalProvider;
  const hasPolicyViolation =
    primaryPolicyViolations.length > 0 ||
    fallbackPolicyViolations.length > 0 ||
    sameProviderFallbackViolation;

  const primaryCost = effectiveCostPerTaskUsd(
    primary,
    task,
    input.workload.useBatchDiscount,
    presetCostInput,
    Boolean(input.workload.useOffPeakPricing)
  );
  const fallbackCost = effectiveCostPerTaskUsd(
    fallback,
    task,
    input.workload.useBatchDiscount,
    presetCostInput,
    Boolean(input.workload.useOffPeakPricing)
  );

  const primaryMonthlyUsd =
    primaryCost.effective !== null ? primaryCost.effective * monthlyRuns : null;
  const fallbackMonthlyUsd =
    fallbackCost.effective !== null ? fallbackCost.effective * monthlyRuns : null;

  const blendedCostPerTaskUsd =
    !hasLimitViolation && primaryCost.effective !== null && fallbackCost.effective !== null
      ? primaryTrafficRatio * primaryCost.effective +
        fallbackTrafficRatio * fallbackCost.effective
      : null;

  const blendedMonthlyUsd =
    !hasLimitViolation && primaryMonthlyUsd !== null && fallbackMonthlyUsd !== null
      ? primaryTrafficRatio * primaryMonthlyUsd +
        fallbackTrafficRatio * fallbackMonthlyUsd
      : null;

  const savingsUsd =
    !hasLimitViolation && blendedMonthlyUsd !== null && fallbackMonthlyUsd !== null
      ? fallbackMonthlyUsd - blendedMonthlyUsd
      : null;

  const savingsPercent =
    !hasLimitViolation &&
    savingsUsd !== null &&
    fallbackMonthlyUsd !== null &&
    fallbackMonthlyUsd > 0
      ? (savingsUsd / fallbackMonthlyUsd) * 100
      : null;

  const primaryIntel = intelligenceDetailForPreset(primary, preset.id);
  const fallbackIntel = intelligenceDetailForPreset(fallback, preset.id);

  const blendedScore =
    !hasLimitViolation && primaryIntel && fallbackIntel
      ? roundTo(
          primaryTrafficRatio * primaryIntel.score +
            fallbackTrafficRatio * fallbackIntel.score,
          1
        )
      : null;

  const planComparisons =
    !hasLimitViolation && blendedMonthlyUsd !== null
      ? compareAgainstPlans(blendedMonthlyUsd, plans, [primary.id, fallback.id])
      : [];

  return {
    primary,
    fallback,
    primaryTrafficRatio,
    fallbackTrafficRatio,
    primaryCostPerTaskUsd: primaryCost.effective,
    fallbackCostPerTaskUsd: fallbackCost.effective,
    primaryMonthlyUsd,
    fallbackMonthlyUsd,
    primaryAppliedLongContext: primaryCost.appliedLongContext,
    primaryLongContextRatesUndisclosed: primaryCost.longContextRatesUndisclosed,
    primaryCacheWriteRatesUndisclosed: primaryCost.cacheWriteRatesUndisclosed,
    fallbackAppliedLongContext: fallbackCost.appliedLongContext,
    fallbackLongContextRatesUndisclosed: fallbackCost.longContextRatesUndisclosed,
    fallbackCacheWriteRatesUndisclosed: fallbackCost.cacheWriteRatesUndisclosed,
    primaryExceedsContextWindow: primaryLimits.exceedsContextWindow,
    primaryExceedsMaxOutput: primaryLimits.exceedsMaxOutput,
    fallbackExceedsContextWindow: fallbackLimits.exceedsContextWindow,
    fallbackExceedsMaxOutput: fallbackLimits.exceedsMaxOutput,
    hasLimitViolation,
    primaryPolicyViolations,
    fallbackPolicyViolations,
    sameProviderFallbackViolation,
    hasPolicyViolation,
    blendedCostPerTaskUsd,
    blendedMonthlyUsd,
    savingsUsd,
    savingsPercent,
    primaryScore: primaryIntel?.score ?? null,
    primaryMetric: primaryIntel?.metric ?? null,
    primaryUsedGeneralFallback: primaryIntel?.usedGeneralFallback ?? false,
    fallbackScore: fallbackIntel?.score ?? null,
    fallbackMetric: fallbackIntel?.metric ?? null,
    fallbackUsedGeneralFallback: fallbackIntel?.usedGeneralFallback ?? false,
    blendedScore,
    planComparisons,
  };
}

export interface PortfolioWorkloadInput extends WorkloadProfile {
  id: string;
  label?: string;
  /** 워크로드별 최소 벤치마크 품질 하한 (0–100, null이면 비활성) */
  minScore: number | null;
  /** 전용 벤치마크만 허용 (미지정 시 텍스트 프리셋은 true, 비텍스트는 false) */
  directBenchmarkOnly?: boolean;
  /** 포트폴리오 품질/가성비 최적화 시 상대 가중치 (기본값 1) */
  weight?: number;
}

export interface PortfolioQuery extends Omit<GovernanceConstraints, 'requireDistinctFallbackProvider'> {
  workloads: PortfolioWorkloadInput[];
  objective: OptimizationObjective;
  /** 전체 워크로드 합산 월간 API 예산 상한 (USD, null이면 무제한) */
  sharedMonthlyBudgetUsd: number | null;
  /** 종합 가성비 점수에서 성능 가중치 (0–1, 기본값 0.65) */
  performanceWeight?: number;
  /** 종합 가성비 점수에서 비용 가중치 (0–1, 미지정 시 1 - performanceWeight) */
  costWeight?: number;
  billingCycle?: BillingCycle;
}

export interface PortfolioWorkloadAllocation<
  M extends OptimizerModelInput = OptimizerModelInput,
  P extends OptimizerPlanInput = OptimizerPlanInput,
  T extends OptimizerPresetInput = OptimizerPresetInput,
> {
  workload: PortfolioWorkloadInput;
  label: string;
  preset: T;
  weight: number;
  selected: EvaluatedModel<M> | null;
  minCostCandidate: EvaluatedModel<M> | null;
  solverResult: OptimizationResult<M, P, T>;
}

export interface PortfolioResult<
  M extends OptimizerModelInput = OptimizerModelInput,
  P extends OptimizerPlanInput = OptimizerPlanInput,
  T extends OptimizerPresetInput = OptimizerPresetInput,
> {
  feasible: boolean;
  allocations: PortfolioWorkloadAllocation<M, P, T>[];
  totalMonthlyApiUsd: number | null;
  minPossibleTotalMonthlyUsd: number | null;
  sharedMonthlyBudgetUsd: number | null;
  marginBelowBudgetUsd: number | null;
  budgetShortfallUsd: number | null;
  weightedAverageScore: number | null;
  infeasibilityReason: 'empty-portfolio' | 'workload-infeasible' | 'shared-budget-exceeded' | null;
  infeasibilitySummary: string | null;
  planComparisons: PortfolioPlanComparison<P>[];
}

function portfolioCandidateUtility<M extends OptimizerModelInput>(
  candidate: EvaluatedModel<M>,
  objective: OptimizationObjective,
  weight: number
): number {
  if (objective === 'min-cost') return 0;
  if (objective === 'max-quality') {
    return weight * (candidate.benchmarkScore ?? 0);
  }
  return weight * (candidate.compositeScore ?? 0);
}

/**
 * 결정적(deterministic) 멀티 워크로드 포트폴리오 최적화 솔버.
 * - 각 워크로드에 공유 거버넌스 제약 및 개별 품질 하한을 적용해 후보군을 산출한다.
 * - 공유 월 예산 상한(sharedMonthlyBudgetUsd)이 있으면 각 워크로드 최저가 베이스라인에서 시작해
 *   달러당 가중 효용 증가폭(marginal utility per dollar)이 가장 큰 업그레이드를 결정적으로 배분한다.
 * - 합산 포트폴리오 API 지출을 공유 크레딧 한도가 반영된 구독 플랜과 비교한다.
 */
export function solvePortfolio<
  M extends OptimizerModelInput,
  P extends OptimizerPlanInput,
  T extends OptimizerPresetInput,
>(
  models: M[],
  plans: P[],
  presets: T[],
  query: PortfolioQuery
): PortfolioResult<M, P, T> {
  if (query.workloads.length === 0) {
    return {
      feasible: false,
      allocations: [],
      totalMonthlyApiUsd: null,
      minPossibleTotalMonthlyUsd: null,
      sharedMonthlyBudgetUsd: query.sharedMonthlyBudgetUsd,
      marginBelowBudgetUsd: null,
      budgetShortfallUsd: null,
      weightedAverageScore: null,
      infeasibilityReason: 'empty-portfolio',
      infeasibilitySummary: '포트폴리오에 최소 1개 이상의 워크로드를 추가해야 합니다.',
      planComparisons: [],
    };
  }

  const perWorkload = query.workloads.map((workload) => {
    const preset = presets.find((p) => p.id === workload.presetId) ?? presets[0];
    const isText = preset.modality === 'text';
    const subQuery: OptimizerQuery = {
      ...workload,
      presetId: preset.id,
      objective: query.objective,
      minScore: isText ? workload.minScore : null,
      maxMonthlyBudgetUsd: null,
      directBenchmarkOnly: workload.directBenchmarkOnly ?? isText,
      allowedProviders: query.allowedProviders,
      blockedProviders: query.blockedProviders,
      minProvenanceTier: query.minProvenanceTier,
      excludeReasoningModels: query.excludeReasoningModels,
      performanceWeight: query.performanceWeight,
      costWeight: query.costWeight,
    };
    const solverResult = solveWorkload(models, plans, presets, subQuery);
    const byMinCost = [...solverResult.feasible].sort((a, b) => {
      if (a.monthlyApiUsd !== b.monthlyApiUsd) return a.monthlyApiUsd - b.monthlyApiUsd;
      const sa = a.benchmarkScore ?? -1;
      const sb = b.benchmarkScore ?? -1;
      if (sa !== sb) return sb - sa;
      return a.model.id.localeCompare(b.model.id);
    });
    const weight =
      workload.weight !== undefined && Number.isFinite(workload.weight) && workload.weight > 0
        ? workload.weight
        : 1;
    return {
      workload,
      label: workload.label?.trim() || preset.label,
      preset,
      weight,
      solverResult,
      minCostCandidate: byMinCost[0] ?? null,
    };
  });

  const infeasibleWorkloads = perWorkload.filter((item) => item.minCostCandidate === null);
  if (infeasibleWorkloads.length > 0) {
    const names = infeasibleWorkloads.map((w) => w.label).join(', ');
    const firstSummary = infeasibleWorkloads[0].solverResult.infeasibility?.summary;
    return {
      feasible: false,
      allocations: perWorkload.map((item) => ({
        workload: item.workload,
        label: item.label,
        preset: item.preset,
        weight: item.weight,
        selected: item.solverResult.recommended,
        minCostCandidate: item.minCostCandidate,
        solverResult: item.solverResult,
      })),
      totalMonthlyApiUsd: null,
      minPossibleTotalMonthlyUsd: null,
      sharedMonthlyBudgetUsd: query.sharedMonthlyBudgetUsd,
      marginBelowBudgetUsd: null,
      budgetShortfallUsd: null,
      weightedAverageScore: null,
      infeasibilityReason: 'workload-infeasible',
      infeasibilitySummary: `${names} 워크로드의 제약 조건을 충족하는 모델이 없습니다.${firstSummary ? ` (${firstSummary})` : ''}`,
      planComparisons: [],
    };
  }

  const minPossibleTotalMonthlyUsd = roundTo(
    perWorkload.reduce((sum, item) => sum + (item.minCostCandidate?.monthlyApiUsd ?? 0), 0),
    6
  );

  if (
    query.sharedMonthlyBudgetUsd !== null &&
    minPossibleTotalMonthlyUsd > query.sharedMonthlyBudgetUsd + 1e-9
  ) {
    const budgetShortfallUsd = roundTo(
      minPossibleTotalMonthlyUsd - query.sharedMonthlyBudgetUsd,
      4
    );
    const minAllocations = perWorkload.map((item) => ({
      workload: item.workload,
      label: item.label,
      preset: item.preset,
      weight: item.weight,
      selected: item.minCostCandidate,
      minCostCandidate: item.minCostCandidate,
      solverResult: item.solverResult,
    }));
    const planComparisons = comparePortfolioAgainstPlans(
      minAllocations.map((a) => ({
        workloadId: a.workload.id,
        modelId: a.selected!.model.id,
        monthlyApiUsd: a.selected!.monthlyApiUsd,
      })),
      plans,
      { billingCycle: query.billingCycle }
    );
    return {
      feasible: false,
      allocations: minAllocations,
      totalMonthlyApiUsd: minPossibleTotalMonthlyUsd,
      minPossibleTotalMonthlyUsd,
      sharedMonthlyBudgetUsd: query.sharedMonthlyBudgetUsd,
      marginBelowBudgetUsd: null,
      budgetShortfallUsd,
      weightedAverageScore: null,
      infeasibilityReason: 'shared-budget-exceeded',
      infeasibilitySummary: `모든 워크로드에 최저가 충족 모델을 배정해도 월 $${minPossibleTotalMonthlyUsd.toFixed(2)}가 필요해 공유 예산 상한($${query.sharedMonthlyBudgetUsd.toFixed(2)}/월)을 $${budgetShortfallUsd.toFixed(2)} 초과합니다.`,
      planComparisons,
    };
  }

  // Choose optimal model per workload
  const selectedByIndex: EvaluatedModel<M>[] = perWorkload.map((item) => {
    if (query.objective === 'min-cost') {
      return item.minCostCandidate!;
    }
    if (query.sharedMonthlyBudgetUsd === null) {
      return item.solverResult.recommended!;
    }
    return item.minCostCandidate!;
  });

  if (query.sharedMonthlyBudgetUsd !== null && query.objective !== 'min-cost') {
    let spent = selectedByIndex.reduce((sum, c) => sum + c.monthlyApiUsd, 0);
    const budget = query.sharedMonthlyBudgetUsd;

    // Build undominated upgrade ladders per workload (sorted by cost ascending, strictly increasing utility)
    const ladders = perWorkload.map((item, idx) => {
      const sorted = [...item.solverResult.feasible].sort((a, b) => {
        if (a.monthlyApiUsd !== b.monthlyApiUsd) return a.monthlyApiUsd - b.monthlyApiUsd;
        const ua = portfolioCandidateUtility(a, query.objective, item.weight);
        const ub = portfolioCandidateUtility(b, query.objective, item.weight);
        if (ua !== ub) return ub - ua;
        return a.model.id.localeCompare(b.model.id);
      });
      const ladder: EvaluatedModel<M>[] = [];
      let bestUtil = -1;
      for (const candidate of sorted) {
        const util = portfolioCandidateUtility(candidate, query.objective, item.weight);
        if (ladder.length === 0 || util > bestUtil + 1e-9) {
          ladder.push(candidate);
          bestUtil = util;
        }
      }
      // Ensure starting selection is on the ladder's first element
      if (ladder.length > 0) {
        selectedByIndex[idx] = ladder[0];
      }
      return ladder;
    });

    spent = selectedByIndex.reduce((sum, c) => sum + c.monthlyApiUsd, 0);

    // Greedy deterministic marginal utility-per-dollar upgrade loop
    for (let guard = 0; guard < 1000; guard += 1) {
      const remaining = budget - spent;
      let bestMove: {
        workloadIdx: number;
        candidate: EvaluatedModel<M>;
        deltaCost: number;
        deltaUtility: number;
        ratio: number;
      } | null = null;

      for (let i = 0; i < perWorkload.length; i += 1) {
        const current = selectedByIndex[i];
        const currentUtil = portfolioCandidateUtility(
          current,
          query.objective,
          perWorkload[i].weight
        );
        for (const candidate of ladders[i]) {
          if (candidate.model.id === current.model.id) continue;
          const deltaCost = candidate.monthlyApiUsd - current.monthlyApiUsd;
          const deltaUtility =
            portfolioCandidateUtility(candidate, query.objective, perWorkload[i].weight) -
            currentUtil;
          if (deltaUtility <= 1e-9) continue;
          if (deltaCost > remaining + 1e-9) continue;
          const ratio =
            deltaCost <= 1e-9 ? Number.POSITIVE_INFINITY : deltaUtility / deltaCost;

          if (
            !bestMove ||
            ratio > bestMove.ratio + 1e-12 ||
            (Math.abs(ratio - bestMove.ratio) <= 1e-12 &&
              (deltaUtility > bestMove.deltaUtility + 1e-9 ||
                (Math.abs(deltaUtility - bestMove.deltaUtility) <= 1e-9 &&
                  (deltaCost < bestMove.deltaCost - 1e-9 ||
                    (Math.abs(deltaCost - bestMove.deltaCost) <= 1e-9 &&
                      (perWorkload[i].workload.id.localeCompare(
                        perWorkload[bestMove.workloadIdx].workload.id
                      ) < 0 ||
                        (perWorkload[i].workload.id ===
                          perWorkload[bestMove.workloadIdx].workload.id &&
                          candidate.model.id.localeCompare(bestMove.candidate.model.id) < 0)))))))
          ) {
            bestMove = {
              workloadIdx: i,
              candidate,
              deltaCost,
              deltaUtility,
              ratio,
            };
          }
        }
      }

      if (!bestMove) break;
      selectedByIndex[bestMove.workloadIdx] = bestMove.candidate;
      spent = selectedByIndex.reduce((sum, c) => sum + c.monthlyApiUsd, 0);
    }
  }

  const allocations: PortfolioWorkloadAllocation<M, P, T>[] = perWorkload.map((item, idx) => ({
    workload: item.workload,
    label: item.label,
    preset: item.preset,
    weight: item.weight,
    selected: selectedByIndex[idx],
    minCostCandidate: item.minCostCandidate,
    solverResult: item.solverResult,
  }));

  const totalMonthlyApiUsd = roundTo(
    allocations.reduce((sum, a) => sum + (a.selected?.monthlyApiUsd ?? 0), 0),
    6
  );

  let weightedScoreNumerator = 0;
  let weightedScoreDenominator = 0;
  for (const a of allocations) {
    if (a.selected?.benchmarkScore !== null && a.selected?.benchmarkScore !== undefined) {
      weightedScoreNumerator += a.weight * a.selected.benchmarkScore;
      weightedScoreDenominator += a.weight;
    }
  }
  const weightedAverageScore =
    weightedScoreDenominator > 0
      ? roundTo(weightedScoreNumerator / weightedScoreDenominator, 1)
      : null;

  const planComparisons = comparePortfolioAgainstPlans(
    allocations.map((a) => ({
      workloadId: a.workload.id,
      modelId: a.selected!.model.id,
      monthlyApiUsd: a.selected!.monthlyApiUsd,
    })),
    plans,
    { billingCycle: query.billingCycle }
  );

  return {
    feasible: true,
    allocations,
    totalMonthlyApiUsd,
    minPossibleTotalMonthlyUsd,
    sharedMonthlyBudgetUsd: query.sharedMonthlyBudgetUsd,
    marginBelowBudgetUsd:
      query.sharedMonthlyBudgetUsd !== null
        ? Math.max(0, roundTo(query.sharedMonthlyBudgetUsd - totalMonthlyApiUsd, 4))
        : null,
    budgetShortfallUsd: null,
    weightedAverageScore,
    infeasibilityReason: null,
    infeasibilitySummary: null,
    planComparisons,
  };
}

/**
 * 선택된 단일 모델, 2-티어 라우팅 또는 포트폴리오 결과를 버전 관리되는 정책 JSON으로 생성한다.
 */
export function buildRoutingPolicy(params: {
  query: OptimizerQuery;
  mode: 'single' | 'two-tier' | 'portfolio';
  singleCandidate?: EvaluatedModel | null;
  twoTierResult?: TwoTierRoutingResult | null;
  portfolioResult?: PortfolioResult | null;
  generatedAt?: string;
}): RoutingPolicy | null {
  const { query, mode, singleCandidate, twoTierResult, portfolioResult } = params;
  const generatedAt = params.generatedAt ?? new Date().toISOString();
  const normalizedWeights = normalizeValueRateWeights({
    performanceWeight: query.performanceWeight,
    costWeight: query.costWeight,
  });

  const normalizedTask = normalizeTaskFromWorkload(query);
  const workload: RoutingPolicy['workload'] = {
    presetId: query.presetId,
    inputTokens: normalizedTask.inputTokens,
    cachedInputTokens: normalizedTask.cachedInputTokens,
    outputTokens: normalizedTask.outputTokens,
    cacheWriteTokens: normalizedTask.cacheWriteTokens ?? 0,
    turnsPerRun: normalizedTask.turnsPerRun ?? 1,
    contextGrowthPerTurn: normalizedTask.contextGrowthPerTurn ?? 0,
    reasoningTokenMultiplier: roundTo(normalizedTask.reasoningTokenMultiplier ?? 1, 2),
    ...(query.audioMinutes != null && query.audioMinutes > 0
      ? { audioMinutes: query.audioMinutes }
      : {}),
    ...(query.imageCount != null && query.imageCount > 0
      ? { imageCount: Math.floor(query.imageCount) }
      : {}),
    ...(query.videoSeconds != null && query.videoSeconds > 0
      ? { videoSeconds: query.videoSeconds }
      : {}),
    monthlyRuns: Math.max(1, Math.floor(query.monthlyRuns)),
    useBatchDiscount: query.useBatchDiscount,
    useOffPeakPricing: Boolean(query.useOffPeakPricing),
  };

  const allowedProviders = normalizeProviderFilterList(query.allowedProviders);
  const blockedProviders = normalizeProviderFilterList(query.blockedProviders);

  const constraints: RoutingPolicy['constraints'] = {
    objective: query.objective,
    minScore: query.minScore,
    maxMonthlyBudgetUsd: query.maxMonthlyBudgetUsd,
    directBenchmarkOnly: query.directBenchmarkOnly,
    performanceWeight: roundTo(normalizedWeights.performanceWeight, 4),
    costWeight: roundTo(normalizedWeights.costWeight, 4),
    ...(allowedProviders.length > 0 ? { allowedProviders } : {}),
    ...(blockedProviders.length > 0 ? { blockedProviders } : {}),
    ...(query.minProvenanceTier ? { minProvenanceTier: query.minProvenanceTier } : {}),
    ...(query.excludeReasoningModels ? { excludeReasoningModels: true } : {}),
    ...(query.requireDistinctFallbackProvider ? { requireDistinctFallbackProvider: true } : {}),
  };

  if (mode === 'portfolio') {
    if (
      !portfolioResult ||
      !portfolioResult.feasible ||
      portfolioResult.allocations.length === 0 ||
      portfolioResult.totalMonthlyApiUsd === null
    ) {
      return null;
    }

    const portfolioWorkloads: RoutingPolicyPortfolioAllocation[] = [];
    for (const item of portfolioResult.allocations) {
      if (!item.selected) return null;
      portfolioWorkloads.push({
        workloadId: item.workload.id,
        presetId: item.preset.id,
        label: item.label,
        monthlyRuns: Math.max(1, Math.floor(item.workload.monthlyRuns)),
        minScore: item.workload.minScore,
        weight: roundTo(item.weight, 4),
        useBatchDiscount: item.workload.useBatchDiscount,
        endpoint: {
          modelId: item.selected.model.id,
          apiModelId: item.selected.model.apiModelId,
          modelName: item.selected.model.name,
          provider: item.selected.model.provider,
          trafficRatio: 1,
          costPerTaskUsd: roundTo(item.selected.costPerTaskUsd, 6),
          estimatedMonthlyUsd: roundTo(item.selected.monthlyApiUsd, 4),
          benchmarkScore: item.selected.benchmarkScore,
          benchmarkMetric: item.selected.benchmarkMetric,
          usedGeneralFallback: item.selected.usedGeneralFallback,
        },
      });
    }

    const lead = [...portfolioWorkloads].sort(
      (a, b) => b.endpoint.estimatedMonthlyUsd - a.endpoint.estimatedMonthlyUsd
    )[0];
    const totalRuns = portfolioWorkloads.reduce((sum, w) => sum + w.monthlyRuns, 0);

    return {
      schemaVersion: '1.0.0',
      generatedAt,
      workload: {
        ...workload,
        presetId: lead.presetId,
        monthlyRuns: Math.max(1, totalRuns),
      },
      constraints: {
        ...constraints,
        maxMonthlyBudgetUsd: portfolioResult.sharedMonthlyBudgetUsd,
      },
      mode: 'portfolio',
      primary: lead.endpoint,
      fallback: null,
      portfolio: {
        sharedMonthlyBudgetUsd: portfolioResult.sharedMonthlyBudgetUsd,
        totalMonthlyApiUsd: roundTo(portfolioResult.totalMonthlyApiUsd, 4),
        workloads: portfolioWorkloads,
      },
      summary: {
        blendedCostPerTaskUsd: roundTo(
          portfolioResult.totalMonthlyApiUsd / Math.max(1, totalRuns),
          6
        ),
        blendedMonthlyUsd: roundTo(portfolioResult.totalMonthlyApiUsd, 4),
        singleFallbackMonthlyUsd: null,
        savingsUsd: null,
        savingsPercent: null,
      },
    };
  }

  if (mode === 'single') {
    if (!singleCandidate) return null;
    const candidate: RoutingPolicy = {
      schemaVersion: '1.0.0',
      generatedAt,
      workload,
      constraints,
      mode: 'single',
      primary: {
        modelId: singleCandidate.model.id,
        apiModelId: singleCandidate.model.apiModelId,
        modelName: singleCandidate.model.name,
        provider: singleCandidate.model.provider,
        trafficRatio: 1,
        costPerTaskUsd: roundTo(singleCandidate.costPerTaskUsd, 6),
        estimatedMonthlyUsd: roundTo(singleCandidate.monthlyApiUsd, 4),
        benchmarkScore: singleCandidate.benchmarkScore,
        benchmarkMetric: singleCandidate.benchmarkMetric,
        usedGeneralFallback: singleCandidate.usedGeneralFallback,
      },
      fallback: null,
      summary: {
        blendedCostPerTaskUsd: roundTo(singleCandidate.costPerTaskUsd, 6),
        blendedMonthlyUsd: roundTo(singleCandidate.monthlyApiUsd, 4),
        singleFallbackMonthlyUsd: null,
        savingsUsd: null,
        savingsPercent: null,
      },
    };
    return candidate;
  }

  if (
    !twoTierResult ||
    twoTierResult.hasLimitViolation ||
    twoTierResult.hasPolicyViolation ||
    twoTierResult.primaryCostPerTaskUsd === null ||
    twoTierResult.fallbackCostPerTaskUsd === null ||
    twoTierResult.primaryMonthlyUsd === null ||
    twoTierResult.fallbackMonthlyUsd === null ||
    twoTierResult.blendedCostPerTaskUsd === null ||
    twoTierResult.blendedMonthlyUsd === null
  ) {
    return null;
  }

  const twoTierPolicy: RoutingPolicy = {
    schemaVersion: '1.0.0',
    generatedAt,
    workload,
    constraints,
    mode: 'two-tier',
    primary: {
      modelId: twoTierResult.primary.id,
      apiModelId: twoTierResult.primary.apiModelId,
      modelName: twoTierResult.primary.name,
      provider: twoTierResult.primary.provider,
      trafficRatio: roundTo(twoTierResult.primaryTrafficRatio, 4),
      costPerTaskUsd: roundTo(twoTierResult.primaryCostPerTaskUsd, 6),
      estimatedMonthlyUsd: roundTo(twoTierResult.primaryMonthlyUsd, 4),
      benchmarkScore: twoTierResult.primaryScore,
      benchmarkMetric: twoTierResult.primaryMetric,
      usedGeneralFallback: twoTierResult.primaryUsedGeneralFallback,
    },
    fallback: {
      modelId: twoTierResult.fallback.id,
      apiModelId: twoTierResult.fallback.apiModelId,
      modelName: twoTierResult.fallback.name,
      provider: twoTierResult.fallback.provider,
      trafficRatio: roundTo(twoTierResult.fallbackTrafficRatio, 4),
      costPerTaskUsd: roundTo(twoTierResult.fallbackCostPerTaskUsd, 6),
      estimatedMonthlyUsd: roundTo(twoTierResult.fallbackMonthlyUsd, 4),
      benchmarkScore: twoTierResult.fallbackScore,
      benchmarkMetric: twoTierResult.fallbackMetric,
      usedGeneralFallback: twoTierResult.fallbackUsedGeneralFallback,
    },
    summary: {
      blendedCostPerTaskUsd: roundTo(twoTierResult.blendedCostPerTaskUsd, 6),
      blendedMonthlyUsd: roundTo(twoTierResult.blendedMonthlyUsd, 4),
      singleFallbackMonthlyUsd: roundTo(twoTierResult.fallbackMonthlyUsd, 4),
      savingsUsd:
        twoTierResult.savingsUsd !== null ? roundTo(twoTierResult.savingsUsd, 4) : null,
      savingsPercent:
        twoTierResult.savingsPercent !== null
          ? roundTo(twoTierResult.savingsPercent, 2)
          : null,
    },
  };

  return twoTierPolicy;
}

/**
 * 동기식 게이트웨이(LiteLLM, OpenRouter, Portkey) 내보내기용 실시간 단가 정책을 생성한다.
 * 옵티마이저에서 배치 할인(useBatchDiscount=true)이 켜져 있어도 선택된 동일 모델/페어에 대해
 * 표준 실시간 API 단가(useBatchDiscount=false)로 재계산한 정책을 반환한다.
 */
export function buildRealtimeRoutingPolicy<
  M extends OptimizerModelInput,
  P extends OptimizerPlanInput,
  T extends OptimizerPresetInput,
>(params: {
  models: M[];
  plans: P[];
  presets: T[];
  query: OptimizerQuery;
  mode: 'single' | 'two-tier';
  singleCandidate?: EvaluatedModel<M> | null;
  twoTierResult?: TwoTierRoutingResult<M, P> | null;
  generatedAt?: string;
}): RoutingPolicy | null {
  const { models, plans, presets, query, mode, singleCandidate, twoTierResult, generatedAt } =
    params;

  if (!query.useBatchDiscount) {
    return buildRoutingPolicy({
      query,
      mode,
      singleCandidate,
      twoTierResult,
      generatedAt,
    });
  }

  const realtimeQuery: OptimizerQuery = {
    ...query,
    useBatchDiscount: false,
  };

  if (mode === 'two-tier') {
    if (!twoTierResult) return null;
    const realtimeTwoTier = evaluateTwoTierRouting(models, plans, presets, {
      workload: realtimeQuery,
      primaryModelId: twoTierResult.primary.id,
      fallbackModelId: twoTierResult.fallback.id,
      primaryTrafficRatio: twoTierResult.primaryTrafficRatio,
    });
    return buildRoutingPolicy({
      query: realtimeQuery,
      mode: 'two-tier',
      twoTierResult: realtimeTwoTier,
      generatedAt,
    });
  }

  if (!singleCandidate) return null;
  const preset = presets.find((p) => p.id === realtimeQuery.presetId) ?? presets[0];
  const task: TaskCostInput = {
    inputTokens: Math.max(0, Math.floor(realtimeQuery.inputTokens)),
    cachedInputTokens: Math.max(0, Math.floor(realtimeQuery.cachedInputTokens)),
    outputTokens: Math.max(0, Math.floor(realtimeQuery.outputTokens)),
  };
  const presetCostInput = buildPresetCostInput(preset, realtimeQuery);
  const monthlyRuns = Math.max(1, Math.floor(realtimeQuery.monthlyRuns));
  const realtimeCost = effectiveCostPerTaskUsd(
    singleCandidate.model,
    task,
    false,
    presetCostInput
  );
  if (realtimeCost.effective === null) return null;

  const realtimeSingleCandidate: EvaluatedModel<M> = {
    ...singleCandidate,
    costPerTaskUsd: realtimeCost.effective,
    monthlyApiUsd: realtimeCost.effective * monthlyRuns,
  };

  return buildRoutingPolicy({
    query: realtimeQuery,
    mode: 'single',
    singleCandidate: realtimeSingleCandidate,
    generatedAt,
  });
}

export interface OptimizerUrlState {
  query: OptimizerQuery;
  routingEnabled: boolean;
  primaryModelId: string;
  fallbackModelId: string;
  primaryTrafficRatio: number;
}

export function createDefaultOptimizerQuery(preset: OptimizerPresetInput): OptimizerQuery {
  const isText = preset.modality === 'text';
  return {
    presetId: preset.id,
    inputTokens: preset.inputTokens,
    cachedInputTokens: preset.cachedInputTokens,
    outputTokens: preset.outputTokens,
    cacheWriteTokens: preset.cacheWriteTokens ?? 0,
    turnsPerRun: preset.turnsPerRun ?? 1,
    contextGrowthPerTurn: preset.contextGrowthPerTurn ?? 0,
    reasoningTokenMultiplier: preset.reasoningTokenMultiplier ?? 1,
    audioMinutes: preset.audioMinutes ?? null,
    imageCount: preset.imageCount ?? null,
    videoSeconds: preset.videoSeconds ?? null,
    monthlyRuns: preset.runsPerMonthHeavy,
    useBatchDiscount: false,
    useOffPeakPricing: false,
    objective: 'min-cost',
    minScore: isText ? 40 : null,
    maxMonthlyBudgetUsd: null,
    directBenchmarkOnly: isText,
    performanceWeight: DEFAULT_PERFORMANCE_WEIGHT,
  };
}

export function serializeOptimizerStateToQuery(state: OptimizerUrlState): string {
  const params = new URLSearchParams();
  const { query } = state;
  params.set('preset', query.presetId);
  params.set('in', String(Math.max(0, Math.floor(query.inputTokens))));
  params.set('cache', String(Math.max(0, Math.floor(query.cachedInputTokens))));
  params.set('out', String(Math.max(0, Math.floor(query.outputTokens))));
  const turns = Math.max(1, Math.floor(query.turnsPerRun ?? 1));
  if (turns > 1) {
    params.set('turns', String(turns));
  }
  const cacheWrite = Math.max(0, Math.floor(query.cacheWriteTokens ?? 0));
  if (cacheWrite > 0) {
    params.set('cw', String(cacheWrite));
  }
  const growth = Math.max(0, Math.floor(query.contextGrowthPerTurn ?? 0));
  if (growth > 0) {
    params.set('growth', String(growth));
  }
  const rm =
    query.reasoningTokenMultiplier !== undefined &&
    Number.isFinite(query.reasoningTokenMultiplier)
      ? Math.max(1, roundTo(query.reasoningTokenMultiplier, 2))
      : 1;
  if (rm > 1) {
    params.set('rm', String(rm));
  }
  if (query.audioMinutes != null && query.audioMinutes > 0) {
    params.set('audioMin', String(query.audioMinutes));
  }
  if (query.imageCount != null && query.imageCount > 0) {
    params.set('imgCnt', String(Math.floor(query.imageCount)));
  }
  if (query.videoSeconds != null && query.videoSeconds > 0) {
    params.set('vidSec', String(query.videoSeconds));
  }
  params.set('runs', String(Math.max(1, Math.floor(query.monthlyRuns))));
  if (query.useBatchDiscount) params.set('batch', '1');
  if (query.useOffPeakPricing) params.set('offpeak', '1');
  params.set('obj', query.objective);
  if (query.minScore !== null) params.set('minScore', String(query.minScore));
  if (query.maxMonthlyBudgetUsd !== null) {
    params.set('budget', String(query.maxMonthlyBudgetUsd));
  }
  params.set('direct', query.directBenchmarkOnly ? '1' : '0');
  const pw = query.performanceWeight ?? DEFAULT_PERFORMANCE_WEIGHT;
  params.set('pw', String(Math.round(pw * 100)));

  const allowed = normalizeProviderFilterList(query.allowedProviders);
  if (allowed.length > 0) params.set('allow', allowed.join(','));
  const blocked = normalizeProviderFilterList(query.blockedProviders);
  if (blocked.length > 0) params.set('block', blocked.join(','));
  if (query.minProvenanceTier && VALID_PROVENANCE_TIERS.has(query.minProvenanceTier)) {
    params.set('prov', query.minProvenanceTier);
  }
  if (query.excludeReasoningModels) params.set('noReason', '1');
  if (query.requireDistinctFallbackProvider) params.set('diffProv', '1');

  if (state.routingEnabled) {
    params.set('rt', '1');
    if (state.primaryModelId) params.set('primary', state.primaryModelId);
    if (state.fallbackModelId) params.set('fallback', state.fallbackModelId);
    params.set('split', String(Math.round(state.primaryTrafficRatio * 100)));
  }

  return params.toString();
}

const MAX_URL_INT = 10_000_000;

function parseFiniteNonNegInt(raw: string | null, fallback: number): number {
  if (raw === null || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(Math.floor(n), MAX_URL_INT);
}

function parseOptionalPositiveNumber(raw: string | null, fallback: number | null): number | null {
  if (raw === null || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(n, MAX_URL_INT);
}

function parseOptionalPositiveInt(raw: string | null, fallback: number | null): number | null {
  const n = parseOptionalPositiveNumber(raw, fallback);
  return n === null ? null : Math.max(1, Math.floor(n));
}

function parseOptionalNonNegNumber(raw: string | null, fallback: number | null): number | null {
  if (raw === null) return fallback;
  if (raw.trim() === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return n;
}

function parseFiniteAtLeastOne(raw: string | null, fallback: number): number {
  if (raw === null || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(roundTo(n, 2), MAX_URL_INT);
}

export function parseOptimizerStateFromQuery(
  search: string,
  presets: OptimizerPresetInput[],
  defaultPrimaryModelId = '',
  defaultFallbackModelId = ''
): OptimizerUrlState {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const presetId = params.get('preset') ?? presets[0]?.id ?? 'coding';
  const preset = presets.find((p) => p.id === presetId) ?? presets[0];
  const base = createDefaultOptimizerQuery(preset);

  const rawObj = params.get('obj');
  const objective: OptimizationObjective =
    rawObj === 'min-cost' || rawObj === 'max-quality' || rawObj === 'composite'
      ? rawObj
      : base.objective;

  const hasExplicitMinScore = params.has('minScore');
  const hasExplicitBudget = params.has('budget');
  let minScore = hasExplicitMinScore
    ? parseOptionalNonNegNumber(params.get('minScore'), base.minScore)
    : objective === 'max-quality'
      ? null
      : base.minScore;
  if (minScore !== null) minScore = Math.min(100, minScore);

  const maxMonthlyBudgetUsd = hasExplicitBudget
    ? parseOptionalNonNegNumber(params.get('budget'), base.maxMonthlyBudgetUsd)
    : objective === 'max-quality'
      ? 5
      : base.maxMonthlyBudgetUsd;

  const rawPw = params.get('pw');
  let performanceWeight = base.performanceWeight ?? DEFAULT_PERFORMANCE_WEIGHT;
  if (rawPw !== null && rawPw.trim() !== '') {
    const parsedPw = Number(rawPw);
    if (Number.isFinite(parsedPw) && parsedPw >= 0 && parsedPw <= 100) {
      performanceWeight = roundTo(parsedPw / 100, 2);
    }
  }

  const rawSplit = params.get('split');
  let primaryTrafficRatio = 0.8;
  if (rawSplit !== null && rawSplit.trim() !== '') {
    const parsedSplit = Number(rawSplit);
    if (Number.isFinite(parsedSplit) && parsedSplit >= 0 && parsedSplit <= 100) {
      primaryTrafficRatio = roundTo(parsedSplit / 100, 2);
    }
  }

  const rawAllow = params.get('allow');
  const allowedProviders = rawAllow
    ? normalizeProviderFilterList(rawAllow.split(',')).filter((p) =>
        (CANONICAL_MODEL_PROVIDERS as readonly string[]).includes(p)
      )
    : undefined;

  const rawBlock = params.get('block');
  const blockedProviders = rawBlock
    ? normalizeProviderFilterList(rawBlock.split(',')).filter((p) =>
        (CANONICAL_MODEL_PROVIDERS as readonly string[]).includes(p)
      )
    : undefined;

  const rawProv = params.get('prov');
  const minProvenanceTier =
    rawProv && VALID_PROVENANCE_TIERS.has(rawProv as PricingProvenanceTier)
      ? (rawProv as PricingProvenanceTier)
      : undefined;

  const excludeReasoningModels = params.get('noReason') === '1' ? true : undefined;
  const requireDistinctFallbackProvider = params.get('diffProv') === '1' ? true : undefined;

  const query: OptimizerQuery = {
    presetId: preset.id,
    inputTokens: parseFiniteNonNegInt(params.get('in'), base.inputTokens),
    cachedInputTokens: parseFiniteNonNegInt(params.get('cache'), base.cachedInputTokens),
    outputTokens: parseFiniteNonNegInt(params.get('out'), base.outputTokens),
    cacheWriteTokens: parseFiniteNonNegInt(params.get('cw'), base.cacheWriteTokens ?? 0),
    turnsPerRun: Math.max(1, parseFiniteNonNegInt(params.get('turns'), base.turnsPerRun ?? 1)),
    contextGrowthPerTurn: parseFiniteNonNegInt(
      params.get('growth'),
      base.contextGrowthPerTurn ?? 0
    ),
    reasoningTokenMultiplier: parseFiniteAtLeastOne(
      params.get('rm'),
      base.reasoningTokenMultiplier ?? 1
    ),
    audioMinutes: parseOptionalPositiveNumber(params.get('audioMin'), base.audioMinutes ?? null),
    imageCount: parseOptionalPositiveInt(params.get('imgCnt'), base.imageCount ?? null),
    videoSeconds: parseOptionalPositiveNumber(params.get('vidSec'), base.videoSeconds ?? null),
    monthlyRuns: Math.max(1, parseFiniteNonNegInt(params.get('runs'), base.monthlyRuns)),
    useBatchDiscount: params.get('batch') === '1',
    useOffPeakPricing: params.get('offpeak') === '1',
    objective,
    minScore,
    maxMonthlyBudgetUsd,
    directBenchmarkOnly: params.has('direct') ? params.get('direct') !== '0' : base.directBenchmarkOnly,
    performanceWeight,
    ...(allowedProviders && allowedProviders.length > 0 ? { allowedProviders } : {}),
    ...(blockedProviders && blockedProviders.length > 0 ? { blockedProviders } : {}),
    ...(minProvenanceTier ? { minProvenanceTier } : {}),
    ...(excludeReasoningModels ? { excludeReasoningModels } : {}),
    ...(requireDistinctFallbackProvider ? { requireDistinctFallbackProvider } : {}),
  };

  return {
    query,
    routingEnabled: params.get('rt') === '1',
    primaryModelId: params.get('primary') ?? defaultPrimaryModelId,
    fallbackModelId: params.get('fallback') ?? defaultFallbackModelId,
    primaryTrafficRatio,
  };
}
