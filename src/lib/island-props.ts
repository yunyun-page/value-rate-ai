import type {
  Model,
  ModelBenchmarks,
  OfficialPricing,
  Plan,
  TaskPreset,
} from '../../shared/schema';

export type ProjectedTaskPreset = Pick<
  TaskPreset,
  'id' | 'label' | 'inputTokens' | 'cachedInputTokens' | 'outputTokens' | 'modality'
>;

export type ActivePlanRef = Pick<Plan, 'id' | 'name' | 'status' | 'includedModelIds'>;

export type LeaderboardModel = Pick<
  Model,
  'id' | 'apiModelId' | 'name' | 'provider' | 'modality' | 'status' | 'performanceTier'
> & {
  benchmarks: Pick<ModelBenchmarks, 'general' | 'coding' | 'reasoning'>;
  officialPricing: Pick<OfficialPricing, 'inputPer1M' | 'cachedInputPer1M' | 'outputPer1M'>;
};

export type BreakevenModel = Pick<
  Model,
  'id' | 'name' | 'provider' | 'modality' | 'status' | 'performanceTier'
> & {
  officialPricing: Pick<OfficialPricing, 'inputPer1M' | 'cachedInputPer1M' | 'outputPer1M'>;
};

export type BreakevenPlan = Pick<Plan, 'id' | 'vendor' | 'name' | 'monthlyPriceUsd' | 'status'>;

export type CompareModel = Pick<
  Model,
  | 'id'
  | 'name'
  | 'provider'
  | 'modality'
  | 'status'
  | 'contextWindow'
  | 'maxOutputTokens'
  | 'performanceTier'
  | 'isReasoning'
> & {
  benchmarks: Pick<ModelBenchmarks, 'general' | 'coding' | 'reasoning'>;
  officialPricing: Pick<OfficialPricing, 'inputPer1M' | 'cachedInputPer1M' | 'outputPer1M'>;
};

export type ComparePlan = Pick<
  Plan,
  | 'id'
  | 'vendor'
  | 'name'
  | 'category'
  | 'priceTier'
  | 'monthlyPriceUsd'
  | 'annualMonthlyPriceUsd'
  | 'quotaType'
  | 'quotaSummary'
  | 'overagePolicy'
  | 'includedModelIds'
  | 'bestForTasks'
  | 'status'
> & {
  sourceCount: number;
};

export type CatalogModel = Pick<
  Model,
  | 'id'
  | 'apiModelId'
  | 'name'
  | 'provider'
  | 'modality'
  | 'status'
  | 'performanceTier'
  | 'isReasoning'
  | 'contextWindow'
  | 'highlights'
  | 'summary'
  | 'cautionReason'
> & {
  sourceUrls: string[];
  benchmarks: Pick<ModelBenchmarks, 'general' | 'coding' | 'reasoning'>;
  officialPricing: Pick<
    OfficialPricing,
    'inputPer1M' | 'cachedInputPer1M' | 'outputPer1M' | 'unitNote'
  >;
};

export function projectTaskPresets(presets: TaskPreset[]): ProjectedTaskPreset[] {
  return presets.map((p) => ({
    id: p.id,
    label: p.label,
    inputTokens: p.inputTokens,
    cachedInputTokens: p.cachedInputTokens,
    outputTokens: p.outputTokens,
    modality: p.modality,
  }));
}

export function projectActivePlanRefs(plans: Plan[]): ActivePlanRef[] {
  return plans
    .filter((p) => p.status === 'active')
    .map((p) => ({
      id: p.id,
      name: p.name,
      status: p.status,
      includedModelIds: p.includedModelIds,
    }));
}

export function projectLeaderboardModels(models: Model[]): LeaderboardModel[] {
  return models
    .filter((m) => m.status === 'active')
    .map((m) => ({
      id: m.id,
      apiModelId: m.apiModelId,
      name: m.name,
      provider: m.provider,
      modality: m.modality,
      status: m.status,
      performanceTier: m.performanceTier,
      benchmarks: {
        general: m.benchmarks.general,
        coding: m.benchmarks.coding,
        reasoning: m.benchmarks.reasoning,
      },
      officialPricing: {
        inputPer1M: m.officialPricing.inputPer1M,
        cachedInputPer1M: m.officialPricing.cachedInputPer1M,
        outputPer1M: m.officialPricing.outputPer1M,
      },
    }));
}

export function projectBreakevenModels(models: Model[]): BreakevenModel[] {
  return models
    .filter((m) => m.status === 'active')
    .map((m) => ({
      id: m.id,
      name: m.name,
      provider: m.provider,
      modality: m.modality,
      status: m.status,
      performanceTier: m.performanceTier,
      officialPricing: {
        inputPer1M: m.officialPricing.inputPer1M,
        cachedInputPer1M: m.officialPricing.cachedInputPer1M,
        outputPer1M: m.officialPricing.outputPer1M,
      },
    }));
}

export function projectBreakevenPlans(plans: Plan[]): BreakevenPlan[] {
  return plans
    .filter((p) => p.status === 'active' && p.monthlyPriceUsd > 0)
    .map((p) => ({
      id: p.id,
      vendor: p.vendor,
      name: p.name,
      monthlyPriceUsd: p.monthlyPriceUsd,
      status: p.status,
    }));
}

export function projectCompareModels(models: Model[]): CompareModel[] {
  return models.map((m) => ({
    id: m.id,
    name: m.name,
    provider: m.provider,
    modality: m.modality,
    status: m.status,
    contextWindow: m.contextWindow,
    maxOutputTokens: m.maxOutputTokens,
    performanceTier: m.performanceTier,
    isReasoning: m.isReasoning,
    benchmarks: {
      general: m.benchmarks.general,
      coding: m.benchmarks.coding,
      reasoning: m.benchmarks.reasoning,
    },
    officialPricing: {
      inputPer1M: m.officialPricing.inputPer1M,
      cachedInputPer1M: m.officialPricing.cachedInputPer1M,
      outputPer1M: m.officialPricing.outputPer1M,
    },
  }));
}

export function projectComparePlans(plans: Plan[]): ComparePlan[] {
  return plans.map((p) => ({
    id: p.id,
    vendor: p.vendor,
    name: p.name,
    category: p.category,
    priceTier: p.priceTier,
    monthlyPriceUsd: p.monthlyPriceUsd,
    annualMonthlyPriceUsd: p.annualMonthlyPriceUsd,
    quotaType: p.quotaType,
    quotaSummary: p.quotaSummary,
    overagePolicy: p.overagePolicy,
    includedModelIds: p.includedModelIds,
    bestForTasks: p.bestForTasks,
    status: p.status,
    sourceCount: p.sourceUrls.length,
  }));
}

export function projectCatalogModels(models: Model[]): CatalogModel[] {
  return models
    .filter((m) => m.status !== 'retired')
    .map((m) => ({
      id: m.id,
      apiModelId: m.apiModelId,
      name: m.name,
      provider: m.provider,
      modality: m.modality,
      status: m.status,
      performanceTier: m.performanceTier,
      isReasoning: m.isReasoning,
      contextWindow: m.contextWindow,
      highlights: m.highlights,
      summary: m.summary,
      cautionReason: m.cautionReason,
      sourceUrls: m.sourceUrls.slice(0, 1),
      benchmarks: {
        general: m.benchmarks.general,
        coding: m.benchmarks.coding,
        reasoning: m.benchmarks.reasoning,
      },
      officialPricing: {
        inputPer1M: m.officialPricing.inputPer1M,
        cachedInputPer1M: m.officialPricing.cachedInputPer1M,
        outputPer1M: m.officialPricing.outputPer1M,
        unitNote: m.officialPricing.unitNote,
      },
    }));
}
