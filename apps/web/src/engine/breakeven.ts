import type { ModelApiEstimate, PlanBreakeven } from '../../../../shared/calculator';
import { formatMonthlyUsd, formatVerdictSentence } from '../lib/format';
import type { BreakevenModel, BreakevenPlan } from '../lib/island-props';

export const MIN_MONTHLY_RUNS = 30; // 1 run/day
export const MAX_MONTHLY_RUNS = 15000; // 500 runs/day
export const SLIDER_STEPS = 1000;
export const LOG_RATIO = Math.log(MAX_MONTHLY_RUNS / MIN_MONTHLY_RUNS);

export function clampMonthlyRuns(value: number): number {
  if (!Number.isFinite(value)) return MIN_MONTHLY_RUNS;
  return Math.min(MAX_MONTHLY_RUNS, Math.max(MIN_MONTHLY_RUNS, Math.round(value)));
}

export function monthlyRunsToSlider(runs: number): number {
  const clamped = clampMonthlyRuns(runs);
  return Math.round((Math.log(clamped / MIN_MONTHLY_RUNS) / LOG_RATIO) * SLIDER_STEPS);
}

export function sliderToMonthlyRuns(pos: number): number {
  const ratio = Math.min(1, Math.max(0, pos / SLIDER_STEPS));
  return clampMonthlyRuns(MIN_MONTHLY_RUNS * Math.pow(MAX_MONTHLY_RUNS / MIN_MONTHLY_RUNS, ratio));
}

export function formatDailyEquivalent(monthlyRuns: number): string {
  const daily = monthlyRuns / 30;
  return Number.isInteger(daily) ? `${daily.toLocaleString()}` : daily.toFixed(1);
}

export interface RowWithComparison {
  row: ModelApiEstimate;
  cmp: PlanBreakeven;
}

export interface BreakevenVerdict {
  feasibleCount: number;
  infeasibleCount: number;
  exceedsContextCount: number;
  exceedsMaxOutputCount: number;
  maxIncludedContextWindow: number | null;
  maxIncludedMaxOutputTokens: number | null;
  pricedCount: number;
  undisclosedCount: number;
  cheapest: ModelApiEstimate | null;
  cheapestCmp: PlanBreakeven | null;
  apiCheaperCount: number;
  subCheaperCount: number;
  parityCount: number;
  capExhaustedCount: number;
  longContextUndisclosedCount: number;
  bestDiff: number | null;
}

export function computeBreakevenVerdict(
  rowsWithComparison: RowWithComparison[],
  modelById: Map<string, BreakevenModel>
): BreakevenVerdict {
  const feasible = rowsWithComparison.filter((item) => item.row.isFeasible);
  const infeasible = rowsWithComparison.filter((item) => !item.row.isFeasible);
  const priced = feasible.filter((item) => item.row.monthlyApiUsd !== null);
  const undisclosedCount = feasible.length - priced.length;
  const cheapestItem = priced[0] ?? null;
  let apiCheaperCount = 0;
  let subCheaperCount = 0;
  let parityCount = 0;
  let capExhaustedCount = 0;
  let longContextUndisclosedCount = 0;
  let exceedsContextCount = 0;
  let exceedsMaxOutputCount = 0;
  let maxIncludedContextWindow: number | null = null;
  let maxIncludedMaxOutputTokens: number | null = null;

  for (const { cmp, row } of priced) {
    if (cmp.costVerdict === 'subscription-cheaper') {
      subCheaperCount += 1;
    } else if (cmp.costVerdict === 'cost-parity') {
      parityCount += 1;
    } else {
      apiCheaperCount += 1;
    }
    if (cmp.capExhausted) {
      capExhaustedCount += 1;
    }
    if (row.longContextRatesUndisclosed) {
      longContextUndisclosedCount += 1;
    }
  }

  for (const { row } of infeasible) {
    if (row.exceedsContextWindow) exceedsContextCount += 1;
    if (row.exceedsMaxOutput) exceedsMaxOutputCount += 1;
    const model = modelById.get(row.modelId);
    if (model) {
      if (
        model.contextWindow !== null &&
        (maxIncludedContextWindow === null || model.contextWindow > maxIncludedContextWindow)
      ) {
        maxIncludedContextWindow = model.contextWindow;
      }
      if (
        model.maxOutputTokens !== null &&
        (maxIncludedMaxOutputTokens === null || model.maxOutputTokens > maxIncludedMaxOutputTokens)
      ) {
        maxIncludedMaxOutputTokens = model.maxOutputTokens;
      }
    }
  }

  const bestDiff =
    cheapestItem && cheapestItem.row.monthlyApiUsd !== null
      ? cheapestItem.cmp.effectiveMonthlyPlanUsd - cheapestItem.row.monthlyApiUsd
      : null;

  return {
    feasibleCount: feasible.length,
    infeasibleCount: infeasible.length,
    exceedsContextCount,
    exceedsMaxOutputCount,
    maxIncludedContextWindow,
    maxIncludedMaxOutputTokens,
    pricedCount: priced.length,
    undisclosedCount,
    cheapest: cheapestItem?.row ?? null,
    cheapestCmp: cheapestItem?.cmp ?? null,
    apiCheaperCount,
    subCheaperCount,
    parityCount,
    capExhaustedCount,
    longContextUndisclosedCount,
    bestDiff,
  };
}

export function computeVerdictSentence(
  planName: string,
  verdict: BreakevenVerdict
): string | null {
  if (!verdict.cheapestCmp || !verdict.cheapest) return null;
  return formatVerdictSentence({
    planName,
    verdict: verdict.cheapestCmp.costVerdict,
    effectiveMonthlyPlanUsd: verdict.cheapestCmp.effectiveMonthlyPlanUsd,
    monthlyApiUsd: verdict.cheapest.monthlyApiUsd,
    hasQuotaLimit: verdict.cheapestCmp.hasQuotaLimit,
    quotaCaveat: verdict.cheapestCmp.quotaCaveat,
  });
}

export function buildQuotaBannerMessage(comparePlan: BreakevenPlan, verdict: BreakevenVerdict): string | null {
    if (
      comparePlan.quotaType === 'credits' &&
      (comparePlan.monthlyCreditAllowanceUsd === null || comparePlan.overagePolicy === 'unknown')
    ) {
      const summarySuffix = comparePlan.quotaSummary ? ` (${comparePlan.quotaSummary})` : '';
      return `크레딧 한도·초과 정책 미확인 주의: ${comparePlan.name}${summarySuffix}은 공식 문서에 월 포함 크레딧 금액과 초과 과금 정책이 명시되지 않아 초과 비용($0 처리)을 제외한 기본 월정액 기준으로만 비교합니다.`;
    }
    if (comparePlan.monthlyCreditAllowanceUsd !== null) {
      const creditText = `포함 크레딧 ${formatMonthlyUsd(comparePlan.monthlyCreditAllowanceUsd)}/월`;
      if (comparePlan.overagePolicy === 'payg-api') {
        if (verdict.capExhaustedCount > 0) {
          return `${comparePlan.name}은 ${creditText} 한도 플랜이며, 현재 사용량에서 포함 모델 ${verdict.capExhaustedCount}개가 한도를 초과해 초과분 API 종량제(1:1) 비용이 실질 월 요금에 합산되었습니다.`;
        }
        return `${comparePlan.name}은 ${creditText} 한도 플랜입니다. 포함 크레딧 초과 시 API 종량제(1:1) 요금이 구독 총비용에 합산됩니다.`;
      }
      if (comparePlan.overagePolicy === 'hard-cap') {
        if (verdict.capExhaustedCount > 0) {
          return `${comparePlan.name}은 ${creditText} 한도 플랜이며, 현재 사용량에서 포함 모델 ${verdict.capExhaustedCount}개가 한도를 초과해 추가 호출이 차단됩니다.`;
        }
        return `${comparePlan.name}은 ${creditText} 한도 플랜입니다. 포함 크레딧 소진 시 추가 호출이 차단됩니다.`;
      }
      const multiplier = comparePlan.overageCreditMultiplier ?? 1;
      const multiplierLabel = Number.isInteger(multiplier)
        ? `${multiplier}x`
        : `${Number(multiplier.toFixed(2))}x`;
      const topupText =
        multiplier === 1 ? '추가 충전(1x · 1:1)' : `추가 충전(${multiplierLabel})`;
      if (verdict.capExhaustedCount > 0) {
        return `${comparePlan.name}은 ${creditText} 한도 플랜이며, 현재 사용량에서 포함 모델 ${verdict.capExhaustedCount}개가 한도를 초과해 ${topupText} 비용이 실질 월 요금에 합산되었습니다.`;
      }
      return `${comparePlan.name}은 ${creditText} 한도 플랜입니다. 포함 크레딧 초과 시 ${topupText} 비용이 구독 총비용에 합산됩니다.`;
    }
    if (comparePlan.quotaType === 'rolling-window') {
      return `기간 롤링 한도 주의: ${comparePlan.quotaSummary ?? '5시간/주간 사용량 제한이 적용됩니다'}. 정확한 초과 달러 단가가 미공개이므로 월정액 기준으로 비교하며 실제 사용 시 한도 제한을 받을 수 있습니다.`;
    }
    if (comparePlan.overagePolicy === 'hard-cap') {
      return `초과 차단 한도 주의: ${comparePlan.quotaSummary ?? '포함 한도 소진 시 호출이 제한됩니다'}.`;
    }
    if (comparePlan.overagePolicy === 'unknown') {
      const summarySuffix = comparePlan.quotaSummary ? ` (${comparePlan.quotaSummary})` : '';
      return `초과 과금 정책 미확인 주의: ${comparePlan.name}${summarySuffix}은 초과 사용 시 과금 정책이 공식 문서에 명시되지 않아 초과 비용을 제외한 기본 월정액 기준으로만 비교합니다.`;
    }
    if (comparePlan.quotaType === 'undisclosed') {
      return '사용량 한도 미공개: 공식 문서에 상세 한도가 공개되지 않아 기본 월정액 기준으로만 비교합니다.';
    }
    return null;
}

