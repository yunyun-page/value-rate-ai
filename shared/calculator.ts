import type { Model, Plan, TaskPreset } from './schema';
import { costPerTaskFromPreset } from './pricing';

export interface BreakevenInput {
  preset: TaskPreset;
  monthlyRuns: number;
}

export interface ModelApiEstimate {
  modelId: string;
  modelName: string;
  provider: string;
  performanceTier: string;
  costPerTask: number | null;
  monthlyApiUsd: number | null;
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
  const allowed =
    input.preset.modality === null
      ? ['audio', 'image', 'video']
      : [input.preset.modality];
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
    if (a.monthlyApiUsd === null && b.monthlyApiUsd === null) return 0;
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
  if (!plan.includedModelIds.includes(model.id)) {
    return {
      planId: plan.id,
      vendor: plan.vendor,
      name: plan.name,
      monthlyPriceUsd: plan.monthlyPriceUsd,
      breakevenRunsPerMonth: null,
      subscriptionCheaper: false,
    };
  }
  const perTask = costPerTaskFromPreset(model, input.preset);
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
