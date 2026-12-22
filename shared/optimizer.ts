import {
  RoutingPolicySchema,
  type BenchmarkMetric,
  type Model,
  type OptimizationObjective,
  type Plan,
  type RoutingPolicy,
  type RoutingPolicyEndpoint,
  type TaskPreset,
} from './schema';
import {
  allowedModalitiesForPreset,
  computeCostEfficiencyScore,
  computeValueRateScore,
  costPerTaskFromPreset,
  DEFAULT_PERFORMANCE_WEIGHT,
  intelligenceDetailForPreset,
  markParetoOptimal,
  normalizeValueRateWeights,
  resolveTaskCost,
  type PresetCostInput,
  type TaskCostInput,
} from './pricing';
import {
  breakevenForPlan,
  type PlanQuotaWarningType,
} from './calculator';

export { RoutingPolicySchema };
export type { OptimizationObjective, PlanQuotaWarningType, RoutingPolicy, RoutingPolicyEndpoint };

export interface WorkloadProfile extends TaskCostInput {
  presetId: string;
  monthlyRuns: number;
  useBatchDiscount: boolean;
  audioMinutes?: number | null;
  imageCount?: number | null;
  videoSeconds?: number | null;
}

export interface OptimizerQuery extends WorkloadProfile {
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
  | 'exceeds-max-output';

export interface EvaluatedModel {
  model: Model;
  costPerTaskUsd: number;
  monthlyApiUsd: number;
  baseCostPerTaskUsd: number;
  batchDiscountAppliedPercent: number;
  appliedLongContext: boolean;
  longContextRatesUndisclosed: boolean;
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

export interface ExcludedModelInfo {
  model: Model;
  reasons: ExclusionReason[];
  costPerTaskUsd: number | null;
  monthlyApiUsd: number | null;
  appliedLongContext: boolean;
  longContextRatesUndisclosed: boolean;
  benchmarkScore: number | null;
  benchmarkMetric: BenchmarkMetric | null;
  usedGeneralFallback: boolean;
  /** 품질 하한 미달 폭 (양수일수록 더 부족) */
  scoreShortfall: number | null;
  /** 예산 상한 초과 폭 (양수일수록 더 초과) */
  budgetOverageUsd: number | null;
}

export interface InfeasibilityDiagnostic {
  /** 가장 근접했으나 탈락한 후보 모델 (단가·점수가 검증된 후보 기준) */
  closestCandidate: ExcludedModelInfo | null;
  /** 가장 근접한 후보를 탈락시킨 핵심 제약 */
  primaryEliminatingConstraint: ExclusionReason | null;
  /** 사용자에게 표시할 한국어 진단 설명 */
  summary: string;
  /** 제약별 탈락 모델 수 집계 */
  countsByReason: Record<ExclusionReason, number>;
}

export interface PlanComparison {
  plan: Plan;
  apiMonthlyUsd: number;
  /** 기본 월 구독료 */
  planMonthlyUsd: number;
  /** 크레딧 한도 초과 시 추가 충전 비용까지 반영한 실질 월 구독 비용 */
  effectiveMonthlyPlanUsd: number;
  /** effectiveMonthlyPlanUsd - apiMonthlyUsd (양수면 API가 저렴, 음수면 구독이 저렴) */
  apiSavingsVsPlanUsd: number;
  subscriptionCheaper: boolean;
  includesPrimaryModel: boolean;
  capExhausted: boolean;
  overageCostUsd: number;
  quotaWarningType: PlanQuotaWarningType;
}

export interface OptimizationResult {
  preset: TaskPreset;
  isCostOnlyMode: boolean;
  normalizedWeights: { performanceWeight: number; costWeight: number };
  /** 제약 조건을 모두 통과하고 목적 함수 기준으로 정렬된 모델 목록 */
  feasible: EvaluatedModel[];
  /** 최적 추천 모델 (feasible[0] ?? null) */
  recommended: EvaluatedModel | null;
  /** 제약 또는 데이터 미공개로 제외된 모델 목록 (투명 표기용) */
  excluded: ExcludedModelInfo[];
  /** feasible가 비어 있을 때의 원인 진단 */
  infeasibility: InfeasibilityDiagnostic | null;
  /** 추천 모델(있을 경우)과 활성 유료 구독 플랜 비교 */
  planComparisons: PlanComparison[];
  /** 전체 활성 대상 모달리티 모델 수 */
  totalEvaluatedCount: number;
}

export interface TwoTierRoutingInput {
  workload: WorkloadProfile;
  primaryModelId: string;
  fallbackModelId: string;
  /** Primary 모델로 라우팅할 트래픽 비율 (0–1, 예: 0.8 = 80/20) */
  primaryTrafficRatio: number;
}

export interface TwoTierRoutingResult {
  primary: Model;
  fallback: Model;
  primaryTrafficRatio: number;
  fallbackTrafficRatio: number;
  primaryCostPerTaskUsd: number | null;
  fallbackCostPerTaskUsd: number | null;
  primaryMonthlyUsd: number | null;
  fallbackMonthlyUsd: number | null;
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
  planComparisons: PlanComparison[];
}

function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

export interface EffectiveTaskCost {
  effective: number | null;
  base: number | null;
  discountAppliedPercent: number;
  appliedLongContext: boolean;
  longContextRatesUndisclosed: boolean;
}

function buildPresetCostInput(preset: TaskPreset, workload: WorkloadProfile): PresetCostInput {
  return {
    modality: preset.modality,
    inputTokens: Math.max(0, Math.floor(workload.inputTokens)),
    cachedInputTokens: Math.max(0, Math.floor(workload.cachedInputTokens)),
    outputTokens: Math.max(0, Math.floor(workload.outputTokens)),
    audioMinutes: workload.audioMinutes ?? preset.audioMinutes ?? null,
    imageCount: workload.imageCount ?? preset.imageCount ?? null,
    videoSeconds: workload.videoSeconds ?? preset.videoSeconds ?? null,
  };
}

export function effectiveCostPerTaskUsd(
  model: Model,
  task: TaskCostInput,
  useBatchDiscount: boolean,
  presetInput?: PresetCostInput
): EffectiveTaskCost {
  if (presetInput && presetInput.modality !== 'text') {
    const nativeCost = costPerTaskFromPreset(model, presetInput, {
      executionMode: useBatchDiscount ? 'batch' : 'standard',
    });
    return {
      effective: nativeCost,
      base: nativeCost,
      discountAppliedPercent: 0,
      appliedLongContext: false,
      longContextRatesUndisclosed: false,
    };
  }

  const baseResolved = resolveTaskCost(model, task, { executionMode: 'standard' });
  if (baseResolved.costPerTask === null) {
    return {
      effective: null,
      base: null,
      discountAppliedPercent: 0,
      appliedLongContext: baseResolved.appliedLongContext,
      longContextRatesUndisclosed: baseResolved.longContextRatesUndisclosed,
    };
  }
  if (!useBatchDiscount) {
    return {
      effective: baseResolved.costPerTask,
      base: baseResolved.costPerTask,
      discountAppliedPercent: 0,
      appliedLongContext: baseResolved.appliedLongContext,
      longContextRatesUndisclosed: baseResolved.longContextRatesUndisclosed,
    };
  }
  const batchResolved = resolveTaskCost(model, task, { executionMode: 'batch' });
  return {
    effective: batchResolved.costPerTask,
    base: baseResolved.costPerTask,
    discountAppliedPercent: batchResolved.appliedBatchDiscountPercent ?? 0,
    appliedLongContext: batchResolved.appliedLongContext,
    longContextRatesUndisclosed: batchResolved.longContextRatesUndisclosed,
  };
}

export function compareAgainstPlans(
  apiMonthlyUsd: number,
  plans: Plan[],
  primaryModelId?: string
): PlanComparison[] {
  const paidPlans = plans
    .filter((p) => p.status === 'active' && p.monthlyPriceUsd > 0)
    .sort((a, b) => a.monthlyPriceUsd - b.monthlyPriceUsd || a.id.localeCompare(b.id));

  const syntheticModel = {
    id: primaryModelId ?? '',
    modality: 'text' as const,
    officialPricing: {
      inputPer1M: null,
      cachedInputPer1M: null,
      outputPer1M: null,
    },
  };
  const syntheticInput = {
    preset: {
      id: 'optimizer-monthly',
      modality: 'text' as const,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
    },
    monthlyRuns: 1,
    billingPeriod: 'monthly' as const,
  };

  return paidPlans.map((plan) => {
    const bk = breakevenForPlan(syntheticModel, plan, syntheticInput, apiMonthlyUsd);
    const apiSavingsVsPlanUsd = bk.effectiveMonthlyPlanUsd - apiMonthlyUsd;
    return {
      plan,
      apiMonthlyUsd,
      planMonthlyUsd: bk.baseMonthlyPriceUsd,
      effectiveMonthlyPlanUsd: bk.effectiveMonthlyPlanUsd,
      apiSavingsVsPlanUsd,
      subscriptionCheaper: bk.subscriptionCheaper,
      includesPrimaryModel: bk.isIncluded,
      capExhausted: bk.capExhausted,
      overageCostUsd: bk.overageCostUsd,
      quotaWarningType: bk.quotaWarningType,
    };
  });
}

function buildInfeasibilityDiagnostic(
  excluded: ExcludedModelInfo[],
  query: OptimizerQuery,
  isCostOnlyMode: boolean
): InfeasibilityDiagnostic {
  const countsByReason: Record<ExclusionReason, number> = {
    'missing-pricing': 0,
    'missing-benchmark': 0,
    'general-fallback': 0,
    'below-quality-floor': 0,
    'above-budget-cap': 0,
    'exceeds-context-window': 0,
    'exceeds-max-output': 0,
  };

  for (const item of excluded) {
    for (const reason of item.reasons) {
      countsByReason[reason] += 1;
    }
  }

  // First prefer candidates with verified pricing (and verified benchmark for text presets)
  const constraintCandidates = excluded.filter(
    (e) => e.monthlyApiUsd !== null && (isCostOnlyMode || e.benchmarkScore !== null)
  );

  let closestCandidate: ExcludedModelInfo | null = null;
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
      const contextPenalty = c.reasons.includes('exceeds-context-window') ? 0.5 : 0;
      const outputPenalty = c.reasons.includes('exceeds-max-output') ? 0.5 : 0;
      const distance = scoreGap + budgetGap + fallbackPenalty + contextPenalty + outputPenalty;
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
      const promptTokens = query.inputTokens + query.cachedInputTokens;
      summary = `가장 근접한 후보인 ${name}은(는) 입력+캐시 토큰(${promptTokens.toLocaleString()} tok)이 모델 컨텍스트 한도(${(closestCandidate.model.contextWindow ?? 0).toLocaleString()} tok)를 초과해 탈락했습니다.`;
    } else if (primaryEliminatingConstraint === 'exceeds-max-output') {
      summary = `가장 근접한 후보인 ${name}은(는) 출력 토큰(${query.outputTokens.toLocaleString()} tok)이 모델 최대 출력 한도(${(closestCandidate.model.maxOutputTokens ?? 0).toLocaleString()} tok)를 초과해 탈락했습니다.`;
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
 * - 공식 단가 또는 벤치마크가 null이면 추측하지 않고 excluded에 명시적으로 기록한다.
 * - 비텍스트(오디오·이미지·비디오) 프리셋은 네이티브 단가 기준 비용 최적화 모드로 동작한다.
 */
export function solveWorkload(
  models: Model[],
  plans: Plan[],
  presets: TaskPreset[],
  query: OptimizerQuery
): OptimizationResult {
  const preset = presets.find((p) => p.id === query.presetId) ?? presets[0];
  const isCostOnlyMode = preset.modality !== 'text';
  const allowedModalities = allowedModalitiesForPreset(preset);
  const normalizedWeights = normalizeValueRateWeights({
    performanceWeight: query.performanceWeight,
    costWeight: query.costWeight,
  });

  const task: TaskCostInput = {
    inputTokens: Math.max(0, Math.floor(query.inputTokens)),
    cachedInputTokens: Math.max(0, Math.floor(query.cachedInputTokens)),
    outputTokens: Math.max(0, Math.floor(query.outputTokens)),
  };
  const presetCostInput = buildPresetCostInput(preset, query);
  const monthlyRuns = Math.max(1, Math.floor(query.monthlyRuns));
  const promptTokens = task.inputTokens + task.cachedInputTokens;
  const totalTokens = promptTokens + task.outputTokens;

  const candidates = models.filter(
    (m) => m.status === 'active' && allowedModalities.includes(m.modality)
  );

  // Pre-compute cost and intelligence for Pareto calculation over valid (non-missing, limit-compliant, direct-compliant) models
  const costMap = new Map<string, number | null>();
  const scoreMap = new Map<string, number | null>();
  const evaluatedMeta = new Map<
    string,
    {
      effectiveCost: number | null;
      baseCost: number | null;
      discountAppliedPercent: number;
      appliedLongContext: boolean;
      longContextRatesUndisclosed: boolean;
      exceedsContextWindow: boolean;
      exceedsMaxOutput: boolean;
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
      presetCostInput
    );
    const detail = isCostOnlyMode ? null : intelligenceDetailForPreset(model, preset.id);
    const monthlyUsd =
      costInfo.effective !== null ? costInfo.effective * monthlyRuns : null;
    const exceedsContextWindow =
      !isCostOnlyMode && model.contextWindow !== null && promptTokens > model.contextWindow;
    const exceedsMaxOutput =
      !isCostOnlyMode && model.maxOutputTokens !== null && task.outputTokens > model.maxOutputTokens;
    const isDirectDisqualified =
      !isCostOnlyMode &&
      query.directBenchmarkOnly &&
      detail !== null &&
      detail.usedGeneralFallback;
    const isParetoDisqualified =
      isCostOnlyMode || isDirectDisqualified || exceedsContextWindow || exceedsMaxOutput;

    evaluatedMeta.set(model.id, {
      effectiveCost: costInfo.effective,
      baseCost: costInfo.base,
      discountAppliedPercent: costInfo.discountAppliedPercent,
      appliedLongContext: costInfo.appliedLongContext,
      longContextRatesUndisclosed: costInfo.longContextRatesUndisclosed,
      exceedsContextWindow,
      exceedsMaxOutput,
      monthlyUsd,
      score: detail?.score ?? null,
      metric: detail?.metric ?? null,
      usedGeneralFallback: detail?.usedGeneralFallback ?? false,
    });

    costMap.set(model.id, isParetoDisqualified ? null : costInfo.effective);
    scoreMap.set(model.id, isParetoDisqualified ? null : (detail?.score ?? null));
  }

  const paretoMap = isCostOnlyMode
    ? new Map<string, boolean>()
    : markParetoOptimal(
        candidates,
        preset,
        (m) => costMap.get(m.id) ?? null,
        (m) => scoreMap.get(m.id) ?? null
      );

  const feasible: EvaluatedModel[] = [];
  const excluded: ExcludedModelInfo[] = [];

  for (const model of candidates) {
    const meta = evaluatedMeta.get(model.id)!;
    const reasons: ExclusionReason[] = [];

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
      appliedLongContext: meta.appliedLongContext,
      longContextRatesUndisclosed: meta.longContextRatesUndisclosed,
      benchmarkScore: meta.score,
      benchmarkMetric: meta.metric,
      usedGeneralFallback: meta.usedGeneralFallback,
      costEfficiencyScore,
      compositeScore,
      isPareto: paretoMap.get(model.id) ?? false,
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
    feasible.length === 0
      ? buildInfeasibilityDiagnostic(excluded, query, isCostOnlyMode)
      : null;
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
export function evaluateTwoTierRouting(
  models: Model[],
  plans: Plan[],
  presets: TaskPreset[],
  input: TwoTierRoutingInput
): TwoTierRoutingResult | null {
  const primary = models.find((m) => m.id === input.primaryModelId);
  const fallback = models.find((m) => m.id === input.fallbackModelId);
  if (!primary || !fallback) return null;

  const preset = presets.find((p) => p.id === input.workload.presetId) ?? presets[0];
  const task: TaskCostInput = {
    inputTokens: Math.max(0, Math.floor(input.workload.inputTokens)),
    cachedInputTokens: Math.max(0, Math.floor(input.workload.cachedInputTokens)),
    outputTokens: Math.max(0, Math.floor(input.workload.outputTokens)),
  };
  const presetCostInput = buildPresetCostInput(preset, input.workload);
  const monthlyRuns = Math.max(1, Math.floor(input.workload.monthlyRuns));
  const primaryTrafficRatio = Math.max(0, Math.min(1, input.primaryTrafficRatio));
  const fallbackTrafficRatio = roundTo(1 - primaryTrafficRatio, 6);

  const primaryCost = effectiveCostPerTaskUsd(
    primary,
    task,
    input.workload.useBatchDiscount,
    presetCostInput
  );
  const fallbackCost = effectiveCostPerTaskUsd(
    fallback,
    task,
    input.workload.useBatchDiscount,
    presetCostInput
  );

  const primaryMonthlyUsd =
    primaryCost.effective !== null ? primaryCost.effective * monthlyRuns : null;
  const fallbackMonthlyUsd =
    fallbackCost.effective !== null ? fallbackCost.effective * monthlyRuns : null;

  const blendedCostPerTaskUsd =
    primaryCost.effective !== null && fallbackCost.effective !== null
      ? primaryTrafficRatio * primaryCost.effective +
        fallbackTrafficRatio * fallbackCost.effective
      : null;

  const blendedMonthlyUsd =
    primaryMonthlyUsd !== null && fallbackMonthlyUsd !== null
      ? primaryTrafficRatio * primaryMonthlyUsd +
        fallbackTrafficRatio * fallbackMonthlyUsd
      : null;

  const savingsUsd =
    blendedMonthlyUsd !== null && fallbackMonthlyUsd !== null
      ? fallbackMonthlyUsd - blendedMonthlyUsd
      : null;

  const savingsPercent =
    savingsUsd !== null && fallbackMonthlyUsd !== null && fallbackMonthlyUsd > 0
      ? (savingsUsd / fallbackMonthlyUsd) * 100
      : null;

  const primaryIntel = intelligenceDetailForPreset(primary, preset.id);
  const fallbackIntel = intelligenceDetailForPreset(fallback, preset.id);

  const blendedScore =
    primaryIntel && fallbackIntel
      ? roundTo(
          primaryTrafficRatio * primaryIntel.score +
            fallbackTrafficRatio * fallbackIntel.score,
          1
        )
      : null;

  const planComparisons =
    blendedMonthlyUsd !== null
      ? compareAgainstPlans(blendedMonthlyUsd, plans, fallback.id)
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

/**
 * 선택된 단일 모델 또는 2-티어 라우팅 결과를 버전 관리되는 Zod 검증 정책 JSON으로 생성한다.
 */
export function buildRoutingPolicy(params: {
  query: OptimizerQuery;
  mode: 'single' | 'two-tier';
  singleCandidate?: EvaluatedModel | null;
  twoTierResult?: TwoTierRoutingResult | null;
  generatedAt?: string;
}): RoutingPolicy | null {
  const { query, mode, singleCandidate, twoTierResult } = params;
  const generatedAt = params.generatedAt ?? new Date().toISOString();
  const normalizedWeights = normalizeValueRateWeights({
    performanceWeight: query.performanceWeight,
    costWeight: query.costWeight,
  });

  const workload: RoutingPolicy['workload'] = {
    presetId: query.presetId,
    inputTokens: Math.max(0, Math.floor(query.inputTokens)),
    cachedInputTokens: Math.max(0, Math.floor(query.cachedInputTokens)),
    outputTokens: Math.max(0, Math.floor(query.outputTokens)),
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
  };

  const constraints = {
    objective: query.objective,
    minScore: query.minScore,
    maxMonthlyBudgetUsd: query.maxMonthlyBudgetUsd,
    directBenchmarkOnly: query.directBenchmarkOnly,
    performanceWeight: roundTo(normalizedWeights.performanceWeight, 4),
    costWeight: roundTo(normalizedWeights.costWeight, 4),
  };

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
    return RoutingPolicySchema.parse(candidate);
  }

  if (
    !twoTierResult ||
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

  return RoutingPolicySchema.parse(twoTierPolicy);
}

export interface OptimizerUrlState {
  query: OptimizerQuery;
  routingEnabled: boolean;
  primaryModelId: string;
  fallbackModelId: string;
  primaryTrafficRatio: number;
}

export function createDefaultOptimizerQuery(preset: TaskPreset): OptimizerQuery {
  const isText = preset.modality === 'text';
  return {
    presetId: preset.id,
    inputTokens: preset.inputTokens,
    cachedInputTokens: preset.cachedInputTokens,
    outputTokens: preset.outputTokens,
    audioMinutes: preset.audioMinutes ?? null,
    imageCount: preset.imageCount ?? null,
    videoSeconds: preset.videoSeconds ?? null,
    monthlyRuns: preset.runsPerMonthHeavy,
    useBatchDiscount: false,
    objective: 'min-cost',
    minScore: isText ? 75 : null,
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
  params.set('obj', query.objective);
  if (query.minScore !== null) params.set('minScore', String(query.minScore));
  if (query.maxMonthlyBudgetUsd !== null) {
    params.set('budget', String(query.maxMonthlyBudgetUsd));
  }
  params.set('direct', query.directBenchmarkOnly ? '1' : '0');
  const pw = query.performanceWeight ?? DEFAULT_PERFORMANCE_WEIGHT;
  params.set('pw', String(Math.round(pw * 100)));

  if (state.routingEnabled) {
    params.set('rt', '1');
    if (state.primaryModelId) params.set('primary', state.primaryModelId);
    if (state.fallbackModelId) params.set('fallback', state.fallbackModelId);
    params.set('split', String(Math.round(state.primaryTrafficRatio * 100)));
  }

  return params.toString();
}

function parseFiniteNonNegInt(raw: string | null, fallback: number): number {
  if (raw === null || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

function parseOptionalPositiveNumber(raw: string | null, fallback: number | null): number | null {
  if (raw === null || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n;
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

export function parseOptimizerStateFromQuery(
  search: string,
  presets: TaskPreset[],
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

  const query: OptimizerQuery = {
    presetId: preset.id,
    inputTokens: parseFiniteNonNegInt(params.get('in'), base.inputTokens),
    cachedInputTokens: parseFiniteNonNegInt(params.get('cache'), base.cachedInputTokens),
    outputTokens: parseFiniteNonNegInt(params.get('out'), base.outputTokens),
    audioMinutes: parseOptionalPositiveNumber(params.get('audioMin'), base.audioMinutes ?? null),
    imageCount: parseOptionalPositiveInt(params.get('imgCnt'), base.imageCount ?? null),
    videoSeconds: parseOptionalPositiveNumber(params.get('vidSec'), base.videoSeconds ?? null),
    monthlyRuns: Math.max(1, parseFiniteNonNegInt(params.get('runs'), base.monthlyRuns)),
    useBatchDiscount: params.get('batch') === '1',
    objective,
    minScore,
    maxMonthlyBudgetUsd,
    directBenchmarkOnly: params.has('direct') ? params.get('direct') !== '0' : base.directBenchmarkOnly,
    performanceWeight,
  };

  return {
    query,
    routingEnabled: params.get('rt') === '1',
    primaryModelId: params.get('primary') ?? defaultPrimaryModelId,
    fallbackModelId: params.get('fallback') ?? defaultFallbackModelId,
    primaryTrafficRatio,
  };
}
