import type { Model, OveragePolicy, Plan, QuotaType, TaskPreset } from './schema';
import {
  allowedModalitiesForPreset,
  costPerTaskFromPreset,
  resolveTaskCost,
  type BillingPeriod,
  type ExecutionMode,
  type PresetCostInput,
  type PresetPricedModel,
  type TaskCostInput,
  type TaskCostOptions,
} from './pricing';

export type BillingCycle = 'monthly' | 'annual';

export type CalculatorPreset = Pick<TaskPreset, 'id'> & PresetCostInput;

export type CalculatorModel = Pick<
  Model,
  'id' | 'name' | 'provider' | 'modality' | 'status' | 'performanceTier' | 'contextWindow'
> &
  PresetPricedModel;

export type CalculatorPlanPrice = Pick<Plan, 'monthlyPriceUsd' | 'annualMonthlyPriceUsd'>;

export type CalculatorPlan = Pick<
  Plan,
  | 'id'
  | 'vendor'
  | 'name'
  | 'monthlyPriceUsd'
  | 'annualMonthlyPriceUsd'
  | 'includedModelIds'
  | 'monthlyCreditAllowanceUsd'
  | 'overageCreditMultiplier'
  | 'quotaType'
  | 'quotaSummary'
  | 'overagePolicy'
>;

export interface BreakevenInput {
  preset: CalculatorPreset;
  monthlyRuns: number;
  billingCycle?: BillingCycle;
  billingPeriod?: BillingPeriod;
  executionMode?: ExecutionMode;
  promptContextTokens?: number | null;
}

export interface ModelApiEstimate {
  modelId: string;
  modelName: string;
  provider: string;
  performanceTier: string;
  costPerTask: number | null;
  monthlyApiUsd: number | null;
  appliedBatchDiscountPercent: number | null;
  appliedLongContext: boolean;
  longContextRatesUndisclosed: boolean;
  longContextThreshold: number | null;
  exceedsContextWindow: boolean;
}

export type PlanQuotaWarningType =
  | 'credit-cap-exhausted'
  | 'credit-cap'
  | 'credit-allowance-unknown'
  | 'rolling-window'
  | 'hard-cap'
  | 'undisclosed'
  | null;

export interface PlanBasePriceResolution {
  baseMonthlyPriceUsd: number;
  usedAnnualRate: boolean;
  annualPriceUndisclosed: boolean;
}

export interface ResolvedPlanPrice {
  effectiveMonthlyPriceUsd: number;
  baseMonthlyPriceUsd: number;
  annualMonthlyPriceUsd: number | null;
  billingCycle: BillingCycle;
  usedAnnualPrice: boolean;
  annualAvailable: boolean;
}

export interface PlanBreakeven {
  planId: string;
  vendor: string;
  name: string;
  /** 선택된 결제 주기 기준 기본 월 구독료 (월간 또는 연간 월 환산) */
  baseMonthlyPriceUsd: number;
  /** 크레딧 한도 초과 시 추가 충전 비용까지 합산한 실질 월 구독 비용 */
  effectiveMonthlyPlanUsd: number;
  /** 하위 호환용 기본 월 구독료 필드 */
  monthlyPriceUsd: number;
  annualMonthlyPriceUsd: number | null;
  billingCycle: BillingCycle;
  usedAnnualPrice: boolean;
  annualAvailable: boolean;
  usedAnnualRate: boolean;
  annualPriceUndisclosed: boolean;
  isIncluded: boolean;
  monthlyCreditAllowanceUsd: number | null;
  capExhaustionRunsPerMonth: number | null;
  capExhausted: boolean;
  overageCostUsd: number;
  breakevenRunsPerMonth: number | null;
  subscriptionCheaper: boolean;
  quotaType: QuotaType;
  quotaSummary: string | null;
  overagePolicy: OveragePolicy;
  hasQuotaLimit: boolean;
  quotaCaveat: boolean;
  hasQuotaWarning: boolean;
  quotaWarningType: PlanQuotaWarningType;
}

export interface PlanBreakevenSummary {
  allRows: ModelApiEstimate[];
  includedRows: ModelApiEstimate[];
  pricedCount: number;
  includedUndisclosedCount: number;
  undisclosedCount: number;
  cheapest: ModelApiEstimate | null;
  apiCheaperCount: number;
  subCheaperCount: number;
  capExhaustedCount: number;
  bestDiff: number | null;
  effectiveMonthlyPriceUsd: number;
  baseMonthlyPriceUsd: number;
  annualMonthlyPriceUsd: number | null;
  billingCycle: BillingCycle;
  usedAnnualPrice: boolean;
  annualAvailable: boolean;
  quotaType: QuotaType;
  quotaSummary: string | null;
  overagePolicy: OveragePolicy;
  hasQuotaLimit: boolean;
  quotaCaveat: boolean;
}

/**
 * 프롬프트 컨텍스트 길이가 별도로 지정된 경우 프리셋의 캐시 적중 비율을 유지하며
 * 입력/캐시 입력 토큰 수를 비례 조정한다.
 */
export function taskInputForBreakeven(
  preset: Pick<TaskPreset, 'inputTokens' | 'cachedInputTokens' | 'outputTokens'>,
  promptContextTokens?: number | null
): TaskCostInput {
  if (
    promptContextTokens === undefined ||
    promptContextTokens === null ||
    promptContextTokens <= 0
  ) {
    return {
      inputTokens: preset.inputTokens,
      cachedInputTokens: preset.cachedInputTokens,
      outputTokens: preset.outputTokens,
    };
  }
  const basePrompt = preset.inputTokens + preset.cachedInputTokens;
  const cacheRatio = basePrompt > 0 ? preset.cachedInputTokens / basePrompt : 0;
  const totalPrompt = Math.round(promptContextTokens);
  const cachedInputTokens = Math.round(totalPrompt * cacheRatio);
  const inputTokens = Math.max(0, totalPrompt - cachedInputTokens);
  return {
    inputTokens,
    cachedInputTokens,
    outputTokens: preset.outputTokens,
  };
}

/**
 * 결제 주기(월간/연간)에 따른 플랜 월 기준 요금을 산출한다.
 * 연간 결제 선택 시 annualMonthlyPriceUsd가 null이면 추측하지 않고 월간 요금으로 폴백한다.
 */
export function resolvePlanBaseMonthlyPrice(
  plan: CalculatorPlanPrice,
  billingPeriod: BillingPeriod = 'monthly'
): PlanBasePriceResolution {
  if (billingPeriod === 'annual') {
    if (plan.annualMonthlyPriceUsd !== null) {
      return {
        baseMonthlyPriceUsd: plan.annualMonthlyPriceUsd,
        usedAnnualRate: true,
        annualPriceUndisclosed: false,
      };
    }
    return {
      baseMonthlyPriceUsd: plan.monthlyPriceUsd,
      usedAnnualRate: false,
      annualPriceUndisclosed: true,
    };
  }
  return {
    baseMonthlyPriceUsd: plan.monthlyPriceUsd,
    usedAnnualRate: false,
    annualPriceUndisclosed: false,
  };
}

export function resolvePlanMonthlyPrice(
  plan: CalculatorPlanPrice,
  billingCycle: BillingCycle = 'monthly'
): ResolvedPlanPrice {
  const annualAvailable = plan.annualMonthlyPriceUsd !== null;
  const usedAnnualPrice = billingCycle === 'annual' && annualAvailable;
  const effectiveMonthlyPriceUsd = usedAnnualPrice
    ? (plan.annualMonthlyPriceUsd as number)
    : plan.monthlyPriceUsd;

  return {
    effectiveMonthlyPriceUsd,
    baseMonthlyPriceUsd: plan.monthlyPriceUsd,
    annualMonthlyPriceUsd: plan.annualMonthlyPriceUsd,
    billingCycle,
    usedAnnualPrice,
    annualAvailable,
  };
}

export type ModelPresetCost = Omit<ModelApiEstimate, 'monthlyApiUsd'>;

export function computePresetModelCosts(
  models: CalculatorModel[],
  preset: CalculatorPreset,
  options: TaskCostOptions = {}
): ModelPresetCost[] {
  const out: ModelPresetCost[] = [];
  const allowed = allowedModalitiesForPreset(preset);
  const task = taskInputForBreakeven(preset, options.promptContextTokens);
  const effectivePrompt =
    options.promptContextTokens !== undefined &&
    options.promptContextTokens !== null &&
    options.promptContextTokens > 0
      ? options.promptContextTokens
      : task.inputTokens + task.cachedInputTokens;

  for (const m of models) {
    if (m.status !== 'active') continue;
    if (!allowed.includes(m.modality)) continue;

    if (preset.modality !== 'text') {
      const nativeCost = costPerTaskFromPreset(m, preset, {
        executionMode: options.executionMode ?? 'standard',
        promptContextTokens: options.promptContextTokens,
      });
      out.push({
        modelId: m.id,
        modelName: m.name,
        provider: m.provider,
        performanceTier: m.performanceTier,
        costPerTask: nativeCost,
        appliedBatchDiscountPercent: null,
        appliedLongContext: false,
        longContextRatesUndisclosed: false,
        longContextThreshold: m.officialPricing.longContextThreshold ?? null,
        exceedsContextWindow: false,
      });
      continue;
    }

    const resolved = resolveTaskCost(m, task, {
      executionMode: options.executionMode ?? 'standard',
      promptContextTokens: options.promptContextTokens,
    });
    out.push({
      modelId: m.id,
      modelName: m.name,
      provider: m.provider,
      performanceTier: m.performanceTier,
      costPerTask: resolved.costPerTask,
      appliedBatchDiscountPercent: resolved.appliedBatchDiscountPercent,
      appliedLongContext: resolved.appliedLongContext,
      longContextRatesUndisclosed: resolved.longContextRatesUndisclosed,
      longContextThreshold: m.officialPricing.longContextThreshold ?? null,
      exceedsContextWindow: m.contextWindow !== null && effectivePrompt > m.contextWindow,
    });
  }

  out.sort((a, b) => {
    if (a.costPerTask === null && b.costPerTask === null) {
      return a.modelName.localeCompare(b.modelName);
    }
    if (a.costPerTask === null) return 1;
    if (b.costPerTask === null) return -1;
    return a.costPerTask - b.costPerTask;
  });
  return out;
}

export function scalePresetModelCosts(
  baseRows: ModelPresetCost[],
  monthlyRuns: number
): ModelApiEstimate[] {
  const scaled: ModelApiEstimate[] = baseRows.map((row) => ({
    ...row,
    monthlyApiUsd: row.costPerTask === null ? null : row.costPerTask * monthlyRuns,
  }));
  if (monthlyRuns < 0) {
    scaled.sort((a, b) => {
      if (a.monthlyApiUsd === null && b.monthlyApiUsd === null) {
        return a.modelName.localeCompare(b.modelName);
      }
      if (a.monthlyApiUsd === null) return 1;
      if (b.monthlyApiUsd === null) return -1;
      return a.monthlyApiUsd - b.monthlyApiUsd;
    });
  }
  return scaled;
}

export function estimateModelApi(models: CalculatorModel[], input: BreakevenInput): ModelApiEstimate[] {
  if (input.monthlyRuns > 0) {
    return scalePresetModelCosts(
      computePresetModelCosts(models, input.preset, {
        executionMode: input.executionMode,
        promptContextTokens: input.promptContextTokens,
      }),
      input.monthlyRuns
    );
  }
  const out: ModelApiEstimate[] = [];
  const allowed = allowedModalitiesForPreset(input.preset);
  const task = taskInputForBreakeven(input.preset, input.promptContextTokens);
  const effectivePrompt =
    input.promptContextTokens !== undefined &&
    input.promptContextTokens !== null &&
    input.promptContextTokens > 0
      ? input.promptContextTokens
      : task.inputTokens + task.cachedInputTokens;

  for (const m of models) {
    if (m.status !== 'active') continue;
    if (!allowed.includes(m.modality)) continue;

    if (input.preset.modality !== 'text') {
      const nativeCost = costPerTaskFromPreset(m, input.preset, {
        executionMode: input.executionMode ?? 'standard',
        promptContextTokens: input.promptContextTokens,
      });
      out.push({
        modelId: m.id,
        modelName: m.name,
        provider: m.provider,
        performanceTier: m.performanceTier,
        costPerTask: nativeCost,
        monthlyApiUsd: nativeCost === null ? null : nativeCost * input.monthlyRuns,
        appliedBatchDiscountPercent: null,
        appliedLongContext: false,
        longContextRatesUndisclosed: false,
        longContextThreshold: m.officialPricing.longContextThreshold ?? null,
        exceedsContextWindow: false,
      });
      continue;
    }

    const resolved = resolveTaskCost(m, task, {
      executionMode: input.executionMode ?? 'standard',
      promptContextTokens: input.promptContextTokens,
    });
    out.push({
      modelId: m.id,
      modelName: m.name,
      provider: m.provider,
      performanceTier: m.performanceTier,
      costPerTask: resolved.costPerTask,
      monthlyApiUsd:
        resolved.costPerTask === null ? null : resolved.costPerTask * input.monthlyRuns,
      appliedBatchDiscountPercent: resolved.appliedBatchDiscountPercent,
      appliedLongContext: resolved.appliedLongContext,
      longContextRatesUndisclosed: resolved.longContextRatesUndisclosed,
      longContextThreshold: m.officialPricing.longContextThreshold ?? null,
      exceedsContextWindow: m.contextWindow !== null && effectivePrompt > m.contextWindow,
    });
  }
  return out.sort((a, b) => {
    if (a.monthlyApiUsd === null && b.monthlyApiUsd === null) {
      return a.modelName.localeCompare(b.modelName);
    }
    if (a.monthlyApiUsd === null) return 1;
    if (b.monthlyApiUsd === null) return -1;
    return a.monthlyApiUsd - b.monthlyApiUsd;
  });
}

export function breakevenForPlan(
  model: Pick<Model, 'id'> & PresetPricedModel,
  plan: CalculatorPlan,
  input: BreakevenInput,
  precomputedCostPerTask?: number | null
): PlanBreakeven {
  const effectiveCycle: BillingCycle = input.billingCycle ?? input.billingPeriod ?? 'monthly';
  const resolvedPrice = resolvePlanMonthlyPrice(plan, effectiveCycle);
  const { baseMonthlyPriceUsd, usedAnnualRate, annualPriceUndisclosed } =
    resolvePlanBaseMonthlyPrice(plan, effectiveCycle);
  const isIncluded = plan.includedModelIds.includes(model.id);

  let perTask: number | null;
  if (precomputedCostPerTask !== undefined) {
    perTask = precomputedCostPerTask;
  } else if (input.preset.modality !== 'text') {
    perTask = costPerTaskFromPreset(model, input.preset, {
      executionMode: input.executionMode ?? 'standard',
      promptContextTokens: input.promptContextTokens,
    });
  } else {
    const task = taskInputForBreakeven(input.preset, input.promptContextTokens);
    perTask = resolveTaskCost(model, task, {
      executionMode: input.executionMode ?? 'standard',
      promptContextTokens: input.promptContextTokens,
    }).costPerTask;
  }

  const monthlyApiUsd = perTask !== null ? perTask * input.monthlyRuns : null;
  const allowance = plan.monthlyCreditAllowanceUsd ?? null;
  const capExhaustionRunsPerMonth =
    allowance !== null && perTask !== null && perTask > 0 ? allowance / perTask : null;
  const capExhausted =
    allowance !== null && monthlyApiUsd !== null && monthlyApiUsd > allowance;

  let overageCostUsd = 0;
  if (
    capExhausted &&
    monthlyApiUsd !== null &&
    allowance !== null &&
    plan.overagePolicy === 'topup-credits'
  ) {
    const multiplier = plan.overageCreditMultiplier ?? 1;
    overageCostUsd = (monthlyApiUsd - allowance) * multiplier;
  }

  const effectiveMonthlyPlanUsd = baseMonthlyPriceUsd + overageCostUsd;
  const breakeven =
    isIncluded && perTask !== null && perTask > 0 ? baseMonthlyPriceUsd / perTask : null;

  const subscriptionCheaper =
    isIncluded && monthlyApiUsd !== null && monthlyApiUsd > effectiveMonthlyPlanUsd;

  let quotaWarningType: PlanQuotaWarningType = null;
  if (capExhausted && plan.overagePolicy === 'unknown') {
    quotaWarningType = 'credit-allowance-unknown';
  } else if (capExhausted) {
    quotaWarningType = 'credit-cap-exhausted';
  } else if (
    plan.quotaType === 'credits' &&
    (allowance === null || plan.overagePolicy === 'unknown')
  ) {
    quotaWarningType = 'credit-allowance-unknown';
  } else if (allowance !== null) {
    quotaWarningType = 'credit-cap';
  } else if (plan.quotaType === 'rolling-window') {
    quotaWarningType = 'rolling-window';
  } else if (plan.overagePolicy === 'hard-cap') {
    quotaWarningType = 'hard-cap';
  } else if (plan.overagePolicy === 'unknown') {
    quotaWarningType = 'credit-allowance-unknown';
  } else if (plan.quotaType === 'undisclosed') {
    quotaWarningType = 'undisclosed';
  }

  const hasQuotaLimit = plan.quotaType !== 'unlimited';

  return {
    planId: plan.id,
    vendor: plan.vendor,
    name: plan.name,
    baseMonthlyPriceUsd,
    effectiveMonthlyPlanUsd,
    monthlyPriceUsd: resolvedPrice.effectiveMonthlyPriceUsd,
    annualMonthlyPriceUsd: resolvedPrice.annualMonthlyPriceUsd,
    billingCycle: resolvedPrice.billingCycle,
    usedAnnualPrice: resolvedPrice.usedAnnualPrice,
    annualAvailable: resolvedPrice.annualAvailable,
    usedAnnualRate,
    annualPriceUndisclosed,
    isIncluded,
    monthlyCreditAllowanceUsd: allowance,
    capExhaustionRunsPerMonth,
    capExhausted,
    overageCostUsd,
    breakevenRunsPerMonth: breakeven,
    subscriptionCheaper,
    quotaType: plan.quotaType,
    quotaSummary: plan.quotaSummary,
    overagePolicy: plan.overagePolicy,
    hasQuotaLimit,
    quotaCaveat: subscriptionCheaper && hasQuotaLimit,
    hasQuotaWarning: quotaWarningType !== null,
    quotaWarningType,
  };
}

export function summarizePlanBreakeven(
  models: CalculatorModel[],
  plan: CalculatorPlan,
  input: BreakevenInput
): PlanBreakevenSummary {
  const billingCycle: BillingCycle = input.billingCycle ?? input.billingPeriod ?? 'monthly';
  const resolved = resolvePlanMonthlyPrice(plan, billingCycle);
  const allRows = estimateModelApi(models, input);
  const includedSet = new Set(plan.includedModelIds);
  const includedRows = allRows.filter((r) => includedSet.has(r.modelId));
  const modelById = new Map(models.map((m) => [m.id, m]));

  const includedPriced = includedRows.filter((r) => r.monthlyApiUsd !== null);
  const includedUndisclosedCount = includedRows.length - includedPriced.length;
  const undisclosedCount = allRows.filter((r) => r.monthlyApiUsd === null).length;

  const cheapest = includedPriced[0] ?? null;
  let cheapestCmp: PlanBreakeven | null = null;
  let apiCheaperCount = 0;
  let subCheaperCount = 0;
  let capExhaustedCount = 0;

  for (const r of includedRows) {
    const model = modelById.get(r.modelId);
    if (!model) continue;
    const cmp = breakevenForPlan(model, plan, input, r.costPerTask);
    if (r.monthlyApiUsd === null) continue;
    if (cheapest && r.modelId === cheapest.modelId && cheapestCmp === null) {
      cheapestCmp = cmp;
    }
    if (cmp.subscriptionCheaper) {
      subCheaperCount += 1;
    } else {
      apiCheaperCount += 1;
    }
    if (cmp.capExhausted) {
      capExhaustedCount += 1;
    }
  }

  const bestDiff =
    cheapest && cheapest.monthlyApiUsd !== null && cheapestCmp !== null
      ? cheapestCmp.effectiveMonthlyPlanUsd - cheapest.monthlyApiUsd
      : null;
  const hasQuotaLimit = plan.quotaType !== 'unlimited';

  return {
    allRows,
    includedRows,
    pricedCount: includedPriced.length,
    includedUndisclosedCount,
    undisclosedCount,
    cheapest,
    apiCheaperCount,
    subCheaperCount,
    capExhaustedCount,
    bestDiff,
    effectiveMonthlyPriceUsd: resolved.effectiveMonthlyPriceUsd,
    baseMonthlyPriceUsd: resolved.baseMonthlyPriceUsd,
    annualMonthlyPriceUsd: resolved.annualMonthlyPriceUsd,
    billingCycle: resolved.billingCycle,
    usedAnnualPrice: resolved.usedAnnualPrice,
    annualAvailable: resolved.annualAvailable,
    quotaType: plan.quotaType,
    quotaSummary: plan.quotaSummary,
    overagePolicy: plan.overagePolicy,
    hasQuotaLimit,
    quotaCaveat: subCheaperCount > 0 && hasQuotaLimit,
  };
}

export interface PortfolioPlanAllocationInput {
  workloadId: string;
  modelId: string;
  monthlyApiUsd: number;
}

export interface PortfolioPlanComparison<
  P extends CalculatorPlan & { status?: Plan['status'] } = CalculatorPlan & { status?: Plan['status'] },
> {
  plan: P;
  totalPortfolioApiUsd: number;
  coveredApiMonthlyUsd: number;
  uncoveredApiMonthlyUsd: number;
  coveredWorkloadIds: string[];
  uncoveredWorkloadIds: string[];
  coveredWorkloadCount: number;
  totalWorkloadCount: number;
  coversAllWorkloads: boolean;
  baseMonthlyPriceUsd: number;
  monthlyCreditAllowanceUsd: number | null;
  creditUtilizationPercent: number | null;
  capExhausted: boolean;
  overageCostUsd: number;
  /** 구독 기본료 + 크레딧 초과 추가 충전 비용 (미포함 워크로드 API 비용 제외) */
  effectivePlanOnlyUsd: number;
  /** 구독 기본료 + 크레딧 초과분 + 미포함 워크로드 API 비용 합계 */
  effectiveTotalMonthlyUsd: number;
  /** effectiveTotalMonthlyUsd - totalPortfolioApiUsd (양수면 순수 API가 저렴, 음수면 구독 결합이 저렴) */
  apiSavingsVsPlanUsd: number;
  subscriptionCheaper: boolean;
  quotaWarningType: PlanQuotaWarningType;
  usedAnnualRate: boolean;
}

export function comparePortfolioAgainstPlans<
  P extends CalculatorPlan & { status?: Plan['status'] },
>(
  allocations: readonly PortfolioPlanAllocationInput[],
  plans: readonly P[],
  options: { billingCycle?: BillingCycle } = {}
): PortfolioPlanComparison<P>[] {
  const billingCycle: BillingCycle = options.billingCycle ?? 'monthly';
  const totalPortfolioApiUsd = allocations.reduce(
    (sum, item) => sum + Math.max(0, item.monthlyApiUsd),
    0
  );

  return plans
    .filter((plan) => {
      if (plan.status !== undefined && plan.status !== 'active') return false;
      return resolvePlanBaseMonthlyPrice(plan, billingCycle).baseMonthlyPriceUsd > 0;
    })
    .map((plan) => {
      const { baseMonthlyPriceUsd, usedAnnualRate } = resolvePlanBaseMonthlyPrice(
        plan,
        billingCycle
      );
      const includedSet = new Set(plan.includedModelIds);

      const coveredWorkloadIds: string[] = [];
      const uncoveredWorkloadIds: string[] = [];
      let coveredApiMonthlyUsd = 0;
      let uncoveredApiMonthlyUsd = 0;

      for (const allocation of allocations) {
        const spend = Math.max(0, allocation.monthlyApiUsd);
        if (includedSet.has(allocation.modelId)) {
          coveredWorkloadIds.push(allocation.workloadId);
          coveredApiMonthlyUsd += spend;
        } else {
          uncoveredWorkloadIds.push(allocation.workloadId);
          uncoveredApiMonthlyUsd += spend;
        }
      }

      const allowance = plan.monthlyCreditAllowanceUsd ?? null;
      const capExhausted = allowance !== null && coveredApiMonthlyUsd > allowance;

      let overageCostUsd = 0;
      if (
        capExhausted &&
        allowance !== null &&
        plan.overagePolicy === 'topup-credits'
      ) {
        const multiplier = plan.overageCreditMultiplier ?? 1;
        overageCostUsd = (coveredApiMonthlyUsd - allowance) * multiplier;
      }

      const effectivePlanOnlyUsd = baseMonthlyPriceUsd + overageCostUsd;
      const effectiveTotalMonthlyUsd = effectivePlanOnlyUsd + uncoveredApiMonthlyUsd;
      const apiSavingsVsPlanUsd = effectiveTotalMonthlyUsd - totalPortfolioApiUsd;
      const subscriptionCheaper =
        coveredWorkloadIds.length > 0 && totalPortfolioApiUsd > effectiveTotalMonthlyUsd;
      const creditUtilizationPercent =
        allowance !== null && allowance > 0
          ? Math.round((coveredApiMonthlyUsd / allowance) * 1000) / 10
          : null;

      let quotaWarningType: PlanQuotaWarningType = null;
      if (capExhausted && plan.overagePolicy === 'unknown') {
        quotaWarningType = 'credit-allowance-unknown';
      } else if (capExhausted) {
        quotaWarningType = 'credit-cap-exhausted';
      } else if (
        plan.quotaType === 'credits' &&
        (allowance === null || plan.overagePolicy === 'unknown')
      ) {
        quotaWarningType = 'credit-allowance-unknown';
      } else if (allowance !== null) {
        quotaWarningType = 'credit-cap';
      } else if (plan.quotaType === 'rolling-window') {
        quotaWarningType = 'rolling-window';
      } else if (plan.overagePolicy === 'hard-cap') {
        quotaWarningType = 'hard-cap';
      } else if (plan.overagePolicy === 'unknown') {
        quotaWarningType = 'credit-allowance-unknown';
      } else if (plan.quotaType === 'undisclosed') {
        quotaWarningType = 'undisclosed';
      }

      return {
        plan,
        totalPortfolioApiUsd,
        coveredApiMonthlyUsd,
        uncoveredApiMonthlyUsd,
        coveredWorkloadIds,
        uncoveredWorkloadIds,
        coveredWorkloadCount: coveredWorkloadIds.length,
        totalWorkloadCount: allocations.length,
        coversAllWorkloads: allocations.length > 0 && uncoveredWorkloadIds.length === 0,
        baseMonthlyPriceUsd,
        monthlyCreditAllowanceUsd: allowance,
        creditUtilizationPercent,
        capExhausted,
        overageCostUsd,
        effectivePlanOnlyUsd,
        effectiveTotalMonthlyUsd,
        apiSavingsVsPlanUsd,
        subscriptionCheaper,
        quotaWarningType,
        usedAnnualRate,
      };
    })
    .sort(
      (a, b) =>
        a.effectiveTotalMonthlyUsd - b.effectiveTotalMonthlyUsd ||
        a.plan.id.localeCompare(b.plan.id)
    );
}
