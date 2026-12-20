import type { Model, Plan, TaskPreset } from './schema';
import {
  resolveTaskCost,
  type BillingPeriod,
  type ExecutionMode,
  type TaskCostInput,
} from './pricing';

export interface BreakevenInput {
  preset: TaskPreset;
  monthlyRuns: number;
  executionMode?: ExecutionMode;
  billingPeriod?: BillingPeriod;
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
  | 'rolling-window'
  | 'hard-cap'
  | 'undisclosed'
  | null;

export interface PlanBasePriceResolution {
  baseMonthlyPriceUsd: number;
  usedAnnualRate: boolean;
  annualPriceUndisclosed: boolean;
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
  usedAnnualRate: boolean;
  annualPriceUndisclosed: boolean;
  monthlyCreditAllowanceUsd: number | null;
  capExhaustionRunsPerMonth: number | null;
  capExhausted: boolean;
  overageCostUsd: number;
  breakevenRunsPerMonth: number | null;
  subscriptionCheaper: boolean;
  hasQuotaWarning: boolean;
  quotaWarningType: PlanQuotaWarningType;
}

/**
 * 프롬프트 컨텍스트 길이가 별도로 지정된 경우 프리셋의 캐시 적중 비율을 유지하며
 * 입력/캐시 입력 토큰 수를 비례 조정한다.
 */
export function taskInputForBreakeven(
  preset: TaskPreset,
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
  plan: Plan,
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

export function estimateModelApi(models: Model[], input: BreakevenInput): ModelApiEstimate[] {
  const out: ModelApiEstimate[] = [];
  const allowed =
    input.preset.modality === null
      ? ['audio', 'image', 'video']
      : [input.preset.modality];
  const task = taskInputForBreakeven(input.preset, input.promptContextTokens);
  const effectivePrompt =
    input.promptContextTokens !== undefined && input.promptContextTokens !== null && input.promptContextTokens > 0
      ? input.promptContextTokens
      : task.inputTokens + task.cachedInputTokens;

  for (const m of models) {
    if (m.status !== 'active') continue;
    if (!allowed.includes(m.modality)) continue;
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
      longContextThreshold: m.officialPricing.longContextThreshold,
      exceedsContextWindow: m.contextWindow !== null && effectivePrompt > m.contextWindow,
    });
  }
  return out
    .filter((r) => r.monthlyApiUsd !== null)
    .sort((a, b) => (a.monthlyApiUsd ?? 0) - (b.monthlyApiUsd ?? 0));
}

export function breakevenForPlan(
  model: Model,
  plan: Plan,
  input: BreakevenInput
): PlanBreakeven {
  const task = taskInputForBreakeven(input.preset, input.promptContextTokens);
  const resolved = resolveTaskCost(model, task, {
    executionMode: input.executionMode ?? 'standard',
    promptContextTokens: input.promptContextTokens,
  });
  const perTask = resolved.costPerTask;
  const monthlyApiUsd = perTask !== null ? perTask * input.monthlyRuns : null;

  const { baseMonthlyPriceUsd, usedAnnualRate, annualPriceUndisclosed } =
    resolvePlanBaseMonthlyPrice(plan, input.billingPeriod ?? 'monthly');

  const allowance = plan.monthlyCreditAllowanceUsd ?? null;
  const capExhaustionRunsPerMonth =
    allowance !== null && perTask !== null && perTask > 0 ? allowance / perTask : null;
  const capExhausted =
    allowance !== null && monthlyApiUsd !== null && monthlyApiUsd > allowance;

  let overageCostUsd = 0;
  if (capExhausted && monthlyApiUsd !== null && allowance !== null && plan.overagePolicy === 'topup-credits') {
    const multiplier = plan.overageCreditMultiplier ?? 1;
    overageCostUsd = (monthlyApiUsd - allowance) * multiplier;
  }

  const effectiveMonthlyPlanUsd = baseMonthlyPriceUsd + overageCostUsd;
  const breakeven =
    perTask !== null && perTask > 0 ? baseMonthlyPriceUsd / perTask : null;

  const subscriptionCheaper =
    monthlyApiUsd !== null && monthlyApiUsd > effectiveMonthlyPlanUsd;

  let quotaWarningType: PlanQuotaWarningType = null;
  if (capExhausted) {
    quotaWarningType = 'credit-cap-exhausted';
  } else if (allowance !== null) {
    quotaWarningType = 'credit-cap';
  } else if (plan.quotaType === 'rolling-window') {
    quotaWarningType = 'rolling-window';
  } else if (plan.overagePolicy === 'hard-cap') {
    quotaWarningType = 'hard-cap';
  } else if (plan.quotaType === 'undisclosed') {
    quotaWarningType = 'undisclosed';
  }

  return {
    planId: plan.id,
    vendor: plan.vendor,
    name: plan.name,
    baseMonthlyPriceUsd,
    effectiveMonthlyPlanUsd,
    monthlyPriceUsd: baseMonthlyPriceUsd,
    usedAnnualRate,
    annualPriceUndisclosed,
    monthlyCreditAllowanceUsd: allowance,
    capExhaustionRunsPerMonth,
    capExhausted,
    overageCostUsd,
    breakevenRunsPerMonth: breakeven,
    subscriptionCheaper,
    hasQuotaWarning: quotaWarningType !== null,
    quotaWarningType,
  };
}
