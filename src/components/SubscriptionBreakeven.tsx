import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import type {
  BreakevenModel,
  BreakevenPlan,
  ProjectedTaskPreset,
} from '../lib/island-props';
import type { BillingPeriod, ExecutionMode, PricingWindow } from '../../shared/pricing';
import {
  breakevenForPlan,
  computePresetModelCosts,
  resolvePlanBaseMonthlyPrice,
  scalePresetModelCosts,
  taskInputForBreakeven,
  type BreakevenInput,
  type ModelApiEstimate,
  type PlanBreakeven,
} from '../../shared/calculator';
import { formatUsdRate, formatMonthlyUsd, MODEL_MODALITY_LABELS } from '../lib/format';
import { PlanChip } from './PlanChip';
import { LiveStatus } from './LiveStatus';
import { PaginationControls } from './PaginationControls';
import { SrOnlyContext, ToggleGroup } from './a11y';
import { useProgressivePagination } from '../lib/useProgressivePagination';
import { readCalculatorCatalog } from '../lib/calculator-catalog';

interface SubscriptionBreakevenProps {
  models?: BreakevenModel[];
  plans?: BreakevenPlan[];
  presets?: ProjectedTaskPreset[];
  compactPreview?: boolean;
}

const MIN_MONTHLY_RUNS = 30; // 1 run/day
const MAX_MONTHLY_RUNS = 15000; // 500 runs/day
const SLIDER_STEPS = 1000;
const LOG_RATIO = Math.log(MAX_MONTHLY_RUNS / MIN_MONTHLY_RUNS);

function clampMonthlyRuns(value: number): number {
  if (!Number.isFinite(value)) return MIN_MONTHLY_RUNS;
  return Math.min(MAX_MONTHLY_RUNS, Math.max(MIN_MONTHLY_RUNS, Math.round(value)));
}

function monthlyRunsToSlider(runs: number): number {
  const clamped = clampMonthlyRuns(runs);
  return Math.round((Math.log(clamped / MIN_MONTHLY_RUNS) / LOG_RATIO) * SLIDER_STEPS);
}

function sliderToMonthlyRuns(pos: number): number {
  const ratio = Math.min(1, Math.max(0, pos / SLIDER_STEPS));
  return clampMonthlyRuns(MIN_MONTHLY_RUNS * Math.pow(MAX_MONTHLY_RUNS / MIN_MONTHLY_RUNS, ratio));
}

function formatDailyEquivalent(monthlyRuns: number): string {
  const daily = monthlyRuns / 30;
  return Number.isInteger(daily) ? `${daily.toLocaleString()}` : daily.toFixed(1);
}

interface RowWithComparison {
  row: ModelApiEstimate;
  cmp: PlanBreakeven;
}

export function SubscriptionBreakeven({
  models: modelsProp,
  plans: plansProp,
  presets: presetsProp,
  compactPreview = false,
}: SubscriptionBreakevenProps) {
  const catalog =
    modelsProp === undefined || plansProp === undefined || presetsProp === undefined
      ? readCalculatorCatalog()
      : null;
  const models = modelsProp ?? catalog!.models;
  const plans = plansProp ?? catalog!.plans;
  const presets = presetsProp ?? catalog!.presets;

  const [presetId, setPresetId] = useState<string>(presets[0]?.id ?? 'coding');
  const [monthlyRuns, setMonthlyRuns] = useState<number>(300);
  const [comparePlanId, setComparePlanId] = useState<string>('');
  const [executionMode, setExecutionMode] = useState<ExecutionMode>('standard');
  const [pricingWindow, setPricingWindow] = useState<PricingWindow>('standard');
  const [billingPeriod, setBillingPeriod] = useState<BillingPeriod>('monthly');
  const [promptContextTokens, setPromptContextTokens] = useState<number | null>(null);
  const [customContextInput, setCustomContextInput] = useState<string>('');

  const preset = useMemo(
    () => presets.find((p) => p.id === presetId) ?? presets[0],
    [presets, presetId]
  );
  const sliderPos = monthlyRunsToSlider(monthlyRuns);

  const input: BreakevenInput = useMemo(
    () => ({
      preset,
      monthlyRuns,
      executionMode,
      pricingWindow,
      billingPeriod,
      promptContextTokens,
    }),
    [preset, monthlyRuns, executionMode, pricingWindow, billingPeriod, promptContextTokens]
  );

  const effectiveTask = useMemo(
    () => taskInputForBreakeven(preset, promptContextTokens),
    [preset, promptContextTokens]
  );

  const baseRows = useMemo(
    () =>
      computePresetModelCosts(models, preset, {
        executionMode,
        pricingWindow,
        promptContextTokens,
      }),
    [models, preset, executionMode, pricingWindow, promptContextTokens]
  );
  const rows = useMemo(
    () => scalePresetModelCosts(baseRows, monthlyRuns),
    [baseRows, monthlyRuns]
  );

  const paidPlans = useMemo(
    () => plans.filter((p) => p.status === 'active' && p.monthlyPriceUsd > 0),
    [plans]
  );
  const defaultPlan = useMemo(
    () =>
      paidPlans.find((p) => Math.abs(p.monthlyPriceUsd - 20) < 0.001) ?? paidPlans[0],
    [paidPlans]
  );
  const comparePlan = useMemo(
    () =>
      plans.find((p) => p.id === comparePlanId && p.monthlyPriceUsd > 0) ?? defaultPlan,
    [plans, comparePlanId, defaultPlan]
  );

  const planPriceInfo = useMemo(
    () => resolvePlanBaseMonthlyPrice(comparePlan, billingPeriod),
    [comparePlan, billingPeriod]
  );

  const modelById = useMemo(() => new Map(models.map((m) => [m.id, m])), [models]);
  const includedModelIdSet = useMemo(
    () => new Set(comparePlan.includedModelIds),
    [comparePlan]
  );

  const rowsWithComparison: RowWithComparison[] = useMemo(() => {
    const list: RowWithComparison[] = [];
    for (const row of rows) {
      if (!includedModelIdSet.has(row.modelId)) continue;
      const model = modelById.get(row.modelId);
      if (!model) continue;
      list.push({
        row,
        cmp: breakevenForPlan(model, comparePlan, input, row.costPerTask),
      });
    }
    return list;
  }, [rows, includedModelIdSet, modelById, comparePlan, input]);

  const verdict = useMemo(() => {
    const feasible = rowsWithComparison.filter((item) => item.row.isFeasible);
    const infeasible = rowsWithComparison.filter((item) => !item.row.isFeasible);
    const priced = feasible.filter((item) => item.row.monthlyApiUsd !== null);
    const undisclosedCount = feasible.length - priced.length;
    const cheapestItem = priced[0] ?? null;
    let apiCheaperCount = 0;
    let subCheaperCount = 0;
    let parityCount = 0;
    let capExhaustedCount = 0;
    let longContextUndisclosedCount = 0;
    let exceedsContextCount = 0;
    let exceedsMaxOutputCount = 0;
    let maxIncludedContextWindow: number | null = null;
    let maxIncludedMaxOutputTokens: number | null = null;

    for (const { cmp, row } of priced) {
      if (cmp.costVerdict === 'subscription-cheaper') {
        subCheaperCount += 1;
      } else if (cmp.costVerdict === 'cost-parity') {
        parityCount += 1;
      } else {
        apiCheaperCount += 1;
      }
      if (cmp.capExhausted) {
        capExhaustedCount += 1;
      }
      if (row.longContextRatesUndisclosed) {
        longContextUndisclosedCount += 1;
      }
    }

    for (const { row } of infeasible) {
      if (row.exceedsContextWindow) exceedsContextCount += 1;
      if (row.exceedsMaxOutput) exceedsMaxOutputCount += 1;
      const model = modelById.get(row.modelId);
      if (model) {
        if (
          model.contextWindow !== null &&
          (maxIncludedContextWindow === null || model.contextWindow > maxIncludedContextWindow)
        ) {
          maxIncludedContextWindow = model.contextWindow;
        }
        if (
          model.maxOutputTokens !== null &&
          (maxIncludedMaxOutputTokens === null || model.maxOutputTokens > maxIncludedMaxOutputTokens)
        ) {
          maxIncludedMaxOutputTokens = model.maxOutputTokens;
        }
      }
    }

    const bestDiff =
      cheapestItem && cheapestItem.row.monthlyApiUsd !== null
        ? cheapestItem.cmp.effectiveMonthlyPlanUsd - cheapestItem.row.monthlyApiUsd
        : null;

    return {
      feasibleCount: feasible.length,
      infeasibleCount: infeasible.length,
      exceedsContextCount,
      exceedsMaxOutputCount,
      maxIncludedContextWindow,
      maxIncludedMaxOutputTokens,
      pricedCount: priced.length,
      undisclosedCount,
      cheapest: cheapestItem?.row ?? null,
      cheapestCmp: cheapestItem?.cmp ?? null,
      apiCheaperCount,
      subCheaperCount,
      parityCount,
      capExhaustedCount,
      longContextUndisclosedCount,
      bestDiff,
    };
  }, [rowsWithComparison, modelById]);

  const paginationResetKey = `${presetId}|${comparePlan.id}|${executionMode}|${billingPeriod}|${promptContextTokens ?? 'default'}`;
  const {
    pageSize,
    visibleCount,
    displayedCount,
    remainingCount,
    showMore,
    showAll,
  } = useProgressivePagination(rowsWithComparison.length, paginationResetKey);

  const visibleRows = compactPreview
    ? rowsWithComparison.slice(0, 6)
    : rowsWithComparison.slice(0, visibleCount);
  const hasIncludedModels = rowsWithComparison.length > 0;
  const allIncludedInfeasible = hasIncludedModels && verdict.feasibleCount === 0;
  const totalTaskTokens =
    effectiveTask.inputTokens + effectiveTask.cachedInputTokens + effectiveTask.outputTokens;
  const overallVerdict: 'api-cheaper' | 'subscription-cheaper' | 'cost-parity' | null =
    verdict.cheapestCmp === null ||
    verdict.bestDiff === null ||
    verdict.cheapestCmp.costVerdict === 'undisclosed'
      ? null
      : verdict.cheapestCmp.costVerdict;

  const handlePromptPreset = (tokens: number | null) => {
    setPromptContextTokens(tokens);
    setCustomContextInput(tokens === null ? '' : String(tokens));
  };

  const handleCompareOtherPlans = () => {
    const select = document.getElementById('breakeven-plan');
    if (select) {
      select.scrollIntoView({ behavior: 'smooth', block: 'center' });
      select.focus();
    }
  };

  const handleCustomContextChange = (raw: string) => {
    setCustomContextInput(raw);
    const trimmed = raw.trim();
    if (!trimmed) {
      setPromptContextTokens(null);
      return;
    }
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed) && parsed > 0) {
      setPromptContextTokens(Math.round(parsed));
    }
  };

  const quotaBannerMessage = useMemo(() => {
    if (
      comparePlan.quotaType === 'credits' &&
      (comparePlan.monthlyCreditAllowanceUsd === null || comparePlan.overagePolicy === 'unknown')
    ) {
      const summarySuffix = comparePlan.quotaSummary ? ` (${comparePlan.quotaSummary})` : '';
      return `크레딧 한도·초과 정책 미확인 주의: ${comparePlan.name}${summarySuffix}은 공식 문서에 월 포함 크레딧 금액과 초과 과금 정책이 명시되지 않아 초과 비용($0 처리)을 제외한 기본 월정액 기준으로만 비교합니다.`;
    }
    if (comparePlan.monthlyCreditAllowanceUsd !== null) {
      const creditText = `포함 크레딧 ${formatMonthlyUsd(comparePlan.monthlyCreditAllowanceUsd)}/월`;
      if (comparePlan.overagePolicy === 'payg-api') {
        if (verdict.capExhaustedCount > 0) {
          return `${comparePlan.name}은 ${creditText} 한도 플랜이며, 현재 사용량에서 포함 모델 ${verdict.capExhaustedCount}개가 한도를 초과해 초과분 API 종량제(1:1) 비용이 실질 월 요금에 합산되었습니다.`;
        }
        return `${comparePlan.name}은 ${creditText} 한도 플랜입니다. 포함 크레딧 초과 시 API 종량제(1:1) 요금이 구독 총비용에 합산됩니다.`;
      }
      if (comparePlan.overagePolicy === 'hard-cap') {
        if (verdict.capExhaustedCount > 0) {
          return `${comparePlan.name}은 ${creditText} 한도 플랜이며, 현재 사용량에서 포함 모델 ${verdict.capExhaustedCount}개가 한도를 초과해 추가 호출이 차단됩니다.`;
        }
        return `${comparePlan.name}은 ${creditText} 한도 플랜입니다. 포함 크레딧 소진 시 추가 호출이 차단됩니다.`;
      }
      const multiplier = comparePlan.overageCreditMultiplier ?? 1;
      const multiplierLabel = Number.isInteger(multiplier)
        ? `${multiplier}x`
        : `${Number(multiplier.toFixed(2))}x`;
      const topupText =
        multiplier === 1 ? '추가 충전(1x · 1:1)' : `추가 충전(${multiplierLabel})`;
      if (verdict.capExhaustedCount > 0) {
        return `${comparePlan.name}은 ${creditText} 한도 플랜이며, 현재 사용량에서 포함 모델 ${verdict.capExhaustedCount}개가 한도를 초과해 ${topupText} 비용이 실질 월 요금에 합산되었습니다.`;
      }
      return `${comparePlan.name}은 ${creditText} 한도 플랜입니다. 포함 크레딧 초과 시 ${topupText} 비용이 구독 총비용에 합산됩니다.`;
    }
    if (comparePlan.quotaType === 'rolling-window') {
      return `기간 롤링 한도 주의: ${comparePlan.quotaSummary ?? '5시간/주간 사용량 제한이 적용됩니다'}. 정확한 초과 달러 단가가 미공개이므로 월정액 기준으로 비교하며 실제 사용 시 한도 제한을 받을 수 있습니다.`;
    }
    if (comparePlan.overagePolicy === 'hard-cap') {
      return `초과 차단 한도 주의: ${comparePlan.quotaSummary ?? '포함 한도 소진 시 호출이 제한됩니다'}.`;
    }
    if (comparePlan.overagePolicy === 'unknown') {
      const summarySuffix = comparePlan.quotaSummary ? ` (${comparePlan.quotaSummary})` : '';
      return `초과 과금 정책 미확인 주의: ${comparePlan.name}${summarySuffix}은 초과 사용 시 과금 정책이 공식 문서에 명시되지 않아 초과 비용을 제외한 기본 월정액 기준으로만 비교합니다.`;
    }
    if (comparePlan.quotaType === 'undisclosed') {
      return '사용량 한도 미공개: 공식 문서에 상세 한도가 공개되지 않아 기본 월정액 기준으로만 비교합니다.';
    }
    return null;
  }, [comparePlan, verdict.capExhaustedCount]);
  const presetModalityLabel = MODEL_MODALITY_LABELS[preset.modality] ?? preset.modality;
  const infeasibleReasonText =
    verdict.exceedsContextCount > 0 &&
    verdict.exceedsMaxOutputCount === 0 &&
    verdict.maxIncludedContextWindow !== null
      ? `${comparePlan.name} 포함 모델 ${rowsWithComparison.length}개 모두 최대 컨텍스트(${verdict.maxIncludedContextWindow.toLocaleString()} 토큰)를 초과해 손익분기를 판정할 수 없습니다.`
      : verdict.exceedsMaxOutputCount > 0 &&
          verdict.exceedsContextCount === 0 &&
          verdict.maxIncludedMaxOutputTokens !== null
        ? `${comparePlan.name} 포함 모델 ${rowsWithComparison.length}개 모두 최대 출력 한도(${verdict.maxIncludedMaxOutputTokens.toLocaleString()} 토큰)를 초과해 손익분기를 판정할 수 없습니다.`
        : `${comparePlan.name} 포함 모델 ${rowsWithComparison.length}개 모두 토큰 한도(컨텍스트 또는 최대 출력)를 초과해 손익분기를 판정할 수 없습니다.`;

  const verdictHeadline = !hasIncludedModels
    ? `${comparePlan.name}에는 ${preset.label} 작업에 포함된 모델이 없습니다`
    : allIncludedInfeasible
      ? verdict.exceedsContextCount > 0
        ? `현재 프롬프트 길이(총 ${totalTaskTokens.toLocaleString()} 토큰)를 지원하는 포함 모델이 없습니다`
        : `현재 출력 길이(${effectiveTask.outputTokens.toLocaleString()} 토큰)를 지원하는 포함 모델이 없습니다`
      : overallVerdict === null || verdict.cheapest === null || verdict.bestDiff === null
        ? `${comparePlan.name} 포함 모델의 공식 단가가 확인되지 않아 손익분기를 산정할 수 없습니다`
        : overallVerdict === 'cost-parity'
          ? `현재 사용량(월 ${monthlyRuns.toLocaleString()}회)에서는 API 종량제와 ${comparePlan.name} 구독 비용이 동일합니다 ($0.00 차이)`
          : overallVerdict === 'api-cheaper'
            ? `현재 사용량(월 ${monthlyRuns.toLocaleString()}회)에서는 API 종량제가 월 ${formatMonthlyUsd(verdict.bestDiff)} 더 유리합니다`
            : `현재 사용량(월 ${monthlyRuns.toLocaleString()}회)에서는 ${comparePlan.name} 구독이 월 ${formatMonthlyUsd(Math.abs(verdict.bestDiff))} 더 유리합니다`;

  const exclusionNotes: string[] = [];
  if (verdict.infeasibleCount > 0) {
    exclusionNotes.push(`한도 초과 ${verdict.infeasibleCount}개 제외`);
  }
  if (verdict.undisclosedCount > 0) {
    exclusionNotes.push(`미공개 ${verdict.undisclosedCount}개 제외`);
  }

  const verdictDetailText = !hasIncludedModels
    ? `${comparePlan.name}은 ${presetModalityLabel} 모달리티 모델을 포함하지 않습니다. 타사 API 최저가 리더보드나 다른 구독 플랜을 확인하세요.`
    : allIncludedInfeasible
      ? infeasibleReasonText
      : `${comparePlan.name} ${verdict.infeasibleCount > 0 ? '실행 가능 ' : ''}포함 모델 ${verdict.pricedCount}개 중 ${verdict.apiCheaperCount}개 모델이 API 종량제 유리, ${verdict.subCheaperCount}개 모델이 구독 플랜 유리${
          verdict.parityCount > 0 ? `, ${verdict.parityCount}개 모델이 비용 동일` : ''
        }${
          exclusionNotes.length > 0 ? ` (${exclusionNotes.join(', ')})` : ''
        }`;

  const verdictAnnouncement = `${preset.label}, ${comparePlan.name} 기준: ${verdictHeadline}. ${verdictDetailText}`;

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
              <button
                type="button"
                disabled={preset.modality !== 'text'}
                onClick={() =>
                  setPricingWindow((prev) => (prev === 'off-peak' ? 'standard' : 'off-peak'))
                }
                aria-pressed={preset.modality === 'text' && pricingWindow === 'off-peak'}
                title="공식 Off-Peak UTC 할인 단가가 공개된 모델에 오프피크 요금을 적용합니다"
                className={`vr-preset-tab ${
                  preset.modality === 'text' && pricingWindow === 'off-peak'
                    ? 'vr-preset-tab--active'
                    : ''
                } ${preset.modality !== 'text' ? 'opacity-50 cursor-not-allowed' : ''}`}
              >
                Off-Peak 할인
              </button>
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
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-carbon">{row.modelName}</span>
                            <span className="tnum text-xs font-normal text-ink-variant">
                              · {row.provider}
                            </span>
                            {row.appliedBatchDiscountPercent !== null && (
                              <span className="vr-badge vr-badge--accent">
                                배치 -{row.appliedBatchDiscountPercent}%
                              </span>
                            )}
                            {row.appliedOffPeak && (
                              <span
                                className="vr-badge vr-badge--accent"
                                title={
                                  modelById.get(row.modelId)?.officialPricing.offPeakPricing
                                    ?.windowUtc ?? 'Off-Peak UTC 할인 적용'
                                }
                              >
                                Off-Peak
                                {row.appliedOffPeakDiscountPercent !== null
                                  ? ` -${row.appliedOffPeakDiscountPercent}%`
                                  : ''}
                              </span>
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
                className={`cursor-pointer rounded-card p-3.5 sm:p-4 flex items-start sm:items-center justify-between gap-3 text-left transition-colors ${
                  selected
                    ? 'bg-paper border-2 border-primary'
                    : 'bg-paper border border-control-border hover:border-outline-strong'
                }`}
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
    </div>
  );
}
