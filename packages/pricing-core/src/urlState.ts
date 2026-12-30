import type {
  BillingMode,
  CalculatorMode,
  CurrencyCode,
  LangCode,
  PlanBucket,
  PlanCategory,
  PlanMetric,
  PlanSelectionMode,
  PriceBasis,
  UsagePattern,
} from './schema.js';

export type PresetSlug =
  | 'coding-agent'
  | 'doc-summary'
  | 'deep-reasoning'
  | 'general-chat'
  | 'audio-10m'
  | 'image-4x'
  | 'video-10s';

export const PRESET_SLUG_TO_ID: Record<PresetSlug, string> = {
  'coding-agent': 'coding',
  'doc-summary': 'summarize',
  'deep-reasoning': 'reasoning',
  'general-chat': 'chat',
  'audio-10m': 'audio-transcription',
  'image-4x': 'image-generation',
  'video-10s': 'video-generation',
};

export const PRESET_ID_TO_SLUG: Record<string, PresetSlug> = {
  coding: 'coding-agent',
  summarize: 'doc-summary',
  reasoning: 'deep-reasoning',
  chat: 'general-chat',
  'audio-transcription': 'audio-10m',
  'image-generation': 'image-4x',
  'video-generation': 'video-10s',
};

export interface GlobalUrlState {
  tab: PlanBucket;
  cat: 'all' | PlanCategory;
  priceBasis: PriceBasis;
  fee: boolean;
  metric: PlanMetric;
  mode: PlanSelectionMode | CalculatorMode;
  billing: BillingMode;
  netCost: boolean;
  usage: UsagePattern;
  cutline: number;
  preset: PresetSlug;
  inTokens: number | null;
  cachePct: number | null;
  outTokens: number | null;
  currency: CurrencyCode;
  lang: LangCode;
}

export const DEFAULT_GLOBAL_URL_STATE: GlobalUrlState = {
  tab: '20',
  cat: 'all',
  priceBasis: 'router-min',
  fee: false,
  metric: 'tasks',
  mode: 'balanced',
  billing: 'monthly',
  netCost: false,
  usage: 'steady',
  cutline: 0.9,
  preset: 'coding-agent',
  inTokens: null,
  cachePct: null,
  outTokens: null,
  currency: 'USD',
  lang: 'ko',
};

const VALID_TABS = new Set<PlanBucket>(['free', 'entry', '20', '100', '200', 'best']);
const VALID_CATS = new Set<GlobalUrlState['cat']>(['all', 'general', 'coding', 'multimodal', 'team']);
const VALID_PRICE_BASES = new Set<PriceBasis>(['official', 'router-min', 'router-verified']);
const VALID_METRICS = new Set<PlanMetric>(['tasks', 'value']);
const VALID_MODES = new Set<string>(['balanced', 'sota', 'breakeven', 'optimize', 'routing']);
const VALID_BILLINGS = new Set<BillingMode>(['monthly', 'annual']);
const VALID_USAGES = new Set<UsagePattern>(['steady', 'bursty']);

export function parsePresetSlug(raw: string | null | undefined): PresetSlug {
  if (!raw) return DEFAULT_GLOBAL_URL_STATE.preset;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed in PRESET_SLUG_TO_ID) return trimmed as PresetSlug;
  if (trimmed in PRESET_ID_TO_SLUG) return PRESET_ID_TO_SLUG[trimmed];
  return DEFAULT_GLOBAL_URL_STATE.preset;
}

export function resolvePresetId(slugOrId: string | null | undefined): string {
  const slug = parsePresetSlug(slugOrId);
  return PRESET_SLUG_TO_ID[slug];
}

export function parseGlobalUrlState(search: string | URLSearchParams): GlobalUrlState {
  const params = typeof search === 'string' ? new URLSearchParams(search) : search;

  const rawTab = params.get('tab');
  const normalizedTab = rawTab === 'best-tier' ? 'best' : rawTab;
  const tab: PlanBucket =
    normalizedTab && VALID_TABS.has(normalizedTab as PlanBucket)
      ? (normalizedTab as PlanBucket)
      : DEFAULT_GLOBAL_URL_STATE.tab;

  const rawCat = params.get('cat');
  const cat: GlobalUrlState['cat'] =
    rawCat && VALID_CATS.has(rawCat as GlobalUrlState['cat'])
      ? (rawCat as GlobalUrlState['cat'])
      : DEFAULT_GLOBAL_URL_STATE.cat;

  const rawBasis = params.get('priceBasis');
  const priceBasis: PriceBasis =
    rawBasis && VALID_PRICE_BASES.has(rawBasis as PriceBasis)
      ? (rawBasis as PriceBasis)
      : DEFAULT_GLOBAL_URL_STATE.priceBasis;

  const fee = params.get('fee') !== '0';

  const rawMetric = params.get('metric');
  const metric: PlanMetric =
    rawMetric && VALID_METRICS.has(rawMetric as PlanMetric)
      ? (rawMetric as PlanMetric)
      : DEFAULT_GLOBAL_URL_STATE.metric;

  const rawMode = params.get('mode');
  const mode: GlobalUrlState['mode'] =
    rawMode && VALID_MODES.has(rawMode)
      ? (rawMode as GlobalUrlState['mode'])
      : DEFAULT_GLOBAL_URL_STATE.mode;

  const rawBilling = params.get('billing');
  const billing: BillingMode =
    rawBilling && VALID_BILLINGS.has(rawBilling as BillingMode)
      ? (rawBilling as BillingMode)
      : DEFAULT_GLOBAL_URL_STATE.billing;

  const netCost = params.get('netCost') === '1';

  const rawUsage = params.get('usage');
  const usage: UsagePattern =
    rawUsage && VALID_USAGES.has(rawUsage as UsagePattern)
      ? (rawUsage as UsagePattern)
      : DEFAULT_GLOBAL_URL_STATE.usage;

  const rawCutline = Number(params.get('cutline'));
  const cutline =
    params.has('cutline') && Number.isFinite(rawCutline)
      ? Math.max(0.5, Math.min(1.0, Math.round(rawCutline * 100) / 100))
      : DEFAULT_GLOBAL_URL_STATE.cutline;

  const preset = parsePresetSlug(params.get('preset'));

  const parseOptionalInt = (key: string, min: number, max?: number): number | null => {
    const raw = params.get(key);
    if (raw === null || raw.trim() === '') return null;
    const n = Number(raw);
    if (!Number.isFinite(n)) return null;
    const clamped = max !== undefined ? Math.min(max, Math.max(min, Math.round(n))) : Math.max(min, Math.round(n));
    return clamped;
  };

  const inTokens = parseOptionalInt('in', 0);
  const cachePct = parseOptionalInt('cache', 0, 100);
  const outTokens = parseOptionalInt('out', 0);

  const rawCurrency = params.get('currency')?.toUpperCase();
  const currency: CurrencyCode = rawCurrency === 'KRW' ? 'KRW' : 'USD';

  const rawLang = params.get('lang')?.toLowerCase();
  const lang: LangCode = rawLang === 'en' ? 'en' : 'ko';

  return {
    tab,
    cat,
    priceBasis,
    fee,
    metric,
    mode,
    billing,
    netCost,
    usage,
    cutline,
    preset,
    inTokens,
    cachePct,
    outTokens,
    currency,
    lang,
  };
}

export function serializeGlobalUrlState(state: Partial<GlobalUrlState>): URLSearchParams {
  const params = new URLSearchParams();
  if (state.tab && state.tab !== DEFAULT_GLOBAL_URL_STATE.tab) params.set('tab', state.tab);
  if (state.cat && state.cat !== DEFAULT_GLOBAL_URL_STATE.cat) params.set('cat', state.cat);
  if (state.priceBasis && state.priceBasis !== DEFAULT_GLOBAL_URL_STATE.priceBasis) {
    params.set('priceBasis', state.priceBasis);
  }
  if (state.fee === false) params.set('fee', '0');
  if (state.metric && state.metric !== DEFAULT_GLOBAL_URL_STATE.metric) params.set('metric', state.metric);
  if (state.mode && state.mode !== DEFAULT_GLOBAL_URL_STATE.mode) params.set('mode', state.mode);
  if (state.billing && state.billing !== DEFAULT_GLOBAL_URL_STATE.billing) params.set('billing', state.billing);
  if (state.netCost === true) params.set('netCost', '1');
  if (state.usage && state.usage !== DEFAULT_GLOBAL_URL_STATE.usage) params.set('usage', state.usage);
  if (state.cutline !== undefined && Math.abs(state.cutline - DEFAULT_GLOBAL_URL_STATE.cutline) > 0.001) {
    params.set('cutline', state.cutline.toFixed(2).replace(/0$/, ''));
  }
  if (state.preset && state.preset !== DEFAULT_GLOBAL_URL_STATE.preset) params.set('preset', state.preset);
  if (state.inTokens != null) params.set('in', String(Math.round(state.inTokens)));
  if (state.cachePct != null) params.set('cache', String(Math.round(state.cachePct)));
  if (state.outTokens != null) params.set('out', String(Math.round(state.outTokens)));
  if (state.currency && state.currency !== DEFAULT_GLOBAL_URL_STATE.currency) params.set('currency', state.currency);
  if (state.lang && state.lang !== DEFAULT_GLOBAL_URL_STATE.lang) params.set('lang', state.lang);
  return params;
}
