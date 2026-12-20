import React, { useMemo, useState } from 'react';
import { CheckCircle2, Info } from 'lucide-react';
import type { Model, Plan, TaskPreset } from '../../shared/schema';
import {
  breakevenForPlan,
  estimateModelApi,
  type BreakevenInput,
} from '../../shared/calculator';
import { formatUsdRate, formatMonthlyUsd } from '../lib/format';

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
  const preset = presets.find((p) => p.id === presetId) ?? presets[0];
  const monthlyRuns = dailyRuns * 30;

  const input: BreakevenInput = useMemo(
    () => ({ preset, monthlyRuns }),
    [preset, monthlyRuns]
  );

  const paidPlans = useMemo(
    () => plans.filter((p) => p.status === 'active' && p.monthlyPriceUsd > 0),
    [plans]
  );
  const defaultPlan =
    paidPlans.find((p) => Math.abs(p.monthlyPriceUsd - 20) < 0.001) ?? paidPlans[0];
  const comparePlan =
    plans.find((p) => p.id === comparePlanId && p.monthlyPriceUsd > 0) ?? defaultPlan;

  const { includedModels, otherModels } = useMemo(() => {
    const includedSet = new Set(comparePlan.includedModelIds);
    const included: Model[] = [];
    const other: Model[] = [];
    for (const m of models) {
      if (m.status !== 'active') continue;
      if (includedSet.has(m.id)) {
        included.push(m);
      } else {
        other.push(m);
      }
    }
    return { includedModels: included, otherModels: other };
  }, [models, comparePlan]);

  const includedRows = useMemo(
    () => estimateModelApi(includedModels, input),
    [includedModels, input]
  );
  const otherRows = useMemo(
    () => estimateModelApi(otherModels, input),
    [otherModels, input]
  );

  const verdict = useMemo(() => {
    const priced = includedRows.filter((r) => r.monthlyApiUsd !== null);
    const undisclosedCount = includedRows.length - priced.length;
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
      includedCount: includedRows.length,
      pricedCount: priced.length,
      undisclosedCount,
      cheapest,
      apiCheaperCount,
      subCheaperCount,
      bestDiff,
    };
  }, [includedRows, comparePlan]);

  const visibleIncludedRows = compactPreview ? includedRows.slice(0, 6) : includedRows;
  const totalActivePresetRows = includedRows.length + otherRows.length;
  const apiFavoredOverall = verdict.bestDiff === null ? null : verdict.bestDiff >= 0;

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
          apiFavoredOverall === null
            ? 'bg-stone-low border-hairline'
            : apiFavoredOverall === false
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
                apiFavoredOverall === null
                  ? 'text-ink-variant'
                  : apiFavoredOverall === false
                    ? 'text-primary'
                    : 'text-accent-ink'
              }`}
            >
              INSTANT VERDICT · 손익분기 판정
            </span>
          </div>

          <h2
            className={`text-xl sm:text-2xl font-semibold tracking-[-0.02em] ${
              apiFavoredOverall === null
                ? 'text-carbon'
                : apiFavoredOverall === false
                  ? 'text-carbon'
                  : 'text-accent-ink'
            }`}
          >
            {verdict.includedCount === 0
              ? `${comparePlan.name}에 포함된 ${preset.label} 모델이 없어 손익분기를 산정할 수 없습니다`
              : verdict.cheapest === null || verdict.bestDiff === null
                ? `${comparePlan.name} 포함 모델 중 공식 단가가 확인된 모델이 없어 손익분기를 산정할 수 없습니다`
                : apiFavoredOverall
                  ? `현재 사용량(월 ${monthlyRuns.toLocaleString()}회)에서는 API 종량제가 월 ${formatMonthlyUsd(verdict.bestDiff)} 더 유리합니다`
                  : `현재 사용량(월 ${monthlyRuns.toLocaleString()}회)에서는 ${comparePlan.name} 구독이 월 ${formatMonthlyUsd(Math.abs(verdict.bestDiff))} 더 유리합니다`}
          </h2>

          <p
            className={`text-sm ${
              apiFavoredOverall === null
                ? 'text-ink-variant'
                : apiFavoredOverall === false
                  ? 'text-carbon/85'
                  : 'text-accent-ink'
            }`}
          >
            {verdict.includedCount === 0 ? (
              <>
                선택한 구독 플랜({comparePlan.vendor} {comparePlan.name})은{' '}
                <strong className="font-semibold text-carbon">{preset.label}</strong> 작업 유형의 모델을 포함하지 않습니다. 다른 작업 유형이나 구독 플랜을 선택해 보세요.
              </>
            ) : (
              <>
                {comparePlan.name} 포함 모델 중 단가 확인 {verdict.pricedCount}개 기준 —{' '}
                <strong className="font-semibold">{verdict.apiCheaperCount}개 모델</strong>이 API 종량제 유리,{' '}
                <strong className="font-semibold">{verdict.subCheaperCount}개 모델</strong>이 구독 플랜 유리
                {verdict.undisclosedCount > 0 ? ` (미공개 ${verdict.undisclosedCount}개 제외)` : ''}
              </>
            )}
          </p>
        </div>

        <div className="lg:col-span-4 grid grid-cols-2 gap-3 rounded-[8px] border border-hairline bg-paper p-4">
          <div className="flex flex-col gap-0.5 min-w-0">
            <span className="tnum text-xs text-ink-variant">포함 모델 최저 API</span>
            <span className="tnum text-lg font-semibold text-accent">
              {verdict.includedCount === 0
                ? '—'
                : verdict.cheapest?.monthlyApiUsd !== null && verdict.cheapest?.monthlyApiUsd !== undefined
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

      {/* Breakeven Comparison Table (Scoped to Plan Included Models) */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
          <div className="flex flex-wrap items-baseline gap-2">
            <h3 className="text-lg font-semibold tracking-[-0.01em] text-carbon">
              {comparePlan.name} 포함 모델 손익분기 비교표
            </h3>
            <span className="tnum text-xs font-medium text-primary">
              포함 {includedRows.length}개
            </span>
          </div>
          <span className="tnum text-xs text-ink-variant">
            {preset.label} (입력 {preset.inputTokens.toLocaleString()} / 캐시 {preset.cachedInputTokens.toLocaleString()} / 출력 {preset.outputTokens.toLocaleString()})
          </span>
        </div>

        {visibleIncludedRows.length === 0 ? (
          <div className="surface-frame p-6 text-sm text-ink-variant flex items-start gap-3">
            <Info className="h-4 w-4 text-ink-variant shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-semibold text-carbon">
                {comparePlan.vendor} {comparePlan.name} 플랜에 포함된 {preset.label} 모델이 없습니다.
              </p>
              <p>
                구독 손익분기 판정은 선택한 플랜에 실제로 포함된 모델만 대상으로 계산됩니다.
                {!compactPreview && otherRows.length > 0
                  ? ` 아래 API 종량제 참고표에서 ${preset.label} 모델 ${otherRows.length}개의 월 API 예상액을 확인할 수 있습니다.`
                  : ''}
              </p>
            </div>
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
                {comparePlan.name} 포함 모델별 월간 API 종량제 예상액과 구독 플랜 손익분기 비교표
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
                {visibleIncludedRows.map((row) => {
                  const model = includedModels.find((m) => m.id === row.modelId);
                  if (!model) return null;
                  const cmp = breakevenForPlan(model, comparePlan, input);
                  const diff =
                    row.monthlyApiUsd !== null
                      ? row.monthlyApiUsd - comparePlan.monthlyPriceUsd
                      : null;

                  return (
                    <tr key={row.modelId} className="vr-row">
                      <th className="px-4 py-3.5 text-left font-medium text-carbon">
                        <span className="font-semibold text-carbon">{row.modelName}</span>
                        <span className="ml-1.5 tnum text-xs font-normal text-ink-variant">
                          · {row.provider}
                        </span>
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
                          <span className="vr-badge vr-badge--caution">미공개</span>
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
        )}
      </div>

      {compactPreview && (includedRows.length > 6 || otherRows.length > 0) && (
        <div className="flex justify-end">
          <a href="/calculator" className="vr-btn-primary text-xs px-4 py-2">
            <span>전체 {totalActivePresetRows}개 모델 계산기 열기 →</span>
          </a>
        </div>
      )}

      {/* Separate API-Only Reference Section for Non-Included Active Models */}
      {!compactPreview && otherRows.length > 0 && (
        <section aria-label="미포함 모델 API 종량제 참고" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
            <div className="flex flex-wrap items-baseline gap-2">
              <h3 className="text-base font-semibold tracking-[-0.01em] text-carbon">
                기타 모델 API 종량제 참고
              </h3>
              <span className="tnum text-xs text-ink-variant">
                {comparePlan.name} 미포함 · {otherRows.length}개
              </span>
            </div>
            <span className="text-xs text-ink-variant">
              구독 손익분기 판정 제외 · API 종량제 예상액만 표시
            </span>
          </div>

          <div tabIndex={0} role="region" aria-labelledby="api-reference-caption" className="ledger-table-region">
            <table
              className="ledger-table ledger-table-stacked"
              style={
                {
                  '--label-1': '"작업당 비용"',
                  '--label-2': '"월 API 예상액"',
                } as React.CSSProperties
              }
            >
              <caption id="api-reference-caption" className="sr-only">
                {comparePlan.name} 미포함 모델의 월간 API 종량제 예상액 참고표
              </caption>
              <thead>
                <tr className="border-b border-hairline text-left">
                  <th className="px-4 py-3 ledger-label">모델 · 제공사</th>
                  <th className="px-4 py-3 ledger-label text-right">1회당 비용</th>
                  <th className="px-4 py-3 ledger-label text-right">월 API 예상액</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {otherRows.map((row) => (
                  <tr key={row.modelId} className="vr-row">
                    <th className="px-4 py-3 text-left font-medium text-carbon">
                      <span className="font-semibold text-carbon">{row.modelName}</span>
                      <span className="ml-1.5 tnum text-xs font-normal text-ink-variant">
                        · {row.provider}
                      </span>
                    </th>
                    <td data-col="1" className="px-4 py-3 text-right tnum text-xs text-carbon">
                      {row.costPerTask === null ? (
                        <span className="text-caution-ink">미공개</span>
                      ) : (
                        formatUsdRate(row.costPerTask)
                      )}
                    </td>
                    <td data-col="2" className="px-4 py-3 text-right tnum text-sm font-semibold text-carbon">
                      {row.monthlyApiUsd === null ? '—' : formatMonthlyUsd(row.monthlyApiUsd)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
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
