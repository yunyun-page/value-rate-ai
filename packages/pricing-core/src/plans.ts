import {
  DEFAULT_STORAGE_VALUATION_USD_PER_TB,
  type BillingMode,
  type EffortLevel,
  type LimitRiskLevel,
  type MeasurementType,
  type MeteringType,
  type Model,
  type Plan,
  type PlanBucket,
  type PlanSelectionMode,
  type PriceBasis,
  type UsagePattern,
} from './schema.js';
import type { CoreWorkloadInput } from './cost.js';
import { selectBestEndpoint, type RouterSelectableModel, type SelectedEndpointResult } from './router.js';
import { pruneDominatedModels } from './pareto.js';

export type PlanMetricModel = RouterSelectableModel &
  Pick<Model, 'name' | 'modality'> & {
    benchmarks: Pick<Model['benchmarks'], 'general' | 'coding' | 'reasoning'>;
  } & Partial<Pick<Model, 'effortBenchmarks'>>;

export type PlanMetricInput = Pick<
  Plan,
  | 'id'
  | 'name'
  | 'vendor'
  | 'category'
  | 'priceTier'
  | 'monthlyPriceUsd'
  | 'annualMonthlyPriceUsd'
  | 'quotaType'
  | 'quotaSummary'
  | 'overagePolicy'
  | 'monthlyCreditAllowanceUsd'
  | 'includedModelIds'
  | 'status'
> &
  Partial<
    Pick<
      Plan,
      | 'quotaWindows'
      | 'sharedQuota'
      | 'meteringType'
      | 'limitRiskBase'
      | 'apiValueMultiplier'
      | 'valueMeasurementType'
      | 'perks'
      | 'regionalPrices'
      | 'lastVerifiedAt'
    >
  >;

export interface PlanMetricsOptions {
  workload: CoreWorkloadInput;
  presetId?: string;
  priceBasis?: PriceBasis;
  includePlatformFee?: boolean;
  includeFreeTier?: boolean;
  billing?: BillingMode;
  mode?: PlanSelectionMode;
  cutlineRatio?: number;
  netEffectiveCost?: boolean;
  usagePattern?: UsagePattern;
  maxDatasetScoreOverride?: number;
}

export interface PlanMetricResult {
  plan: PlanMetricInput;
  bucket: Exclude<PlanBucket, 'best'>;
  rawPlanPriceUsd: number;
  effectivePlanPriceUsd: number;
  perksCreditUsd: number;
  storageValueUsd: number;
  usedAnnualRate: boolean;
  selectedModel: {
    id: string;
    name: string;
    provider: string;
    score: number | null;
    effort: EffortLevel;
    officialCostPerTask: number | null;
    streetCostPerTask: number | null;
    streetSelection: SelectedEndpointResult;
  } | null;
  belowCutline: boolean;
  cutlineAbsoluteScore: number;
  monthlyTasks: number | null;
  relativeVolumePct: number;
  officialValueMultiplier: number | null;
  streetValueMultiplier: number | null;
  cutlineStreetEquivalentUsd: number | null;
  cutlineLeaderName: string | null;
  cutlineLeaderRouter: string | null;
  isStreetCheaperThanPlan: boolean;
  valueMeasurementType: MeasurementType;
  meteringType: MeteringType;
  limitRisk: LimitRiskLevel;
}

export interface PlanStackRecommendation {
  planIds: string[];
  planNames: string[];
  vendors: string[];
  totalMonthlyUsd: number;
  totalMonthlyTasks: number;
  bestScore: number | null;
  isMultiPlan: boolean;
  distinctVendors: number;
  diversityBonusLabel: string;
}

export function resolvePlanBucket(plan: Pick<Plan, 'monthlyPriceUsd'>): Exclude<PlanBucket, 'best'> {
  const price = plan.monthlyPriceUsd;
  if (price <= 0) return 'free';
  if (price <= 15) return 'entry';
  if (price <= 45) return '20';
  if (price <= 149) return '100';
  return '200';
}

export function inferMeteringType(plan: PlanMetricInput): MeteringType {
  if (plan.meteringType) return plan.meteringType;
  if (plan.quotaType === 'credits') return 'monthly_credit_pool';
  if (plan.quotaType === 'unlimited') return 'rate_limited_unlimited';
  if (plan.quotaSummary && /5[- ]?hour|5h/i.test(plan.quotaSummary)) return '5h_rolling';
  if (plan.quotaType === 'rolling-window') return 'weekly_cap';
  return 'monthly_credit_pool';
}

export function resolveLimitRisk(plan: PlanMetricInput, usage: UsagePattern): LimitRiskLevel {
  if (plan.limitRiskBase) {
    return plan.limitRiskBase[usage];
  }
  const metering = inferMeteringType(plan);
  if (metering === '5h_rolling') return usage === 'bursty' ? 'high' : 'medium';
  if (metering === 'weekly_cap') return usage === 'bursty' ? 'medium' : 'low';
  if (metering === 'monthly_credit_pool') return usage === 'bursty' ? 'medium' : 'low';
  return 'low';
}

function modelScoreForPreset(model: PlanMetricModel, presetId: string): number | null {
  if (model.modality !== 'text') return null;
  if (presetId === 'coding' || presetId === 'coding-agent') {
    return model.benchmarks.coding ?? model.benchmarks.general ?? null;
  }
  if (presetId === 'reasoning' || presetId === 'deep-reasoning') {
    return model.benchmarks.reasoning ?? model.benchmarks.general ?? null;
  }
  return model.benchmarks.general ?? model.benchmarks.coding ?? model.benchmarks.reasoning ?? null;
}

function computeOfficialQuotaTasks(
  plan: PlanMetricInput,
  workload: CoreWorkloadInput,
  officialCostPerTask: number | null
): number | null {
  if (plan.monthlyCreditAllowanceUsd != null && plan.monthlyCreditAllowanceUsd > 0 && officialCostPerTask != null && officialCostPerTask > 0) {
    return Math.floor(plan.monthlyCreditAllowanceUsd / officialCostPerTask);
  }
  const windows = plan.quotaWindows ?? [];
  const totalTokens = Math.max(1, workload.inputTokens + workload.cachedInputTokens + workload.outputTokens);
  const multiplierMap: Record<string, number> = {
    '5h': 35.2,
    daily: 22,
    weekly: 4.4,
    monthly: 1,
  };
  let minMonthly: number | null = null;
  for (const w of windows) {
    let base: number | null = null;
    if (w.unit === 'requests') base = w.limit;
    else if (w.unit === 'tokens') base = w.limit / totalTokens;
    else if (w.unit === 'usd' && officialCostPerTask != null && officialCostPerTask > 0) {
      base = w.limit / officialCostPerTask;
    }
    if (base === null) continue;
    const est = Math.floor(base * (multiplierMap[w.window] ?? 1));
    if (minMonthly === null || est < minMonthly) minMonthly = est;
  }
  return minMonthly;
}

function defaultCommunityMultiplier(plan: PlanMetricInput): number {
  if (plan.apiValueMultiplier != null && plan.apiValueMultiplier > 0) {
    return plan.apiValueMultiplier;
  }
  if (plan.monthlyPriceUsd <= 0) return 0;
  if (plan.monthlyPriceUsd <= 15) return 6;
  if (plan.monthlyPriceUsd <= 45) return 10;
  if (plan.monthlyPriceUsd <= 149) return 8;
  return 7;
}

export function calcPlanMetrics(
  plans: readonly PlanMetricInput[],
  models: readonly PlanMetricModel[],
  options: PlanMetricsOptions
): PlanMetricResult[] {
  const presetId = options.presetId ?? 'coding';
  const priceBasis: PriceBasis = options.priceBasis ?? 'router-min';
  const includePlatformFee = options.includePlatformFee === true;
  const billing: BillingMode = options.billing ?? 'monthly';
  const mode: PlanSelectionMode = options.mode ?? 'balanced';
  const cutlineRatio = Math.max(0.5, Math.min(1.0, options.cutlineRatio ?? 0.9));
  const netEffectiveCost = options.netEffectiveCost === true;
  const usagePattern: UsagePattern = options.usagePattern ?? 'steady';

  const modelMap = new Map(models.map((m) => [m.id, m]));

  // 데이터셋 최고 점수 및 컷라인 절대 점수 산출
  let maxScore = options.maxDatasetScoreOverride ?? 0;
  if (maxScore <= 0) {
    for (const m of models) {
      const s = modelScoreForPreset(m, presetId);
      if (s !== null && s > maxScore) maxScore = s;
    }
  }
  const cutlineAbsoluteScore = Math.round(maxScore * cutlineRatio * 10) / 10;

  // 컷라인 통과 전체 모델 중 최저 라우터 단가 모델 탐색
  let cutlineMinCost: number | null = null;
  let cutlineLeaderName: string | null = null;
  let cutlineLeaderRouter: string | null = null;
  const streetBasisForEquiv: PriceBasis = priceBasis === 'official' ? 'router-min' : priceBasis;

  for (const m of models) {
    const score = modelScoreForPreset(m, presetId);
    if (score === null || score < cutlineAbsoluteScore) continue;
    const sel = selectBestEndpoint(m, options.workload, {
      priceBasis: streetBasisForEquiv,
      includePlatformFee,
      includeFreeTier: options.includeFreeTier,
    });
    if (sel.costUsd !== null && (cutlineMinCost === null || sel.costUsd < cutlineMinCost)) {
      cutlineMinCost = sel.costUsd;
      cutlineLeaderName = m.name;
      cutlineLeaderRouter = sel.providerLabel;
    }
  }

  const results: PlanMetricResult[] = plans.map((plan) => {
    const usedAnnualRate = billing === 'annual' && plan.annualMonthlyPriceUsd != null;
    const rawPlanPriceUsd = usedAnnualRate ? (plan.annualMonthlyPriceUsd as number) : plan.monthlyPriceUsd;
    const perksCreditUsd = plan.perks?.apiCreditRebateUsd ?? 0;
    const storageValueUsd =
      (plan.perks?.storageTb ?? 0) * (plan.perks?.storageValuationUsdPerTb ?? DEFAULT_STORAGE_VALUATION_USD_PER_TB);
    const effectivePlanPriceUsd = netEffectiveCost
      ? Math.max(0, rawPlanPriceUsd - perksCreditUsd - storageValueUsd)
      : rawPlanPriceUsd;

    const candidates = plan.includedModelIds
      .map((id) => modelMap.get(id))
      .filter((m): m is PlanMetricModel => Boolean(m))
      .map((m) => {
        const officialSel = selectBestEndpoint(m, options.workload, {
          priceBasis: 'official',
          includePlatformFee: false,
        });
        const streetSel = selectBestEndpoint(m, options.workload, {
          priceBasis: priceBasis === 'official' ? 'router-min' : priceBasis,
          includePlatformFee,
          includeFreeTier: options.includeFreeTier,
        });
        const score = modelScoreForPreset(m, presetId);
        return {
          id: m.id,
          model: m,
          cost: officialSel.costUsd,
          score,
          officialSel,
          streetSel,
        };
      });

    const nonDominated = pruneDominatedModels(candidates);
    const pool = nonDominated.length > 0 ? nonDominated : candidates;
    const meetingCutline = pool.filter((c) => c.score !== null && c.score >= cutlineAbsoluteScore);

    let chosen: (typeof candidates)[number] | null = null;
    let belowCutline = false;
    if (pool.length > 0) {
      if (mode === 'sota') {
        chosen = [...pool].sort((a, b) => {
          const sa = a.score ?? -1;
          const sb = b.score ?? -1;
          if (sa !== sb) return sb - sa;
          return (a.cost ?? Number.POSITIVE_INFINITY) - (b.cost ?? Number.POSITIVE_INFINITY);
        })[0];
        belowCutline = (chosen.score ?? 0) < cutlineAbsoluteScore;
      } else if (meetingCutline.length > 0) {
        // Balanced: 컷라인 이상 중 최대 월 작업량(최저 공식 단가)
        chosen = [...meetingCutline].sort((a, b) => {
          const ca = a.cost ?? Number.POSITIVE_INFINITY;
          const cb = b.cost ?? Number.POSITIVE_INFINITY;
          if (ca !== cb) return ca - cb;
          return (b.score ?? -1) - (a.score ?? -1);
        })[0];
        belowCutline = false;
      } else {
        chosen = [...pool].sort((a, b) => (b.score ?? -1) - (a.score ?? -1))[0];
        belowCutline = true;
      }
    }

    const officialCostPerTask = chosen?.officialSel.costUsd ?? null;
    const streetCostPerTask = chosen?.streetSel.costUsd ?? officialCostPerTask;

    const officialTasks = computeOfficialQuotaTasks(plan, options.workload, officialCostPerTask);
    let monthlyTasks: number | null = officialTasks;
    let valueMeasurementType: MeasurementType = 'official';

    if (monthlyTasks === null) {
      const mult = defaultCommunityMultiplier(plan);
      if (rawPlanPriceUsd > 0 && mult > 0 && officialCostPerTask != null && officialCostPerTask > 0) {
        monthlyTasks = Math.floor((rawPlanPriceUsd * mult) / officialCostPerTask);
        valueMeasurementType = plan.valueMeasurementType ?? 'community';
      } else {
        valueMeasurementType = plan.valueMeasurementType ?? 'estimated';
      }
    } else {
      valueMeasurementType = plan.valueMeasurementType === 'community' ? 'community' : 'official';
    }

    const denomPrice = effectivePlanPriceUsd > 0 ? effectivePlanPriceUsd : rawPlanPriceUsd;
    const officialValueMultiplier =
      monthlyTasks !== null && officialCostPerTask != null && denomPrice > 0
        ? Math.round(((monthlyTasks * officialCostPerTask) / denomPrice) * 10) / 10
        : null;
    const streetValueMultiplier =
      monthlyTasks !== null && streetCostPerTask != null && denomPrice > 0
        ? Math.round(((monthlyTasks * streetCostPerTask) / denomPrice) * 10) / 10
        : null;

    const cutlineStreetEquivalentUsd =
      monthlyTasks !== null && cutlineMinCost !== null
        ? Math.round(monthlyTasks * cutlineMinCost * 100) / 100
        : null;
    const isStreetCheaperThanPlan =
      effectivePlanPriceUsd > 0 &&
      cutlineStreetEquivalentUsd !== null &&
      cutlineStreetEquivalentUsd < effectivePlanPriceUsd;

    return {
      plan,
      bucket: resolvePlanBucket(plan),
      rawPlanPriceUsd,
      effectivePlanPriceUsd,
      perksCreditUsd,
      storageValueUsd,
      usedAnnualRate,
      selectedModel: chosen
        ? {
            id: chosen.model.id,
            name: chosen.model.name,
            provider: chosen.model.provider,
            score: chosen.score,
            effort: 'medium',
            officialCostPerTask,
            streetCostPerTask,
            streetSelection: chosen.streetSel,
          }
        : null,
      belowCutline,
      cutlineAbsoluteScore,
      monthlyTasks,
      relativeVolumePct: 0,
      officialValueMultiplier,
      streetValueMultiplier,
      cutlineStreetEquivalentUsd,
      cutlineLeaderName,
      cutlineLeaderRouter,
      isStreetCheaperThanPlan,
      valueMeasurementType,
      meteringType: inferMeteringType(plan),
      limitRisk: resolveLimitRisk(plan, usagePattern),
    };
  });

  const maxTasks = results.reduce((acc, r) => (r.monthlyTasks != null && r.monthlyTasks > acc ? r.monthlyTasks : acc), 0);
  if (maxTasks > 0) {
    for (const r of results) {
      r.relativeVolumePct = r.monthlyTasks != null ? Math.round((r.monthlyTasks / maxTasks) * 1000) / 10 : 0;
    }
  }

  return results;
}

/**
 * 예산 내 단일 플랜 vs 2~3개 교차 제공사 멀티-플랜 조합을 탐색해 추천한다.
 */
export function buildPlanStacks(
  metrics: readonly PlanMetricResult[],
  budgetUsd: number,
  maxPlans = 2
): PlanStackRecommendation[] {
  const paid = metrics.filter(
    (m) => m.effectivePlanPriceUsd > 0 && m.effectivePlanPriceUsd <= budgetUsd && m.monthlyTasks != null && m.monthlyTasks > 0
  );
  const recs: PlanStackRecommendation[] = [];

  for (const m of paid) {
    recs.push({
      planIds: [m.plan.id],
      planNames: [m.plan.name],
      vendors: [m.plan.vendor],
      totalMonthlyUsd: m.effectivePlanPriceUsd,
      totalMonthlyTasks: m.monthlyTasks ?? 0,
      bestScore: m.selectedModel?.score ?? null,
      isMultiPlan: false,
      distinctVendors: 1,
      diversityBonusLabel: '단일 제공사',
    });
  }

  if (maxPlans >= 2) {
    for (let i = 0; i < paid.length; i++) {
      for (let j = i + 1; j < paid.length; j++) {
        const a = paid[i];
        const b = paid[j];
        if (a.plan.vendor === b.plan.vendor) continue;
        const cost = a.effectivePlanPriceUsd + b.effectivePlanPriceUsd;
        if (cost > budgetUsd) continue;
        const bestScore = Math.max(a.selectedModel?.score ?? -1, b.selectedModel?.score ?? -1);
        recs.push({
          planIds: [a.plan.id, b.plan.id],
          planNames: [a.plan.name, b.plan.name],
          vendors: [a.plan.vendor, b.plan.vendor],
          totalMonthlyUsd: Math.round(cost * 100) / 100,
          totalMonthlyTasks: (a.monthlyTasks ?? 0) + (b.monthlyTasks ?? 0),
          bestScore: bestScore >= 0 ? bestScore : null,
          isMultiPlan: true,
          distinctVendors: 2,
          diversityBonusLabel: '교차 제공사 한도 분산',
        });
      }
    }
  }

  return recs
    .sort((a, b) => {
      if (b.totalMonthlyTasks !== a.totalMonthlyTasks) return b.totalMonthlyTasks - a.totalMonthlyTasks;
      return (b.bestScore ?? -1) - (a.bestScore ?? -1);
    })
    .slice(0, 6);
}
