import type {
  Model,
  OveragePolicy,
  Plan,
  PlanQuotaWindow,
  QuotaBasis,
  QuotaType,
  QuotaUnit,
  QuotaWindow,
  TaskPreset,
} from './types.js';
import {
  allowedModalitiesForPreset,
  checkModelTokenLimits,
  costPerTaskFromPreset,
  resolvePresetTaskCost,
  resolveTaskCost,
  type BillingPeriod,
  type ExecutionMode,
  type PricingWindow,
  type PresetCostInput,
  type PresetPricedModel,
  type TaskCostInput,
  type TaskCostOptions,
} from './pricing.js';

export type BillingCycle = 'monthly' | 'annual';

export type CalculatorPreset = Pick<TaskPreset, 'id'> & PresetCostInput;

export type CalculatorModel = Pick<
  Model,
  | 'id'
  | 'name'
  | 'provider'
  | 'modality'
  | 'status'
  | 'performanceTier'
  | 'contextWindow'
  | 'maxOutputTokens'
> &
  Partial<Pick<Model, 'isReasoning' | 'maxOutputTokens'>> &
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
> &
  Partial<
    Pick<
      Plan,
      | 'quotaWindows'
      | 'sharedQuota'
      | 'promotionPriceUsd'
      | 'promotionEndsAt'
      | 'listPriceUsd'
      | 'lastVerifiedAt'
    >
  >;

export interface BreakevenInput {
  preset: CalculatorPreset;
  monthlyRuns: number;
  billingCycle?: BillingCycle;
  billingPeriod?: BillingPeriod;
  executionMode?: ExecutionMode;
  pricingWindow?: PricingWindow;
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
  appliedOffPeak: boolean;
  appliedOffPeakDiscountPercent: number | null;
  appliedLongContext: boolean;
  longContextRatesUndisclosed: boolean;
  cacheWriteRatesUndisclosed: boolean;
  longContextThreshold: number | null;
  exceedsContextWindow: boolean;
  exceedsMaxOutput: boolean;
  isFeasible: boolean;
}

export type PlanQuotaWarningType =
  | 'credit-cap-exhausted'
  | 'credit-cap'
  | 'credit-allowance-unknown'
  | 'rolling-window'
  | 'hard-cap'
  | 'undisclosed'
  | null;

export type PlanCostVerdict =
  | 'api-cheaper'
  | 'subscription-cheaper'
  | 'cost-parity'
  | 'undisclosed';

/** Display-precision tolerance ($0.005 -> rounds to $0.00) for treating API and plan costs as equal. */
export const COST_PARITY_TOLERANCE_USD = 0.005;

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
  costVerdict: PlanCostVerdict;
  quotaType: QuotaType;
  quotaSummary: string | null;
  overagePolicy: OveragePolicy;
  hasQuotaLimit: boolean;
  quotaCaveat: boolean;
  hasQuotaWarning: boolean;
  quotaWarningType: PlanQuotaWarningType;
  effectiveMonthlyCapacity: number | null;
  bindingWindow: QuotaWindow | null;
  quotaBasis: QuotaBasis | 'none';
  rankability: 'comparable' | 'benchmark-only' | 'unranked';
}

export const QUOTA_WINDOW_MONTHLY_MULTIPLIER: Record<QuotaWindow, number> = {
  '5h': 35.2,
  daily: 22,
  weekly: 4.4,
  monthly: 1,
};

export interface PlanQuotaWindowCapacity {
  window: QuotaWindow;
  unit: QuotaUnit;
  limit: number;
  basis: QuotaBasis;
  monthlyCapacity: number | null;
  shared: boolean;
}

export interface PlanQuotaCapacity {
  effectiveMonthlyCapacity: number | null;
  bindingWindow: QuotaWindow | null;
  quotaBasis: QuotaBasis | 'none';
  rankability: 'comparable' | 'benchmark-only' | 'unranked';
  windows: PlanQuotaWindowCapacity[];
}

/**
 * 구독 요금제의 창별(5h/daily/weekly/monthly) 쿼터를 월 환산 용량으로 변환한다.
 * - requests: 한도 자체가 요청 수
 * - tokens: 한도 ÷ 프리셋 총 토큰 수
 * - usd: 한도 ÷ 작업당 비용
 * - credits / energy_kwh: 일반화된 환산 계수가 없으므로 null (추측 금지)
 * effectiveMonthlyCapacity는 모든 양수 창 용량 중 최소값(min)이며,
 * 대응하는 창을 bindingWindow로 기록한다(calculate-ai-cost 패턴).
 */
export function computePlanQuotaCapacity(
  plan: Partial<Pick<CalculatorPlan, 'quotaWindows' | 'sharedQuota' | 'quotaType' | 'monthlyCreditAllowanceUsd'>>,
  preset: Pick<
    CalculatorPreset,
    'inputTokens' | 'cachedInputTokens' | 'outputTokens'
  > &
    Partial<Pick<CalculatorPreset, 'modality'>>,
  costPerTaskUsd: number | null
): PlanQuotaCapacity {
  const quotaWindows: PlanQuotaWindow[] = plan.quotaWindows ?? [];
  const totalTokens =
    preset.inputTokens + preset.cachedInputTokens + preset.outputTokens;

  const windows: PlanQuotaWindowCapacity[] = quotaWindows.map((win) => {
    let base: number | null = null;
    if (win.unit === 'requests') {
      base = win.limit;
    } else if (win.unit === 'tokens') {
      base = totalTokens > 0 ? win.limit / totalTokens : null;
    } else if (win.unit === 'usd') {
      base = costPerTaskUsd !== null && costPerTaskUsd > 0 ? win.limit / costPerTaskUsd : null;
    }
    const multiplier = QUOTA_WINDOW_MONTHLY_MULTIPLIER[win.window];
    return {
      window: win.window,
      unit: win.unit,
      limit: win.limit,
      basis: win.basis,
      monthlyCapacity: base === null ? null : base * multiplier,
      shared: win.shared === true || plan.sharedQuota === true,
    };
  });

  let effectiveMonthlyCapacity: number | null = null;
  let bindingWindow: QuotaWindow | null = null;
  for (const win of windows) {
    if (win.monthlyCapacity === null || win.monthlyCapacity <= 0) continue;
    if (effectiveMonthlyCapacity === null || win.monthlyCapacity < effectiveMonthlyCapacity) {
      effectiveMonthlyCapacity = win.monthlyCapacity;
      bindingWindow = win.window;
    }
  }

  let quotaBasis: QuotaBasis | 'none' = 'none';
  if (windows.length > 0) {
    quotaBasis = windows.some((w) => w.basis === 'estimated') ? 'estimated' : 'published';
  }

  let rankability: PlanQuotaCapacity['rankability'] = 'unranked';
  if (effectiveMonthlyCapacity !== null) {
    rankability = 'comparable';
  } else if (
    (plan.quotaType !== undefined && plan.quotaType !== 'undisclosed') ||
    (plan.monthlyCreditAllowanceUsd !== undefined && plan.monthlyCreditAllowanceUsd !== null)
  ) {
    rankability = 'benchmark-only';
  }

  return {
    effectiveMonthlyCapacity,
    bindingWindow,
    quotaBasis,
    rankability,
    windows,
  };
}

export interface TeamScenarioInput {
  seats: number;
  activePercent: number;
  tasksPerActivePersonPerDay: number;
  workingDaysPerMonth: number;
  peakTasksPerHour: number;
  limitWindowHours: number;
  tasksPerWindow: number | null;
  monthlyPricePerSeatUsd: number;
  costPerTaskUsd?: number | null;
}

export interface TeamScenarioResult {
  monthlyTasks: number;
  peakTasksPerWindow: number;
  subscriptionsPerActivePerson: number;
  totalSubscriptions: number;
  monthlySubscriptionCostUsd: number;
  apiMonthlyCostUsd: number | null;
  subscriptionCheaper: boolean | null;
}

/**
 * measuredlab 패턴의 팀 시나리오: 활성 좌석·피크 시간대·한도 창으로 필요 구독 수(한도 벽)를 계산한다.
 * tasksPerWindow 미공개(추측 금지) 시 활성 좌석 1인당 1구독으로 계산한다.
 */
export function computeTeamScenario(input: TeamScenarioInput): TeamScenarioResult {
  const seats = Math.max(0, input.seats);
  const activeRatio = Math.max(0, Math.min(1, input.activePercent / 100));
  const activeSeats = seats * activeRatio;
  const inactiveSeats = Math.max(0, seats - activeSeats);
  const tasksPerDay = Math.max(0, input.tasksPerActivePersonPerDay);
  const workingDays = Math.max(0, input.workingDaysPerMonth);
  const monthlyTasks =
    (activeSeats * tasksPerDay + inactiveSeats * tasksPerDay * 0.15) * workingDays;
  const peakTasksPerWindow =
    Math.max(0, input.peakTasksPerHour) * Math.max(0, input.limitWindowHours);
  const subscriptionsPerActivePerson =
    input.tasksPerWindow !== null && input.tasksPerWindow > 0
      ? Math.max(1, Math.ceil(peakTasksPerWindow / input.tasksPerWindow))
      : 1;
  const totalSubscriptions =
    Math.ceil(activeSeats) * subscriptionsPerActivePerson + Math.ceil(inactiveSeats);
  const monthlySubscriptionCostUsd =
    totalSubscriptions * Math.max(0, input.monthlyPricePerSeatUsd);
  const apiMonthlyCostUsd =
    input.costPerTaskUsd !== undefined && input.costPerTaskUsd !== null
      ? monthlyTasks * input.costPerTaskUsd
      : null;
  const subscriptionCheaper =
    apiMonthlyCostUsd === null ? null : monthlySubscriptionCostUsd < apiMonthlyCostUsd;
  return {
    monthlyTasks,
    peakTasksPerWindow,
    subscriptionsPerActivePerson,
    totalSubscriptions,
    monthlySubscriptionCostUsd,
    apiMonthlyCostUsd,
    subscriptionCheaper,
  };
}

export const VALUE_TIE_WASTE_USD = 0.5;

/**
 * 인접 플랜의 가치 차이가 월 $0.50 미만이면 동률로 처리한다(calculate-ai-cost 패턴).
 */
export function computeValueTieWasteUsd(
  cheaperMonthlyCostUsd: number,
  cheaperValue: number,
  betterValue: number
): number | null {
  if (!(betterValue > 0) || !(cheaperValue > 0) || cheaperMonthlyCostUsd < 0) return null;
  return cheaperMonthlyCostUsd * (1 - cheaperValue / betterValue);
}

export function isValueTie(
  cheaperMonthlyCostUsd: number,
  cheaperValue: number,
  betterValue: number
): boolean {
  const waste = computeValueTieWasteUsd(cheaperMonthlyCostUsd, cheaperValue, betterValue);
  return waste !== null && waste < VALUE_TIE_WASTE_USD;
}

export interface PlanBreakevenSummary {
  allRows: ModelApiEstimate[];
  includedRows: ModelApiEstimate[];
  pricedCount: number;
  includedUndisclosedCount: number;
  undisclosedCount: number;
  infeasibleCount: number;
  cheapest: ModelApiEstimate | null;
  apiCheaperCount: number;
  subCheaperCount: number;
  parityCount: number;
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
 * 프롬프트 컨텍스트 길이가 별도로 지정된 경우 프리셋의 캐시 적중·쓰기 비율을 유지하며
 * 입력/캐시 입력/캐시 쓰기 토큰 수를 비례 조정한다.
 * 멀티턴 에이전트 필드(turnsPerRun, contextGrowthPerTurn, cacheWriteTokens, reasoningTokenMultiplier)도 함께 보존한다.
 */
export function taskInputForBreakeven(
  preset: Pick<TaskPreset, 'inputTokens' | 'cachedInputTokens' | 'outputTokens'> &
    Partial<
      Pick<
        TaskPreset,
        'cacheWriteTokens' | 'turnsPerRun' | 'contextGrowthPerTurn' | 'reasoningTokenMultiplier'
      >
    >,
  promptContextTokens?: number | null
): TaskCostInput {
  const agenticFields: Partial<TaskCostInput> = {
    ...(preset.turnsPerRun !== undefined ? { turnsPerRun: preset.turnsPerRun } : {}),
    ...(preset.contextGrowthPerTurn !== undefined
      ? { contextGrowthPerTurn: preset.contextGrowthPerTurn }
      : {}),
    ...(preset.reasoningTokenMultiplier !== undefined
      ? { reasoningTokenMultiplier: preset.reasoningTokenMultiplier }
      : {}),
  };

  if (
    promptContextTokens === undefined ||
    promptContextTokens === null ||
    promptContextTokens <= 0
  ) {
    return {
      inputTokens: preset.inputTokens,
      cachedInputTokens: preset.cachedInputTokens,
      outputTokens: preset.outputTokens,
      ...(preset.cacheWriteTokens !== undefined
        ? { cacheWriteTokens: preset.cacheWriteTokens }
        : {}),
      ...agenticFields,
    };
  }
  const baseCacheWrite = Math.max(0, Math.floor(preset.cacheWriteTokens ?? 0));
  const basePrompt = preset.inputTokens + preset.cachedInputTokens + baseCacheWrite;
  const cacheRatio = basePrompt > 0 ? preset.cachedInputTokens / basePrompt : 0;
  const cacheWriteRatio = basePrompt > 0 ? baseCacheWrite / basePrompt : 0;
  const totalPrompt = Math.round(promptContextTokens);
  const cachedInputTokens = Math.round(totalPrompt * cacheRatio);
  const cacheWriteTokens =
    preset.cacheWriteTokens !== undefined ? Math.round(totalPrompt * cacheWriteRatio) : undefined;
  const inputTokens = Math.max(0, totalPrompt - cachedInputTokens - (cacheWriteTokens ?? 0));
  return {
    inputTokens,
    cachedInputTokens,
    outputTokens: preset.outputTokens,
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...agenticFields,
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

  for (const m of models) {
    if (m.status !== 'active') continue;
    if (!allowed.includes(m.modality)) continue;

    if (preset.modality !== 'text') {
      const resolved = resolvePresetTaskCost(m, preset, {
        executionMode: options.executionMode ?? 'standard',
        pricingWindow: options.pricingWindow,
        promptContextTokens: options.promptContextTokens,
      });
      out.push({
        modelId: m.id,
        modelName: m.name,
        provider: m.provider,
        performanceTier: m.performanceTier,
        costPerTask: resolved.costPerTask,
        appliedBatchDiscountPercent: resolved.appliedBatchDiscountPercent,
        appliedOffPeak: false,
        appliedOffPeakDiscountPercent: null,
        appliedLongContext: false,
        longContextRatesUndisclosed: false,
        cacheWriteRatesUndisclosed: false,
        longContextThreshold: m.officialPricing.longContextThreshold ?? null,
        exceedsContextWindow: false,
        exceedsMaxOutput: false,
        isFeasible: true,
      });
      continue;
    }

    const resolved = resolveTaskCost(m, task, {
      executionMode: options.executionMode ?? 'standard',
      pricingWindow: options.pricingWindow,
      promptContextTokens: options.promptContextTokens,
    });
    const limits = checkModelTokenLimits(m, task, preset);
    out.push({
      modelId: m.id,
      modelName: m.name,
      provider: m.provider,
      performanceTier: m.performanceTier,
      costPerTask: resolved.costPerTask,
      appliedBatchDiscountPercent: resolved.appliedBatchDiscountPercent,
      appliedOffPeak: resolved.appliedOffPeak,
      appliedOffPeakDiscountPercent: resolved.appliedOffPeakDiscountPercent,
      appliedLongContext: resolved.appliedLongContext,
      longContextRatesUndisclosed: resolved.longContextRatesUndisclosed,
      cacheWriteRatesUndisclosed: resolved.cacheWriteRatesUndisclosed,
      longContextThreshold: m.officialPricing.longContextThreshold ?? null,
      exceedsContextWindow: limits.exceedsContextWindow,
      exceedsMaxOutput: limits.exceedsMaxOutput,
      isFeasible: !limits.exceedsContextWindow && !limits.exceedsMaxOutput,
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
        pricingWindow: input.pricingWindow,
        promptContextTokens: input.promptContextTokens,
      }),
      input.monthlyRuns
    );
  }
  const out: ModelApiEstimate[] = [];
  const allowed = allowedModalitiesForPreset(input.preset);
  const task = taskInputForBreakeven(input.preset, input.promptContextTokens);

  for (const m of models) {
    if (m.status !== 'active') continue;
    if (!allowed.includes(m.modality)) continue;

    if (input.preset.modality !== 'text') {
      const resolved = resolvePresetTaskCost(m, input.preset, {
        executionMode: input.executionMode ?? 'standard',
        pricingWindow: input.pricingWindow,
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
        appliedOffPeak: false,
        appliedOffPeakDiscountPercent: null,
        appliedLongContext: false,
        longContextRatesUndisclosed: false,
        cacheWriteRatesUndisclosed: false,
        longContextThreshold: m.officialPricing.longContextThreshold ?? null,
        exceedsContextWindow: false,
        exceedsMaxOutput: false,
        isFeasible: true,
      });
      continue;
    }

    const resolved = resolveTaskCost(m, task, {
      executionMode: input.executionMode ?? 'standard',
      pricingWindow: input.pricingWindow,
      promptContextTokens: input.promptContextTokens,
    });
    const limits = checkModelTokenLimits(m, task, input.preset);
    out.push({
      modelId: m.id,
      modelName: m.name,
      provider: m.provider,
      performanceTier: m.performanceTier,
      costPerTask: resolved.costPerTask,
      monthlyApiUsd:
        resolved.costPerTask === null ? null : resolved.costPerTask * input.monthlyRuns,
      appliedBatchDiscountPercent: resolved.appliedBatchDiscountPercent,
      appliedOffPeak: resolved.appliedOffPeak,
      appliedOffPeakDiscountPercent: resolved.appliedOffPeakDiscountPercent,
      appliedLongContext: resolved.appliedLongContext,
      longContextRatesUndisclosed: resolved.longContextRatesUndisclosed,
      cacheWriteRatesUndisclosed: resolved.cacheWriteRatesUndisclosed,
      longContextThreshold: m.officialPricing.longContextThreshold ?? null,
      exceedsContextWindow: limits.exceedsContextWindow,
      exceedsMaxOutput: limits.exceedsMaxOutput,
      isFeasible: !limits.exceedsContextWindow && !limits.exceedsMaxOutput,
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
      pricingWindow: input.pricingWindow,
      promptContextTokens: input.promptContextTokens,
    });
  } else {
    const task = taskInputForBreakeven(input.preset, input.promptContextTokens);
    perTask = resolveTaskCost(model, task, {
      executionMode: input.executionMode ?? 'standard',
      pricingWindow: input.pricingWindow,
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
  if (capExhausted && monthlyApiUsd !== null && allowance !== null) {
    if (plan.overagePolicy === 'topup-credits') {
      const multiplier = plan.overageCreditMultiplier ?? 1;
      overageCostUsd = (monthlyApiUsd - allowance) * multiplier;
    } else if (plan.overagePolicy === 'payg-api') {
      overageCostUsd = monthlyApiUsd - allowance;
    }
  }

  const effectiveMonthlyPlanUsd = baseMonthlyPriceUsd + overageCostUsd;
  let breakeven: number | null = null;
  if (isIncluded && perTask !== null && perTask > 0) {
    if (allowance !== null && allowance <= baseMonthlyPriceUsd) {
      if (plan.overagePolicy === 'topup-credits') {
        const multiplier = plan.overageCreditMultiplier ?? 1;
        if (multiplier < 1) {
          const breakevenApiUsd = (baseMonthlyPriceUsd - allowance * multiplier) / (1 - multiplier);
          breakeven = breakevenApiUsd / perTask;
        }
      } else if (plan.overagePolicy !== 'hard-cap' && plan.overagePolicy !== 'payg-api') {
        breakeven = baseMonthlyPriceUsd / perTask;
      }
    } else {
      breakeven = baseMonthlyPriceUsd / perTask;
    }
  }

  let costVerdict: PlanCostVerdict;
  if (monthlyApiUsd === null) {
    costVerdict = 'undisclosed';
  } else if (!isIncluded) {
    costVerdict = 'api-cheaper';
  } else if (Math.abs(effectiveMonthlyPlanUsd - monthlyApiUsd) < COST_PARITY_TOLERANCE_USD) {
    costVerdict = 'cost-parity';
  } else if (monthlyApiUsd > effectiveMonthlyPlanUsd) {
    costVerdict = 'subscription-cheaper';
  } else {
    costVerdict = 'api-cheaper';
  }

  const subscriptionCheaper = costVerdict === 'subscription-cheaper';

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
  const quotaCapacity = computePlanQuotaCapacity(plan, input.preset, perTask);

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
    costVerdict,
    quotaType: plan.quotaType,
    quotaSummary: plan.quotaSummary,
    overagePolicy: plan.overagePolicy,
    hasQuotaLimit,
    quotaCaveat: subscriptionCheaper && hasQuotaLimit,
    hasQuotaWarning: quotaWarningType !== null,
    quotaWarningType,
    effectiveMonthlyCapacity: quotaCapacity.effectiveMonthlyCapacity,
    bindingWindow: quotaCapacity.bindingWindow,
    quotaBasis: quotaCapacity.quotaBasis,
    rankability: quotaCapacity.rankability,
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

  const includedFeasible = includedRows.filter((r) => r.isFeasible);
  const infeasibleCount = includedRows.length - includedFeasible.length;
  const includedPriced = includedFeasible.filter((r) => r.monthlyApiUsd !== null);
  const includedUndisclosedCount = includedFeasible.length - includedPriced.length;
  const undisclosedCount = allRows.filter((r) => r.monthlyApiUsd === null).length;

  const cheapest = includedPriced[0] ?? null;
  let cheapestCmp: PlanBreakeven | null = null;
  let apiCheaperCount = 0;
  let subCheaperCount = 0;
  let parityCount = 0;
  let capExhaustedCount = 0;

  for (const r of includedPriced) {
    const model = modelById.get(r.modelId);
    if (!model) continue;
    const cmp = breakevenForPlan(model, plan, input, r.costPerTask);
    if (cheapest && r.modelId === cheapest.modelId && cheapestCmp === null) {
      cheapestCmp = cmp;
    }
    if (cmp.costVerdict === 'subscription-cheaper') {
      subCheaperCount += 1;
    } else if (cmp.costVerdict === 'cost-parity') {
      parityCount += 1;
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
    infeasibleCount,
    cheapest,
    apiCheaperCount,
    subCheaperCount,
    parityCount,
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
