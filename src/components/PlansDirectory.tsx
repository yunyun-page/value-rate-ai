import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  Search,
  ShieldAlert,
} from 'lucide-react';
import type { Plan, PriceTier } from '../../shared/schema';
import {
  formatMonthlyUsd,
  formatPriceTierLabel,
  formatUtcTimestamp,
  groupPlansByPriceTier,
  PLAN_CATEGORY_LABELS,
  PRICE_TIER_LABELS,
  PRICE_TIER_ORDER,
  QUOTA_TYPE_LABELS,
  STATUS_LABELS,
} from '../lib/format';
import { PlanDetailDrawer } from './PlanDetailDrawer';
import { SearchInput } from './SearchInput';
import { EmptyState } from './EmptyState';
import { LiveStatus } from './LiveStatus';
import { SrOnlyContext, ToggleGroup } from './a11y';

type TabFilter =
  | 'all'
  | 'general'
  | 'coding'
  | 'multimodal'
  | 'team';

type TierSelection = Record<PriceTier, boolean>;

const EMPTY_TIER_SELECTION: TierSelection = {
  free: false,
  budget: false,
  standard: false,
  power: false,
  team: false,
};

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

export function PlansDirectory({ plans, kpis }: PlansDirectoryProps) {
  const [activeTab, setActiveTab] = useState<TabFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTiers, setSelectedTiers] = useState<TierSelection>(EMPTY_TIER_SELECTION);
  const [includeCautionRetired, setIncludeCautionRetired] = useState(false);
  const [selectedPlan, setSelectedPlan] = useState<Plan | null>(null);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [filterDebounceMs, setFilterDebounceMs] = useState<number>(0);
  const [compareNotice, setCompareNotice] = useState<string>('');
  const [compareNoticeKey, setCompareNoticeKey] = useState<number>(0);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const openId = params.get('open');
    const showCaution = params.get('caution') === '1';
    if (showCaution) {
      setIncludeCautionRetired(true);
    }
    if (openId) {
      const target = plans.find((p) => p.id === openId);
      if (target) {
        if (target.status !== 'active') {
          setIncludeCautionRetired(true);
        }
        setSelectedPlan(target);
      }
    }
  }, [plans]);

  const toggleTier = (tier: PriceTier) => {
    setFilterDebounceMs(0);
    setSelectedTiers((prev) => ({ ...prev, [tier]: !prev[tier] }));
  };

  const toggleCompare = (planId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const planName = plans.find((p) => p.id === planId)?.name ?? '플랜';
    if (compareIds.includes(planId)) {
      const next = compareIds.filter((id) => id !== planId);
      setCompareIds(next);
      setCompareNotice(
        next.length === 0
          ? `${planName} 비교함에서 제거됨. 비교함이 비었습니다.`
          : `${planName} 비교함에서 제거됨. 현재 ${next.length}개 선택됨.`
      );
      setCompareNoticeKey((k) => k + 1);
      return;
    }
    if (compareIds.length >= 4) {
      setCompareNotice(
        '비교함은 최대 4개 플랜까지 담을 수 있습니다. 기존 플랜을 제거한 뒤 다시 시도하세요.'
      );
      setCompareNoticeKey((k) => k + 1);
      return;
    }
    const next = [...compareIds, planId];
    setCompareIds(next);
    setCompareNotice(`${planName} 비교함에 추가됨. 현재 ${next.length}개 선택됨 (최대 4개).`);
    setCompareNoticeKey((k) => k + 1);
  };

  const statusEligiblePlans = useMemo(
    () => plans.filter((plan) => includeCautionRetired || plan.status === 'active'),
    [plans, includeCautionRetired]
  );

  const plansByTier = useMemo(
    () => groupPlansByPriceTier(statusEligiblePlans),
    [statusEligiblePlans]
  );

  const filteredPlans = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const anyTierSelected = PRICE_TIER_ORDER.some((tier) => selectedTiers[tier]);

    return statusEligiblePlans.filter((plan) => {
      if (activeTab !== 'all' && plan.category !== activeTab) return false;
      if (anyTierSelected && !selectedTiers[plan.priceTier]) return false;

      if (q) {
        const haystack = [plan.name, plan.vendor, plan.id, ...plan.bestForTasks]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [statusEligiblePlans, activeTab, selectedTiers, searchQuery]);

  const cheapestPaidPlan = useMemo(() => {
    return plans
      .filter((p) => p.status === 'active' && p.monthlyPriceUsd > 0)
      .sort((a, b) => a.monthlyPriceUsd - b.monthlyPriceUsd)[0] ?? null;
  }, [plans]);

  const tierToggleButtons = useMemo(
    () =>
      PRICE_TIER_ORDER.filter(
        (tier) => plansByTier[tier].length > 0 || selectedTiers[tier]
      ).map((tier) => ({
        tier,
        label: formatPriceTierLabel(tier, plansByTier[tier]),
      })),
    [plansByTier, selectedTiers]
  );

  const selectedCompareNames = useMemo(
    () =>
      compareIds
        .map((id) => plans.find((p) => p.id === id)?.name)
        .filter(Boolean)
        .join(', '),
    [compareIds, plans]
  );

  const filterStatusMessage =
    filteredPlans.length === 0
      ? '선택한 필터 조건과 일치하는 플랜이 없습니다.'
      : `구독 플랜 ${filteredPlans.length}개 표시 중.`;

  return (
    <div className="space-y-6 pb-8">
      {/* Refined 4-KPI Ledger Bar */}
      <section aria-label="구독 플랜 원장 핵심 지표" className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <article className="surface-frame p-4 flex flex-col gap-1">
          <span className="ledger-label">활성 플랜 수</span>
          <div className="flex items-baseline gap-2">
            <span className="kpi-value text-carbon">
              {kpis.activeCount}
            </span>
            <span className="text-xs text-ink-variant">/ 전체 {kpis.totalCount}개</span>
          </div>
        </article>

        <article className="surface-frame p-4 flex flex-col gap-1">
          <span className="ledger-label">무료 플랜</span>
          <div className="flex items-baseline gap-2">
            <span className="kpi-value text-accent">
              {kpis.freeCount}
            </span>
            <span className="text-xs text-ink-variant">$0 진입 티어</span>
          </div>
        </article>

        <article className="surface-frame p-4 flex flex-col gap-1">
          <span className="ledger-label">가장 저렴한 유료</span>
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="kpi-value text-carbon">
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
      <section aria-label="플랜 카테고리 및 가격대 필터" className="surface-frame p-4 space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div
            className="pill-scroller min-w-0 focus-safe-scroller"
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
                  onClick={() => {
                    setFilterDebounceMs(0);
                    setActiveTab(tab.id);
                  }}
                  className={`vr-preset-tab ${selected ? 'vr-preset-tab--active' : ''}`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <SearchInput
            value={searchQuery}
            onChange={(val) => {
              setFilterDebounceMs(300);
              setSearchQuery(val);
            }}
            placeholder="플랜명, 벤더, 용도 검색..."
            ariaLabel="구독 플랜 검색"
            className="w-full md:w-72 shrink-0"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-hairline">
          <ToggleGroup
            aria-label="가격대 및 상태 필터"
            className="flex flex-wrap items-center gap-1.5"
          >
            <span className="ledger-label mr-1">가격대</span>
            {tierToggleButtons.map(({ tier, label }) => {
              const active = selectedTiers[tier];
              return (
                <button
                  key={tier}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleTier(tier)}
                  className={`vr-pill vr-pill--sm ${
                    active ? 'vr-pill--active' : 'vr-pill--outline'
                  }`}
                >
                  {active && <Check className="h-3 w-3" aria-hidden="true" />}
                  <span>{label}</span>
                </button>
              );
            })}
            <button
              type="button"
              aria-pressed={includeCautionRetired}
              onClick={() => setIncludeCautionRetired((prev) => !prev)}
              className={`vr-pill vr-pill--sm ${
                includeCautionRetired ? 'vr-pill--caution' : 'vr-pill--outline'
              }`}
            >
              {includeCautionRetired && <Check className="h-3 w-3" aria-hidden="true" />}
              <span>종료·주의 포함 ({kpis.cautionOrRetiredCount})</span>
            </button>
          </ToggleGroup>

          <p className="tnum text-xs text-ink-variant">
            표시 중 <strong className="text-carbon">{filteredPlans.length}</strong>개
          </p>
        </div>
      </section>

      <LiveStatus
        message={filterStatusMessage}
        debounceMs={filterDebounceMs}
        visuallyHidden
        announceOnMount={false}
      />
      <LiveStatus
        message={compareNotice}
        announcementKey={compareNoticeKey}
        visuallyHidden
        announceOnMount={false}
      />

      {/* Price-first 2-Column Plan Cards */}
      {filteredPlans.length === 0 ? (
        <EmptyState
          icon={<Search className="h-6 w-6" />}
          title="선택한 필터 조건과 일치하는 플랜이 없습니다."
          description="검색어를 지우거나 가격대·카테고리 필터를 초기화해 전체 구독 플랜을 확인하세요."
          action={{
            label: '필터 초기화',
            onClick: () => {
              setActiveTab('all');
              setSearchQuery('');
              setSelectedTiers(EMPTY_TIER_SELECTION);
              setIncludeCautionRetired(true);
            },
          }}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch">
          {filteredPlans.map((plan) => {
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
                    <div className="rounded-btn border border-caution-border bg-caution-bg px-3 py-2 text-xs text-caution-ink flex items-start gap-2">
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
                    className={`inline-flex cursor-pointer items-center gap-1 rounded-btn px-3 py-1.5 text-xs font-semibold transition-colors ${
                      inCompare
                        ? 'bg-signal-tint text-carbon border border-caution-border'
                        : 'bg-stone-low text-carbon hover:bg-stone-hover border border-transparent'
                    }`}
                  >
                    {inCompare && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                    <span>{inCompare ? '비교 담김' : '비교 담기'}</span>
                    <SrOnlyContext>{plan.name}</SrOnlyContext>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSelectedPlan(plan)}
                    className="cursor-pointer inline-flex items-center justify-center gap-1 min-h-[44px] sm:min-h-[32px] rounded-btn px-3 py-2 sm:py-1.5 text-xs font-semibold text-primary hover:text-carbon hover:bg-stone-low transition-colors"
                  >
                    <span>요금 원장</span>
                    <SrOnlyContext>{plan.name}</SrOnlyContext>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* High-Contrast Floating Compare Dock */}
      {compareIds.length > 0 && (
        <div
          className="sticky bottom-5 z-20 mx-auto max-w-2xl rounded-full bg-carbon text-paper px-5 py-3 border border-outline-strong shadow-overlay flex flex-wrap items-center justify-between gap-3"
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
              onClick={() => {
                setCompareIds([]);
                setCompareNotice('비교함 선택이 모두 해제되었습니다.');
                setCompareNoticeKey((k) => k + 1);
              }}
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
