import React from 'react';
import { Search } from 'lucide-react';
import { InfoTooltip } from '../components/InfoTooltip';
import { TooltipButton } from '../components/TooltipButton';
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
  EFFORT_LABELS,
  formatSupplyCost,
  formatTaskTimeMin,
  formatValueIndex,
  rateOrDash,
  SORT_LABELS,
  TIER_LABELS,
  TIER_LABEL_KO,
  type TierFilter,
} from '../engine/leaderboard';
import type { CurrencyCode } from '../lib/currency';
import { compareEmpiricalAndModeled } from '../../../../shared/pricing';
import type { LeaderboardModel, ProjectedTaskPreset } from '../lib/island-props';
import type { UseTaskCostLeaderboardReturn } from '../hooks/useTaskCostLeaderboard';

export interface LeaderboardViewProps {
  ctrl: UseTaskCostLeaderboardReturn;
  models: LeaderboardModel[];
  presets: ProjectedTaskPreset[];
  activePlanCount: number;
  currency?: CurrencyCode;
  chartSlot?: React.ReactNode;
}

const VALUE_FORMULA_OPTIONS = [
  {
    value: 'score3-cost-time',
    label: '종합 가성비',
    tooltipTitle: '종합 가성비 · Score³ ÷ (√Cost × Time⁰·²⁵)',
    tooltipDescription:
      '지능(3제곱)과 작업 소요시간을 함께 반영합니다. 비용이 같아도 응답이 빠르고 지능이 높은 모델을 우대합니다.',
    testId: 'leaderboard-formula-score3',
  },
  {
    value: 'score2-cost',
    label: '순수 가성비',
    tooltipTitle: '순수 가성비 · Score² ÷ √Cost',
    tooltipDescription:
      '작업 소요시간을 제외하고 지능 대비 비용 효율만 비교합니다. 저비용·대량 처리 모델 탐색에 적합합니다.',
    testId: 'leaderboard-formula-score2',
  },
] as const;

const COST_MODE_OPTIONS = [
  {
    value: 'aa-task',
    label: 'AA 작업당',
    tooltipTitle: 'AA 실측 작업당 비용 (최신 API 재산정)',
    tooltipDescription:
      'Artificial Analysis 표준 지능 평가 작업 1회의 실측 토큰 사용량에 최신 API 단가를 대입해 계산합니다.',
  },
  {
    value: 'supply-100m',
    label: '1억 공급가',
    tooltipTitle: '1억 토큰 공급 단가 (캐시 97% · 입력:출력 100:1)',
    tooltipDescription:
      '미캐시 입력 3M + 캐시 입력 97M + 출력 1M 고정 워크로드 기준 공급 단가입니다.',
  },
] as const;

const EFFORT_MODE_OPTIONS = [
  {
    value: 'best-effort',
    label: '최적 추론',
    tooltipTitle: '모델당 최적 추론 수준만 표시',
    tooltipDescription:
      '같은 모델의 여러 추론 단계(Low·Medium·High·Max 등) 중 현재 정렬 기준 최고 1개만 표시합니다.',
  },
  {
    value: 'all-efforts',
    label: '전체 추론',
    tooltipTitle: '모든 추론 변형 펼쳐 보기',
    tooltipDescription: '각 모델의 추론 수준별 변형을 모두 개별 행으로 비교합니다.',
  },
] as const;

const PRICE_BASIS_OPTIONS = [
  {
    value: 'router-min',
    label: 'OpenRouter',
    tooltipTitle: 'OpenRouter 표준 라우팅 최저 실효 단가',
    tooltipDescription:
      'OpenRouter 표준 서비스 티어 엔드포인트 중 1억 공급 워크로드(미캐시 3M · 캐시 97M · 출력 1M) 기준 현재 최저 실효 단가(할인 반영, flex/priority 제외)를 적용합니다.',
  },
  {
    value: 'router-verified',
    label: 'ZDR',
    tooltipTitle: 'OpenRouter ZDR (무로깅 검증)',
    tooltipDescription:
      'Zero Data Retention(데이터 미보관) 정책이 확인된 호스트만 대상으로 단가를 산정합니다.',
  },
  {
    value: 'official',
    label: '제조사',
    tooltipTitle: '제조사 공식 참고 단가',
    tooltipDescription:
      'OpenAI·Anthropic·Google 등 제조사 1차 공식 문서의 기본 API 단가를 적용합니다.',
  },
] as const;

const TIER_TOOLTIP_DESCRIPTIONS: Record<TierFilter, string> = {
  all: '성능 티어 구분 없이 모든 검증 모델을 표시합니다.',
  frontier: '최상위 성능 구간의 프론티어 모델만 표시합니다.',
  balanced: '성능과 비용의 균형을 갖춘 중간 구간 모델만 표시합니다.',
  economy: '저비용·경량 작업에 적합한 모델만 표시합니다.',
};

const SORT_TOOLTIP_DESCRIPTIONS = {
  value: '현재 가성비 산식으로 계산한 가성비 지수가 높은 모델부터 정렬합니다.',
  intelligence: 'Artificial Analysis 지능 인덱스가 높은 모델부터 정렬합니다.',
  cost: '현재 비용 기준의 작업당 비용 또는 공급 단가가 낮은 모델부터 정렬합니다.',
} as const;

function StateDot({ active }: { active: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`h-1.5 w-1.5 shrink-0 rounded-full border border-current ${
        active ? 'bg-current' : ''
      }`}
    />
  );
}

export function LeaderboardSection({ ctrl, models, presets, activePlanCount, currency = 'USD', chartSlot }: LeaderboardViewProps) {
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
  priceBasis, setPriceBasis,
  includeFee, setIncludeFee,
  costMode, setCostMode,
  effortMode, setEffortMode,
  valueFormula, setValueFormula,
  availableSortModes,
} = ctrl;
const isNativePreset = preset.modality !== 'text';
const isAaTaskMode = !isNativePreset && costMode === 'aa-task';
const isScore2Formula = valueFormula === 'score2-cost';
const totalActivePlans = activePlanCount;
const rateHeaderLabel = buildRateHeaderLabel(preset.modality);
const tableLabels = buildTableLabels(isNativePreset, costMode) as React.CSSProperties;
const benchmarkNotice = buildBenchmarkNotice(hasBenchmark, pricedCount);
const leaderboardSummary = buildLeaderboardSummary(preset, tierFilter, effectiveOnlyComplete, activeSort, rows.length, visibleRows.length, completeCount);
  return (
    <section aria-labelledby="leaderboard-title" className="space-y-4">
      <div className="terminal-hero surface-frame bg-stone-low/70 p-4 sm:p-6">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
          <div className="lg:col-span-7 flex flex-col gap-3.5 min-w-0">
            <span className="tnum text-xs font-semibold uppercase tracking-wider text-primary">
              {isAaTaskMode
                ? `AA 작업당 비용${isScore2Formula ? '' : '·소요시간'} × 최신 OpenRouter · ${isScore2Formula ? '순수 가성비' : '종합 가성비'} · ${preset.label}`
                : `1억 입력 · 캐시 97% · 입력:출력 100:1 · ${isScore2Formula ? '순수 가성비' : '종합 가성비'} · ${preset.label}`}
            </span>
            <h1 id="leaderboard-title" className="display-h1 text-2xl sm:text-hero text-carbon">
              {isAaTaskMode
                ? '최신 API 기준 AA 작업당 가성비, 한눈에 비교'
                : '1억 공급 단가 기준 AI 가성비, 한눈에 비교'}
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
              <div className="rounded-card border-2 border-primary bg-paper p-4 sm:p-5 text-carbon flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                  <span className="rounded-tag bg-primary px-2.5 py-0.5 tnum text-xs font-bold text-paper whitespace-nowrap">
                    RANK #01 · BEST VALUE{topPickIsPareto ? ' · PARETO' : ''}
                  </span>
                  <span className="tnum text-xs font-medium text-ink-variant whitespace-nowrap">
                    {topPick.model.provider}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <ModelLogo model={topPick.model} size="md" boxed />
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      <a
                        href={`/models/${topPick.model.id}`}
                        className="inline-block min-h-6 text-lg sm:text-xl font-bold tracking-[-0.02em] text-carbon underline-offset-2 hover:text-primary hover:underline truncate"
                      >
                        {topPick.model.name}
                      </a>
                      {topPick.effort && (
                        <span className="vr-badge vr-badge--soft shrink-0 text-xs py-0 px-1.5">
                          {EFFORT_LABELS[topPick.effort]}
                        </span>
                      )}
                    </div>
                  </div>
                  <span className="kpi-value text-primary shrink-0">
                    {isNativePreset
                      ? formatNativePricing(topPick.model.officialPricing) ?? '미공개'
                      : formatValueIndex(topPick.valueIndex)}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2 pt-1">
                  <div className="rounded-btn bg-stone-low p-2.5 flex flex-col gap-0.5 min-w-0">
                    <span className="text-2xs font-medium text-ink-variant">
                      {isNativePreset || isAaTaskMode ? '작업당 비용' : '공급 단가 (1억)'}
                    </span>
                    <span className="tnum text-sm sm:text-base font-bold text-carbon truncate">
                      {topPick.cost !== null ? formatSupplyCost(topPick.cost, currency, isNativePreset) : '미공개'}
                    </span>
                  </div>
                  <div className="rounded-btn bg-stone-low p-2.5 flex flex-col gap-0.5 min-w-0">
                    <span className="text-2xs font-medium text-ink-variant">AA 지능</span>
                    <span className="tnum text-sm sm:text-base font-bold text-carbon truncate">
                      {topPick.intelligence !== null ? topPick.intelligence.toFixed(1) : '미집계'}
                    </span>
                  </div>
                  <div className="rounded-btn bg-stone-low p-2.5 flex flex-col gap-0.5 min-w-0">
                    <span className="text-2xs font-medium text-ink-variant">
                      {isNativePreset ? '제공사' : '2위 대비 우위'}
                    </span>
                    <span className="tnum text-sm sm:text-base font-bold text-primary truncate">
                      {isNativePreset
                        ? topPick.model.provider
                        : rankedRows.length > 1 &&
                            topPick.valueIndex !== null &&
                            rankedRows[1].row.valueIndex !== null &&
                            rankedRows[1].row.valueIndex > 0
                          ? `+${Math.round(((topPick.valueIndex - rankedRows[1].row.valueIndex) / rankedRows[1].row.valueIndex) * 100)}%`
                          : '—'}
                    </span>
                  </div>
                </div>
                {rankedRows.length > 1 && (
                  <p className="text-xs text-ink-variant leading-relaxed" data-leaderboard-why-sentence>
                    2위 {rankedRows[1].row.model.name}
                    {rankedRows[1].row.effort ? ` (${EFFORT_LABELS[rankedRows[1].row.effort]})` : ''}{' '}
                    대비{' '}
                    {!isNativePreset &&
                    topPick.valueIndex !== null &&
                    rankedRows[1].row.valueIndex !== null &&
                    rankedRows[1].row.valueIndex > 0
                      ? `가성비 지수 +${Math.round(((topPick.valueIndex - rankedRows[1].row.valueIndex) / rankedRows[1].row.valueIndex) * 100)}% (${formatValueIndex(topPick.valueIndex)} vs ${formatValueIndex(rankedRows[1].row.valueIndex)})`
                      : topPick.cost !== null && rankedRows[1].row.cost !== null
                        ? `공급 단가 ${formatSupplyCost(topPick.cost, currency, isNativePreset)} vs ${formatSupplyCost(rankedRows[1].row.cost, currency, isNativePreset)}`
                        : '비교 불가'}
                    .
                  </p>
                )}
                {topPick.model.empiricalProfile?.taskCostUsd != null && (
                  <p className="text-xs text-carbon/85 leading-relaxed" data-empirical-profile-line>
                    {isNativePreset ? (
                      <>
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
                      </>
                    ) : isAaTaskMode && topPick.aaRepricedTaskCostUsd !== null ? (
                      <>
                        AA 원시 평가 비용{' '}
                        {formatTaskCostUsd(
                          topPick.rawAaTaskCostUsd ?? topPick.model.empiricalProfile.taskCostUsd
                        )}{' '}
                        → 최신 API 재산정{' '}
                        <strong className="tnum text-primary">{formatTaskCostUsd(topPick.aaRepricedTaskCostUsd)}</strong>
                        {topPick.aaRepriced && topPick.aaPriceRatio !== null
                          ? ` (${topPick.aaPriceRatio.toFixed(2)}×)`
                          : ''}
                        {topPick.timePerTaskMin !== null
                          ? ` · 소요 ${formatTaskTimeMin(topPick.timePerTaskMin)}`
                          : ''}
                        {topPick.model.empiricalProfile.outputSpeedTps != null
                          ? ` · 출력 ${topPick.model.empiricalProfile.outputSpeedTps} tok/s`
                          : ''}
                      </>
                    ) : (
                      <>
                        AA 실측 작업당 비용(최신 API):{' '}
                        {formatTaskCostUsd(
                          topPick.aaRepricedTaskCostUsd ?? topPick.model.empiricalProfile.taskCostUsd
                        )}
                        {topPick.timePerTaskMin !== null
                          ? ` · 소요 ${formatTaskTimeMin(topPick.timePerTaskMin)}`
                          : ''}
                        {topPick.model.empiricalProfile.outputSpeedTps != null
                          ? ` · 출력 ${topPick.model.empiricalProfile.outputSpeedTps} tok/s`
                          : ''}
                      </>
                    )}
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

      {/* Unified Toolbar + Streamlined 6-Column Ledger */}
      <div className="surface-frame overflow-hidden">
        <div
          data-testid="leaderboard-unified-toolbar"
          className="bg-stone-low border-b border-hairline px-4 py-2.5 flex flex-col gap-2"
        >
          {!isNativePreset && (
            <div
              data-testid="leaderboard-toolbar-row-primary"
              className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-hairline/70 pb-2"
            >
              <div className="flex flex-wrap items-center gap-2">
                <div
                  className="vr-seg-group"
                  role="group"
                  aria-label="가성비 산식 선택"
                >
                  {VALUE_FORMULA_OPTIONS.map((option) => {
                    const active = valueFormula === option.value;
                    return (
                      <TooltipButton
                        key={option.value}
                        tooltipTitle={option.tooltipTitle}
                        tooltipDescription={option.tooltipDescription}
                        ariaPressed={active}
                        onClick={() => setValueFormula(option.value)}
                        dataTestId={option.testId}
                        className={`vr-seg-btn ${active ? 'vr-seg-btn--primary' : ''}`}
                      >
                        {option.label}
                      </TooltipButton>
                    );
                  })}
                </div>

                <div
                  className="vr-seg-group"
                  role="group"
                  aria-label="비용 기준 선택"
                >
                  {COST_MODE_OPTIONS.map((option) => {
                    const active = costMode === option.value;
                    return (
                      <TooltipButton
                        key={option.value}
                        tooltipTitle={option.tooltipTitle}
                        tooltipDescription={option.tooltipDescription}
                        ariaPressed={active}
                        onClick={() => setCostMode(option.value)}
                        className={`vr-seg-btn ${active ? 'vr-seg-btn--active' : ''}`}
                      >
                        {option.label}
                      </TooltipButton>
                    );
                  })}
                </div>

                {costMode === 'aa-task' && (
                  <div
                    className="vr-seg-group"
                    role="group"
                    aria-label="추론 수준 표시 모드"
                  >
                    {EFFORT_MODE_OPTIONS.map((option) => {
                      const active = effortMode === option.value;
                      return (
                        <TooltipButton
                          key={option.value}
                          tooltipTitle={option.tooltipTitle}
                          tooltipDescription={option.tooltipDescription}
                          ariaPressed={active}
                          onClick={() => setEffortMode(option.value)}
                          className={`vr-seg-btn ${active ? 'vr-seg-btn--active' : ''}`}
                        >
                          {option.label}
                        </TooltipButton>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div
                  className="vr-seg-group"
                  role="group"
                  aria-label="가격 기준 선택"
                >
                  {PRICE_BASIS_OPTIONS.map((option) => {
                    const active = priceBasis === option.value;
                    return (
                      <TooltipButton
                        key={option.value}
                        tooltipTitle={option.tooltipTitle}
                        tooltipDescription={option.tooltipDescription}
                        ariaPressed={active}
                        onClick={() => setPriceBasis(option.value)}
                        className={`vr-seg-btn ${active ? 'vr-seg-btn--active' : ''}`}
                      >
                        {option.label}
                      </TooltipButton>
                    );
                  })}
                </div>
                {priceBasis !== 'official' && (
                  <TooltipButton
                    tooltipTitle="OpenRouter 플랫폼 수수료 5.5%"
                    tooltipDescription="OpenRouter 크레딧 결제 수수료(5.5%)를 단가에 가산해 실제 지불 비용을 비교합니다."
                    ariaPressed={includeFee}
                    onClick={() => setIncludeFee((v) => !v)}
                    className={`vr-toggle-chip ${includeFee ? 'vr-toggle-chip--active' : ''}`}
                  >
                    <StateDot active={includeFee} />
                    <span>수수료 5.5%</span>
                  </TooltipButton>
                )}
                <TooltipButton
                  tooltipTitle="공식 Off-Peak UTC 할인"
                  tooltipDescription="심야/비혼잡 시간대(UTC) 공식 할인 단가가 공개된 모델에 할인 요금을 적용합니다."
                  ariaPressed={pricingWindow === 'off-peak'}
                  onClick={() =>
                    setPricingWindow((prev) => (prev === 'off-peak' ? 'standard' : 'off-peak'))
                  }
                  className={`vr-toggle-chip ${
                    pricingWindow === 'off-peak' ? 'vr-toggle-chip--active' : ''
                  }`}
                >
                  <StateDot active={pricingWindow === 'off-peak'} />
                  <span>Off-Peak{pricingWindow === 'off-peak' ? ' ON' : ''}</span>
                </TooltipButton>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="ledger-label">티어</span>
              <div
                className="vr-seg-group"
                role="group"
                aria-label="성능 티어 필터"
              >
                {(['all', 'frontier', 'balanced', 'economy'] as TierFilter[]).map((t) => {
                  const active = tierFilter === t;
                  return (
                    <TooltipButton
                      key={t}
                      tooltipTitle={TIER_LABEL_KO[t]}
                      tooltipDescription={TIER_TOOLTIP_DESCRIPTIONS[t]}
                      ariaPressed={active}
                      onClick={() => setTierFilter(t)}
                      className={`vr-seg-btn ${active ? 'vr-seg-btn--primary' : ''}`}
                    >
                      {TIER_LABELS[t]}
                    </TooltipButton>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {isNativePreset && (
                <span className="hidden xl:inline tnum text-xs text-ink-variant">
                  기준: {formatPresetScenario(preset)}
                </span>
              )}
              <TooltipButton
                tooltipTitle={
                  completeCount === 0
                    ? '점수 확정 가능한 모델 없음'
                    : '점수 확정 모델만 보기'
                }
                tooltipDescription={
                  completeCount === 0
                    ? '이 프리셋에는 아직 비용·성능이 모두 확보된 모델이 없습니다.'
                    : '비용과 성능 점수가 모두 있는 모델만 표시합니다.'
                }
                disabled={completeCount === 0}
                ariaPressed={effectiveOnlyComplete}
                onClick={() => setOnlyComplete((v) => !v)}
                className={`vr-toggle-chip ${
                  effectiveOnlyComplete ? 'vr-toggle-chip--active' : ''
                }`}
              >
                <StateDot active={effectiveOnlyComplete} />
                <span>점수 확정 ({completeCount})</span>
              </TooltipButton>

              <div
                className="vr-seg-group"
                role="group"
                aria-label="정렬 방식"
              >
                {availableSortModes.map((mode) => {
                  const active = activeSort === mode;
                  return (
                    <TooltipButton
                      key={mode}
                      tooltipTitle={SORT_LABELS[mode]}
                      tooltipDescription={SORT_TOOLTIP_DESCRIPTIONS[mode]}
                      ariaPressed={active}
                      onClick={() => setSortMode(mode)}
                      className={`vr-seg-btn ${active ? 'vr-seg-btn--active' : ''}`}
                    >
                      {SORT_LABELS[mode]}
                    </TooltipButton>
                  );
                })}
              </div>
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
            className="ledger-table-region ledger-table-region--embedded ledger-table-region--unbounded"
          >
            <table
              className="ledger-table ledger-table-stacked ledger-table-stacked--span-pairs"
              style={tableLabels as React.CSSProperties}
            >
              <caption id="task-cost-caption" className="sr-only">
                {isAaTaskMode
                  ? 'AA 실측 작업당 비용 최신 OpenRouter API 재산정 리더보드'
                  : '1억 토큰 입력 · 캐시 97% · 입력:출력 100:1 기준 지능 인덱스 당 공급 단가 리더보드'}
              </caption>
              <colgroup>
                <col style={{ width: '35%' }} />
                <col style={{ width: '13%' }} />
                <col style={{ width: '9%' }} />
                <col style={{ width: '12%' }} />
                <col style={{ width: '22%' }} />
                <col style={{ width: '9%' }} />
              </colgroup>
              <thead>
                <tr className="border-b border-hairline text-left">
                  <th scope="col" className="px-4 py-2.5 ledger-label text-left min-w-[240px] max-w-[440px]">
                    순위 · 모델
                  </th>
                <th scope="col" className="px-3 py-2.5 ledger-label text-right whitespace-nowrap text-primary">
                  {isNativePreset ? '단위 단가' : '가성비 지수'}
                </th>
                <th scope="col" className="px-3 py-2.5 ledger-label text-right whitespace-nowrap">
                  AA 지능
                </th>
                <th scope="col" className="px-3 py-2.5 ledger-label text-right whitespace-nowrap">
                  {isNativePreset || isAaTaskMode ? '작업당 비용' : '공급 단가 (1억)'}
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
                const isPareto = hasBenchmark && (paretoMap.get(row.rowKey) ?? false);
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
                  !isNativePreset &&
                  row.valueIndex !== null &&
                  row.intelligence !== null &&
                  row.cost !== null
                    ? isScore2Formula
                      ? `AA 지능 ${row.intelligence.toFixed(1)}² ÷ √${formatSupplyCost(row.cost, 'USD')} = ${formatValueIndex(row.valueIndex)}${
                          isAaTaskMode
                            ? `${
                                row.aaRepriced && row.rawAaTaskCostUsd !== null && row.aaPriceRatio !== null
                                  ? ` (원시 ${formatTaskCostUsd(row.rawAaTaskCostUsd)} × ${row.aaPriceRatio.toFixed(2)}×)`
                                  : ''
                              } · ${row.providerLabel}`
                            : ` (미캐시 3M + 캐시 97M + 출력 1M${row.usedFallbackCachedRate ? ' · 캐시 미지원→입력단가' : ''})`
                        }`
                      : isAaTaskMode
                        ? `AA 지능 ${row.intelligence.toFixed(1)}³ ÷ (√${formatSupplyCost(row.cost, 'USD')}${
                            row.timePerTaskMin !== null
                              ? ` × ${formatTaskTimeMin(row.timePerTaskMin)}⁰·²⁵`
                              : ''
                          }) = ${formatValueIndex(row.valueIndex)}${
                            row.aaRepriced && row.rawAaTaskCostUsd !== null && row.aaPriceRatio !== null
                              ? ` (원시 ${formatTaskCostUsd(row.rawAaTaskCostUsd)} × ${row.aaPriceRatio.toFixed(2)}×)`
                              : ''
                          } · ${row.providerLabel}`
                        : `AA 지능 ${row.intelligence.toFixed(1)}³ ÷ √${formatSupplyCost(row.cost, 'USD')} = ${formatValueIndex(row.valueIndex)} (미캐시 3M + 캐시 97M + 출력 1M${row.usedFallbackCachedRate ? ' · 캐시 미지원→입력단가' : ''})`
                    : pendingReason ?? undefined;

                return (
                  <tr
                    key={row.rowKey}
                    className={rank === 1 ? 'ledger-row-highlight vr-row' : 'vr-row'}
                  >
                    <th scope="row" className="px-3 py-2.5 text-left font-medium text-carbon vr-th-model max-w-[440px]">
                      <div className="flex items-start sm:items-center gap-2">
                        {rank === 1 ? (
                          <span className="inline-flex h-6 min-w-9 shrink-0 items-center justify-center rounded-tag bg-primary px-1.5 tnum text-xs font-bold text-paper">
                            #01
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
                            {row.effort && (
                              <span className="vr-badge vr-badge--soft shrink-0 text-xs py-0 px-1.5">
                                {EFFORT_LABELS[row.effort]}
                              </span>
                            )}
                            {!hasOfficialRate && (
                              <span className="vr-badge vr-badge--caution shrink-0 text-xs py-0 px-1.5">
                                단가 미공개
                              </span>
                            )}
                            {row.appliedOffPeak && (
                              <InfoTooltip
                                content={
                                  m.officialPricing.offPeakPricing?.windowUtc ?? 'Off-Peak UTC 할인 적용'
                                }
                                ariaLabel={`${m.name} Off-Peak UTC 할인 시간대 안내`}
                                className="vr-badge vr-badge--accent vr-badge-btn vr-badge--interactive shrink-0 text-xs px-1.5"
                              >
                                Off-Peak
                              </InfoTooltip>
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
                      {isNativePreset ? (
                        <span className="text-xs text-ink-variant">{nativeRateLabel ?? '미공개'}</span>
                      ) : row.valueIndex === null ? (
                        <span className="text-xs text-ink-variant">{pendingReason}</span>
                      ) : scoreTooltip ? (
                        <InfoTooltip
                          content={scoreTooltip}
                          ariaLabel={`${formatValueIndex(row.valueIndex)} — ${m.name} 가성비 지수 산출식`}
                          dataTestId="score-tooltip-trigger"
                          className="rounded-tag bg-transparent p-0 text-right cursor-pointer group"
                        >
                          <span
                            className={`text-sm font-bold ${
                              rank === 1 ? 'text-primary' : 'text-carbon'
                            } group-hover:underline decoration-dotted underline-offset-2`}
                          >
                            {formatValueIndex(row.valueIndex)}
                          </span>
                        </InfoTooltip>
                      ) : (
                        <span
                          className={`text-sm font-bold ${
                            rank === 1 ? 'text-primary' : 'text-carbon'
                          }`}
                        >
                          {formatValueIndex(row.valueIndex)}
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
                      {row.cost === null ? (
                        <span>미공개</span>
                      ) : (
                        <>
                          <div>{formatSupplyCost(row.cost, currency, isNativePreset)}</div>
                          {isAaTaskMode && row.timePerTaskMin !== null && (
                            <div className="text-2xs font-normal text-ink-variant">
                              {formatTaskTimeMin(row.timePerTaskMin)}
                            </div>
                          )}
                        </>
                      )}
                    </td>

                    <td data-col={4} className="px-3 py-3 text-right tnum text-xs text-ink-variant vr-num sm:whitespace-nowrap">
                      {hasOfficialRate || row.effectiveInputPer1M !== null ? (
                        isNativePreset ? (
                          <div className="inline-flex flex-col items-end">
                            <span className="font-semibold text-carbon">{nativeRateLabel}</span>
                            {p.nativePricing?.tierQualifier && (
                              <span className="text-2xs text-ink-variant">{p.nativePricing.tierQualifier}</span>
                            )}
                          </div>
                        ) : (
                          `${rateOrDash(row.effectiveInputPer1M)} / ${rateOrDash(row.effectiveCachedPer1M)} / ${rateOrDash(row.effectiveOutputPer1M)}`
                        )
                      ) : (
                        <span className="text-caution-ink font-medium">미공개</span>
                      )}
                    </td>

                    <td data-col={5} className="px-4 py-3 text-right whitespace-nowrap">
                      <a
                        href={`/compare?type=models&ids=${encodeURIComponent(m.id)}`}
                        className="vr-control-outline inline-flex min-h-11 sm:min-h-0 min-w-11 sm:min-w-0 items-center justify-center gap-1 rounded-btn bg-stone-low px-2.5 py-1 text-xs font-semibold text-carbon hover:bg-primary hover:border-primary hover:text-paper"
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

        <div className="bg-stone-low/60 border-t border-hairline px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-ink-variant">
          <span className="tnum">
            {preset.label} · 산정 완료 {completeCount}개 / 전체 {rows.length}개 ·{' '}
            {isAaTaskMode
              ? 'AA 실측 작업당 비용(최신 OpenRouter 재산정) 기준'
              : 'Artificial Analysis 지능 × OpenRouter 표준 라우팅 최저 실효 단가 (1억 입력 · 캐시 97% · 입력:출력 100:1)'}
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

      {chartSlot}

      <AssumptionsDisclosure
        scope={
          isAaTaskMode
            ? 'AA 실측 작업당 비용 리더보드 (최신 OpenRouter API 단가 재산정)'
            : '지능 인덱스 당 공급 단가 리더보드 (1억 입력 · 캐시 97% · 입력:출력 100:1)'
        }
        latestVerifiedAt={
          models
            .map((m) => m.pricingProvenance.verifiedAt)
            .filter(Boolean)
            .sort()
            .at(-1) ?? null
        }
        recordCount={rows.length}
        undisclosedCount={rows.filter((r) => r.cost === null || r.intelligence === null).length}
        scenario={
          isNativePreset
            ? formatPresetScenario(preset)
            : isAaTaskMode
              ? 'AA 추론 수준(Effort)별 원시 작업당 비용 × (최신 API 단가 ÷ AA 평가 시점 단가)'
              : '미캐시 3M + 캐시 97M + 출력 1M (캐시 미지원 시 입력단가 적용)'
        }
        extra={[
          {
            label: '가성비 지수',
            value: isScore2Formula
              ? 'Score² ÷ √Cost (AA 지능 제곱 ÷ 비용 제곱근, 소요시간 미반영, 높을수록 우수)'
              : isAaTaskMode
                ? 'Score³ ÷ (√Cost × Time⁰·²⁵) (AA 지능 세제곱 ÷ (비용 제곱근 × 소요시간(분)⁰·²⁵), 높을수록 우수)'
                : 'Score³ ÷ √Cost (AA 지능 세제곱 ÷ 공급 단가 제곱근, 높을수록 우수)',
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
