import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpDown, ChevronDown, LayoutGrid, Search, Table2 } from 'lucide-react';
import {
  compareCatalogModelsByValueDesc,
  type CatalogModel,
  type CatalogPlanRef,
  type CatalogTaskPreset,
  type InitialCatalogModel,
} from '../lib/island-props';
import type { PricingProvenanceTier } from '../../shared/schema';
import {
  formatContextTokens,
  formatNativePricing,
  formatProvenanceSources,
  formatUsdRate,
  formatUtcDate,
  formatUtcTimestamp,
  hasAnyOfficialRate,
  isRecordStale,
  MODEL_MODALITY_LABELS,
  PERFORMANCE_TIER_LABELS,
  PROVENANCE_TIER_BADGE_CLASS,
  PROVENANCE_TIER_DESCRIPTIONS,
  PROVENANCE_TIER_LABELS,
  PROVENANCE_TIER_SHORT_LABELS,
} from '../lib/format';
import {
  isModalityCompatible,
  valueRateBreakdownForPreset,
  type ValueRateBreakdown,
} from '../../shared/pricing';
import { ModelLogo } from './ModelLogo';
import { SearchInput } from './SearchInput';
import { EmptyState } from './EmptyState';
import { PlanChip } from './PlanChip';
import { LiveStatus } from './LiveStatus';
import { PaginationControls } from './PaginationControls';
import { ScrollablePillStrip } from './ScrollablePillStrip';
import { SrOnlyContext, ToggleGroup } from './a11y';
import { InfoTooltip } from './InfoTooltip';
import { useProgressivePagination } from '../lib/useProgressivePagination';
import { loadFullCatalogModels } from '../lib/catalog-loader';
import { parseModelsSearch } from '../lib/url-state';
import { ErrorBoundary } from './ErrorBoundary';
import { AssumptionsDisclosure } from './AssumptionsDisclosure';
import { TableSkeleton } from './TableSkeleton';

interface ModelsCatalogProps {
  models: InitialCatalogModel[];
  plans: CatalogPlanRef[];
  presets: CatalogTaskPreset[];
  referenceTime?: string;
  totalModelCount?: number;
  totalActiveCount?: number;
  totalCautionCount?: number;
}

type ModalityTab = 'all' | 'text' | 'audio' | 'image' | 'video';
type ProvenanceFilter = 'all' | PricingProvenanceTier;
type SortKey = 'value-desc' | 'intelligence-desc' | 'cost-asc' | 'input-asc' | 'context-desc' | 'name-asc';
type CatalogLoadStatus = 'idle' | 'loading' | 'loaded' | 'error';

export function ModelsCatalog(props: ModelsCatalogProps) {
  return (
    <ErrorBoundary label="AI 모델 카탈로그">
      <ModelsCatalogInner {...props} />
    </ErrorBoundary>
  );
}

function ModelsCatalogInner({
  models,
  plans,
  presets,
  referenceTime,
  totalModelCount,
  totalActiveCount,
  totalCautionCount,
}: ModelsCatalogProps) {
  const defaultPresetId = presets[0]?.id ?? 'coding';
  const [fullModels, setFullModels] = useState<CatalogModel[] | null>(null);
  const [catalogStatus, setCatalogStatus] = useState<CatalogLoadStatus>('idle');
  const [modality, setModality] = useState<ModalityTab>('all');
  const [provenanceFilter, setProvenanceFilter] = useState<ProvenanceFilter>('all');
  const [minContext, setMinContext] = useState<number>(0);
  const [presetId, setPresetId] = useState<string>(defaultPresetId);
  const [sortBy, setSortBy] = useState<SortKey>('value-desc');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [viewMode, setViewMode] = useState<'cards' | 'table'>('cards');
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState<boolean>(false);
  const [filterDebounceMs, setFilterDebounceMs] = useState<number>(0);
  const [paginationNotice, setPaginationNotice] = useState<string>('');
  const [paginationNoticeKey, setPaginationNoticeKey] = useState<number>(0);
  const pendingUrlSearchRef = useRef<string | null>(null);
  const isMountedRef = useRef<boolean>(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const isCatalogAlreadyComplete =
    fullModels !== null ||
    (totalModelCount === undefined && models.every((m) => Array.isArray(m.highlights)));

  const activeModels: InitialCatalogModel[] = fullModels ?? models;

  const ensureFullCatalog = useCallback(() => {
    if (isCatalogAlreadyComplete) return;
    setCatalogStatus('loading');
    void loadFullCatalogModels()
      .then((loaded) => {
        if (!isMountedRef.current) return;
        setFullModels(loaded);
        setCatalogStatus('loaded');
      })
      .catch(() => {
        if (!isMountedRef.current) return;
        setCatalogStatus('error');
      });
  }, [isCatalogAlreadyComplete]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.location.search) return;
    const search = window.location.search;
    const params = new URLSearchParams(search);
    const rawModel = params.get('model')?.trim() ?? '';
    const rawQuery = params.get('q')?.trim() ?? '';
    const rawPreset = params.get('preset')?.trim() ?? '';

    if (!rawModel && !rawQuery && !rawPreset) return;

    const parsed = parseModelsSearch(search, models, presets);

    if (parsed.presetId) {
      setPresetId(parsed.presetId);
      if (parsed.presetId !== defaultPresetId) {
        ensureFullCatalog();
      }
    }

    if (rawModel) {
      if (parsed.highlightedModelId) {
        setSearchQuery(parsed.searchQuery);
      } else {
        pendingUrlSearchRef.current = search;
        ensureFullCatalog();
      }
      return;
    }

    if (parsed.searchQuery) {
      setSearchQuery(parsed.searchQuery);
      ensureFullCatalog();
    }
    // Hydrate URL query state on mount only to preserve SSR/client hydration parity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!fullModels || !pendingUrlSearchRef.current) return;
    const pendingSearch = pendingUrlSearchRef.current;
    pendingUrlSearchRef.current = null;
    const parsed = parseModelsSearch(pendingSearch, fullModels, presets);
    if (parsed.presetId) {
      setPresetId(parsed.presetId);
    }
    if (parsed.searchQuery) {
      setSearchQuery(parsed.searchQuery);
    }
  }, [fullModels, presets]);

  const preset = presets.find((p) => p.id === presetId) ?? presets[0];

  const effectiveReferenceTime = useMemo(() => {
    if (referenceTime) return referenceTime;
    return (
      activeModels
        .map((r) => r.lastVerifiedAt)
        .sort()
        .at(-1) ?? new Date().toISOString()
    );
  }, [referenceTime, activeModels]);

  const planByModel = useMemo(() => {
    const map = new Map<string, CatalogPlanRef[]>();
    for (const plan of plans) {
      if (plan.status && plan.status !== 'active') continue;
      for (const mid of plan.includedModelIds) {
        const list = map.get(mid) ?? [];
        if (!list.some((x) => x.id === plan.id)) list.push(plan);
        map.set(mid, list);
      }
    }
    return map;
  }, [plans]);

  const breakdownOf = (m: InitialCatalogModel): ValueRateBreakdown =>
    valueRateBreakdownForPreset(m, preset);

  const filteredModels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return activeModels
      .filter((m) => {
        if (m.status === 'retired') return false;
        if (modality !== 'all' && m.modality !== modality) return false;
        if (provenanceFilter !== 'all' && m.pricingProvenance.tier !== provenanceFilter) return false;
        if (minContext > 0 && (m.contextWindow ?? 0) < minContext) return false;
        if (q) {
          const text = [m.name, m.provider, m.apiModelId, m.summary, ...(m.highlights ?? [])]
            .join(' ')
            .toLowerCase();
          if (!text.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'value-desc') {
          return compareCatalogModelsByValueDesc(a, b, preset);
        }
        if (sortBy === 'intelligence-desc') {
          const ia = breakdownOf(a).performanceScore;
          const ib = breakdownOf(b).performanceScore;
          if (ia !== null && ib !== null && ia !== ib) return ib - ia;
          if ((ia === null) !== (ib === null)) return ia === null ? 1 : -1;
          return a.name.localeCompare(b.name);
        }
        if (sortBy === 'cost-asc') {
          const ca = breakdownOf(a).costPerTask;
          const cb = breakdownOf(b).costPerTask;
          if (ca === null && cb === null) return 0;
          if (ca === null) return 1;
          if (cb === null) return -1;
          return ca - cb;
        }
        if (sortBy === 'input-asc') {
          return (
            (a.officialPricing.inputPer1M ?? Number.POSITIVE_INFINITY) -
            (b.officialPricing.inputPer1M ?? Number.POSITIVE_INFINITY)
          );
        }
        if (sortBy === 'context-desc') {
          return (b.contextWindow ?? 0) - (a.contextWindow ?? 0);
        }
        return a.name.localeCompare(b.name);
      });
  }, [activeModels, modality, provenanceFilter, minContext, sortBy, searchQuery, preset]);

  const formatTriple = (inRate: number | null, cacheRate: number | null, outRate: number | null) => {
    if (inRate === null && outRate === null) return '미공개';
    return `${formatUsdRate(inRate)} / ${formatUsdRate(cacheRate)} / ${formatUsdRate(outRate)}`;
  };

  const isDefaultUnfilteredView =
    modality === 'all' &&
    provenanceFilter === 'all' &&
    minContext === 0 &&
    searchQuery.trim() === '';
  const usePrecomputedTotals = fullModels === null && isDefaultUnfilteredView;

  const effectiveTotalCount =
    usePrecomputedTotals && totalModelCount !== undefined
      ? totalModelCount
      : filteredModels.length;

  const verifiedActiveCount = useMemo(
    () =>
      usePrecomputedTotals && totalActiveCount !== undefined
        ? totalActiveCount
        : filteredModels.filter((m) => m.status === 'active').length,
    [usePrecomputedTotals, totalActiveCount, filteredModels]
  );
  const cautionCount = useMemo(
    () =>
      usePrecomputedTotals && totalCautionCount !== undefined
        ? totalCautionCount
        : filteredModels.filter((m) => m.status === 'caution').length,
    [usePrecomputedTotals, totalCautionCount, filteredModels]
  );

  const paginationResetKey = `${modality}|${provenanceFilter}|${minContext}|${presetId}|${sortBy}|${searchQuery}`;
  const {
    pageSize,
    visibleCount,
    showMore,
    showAll,
  } = useProgressivePagination(effectiveTotalCount, paginationResetKey);

  const visibleModels = useMemo(
    () => filteredModels.slice(0, visibleCount),
    [filteredModels, visibleCount]
  );

  const displayedCount = visibleModels.length;
  const remainingCount = Math.max(0, effectiveTotalCount - displayedCount);

  const activeSecondaryFilterCount =
    (provenanceFilter !== 'all' ? 1 : 0) +
    (minContext !== 0 ? 1 : 0) +
    (presetId !== defaultPresetId ? 1 : 0) +
    (sortBy !== 'value-desc' ? 1 : 0);

  const handleShowMore = () => {
    const nextCount = Math.min(effectiveTotalCount, visibleCount + pageSize);
    if (nextCount > activeModels.length) {
      ensureFullCatalog();
    }
    showMore();
    setPaginationNotice(`전체 ${effectiveTotalCount}종 중 ${nextCount}종 모델을 표시합니다.`);
    setPaginationNoticeKey((k) => k + 1);
  };

  const handleShowAll = () => {
    if (effectiveTotalCount > activeModels.length) {
      ensureFullCatalog();
    }
    showAll();
    setPaginationNotice(`전체 ${effectiveTotalCount}종 모델을 모두 표시합니다.`);
    setPaginationNoticeKey((k) => k + 1);
  };

  const filterStatusMessage =
    catalogStatus === 'loading'
      ? `전체 모델 카탈로그(${effectiveTotalCount}종)를 불러오는 중입니다.`
      : effectiveTotalCount === 0
        ? '선택한 필터 조건과 일치하는 모델이 없습니다.'
        : `검증 모델 ${effectiveTotalCount}종 표시 중 (프리셋: ${preset.label}).`;

  const resetFilters = () => {
    setFilterDebounceMs(0);
    setModality('all');
    setProvenanceFilter('all');
    setMinContext(0);
    setSearchQuery('');
    setPaginationNotice('');
  };

  return (
    <div className="space-y-3 sm:space-y-6">
      {/* Unified Filter & Sort Toolbar */}
      <section aria-label="모델 필터 및 정렬" className="surface-frame p-3 sm:p-4 space-y-2.5 sm:space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 sm:gap-3">
          <ScrollablePillStrip
            ariaLabel="모달리티 필터"
            prevLabel="이전 모달리티 필터 보기"
            nextLabel="다음 모달리티 필터 보기"
            prevTestId="modality-scroll-prev"
            nextTestId="modality-scroll-next"
            wrapperClassName="min-w-0"
          >
            {(
              [
                { id: 'all', label: '전체 모달리티' },
                { id: 'text', label: MODEL_MODALITY_LABELS.text },
                { id: 'audio', label: MODEL_MODALITY_LABELS.audio },
                { id: 'image', label: MODEL_MODALITY_LABELS.image },
                { id: 'video', label: MODEL_MODALITY_LABELS.video },
              ] as const
            ).map((tab) => {
              const active = modality === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    if (tab.id !== modality) {
                      ensureFullCatalog();
                    }
                    setFilterDebounceMs(0);
                    setPaginationNotice('');
                    setModality(tab.id);
                  }}
                  className={`vr-preset-tab ${active ? 'vr-preset-tab--active' : ''}`}
                >
                  {tab.label}
                </button>
              );
            })}
          </ScrollablePillStrip>
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 shrink-0">
            <SearchInput
              value={searchQuery}
              onChange={(val) => {
                if (val.trim().length > 0) {
                  ensureFullCatalog();
                }
                setFilterDebounceMs(300);
                setPaginationNotice('');
                setSearchQuery(val);
              }}
              placeholder="모델명, 제조사 검색..."
              ariaLabel="모델 카탈로그 검색"
              className="w-full sm:w-60"
            />
            <div className="flex items-center justify-between gap-2 sm:contents">
              <ToggleGroup aria-label="목록 표시 방식" className="inline-flex self-start sm:self-auto rounded-btn border border-control-border bg-stone-low p-0.5 shrink-0">
                <button
                  type="button"
                  aria-pressed={viewMode === 'cards'}
                  onClick={() => setViewMode('cards')}
                  className={`inline-flex cursor-pointer items-center gap-1 rounded-tag px-2.5 py-1 text-xs transition-colors ${
                    viewMode === 'cards' ? 'bg-paper text-carbon font-semibold' : 'text-ink-variant hover:text-carbon'
                  }`}
                >
                  <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>카드</span>
                </button>
                <button
                  type="button"
                  aria-pressed={viewMode === 'table'}
                  onClick={() => {
                    if (viewMode !== 'table') {
                      ensureFullCatalog();
                    }
                    setViewMode('table');
                  }}
                  className={`inline-flex cursor-pointer items-center gap-1 rounded-tag px-2.5 py-1 text-xs transition-colors ${
                    viewMode === 'table' ? 'bg-paper text-carbon font-semibold' : 'text-ink-variant hover:text-carbon'
                  }`}
                >
                  <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>원장 표</span>
                </button>
              </ToggleGroup>

              <button
                type="button"
                aria-expanded={mobileFiltersOpen}
                aria-controls="models-secondary-filters"
                onClick={() => setMobileFiltersOpen((open) => !open)}
                className="sm:hidden inline-flex cursor-pointer items-center gap-1.5 rounded-btn border border-control-border bg-stone-low px-3 py-1.5 text-xs font-semibold text-carbon hover:bg-stone-hover transition-colors"
                data-mobile-filter-toggle
              >
                <span>상세 필터 · 정렬</span>
                {activeSecondaryFilterCount > 0 && (
                  <span
                    className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 tnum text-2xs font-semibold text-paper"
                    data-active-filter-count={activeSecondaryFilterCount}
                  >
                    {activeSecondaryFilterCount}
                  </span>
                )}
                <ChevronDown
                  className={`h-3.5 w-3.5 text-ink-variant transition-transform ${
                    mobileFiltersOpen ? 'rotate-180' : ''
                  }`}
                  aria-hidden="true"
                />
              </button>
            </div>
          </div>
        </div>

        <div
          id="models-secondary-filters"
          className={`${
            mobileFiltersOpen ? 'grid' : 'hidden sm:grid'
          } grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-3 border-t border-hairline`}
        >
          <div className="space-y-1">
            <label htmlFor="provenance-filter-select" className="ledger-label block">단가 출처 티어</label>
            <select
              id="provenance-filter-select"
              value={provenanceFilter}
              onChange={(e) => {
                ensureFullCatalog();
                setFilterDebounceMs(0);
                setPaginationNotice('');
                setProvenanceFilter(e.target.value as ProvenanceFilter);
              }}
              className="vr-select w-full rounded-btn px-3 py-1.5 text-xs focus:border-primary"
            >
              <option value="all">전체 출처 티어</option>
              <option value="first-party-doc">{PROVENANCE_TIER_LABELS['first-party-doc']}</option>
              <option value="multi-catalog">{PROVENANCE_TIER_LABELS['multi-catalog']}</option>
              <option value="single-catalog">{PROVENANCE_TIER_LABELS['single-catalog']}</option>
              <option value="static-seed">{PROVENANCE_TIER_LABELS['static-seed']}</option>
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="min-context-select" className="ledger-label block">최소 컨텍스트 길이</label>
            <select
              id="min-context-select"
              value={minContext}
              onChange={(e) => {
                ensureFullCatalog();
                setFilterDebounceMs(0);
                setPaginationNotice('');
                setMinContext(Number(e.target.value));
              }}
              className="vr-select w-full rounded-btn px-3 py-1.5 tnum text-xs focus:border-primary"
            >
              <option value={0}>제한 없음 (전체)</option>
              <option value={131072}>128K 토큰 이상</option>
              <option value={262144}>256K 토큰 이상</option>
              <option value={1000000}>1M (100만) 토큰 이상</option>
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="preset-select" className="ledger-label block">작업 프리셋 (작업당 비용 기준)</label>
            <select
              id="preset-select"
              value={presetId}
              onChange={(e) => {
                ensureFullCatalog();
                setFilterDebounceMs(0);
                setPresetId(e.target.value);
              }}
              className="vr-select w-full rounded-btn px-3 py-1.5 text-xs focus:border-primary"
            >
              {presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="model-sort-select" className="ledger-label flex items-center gap-1">
              <ArrowUpDown className="h-3 w-3" aria-hidden="true" />
              정렬 기준
            </label>
            <select
              id="model-sort-select"
              value={sortBy}
              onChange={(e) => {
                ensureFullCatalog();
                setFilterDebounceMs(0);
                setSortBy(e.target.value as SortKey);
              }}
              className="vr-select w-full rounded-btn px-3 py-1.5 text-xs focus:border-primary"
            >
              <option value="value-desc">종합 가성비 높은순 (0–100)</option>
              <option value="intelligence-desc">성능 점수 높은순 (Epoch AI)</option>
              <option value="cost-asc">작업당 비용 최저순 (프리셋 기준)</option>
              <option value="input-asc">입력 1M 단가 최저순</option>
              <option value="context-desc">컨텍스트 길이 최대순</option>
              <option value="name-asc">모델명 알파벳순</option>
            </select>
          </div>
        </div>
      </section>

      <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
        <p className="tnum text-xs text-ink-variant flex flex-wrap items-center gap-x-1.5 gap-y-1">
          <span>
            검증 활성 <strong className="text-carbon">{verifiedActiveCount}</strong>종
          </span>
          {cautionCount > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="vr-badge vr-badge--caution">
                주의 · 미검증 {cautionCount}종
              </span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <span>
            작업당 비용은 프리셋 <strong className="text-carbon">{preset.label}</strong> 기준입니다.
          </span>
        </p>
      </div>

      <LiveStatus
        message={filterStatusMessage}
        debounceMs={filterDebounceMs}
        visuallyHidden
        announceOnMount={false}
      />
      <LiveStatus
        message={paginationNotice}
        announcementKey={paginationNoticeKey}
        visuallyHidden
        announceOnMount={false}
      />

      {catalogStatus === 'loading' && (
        <div className="space-y-2">
          <div
            role="status"
            aria-live="polite"
            data-catalog-loading
            className="surface-frame px-4 py-2.5 flex items-center justify-between gap-3 text-xs text-ink-variant"
          >
            <span>전체 모델 카탈로그({totalModelCount ?? effectiveTotalCount}종)를 불러오는 중입니다...</span>
          </div>
          <TableSkeleton rows={3} />
        </div>
      )}

      {catalogStatus === 'error' && (
        <div
          role="alert"
          data-catalog-error
          className="surface-frame px-4 py-3 flex flex-wrap items-center justify-between gap-3"
        >
          <p className="text-xs text-carbon">
            전체 모델 카탈로그를 불러오지 못했습니다. 현재 상위 {models.length}종 모델만 표시할 수 있습니다.
          </p>
          <button
            type="button"
            onClick={ensureFullCatalog}
            data-catalog-retry
            className="vr-btn-secondary text-xs px-3 py-2 shrink-0"
          >
            다시 시도
          </button>
        </div>
      )}

      <AssumptionsDisclosure
        scope="AI 모델 카탈로그 (공식 API 단가·출처 티어·작업 프리셋별 예상 비용)"
        latestVerifiedAt={referenceTime ?? null}
        recordCount={effectiveTotalCount}
        scenario={preset.label}
        extra={[
          {
            label: '단가 출처',
            value: '1차 문서 검증 / 복수 카탈로그 교차 / 단일 카탈로그 / 정적 시드 4단계 공개',
          },
          {
            label: '미공개 원칙',
            value: '공식 단가가 null인 모델은 비용을 추정하지 않고 미공개로 표기',
          },
        ]}
      />

      {filteredModels.length === 0 ? (
        catalogStatus === 'loading' ? (
          <EmptyState title="전체 모델 카탈로그에서 검색 결과를 불러오는 중입니다..." />
        ) : (
          <EmptyState
            icon={<Search className="h-6 w-6" />}
            title="선택한 필터 조건과 일치하는 모델이 없습니다."
            description="검색어를 지우거나 모달리티·출처 티어 필터를 초기화해 전체 모델을 확인하세요."
            action={{
              label: '필터 초기화',
              onClick: resetFilters,
            }}
          />
        )
      ) : viewMode === 'cards' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch">
          {visibleModels.map((model) => {
            const compatible = isModalityCompatible(model, preset);
            const b = breakdownOf(model);
            const cost = b.costPerTask;
            const plansForModel = planByModel.get(model.id) ?? [];
            const priced = hasAnyOfficialRate(model);
            const stale = isRecordStale(model.pricingProvenance.verifiedAt, effectiveReferenceTime);
            const isNonText = model.modality !== 'text';
            const nativeRateLabel = isNonText ? formatNativePricing(model.officialPricing) : null;
            const nativeTierNote = isNonText
              ? (model.officialPricing.nativePricing?.tierQualifier ?? model.officialPricing.unitNote)
              : model.officialPricing.unitNote;

            return (
              <article key={model.id} className="ledger-card p-5 flex flex-col justify-between gap-4 h-full">
                <div className="space-y-3">
                  {/* Header: Logo + Name + Composite Score */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <ModelLogo model={model} size="sm" boxed />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="tnum text-xs text-ink-variant">
                            {model.provider} · {MODEL_MODALITY_LABELS[model.modality]}
                          </span>
                          <span className="tnum text-xs text-ink-variant">
                            · CTX {formatContextTokens(model.contextWindow)}
                          </span>
                        </div>
                        <h2 className="text-lg font-semibold leading-snug tracking-[-0.01em] text-carbon line-clamp-2 break-words mt-0.5">
                          <a href={`/models/${model.id}`} className="inline-block min-h-6 align-middle text-carbon hover:text-primary underline underline-offset-2 line-clamp-2 break-words">
                            {model.name}
                          </a>
                        </h2>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <span className="tnum text-xs text-ink-variant block">종합 가성비</span>
                      {!compatible || isNonText ? (
                        <span className="tnum text-xs font-medium text-ink-variant">해당 없음</span>
                      ) : b.valueScore !== null ? (
                        <span className="tnum text-base font-semibold text-accent">
                          {b.valueScore.toFixed(1)}
                          <span className="text-xs font-normal text-ink-variant">/100</span>
                        </span>
                      ) : (
                        <span className="tnum text-xs font-medium text-ink-variant">미집계</span>
                      )}
                    </div>
                  </div>

                  {/* Mini Score & Cost Strip */}
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tnum">
                    <span className="text-ink-variant">
                      성능:{' '}
                      <strong className={!compatible || isNonText ? 'text-ink-variant font-normal' : 'text-carbon'}>
                        {!compatible || isNonText
                          ? '해당 없음'
                          : b.performanceScore !== null
                            ? b.performanceScore.toFixed(1)
                            : '미집계'}
                      </strong>
                      {b.usedGeneralFallback && <span className="text-xs text-ink-variant ml-1">(종합 대체)</span>}
                    </span>
                    <span className="text-ink-variant">
                      작업당:{' '}
                      {!compatible ? (
                        <strong className="text-ink-variant font-normal">
                          해당 없음 ({MODEL_MODALITY_LABELS[model.modality]} 전용)
                        </strong>
                      ) : (
                        <strong className={cost === null ? 'text-caution-ink' : 'text-carbon'}>
                          {cost === null ? '미공개' : formatUsdRate(cost)}
                        </strong>
                      )}
                    </span>
                    {compatible && b.costScore !== null && (
                      <span className="text-ink-variant">
                        비용효율: <strong className="text-carbon">{b.costScore.toFixed(1)}</strong>
                      </span>
                    )}
                  </div>

                  {model.status === 'caution' && (
                    <div className="vr-badge vr-badge--caution whitespace-normal">
                      주의 · 미검증{model.cautionReason ? ` — ${model.cautionReason}` : ''}
                    </div>
                  )}

                  <p className="text-xs text-ink-variant leading-relaxed line-clamp-2">
                    {model.summary}
                  </p>

                  {/* Pricing Ledger Row (single tonal well, no nested borders) */}
                  <div className="rounded-btn bg-stone-low px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="tnum text-xs uppercase tracking-wider text-ink-variant">
                          {isNonText ? '네이티브 단위 단가' : '1M API 단가 (입력 / 캐시 / 출력)'}
                        </span>
                        <InfoTooltip
                          content={`${PROVENANCE_TIER_DESCRIPTIONS[model.pricingProvenance.tier]} · 출처: ${formatProvenanceSources(model.pricingProvenance)} · 확인일: ${formatUtcDate(model.pricingProvenance.verifiedAt)}`}
                          ariaLabel={`${PROVENANCE_TIER_LABELS[model.pricingProvenance.tier]} — ${model.name} 단가 출처 설명`}
                          className={`${PROVENANCE_TIER_BADGE_CLASS[model.pricingProvenance.tier]} vr-badge-btn vr-badge--interactive text-xs px-1.5`}
                        >
                          {PROVENANCE_TIER_LABELS[model.pricingProvenance.tier]}
                        </InfoTooltip>
                      </div>
                      {nativeTierNote && (
                        <span className="text-xs text-ink-variant block">{nativeTierNote}</span>
                      )}
                      {model.officialPricing.offPeakPricing && (
                        <InfoTooltip
                          content={model.officialPricing.offPeakPricing.windowUtc}
                          ariaLabel={`Off-Peak ${
                            model.officialPricing.offPeakPricing.inputPer1M !== null
                              ? formatUsdRate(model.officialPricing.offPeakPricing.inputPer1M)
                              : '—'
                          } / ${
                            model.officialPricing.offPeakPricing.outputPer1M !== null
                              ? formatUsdRate(model.officialPricing.offPeakPricing.outputPer1M)
                              : '—'
                          } — ${model.name} 적용 시간대`}
                          className="vr-badge vr-badge--accent vr-badge-btn vr-badge--interactive tnum text-2xs px-1.5"
                        >
                          Off-Peak{' '}
                          {model.officialPricing.offPeakPricing.inputPer1M !== null
                            ? formatUsdRate(model.officialPricing.offPeakPricing.inputPer1M)
                            : '—'}{' '}
                          /{' '}
                          {model.officialPricing.offPeakPricing.outputPer1M !== null
                            ? formatUsdRate(model.officialPricing.offPeakPricing.outputPer1M)
                            : '—'}
                        </InfoTooltip>
                      )}
                    </div>
                    {priced ? (
                      <span className="tnum text-sm font-semibold text-carbon">
                        {isNonText
                          ? nativeRateLabel
                          : formatTriple(
                              model.officialPricing.inputPer1M,
                              model.officialPricing.cachedInputPer1M,
                              model.officialPricing.outputPer1M
                            )}
                      </span>
                    ) : (
                      <span className="vr-badge vr-badge--caution">단가 미공개</span>
                    )}
                  </div>

                  {/* Included Plans */}
                  <div className="flex flex-wrap items-center gap-2 sm:gap-1.5 text-xs">
                    <span className="tnum text-ink-variant mr-1">제공 플랜:</span>
                    {plansForModel.slice(0, 4).map((plan) => (
                      <PlanChip key={plan.id} planId={plan.id} label={plan.name} />
                    ))}
                    {plansForModel.length === 0 && <span className="tnum text-ink-variant">—</span>}
                    {plansForModel.length > 4 && (
                      <span className="tnum text-ink-variant">+{plansForModel.length - 4}</span>
                    )}
                  </div>
                </div>

                {/* Footer Actions */}
                <div className="pt-3 border-t border-hairline flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 tnum text-xs text-ink-variant">
                    <span className="vr-badge vr-badge--soft">
                      {PERFORMANCE_TIER_LABELS[model.performanceTier]}
                    </span>
                    {model.isReasoning && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>추론</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <InfoTooltip
                      content={`단가 확인: ${formatUtcTimestamp(model.pricingProvenance.verifiedAt)} · 메타 확인: ${formatUtcTimestamp(model.lastVerifiedAt)}`}
                      ariaLabel={`단가 확인 ${formatUtcDate(model.pricingProvenance.verifiedAt)} — ${model.name} 정확한 UTC 확인 시각`}
                      className="rounded-tag bg-transparent px-1 tnum text-xs text-ink-variant hover:text-carbon underline decoration-dotted underline-offset-2 cursor-pointer"
                    >
                      단가 확인 {formatUtcDate(model.pricingProvenance.verifiedAt)}
                    </InfoTooltip>
                    {stale && (
                      <InfoTooltip
                        content="단가 확인 후 7일 초과"
                        ariaLabel={`7일+ 경과 — ${model.name} 단가 확인 경과 안내`}
                        className="vr-badge vr-badge--caution vr-badge-btn vr-badge--interactive"
                      >
                        7일+ 경과
                      </InfoTooltip>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 ml-auto">
                    {model.pricingProvenance.pricingSourceUrl && (
                      <a
                        href={model.pricingProvenance.pricingSourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={`단가 출처 (${formatProvenanceSources(model.pricingProvenance)}) · ${formatUtcDate(model.pricingProvenance.verifiedAt)}`}
                        className="vr-btn-sm border border-control-border bg-paper tnum text-ink-variant hover:text-carbon hover:bg-stone-low hover:border-outline-strong"
                      >
                        {model.pricingProvenance.tier === 'first-party-doc' ? '1차 가격 문서' : '단가 출처'}
                        <SrOnlyContext>{model.name}</SrOnlyContext>
                      </a>
                    )}
                    {model.sourceUrls?.[0] && model.sourceUrls[0] !== model.pricingProvenance.pricingSourceUrl && (
                      <a
                        href={model.sourceUrls[0]}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={`제조사 공식 참고 페이지 · ${formatUtcDate(model.lastVerifiedAt)}`}
                        className="vr-btn-sm border border-control-border bg-paper tnum text-ink-variant hover:text-carbon hover:bg-stone-low hover:border-outline-strong"
                      >
                        제조사 참고
                        <SrOnlyContext>{model.name}</SrOnlyContext>
                      </a>
                    )}
                    <a
                      href={`/compare?type=models&ids=${encodeURIComponent(model.id)}`}
                      className="vr-btn-sm border border-control-border bg-stone-low text-carbon hover:bg-stone-hover hover:border-outline-strong"
                    >
                      비교
                      <SrOnlyContext>{model.name}</SrOnlyContext>
                    </a>
                    <a
                      href="/calculator"
                      className="vr-btn-sm bg-primary text-paper hover:bg-carbon"
                    >
                      손익분기
                      <SrOnlyContext>{model.name}</SrOnlyContext>
                    </a>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div tabIndex={0} role="region" aria-labelledby="models-ledger-caption" className="ledger-table-region">
          <table
            className="ledger-table ledger-table-stacked ledger-table-stacked--span-pairs"
            style={
              {
                '--label-1': '"종합 점수"',
                '--label-2': '"성능"',
                '--label-3': '"컨텍스트"',
                '--label-4': '"공식 단가"',
                '--label-5': '"작업당 비용"',
                '--label-6': '"플랜"',
                '--label-7': '"검증 일시"',
              } as React.CSSProperties
            }
          >
            <caption id="models-ledger-caption" className="sr-only">
              가성비 AI 모델 제조사 공식 단가 및 작업당 비용 비교표
            </caption>
            <thead>
              <tr className="border-b border-hairline text-left">
                <th scope="col" className="px-4 py-3 ledger-label">모델 / 제조사</th>
                <th scope="col" className="px-4 py-3 ledger-label text-right">종합 점수</th>
                <th scope="col" className="px-4 py-3 ledger-label text-right">성능</th>
                <th scope="col" className="px-4 py-3 ledger-label">컨텍스트</th>
                <th scope="col" className="px-4 py-3 ledger-label">API 단가 (입/캐시/출) · 출처</th>
                <th scope="col" className="px-4 py-3 ledger-label text-right">작업당 비용</th>
                <th scope="col" className="px-4 py-3 ledger-label">제공 플랜</th>
                <th scope="col" className="px-4 py-3 ledger-label">검증 일시</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline">
              {visibleModels.map((model) => {
                const compatible = isModalityCompatible(model, preset);
                const isNonText = model.modality !== 'text';
                const b = breakdownOf(model);
                const cost = b.costPerTask;
                const plansForModel = planByModel.get(model.id) ?? [];
                const stale = isRecordStale(model.pricingProvenance.verifiedAt, effectiveReferenceTime);
                const nativeRateLabel = isNonText ? formatNativePricing(model.officialPricing) : null;
                return (
                  <tr key={model.id} className="vr-row">
                    <th scope="row" className="px-4 py-3.5 text-left font-medium text-carbon">
                      <div className="flex items-start gap-2.5">
                        <ModelLogo model={model} size="sm" boxed />
                        <div className="min-w-0">
                          <div className="font-semibold text-carbon">{model.name}</div>
                          <div className="tnum text-xs font-normal text-ink-variant">
                            {model.provider} · {MODEL_MODALITY_LABELS[model.modality]}
                          </div>
                          {model.status === 'caution' && (
                            <div className="mt-1">
                              <span className="vr-badge vr-badge--caution whitespace-normal">
                                주의 · 미검증{model.cautionReason ? ` — ${model.cautionReason}` : ''}
                              </span>
                            </div>
                          )}
                        </div>
                      </div>
                    </th>
                    <td data-col="1" className="px-4 py-3.5 text-right tnum text-xs font-semibold text-accent whitespace-nowrap">
                      {!compatible || isNonText ? (
                        <span className="text-ink-variant font-normal">해당 없음</span>
                      ) : b.valueScore !== null ? (
                        `${b.valueScore.toFixed(1)}`
                      ) : (
                        <span className="text-ink-variant font-normal">미집계</span>
                      )}
                    </td>
                    <td data-col="2" className="px-4 py-3.5 text-right tnum text-xs text-carbon whitespace-nowrap">
                      {!compatible || isNonText ? (
                        <span className="text-ink-variant">해당 없음</span>
                      ) : b.performanceScore !== null ? (
                        `${b.performanceScore.toFixed(1)}`
                      ) : (
                        <span className="text-ink-variant">미집계</span>
                      )}
                    </td>
                    <td data-col="3" className="px-4 py-3.5 tnum text-xs text-carbon whitespace-nowrap">
                      {formatContextTokens(model.contextWindow)}
                    </td>
                    <td data-col="4" data-span="full" className="px-4 py-3.5 tnum text-xs font-semibold text-carbon">
                      <div className="space-y-1">
                        <div>
                          {hasAnyOfficialRate(model) ? (
                            isNonText ? (
                              model.officialPricing.nativePricing?.tierQualifier ? (
                                <InfoTooltip
                                  content={model.officialPricing.nativePricing.tierQualifier}
                                  ariaLabel={`${nativeRateLabel} — ${model.name} 네이티브 단가 기준`}
                                  className="rounded-tag bg-transparent px-1 tnum text-xs font-semibold text-carbon underline decoration-dotted underline-offset-2 cursor-pointer"
                                >
                                  {nativeRateLabel}
                                </InfoTooltip>
                              ) : (
                                <span>{nativeRateLabel}</span>
                              )
                            ) : (
                              formatTriple(
                                model.officialPricing.inputPer1M,
                                model.officialPricing.cachedInputPer1M,
                                model.officialPricing.outputPer1M
                              )
                            )
                          ) : (
                            <InfoTooltip
                              content="API 단가 미확인"
                              ariaLabel={`단가 미공개 — ${model.name} API 단가 상태`}
                              className="vr-badge vr-badge--caution vr-badge-btn vr-badge--interactive"
                            >
                              단가 미공개
                            </InfoTooltip>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 font-normal">
                          <InfoTooltip
                            content={`${PROVENANCE_TIER_DESCRIPTIONS[model.pricingProvenance.tier]} · ${formatProvenanceSources(model.pricingProvenance)} (${formatUtcDate(model.pricingProvenance.verifiedAt)})`}
                            ariaLabel={`${PROVENANCE_TIER_SHORT_LABELS[model.pricingProvenance.tier]} — ${model.name} 단가 출처 설명`}
                            className={`${PROVENANCE_TIER_BADGE_CLASS[model.pricingProvenance.tier]} vr-badge-btn vr-badge--interactive text-2xs px-1.5`}
                          >
                            {PROVENANCE_TIER_SHORT_LABELS[model.pricingProvenance.tier]}
                          </InfoTooltip>
                          <a
                            href={model.pricingProvenance.pricingSourceUrl ?? model.sourceUrls?.[0]}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-micro text-ink-variant underline underline-offset-2 hover:text-primary"
                          >
                            {formatUtcDate(model.pricingProvenance.verifiedAt)}
                          </a>
                        </div>
                        {model.officialPricing.offPeakPricing && (
                          <div className="mt-0.5">
                            <InfoTooltip
                              content={model.officialPricing.offPeakPricing.windowUtc}
                              ariaLabel={`Off-Peak ${
                                model.officialPricing.offPeakPricing.inputPer1M !== null
                                  ? formatUsdRate(model.officialPricing.offPeakPricing.inputPer1M)
                                  : '—'
                              } / ${
                                model.officialPricing.offPeakPricing.outputPer1M !== null
                                  ? formatUsdRate(model.officialPricing.offPeakPricing.outputPer1M)
                                  : '—'
                              } — ${model.name} 적용 시간대`}
                              className="vr-badge vr-badge--accent vr-badge-btn vr-badge--interactive tnum text-2xs px-1.5"
                            >
                              Off-Peak{' '}
                              {model.officialPricing.offPeakPricing.inputPer1M !== null
                                ? formatUsdRate(model.officialPricing.offPeakPricing.inputPer1M)
                                : '—'}{' '}
                              /{' '}
                              {model.officialPricing.offPeakPricing.outputPer1M !== null
                                ? formatUsdRate(model.officialPricing.offPeakPricing.outputPer1M)
                                : '—'}
                            </InfoTooltip>
                          </div>
                        )}
                        {model.officialPricing.unitNote && (
                          <div className="text-micro font-normal font-sans text-ink-variant mt-0.5 max-w-[220px] leading-snug">
                            {model.officialPricing.unitNote}
                          </div>
                        )}
                      </div>
                    </td>
                    <td data-col="5" className="px-4 py-3.5 text-right tnum text-xs font-semibold text-carbon">
                      {!compatible ? (
                        <span className="font-normal text-ink-variant">해당 없음</span>
                      ) : cost === null ? (
                        '—'
                      ) : (
                        formatUsdRate(cost)
                      )}
                    </td>
                    <td data-col="6" data-span="full" className="px-4 py-3.5 text-xs">
                      <div className="flex flex-wrap gap-2 sm:gap-1.5 justify-end sm:justify-start">
                        {plansForModel.slice(0, 4).map((plan) => (
                          <PlanChip key={plan.id} planId={plan.id} label={plan.name} />
                        ))}
                      </div>
                    </td>
                    <td data-col="7" className="px-4 py-3.5 tnum text-xs text-ink-variant whitespace-nowrap">
                      <div className="flex flex-col items-end sm:items-start gap-1">
                        <InfoTooltip
                          content={`단가 확인: ${formatUtcTimestamp(model.pricingProvenance.verifiedAt)} · 메타 확인: ${formatUtcTimestamp(model.lastVerifiedAt)}`}
                          ariaLabel={`${formatUtcDate(model.pricingProvenance.verifiedAt)} — ${model.name} 정확한 UTC 확인 시각`}
                          className="rounded-tag bg-transparent px-1 tnum text-xs text-ink-variant hover:text-carbon underline decoration-dotted underline-offset-2 cursor-pointer"
                        >
                          {formatUtcDate(model.pricingProvenance.verifiedAt)}
                        </InfoTooltip>
                        {stale && (
                          <InfoTooltip
                            content="단가 확인 후 7일 초과"
                            ariaLabel={`7일+ 경과 — ${model.name} 단가 확인 경과 안내`}
                            className="vr-badge vr-badge--caution vr-badge-btn vr-badge--interactive"
                          >
                            7일+ 경과
                          </InfoTooltip>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <PaginationControls
        displayedCount={displayedCount}
        totalCount={effectiveTotalCount}
        remainingCount={remainingCount}
        pageSize={pageSize}
        onShowMore={handleShowMore}
        onShowAll={handleShowAll}
      />
    </div>
  );
}
