import { Suspense, lazy, useEffect, useState } from 'react';
import { readCalculatorCatalog } from '../lib/calculator-catalog';
import { ErrorBoundary } from './ErrorBoundary';
import { getActiveCurrency, type CurrencyCode } from '../lib/currency';

const WorkloadOptimizer = lazy(() =>
  import('./WorkloadOptimizer').then((m) => ({ default: m.WorkloadOptimizer }))
);
const SubscriptionBreakeven = lazy(() =>
  import('./SubscriptionBreakeven').then((m) => ({ default: m.SubscriptionBreakeven }))
);
const TripleBreakevenChart = lazy(() => import('./TripleBreakevenChart'));
const BudgetDecisionPack = lazy(() => import('./BudgetDecisionPack'));

type CalcMode = 'breakeven' | 'optimize' | 'routing';

const TABS: { id: CalcMode; label: string; desc: string }[] = [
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
  const [mode, setMode] = useState<CalcMode>('optimize');
  const [currency, setCurrency] = useState<CurrencyCode>('USD');
  const [catalog] = useState(() => readCalculatorCatalog());

  useEffect(() => {
    setCurrency(getActiveCurrency());
    const params = new URLSearchParams(window.location.search);
    const m = params.get('mode');
    if (m === 'breakeven' || m === 'optimize' || m === 'routing') {
      setMode(m);
    } else if (window.location.hash === '#breakeven') {
      setMode('breakeven');
    } else if (window.location.hash === '#optimizer') {
      setMode('optimize');
    }
    const onCurrency = (e: Event) => {
      const detail = (e as CustomEvent<CurrencyCode>).detail;
      if (detail === 'USD' || detail === 'KRW') setCurrency(detail);
    };
    window.addEventListener('valuerate:currency-change', onCurrency);
    return () => window.removeEventListener('valuerate:currency-change', onCurrency);
  }, []);

  const switchMode = (next: CalcMode) => {
    setMode(next);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('mode', next);
      window.history.replaceState({}, '', url.toString());
    } catch {
      /* no-op */
    }
  };

  return (
    <div className="space-y-6">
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
        {mode === 'breakeven' && (
          <div id="breakeven" className="space-y-6 scroll-mt-20">
            {catalog && (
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

        {mode === 'optimize' && (
          <div id="optimizer" className="space-y-6 scroll-mt-20">
            <WorkloadOptimizer />
          </div>
        )}

        {mode === 'routing' && (
          <div className="space-y-6">
            {catalog && <BudgetDecisionPack plans={catalog.plans} />}
            <WorkloadOptimizer />
          </div>
        )}
      </Suspense>
    </div>
  );
}
export default CalculatorHub;
