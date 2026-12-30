import type { Plan } from './schema.js';
import type { CoreWorkloadInput } from './cost.js';
import { selectBestEndpoint, type RouterSelectableModel } from './router.js';

export interface TripleBreakEvenPoint {
  tasks: number;
  planCostUsd: number;
  officialApiCostUsd: number | null;
  streetApiCostUsd: number | null;
  cutlineApiCostUsd: number | null;
}

export interface TripleBreakEvenResult {
  points: TripleBreakEvenPoint[];
  planBaseMonthlyUsd: number;
  officialCostPerTask: number | null;
  streetCostPerTask: number | null;
  cutlineCostPerTask: number | null;
  breakevenOfficialTasks: number | null;
  breakevenStreetTasks: number | null;
  breakevenCutlineTasks: number | null;
  streetProviderLabel: string;
  cutlineModelName: string | null;
  cutlineProviderLabel: string | null;
}

export interface TripleBreakEvenOptions {
  workload: CoreWorkloadInput;
  maxTasks?: number;
  steps?: number;
  includePlatformFee?: boolean;
  includeFreeTier?: boolean;
  useVerifiedRouter?: boolean;
  useAnnualPrice?: boolean;
}

export function calcTripleBreakEven(
  plan: Pick<Plan, 'monthlyPriceUsd' | 'annualMonthlyPriceUsd' | 'monthlyCreditAllowanceUsd' | 'overagePolicy' | 'overageCreditMultiplier'>,
  targetModel: RouterSelectableModel,
  cutlineModel: (RouterSelectableModel & { name?: string }) | null,
  options: TripleBreakEvenOptions
): TripleBreakEvenResult {
  const planBaseMonthlyUsd =
    options.useAnnualPrice && plan.annualMonthlyPriceUsd != null
      ? plan.annualMonthlyPriceUsd
      : plan.monthlyPriceUsd;
  const maxTasks = Math.max(10, Math.round(options.maxTasks ?? 2000));
  const steps = Math.max(4, Math.round(options.steps ?? 20));
  const routerBasis = options.useVerifiedRouter ? 'router-verified' : 'router-min';

  const officialSel = selectBestEndpoint(targetModel, options.workload, {
    priceBasis: 'official',
    includePlatformFee: false,
  });
  const streetSel = selectBestEndpoint(targetModel, options.workload, {
    priceBasis: routerBasis,
    includePlatformFee: options.includePlatformFee !== false,
    includeFreeTier: options.includeFreeTier,
  });
  const cutlineSel = cutlineModel
    ? selectBestEndpoint(cutlineModel, options.workload, {
        priceBasis: routerBasis,
        includePlatformFee: options.includePlatformFee !== false,
        includeFreeTier: options.includeFreeTier,
      })
    : null;

  const offCost = officialSel.costUsd;
  const strCost = streetSel.costUsd;
  const cutCost = cutlineSel?.costUsd ?? null;

  const points: TripleBreakEvenPoint[] = [];
  for (let i = 0; i <= steps; i++) {
    const tasks = Math.round((maxTasks * i) / steps);
    const officialApiCostUsd = offCost !== null ? tasks * offCost : null;
    const streetApiCostUsd = strCost !== null ? tasks * strCost : null;
    const cutlineApiCostUsd = cutCost !== null ? tasks * cutCost : null;

    let planCostUsd = planBaseMonthlyUsd;
    if (
      officialApiCostUsd !== null &&
      plan.monthlyCreditAllowanceUsd != null &&
      officialApiCostUsd > plan.monthlyCreditAllowanceUsd
    ) {
      if (plan.overagePolicy === 'topup-credits') {
        planCostUsd += (officialApiCostUsd - plan.monthlyCreditAllowanceUsd) * (plan.overageCreditMultiplier ?? 1);
      } else if (plan.overagePolicy === 'payg-api') {
        planCostUsd += officialApiCostUsd - plan.monthlyCreditAllowanceUsd;
      }
    }

    points.push({
      tasks,
      planCostUsd: Math.round(planCostUsd * 100) / 100,
      officialApiCostUsd: officialApiCostUsd !== null ? Math.round(officialApiCostUsd * 100) / 100 : null,
      streetApiCostUsd: streetApiCostUsd !== null ? Math.round(streetApiCostUsd * 100) / 100 : null,
      cutlineApiCostUsd: cutlineApiCostUsd !== null ? Math.round(cutlineApiCostUsd * 100) / 100 : null,
    });
  }

  return {
    points,
    planBaseMonthlyUsd,
    officialCostPerTask: offCost,
    streetCostPerTask: strCost,
    cutlineCostPerTask: cutCost,
    breakevenOfficialTasks: offCost !== null && offCost > 0 ? Math.ceil(planBaseMonthlyUsd / offCost) : null,
    breakevenStreetTasks: strCost !== null && strCost > 0 ? Math.ceil(planBaseMonthlyUsd / strCost) : null,
    breakevenCutlineTasks: cutCost !== null && cutCost > 0 ? Math.ceil(planBaseMonthlyUsd / cutCost) : null,
    streetProviderLabel: streetSel.providerLabel,
    cutlineModelName: cutlineModel?.name ?? null,
    cutlineProviderLabel: cutlineSel?.providerLabel ?? null,
  };
}
