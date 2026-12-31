import React from 'react';
import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { resolvePlanBaseMonthlyPrice } from '../../../../shared/calculator';
import {
  formatUsdRate,
  formatMonthlyUsd,
  formatCapacityValue,
  QUOTA_WINDOW_LABELS,
} from '../lib/format';
import { PlanChip } from '../components/PlanChip';
import { ModelLogo } from '../components/ModelLogo';
import { LiveStatus } from '../components/LiveStatus';
import { PaginationControls } from '../components/PaginationControls';
import { SrOnlyContext, ToggleGroup } from '../components/a11y';
import { AssumptionsDisclosure } from '../components/AssumptionsDisclosure';
import { InfoTooltip } from '../components/InfoTooltip';
import { TooltipButton } from '../components/TooltipButton';
import type { UseSubscriptionBreakevenReturn } from '../hooks/useSubscriptionBreakeven';
import {
  clampMonthlyRuns,
  formatDailyEquivalent,
  MAX_MONTHLY_RUNS,
  MIN_MONTHLY_RUNS,
  sliderToMonthlyRuns,
  SLIDER_STEPS,
} from '../engine/breakeven';

export function BreakevenSection({ bag }: { bag: UseSubscriptionBreakevenReturn }) {
const {
  presetId,
  setPresetId,
  monthlyRuns,
  setMonthlyRuns,
  comparePlanId,
  setComparePlanId,
  executionMode,
  setExecutionMode,
  pricingWindow,
  setPricingWindow,
  billingPeriod,
  setBillingPeriod,
  promptContextTokens,
  customContextInput,
  cacheScenarioPercent,
  setCacheScenarioPercent,
  teamSeats,
  setTeamSeats,
  teamActivePercent,
  setTeamActivePercent,
  teamPeakTasksPerHour,
  setTeamPeakTasksPerHour,
  teamTasksPerWindow,
  setTeamTasksPerWindow,
  preset,
  sliderPos,
  effectiveTask,
  paidPlans,
  defaultPlan,
  comparePlan,
  planPriceInfo,
  modelById,
  rowsWithComparison,
  verdict,
  pageSize,
  displayedCount,
  remainingCount,
  showMore,
  showAll,
  visibleRows,
  hasIncludedModels,
  allIncludedInfeasible,
  overallVerdict,
  verdictSentence,
  teamScenario,
  handlePromptPreset,
  handleCompareOtherPlans,
  handleCustomContextChange,
  quotaBannerMessage,
  presetModalityLabel,
  verdictHeadline,
  verdictDetailText,
  verdictAnnouncement,
  plans,
  presets,
  compactPreview,
} = bag;

  return (
    <div className="space-y-6">
      {/* Structured Interactive Control Deck */}
      <section aria-label="손익분기 계산기 입력" className="surface-frame p-5 sm:p-6 space-y-5">
        <div className="space-y-2">
          <span className="ledger-label block">1. 작업 유형 선택</span>
          <ToggleGroup className="flex flex-wrap gap-2" aria-label="작업 프리셋 선택">
            {presets.map((p) => {
              const active = presetId === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPresetId(p.id)}
                  aria-pressed={active}
                  className={`vr-preset-tab ${active ? 'vr-preset-tab--active' : ''}`}
                >
                  {p.label}
                </button>
              );
            })}
          </ToggleGroup>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-4 border-t border-hairline items-start">
          {/* Volume Control: Log Slider + Direct Numeric Input + Light/Heavy Presets */}
          <div className="lg:col-span-7 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="breakeven-monthly-slider" className="ledger-label">
                2. 월간 작업 횟수 (로그 스케일)
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="breakeven-monthly-input"
                  type="number"
                  min={MIN_MONTHLY_RUNS}
                  max={MAX_MONTHLY_RUNS}
                  step={10}
                  value={monthlyRuns}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    if (Number.isFinite(parsed)) {
                      setMonthlyRuns(clampMonthlyRuns(parsed));
                    }
                  }}
                  aria-label="월간 작업 횟수 직접 입력"
                  className="vr-input w-24 rounded-btn px-2.5 py-1 text-right tnum text-sm font-semibold focus:border-primary"
                />
                <span className="tnum text-xs font-medium text-primary whitespace-nowrap">
                  회/월 (약 {formatDailyEquivalent(monthlyRuns)}회/일)
                </span>
              </div>
            </div>

            <input
              id="breakeven-monthly-slider"
              type="range"
              min={0}
              max={SLIDER_STEPS}
              step={1}
              value={sliderPos}
              onChange={(e) => setMonthlyRuns(sliderToMonthlyRuns(Number(e.target.value)))}
              className="ramp-slider"
              aria-valuemin={MIN_MONTHLY_RUNS}
              aria-valuemax={MAX_MONTHLY_RUNS}
              aria-valuenow={monthlyRuns}
              aria-valuetext={`월 ${monthlyRuns.toLocaleString()}회 (일 약 ${formatDailyEquivalent(monthlyRuns)}회)`}
            />

            <div className="flex flex-wrap items-center justify-between gap-2 tnum text-xs text-ink-variant">
              <span>1회/일 (월 30회)</span>
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="프리셋 볼륨 빠른 선택">
                <button
                  type="button"
                  onClick={() => setMonthlyRuns(clampMonthlyRuns(preset.runsPerMonthLight))}
                  aria-pressed={monthlyRuns === preset.runsPerMonthLight}
                  className={`vr-tier-chip ${
                    monthlyRuns === preset.runsPerMonthLight ? 'vr-tier-chip--active' : ''
                  }`}
                >
                  라이트 · 월 {preset.runsPerMonthLight.toLocaleString()}회
                </button>
                <button
                  type="button"
                  onClick={() => setMonthlyRuns(clampMonthlyRuns(preset.runsPerMonthHeavy))}
                  aria-pressed={monthlyRuns === preset.runsPerMonthHeavy}
                  className={`vr-tier-chip ${
                    monthlyRuns === preset.runsPerMonthHeavy ? 'vr-tier-chip--active' : ''
                  }`}
                >
                  헤비 · 월 {preset.runsPerMonthHeavy.toLocaleString()}회
                </button>
              </div>
              <span>500회/일 (월 15,000회)</span>
            </div>
          </div>

          {/* Plan Selection */}
          <div className="lg:col-span-5 space-y-2">
            <label htmlFor="breakeven-plan" className="ledger-label block">
              3. 비교 기준 구독 플랜
            </label>
            <select
              id="breakeven-plan"
              value={comparePlanId || defaultPlan.id}
              onChange={(e) => setComparePlanId(e.target.value)}
              className="vr-select w-full rounded-btn px-3 py-2.5 text-sm focus:border-primary"
            >
              {paidPlans.map((plan) => {
                const resolved = resolvePlanBaseMonthlyPrice(plan, billingPeriod);
                const creditTag =
                  plan.monthlyCreditAllowanceUsd !== null
                    ? ` · 크레딧 $${plan.monthlyCreditAllowanceUsd}`
                    : '';
                const billingTag = resolved.usedAnnualRate ? '/월·연간' : '/월';
                return (
                  <option key={plan.id} value={plan.id}>
                    {plan.vendor} {plan.name} ({formatMonthlyUsd(resolved.baseMonthlyPriceUsd)}
                    {billingTag}
                    {creditTag})
                  </option>
                );
              })}
            </select>
            {billingPeriod === 'annual' && (
              <p className="tnum text-xs text-ink-variant">
                {planPriceInfo.usedAnnualRate ? (
                  <span className="text-accent-ink font-medium">
                    연간 결제 월 환산가 적용 ({formatMonthlyUsd(planPriceInfo.baseMonthlyPriceUsd)}/월)
                  </span>
                ) : (
                  <span className="text-caution-ink font-medium">
                    연간 요금 미공개 · 월간 요금({formatMonthlyUsd(comparePlan.monthlyPriceUsd)}/월) 기준 적용
                  </span>
                )}
              </p>
            )}
          </div>
        </div>

        {/* Advanced Cost-Modeling Controls: Batch Mode, Billing Cadence, Prompt Context */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-4 border-t border-hairline">
          <div className="space-y-1.5">
            <span className="ledger-label block">4. API 실행 모드</span>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="API 실행 모드 선택">
              <button
                type="button"
                onClick={() => setExecutionMode('standard')}
                aria-pressed={executionMode === 'standard'}
                className={`vr-preset-tab ${
                  executionMode === 'standard' ? 'vr-preset-tab--active' : ''
                }`}
              >
                표준 API
              </button>
              <button
                type="button"
                onClick={() => setExecutionMode('batch')}
                aria-pressed={executionMode === 'batch'}
                className={`vr-preset-tab ${
                  executionMode === 'batch' ? 'vr-preset-tab--active' : ''
                }`}
              >
                배치 API 할인
              </button>
              <TooltipButton
                tooltipDescription={
                  preset.modality !== 'text'
                    ? '비텍스트 프리셋에는 Off-Peak 토큰 단가가 적용되지 않습니다'
                    : '공식 Off-Peak UTC 할인 단가가 공개된 모델에 오프피크 요금을 적용합니다'
                }
                disabled={preset.modality !== 'text'}
                onClick={() =>
                  setPricingWindow((prev) => (prev === 'off-peak' ? 'standard' : 'off-peak'))
                }
                ariaPressed={preset.modality === 'text' && pricingWindow === 'off-peak'}
                className={`vr-preset-tab ${
                  preset.modality === 'text' && pricingWindow === 'off-peak'
                    ? 'vr-preset-tab--active'
                    : ''
                } ${preset.modality !== 'text' ? 'opacity-50 cursor-not-allowed' : ''}`}
              >
                Off-Peak 할인
              </TooltipButton>
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="ledger-label block">5. 구독 결제 주기</span>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="구독 결제 주기 선택">
              <button
                type="button"
                onClick={() => setBillingPeriod('monthly')}
                aria-pressed={billingPeriod === 'monthly'}
                className={`vr-preset-tab ${
                  billingPeriod === 'monthly' ? 'vr-preset-tab--active' : ''
                }`}
              >
                월간 결제
              </button>
              <button
                type="button"
                onClick={() => setBillingPeriod('annual')}
                aria-pressed={billingPeriod === 'annual'}
                className={`vr-preset-tab ${
                  billingPeriod === 'annual' ? 'vr-preset-tab--active' : ''
                }`}
              >
                연간 결제
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="breakeven-context-input" className="ledger-label block">
              6. 프롬프트 길이 (장문 구간)
            </label>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="프롬프트 컨텍스트 길이 선택">
              <button
                type="button"
                onClick={() => handlePromptPreset(null)}
                aria-pressed={promptContextTokens === null}
                className={`vr-tier-chip ${
                  promptContextTokens === null ? 'vr-tier-chip--active' : ''
                }`}
              >
                프리셋 기본
              </button>
              <button
                type="button"
                onClick={() => handlePromptPreset(250_000)}
                aria-pressed={promptContextTokens === 250_000}
                className={`vr-tier-chip ${
                  promptContextTokens === 250_000 ? 'vr-tier-chip--active' : ''
                }`}
              >
                250K
              </button>
              <button
                type="button"
                onClick={() => handlePromptPreset(300_000)}
                aria-pressed={promptContextTokens === 300_000}
                className={`vr-tier-chip ${
                  promptContextTokens === 300_000 ? 'vr-tier-chip--active' : ''
                }`}
              >
                300K
              </button>
              {!compactPreview && (
                <input
                  id="breakeven-context-input"
                  type="number"
                  min={1000}
                  max={2000000}
                  step={10000}
                  placeholder="직접 입력"
                  value={customContextInput}
                  onChange={(e) => handleCustomContextChange(e.target.value)}
                  className="vr-input w-24 rounded-btn px-2 py-1 text-right tnum text-xs focus:border-primary"
                />
              )}
            </div>
          </div>
        </div>

        <div
          className="pt-4 border-t border-hairline space-y-3"
          data-breakeven-advanced-scenarios
        >
          <span className="ledger-label block">7. 고급 시나리오 (캐시 적중률 · 팀 좌석)</span>
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <div className="lg:col-span-6 space-y-2">
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="캐시 적중률 시나리오 선택">
                <button
                  type="button"
                  onClick={() => setCacheScenarioPercent(null)}
                  aria-pressed={cacheScenarioPercent === null}
                  disabled={preset.modality !== 'text'}
                  className={`vr-tier-chip ${cacheScenarioPercent === null ? 'vr-tier-chip--active' : ''}`}
                >
                  프리셋 기본 캐시
                </button>
                {[0, 50, 75, 90].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => setCacheScenarioPercent(pct)}
                    aria-pressed={cacheScenarioPercent === pct}
                    disabled={preset.modality !== 'text'}
                    className={`vr-tier-chip ${cacheScenarioPercent === pct ? 'vr-tier-chip--active' : ''}`}
                  >
                    캐시 {pct}%
                  </button>
                ))}
              </div>
              <p className="text-xs text-ink-variant leading-relaxed">
                캐시 적중률 시나리오는 프리셋의 입력+캐시 토큰 합을 기준으로 캐시 비율만 재분배하는 가정입니다
                {preset.modality !== 'text' ? ' (비텍스트 모달리티에는 적용되지 않음)' : ''}.
              </p>
            </div>
            <div className="lg:col-span-6 space-y-2">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <label className="flex flex-col gap-1 text-xs text-ink-variant">
                  <span>팀 좌석</span>
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    value={teamSeats}
                    onChange={(e) => {
                      const parsed = Number(e.target.value);
                      if (Number.isFinite(parsed)) setTeamSeats(Math.max(1, Math.min(1000, Math.round(parsed))));
                    }}
                    aria-label="팀 좌석 수"
                    className="vr-input rounded-btn px-2 py-1 text-right tnum text-xs"
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs text-ink-variant">
                  <span>활성률 %</span>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={teamActivePercent}
                    onChange={(e) => {
                      const parsed = Number(e.target.value);
                      if (Number.isFinite(parsed)) setTeamActivePercent(Math.max(0, Math.min(100, parsed)));
                    }}
                    aria-label="활성 좌석 비율"
                    className="vr-input rounded-btn px-2 py-1 text-right tnum text-xs"
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs text-ink-variant">
                  <span>피크 태스크/시</span>
                  <input
                    type="number"
                    min={0}
                    max={600}
                    value={teamPeakTasksPerHour}
                    onChange={(e) => {
                      const parsed = Number(e.target.value);
                      if (Number.isFinite(parsed)) setTeamPeakTasksPerHour(Math.max(0, parsed));
                    }}
                    aria-label="활성 인원당 시간당 피크 태스크 수"
                    className="vr-input rounded-btn px-2 py-1 text-right tnum text-xs"
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs text-ink-variant">
                  <span>창당 태스크(선택)</span>
                  <input
                    type="number"
                    min={1}
                    max={100000}
                    placeholder="미공개"
                    value={teamTasksPerWindow}
                    onChange={(e) => setTeamTasksPerWindow(e.target.value)}
                    aria-label="5시간 창당 공개 태스크 수 (미공개 시 비움)"
                    className="vr-input rounded-btn px-2 py-1 text-right tnum text-xs"
                  />
                </label>
              </div>
              <p className="tnum text-xs text-ink-variant leading-relaxed" data-team-scenario-result>
                월 환산 작업 {Math.round(teamScenario.monthlyTasks).toLocaleString('en-US')}회 ·
                피크 {teamScenario.peakTasksPerWindow.toLocaleString('en-US')}건/5시간 ·
                필요 구독 {teamScenario.totalSubscriptions.toLocaleString('en-US')}개 (
                {formatMonthlyUsd(teamScenario.monthlySubscriptionCostUsd)}/월) ·
                API {teamScenario.apiMonthlyCostUsd === null ? '미공개' : `${formatMonthlyUsd(teamScenario.apiMonthlyCostUsd)}/월`}
                {teamScenario.subscriptionCheaper === null
                  ? ''
                  : teamScenario.subscriptionCheaper
                    ? ' → 구독이 유리'
                    : ' → API가 유리'}
              </p>
              <p className="text-xs text-ink-variant leading-relaxed">
                창당 공개 태스크 수를 비우면 한도 상한을 지어내지 않고 활성 좌석 1인당 1구독으로 계산합니다.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* High-Clarity Instant Verdict Summary Banner */}
      <section
        aria-label="손익분기 판정 요약"
        className={`rounded-card border p-5 sm:p-6 space-y-4 ${
          allIncludedInfeasible
            ? 'bg-caution-bg border-caution-border'
            : overallVerdict === 'subscription-cheaper'
              ? 'bg-signal-tint border-caution-border'
              : overallVerdict === 'api-cheaper'
                ? 'bg-accent-tint border-accent/30'
                : 'bg-stone-low border-hairline'
        }`}
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
          <div className="lg:col-span-8 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              {allIncludedInfeasible ? (
                <AlertTriangle className="h-4 w-4 text-caution-ink" aria-hidden="true" />
              ) : overallVerdict === null || overallVerdict === 'cost-parity' ? (
                <Info className="h-4 w-4 text-ink-variant" aria-hidden="true" />
              ) : (
                <CheckCircle2
                  className={`h-4 w-4 ${
                    overallVerdict === 'api-cheaper' ? 'text-accent-ink' : 'text-primary'
                  }`}
                  aria-hidden="true"
                />
              )}
              <span
                className={`tnum text-xs font-semibold uppercase tracking-wider ${
                  allIncludedInfeasible
                    ? 'text-caution-ink'
                    : overallVerdict === 'subscription-cheaper'
                      ? 'text-primary'
                      : overallVerdict === 'api-cheaper'
                        ? 'text-accent-ink'
                        : 'text-ink-variant'
                }`}
              >
                INSTANT VERDICT · 손익분기 판정
              </span>
              {verdict.infeasibleCount > 0 && (
                <span className="vr-badge vr-badge--caution">
                  토큰 한도 초과 {verdict.infeasibleCount}개 제외
                </span>
              )}
              {verdict.cheapestCmp?.rankability === 'unranked' && (
                <span className="vr-badge vr-badge--outline" data-not-ranked>
                  요청 단가 순위 산정 불가
                </span>
              )}
              {verdict.cheapestCmp?.rankability === 'benchmark-only' && (
                <span className="vr-badge vr-badge--soft" data-benchmark-only>
                  벤치마크 추정만 가능
                </span>
              )}
              {executionMode === 'batch' && (
                <span className="vr-badge vr-badge--accent">배치 할인 적용</span>
              )}
              {billingPeriod === 'annual' && (
                <span className="vr-badge vr-badge--signal">
                  {planPriceInfo.usedAnnualRate ? '연간 요금 적용' : '연간 미공개 · 월간 폴백'}
                </span>
              )}
            </div>

            <h2
              className={`text-xl sm:text-2xl font-semibold tracking-[-0.02em] ${
                allIncludedInfeasible
                  ? 'text-carbon'
                  : overallVerdict === 'api-cheaper'
                    ? 'text-accent-ink'
                    : 'text-carbon'
              }`}
            >
              {verdictHeadline}
            </h2>

            <p
              className={`text-sm ${
                allIncludedInfeasible
                  ? 'text-caution-ink leading-relaxed'
                  : overallVerdict === 'api-cheaper'
                    ? 'text-accent-ink'
                    : overallVerdict === 'subscription-cheaper'
                      ? 'text-carbon/85'
                      : 'text-ink-variant'
              }`}
            >
              {!hasIncludedModels || allIncludedInfeasible ? (
                verdictDetailText
              ) : (
                <>
                  {comparePlan.name} {verdict.infeasibleCount > 0 ? '실행 가능 ' : ''}포함 모델{' '}
                  {verdict.pricedCount}개 중{' '}
                  <strong className="font-semibold text-carbon">{verdict.apiCheaperCount}개 모델</strong>이 API 종량제 유리,{' '}
                  <strong className="font-semibold text-carbon">{verdict.subCheaperCount}개 모델</strong>이 구독 플랜 유리
                  {verdict.parityCount > 0 && (
                    <>
                      , <strong className="font-semibold text-carbon">{verdict.parityCount}개 모델</strong>이 비용 동일
                    </>
                  )}
                  {verdict.infeasibleCount > 0
                    ? ` (한도 초과 ${verdict.infeasibleCount}개 제외)`
                    : ''}
                  {verdict.undisclosedCount > 0 ? ` (미공개 ${verdict.undisclosedCount}개 별도 표기)` : ''}
                  {verdict.longContextUndisclosedCount > 0
                    ? ` · 장문 할증 미공개 ${verdict.longContextUndisclosedCount}개`
                    : ''}
                </>
              )}
            </p>

            {verdictSentence && (
              <p className="text-xs text-ink-variant leading-relaxed" data-verdict-sentence>
                {verdictSentence}
              </p>
            )}

            {verdict.cheapestCmp && verdict.cheapestCmp.effectiveMonthlyCapacity !== null && (
              <p className="text-xs text-accent-ink leading-relaxed" data-quota-capacity-line>
                공개 쿼터 창 환산: {comparePlan.name} 월 약 {formatCapacityValue(verdict.cheapestCmp.effectiveMonthlyCapacity)}
                {verdict.cheapestCmp.bindingWindow
                  ? ` · 병목 창: ${QUOTA_WINDOW_LABELS[verdict.cheapestCmp.bindingWindow] ?? verdict.cheapestCmp.bindingWindow}`
                  : ''}
                {verdict.cheapestCmp.quotaBasis === 'estimated' ? ' · 일부 추정 포함' : ''}
              </p>
            )}

            {allIncludedInfeasible && (
              <div className="flex flex-wrap items-center gap-2.5 pt-2">
                {promptContextTokens !== null && (
                  <button
                    type="button"
                    onClick={() => handlePromptPreset(null)}
                    className="vr-btn-sm bg-caution-ink text-paper hover:bg-carbon px-3.5 py-2"
                  >
                    프리셋 기본으로 복원
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleCompareOtherPlans}
                  className="vr-btn-sm bg-paper text-caution-ink border border-caution-border hover:bg-stone-low px-3.5 py-2"
                >
                  다른 구독 플랜 비교
                </button>
              </div>
            )}
          </div>

          <div
            className={`lg:col-span-4 grid grid-cols-2 gap-3 rounded-btn border bg-paper p-4 ${
              allIncludedInfeasible ? 'border-caution-border/50' : 'border-hairline'
            }`}
          >
            {allIncludedInfeasible ? (
              <div className="flex flex-col gap-0.5 min-w-0">
                <span className="tnum text-xs text-ink-variant">실행 가능 포함 모델</span>
                <span className="tnum text-lg font-semibold text-caution-ink">
                  0 / {rowsWithComparison.length}개
                </span>
                <span className="tnum text-xs text-caution-ink truncate">
                  한도 초과 {verdict.infeasibleCount}개
                </span>
              </div>
            ) : (
              <div className="flex flex-col gap-0.5 min-w-0">
                <span className="tnum text-xs text-ink-variant">최저가 포함 API 월 비용</span>
                <span className="tnum text-lg font-semibold text-accent">
                  {!hasIncludedModels
                    ? '—'
                    : verdict.cheapest?.monthlyApiUsd !== null &&
                        verdict.cheapest?.monthlyApiUsd !== undefined
                      ? formatMonthlyUsd(verdict.cheapest.monthlyApiUsd)
                      : '미공개'}
                </span>
                <span className="tnum text-xs text-ink-variant truncate">
                  {verdict.cheapest?.modelName ?? '—'}
                </span>
              </div>
            )}
            <div className="flex flex-col gap-0.5 border-l border-hairline pl-3 min-w-0">
              <span className="tnum text-xs text-ink-variant">
                {planPriceInfo.usedAnnualRate ? '선택 구독 (연간 월 환산)' : '선택 구독 기본 요금'}
              </span>
              <span className="tnum text-lg font-semibold text-carbon">
                {formatMonthlyUsd(planPriceInfo.baseMonthlyPriceUsd)}
              </span>
              <span className="tnum text-xs text-ink-variant truncate">
                {comparePlan.monthlyCreditAllowanceUsd !== null
                  ? `크레딧 $${comparePlan.monthlyCreditAllowanceUsd} 포함`
                  : comparePlan.name}
              </span>
            </div>
          </div>

          <LiveStatus
            message={verdictAnnouncement}
            debounceMs={300}
            visuallyHidden
            announceOnMount={false}
          />
        </div>

        {/* Quota / Credit-cap / Long-context warning strip */}
        {!allIncludedInfeasible && quotaBannerMessage && (
          <div className="flex items-start gap-2 rounded-btn border border-caution-border bg-caution-bg/85 px-3.5 py-2.5 text-xs text-caution-ink">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <p className="leading-relaxed">{quotaBannerMessage}</p>
          </div>
        )}
      </section>

      {/* Breakeven Comparison Table */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-lg font-semibold tracking-[-0.01em] text-carbon">
              모델별 손익분기 비교표
            </h3>
            <span className="vr-badge vr-badge--soft">
              {comparePlan.name} 포함 모델 {rowsWithComparison.length}개 기준
            </span>
          </div>
          <span className="tnum text-xs text-ink-variant">
            {preset.modality === 'text'
              ? `${preset.label} (입력 ${effectiveTask.inputTokens.toLocaleString()} / 캐시 ${effectiveTask.cachedInputTokens.toLocaleString()} / 출력 ${effectiveTask.outputTokens.toLocaleString()})`
              : `${preset.label} (${presetModalityLabel})`}
          </span>
        </div>

        {!hasIncludedModels ? (
          <div
            role="status"
            className="surface-frame p-6 sm:p-8 text-center space-y-3"
          >
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full border border-hairline bg-stone-low text-ink-variant">
              <Info className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="space-y-1 max-w-lg mx-auto">
              <h4 className="text-base font-semibold text-carbon">
                {comparePlan.name}에 {preset.label}({presetModalityLabel}) 포함 모델이 없습니다
              </h4>
              <p className="text-sm text-ink-variant leading-relaxed">
                선택한 구독 플랜은 현재 작업 모달리티({presetModalityLabel}) 모델을 포함하지 않습니다.
                작업별 API 최저가 리더보드에서 지원 모델을 확인하거나 다른 구독 플랜을 비교해 보세요.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              <a href="/#leaderboard" className="vr-btn-primary text-xs px-4 py-2">
                <span>타사 API 최저가 리더보드 보기</span>
                <span aria-hidden="true">→</span>
              </a>
              <a href="/plans" className="vr-btn-secondary text-xs px-4 py-2">
                <span>다른 구독 플랜 살펴보기</span>
              </a>
            </div>
          </div>
        ) : (
          <>
            <div tabIndex={0} role="region" aria-labelledby="breakeven-caption" className="ledger-table-region">
              <table
                className="ledger-table ledger-table-stacked ledger-table-stacked--span-pairs"
                style={
                  {
                    '--label-1': '"1회당 비용"',
                    '--label-2': '"월 API 예상액"',
                    '--label-3': '"손익분기 · 한도"',
                    '--label-4': '"구독 실질 · 차액"',
                    '--label-5': '"판정"',
                  } as React.CSSProperties
                }
              >
                <caption id="breakeven-caption" className="sr-only">
                  {comparePlan.name} 포함 모델별 월간 API 종량제 예상액과 구독 플랜 실질 비용 및 손익분기 비교표
                </caption>
                <thead>
                  <tr className="border-b border-hairline text-left">
                    <th scope="col" className="px-4 py-3 ledger-label">모델 · 제공사</th>
                    <th scope="col" className="px-4 py-3 ledger-label text-right">1회당 비용</th>
                    <th scope="col" className="px-4 py-3 ledger-label text-right">월 API 예상액</th>
                    <th scope="col" className="px-4 py-3 ledger-label text-right">손익분기 · 한도</th>
                    <th scope="col" className="px-4 py-3 ledger-label text-right">구독 실질 · 차액</th>
                    <th scope="col" className="px-4 py-3 ledger-label text-right">판정</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {visibleRows.map(({ row, cmp }) => {
                    const diff =
                      row.monthlyApiUsd !== null
                        ? row.monthlyApiUsd - cmp.effectiveMonthlyPlanUsd
                        : null;

                    return (
                      <tr key={row.modelId} className="vr-row">
                        <th scope="row" className="px-4 py-3.5 text-left font-medium text-carbon">
                          <div className="flex items-center gap-2">
                            <ModelLogo
                              model={{
                                id: row.modelId,
                                name: row.modelName,
                                provider: row.provider,
                              }}
                              size="sm"
                              boxed
                            />
                            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <a
                              href={`/models/${row.modelId}`}
                              className="vr-model-inline-link"
                            >
                              {row.modelName}
                            </a>
                            <span className="tnum text-xs font-normal text-ink-variant">
                              · {row.provider}
                            </span>
                            {row.appliedBatchDiscountPercent !== null && (
                              <span className="vr-badge vr-badge--accent">
                                배치 -{row.appliedBatchDiscountPercent}%
                              </span>
                            )}
                            {row.appliedOffPeak && (
                              <InfoTooltip
                                content={
                                  modelById.get(row.modelId)?.officialPricing.offPeakPricing
                                    ?.windowUtc ?? 'Off-Peak UTC 할인 적용'
                                }
                                ariaLabel={`${row.modelName} Off-Peak UTC 할인 시간대 안내`}
                                className="vr-badge vr-badge--accent vr-badge-btn vr-badge--interactive"
                              >
                                Off-Peak
                                {row.appliedOffPeakDiscountPercent !== null
                                  ? ` -${row.appliedOffPeakDiscountPercent}%`
                                  : ''}
                              </InfoTooltip>
                            )}
                            {row.appliedLongContext && (
                              <span className="vr-badge vr-badge--signal">장문 할증</span>
                            )}
                            {row.longContextRatesUndisclosed && (
                              <span className="vr-badge vr-badge--caution">장문 할증 미공개</span>
                            )}
                            {row.exceedsContextWindow && (
                              <span className="vr-badge vr-badge--caution">컨텍스트 초과</span>
                            )}
                            {row.exceedsMaxOutput && (
                              <span className="vr-badge vr-badge--caution">출력 한도 초과</span>
                            )}
                            </div>
                          </div>
                        </th>
                        <td data-col="1" className="px-4 py-3.5 text-right tnum text-xs text-carbon whitespace-nowrap">
                          {row.costPerTask === null ? (
                            <span className="text-caution-ink">미공개</span>
                          ) : (
                            formatUsdRate(row.costPerTask)
                          )}
                        </td>
                        <td data-col="2" className="px-4 py-3.5 text-right tnum text-sm font-semibold text-carbon whitespace-nowrap">
                          {row.monthlyApiUsd === null ? '—' : formatMonthlyUsd(row.monthlyApiUsd)}
                        </td>
                        <td data-col="3" data-span="full" className="px-4 py-3.5 text-right tnum text-xs text-ink-variant">
                          {!row.isFeasible ? (
                            '—'
                          ) : (
                            <>
                              <div>
                                {cmp.breakevenRunsPerMonth === null
                                  ? cmp.isIncluded && row.costPerTask !== null && row.costPerTask > 0
                                    ? '손익분기 불가'
                                    : '—'
                                  : `${Math.round(cmp.breakevenRunsPerMonth).toLocaleString()}회/월`}
                              </div>
                              {cmp.capExhaustionRunsPerMonth !== null && (
                                <div
                                  className={`text-micro ${
                                    cmp.capExhausted ? 'text-primary font-medium' : 'text-ink-variant'
                                  }`}
                                >
                                  한도 소진 {Math.round(cmp.capExhaustionRunsPerMonth).toLocaleString()}회/월
                                </div>
                              )}
                            </>
                          )}
                        </td>
                        <td data-col="4" data-span="full" className="px-4 py-3.5 text-right tnum text-xs">
                          {!row.isFeasible ? (
                            <span className="text-ink-variant">—</span>
                          ) : (
                            <>
                              <div
                                className={`font-medium ${
                                  diff === null || cmp.costVerdict === 'undisclosed'
                                    ? 'text-ink-variant'
                                    : cmp.costVerdict === 'cost-parity'
                                      ? 'text-carbon'
                                      : cmp.costVerdict === 'subscription-cheaper'
                                        ? 'text-primary'
                                        : 'text-accent'
                                }`}
                              >
                                {diff === null || cmp.costVerdict === 'undisclosed'
                                  ? '—'
                                  : cmp.costVerdict === 'cost-parity'
                                    ? '$0.00 (동일)'
                                    : `${cmp.costVerdict === 'api-cheaper' ? '-' : '+'}${formatMonthlyUsd(Math.abs(diff))}`}
                              </div>
                              {cmp.overageCostUsd > 0 && (
                                <div className="text-micro text-caution-ink">
                                  구독 {formatMonthlyUsd(cmp.effectiveMonthlyPlanUsd)} (+
                                  {formatMonthlyUsd(cmp.overageCostUsd)})
                                </div>
                              )}
                            </>
                          )}
                        </td>
                        <td data-col="5" className="px-4 py-3.5 text-right text-xs whitespace-nowrap">
                          <div className="inline-flex flex-col items-end gap-1">
                            {!row.isFeasible ? (
                              <span className="vr-badge vr-badge--soft">실행 불가</span>
                            ) : row.monthlyApiUsd === null || cmp.costVerdict === 'undisclosed' ? (
                              <span className="vr-badge vr-badge--caution">미공개</span>
                            ) : cmp.costVerdict === 'subscription-cheaper' ? (
                              <PlanChip planId={comparePlan.id} variant="signal">
                                구독 플랜 유리
                                <SrOnlyContext>{`${row.modelName} · ${comparePlan.name}`}</SrOnlyContext>
                              </PlanChip>
                            ) : cmp.costVerdict === 'cost-parity' ? (
                              <span className="vr-badge vr-badge--soft font-semibold">비용 동일</span>
                            ) : (
                              <span className="vr-badge vr-badge--accent">API 종량제 유리</span>
                            )}
                            {row.isFeasible && cmp.capExhausted && (
                              <span className="tnum text-2xs text-caution-ink">크레딧 한도 초과</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {!compactPreview && (
              <PaginationControls
                displayedCount={displayedCount}
                totalCount={rowsWithComparison.length}
                remainingCount={remainingCount}
                pageSize={pageSize}
                onShowMore={showMore}
                onShowAll={showAll}
              />
            )}

            {!compactPreview && (
              <div className="flex items-center justify-end px-0.5">
                <a
                  href="/#leaderboard"
                  className="inline-flex min-h-6 items-center text-xs font-semibold text-accent-ink hover:text-accent hover:underline transition-colors"
                >
                  타사 API 최저가 모델 전체 보기 →
                </a>
              </div>
            )}
          </>
        )}
      </div>

      {compactPreview && rowsWithComparison.length > 6 && (
        <div className="flex justify-end">
          <a href="/calculator" className="vr-btn-primary text-xs px-4 py-2">
            <span>전체 {rowsWithComparison.length}개 모델 계산기 열기 →</span>
          </a>
        </div>
      )}

      {/* Quick Monthly Plan Reference Strip */}
      <section aria-label="빠른 월간 구독 기준선 참고" className="space-y-3">
        <span className="ledger-label block">빠른 구독 기준선 참고</span>
        <ToggleGroup
          aria-label="빠른 월간 구독 기준선 선택"
          className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-4 gap-3"
        >
          {paidPlans.slice(0, compactPreview ? 4 : 8).map((plan) => {
            const selected = plan.id === comparePlan.id;
            const resolved = resolvePlanBaseMonthlyPrice(plan, billingPeriod);
            return (
              <button
                key={plan.id}
                type="button"
                aria-pressed={selected}
                onClick={() => setComparePlanId(plan.id)}
                className={`vr-plan-option ${selected ? 'vr-plan-option--selected' : ''}`}
              >
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold leading-snug text-carbon break-words">
                    {plan.name}
                  </div>
                  <div
                    className={`tnum text-xs leading-snug break-words mt-0.5 ${
                      selected ? 'text-primary font-medium' : 'text-ink-variant'
                    }`}
                  >
                    {selected
                      ? '선택됨'
                      : plan.monthlyCreditAllowanceUsd !== null
                        ? `크레딧 $${plan.monthlyCreditAllowanceUsd}`
                        : plan.vendor}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <span className="tnum text-sm font-semibold text-carbon block">
                    {formatMonthlyUsd(resolved.baseMonthlyPriceUsd)}/월
                  </span>
                  {resolved.usedAnnualRate && (
                    <span className="tnum text-2xs text-accent-ink">연간</span>
                  )}
                </div>
              </button>
            );
          })}
        </ToggleGroup>
      </section>

      <AssumptionsDisclosure
        scope="구독 vs API 손익분기 계산 (포함 모델별 API 종량제 vs 플랜 실질 월비용)"
        latestVerifiedAt={plans.map((p) => p.lastVerifiedAt ?? '').filter(Boolean).sort().at(-1) ?? null}
        recordCount={rowsWithComparison.length}
        undisclosedCount={verdict.undisclosedCount}
        scenario={`${preset.label} · 월 ${monthlyRuns.toLocaleString()}회${cacheScenarioPercent !== null ? ` · 캐시 ${cacheScenarioPercent}%` : ''}${billingPeriod === 'annual' ? ' · 연간 결제' : ' · 월간 결제'}`}
        extra={[
          { label: '판정 기준', value: '월 실질 플랜 비용(기본료+크레딧 초과분) vs 포함 모델 API 월비용, ±$0.005 이내는 동일 비용으로 판정' },
          { label: '롤링 캡', value: '5시간/주간 창의 토큰 상한이 공개되지 않은 플랜은 상한을 지어내지 않고 월정액 기준으로만 비교' },
        ]}
      />
    </div>
  );
}
