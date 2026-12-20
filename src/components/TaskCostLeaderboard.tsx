import React, { useMemo, useState } from 'react';
import type { Model, Plan, TaskPreset } from '../../shared/schema';
import {
  allowedModalitiesForPreset,
  computeValueRateScore,
  costPerTaskFromPreset,
  intelligenceDetailForPreset,
  intelligenceForPreset,
  markParetoOptimal,
} from '../../shared/pricing';
import { formatUsdRate } from '../lib/format';
import { ModelLogo } from './ModelLogo';

interface TaskCostLeaderboardProps {
  models: Model[];
  plans: Plan[];
  presets: TaskPreset[];
}

type TierFilter = 'all' | 'frontier' | 'balanced' | 'economy';
type SortMode = 'value' | 'intelligence' | 'cost';

const SORT_LABELS: Record<SortMode, string> = {
  value: '벤치마크 가성비',
  intelligence: '지능순',
  cost: '비용 기준',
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
  const [sortMode, setSortMode] = useState<SortMode>('cost');
  const [showUndisclosed, setShowUndisclosed] = useState<boolean>(false);

  const preset = presets.find((p) => p.id === presetId) ?? presets[0];

  const rows = useMemo(() => {
    const planByModel = new Map<string, Plan[]>();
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
        const cost = costPerTaskFromPreset(m, preset);
        const detail = intelligenceDetailForPreset(m, preset.id);
        const intelligence = detail?.score ?? null;
        const value = computeValueRateScore(intelligence, cost);
        return {
          model: m,
          cost,
          intelligence,
          usedGeneralFallback: detail?.usedGeneralFallback ?? false,
          value,
          plans: planByModel.get(m.id) ?? [],
        };
      });
  }, [models, plans, preset, tierFilter, presetId]);

  const hasIntelligence = rows.some((r) => r.intelligence !== null);
  const hasValue = rows.some((r) => r.value !== null);
  const hasBenchmark = hasIntelligence && hasValue;

  const availableSortModes: SortMode[] = useMemo(() => {
    const modes: SortMode[] = [];
    if (hasValue) modes.push('value');
    if (hasIntelligence) modes.push('intelligence');
    modes.push('cost');
    return modes;
  }, [hasValue, hasIntelligence]);
  const activeSort: SortMode = availableSortModes.includes(sortMode) ? sortMode : 'cost';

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
    hasBenchmark
      ? r.cost !== null && r.intelligence !== null && r.value !== null
      : r.cost !== null;

  const completeCount = rows.filter(isComplete).length;
  const forcedShowUndisclosed = completeCount === 0;
  const effectiveShowUndisclosed = showUndisclosed || forcedShowUndisclosed;
  const scoredCount = rows.filter((r) => metricForSort(r, activeSort) !== null).length;

  const visibleRows = useMemo(() => {
    let filtered = rows;
    if (!effectiveShowUndisclosed) {
      filtered = filtered.filter((r) =>
        hasBenchmark
          ? r.cost !== null && r.intelligence !== null && r.value !== null
          : r.cost !== null
      );
    }
    const sorted = [...filtered].sort((a, b) => {
      const ma = metricForSort(a, activeSort);
      const mb = metricForSort(b, activeSort);
      if (ma !== null && mb !== null && ma !== mb) {
        return activeSort === 'cost' ? ma - mb : mb - ma;
      }
      if ((ma === null) !== (mb === null)) return ma === null ? 1 : -1;
      if (a.cost !== null && b.cost !== null && a.cost !== b.cost) return a.cost - b.cost;
      if (
        a.intelligence !== null &&
        b.intelligence !== null &&
        a.intelligence !== b.intelligence
      ) {
        return b.intelligence - a.intelligence;
      }
      return a.model.name.localeCompare(b.model.name);
    });
    return sorted.slice(0, 25);
  }, [rows, activeSort, effectiveShowUndisclosed, hasBenchmark]);

  const rankedRows = useMemo(() => {
    let rank = 0;
    return visibleRows.map((row) => {
      const hasMetric = metricForSort(row, activeSort) !== null;
      return { row, rank: hasMetric ? ++rank : null };
    });
  }, [visibleRows, activeSort]);

  const undisclosedCount = rows.filter((r) => !isComplete(r)).length;
  const toggleLabel = hasBenchmark
    ? `미공개 모델 포함 (${undisclosedCount}개)`
    : `비용 미공개 모델 포함 (${undisclosedCount}개)`;

  const tableLabels = hasBenchmark
    ? {
        '--label-1': '"가성비 지수"',
        '--label-2': '"지능"',
        '--label-3': '"1회 비용"',
        '--label-4': '"1M 단가"',
        '--label-5': '"상대 비용"',
        '--label-6': '"플랜"',
        '--label-7': '"비교"',
      }
    : {
        '--label-1': '"1회 비용"',
        '--label-2': '"1M 단가"',
        '--label-3': '"상대 비용"',
        '--label-4': '"플랜"',
        '--label-5': '"비교"',
      };

  const valueCol = hasBenchmark ? 1 : null;
  const intelligenceCol = hasBenchmark ? 2 : null;
  const costCol = hasBenchmark ? 3 : 1;
  const rateCol = hasBenchmark ? 4 : 2;
  const relativeCol = hasBenchmark ? 5 : 3;
  const plansCol = hasBenchmark ? 6 : 4;
  const compareCol = hasBenchmark ? 7 : 5;

  const baseCost = useMemo(() => {
    for (const { row } of rankedRows) {
      if (row.cost !== null) return row.cost;
    }
    return null;
  }, [rankedRows]);

  const plansPopulated = visibleRows.filter((r) => r.plans.length > 0).length;
  const showPlansColumn = visibleRows.length > 0 && plansPopulated / visibleRows.length >= 0.5;

  return (
    <section aria-labelledby="leaderboard-title" className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h2 id="leaderboard-title" className="text-2xl font-semibold tracking-[-0.02em] text-carbon">
            작업별 모델 비용 리더보드
          </h2>
          <p className="text-sm text-ink-variant">
            동일한 프롬프트·출력 토큰 시나리오 기준 1회 실행당 예상 API 비용을 비교합니다.
          </p>
        </div>
        <span
          className="tnum text-xs text-ink-variant"
          title={`프리셋 ${preset.label} — 입력 ${preset.inputTokens.toLocaleString()}tok · 캐시 입력 ${preset.cachedInputTokens.toLocaleString()}tok · 출력 ${preset.outputTokens.toLocaleString()}tok`}
        >
          기준 시나리오: 입력 {preset.inputTokens.toLocaleString()} / 캐시 {preset.cachedInputTokens.toLocaleString()} / 출력 {preset.outputTokens.toLocaleString()} tok
        </span>
      </div>

      {/* Unified Toolbar + Embedded Table Card */}
      <div className="surface-frame overflow-hidden">
        <div className="bg-stone-low border-b border-hairline p-4 space-y-3">
          {/* Row 1: 5 Task Preset Tabs */}
          <div
            role="group"
            aria-label="작업 프리셋 선택"
            className="flex flex-wrap sm:flex-nowrap items-center gap-2 sm:overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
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

          {/* Row 2: Tier Chips (left) + Undisclosed Toggle & Sort (right) */}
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
                disabled={forcedShowUndisclosed}
                title={forcedShowUndisclosed ? '유효한 성능·비용 데이터가 없어 미공개 모델을 자동 표시합니다' : undefined}
                aria-pressed={effectiveShowUndisclosed}
                onClick={() => setShowUndisclosed((v) => !v)}
                className={`vr-pill vr-pill--sm ${effectiveShowUndisclosed ? 'vr-pill--selected' : 'vr-pill--outline'}`}
              >
                {toggleLabel}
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
                {!hasBenchmark && (
                  <span
                    className="tnum text-xs text-ink-variant ml-1"
                    title="벤치마크 점수 미확보로 비용 기준만 사용합니다"
                  >
                    ⓘ
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>

        {!hasBenchmark && !scoredCount && (
          <div role="status" className="border-b border-hairline bg-caution-bg px-4 py-3 text-xs leading-relaxed text-caution-ink">
            확인된 작업당 비용 데이터가 없어 비용 순위를 산정할 수 없습니다.
          </div>
        )}

        <div tabIndex={0} role="region" aria-labelledby="task-cost-caption" className="ledger-table-region ledger-table-region--embedded">
          <table className="ledger-table ledger-table-stacked vr-table" style={tableLabels as React.CSSProperties}>
            <caption id="task-cost-caption" className="sr-only">
              작업 프리셋 기준 {hasBenchmark ? '가성비 지수' : '작업당 비용'} 리더보드
            </caption>
            <thead>
              <tr className="border-b border-hairline text-left">
                <th className="px-4 py-3 ledger-label text-left min-w-[230px]">순위 · 모델 · 제공사</th>
                {hasBenchmark && <th className="px-4 py-3 ledger-label text-right">가성비 지수</th>}
                {hasBenchmark && <th className="px-4 py-3 ledger-label text-right">지능 점수</th>}
                <th className="px-4 py-3 ledger-label text-right whitespace-nowrap">작업당 비용</th>
                <th className="px-4 py-3 ledger-label text-right whitespace-nowrap">
                  <div>1M 토큰 단가</div>
                  <div className="font-normal normal-case tracking-normal text-[10px] text-ink-variant">
                    (입력 / 캐시 / 출력)
                  </div>
                </th>
                <th className="px-4 py-3 ledger-label text-right min-w-[140px]">상대 비용</th>
                {showPlansColumn && <th className="px-4 py-3 ledger-label">포함 플랜</th>}
                <th className="px-4 py-3 ledger-label text-right w-24">비교</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline">
              {rankedRows.map(({ row, rank }) => {
                const m = row.model;
                const p = m.officialPricing;
                const isPareto = hasBenchmark && (paretoMap.get(m.id) ?? false);
                const hasOfficialRate =
                  p.inputPer1M !== null || p.cachedInputPer1M !== null || p.outputPer1M !== null;
                const relative =
                  baseCost !== null && row.cost !== null && baseCost > 0 ? row.cost / baseCost : null;
                const barColorClass =
                  relative !== null && relative <= 1.5
                    ? 'bg-accent'
                    : relative !== null && relative <= 8
                      ? 'bg-signal'
                      : 'bg-primary';
                const tierBadge = TIER_BADGE_CLASS[m.performanceTier] ?? 'vr-badge vr-badge--soft';

                return (
                  <tr
                    key={m.id}
                    className={rank === 1 ? 'ledger-row-highlight vr-row' : 'vr-row'}
                  >
                    <th className="px-4 py-3.5 text-left font-medium text-carbon vr-th-model">
                      <div className="flex items-center gap-3">
                        <span
                          title={rank === null ? '평가 지표 미확인으로 순위 미산정' : undefined}
                          className={`tnum text-xs font-semibold w-5 shrink-0 text-center ${
                            rank === null
                              ? 'text-ink-variant'
                              : rank === 1
                                ? 'text-primary'
                                : 'text-carbon'
                          }`}
                        >
                          {rank === null ? '—' : String(rank).padStart(2, '0')}
                        </span>
                        <ModelLogo model={m} size="sm" boxed />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-carbon truncate">{m.name}</span>
                            {hasOfficialRate ? (
                              <span className={`${tierBadge} uppercase text-[10px] py-0 px-1.5`}>
                                {m.performanceTier}
                              </span>
                            ) : (
                              <span className="vr-badge vr-badge--caution text-[10px] py-0 px-1.5">
                                미공개
                              </span>
                            )}
                          </div>
                          <div className="tnum text-xs font-normal text-ink-variant truncate">
                            {m.provider} · {m.id}
                          </div>
                        </div>
                      </div>
                    </th>

                    {hasBenchmark && valueCol !== null && (
                      <td data-col={valueCol} className="px-4 py-3.5 text-right tnum text-sm font-semibold text-carbon vr-num">
                        {row.value === null ? (
                          <span title="지능 또는 단가 미확인" className="text-ink-variant">—</span>
                        ) : (
                          <>
                            {row.value.toFixed(2)}
                            {isPareto && (
                              <span className="ml-1 vr-badge vr-badge--accent-solid text-[10px]" title="파레토 최적">
                                PARETO
                              </span>
                            )}
                          </>
                        )}
                      </td>
                    )}

                    {hasBenchmark && intelligenceCol !== null && (
                      <td data-col={intelligenceCol} className="px-4 py-3.5 text-right tnum text-xs text-carbon vr-num">
                        {row.intelligence === null ? (
                          <span title="벤치마크 점수 미확인" className="text-ink-variant">—</span>
                        ) : (
                          <>
                            {row.intelligence.toFixed(1)}
                            {row.usedGeneralFallback && (
                              <span
                                className="ml-1 text-xs text-ink-variant"
                                title="전용 벤치마크 미확보로 종합 점수로 대체"
                              >
                                종합 대체
                              </span>
                            )}
                          </>
                        )}
                      </td>
                    )}

                    <td
                      data-col={costCol}
                      className={`px-4 py-3.5 text-right tnum vr-num whitespace-nowrap ${
                        row.cost === null
                          ? 'text-ink-variant text-sm'
                          : rank === 1
                            ? 'text-accent font-semibold text-sm'
                            : 'text-carbon font-semibold text-sm'
                      }`}
                    >
                      {row.cost === null ? <span title="공식 단가 미확인">—</span> : fixedCost(row.cost)}
                    </td>

                    <td data-col={rateCol} className="px-4 py-3.5 text-right tnum text-xs text-carbon vr-num whitespace-nowrap">
                      {hasOfficialRate ? (
                        `${rateOrDash(p.inputPer1M)} / ${rateOrDash(p.cachedInputPer1M)} / ${rateOrDash(p.outputPer1M)}`
                      ) : (
                        <span className="text-caution-ink font-medium" title="공식 단가 미확인">
                          미공개
                        </span>
                      )}
                    </td>

                    <td data-col={relativeCol} className="px-4 py-3.5 text-right tnum text-xs text-ink-variant vr-num">
                      {relative === null ? (
                        <div className="inline-flex items-center gap-2 w-full justify-end">
                          <div className="h-2 w-20 rounded-full bg-stone-low" aria-hidden="true" />
                          <span className="w-10 text-right">—</span>
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-2 w-full justify-end">
                          <div className="relative h-2 w-20 overflow-hidden rounded-full bg-stone-low">
                            <div
                              className={`absolute inset-y-0 left-0 rounded-full ${barColorClass}`}
                              style={{ width: `${Math.max(6, Math.min(100, Math.round(relative * 16)))}%` }}
                            />
                          </div>
                          <span className={`w-10 text-right ${rank === 1 ? 'font-semibold text-carbon' : ''}`}>
                            {relative.toFixed(1)}x
                          </span>
                        </div>
                      )}
                    </td>

                    {showPlansColumn && (
                      <td data-col={plansCol} className="px-4 py-3.5 text-xs">
                        <div className="flex flex-wrap gap-1">
                          {row.plans.slice(0, 2).map((plan) => (
                            <a
                              key={plan.id}
                              href={`/plans?open=${encodeURIComponent(plan.id)}`}
                              className="rounded-[4px] border border-hairline bg-paper px-1.5 py-0.5 tnum text-xs text-carbon hover:border-primary"
                            >
                              {plan.name}
                            </a>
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

                    <td data-col={compareCol} className="px-4 py-3.5 text-right whitespace-nowrap">
                      <a
                        href={`/compare?type=models&ids=${encodeURIComponent(m.id)}`}
                        aria-label={`${m.name} 모델 비교에서 보기`}
                        className="inline-flex items-center gap-1 rounded-[6px] border border-hairline bg-stone-low px-2.5 py-1 text-xs font-semibold text-carbon hover:bg-primary hover:border-primary hover:text-paper transition-colors"
                      >
                        <span>비교</span>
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
        <div className="surface-frame p-10 text-center">
          <p className="text-sm text-ink-variant">조건과 일치하는 검증 모델이 없습니다.</p>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-ink-variant">
        <span>— / 미공개 표시는 1차 공식 문서에서 확인되지 않은 값입니다.</span>
        {!hasBenchmark && completeCount > 0 && (
          <span className="tnum">
            벤치마크 미확보: 비용 확인 {completeCount}개 모델을 비용 기준으로 정렬 중
          </span>
        )}
      </div>
    </section>
  );
}
