import {
  allowedModalitiesForPreset,
  calcSupplyCostPerIntelligence,
  calcValueIndex,
  intelligenceDetailForPreset,
  valueRateBreakdownForPreset,
  type PricingWindow,
} from '../../../../shared/pricing';
import {
  repriceEmpiricalTaskCost,
  selectBestSupplyEndpoint,
  type PriceBasis,
} from '../../../../packages/pricing-core/src/index';
import { formatMoney, type CurrencyCode } from '../lib/currency';
import { formatUsdRate } from '../lib/format';
import type { EffortLevel } from '../../../../shared/schema';
import type {
  LeaderboardEffortBenchmark,
  LeaderboardModel,
  ProjectedTaskPreset,
} from '../lib/island-props';

export type TierFilter = 'all' | 'frontier' | 'balanced' | 'economy';
export type SortMode = 'value' | 'intelligence' | 'cost';
export type CostBasisMode = 'aa-task' | 'supply-100m';
export type EffortViewMode = 'best-effort' | 'all-efforts';

export const EFFORT_LABELS: Record<EffortLevel, string> = {
  none: 'Non-reasoning',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Xhigh',
  max: 'Max',
};

export const DEFAULT_VISIBLE_ROWS = 8;

export const SORT_LABELS: Record<SortMode, string> = {
  value: '가성비 지수순',
  intelligence: '지능 인덱스순',
  cost: '비용순',
};

export const TIER_LABELS: Record<TierFilter, string> = {
  all: '전체 티어',
  frontier: '프론티어',
  balanced: '균형',
  economy: '경량',
};

export const TIER_LABEL_KO: Record<TierFilter, string> = {
  all: '전체 티어',
  frontier: 'Frontier(프론티어)',
  balanced: 'Balanced(균형)',
  economy: 'Economy(경량)',
};

export function metricForSort(
  row: { value: number | null; intelligence: number | null; cost: number | null },
  sortMode: SortMode
): number | null {
  if (sortMode === 'value') return row.value;
  if (sortMode === 'intelligence') return row.intelligence;
  return row.cost;
}

export function rateOrDash(value: number | null): string {
  return value === null ? '—' : formatUsdRate(value);
}

/** 고정 소수점 4자리 포맷: 자릿수 비교가 즉시 되도록 */
export function fixedCost(value: number | null): string {
  if (value === null) return '—';
  if (value === 0) return '$0.0000';
  return `$${value.toFixed(4)}`;
}

/** 1억 입력 공급 단가(또는 비텍스트 작업당 비용) 포맷 */
export function formatSupplyCost(
  value: number | null,
  currency: CurrencyCode = 'USD',
  isNativePreset = false
): string {
  if (value === null) return '미공개';
  if (isNativePreset) {
    return currency === 'KRW' ? formatMoney(value, currency) : fixedCost(value);
  }
  if (value === 0) return currency === 'KRW' ? '₩0' : '$0.00';
  if (currency === 'KRW') return formatMoney(value, currency);
  const decimals = value < 1 ? 4 : 2;
  return `$${value.toFixed(decimals)}`;
}

/** 작업 소요시간(분) 포맷 */
export function formatTaskTimeMin(min: number | null): string {
  if (min === null || !Number.isFinite(min) || min <= 0) return '—';
  if (min < 1) return `${Math.round(min * 60)}초`;
  return `${min.toFixed(1)}분`;
}

/** 가성비 지수 포맷 */
export function formatValueIndex(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  if (value >= 1000) return Math.round(value).toLocaleString('en-US');
  if (value >= 100) return value.toFixed(1);
  return value.toFixed(2);
}

/** 지능 인덱스 당 공급 단가 ($/pt 또는 ₩/pt) 포맷 */
export function formatCostPerIntelligence(
  value: number | null,
  currency: CurrencyCode = 'USD'
): string {
  if (value === null) return '—';
  if (value === 0) return currency === 'KRW' ? '₩0/pt' : '$0.0000/pt';
  if (currency === 'KRW') return `${formatMoney(value, currency)}/pt`;
  const decimals = value < 1 ? 4 : 3;
  return `$${value.toFixed(decimals)}/pt`;
}

export interface LeaderboardRow {
  rowKey: string;
  effort: EffortLevel | null;
  model: LeaderboardModel;
  cost: number | null;
  supplyCostUsd: number | null;
  aaRepricedTaskCostUsd: number | null;
  rawAaTaskCostUsd: number | null;
  aaPriceRatio: number | null;
  aaRepriced: boolean;
  costPerIntelligence: number | null;
  valueIndex: number | null;
  timePerTaskMin: number | null;
  costScore: number | null;
  intelligence: number | null;
  metric: string | null;
  usedGeneralFallback: boolean;
  value: number | null;
  appliedOffPeak: boolean;
  effectiveInputPer1M: number | null;
  effectiveCachedPer1M: number | null;
  effectiveOutputPer1M: number | null;
  usedFallbackCachedRate: boolean;
  providerLabel: string;
}

function scoreFromEffort(eff: LeaderboardEffortBenchmark, presetId: string): number | null {
  if (presetId === 'coding' || presetId === 'coding-agent') {
    return eff.codingScore ?? eff.overallScore ?? null;
  }
  if (presetId === 'reasoning' || presetId === 'deep-reasoning') {
    return eff.reasoningScore ?? eff.overallScore ?? null;
  }
  return eff.overallScore ?? null;
}

function pickBestEffortRow(candidates: LeaderboardRow[], activeSort: SortMode): LeaderboardRow {
  return [...candidates].sort((a, b) => {
    const ma = metricForSort(a, activeSort);
    const mb = metricForSort(b, activeSort);
    if (ma !== null && mb !== null && ma !== mb) {
      return activeSort === 'cost' ? ma - mb : mb - ma;
    }
    if ((ma === null) !== (mb === null)) return ma === null ? 1 : -1;
    if (a.valueIndex !== null && b.valueIndex !== null && a.valueIndex !== b.valueIndex) {
      return b.valueIndex - a.valueIndex;
    }
    if (a.intelligence !== null && b.intelligence !== null && a.intelligence !== b.intelligence) {
      return b.intelligence - a.intelligence;
    }
    return 0;
  })[0];
}

export function buildLeaderboardRows(
  models: LeaderboardModel[],
  preset: ProjectedTaskPreset,
  tierFilter: TierFilter,
  pricingWindow: PricingWindow,
  priceBasis: PriceBasis = 'router-min',
  includeFee = false,
  costMode: CostBasisMode = 'aa-task',
  effortMode: EffortViewMode = 'best-effort',
  activeSort: SortMode = 'value'
): LeaderboardRow[] {
  const isTextPreset = preset.modality === 'text';

  return models
    .filter((m) => tierFilter === 'all' || m.performanceTier === tierFilter)
    .filter((m) => allowedModalitiesForPreset(preset).includes(m.modality))
    .flatMap((m): LeaderboardRow[] => {
      if (!isTextPreset) {
        const breakdown = valueRateBreakdownForPreset(m, preset, undefined, { pricingWindow });
        return [
          {
            rowKey: m.id,
            effort: null,
            model: m,
            cost: breakdown.costPerTask,
            supplyCostUsd: null,
            aaRepricedTaskCostUsd: null,
            rawAaTaskCostUsd: m.empiricalProfile?.taskCostUsd ?? null,
            aaPriceRatio: null,
            aaRepriced: false,
            costPerIntelligence: null,
            valueIndex: null,
            timePerTaskMin: null,
            costScore: breakdown.costScore,
            intelligence: breakdown.performanceScore,
            metric: breakdown.metric,
            usedGeneralFallback: breakdown.usedGeneralFallback,
            value: breakdown.valueScore,
            appliedOffPeak: breakdown.appliedOffPeak,
            effectiveInputPer1M: m.officialPricing.inputPer1M,
            effectiveCachedPer1M: m.officialPricing.cachedInputPer1M,
            effectiveOutputPer1M: m.officialPricing.outputPer1M,
            usedFallbackCachedRate: m.officialPricing.cachedInputPer1M == null,
            providerLabel: m.provider,
          },
        ];
      }

      const sel = selectBestSupplyEndpoint(
        {
          id: m.id,
          provider: m.provider,
          officialPricing: {
            inputPer1M: m.officialPricing.inputPer1M,
            outputPer1M: m.officialPricing.outputPer1M,
            cachedInputPer1M: m.officialPricing.cachedInputPer1M,
            cacheWriteInputPer1M: null,
            longContextThreshold: null,
            longContextInputPer1M: null,
            longContextCachedInputPer1M: null,
            longContextCacheWriteInputPer1M: null,
            longContextOutputPer1M: null,
            batchDiscountPercent: null,
            unitNote: null,
            offPeakPricing: m.officialPricing.offPeakPricing ?? undefined,
          },
          hosts: m.hosts,
        },
        {
          priceBasis,
          includePlatformFee: includeFee,
          useOffPeakDiscount: pricingWindow === 'off-peak',
        }
      );

      const detail = intelligenceDetailForPreset(m, preset.id);
      const intelligence = detail?.score ?? null;
      const supplyCostUsd = sel.costUsd;
      const effectiveInputPer1M = sel.endpoint
        ? sel.endpoint.inputPer1M
        : m.officialPricing.inputPer1M;
      const effectiveCachedPer1M = sel.endpoint
        ? sel.endpoint.cachedInputPer1M
        : m.officialPricing.cachedInputPer1M;
      const effectiveOutputPer1M = sel.endpoint
        ? sel.endpoint.outputPer1M
        : m.officialPricing.outputPer1M;
      const appliedOffPeak =
        pricingWindow === 'off-peak' &&
        (m.officialPricing.offPeakPricing?.discountPercent ?? 0) > 0 &&
        supplyCostUsd !== null;

      if (costMode === 'aa-task' && supplyCostUsd !== null) {
        const effortCandidates = (m.effortBenchmarks ?? []).filter(
          (e) => e.taskCostUsd != null && e.taskCostUsd > 0
        );
        if (effortCandidates.length > 0) {
          const effortRows: LeaderboardRow[] = effortCandidates.map((eff) => {
            const repricedEff = repriceEmpiricalTaskCost(
              {
                taskCostUsd: eff.taskCostUsd ?? null,
                aaInputPer1M: m.empiricalProfile?.aaInputPer1M,
                aaCachedInputPer1M: m.empiricalProfile?.aaCachedInputPer1M,
                aaOutputPer1M: m.empiricalProfile?.aaOutputPer1M,
              },
              {
                inputPer1M: effectiveInputPer1M,
                cachedInputPer1M: effectiveCachedPer1M,
                outputPer1M: effectiveOutputPer1M,
              },
              { includePlatformFee: includeFee }
            );
            const effScore = scoreFromEffort(eff, preset.id);
            const effCost = repricedEff?.taskCostUsd ?? null;
            const effTimeMin = eff.avgTimePerTaskMin ?? m.empiricalProfile?.avgTimePerTaskMin ?? null;
            const effCpi = calcSupplyCostPerIntelligence(effCost, effScore);
            const effValue = calcValueIndex(effScore, effCost, effTimeMin);
            return {
              rowKey: `${m.id}::${eff.effort}`,
              effort: eff.effort,
              model: m,
              cost: effCost,
              supplyCostUsd,
              aaRepricedTaskCostUsd: effCost,
              rawAaTaskCostUsd: repricedEff?.rawAaTaskCostUsd ?? null,
              aaPriceRatio: repricedEff?.priceRatio ?? null,
              aaRepriced: repricedEff?.repriced ?? false,
              costPerIntelligence: effCpi,
              valueIndex: effValue,
              timePerTaskMin: effTimeMin,
              costScore: null,
              intelligence: effScore,
              metric: detail?.metric ?? null,
              usedGeneralFallback: detail?.usedGeneralFallback ?? false,
              value: effValue,
              appliedOffPeak,
              effectiveInputPer1M,
              effectiveCachedPer1M,
              effectiveOutputPer1M,
              usedFallbackCachedRate: sel.usedFallbackCachedRate,
              providerLabel: sel.providerLabel,
            };
          });
          if (effortMode === 'all-efforts') {
            return effortRows;
          }
          return [pickBestEffortRow(effortRows, activeSort)];
        }
      }

      const repricedAa =
        supplyCostUsd !== null
          ? repriceEmpiricalTaskCost(
              m.empiricalProfile,
              {
                inputPer1M: effectiveInputPer1M,
                cachedInputPer1M: effectiveCachedPer1M,
                outputPer1M: effectiveOutputPer1M,
              },
              { includePlatformFee: includeFee }
            )
          : null;
      const aaRepricedTaskCostUsd = repricedAa?.taskCostUsd ?? null;
      const activeCost = costMode === 'aa-task' ? aaRepricedTaskCostUsd : supplyCostUsd;
      const rowTimeMin =
        costMode === 'aa-task' ? (m.empiricalProfile?.avgTimePerTaskMin ?? null) : null;
      const costPerIntelligence = calcSupplyCostPerIntelligence(activeCost, intelligence);
      const valueIndex = calcValueIndex(intelligence, activeCost, rowTimeMin);

      return [
        {
          rowKey: m.id,
          effort: null,
          model: m,
          cost: activeCost,
          supplyCostUsd,
          aaRepricedTaskCostUsd,
          rawAaTaskCostUsd: repricedAa?.rawAaTaskCostUsd ?? null,
          aaPriceRatio: repricedAa?.priceRatio ?? null,
          aaRepriced: repricedAa?.repriced ?? false,
          costPerIntelligence,
          valueIndex,
          timePerTaskMin: rowTimeMin,
          costScore: null,
          intelligence,
          metric: detail?.metric ?? null,
          usedGeneralFallback: detail?.usedGeneralFallback ?? false,
          value: valueIndex,
          appliedOffPeak,
          effectiveInputPer1M,
          effectiveCachedPer1M,
          effectiveOutputPer1M,
          usedFallbackCachedRate: sel.usedFallbackCachedRate,
          providerLabel: sel.providerLabel,
        },
      ];
    });
}

export function isCompleteLeaderboardRow(row: LeaderboardRow): boolean {
  return row.cost !== null && row.intelligence !== null && row.value !== null;
}

export function sortLeaderboardRows(
  filtered: LeaderboardRow[],
  activeSort: SortMode,
  maxRows = 30
): LeaderboardRow[] {
  const sorted = [...filtered].sort((a, b) => {
    const ma = metricForSort(a, activeSort);
    const mb = metricForSort(b, activeSort);
    if (ma !== null && mb !== null && ma !== mb) {
      return activeSort === 'cost' ? ma - mb : mb - ma;
    }
    if ((ma === null) !== (mb === null)) return ma === null ? 1 : -1;
    if (a.cost !== null && b.cost !== null && a.cost !== b.cost) return a.cost - b.cost;
    if ((a.cost === null) !== (b.cost === null)) return a.cost === null ? 1 : -1;
    if (
      a.intelligence !== null &&
      b.intelligence !== null &&
      a.intelligence !== b.intelligence
    ) {
      return b.intelligence - a.intelligence;
    }
    return a.model.name.localeCompare(b.model.name);
  });
  return sorted.slice(0, maxRows);
}

export interface RankedLeaderboardRow {
  row: LeaderboardRow;
  rank: number | null;
}

export function rankLeaderboardRows(
  visibleRows: LeaderboardRow[],
  activeSort: SortMode,
  hasBenchmark: boolean
): RankedLeaderboardRow[] {
  const rankSort: SortMode = !hasBenchmark && activeSort === 'value' ? 'cost' : activeSort;
  let rank = 0;
  return visibleRows.map((row) => {
    const hasMetric = metricForSort(row, rankSort) !== null;
    return { row, rank: hasMetric ? ++rank : null };
  });
}

export function buildRateHeaderLabel(modality: string): string {
  return modality === 'audio'
    ? '(분당 기준)'
    : modality === 'image'
      ? '(장당 기준)'
      : modality === 'video'
        ? '(초당 기준)'
        : '(입 / 캐시 / 출)';
}

export function buildBenchmarkNotice(hasBenchmark: boolean, pricedCount: number): string {
  return !hasBenchmark
    ? pricedCount > 0
      ? '이 프리셋의 표준화된 성능 벤치마크가 아직 집계되지 않아 확인된 비용 기준으로 정렬해 표시합니다.'
      : '이 프리셋의 확인된 비용·성능 데이터가 아직 부족합니다. 수집된 항목부터 투명하게 표시합니다.'
    : '';
}

export function buildLeaderboardSummary(
  preset: ProjectedTaskPreset,
  tierFilter: TierFilter,
  effectiveOnlyComplete: boolean,
  activeSort: SortMode,
  totalRows: number,
  visibleCount: number,
  completeCount: number
): string {
  return visibleCount === 0
    ? `${preset.label} · ${TIER_LABELS[tierFilter]} 조건과 일치하는 검증 모델이 없습니다.`
    : `${preset.label} · ${TIER_LABELS[tierFilter]}${
        effectiveOnlyComplete ? ' · 점수 확정 모델만' : ''
      } · ${SORT_LABELS[activeSort]} 정렬: 전체 ${totalRows}개 중 ${visibleCount}개 표시 (산정 완료 ${completeCount}개).`;
}

export function buildTableLabels(
  isNativePreset: boolean,
  costMode: CostBasisMode = 'aa-task'
): Record<string, string> {
  return {
    '--label-1': isNativePreset ? '"단위 단가"' : '"가성비 지수"',
    '--label-2': '"AA 지능"',
    '--label-3':
      isNativePreset || costMode === 'aa-task' ? '"작업당 비용"' : '"공급 단가 (1억)"',
    '--label-4': isNativePreset ? '"단위 단가"' : '"1M 단가"',
    '--label-5': '"비교"',
  };
}
