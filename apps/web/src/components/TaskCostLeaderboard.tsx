import { ErrorBoundary } from './ErrorBoundary';
import type { LeaderboardModel, ProjectedTaskPreset } from '../lib/island-props';
import { useTaskCostLeaderboard } from '../hooks/useTaskCostLeaderboard';
import { LeaderboardSection } from '../views/LeaderboardView';
import { ParetoScatterChart } from './ParetoScatterChart';
import type { PriceBasis } from '../../../../packages/pricing-core/src/index';
import { useEffect, useMemo, useState } from 'react';
import { getActiveCurrency, type CurrencyCode } from '../lib/currency';

interface TaskCostLeaderboardProps {
  models: LeaderboardModel[];
  presets: ProjectedTaskPreset[];
  activeModelCount?: number;
  activePlanCount: number;
}

export function TaskCostLeaderboard(props: TaskCostLeaderboardProps) {
  return (
    <ErrorBoundary label="지능당 공급 단가 리더보드">
      <TaskCostLeaderboardInner {...props} />
    </ErrorBoundary>
  );
}

function TaskCostLeaderboardInner({
  models,
  presets,
  activeModelCount,
  activePlanCount,
}: TaskCostLeaderboardProps) {
  const [priceBasis, setPriceBasis] = useState<PriceBasis>('router-min');
  const [includeFee, setIncludeFee] = useState<boolean>(false);
  const [currency, setCurrency] = useState<CurrencyCode>('USD');

  const ctrl = useTaskCostLeaderboard(models, presets, activeModelCount, {
    priceBasis,
    includeFee,
  });

  useEffect(() => {
    setCurrency(getActiveCurrency());
    const params = new URLSearchParams(window.location.search);
    const pb = params.get('priceBasis');
    if (pb === 'official' || pb === 'router-min' || pb === 'router-verified') {
      setPriceBasis(pb);
    }
    if (params.get('fee') === '1') setIncludeFee(true);
    if (params.get('fee') === '0') setIncludeFee(false);
    const onCurrency = (e: Event) => {
      const detail = (e as CustomEvent<CurrencyCode>).detail;
      if (detail === 'USD' || detail === 'KRW') setCurrency(detail);
    };
    window.addEventListener('valuerate:currency-change', onCurrency);
    return () => window.removeEventListener('valuerate:currency-change', onCurrency);
  }, []);

  const scatterData = useMemo(
    () =>
      ctrl.rows.map((r) => ({
        id: r.model.id,
        name: r.model.name,
        provider: r.model.provider,
        cost: r.cost,
        costPerIntelligence: r.costPerIntelligence,
        score: r.intelligence,
        tps: r.model.empiricalProfile?.outputSpeedTps ?? null,
        tier: r.model.performanceTier,
      })),
    [ctrl.rows]
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-hairline bg-stone-low/60 px-3 py-2">
        <div className="inline-flex items-center rounded-btn bg-paper p-0.5 gap-0.5" role="group" aria-label="가격 기준 선택">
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
        <div className="flex items-center gap-2 text-xs">
          {priceBasis !== 'official' && (
            <label className="inline-flex min-h-9 items-center gap-1.5 rounded-btn border border-control-border bg-paper px-2.5 text-carbon cursor-pointer">
              <input
                type="checkbox"
                checked={includeFee}
                onChange={(e) => setIncludeFee(e.target.checked)}
                className="accent-primary"
              />
              <span>수수료 5.5% 포함</span>
            </label>
          )}
          <span className="tnum text-ink-variant hidden sm:inline">
            1억 입력 · 캐시 98% · 1:100 · AA 지능 × OpenRouter · {currency}
          </span>
        </div>
      </div>

      <ParetoScatterChart
        data={scatterData}
        currency={currency}
        presetLabel={ctrl.preset.label}
      />

      <LeaderboardSection
        ctrl={ctrl}
        models={models}
        presets={presets}
        activePlanCount={activePlanCount}
        currency={currency}
      />
    </div>
  );
}
