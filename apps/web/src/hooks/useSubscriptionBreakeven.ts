import { useMemo, useState } from 'react';
import type { BillingPeriod, ExecutionMode, PricingWindow } from '../../../../shared/pricing';
import {
  breakevenForPlan,
  computePresetModelCosts,
  computeTeamScenario,
  resolvePlanBaseMonthlyPrice,
  scalePresetModelCosts,
  taskInputForBreakeven,
  type BreakevenInput,
} from '../../../../shared/calculator';
import { useProgressivePagination } from '../lib/useProgressivePagination';
import { readCalculatorCatalog } from '../lib/calculator-catalog';
import type { BreakevenModel, BreakevenPlan, ProjectedTaskPreset } from '../lib/island-props';
import {
  computeBreakevenVerdict,
  computeVerdictSentence,
  buildQuotaBannerMessage,
  monthlyRunsToSlider,
  type RowWithComparison,
} from '../engine/breakeven';
import { formatMonthlyUsd, MODEL_MODALITY_LABELS } from '../lib/format';

export type UseSubscriptionBreakevenReturn = ReturnType<typeof useSubscriptionBreakeven>;

export function useSubscriptionBreakeven({
  models: modelsProp,
  plans: plansProp,
  presets: presetsProp,
  compactPreview = false,
}: {
  models?: BreakevenModel[];
  plans?: BreakevenPlan[];
  presets?: ProjectedTaskPreset[];
  compactPreview?: boolean;
}) {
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
  const [cacheScenarioPercent, setCacheScenarioPercent] = useState<number | null>(null);
  const [teamSeats, setTeamSeats] = useState<number>(10);
  const [teamActivePercent, setTeamActivePercent] = useState<number>(60);
  const [teamPeakTasksPerHour, setTeamPeakTasksPerHour] = useState<number>(6);
  const [teamTasksPerWindow, setTeamTasksPerWindow] = useState<string>('');

  const preset = useMemo(
    () => presets.find((p) => p.id === presetId) ?? presets[0],
    [presets, presetId]
  );
  const sliderPos = monthlyRunsToSlider(monthlyRuns);

  const scenarioPreset = useMemo(() => {
    if (preset.modality !== 'text' || cacheScenarioPercent === null) return preset;
    const totalPrompt = preset.inputTokens + preset.cachedInputTokens;
    const cached = Math.round((totalPrompt * cacheScenarioPercent) / 100);
    return {
      ...preset,
      cachedInputTokens: cached,
      inputTokens: Math.max(0, totalPrompt - cached),
    };
  }, [preset, cacheScenarioPercent]);

  const input: BreakevenInput = useMemo(
    () => ({
      preset: scenarioPreset,
      monthlyRuns,
      executionMode,
      pricingWindow,
      billingPeriod,
      promptContextTokens,
    }),
    [scenarioPreset, monthlyRuns, executionMode, pricingWindow, billingPeriod, promptContextTokens]
  );

  const effectiveTask = useMemo(
    () => taskInputForBreakeven(scenarioPreset, promptContextTokens),
    [scenarioPreset, promptContextTokens]
  );

  const baseRows = useMemo(
    () =>
      computePresetModelCosts(models, scenarioPreset, {
        executionMode,
        pricingWindow,
        promptContextTokens,
      }),
    [models, scenarioPreset, executionMode, pricingWindow, promptContextTokens]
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

  const verdict = useMemo(
    () => computeBreakevenVerdict(rowsWithComparison, modelById),
    [rowsWithComparison, modelById]
  );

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

  const verdictSentence = useMemo(
    () => computeVerdictSentence(comparePlan.name, verdict),
    [comparePlan.name, verdict.cheapest, verdict.cheapestCmp]
  );

  const teamScenario = useMemo(() => {
    const parsedTasksPerWindow = teamTasksPerWindow.trim() === '' ? null : Number(teamTasksPerWindow);
    return computeTeamScenario({
      seats: teamSeats,
      activePercent: teamActivePercent,
      tasksPerActivePersonPerDay: monthlyRuns / 30,
      workingDaysPerMonth: 22,
      peakTasksPerHour: teamPeakTasksPerHour,
      limitWindowHours: 5,
      tasksPerWindow:
        parsedTasksPerWindow !== null && Number.isFinite(parsedTasksPerWindow) && parsedTasksPerWindow > 0
          ? parsedTasksPerWindow
          : null,
      monthlyPricePerSeatUsd: comparePlan.monthlyPriceUsd,
      costPerTaskUsd: verdict.cheapest?.costPerTask ?? null,
    });
  }, [teamSeats, teamActivePercent, teamTasksPerWindow, teamPeakTasksPerHour, monthlyRuns, comparePlan.monthlyPriceUsd, verdict.cheapest]);

  const handlePromptPreset = (tokens: number | null) => {
    setPromptContextTokens(tokens);
    setCustomContextInput(tokens === null ? '' : String(tokens));
  };

  const handleCompareOtherPlans = () => {
    const select = document.getElementById('breakeven-plan');
    if (select) {
      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      select.scrollIntoView({
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
        block: 'center',
      });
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

  const quotaBannerMessage = useMemo(
    () => buildQuotaBannerMessage(comparePlan, verdict),
    [comparePlan, verdict.capExhaustedCount]
  );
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
  return {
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
    setPromptContextTokens,
    customContextInput,
    setCustomContextInput,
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
    visibleCount,
    displayedCount,
    remainingCount,
    showMore,
    showAll,
    visibleRows,
    hasIncludedModels,
    allIncludedInfeasible,
    totalTaskTokens,
    overallVerdict,
    verdictSentence,
    teamScenario,
    handlePromptPreset,
    handleCompareOtherPlans,
    handleCustomContextChange,
    quotaBannerMessage,
    presetModalityLabel,
    infeasibleReasonText,
    verdictHeadline,
    verdictDetailText,
    verdictAnnouncement,
    models,
    plans,
    presets,
    compactPreview,
  };
}
