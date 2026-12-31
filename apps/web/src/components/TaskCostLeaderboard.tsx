import { ErrorBoundary } from './ErrorBoundary';
import type { LeaderboardModel, ProjectedTaskPreset } from '../lib/island-props';
import { readLeaderboardModels } from '../lib/leaderboard-models';
import { useTaskCostLeaderboard } from '../hooks/useTaskCostLeaderboard';
import { EFFORT_LABELS } from '../engine/leaderboard';
import { LeaderboardSection } from '../views/LeaderboardView';
import { ParetoScatterChart } from './ParetoScatterChart';
import { useEffect, useMemo, useState } from 'react';
import { getActiveCurrency, type CurrencyCode } from '../lib/currency';

interface TaskCostLeaderboardProps {
  models?: LeaderboardModel[];
  presets: ProjectedTaskPreset[];
  activeModelCount?: number;
  activePlanCount: number;
}

export function TaskCostLeaderboard(props: TaskCostLeaderboardProps) {
  return (
    <ErrorBoundary label="가성비 지수 리더보드">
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
  const [resolvedModels] = useState<LeaderboardModel[]>(() => models ?? readLeaderboardModels());
  const [currency, setCurrency] = useState<CurrencyCode>('USD');

  const ctrl = useTaskCostLeaderboard(resolvedModels, presets, activeModelCount);
  const { setPriceBasis, setValueFormula, setIncludeFee } = ctrl;

  useEffect(() => {
    setCurrency(getActiveCurrency());
    const params = new URLSearchParams(window.location.search);
    const pb = params.get('priceBasis');
    if (pb === 'official' || pb === 'router-min' || pb === 'router-verified') {
      setPriceBasis(pb);
    }
    const formulaParam = params.get('formula');
    if (formulaParam === 'score2') setValueFormula('score2-cost');
    if (formulaParam === 'score3') setValueFormula('score3-cost-time');
    if (params.get('fee') === '1') setIncludeFee(true);
    if (params.get('fee') === '0') setIncludeFee(false);
    const onCurrency = (e: Event) => {
      const detail = (e as CustomEvent<CurrencyCode>).detail;
      if (detail === 'USD' || detail === 'KRW') setCurrency(detail);
    };
    window.addEventListener('valuerate:currency-change', onCurrency);
    return () => window.removeEventListener('valuerate:currency-change', onCurrency);
  }, [setPriceBasis, setValueFormula, setIncludeFee]);

  const scatterData = useMemo(
    () =>
      ctrl.rows.map((r) => ({
        id: r.rowKey,
        modelId: r.model.id,
        name: r.effort ? `${r.model.name} (${EFFORT_LABELS[r.effort]})` : r.model.name,
        provider: r.model.provider,
        cost: r.cost,
        costPerIntelligence: r.costPerIntelligence,
        valueIndex: r.valueIndex,
        timePerTaskMin: r.timePerTaskMin,
        score: r.intelligence,
        tps: r.model.empiricalProfile?.outputSpeedTps ?? null,
        tier: r.model.performanceTier,
      })),
    [ctrl.rows]
  );

  return (
    <LeaderboardSection
      ctrl={ctrl}
      models={resolvedModels}
      presets={presets}
      activePlanCount={activePlanCount}
      currency={currency}
      chartSlot={
        <ParetoScatterChart
          data={scatterData}
          currency={currency}
          presetLabel={ctrl.preset.label}
          costMode={ctrl.costMode}
        />
      }
    />
  );
}
