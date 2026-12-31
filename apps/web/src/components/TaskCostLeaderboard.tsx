import { ErrorBoundary } from './ErrorBoundary';
import type { LeaderboardModel, ProjectedTaskPreset } from '../lib/island-props';
import { readLeaderboardModels } from '../lib/leaderboard-models';
import { useTaskCostLeaderboard } from '../hooks/useTaskCostLeaderboard';
import {
  EFFORT_LABELS,
  type CostBasisMode,
  type EffortViewMode,
  type ValueFormulaMode,
} from '../engine/leaderboard';
import { LeaderboardSection } from '../views/LeaderboardView';
import { ParetoScatterChart } from './ParetoScatterChart';
import type { PriceBasis } from '../../../../packages/pricing-core/src/index';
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
  const [priceBasis, setPriceBasis] = useState<PriceBasis>('router-min');
  const [costMode, setCostMode] = useState<CostBasisMode>('aa-task');
  const [effortMode, setEffortMode] = useState<EffortViewMode>('best-effort');
  const [valueFormula, setValueFormula] = useState<ValueFormulaMode>('score3-cost-time');
  const [includeFee, setIncludeFee] = useState<boolean>(false);
  const [currency, setCurrency] = useState<CurrencyCode>('USD');

  const ctrl = useTaskCostLeaderboard(resolvedModels, presets, activeModelCount, {
    priceBasis,
    includeFee,
    costMode,
    effortMode,
    valueFormula,
  });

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
  }, []);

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
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-hairline bg-paper px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center rounded-btn bg-stone-low p-0.5 gap-0.5 max-w-full" role="group" aria-label="비용 기준 선택">
            {([
              ['aa-task', 'AA 작업당 비용 (최신 API)'],
              ['supply-100m', '1억 공급 단가 (98% 캐시)'],
            ] as const).map(([val, label]) => (
              <button
                key={val}
                type="button"
                aria-pressed={costMode === val}
                onClick={() => setCostMode(val)}
                className={`vr-sort-seg ${costMode === val ? 'vr-sort-seg--active' : ''}`}
              >
                {label}
              </button>
            ))}
          </div>
          {costMode === 'aa-task' && (
            <div className="flex flex-wrap items-center rounded-btn bg-stone-low p-0.5 gap-0.5 max-w-full" role="group" aria-label="추론 수준 표시 모드">
              {([
                ['best-effort', '모델당 최적 추론'],
                ['all-efforts', '전체 추론 변형'],
              ] as const).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  aria-pressed={effortMode === val}
                  onClick={() => setEffortMode(val)}
                  className={`vr-sort-seg ${effortMode === val ? 'vr-sort-seg--active' : ''}`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center rounded-btn bg-stone-low p-0.5 gap-0.5 max-w-full" role="group" aria-label="가성비 산식 선택">
            {([
              ['score3-cost-time', 'Score³/(√Cost·Time⁰·²⁵)'],
              ['score2-cost', 'Score²/√Cost'],
            ] as const).map(([val, label]) => (
              <button
                key={val}
                type="button"
                aria-pressed={valueFormula === val}
                onClick={() => setValueFormula(val)}
                className={`vr-sort-seg ${valueFormula === val ? 'vr-sort-seg--active' : ''}`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center rounded-btn bg-paper p-0.5 gap-0.5 max-w-full" role="group" aria-label="가격 기준 선택">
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
        </div>
        <div className="flex items-center gap-2 text-xs">
          {priceBasis !== 'official' && (
            <button
              type="button"
              aria-pressed={includeFee}
              onClick={() => setIncludeFee((v) => !v)}
              className={`vr-pill vr-pill--sm min-h-9 ${includeFee ? 'vr-pill--selected' : 'vr-pill--outline'}`}
            >
              수수료 5.5% 포함
            </button>
          )}
          <span className="tnum text-ink-variant hidden sm:inline">
            {costMode === 'aa-task'
              ? `AA 실측 작업 × 최신 OpenRouter · ${currency}`
              : `1억 입력 · 캐시 98% · 1:100 · ${currency}`}
          </span>
        </div>
      </div>

      <ParetoScatterChart
        data={scatterData}
        currency={currency}
        presetLabel={ctrl.preset.label}
        costMode={costMode}
      />

      <LeaderboardSection
        ctrl={ctrl}
        models={resolvedModels}
        presets={presets}
        activePlanCount={activePlanCount}
        currency={currency}
      />
    </div>
  );
}
