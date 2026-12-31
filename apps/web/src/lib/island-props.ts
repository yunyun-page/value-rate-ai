import type {
  EffortLevel,
  Model,
  ModelBenchmarks,
  OfficialPricing,
  Plan,
  PricingProvenance,
  TaskPreset,
} from '../../../../shared/schema';
import type { OptimizerModelInput, OptimizerPlanInput } from '../../../../shared/optimizer';
import {
  calcValueIndex,
  intelligenceDetailForPreset,
  supplyCostUsdForModel,
  valueRateBreakdownForPreset,
  type ValueRateModel,
  type ValueRatePreset,
} from '../../../../shared/pricing';
import { DESKTOP_PAGE_SIZE } from './pagination';

export type ProjectedTaskPreset = Pick<
  TaskPreset,
  | 'id'
  | 'label'
  | 'inputTokens'
  | 'cachedInputTokens'
  | 'outputTokens'
  | 'turnsPerRun'
  | 'contextGrowthPerTurn'
  | 'cacheWriteTokens'
  | 'reasoningTokenMultiplier'
  | 'audioMinutes'
  | 'imageCount'
  | 'videoSeconds'
  | 'runsPerMonthLight'
  | 'runsPerMonthHeavy'
  | 'modality'
>;

export type ActivePlanRef = Pick<Plan, 'id' | 'name' | 'status' | 'includedModelIds'>;

export type LeaderboardEffortBenchmark = {
  effort: EffortLevel;
  overallScore?: number;
  codingScore?: number;
  reasoningScore?: number;
  taskCostUsd?: number | null;
  avgTimePerTaskMin?: number;
};

export type LeaderboardModel = Pick<
  Model,
  'id' | 'apiModelId' | 'name' | 'provider' | 'modality' | 'performanceTier'
> & {
  benchmarks: Pick<ModelBenchmarks, 'general' | 'coding' | 'reasoning'>;
  officialPricing: Pick<
    OfficialPricing,
    'inputPer1M' | 'cachedInputPer1M' | 'outputPer1M' | 'nativePricing' | 'offPeakPricing'
  >;
  pricingProvenance: Pick<PricingProvenance, 'tier' | 'sources' | 'verifiedAt'>;
  empiricalProfile?: Model['empiricalProfile'];
  effortBenchmarks?: LeaderboardEffortBenchmark[];
  hosts?: Model['hosts'];
  priceHistory?: Model['priceHistory'];
  firstSeenAt?: string;
};

export type BreakevenModel = Pick<
  Model,
  | 'id'
  | 'name'
  | 'provider'
  | 'modality'
  | 'status'
  | 'performanceTier'
  | 'isReasoning'
  | 'contextWindow'
  | 'maxOutputTokens'
> & {
  officialPricing: Pick<
    OfficialPricing,
    | 'inputPer1M'
    | 'cachedInputPer1M'
    | 'cacheWriteInputPer1M'
    | 'outputPer1M'
    | 'longContextThreshold'
    | 'longContextInputPer1M'
    | 'longContextCachedInputPer1M'
    | 'longContextCacheWriteInputPer1M'
    | 'longContextOutputPer1M'
    | 'batchDiscountPercent'
    | 'nativePricing'
    | 'offPeakPricing'
  >;
};

export type BreakevenPlan = Pick<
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
  | 'status'
> &
  Partial<
    Pick<
      Plan,
      | 'quotaWindows'
      | 'sharedQuota'
      | 'promotionPriceUsd'
      | 'promotionEndsAt'
      | 'listPriceUsd'
      | 'priceHistory'
      | 'lastVerifiedAt'
    >
  >;

export type OptimizerModel = OptimizerModelInput & BreakevenModel;
export type OptimizerPlan = OptimizerPlanInput;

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
  sourceUrls: string[];
  benchmarks: Pick<ModelBenchmarks, 'general' | 'coding' | 'reasoning'>;
  officialPricing: Pick<
    OfficialPricing,
    | 'inputPer1M'
    | 'cachedInputPer1M'
    | 'outputPer1M'
    | 'longContextThreshold'
    | 'longContextInputPer1M'
    | 'longContextCachedInputPer1M'
    | 'longContextOutputPer1M'
    | 'batchDiscountPercent'
    | 'nativePricing'
    | 'offPeakPricing'
  > &
    Partial<Pick<OfficialPricing, 'serviceTiers' | 'cacheWriteByTtl' | 'cacheStoragePerHourUsd'>>;
  pricingProvenance: PricingProvenance;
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
  | 'monthlyCreditAllowanceUsd'
  | 'overageCreditMultiplier'
  | 'quotaType'
  | 'quotaSummary'
  | 'overagePolicy'
  | 'includedModelIds'
  | 'bestForTasks'
  | 'status'
> & {
  sourceCount: number;
};

export type ComparePlanIndexItem = Pick<
  Plan,
  'id' | 'name' | 'vendor' | 'status' | 'includedModelIds'
>;

export type CompareModelIndexItem = Pick<Model, 'id' | 'name' | 'provider' | 'status'>;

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
  | 'lastVerifiedAt'
> & {
  sourceUrls: string[];
  benchmarks: Pick<ModelBenchmarks, 'general' | 'coding' | 'reasoning'>;
  officialPricing: Pick<
    OfficialPricing,
    | 'inputPer1M'
    | 'cachedInputPer1M'
    | 'outputPer1M'
    | 'unitNote'
    | 'nativePricing'
    | 'offPeakPricing'
  > &
    Partial<Pick<OfficialPricing, 'serviceTiers' | 'cacheWriteByTtl' | 'cacheStoragePerHourUsd'>>;
  pricingProvenance: PricingProvenance;
  empiricalProfile?: Model['empiricalProfile'];
  hosts?: Model['hosts'];
  priceHistory?: Model['priceHistory'];
  firstSeenAt?: string;
};

export type InitialCatalogModel = Omit<
  CatalogModel,
  'highlights' | 'cautionReason' | 'sourceUrls'
> & {
  highlights?: string[];
  cautionReason?: string | null;
  sourceUrls?: string[];
};

export type CatalogPlanRef = Pick<Plan, 'id' | 'name' | 'includedModelIds'> & {
  status?: Plan['status'];
};

export type CatalogTaskPreset = Omit<
  ProjectedTaskPreset,
  'runsPerMonthLight' | 'runsPerMonthHeavy'
>;

export type PlansPageModel = Pick<
  Model,
  'id' | 'name' | 'provider' | 'modality' | 'isReasoning'
> & {
  benchmarks: Pick<ModelBenchmarks, 'general' | 'coding' | 'reasoning'>;
  officialPricing: Pick<
    OfficialPricing,
    'inputPer1M' | 'cachedInputPer1M' | 'outputPer1M' | 'batchDiscountPercent'
  >;
  hosts?: Array<{
    hostId: string;
    hostName: string;
    hostType: 'first-party' | 'cloud' | 'gateway' | 'reseller';
    available: boolean;
    router?: 'official' | 'openrouter' | 'direct_serverless';
    provider?: string;
    inputPer1M: number | null;
    cachedInputPer1M: number | null;
    outputPer1M: number | null;
    platformFeePct?: number;
    zdr?: boolean;
    quantization?: 'native' | 'bf16' | 'fp16' | 'fp8' | 'int8' | 'fp4' | 'int4' | 'unknown';
    isFreeTier?: boolean;
    verifiedAt: string;
  }>;
};

import { selectBestSupplyEndpoint } from '../../../../packages/pricing-core/src/index';
import type { ModelHostPricing } from '../../../../shared/schema';

function compactHostsForSupplyPricing(model: Model): ModelHostPricing[] | undefined {
  const hosts = model.hosts?.filter((h) => h.available);
  if (!hosts || hosts.length === 0) return undefined;
  const pick: ModelHostPricing[] = [];
  const seen = new Set<string>();
  const add = (h: ModelHostPricing | null | undefined) => {
    if (!h || seen.has(h.hostId)) return;
    seen.add(h.hostId);
    pick.push({
      hostId: h.hostId.startsWith('openrouter-') ? `or-${pick.length}` : h.hostId,
      hostName: h.provider ?? h.hostName,
      hostType: h.hostType,
      available: true,
      ...(h.router ? { router: h.router } : {}),
      ...(h.provider ? { provider: h.provider } : {}),
      inputPer1M: h.inputPer1M,
      cachedInputPer1M: h.cachedInputPer1M,
      outputPer1M: h.outputPer1M,
      ...(h.platformFeePct != null ? { platformFeePct: h.platformFeePct } : {}),
      ...(h.zdr ? { zdr: true } : {}),
      ...(h.quantization && h.quantization !== 'unknown' ? { quantization: h.quantization } : {}),
      ...(h.isFreeTier ? { isFreeTier: true } : {}),
      ...(h.uptimePct != null && h.uptimePct < 99 ? { uptimePct: h.uptimePct } : {}),
      verifiedAt: '',
    });
  };
  const minSel = selectBestSupplyEndpoint(model, { priceBasis: 'router-min', includePlatformFee: false });
  const verSel = selectBestSupplyEndpoint(model, { priceBasis: 'router-verified', includePlatformFee: false });
  add(minSel.endpoint);
  add(verSel.endpoint);
  if (pick.length === 0) {
    add(hosts.find((h) => h.hostId === 'openrouter') ?? hosts[0]);
  }
  return pick;
}

export function projectPlansPageModels(models: Model[]): PlansPageModel[] {
  return models
    .filter((m) => m.status === 'active' && m.modality === 'text')
    .map((m) => {
      const compactHosts = compactHostsForSupplyPricing(m);
      return {
        id: m.id,
        name: m.name,
        provider: m.provider,
        modality: m.modality,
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
          batchDiscountPercent: m.officialPricing.batchDiscountPercent,
        },
        ...(compactHosts ? { hosts: compactHosts.map((h) => ({ ...h, verifiedAt: '' })) } : {}),
      };
    });
}

export function projectTaskPresets(presets: TaskPreset[]): ProjectedTaskPreset[] {
  return presets.map((p) => ({
    id: p.id,
    label: p.label,
    inputTokens: p.inputTokens,
    cachedInputTokens: p.cachedInputTokens,
    outputTokens: p.outputTokens,
    ...(p.turnsPerRun !== undefined ? { turnsPerRun: p.turnsPerRun } : {}),
    ...(p.contextGrowthPerTurn !== undefined
      ? { contextGrowthPerTurn: p.contextGrowthPerTurn }
      : {}),
    ...(p.cacheWriteTokens !== undefined ? { cacheWriteTokens: p.cacheWriteTokens } : {}),
    ...(p.reasoningTokenMultiplier !== undefined
      ? { reasoningTokenMultiplier: p.reasoningTokenMultiplier }
      : {}),
    ...(p.audioMinutes != null ? { audioMinutes: p.audioMinutes } : {}),
    ...(p.imageCount != null ? { imageCount: p.imageCount } : {}),
    ...(p.videoSeconds != null ? { videoSeconds: p.videoSeconds } : {}),
    runsPerMonthLight: p.runsPerMonthLight,
    runsPerMonthHeavy: p.runsPerMonthHeavy,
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
        ...(m.officialPricing.nativePricing ? { nativePricing: m.officialPricing.nativePricing } : {}),
        ...(m.officialPricing.offPeakPricing ? { offPeakPricing: m.officialPricing.offPeakPricing } : {}),
      ...(m.officialPricing.serviceTiers ? { serviceTiers: m.officialPricing.serviceTiers } : {}),
      ...(m.officialPricing.cacheWriteByTtl ? { cacheWriteByTtl: m.officialPricing.cacheWriteByTtl } : {}),
      ...(m.officialPricing.cacheStoragePerHourUsd !== undefined
        ? { cacheStoragePerHourUsd: m.officialPricing.cacheStoragePerHourUsd }
        : {}),
      },
      pricingProvenance: {
        tier: m.pricingProvenance.tier,
        sources: m.pricingProvenance.sources,
        verifiedAt: m.pricingProvenance.verifiedAt,
      },
      ...(m.empiricalProfile !== undefined
        ? {
            empiricalProfile: m.empiricalProfile
              ? {
                  source: m.empiricalProfile.source,
                  taskCostUsd:
                    m.empiricalProfile.taskCostUsd != null
                      ? Math.round(m.empiricalProfile.taskCostUsd * 10000) / 10000
                      : null,
                  outputTokensPerTask: null,
                  outputSpeedTps: m.empiricalProfile.outputSpeedTps ?? null,
                  timeToFirstAnswerTokenSec: null,
                  ...(m.empiricalProfile.avgTimePerTaskMin != null
                    ? { avgTimePerTaskMin: m.empiricalProfile.avgTimePerTaskMin }
                    : {}),
                  ...(m.empiricalProfile.aaInputPer1M != null ? { aaInputPer1M: m.empiricalProfile.aaInputPer1M } : {}),
                  ...(m.empiricalProfile.aaCachedInputPer1M != null ? { aaCachedInputPer1M: m.empiricalProfile.aaCachedInputPer1M } : {}),
                  ...(m.empiricalProfile.aaOutputPer1M != null ? { aaOutputPer1M: m.empiricalProfile.aaOutputPer1M } : {}),
                  measuredAt: m.empiricalProfile.measuredAt,
                  sourceUrl: null,
                }
              : null,
          }
        : {}),
      ...(m.effortBenchmarks && m.effortBenchmarks.some((e) => e.taskCostUsd != null && e.taskCostUsd > 0)
        ? {
            effortBenchmarks: m.effortBenchmarks
              .filter((e) => e.taskCostUsd != null && e.taskCostUsd > 0)
              .map((e) => ({
                effort: e.effort,
                ...(e.overallScore !== undefined ? { overallScore: e.overallScore } : {}),
                ...(e.codingScore !== undefined ? { codingScore: e.codingScore } : {}),
                ...(e.reasoningScore !== undefined ? { reasoningScore: e.reasoningScore } : {}),
                taskCostUsd: Math.round((e.taskCostUsd as number) * 10000) / 10000,
                ...(e.avgTimePerTaskMin != null ? { avgTimePerTaskMin: e.avgTimePerTaskMin } : {}),
              })),
          }
        : {}),
      ...(m.hosts !== undefined ? { hosts: compactHostsForSupplyPricing(m) } : {}),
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
      isReasoning: m.isReasoning,
      contextWindow: m.contextWindow,
      maxOutputTokens: m.maxOutputTokens,
      officialPricing: {
        inputPer1M: m.officialPricing.inputPer1M,
        cachedInputPer1M: m.officialPricing.cachedInputPer1M,
        cacheWriteInputPer1M: m.officialPricing.cacheWriteInputPer1M,
        outputPer1M: m.officialPricing.outputPer1M,
        longContextThreshold: m.officialPricing.longContextThreshold,
        longContextInputPer1M: m.officialPricing.longContextInputPer1M,
        longContextCachedInputPer1M: m.officialPricing.longContextCachedInputPer1M,
        longContextCacheWriteInputPer1M: m.officialPricing.longContextCacheWriteInputPer1M,
        longContextOutputPer1M: m.officialPricing.longContextOutputPer1M,
        batchDiscountPercent: m.officialPricing.batchDiscountPercent,
        ...(m.officialPricing.nativePricing ? { nativePricing: m.officialPricing.nativePricing } : {}),
        ...(m.officialPricing.offPeakPricing ? { offPeakPricing: m.officialPricing.offPeakPricing } : {}),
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
      annualMonthlyPriceUsd: p.annualMonthlyPriceUsd,
      includedModelIds: p.includedModelIds,
      monthlyCreditAllowanceUsd: p.monthlyCreditAllowanceUsd,
      overageCreditMultiplier: p.overageCreditMultiplier,
      quotaType: p.quotaType,
      quotaSummary: p.quotaSummary,
      overagePolicy: p.overagePolicy,
      status: p.status,
      ...(p.quotaWindows !== undefined ? { quotaWindows: p.quotaWindows } : {}),
      ...(p.sharedQuota !== undefined ? { sharedQuota: p.sharedQuota } : {}),
      ...(p.promotionPriceUsd !== undefined ? { promotionPriceUsd: p.promotionPriceUsd } : {}),
      ...(p.promotionEndsAt !== undefined ? { promotionEndsAt: p.promotionEndsAt } : {}),
      ...(p.listPriceUsd !== undefined ? { listPriceUsd: p.listPriceUsd } : {}),
    }));
}

export function projectOptimizerModels(models: Model[]): OptimizerModel[] {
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
      isReasoning: m.isReasoning,
      contextWindow: m.contextWindow,
      maxOutputTokens: m.maxOutputTokens,
      benchmarks: {
        general: m.benchmarks.general,
        coding: m.benchmarks.coding,
        reasoning: m.benchmarks.reasoning,
      },
      officialPricing: {
        inputPer1M: m.officialPricing.inputPer1M,
        cachedInputPer1M: m.officialPricing.cachedInputPer1M,
        cacheWriteInputPer1M: m.officialPricing.cacheWriteInputPer1M,
        outputPer1M: m.officialPricing.outputPer1M,
        longContextThreshold: m.officialPricing.longContextThreshold,
        longContextInputPer1M: m.officialPricing.longContextInputPer1M,
        longContextCachedInputPer1M: m.officialPricing.longContextCachedInputPer1M,
        longContextCacheWriteInputPer1M: m.officialPricing.longContextCacheWriteInputPer1M,
        longContextOutputPer1M: m.officialPricing.longContextOutputPer1M,
        batchDiscountPercent: m.officialPricing.batchDiscountPercent,
        ...(m.officialPricing.nativePricing ? { nativePricing: m.officialPricing.nativePricing } : {}),
        ...(m.officialPricing.offPeakPricing ? { offPeakPricing: m.officialPricing.offPeakPricing } : {}),
        ...(m.officialPricing.serviceTiers ? { serviceTiers: m.officialPricing.serviceTiers } : {}),
        ...(m.officialPricing.cacheWriteByTtl ? { cacheWriteByTtl: m.officialPricing.cacheWriteByTtl } : {}),
        ...(m.officialPricing.cacheStoragePerHourUsd !== undefined
          ? { cacheStoragePerHourUsd: m.officialPricing.cacheStoragePerHourUsd }
          : {}),
      },
      pricingProvenance: {
        tier: m.pricingProvenance.tier,
        sources: m.pricingProvenance.sources,
        verifiedAt: m.pricingProvenance.verifiedAt,
      },
    }));
}

export function projectOptimizerPlans(plans: Plan[]): OptimizerPlan[] {
  return plans
    .filter((p) => p.status === 'active' && p.monthlyPriceUsd > 0)
    .map((p) => ({
      id: p.id,
      vendor: p.vendor,
      name: p.name,
      monthlyPriceUsd: p.monthlyPriceUsd,
      annualMonthlyPriceUsd: p.annualMonthlyPriceUsd,
      includedModelIds: p.includedModelIds,
      monthlyCreditAllowanceUsd: p.monthlyCreditAllowanceUsd,
      overageCreditMultiplier: p.overageCreditMultiplier,
      quotaType: p.quotaType,
      quotaSummary: p.quotaSummary,
      overagePolicy: p.overagePolicy,
      status: p.status,
      ...(p.quotaWindows !== undefined ? { quotaWindows: p.quotaWindows } : {}),
      ...(p.sharedQuota !== undefined ? { sharedQuota: p.sharedQuota } : {}),
      ...(p.promotionPriceUsd !== undefined ? { promotionPriceUsd: p.promotionPriceUsd } : {}),
      ...(p.promotionEndsAt !== undefined ? { promotionEndsAt: p.promotionEndsAt } : {}),
      ...(p.listPriceUsd !== undefined ? { listPriceUsd: p.listPriceUsd } : {}),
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
      longContextThreshold: m.officialPricing.longContextThreshold,
      longContextInputPer1M: m.officialPricing.longContextInputPer1M,
      longContextCachedInputPer1M: m.officialPricing.longContextCachedInputPer1M,
      longContextOutputPer1M: m.officialPricing.longContextOutputPer1M,
      batchDiscountPercent: m.officialPricing.batchDiscountPercent,
      ...(m.officialPricing.nativePricing ? { nativePricing: m.officialPricing.nativePricing } : {}),
      ...(m.officialPricing.offPeakPricing ? { offPeakPricing: m.officialPricing.offPeakPricing } : {}),
      ...(m.officialPricing.serviceTiers ? { serviceTiers: m.officialPricing.serviceTiers } : {}),
      ...(m.officialPricing.cacheWriteByTtl ? { cacheWriteByTtl: m.officialPricing.cacheWriteByTtl } : {}),
      ...(m.officialPricing.cacheStoragePerHourUsd !== undefined
        ? { cacheStoragePerHourUsd: m.officialPricing.cacheStoragePerHourUsd }
        : {}),
    },
    pricingProvenance: m.pricingProvenance,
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
    monthlyCreditAllowanceUsd: p.monthlyCreditAllowanceUsd,
    overageCreditMultiplier: p.overageCreditMultiplier,
    quotaType: p.quotaType,
    quotaSummary: p.quotaSummary,
    overagePolicy: p.overagePolicy,
    includedModelIds: p.includedModelIds,
    bestForTasks: p.bestForTasks,
    status: p.status,
    sourceCount: p.sourceUrls.length,
  }));
}

export function projectComparePlanIndex(plans: Plan[]): ComparePlanIndexItem[] {
  return plans.map((p) => ({
    id: p.id,
    name: p.name,
    vendor: p.vendor,
    status: p.status,
    includedModelIds: p.includedModelIds,
  }));
}

export function projectCompareModelIndex(models: Model[]): CompareModelIndexItem[] {
  return models.map((m) => ({
    id: m.id,
    name: m.name,
    provider: m.provider,
    status: m.status,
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
      lastVerifiedAt: m.lastVerifiedAt,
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
        ...(m.officialPricing.nativePricing ? { nativePricing: m.officialPricing.nativePricing } : {}),
        ...(m.officialPricing.offPeakPricing ? { offPeakPricing: m.officialPricing.offPeakPricing } : {}),
        ...(m.officialPricing.serviceTiers ? { serviceTiers: m.officialPricing.serviceTiers } : {}),
        ...(m.officialPricing.cacheWriteByTtl ? { cacheWriteByTtl: m.officialPricing.cacheWriteByTtl } : {}),
        ...(m.officialPricing.cacheStoragePerHourUsd !== undefined
          ? { cacheStoragePerHourUsd: m.officialPricing.cacheStoragePerHourUsd }
          : {}),
      },
      pricingProvenance: m.pricingProvenance,
      ...(m.empiricalProfile !== undefined
        ? {
            empiricalProfile: m.empiricalProfile
              ? {
                  source: m.empiricalProfile.source,
                  taskCostUsd: m.empiricalProfile.taskCostUsd,
                  outputTokensPerTask: null,
                  outputSpeedTps: m.empiricalProfile.outputSpeedTps ?? null,
                  timeToFirstAnswerTokenSec: null,
                  ...(m.empiricalProfile.avgTimePerTaskMin != null
                    ? { avgTimePerTaskMin: m.empiricalProfile.avgTimePerTaskMin }
                    : {}),
                  ...(m.empiricalProfile.aaInputPer1M != null ? { aaInputPer1M: m.empiricalProfile.aaInputPer1M } : {}),
                  ...(m.empiricalProfile.aaCachedInputPer1M != null ? { aaCachedInputPer1M: m.empiricalProfile.aaCachedInputPer1M } : {}),
                  ...(m.empiricalProfile.aaOutputPer1M != null ? { aaOutputPer1M: m.empiricalProfile.aaOutputPer1M } : {}),
                  measuredAt: m.empiricalProfile.measuredAt,
                  sourceUrl: null,
                }
              : null,
          }
        : {}),
      ...(m.hosts !== undefined ? { hosts: compactHostsForSupplyPricing(m) } : {}),
    }));
}

export function compareCatalogModelsByValueDesc(
  a: ValueRateModel & { name: string },
  b: ValueRateModel & { name: string },
  preset: ValueRatePreset
): number {
  if (preset.modality === 'text') {
    const aSupply = supplyCostUsdForModel(a).supplyCostUsd;
    const bSupply = supplyCostUsdForModel(b).supplyCostUsd;
    const aIntel = intelligenceDetailForPreset(a, preset.id)?.score ?? null;
    const bIntel = intelligenceDetailForPreset(b, preset.id)?.score ?? null;
    const aVal = calcValueIndex(aIntel, aSupply);
    const bVal = calcValueIndex(bIntel, bSupply);
    if (aVal !== null && bVal !== null && aVal !== bVal) return bVal - aVal;
    if ((aVal === null) !== (bVal === null)) return aVal === null ? 1 : -1;
    if (aSupply !== null && bSupply !== null && aSupply !== bSupply) return aSupply - bSupply;
    if ((aSupply === null) !== (bSupply === null)) return aSupply === null ? 1 : -1;
    return a.name.localeCompare(b.name);
  }
  const va = valueRateBreakdownForPreset(a, preset).valueScore;
  const vb = valueRateBreakdownForPreset(b, preset).valueScore;
  if (va !== null && vb !== null && va !== vb) return vb - va;
  if ((va === null) !== (vb === null)) return va === null ? 1 : -1;
  const ca = valueRateBreakdownForPreset(a, preset).costPerTask;
  const cb = valueRateBreakdownForPreset(b, preset).costPerTask;
  if (ca !== null && cb !== null && ca !== cb) return ca - cb;
  return a.name.localeCompare(b.name);
}

export function projectCatalogTaskPresets(presets: TaskPreset[]): CatalogTaskPreset[] {
  return presets.map((p) => ({
    id: p.id,
    label: p.label,
    inputTokens: p.inputTokens,
    cachedInputTokens: p.cachedInputTokens,
    outputTokens: p.outputTokens,
    ...(p.turnsPerRun !== undefined ? { turnsPerRun: p.turnsPerRun } : {}),
    ...(p.contextGrowthPerTurn !== undefined
      ? { contextGrowthPerTurn: p.contextGrowthPerTurn }
      : {}),
    ...(p.cacheWriteTokens !== undefined ? { cacheWriteTokens: p.cacheWriteTokens } : {}),
    ...(p.reasoningTokenMultiplier !== undefined
      ? { reasoningTokenMultiplier: p.reasoningTokenMultiplier }
      : {}),
    ...(p.audioMinutes != null ? { audioMinutes: p.audioMinutes } : {}),
    ...(p.imageCount != null ? { imageCount: p.imageCount } : {}),
    ...(p.videoSeconds != null ? { videoSeconds: p.videoSeconds } : {}),
    modality: p.modality,
  }));
}

/** CompareView 프리셋 점수용: runsPerMonthLight/Heavy만 제외한 전체 프리셋 */
export function projectCompareTaskPresets(presets: TaskPreset[]): CatalogTaskPreset[] {
  return projectTaskPresets(presets).map(
    ({ runsPerMonthLight: _light, runsPerMonthHeavy: _heavy, ...rest }) => rest
  );
}

export function projectCatalogPlanRefs(plans: Plan[]): CatalogPlanRef[] {
  return plans
    .filter((p) => p.status === 'active')
    .map((p) => ({
      id: p.id,
      name: p.name,
      includedModelIds: p.includedModelIds,
    }));
}

export function projectInitialCatalogModels(
  models: Model[],
  defaultPreset: ValueRatePreset,
  limit: number = DESKTOP_PAGE_SIZE
): InitialCatalogModel[] {
  return models
    .filter((m) => m.status !== 'retired')
    .sort((a, b) => compareCatalogModelsByValueDesc(a, b, defaultPreset))
    .slice(0, limit)
    .map((m) => {
      const firstSourceUrl = m.sourceUrls[0];
      const includeSourceUrl =
        Boolean(firstSourceUrl) && firstSourceUrl !== m.pricingProvenance.pricingSourceUrl;
      return {
        id: m.id,
        apiModelId: m.apiModelId,
        name: m.name,
        provider: m.provider,
        modality: m.modality,
        status: m.status,
        performanceTier: m.performanceTier,
        isReasoning: m.isReasoning,
        contextWindow: m.contextWindow,
        summary: m.summary,
        ...(m.cautionReason != null ? { cautionReason: m.cautionReason } : {}),
        lastVerifiedAt: m.lastVerifiedAt,
        ...(includeSourceUrl ? { sourceUrls: [firstSourceUrl] } : {}),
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
          ...(m.officialPricing.nativePricing ? { nativePricing: m.officialPricing.nativePricing } : {}),
          ...(m.officialPricing.offPeakPricing ? { offPeakPricing: m.officialPricing.offPeakPricing } : {}),
        },
        pricingProvenance: m.pricingProvenance,
      };
    });
}
