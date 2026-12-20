import type { Model, Plan, TaskPreset } from './schema';
import { costPerTaskFromPreset, isLongContextTask, type BillingMode } from './pricing';

export interface BreakevenInput {
  preset: TaskPreset;
  monthlyRuns: number;
  billingMode?: BillingMode;
}

export interface ModelApiEstimate {
  modelId: string;
  modelName: string;
  provider: string;
  performanceTier: string;
  costPerTask: number | null;
  monthlyApiUsd: number | null;
  isLongContext: boolean;
  longContextUndisclosed: boolean;
}

export interface PlanBreakeven {
  planId: string;
  vendor: string;
  name: string;
  monthlyPriceUsd: number;
  breakevenRunsPerMonth: number | null;
  subscriptionCheaper: boolean;
}

export function estimateModelApi(models: Model[], input: BreakevenInput): ModelApiEstimate[] {
  const out: ModelApiEstimate[] = [];
  const billingMode = input.billingMode ?? 'standard';
  const allowed =
    input.preset.modality === null
      ? ['audio', 'image', 'video']
      : [input.preset.modality];
  for (const m of models) {
    if (m.status !== 'active') continue;
    if (!allowed.includes(m.modality)) continue;
    const isLongContext = isLongContextTask(m, input.preset);
    const longContextUndisclosed =
      isLongContext &&
      (m.officialPricing.longContextInputPer1M === null ||
        m.officialPricing.longContextOutputPer1M === null);
    const perTask = costPerTaskFromPreset(m, input.preset, billingMode);
    out.push({
      modelId: m.id,
      modelName: m.name,
      provider: m.provider,
      performanceTier: m.performanceTier,
      costPerTask: perTask,
      monthlyApiUsd: perTask === null ? null : perTask * input.monthlyRuns,
      isLongContext,
      longContextUndisclosed,
    });
  }
  return out.sort((a, b) => {
    if (a.monthlyApiUsd !== null && b.monthlyApiUsd !== null) {
      return a.monthlyApiUsd - b.monthlyApiUsd;
    }
    if ((a.monthlyApiUsd === null) !== (b.monthlyApiUsd === null)) {
      return a.monthlyApiUsd === null ? 1 : -1;
    }
    return a.modelName.localeCompare(b.modelName);
  });
}

export function breakevenForPlan(
  model: Model,
  plan: Plan,
  input: BreakevenInput
): PlanBreakeven {
  const billingMode = input.billingMode ?? 'standard';
  const perTask = costPerTaskFromPreset(model, input.preset, billingMode);
  const breakeven =
    perTask !== null && perTask > 0 ? plan.monthlyPriceUsd / perTask : null;
  return {
    planId: plan.id,
    vendor: plan.vendor,
    name: plan.name,
    monthlyPriceUsd: plan.monthlyPriceUsd,
    breakevenRunsPerMonth: breakeven,
    subscriptionCheaper: breakeven !== null && input.monthlyRuns > breakeven,
  };
}
