import React, { useMemo, useState } from 'react';
import { CheckCircle2, Info } from 'lucide-react';
import type { Model, Plan, TaskPreset } from '../../shared/schema';
import type { BillingMode } from '../../shared/pricing';
import {
  breakevenForPlan,
  estimateModelApi,
  type BreakevenInput,
} from '../../shared/calculator';
import { formatTokenThreshold, formatUsdRate, formatMonthlyUsd } from '../lib/format';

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
  const [billingMode, setBillingMode] = useState<BillingMode>('standard');
  const preset = presets.find((p) => p.id === presetId) ?? presets[0];
  const monthlyRuns = dailyRuns * 30;

  const input: BreakevenInput = useMemo(
    () => ({ preset, monthlyRuns, billingMode }),
    [preset, monthlyRuns, billingMode]
  );

  const rows = useMemo(() => estimateModelApi(models, input), [models, input]);
  const paidPlans = plans.filter((p) => p.status === 'active' && p.monthlyPriceUsd > 0);
  const defaultPlan =
    paidPlans.find((p) => Math.abs(p.monthlyPriceUsd - 20) < 0.001) ?? paidPlans[0];
  const comparePlan =
    plans.find((p) => p.id === comparePlanId && p.monthlyPriceUsd > 0) ?? defaultPlan;

  const verdict = useMemo(() => {
    const priced = rows.filter((r) => r.monthlyApiUsd !== null);
    const undisclosedCount = rows.length - priced.length;
    const cheapest = priced[0] ?? null;
    let apiCheaperCount = 0;
    let subCheaperCount = 0;
    for (const r of priced) {
      if ((r.monthlyApiUsd ?? 0) <= comparePlan.monthlyPriceUsd) {
        apiCheaperCount += 1;
      } else {
        subCheaperCount += 1;
      }
    }
    const bestDiff =
      cheapest && cheapest.monthlyApiUsd !== null
        ? comparePlan.monthlyPriceUsd - cheapest.monthlyApiUsd
        : null;
    return {
      pricedCount: priced.length,
      undisclosedCount,
      cheapest,
      apiCheaperCount,
      subCheaperCount,
      bestDiff,
    };
  }, [rows, comparePlan]);

  const visibleRows = compactPreview ? rows.slice(0, 6) : rows;
  const apiFavoredOverall = verdict.bestDiff === null ? null : verdict.bestDiff >= 0;

  return (
    <div className="space-y-6">
      {/* Structured Interactive Control Deck */}
      <section aria-label="손익분기 계산기 입력" className="surface-frame p-5 sm:p-6 space-y-5">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="ledger-label">1. 작업 유형 선택</span>
            <div className="flex items-center gap-1" role="group" aria-label="API 과금 방식 선택">
              <span className="tnum text-xs text-ink-variant mr-1">과금</span>
              <button
                type="button"
                aria-pressed={billingMode === 'standard'}
                onClick={() => setBillingMode('standard')}
                className={`vr-sort-seg ${billingMode === 'standard' ? 'vr-sort-seg--active' : ''}`}
              >
                표준 API
              </button>
              <button
                type="button"
                aria-pressed={billingMode === 'batch'}
                onClick={() => setBillingMode('batch')}
                className={`vr-sort-seg ${billingMode === 'batch' ? 'vr-sort-seg--active' : ''}`}
              >
                배치 API
              </button>
            </div>
          </div>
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

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-4 border-t border-hairline items-center">
          <div className="lg:col-span-7 space-y-2">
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

          <div className="lg:col-span-5 space-y-2">
            <label htmlFor="breakeven-plan" className="ledger-label block">
              3. 비교 기준 구독 플랜
            </label>
            <select
              id="breakeven-plan"
              value={comparePlanId || defaultPlan.id}
              onChange={(e) => setComparePlanId(e.target.value)}
              className="w-full rounded-[8px] border border-hairline bg-paper px-3 py-2.5 text-sm text-carbon focus:border-primary"
            >
              {paidPlans.map((plan) => (
                <option key={plan.id} value={plan.id}>
                  {plan.vendor} {plan.name} ({formatMonthlyUsd(plan.monthlyPriceUsd)}/월)
                </option>
              ))}
            </select>
          </div>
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
        <div className="lg:col-span-8 space-y-1.5">
          <div className="flex items-center gap-2">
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
              INSTANT VERDICT · 손익분기 판정{billingMode === 'batch' ? ' · 배치 API' : ''}
            </span>
          </div>

          <h2
            className={`text-xl sm:text-2xl font-semibold tracking-[-0.02em] ${
              apiFavoredOverall === false ? 'text-carbon' : 'text-accent-ink'
            }`}
          >
            {verdict.cheapest === null || verdict.bestDiff === null
              ? '공식 단가가 확인된 모델이 없어 손익분기를 산정할 수 없습니다'
              : apiFavoredOverall
                ? `현재 사용량(월 ${monthlyRuns.toLocaleString()}회)에서는 API 종량제가 월 ${formatMonthlyUsd(verdict.bestDiff)} 더 유리합니다`
                : `현재 사용량(월 ${monthlyRuns.toLocaleString()}회)에서는 ${comparePlan.name} 구독이 월 ${formatMonthlyUsd(Math.abs(verdict.bestDiff))} 더 유리합니다`}
          </h2>

          <p
            className={`text-sm ${
              apiFavoredOverall === false ? 'text-carbon/85' : 'text-accent-ink'
            }`}
          >
            단가 확인 모델 {verdict.pricedCount}개 중{' '}
            <strong className="font-semibold">{verdict.apiCheaperCount}개 모델</strong>이 API 종량제 유리,{' '}
            <strong className="font-semibold">{verdict.subCheaperCount}개 모델</strong>이 구독 플랜 유리
            {verdict.undisclosedCount > 0 ? ` (미공개 ${verdict.undisclosedCount}개 제외)` : ''}
          </p>
        </div>

        <div className="lg:col-span-4 grid grid-cols-2 gap-3 rounded-[8px] border border-hairline bg-paper p-4">
          <div className="flex flex-col gap-0.5 min-w-0">
            <span className="tnum text-xs text-ink-variant">최저가 API 월 비용</span>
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
            <span className="tnum text-xs text-ink-variant">선택 구독 월 요금</span>
            <span className="tnum text-lg font-semibold text-carbon">
              {formatMonthlyUsd(comparePlan.monthlyPriceUsd)}
            </span>
            <span className="tnum text-xs text-ink-variant truncate">
              {comparePlan.name}
            </span>
          </div>
        </div>
      </section>

      {/* Breakeven Comparison Table */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
          <h3 className="text-lg font-semibold tracking-[-0.01em] text-carbon">
            모델별 손익분기 비교표
          </h3>
          <span className="tnum text-xs text-ink-variant">
            {preset.label} (입력 {preset.inputTokens.toLocaleString()} / 캐시 {preset.cachedInputTokens.toLocaleString()} / 출력 {preset.outputTokens.toLocaleString()})
          </span>
        </div>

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
                  row.monthlyApiUsd !== null
                    ? row.monthlyApiUsd - comparePlan.monthlyPriceUsd
                    : null;

                return (
                  <tr key={row.modelId} className="vr-row">
                    <th className="px-4 py-3.5 text-left font-medium text-carbon">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-carbon">{row.modelName}</span>
                        <span className="tnum text-xs font-normal text-ink-variant">
                          · {row.provider}
                        </span>
                        {billingMode === 'batch' &&
                          model.officialPricing.batchDiscountPercent !== null &&
                          model.officialPricing.batchDiscountPercent > 0 && (
                            <span className="vr-badge vr-badge--accent text-[10px] py-0 px-1.5 tnum">
                              배치 -{model.officialPricing.batchDiscountPercent}%
                            </span>
                          )}
                        {row.isLongContext && !row.longContextUndisclosed && (
                          <span
                            className="vr-badge vr-badge--signal text-[10px] py-0 px-1.5 tnum"
                            title={`입력 ${formatTokenThreshold(model.officialPricing.longContextThreshold)} 초과 장문 할증 단가 적용`}
                          >
                            장문 할증
                          </span>
                        )}
                      </div>
                    </th>
                    <td data-col="1" className="px-4 py-3.5 text-right tnum text-xs text-carbon">
                      {row.costPerTask === null ? (
                        <span
                          className="text-caution-ink"
                          title={
                            row.longContextUndisclosed
                              ? `장문 컨텍스트(${formatTokenThreshold(model.officialPricing.longContextThreshold)} 초과) 단가 미공개`
                              : '공식 단가 미확인'
                          }
                        >
                          {row.longContextUndisclosed ? '장문 미공개' : '미공개'}
                        </span>
                      ) : (
                        formatUsdRate(row.costPerTask)
                      )}
                    </td>
                    <td data-col="2" className="px-4 py-3.5 text-right tnum text-sm font-semibold text-carbon">
                      {row.monthlyApiUsd === null ? '—' : formatMonthlyUsd(row.monthlyApiUsd)}
                    </td>
                    <td data-col="3" className="px-4 py-3.5 text-right tnum text-xs text-ink-variant">
                      {cmp.breakevenRunsPerMonth === null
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
                      {row.monthlyApiUsd === null ? (
                        <span className="vr-badge vr-badge--caution">
                          {row.longContextUndisclosed ? '장문 미공개' : '미공개'}
                        </span>
                      ) : cmp.subscriptionCheaper ? (
                        <a
                          href={`/plans?open=${encodeURIComponent(comparePlan.id)}`}
                          className="vr-badge vr-badge--signal hover:bg-signal hover:text-carbon transition-colors"
                        >
                          구독 플랜 유리
                        </a>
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
      </div>

      {compactPreview && rows.length > 6 && (
        <div className="flex justify-end">
          <a href="/calculator" className="vr-btn-primary text-xs px-4 py-2">
            <span>전체 {rows.length}개 모델 계산기 열기 →</span>
          </a>
        </div>
      )}

      {/* Quick Monthly Plan Reference Strip */}
      <section aria-label="빠른 월간 구독 기준선 참고" className="space-y-3">
        <span className="ledger-label block">빠른 월간 구독 기준선 참고</span>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          {paidPlans.slice(0, compactPreview ? 4 : 8).map((plan) => {
            const selected = plan.id === comparePlan.id;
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
                <span className="tnum text-sm font-semibold text-carbon shrink-0">
                  {formatMonthlyUsd(plan.monthlyPriceUsd)}/월
                </span>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}
