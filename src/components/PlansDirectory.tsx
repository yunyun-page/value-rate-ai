import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  Search,
  ShieldAlert,
} from 'lucide-react';
import type { Plan } from '../../shared/schema';
import {
  formatMonthlyUsd,
  formatPriceTierRange,
  groupPlansByPriceTier,
  PLAN_CATEGORY_LABELS,
  PRICE_TIER_LABELS,
  PRICE_TIER_ORDER,
  STATUS_LABELS,
} from '../lib/format';
import { PlanDetailDrawer } from './PlanDetailDrawer';
import { SearchInput } from './SearchInput';
import { EmptyState } from './EmptyState';
import { LiveStatus } from './LiveStatus';
import { ScrollablePillStrip } from './ScrollablePillStrip';
import { SrOnlyContext } from './a11y';
import { CompareDock } from './CompareDock';
import { ErrorBoundary } from './ErrorBoundary';
import { AssumptionsDisclosure } from './AssumptionsDisclosure';

type TabFilter =
  | 'all'
  | 'general'
  | 'coding'
  | 'multimodal'
  | 'team';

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

export function PlansDirectory(props: PlansDirectoryProps) {
  return (
    <ErrorBoundary label="구독 플랜 디렉토리">
      <PlansDirectoryInner {...props} />
    </ErrorBoundary>
  );
}

function PlansDirectoryInner({ plans, kpis }: PlansDirectoryProps) {
  const [activeTab, setActiveTab] = useState<TabFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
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

  const filteredPlans = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    return statusEligiblePlans.filter((plan) => {
      if (activeTab !== 'all' && plan.category !== activeTab) return false;

      if (q) {
        const haystack = [plan.name, plan.vendor, plan.id, ...plan.bestForTasks]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [statusEligiblePlans, activeTab, searchQuery]);

  const filteredByTier = useMemo(
    () => groupPlansByPriceTier(filteredPlans),
    [filteredPlans]
  );

  const visibleTiers = useMemo(
    () =>
      PRICE_TIER_ORDER.filter((tier) => filteredByTier[tier].length > 0).map((tier) => ({
        tier,
        plans: [...filteredByTier[tier]].sort(
          (a, b) => a.monthlyPriceUsd - b.monthlyPriceUsd || a.name.localeCompare(b.name)
        ),
      })),
    [filteredByTier]
  );

  const featuredStandardId = useMemo(() => {
    const standard = filteredByTier.standard.filter((p) => p.status === 'active');
    if (standard.length === 0) return null;
    const preferred = standard.find((p) => p.monthlyPriceUsd === 20);
    return (preferred ?? standard[0]).id;
  }, [filteredByTier]);

  const selectedCompareLabels = useMemo(
    () =>
      compareIds
        .map((id) => plans.find((p) => p.id === id)?.name)
        .filter((name): name is string => Boolean(name)),
    [compareIds, plans]
  );

  const filterStatusMessage =
    filteredPlans.length === 0
      ? '선택한 필터 조건과 일치하는 플랜이 없습니다.'
      : `구독 플랜 ${filteredPlans.length}개 표시 중.`;

  return (
    <div className="space-y-5 pb-8">
      {/* Single-Row Unified Filter & Search Bar */}
      <section
        aria-label="플랜 카테고리 및 검색"
        className="surface-frame bg-stone-low/70 p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3"
      >
        <ScrollablePillStrip
          ariaLabel="카테고리 필터 탭"
          prevLabel="이전 카테고리 탭 보기"
          nextLabel="다음 카테고리 탭 보기"
          prevTestId="plan-category-scroll-prev"
          nextTestId="plan-category-scroll-next"
          wrapperClassName="min-w-0"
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
          {kpis.cautionOrRetiredCount > 0 && (
            <button
              type="button"
              aria-pressed={includeCautionRetired}
              onClick={() => setIncludeCautionRetired((prev) => !prev)}
              className={`vr-pill vr-pill--sm ${
                includeCautionRetired ? 'vr-pill--caution' : 'vr-pill--outline'
              }`}
            >
              {includeCautionRetired && <Check className="h-3 w-3" aria-hidden="true" />}
              <span>종료·주의 ({kpis.cautionOrRetiredCount})</span>
            </button>
          )}
        </ScrollablePillStrip>

        <div className="flex items-center gap-3 shrink-0">
          <span className="hidden lg:inline tnum text-xs text-ink-variant whitespace-nowrap">
            {filteredPlans.length}개 표시
          </span>
          <SearchInput
            value={searchQuery}
            onChange={(val) => {
              setFilterDebounceMs(300);
              setSearchQuery(val);
            }}
            placeholder="플랜명, 벤더 검색..."
            ariaLabel="구독 플랜 검색"
            className="w-full md:w-64 shrink-0"
          />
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

      {/* Streamlined Tier-Grouped 3-Column Matrix */}
      {visibleTiers.length === 0 ? (
        <EmptyState
          icon={<Search className="h-6 w-6" />}
          title="선택한 필터 조건과 일치하는 플랜이 없습니다."
          description="검색어를 지우거나 카테고리 필터를 초기화해 전체 구독 플랜을 확인하세요."
          action={{
            label: '필터 초기화',
            onClick: () => {
              setFilterDebounceMs(0);
              setActiveTab('all');
              setSearchQuery('');
              setIncludeCautionRetired(false);
            },
          }}
        />
      ) : (
        <div className="space-y-6">
          {visibleTiers.map(({ tier, plans: tierPlans }) => {
            const range = formatPriceTierRange(tierPlans);
            return (
              <section key={tier} aria-labelledby={`tier-heading-${tier}`} className="space-y-3">
                <div className="flex items-baseline justify-between gap-2 border-b border-hairline pb-2">
                  <div className="flex items-baseline gap-2">
                    <h2
                      id={`tier-heading-${tier}`}
                      className="text-base font-bold tracking-[-0.01em] text-carbon"
                    >
                      {PRICE_TIER_LABELS[tier]}
                    </h2>
                    {range && (
                      <span className="tnum text-xs font-medium text-ink-variant">{range}</span>
                    )}
                  </div>
                  <span className="tnum text-xs text-ink-variant">{tierPlans.length}개 플랜</span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5 items-stretch">
                  {tierPlans.map((plan) => {
                    const inCompare = compareIds.includes(plan.id);
                    const isCautionOrRetired = plan.status !== 'active';
                    const isFree = plan.monthlyPriceUsd === 0;
                    const isFeatured = featuredStandardId === plan.id && !isCautionOrRetired;
                    const annual =
                      plan.annualMonthlyPriceUsd !== null
                        ? formatMonthlyUsd(plan.annualMonthlyPriceUsd)
                        : null;
                    const isOpen = selectedPlan?.id === plan.id;

                    return (
                      <article
                        key={plan.id}
                        className={`ledger-card p-4 flex flex-col justify-between gap-3 h-full ${
                          isOpen
                            ? 'border-primary ring-1 ring-primary'
                            : isFeatured
                              ? 'border-carbon ring-1 ring-carbon'
                              : isCautionOrRetired
                                ? 'border-caution-border'
                                : ''
                        }`}
                      >
                        <div className="space-y-2">
                          {/* Point 1: Plan Name + Monthly Price */}
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <h3 className="min-w-0 max-w-full text-base sm:text-sm font-bold text-carbon">
                                  <button
                                    type="button"
                                    onClick={() => setSelectedPlan(plan)}
                                    className="vr-card-title-btn"
                                  >
                                    <span className="truncate">{plan.name}</span>
                                  </button>
                                </h3>
                                {isFeatured && (
                                  <span className="rounded-tag bg-signal px-1.5 py-0.5 text-xs font-bold text-carbon leading-none">
                                    대표
                                  </span>
                                )}
                                {isCautionOrRetired && (
                                  <span className="vr-badge vr-badge--caution text-xs py-0 px-1.5">
                                    {STATUS_LABELS[plan.status]}
                                  </span>
                                )}
                                <a
                                  href={`/plans/${plan.id}`}
                                  className="vr-touch-link text-xs px-1.5"
                                  aria-label={`${plan.name} 상세 페이지`}
                                >
                                  상세
                                </a>
                              </div>
                              <p className="tnum text-xs text-ink-variant mt-0.5 truncate">
                                {plan.vendor}
                              </p>
                            </div>

                            <div className="text-right shrink-0 pt-2 sm:pt-0">
                              <div
                                className={`tnum text-lg font-bold leading-tight ${
                                  isFeatured
                                    ? 'text-primary'
                                    : isFree
                                      ? 'text-accent-ink'
                                      : 'text-carbon'
                                }`}
                              >
                                {formatMonthlyUsd(plan.monthlyPriceUsd)}
                                <span className="text-xs font-normal font-sans text-ink-variant">/월</span>
                              </div>
                              {annual && (
                                <div className="tnum text-xs text-accent-ink">
                                  연간 {annual}/월
                                </div>
                              )}
                            </div>
                          </div>

                          {plan.cautionReason && (
                            <div className="rounded-tag border border-caution-border bg-caution-bg px-2.5 py-1.5 text-xs text-caution-ink flex items-start gap-1.5">
                              <ShieldAlert className="h-3.5 w-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                              <span className="line-clamp-2">{plan.cautionReason}</span>
                            </div>
                          )}

                          {/* Point 2: One concise quota summary line */}
                          <p className="text-xs text-ink-variant leading-relaxed line-clamp-2">
                            {plan.quotaSummary ?? '공식 세부 한도 미공개'}
                          </p>
                        </div>

                        {/* Point 3: Model count + Detail / Compare actions */}
                        <div className="pt-2.5 border-t border-hairline flex items-center justify-between gap-2">
                          <span className="tnum text-xs text-ink-variant">
                            모델 <strong className="text-carbon">{plan.includedModelIds.length}</strong>종
                          </span>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setSelectedPlan(plan)}
                              className="vr-btn-sm text-primary hover:text-carbon hover:bg-stone-low"
                            >
                              <span>원장</span>
                              <SrOnlyContext>{plan.name}</SrOnlyContext>
                              <ArrowRight className="h-3 w-3" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => toggleCompare(plan.id, e)}
                              aria-pressed={inCompare}
                              title="최대 4개 비교함에 추가"
                              className={`vr-btn-sm border ${
                                inCompare
                                  ? 'bg-signal text-carbon border-carbon'
                                  : 'bg-stone-low text-carbon border-control-border hover:border-outline-strong'
                              }`}
                            >
                              {inCompare && <Check className="h-3 w-3" aria-hidden="true" />}
                              <span>{inCompare ? '담김' : '비교'}</span>
                              <SrOnlyContext>{plan.name}</SrOnlyContext>
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {/* High-Contrast Floating Compare Dock */}
      <CompareDock
        ids={compareIds}
        labels={selectedCompareLabels}
        type="plans"
        onClear={() => {
          setCompareIds([]);
          setCompareNotice('비교함 선택이 모두 해제되었습니다.');
          setCompareNoticeKey((k) => k + 1);
        }}
      />

      <AssumptionsDisclosure
        scope="구독 요금제 원장 (월/연 요금·한도 유형·초과 과금·포함 모델)"
        latestVerifiedAt={kpis.latestVerifiedAt}
        recordCount={kpis.totalCount}
        extra={[
          {
            label: '가격 기준',
            value: '각 벤더 공식 페이지 기준 USD 월 요금. 프로모션 가격은 별도 필드로만 표기하며 기본 비교에는 정가 사용',
          },
        ]}
      />

      <PlanDetailDrawer plan={selectedPlan} onClose={() => setSelectedPlan(null)} />
    </div>
  );
}
