import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import type { Model, Plan, TaskPreset } from '../../shared/schema';
import {
  breakevenForPlan,
  resolvePlanMonthlyPrice,
  summarizePlanBreakeven,
  type BillingCycle,
  type BreakevenInput,
} from '../../shared/calculator';
import {
  formatUsdRate,
  formatMonthlyUsd,
  OVERAGE_POLICY_LABELS,
  QUOTA_TYPE_LABELS,
} from '../lib/format';

interface SubscriptionBreakevenProps {
  models: Model[];
  plans: Plan[];
  presets: TaskPreset[];
  compactPreview?: boolean;
}

export function SubscriptionBreakeven({
  models,
  plans,
  presets,
  compactPreview = false,
}: SubscriptionBreakevenProps) {
  const [presetId, setPresetId] = useState<string>(presets[0]?.id ?? 'coding');
  const [dailyRuns, setDailyRuns] = useState<number>(10);
  const [comparePlanId, setComparePlanId] = useState<string>('');
  const [billingCycle, setBillingCycle] = useState<BillingCycle>('monthly');
  const [showAllModels, setShowAllModels] = useState<boolean>(false);

  const preset = presets.find((p) => p.id === presetId) ?? presets[0];
  const monthlyRuns = dailyRuns * 30;

  const input: BreakevenInput = useMemo(
    () => ({ preset, monthlyRuns, billingCycle }),
    [preset, monthlyRuns, billingCycle]
  );

  const paidPlans = useMemo(
    () => plans.filter((p) => p.status === 'active' && p.monthlyPriceUsd > 0),
    [plans]
  );
  const defaultPlan =
    paidPlans.find((p) => Math.abs(p.monthlyPriceUsd - 20) < 0.001) ?? paidPlans[0];
  const comparePlan =
    plans.find((p) => p.id === comparePlanId && p.monthlyPriceUsd > 0) ?? defaultPlan;

  const verdict = useMemo(
    () => summarizePlanBreakeven(models, comparePlan, input),
    [models, comparePlan, input]
  );

  const activeRows = showAllModels ? verdict.allRows : verdict.includedRows;
  const visibleRows = compactPreview ? activeRows.slice(0, 6) : activeRows;
  const apiFavoredOverall = verdict.bestDiff === null ? null : verdict.bestDiff >= 0;
  const annualSavingsPercent =
    verdict.usedAnnualPrice && verdict.baseMonthlyPriceUsd > 0
      ? Math.round(
          ((verdict.baseMonthlyPriceUsd - verdict.effectiveMonthlyPriceUsd) /
            verdict.baseMonthlyPriceUsd) *
            100
        )
      : 0;

  return (
    <div className="space-y-6">
      {/* Structured Interactive Control Deck */}
      <section aria-label="손익분기 계산기 입력" className="surface-frame p-5 sm:p-6 space-y-5">
        <div className="space-y-2">
          <span className="ledger-label block">1. 작업 유형 선택</span>
          <div className="flex flex-wrap gap-2" role="group" aria-label="작업 프리셋 선택">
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
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-4 border-t border-hairline items-start">
          <div className="lg:col-span-6 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="breakeven-daily" className="ledger-label">
                2. 하루 작업 횟수
              </label>
              <div className="flex items-baseline gap-2">
                <span className="tnum text-lg font-semibold text-carbon">
                  {dailyRuns}회 / 일
                </span>
                <span className="tnum text-xs font-medium text-primary">
                  (월 {monthlyRuns.toLocaleString()}회)
                </span>
              </div>
            </div>
            <input
              id="breakeven-daily"
              type="range"
              min={1}
              max={200}
              step={1}
              value={dailyRuns}
              onChange={(e) => setDailyRuns(Number(e.target.value))}
              className="ramp-slider"
              aria-label="하루 작업 횟수 슬라이더"
            />
            <div className="flex justify-between tnum text-xs text-ink-variant">
              <span>1회/일 (월 30회)</span>
              <span>프리셋: {preset.label}</span>
              <span>200회/일 (월 6,000회)</span>
            </div>
          </div>

          <div className="lg:col-span-6 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="breakeven-plan" className="ledger-label">
                3. 비교 기준 구독 플랜
              </label>
              <div className="inline-flex" role="group" aria-label="결제 주기 선택">
                <button
                  type="button"
                  onClick={() => setBillingCycle('monthly')}
                  aria-pressed={billingCycle === 'monthly'}
                  className={`vr-sort-seg ${billingCycle === 'monthly' ? 'vr-sort-seg--active' : ''}`}
                >
                  월간 결제
                </button>
                <button
                  type="button"
                  onClick={() => setBillingCycle('annual')}
                  aria-pressed={billingCycle === 'annual'}
                  className={`vr-sort-seg ${billingCycle === 'annual' ? 'vr-sort-seg--active' : ''}`}
                >
                  연간 결제 (월 환산)
                </button>
              </div>
            </div>

            <select
              id="breakeven-plan"
              value={comparePlanId || defaultPlan.id}
              onChange={(e) => setComparePlanId(e.target.value)}
              className="w-full rounded-[8px] border border-hairline bg-paper px-3 py-2.5 text-sm text-carbon focus:border-primary"
            >
              {paidPlans.map((plan) => {
                const price = resolvePlanMonthlyPrice(plan, billingCycle);
                const annualSuffix = price.usedAnnualPrice ? ' · 연간' : '';
                return (
                  <option key={plan.id} value={plan.id}>
                    {plan.vendor} {plan.name} ({formatMonthlyUsd(price.effectiveMonthlyPriceUsd)}/월{annualSuffix})
                  </option>
                );
              })}
            </select>

            {billingCycle === 'annual' && (
              <p
                className={`text-xs leading-relaxed ${
                  verdict.usedAnnualPrice ? 'text-accent-ink font-medium' : 'text-caution-ink'
                }`}
              >
                {verdict.usedAnnualPrice
                  ? `연간 결제 월 환산가 ${formatMonthlyUsd(verdict.effectiveMonthlyPriceUsd)}/월 적용 (월간 ${formatMonthlyUsd(verdict.baseMonthlyPriceUsd)} 대비 ${annualSavingsPercent}% 절감)`
                  : `${comparePlan.name}은(는) 공식 연간 할인 요금이 미공개(또는 미제공)로 월간 요금(${formatMonthlyUsd(verdict.baseMonthlyPriceUsd)}/월) 기준으로 계산합니다.`}
              </p>
            )}
          </div>
        </div>

        {/* Verified Quota & Overage Policy Disclosure */}
        <div
          aria-label="선택 플랜 한도 및 초과 정책"
          className="rounded-[10px] border border-hairline bg-stone-low p-4 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="ledger-label">선택 플랜 한도 · 초과 정책</span>
              <span className="vr-badge vr-badge--outline tnum">
                한도 유형: {QUOTA_TYPE_LABELS[verdict.quotaType]}
              </span>
              <span className="vr-badge vr-badge--outline tnum">
                초과 정책: {OVERAGE_POLICY_LABELS[verdict.overagePolicy]}
              </span>
            </div>
            <span className="tnum text-xs text-ink-variant">
              포함 모델 {comparePlan.includedModelIds.length}개
            </span>
          </div>
          <p className="text-xs sm:text-sm text-carbon leading-relaxed">
            {verdict.quotaSummary ?? '공식 세부 한도 요약이 미공개 상태입니다.'}
          </p>
          {verdict.hasQuotaLimit && (
            <div className="flex items-start gap-2 rounded-[8px] border border-caution-border bg-caution-bg px-3 py-2 text-xs text-caution-ink">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                무제한 플랜이 아니므로 고빈도 실행(월 {monthlyRuns.toLocaleString()}회) 시 공식 사용 한도에 도달할 수 있으며, 구독 유리 판정은 허용 한도 내에서만 유효합니다.
              </span>
            </div>
          )}
        </div>
      </section>

      {/* High-Clarity Instant Verdict Summary Banner */}
      <section
        aria-label="손익분기 판정 요약"
        className={`rounded-[12px] border p-5 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-5 items-center ${
          apiFavoredOverall === false
            ? 'bg-signal-tint border-caution-border'
            : 'bg-accent-tint border-accent/30'
        }`}
      >
        <div className="lg:col-span-8 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            {apiFavoredOverall === null ? (
              <Info className="h-4 w-4 text-ink-variant" aria-hidden="true" />
            ) : (
              <CheckCircle2
                className={`h-4 w-4 ${apiFavoredOverall ? 'text-accent-ink' : 'text-primary'}`}
                aria-hidden="true"
              />
            )}
            <span
              className={`tnum text-xs font-medium uppercase tracking-wider ${
                apiFavoredOverall === false ? 'text-primary' : 'text-accent-ink'
              }`}
            >
              INSTANT VERDICT · 포함 모델 기준 손익분기 판정
            </span>
            {verdict.quotaCaveat && (
              <span className="vr-badge vr-badge--caution">
                한도 조건부 · {QUOTA_TYPE_LABELS[verdict.quotaType]}
              </span>
            )}
          </div>

          <h2
            className={`text-xl sm:text-2xl font-semibold tracking-[-0.02em] ${
              apiFavoredOverall === false ? 'text-carbon' : 'text-accent-ink'
            }`}
          >
            {verdict.includedRows.length === 0
              ? `${comparePlan.name}에 '${preset.label}' 프리셋 대상 포함 모델이 없습니다`
              : verdict.cheapest === null || verdict.bestDiff === null
                ? '포함 모델 중 공식 단가가 확인된 모델이 없어 손익분기를 산정할 수 없습니다'
                : apiFavoredOverall
                  ? `현재 사용량(월 ${monthlyRuns.toLocaleString()}회)에서는 포함 모델 기준 API 종량제가 월 ${formatMonthlyUsd(verdict.bestDiff)} 더 유리합니다`
                  : `현재 사용량(월 ${monthlyRuns.toLocaleString()}회)에서는 ${comparePlan.name} 구독이 월 ${formatMonthlyUsd(Math.abs(verdict.bestDiff))} 더 유리합니다`}
          </h2>

          <p
            className={`text-sm ${
              apiFavoredOverall === false ? 'text-carbon/85' : 'text-accent-ink'
            }`}
          >
            {comparePlan.name} 포함 모델 중 단가 확인 {verdict.pricedCount}개:{' '}
            <strong className="font-semibold">{verdict.apiCheaperCount}개 모델</strong>이 API 종량제 유리,{' '}
            <strong className="font-semibold">{verdict.subCheaperCount}개 모델</strong>이 구독 플랜 유리
            {verdict.includedUndisclosedCount > 0
              ? ` (포함 모델 중 미공개 ${verdict.includedUndisclosedCount}개 제외)`
              : verdict.undisclosedCount > 0
                ? ` (전체 활성 모델 중 단가 미공개 ${verdict.undisclosedCount}개)`
                : ''}
          </p>

          {verdict.quotaCaveat && (
            <p className="text-xs text-caution-ink font-medium">
              ※ 한도 주의: {QUOTA_TYPE_LABELS[verdict.quotaType]} · 초과 시 {OVERAGE_POLICY_LABELS[verdict.overagePolicy]} 정책이 적용되므로 실제 절감액은 한도 소진 전 구간 기준입니다.
            </p>
          )}
        </div>

        <div className="lg:col-span-4 grid grid-cols-2 gap-3 rounded-[8px] border border-hairline bg-paper p-4">
          <div className="flex flex-col gap-0.5 min-w-0">
            <span className="tnum text-xs text-ink-variant">포함 모델 최저 API</span>
            <span className="tnum text-lg font-semibold text-accent">
              {verdict.cheapest?.monthlyApiUsd !== null && verdict.cheapest?.monthlyApiUsd !== undefined
                ? formatMonthlyUsd(verdict.cheapest.monthlyApiUsd)
                : '미공개'}
            </span>
            <span className="tnum text-xs text-ink-variant truncate">
              {verdict.cheapest?.modelName ?? '—'}
            </span>
          </div>
          <div className="flex flex-col gap-0.5 border-l border-hairline pl-3 min-w-0">
            <span className="tnum text-xs text-ink-variant">
              {verdict.usedAnnualPrice ? '선택 구독 (연간 환산)' : '선택 구독 월 요금'}
            </span>
            <span className="tnum text-lg font-semibold text-carbon">
              {formatMonthlyUsd(verdict.effectiveMonthlyPriceUsd)}
            </span>
            <span className="tnum text-xs text-ink-variant truncate">
              {comparePlan.name}
            </span>
          </div>
        </div>
      </section>

      {/* Breakeven Comparison Table */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 px-0.5">
          <div className="space-y-0.5">
            <h3 className="text-lg font-semibold tracking-[-0.01em] text-carbon">
              모델별 손익분기 비교표
            </h3>
            <span className="tnum text-xs text-ink-variant block">
              {preset.label} (입력 {preset.inputTokens.toLocaleString()} / 캐시 {preset.cachedInputTokens.toLocaleString()} / 출력 {preset.outputTokens.toLocaleString()})
            </span>
          </div>

          <div className="inline-flex" role="group" aria-label="비교 모델 범위 선택">
            <button
              type="button"
              onClick={() => setShowAllModels(false)}
              aria-pressed={!showAllModels}
              className={`vr-sort-seg ${!showAllModels ? 'vr-sort-seg--active' : ''}`}
            >
              플랜 포함 모델 ({verdict.includedRows.length})
            </button>
            <button
              type="button"
              onClick={() => setShowAllModels(true)}
              aria-pressed={showAllModels}
              className={`vr-sort-seg ${showAllModels ? 'vr-sort-seg--active' : ''}`}
            >
              전체 활성 모델 ({verdict.allRows.length})
            </button>
          </div>
        </div>

        {visibleRows.length === 0 ? (
          <div className="surface-frame p-6 text-center space-y-3">
            <p className="text-sm text-ink-variant">
              선택한 플랜({comparePlan.name})에 현재 작업 유형({preset.label})에 해당하는 포함 모델이 없습니다.
            </p>
            {verdict.allRows.length > 0 && !showAllModels && (
              <button
                type="button"
                onClick={() => setShowAllModels(true)}
                className="vr-btn-secondary text-xs px-4 py-2"
              >
                전체 활성 모델 {verdict.allRows.length}개 API 비용 보기
              </button>
            )}
          </div>
        ) : (
          <div tabIndex={0} role="region" aria-labelledby="breakeven-caption" className="ledger-table-region">
            <table
              className="ledger-table ledger-table-stacked"
              style={
                {
                  '--label-1': '"작업당 비용"',
                  '--label-2': '"월 API 예상액"',
                  '--label-3': '"손익분기 월 횟수"',
                  '--label-4': '"구독 대비 차액"',
                  '--label-5': '"판정"',
                } as React.CSSProperties
              }
            >
              <caption id="breakeven-caption" className="sr-only">
                모델별 월간 API 종량제 예상액과 구독 플랜 손익분기 비교표
              </caption>
              <thead>
                <tr className="border-b border-hairline text-left">
                  <th className="px-4 py-3 ledger-label">모델 · 제공사</th>
                  <th className="px-4 py-3 ledger-label text-right">1회당 비용</th>
                  <th className="px-4 py-3 ledger-label text-right">월 API 예상액</th>
                  <th className="px-4 py-3 ledger-label text-right">손익분기점 (월)</th>
                  <th className="px-4 py-3 ledger-label text-right">구독 대비 차액</th>
                  <th className="px-4 py-3 ledger-label text-right">판정</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {visibleRows.map((row) => {
                  const model = models.find((m) => m.id === row.modelId);
                  if (!model) return null;
                  const cmp = breakevenForPlan(model, comparePlan, input);
                  const diff =
                    cmp.isIncluded && row.monthlyApiUsd !== null
                      ? row.monthlyApiUsd - cmp.monthlyPriceUsd
                      : null;

                  return (
                    <tr
                      key={row.modelId}
                      className={`vr-row ${showAllModels && !cmp.isIncluded ? 'opacity-80' : ''}`}
                    >
                      <th className="px-4 py-3.5 text-left font-medium text-carbon">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-carbon">{row.modelName}</span>
                          <span className="tnum text-xs font-normal text-ink-variant">
                            · {row.provider}
                          </span>
                          {showAllModels && cmp.isIncluded && (
                            <span className="vr-badge vr-badge--accent text-[11px]">포함</span>
                          )}
                        </div>
                      </th>
                      <td data-col="1" className="px-4 py-3.5 text-right tnum text-xs text-carbon">
                        {row.costPerTask === null ? (
                          <span className="text-caution-ink">미공개</span>
                        ) : (
                          formatUsdRate(row.costPerTask)
                        )}
                      </td>
                      <td data-col="2" className="px-4 py-3.5 text-right tnum text-sm font-semibold text-carbon">
                        {row.monthlyApiUsd === null ? '—' : formatMonthlyUsd(row.monthlyApiUsd)}
                      </td>
                      <td data-col="3" className="px-4 py-3.5 text-right tnum text-xs text-ink-variant">
                        {!cmp.isIncluded || cmp.breakevenRunsPerMonth === null
                          ? '—'
                          : `${Math.round(cmp.breakevenRunsPerMonth).toLocaleString()}회/월`}
                      </td>
                      <td
                        data-col="4"
                        className={`px-4 py-3.5 text-right tnum text-xs font-medium ${
                          diff === null
                            ? 'text-ink-variant'
                            : diff <= 0
                              ? 'text-accent'
                              : 'text-primary'
                        }`}
                      >
                        {diff === null
                          ? '—'
                          : `${diff <= 0 ? '-' : '+'}${formatMonthlyUsd(Math.abs(diff))}`}
                      </td>
                      <td data-col="5" className="px-4 py-3.5 text-right text-xs whitespace-nowrap">
                        {!cmp.isIncluded ? (
                          <span className="vr-badge vr-badge--soft">플랜 미포함</span>
                        ) : row.monthlyApiUsd === null ? (
                          <span className="vr-badge vr-badge--caution">미공개</span>
                        ) : cmp.subscriptionCheaper ? (
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            <a
                              href={`/plans?open=${encodeURIComponent(comparePlan.id)}`}
                              className="vr-badge vr-badge--signal hover:bg-signal hover:text-carbon transition-colors"
                            >
                              구독 플랜 유리
                            </a>
                            {cmp.quotaCaveat && (
                              <span
                                className="vr-badge vr-badge--caution"
                                title={`${QUOTA_TYPE_LABELS[cmp.quotaType]} · ${OVERAGE_POLICY_LABELS[cmp.overagePolicy]}`}
                              >
                                한도 주의
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="vr-badge vr-badge--accent">API 종량제 유리</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {compactPreview && verdict.allRows.length > visibleRows.length && (
        <div className="flex justify-end">
          <a href="/calculator" className="vr-btn-primary text-xs px-4 py-2">
            <span>전체 {verdict.allRows.length}개 모델 계산기 열기 →</span>
          </a>
        </div>
      )}

      {/* Quick Monthly Plan Reference Strip */}
      <section aria-label="빠른 월간 구독 기준선 참고" className="space-y-3">
        <span className="ledger-label block">빠른 월간 구독 기준선 참고</span>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          {paidPlans.slice(0, compactPreview ? 4 : 8).map((plan) => {
            const selected = plan.id === comparePlan.id;
            const price = resolvePlanMonthlyPrice(plan, billingCycle);
            return (
              <button
                key={plan.id}
                type="button"
                onClick={() => setComparePlanId(plan.id)}
                className={`cursor-pointer rounded-[12px] p-4 flex items-center justify-between gap-2 text-left transition-colors ${
                  selected
                    ? 'bg-paper border-2 border-primary'
                    : 'bg-paper border border-hairline hover:border-outline-strong'
                }`}
              >
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-carbon truncate">{plan.name}</div>
                  <div className={`tnum text-xs ${selected ? 'text-primary font-medium' : 'text-ink-variant'}`}>
                    {selected ? '선택됨' : plan.vendor}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <span className="tnum text-sm font-semibold text-carbon block">
                    {formatMonthlyUsd(price.effectiveMonthlyPriceUsd)}/월
                  </span>
                  {price.usedAnnualPrice && (
                    <span className="tnum text-[11px] text-accent-ink">연간 할인</span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}
