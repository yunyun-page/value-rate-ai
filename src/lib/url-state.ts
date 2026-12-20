export type LeaderboardTierFilter = 'all' | 'frontier' | 'balanced' | 'economy';
export type LeaderboardSortMode = 'value' | 'intelligence' | 'cost';

export type CatalogModalityTab = 'all' | 'text' | 'audio' | 'image' | 'video';
export type CatalogSortKey =
  | 'value-desc'
  | 'intelligence-desc'
  | 'cost-asc'
  | 'input-asc'
  | 'context-desc'
  | 'name-asc';
export type CatalogViewMode = 'cards' | 'table';

export type PlansTabFilter = 'all' | 'general' | 'coding' | 'multimodal' | 'team';
export type PlanPriceBandKey = 'free' | 'budget' | 'standard' | 'power';

export type CompareType = 'plans' | 'models';

export interface LeaderboardUrlState {
  presetId: string;
  tierFilter: LeaderboardTierFilter;
  sortMode: LeaderboardSortMode;
  onlyComplete: boolean;
}

export interface ModelsCatalogUrlState {
  modelId: string | null;
  modality: CatalogModalityTab;
  minContext: number;
  presetId: string;
  sortBy: CatalogSortKey;
  searchQuery: string;
  viewMode: CatalogViewMode;
}

export interface PlansUrlState {
  openPlanId: string | null;
  includeCautionRetired: boolean;
  category: PlansTabFilter;
  bands: PlanPriceBandKey[];
  searchQuery: string;
}

export interface CalculatorUrlState {
  presetId: string;
  dailyRuns: number;
  planId: string;
  modelId: string | null;
}

export interface CompareUrlState {
  type: CompareType;
  planIds: string[];
  modelIds: string[];
  presetId: string;
}

export const LEADERBOARD_TIERS: readonly LeaderboardTierFilter[] = [
  'all',
  'frontier',
  'balanced',
  'economy',
];
export const LEADERBOARD_SORTS: readonly LeaderboardSortMode[] = [
  'value',
  'intelligence',
  'cost',
];

export const CATALOG_MODALITIES: readonly CatalogModalityTab[] = [
  'all',
  'text',
  'audio',
  'image',
  'video',
];
export const CATALOG_MIN_CONTEXTS: readonly number[] = [0, 131072, 262144, 1000000];
export const CATALOG_SORTS: readonly CatalogSortKey[] = [
  'value-desc',
  'intelligence-desc',
  'cost-asc',
  'input-asc',
  'context-desc',
  'name-asc',
];
export const CATALOG_VIEWS: readonly CatalogViewMode[] = ['cards', 'table'];

export const PLANS_CATEGORIES: readonly PlansTabFilter[] = [
  'all',
  'general',
  'coding',
  'multimodal',
  'team',
];
export const PLAN_PRICE_BANDS: readonly PlanPriceBandKey[] = [
  'free',
  'budget',
  'standard',
  'power',
];

export const CALCULATOR_DEFAULT_DAILY_RUNS = 10;
export const CALCULATOR_MIN_DAILY_RUNS = 1;
export const CALCULATOR_MAX_DAILY_RUNS = 200;

export function toSearchParams(input: string | URLSearchParams): URLSearchParams {
  if (input instanceof URLSearchParams) {
    return new URLSearchParams(input.toString());
  }
  const trimmed = input.startsWith('?') ? input.slice(1) : input;
  return new URLSearchParams(trimmed);
}

function parseEnum<T extends string>(
  raw: string | null,
  allowed: readonly T[],
  fallback: T
): T {
  if (raw && (allowed as readonly string[]).includes(raw)) {
    return raw as T;
  }
  return fallback;
}

function parseKnownId(
  raw: string | null,
  validIds: ReadonlySet<string>
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return validIds.has(trimmed) ? trimmed : null;
}

function parseCommaIds(
  raw: string | null,
  validIds: ReadonlySet<string>,
  limit = 4
): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const id = part.trim();
    if (!id || seen.has(id) || !validIds.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= limit) break;
  }
  return out;
}

export function buildRouteUrl(
  pathname: string,
  params?: URLSearchParams,
  hash?: string
): string {
  const qs = params ? params.toString() : '';
  const queryPart = qs ? `?${qs}` : '';
  const hashPart = hash ? `#${encodeURIComponent(hash)}` : '';
  return `${pathname}${queryPart}${hashPart}`;
}

export function replaceUrlParams(params: URLSearchParams): void {
  if (typeof window === 'undefined') return;
  const qs = params.toString();
  const next = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (next !== current) {
    window.history.replaceState(window.history.state, '', next);
  }
}

/* -------------------------------------------------------------------------- */
/* 1. Homepage Leaderboard (/)                                                */
/* -------------------------------------------------------------------------- */

export interface LeaderboardParseOptions {
  validPresetIds: ReadonlySet<string>;
  defaultPresetId: string;
}

export function parseLeaderboardUrlState(
  search: string | URLSearchParams,
  options: LeaderboardParseOptions
): LeaderboardUrlState {
  const params = toSearchParams(search);
  const presetId =
    parseKnownId(params.get('preset'), options.validPresetIds) ?? options.defaultPresetId;
  const tierFilter = parseEnum(params.get('tier'), LEADERBOARD_TIERS, 'all');
  const sortMode = parseEnum(params.get('sort'), LEADERBOARD_SORTS, 'value');
  const onlyComplete = params.get('complete') === '1';

  return { presetId, tierFilter, sortMode, onlyComplete };
}

export function serializeLeaderboardUrlState(
  state: LeaderboardUrlState,
  defaultPresetId: string
): URLSearchParams {
  const params = new URLSearchParams();
  if (state.presetId && state.presetId !== defaultPresetId) {
    params.set('preset', state.presetId);
  }
  if (state.tierFilter !== 'all') {
    params.set('tier', state.tierFilter);
  }
  if (state.sortMode !== 'value') {
    params.set('sort', state.sortMode);
  }
  if (state.onlyComplete) {
    params.set('complete', '1');
  }
  return params;
}

/* -------------------------------------------------------------------------- */
/* 2. Models Catalog (/models)                                                */
/* -------------------------------------------------------------------------- */

export interface ModelsCatalogParseOptions {
  validModelIds: ReadonlySet<string>;
  validPresetIds: ReadonlySet<string>;
  defaultPresetId: string;
}

export function parseModelsCatalogUrlState(
  search: string | URLSearchParams,
  options: ModelsCatalogParseOptions
): ModelsCatalogUrlState {
  const params = toSearchParams(search);
  const modelId = parseKnownId(params.get('model'), options.validModelIds);
  const modality = parseEnum(params.get('modality'), CATALOG_MODALITIES, 'all');
  const rawMinCtx = params.get('minContext');
  const parsedMinCtx = rawMinCtx !== null && /^\d+$/.test(rawMinCtx) ? Number(rawMinCtx) : 0;
  const minContext = CATALOG_MIN_CONTEXTS.includes(parsedMinCtx) ? parsedMinCtx : 0;
  const presetId =
    parseKnownId(params.get('preset'), options.validPresetIds) ?? options.defaultPresetId;
  const sortBy = parseEnum(params.get('sort'), CATALOG_SORTS, 'value-desc');
  const searchQuery = (params.get('q') ?? '').trim();
  const viewMode = parseEnum(params.get('view'), CATALOG_VIEWS, 'cards');

  return {
    modelId,
    modality,
    minContext,
    presetId,
    sortBy,
    searchQuery,
    viewMode,
  };
}

export function serializeModelsCatalogUrlState(
  state: ModelsCatalogUrlState,
  defaultPresetId: string
): URLSearchParams {
  const params = new URLSearchParams();
  if (state.modelId) {
    params.set('model', state.modelId);
  }
  if (state.modality !== 'all') {
    params.set('modality', state.modality);
  }
  if (state.minContext > 0 && CATALOG_MIN_CONTEXTS.includes(state.minContext)) {
    params.set('minContext', String(state.minContext));
  }
  if (state.presetId && state.presetId !== defaultPresetId) {
    params.set('preset', state.presetId);
  }
  if (state.sortBy !== 'value-desc') {
    params.set('sort', state.sortBy);
  }
  const trimmedQ = state.searchQuery.trim();
  if (trimmedQ) {
    params.set('q', trimmedQ);
  }
  if (state.viewMode !== 'cards') {
    params.set('view', state.viewMode);
  }
  return params;
}

export function buildModelsUrl(input?: {
  model?: string | null;
  modality?: CatalogModalityTab;
  preset?: string;
  q?: string;
}): string {
  const params = new URLSearchParams();
  if (input?.model) params.set('model', input.model);
  if (input?.modality && input.modality !== 'all') params.set('modality', input.modality);
  if (input?.preset) params.set('preset', input.preset);
  if (input?.q?.trim()) params.set('q', input.q.trim());
  return buildRouteUrl('/models', params);
}

/* -------------------------------------------------------------------------- */
/* 3. Plans Directory (/plans)                                                */
/* -------------------------------------------------------------------------- */

export interface PlansParseOptions {
  validPlanIds: ReadonlySet<string>;
}

export function parsePlansUrlState(
  search: string | URLSearchParams,
  options: PlansParseOptions
): PlansUrlState {
  const params = toSearchParams(search);
  const openPlanId = parseKnownId(params.get('open'), options.validPlanIds);
  const includeCautionRetired = params.get('caution') === '1';
  const category = parseEnum(params.get('category'), PLANS_CATEGORIES, 'all');
  const rawBands = params.get('bands');
  const bands: PlanPriceBandKey[] = [];
  if (rawBands) {
    for (const part of rawBands.split(',')) {
      const b = part.trim() as PlanPriceBandKey;
      if (PLAN_PRICE_BANDS.includes(b) && !bands.includes(b)) {
        bands.push(b);
      }
    }
  }
  const searchQuery = (params.get('q') ?? '').trim();

  return {
    openPlanId,
    includeCautionRetired,
    category,
    bands,
    searchQuery,
  };
}

export function serializePlansUrlState(state: PlansUrlState): URLSearchParams {
  const params = new URLSearchParams();
  if (state.openPlanId) {
    params.set('open', state.openPlanId);
  }
  if (state.includeCautionRetired) {
    params.set('caution', '1');
  }
  if (state.category !== 'all') {
    params.set('category', state.category);
  }
  if (state.bands.length > 0) {
    params.set('bands', state.bands.join(','));
  }
  const trimmedQ = state.searchQuery.trim();
  if (trimmedQ) {
    params.set('q', trimmedQ);
  }
  return params;
}

export function buildPlansUrl(input?: {
  open?: string | null;
  caution?: boolean;
}): string {
  const params = new URLSearchParams();
  if (input?.open) params.set('open', input.open);
  if (input?.caution) params.set('caution', '1');
  return buildRouteUrl('/plans', params);
}

/* -------------------------------------------------------------------------- */
/* 4. Breakeven Calculator (/calculator)                                      */
/* -------------------------------------------------------------------------- */

export interface CalculatorParseOptions {
  validPresetIds: ReadonlySet<string>;
  defaultPresetId: string;
  validPaidPlanIds: ReadonlySet<string>;
  defaultPlanId: string;
  validModelIds: ReadonlySet<string>;
}

export function parseCalculatorUrlState(
  search: string | URLSearchParams,
  options: CalculatorParseOptions
): CalculatorUrlState {
  const params = toSearchParams(search);
  const presetId =
    parseKnownId(params.get('preset'), options.validPresetIds) ?? options.defaultPresetId;

  const rawDaily = params.get('daily');
  let dailyRuns = CALCULATOR_DEFAULT_DAILY_RUNS;
  if (rawDaily !== null && /^\d+$/.test(rawDaily.trim())) {
    const parsed = Number(rawDaily.trim());
    if (Number.isFinite(parsed)) {
      dailyRuns = Math.max(
        CALCULATOR_MIN_DAILY_RUNS,
        Math.min(CALCULATOR_MAX_DAILY_RUNS, Math.round(parsed))
      );
    }
  }

  const planId =
    parseKnownId(params.get('plan'), options.validPaidPlanIds) ?? options.defaultPlanId;
  const modelId = parseKnownId(params.get('model'), options.validModelIds);

  return {
    presetId,
    dailyRuns,
    planId,
    modelId,
  };
}

export function serializeCalculatorUrlState(
  state: CalculatorUrlState,
  defaults: { presetId: string; planId: string; dailyRuns?: number }
): URLSearchParams {
  const params = new URLSearchParams();
  const defaultDaily = defaults.dailyRuns ?? CALCULATOR_DEFAULT_DAILY_RUNS;
  if (state.presetId && state.presetId !== defaults.presetId) {
    params.set('preset', state.presetId);
  }
  if (state.dailyRuns !== defaultDaily) {
    params.set('daily', String(state.dailyRuns));
  }
  if (state.planId && state.planId !== defaults.planId) {
    params.set('plan', state.planId);
  }
  if (state.modelId) {
    params.set('model', state.modelId);
  }
  return params;
}

export function buildCalculatorUrl(input?: {
  preset?: string | null;
  daily?: number | null;
  plan?: string | null;
  model?: string | null;
}): string {
  const params = new URLSearchParams();
  if (input?.preset) params.set('preset', input.preset);
  if (
    typeof input?.daily === 'number' &&
    Number.isFinite(input.daily) &&
    input.daily >= CALCULATOR_MIN_DAILY_RUNS &&
    input.daily <= CALCULATOR_MAX_DAILY_RUNS
  ) {
    params.set('daily', String(Math.round(input.daily)));
  }
  if (input?.plan) params.set('plan', input.plan);
  if (input?.model) params.set('model', input.model);
  return buildRouteUrl('/calculator', params);
}

/* -------------------------------------------------------------------------- */
/* 5. Side-by-Side Compare (/compare)                                         */
/* -------------------------------------------------------------------------- */

export interface CompareParseOptions {
  validPlanIds: ReadonlySet<string>;
  validModelIds: ReadonlySet<string>;
  validPresetIds: ReadonlySet<string>;
  defaultPresetId: string;
}

export function parseCompareUrlState(
  search: string | URLSearchParams,
  options: CompareParseOptions
): CompareUrlState {
  const params = toSearchParams(search);
  const type: CompareType = params.get('type') === 'models' ? 'models' : 'plans';
  const rawIds = params.get('ids');
  const validPlanIdsFromIds = parseCommaIds(rawIds, options.validPlanIds);
  const validModelIdsFromIds = parseCommaIds(rawIds, options.validModelIds);
  const explicitModelIds = parseCommaIds(params.get('modelIds'), options.validModelIds);

  const planIds = type === 'plans' ? validPlanIdsFromIds : [];
  const modelIds =
    explicitModelIds.length > 0
      ? explicitModelIds
      : type === 'models'
        ? validModelIdsFromIds
        : [];

  const presetId =
    parseKnownId(params.get('preset'), options.validPresetIds) ?? options.defaultPresetId;

  return {
    type,
    planIds,
    modelIds,
    presetId,
  };
}

export function serializeCompareUrlState(
  state: CompareUrlState,
  defaultPresetId: string
): URLSearchParams {
  const params = new URLSearchParams();
  if (state.type === 'models') {
    params.set('type', 'models');
    if (state.modelIds.length > 0) {
      params.set('ids', state.modelIds.join(','));
    }
    if (state.presetId && state.presetId !== defaultPresetId) {
      params.set('preset', state.presetId);
    }
  } else {
    if (state.planIds.length > 0) {
      params.set('ids', state.planIds.join(','));
    }
    if (state.modelIds.length > 0) {
      params.set('modelIds', state.modelIds.join(','));
    }
  }
  return params;
}

export function buildCompareUrl(input: {
  type: CompareType;
  ids?: string[];
  preset?: string | null;
}): string {
  const params = new URLSearchParams();
  params.set('type', input.type);
  if (input.ids && input.ids.length > 0) {
    params.set('ids', input.ids.slice(0, 4).join(','));
  }
  if (input.type === 'models' && input.preset) {
    params.set('preset', input.preset);
  }
  return buildRouteUrl('/compare', params);
}

/* -------------------------------------------------------------------------- */
/* 6. Briefings (/briefings#<id>)                                             */
/* -------------------------------------------------------------------------- */

export function buildBriefingUrl(briefingId: string): string {
  return buildRouteUrl('/briefings', undefined, briefingId);
}
