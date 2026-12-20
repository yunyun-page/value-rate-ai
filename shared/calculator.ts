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

export interface ModelPresetCost {
  modelId: string;
  modelName: string;
  provider: string;
  performanceTier: string;
  costPerTask: number;
}

export function computePresetModelCosts(
  models: Model[],
  preset: TaskPreset
): ModelPresetCost[] {
  const out: ModelPresetCost[] = [];
  const allowed =
    preset.modality === null
      ? ['audio', 'image', 'video']
      : [preset.modality];
  for (const m of models) {
    if (m.status !== 'active') continue;
    if (!allowed.includes(m.modality)) continue;
    const perTask = costPerTaskFromPreset(m, preset);
    if (perTask === null) continue;
    out.push({
      modelId: m.id,
      modelName: m.name,
      provider: m.provider,
      performanceTier: m.performanceTier,
      costPerTask: perTask,
    });
  }
  out.sort((a, b) => a.costPerTask - b.costPerTask);
  return out;
}

export function scalePresetModelCosts(
  baseRows: ModelPresetCost[],
  monthlyRuns: number
): ModelApiEstimate[] {
  const scaled: ModelApiEstimate[] = baseRows.map((row) => ({
    modelId: row.modelId,
    modelName: row.modelName,
    provider: row.provider,
    performanceTier: row.performanceTier,
    costPerTask: row.costPerTask,
    monthlyApiUsd: row.costPerTask * monthlyRuns,
  }));
  if (monthlyRuns < 0) {
    scaled.sort((a, b) => (a.monthlyApiUsd ?? 0) - (b.monthlyApiUsd ?? 0));
  }
  return scaled;
}

export function estimateModelApi(models: Model[], input: BreakevenInput): ModelApiEstimate[] {
  if (input.monthlyRuns > 0) {
    return scalePresetModelCosts(
      computePresetModelCosts(models, input.preset),
      input.monthlyRuns
    );
  }
  const out: ModelApiEstimate[] = [];
  const allowed =
    input.preset.modality === null
      ? ['audio', 'image', 'video']
      : [input.preset.modality];
  for (const m of models) {
    if (m.status !== 'active') continue;
    if (!allowed.includes(m.modality)) continue;
    const perTask = costPerTaskFromPreset(m, input.preset);
    if (perTask === null) continue;
    out.push({
      modelId: m.id,
      modelName: m.name,
      provider: m.provider,
      performanceTier: m.performanceTier,
      costPerTask: perTask,
      monthlyApiUsd: perTask * input.monthlyRuns,
    });
  }
  return out.sort((a, b) => (a.monthlyApiUsd ?? 0) - (b.monthlyApiUsd ?? 0));
}

export function breakevenForPlan(
  model: Model,
  plan: Plan,
  input: BreakevenInput,
  precomputedCostPerTask?: number | null
): PlanBreakeven {
  const perTask =
    precomputedCostPerTask !== undefined
      ? precomputedCostPerTask
      : costPerTaskFromPreset(model, input.preset);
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
