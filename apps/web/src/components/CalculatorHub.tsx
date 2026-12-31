import { Suspense, lazy, useEffect, useState } from 'react';
import { readCalculatorCatalog } from '../lib/calculator-catalog';
import { ErrorBoundary } from './ErrorBoundary';
import { getActiveCurrency, type CurrencyCode } from '../lib/currency';
import { WorkloadOptimizer } from './WorkloadOptimizer';
import { SubscriptionBreakeven } from './SubscriptionBreakeven';

const TripleBreakevenChart = lazy(() => import('./TripleBreakevenChart'));
const BudgetDecisionPack = lazy(() => import('./BudgetDecisionPack'));

type CalcMode = 'all' | 'breakeven' | 'optimize' | 'routing';

const TABS: { id: Exclude<CalcMode, 'all'>; label: string; desc: string }[] = [
  { id: 'optimize', label: '워크로드 · 거버넌스 최적화', desc: '멀티턴·캐시·롱컨텍스트 절벽' },
  { id: 'breakeven', label: '구독 vs API 3중 손익분기', desc: '공식/실거래/동급 대체 곡선' },
  { id: 'routing', label: '2-티어 라우팅 · 팀 예산 팩', desc: '좌석 시뮬레이터·품의 복사' },
];

function SkeletonLine({ className = '' }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`animate-pulse motion-reduce:animate-none rounded-btn bg-stone-hover/70 ${className}`}
    />
  );
}

function SimulatorSkeleton({ compact = false }: { compact?: boolean }) {
  return (
    <div
      aria-hidden="true"
      className={`surface-frame p-5 sm:p-6 space-y-4 ${compact ? 'min-h-[220px]' : 'min-h-[320px]'}`}
    >
      <div className="flex flex-wrap gap-2">
        <SkeletonLine className="h-7 w-24" />
        <SkeletonLine className="h-7 w-28" />
        <SkeletonLine className="h-7 w-20" />
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="space-y-2">
            <SkeletonLine className="h-3 w-20" />
            <SkeletonLine className="h-10 w-full" />
          </div>
        ))}
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 pt-2">
        {Array.from({ length: 3 }).map((_, i) => (
          <SkeletonLine key={i} className="h-24 w-full" />
        ))}
      </div>
    </div>
  );
}

export function CalculatorHub() {
  return (
    <ErrorBoundary label="통합 시뮬레이터">
      <CalculatorHubInner />
    </ErrorBoundary>
  );
}

function CalculatorHubInner() {
  const [mode, setMode] = useState<CalcMode>('all');
  const [currency, setCurrency] = useState<CurrencyCode>('USD');
  const [hydrated, setHydrated] = useState(false);
  const [catalog] = useState(() => readCalculatorCatalog());

  useEffect(() => {
    setHydrated(true);
    setCurrency(getActiveCurrency());
    const params = new URLSearchParams(window.location.search);
    const m = params.get('mode');
    if (m === 'breakeven' || m === 'optimize' || m === 'routing' || m === 'all') {
      setMode(m);
    }
    const onCurrency = (e: Event) => {
      const detail = (e as CustomEvent<CurrencyCode>).detail;
      if (detail === 'USD' || detail === 'KRW') setCurrency(detail);
    };
    window.addEventListener('valuerate:currency-change', onCurrency);
    return () => window.removeEventListener('valuerate:currency-change', onCurrency);
  }, []);

  const switchMode = (next: CalcMode) => {
    const resolved = mode === next ? 'all' : next;
    setMode(resolved);
    try {
      const url = new URL(window.location.href);
      if (resolved === 'all') {
        url.searchParams.delete('mode');
      } else {
        url.searchParams.set('mode', resolved);
      }
      window.history.replaceState({}, '', url.toString());
    } catch {
      /* no-op */
    }
  };

  return (
    <div className="space-y-6 pb-16">
      <nav aria-label="계산기 서브탭" className="surface-frame bg-stone-low/70 p-2 grid grid-cols-1 sm:grid-cols-3 gap-2">
        {TABS.map((t) => {
          const active = mode === t.id;
          return (
            <button
              key={t.id}
              type="button"
              aria-pressed={active}
              onClick={() => switchMode(t.id)}
              className={`rounded-btn px-3.5 py-2.5 text-left transition-colors ${
                active
                  ? 'bg-primary text-paper'
                  : 'bg-paper border border-control-border text-carbon hover:bg-stone-low'
              }`}
            >
              <span className="block text-sm font-bold">{t.label}</span>
              <span className={`block text-2xs mt-0.5 ${active ? 'text-paper/85' : 'text-ink-variant'}`}>
                {t.desc}
              </span>
            </button>
          );
        })}
      </nav>

      <Suspense
        fallback={
          <div role="status" aria-live="polite">
            <span className="sr-only">시뮬레이터 모듈을 불러오는 중입니다...</span>
            <SimulatorSkeleton />
          </div>
        }
      >
        {(mode === 'all' || mode === 'optimize') && (
          <div id="optimizer" className="space-y-6 scroll-mt-20">
            <WorkloadOptimizer />
          </div>
        )}

        {(mode === 'all' || mode === 'breakeven') && (
          <div id="breakeven" className="space-y-6 scroll-mt-20">
            {hydrated && catalog ? (
              <TripleBreakevenChart
                plans={catalog.plans}
                models={catalog.models}
                presets={catalog.presets}
                currency={currency}
              />
            ) : (
              <SimulatorSkeleton />
            )}
            <SubscriptionBreakeven />
          </div>
        )}

        {(mode === 'all' || mode === 'routing') && (
          <div id="routing" className="space-y-6 scroll-mt-20">
            {hydrated && catalog ? (
              <BudgetDecisionPack plans={catalog.plans} />
            ) : (
              <SimulatorSkeleton compact />
            )}
            {mode === 'routing' && <WorkloadOptimizer />}
          </div>
        )}
      </Suspense>
    </div>
  );
}
export default CalculatorHub;
