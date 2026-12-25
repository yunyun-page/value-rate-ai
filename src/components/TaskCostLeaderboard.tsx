import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import type {
  ActivePlanRef,
  LeaderboardModel,
  ProjectedTaskPreset,
} from '../lib/island-props';
import {
  allowedModalitiesForPreset,
  costPerTaskFromPreset,
  intelligenceForPreset,
  markParetoOptimal,
  valueRateBreakdownForPreset,
  type PricingWindow,
} from '../../shared/pricing';
import {
  formatNativePricing,
  formatPresetScenario,
  formatProvenanceSources,
  formatUsdRate,
  formatUtcDate,
  hasAnyOfficialRate,
  PROVENANCE_TIER_BADGE_CLASS,
  PROVENANCE_TIER_DESCRIPTIONS,
  PROVENANCE_TIER_SHORT_LABELS,
} from '../lib/format';
import { InfoTooltip } from './InfoTooltip';
import { ModelLogo } from './ModelLogo';
import { EmptyState } from './EmptyState';
import { LiveStatus } from './LiveStatus';

interface TaskCostLeaderboardProps {
  models: LeaderboardModel[];
  plans: ActivePlanRef[];
  presets: ProjectedTaskPreset[];
  activeModelCount?: number;
  activePlanCount?: number;
}

type TierFilter = 'all' | 'frontier' | 'balanced' | 'economy';
type SortMode = 'value' | 'intelligence' | 'cost';

const DEFAULT_VISIBLE_ROWS = 8;

const SORT_LABELS: Record<SortMode, string> = {
  value: '가성비 종합',
  intelligence: '성능순',
  cost: '비용순',
};

const TIER_LABELS: Record<TierFilter, string> = {
  all: '전체 티어',
  frontier: '프론티어',
  balanced: '균형',
  economy: '경량',
};

const TIER_LABEL_KO: Record<TierFilter, string> = {
  all: '전체 티어',
  frontier: 'Frontier(프론티어)',
  balanced: 'Balanced(균형)',
  economy: 'Economy(경량)',
};

function metricForSort(
  row: { value: number | null; intelligence: number | null; cost: number | null },
  sortMode: SortMode
): number | null {
  if (sortMode === 'value') return row.value;
  if (sortMode === 'intelligence') return row.intelligence;
  return row.cost;
}

function rateOrDash(value: number | null): string {
  return value === null ? '—' : formatUsdRate(value);
}

/** 고정 소수점 4자리 포맷: 자릿수 비교가 즉시 되도록 */
function fixedCost(value: number | null): string {
  if (value === null) return '—';
  if (value === 0) return '$0.0000';
  return `$${value.toFixed(4)}`;
}

export function TaskCostLeaderboard({
  models,
  plans,
  presets,
  activeModelCount,
  activePlanCount,
}: TaskCostLeaderboardProps) {
  const [presetId, setPresetId] = useState<string>(presets[0]?.id ?? 'coding');
  const [tierFilter, setTierFilter] = useState<TierFilter>('all');
  const [sortMode, setSortMode] = useState<SortMode>('value');
  const [onlyComplete, setOnlyComplete] = useState<boolean>(false);
  const [pricingWindow, setPricingWindow] = useState<PricingWindow>('standard');
  const [expanded, setExpanded] = useState<boolean>(false);

  const presetScrollerRef = useRef<HTMLDivElement>(null);
  const [canScrollPrev, setCanScrollPrev] = useState<boolean>(false);
  const [canScrollNext, setCanScrollNext] = useState<boolean>(false);

  const updatePresetScrollState = useCallback(() => {
    const el = presetScrollerRef.current;
    if (!el) return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    setCanScrollPrev(el.scrollLeft > 2);
    setCanScrollNext(maxScroll > 2 && el.scrollLeft < maxScroll - 2);
  }, []);

  useEffect(() => {
    updatePresetScrollState();
    window.addEventListener('resize', updatePresetScrollState);
    return () => window.removeEventListener('resize', updatePresetScrollState);
  }, [updatePresetScrollState, presets.length]);

  const scrollPresetsBy = useCallback((delta: number) => {
    const el = presetScrollerRef.current;
    if (!el) return;
    el.scrollBy({ left: delta, behavior: 'smooth' });
  }, []);

  useEffect(() => {
    setExpanded(false);
  }, [presetId, tierFilter, onlyComplete]);

  const preset = presets.find((p) => p.id === presetId) ?? presets[0];
  const totalActiveModels = activeModelCount ?? models.filter((m) => m.status === 'active').length;
  const totalActivePlans = activePlanCount ?? plans.filter((p) => p.status === 'active').length;

  const rows = useMemo(() => {
    return models
      .filter((m) => m.status === 'active')
      .filter((m) => tierFilter === 'all' || m.performanceTier === tierFilter)
      .filter((m) => allowedModalitiesForPreset(preset).includes(m.modality))
      .map((m) => {
        const breakdown = valueRateBreakdownForPreset(m, preset, undefined, { pricingWindow });
        return {
          model: m,
          cost: breakdown.costPerTask,
          costScore: breakdown.costScore,
          intelligence: breakdown.performanceScore,
          metric: breakdown.metric,
          usedGeneralFallback: breakdown.usedGeneralFallback,
          value: breakdown.valueScore,
          appliedOffPeak: breakdown.appliedOffPeak,
        };
      });
  }, [models, preset, tierFilter, pricingWindow]);

  const hasIntelligence = rows.some((r) => r.intelligence !== null);
  const hasValue = rows.some((r) => r.value !== null);
  const hasBenchmark = hasIntelligence && hasValue;

  const availableSortModes: SortMode[] = ['value', 'intelligence', 'cost'];
  const activeSort: SortMode = sortMode;

  const paretoMap = useMemo(
    () =>
      markParetoOptimal(
        rows.map((r) => r.model),
        preset,
        (m) => costPerTaskFromPreset(m, preset, { pricingWindow }),
        (m) => intelligenceForPreset(m, preset.id)
      ),
    [rows, preset, pricingWindow]
  );

  const isComplete = (r: (typeof rows)[number]): boolean =>
    r.cost !== null && r.intelligence !== null && r.value !== null;

  const completeCount = rows.filter(isComplete).length;
  const pricedCount = rows.filter((r) => r.cost !== null).length;
  const effectiveOnlyComplete = onlyComplete && completeCount > 0;

  const visibleRows = useMemo(() => {
    const filtered = effectiveOnlyComplete ? rows.filter(isComplete) : rows;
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
    return sorted.slice(0, 30);
  }, [rows, activeSort, effectiveOnlyComplete]);

  const rankedRows = useMemo(() => {
    const rankSort: SortMode = !hasBenchmark && activeSort === 'value' ? 'cost' : activeSort;
    let rank = 0;
    return visibleRows.map((row) => {
      const hasMetric = metricForSort(row, rankSort) !== null;
      return { row, rank: hasMetric ? ++rank : null };
    });
  }, [visibleRows, activeSort, hasBenchmark]);

  const topPick = rankedRows[0]?.row ?? null;
  const topPickIsPareto = topPick ? (hasBenchmark && (paretoMap.get(topPick.model.id) ?? false)) : false;
  const hasMoreRows = rankedRows.length > DEFAULT_VISIBLE_ROWS;
  const isExpanded = expanded && hasMoreRows;
  const displayedRows = isExpanded ? rankedRows : rankedRows.slice(0, DEFAULT_VISIBLE_ROWS);

  const isNativePreset = preset.modality !== 'text';
  const rateHeaderLabel =
    preset.modality === 'audio'
      ? '(분당 기준)'
      : preset.modality === 'image'
        ? '(장당 기준)'
        : preset.modality === 'video'
          ? '(초당 기준)'
          : '(입력 / 출력)';

  const tableLabels = {
    '--label-1': '"종합 점수"',
    '--label-2': '"성능"',
    '--label-3': '"작업당 비용"',
    '--label-4': isNativePreset ? '"단위 단가"' : '"1M 단가"',
    '--label-5': '"비교"',
  };

  const benchmarkNotice = !hasBenchmark
    ? pricedCount > 0
      ? '이 프리셋의 표준화된 성능 벤치마크가 아직 집계되지 않아 확인된 작업당 비용 기준으로 정렬해 표시합니다.'
      : '이 프리셋의 확인된 비용·성능 데이터가 아직 부족합니다. 수집된 항목부터 투명하게 표시합니다.'
    : '';

  const leaderboardSummary =
    visibleRows.length === 0
      ? `${preset.label} · ${TIER_LABELS[tierFilter]} 조건과 일치하는 검증 모델이 없습니다.`
      : `${preset.label} · ${TIER_LABELS[tierFilter]}${
          effectiveOnlyComplete ? ' · 점수 확정 모델만' : ''
        } · ${SORT_LABELS[activeSort]} 정렬: 전체 ${rows.length}개 중 ${visibleRows.length}개 표시 (종합 산정 ${completeCount}개).`;

  return (
    <section aria-labelledby="leaderboard-title" className="space-y-4">
      {/* Option D: Compact Halftone Executive Hero + #1 Sunflower Spotlight */}
      <div className="halftone-hero surface-frame bg-stone-low/70 p-4 sm:p-6">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
          <div className="lg:col-span-7 flex flex-col gap-3.5 min-w-0">
            <span className="tnum text-xs font-semibold uppercase tracking-wider text-primary">
              EXECUTIVE FOCUS · {preset.label}
            </span>
            <h1 id="leaderboard-title" className="display-h1 text-2xl sm:text-hero text-carbon">
              작업별 가성비 AI 모델, 한눈에 비교
            </h1>

            <div className="relative">
              <div
                ref={presetScrollerRef}
                role="group"
                aria-label="작업 프리셋 선택"
                onScroll={updatePresetScrollState}
                className="pill-scroller pill-scroller--wrap-sm focus-safe-scroller"
              >
                {presets.map((p) => {
                  const active = presetId === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setPresetId(p.id)}
                      className={`vr-preset-tab ${active ? 'vr-preset-tab--active' : ''}`}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>
              {canScrollPrev && (
                <>
                  <div
                    aria-hidden="true"
                    className="pill-scroller-fade pill-scroller-fade--left sm:hidden"
                  />
                  <button
                    type="button"
                    aria-label="이전 작업 프리셋 보기"
                    data-testid="preset-scroll-prev"
                    onClick={() => scrollPresetsBy(-180)}
                    className="pill-scroller-cue pill-scroller-cue--prev sm:hidden"
                  >
                    <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                  </button>
                </>
              )}
              {canScrollNext && (
                <>
                  <div
                    aria-hidden="true"
                    className="pill-scroller-fade pill-scroller-fade--right sm:hidden"
                  />
                  <button
                    type="button"
                    aria-label="다음 작업 프리셋 보기"
                    data-testid="preset-scroll-next"
                    onClick={() => scrollPresetsBy(180)}
                    className="pill-scroller-cue pill-scroller-cue--next sm:hidden"
                  >
                    <ChevronRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-0.5">
              <a
                href="/models"
                className="inline-flex items-center gap-1.5 rounded-btn bg-carbon px-4 py-2 text-xs font-semibold text-paper hover:bg-carbon-hover transition-colors"
              >
                <span>전체 {totalActiveModels}개 모델 보기</span>
                <span aria-hidden="true">→</span>
              </a>
              <a
                href="/plans"
                className="vr-touch-link underline-offset-4 hover:underline"
              >
                구독 플랜 {totalActivePlans}개 비교
              </a>
            </div>
          </div>

          <div className="lg:col-span-5">
            {topPick ? (
              <div className="rounded-card border-2 border-carbon bg-signal p-4 sm:p-5 text-carbon flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded-tag bg-carbon px-2.5 py-0.5 tnum text-xs font-semibold text-signal whitespace-nowrap">
                    {preset.label} 1위{topPickIsPareto ? ' · PARETO' : ''}
                  </span>
                  <span className="tnum text-xs font-medium text-carbon/80 truncate">
                    {topPick.model.provider}
                  </span>
                </div>
                <div className="text-lg sm:text-xl font-bold tracking-[-0.02em] text-carbon truncate">
                  {topPick.model.name}
                </div>
                <div className="grid grid-cols-3 gap-3 pt-2.5 border-t border-carbon/20">
                  <div className="flex flex-col gap-0.5 min-w-0">
                    <span className="text-xs font-medium text-carbon/80">종합 점수</span>
                    <span className="kpi-value text-carbon truncate">
                      {topPick.value !== null ? topPick.value.toFixed(1) : '—'}
                    </span>
                  </div>
                  <div className="flex flex-col gap-0.5 min-w-0">
                    <span className="text-xs font-medium text-carbon/80">작업당 비용</span>
                    <span className="tnum text-lg sm:text-xl font-bold text-carbon leading-tight pt-1 truncate">
                      {topPick.cost !== null ? fixedCost(topPick.cost) : '미공개'}
                    </span>
                  </div>
                  <div className="flex flex-col gap-0.5 min-w-0">
                    <span className="text-xs font-medium text-carbon/80">성능</span>
                    <span className="tnum text-lg sm:text-xl font-bold text-carbon leading-tight pt-1 truncate">
                      {topPick.intelligence !== null ? topPick.intelligence.toFixed(1) : '미집계'}
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="surface-frame p-5 text-sm text-ink-variant">
                선택한 조건과 일치하는 검증 모델이 없습니다.
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Single-Row Minimal Toolbar + Streamlined 6-Column Ledger */}
      <div className="surface-frame overflow-hidden">
        <div className="bg-stone-low border-b border-hairline px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="성능 티어 필터">
            <span className="ledger-label mr-1">티어</span>
            {(['all', 'frontier', 'balanced', 'economy'] as TierFilter[]).map((t) => {
              const active = tierFilter === t;
              return (
                <button
                  key={t}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setTierFilter(t)}
                  title={TIER_LABEL_KO[t]}
                  className={`vr-tier-chip ${active ? 'vr-tier-chip--active' : ''}`}
                >
                  {TIER_LABELS[t]}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <span className="hidden xl:inline tnum text-xs text-ink-variant">
              기준: {formatPresetScenario(preset)}
            </span>
            <button
              type="button"
              disabled={preset.modality !== 'text'}
              title={
                preset.modality !== 'text'
                  ? '비텍스트 프리셋에는 오프피크 토큰 단가가 적용되지 않습니다'
                  : '공식 Off-Peak UTC 할인 단가가 공개된 모델에 오프피크 요금을 적용합니다'
              }
              aria-pressed={preset.modality === 'text' && pricingWindow === 'off-peak'}
              onClick={() =>
                setPricingWindow((prev) => (prev === 'off-peak' ? 'standard' : 'off-peak'))
              }
              className={`vr-pill vr-pill--sm ${
                preset.modality === 'text' && pricingWindow === 'off-peak'
                  ? 'vr-pill--selected'
                  : 'vr-pill--outline'
              } ${preset.modality !== 'text' ? 'opacity-50 cursor-not-allowed' : ''}`}
            >
              Off-Peak {preset.modality === 'text' && pricingWindow === 'off-peak' ? 'ON' : 'OFF'}
            </button>
            <button
              type="button"
              disabled={completeCount === 0}
              title={
                completeCount === 0
                  ? '이 프리셋에는 아직 비용·성능이 모두 확보된 모델이 없습니다'
                  : '비용과 성능 점수가 모두 있는 모델만 보기'
              }
              aria-pressed={effectiveOnlyComplete}
              onClick={() => setOnlyComplete((v) => !v)}
              className={`vr-pill vr-pill--sm ${effectiveOnlyComplete ? 'vr-pill--selected' : 'vr-pill--outline'}`}
            >
              점수 확정 ({completeCount})
            </button>

            <div className="flex items-center gap-0.5" role="group" aria-label="정렬 방식">
              {availableSortModes.map((mode) => {
                const active = activeSort === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSortMode(mode)}
                    className={`vr-sort-seg ${active ? 'vr-sort-seg--active' : ''}`}
                  >
                    {SORT_LABELS[mode]}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <LiveStatus
          message={benchmarkNotice}
          className="border-b border-hairline bg-caution-bg px-4 py-2 text-xs leading-relaxed text-caution-ink"
        />

        <div className="relative">
          <div
            tabIndex={0}
            role="region"
            aria-labelledby="task-cost-caption"
            className={`ledger-table-region ledger-table-region--embedded ${
              isExpanded ? 'ledger-table-region--compact' : 'ledger-table-region--unbounded'
            }`}
          >
            <table
              className="ledger-table ledger-table-stacked ledger-table-stacked--span-pairs"
              style={tableLabels as React.CSSProperties}
            >
              <caption id="task-cost-caption" className="sr-only">
                작업 프리셋 기준 비용·성능 종합 가성비 점수 리더보드
              </caption>
              <colgroup>
                <col style={{ width: '35%' }} />
                <col style={{ width: '11%' }} />
                <col style={{ width: '10%' }} />
                <col style={{ width: '13%' }} />
                <col style={{ width: '21%' }} />
                <col style={{ width: '10%' }} />
              </colgroup>
              <thead>
                <tr className="border-b border-hairline text-left">
                  <th scope="col" className="px-4 py-2.5 ledger-label text-left min-w-[240px] max-w-[440px]">
                    순위 · 모델
                  </th>
                <th scope="col" className="px-3 py-2.5 ledger-label text-right whitespace-nowrap text-primary">
                  종합 점수
                </th>
                <th scope="col" className="px-3 py-2.5 ledger-label text-right whitespace-nowrap">
                  성능
                </th>
                <th scope="col" className="px-3 py-2.5 ledger-label text-right whitespace-nowrap">
                  작업당 비용
                </th>
                <th scope="col" className="px-3 py-2.5 ledger-label text-right whitespace-nowrap">
                  {isNativePreset ? '단위 단가' : '1M 단가'}{' '}
                  <span className="font-normal normal-case tracking-normal text-ink-variant">
                    {rateHeaderLabel}
                  </span>
                </th>
                <th scope="col" className="px-4 py-2.5 ledger-label text-right whitespace-nowrap w-[80px]">
                  비교
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline">
              {displayedRows.map(({ row, rank }) => {
                const m = row.model;
                const p = m.officialPricing;
                const isPareto = hasBenchmark && (paretoMap.get(m.id) ?? false);
                const hasOfficialRate = hasAnyOfficialRate(m);
                const nativeRateLabel = isNativePreset ? formatNativePricing(p) : null;
                const pendingReason =
                  row.value === null
                    ? row.cost === null && row.intelligence === null
                      ? '단가·성능 대기'
                      : row.cost === null
                        ? '단가 미공개'
                        : '벤치마크 대기'
                    : null;
                const scoreTooltip =
                  row.value !== null && row.intelligence !== null && row.costScore !== null
                    ? `종합 ${row.value.toFixed(1)} / 100 = 성능 ${row.intelligence.toFixed(1)} (65%) × 비용효율 ${row.costScore.toFixed(1)} (35%)`
                    : pendingReason ?? undefined;

                return (
                  <tr
                    key={m.id}
                    className={rank === 1 ? 'ledger-row-highlight vr-row' : 'vr-row'}
                  >
                    <th scope="row" className="px-3 py-2.5 text-left font-medium text-carbon vr-th-model max-w-[440px]">
                      <div className="flex items-center gap-2">
                        {rank === 1 ? (
                          <span className="inline-flex h-6 min-w-9 shrink-0 items-center justify-center rounded-tag bg-signal px-1.5 tnum text-xs font-bold text-carbon">
                            1위
                          </span>
                        ) : (
                          <span className="inline-flex h-6 min-w-9 shrink-0 items-center justify-center rounded-tag border border-hairline bg-stone-low px-1.5 tnum text-xs font-semibold text-ink-variant">
                            {rank === null ? (
                              <>
                                <span aria-hidden="true">—</span>
                                <span className="sr-only">
                                  {pendingReason ?? '평가 지표 미확인으로 순위 미산정'}
                                </span>
                              </>
                            ) : (
                              String(rank).padStart(2, '0')
                            )}
                          </span>
                        )}
                        <ModelLogo model={m} size="sm" boxed />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-semibold text-carbon truncate">
                              {m.name}
                            </span>
                            {!hasOfficialRate && (
                              <span className="vr-badge vr-badge--caution shrink-0 text-xs py-0 px-1.5">
                                단가 미공개
                              </span>
                            )}
                            {row.appliedOffPeak && (
                              <span
                                className="vr-badge vr-badge--accent shrink-0 text-xs py-0 px-1.5"
                                title={m.officialPricing.offPeakPricing?.windowUtc ?? 'Off-Peak UTC 할인 적용'}
                              >
                                Off-Peak
                              </span>
                            )}
                            {isPareto && (
                              <InfoTooltip
                                content="동일 이하 비용 대비 최고 성능(파레토 최적)"
                                ariaLabel={`${m.name} PARETO 최적 배지 설명`}
                                dataTestId="pareto-tooltip-trigger"
                                className="vr-badge vr-badge--accent-solid vr-badge--interactive shrink-0 text-xs px-1.5 hover:bg-accent-hover transition-colors"
                              >
                                PARETO
                              </InfoTooltip>
                            )}
                          </div>
                          <div className="tnum text-xs font-normal text-ink-variant flex items-center gap-1.5 mt-1.5 whitespace-nowrap">
                            <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                            <span className="truncate">{m.provider}</span>
                            <span aria-hidden="true">·</span>
                            <InfoTooltip
                              content={`${PROVENANCE_TIER_DESCRIPTIONS[m.pricingProvenance.tier]} · ${formatProvenanceSources(m.pricingProvenance)} (${formatUtcDate(m.pricingProvenance.verifiedAt)})`}
                              ariaLabel={`${PROVENANCE_TIER_SHORT_LABELS[m.pricingProvenance.tier]} — ${m.name} 단가 출처 설명`}
                              className={`${PROVENANCE_TIER_BADGE_CLASS[m.pricingProvenance.tier]} vr-badge-btn vr-badge--interactive shrink-0 text-xs px-1.5`}
                            >
                              {PROVENANCE_TIER_SHORT_LABELS[m.pricingProvenance.tier]}
                            </InfoTooltip>
                          </div>
                        </div>
                      </div>
                    </th>

                    <td data-col={1} className="px-3 py-3 text-right tnum vr-num whitespace-nowrap">
                      {row.value === null ? (
                        <span className="text-xs text-ink-variant">{pendingReason}</span>
                      ) : scoreTooltip ? (
                        <InfoTooltip
                          content={scoreTooltip}
                          ariaLabel={`${row.value.toFixed(1)} /100 — ${m.name} 종합 점수 상세 산출식`}
                          dataTestId="score-tooltip-trigger"
                          className="rounded-tag bg-transparent p-0 text-right cursor-pointer group"
                        >
                          <span
                            className={`text-base font-bold ${
                              rank === 1 ? 'text-primary' : 'text-carbon'
                            } group-hover:underline decoration-dotted underline-offset-2`}
                          >
                            {row.value.toFixed(1)}
                          </span>
                        </InfoTooltip>
                      ) : (
                        <span
                          className={`text-base font-bold ${
                            rank === 1 ? 'text-primary' : 'text-carbon'
                          }`}
                        >
                          {row.value.toFixed(1)}
                        </span>
                      )}
                    </td>

                    <td data-col={2} className="px-3 py-3 text-right tnum text-sm text-carbon vr-num whitespace-nowrap">
                      {row.intelligence === null ? (
                        <span className="text-xs text-ink-variant">미집계</span>
                      ) : (
                        <span className="font-medium">{row.intelligence.toFixed(1)}</span>
                      )}
                    </td>

                    <td
                      data-col={3}
                      className={`px-3 py-3 text-right tnum text-sm vr-num whitespace-nowrap ${
                        row.cost === null ? 'text-ink-variant' : 'font-semibold text-carbon'
                      }`}
                    >
                      {row.cost === null ? <span>미공개</span> : fixedCost(row.cost)}
                    </td>

                    <td data-col={4} className="px-3 py-3 text-right tnum text-xs text-ink-variant vr-num whitespace-nowrap">
                      {hasOfficialRate ? (
                        isNativePreset ? (
                          <div className="inline-flex flex-col items-end">
                            <span className="font-semibold text-carbon">{nativeRateLabel}</span>
                            {p.nativePricing?.tierQualifier && (
                              <span className="text-2xs text-ink-variant">{p.nativePricing.tierQualifier}</span>
                            )}
                          </div>
                        ) : (
                          `${rateOrDash(p.inputPer1M)} / ${rateOrDash(p.outputPer1M)}`
                        )
                      ) : (
                        <span className="text-caution-ink font-medium">미공개</span>
                      )}
                    </td>

                    <td data-col={5} className="px-4 py-3 text-right whitespace-nowrap">
                      <a
                        href={`/compare?type=models&ids=${encodeURIComponent(m.id)}`}
                        className="inline-flex items-center gap-1 rounded-btn border border-hairline bg-stone-low px-2.5 py-1 text-xs font-semibold text-carbon hover:bg-primary hover:border-primary hover:text-paper transition-colors"
                      >
                        <span>비교</span>
                        <span className="sr-only">{` ${m.name} 모델`}</span>
                        <span aria-hidden="true">+</span>
                      </a>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
          {isExpanded && <div aria-hidden="true" className="ledger-table-scroll-fade" />}
        </div>

        <div className="bg-stone-low/60 border-t border-hairline px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-ink-variant">
          <span className="tnum">
            {preset.label} · 종합 산정 {completeCount}개 / 전체 {rows.length}개 · Epoch AI 성능 × API 단가
          </span>
          {hasMoreRows && (
            <button
              type="button"
              aria-expanded={isExpanded}
              data-testid="leaderboard-expand-toggle"
              onClick={() => setExpanded((v) => !v)}
              className="rounded-btn border border-outline-strong bg-paper px-4 py-1.5 text-xs font-semibold text-carbon hover:border-carbon hover:bg-stone transition-colors cursor-pointer"
            >
              {isExpanded ? `상위 ${DEFAULT_VISIBLE_ROWS}개만 보기` : `전체 ${rankedRows.length}개 보기`}
            </button>
          )}
          <a
            href="/models"
            className="vr-touch-link"
          >
            전체 {totalActiveModels}개 모델 보기 →
          </a>
        </div>
      </div>

      {visibleRows.length === 0 && (
        <EmptyState
          icon={<Search className="h-6 w-6" />}
          title="조건과 일치하는 검증 모델이 없습니다."
          description="성능 티어나 점수 확정 필터를 초기화해 전체 검증 모델을 확인하세요."
          action={
            tierFilter !== 'all' || onlyComplete
              ? {
                  label: '필터 초기화',
                  onClick: () => {
                    setTierFilter('all');
                    setOnlyComplete(false);
                  },
                }
              : undefined
          }
        />
      )}

      <LiveStatus
        message={leaderboardSummary}
        visuallyHidden
        announceOnMount={false}
      />
    </section>
  );
}
