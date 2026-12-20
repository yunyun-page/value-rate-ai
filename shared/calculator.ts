import type { Model, OveragePolicy, Plan, QuotaType, TaskPreset } from './schema';
import { allowedModalitiesForPreset, costPerTaskFromPreset } from './pricing';

export type BillingCycle = 'monthly' | 'annual';

export interface BreakevenInput {
  preset: TaskPreset;
  monthlyRuns: number;
  billingCycle?: BillingCycle;
}

export interface ModelApiEstimate {
  modelId: string;
  modelName: string;
  provider: string;
  performanceTier: string;
  costPerTask: number | null;
  monthlyApiUsd: number | null;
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
  monthlyPriceUsd: number;
  baseMonthlyPriceUsd: number;
  annualMonthlyPriceUsd: number | null;
  billingCycle: BillingCycle;
  usedAnnualPrice: boolean;
  annualAvailable: boolean;
  isIncluded: boolean;
  breakevenRunsPerMonth: number | null;
  subscriptionCheaper: boolean;
  quotaType: QuotaType;
  quotaSummary: string | null;
  overagePolicy: OveragePolicy;
  hasQuotaLimit: boolean;
  quotaCaveat: boolean;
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

export function resolvePlanMonthlyPrice(
  plan: Plan,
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

export function estimateModelApi(models: Model[], input: BreakevenInput): ModelApiEstimate[] {
  const out: ModelApiEstimate[] = [];
  const allowed = allowedModalitiesForPreset(input.preset);
  for (const m of models) {
    if (m.status !== 'active') continue;
    if (!allowed.includes(m.modality)) continue;
    const perTask = costPerTaskFromPreset(m, input.preset);
    out.push({
      modelId: m.id,
      modelName: m.name,
      provider: m.provider,
      performanceTier: m.performanceTier,
      costPerTask: perTask,
      monthlyApiUsd: perTask === null ? null : perTask * input.monthlyRuns,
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
  model: Model,
  plan: Plan,
  input: BreakevenInput
): PlanBreakeven {
  const billingCycle = input.billingCycle ?? 'monthly';
  const resolved = resolvePlanMonthlyPrice(plan, billingCycle);
  const isIncluded = plan.includedModelIds.includes(model.id);
  const perTask = costPerTaskFromPreset(model, input.preset);
  const breakeven =
    isIncluded && perTask !== null && perTask > 0
      ? resolved.effectiveMonthlyPriceUsd / perTask
      : null;
  const subscriptionCheaper =
    isIncluded && breakeven !== null && input.monthlyRuns > breakeven;
  const hasQuotaLimit = plan.quotaType !== 'unlimited';

  return {
    planId: plan.id,
    vendor: plan.vendor,
    name: plan.name,
    monthlyPriceUsd: resolved.effectiveMonthlyPriceUsd,
    baseMonthlyPriceUsd: resolved.baseMonthlyPriceUsd,
    annualMonthlyPriceUsd: resolved.annualMonthlyPriceUsd,
    billingCycle: resolved.billingCycle,
    usedAnnualPrice: resolved.usedAnnualPrice,
    annualAvailable: resolved.annualAvailable,
    isIncluded,
    breakevenRunsPerMonth: breakeven,
    subscriptionCheaper,
    quotaType: plan.quotaType,
    quotaSummary: plan.quotaSummary,
    overagePolicy: plan.overagePolicy,
    hasQuotaLimit,
    quotaCaveat: subscriptionCheaper && hasQuotaLimit,
  };
}

export function summarizePlanBreakeven(
  models: Model[],
  plan: Plan,
  input: BreakevenInput
): PlanBreakevenSummary {
  const billingCycle = input.billingCycle ?? 'monthly';
  const resolved = resolvePlanMonthlyPrice(plan, billingCycle);
  const allRows = estimateModelApi(models, input);
  const includedSet = new Set(plan.includedModelIds);
  const includedRows = allRows.filter((r) => includedSet.has(r.modelId));

  const includedPriced = includedRows.filter((r) => r.monthlyApiUsd !== null);
  const includedUndisclosedCount = includedRows.length - includedPriced.length;
  const undisclosedCount = allRows.filter((r) => r.monthlyApiUsd === null).length;

  const cheapest = includedPriced[0] ?? null;
  let apiCheaperCount = 0;
  let subCheaperCount = 0;
  for (const r of includedPriced) {
    if ((r.monthlyApiUsd ?? 0) <= resolved.effectiveMonthlyPriceUsd) {
      apiCheaperCount += 1;
    } else {
      subCheaperCount += 1;
    }
  }

  const bestDiff =
    cheapest && cheapest.monthlyApiUsd !== null
      ? resolved.effectiveMonthlyPriceUsd - cheapest.monthlyApiUsd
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
