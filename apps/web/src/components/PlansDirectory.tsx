import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import type { Plan } from '../../../../shared/schema';
import {
  calcPlanMetrics,
  parseGlobalUrlState,
  resolvePresetId,
  serializeGlobalUrlState,
  type BillingMode,
  type PlanBucket,
  type PlanMetric,
  type PlanSelectionMode,
  type PresetSlug,
  type PriceBasis,
  type UsagePattern,
} from '../../../../packages/pricing-core/src/index';
import type { PlansPageModel } from '../lib/island-props';
import {
  formatMonthlyUsd,
  PLAN_CATEGORY_LABELS,
} from '../lib/format';
import {
  formatMoney,
  getActiveCurrency,
  type CurrencyCode,
} from '../lib/currency';
import { PlanDetailDrawer } from './PlanDetailDrawer';
import { Suspense, lazy } from 'react';
const PlanDecisionTools = lazy(() => import('./PlanDecisionTools'));
import { SearchInput } from './SearchInput';
import { EmptyState } from './EmptyState';
import { LiveStatus } from './LiveStatus';
import { ScrollablePillStrip } from './ScrollablePillStrip';
import { CompareDock } from './CompareDock';
import { ErrorBoundary } from './ErrorBoundary';
import { AssumptionsDisclosure } from './AssumptionsDisclosure';

type CategoryFilter = 'all' | 'general' | 'coding' | 'multimodal' | 'team';

interface PlansDirectoryProps {
  plans: Plan[];
  models?: PlansPageModel[];
  kpis: {
    activeCount: number;
    totalCount: number;
    cautionOrRetiredCount: number;
    freeCount: number;
    latestVerifiedAt: string;
  };
}

const BUCKET_TABS: { id: PlanBucket; label: string }[] = [
  { id: 'free', label: 'Free ($0)' },
  { id: 'entry', label: 'Entry ($5–$10)' },
  { id: '20', label: '$20 ($19–$30)' },
  { id: '100', label: '$100 ($90–$120)' },
  { id: '200', label: '$200 ($190–$300)' },
  { id: 'best', label: 'Best Tier (전체)' },
];

const CATEGORY_TABS: { id: CategoryFilter; label: string }[] = [
  { id: 'all', label: '전체' },
  { id: 'general', label: PLAN_CATEGORY_LABELS.general },
  { id: 'coding', label: PLAN_CATEGORY_LABELS.coding },
  { id: 'multimodal', label: PLAN_CATEGORY_LABELS.multimodal },
  { id: 'team', label: PLAN_CATEGORY_LABELS.team },
];

const WORKLOAD_PRESETS: Record<
  'coding-agent' | 'general-chat' | 'deep-reasoning',
  { label: string; input: number; cachePct: number; output: number; reasonMult: number }
> = {
  'coding-agent': { label: 'Coding Agent (98%·1:100)', input: 100000, cachePct: 98, output: 1000, reasonMult: 1 },
  'general-chat': { label: 'General Chat', input: 2000, cachePct: 25, output: 500, reasonMult: 1 },
  'deep-reasoning': { label: 'Deep Reasoning', input: 7000, cachePct: 30, output: 3000, reasonMult: 2 },
};

const METERING_LABELS: Record<string, string> = {
  '5h_rolling': '5h Rolling',
  weekly_cap: 'Weekly Cap',
  monthly_credit_pool: 'Credit Pool',
  rate_limited_unlimited: 'Rate-Limited',
};

const RISK_BADGE_CLASS: Record<string, string> = {
  low: 'vr-badge--accent',
  medium: 'vr-badge--signal',
  high: 'vr-badge--caution',
};

export function PlansDirectory(props: PlansDirectoryProps) {
  return (
    <ErrorBoundary label="구독 플랜 실효 가치 엔진">
      <PlansDirectoryInner {...props} />
    </ErrorBoundary>
  );
}

function readPlansModelsFromDom(): PlansPageModel[] {
  if (typeof document === 'undefined') return [];
  const el = document.getElementById('plans-page-models');
  if (!el?.textContent) return [];
  try {
    return JSON.parse(el.textContent) as PlansPageModel[];
  } catch {
    return [];
  }
}

function PlansDirectoryInner({ plans: initialPlans, models: modelsProp, kpis }: PlansDirectoryProps) {
  const [plans, setPlans] = useState<Plan[]>(() => initialPlans);
  const [models, setModels] = useState<PlansPageModel[]>(() => modelsProp ?? []);
  const [bucket, setBucket] = useState<PlanBucket>('best');
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [priceBasis, setPriceBasis] = useState<PriceBasis>('router-min');
  const [includeFee, setIncludeFee] = useState<boolean>(false);
  const [metric, setMetric] = useState<PlanMetric>('tasks');
  const [mode, setMode] = useState<PlanSelectionMode>('balanced');
  const [billing, setBilling] = useState<BillingMode>('monthly');
  const [netCost, setNetCost] = useState<boolean>(false);
  const [usage, setUsage] = useState<UsagePattern>('steady');
  const [cutline, setCutline] = useState<number>(0.9);
  const [presetSlug, setPresetSlug] = useState<PresetSlug>('coding-agent');
  const [totalInput, setTotalInput] = useState<number>(100000);
  const [cachePct, setCachePct] = useState<number>(98);
  const [outputTokens, setOutputTokens] = useState<number>(1000);
  const [reasonMult, setReasonMult] = useState<number>(1);
  const [searchQuery, setSearchQuery] = useState('');
  const [includeCautionRetired, setIncludeCautionRetired] = useState(false);
  const [selectedPlan, setSelectedPlan] = useState<Plan | null>(null);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [currency, setCurrency] = useState<CurrencyCode>('USD');
  const [hydrated, setHydrated] = useState(false);

  // Hydrate models JSON + URL query state on mount
  useEffect(() => {
    if (!modelsProp) {
      setModels(readPlansModelsFromDom());
    }
    // 전체 구독 플랜(26개 벤더 · 80+ 플랜) 및 호스트 단가를 API에서 비동기 확장 수화
    let cancelled = false;
    void Promise.all([
      fetch('/api/v1/plans.json').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/v1/models.json').then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]).then(([plansPayload, modelsPayload]) => {
      if (cancelled) return;
      if (plansPayload?.data && Array.isArray(plansPayload.data) && plansPayload.data.length > initialPlans.length) {
        setPlans(plansPayload.data as Plan[]);
      }
      if (!modelsProp && modelsPayload?.data && Array.isArray(modelsPayload.data)) {
        setModels(modelsPayload.data as PlansPageModel[]);
      }
    });
    setCurrency(getActiveCurrency());
    const params = new URLSearchParams(window.location.search);
    if (params.size > 0) {
      const parsed = parseGlobalUrlState(params);
      if (params.has('tab')) setBucket(parsed.tab);
      if (params.has('cat')) setCategory(parsed.cat);
      if (params.has('priceBasis')) setPriceBasis(parsed.priceBasis);
      if (params.has('fee')) setIncludeFee(parsed.fee);
      if (params.has('metric')) setMetric(parsed.metric);
      if (parsed.mode === 'balanced' || parsed.mode === 'sota') setMode(parsed.mode);
      if (params.has('billing')) setBilling(parsed.billing);
      if (params.has('netCost')) setNetCost(parsed.netCost);
      if (params.has('usage')) setUsage(parsed.usage);
      if (params.has('cutline')) setCutline(parsed.cutline);
      if (params.has('preset')) {
        setPresetSlug(parsed.preset);
        const wp =
          WORKLOAD_PRESETS[parsed.preset as keyof typeof WORKLOAD_PRESETS] ??
          WORKLOAD_PRESETS['coding-agent'];
        setTotalInput(wp.input);
        setCachePct(wp.cachePct);
        setOutputTokens(wp.output);
        setReasonMult(wp.reasonMult);
      }
      if (parsed.inTokens != null) setTotalInput(parsed.inTokens);
      if (parsed.cachePct != null) setCachePct(parsed.cachePct);
      if (parsed.outTokens != null) setOutputTokens(parsed.outTokens);
    }
    const openId = params.get('open');
    if (openId) {
      const target = initialPlans.find((p) => p.id === openId);
      if (target) {
        if (target.status !== 'active') setIncludeCautionRetired(true);
        setSelectedPlan(target);
      }
    }
    setHydrated(true);

    const onCurrency = (e: Event) => {
      const detail = (e as CustomEvent<CurrencyCode>).detail;
      if (detail === 'USD' || detail === 'KRW') setCurrency(detail);
    };
    window.addEventListener('valuerate:currency-change', onCurrency);
    return () => {
      cancelled = true;
      window.removeEventListener('valuerate:currency-change', onCurrency);
    };
  }, [initialPlans, modelsProp]);

  // Keep URL query synchronized after hydration
  useEffect(() => {
    if (!hydrated || typeof window === 'undefined') return;
    const qs = serializeGlobalUrlState({
      tab: bucket,
      cat: category,
      priceBasis,
      fee: includeFee,
      metric,
      mode,
      billing,
      netCost,
      usage,
      cutline,
      preset: presetSlug,
      inTokens: totalInput !== WORKLOAD_PRESETS['coding-agent'].input ? totalInput : null,
      cachePct: cachePct !== WORKLOAD_PRESETS['coding-agent'].cachePct ? cachePct : null,
      outTokens: outputTokens !== WORKLOAD_PRESETS['coding-agent'].output ? outputTokens : null,
      currency,
    }).toString();
    const nextUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    window.history.replaceState({}, '', nextUrl);
  }, [
    hydrated,
    bucket,
    category,
    priceBasis,
    includeFee,
    metric,
    mode,
    billing,
    netCost,
    usage,
    cutline,
    presetSlug,
    totalInput,
    cachePct,
    outputTokens,
    currency,
  ]);

  const applyPreset = (slug: 'coding-agent' | 'general-chat' | 'deep-reasoning') => {
    const wp = WORKLOAD_PRESETS[slug];
    setPresetSlug(slug);
    setTotalInput(wp.input);
    setCachePct(wp.cachePct);
    setOutputTokens(wp.output);
    setReasonMult(wp.reasonMult);
  };

  const eligiblePlans = useMemo(
    () => plans.filter((p) => includeCautionRetired || p.status === 'active'),
    [plans, includeCautionRetired]
  );

  const workload = useMemo(() => {
    const cached = Math.round((totalInput * cachePct) / 100);
    return {
      inputTokens: Math.max(0, totalInput - cached),
      cachedInputTokens: cached,
      outputTokens,
      reasoningTokenMultiplier: reasonMult,
    };
  }, [totalInput, cachePct, outputTokens, reasonMult]);

  const allMetrics = useMemo(
    () =>
      calcPlanMetrics(eligiblePlans, models, {
        workload,
        presetId: resolvePresetId(presetSlug),
        priceBasis,
        includePlatformFee: includeFee,
        billing,
        mode,
        cutlineRatio: cutline,
        netEffectiveCost: netCost,
        usagePattern: usage,
      }),
    [eligiblePlans, models, workload, presetSlug, priceBasis, includeFee, billing, mode, cutline, netCost, usage]
  );

  const filteredMetrics = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = allMetrics.filter((m) => {
      if (bucket !== 'best' && m.bucket !== bucket) return false;
      if (category !== 'all' && m.plan.category !== category) return false;
      if (q) {
        const hay = `${m.plan.name} ${m.plan.vendor} ${m.selectedModel?.name ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const sorted = [...list].sort((a, b) => {
      if (metric === 'value') {
        const va = priceBasis === 'official' ? a.officialValueMultiplier : a.streetValueMultiplier;
        const vb = priceBasis === 'official' ? b.officialValueMultiplier : b.streetValueMultiplier;
        if (va !== null && vb !== null && va !== vb) return vb - va;
        if ((va === null) !== (vb === null)) return va === null ? 1 : -1;
      }
      const ta = a.monthlyTasks ?? -1;
      const tb = b.monthlyTasks ?? -1;
      if (tb !== ta) return tb - ta;
      return a.effectivePlanPriceUsd - b.effectivePlanPriceUsd;
    });

    const maxTasks = sorted.reduce(
      (acc, r) => (r.monthlyTasks != null && r.monthlyTasks > acc ? r.monthlyTasks : acc),
      0
    );
    return sorted.map((r) => ({
      ...r,
      relativeVolumePct:
        maxTasks > 0 && r.monthlyTasks != null
          ? Math.round((r.monthlyTasks / maxTasks) * 1000) / 10
          : 0,
    }));
  }, [allMetrics, bucket, category, searchQuery, metric, priceBasis]);

  const toggleCompare = (planId: string) => {
    setCompareIds((prev) => {
      if (prev.includes(planId)) return prev.filter((id) => id !== planId);
      if (prev.length >= 5) return prev;
      return [...prev, planId];
    });
  };

  const selectedCompareLabels = useMemo(
    () =>
      compareIds
        .map((id) => plans.find((p) => p.id === id)?.name)
        .filter((n): n is string => Boolean(n)),
    [compareIds, plans]
  );

  const planById = useMemo(() => new Map(plans.map((p) => [p.id, p])), [plans]);

  return (
    <div className="space-y-4 pb-8">
      {/* Price Bucket Tabs (6 tiers) */}
      <section aria-label="가격 구간 탭" className="surface-frame bg-stone-low/70 p-3 space-y-3">
        <ScrollablePillStrip
          ariaLabel="가격대별 탭"
          prevLabel="이전 가격대 보기"
          nextLabel="다음 가격대 보기"
          prevTestId="plan-bucket-prev"
          nextTestId="plan-bucket-next"
          wrapperClassName="min-w-0"
        >
          {BUCKET_TABS.map((tab) => {
            const active = bucket === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-pressed={active}
                onClick={() => setBucket(tab.id)}
                className={`vr-preset-tab ${active ? 'vr-preset-tab--active' : ''}`}
              >
                {tab.label}
              </button>
            );
          })}
        </ScrollablePillStrip>

        {/* Category sub-filters + Search */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5 pt-2 border-t border-hairline">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <ScrollablePillStrip
              ariaLabel="카테고리 필터 탭"
              prevLabel="이전 카테고리 보기"
              nextLabel="다음 카테고리 보기"
              prevTestId="plan-category-scroll-prev"
              nextTestId="plan-category-scroll-next"
              wrapperClassName="min-w-0 max-w-full"
            >
              {CATEGORY_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={category === tab.id}
                  onClick={() => setCategory(tab.id)}
                  className={`vr-pill vr-pill--sm ${
                    category === tab.id ? 'vr-pill--active' : 'vr-pill--outline'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </ScrollablePillStrip>
            {kpis.cautionOrRetiredCount > 0 && (
              <button
                type="button"
                aria-pressed={includeCautionRetired}
                onClick={() => setIncludeCautionRetired((v) => !v)}
                className={`vr-pill vr-pill--sm ${
                  includeCautionRetired ? 'vr-pill--caution' : 'vr-pill--outline'
                }`}
              >
                {includeCautionRetired && <Check className="h-3 w-3" aria-hidden="true" />}
                <span>종료·주의 ({kpis.cautionOrRetiredCount})</span>
              </button>
            )}
          </div>

          <SearchInput
            value={searchQuery}
            onChange={setSearchQuery}
            placeholder="플랜명, 제공사, 모델 검색..."
            ariaLabel="구독 플랜 검색"
            className="w-full md:w-60 shrink-0"
          />
        </div>
      </section>

      {/* Core Controls Bar (Pricing Basis, Metric, Mode, Billing, Net Cost, Usage Pattern) */}
      <section aria-label="실효 가치 계산 제어 바" className="surface-frame p-3.5 space-y-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex flex-wrap items-center rounded-btn bg-stone-low p-0.5 gap-0.5 max-w-full" role="group" aria-label="가격 기준">
            {([
              ['router-min', 'OpenRouter 기준'],
              ['router-verified', 'OpenRouter ZDR'],
              ['official', '제조사 참고가'],
            ] as const).map(([val, label]) => (
              <button
                key={val}
                type="button"
                aria-pressed={priceBasis === val}
                onClick={() => setPriceBasis(val)}
                className={`vr-sort-seg ${priceBasis === val ? 'vr-sort-seg--active' : ''}`}
              >
                {label}
              </button>
            ))}
          </div>

          {priceBasis !== 'official' && (
            <button
              type="button"
              aria-pressed={includeFee}
              onClick={() => setIncludeFee((v) => !v)}
              className={`vr-pill vr-pill--sm min-h-9 ${includeFee ? 'vr-pill--selected' : 'vr-pill--outline'}`}
            >
              수수료 5.5%
            </button>
          )}

          <div className="flex flex-wrap items-center rounded-btn bg-stone-low p-0.5 gap-0.5 max-w-full" role="group" aria-label="정렬 지표">
            <button
              type="button"
              aria-pressed={metric === 'tasks'}
              onClick={() => setMetric('tasks')}
              className={`vr-sort-seg ${metric === 'tasks' ? 'vr-sort-seg--active' : ''}`}
            >
              월 작업 수
            </button>
            <button
              type="button"
              aria-pressed={metric === 'value'}
              onClick={() => setMetric('value')}
              className={`vr-sort-seg ${metric === 'value' ? 'vr-sort-seg--active' : ''}`}
            >
              API 가치/$1
            </button>
          </div>

          <div className="flex flex-wrap items-center rounded-btn bg-stone-low p-0.5 gap-0.5 max-w-full" role="group" aria-label="모델 선택 모드">
            <button
              type="button"
              aria-pressed={mode === 'balanced'}
              onClick={() => setMode('balanced')}
              className={`vr-sort-seg ${mode === 'balanced' ? 'vr-sort-seg--active' : ''}`}
            >
              Balanced
            </button>
            <button
              type="button"
              aria-pressed={mode === 'sota'}
              onClick={() => setMode('sota')}
              className={`vr-sort-seg ${mode === 'sota' ? 'vr-sort-seg--active' : ''}`}
            >
              SOTA
            </button>
          </div>

          <div className="flex flex-wrap items-center rounded-btn bg-stone-low p-0.5 gap-0.5 max-w-full" role="group" aria-label="결제 주기">
            <button
              type="button"
              aria-pressed={billing === 'monthly'}
              onClick={() => setBilling('monthly')}
              className={`vr-sort-seg ${billing === 'monthly' ? 'vr-sort-seg--active' : ''}`}
            >
              Monthly
            </button>
            <button
              type="button"
              aria-pressed={billing === 'annual'}
              onClick={() => setBilling('annual')}
              className={`vr-sort-seg ${billing === 'annual' ? 'vr-sort-seg--active' : ''}`}
            >
              Annual
            </button>
          </div>

          <button
            type="button"
            aria-pressed={netCost}
            onClick={() => setNetCost((v) => !v)}
            className={`vr-pill vr-pill--sm ${netCost ? 'vr-pill--active' : 'vr-pill--outline'}`}
            title="포함 API 크레딧·스토리지 가치를 차감한 실질 체감 구독료로 재계산"
          >
            실질 구독료
          </button>

          <button
            type="button"
            aria-pressed={usage === 'bursty'}
            onClick={() => setUsage((u) => (u === 'steady' ? 'bursty' : 'steady'))}
            className={`vr-pill vr-pill--sm ${usage === 'bursty' ? 'vr-pill--caution' : 'vr-pill--outline'}`}
          >
            패턴: {usage === 'bursty' ? '폭주형(Bursty)' : '균일형(Steady)'}
          </button>
        </div>

        {/* Cutline Slider & Workload Customizer */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pt-2.5 border-t border-hairline">
          <div className="flex flex-wrap items-center gap-3 min-w-0">
            <label htmlFor="cutline-slider" className="tnum text-xs font-bold uppercase tracking-wider text-carbon whitespace-nowrap">
              MIN SCORE CUTLINE ≥ {Math.round(cutline * 100)}%
            </label>
            <input
              id="cutline-slider"
              type="range"
              min={0.5}
              max={1}
              step={0.05}
              value={cutline}
              onChange={(e) => setCutline(Number(e.target.value))}
              className="ramp-slider w-36 sm:w-44"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(['coding-agent', 'general-chat', 'deep-reasoning'] as const).map((slug) => (
              <button
                key={slug}
                type="button"
                aria-pressed={presetSlug === slug}
                onClick={() => applyPreset(slug)}
                className={`vr-pill vr-pill--sm ${
                  presetSlug === slug ? 'vr-pill--active' : 'vr-pill--outline'
                }`}
              >
                {WORKLOAD_PRESETS[slug].label}
              </button>
            ))}
          </div>
        </div>

        <details className="pt-1">
          <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden inline-flex items-center gap-1.5 text-xs font-semibold text-ink-variant hover:text-carbon">
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            Customize tokens &amp; cache (입력 {totalInput.toLocaleString()} · 캐시 {cachePct}% · 출력 {outputTokens.toLocaleString()} · 추론 {reasonMult}x)
          </summary>
          <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <label className="space-y-1">
              <span className="font-semibold text-carbon">총 입력 토큰</span>
              <input
                type="number"
                min={100}
                step={500}
                value={totalInput}
                onChange={(e) => setTotalInput(Math.max(100, Number(e.target.value) || 0))}
                className="vr-input w-full rounded-btn px-2 py-1 tnum"
              />
            </label>
            <label className="space-y-1">
              <span className="font-semibold text-carbon">캐시 적중률 (%)</span>
              <input
                type="number"
                min={0}
                max={100}
                value={cachePct}
                onChange={(e) => setCachePct(Math.min(100, Math.max(0, Number(e.target.value) || 0)))}
                className="vr-input w-full rounded-btn px-2 py-1 tnum"
              />
            </label>
            <label className="space-y-1">
              <span className="font-semibold text-carbon">출력 토큰</span>
              <input
                type="number"
                min={50}
                step={100}
                value={outputTokens}
                onChange={(e) => setOutputTokens(Math.max(50, Number(e.target.value) || 0))}
                className="vr-input w-full rounded-btn px-2 py-1 tnum"
              />
            </label>
            <label className="space-y-1">
              <span className="font-semibold text-carbon">추론 토큰 배수</span>
              <input
                type="number"
                min={1}
                max={80}
                step={0.5}
                value={reasonMult}
                onChange={(e) => setReasonMult(Math.max(1, Number(e.target.value) || 1))}
                className="vr-input w-full rounded-btn px-2 py-1 tnum"
              />
            </label>
          </div>
        </details>
      </section>

      <LiveStatus
        message={`구독 플랜 ${filteredMetrics.length}개 표시 중 (${priceBasis} 기준).`}
        visuallyHidden
        announceOnMount={false}
      />

      {/* Main 7-Column Comparison Table */}
      {filteredMetrics.length === 0 ? (
        <EmptyState
          icon={<Search className="h-6 w-6" />}
          title="조건과 일치하는 구독 플랜이 없습니다."
          description="가격 구간 탭을 Best Tier(전체)로 전환하거나 검색어를 지워 보세요."
          action={{
            label: '필터 초기화',
            onClick: () => {
              setBucket('best');
              setCategory('all');
              setSearchQuery('');
            },
          }}
        />
      ) : (
        <div className="surface-frame overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-hairline bg-stone-low/80 text-ink-variant uppercase tracking-wider">
                <th className="py-2.5 px-3 font-semibold">Plan / Provider</th>
                <th className="py-2.5 px-3 font-semibold">Pareto Model</th>
                <th className="py-2.5 px-2.5 font-semibold text-right">Score</th>
                <th className="py-2.5 px-3 font-semibold min-w-28">Relative Volume</th>
                <th className="py-2.5 px-2.5 font-semibold text-right">Est. Monthly Tasks</th>
                <th className="py-2.5 px-2.5 font-semibold text-right">List vs. Street</th>
                <th className="py-2.5 px-3 font-semibold text-right">Cutline Street Equiv.</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline">
              {filteredMetrics.map((m) => {
                const fullPlan = planById.get(m.plan.id);
                const inCompare = compareIds.includes(m.plan.id);
                const krPrice = m.plan.regionalPrices?.KR;
                return (
                  <tr
                    key={m.plan.id}
                    className={`hover:bg-stone-low/50 transition-colors ${
                      m.isStreetCheaperThanPlan ? 'bg-highlight-row/60' : ''
                    }`}
                  >
                    <td className="py-3 px-3 align-top space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => fullPlan && setSelectedPlan(fullPlan)}
                          className="vr-card-title-btn inline-flex min-h-11 sm:min-h-0 items-center font-bold text-sm text-carbon hover:text-primary text-left"
                        >
                          {m.plan.name}
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleCompare(m.plan.id)}
                          aria-pressed={inCompare}
                          aria-label={`${m.plan.name} 비교 담기`}
                          className={`vr-pill vr-pill--sm min-h-11 sm:min-h-0 ${
                            inCompare ? 'vr-pill--active' : 'vr-pill--outline'
                          }`}
                        >
                          {inCompare ? '담김' : '+비교'}
                        </button>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 tnum text-ink-variant">
                        <span className="font-semibold text-carbon">
                          {formatMoney(m.effectivePlanPriceUsd, currency)}/월
                        </span>
                        {m.usedAnnualRate && (
                          <span className="vr-badge vr-badge--accent">연결제</span>
                        )}
                        {netCost && (m.perksCreditUsd > 0 || m.storageValueUsd > 0) && (
                          <span className="text-2xs">
                            (정가 {formatMonthlyUsd(m.rawPlanPriceUsd)})
                          </span>
                        )}
                        <span className="vr-badge vr-badge--soft">
                          {METERING_LABELS[m.meteringType] ?? m.meteringType}
                        </span>
                        <span className={`vr-badge ${RISK_BADGE_CLASS[m.limitRisk]}`}>
                          Risk: {m.limitRisk}
                        </span>
                      </div>
                      {krPrice?.localAmount != null && (
                        <p className="text-2xs text-ink-variant">
                          KR 참고가 ₩{krPrice.localAmount.toLocaleString('ko-KR')}/월
                          {m.plan.regionalPrices?.US?.appStoreUsd &&
                          m.plan.regionalPrices.US.appStoreUsd !== m.plan.regionalPrices.US.webUsd
                            ? ` · 앱스토어 $${m.plan.regionalPrices.US.appStoreUsd}`
                            : ''}
                        </p>
                      )}
                    </td>

                    <td className="py-3 px-3 align-top space-y-1">
                      {m.selectedModel ? (
                        <>
                          <a
                            href={`/models/${m.selectedModel.id}`}
                            className="inline-flex min-h-6 items-center font-semibold text-carbon hover:text-primary underline-offset-2 hover:underline"
                          >
                            {m.selectedModel.name}
                          </a>
                          <div className="flex flex-wrap items-center gap-1 text-2xs text-ink-variant">
                            <span>{m.selectedModel.provider}</span>
                            {m.selectedModel.streetSelection.isQuantized && (
                              <span className="vr-badge vr-badge--caution">Quantized</span>
                            )}
                          </div>
                        </>
                      ) : (
                        <span className="text-ink-variant">포함 모델 없음</span>
                      )}
                    </td>

                    <td className="py-3 px-2.5 align-top text-right tnum space-y-1">
                      <span className="font-bold text-carbon">
                        {m.selectedModel?.score != null ? m.selectedModel.score.toFixed(1) : '—'}
                      </span>
                      {m.belowCutline && (
                        <div>
                          <span className="vr-badge vr-badge--caution">Below cutline</span>
                        </div>
                      )}
                    </td>

                    <td className="py-3 px-3 align-top">
                      <div className="space-y-1">
                        <div className="h-2.5 w-full rounded-full bg-stone-high overflow-hidden" aria-hidden="true">
                          <div
                            className="h-full bg-primary rounded-full"
                            style={{ width: `${Math.max(m.relativeVolumePct, m.monthlyTasks ? 2 : 0)}%` }}
                          />
                        </div>
                        <span className="tnum text-2xs text-ink-variant">
                          {m.relativeVolumePct > 0 ? `${m.relativeVolumePct.toFixed(0)}%` : '—'}
                        </span>
                      </div>
                    </td>

                    <td className="py-3 px-2.5 align-top text-right tnum space-y-1">
                      <div className="font-bold text-carbon">
                        {m.monthlyTasks !== null ? m.monthlyTasks.toLocaleString() : '미공개'}
                      </div>
                      <span
                        className={`vr-badge ${
                          m.valueMeasurementType === 'official'
                            ? 'vr-badge--accent'
                            : 'vr-badge--soft'
                        }`}
                      >
                        {m.valueMeasurementType === 'official' ? 'Official' : 'Community/Est.'}
                      </span>
                    </td>

                    <td className="py-3 px-2.5 align-top text-right tnum space-y-0.5">
                      <div className="font-bold text-carbon">
                        {m.officialValueMultiplier !== null ? `×${m.officialValueMultiplier.toFixed(1)}` : '—'}
                      </div>
                      <div className="text-2xs text-ink-variant">
                        실거래{' '}
                        <span className="font-semibold text-primary">
                          {m.streetValueMultiplier !== null ? `×${m.streetValueMultiplier.toFixed(1)}` : '—'}
                        </span>
                      </div>
                      {m.selectedModel && (
                        <div className="text-2xs text-ink-variant">
                          {m.selectedModel.streetSelection.providerLabel}
                        </div>
                      )}
                    </td>

                    <td className="py-3 px-3 align-top text-right tnum space-y-1">
                      <div className="font-bold text-carbon">
                        {m.cutlineStreetEquivalentUsd !== null
                          ? formatMoney(m.cutlineStreetEquivalentUsd, currency)
                          : '—'}
                      </div>
                      {m.isStreetCheaperThanPlan && (
                        <span className="inline-flex items-center gap-0.5 vr-badge vr-badge--caution">
                          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                          API가 저렴
                        </span>
                      )}
                      {m.cutlineLeaderName && (
                        <div className="text-2xs text-ink-variant truncate max-w-36 ml-auto">
                          {m.cutlineLeaderName}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Decision Tools Accordion */}
      <Suspense fallback={null}>
        <PlanDecisionTools metrics={allMetrics} currency={currency} />
      </Suspense>

      <AssumptionsDisclosure
        scope="구독 플랜 실효 가치 (점수: Artificial Analysis · 가격: OpenRouter 기준)"
        latestVerifiedAt={kpis.latestVerifiedAt}
        recordCount={filteredMetrics.length}
        scenario={`입력 ${totalInput.toLocaleString()} · 캐시 ${cachePct}% · 출력 ${outputTokens.toLocaleString()} · 추론 ${reasonMult}x · 컷라인 ${Math.round(cutline * 100)}%`}
        extra={[
          {
            label: '한도 표기 정책',
            value:
              '공식 크레딧/쿼터 창 공개 플랜은 Official, 비공개 롤링 한도 플랜은 커뮤니티 실측 배수(Community/Est.)로 병기합니다.',
          },
          {
            label: 'Cutline Street Equiv.',
            value:
              '현재 컷라인 통과 모델 중 최저 라우터 단가로 동일 작업량을 호출할 때의 월 API 비용입니다.',
          },
        ]}
      />

      <CompareDock
        type="plans"
        ids={compareIds}
        labels={selectedCompareLabels}
        maxItems={5}
        onClear={() => setCompareIds([])}
      />

      <PlanDetailDrawer
        plan={selectedPlan}
        onClose={() => setSelectedPlan(null)}
      />
    </div>
  );
}
