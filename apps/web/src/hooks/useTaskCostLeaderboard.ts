import { useEffect, useMemo, useState } from 'react';
import { markParetoOptimal, type PricingWindow } from '../../../../shared/pricing';
import type { PriceBasis } from '../../../../packages/pricing-core/src/index';
import type { LeaderboardModel, ProjectedTaskPreset } from '../lib/island-props';
import {
  buildLeaderboardRows,
  DEFAULT_VISIBLE_ROWS,
  isCompleteLeaderboardRow,
  rankLeaderboardRows,
  sortLeaderboardRows,
  type CostBasisMode,
  type EffortViewMode,
  type LeaderboardRow,
  type RankedLeaderboardRow,
  type SortMode,
  type TierFilter,
  type ValueFormulaMode,
} from '../engine/leaderboard';

export interface UseTaskCostLeaderboardOptions {
  priceBasis?: PriceBasis;
  includeFee?: boolean;
  costMode?: CostBasisMode;
  effortMode?: EffortViewMode;
  valueFormula?: ValueFormulaMode;
}

export interface LeaderboardState {
  presetId: string;
  tierFilter: TierFilter;
  sortMode: SortMode;
  onlyComplete: boolean;
  pricingWindow: PricingWindow;
  expanded: boolean;
}

export interface UseTaskCostLeaderboardReturn {
  presetId: string;
  setPresetId: (id: string) => void;
  tierFilter: TierFilter;
  setTierFilter: (t: TierFilter) => void;
  sortMode: SortMode;
  setSortMode: (m: SortMode) => void;
  onlyComplete: boolean;
  setOnlyComplete: (v: boolean | ((prev: boolean) => boolean)) => void;
  pricingWindow: PricingWindow;
  setPricingWindow: (w: PricingWindow | ((prev: PricingWindow) => PricingWindow)) => void;
  expanded: boolean;
  setExpanded: (v: boolean | ((prev: boolean) => boolean)) => void;
  preset: ProjectedTaskPreset;
  totalActiveModels: number;
  rows: LeaderboardRow[];
  pricedCount: number;
  hasIntelligence: boolean;
  hasValue: boolean;
  hasBenchmark: boolean;
  availableSortModes: SortMode[];
  activeSort: SortMode;
  priceBasis: PriceBasis;
  setPriceBasis: (v: PriceBasis) => void;
  includeFee: boolean;
  setIncludeFee: (v: boolean | ((prev: boolean) => boolean)) => void;
  costMode: CostBasisMode;
  setCostMode: (v: CostBasisMode) => void;
  effortMode: EffortViewMode;
  setEffortMode: (v: EffortViewMode) => void;
  valueFormula: ValueFormulaMode;
  setValueFormula: (v: ValueFormulaMode) => void;
  paretoMap: Map<string, boolean>;
  completeCount: number;
  effectiveOnlyComplete: boolean;
  visibleRows: LeaderboardRow[];
  rankedRows: RankedLeaderboardRow[];
  topPick: LeaderboardRow | null;
  topPickIsPareto: boolean;
  hasMoreRows: boolean;
  isExpanded: boolean;
  displayedRows: RankedLeaderboardRow[];
}

export function useTaskCostLeaderboard(
  models: LeaderboardModel[],
  presets: ProjectedTaskPreset[],
  activeModelCount: number | undefined,
  options: UseTaskCostLeaderboardOptions = {}
) {
  const [priceBasis, setPriceBasis] = useState<PriceBasis>(options.priceBasis ?? 'router-min');
  const [includeFee, setIncludeFee] = useState<boolean>(options.includeFee ?? false);
  const [costMode, setCostMode] = useState<CostBasisMode>(options.costMode ?? 'aa-task');
  const [effortMode, setEffortMode] = useState<EffortViewMode>(options.effortMode ?? 'best-effort');
  const [valueFormula, setValueFormula] = useState<ValueFormulaMode>(options.valueFormula ?? 'score3-cost-time');
  const [presetId, setPresetId] = useState<string>(presets[0]?.id ?? 'coding');
  const [tierFilter, setTierFilter] = useState<TierFilter>('all');
  const [sortMode, setSortMode] = useState<SortMode>('value');
  const [onlyComplete, setOnlyComplete] = useState<boolean>(false);
  const [pricingWindow, setPricingWindow] = useState<PricingWindow>('standard');
  const [expanded, setExpanded] = useState<boolean>(false);

  useEffect(() => {
    setExpanded(false);
  }, [presetId, tierFilter, onlyComplete, effortMode, costMode]);

  const preset = presets.find((p) => p.id === presetId) ?? presets[0];
  const totalActiveModels = activeModelCount ?? models.length;

  const rows = useMemo(
    () =>
      buildLeaderboardRows(
        models,
        preset,
        tierFilter,
        pricingWindow,
        priceBasis,
        includeFee,
        costMode,
        effortMode,
        sortMode,
        valueFormula
      ),
    [models, preset, tierFilter, pricingWindow, priceBasis, includeFee, costMode, effortMode, sortMode, valueFormula]
  );

  const hasIntelligence = rows.some((r) => r.intelligence !== null);
  const hasValue = rows.some((r) => r.value !== null);
  const hasBenchmark = hasIntelligence && hasValue;

  const availableSortModes: SortMode[] = ['value', 'intelligence', 'cost'];
  const activeSort: SortMode = sortMode;

  const paretoMap = useMemo(
    () =>
      markParetoOptimal(
        rows.map((r) => ({ id: r.rowKey, cost: r.cost, intelligence: r.intelligence })),
        preset,
        (r) => r.cost,
        (r) => r.intelligence
      ),
    [rows, preset]
  );

  const completeCount = rows.filter(isCompleteLeaderboardRow).length;
  const pricedCount = rows.filter((r) => r.cost !== null).length;
  const effectiveOnlyComplete = onlyComplete && completeCount > 0;

  const visibleRows = useMemo(() => {
    const filtered = effectiveOnlyComplete ? rows.filter(isCompleteLeaderboardRow) : rows;
    return sortLeaderboardRows(filtered, activeSort, effortMode === 'all-efforts' ? 100 : 30);
  }, [rows, activeSort, effectiveOnlyComplete, effortMode]);

  const rankedRows = useMemo(
    () => rankLeaderboardRows(visibleRows, activeSort, hasBenchmark),
    [visibleRows, activeSort, hasBenchmark]
  );

  const topPick = rankedRows[0]?.row ?? null;
  const topPickIsPareto =
    topPick ? (hasBenchmark && (paretoMap.get(topPick.rowKey) ?? false)) : false;
  const hasMoreRows = rankedRows.length > DEFAULT_VISIBLE_ROWS;
  const isExpanded = expanded && hasMoreRows;
  const displayedRows: RankedLeaderboardRow[] = isExpanded
    ? rankedRows
    : rankedRows.slice(0, DEFAULT_VISIBLE_ROWS);

  return {
    presetId,
    setPresetId,
    tierFilter,
    setTierFilter,
    sortMode,
    setSortMode,
    onlyComplete,
    setOnlyComplete,
    pricingWindow,
    setPricingWindow,
    expanded,
    setExpanded,
    preset,
    totalActiveModels,
    rows,
    pricedCount,
    hasIntelligence,
    hasValue,
    hasBenchmark,
    availableSortModes,
    activeSort,
    priceBasis,
    setPriceBasis,
    includeFee,
    setIncludeFee,
    costMode,
    setCostMode,
    effortMode,
    setEffortMode,
    valueFormula,
    setValueFormula,
    paretoMap,
    completeCount,
    effectiveOnlyComplete,
    visibleRows,
    rankedRows,
    topPick,
    topPickIsPareto,
    hasMoreRows,
    isExpanded,
    displayedRows,
  };
}
