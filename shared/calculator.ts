import type { Model, Plan, TaskPreset } from './schema';
import { costPerTaskFromPreset, type PricedModel } from './pricing';

export type CalculatorPreset = Pick<
  TaskPreset,
  'id' | 'inputTokens' | 'cachedInputTokens' | 'outputTokens' | 'modality'
>;

export type CalculatorModel = Pick<
  Model,
  'id' | 'name' | 'provider' | 'modality' | 'status' | 'performanceTier'
> &
  PricedModel;

export type CalculatorPlan = Pick<Plan, 'id' | 'vendor' | 'name' | 'monthlyPriceUsd'>;

export interface BreakevenInput {
  preset: CalculatorPreset;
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

export function estimateModelApi(
  models: CalculatorModel[],
  input: BreakevenInput
): ModelApiEstimate[] {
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
  return out
    .filter((r) => r.monthlyApiUsd !== null)
    .sort((a, b) => (a.monthlyApiUsd ?? 0) - (b.monthlyApiUsd ?? 0));
}

export function breakevenForPlan(
  model: PricedModel,
  plan: CalculatorPlan,
  input: BreakevenInput
): PlanBreakeven {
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
