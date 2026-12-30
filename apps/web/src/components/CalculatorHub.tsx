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
          <div className="surface-frame p-6 text-xs text-ink-variant">
            시뮬레이터 모듈을 불러오는 중입니다...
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
            {hydrated && catalog && (
              <TripleBreakevenChart
                plans={catalog.plans}
                models={catalog.models}
                presets={catalog.presets}
                currency={currency}
              />
            )}
            <SubscriptionBreakeven />
          </div>
        )}

        {(mode === 'all' || mode === 'routing') && (
          <div id="routing" className="space-y-6 scroll-mt-20">
            {hydrated && catalog && <BudgetDecisionPack plans={catalog.plans} />}
            {mode === 'routing' && <WorkloadOptimizer />}
          </div>
        )}
      </Suspense>
    </div>
  );
}
export default CalculatorHub;
