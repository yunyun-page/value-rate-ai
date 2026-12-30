/**
 * @value-rate/pricing-core — Core types and union literals (zero runtime dependencies).
 */
export type {
  Model,
  ModelHostPricing,
  OfficialPricing,
  Plan,
  PlanCategory,
  PlanLimitRiskBase,
  PlanPerks,
  PlanRegionalPrice,
  PlanQuotaWindow,
  TaskPreset,
  EffortLevel,
  EndpointRouter,
  QuantizationType,
  MeteringType,
  LimitRiskLevel,
  MeasurementType,
  ModelEffortBenchmark,
  FxRates,
  ChangelogEntry,
  ModelAliasEntry,
} from '../../../shared/types.js';

export type PriceBasis = 'official' | 'router-min' | 'router-verified';
export type PlanBucket = 'free' | 'entry' | '20' | '100' | '200' | 'best';
export type PlanMetric = 'tasks' | 'value';
export type PlanSelectionMode = 'balanced' | 'sota';
export type UsagePattern = 'steady' | 'bursty';
export type CurrencyCode = 'USD' | 'KRW';
export type LangCode = 'ko' | 'en';
export type BillingMode = 'monthly' | 'annual';
export type CalculatorMode = 'breakeven' | 'optimize' | 'routing';

export const OPENROUTER_DEFAULT_FEE_PCT = 5.5;
export const DEFAULT_STORAGE_VALUATION_USD_PER_TB = 2;
