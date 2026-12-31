import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  CatalogTaskPreset,
  CompareModel,
  ComparePlan,
  ComparePlanIndexItem,
  CompareModelIndexItem,
} from '../lib/island-props';
import { loadCompareModels, loadComparePlans, loadCompareTaskPresets } from '../lib/compare-loader';
import {
  calcSupplyCostPerIntelligence,
  calcValueIndex,
  isModalityCompatible,
  supplyCostUsdForModel,
  valueRateBreakdownForPreset,
  type PricingWindow,
  type ValueRateBreakdown,
} from '../../../../shared/pricing';
import {
  buildCompareSearchParams,
  parseCompareSearchFromIndex,
  replaceUrlSearch,
  type CompareType,
} from '../lib/url-state';
import { filterComparePickerItems } from '../engine/compare';

export type UseCompareViewReturn = ReturnType<typeof useCompareView>;

export function useCompareView({
  initialPlans,
  initialModels,
  planIndex,
  modelIndex,
  defaultPlanIds,
  defaultModelIdsByPreset,
  presetIds,
  defaultPreset,
}: {
  initialPlans: ComparePlan[];
  initialModels: CompareModel[];
  planIndex: ComparePlanIndexItem[];
  modelIndex: CompareModelIndexItem[];
  defaultPlanIds: string[];
  defaultModelIdsByPreset: Record<string, string[]>;
  presetIds: string[];
  defaultPreset?: CatalogTaskPreset;
}) {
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

  const supplyCostByModelId = useMemo(() => {
    const map = new Map<string, number | null>();
    for (const m of selectedModels) {
      map.set(
        m.id,
        m.modality === 'text' ? supplyCostUsdForModel(m, { pricingWindow }).supplyCostUsd : null
      );
    }
    return map;
  }, [selectedModels, pricingWindow]);

  const costPerIntelligenceByModelId = useMemo(() => {
    const map = new Map<string, number | null>();
    for (const m of selectedModels) {
      const supply = supplyCostByModelId.get(m.id) ?? null;
      const score = breakdownsByModelId.get(m.id)?.performanceScore ?? m.benchmarks.general ?? null;
      map.set(m.id, calcSupplyCostPerIntelligence(supply, score));
    }
    return map;
  }, [selectedModels, supplyCostByModelId, breakdownsByModelId]);

  const valueIndexByModelId = useMemo(() => {
    const map = new Map<string, number | null>();
    for (const m of selectedModels) {
      const supply = supplyCostByModelId.get(m.id) ?? null;
      const score = breakdownsByModelId.get(m.id)?.performanceScore ?? m.benchmarks.general ?? null;
      map.set(m.id, calcValueIndex(score, supply));
    }
    return map;
  }, [selectedModels, supplyCostByModelId, breakdownsByModelId]);

  const cheapestSupplyCost = useMemo(() => {
    if (!allSelectedModelsText) return null;
    const vals = selectedModels
      .map((m) => supplyCostByModelId.get(m.id) ?? null)
      .filter((v): v is number => v !== null);
    return vals.length ? Math.min(...vals) : null;
  }, [selectedModels, supplyCostByModelId, allSelectedModelsText]);

  const bestCostPerIntelligence = useMemo(() => {
    if (!allSelectedModelsText) return null;
    const vals = selectedModels
      .map((m) => costPerIntelligenceByModelId.get(m.id) ?? null)
      .filter((v): v is number => v !== null);
    return vals.length ? Math.min(...vals) : null;
  }, [selectedModels, costPerIntelligenceByModelId, allSelectedModelsText]);

  const bestValueIndex = useMemo(() => {
    if (!allSelectedModelsText) return null;
    const vals = selectedModels
      .map((m) => valueIndexByModelId.get(m.id) ?? null)
      .filter((v): v is number => v !== null);
    return vals.length ? Math.max(...vals) : null;
  }, [selectedModels, valueIndexByModelId, allSelectedModelsText]);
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
  const filteredPickerItems = useMemo(
    () => filterComparePickerItems(allItems, pickerQuery),
    [allItems, pickerQuery]
  );

  const pickerStatusMessage =
    filteredPickerItems.length === 0
      ? '검색어와 일치하는 항목이 없습니다.'
      : `전체 ${allItems.length}개 중 ${filteredPickerItems.length}개 표시 중.`;

  return {
    type,
    setType,
    planIds,
    setPlanIds,
    modelIds,
    setModelIds,
    presetId,
    setPresetId,
    pricingWindow,
    setPricingWindow,
    fullPresets,
    setFullPresets,
    hydrated,
    setHydrated,
    pickerQuery,
    setPickerQuery,
    pickerExpanded,
    setPickerExpanded,
    selectionNotice,
    setSelectionNotice,
    selectionNoticeKey,
    setSelectionNoticeKey,
    plansById,
    setPlansById,
    modelsById,
    setModelsById,
    loadingByType,
    setLoadingByType,
    errorByType,
    setErrorByType,
    retryNonce,
    setRetryNonce,
    missingPlanIds,
    missingModelIds,
    selectedPlans,
    selectedModels,
    togglePlan,
    toggleModel,
    retryActiveFetch,
    activePreset,
    cheapestPlanMonthly,
    highestPlanCredit,
    allSelectedModelsText,
    cheapestModelInput,
    breakdownsByModelId,
    showPresetCostRow,
    showPresetValueRow,
    cheapestPresetCost,
    bestPresetValue,
    supplyCostByModelId,
    costPerIntelligenceByModelId,
    valueIndexByModelId,
    cheapestSupplyCost,
    bestCostPerIntelligence,
    bestValueIndex,
    bestGeneral,
    bestCoding,
    bestReasoning,
    activeIds,
    activeMissingIds,
    isLoadingActive,
    activeError,
    activeSelectedRefs,
    activeItems,
    allItems,
    filteredPickerItems,
    pickerStatusMessage,
    planIndex,
    modelIndex,
  };
}
