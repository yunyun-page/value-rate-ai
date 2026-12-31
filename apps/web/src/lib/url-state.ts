import type { Model, Plan, TaskPreset } from '../../../../shared/schema';
import {
  allowedModalitiesForPreset,
  calcValueIndex,
  intelligenceDetailForPreset,
  supplyCostUsdForModel,
  valueRateBreakdownForPreset,
} from '../../../../shared/pricing';

export type CompareType = 'plans' | 'models';

export const MAX_COMPARE_ITEMS = 5;
export const DEFAULT_DAILY_RUNS = 10;
export const MIN_DAILY_RUNS = 1;
export const MAX_DAILY_RUNS = 200;

export function parseCompareIds(raw: string | null, max = MAX_COMPARE_ITEMS): string[] {
  if (!raw) return [];
  return [...new Set(raw.split(',').map((s) => s.trim()).filter(Boolean))].slice(0, max);
}

/**
 * Select up to `count` representative active plans near the $20 tier,
 * preferring distinct vendors first so the default comparison is diverse.
 */
export function getDefaultComparePlanIds(plans: Plan[], count = 3): string[] {
  const activePaid = plans
    .filter((p) => p.status === 'active' && p.monthlyPriceUsd > 0)
    .sort((a, b) => {
      const da = Math.abs(a.monthlyPriceUsd - 20);
      const db = Math.abs(b.monthlyPriceUsd - 20);
      if (da !== db) return da - db;
      return a.monthlyPriceUsd - b.monthlyPriceUsd || a.name.localeCompare(b.name);
    });

  const picked: Plan[] = [];
  const usedVendors = new Set<string>();

  for (const plan of activePaid) {
    if (picked.length >= count) break;
    if (!usedVendors.has(plan.vendor)) {
      picked.push(plan);
      usedVendors.add(plan.vendor);
    }
  }

  for (const plan of activePaid) {
    if (picked.length >= count) break;
    if (!picked.some((p) => p.id === plan.id)) {
      picked.push(plan);
    }
  }

  if (picked.length < count) {
    const fallback = plans.filter(
      (p) => p.status !== 'retired' && !picked.some((x) => x.id === p.id)
    );
    for (const plan of fallback) {
      if (picked.length >= count) break;
      picked.push(plan);
    }
  }

  return picked.map((p) => p.id);
}

/**
 * Select top `count` active models scored for the given preset.
 */
export function getDefaultCompareModelIds(
  models: Model[],
  preset: TaskPreset | undefined,
  count = 3
): string[] {
  const activeModels = models.filter((m) => m.status === 'active');
  if (!preset) {
    return activeModels.slice(0, count).map((m) => m.id);
  }

  const allowed = allowedModalitiesForPreset(preset);
  const candidates = activeModels.filter((m) => allowed.includes(m.modality));
  const pool = candidates.length >= count ? candidates : activeModels;

  const ranked = [...pool]
    .map((model) => {
      const breakdown = valueRateBreakdownForPreset(model, preset);
      const supply =
        preset.modality === 'text' ? supplyCostUsdForModel(model).supplyCostUsd : null;
      const intel =
        preset.modality === 'text'
          ? (intelligenceDetailForPreset(model, preset.id)?.score ?? null)
          : null;
      return {
        model,
        breakdown,
        supply,
        valueIndex: calcValueIndex(intel, supply),
      };
    })
    .sort((a, b) => {
      if (preset.modality === 'text') {
        if (a.valueIndex !== null && b.valueIndex !== null && a.valueIndex !== b.valueIndex) {
          return b.valueIndex - a.valueIndex;
        }
        if ((a.valueIndex === null) !== (b.valueIndex === null)) return a.valueIndex === null ? 1 : -1;
        if (a.supply !== null && b.supply !== null && a.supply !== b.supply) return a.supply - b.supply;
        if ((a.supply === null) !== (b.supply === null)) return a.supply === null ? 1 : -1;
        return a.model.name.localeCompare(b.model.name);
      }

      const va = a.breakdown.valueScore;
      const vb = b.breakdown.valueScore;
      if (va !== null && vb !== null && va !== vb) return vb - va;
      if ((va === null) !== (vb === null)) return va === null ? 1 : -1;

      const ca = a.breakdown.costPerTask;
      const cb = b.breakdown.costPerTask;
      if (ca !== null && cb !== null && ca !== cb) return ca - cb;
      if ((ca === null) !== (cb === null)) return ca === null ? 1 : -1;

      const pa = a.breakdown.performanceScore;
      const pb = b.breakdown.performanceScore;
      if (pa !== null && pb !== null && pa !== pb) return pb - pa;
      if ((pa === null) !== (pb === null)) return pa === null ? 1 : -1;

      return a.model.name.localeCompare(b.model.name);
    });

  return ranked.slice(0, count).map((r) => r.model.id);
}

export function buildCompareSearchParams(options: {
  type: CompareType;
  ids: string[];
  presetId?: string;
}): URLSearchParams {
  const params = new URLSearchParams();
  params.set('type', options.type);
  const cleanIds = [...new Set(options.ids.filter(Boolean))].slice(0, MAX_COMPARE_ITEMS);
  if (cleanIds.length > 0) {
    params.set('ids', cleanIds.join(','));
  }
  if (options.type === 'models' && options.presetId) {
    params.set('preset', options.presetId);
  }
  return params;
}

export function buildCompareUrl(options: {
  type: CompareType;
  ids: string[];
  presetId?: string;
}): string {
  const params = buildCompareSearchParams(options);
  const qs = params.toString();
  return qs ? `/compare?${qs}` : '/compare';
}

export interface HydratedCompareState {
  type: CompareType;
  planIds: string[];
  modelIds: string[];
  presetId: string;
}

export interface CompareSearchIndexInput {
  planIndex: Pick<Plan, 'id' | 'status'>[];
  modelIndex: Pick<Model, 'id' | 'status'>[];
  defaultPlanIds: string[];
  defaultModelIdsByPreset: Record<string, string[]>;
  presetIds: string[];
}

export function parseCompareSearchFromIndex(
  search: string,
  input: CompareSearchIndexInput
): HydratedCompareState {
  const params = new URLSearchParams(search);
  const rawType = params.get('type');
  const rawPreset = params.get('preset')?.trim() ?? '';
  const defaultPresetId = input.presetIds[0] ?? 'coding';
  const presetId = input.presetIds.includes(rawPreset) ? rawPreset : defaultPresetId;

  const nonRetiredPlanIds = new Set(
    input.planIndex.filter((p) => p.status !== 'retired').map((p) => p.id)
  );
  const nonRetiredModelIds = new Set(
    input.modelIndex.filter((m) => m.status !== 'retired').map((m) => m.id)
  );

  const ids = parseCompareIds(params.get('ids'));
  const validPlanIdsFromIds = ids.filter((id) => nonRetiredPlanIds.has(id));
  const validModelIdsFromIds = ids.filter((id) => nonRetiredModelIds.has(id));
  const legacyModelIds = parseCompareIds(params.get('modelIds')).filter((id) =>
    nonRetiredModelIds.has(id)
  );

  const type: CompareType =
    rawType === 'models' ||
    (rawType !== 'plans' && validPlanIdsFromIds.length === 0 && legacyModelIds.length > 0)
      ? 'models'
      : 'plans';

  const defaultPlanIds = input.defaultPlanIds.filter((id) => nonRetiredPlanIds.has(id));
  const rawDefaultModelIds =
    input.defaultModelIdsByPreset[presetId] ??
    input.defaultModelIdsByPreset[defaultPresetId] ??
    [];
  const defaultModelIds = rawDefaultModelIds.filter((id) => nonRetiredModelIds.has(id));

  const planIds =
    type === 'plans'
      ? validPlanIdsFromIds.length > 0
        ? validPlanIdsFromIds
        : defaultPlanIds
      : defaultPlanIds;

  const modelIds =
    type === 'models'
      ? validModelIdsFromIds.length > 0
        ? validModelIdsFromIds
        : legacyModelIds.length > 0
          ? legacyModelIds
          : defaultModelIds
      : legacyModelIds.length > 0
        ? legacyModelIds
        : defaultModelIds;

  return {
    type,
    planIds,
    modelIds,
    presetId,
  };
}

export function parseCompareSearch(
  search: string,
  plans: Plan[],
  models: Model[],
  presets: TaskPreset[]
): HydratedCompareState {
  const params = new URLSearchParams(search);
  const rawType = params.get('type');
  const rawPreset = params.get('preset')?.trim() ?? '';
  const defaultPresetId = presets[0]?.id ?? 'coding';
  const presetId = presets.some((p) => p.id === rawPreset) ? rawPreset : defaultPresetId;
  const activePreset = presets.find((p) => p.id === presetId) ?? presets[0];

  const nonRetiredPlanIds = new Set(plans.filter((p) => p.status !== 'retired').map((p) => p.id));
  const nonRetiredModelIds = new Set(models.filter((m) => m.status !== 'retired').map((m) => m.id));

  const ids = parseCompareIds(params.get('ids'));
  const validPlanIdsFromIds = ids.filter((id) => nonRetiredPlanIds.has(id));
  const validModelIdsFromIds = ids.filter((id) => nonRetiredModelIds.has(id));
  const legacyModelIds = parseCompareIds(params.get('modelIds')).filter((id) =>
    nonRetiredModelIds.has(id)
  );

  const type: CompareType =
    rawType === 'models' || (rawType !== 'plans' && validPlanIdsFromIds.length === 0 && legacyModelIds.length > 0)
      ? 'models'
      : 'plans';

  const defaultPlanIds = getDefaultComparePlanIds(plans, 3);
  const defaultModelIds = getDefaultCompareModelIds(models, activePreset, 3);

  const planIds =
    type === 'plans'
      ? validPlanIdsFromIds.length > 0
        ? validPlanIdsFromIds
        : defaultPlanIds
      : defaultPlanIds;

  const modelIds =
    type === 'models'
      ? validModelIdsFromIds.length > 0
        ? validModelIdsFromIds
        : legacyModelIds.length > 0
          ? legacyModelIds
          : defaultModelIds
      : legacyModelIds.length > 0
        ? legacyModelIds
        : defaultModelIds;

  return {
    type,
    planIds,
    modelIds,
    presetId,
  };
}

export function buildCalculatorSearchParams(options: {
  planId?: string;
  presetId?: string;
  dailyRuns?: number;
}): URLSearchParams {
  const params = new URLSearchParams();
  if (options.planId) {
    params.set('plan', options.planId);
  }
  if (options.presetId) {
    params.set('preset', options.presetId);
  }
  if (
    typeof options.dailyRuns === 'number' &&
    Number.isFinite(options.dailyRuns) &&
    options.dailyRuns >= MIN_DAILY_RUNS &&
    options.dailyRuns <= MAX_DAILY_RUNS
  ) {
    params.set('daily', String(Math.round(options.dailyRuns)));
  }
  return params;
}

export function buildCalculatorUrl(options: {
  planId?: string;
  presetId?: string;
  dailyRuns?: number;
}): string {
  const params = buildCalculatorSearchParams(options);
  const qs = params.toString();
  return qs ? `/calculator?${qs}` : '/calculator';
}

export interface HydratedCalculatorState {
  planId: string;
  presetId: string;
  dailyRuns: number;
}

export function parseCalculatorSearch(
  search: string,
  plans: Plan[],
  presets: TaskPreset[]
): HydratedCalculatorState {
  const params = new URLSearchParams(search);
  const paidPlans = plans.filter((p) => p.status === 'active' && p.monthlyPriceUsd > 0);
  const defaultPlan =
    paidPlans.find((p) => Math.abs(p.monthlyPriceUsd - 20) < 0.001) ?? paidPlans[0];
  const defaultPresetId = presets[0]?.id ?? 'coding';

  const rawPlan = params.get('plan')?.trim() ?? '';
  const planId = paidPlans.some((p) => p.id === rawPlan)
    ? rawPlan
    : (defaultPlan?.id ?? '');

  const rawPreset = params.get('preset')?.trim() ?? '';
  const presetId = presets.some((p) => p.id === rawPreset)
    ? rawPreset
    : defaultPresetId;

  const rawDaily = params.get('daily')?.trim() ?? '';
  const parsedDaily = rawDaily === '' ? Number.NaN : Number(rawDaily);
  const dailyRuns =
    Number.isFinite(parsedDaily) &&
    parsedDaily >= MIN_DAILY_RUNS &&
    parsedDaily <= MAX_DAILY_RUNS
      ? Math.round(parsedDaily)
      : DEFAULT_DAILY_RUNS;

  return {
    planId,
    presetId,
    dailyRuns,
  };
}

export function buildModelUrl(modelId: string): string {
  return `/models?model=${encodeURIComponent(modelId)}`;
}

export interface HydratedModelsSearch {
  highlightedModelId: string | null;
  searchQuery: string;
  presetId: string | null;
}

export function parseModelsSearch(
  search: string,
  models: ReadonlyArray<Pick<Model, 'id' | 'name' | 'status'>>,
  presets: ReadonlyArray<Pick<TaskPreset, 'id'>>
): HydratedModelsSearch {
  const params = new URLSearchParams(search);
  const rawModel = params.get('model')?.trim() ?? '';
  const rawQuery = params.get('q')?.trim() ?? '';
  const rawPreset = params.get('preset')?.trim() ?? '';

  const presetId = presets.some((p) => p.id === rawPreset) ? rawPreset : null;

  if (rawModel) {
    const target = models.find((m) => m.status !== 'retired' && m.id === rawModel);
    if (target) {
      return {
        highlightedModelId: target.id,
        searchQuery: target.name,
        presetId,
      };
    }
  }

  return {
    highlightedModelId: null,
    searchQuery: rawQuery,
    presetId,
  };
}

export function replaceUrlSearch(params: URLSearchParams): void {
  if (typeof window === 'undefined') return;
  const nextQuery = params.toString();
  const nextSearch = nextQuery ? `?${nextQuery}` : '';
  if (window.location.search === nextSearch) return;
  const nextUrl = `${window.location.pathname}${nextSearch}${window.location.hash}`;
  window.history.replaceState(null, '', nextUrl);
}
