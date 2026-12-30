import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { z } from 'zod';
import * as Schema from '../shared/schema.ts';
import type * as Types from '../shared/types.ts';
import { CANONICAL_MODEL_PROVIDERS } from '../shared/providers.ts';
import {
  buildRoutingPolicy,
  createDefaultOptimizerQuery,
  evaluateTwoTierRouting,
  solvePortfolio,
  solveWorkload,
  type OptimizerQuery,
  type PortfolioWorkloadInput,
} from '../shared/optimizer.ts';

type MutualAssignable<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type IsNotAny<T> = 0 extends 1 & T ? false : true;
type Parity<TTypes, TSchema> =
  IsNotAny<TTypes> extends true
    ? IsNotAny<TSchema> extends true
      ? MutualAssignable<TTypes, TSchema>
      : false
    : false;
type Assert<T extends true> = T;

/**
 * 각 키는 shared/types.ts와 shared/schema.ts(z.infer 출력) 타입의 상호 할당 가능성 + any 오염 부재를 검증한다.
 * concrete 타입 인수라 조걶부 타입이 지연 평가되지 않으며, 어느 타입이 깨졌는지 해당 줄에서 즉시 보고된다.
 * 새 export가 types.ts에 추가되면 아래 런타임 export 목록 검사와 PARITY_SCHEMAS 키 검사가 CI를 실패시킨다.
 */
type PairProofs = {
  ModelProvider: Assert<Parity<Types.ModelProvider, z.infer<typeof Schema.ModelProviderSchema>>>;
  RecordStatus: Assert<Parity<Types.RecordStatus, Schema.RecordStatus>>;
  PlanCategory: Assert<Parity<Types.PlanCategory, Schema.PlanCategory>>;
  PriceTier: Assert<Parity<Types.PriceTier, Schema.PriceTier>>;
  QuotaType: Assert<Parity<Types.QuotaType, Schema.QuotaType>>;
  OveragePolicy: Assert<Parity<Types.OveragePolicy, Schema.OveragePolicy>>;
  QuotaWindow: Assert<Parity<Types.QuotaWindow, Schema.QuotaWindow>>;
  QuotaUnit: Assert<Parity<Types.QuotaUnit, Schema.QuotaUnit>>;
  QuotaBasis: Assert<Parity<Types.QuotaBasis, Schema.QuotaBasis>>;
  PlanQuotaWindow: Assert<Parity<Types.PlanQuotaWindow, Schema.PlanQuotaWindow>>;
  PriceHistoryEntry: Assert<Parity<Types.PriceHistoryEntry, Schema.PriceHistoryEntry>>;
  Plan: Assert<Parity<Types.Plan, Schema.Plan>>;
  ModelModality: Assert<Parity<Types.ModelModality, Schema.ModelModality>>;
  BenchmarkSourceId: Assert<Parity<Types.BenchmarkSourceId, Schema.BenchmarkSourceId>>;
  BenchmarkMetricProvenance: Assert<
    Parity<Types.BenchmarkMetricProvenance, Schema.BenchmarkMetricProvenance>
  >;
  ModelBenchmarkProvenance: Assert<
    Parity<Types.ModelBenchmarkProvenance, Schema.ModelBenchmarkProvenance>
  >;
  ModelBenchmarks: Assert<Parity<Types.ModelBenchmarks, Schema.ModelBenchmarks>>;
  ModelPerformanceTier: Assert<Parity<Types.ModelPerformanceTier, Schema.ModelPerformanceTier>>;
  PricingProvenanceTier: Assert<Parity<Types.PricingProvenanceTier, Schema.PricingProvenanceTier>>;
  PricingProvenance: Assert<Parity<Types.PricingProvenance, Schema.PricingProvenance>>;
  NativePricingUnit: Assert<Parity<Types.NativePricingUnit, Schema.NativePricingUnit>>;
  NativePricing: Assert<Parity<Types.NativePricing, Schema.NativePricing>>;
  OffPeakScheduleWindow: Assert<Parity<Types.OffPeakScheduleWindow, Schema.OffPeakScheduleWindow>>;
  OffPeakPricing: Assert<Parity<Types.OffPeakPricing, Schema.OffPeakPricing>>;
  ServiceTierPricing: Assert<Parity<Types.ServiceTierPricing, Schema.ServiceTierPricing>>;
  CacheWriteTtl: Assert<Parity<Types.CacheWriteTtl, Schema.CacheWriteTtl>>;
  OfficialPricing: Assert<Parity<Types.OfficialPricing, Schema.OfficialPricing>>;
  ModelHostPricing: Assert<Parity<Types.ModelHostPricing, Schema.ModelHostPricing>>;
  EmpiricalProfile: Assert<Parity<Types.EmpiricalProfile, Schema.EmpiricalProfile>>;
  Model: Assert<Parity<Types.Model, Schema.Model>>;
  TaskPreset: Assert<Parity<Types.TaskPreset, Schema.TaskPreset>>;
  BriefingType: Assert<Parity<Types.BriefingType, Schema.BriefingType>>;
  BriefingSeverity: Assert<Parity<Types.BriefingSeverity, Schema.BriefingSeverity>>;
  StructuredPriceRates: Assert<Parity<Types.StructuredPriceRates, Schema.StructuredPriceRates>>;
  StructuredPriceDeltaPercent: Assert<
    Parity<Types.StructuredPriceDeltaPercent, Schema.StructuredPriceDeltaPercent>
  >;
  StructuredPriceChange: Assert<Parity<Types.StructuredPriceChange, Schema.StructuredPriceChange>>;
  PresetImpact: Assert<Parity<Types.PresetImpact, Schema.PresetImpact>>;
  BriefingDelta: Assert<Parity<Types.BriefingDelta, Schema.BriefingDelta>>;
  Briefing: Assert<Parity<Types.Briefing, Schema.Briefing>>;
  ChangeEvent: Assert<Parity<Types.ChangeEvent, Schema.ChangeEvent>>;
  ChangesData: Assert<Parity<Types.ChangesData, Schema.ChangesData>>;
  CorrectionEntry: Assert<Parity<Types.CorrectionEntry, Schema.CorrectionEntry>>;
  OptimizationObjective: Assert<Parity<Types.OptimizationObjective, Schema.OptimizationObjective>>;
  BenchmarkMetric: Assert<Parity<Types.BenchmarkMetric, Schema.BenchmarkMetric>>;
  RoutingPolicyEndpoint: Assert<Parity<Types.RoutingPolicyEndpoint, Schema.RoutingPolicyEndpoint>>;
  RoutingPolicyPortfolioAllocation: Assert<
    Parity<Types.RoutingPolicyPortfolioAllocation, Schema.RoutingPolicyPortfolioAllocation>
  >;
  RoutingPolicy: Assert<Parity<Types.RoutingPolicy, Schema.RoutingPolicy>>;
  QuantizationType: Assert<Parity<Types.QuantizationType, Schema.QuantizationType>>;
  EndpointRouter: Assert<Parity<Types.EndpointRouter, Schema.EndpointRouter>>;
  EffortLevel: Assert<Parity<Types.EffortLevel, Schema.EffortLevel>>;
  MeteringType: Assert<Parity<Types.MeteringType, Schema.MeteringType>>;
  LimitRiskLevel: Assert<Parity<Types.LimitRiskLevel, Schema.LimitRiskLevel>>;
  MeasurementType: Assert<Parity<Types.MeasurementType, Schema.MeasurementType>>;
  PlanLimitRiskBase: Assert<Parity<Types.PlanLimitRiskBase, Schema.PlanLimitRiskBase>>;
  PlanPerks: Assert<Parity<Types.PlanPerks, Schema.PlanPerks>>;
  PlanRegionalPrice: Assert<Parity<Types.PlanRegionalPrice, Schema.PlanRegionalPrice>>;
  ModelEffortBenchmark: Assert<Parity<Types.ModelEffortBenchmark, Schema.ModelEffortBenchmark>>;
  FxRates: Assert<Parity<Types.FxRates, Schema.FxRates>>;
  ChangelogEntry: Assert<Parity<Types.ChangelogEntry, Schema.ChangelogEntry>>;
  ModelAliasEntry: Assert<Parity<Types.ModelAliasEntry, Schema.ModelAliasEntry>>;
};

export type SchemaTypeParityProofs = PairProofs & {
  __controlRejectsOptionalDrift: Assert<
    MutualAssignable<{ a: number }, { a?: number }> extends false ? true : false
  >;
  __controlRejectsMissingField: Assert<
    MutualAssignable<{ a: number; b: string }, { a: number }> extends false ? true : false
  >;
  __controlRejectsAny: Assert<IsNotAny<any> extends false ? true : false>;
};

interface SchemaParser {
  safeParse(value: unknown): { success: boolean };
}

const PARITY_SCHEMAS: Record<keyof PairProofs, SchemaParser> = {
  ModelProvider: Schema.ModelProviderSchema,
  RecordStatus: Schema.RecordStatusSchema,
  PlanCategory: Schema.PlanCategorySchema,
  PriceTier: Schema.PriceTierSchema,
  QuotaType: Schema.QuotaTypeSchema,
  OveragePolicy: Schema.OveragePolicySchema,
  QuotaWindow: Schema.QuotaWindowSchema,
  QuotaUnit: Schema.QuotaUnitSchema,
  QuotaBasis: Schema.QuotaBasisSchema,
  PlanQuotaWindow: Schema.PlanQuotaWindowSchema,
  PriceHistoryEntry: Schema.PriceHistoryEntrySchema,
  Plan: Schema.PlanSchema,
  ModelModality: Schema.ModelModalitySchema,
  BenchmarkSourceId: Schema.BenchmarkSourceIdSchema,
  BenchmarkMetricProvenance: Schema.BenchmarkMetricProvenanceSchema,
  ModelBenchmarkProvenance: Schema.ModelBenchmarkProvenanceSchema,
  ModelBenchmarks: Schema.ModelBenchmarksSchema,
  ModelPerformanceTier: Schema.ModelPerformanceTierSchema,
  PricingProvenanceTier: Schema.PricingProvenanceTierSchema,
  PricingProvenance: Schema.PricingProvenanceSchema,
  NativePricingUnit: Schema.NativePricingUnitSchema,
  NativePricing: Schema.NativePricingSchema,
  OffPeakScheduleWindow: Schema.OffPeakScheduleWindowSchema,
  OffPeakPricing: Schema.OffPeakPricingSchema,
  ServiceTierPricing: Schema.ServiceTierPricingSchema,
  CacheWriteTtl: Schema.CacheWriteTtlSchema,
  OfficialPricing: Schema.OfficialPricingSchema,
  ModelHostPricing: Schema.ModelHostPricingSchema,
  EmpiricalProfile: Schema.EmpiricalProfileSchema,
  Model: Schema.ModelSchema,
  TaskPreset: Schema.TaskPresetSchema,
  BriefingType: Schema.BriefingTypeSchema,
  BriefingSeverity: Schema.BriefingSeveritySchema,
  StructuredPriceRates: Schema.StructuredPriceRatesSchema,
  StructuredPriceDeltaPercent: Schema.StructuredPriceDeltaPercentSchema,
  StructuredPriceChange: Schema.StructuredPriceChangeSchema,
  PresetImpact: Schema.PresetImpactSchema,
  BriefingDelta: Schema.BriefingDeltaSchema,
  Briefing: Schema.BriefingSchema,
  ChangeEvent: Schema.ChangeEventSchema,
  ChangesData: Schema.ChangesDataSchema,
  CorrectionEntry: Schema.CorrectionEntrySchema,
  OptimizationObjective: Schema.OptimizationObjectiveSchema,
  BenchmarkMetric: Schema.BenchmarkMetricSchema,
  RoutingPolicyEndpoint: Schema.RoutingPolicyEndpointSchema,
  RoutingPolicyPortfolioAllocation: Schema.RoutingPolicyPortfolioAllocationSchema,
  RoutingPolicy: Schema.RoutingPolicySchema,
  QuantizationType: Schema.QuantizationTypeSchema,
  EndpointRouter: Schema.EndpointRouterSchema,
  EffortLevel: Schema.EffortLevelSchema,
  MeteringType: Schema.MeteringTypeSchema,
  LimitRiskLevel: Schema.LimitRiskLevelSchema,
  MeasurementType: Schema.MeasurementTypeSchema,
  PlanLimitRiskBase: Schema.PlanLimitRiskBaseSchema,
  PlanPerks: Schema.PlanPerksSchema,
  PlanRegionalPrice: Schema.PlanRegionalPriceSchema,
  ModelEffortBenchmark: Schema.ModelEffortBenchmarkSchema,
  FxRates: Schema.FxRatesSchema,
  ChangelogEntry: Schema.ChangelogEntrySchema,
  ModelAliasEntry: Schema.ModelAliasEntrySchema,
};

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf-8'));
}

describe('shared/types.ts ↔ shared/schema.ts type parity', () => {
  it('maps every shared/types.ts export (47 types) to its <Name>Schema Zod schema without gaps', () => {
    const source = readFileSync(resolve(process.cwd(), 'shared/types.ts'), 'utf-8');
    const exportedTypeNames = [...source.matchAll(/^export (?:type|interface) (\w+)/gm)]
      .map((m) => m[1])
      .sort();

    const names = Object.keys(PARITY_SCHEMAS) as (keyof PairProofs)[];
    assert.equal(names.length, 60);
    assert.equal(new Set(names).size, names.length);
    assert.deepEqual([...names].sort(), exportedTypeNames);

    const schemaExports = Schema as unknown as Record<string, unknown>;
    for (const name of names) {
      assert.equal(
        PARITY_SCHEMAS[name],
        schemaExports[`${name}Schema`],
        `${name} must map to Schema.${name}Schema`
      );
    }

    for (const provider of CANONICAL_MODEL_PROVIDERS) {
      const ok = Schema.ModelProviderSchema.safeParse(provider);
      assert.equal(ok.success, true);
    }
    assert.equal(Schema.ModelProviderSchema.safeParse('google').success, false);
  });

  it('keeps parsed production datasets mutually assignable between types.ts and z.infer', () => {
    const models = Schema.ModelsDatasetSchema.parse(readJson('data/models.json'));
    const plans = Schema.PlansDatasetSchema.parse(readJson('data/plans.json'));
    const presets = Schema.TaskPresetsDatasetSchema.parse(readJson('data/task-presets.json'));
    const briefings = Schema.BriefingsDatasetSchema.parse(readJson('data/briefings.json'));
    const corrections = Schema.CorrectionsDatasetSchema.parse(readJson('data/corrections.json'));

    const asTypesModels: Types.Model[] = models;
    const asSchemaModels: Schema.Model[] = asTypesModels;
    const asTypesPlans: Types.Plan[] = plans;
    const asSchemaPlans: Schema.Plan[] = asTypesPlans;
    const asTypesPresets: Types.TaskPreset[] = presets;
    const asSchemaPresets: Schema.TaskPreset[] = asTypesPresets;
    const asTypesBriefings: Types.Briefing[] = briefings;
    const asSchemaBriefings: Schema.Briefing[] = asTypesBriefings;
    const asTypesCorrections: Types.CorrectionEntry[] = corrections;
    const asSchemaCorrections: Schema.CorrectionEntry[] = asTypesCorrections;

    assert.equal(asSchemaModels.length, models.length);
    assert.equal(asSchemaPlans.length, plans.length);
    assert.equal(asSchemaPresets.length, presets.length);
    assert.equal(asSchemaBriefings.length, briefings.length);
    assert.equal(asSchemaCorrections.length, corrections.length);

    assert.equal(Schema.ModelSchema.safeParse(asSchemaModels[0]).success, true);
    assert.equal(Schema.PlanSchema.safeParse(asSchemaPlans[0]).success, true);
    assert.equal(Schema.TaskPresetSchema.safeParse(asSchemaPresets[0]).success, true);
    assert.equal(Schema.BriefingSchema.safeParse(asSchemaBriefings[0]).success, true);

    for (const model of models) {
      if (model.officialPricing.offPeakPricing?.discountPercent != null) {
        const offPeak: Types.OffPeakPricing = model.officialPricing.offPeakPricing;
        assert.equal(typeof offPeak.discountPercent, 'number');
      }
    }
  });

  it('fills .default() fields before yielding z.infer outputs that match required fields in types.ts', () => {
    const rawPlan = structuredClone(readJson('data/plans.json')) as Record<string, unknown>[];
    const creditPlan = rawPlan.find((p) => p.quotaType !== 'undisclosed') ?? rawPlan[0];
    delete creditPlan.monthlyCreditAllowanceUsd;
    delete creditPlan.overageCreditMultiplier;
    const parsedPlan = Schema.PlanSchema.parse(creditPlan);
    const typedPlan: Types.Plan = parsedPlan;
    assert.equal(typedPlan.monthlyCreditAllowanceUsd, null);
    assert.equal(typedPlan.overageCreditMultiplier, null);

    const modelRaw = (readJson('data/models.json') as Record<string, unknown>[])[0];
    const officialPricingRaw = structuredClone(modelRaw.officialPricing) as Record<string, unknown>;
    delete officialPricingRaw.cacheWriteInputPer1M;
    delete officialPricingRaw.longContextInputPer1M;
    delete officialPricingRaw.longContextCachedInputPer1M;
    delete officialPricingRaw.longContextCacheWriteInputPer1M;
    delete officialPricingRaw.longContextOutputPer1M;
    const parsedPricing = Schema.OfficialPricingSchema.parse(officialPricingRaw);
    const typedPricing: Types.OfficialPricing = parsedPricing;
    assert.equal(typedPricing.cacheWriteInputPer1M, null);
    assert.equal(typedPricing.longContextInputPer1M, null);
  });

  it('produces RoutingPolicy outputs identical to types.ts across single, two-tier, and portfolio modes', () => {
    const models = Schema.ModelsDatasetSchema.parse(readJson('data/models.json'));
    const plans = Schema.PlansDatasetSchema.parse(readJson('data/plans.json'));
    const presets = Schema.TaskPresetsDatasetSchema.parse(readJson('data/task-presets.json'));
    const codingPreset = presets.find((p) => p.id === 'coding') ?? presets[0];

    const query: OptimizerQuery = {
      presetId: codingPreset.id,
      inputTokens: codingPreset.inputTokens,
      cachedInputTokens: codingPreset.cachedInputTokens,
      outputTokens: codingPreset.outputTokens,
      monthlyRuns: 1500,
      useBatchDiscount: false,
      objective: 'min-cost',
      minScore: 75,
      maxMonthlyBudgetUsd: null,
      directBenchmarkOnly: true,
      performanceWeight: 0.65,
    };

    const solved = solveWorkload(models, plans, presets, query);
    const singlePolicy = buildRoutingPolicy({
      query,
      mode: 'single',
      singleCandidate: solved.recommended,
      generatedAt: '2026-12-20T00:00:00Z',
    });
    assert.ok(singlePolicy, 'single routing policy must be built');
    const parsedSingle: Schema.RoutingPolicy = Schema.RoutingPolicySchema.parse(
      JSON.parse(JSON.stringify(singlePolicy))
    );
    const typesSingle: Types.RoutingPolicy = parsedSingle;
    const schemaSingle: Schema.RoutingPolicy = typesSingle;
    assert.equal(schemaSingle.workload.useOffPeakPricing, false);

    const routing = evaluateTwoTierRouting(models, plans, presets, {
      workload: query,
      primaryModelId: 'anthropic-claude-haiku-5-5',
      fallbackModelId: 'anthropic-claude-fable-5-2',
      primaryTrafficRatio: 0.8,
    });
    const twoTierPolicy = buildRoutingPolicy({
      query,
      mode: 'two-tier',
      twoTierResult: routing,
      generatedAt: '2026-12-20T00:00:00Z',
    });
    assert.ok(twoTierPolicy, 'two-tier routing policy must be built');
    const parsedTwoTier: Types.RoutingPolicy = Schema.RoutingPolicySchema.parse(
      JSON.parse(JSON.stringify(twoTierPolicy))
    );
    assert.equal(parsedTwoTier.mode, 'two-tier');
    assert.notEqual(parsedTwoTier.fallback, null);

    const textPresets = presets.filter((p) => p.modality === 'text');
    const workloads: PortfolioWorkloadInput[] = textPresets.slice(0, 3).map((p, idx) => ({
      id: `wl-${idx + 1}-${p.id}`,
      label: p.label,
      presetId: p.id,
      inputTokens: p.inputTokens,
      cachedInputTokens: p.cachedInputTokens,
      outputTokens: p.outputTokens,
      monthlyRuns: p.runsPerMonthHeavy,
      useBatchDiscount: false,
      minScore: 70,
      directBenchmarkOnly: false,
      weight: idx === 0 ? 2 : 1,
    }));
    const portfolioResult = solvePortfolio(models, plans, presets, {
      workloads,
      objective: 'min-cost',
      sharedMonthlyBudgetUsd: null,
    });
    const portfolioPolicy = buildRoutingPolicy({
      query: createDefaultOptimizerQuery(codingPreset),
      mode: 'portfolio',
      portfolioResult,
      generatedAt: '2026-12-20T00:00:00Z',
    });
    assert.ok(portfolioPolicy, 'portfolio routing policy must be built');
    const parsedPortfolio: Types.RoutingPolicy = Schema.RoutingPolicySchema.parse(
      JSON.parse(JSON.stringify(portfolioPolicy))
    );
    assert.ok(parsedPortfolio.portfolio);
    assert.equal(typeof parsedPortfolio.portfolio.totalMonthlyApiUsd, 'number');
    assert.ok(parsedPortfolio.portfolio.totalMonthlyApiUsd > 0);

    const withoutOptionalWorkloadDefault: Record<string, unknown> = {
      ...parsedSingle,
      workload: Object.fromEntries(
        Object.entries(parsedSingle.workload).filter(([k]) => k !== 'useOffPeakPricing')
      ),
    };
    const defaulted = Schema.RoutingPolicySchema.parse(withoutOptionalWorkloadDefault);
    const defaultedTypes: Types.RoutingPolicy = defaulted;
    assert.equal(defaultedTypes.workload.useOffPeakPricing, false);
  });
});
