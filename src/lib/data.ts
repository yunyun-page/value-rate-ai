import plansJson from '../../data/plans.json';
import modelsJson from '../../data/models.json';
import briefingsJson from '../../data/briefings.json';
import taskPresetsJson from '../../data/task-presets.json';
import {
  BriefingsDatasetSchema,
  ModelsDatasetSchema,
  PlansDatasetSchema,
  TaskPresetsDatasetSchema,
  type Briefing,
  type Model,
  type Plan,
  type TaskPreset,
} from '../../shared/schema';
import {
  summarizePricingProvenance,
  type ProvenanceCounts,
} from '../../shared/provenance';

export function getVerifiedPlans(): Plan[] {
  return PlansDatasetSchema.parse(plansJson);
}

export function getVerifiedModels(): Model[] {
  return ModelsDatasetSchema.parse(modelsJson);
}

export function getVerifiedBriefings(): Briefing[] {
  return BriefingsDatasetSchema.parse(briefingsJson).sort((a, b) =>
    b.detectedAt.localeCompare(a.detectedAt)
  );
}

export function getTaskPresets(): TaskPreset[] {
  return TaskPresetsDatasetSchema.parse(taskPresetsJson);
}

export function getModelProvenanceSummary(models: Model[]): ProvenanceCounts {
  return summarizePricingProvenance(models);
}

export function getPlanKpis(plans: Plan[]) {
  const activePlans = plans.filter((p) => p.status === 'active');
  const latestVerifiedAt =
    plans
      .map((p) => p.lastVerifiedAt)
      .sort()
      .at(-1) ?? new Date().toISOString();

  return {
    activeCount: activePlans.length,
    totalCount: plans.length,
    cautionOrRetiredCount: plans.length - activePlans.length,
    freeCount: activePlans.filter((p) => p.monthlyPriceUsd === 0).length,
    latestVerifiedAt,
  };
}
