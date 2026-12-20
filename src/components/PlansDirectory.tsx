import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  Search,
  ShieldAlert,
  SlidersHorizontal,
} from 'lucide-react';
import type { Plan } from '../../shared/schema';
import {
  formatMonthlyUsd,
  formatUtcTimestamp,
  PLAN_CATEGORY_LABELS,
  PRICE_TIER_LABELS,
  QUOTA_TYPE_LABELS,
  STATUS_LABELS,
} from '../lib/format';
import { useProgressivePagination } from '../lib/useProgressivePagination';
import { PaginationControls } from './PaginationControls';
import { PlanDetailDrawer } from './PlanDetailDrawer';

type TabFilter =
  | 'all'
  | 'general'
  | 'coding'
  | 'multimodal'
  | 'team';

interface BandFilter {
  free: boolean;
  budget: boolean;
  standard: boolean;
  power: boolean;
  includeCautionRetired: boolean;
}

interface PlansDirectoryProps {
  plans: Plan[];
  kpis: {
    activeCount: number;
    totalCount: number;
    cautionOrRetiredCount: number;
    freeCount: number;
    latestVerifiedAt: string;
  };
}

const PILL_TABS: { id: TabFilter; label: string }[] = [
  { id: 'all', label: '전체' },
  { id: 'general', label: PLAN_CATEGORY_LABELS.general },
  { id: 'coding', label: PLAN_CATEGORY_LABELS.coding },
  { id: 'multimodal', label: PLAN_CATEGORY_LABELS.multimodal },
  { id: 'team', label: PLAN_CATEGORY_LABELS.team },
];

const priceBand = (p: Plan): 'free' | 'budget' | 'standard' | 'power' | null => {
  const m = p.monthlyPriceUsd;
  if (m === 0) return 'free';
  if (m > 0 && m <= 15) return 'budget';
  if (m > 15 && m <= 40) return 'standard';
  if (m >= 100 && m <= 200) return 'power';
  return null;
};

export function PlansDirectory({ plans, kpis }: PlansDirectoryProps) {
  const [activeTab, setActiveTab] = useState<TabFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [bands, setBands] = useState<BandFilter>({
    free: false,
    budget: false,
    standard: false,
    power: false,
    includeCautionRetired: false,
  });
  const [selectedPlan, setSelectedPlan] = useState<Plan | null>(null);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [filtersOpen, setFiltersOpen] = useState(false);

  useEffect(() => {
    document.body.dataset.compareDockActive = compareIds.length > 0 ? 'true' : 'false';
    return () => {
      delete document.body.dataset.compareDockActive;
    };
  }, [compareIds.length]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const openId = params.get('open');
    const showCaution = params.get('caution') === '1';
    if (showCaution) {
      setBands((prev) => ({ ...prev, includeCautionRetired: true }));
    }
    if (openId) {
      const target = plans.find((p) => p.id === openId);
      if (target) {
        if (target.status !== 'active') {
          setBands((prev) => ({ ...prev, includeCautionRetired: true }));
        }
        setSelectedPlan(target);
      }
    }
  }, [plans]);

  const toggleBand = (key: keyof BandFilter) => {
    setBands((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const toggleCompare = (planId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setCompareIds((prev) => {
      if (prev.includes(planId)) return prev.filter((id) => id !== planId);
      if (prev.length >= 4) return prev;
      return [...prev, planId];
    });
  };

  const filteredPlans = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return plans.filter((plan) => {
      if (!bands.includeCautionRetired && plan.status !== 'active') {
        return false;
      }
      if (activeTab !== 'all' && plan.category !== activeTab) return false;

      const anyBand =
        bands.free || bands.budget || bands.standard || bands.power;
      if (anyBand) {
        const band = priceBand(plan);
        const inBand =
          (bands.free && band === 'free') ||
          (bands.budget && band === 'budget') ||
          (bands.standard && band === 'standard') ||
          (bands.power && band === 'power');
        if (!inBand) return false;
      }

      if (q) {
        const haystack = [plan.name, plan.vendor, plan.id, ...plan.bestForTasks]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [plans, activeTab, bands, searchQuery]);

  const cheapestPaidPlan = useMemo(() => {
    return plans
      .filter((p) => p.status === 'active' && p.monthlyPriceUsd > 0)
      .sort((a, b) => a.monthlyPriceUsd - b.monthlyPriceUsd)[0] ?? null;
  }, [plans]);

  const bandToggleButtons: { key: keyof BandFilter; label: string }[] = [
    { key: 'free', label: '$0 무료' },
    { key: 'budget', label: '$1–$15' },
    { key: 'standard', label: '$16–$40' },
    { key: 'power', label: '$100–$200' },
    {
      key: 'includeCautionRetired',
      label: `종료·주의 포함 (${kpis.cautionOrRetiredCount})`,
    },
  ];

  const activeFilterCount =
    (activeTab !== 'all' ? 1 : 0) +
    Number(bands.free) +
    Number(bands.budget) +
    Number(bands.standard) +
    Number(bands.power) +
    Number(bands.includeCautionRetired);

  const activeTabLabel =
    PILL_TABS.find((t) => t.id === activeTab)?.label ?? '전체';

  const paginationResetKey = `${activeTab}|${searchQuery.trim().toLowerCase()}|${bands.free}|${bands.budget}|${bands.standard}|${bands.power}|${bands.includeCautionRetired}`;
  const {
    pageSize,
    visibleCount,
    displayedCount,
    remainingCount,
    showMore,
    showAll,
  } = useProgressivePagination(filteredPlans.length, paginationResetKey);

  const visiblePlans = useMemo(
    () => filteredPlans.slice(0, visibleCount),
    [filteredPlans, visibleCount]
  );

  const selectedCompareNames = useMemo(
    () =>
      compareIds
        .map((id) => plans.find((p) => p.id === id)?.name)
        .filter(Boolean)
        .join(', '),
    [compareIds, plans]
  );

  return (
    <div className="space-y-3 md:space-y-6 pb-8">
      {/* Compact Single-Row Mobile Summary Strip (< 768px) */}
      <section aria-label="구독 플랜 원장 요약 지표" className="md:hidden">
        <div className="surface-frame px-3 py-2.5">
          <div className="flex items-center justify-between text-xs tnum">
            <div className="flex-1 flex items-center justify-center gap-1.5 min-w-0">
              <span className="font-sans text-ink-variant font-medium">활성</span>
              <span className="font-bold text-carbon">{kpis.activeCount}</span>
            </div>
            <span aria-hidden="true" className="h-3.5 w-px bg-hairline shrink-0" />
            <div className="flex-1 flex items-center justify-center gap-1.5 min-w-0">
              <span className="font-sans text-ink-variant font-medium">무료</span>
              <span className="font-bold text-accent">{kpis.freeCount}</span>
            </div>
            <span aria-hidden="true" className="h-3.5 w-px bg-hairline shrink-0" />
            <div className="flex-[1.35] flex items-center justify-center gap-1 min-w-0">
              <span className="font-sans text-ink-variant font-medium whitespace-nowrap">최저 유료</span>
              <span className="font-bold text-carbon whitespace-nowrap">
                {cheapestPaidPlan ? formatMonthlyUsd(cheapestPaidPlan.monthlyPriceUsd) : '—'}
                {cheapestPaidPlan && (
                  <span className="text-[11px] font-normal font-sans text-ink-variant">/월</span>
                )}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Refined 4-KPI Ledger Bar (Desktop >= 768px) */}
      <section aria-label="구독 플랜 원장 핵심 지표" className="hidden md:grid md:grid-cols-2 lg:grid-cols-4 gap-4">
        <article className="surface-frame p-4 flex flex-col gap-1">
          <span className="ledger-label">활성 플랜 수</span>
          <div className="flex items-baseline gap-2">
            <span className="tnum text-[28px] leading-tight font-semibold text-carbon">
              {kpis.activeCount}
            </span>
            <span className="text-xs text-ink-variant">/ 전체 {kpis.totalCount}개</span>
          </div>
        </article>

        <article className="surface-frame p-4 flex flex-col gap-1">
          <span className="ledger-label">무료 플랜</span>
          <div className="flex items-baseline gap-2">
            <span className="tnum text-[28px] leading-tight font-semibold text-accent">
              {kpis.freeCount}
            </span>
            <span className="text-xs text-ink-variant">$0 진입 티어</span>
          </div>
        </article>

        <article className="surface-frame p-4 flex flex-col gap-1">
          <span className="ledger-label">가장 저렴한 유료</span>
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="tnum text-[28px] leading-tight font-semibold text-carbon">
              {cheapestPaidPlan ? formatMonthlyUsd(cheapestPaidPlan.monthlyPriceUsd) : '—'}
              {cheapestPaidPlan && (
                <span className="text-xs font-normal font-sans text-ink-variant">/월</span>
              )}
            </span>
            {cheapestPaidPlan && (
              <span className="text-xs text-ink-variant truncate">{cheapestPaidPlan.name}</span>
            )}
          </div>
        </article>

        <article className="surface-frame p-4 flex flex-col gap-1">
          <span className="ledger-label">마지막 자동 검증</span>
          <span className="tnum text-base font-semibold text-carbon mt-1.5">
            {formatUtcTimestamp(kpis.latestVerifiedAt)}
          </span>
        </article>
      </section>

      {/* Unified Filter & Search Toolbar */}
      <section aria-label="플랜 카테고리 및 가격대 필터" className="space-y-2 md:surface-frame md:p-4 md:space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5 md:gap-3">
          <div className="order-1 md:order-2 flex items-center gap-2 w-full md:w-72 shrink-0">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-ink-variant"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="플랜명, 벤더, 용도 검색..."
                aria-label="구독 플랜 검색"
                className="w-full h-9 md:h-auto rounded-[10px] md:rounded-[8px] border border-hairline bg-paper pl-9 pr-3 py-1.5 text-[13px] md:text-sm text-carbon placeholder:text-ink-variant/75 focus:border-primary"
              />
            </div>
            <button
              type="button"
              aria-expanded={filtersOpen}
              aria-controls="plans-category-panel plans-band-panel"
              onClick={() => setFiltersOpen((prev) => !prev)}
              className={`md:hidden inline-flex items-center gap-1.5 h-9 px-3 rounded-[10px] border text-xs font-semibold transition-colors shrink-0 cursor-pointer ${
                filtersOpen || activeFilterCount > 0
                  ? 'border-primary bg-signal-tint/50 text-carbon'
                  : 'border-hairline bg-paper text-carbon hover:bg-stone-low'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5 text-ink-variant" aria-hidden="true" />
              <span>필터</span>
              {activeFilterCount > 0 && (
                <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 tnum text-[10px] font-semibold text-paper">
                  {activeFilterCount}
                </span>
              )}
            </button>
          </div>

          <div
            id="plans-category-panel"
            className={`order-2 md:order-1 ${
              filtersOpen
                ? 'flex surface-frame p-3 md:border-0 md:bg-transparent md:p-0 md:rounded-none'
                : 'hidden md:flex'
            } flex-wrap sm:flex-nowrap items-center gap-2 sm:overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden`}
            role="group"
            aria-label="카테고리 필터 탭"
          >
            {PILL_TABS.map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setActiveTab(tab.id)}
                  className={`vr-preset-tab ${selected ? 'vr-preset-tab--active' : ''}`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        <div
          id="plans-band-panel"
          className={`${
            filtersOpen
              ? 'flex surface-frame p-3 md:border-0 md:border-t md:bg-transparent md:p-0 md:pt-3 md:rounded-none'
              : 'hidden md:flex md:pt-3 md:border-t'
          } flex-wrap items-center justify-between gap-3 border-hairline`}
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="ledger-label mr-1">가격대</span>
            {bandToggleButtons.map(({ key, label }) => {
              const active = bands[key];
              const isCautionToggle = key === 'includeCautionRetired';
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleBand(key)}
                  className={`vr-pill vr-pill--sm ${
                    active
                      ? isCautionToggle
                        ? 'vr-pill--caution'
                        : 'vr-pill--active'
                      : 'vr-pill--outline'
                  }`}
                >
                  {active && <Check className="h-3 w-3" aria-hidden="true" />}
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          <p className="hidden md:block tnum text-xs text-ink-variant">
            표시 중 <strong className="text-carbon">{displayedCount} / {filteredPlans.length}</strong>개
          </p>
        </div>

        {/* Mobile Compact Status Row */}
        <div className="md:hidden px-0.5 flex items-center justify-between text-xs text-ink-variant tnum">
          <span>
            표시 중 <strong className="font-semibold text-carbon">{displayedCount} / {filteredPlans.length}개</strong>
          </span>
          <span className="font-sans">
            카테고리: <strong className="font-semibold text-carbon">{activeTabLabel}</strong>
          </span>
        </div>
      </section>

      {/* Price-first 2-Column Plan Cards */}
      {filteredPlans.length === 0 ? (
        <div className="surface-frame p-10 text-center space-y-3">
          <p className="text-base text-carbon">선택한 필터 조건과 일치하는 플랜이 없습니다.</p>
          <button
            type="button"
            onClick={() => {
              setActiveTab('all');
              setSearchQuery('');
              setBands({
                free: false,
                budget: false,
                standard: false,
                power: false,
                includeCautionRetired: true,
              });
            }}
            className="vr-btn-primary text-xs px-4 py-2"
          >
            필터 초기화
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 md:gap-4 items-stretch" data-plans-grid>
          {visiblePlans.map((plan) => {
            const inCompare = compareIds.includes(plan.id);
            const isCautionOrRetired = plan.status !== 'active';
            const isFree = plan.monthlyPriceUsd === 0;
            const annual =
              plan.annualMonthlyPriceUsd !== null
                ? formatMonthlyUsd(plan.annualMonthlyPriceUsd)
                : null;
            const isOpen = selectedPlan?.id === plan.id;

            return (
              <article
                key={plan.id}
                className={`ledger-card p-5 flex flex-col justify-between gap-4 h-full ${
                  isOpen
                    ? 'border-primary ring-1 ring-primary'
                    : isCautionOrRetired
                      ? 'border-caution-border'
                      : ''
                }`}
              >
                <div className="space-y-3">
                  {/* Top row: Vendor/Category + Price (price-first scannability) */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="tnum text-xs text-ink-variant">
                          {plan.vendor} · {PLAN_CATEGORY_LABELS[plan.category]}
                        </span>
                        {plan.status !== 'active' && (
                          <span className="vr-badge vr-badge--caution">
                            {STATUS_LABELS[plan.status]}
                          </span>
                        )}
                      </div>
                      <h2 className="text-lg font-semibold tracking-[-0.01em] text-carbon">
                        <button
                          type="button"
                          onClick={() => setSelectedPlan(plan)}
                          className="cursor-pointer text-left hover:text-primary transition-colors"
                        >
                          {plan.name}
                        </button>
                      </h2>
                    </div>

                    <div className="text-right shrink-0">
                      <div
                        className={`tnum text-xl font-semibold ${
                          isFree ? 'text-accent' : 'text-carbon'
                        }`}
                      >
                        {formatMonthlyUsd(plan.monthlyPriceUsd)}
                        <span className="text-xs font-normal font-sans text-ink-variant">/월</span>
                      </div>
                      <div className="tnum text-xs text-ink-variant">
                        {annual ? (
                          <span className="text-accent-ink">연간 {annual}/월</span>
                        ) : (
                          '연간 미공개'
                        )}
                      </div>
                    </div>
                  </div>

                  {plan.cautionReason && (
                    <div className="rounded-[8px] border border-caution-border bg-caution-bg px-3 py-2 text-xs text-caution-ink flex items-start gap-2">
                      <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>{plan.cautionReason}</span>
                    </div>
                  )}

                  {/* Summary separated by single hairline — no nested bordered box */}
                  <div className="pt-3 border-t border-hairline space-y-2">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-variant">
                      <span className="font-medium text-carbon">
                        {QUOTA_TYPE_LABELS[plan.quotaType]}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{PRICE_TIER_LABELS[plan.priceTier]}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tnum">모델 {plan.includedModelIds.length}종</span>
                    </div>
                    {plan.quotaSummary ? (
                      <p className="text-xs text-ink-variant leading-relaxed">
                        {plan.quotaSummary}
                      </p>
                    ) : (
                      <p className="text-xs text-ink-variant">공식 한도 요약: 미공개</p>
                    )}
                  </div>
                </div>

                {/* Footer actions */}
                <div className="pt-3 border-t border-hairline flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={(e) => toggleCompare(plan.id, e)}
                    aria-pressed={inCompare}
                    title="최대 4개 비교함에 추가"
                    className={`inline-flex cursor-pointer items-center gap-1 rounded-[8px] px-3 py-1.5 text-xs font-semibold transition-colors ${
                      inCompare
                        ? 'bg-signal-tint text-carbon border border-caution-border'
                        : 'bg-stone-low text-carbon hover:bg-stone-hover border border-transparent'
                    }`}
                  >
                    {inCompare && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                    <span>{inCompare ? '비교 담김' : '비교 담기'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSelectedPlan(plan)}
                    className="cursor-pointer inline-flex items-center gap-1 text-xs font-semibold text-primary hover:text-carbon transition-colors"
                  >
                    <span>요금 원장</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {filteredPlans.length > 0 && (
        <PaginationControls
          displayedCount={displayedCount}
          totalCount={filteredPlans.length}
          remainingCount={remainingCount}
          pageSize={pageSize}
          onShowMore={showMore}
          onShowAll={showAll}
        />
      )}

      {/* High-Contrast Floating Compare Dock */}
      {compareIds.length > 0 && (
        <div
          data-compare-dock
          className="sticky bottom-5 z-20 mx-auto max-w-2xl rounded-full bg-carbon text-paper px-5 py-3 border border-outline-strong flex flex-wrap items-center justify-between gap-3"
          style={{ boxShadow: 'var(--shadow-overlay)' }}
        >
          <div className="flex items-center gap-2.5 text-xs min-w-0">
            <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-signal tnum font-bold text-carbon">
              {compareIds.length}
            </span>
            <span className="truncate font-semibold">
              비교함: {selectedCompareNames}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setCompareIds([])}
              className="cursor-pointer rounded-full px-2.5 py-1 text-xs text-paper/80 hover:text-paper transition-colors"
            >
              해제
            </button>
            <a
              href={`/compare?type=plans&ids=${encodeURIComponent(compareIds.join(','))}`}
              className="inline-flex items-center gap-1 rounded-full bg-accent px-4 py-1.5 text-xs font-semibold text-paper hover:bg-accent-hover transition-colors"
            >
              <span>플랜 비교하기 →</span>
            </a>
          </div>
        </div>
      )}

      <PlanDetailDrawer plan={selectedPlan} onClose={() => setSelectedPlan(null)} />
    </div>
  );
}
