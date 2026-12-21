import React, { useEffect, useMemo, useState } from 'react';
import { ArrowUpDown, Check, LayoutGrid, Search, Table2 } from 'lucide-react';
import type { Model, Plan, PricingProvenanceTier, TaskPreset } from '../../shared/schema';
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
import {
  buildCalculatorUrl,
  MAX_COMPARE_ITEMS,
  parseModelsSearch,
} from '../lib/url-state';
import { CompareDock } from './CompareDock';
import { ModelLogo } from './ModelLogo';

interface ModelsCatalogProps {
  models: Model[];
  plans: Plan[];
  presets: TaskPreset[];
  referenceTime?: string;
}

type ModalityTab = 'all' | 'text' | 'audio' | 'image' | 'video';
type ProvenanceFilter = 'all' | PricingProvenanceTier;
type SortKey = 'value-desc' | 'intelligence-desc' | 'cost-asc' | 'input-asc' | 'context-desc' | 'name-asc';

const PAGE_SIZE = 50;

export function ModelsCatalog({ models, plans, presets, referenceTime }: ModelsCatalogProps) {
  const [modality, setModality] = useState<ModalityTab>('all');
  const [provenanceFilter, setProvenanceFilter] = useState<ProvenanceFilter>('all');
  const [minContext, setMinContext] = useState<number>(0);
  const [presetId, setPresetId] = useState<string>(presets[0]?.id ?? 'coding');
  const [sortBy, setSortBy] = useState<SortKey>('value-desc');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [viewMode, setViewMode] = useState<'cards' | 'table'>('cards');
  const [visibleCount, setVisibleCount] = useState<number>(PAGE_SIZE);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [highlightedModelId, setHighlightedModelId] = useState<string | null>(null);

  useEffect(() => {
    const hydrated = parseModelsSearch(window.location.search, models, presets);
    if (hydrated.highlightedModelId) {
      setHighlightedModelId(hydrated.highlightedModelId);
    }
    if (hydrated.searchQuery) {
      setSearchQuery(hydrated.searchQuery);
    }
    if (hydrated.presetId) {
      setPresetId(hydrated.presetId);
    }
  }, [models, presets]);

  const toggleCompare = (modelId: string) => {
    setCompareIds((prev) => {
      if (prev.includes(modelId)) return prev.filter((id) => id !== modelId);
      if (prev.length >= MAX_COMPARE_ITEMS) return prev;
      return [...prev, modelId];
    });
  };

  const selectedCompareLabels = useMemo(
    () =>
      compareIds
        .map((id) => models.find((m) => m.id === id)?.name)
        .filter((name): name is string => Boolean(name)),
    [compareIds, models]
  );

  const preset = presets.find((p) => p.id === presetId) ?? presets[0];

  const effectiveReferenceTime = useMemo(() => {
    if (referenceTime) return referenceTime;
    return (
      [...plans, ...models]
        .map((r) => r.lastVerifiedAt)
        .sort()
        .at(-1) ?? new Date().toISOString()
    );
  }, [referenceTime, plans, models]);

  const planByModel = useMemo(() => {
    const map = new Map<string, Plan[]>();
    for (const plan of plans.filter((p) => p.status === 'active')) {
      for (const mid of plan.includedModelIds) {
        const list = map.get(mid) ?? [];
        if (!list.some((x) => x.id === plan.id)) list.push(plan);
        map.set(mid, list);
      }
    }
    return map;
  }, [plans]);

  const breakdownOf = (m: Model): ValueRateBreakdown => valueRateBreakdownForPreset(m, preset);

  const filteredModels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return models
      .filter((m) => {
        if (m.status === 'retired') return false;
        if (modality !== 'all' && m.modality !== modality) return false;
        if (provenanceFilter !== 'all' && m.pricingProvenance.tier !== provenanceFilter) return false;
        if (minContext > 0 && (m.contextWindow ?? 0) < minContext) return false;
        if (q) {
          const text = [m.id, m.name, m.provider, m.apiModelId, m.summary, ...m.highlights]
            .join(' ')
            .toLowerCase();
          if (!text.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (highlightedModelId) {
          if (a.id === highlightedModelId && b.id !== highlightedModelId) return -1;
          if (b.id === highlightedModelId && a.id !== highlightedModelId) return 1;
        }
        if (sortBy === 'value-desc') {
          const va = breakdownOf(a).valueScore;
          const vb = breakdownOf(b).valueScore;
          if (va !== null && vb !== null && va !== vb) return vb - va;
          if ((va === null) !== (vb === null)) return va === null ? 1 : -1;
          const ca = breakdownOf(a).costPerTask;
          const cb = breakdownOf(b).costPerTask;
          if (ca !== null && cb !== null && ca !== cb) return ca - cb;
          return a.name.localeCompare(b.name);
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
  }, [models, modality, provenanceFilter, minContext, sortBy, searchQuery, preset, highlightedModelId]);

  const formatTriple = (inRate: number | null, cacheRate: number | null, outRate: number | null) => {
    if (inRate === null && outRate === null) return '미공개';
    return `${formatUsdRate(inRate)} / ${formatUsdRate(cacheRate)} / ${formatUsdRate(outRate)}`;
  };

  const verifiedActiveCount = useMemo(
    () => filteredModels.filter((m) => m.status === 'active').length,
    [filteredModels]
  );
  const cautionCount = useMemo(
    () => filteredModels.filter((m) => m.status === 'caution').length,
    [filteredModels]
  );

  const visibleModels = useMemo(
    () => filteredModels.slice(0, visibleCount),
    [filteredModels, visibleCount]
  );
  const remainingCount = Math.max(0, filteredModels.length - visibleModels.length);

  return (
    <div className="space-y-6">
      {/* Unified Filter & Sort Toolbar */}
      <section aria-label="모델 필터 및 정렬" className="surface-frame p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div
            className="flex flex-wrap sm:flex-nowrap items-center gap-2 sm:overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            role="group"
            aria-label="모달리티 필터"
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
                  onClick={() => setModality(tab.id)}
                  className={`vr-preset-tab ${active ? 'vr-preset-tab--active' : ''}`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
          <div className="flex flex-col sm:flex-row sm:items-center gap-2">
            <div className="relative w-full sm:w-60">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-ink-variant" aria-hidden="true" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => {
                  const next = e.target.value;
                  setSearchQuery(next);
                  if (!next.trim()) setHighlightedModelId(null);
                }}
                placeholder="모델명, 제조사 검색..."
                aria-label="모델 카탈로그 검색"
                className="w-full rounded-[8px] border border-hairline bg-paper pl-9 pr-3 py-1.5 text-sm text-carbon placeholder:text-ink-variant/75 focus:border-primary"
              />
            </div>
            <div className="inline-flex self-start sm:self-auto rounded-[8px] border border-hairline bg-stone-low p-0.5 shrink-0">
              <button
                type="button"
                aria-pressed={viewMode === 'cards'}
                onClick={() => setViewMode('cards')}
                className={`inline-flex cursor-pointer items-center gap-1 rounded-[6px] px-2.5 py-1 text-xs transition-colors ${
                  viewMode === 'cards' ? 'bg-paper text-carbon font-semibold' : 'text-ink-variant hover:text-carbon'
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
                <span>카드</span>
              </button>
              <button
                type="button"
                aria-pressed={viewMode === 'table'}
                onClick={() => setViewMode('table')}
                className={`inline-flex cursor-pointer items-center gap-1 rounded-[6px] px-2.5 py-1 text-xs transition-colors ${
                  viewMode === 'table' ? 'bg-paper text-carbon font-semibold' : 'text-ink-variant hover:text-carbon'
                }`}
              >
                <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>원장 표</span>
              </button>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-3 border-t border-hairline">
          <div className="space-y-1">
            <label htmlFor="provenance-filter-select" className="ledger-label block">단가 출처 티어</label>
            <select
              id="provenance-filter-select"
              value={provenanceFilter}
              onChange={(e) => setProvenanceFilter(e.target.value as ProvenanceFilter)}
              className="w-full rounded-[8px] border border-hairline bg-paper px-3 py-1.5 text-xs text-carbon focus:border-primary"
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
              onChange={(e) => setMinContext(Number(e.target.value))}
              className="w-full rounded-[8px] border border-hairline bg-paper px-3 py-1.5 tnum text-xs text-carbon focus:border-primary"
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
              onChange={(e) => setPresetId(e.target.value)}
              className="w-full rounded-[8px] border border-hairline bg-paper px-3 py-1.5 text-xs text-carbon focus:border-primary"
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
              onChange={(e) => setSortBy(e.target.value as SortKey)}
              className="w-full rounded-[8px] border border-hairline bg-paper px-3 py-1.5 text-xs text-carbon focus:border-primary"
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

      {viewMode === 'cards' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch">
          {visibleModels.map((model) => {
            const compatible = isModalityCompatible(model, preset);
            const b = breakdownOf(model);
            const cost = b.costPerTask;
            const plansForModel = planByModel.get(model.id) ?? [];
            const priced = hasAnyOfficialRate(model);
            const stale = isRecordStale(model.lastVerifiedAt, effectiveReferenceTime);
            const isNonText = model.modality !== 'text';
            const nativeRateLabel = isNonText ? formatNativePricing(model.officialPricing) : null;
            const nativeTierNote = isNonText
              ? (model.officialPricing.nativePricing?.tierQualifier ?? model.officialPricing.unitNote)
              : model.officialPricing.unitNote;
            const inCompare = compareIds.includes(model.id);
            const atLimit = !inCompare && compareIds.length >= MAX_COMPARE_ITEMS;
            const isHighlighted = highlightedModelId === model.id;
            const calcPlan = plansForModel.find((p) => p.monthlyPriceUsd > 0) ?? plansForModel[0];
            const calcHref = buildCalculatorUrl({
              planId: calcPlan?.id,
              presetId: preset.id,
            });

            return (
              <article
                key={model.id}
                className={`ledger-card p-5 flex flex-col justify-between gap-4 h-full ${
                  isHighlighted ? 'border-primary ring-1 ring-primary' : ''
                }`}
              >
                <div className="space-y-3">
                  {/* Header: Logo + Name + Composite Score */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <ModelLogo model={model} size="sm" boxed />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="tnum text-xs text-ink-variant">
                            {model.provider} · {MODEL_MODALITY_LABELS[model.modality]}
                          </span>
                          <span className="tnum text-xs text-ink-variant">
                            · CTX {formatContextTokens(model.contextWindow)}
                          </span>
                        </div>
                        <h2 className="text-lg font-semibold tracking-[-0.01em] text-carbon truncate mt-0.5">
                          {model.name}
                        </h2>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <span className="tnum text-[11px] text-ink-variant block">종합 가성비</span>
                      {!compatible || isNonText ? (
                        <span className="tnum text-xs font-medium text-ink-variant">해당 없음</span>
                      ) : b.valueScore !== null ? (
                        <span className="tnum text-base font-semibold text-accent">
                          {b.valueScore.toFixed(1)}
                          <span className="text-[11px] font-normal text-ink-variant">/100</span>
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
                      {b.usedGeneralFallback && <span className="text-[10px] text-ink-variant ml-1">(종합 대체)</span>}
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
                  <div className="rounded-[8px] bg-stone-low px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="tnum text-[11px] uppercase tracking-wider text-ink-variant">
                          {isNonText ? '네이티브 단위 단가' : '1M API 단가 (입력 / 캐시 / 출력)'}
                        </span>
                        <span
                          className={`${PROVENANCE_TIER_BADGE_CLASS[model.pricingProvenance.tier]} text-[10px] py-0 px-1.5`}
                          title={`${PROVENANCE_TIER_DESCRIPTIONS[model.pricingProvenance.tier]} · 출처: ${formatProvenanceSources(model.pricingProvenance)} · 확인일: ${formatUtcDate(model.pricingProvenance.verifiedAt)}`}
                        >
                          {PROVENANCE_TIER_LABELS[model.pricingProvenance.tier]}
                        </span>
                      </div>
                      {nativeTierNote && (
                        <span className="text-[11px] text-ink-variant block">{nativeTierNote}</span>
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
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="tnum text-ink-variant mr-1">제공 플랜:</span>
                    {plansForModel.slice(0, 4).map((plan) => (
                      <a
                        key={plan.id}
                        href={`/plans?open=${encodeURIComponent(plan.id)}`}
                        className="rounded-[4px] border border-hairline bg-paper px-2 py-0.5 text-xs text-carbon hover:border-primary transition-colors"
                      >
                        {plan.name}
                      </a>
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
                    <span>
                      {model.performanceTier}
                      {model.isReasoning ? ' · 추론' : ''}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span title={`마지막 검증: ${formatUtcTimestamp(model.lastVerifiedAt)}`}>
                      검증 {formatUtcDate(model.lastVerifiedAt)}
                    </span>
                    {stale && (
                      <span className="vr-badge vr-badge--caution" title="마지막 검증 후 7일 초과">
                        7일+ 경과
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 ml-auto">
                    {model.pricingProvenance.pricingSourceUrl && (
                      <a
                        href={model.pricingProvenance.pricingSourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={`단가 출처 (${formatProvenanceSources(model.pricingProvenance)}) · ${formatUtcDate(model.pricingProvenance.verifiedAt)}`}
                        className="rounded-[6px] border border-hairline bg-paper px-2.5 py-1 tnum text-xs font-medium text-ink-variant hover:text-carbon hover:bg-stone-low transition-colors"
                      >
                        {model.pricingProvenance.tier === 'first-party-doc' ? '1차 가격 문서' : '단가 출처'}
                      </a>
                    )}
                    {model.sourceUrls[0] && model.sourceUrls[0] !== model.pricingProvenance.pricingSourceUrl && (
                      <a
                        href={model.sourceUrls[0]}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={`제조사 공식 참고 페이지 · ${formatUtcDate(model.lastVerifiedAt)}`}
                        className="rounded-[6px] border border-hairline bg-paper px-2.5 py-1 tnum text-xs font-medium text-ink-variant hover:text-carbon hover:bg-stone-low transition-colors"
                      >
                        제조사 참고
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => toggleCompare(model.id)}
                      aria-pressed={inCompare}
                      disabled={atLimit}
                      title={
                        atLimit
                          ? `최대 ${MAX_COMPARE_ITEMS}개까지 비교할 수 있습니다`
                          : '최대 4개 비교함에 추가'
                      }
                      className={`inline-flex cursor-pointer items-center gap-1 rounded-[6px] border px-2.5 py-1 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                        inCompare
                          ? 'bg-signal-tint text-carbon border-caution-border'
                          : 'bg-stone-low text-carbon hover:bg-stone-hover border-transparent'
                      }`}
                    >
                      {inCompare && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                      <span>{inCompare ? '비교 담김' : '비교 담기'}</span>
                    </button>
                    <a
                      href={calcHref}
                      className="rounded-[6px] bg-primary px-2.5 py-1 text-xs font-semibold text-paper hover:bg-carbon transition-colors"
                    >
                      손익분기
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
            className="ledger-table ledger-table-stacked"
            style={
              {
                '--label-1': '"종합 점수"',
                '--label-2': '"성능"',
                '--label-3': '"컨텍스트"',
                '--label-4': '"공식 단가"',
                '--label-5': '"작업당 비용"',
                '--label-6': '"플랜"',
                '--label-7': '"검증 일시"',
                '--label-8': '"작업"',
              } as React.CSSProperties
            }
          >
            <caption id="models-ledger-caption" className="sr-only">
              가성비 AI 모델 제조사 공식 단가 및 작업당 비용 비교표
            </caption>
            <thead>
              <tr className="border-b border-hairline text-left">
                <th className="px-4 py-3 ledger-label">모델 / 제조사</th>
                <th className="px-4 py-3 ledger-label text-right">종합 점수</th>
                <th className="px-4 py-3 ledger-label text-right">성능</th>
                <th className="px-4 py-3 ledger-label">컨텍스트</th>
                <th className="px-4 py-3 ledger-label">API 단가 (입/캐시/출) · 출처</th>
                <th className="px-4 py-3 ledger-label text-right">작업당 비용</th>
                <th className="px-4 py-3 ledger-label">제공 플랜</th>
                <th className="px-4 py-3 ledger-label">검증 일시</th>
                <th className="px-4 py-3 ledger-label text-right">작업</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline">
              {visibleModels.map((model) => {
                const compatible = isModalityCompatible(model, preset);
                const isNonText = model.modality !== 'text';
                const b = breakdownOf(model);
                const cost = b.costPerTask;
                const plansForModel = planByModel.get(model.id) ?? [];
                const stale = isRecordStale(model.lastVerifiedAt, effectiveReferenceTime);
                const nativeRateLabel = isNonText ? formatNativePricing(model.officialPricing) : null;
                const inCompare = compareIds.includes(model.id);
                const atLimit = !inCompare && compareIds.length >= MAX_COMPARE_ITEMS;
                const isHighlighted = highlightedModelId === model.id;
                const calcPlan = plansForModel.find((p) => p.monthlyPriceUsd > 0) ?? plansForModel[0];
                const calcHref = buildCalculatorUrl({
                  planId: calcPlan?.id,
                  presetId: preset.id,
                });
                return (
                  <tr
                    key={model.id}
                    className={isHighlighted ? 'ledger-row-highlight vr-row' : 'vr-row'}
                  >
                    <th className="px-4 py-3.5 text-left font-medium text-carbon">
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
                    <td data-col="3" className="px-4 py-3.5 tnum text-xs text-carbon">
                      {formatContextTokens(model.contextWindow)}
                    </td>
                    <td data-col="4" className="px-4 py-3.5 tnum text-xs font-semibold text-carbon">
                      <div className="space-y-1">
                        <div>
                          {hasAnyOfficialRate(model) ? (
                            isNonText ? (
                              <span title={model.officialPricing.nativePricing?.tierQualifier ?? undefined}>
                                {nativeRateLabel}
                              </span>
                            ) : (
                              formatTriple(
                                model.officialPricing.inputPer1M,
                                model.officialPricing.cachedInputPer1M,
                                model.officialPricing.outputPer1M
                              )
                            )
                          ) : (
                            <span className="vr-badge vr-badge--caution" title="API 단가 미확인">
                              단가 미공개
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 font-normal">
                          <span
                            className={`${PROVENANCE_TIER_BADGE_CLASS[model.pricingProvenance.tier]} text-[10px] py-0 px-1.5`}
                            title={`${PROVENANCE_TIER_DESCRIPTIONS[model.pricingProvenance.tier]} · ${formatProvenanceSources(model.pricingProvenance)} (${formatUtcDate(model.pricingProvenance.verifiedAt)})`}
                          >
                            {PROVENANCE_TIER_SHORT_LABELS[model.pricingProvenance.tier]}
                          </span>
                          <a
                            href={model.pricingProvenance.pricingSourceUrl ?? model.sourceUrls[0]}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[11px] text-ink-variant underline underline-offset-2 hover:text-primary"
                          >
                            {formatUtcDate(model.pricingProvenance.verifiedAt)}
                          </a>
                        </div>
                        {model.officialPricing.unitNote && (
                          <div className="text-[11px] font-normal font-sans text-ink-variant mt-0.5 max-w-[220px] leading-snug">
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
                    <td data-col="6" className="px-4 py-3.5 text-xs">
                      <div className="flex flex-wrap gap-1">
                        {plansForModel.slice(0, 4).map((plan) => (
                          <a
                            key={plan.id}
                            href={`/plans?open=${encodeURIComponent(plan.id)}`}
                            className="rounded-[4px] border border-hairline bg-paper px-1.5 py-0.5 tnum text-xs text-carbon hover:border-primary"
                          >
                            {plan.name}
                          </a>
                        ))}
                      </div>
                    </td>
                    <td data-col="7" className="px-4 py-3.5 tnum text-xs text-ink-variant whitespace-nowrap">
                      <div className="flex flex-col items-end sm:items-start gap-1">
                        <span title={`마지막 검증: ${formatUtcTimestamp(model.lastVerifiedAt)}`}>
                          {formatUtcDate(model.lastVerifiedAt)}
                        </span>
                        {stale && (
                          <span className="vr-badge vr-badge--caution" title="마지막 검증 후 7일 초과">
                            7일+ 경과
                          </span>
                        )}
                      </div>
                    </td>
                    <td data-col="8" className="px-4 py-3.5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {model.sourceUrls[0] && (
                          <a
                            href={model.sourceUrls[0]}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="rounded-[6px] border border-hairline bg-paper px-2 py-1 tnum text-xs font-medium text-ink-variant hover:text-carbon hover:bg-stone-low transition-colors"
                          >
                            출처
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => toggleCompare(model.id)}
                          aria-pressed={inCompare}
                          disabled={atLimit}
                          title={
                            atLimit
                              ? `최대 ${MAX_COMPARE_ITEMS}개까지 비교할 수 있습니다`
                              : '최대 4개 비교함에 추가'
                          }
                          className={`inline-flex cursor-pointer items-center gap-1 rounded-[6px] border px-2 py-1 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                            inCompare
                              ? 'bg-signal-tint text-carbon border-caution-border'
                              : 'bg-stone-low text-carbon hover:bg-stone-hover border-transparent'
                          }`}
                        >
                          {inCompare && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                          <span>{inCompare ? '비교 담김' : '비교 담기'}</span>
                        </button>
                        <a
                          href={calcHref}
                          className="rounded-[6px] bg-primary px-2 py-1 text-xs font-semibold text-paper hover:bg-carbon transition-colors"
                        >
                          손익분기
                        </a>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {remainingCount > 0 && (
        <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
          <button
            type="button"
            onClick={() => setVisibleCount((prev) => prev + PAGE_SIZE)}
            className="vr-btn-primary text-xs px-4 py-2"
          >
            50개 더 보기 (남은 {remainingCount}종)
          </button>
          <button
            type="button"
            onClick={() => setVisibleCount(filteredModels.length)}
            className="vr-btn-secondary text-xs px-4 py-2"
          >
            전체 {filteredModels.length}종 모두 보기
          </button>
        </div>
      )}

      <CompareDock
        ids={compareIds}
        labels={selectedCompareLabels}
        type="models"
        presetId={preset.id}
        onClear={() => setCompareIds([])}
      />
    </div>
  );
}
