import React, { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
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
import { Info } from 'lucide-react';
import { InfoTooltip } from './InfoTooltip';
import { ModelLogo } from './ModelLogo';
import { PlanChip } from './PlanChip';
import { EmptyState } from './EmptyState';
import { LiveStatus } from './LiveStatus';

interface TaskCostLeaderboardProps {
  models: LeaderboardModel[];
  plans: ActivePlanRef[];
  presets: ProjectedTaskPreset[];
}

type TierFilter = 'all' | 'frontier' | 'balanced' | 'economy';
type SortMode = 'value' | 'intelligence' | 'cost';

const SORT_LABELS: Record<SortMode, string> = {
  value: '가성비 종합',
  intelligence: '성능순',
  cost: '비용순',
};

const METRIC_LABELS: Record<'coding' | 'reasoning' | 'general', string> = {
  coding: '코딩',
  reasoning: '추론',
  general: '종합',
};

const TIER_LABELS: Record<TierFilter, string> = {
  all: '전체 티어',
  frontier: '프론티어',
  balanced: '균형',
  economy: '경량',
};

const TIER_BADGE_CLASS: Record<string, string> = {
  frontier: 'vr-badge bg-stone-high text-carbon font-semibold',
  balanced: 'vr-badge vr-badge--signal',
  economy: 'vr-badge vr-badge--accent',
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

export function TaskCostLeaderboard({ models, plans, presets }: TaskCostLeaderboardProps) {
  const [presetId, setPresetId] = useState<string>(presets[0]?.id ?? 'coding');
  const [tierFilter, setTierFilter] = useState<TierFilter>('all');
  const [sortMode, setSortMode] = useState<SortMode>('value');
  const [onlyComplete, setOnlyComplete] = useState<boolean>(false);

  const preset = presets.find((p) => p.id === presetId) ?? presets[0];

  const rows = useMemo(() => {
    const planByModel = new Map<string, ActivePlanRef[]>();
    for (const plan of plans.filter((p) => p.status === 'active')) {
      for (const mid of plan.includedModelIds) {
        const list = planByModel.get(mid) ?? [];
        if (!list.some((x) => x.id === plan.id)) list.push(plan);
        planByModel.set(mid, list);
      }
    }
    return models
      .filter((m) => m.status === 'active')
      .filter((m) => tierFilter === 'all' || m.performanceTier === tierFilter)
      .filter((m) => allowedModalitiesForPreset(preset).includes(m.modality))
      .map((m) => {
        const breakdown = valueRateBreakdownForPreset(m, preset);
        return {
          model: m,
          cost: breakdown.costPerTask,
          costScore: breakdown.costScore,
          intelligence: breakdown.performanceScore,
          metric: breakdown.metric,
          usedGeneralFallback: breakdown.usedGeneralFallback,
          value: breakdown.valueScore,
          plans: planByModel.get(m.id) ?? [],
        };
      });
  }, [models, plans, preset, tierFilter]);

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
        (m) => costPerTaskFromPreset(m, preset),
        (m) => intelligenceForPreset(m, preset.id)
      ),
    [rows, preset]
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
      // Tie-breakers when primary metric is null or equal: prefer priced & scored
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

  const isNativePreset = preset.modality !== 'text';
  const rateHeaderLabel =
    preset.modality === 'audio'
      ? '(분당 기준)'
      : preset.modality === 'image'
        ? '(장당 기준)'
        : preset.modality === 'video'
          ? '(초당 기준)'
          : '(입력 / 캐시 / 출력)';

  const tableLabels = {
    '--label-1': '"종합 점수"',
    '--label-2': '"성능 점수"',
    '--label-3': '"1회 비용"',
    '--label-4': isNativePreset ? '"단위 단가"' : '"1M 단가"',
    '--label-5': '"상대 비용"',
    '--label-6': '"플랜"',
    '--label-7': '"비교"',
  };

  const valueCol = 1;
  const intelligenceCol = 2;
  const costCol = 3;
  const rateCol = 4;
  const relativeCol = 5;
  const plansCol = 6;
  const compareCol = 7;

  const baseCost = useMemo(() => {
    let min: number | null = null;
    for (const { row } of rankedRows) {
      if (row.cost !== null && (min === null || row.cost < min)) min = row.cost;
    }
    return min;
  }, [rankedRows]);

  const plansPopulated = visibleRows.filter((r) => r.plans.length > 0).length;
  const showPlansColumn = plansPopulated > 0;

  const benchmarkNotice = !hasBenchmark
    ? pricedCount > 0
      ? '이 프리셋의 표준화된 성능 벤치마크가 아직 집계되지 않아 확인된 작업당 비용 기준으로 정렬해 표시합니다. (전체 지표 컬럼 유지)'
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
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h2 id="leaderboard-title" className="text-2xl font-semibold tracking-[-0.02em] text-carbon">
            작업별 모델 가성비 종합 리더보드
          </h2>
          <p className="text-sm text-ink-variant">
            작업당 실제 API 비용과 Epoch AI 성능 벤치마크를 종합한 100점 만점 가성비 점수로 비교합니다.
          </p>
        </div>
        <span className="tnum text-xs text-ink-variant">
          기준 시나리오: {formatPresetScenario(preset)}
        </span>
      </div>

      {/* Unified Toolbar + Embedded Table Card */}
      <div className="surface-frame overflow-hidden">
        <div className="bg-stone-low border-b border-hairline p-4 flex flex-col gap-3">
          {/* Row 1: 5 Task Preset Tabs */}
          <div
            role="group"
            aria-label="작업 프리셋 선택"
            className="pill-scroller focus-safe-scroller"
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

          {/* Row 2: Tier Chips (left) + Complete Filter & Sort (right) */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-hairline">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="성능 티어 필터">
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

            <div className="flex flex-wrap items-center gap-3">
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
                점수 확정 모델만 ({completeCount}개)
              </button>

              <div className="flex items-center gap-1" role="group" aria-label="정렬 방식">
                <span className="tnum text-xs text-ink-variant mr-1">정렬</span>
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
        </div>

        <LiveStatus
          message={benchmarkNotice}
          className="border-b border-hairline bg-caution-bg px-4 py-2.5 text-xs leading-relaxed text-caution-ink"
        />

        <div tabIndex={0} role="region" aria-labelledby="task-cost-caption" className="ledger-table-region ledger-table-region--embedded">
          <table className="ledger-table ledger-table-stacked" style={tableLabels as React.CSSProperties}>
            <caption id="task-cost-caption" className="sr-only">
              작업 프리셋 기준 비용·성능 종합 가성비 점수 리더보드
            </caption>
            <thead>
              <tr className="border-b border-hairline text-left">
                <th scope="col" className="px-3 py-3 ledger-label text-left min-w-[200px]">순위 · 모델 · 제공사</th>
                <th scope="col" className="px-3 py-3 ledger-label text-right whitespace-nowrap min-w-[104px]">
                  <div>종합 점수</div>
                  <div className="font-normal normal-case tracking-normal text-xs text-ink-variant">
                    (0–100 · 가성비)
                  </div>
                </th>
                <th scope="col" className="px-3 py-3 ledger-label text-right whitespace-nowrap">
                  <div>성능 점수</div>
                  <div className="font-normal normal-case tracking-normal text-xs text-ink-variant">
                    (Epoch AI)
                  </div>
                </th>
                <th scope="col" className="px-3 py-3 ledger-label text-right whitespace-nowrap">작업당 비용</th>
                <th scope="col" className="px-3 py-3 ledger-label text-right whitespace-nowrap">
                  <div>{isNativePreset ? '공식 단위 단가' : '1M 토큰 단가'}</div>
                  <div className="font-normal normal-case tracking-normal text-xs text-ink-variant">
                    {rateHeaderLabel}
                  </div>
                </th>
                <th scope="col" className="px-3 py-3 ledger-label text-right whitespace-nowrap min-w-[108px]">상대 비용</th>
                {showPlansColumn && <th scope="col" className="px-3 py-3 ledger-label whitespace-nowrap">포함 플랜</th>}
                <th scope="col" className="px-3 py-3 ledger-label text-right whitespace-nowrap w-[72px]">비교</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline">
              {rankedRows.map(({ row, rank }) => {
                const m = row.model;
                const p = m.officialPricing;
                const isPareto = hasBenchmark && (paretoMap.get(m.id) ?? false);
                const hasOfficialRate = hasAnyOfficialRate(m);
                const nativeRateLabel = isNativePreset ? formatNativePricing(p) : null;
                const relative =
                  baseCost !== null && row.cost !== null && baseCost > 0 ? row.cost / baseCost : null;
                const barColorClass =
                  relative !== null && relative <= 1.5
                    ? 'bg-accent'
                    : relative !== null && relative <= 8
                      ? 'bg-signal-bar'
                      : 'bg-primary';
                const scoreBarClass =
                  row.value !== null && row.value >= 75
                    ? 'bg-accent'
                    : row.value !== null && row.value >= 65
                      ? 'bg-signal-bar'
                      : 'bg-outline-strong';
                const tierBadge = TIER_BADGE_CLASS[m.performanceTier] ?? 'vr-badge vr-badge--soft';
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
                    <th scope="row" className="px-3 py-3.5 text-left font-medium text-carbon vr-th-model sm:max-w-[320px]">
                      <div className="flex items-center gap-2.5">
                        <span
                          className={`tnum text-xs font-semibold w-5 shrink-0 text-center ${
                            rank === null
                              ? 'text-ink-variant'
                              : rank === 1
                                ? 'text-primary'
                                : 'text-carbon'
                          }`}
                        >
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
                        <ModelLogo model={m} size="sm" boxed />
                        <div className="min-w-0 sm:max-w-[228px]">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-carbon truncate max-w-full">{m.name}</span>
                            {hasOfficialRate ? (
                              <span className={`${tierBadge} uppercase text-xs py-0 px-1.5`}>
                                {m.performanceTier}
                              </span>
                            ) : (
                              <span className="vr-badge vr-badge--caution text-xs py-0 px-1.5">
                                단가 미공개
                              </span>
                            )}
                            {isPareto && (
                              <InfoTooltip
                                content="동일 이하 비용 대비 최고 성능(파레토 최적)"
                                ariaLabel={`${m.name} PARETO 최적 배지 설명`}
                                dataTestId="pareto-tooltip-trigger"
                                className="vr-badge vr-badge--accent-solid text-xs py-0 px-1.5 cursor-pointer hover:bg-accent-hover transition-colors"
                              >
                                PARETO
                              </InfoTooltip>
                            )}
                          </div>
                          <div className="tnum text-xs font-normal text-ink-variant flex flex-wrap items-center gap-1.5 mt-0.5">
                            <span className="truncate">{m.provider} · {m.id}</span>
                            <InfoTooltip
                              content={`${PROVENANCE_TIER_DESCRIPTIONS[m.pricingProvenance.tier]} · ${formatProvenanceSources(m.pricingProvenance)} (${formatUtcDate(m.pricingProvenance.verifiedAt)})`}
                              ariaLabel={`${PROVENANCE_TIER_SHORT_LABELS[m.pricingProvenance.tier]} — ${m.name} 단가 출처 설명`}
                              className={`${PROVENANCE_TIER_BADGE_CLASS[m.pricingProvenance.tier]} text-xs py-0 px-1.5 cursor-pointer`}
                            >
                              {PROVENANCE_TIER_SHORT_LABELS[m.pricingProvenance.tier]}
                            </InfoTooltip>
                          </div>
                        </div>
                      </div>
                    </th>

                    <td data-col={valueCol} className="px-3 py-3.5 text-right tnum vr-num whitespace-nowrap">
                      {row.value === null ? (
                        <span className="vr-badge vr-badge--soft text-xs font-normal text-ink-variant">
                          {pendingReason}
                        </span>
                      ) : scoreTooltip ? (
                        <InfoTooltip
                          content={scoreTooltip}
                          ariaLabel={`${row.value.toFixed(1)} /100 — ${m.name} 종합 점수 상세 산출식`}
                          dataTestId="score-tooltip-trigger"
                          className="inline-flex flex-col items-end gap-1 rounded-tag bg-transparent p-0 text-right cursor-pointer group"
                        >
                          <div className="flex items-baseline gap-1">
                            <span className={`text-sm font-semibold ${rank === 1 ? 'text-accent' : 'text-carbon'} group-hover:underline decoration-dotted underline-offset-2`}>
                              {row.value.toFixed(1)}
                            </span>
                            <span className="text-xs text-ink-variant">/100</span>
                            <Info className="h-3 w-3 self-center text-ink-variant/75 group-hover:text-carbon" aria-hidden="true" />
                          </div>
                          <div className="relative h-1.5 w-20 overflow-hidden rounded-full bg-stone-low" aria-hidden="true">
                            <div
                              className={`absolute inset-y-0 left-0 rounded-full ${scoreBarClass}`}
                              style={{ width: `${Math.max(4, Math.min(100, Math.round(row.value)))}%` }}
                            />
                          </div>
                        </InfoTooltip>
                      ) : (
                        <div className="inline-flex flex-col items-end gap-1">
                          <div className="flex items-baseline gap-1">
                            <span className={`text-sm font-semibold ${rank === 1 ? 'text-accent' : 'text-carbon'}`}>
                              {row.value.toFixed(1)}
                            </span>
                            <span className="text-xs text-ink-variant">/100</span>
                          </div>
                          <div className="relative h-1.5 w-20 overflow-hidden rounded-full bg-stone-low" aria-hidden="true">
                            <div
                              className={`absolute inset-y-0 left-0 rounded-full ${scoreBarClass}`}
                              style={{ width: `${Math.max(4, Math.min(100, Math.round(row.value)))}%` }}
                            />
                          </div>
                        </div>
                      )}
                    </td>

                    <td data-col={intelligenceCol} className="px-3 py-3.5 text-right tnum text-xs text-carbon vr-num whitespace-nowrap">
                      {row.intelligence === null ? (
                        <span className="text-ink-variant">미집계</span>
                      ) : (
                        <div className="inline-flex flex-col items-end">
                          <span className="font-semibold text-carbon">{row.intelligence.toFixed(1)}</span>
                          <span className="text-xs text-ink-variant">
                            {row.usedGeneralFallback
                              ? '종합 대체'
                              : row.metric
                                ? METRIC_LABELS[row.metric]
                                : '종합'}
                          </span>
                        </div>
                      )}
                    </td>

                    <td
                      data-col={costCol}
                      className={`px-3 py-3.5 text-right tnum vr-num whitespace-nowrap ${
                        row.cost === null
                          ? 'text-ink-variant text-sm'
                          : 'text-carbon font-semibold text-sm'
                      }`}
                    >
                      {row.cost === null ? <span>미공개</span> : fixedCost(row.cost)}
                    </td>

                    <td data-col={rateCol} className="px-3 py-3.5 text-right tnum text-xs text-carbon vr-num whitespace-nowrap">
                      {hasOfficialRate ? (
                        isNativePreset ? (
                          <div className="inline-flex flex-col items-end">
                            <span className="font-semibold text-carbon">{nativeRateLabel}</span>
                            {p.nativePricing?.tierQualifier && (
                              <span className="text-2xs text-ink-variant">{p.nativePricing.tierQualifier}</span>
                            )}
                          </div>
                        ) : (
                          `${rateOrDash(p.inputPer1M)} / ${rateOrDash(p.cachedInputPer1M)} / ${rateOrDash(p.outputPer1M)}`
                        )
                      ) : (
                        <span className="text-caution-ink font-medium">
                          미공개
                        </span>
                      )}
                    </td>

                    <td data-col={relativeCol} className="px-3 py-3.5 text-right tnum text-xs text-ink-variant vr-num whitespace-nowrap">
                      {relative === null ? (
                        <div className="inline-flex items-center gap-1.5 w-full justify-end">
                          <div className="h-2 w-12 rounded-full bg-stone-low" aria-hidden="true" />
                          <span className="w-10 text-right">—</span>
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-1.5 w-full justify-end">
                          <div className="relative h-2 w-12 overflow-hidden rounded-full bg-stone-low" aria-hidden="true">
                            <div
                              className={`absolute inset-y-0 left-0 rounded-full ${barColorClass}`}
                              style={{ width: `${Math.max(6, Math.min(100, Math.round(relative * 16)))}%` }}
                            />
                          </div>
                          <span className={`w-10 text-right ${relative === 1 ? 'font-semibold text-carbon' : ''}`}>
                            {relative.toFixed(1)}x
                          </span>
                        </div>
                      )}
                    </td>

                    {showPlansColumn && (
                      <td data-col={plansCol} className="px-3 py-3.5 text-xs">
                        <div className="flex flex-wrap items-center gap-1.5 sm:gap-1 justify-end sm:justify-start">
                          {row.plans.slice(0, 2).map((plan) => (
                            <PlanChip key={plan.id} planId={plan.id} label={plan.name} />
                          ))}
                          {row.plans.length > 2 && (
                            <span className="tnum text-xs text-ink-variant">+{row.plans.length - 2}</span>
                          )}
                          {row.plans.length === 0 && (
                            <span className="tnum text-xs text-ink-variant">—</span>
                          )}
                        </div>
                      </td>
                    )}

                    <td data-col={compareCol} className="px-3 py-3.5 text-right whitespace-nowrap">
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

      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-ink-variant">
        <span>
          ValueRate 종합 점수(0–100) = 성능(65%) × 비용효율(35%) 기하평균 · 성능 출처: Epoch AI Benchmarking Hub
        </span>
        <span className="tnum">
          전체 {rows.length}개 중 종합 산정 {completeCount}개 · 미집계/미공개 항목은 추측 없이 표기
        </span>
      </div>

      <LiveStatus
        message={leaderboardSummary}
        visuallyHidden
        announceOnMount={false}
      />
    </section>
  );
}
