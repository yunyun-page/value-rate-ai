import plansJson from '../../../../data/plans.json';
import modelsJson from '../../../../data/models.json';
import briefingsJson from '../../../../data/briefings.json';
import taskPresetsJson from '../../../../data/task-presets.json';
import correctionsJson from '../../../../data/corrections.json';
import {
  BriefingsDatasetSchema,
  CorrectionsDatasetSchema,
  ModelsDatasetSchema,
  PlansDatasetSchema,
  TaskPresetsDatasetSchema,
  type Briefing,
  type CorrectionEntry,
  type Model,
  type Plan,
  type TaskPreset,
} from '../../../../shared/schema';
import {
  summarizePricingProvenance,
  type ProvenanceCounts,
} from '../../../../shared/provenance';
import { isRecordStale, STALE_THRESHOLD_DAYS } from './format';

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

export function getVerifiedCorrections(): CorrectionEntry[] {
  return CorrectionsDatasetSchema.parse(correctionsJson).sort((a, b) =>
    b.detectedAt.localeCompare(a.detectedAt)
  );
}

/**
 * 신규 모델 발견(firstSeenAt)부터 원장 검증(lastVerifiedAt)까지의 중앙값 리드타임(시간).
 * firstSeenAt이 기록된 모델이 없으면 null.
 */
export function getMedianLeadTimeHours(models: Model[]): number | null {
  const samples: number[] = [];
  for (const m of models) {
    if (!m.firstSeenAt) continue;
    const seen = Date.parse(m.firstSeenAt);
    const verified = Date.parse(m.pricingProvenance.verifiedAt || m.lastVerifiedAt);
    if (Number.isNaN(seen) || Number.isNaN(verified) || verified < seen) continue;
    samples.push((verified - seen) / (1000 * 60 * 60));
  }
  if (samples.length === 0) return null;
  samples.sort((a, b) => a - b);
  const mid = Math.floor(samples.length / 2);
  const median =
    samples.length % 2 === 0 ? (samples[mid - 1] + samples[mid]) / 2 : samples[mid];
  return Math.round(median * 10) / 10;
}

export function getModelProvenanceSummary(models: Model[]): ProvenanceCounts {
  return summarizePricingProvenance(models);
}

export interface FreshnessSummary {
  latestVerifiedAt: string;
  oldestVerifiedAt: string;
  referenceAt: string;
  staleThresholdDays: number;
  totalRecords: number;
  staleCount: number;
  stalePlanCount: number;
  staleModelCount: number;
  cautionCount: number;
  cautionPlanCount: number;
  cautionModelCount: number;
}

export function getFreshnessSummary(
  plans: Plan[],
  models: Model[],
  referenceTime: Date | string = new Date(),
  thresholdDays = STALE_THRESHOLD_DAYS
): FreshnessSummary {
  const nonRetiredPlans = plans.filter((p) => p.status !== 'retired');
  const nonRetiredModels = models.filter((m) => m.status !== 'retired');
  const allTimestamps = [...plans, ...models]
    .map((r) => r.lastVerifiedAt)
    .sort();
  const latestVerifiedAt = allTimestamps.at(-1) ?? new Date().toISOString();
  const oldestVerifiedAt = allTimestamps[0] ?? latestVerifiedAt;

  const rawRefMs =
    typeof referenceTime === 'string' ? Date.parse(referenceTime) : referenceTime.getTime();
  const latestMs = Date.parse(latestVerifiedAt);
  const effectiveRefMs =
    Number.isNaN(rawRefMs)
      ? latestMs
      : Number.isNaN(latestMs)
        ? rawRefMs
        : Math.max(rawRefMs, latestMs);
  const referenceAt = Number.isNaN(effectiveRefMs)
    ? latestVerifiedAt
    : new Date(effectiveRefMs).toISOString();

  const stalePlanCount = nonRetiredPlans.filter((p) =>
    isRecordStale(p.lastVerifiedAt, referenceAt, thresholdDays)
  ).length;
  const staleModelCount = nonRetiredModels.filter((m) =>
    isRecordStale(m.pricingProvenance.verifiedAt, referenceAt, thresholdDays)
  ).length;
  const cautionPlanCount = plans.filter((p) => p.status === 'caution').length;
  const cautionModelCount = models.filter((m) => m.status === 'caution').length;

  return {
    latestVerifiedAt,
    oldestVerifiedAt,
    referenceAt,
    staleThresholdDays: thresholdDays,
    totalRecords: nonRetiredPlans.length + nonRetiredModels.length,
    staleCount: stalePlanCount + staleModelCount,
    stalePlanCount,
    staleModelCount,
    cautionCount: cautionPlanCount + cautionModelCount,
    cautionPlanCount,
    cautionModelCount,
  };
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
