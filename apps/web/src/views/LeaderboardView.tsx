import React from 'react';
import { Search } from 'lucide-react';
import { InfoTooltip } from '../components/InfoTooltip';
import { ModelLogo } from '../components/ModelLogo';
import { EmptyState } from '../components/EmptyState';
import { LiveStatus } from '../components/LiveStatus';
import { ScrollablePillStrip } from '../components/ScrollablePillStrip';
import { AssumptionsDisclosure } from '../components/AssumptionsDisclosure';
import {
  formatNativePricing,
  formatPresetScenario,
  formatProvenanceSources,
  formatTaskCostUsd,
  formatUtcDate,
  hasAnyOfficialRate,
  PROVENANCE_TIER_BADGE_CLASS,
  PROVENANCE_TIER_DESCRIPTIONS,
  PROVENANCE_TIER_SHORT_LABELS,
} from '../lib/format';
import {
  buildBenchmarkNotice,
  buildLeaderboardSummary,
  buildRateHeaderLabel,
  buildTableLabels,
  DEFAULT_VISIBLE_ROWS,
  fixedCost,
  rateOrDash,
  SORT_LABELS,
  TIER_LABELS,
  TIER_LABEL_KO,
  type TierFilter,
} from '../engine/leaderboard';
import { compareEmpiricalAndModeled } from '../../../../shared/pricing';
import type { LeaderboardModel, ProjectedTaskPreset } from '../lib/island-props';
import type { UseTaskCostLeaderboardReturn } from '../hooks/useTaskCostLeaderboard';

export interface LeaderboardViewProps {
  ctrl: UseTaskCostLeaderboardReturn;
  models: LeaderboardModel[];
  presets: ProjectedTaskPreset[];
  activePlanCount: number;
}


export function LeaderboardSection({ ctrl, models, presets, activePlanCount }: LeaderboardViewProps) {
const {
  presetId, setPresetId,
  tierFilter, setTierFilter,
  setSortMode,
  onlyComplete, setOnlyComplete,
  pricingWindow, setPricingWindow,
  setExpanded,
  preset,
  totalActiveModels,
  rows,
  pricedCount,
  hasBenchmark,
  paretoMap,
  completeCount,
  effectiveOnlyComplete,
  visibleRows,
  rankedRows,
  topPick,
  topPickIsPareto,
  hasMoreRows,
  isExpanded,
  displayedRows,
  activeSort,
  availableSortModes,
} = ctrl;
const isNativePreset = preset.modality !== 'text';
const totalActivePlans = activePlanCount;
const rateHeaderLabel = buildRateHeaderLabel(preset.modality);
const tableLabels = buildTableLabels(isNativePreset) as React.CSSProperties;
const benchmarkNotice = buildBenchmarkNotice(hasBenchmark, pricedCount);
const leaderboardSummary = buildLeaderboardSummary(preset, tierFilter, effectiveOnlyComplete, activeSort, rows.length, visibleRows.length, completeCount);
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

            <ScrollablePillStrip
              ariaLabel="작업 프리셋 선택"
              prevLabel="이전 작업 프리셋 보기"
              nextLabel="다음 작업 프리셋 보기"
              prevTestId="preset-scroll-prev"
              nextTestId="preset-scroll-next"
              className="pill-scroller--wrap-sm"
              hideCuesOnSm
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
            </ScrollablePillStrip>

            <div className="flex flex-wrap items-center gap-3 pt-0.5">
              <a
                href="/models"
                className="inline-flex min-h-11 sm:min-h-0 items-center gap-1.5 rounded-btn bg-carbon px-4 py-2 text-xs font-semibold text-paper hover:bg-carbon-hover transition-colors"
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
                  <a
                    href={`/models/${topPick.model.id}`}
                    className="inline-block min-h-6 align-middle underline-offset-2 hover:text-primary hover:underline"
                  >
                    {topPick.model.name}
                  </a>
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
                {rankedRows.length > 1 && (
                  <p className="text-xs text-carbon/85 leading-relaxed" data-leaderboard-why-sentence>
                    2위 {rankedRows[1].row.model.name} 대비{' '}
                    {topPick.value !== null && rankedRows[1].row.value !== null
                      ? `종합 ${(topPick.value - rankedRows[1].row.value).toFixed(1)}점 우위`
                      : '점수 비교 불가'}
                    {topPick.cost !== null && rankedRows[1].row.cost !== null
                      ? `, 작업당 비용 ${fixedCost(topPick.cost)} vs ${fixedCost(rankedRows[1].row.cost)}`
                      : ''}
                    .
                  </p>
                )}
                {topPick.model.empiricalProfile?.taskCostUsd != null && (
                  <p className="text-xs text-carbon/85 leading-relaxed" data-empirical-profile-line>
                    실측 작업당 비용({topPick.model.empiricalProfile.source}):{' '}
                    {formatTaskCostUsd(topPick.model.empiricalProfile.taskCostUsd)}
                    {topPick.cost !== null
                      ? (() => {
                          const cmp = compareEmpiricalAndModeled(
                            topPick.cost,
                            topPick.model.empiricalProfile
                          );
                          return cmp.deltaPercent === null
                            ? ''
                            : ` (가정 기반 ${formatTaskCostUsd(topPick.cost)} 대비 ${cmp.deltaPercent > 0 ? '+' : ''}${cmp.deltaPercent}%)`;
                        })()
                      : ''}
                  </p>
                )}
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
                      <div className="flex items-start sm:items-center gap-2">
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
                          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 min-w-0">
                            <a
                              href={`/models/${m.id}`}
                              className="group inline-flex min-h-6 min-w-0 max-w-full items-center rounded-tag underline-offset-2"
                            >
                              <span className="font-semibold leading-snug text-carbon break-words group-hover:text-primary group-hover:underline">
                                {m.name}
                              </span>
                            </a>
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
                        className="vr-control-outline inline-flex items-center gap-1 rounded-btn bg-stone-low px-2.5 py-1 text-xs font-semibold text-carbon hover:bg-primary hover:border-primary hover:text-paper"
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
              className="inline-flex min-h-11 sm:min-h-0 items-center justify-center rounded-btn border border-outline-strong bg-paper px-4 py-1.5 text-xs font-semibold text-carbon hover:border-carbon hover:bg-stone transition-colors cursor-pointer"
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

      <AssumptionsDisclosure
        scope="작업 프리셋 기준 가성비 리더보드 (가정 기반 작업당 비용 + 벤치마크 성능 점수)"
        latestVerifiedAt={
          models
            .map((m) => m.pricingProvenance.verifiedAt)
            .filter(Boolean)
            .sort()
            .at(-1) ?? null
        }
        recordCount={rows.length}
        undisclosedCount={rows.filter((r) => r.cost === null || r.intelligence === null).length}
        scenario={formatPresetScenario(preset)}
        extra={[
          {
            label: '종합 점수',
            value: '성능 65% × 비용 효율 35% 가중 기하평균 (비용 효율은 로그 스케일, $0.05/1M 이하=100점)',
          },
          {
            label: '파레토',
            value: '동일 이하 비용에서 최고 성능(비용 ≤, 성능 ≥, 하나는 엄격) 모델에만 PARETO 배지',
          },
        ]}
      />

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
