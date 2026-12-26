import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Loader2,
  Minus,
  RefreshCw,
  Scale,
  X,
} from 'lucide-react';
import type {
  CatalogTaskPreset,
  CompareModel,
  CompareModelIndexItem,
  ComparePlan,
  ComparePlanIndexItem,
} from '../lib/island-props';
import { loadCompareModels, loadComparePlans, loadCompareTaskPresets } from '../lib/compare-loader';
import {
  batchCostPerTaskUsd,
  costPerTaskFromPreset,
  isModalityCompatible,
  valueRateBreakdownForPreset,
  type PricingWindow,
  type ValueRateBreakdown,
} from '../../shared/pricing';
import {
  buildCompareSearchParams,
  parseCompareSearchFromIndex,
  replaceUrlSearch,
  type CompareType,
} from '../lib/url-state';
import {
  formatBestForTask,
  formatContextTokens,
  formatLongContextSurcharge,
  formatMonthlyUsd,
  formatNativePricing,
  formatOverageCreditMultiplier,
  formatPresetScenario,
  formatProvenanceSources,
  formatTaskCostUsd,
  formatUsdRate,
  formatUtcDate,
  MODEL_MODALITY_LABELS,
  OVERAGE_POLICY_LABELS,
  PERFORMANCE_TIER_LABELS,
  PLAN_CATEGORY_LABELS,
  PRICE_TIER_LABELS,
  PROVENANCE_TIER_BADGE_CLASS,
  PROVENANCE_TIER_DESCRIPTIONS,
  PROVENANCE_TIER_LABELS,
  QUOTA_TYPE_LABELS,
  STATUS_LABELS,
} from '../lib/format';
import { SearchInput } from './SearchInput';
import { EmptyState } from './EmptyState';
import { PlanChip } from './PlanChip';
import { LiveStatus } from './LiveStatus';
import { ScrollablePillStrip } from './ScrollablePillStrip';
import { SrOnlyContext } from './a11y';
import { InfoTooltip } from './InfoTooltip';

interface CompareViewProps {
  initialPlans: ComparePlan[];
  initialModels: CompareModel[];
  planIndex: ComparePlanIndexItem[];
  modelIndex: CompareModelIndexItem[];
  defaultPlanIds: string[];
  defaultModelIdsByPreset: Record<string, string[]>;
  presetIds: string[];
  defaultPreset?: CatalogTaskPreset;
}

function BoolCell({ value }: { value: boolean | null }) {
  if (value === null) {
    return (
      <InfoTooltip
        content="공식 문서 미확인 (데이터 기준 null)"
        ariaLabel="미공개 — 공식 문서 미확인 설명"
        className="rounded-tag bg-transparent px-1 tnum text-xs text-caution-ink underline decoration-dotted underline-offset-2 cursor-pointer"
      >
        미공개
      </InfoTooltip>
    );
  }
  return value ? (
    <span className="inline-flex items-center gap-1 text-xs font-semibold text-accent-ink">
      <Check className="h-3.5 w-3.5" aria-hidden="true" /> 지원
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 text-xs text-ink-variant">
      <Minus className="h-3.5 w-3.5" aria-hidden="true" /> 미지원
    </span>
  );
}

export function CompareView({
  initialPlans,
  initialModels,
  planIndex,
  modelIndex,
  defaultPlanIds,
  defaultModelIdsByPreset,
  presetIds,
  defaultPreset,
}: CompareViewProps) {
  const [type, setType] = useState<CompareType>('plans');
  const [planIds, setPlanIds] = useState<string[]>([]);
  const [modelIds, setModelIds] = useState<string[]>([]);
  const [presetId, setPresetId] = useState<string | undefined>(presetIds[0]);
  const [pricingWindow, setPricingWindow] = useState<PricingWindow>('standard');
  const [fullPresets, setFullPresets] = useState<CatalogTaskPreset[]>(() =>
    defaultPreset ? [defaultPreset] : []
  );
  const [hydrated, setHydrated] = useState<boolean>(false);
  const [pickerQuery, setPickerQuery] = useState<string>('');
  const [pickerExpanded, setPickerExpanded] = useState<boolean>(false);
  const [selectionNotice, setSelectionNotice] = useState<string>('');
  const [selectionNoticeKey, setSelectionNoticeKey] = useState<number>(0);

  const [plansById, setPlansById] = useState<Record<string, ComparePlan>>(() =>
    Object.fromEntries(initialPlans.map((p) => [p.id, p]))
  );
  const [modelsById, setModelsById] = useState<Record<string, CompareModel>>(() =>
    Object.fromEntries(initialModels.map((m) => [m.id, m]))
  );
  const [loadingByType, setLoadingByType] = useState<{ plans: boolean; models: boolean }>({
    plans: false,
    models: false,
  });
  const [errorByType, setErrorByType] = useState<{ plans: string | null; models: string | null }>({
    plans: null,
    models: null,
  });
  const [retryNonce, setRetryNonce] = useState<{ plans: number; models: number }>({
    plans: 0,
    models: 0,
  });
  const isMountedRef = useRef<boolean>(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const initial = parseCompareSearchFromIndex(window.location.search, {
      planIndex,
      modelIndex,
      defaultPlanIds,
      defaultModelIdsByPreset,
      presetIds,
    });
    setType(initial.type);
    setPlanIds(initial.planIds);
    setModelIds(initial.modelIds);
    const initialActiveIds = initial.type === 'plans' ? initial.planIds : initial.modelIds;
    setPickerExpanded(initialActiveIds.length === 0);
    if (initial.presetId) setPresetId(initial.presetId);
    setHydrated(true);
  }, [planIndex, modelIndex, defaultPlanIds, defaultModelIdsByPreset, presetIds]);

  useEffect(() => {
    if (!hydrated) return;
    const params = buildCompareSearchParams({
      type,
      ids: type === 'plans' ? planIds : modelIds,
      presetId: type === 'models' ? presetId : undefined,
    });
    replaceUrlSearch(params);
  }, [hydrated, type, planIds, modelIds, presetId]);

  const missingPlanIds = useMemo(
    () => planIds.filter((id) => !(id in plansById)),
    [planIds, plansById]
  );
  const missingModelIds = useMemo(
    () => modelIds.filter((id) => !(id in modelsById)),
    [modelIds, modelsById]
  );

  useEffect(() => {
    if (!hydrated) return;

    if (type === 'plans') {
      if (missingPlanIds.length === 0) {
        if (errorByType.plans) {
          setErrorByType((prev) => (prev.plans ? { ...prev, plans: null } : prev));
        }
        return;
      }
      if (loadingByType.plans || errorByType.plans) return;

      setLoadingByType((prev) => ({ ...prev, plans: true }));
      loadComparePlans()
        .then((catalog) => {
          if (!isMountedRef.current) return;
          setPlansById((prev) => {
            const next = { ...prev };
            for (const plan of catalog) next[plan.id] = plan;
            return next;
          });
          setErrorByType((prev) => (prev.plans ? { ...prev, plans: null } : prev));
        })
        .catch(() => {
          if (!isMountedRef.current) return;
          setErrorByType((prev) => ({
            ...prev,
            plans:
              '비교할 구독 플랜 상세 데이터를 불러오지 못했습니다. 네트워크 연결을 확인한 뒤 다시 시도해 주세요.',
          }));
        })
        .finally(() => {
          if (!isMountedRef.current) return;
          setLoadingByType((prev) => ({ ...prev, plans: false }));
        });
    } else {
      if (missingModelIds.length === 0) {
        if (errorByType.models) {
          setErrorByType((prev) => (prev.models ? { ...prev, models: null } : prev));
        }
        return;
      }
      if (loadingByType.models || errorByType.models) return;

      setLoadingByType((prev) => ({ ...prev, models: true }));
      loadCompareModels()
        .then((catalog) => {
          if (!isMountedRef.current) return;
          setModelsById((prev) => {
            const next = { ...prev };
            for (const model of catalog) next[model.id] = model;
            return next;
          });
          setErrorByType((prev) => (prev.models ? { ...prev, models: null } : prev));
        })
        .catch(() => {
          if (!isMountedRef.current) return;
          setErrorByType((prev) => ({
            ...prev,
            models:
              '비교할 AI 모델 상세 데이터를 불러오지 못했습니다. 네트워크 연결을 확인한 뒤 다시 시도해 주세요.',
          }));
        })
        .finally(() => {
          if (!isMountedRef.current) return;
          setLoadingByType((prev) => ({ ...prev, models: false }));
        });
    }
  }, [
    hydrated,
    type,
    missingPlanIds,
    missingModelIds,
    loadingByType.plans,
    loadingByType.models,
    errorByType.plans,
    errorByType.models,
    retryNonce.plans,
    retryNonce.models,
  ]);

  const planIndexById = useMemo(
    () => Object.fromEntries(planIndex.map((p) => [p.id, p])),
    [planIndex]
  );
  const modelIndexById = useMemo(
    () => Object.fromEntries(modelIndex.map((m) => [m.id, m])),
    [modelIndex]
  );

  const selectedPlans = useMemo(
    () => planIds.map((id) => plansById[id]).filter((p): p is ComparePlan => Boolean(p)),
    [planIds, plansById]
  );
  const selectedModels = useMemo(
    () => modelIds.map((id) => modelsById[id]).filter((m): m is CompareModel => Boolean(m)),
    [modelIds, modelsById]
  );

  const togglePlan = (id: string) => {
    const name = planIndexById[id]?.name ?? '플랜';
    if (planIds.includes(id)) {
      const next = planIds.filter((x) => x !== id);
      setPlanIds(next);
      if (next.length === 0) {
        setPickerExpanded(true);
      }
      setSelectionNotice(`${name} 비교에서 제거됨. 현재 ${next.length} / 4개 선택됨.`);
      setSelectionNoticeKey((k) => k + 1);
      return;
    }
    if (planIds.length >= 4) {
      setSelectionNotice(
        '최대 4개 항목까지 비교할 수 있습니다. 기존 항목을 제거한 뒤 다시 시도하세요.'
      );
      setSelectionNoticeKey((k) => k + 1);
      return;
    }
    if (!(id in plansById)) {
      setErrorByType((prev) => (prev.plans ? { ...prev, plans: null } : prev));
    }
    const next = [...planIds, id];
    setPlanIds(next);
    setSelectionNotice(`${name} 비교에 추가됨. 현재 ${next.length} / 4개 선택됨.`);
    setSelectionNoticeKey((k) => k + 1);
  };

  const toggleModel = (id: string) => {
    const name = modelIndexById[id]?.name ?? '모델';
    if (modelIds.includes(id)) {
      const next = modelIds.filter((x) => x !== id);
      setModelIds(next);
      if (next.length === 0) {
        setPickerExpanded(true);
      }
      setSelectionNotice(`${name} 비교에서 제거됨. 현재 ${next.length} / 4개 선택됨.`);
      setSelectionNoticeKey((k) => k + 1);
      return;
    }
    if (modelIds.length >= 4) {
      setSelectionNotice(
        '최대 4개 항목까지 비교할 수 있습니다. 기존 항목을 제거한 뒤 다시 시도하세요.'
      );
      setSelectionNoticeKey((k) => k + 1);
      return;
    }
    if (!(id in modelsById)) {
      setErrorByType((prev) => (prev.models ? { ...prev, models: null } : prev));
    }
    const next = [...modelIds, id];
    setModelIds(next);
    setSelectionNotice(`${name} 비교에 추가됨. 현재 ${next.length} / 4개 선택됨.`);
    setSelectionNoticeKey((k) => k + 1);
  };

  const retryActiveFetch = () => {
    setErrorByType((prev) => ({ ...prev, [type]: null }));
    setRetryNonce((prev) => ({ ...prev, [type]: prev[type] + 1 }));
    setSelectionNotice('비교 항목 데이터를 다시 불러오는 중입니다.');
    setSelectionNoticeKey((k) => k + 1);
  };

  useEffect(() => {
    if (presetId !== undefined && !fullPresets.some((p) => p.id === presetId)) {
      let cancelled = false;
      loadCompareTaskPresets()
        .then((all) => {
          if (!cancelled) setFullPresets(all);
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    }
    return undefined;
  }, [presetId, fullPresets]);

  const activePreset = useMemo(() => {
    const found = fullPresets.find((p) => p.id === presetId);
    if (found) return found;
    const fallback = fullPresets[0] ?? defaultPreset ?? null;
    return fallback;
  }, [fullPresets, presetId, defaultPreset]);

  const cheapestPlanMonthly = useMemo(() => {
    const vals = selectedPlans.map((p) => p.monthlyPriceUsd);
    return vals.length ? Math.min(...vals) : null;
  }, [selectedPlans]);

  const highestPlanCredit = useMemo(() => {
    const vals = selectedPlans
      .map((p) => p.monthlyCreditAllowanceUsd)
      .filter((v): v is number => v !== null);
    return vals.length > 1 ? Math.max(...vals) : null;
  }, [selectedPlans]);

  const allSelectedModelsText = useMemo(
    () => selectedModels.length > 0 && selectedModels.every((m) => m.modality === 'text'),
    [selectedModels]
  );

  const effectiveInputOf = (m: CompareModel): number | null => {
    if (pricingWindow === 'off-peak' && m.officialPricing.offPeakPricing?.inputPer1M != null) {
      return m.officialPricing.offPeakPricing.inputPer1M;
    }
    return m.officialPricing.inputPer1M;
  };

  const cheapestModelInput = useMemo(() => {
    if (!allSelectedModelsText) return null;
    const vals = selectedModels
      .map((m) => effectiveInputOf(m))
      .filter((v): v is number => v !== null);
    return vals.length ? Math.min(...vals) : null;
  }, [selectedModels, allSelectedModelsText, pricingWindow]);

  const breakdownsByModelId = useMemo(() => {
    const map = new Map<string, ValueRateBreakdown>();
    if (!activePreset) return map;
    for (const m of selectedModels) {
      map.set(m.id, valueRateBreakdownForPreset(m, activePreset, undefined, { pricingWindow }));
    }
    return map;
  }, [selectedModels, activePreset, pricingWindow]);

  const showPresetCostRow = useMemo(
    () =>
      Boolean(
        activePreset && selectedModels.some((m) => isModalityCompatible(m, activePreset))
      ),
    [activePreset, selectedModels]
  );

  const showPresetValueRow = useMemo(
    () => Boolean(activePreset && activePreset.modality === 'text' && allSelectedModelsText),
    [activePreset, allSelectedModelsText]
  );

  const cheapestPresetCost = useMemo(() => {
    if (!showPresetCostRow) return null;
    const vals = selectedModels
      .map((m) => breakdownsByModelId.get(m.id)?.costPerTask ?? null)
      .filter((v): v is number => v !== null);
    return vals.length ? Math.min(...vals) : null;
  }, [selectedModels, breakdownsByModelId, showPresetCostRow]);

  const bestPresetValue = useMemo(() => {
    if (!showPresetValueRow) return null;
    const vals = selectedModels
      .map((m) => breakdownsByModelId.get(m.id)?.valueScore ?? null)
      .filter((v): v is number => v !== null);
    return vals.length ? Math.max(...vals) : null;
  }, [selectedModels, breakdownsByModelId, showPresetValueRow]);
  const bestGeneral = useMemo(() => {
    const vals = selectedModels.map((m) => m.benchmarks.general).filter((v): v is number => v !== null);
    return vals.length ? Math.max(...vals) : null;
  }, [selectedModels]);
  const bestCoding = useMemo(() => {
    const vals = selectedModels.map((m) => m.benchmarks.coding).filter((v): v is number => v !== null);
    return vals.length ? Math.max(...vals) : null;
  }, [selectedModels]);
  const bestReasoning = useMemo(() => {
    const vals = selectedModels.map((m) => m.benchmarks.reasoning).filter((v): v is number => v !== null);
    return vals.length ? Math.max(...vals) : null;
  }, [selectedModels]);

  const planRows: { label: string; render: (p: ComparePlan) => React.ReactNode }[] = [
    { label: '상태', render: (p) => STATUS_LABELS[p.status] },
    { label: '벤더', render: (p) => p.vendor },
    { label: '카테고리', render: (p) => PLAN_CATEGORY_LABELS[p.category] },
    { label: '가격대 티어', render: (p) => PRICE_TIER_LABELS[p.priceTier] },
    {
      label: '월 요금',
      render: (p) => (
        <span
          className={
            p.monthlyPriceUsd === cheapestPlanMonthly && selectedPlans.length > 1
              ? 'font-semibold text-accent-ink'
              : ''
          }
        >
          {formatMonthlyUsd(p.monthlyPriceUsd)}
          {p.monthlyPriceUsd === cheapestPlanMonthly && selectedPlans.length > 1 ? ' · 최저' : ''}
        </span>
      ),
    },
    {
      label: '연간 월 환산액',
      render: (p) =>
        p.annualMonthlyPriceUsd === null ? (
          <span className="text-caution-ink">미공개</span>
        ) : (
          formatMonthlyUsd(p.annualMonthlyPriceUsd)
        ),
    },
    { label: '한도 유형', render: (p) => QUOTA_TYPE_LABELS[p.quotaType] },
    { label: '공식 한도 요약', render: (p) => p.quotaSummary ?? '미공개' },
    {
      label: '월간 API 크레딧 한도',
      render: (p) => {
        if (p.monthlyCreditAllowanceUsd === null) {
          return p.quotaType === 'credits' ? (
            <span className="text-caution-ink">미공개</span>
          ) : (
            <span className="text-ink-variant">해당 없음</span>
          );
        }
        const isHighest =
          highestPlanCredit !== null && p.monthlyCreditAllowanceUsd === highestPlanCredit;
        return (
          <span className={isHighest ? 'vr-badge vr-badge--accent tnum' : ''}>
            {formatMonthlyUsd(p.monthlyCreditAllowanceUsd)}
            {isHighest ? ' · 최대' : ''}
          </span>
        );
      },
    },
    {
      label: '초과 크레딧 배율',
      render: (p) => {
        const formatted = formatOverageCreditMultiplier(p.overageCreditMultiplier);
        if (formatted === null) {
          return p.monthlyCreditAllowanceUsd !== null || p.quotaType === 'credits' ? (
            <span className="text-caution-ink">미공개</span>
          ) : (
            <span className="text-ink-variant">해당 없음</span>
          );
        }
        return formatted;
      },
    },
    { label: '초과 과금 정책', render: (p) => OVERAGE_POLICY_LABELS[p.overagePolicy] },
    {
      label: '포함 모델 수',
      render: (p) => `${p.includedModelIds.length}개`,
    },
    { label: '적합 작업', render: (p) => p.bestForTasks.map(formatBestForTask).join(' · ') },
    { label: '공식 출처 수', render: (p) => `${p.sourceCount}개` },
  ];

  const modelRows: { label: string; render: (m: CompareModel) => React.ReactNode }[] = [
    { label: '제조사', render: (m) => m.provider },
    { label: '모달리티', render: (m) => MODEL_MODALITY_LABELS[m.modality] },
    { label: '상태', render: (m) => STATUS_LABELS[m.status] },
    { label: '컨텍스트', render: (m) => formatContextTokens(m.contextWindow) },
    {
      label: '최대 출력',
      render: (m) => (m.maxOutputTokens ? `${Math.round(m.maxOutputTokens / 1024)}K tok` : '미공개'),
    },
    {
      label: allSelectedModelsText ? 'API 단가 (입력 / 캐시 / 출력 1M)' : 'API 단가',
      render: (m) => {
        if (m.modality !== 'text') {
          const nativeLabel = formatNativePricing(m.officialPricing);
          if (!nativeLabel) return <span className="text-caution-ink">미공개</span>;
          return (
            <div>
              <span className="font-semibold text-carbon">{nativeLabel}</span>
              {m.officialPricing.nativePricing?.tierQualifier && (
                <div className="text-micro text-ink-variant">
                  {m.officialPricing.nativePricing.tierQualifier}
                </div>
              )}
            </div>
          );
        }
        const offPeak = m.officialPricing.offPeakPricing ?? null;
        const useOffPeak =
          pricingWindow === 'off-peak' &&
          offPeak !== null &&
          (offPeak.inputPer1M !== null || offPeak.outputPer1M !== null);
        const displayIn = useOffPeak ? (offPeak.inputPer1M ?? m.officialPricing.inputPer1M) : m.officialPricing.inputPer1M;
        const displayCached = useOffPeak
          ? (offPeak.cachedInputPer1M ?? m.officialPricing.cachedInputPer1M)
          : m.officialPricing.cachedInputPer1M;
        const displayOut = useOffPeak ? (offPeak.outputPer1M ?? m.officialPricing.outputPer1M) : m.officialPricing.outputPer1M;
        const isCheapest =
          allSelectedModelsText &&
          selectedModels.length > 1 &&
          displayIn !== null &&
          displayIn === cheapestModelInput;
        return (
          <div className="space-y-1">
            <span className={isCheapest ? 'font-semibold text-accent-ink' : ''}>
              {formatUsdRate(displayIn)} / {formatUsdRate(displayCached)} / {formatUsdRate(displayOut)}
              {isCheapest ? ' · 최저 입력' : ''}
            </span>
            {useOffPeak && offPeak && (
              <div>
                <span
                  className="vr-badge vr-badge--accent text-2xs py-0 px-1.5"
                  title={offPeak.windowUtc}
                >
                  Off-Peak{offPeak.discountPercent !== null ? ` -${offPeak.discountPercent}%` : ''}
                </span>
              </div>
            )}
          </div>
        );
      },
    },
    {
      label: '장문 컨텍스트 할증',
      render: (m) => {
        const surcharge = formatLongContextSurcharge(m.officialPricing);
        if (surcharge === null) {
          return <span className="text-ink-variant">해당 없음</span>;
        }
        return surcharge;
      },
    },
    {
      label: '배치 API 할인',
      render: (m) => {
        const discount = m.officialPricing.batchDiscountPercent;
        if (discount === null) {
          return <span className="text-caution-ink">미공개</span>;
        }
        if (discount <= 0) {
          return <span className="text-ink-variant">해당 없음</span>;
        }
        let batchCost: number | null = null;
        if (activePreset && isModalityCompatible(m, activePreset)) {
          if (activePreset.modality === 'text' && m.modality === 'text') {
            batchCost = batchCostPerTaskUsd(m, {
              inputTokens: activePreset.inputTokens,
              cachedInputTokens: activePreset.cachedInputTokens,
              outputTokens: activePreset.outputTokens,
            });
          } else {
            batchCost = costPerTaskFromPreset(m, activePreset, { executionMode: 'batch' });
          }
        }
        return (
          <span className="inline-flex flex-wrap items-center justify-end sm:justify-start gap-1.5">
            <span className="vr-badge vr-badge--soft font-semibold text-carbon">
              -{discount}%
            </span>
            {batchCost !== null && (
              <span className="tnum text-ink-variant">{formatTaskCostUsd(batchCost)}/회</span>
            )}
          </span>
        );
      },
    },
    {
      label: '단가 출처 티어',
      render: (m) => (
        <div className="space-y-1">
          <InfoTooltip
            content={PROVENANCE_TIER_DESCRIPTIONS[m.pricingProvenance.tier]}
            ariaLabel={`${PROVENANCE_TIER_LABELS[m.pricingProvenance.tier]} — ${m.name} 단가 출처 티어 설명`}
            className={`${PROVENANCE_TIER_BADGE_CLASS[m.pricingProvenance.tier]} vr-badge-btn vr-badge--interactive`}
          >
            {PROVENANCE_TIER_LABELS[m.pricingProvenance.tier]}
          </InfoTooltip>
          <div className="text-micro text-ink-variant">
            {formatProvenanceSources(m.pricingProvenance)} · {formatUtcDate(m.pricingProvenance.verifiedAt)}
          </div>
        </div>
      ),
    },
    {
      label: '단가 출처 / 제조사 참고',
      render: (m) => (
        <div className="flex flex-wrap items-center justify-end sm:justify-start gap-1.5">
          {m.pricingProvenance.pricingSourceUrl && (
            <a
              href={m.pricingProvenance.pricingSourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="vr-control-outline rounded-tag bg-paper px-1.5 py-0.5 text-micro font-medium text-primary hover:bg-stone-low"
            >
              {m.pricingProvenance.tier === 'first-party-doc' ? '1차 가격 문서 ↗' : '단가 출처 ↗'}
            </a>
          )}
          {m.sourceUrls[0] !== m.pricingProvenance.pricingSourceUrl && (
            <a
              href={m.sourceUrls[0]}
              target="_blank"
              rel="noopener noreferrer"
              className="vr-control-outline rounded-tag bg-stone-low px-1.5 py-0.5 text-micro text-ink-variant hover:text-carbon"
            >
              제조사 참고 ↗
            </a>
          )}
        </div>
      ),
    },
    { label: '성능 티어', render: (m) => PERFORMANCE_TIER_LABELS[m.performanceTier] },
    { label: '추론 모델', render: (m) => <BoolCell value={m.isReasoning} /> },
    ...(showPresetCostRow && activePreset
      ? [
          {
            label: `${activePreset.label} 1회 작업 비용`,
            render: (m: CompareModel) => {
              if (!isModalityCompatible(m, activePreset)) {
                return <span className="text-ink-variant">해당 없음</span>;
              }
              const cost = breakdownsByModelId.get(m.id)?.costPerTask ?? null;
              if (cost === null) return <span className="text-caution-ink">미공개</span>;
              const isCheapest =
                cheapestPresetCost !== null &&
                cost === cheapestPresetCost &&
                selectedModels.length > 1;
              return (
                <span className={isCheapest ? 'vr-badge vr-badge--accent tnum' : 'font-semibold text-carbon'}>
                  {formatTaskCostUsd(cost)}
                  {isCheapest ? ' · 최저' : ''}
                </span>
              );
            },
          },
        ]
      : []),
    ...(showPresetValueRow && activePreset
      ? [
          {
            label: `${activePreset.label} 가성비 점수 (0–100)`,
            render: (m: CompareModel) => {
              const breakdown = breakdownsByModelId.get(m.id);
              const score = breakdown?.valueScore ?? null;
              if (score === null) return <span className="text-ink-variant">미집계</span>;
              const isBest =
                bestPresetValue !== null && score === bestPresetValue && selectedModels.length > 1;
              return (
                <span className="inline-flex flex-wrap items-center justify-end sm:justify-start gap-1">
                  <span
                    className={
                      isBest ? 'vr-badge vr-badge--accent tnum' : 'font-semibold text-carbon'
                    }
                  >
                    {score.toFixed(1)} / 100{isBest ? ' · 최고' : ''}
                  </span>
                  {breakdown?.usedGeneralFallback && (
                    <span className="text-xs text-ink-variant">(종합 대체)</span>
                  )}
                </span>
              );
            },
          },
        ]
      : []),
    {
      label: '종합 성능 (Epoch ECI)',
      render: (m) => {
        const v = m.benchmarks.general;
        if (v === null) return <span className="text-ink-variant">미집계</span>;
        const isBest = bestGeneral !== null && v === bestGeneral && selectedModels.length > 1;
        return <span className={isBest ? 'font-semibold text-accent-ink' : ''}>{v.toFixed(1)}{isBest ? ' · 최고' : ''}</span>;
      },
    },
    {
      label: '코딩 성능',
      render: (m) => {
        const v = m.benchmarks.coding;
        if (v === null) return <span className="text-ink-variant">미집계</span>;
        const isBest = bestCoding !== null && v === bestCoding && selectedModels.length > 1;
        return <span className={isBest ? 'font-semibold text-accent-ink' : ''}>{v.toFixed(1)}{isBest ? ' · 최고' : ''}</span>;
      },
    },
    {
      label: '추론 성능',
      render: (m) => {
        const v = m.benchmarks.reasoning;
        if (v === null) return <span className="text-ink-variant">미집계</span>;
        const isBest = bestReasoning !== null && v === bestReasoning && selectedModels.length > 1;
        return <span className={isBest ? 'font-semibold text-accent-ink' : ''}>{v.toFixed(1)}{isBest ? ' · 최고' : ''}</span>;
      },
    },
  ];

  const activeIds = type === 'plans' ? planIds : modelIds;
  const activeMissingIds = type === 'plans' ? missingPlanIds : missingModelIds;
  const isLoadingActive = loadingByType[type];
  const activeError = activeMissingIds.length > 0 ? errorByType[type] : null;
  const activeSelectedRefs = useMemo(
    () =>
      (type === 'plans'
        ? planIds.map((id) => planIndexById[id])
        : modelIds.map((id) => modelIndexById[id])
      ).filter((item): item is ComparePlanIndexItem | CompareModelIndexItem => Boolean(item)),
    [type, planIds, modelIds, planIndexById, modelIndexById]
  );
  const activeItems = (type === 'plans' ? selectedPlans : selectedModels) as {
    id: string;
    name: string;
  }[];
  const allItems = type === 'plans' ? planIndex : modelIndex;
  const filteredPickerItems = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    if (!q) return allItems;
    return allItems.filter((item) => {
      const vendor = 'vendor' in item ? item.vendor : '';
      const provider = 'provider' in item ? item.provider : '';
      return `${item.name} ${item.id} ${vendor} ${provider}`.toLowerCase().includes(q);
    });
  }, [allItems, pickerQuery]);

  const pickerStatusMessage =
    filteredPickerItems.length === 0
      ? '검색어와 일치하는 항목이 없습니다.'
      : `전체 ${allItems.length}개 중 ${filteredPickerItems.length}개 표시 중.`;

  return (
    <div className="space-y-2 sm:space-y-6">
      <section aria-label="비교 대상 선택" className="surface-frame p-2.5 sm:p-5 space-y-1.5 sm:space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3">
          <ScrollablePillStrip
            ariaLabel="비교 유형 선택"
            prevLabel="이전 비교 유형 보기"
            nextLabel="다음 비교 유형 보기"
            prevTestId="compare-type-scroll-prev"
            nextTestId="compare-type-scroll-next"
            wrapperClassName="min-w-0 max-w-full"
          >
            <button
              type="button"
              aria-pressed={type === 'plans'}
              onClick={() => {
                setType('plans');
                setPickerQuery('');
                if (planIds.length === 0) {
                  setPickerExpanded(true);
                }
                setSelectionNotice(`구독 플랜 비교로 전환됨. 현재 ${planIds.length} / 4개 선택됨.`);
                setSelectionNoticeKey((k) => k + 1);
              }}
              className={`vr-preset-tab ${type === 'plans' ? 'vr-preset-tab--active' : ''}`}
            >
              구독 플랜 비교
            </button>
            <button
              type="button"
              aria-pressed={type === 'models'}
              onClick={() => {
                setType('models');
                setPickerQuery('');
                if (modelIds.length === 0) {
                  setPickerExpanded(true);
                }
                setSelectionNotice(`AI 모델 비교로 전환됨. 현재 ${modelIds.length} / 4개 선택됨.`);
                setSelectionNoticeKey((k) => k + 1);
              }}
              className={`vr-preset-tab ${type === 'models' ? 'vr-preset-tab--active' : ''}`}
            >
              AI 모델 비교
            </button>
          </ScrollablePillStrip>
          <div className="flex flex-wrap items-center gap-2">
            {type === 'models' && (
              <button
                type="button"
                aria-pressed={pricingWindow === 'off-peak'}
                onClick={() =>
                  setPricingWindow((prev) => (prev === 'off-peak' ? 'standard' : 'off-peak'))
                }
                title="공식 Off-Peak UTC 할인 단가가 공개된 모델에 오프피크 요금을 적용합니다"
                className={`vr-pill vr-pill--sm ${
                  pricingWindow === 'off-peak' ? 'vr-pill--selected' : 'vr-pill--outline'
                }`}
              >
                Off-Peak {pricingWindow === 'off-peak' ? '적용' : '미적용'}
              </button>
            )}
            <span className="tnum text-xs text-ink-variant">
              선택됨 <strong className="text-carbon">{activeIds.length}</strong> / 4
            </span>
          </div>
        </div>

        {activeSelectedRefs.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-2.5 sm:pt-3 border-t border-hairline">
            <span className="ledger-label mr-1">선택됨:</span>
            {activeSelectedRefs.map((item) => (
              <span
                key={item.id}
                className="inline-flex items-center rounded-full bg-accent pl-3 pr-1 py-0.5 text-xs font-semibold text-paper"
              >
                <span className="min-w-0 break-words">{item.name.split(' (')[0]}</span>
                <button
                  type="button"
                  aria-label={`${item.name} 비교에서 제거`}
                  onClick={() => (type === 'plans' ? togglePlan(item.id) : toggleModel(item.id))}
                  className="ml-0.5 inline-flex h-7 w-7 min-h-7 min-w-7 shrink-0 items-center justify-center rounded-full text-paper hover:bg-accent-hover cursor-pointer transition-colors"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="pt-1.5 border-t border-hairline sm:hidden">
          <button
            type="button"
            aria-expanded={pickerExpanded}
            aria-controls="compare-picker-panel"
            onClick={() => {
              const next = !pickerExpanded;
              setPickerExpanded(next);
              setSelectionNotice(
                next
                  ? `비교 항목 선택 목록이 열렸습니다. 전체 ${allItems.length}개.`
                  : '비교 항목 선택 목록이 접혔습니다.'
              );
              setSelectionNoticeKey((k) => k + 1);
            }}
            className="vr-control-outline flex w-full min-h-10 items-center justify-center gap-1.5 rounded-btn bg-stone px-3 py-2 text-xs font-semibold text-carbon hover:bg-stone-low cursor-pointer"
          >
            <span>
              {pickerExpanded
                ? `비교 항목 접기 (${allItems.length}개)`
                : `비교 항목 추가·변경 (${allItems.length}개)`}
            </span>
            {pickerExpanded ? (
              <ChevronUp className="h-4 w-4 shrink-0 text-ink-variant" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-4 w-4 shrink-0 text-ink-variant" aria-hidden="true" />
            )}
          </button>
        </div>

        <div
          id="compare-picker-panel"
          className={pickerExpanded ? 'block space-y-3' : 'hidden sm:block sm:space-y-3'}
        >
          {allItems.length > 20 && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-hairline">
              <SearchInput
                value={pickerQuery}
                onChange={setPickerQuery}
                placeholder="비교할 플랜·모델명 검색..."
                ariaLabel="비교할 항목 검색"
                className="w-full sm:w-72"
              />
              <span className="tnum text-xs text-ink-variant">
                표시 중 <strong className="text-carbon">{filteredPickerItems.length}</strong> / 전체 {allItems.length}
              </span>
            </div>
          )}

          <div
            className={`flex flex-wrap gap-1.5 ${
              allItems.length > 20 ? 'max-h-52 overflow-y-auto pr-1 pt-2' : 'pt-3 border-t border-hairline'
            }`}
          >
            {filteredPickerItems.map((item) => {
              const selected = activeIds.includes(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => (type === 'plans' ? togglePlan(item.id) : toggleModel(item.id))}
                  className={`vr-pill vr-pill--sm ${
                    selected ? 'vr-pill--active' : 'vr-pill--outline'
                  }`}
                >
                  {selected ? (
                    <Check className="h-3 w-3 shrink-0" aria-hidden="true" />
                  ) : (
                    <Scale className="h-3 w-3 shrink-0" aria-hidden="true" />
                  )}
                  <span>{item.name.split(' (')[0]}</span>
                </button>
              );
            })}
            {filteredPickerItems.length === 0 && (
              <p className="py-4 text-xs text-ink-variant">검색어와 일치하는 항목이 없습니다.</p>
            )}
          </div>
        </div>
      </section>

      <LiveStatus
        message={selectionNotice}
        announcementKey={selectionNoticeKey}
        visuallyHidden
        announceOnMount={false}
      />
      <LiveStatus
        message={pickerStatusMessage}
        debounceMs={300}
        visuallyHidden
        announceOnMount={false}
      />

      {isLoadingActive && (
        <div
          role="status"
          aria-live="polite"
          className="surface-frame px-3.5 py-2.5 sm:px-4 sm:py-3 flex items-center gap-2 text-xs text-ink-variant"
        >
          <Loader2
            className="h-3.5 w-3.5 animate-spin text-accent-ink shrink-0"
            aria-hidden="true"
          />
          <span>
            선택한 {type === 'plans' ? '구독 플랜' : 'AI 모델'} 상세 데이터를 불러오는 중입니다...
          </span>
        </div>
      )}

      {type === 'models' && activePreset && (
        <div
          className="max-[360px]:hidden flex flex-wrap items-center gap-x-2 gap-y-0.5 px-0.5"
          data-testid="compare-active-preset"
        >
          <span className="vr-badge vr-badge--soft font-semibold text-carbon">
            기준 작업: {activePreset.label}
          </span>
          <span className="tnum text-micro sm:text-xs text-ink-variant">
            {formatPresetScenario(activePreset)}
          </span>
        </div>
      )}

      {activeError && (
        <div
          role="alert"
          className="rounded-card border border-caution-border bg-caution-bg p-3.5 sm:p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-caution-ink"
        >
          <div className="flex items-start gap-2 min-w-0">
            <AlertCircle
              className="h-4 w-4 shrink-0 mt-0.5 text-caution-ink"
              aria-hidden="true"
            />
            <p className="leading-relaxed">{activeError}</p>
          </div>
          <button
            type="button"
            onClick={retryActiveFetch}
            className="inline-flex items-center gap-1.5 rounded-btn border border-caution-border bg-paper px-3 py-1.5 text-xs font-semibold text-carbon hover:bg-stone-low transition-colors cursor-pointer shrink-0"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>다시 시도</span>
          </button>
        </div>
      )}

      {activeIds.length === 0 ? (
        <EmptyState
          icon={<Scale className="h-6 w-6" />}
          title={
            type === 'plans'
              ? '비교할 구독 플랜을 위에서 선택하세요 (최대 4개).'
              : '비교할 모델을 위에서 선택하세요 (최대 4개).'
          }
          description="디렉토리 카드의 ‘비교’ 버튼으로 선택하면 이 페이지로 바로 연결됩니다."
          action={{
            label: type === 'plans' ? '플랜 원장으로 이동' : '모델 카탈로그로 이동',
            href: type === 'plans' ? '/plans' : '/models',
            icon: <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />,
          }}
        />
      ) : activeItems.length === 0 ? null : (
        <>
          <section
            aria-label={type === 'plans' ? '구독 플랜 항목별 비교 카드' : 'AI 모델 항목별 비교 카드'}
            className="space-y-3 sm:hidden"
          >
            {(type === 'plans' ? planRows : modelRows).map((row) => (
              <article key={row.label} className="surface-frame overflow-hidden">
                <header className="bg-stone-low px-3.5 py-2 border-b border-hairline">
                  <h2 className="text-xs font-bold tracking-tight text-carbon">{row.label}</h2>
                </header>
                <dl className="divide-y divide-hairline px-3.5">
                  {(type === 'plans' ? selectedPlans : selectedModels).map((item) => (
                    <div
                      key={item.id}
                      className="flex items-start justify-between gap-3 py-2.5 text-xs"
                    >
                      <dt className="min-w-0 break-words font-medium text-ink-variant">
                        {item.name.split(' (')[0]}
                      </dt>
                      <dd className="min-w-0 max-w-[62%] break-words text-right tnum font-semibold text-carbon">
                        {row.render(item as never)}
                      </dd>
                    </div>
                  ))}
                </dl>
              </article>
            ))}

            {type === 'plans' && (
              <article className="surface-frame overflow-hidden">
                <header className="bg-stone-low px-3.5 py-2 border-b border-hairline">
                  <h2 className="text-xs font-bold tracking-tight text-carbon">요금 원장 열기</h2>
                </header>
                <dl className="divide-y divide-hairline px-3.5">
                  {selectedPlans.map((p) => (
                    <div
                      key={p.id}
                      className="flex items-center justify-between gap-3 py-2.5 text-xs"
                    >
                      <dt className="min-w-0 break-words font-medium text-ink-variant">
                        {p.name.split(' (')[0]}
                      </dt>
                      <dd className="shrink-0">
                        <PlanChip planId={p.id} variant="action">
                          원장 · 출처
                          <SrOnlyContext>{p.name}</SrOnlyContext>
                          <ArrowRight className="h-3 w-3" aria-hidden="true" />
                        </PlanChip>
                      </dd>
                    </div>
                  ))}
                </dl>
              </article>
            )}

            {type === 'models' && (
              <article className="surface-frame overflow-hidden">
                <header className="bg-stone-low px-3.5 py-2 border-b border-hairline">
                  <h2 className="text-xs font-bold tracking-tight text-carbon">제공 구독 플랜</h2>
                </header>
                <dl className="divide-y divide-hairline px-3.5">
                  {selectedModels.map((m) => {
                    const holder = planIndex.filter((p) => p.includedModelIds.includes(m.id));
                    return (
                      <div
                        key={m.id}
                        className="flex items-start justify-between gap-3 py-2.5 text-xs"
                      >
                        <dt className="min-w-0 break-words font-medium text-ink-variant">
                          {m.name.split(' (')[0]}
                        </dt>
                        <dd className="min-w-0 max-w-[65%]">
                          <div className="flex flex-wrap justify-end gap-1">
                            {holder.length > 0 ? (
                              holder.slice(0, 4).map((p) => (
                                <PlanChip key={p.id} planId={p.id} label={p.name} />
                              ))
                            ) : (
                              <span className="text-ink-variant">미포함</span>
                            )}
                          </div>
                        </dd>
                      </div>
                    );
                  })}
                </dl>
              </article>
            )}
          </section>

          <div
            tabIndex={0}
            role="region"
            aria-labelledby="compare-table-caption"
            className="ledger-table-region hidden sm:block"
          >
            <table className="ledger-table">
              <caption id="compare-table-caption" className="sr-only">
                {type === 'plans' ? '구독 플랜 나란히 비교표' : 'AI 모델 나란히 비교표'}
              </caption>
              <thead>
                <tr className="border-b border-hairline text-left">
                  <th scope="col" className="px-4 py-3 ledger-label min-w-[150px]">비교 항목</th>
                  {activeItems.map((item) => (
                    <th scope="col" key={item.id} className="px-4 py-3 min-w-[180px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0 break-words text-sm font-semibold normal-case tracking-normal text-carbon">
                          {item.name}
                        </span>
                        <button
                          type="button"
                          aria-label={`${item.name} 비교에서 제거`}
                          onClick={() => (type === 'plans' ? togglePlan(item.id) : toggleModel(item.id))}
                          className="vr-icon-btn shrink-0 h-7 w-7 min-h-7 min-w-7 rounded-tag text-ink-variant hover:text-carbon hover:bg-stone-low"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {(type === 'plans' ? planRows : modelRows).map((row) => (
                  <tr key={row.label} className="vr-row">
                    <th scope="row" className="px-4 py-3 text-left text-xs font-medium text-ink-variant">
                      {row.label}
                    </th>
                    {(type === 'plans' ? selectedPlans : selectedModels).map((item) => (
                      <td key={item.id} className="px-4 py-3 tnum text-xs text-carbon">
                        {row.render(item as never)}
                      </td>
                    ))}
                  </tr>
                ))}
                {type === 'plans' && (
                  <tr className="vr-row">
                    <th scope="row" className="px-4 py-3 text-left text-xs font-medium text-ink-variant">
                      요금 원장 열기
                    </th>
                    {selectedPlans.map((p) => (
                      <td key={p.id} className="px-4 py-3">
                        <PlanChip planId={p.id} variant="action">
                          원장 · 출처
                          <SrOnlyContext>{p.name}</SrOnlyContext>
                          <ArrowRight className="h-3 w-3" aria-hidden="true" />
                        </PlanChip>
                      </td>
                    ))}
                  </tr>
                )}
                {type === 'models' && (
                  <tr className="vr-row">
                    <th scope="row" className="px-4 py-3 text-left text-xs font-medium text-ink-variant">
                      제공 구독 플랜
                    </th>
                    {selectedModels.map((m) => {
                      const holder = planIndex.filter((p) => p.includedModelIds.includes(m.id));
                      return (
                        <td key={m.id} className="px-4 py-3">
                          <div className="flex flex-wrap gap-1">
                            {holder.slice(0, 4).map((p) => (
                              <PlanChip key={p.id} planId={p.id} label={p.name} />
                            ))}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      <p className="tnum text-xs text-ink-variant px-0.5">
        미확인 수치는 추측 없이 &lsquo;미공개&rsquo;로 표기합니다 (데이터 기준 null 처리). 각 모델은 실제 단가 출처 티어(1차 문서 검증 · 복수 카탈로그 교차 · 단일 카탈로그 · 정적 시드), 출처 링크, 확인 시각을 함께 제공합니다.
      </p>
    </div>
  );
}
