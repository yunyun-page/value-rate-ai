import { ErrorBoundary } from './ErrorBoundary';
import type { LeaderboardModel, ProjectedTaskPreset } from '../lib/island-props';
import { useTaskCostLeaderboard } from '../hooks/useTaskCostLeaderboard';
import { LeaderboardSection } from '../views/LeaderboardView';
import { ParetoScatterChart } from './ParetoScatterChart';
import { selectBestEndpoint, type PriceBasis } from '../../../../packages/pricing-core/src/index';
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
    <ErrorBoundary label="작업별 가성비 리더보드">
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
  const ctrl = useTaskCostLeaderboard(models, presets, activeModelCount);
  const [priceBasis, setPriceBasis] = useState<PriceBasis>('router-min');
  const [includeFee, setIncludeFee] = useState<boolean>(false);
  const [currency, setCurrency] = useState<CurrencyCode>('USD');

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

  const scatterData = useMemo(() => {
    const preset = ctrl.preset;
    return ctrl.rows.map((r) => {
      const sel =
        priceBasis === 'official'
          ? { costUsd: r.cost }
          : selectBestEndpoint(
              {
                id: r.model.id,
                provider: r.model.provider,
                officialPricing: {
                  inputPer1M: r.model.officialPricing.inputPer1M,
                  outputPer1M: r.model.officialPricing.outputPer1M,
                  cachedInputPer1M: r.model.officialPricing.cachedInputPer1M,
                  cacheWriteInputPer1M: null,
                  longContextThreshold: null,
                  longContextInputPer1M: null,
                  longContextCachedInputPer1M: null,
                  longContextCacheWriteInputPer1M: null,
                  longContextOutputPer1M: null,
                  batchDiscountPercent: null,
                  unitNote: null,
                },
                hosts: r.model.hosts,
              },
              {
                inputTokens: preset.inputTokens,
                cachedInputTokens: preset.cachedInputTokens,
                outputTokens: preset.outputTokens,
              },
              { priceBasis, includePlatformFee: includeFee }
            );
      return {
        id: r.model.id,
        name: r.model.name,
        provider: r.model.provider,
        cost: sel.costUsd ?? r.cost,
        score: r.intelligence,
        tps: r.model.empiricalProfile?.outputSpeedTps ?? null,
        tier: r.model.performanceTier,
      };
    });
  }, [ctrl.rows, ctrl.preset, priceBasis, includeFee]);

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
            점수: Artificial Analysis · 가격: OpenRouter · {currency}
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
      />
    </div>
  );
}
