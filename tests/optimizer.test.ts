import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  ModelsDatasetSchema,
  PlansDatasetSchema,
  TaskPresetsDatasetSchema,
  RoutingPolicySchema,
} from '../shared/schema.ts';
import { comparePortfolioAgainstPlans } from '../shared/calculator.ts';
import { computeValueRateScore } from '../shared/pricing.ts';
import {
  buildRoutingPolicy,
  compareAgainstPlans,
  createDefaultOptimizerQuery,
  evaluateTwoTierRouting,
  meetsProvenanceTier,
  parseOptimizerStateFromQuery,
  selectCheapestIncludedModelForPreset,
  selectReferencePlanComparison,
  serializeOptimizerStateToQuery,
  solvePortfolio,
  solveWorkload,
  type OptimizerModelInput,
  type OptimizerQuery,
  type PortfolioWorkloadInput,
} from '../shared/optimizer.ts';
import {
  projectOptimizerModels,
  projectOptimizerPlans,
  projectTaskPresets,
} from '../apps/web/src/lib/island-props.ts';

const models = ModelsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/models.json'), 'utf-8'))
);
const plans = PlansDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/plans.json'), 'utf-8'))
);
const presets = TaskPresetsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/task-presets.json'), 'utf-8'))
);
const codingPreset = presets.find((p) => p.id === 'coding')!;

describe('client-side constraint solver', () => {
  it('selects deepseek-v4.1-flash ($6.30/mo at 1,500 runs) for direct coding >= 75 over fallback-only meta-muse-ember-1.1', () => {
    const query: OptimizerQuery = {
      presetId: 'coding',
      inputTokens: codingPreset.inputTokens,
      cachedInputTokens: codingPreset.cachedInputTokens,
      outputTokens: codingPreset.outputTokens,
      monthlyRuns: 1500,
      useBatchDiscount: false,
      objective: 'min-cost',
      minScore: 75,
      maxMonthlyBudgetUsd: null,
      directBenchmarkOnly: true,
    };

    const result = solveWorkload(models, plans, presets, query);
    assert.ok(result.recommended, 'expected a qualifying model');
    assert.equal(result.recommended.model.id, 'deepseek-v4.1-flash');
    assert.equal(Number(result.recommended.monthlyApiUsd.toFixed(2)), 6.3);
    assert.equal(result.recommended.usedGeneralFallback, false);
    assert.ok(result.recommended.benchmarkScore !== null && result.recommended.benchmarkScore >= 75);

    // Verify meta-muse-ember-1.1 is explicitly excluded due to general-fallback
    const metaExcluded = result.excluded.find((e) => e.model.id === 'meta-muse-ember-1.1');
    assert.ok(metaExcluded, 'expected meta-muse-ember-1.1 to be in excluded list');
    assert.ok(metaExcluded.reasons.includes('general-fallback'));
  });

  it('selects anthropic-claude-haiku-5-5 ($2.19/mo) for $5/mo cap at 1,500 coding runs with direct benchmarks only', () => {
    const query: OptimizerQuery = {
      presetId: 'coding',
      inputTokens: codingPreset.inputTokens,
      cachedInputTokens: codingPreset.cachedInputTokens,
      outputTokens: codingPreset.outputTokens,
      monthlyRuns: 1500,
      useBatchDiscount: false,
      objective: 'max-quality',
      minScore: null,
      maxMonthlyBudgetUsd: 5,
      directBenchmarkOnly: true,
    };

    const result = solveWorkload(models, plans, presets, query);
    assert.ok(result.recommended, 'expected a qualifying model under $5/mo');
    assert.equal(result.recommended.model.id, 'anthropic-claude-haiku-5-5');
    assert.equal(Number(result.recommended.monthlyApiUsd.toFixed(2)), 2.19);
    assert.equal(result.recommended.usedGeneralFallback, false);
    assert.ok(
      result.recommended.marginBelowBudgetUsd !== null &&
        Math.abs(result.recommended.marginBelowBudgetUsd - 2.81) < 0.01
    );
    assert.ok(result.planComparisons.length > 0);
  });

  it('excludes general-fallback models in strict direct mode vs allows them when relaxed', () => {
    const strictQuery: OptimizerQuery = {
      presetId: 'coding',
      inputTokens: codingPreset.inputTokens,
      cachedInputTokens: codingPreset.cachedInputTokens,
      outputTokens: codingPreset.outputTokens,
      monthlyRuns: 1500,
      useBatchDiscount: false,
      objective: 'max-quality',
      minScore: null,
      maxMonthlyBudgetUsd: 5,
      directBenchmarkOnly: true,
    };
    const relaxedQuery: OptimizerQuery = { ...strictQuery, directBenchmarkOnly: false };

    const strictRes = solveWorkload(models, plans, presets, strictQuery);
    const relaxedRes = solveWorkload(models, plans, presets, relaxedQuery);

    assert.equal(strictRes.recommended?.model.id, 'anthropic-claude-haiku-5-5');
    // After Epoch AI benchmark refresh (haiku-5-5 coding 71.9 > mistral-5-flash general 71.6), the direct model stays optimal even when fallback is allowed.
    assert.equal(relaxedRes.recommended?.model.id, 'anthropic-claude-haiku-5-5');
    assert.equal(relaxedRes.recommended?.usedGeneralFallback, false);
  });

  it('parameterizes composite scoring weights with 65/35 default backward compatibility', () => {
    const defaultScore = computeValueRateScore(80, 0.01, 15200);
    const explicitDefault = computeValueRateScore(80, 0.01, 15200, {
      performanceWeight: 0.65,
      costWeight: 0.35,
    });
    assert.equal(defaultScore, explicitDefault);

    const perfHeavy = solveWorkload(models, plans, presets, {
      presetId: 'coding',
      inputTokens: codingPreset.inputTokens,
      cachedInputTokens: codingPreset.cachedInputTokens,
      outputTokens: codingPreset.outputTokens,
      monthlyRuns: 1500,
      useBatchDiscount: false,
      objective: 'composite',
      minScore: null,
      maxMonthlyBudgetUsd: null,
      directBenchmarkOnly: true,
      performanceWeight: 0.95,
    });
    const costHeavy = solveWorkload(models, plans, presets, {
      presetId: 'coding',
      inputTokens: codingPreset.inputTokens,
      cachedInputTokens: codingPreset.cachedInputTokens,
      outputTokens: codingPreset.outputTokens,
      monthlyRuns: 1500,
      useBatchDiscount: false,
      objective: 'composite',
      minScore: null,
      maxMonthlyBudgetUsd: null,
      directBenchmarkOnly: true,
      performanceWeight: 0.15,
    });

    assert.ok(perfHeavy.recommended && costHeavy.recommended);
    assert.notEqual(perfHeavy.recommended.model.id, costHeavy.recommended.model.id);
    assert.ok(
      perfHeavy.recommended.benchmarkScore !== null &&
        costHeavy.recommended.benchmarkScore !== null &&
        perfHeavy.recommended.benchmarkScore >= costHeavy.recommended.benchmarkScore
    );
    assert.ok(costHeavy.recommended.monthlyApiUsd <= perfHeavy.recommended.monthlyApiUsd);
  });

  it('shifts model rankings under a high-output custom token profile and applies batch API discount', () => {
    const baseRes = solveWorkload(models, plans, presets, {
      presetId: 'coding',
      inputTokens: codingPreset.inputTokens,
      cachedInputTokens: codingPreset.cachedInputTokens,
      outputTokens: codingPreset.outputTokens,
      monthlyRuns: 1500,
      useBatchDiscount: false,
      objective: 'composite',
      minScore: null,
      maxMonthlyBudgetUsd: null,
      directBenchmarkOnly: false,
    });

    const highOutputRes = solveWorkload(models, plans, presets, {
      presetId: 'coding',
      inputTokens: 2000,
      cachedInputTokens: 0,
      outputTokens: 12000,
      monthlyRuns: 1500,
      useBatchDiscount: false,
      objective: 'composite',
      minScore: null,
      maxMonthlyBudgetUsd: null,
      directBenchmarkOnly: false,
    });

    // At least some models change rank under a high-output workload
    let shiftedRanks = 0;
    const baseIndex = new Map(baseRes.feasible.map((r, i) => [r.model.id, i]));
    highOutputRes.feasible.forEach((r, i) => {
      if (baseIndex.get(r.model.id) !== i) shiftedRanks += 1;
    });
    assert.ok(shiftedRanks >= 5, `expected multiple rank shifts, got ${shiftedRanks}`);

    // Batch API discount halves cost for anthropic-claude-haiku-5-5 (batchDiscountPercent=50)
    const batchRes = solveWorkload(models, plans, presets, {
      presetId: 'coding',
      inputTokens: codingPreset.inputTokens,
      cachedInputTokens: codingPreset.cachedInputTokens,
      outputTokens: codingPreset.outputTokens,
      monthlyRuns: 1500,
      useBatchDiscount: true,
      objective: 'max-quality',
      minScore: null,
      maxMonthlyBudgetUsd: 5,
      directBenchmarkOnly: true,
    });
    const haikuBatch = batchRes.feasible.find((f) => f.model.id === 'anthropic-claude-haiku-5-5');
    assert.ok(haikuBatch);
    assert.equal(haikuBatch.batchDiscountAppliedPercent, 50);
    assert.equal(Number(haikuBatch.monthlyApiUsd.toFixed(4)), 1.095);
  });

  it('produces infeasibility diagnostic identifying closest candidate and eliminating constraint', () => {
    const infeasibleBudget = solveWorkload(models, plans, presets, {
      presetId: 'coding',
      inputTokens: codingPreset.inputTokens,
      cachedInputTokens: codingPreset.cachedInputTokens,
      outputTokens: codingPreset.outputTokens,
      monthlyRuns: 1500,
      useBatchDiscount: false,
      objective: 'max-quality',
      minScore: 90,
      maxMonthlyBudgetUsd: 1,
      directBenchmarkOnly: true,
    });

    assert.equal(infeasibleBudget.feasible.length, 0);
    assert.equal(infeasibleBudget.recommended, null);
    assert.ok(infeasibleBudget.infeasibility);
    assert.ok(infeasibleBudget.infeasibility.closestCandidate);
    assert.ok(infeasibleBudget.infeasibility.primaryEliminatingConstraint);
    assert.ok(infeasibleBudget.infeasibility.summary.length > 0);
  });

  it('executes in well under 50ms for the full active catalog', () => {
    const start = performance.now();
    solveWorkload(models, plans, presets, {
      presetId: 'coding',
      inputTokens: codingPreset.inputTokens,
      cachedInputTokens: codingPreset.cachedInputTokens,
      outputTokens: codingPreset.outputTokens,
      monthlyRuns: 1500,
      useBatchDiscount: false,
      objective: 'min-cost',
      minScore: 75,
      maxMonthlyBudgetUsd: null,
      directBenchmarkOnly: true,
    });
    const elapsedMs = performance.now() - start;
    assert.ok(elapsedMs < 50, `expected <50ms, took ${elapsedMs.toFixed(2)}ms`);
  });
});

describe('two-tier routing optimizer & policy export', () => {
  it('computes 79.0% savings ($134.09/mo saved) for 80/20 split of haiku-5-5 and fable-5-2', () => {
    const routing = evaluateTwoTierRouting(models, plans, presets, {
      workload: {
        presetId: 'coding',
        inputTokens: codingPreset.inputTokens,
        cachedInputTokens: codingPreset.cachedInputTokens,
        outputTokens: codingPreset.outputTokens,
        monthlyRuns: 1500,
        useBatchDiscount: false,
      },
      primaryModelId: 'anthropic-claude-haiku-5-5',
      fallbackModelId: 'anthropic-claude-fable-5-2',
      primaryTrafficRatio: 0.8,
    });

    assert.ok(routing);
    assert.equal(Number(routing.primaryMonthlyUsd!.toFixed(2)), 2.19);
    assert.equal(Number(routing.fallbackMonthlyUsd!.toFixed(2)), 169.8);
    assert.equal(Number(routing.blendedMonthlyUsd!.toFixed(2)), 35.71);
    assert.equal(Number(routing.savingsUsd!.toFixed(2)), 134.09);
    assert.equal(Number(routing.savingsPercent!.toFixed(1)), 79.0);
    assert.ok(routing.planComparisons.length > 0);
  });

  it('exports single-model and two-tier routing policies that validate against RoutingPolicySchema', () => {
    const query: OptimizerQuery = {
      presetId: 'coding',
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
    assert.ok(singlePolicy);
    const singleParsed = RoutingPolicySchema.safeParse(JSON.parse(JSON.stringify(singlePolicy)));
    assert.equal(singleParsed.success, true);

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
    assert.ok(twoTierPolicy);
    const twoTierParsed = RoutingPolicySchema.safeParse(JSON.parse(JSON.stringify(twoTierPolicy)));
    assert.equal(twoTierParsed.success, true);
    assert.equal(twoTierPolicy.summary.savingsPercent, 78.97);
  });

  it('round-trips optimizer and two-tier routing state through URL query params', () => {
    const serialized = serializeOptimizerStateToQuery({
      query: {
        presetId: 'coding',
        inputTokens: 10000,
        cachedInputTokens: 4000,
        outputTokens: 2500,
        monthlyRuns: 2000,
        useBatchDiscount: true,
        objective: 'max-quality',
        minScore: 70,
        maxMonthlyBudgetUsd: 12.5,
        directBenchmarkOnly: true,
        performanceWeight: 0.8,
      },
      routingEnabled: true,
      primaryModelId: 'anthropic-claude-haiku-5-5',
      fallbackModelId: 'anthropic-claude-fable-5-2',
      primaryTrafficRatio: 0.8,
    });

    const parsed = parseOptimizerStateFromQuery(`?${serialized}`, presets);
    assert.equal(parsed.query.presetId, 'coding');
    assert.equal(parsed.query.inputTokens, 10000);
    assert.equal(parsed.query.cachedInputTokens, 4000);
    assert.equal(parsed.query.outputTokens, 2500);
    assert.equal(parsed.query.monthlyRuns, 2000);
    assert.equal(parsed.query.useBatchDiscount, true);
    assert.equal(parsed.query.objective, 'max-quality');
    assert.equal(parsed.query.minScore, 70);
    assert.equal(parsed.query.maxMonthlyBudgetUsd, 12.5);
    assert.equal(parsed.query.directBenchmarkOnly, true);
    assert.equal(parsed.query.performanceWeight, 0.8);
    assert.equal(parsed.routingEnabled, true);
    assert.equal(parsed.primaryModelId, 'anthropic-claude-haiku-5-5');
    assert.equal(parsed.fallbackModelId, 'anthropic-claude-fable-5-2');
    assert.equal(parsed.primaryTrafficRatio, 0.8);
  });
});

function makeSyntheticModel(overrides: Partial<OptimizerModelInput> & { id: string }): OptimizerModelInput {
  return {
    id: overrides.id,
    apiModelId: overrides.apiModelId ?? `synthetic/${overrides.id}`,
    name: overrides.name ?? overrides.id,
    provider: overrides.provider ?? 'OpenAI',
    modality: overrides.modality ?? 'text',
    status: overrides.status ?? 'active',
    performanceTier: overrides.performanceTier ?? 'balanced',
    contextWindow: overrides.contextWindow !== undefined ? overrides.contextWindow : 128_000,
    maxOutputTokens: overrides.maxOutputTokens !== undefined ? overrides.maxOutputTokens : 16_000,
    benchmarks: overrides.benchmarks ?? { general: 80, coding: 82, reasoning: 78 },
    officialPricing: overrides.officialPricing ?? {
      inputPer1M: 1,
      cachedInputPer1M: 0.5,
      outputPer1M: 4,
      longContextThreshold: null,
      longContextInputPer1M: null,
      longContextCachedInputPer1M: null,
      longContextOutputPer1M: null,
      batchDiscountPercent: null,
    },
  };
}

describe('non-text presets, token limits, long-context disclosures, and island prop projections', () => {
  it('prices audio-transcription, image-generation, and video-generation presets natively, ranks by monthlyApiUsd, and supports batch discount', () => {
    const syntheticNonTextModels: OptimizerModelInput[] = [
      makeSyntheticModel({
        id: 'audio-expensive',
        name: 'Audio Pro',
        modality: 'audio',
        benchmarks: { general: null, coding: null, reasoning: null },
        officialPricing: {
          inputPer1M: null,
          cachedInputPer1M: null,
          outputPer1M: null,
          longContextThreshold: null,
          longContextInputPer1M: null,
          longContextCachedInputPer1M: null,
          longContextOutputPer1M: null,
          batchDiscountPercent: 50,
          nativePricing: {
            unit: 'per_audio_minute',
            rateUsd: 0.01,
            tierQualifier: 'Standard',
            sourceUrl: 'https://example.com/audio-pro',
          },
        },
      }),
      makeSyntheticModel({
        id: 'audio-cheap',
        name: 'Audio Lite',
        modality: 'audio',
        benchmarks: { general: null, coding: null, reasoning: null },
        officialPricing: {
          inputPer1M: null,
          cachedInputPer1M: null,
          outputPer1M: null,
          longContextThreshold: null,
          longContextInputPer1M: null,
          longContextCachedInputPer1M: null,
          longContextOutputPer1M: null,
          batchDiscountPercent: null,
          nativePricing: {
            unit: 'per_audio_minute',
            rateUsd: 0.006,
            tierQualifier: 'Standard',
            sourceUrl: 'https://example.com/audio-lite',
          },
        },
      }),
      makeSyntheticModel({
        id: 'image-std',
        name: 'Image Gen',
        modality: 'image',
        benchmarks: { general: null, coding: null, reasoning: null },
        officialPricing: {
          inputPer1M: null,
          cachedInputPer1M: null,
          outputPer1M: null,
          longContextThreshold: null,
          longContextInputPer1M: null,
          longContextCachedInputPer1M: null,
          longContextOutputPer1M: null,
          batchDiscountPercent: null,
          nativePricing: {
            unit: 'per_image',
            rateUsd: 0.04,
            tierQualifier: '1024x1024',
            sourceUrl: 'https://example.com/image',
          },
        },
      }),
      makeSyntheticModel({
        id: 'video-std',
        name: 'Video Gen',
        modality: 'video',
        benchmarks: { general: null, coding: null, reasoning: null },
        officialPricing: {
          inputPer1M: null,
          cachedInputPer1M: null,
          outputPer1M: null,
          longContextThreshold: null,
          longContextInputPer1M: null,
          longContextCachedInputPer1M: null,
          longContextOutputPer1M: null,
          batchDiscountPercent: null,
          nativePricing: {
            unit: 'per_video_second',
            rateUsd: 0.15,
            tierQualifier: '720p',
            sourceUrl: 'https://example.com/video',
          },
        },
      }),
    ];

    // Audio standard: audio-cheap ($0.06/task * 100 = $6) beats audio-expensive ($0.10/task * 100 = $10)
    const audioQuery: OptimizerQuery = {
      presetId: 'audio-transcription',
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      monthlyRuns: 100,
      useBatchDiscount: false,
      objective: 'min-cost',
      minScore: 75,
      maxMonthlyBudgetUsd: null,
      directBenchmarkOnly: true,
    };
    const audioRes = solveWorkload(syntheticNonTextModels, plans, presets, audioQuery);
    assert.equal(audioRes.feasible.length, 2);
    assert.equal(audioRes.recommended?.model.id, 'audio-cheap');
    assert.equal(Number(audioRes.recommended!.costPerTaskUsd.toFixed(4)), 0.06);
    assert.equal(Number(audioRes.recommended!.monthlyApiUsd.toFixed(2)), 6);
    assert.equal(audioRes.recommended!.benchmarkScore, null);
    assert.equal(audioRes.recommended!.benchmarkMetric, null);
    assert.equal(audioRes.recommended!.appliedLongContext, false);
    assert.equal(audioRes.recommended!.longContextRatesUndisclosed, false);

    // RoutingPolicySchema validates single-model non-text policy with null benchmarkScore/benchmarkMetric
    const audioPolicy = buildRoutingPolicy({
      query: audioQuery,
      mode: 'single',
      singleCandidate: audioRes.recommended,
      generatedAt: '2026-12-22T00:00:00Z',
    });
    assert.ok(audioPolicy);
    assert.equal(RoutingPolicySchema.safeParse(audioPolicy).success, true);
    assert.equal(audioPolicy.primary.benchmarkScore, null);
    assert.equal(audioPolicy.primary.benchmarkMetric, null);

    // Audio batch: audio-expensive with 50% batch discount ($0.05/task * 100 = $5) beats audio-cheap ($6)
    const audioBatchRes = solveWorkload(syntheticNonTextModels, plans, presets, {
      ...audioQuery,
      useBatchDiscount: true,
    });
    assert.equal(audioBatchRes.recommended?.model.id, 'audio-expensive');
    assert.equal(audioBatchRes.recommended?.batchDiscountAppliedPercent, 50);
    assert.equal(Number(audioBatchRes.recommended!.monthlyApiUsd.toFixed(2)), 5);

    // Image generation: 4 images * $0.04 = $0.16/task * 50 = $8/mo
    const imageRes = solveWorkload(syntheticNonTextModels, plans, presets, {
      ...audioQuery,
      presetId: 'image-generation',
      monthlyRuns: 50,
    });
    assert.equal(imageRes.feasible.length, 1);
    assert.equal(imageRes.recommended?.model.id, 'image-std');
    assert.equal(Number(imageRes.recommended!.costPerTaskUsd.toFixed(4)), 0.16);
    assert.equal(Number(imageRes.recommended!.monthlyApiUsd.toFixed(2)), 8);

    // Video generation: 10s * $0.15 = $1.50/task * 20 = $30/mo
    const videoRes = solveWorkload(syntheticNonTextModels, plans, presets, {
      ...audioQuery,
      presetId: 'video-generation',
      monthlyRuns: 20,
    });
    assert.equal(videoRes.feasible.length, 1);
    assert.equal(videoRes.recommended?.model.id, 'video-std');
    assert.equal(Number(videoRes.recommended!.costPerTaskUsd.toFixed(4)), 1.5);
    assert.equal(Number(videoRes.recommended!.monthlyApiUsd.toFixed(2)), 30);

    // Zero priced models for a non-text preset returns missing-pricing infeasibility diagnostic
    const unpricedAudio = [
      makeSyntheticModel({
        id: 'audio-unpriced',
        modality: 'audio',
        benchmarks: { general: null, coding: null, reasoning: null },
        officialPricing: {
          inputPer1M: null,
          cachedInputPer1M: null,
          outputPer1M: null,
          longContextThreshold: null,
          longContextInputPer1M: null,
          longContextCachedInputPer1M: null,
          longContextOutputPer1M: null,
          batchDiscountPercent: null,
        },
      }),
    ];
    const unpricedRes = solveWorkload(unpricedAudio, plans, presets, audioQuery);
    assert.equal(unpricedRes.feasible.length, 0);
    assert.equal(unpricedRes.infeasibility?.primaryEliminatingConstraint, 'missing-pricing');
    assert.equal(unpricedRes.infeasibility?.countsByReason['missing-pricing'], 1);
  });

  it('enforces contextWindow and maxOutputTokens in solveWorkload and evaluateTwoTierRouting without excluding null limits', () => {
    const limitModels: OptimizerModelInput[] = [
      makeSyntheticModel({
        id: 'small-ctx',
        name: 'Small Context',
        contextWindow: 100_000,
        maxOutputTokens: 16_000,
        benchmarks: { general: 90, coding: 90, reasoning: 90 },
        officialPricing: {
          inputPer1M: 0.5,
          cachedInputPer1M: 0.25,
          outputPer1M: 2,
          longContextThreshold: null,
          longContextInputPer1M: null,
          longContextCachedInputPer1M: null,
          longContextOutputPer1M: null,
          batchDiscountPercent: null,
        },
      }),
      makeSyntheticModel({
        id: 'small-out',
        name: 'Small Output',
        contextWindow: 1_000_000,
        maxOutputTokens: 8_000,
        benchmarks: { general: 88, coding: 88, reasoning: 88 },
      }),
      makeSyntheticModel({
        id: 'null-limits',
        name: 'Null Limits',
        contextWindow: null,
        maxOutputTokens: null,
        benchmarks: { general: 80, coding: 80, reasoning: 80 },
      }),
      makeSyntheticModel({
        id: 'large-ok',
        name: 'Large OK',
        contextWindow: 1_000_000,
        maxOutputTokens: 128_000,
        benchmarks: { general: 85, coding: 85, reasoning: 85 },
      }),
    ];

    const heavyQuery: OptimizerQuery = {
      presetId: 'coding',
      inputTokens: 150_000,
      cachedInputTokens: 0,
      outputTokens: 32_000,
      monthlyRuns: 100,
      useBatchDiscount: false,
      objective: 'min-cost',
      minScore: null,
      maxMonthlyBudgetUsd: null,
      directBenchmarkOnly: true,
    };

    const res = solveWorkload(limitModels, plans, presets, heavyQuery);
    const feasibleIds = res.feasible.map((f) => f.model.id).sort();
    assert.deepEqual(feasibleIds, ['large-ok', 'null-limits']);

    const smallCtxEx = res.excluded.find((e) => e.model.id === 'small-ctx');
    assert.ok(smallCtxEx);
    assert.ok(smallCtxEx.reasons.includes('exceeds-context-window'));
    assert.ok(smallCtxEx.reasons.includes('exceeds-max-output'));

    const smallOutEx = res.excluded.find((e) => e.model.id === 'small-out');
    assert.ok(smallOutEx);
    assert.deepEqual(smallOutEx.reasons, ['exceeds-max-output']);

    // Infeasibility diagnostic reports context-window / max-output clearly in Korean
    const allExcludedCtx = solveWorkload([limitModels[0]], plans, presets, {
      ...heavyQuery,
      outputTokens: 4_000,
    });
    assert.equal(allExcludedCtx.feasible.length, 0);
    assert.equal(allExcludedCtx.infeasibility?.primaryEliminatingConstraint, 'exceeds-context-window');
    assert.ok(allExcludedCtx.infeasibility?.summary.includes('컨텍스트'));

    const allExcludedOut = solveWorkload([limitModels[1]], plans, presets, heavyQuery);
    assert.equal(allExcludedOut.feasible.length, 0);
    assert.equal(allExcludedOut.infeasibility?.primaryEliminatingConstraint, 'exceeds-max-output');
    assert.ok(allExcludedOut.infeasibility?.summary.includes('출력 토큰'));

    // Two-tier routing flags violations and withholds blended cost & policy
    const routingViolation = evaluateTwoTierRouting(limitModels, plans, presets, {
      workload: heavyQuery,
      primaryModelId: 'small-out',
      fallbackModelId: 'large-ok',
      primaryTrafficRatio: 0.8,
    });
    assert.ok(routingViolation);
    assert.equal(routingViolation.primaryExceedsMaxOutput, true);
    assert.equal(routingViolation.primaryExceedsContextWindow, false);
    assert.equal(routingViolation.fallbackExceedsMaxOutput, false);
    assert.equal(routingViolation.fallbackExceedsContextWindow, false);
    assert.equal(routingViolation.hasLimitViolation, true);
    assert.equal(routingViolation.blendedCostPerTaskUsd, null);
    assert.equal(routingViolation.blendedMonthlyUsd, null);
    assert.equal(routingViolation.savingsUsd, null);
    assert.equal(routingViolation.savingsPercent, null);
    assert.deepEqual(routingViolation.planComparisons, []);

    const withheldPolicy = buildRoutingPolicy({
      query: heavyQuery,
      mode: 'two-tier',
      twoTierResult: routingViolation,
      generatedAt: '2026-12-22T00:00:00Z',
    });
    assert.equal(withheldPolicy, null);
  });

  it('surfaces disclosed and undisclosed long-context surcharge flags on EvaluatedModel and TwoTierRoutingResult', () => {
    const longCtxModels: OptimizerModelInput[] = [
      makeSyntheticModel({
        id: 'lc-disclosed',
        name: 'LongCtx Disclosed',
        contextWindow: 1_000_000,
        maxOutputTokens: 64_000,
        benchmarks: { general: 85, coding: 85, reasoning: 85 },
        officialPricing: {
          inputPer1M: 1,
          cachedInputPer1M: 0.5,
          outputPer1M: 4,
          longContextThreshold: 200_000,
          longContextInputPer1M: 2,
          longContextCachedInputPer1M: 1,
          longContextOutputPer1M: 8,
          batchDiscountPercent: null,
        },
      }),
      makeSyntheticModel({
        id: 'lc-undisclosed',
        name: 'LongCtx Undisclosed',
        contextWindow: 1_000_000,
        maxOutputTokens: 64_000,
        benchmarks: { general: 85, coding: 85, reasoning: 85 },
        officialPricing: {
          inputPer1M: 1,
          cachedInputPer1M: 0.5,
          outputPer1M: 4,
          longContextThreshold: 200_000,
          longContextInputPer1M: null,
          longContextCachedInputPer1M: null,
          longContextOutputPer1M: null,
          batchDiscountPercent: null,
        },
      }),
    ];

    const longPromptQuery: OptimizerQuery = {
      presetId: 'coding',
      inputTokens: 250_000,
      cachedInputTokens: 50_000,
      outputTokens: 2_000,
      monthlyRuns: 10,
      useBatchDiscount: false,
      objective: 'min-cost',
      minScore: null,
      maxMonthlyBudgetUsd: null,
      directBenchmarkOnly: true,
    };

    const res = solveWorkload(longCtxModels, plans, presets, longPromptQuery);
    const disclosed = res.feasible.find((f) => f.model.id === 'lc-disclosed')!;
    const undisclosed = res.feasible.find((f) => f.model.id === 'lc-undisclosed')!;

    assert.equal(disclosed.appliedLongContext, true);
    assert.equal(disclosed.longContextRatesUndisclosed, false);
    // (250k * $2 + 50k * $1 + 2k * $8) / 1M = (500k + 50k + 16k) / 1M = $0.566
    assert.equal(Number(disclosed.costPerTaskUsd.toFixed(6)), 0.566);

    assert.equal(undisclosed.appliedLongContext, false);
    assert.equal(undisclosed.longContextRatesUndisclosed, true);
    // Base rate fallback: (250k * $1 + 50k * $0.5 + 2k * $4) / 1M = $0.283
    assert.equal(Number(undisclosed.costPerTaskUsd.toFixed(6)), 0.283);

    const routing = evaluateTwoTierRouting(longCtxModels, plans, presets, {
      workload: longPromptQuery,
      primaryModelId: 'lc-undisclosed',
      fallbackModelId: 'lc-disclosed',
      primaryTrafficRatio: 0.8,
    });
    assert.ok(routing);
    assert.equal(routing.hasLimitViolation, false);
    assert.equal(routing.primaryAppliedLongContext, false);
    assert.equal(routing.primaryLongContextRatesUndisclosed, true);
    assert.equal(routing.fallbackAppliedLongContext, true);
    assert.equal(routing.fallbackLongContextRatesUndisclosed, false);
    assert.ok(routing.blendedMonthlyUsd !== null);
  });

  it('produces identical solveWorkload and evaluateTwoTierRouting outputs with projectOptimizerModels and projectOptimizerPlans', () => {
    const projectedModels = projectOptimizerModels(models);
    const projectedPlans = projectOptimizerPlans(plans);
    const projectedPresets = projectTaskPresets(presets);

    // Verify unused metadata fields are stripped
    for (const m of projectedModels) {
      assert.equal('summary' in m, false);
      assert.equal('highlights' in m, false);
      assert.equal('sourceUrls' in m, false);
      assert.equal('pricingProvenance' in m, true);
      assert.equal('pricingSourceUrl' in (m.pricingProvenance ?? {}), false);
    }
    for (const p of projectedPlans) {
      assert.equal('sourceUrls' in p, false);
      // #107 브레키이븐 위임은 크레딧/쿼터 필드를 읽으므로 프로젝션에 포함된다
      assert.equal('quotaSummary' in p, true);
      assert.equal('overagePolicy' in p, true);
      assert.equal('monthlyCreditAllowanceUsd' in p, true);
      assert.equal('overageCreditMultiplier' in p, true);
    }

    for (const preset of presets) {
      const query: OptimizerQuery = {
        presetId: preset.id,
        inputTokens: preset.inputTokens,
        cachedInputTokens: preset.cachedInputTokens,
        outputTokens: preset.outputTokens,
        monthlyRuns: preset.runsPerMonthHeavy,
        useBatchDiscount: false,
        objective: 'min-cost',
        minScore: 75,
        maxMonthlyBudgetUsd: null,
        directBenchmarkOnly: true,
      };
      const fullRes = solveWorkload(models, plans, presets, query);
      const projRes = solveWorkload(projectedModels, projectedPlans, projectedPresets, query);

      assert.equal(projRes.recommended?.model.id, fullRes.recommended?.model.id);
      assert.deepEqual(
        projRes.feasible.map((f) => ({
          id: f.model.id,
          monthlyApiUsd: f.monthlyApiUsd,
          benchmarkScore: f.benchmarkScore,
          appliedLongContext: f.appliedLongContext,
          longContextRatesUndisclosed: f.longContextRatesUndisclosed,
          isPareto: f.isPareto,
        })),
        fullRes.feasible.map((f) => ({
          id: f.model.id,
          monthlyApiUsd: f.monthlyApiUsd,
          benchmarkScore: f.benchmarkScore,
          appliedLongContext: f.appliedLongContext,
          longContextRatesUndisclosed: f.longContextRatesUndisclosed,
          isPareto: f.isPareto,
        })),
        `projected vs full mismatch for preset ${preset.id}`
      );
      assert.deepEqual(
        projRes.planComparisons.map((c) => ({ id: c.plan.id, savings: c.apiSavingsVsPlanUsd })),
        fullRes.planComparisons.map((c) => ({ id: c.plan.id, savings: c.apiSavingsVsPlanUsd }))
      );
    }
  });
});

describe('optimizer bundle & import hygiene', () => {
  it('keeps shared/optimizer.ts free of runtime imports from shared/schema.ts or zod', () => {
    const source = readFileSync(resolve(process.cwd(), 'shared/optimizer.ts'), 'utf-8');

    const schemaImports = [...source.matchAll(/import\s+([\s\S]*?)\s+from\s+['"]\.\/schema(?:\.ts)?['"]/g)];
    assert.ok(schemaImports.length > 0, 'expected type-only import from ./schema');
    for (const match of schemaImports) {
      assert.match(
        match[0],
        /^import\s+type\s+\{/,
        `shared/optimizer.ts must use type-only imports from ./schema, found: ${match[0]}`
      );
    }

    assert.doesNotMatch(source, /from\s+['"]zod['"]/, 'shared/optimizer.ts must not import zod');
    assert.doesNotMatch(
      source,
      /\bRoutingPolicySchema\b/,
      'shared/optimizer.ts must not reference or re-export RoutingPolicySchema'
    );
  });

  it('excludes Zod runtime and shared/schema.ts definitions from built WorkloadOptimizer and client bundles (when dist/ is present)', (t) => {
    const astroAssetsDir = resolve(process.cwd(), 'dist/_astro');
    if (!existsSync(astroAssetsDir)) {
      t.skip('dist/_astro has not been built yet (runs after npm run build)');
      return;
    }

    const jsFiles = readdirSync(astroAssetsDir).filter((file) => file.endsWith('.js'));
    const optimizerChunk = jsFiles.find((file) => /^(?:WorkloadOptimizer|CalculatorHub)\..+\.js$/.test(file));
    assert.ok(optimizerChunk, 'expected built dist/_astro/WorkloadOptimizer.*.js or CalculatorHub.*.js chunk');

    const optimizerPath = resolve(astroAssetsDir, optimizerChunk);
    const optimizerSize = statSync(optimizerPath).size;
    assert.ok(
      optimizerSize < 90_000,
      `expected ${optimizerChunk} to stay under 90 KB without Zod, got ${optimizerSize} bytes`
    );

    const forbiddenMarkers = [
      'ZodError',
      'invalid_type',
      'too_small',
      'performanceWeight + costWeight must equal 1',
      'fallback must be null when mode is single',
    ];

    for (const file of jsFiles) {
      const content = readFileSync(resolve(astroAssetsDir, file), 'utf-8');
      for (const marker of forbiddenMarkers) {
        assert.equal(
          content.includes(marker),
          false,
          `client bundle dist/_astro/${file} unexpectedly contains Zod/schema marker "${marker}"`
        );
      }
    }
  });

  it('keeps WorkloadOptimizer.tsx free of static runtime imports from shared/router-export.ts', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'apps/web/src/components/WorkloadOptimizer.tsx'),
      'utf-8'
    );

    assert.match(
      source,
      /from\s+['"](?:\.\.\/)+shared\/router-export-formats(?:\.ts)?['"]/,
      'WorkloadOptimizer.tsx should import format metadata from shared/router-export-formats'
    );
    assert.match(
      source,
      /import\(\s*['"](?:\.\.\/)+shared\/router-export(?:\.ts)?['"]\s*\)/,
      'WorkloadOptimizer.tsx should dynamically import shared/router-export'
    );

    const staticRouterExportImports = [
      ...source.matchAll(
        /import\s+([^;]*?)\s+from\s+['"](?:\.\.\/)+shared\/router-export(?:\.ts)?['"]/g
      ),
    ];
    for (const match of staticRouterExportImports) {
      assert.match(
        match[0],
        /^import\s+type\s+\{/,
        `WorkloadOptimizer.tsx must only use type-only static imports from shared/router-export, found: ${match[0]}`
      );
    }
  });

  it('excludes router export serializers from built WorkloadOptimizer chunk and emits them in a lazy chunk (when dist/ is present)', (t) => {
    const astroAssetsDir = resolve(process.cwd(), 'dist/_astro');
    if (!existsSync(astroAssetsDir)) {
      t.skip('dist/_astro has not been built yet (runs after npm run build)');
      return;
    }

    const jsFiles = readdirSync(astroAssetsDir).filter((file) => file.endsWith('.js'));
    const optimizerChunk = jsFiles.find((file) => /^(?:WorkloadOptimizer|CalculatorHub)\..+\.js$/.test(file));
    assert.ok(optimizerChunk, 'expected built dist/_astro/WorkloadOptimizer.*.js or CalculatorHub.*.js chunk');

    const optimizerPath = resolve(astroAssetsDir, optimizerChunk);
    const optimizerSize = statSync(optimizerPath).size;
    const optimizerContent = readFileSync(optimizerPath, 'utf-8');

    assert.ok(
      optimizerSize < 65_000,
      `expected ${optimizerChunk} to stay below 65 KB after lazy-loading router-export, got ${optimizerSize} bytes`
    );

    const routerSerializerMarkers = [
      'LiteLLM Proxy Router Configuration',
      'simple-shuffle',
      'override_params',
      'litellm-router-',
      'openrouter-routing-',
      'portkey-config-',
    ];

    for (const marker of routerSerializerMarkers) {
      assert.equal(
        optimizerContent.includes(marker),
        false,
        `initial island bundle dist/_astro/${optimizerChunk} unexpectedly contains router serializer marker "${marker}"`
      );
    }

    const lazyRouterChunk = jsFiles.find((file) => /^router-export\..+\.js$/.test(file));
    assert.ok(lazyRouterChunk, 'expected lazy-loaded dist/_astro/router-export.*.js chunk');
    const lazyRouterPath = resolve(astroAssetsDir, lazyRouterChunk);
    const lazyRouterSize = statSync(lazyRouterPath).size;
    const lazyRouterContent = readFileSync(lazyRouterPath, 'utf-8');

    assert.ok(
      lazyRouterSize >= 4_000,
      `expected lazy ${lazyRouterChunk} to hold the extracted router serializers (~4.7 KB), got ${lazyRouterSize} bytes`
    );
    for (const marker of routerSerializerMarkers) {
      assert.equal(
        lazyRouterContent.includes(marker),
        true,
        `expected lazy chunk dist/_astro/${lazyRouterChunk} to contain "${marker}"`
      );
    }
  });
});

describe('scoped plan comparisons and breakeven pricing reuse', () => {
  it('applies top-up credit overages on claude-max and claude-ultra so subscriptionCheaper flips to false', () => {
    const claudeMax = plans.find((p) => p.id === 'claude-max');
    const claudeUltra = plans.find((p) => p.id === 'claude-ultra');
    assert.ok(claudeMax && claudeUltra, 'expected claude-max and claude-ultra in plans.json');

    const maxApiSpend = (claudeMax.monthlyCreditAllowanceUsd ?? 100) + 150.02;
    const maxComparisons = compareAgainstPlans(
      maxApiSpend,
      plans,
      'anthropic-claude-fable-5-2'
    );
    const maxEntry = maxComparisons.find((c) => c.plan.id === 'claude-max');
    assert.ok(maxEntry);
    assert.equal(maxEntry.includesPrimaryModel, true);
    assert.equal(maxEntry.capExhausted, true);
    assert.equal(maxEntry.quotaWarningType, 'credit-cap-exhausted');
    assert.ok(maxEntry.overageCostUsd > 0);
    assert.equal(
      Number(maxEntry.planMonthlyUsd.toFixed(2)),
      Number((maxEntry.baseMonthlyPriceUsd + maxEntry.overageCostUsd).toFixed(2))
    );
    assert.equal(maxEntry.subscriptionCheaper, false);
    assert.equal(Number(maxEntry.apiSavingsVsPlanUsd.toFixed(2)), 0);

    const ultraApiSpend = (claudeUltra.monthlyCreditAllowanceUsd ?? 200) + 300.01;
    const ultraComparisons = compareAgainstPlans(
      ultraApiSpend,
      plans,
      'anthropic-claude-fable-5-2'
    );
    const ultraEntry = ultraComparisons.find((c) => c.plan.id === 'claude-ultra');
    assert.ok(ultraEntry);
    assert.equal(ultraEntry.includesPrimaryModel, true);
    assert.equal(ultraEntry.capExhausted, true);
    assert.equal(ultraEntry.quotaWarningType, 'credit-cap-exhausted');
    assert.ok(ultraEntry.overageCostUsd > 0);
    assert.equal(ultraEntry.subscriptionCheaper, false);

    // Copilot credit-cap plans also include overage cost instead of flat monthlyPriceUsd
    const copilotPro = plans.find((p) => p.id === 'copilot-pro');
    if (copilotPro && copilotPro.monthlyCreditAllowanceUsd !== null) {
      const spend = copilotPro.monthlyCreditAllowanceUsd + 35;
      const copilotCmp = compareAgainstPlans(spend, [copilotPro], copilotPro.includedModelIds[0])[0];
      assert.ok(copilotCmp);
      assert.equal(copilotCmp.capExhausted, true);
      assert.equal(
        Number(copilotCmp.overageCostUsd.toFixed(2)),
        Number((35 * (copilotPro.overageCreditMultiplier ?? 1)).toFixed(2))
      );
      assert.equal(
        Number(copilotCmp.planMonthlyUsd.toFixed(2)),
        Number((copilotCmp.baseMonthlyPriceUsd + copilotCmp.overageCostUsd).toFixed(2))
      );
    }
  });

  it('applies annual billing rates when billingCycle is annual (e.g. claude-pro)', () => {
    const claudePro = plans.find((p) => p.id === 'claude-pro');
    assert.ok(claudePro && claudePro.annualMonthlyPriceUsd !== null);

    const monthlyCmp = compareAgainstPlans(
      18,
      plans,
      'anthropic-claude-fable-5-2',
      'monthly'
    ).find((c) => c.plan.id === 'claude-pro');
    const annualCmp = compareAgainstPlans(
      18,
      plans,
      'anthropic-claude-fable-5-2',
      'annual'
    ).find((c) => c.plan.id === 'claude-pro');

    assert.ok(monthlyCmp && annualCmp);
    assert.equal(monthlyCmp.usedAnnualRate, false);
    assert.equal(monthlyCmp.baseMonthlyPriceUsd, claudePro.monthlyPriceUsd);
    assert.equal(monthlyCmp.planMonthlyUsd, claudePro.monthlyPriceUsd);
    assert.equal(monthlyCmp.subscriptionCheaper, false);

    assert.equal(annualCmp.usedAnnualRate, true);
    assert.equal(annualCmp.baseMonthlyPriceUsd, claudePro.annualMonthlyPriceUsd);
    assert.equal(annualCmp.planMonthlyUsd, claudePro.annualMonthlyPriceUsd);
    assert.equal(annualCmp.subscriptionCheaper, true);
    assert.ok(annualCmp.apiSavingsVsPlanUsd < 0);
  });

  it('selects only eligible plans that include the target model and returns null when none match', () => {
    // Default coding min-cost recommends deepseek-v4.1-flash (not included in any active paid plan)
    const deepseekSolved = solveWorkload(models, plans, presets, {
      presetId: 'coding',
      inputTokens: codingPreset.inputTokens,
      cachedInputTokens: codingPreset.cachedInputTokens,
      outputTokens: codingPreset.outputTokens,
      monthlyRuns: 1500,
      useBatchDiscount: false,
      objective: 'min-cost',
      minScore: 75,
      maxMonthlyBudgetUsd: null,
      directBenchmarkOnly: true,
    });
    assert.equal(deepseekSolved.recommended?.model.id, 'deepseek-v4.1-flash');
    assert.equal(selectReferencePlanComparison(deepseekSolved.planComparisons), null);

    // mistralai-mistral-5-flash also has no active paid subscription plan
    const mistralComparisons = compareAgainstPlans(5, plans, 'mistralai-mistral-5-flash');
    assert.equal(selectReferencePlanComparison(mistralComparisons), null);

    // Default Anthropic two-tier coding route selects claude-pro instead of chatgpt-plus
    const anthropicRouting = evaluateTwoTierRouting(models, plans, presets, {
      workload: {
        presetId: 'coding',
        inputTokens: codingPreset.inputTokens,
        cachedInputTokens: codingPreset.cachedInputTokens,
        outputTokens: codingPreset.outputTokens,
        monthlyRuns: 1500,
        useBatchDiscount: false,
      },
      primaryModelId: 'anthropic-claude-haiku-5-5',
      fallbackModelId: 'anthropic-claude-fable-5-2',
      primaryTrafficRatio: 0.8,
    });
    assert.ok(anthropicRouting);
    const refPlan = selectReferencePlanComparison(anthropicRouting.planComparisons);
    assert.ok(refPlan);
    assert.equal(refPlan.plan.id, 'claude-pro');
    assert.equal(refPlan.includesPrimaryModel, true);
  });

  it('filters homepage coding quick-verdict models by referencePlan.includedModelIds and falls back to null when none are priced', () => {
    const claudePro = plans.find((p) => p.id === 'claude-pro' && p.status === 'active');
    assert.ok(claudePro);

    const cheapestIncluded = selectCheapestIncludedModelForPreset(
      models,
      claudePro,
      codingPreset
    );
    assert.ok(cheapestIncluded);
    assert.ok(
      claudePro.includedModelIds.includes(cheapestIncluded.model.id),
      `expected ${cheapestIncluded.model.id} to be included in claude-pro`
    );
    assert.notEqual(cheapestIncluded.model.id, 'qwen-qwen4-35b-a3b');

    // Synthetic plan with no priced included coding model must resolve to null
    const emptyPlan = {
      ...claudePro,
      id: 'synthetic-unpriced-plan',
      includedModelIds: ['non-existent-model-id'],
    };
    assert.equal(selectCheapestIncludedModelForPreset(models, emptyPlan, codingPreset), null);
    assert.equal(selectCheapestIncludedModelForPreset(models, null, codingPreset), null);
  });
});

describe('unified solver pricing, token limits, credit caps, and non-text cost-only mode', () => {
  it('marks zero excluded plans as subscriptionCheaper for anthropic-claude-opus-5-5 at $150/mo and computes effectiveMonthlyPlanUsd=$150 for credit-capped claude-max', () => {
    const comparisons = compareAgainstPlans(150, plans, 'anthropic-claude-opus-5-5');
    assert.ok(comparisons.length > 0);

    const excludedCheaper = comparisons.filter(
      (c) => !c.includesPrimaryModel && c.subscriptionCheaper
    );
    assert.equal(
      excludedCheaper.length,
      0,
      `expected zero excluded plans marked subscriptionCheaper, got: ${excludedCheaper.map((c) => c.plan.id).join(', ')}`
    );

    const claudeMax = comparisons.find((c) => c.plan.id === 'claude-max');
    assert.ok(claudeMax, 'expected claude-max in plan comparisons');
    assert.equal(claudeMax.includesPrimaryModel, true);
    assert.equal(claudeMax.capExhausted, true);
    assert.equal(claudeMax.overageCostUsd, 50);
    assert.equal(claudeMax.effectiveMonthlyPlanUsd, 150);
    assert.equal(claudeMax.subscriptionCheaper, false);
    assert.equal(claudeMax.apiSavingsVsPlanUsd, 0);
    assert.equal(claudeMax.quotaWarningType, 'credit-cap-exhausted');
  });

  it('excludes x-ai-grok-4-7 at 600K input tokens with exceeds-context-window and google-gemini-4-carbon/argon at 64K output tokens with exceeds-max-output', () => {
    const contextRes = solveWorkload(models, plans, presets, {
      presetId: 'coding',
      inputTokens: 600_000,
      cachedInputTokens: 0,
      outputTokens: 1_200,
      monthlyRuns: 100,
      useBatchDiscount: false,
      objective: 'min-cost',
      minScore: null,
      maxMonthlyBudgetUsd: null,
      directBenchmarkOnly: false,
    });

    const grokExcluded = contextRes.excluded.find((e) => e.model.id === 'x-ai-grok-4-7');
    assert.ok(grokExcluded, 'expected x-ai-grok-4-7 to be excluded at 600K input tokens');
    assert.ok(grokExcluded.reasons.includes('exceeds-context-window'));
    assert.equal(
      contextRes.feasible.some((f) => f.model.id === 'x-ai-grok-4-7'),
      false
    );

    const outputRes = solveWorkload(models, plans, presets, {
      presetId: 'coding',
      inputTokens: 8_000,
      cachedInputTokens: 0,
      outputTokens: 64_000,
      monthlyRuns: 100,
      useBatchDiscount: false,
      objective: 'min-cost',
      minScore: null,
      maxMonthlyBudgetUsd: null,
      directBenchmarkOnly: false,
    });

    for (const id of ['google-gemini-4-carbon', 'google-gemini-4-argon']) {
      const ex = outputRes.excluded.find((e) => e.model.id === id);
      assert.ok(ex, `expected ${id} to be excluded at 64K output tokens`);
      assert.ok(ex.reasons.includes('exceeds-max-output'));
      assert.equal(
        outputRes.feasible.some((f) => f.model.id === id),
        false
      );
    }
  });

  it('sets appliedLongContext=true at 300K prompt tokens for openai-gpt-5-6-sol, x-ai-grok-4-7, and meta-muse-ember-1.0', () => {
    const res = solveWorkload(models, plans, presets, {
      presetId: 'coding',
      inputTokens: 300_000,
      cachedInputTokens: 0,
      outputTokens: 1_200,
      monthlyRuns: 100,
      useBatchDiscount: false,
      objective: 'min-cost',
      minScore: null,
      maxMonthlyBudgetUsd: null,
      directBenchmarkOnly: false,
    });

    for (const id of ['openai-gpt-5-6-sol', 'x-ai-grok-4-7', 'meta-muse-ember-1.0']) {
      const row = res.feasible.find((f) => f.model.id === id);
      assert.ok(row, `expected ${id} to be feasible at 300K prompt tokens`);
      assert.equal(row.appliedLongContext, true, `expected appliedLongContext=true for ${id}`);
    }
  });

  it('returns feasible natively priced models in cost-only mode for audio-transcription, image-generation, and video-generation', () => {
    for (const presetId of ['audio-transcription', 'image-generation', 'video-generation']) {
      const preset = presets.find((p) => p.id === presetId)!;
      assert.ok(preset, `expected preset ${presetId}`);

      const query = createDefaultOptimizerQuery(preset);
      const res = solveWorkload(models, plans, presets, query);

      assert.equal(res.isCostOnlyMode, true);
      assert.ok(res.feasible.length >= 1, `expected >=1 feasible model for ${presetId}`);
      assert.ok(res.recommended, `expected recommended model for ${presetId}`);
      assert.equal(res.recommended.benchmarkScore, null);
      assert.equal(res.recommended.benchmarkMetric, null);
      assert.ok(res.recommended.costPerTaskUsd > 0);
      assert.ok(res.recommended.monthlyApiUsd > 0);

      // Verify single-model policy validates against RoutingPolicySchema
      const policy = buildRoutingPolicy({
        query,
        mode: 'single',
        singleCandidate: res.recommended,
      });
      assert.ok(policy, `expected valid policy for ${presetId}`);
      const parsed = RoutingPolicySchema.safeParse(JSON.parse(JSON.stringify(policy)));
      assert.equal(parsed.success, true, `policy schema failed for ${presetId}`);

      // Verify two-tier routing works on non-text presets
      const twoTier = evaluateTwoTierRouting(models, plans, presets, {
        workload: query,
        primaryModelId: res.recommended.model.id,
        fallbackModelId: res.recommended.model.id,
        primaryTrafficRatio: 0.8,
      });
      assert.ok(twoTier && twoTier.blendedMonthlyUsd !== null && twoTier.blendedMonthlyUsd > 0);

      // Verify URL round-trip preserves native unit quantity
      const qs = serializeOptimizerStateToQuery({
        query,
        routingEnabled: false,
        primaryModelId: res.recommended.model.id,
        fallbackModelId: res.recommended.model.id,
        primaryTrafficRatio: 0.8,
      });
      const reparsed = parseOptimizerStateFromQuery(`?${qs}`, presets);
      assert.equal(reparsed.query.presetId, presetId);
      assert.equal(reparsed.query.audioMinutes, query.audioMinutes);
      assert.equal(reparsed.query.imageCount, query.imageCount);
      assert.equal(reparsed.query.videoSeconds, query.videoSeconds);
    }
  });

  it('requires both primary and fallback models to be included in a plan for two-tier routing eligibility', () => {
    // Cross-provider pair where primary is not included in any single-vendor plan covering fallback
    const crossProviderRouting = evaluateTwoTierRouting(models, plans, presets, {
      workload: {
        presetId: 'coding',
        inputTokens: codingPreset.inputTokens,
        cachedInputTokens: codingPreset.cachedInputTokens,
        outputTokens: codingPreset.outputTokens,
        monthlyRuns: 1500,
        useBatchDiscount: false,
      },
      primaryModelId: 'deepseek-v4.1-flash',
      fallbackModelId: 'anthropic-claude-opus-5-5',
      primaryTrafficRatio: 0.8,
    });
    assert.ok(crossProviderRouting);
    assert.equal(selectReferencePlanComparison(crossProviderRouting.planComparisons), null);
    assert.equal(
      crossProviderRouting.planComparisons.filter((c) => c.includesPrimaryModel).length,
      0,
      'no single active plan covers both deepseek-v4.1-flash and anthropic-claude-opus-5-5'
    );
    assert.equal(
      crossProviderRouting.planComparisons.filter((c) => c.subscriptionCheaper).length,
      0,
      'excluded plans must not be flagged subscriptionCheaper for cross-provider two-tier routes'
    );

    // Deduplicated [id, id] matches single-string compareAgainstPlans
    const singleCmp = compareAgainstPlans(50, plans, 'anthropic-claude-sonnet-5-5');
    const dupArrayCmp = compareAgainstPlans(50, plans, [
      'anthropic-claude-sonnet-5-5',
      'anthropic-claude-sonnet-5-5',
    ]);
    assert.deepEqual(dupArrayCmp, singleCmp);

    // Every eligible plan in a two-tier pair must include BOTH models
    const sameVendorRouting = evaluateTwoTierRouting(models, plans, presets, {
      workload: {
        presetId: 'coding',
        inputTokens: codingPreset.inputTokens,
        cachedInputTokens: codingPreset.cachedInputTokens,
        outputTokens: codingPreset.outputTokens,
        monthlyRuns: 1500,
        useBatchDiscount: false,
      },
      primaryModelId: 'anthropic-claude-haiku-5-5',
      fallbackModelId: 'anthropic-claude-sonnet-5-5',
      primaryTrafficRatio: 0.8,
    });
    assert.ok(sameVendorRouting);
    const eligible = sameVendorRouting.planComparisons.filter((c) => c.includesPrimaryModel);
    assert.ok(eligible.length > 0, 'expected eligible Anthropic plans');
    for (const cmp of eligible) {
      assert.ok(cmp.plan.includedModelIds.includes('anthropic-claude-haiku-5-5'));
      assert.ok(cmp.plan.includedModelIds.includes('anthropic-claude-sonnet-5-5'));
    }
    const refPlan = selectReferencePlanComparison(sameVendorRouting.planComparisons);
    assert.ok(refPlan);
    assert.equal(refPlan.plan.id, 'claude-pro');
  });
});

describe('multi-turn agentic optimization, reasoning limits, URL round-trip, and cache-write disclosures', () => {
  it('excludes models in solveWorkload and evaluateTwoTierRouting when peak multi-turn prompt exceeds contextWindow or scaled reasoning output exceeds maxOutputTokens', () => {
    const query: OptimizerQuery = {
      presetId: 'reasoning',
      inputTokens: 100_000,
      cachedInputTokens: 0,
      cacheWriteTokens: 20_000,
      outputTokens: 50_000,
      turnsPerRun: 6,
      contextGrowthPerTurn: 100_000,
      reasoningTokenMultiplier: 3,
      monthlyRuns: 100,
      useBatchDiscount: false,
      objective: 'min-cost',
      minScore: null,
      maxMonthlyBudgetUsd: null,
      directBenchmarkOnly: false,
    };

    const res = solveWorkload(models, plans, presets, query);

    // Peak prompt = 100k + 20k + 5 * 100k = 620k; x-ai-grok-4-7 (ctx=500k) must be excluded for exceeds-context-window
    const grokExcluded = res.excluded.find((e) => e.model.id === 'x-ai-grok-4-7');
    assert.ok(grokExcluded, 'expected x-ai-grok-4-7 to be excluded');
    assert.ok(grokExcluded.reasons.includes('exceeds-context-window'));

    // anthropic-claude-sonnet-5-5 (isReasoning=true, maxOutputTokens=128k): 50k * 3 = 150k > 128k -> exceeds-max-output
    const sonnetExcluded = res.excluded.find((e) => e.model.id === 'anthropic-claude-sonnet-5-5');
    assert.ok(sonnetExcluded, 'expected anthropic-claude-sonnet-5-5 to be excluded');
    assert.ok(sonnetExcluded.reasons.includes('exceeds-max-output'));
    assert.equal(sonnetExcluded.cacheWriteRatesUndisclosed, false);

    // anthropic-claude-haiku-5-5 (isReasoning=false, ctx=1M, maxOut=128k): peak total = 620k + 50k = 670k <= 1M, out = 50k <= 128k -> feasible!
    const haikuFeasible = res.feasible.find((f) => f.model.id === 'anthropic-claude-haiku-5-5');
    assert.ok(haikuFeasible, 'expected non-reasoning anthropic-claude-haiku-5-5 to remain feasible');
    assert.equal(haikuFeasible.cacheWriteRatesUndisclosed, false);

    // evaluateTwoTierRouting must flag limit violations on reasoning fallback exceeding maxOutputTokens
    const twoTier = evaluateTwoTierRouting(models, plans, presets, {
      workload: query,
      primaryModelId: 'anthropic-claude-haiku-5-5',
      fallbackModelId: 'anthropic-claude-sonnet-5-5',
      primaryTrafficRatio: 0.8,
    });
    assert.ok(twoTier);
    assert.equal(twoTier.primaryExceedsContextWindow, false);
    assert.equal(twoTier.primaryExceedsMaxOutput, false);
    assert.equal(twoTier.fallbackExceedsMaxOutput, true);
    assert.equal(twoTier.hasLimitViolation, true);
    assert.equal(twoTier.blendedMonthlyUsd, null);
    assert.equal(twoTier.primaryCacheWriteRatesUndisclosed, false);
    assert.equal(twoTier.fallbackCacheWriteRatesUndisclosed, false);
  });

  it('round-trips agentic parameters through shareable URLs and exported RoutingPolicy JSON', () => {
    const query: OptimizerQuery = {
      presetId: 'coding',
      inputTokens: 8000,
      cachedInputTokens: 6000,
      cacheWriteTokens: 4000,
      outputTokens: 1200,
      turnsPerRun: 10,
      contextGrowthPerTurn: 2000,
      reasoningTokenMultiplier: 3,
      monthlyRuns: 500,
      useBatchDiscount: false,
      objective: 'min-cost',
      minScore: 75,
      maxMonthlyBudgetUsd: null,
      directBenchmarkOnly: true,
      performanceWeight: 0.65,
    };

    const qs = serializeOptimizerStateToQuery({
      query,
      routingEnabled: false,
      primaryModelId: 'anthropic-claude-haiku-5-5',
      fallbackModelId: 'anthropic-claude-sonnet-5-5',
      primaryTrafficRatio: 0.8,
    });
    assert.ok(qs.includes('turns=10'));
    assert.ok(qs.includes('cw=4000'));
    assert.ok(qs.includes('growth=2000'));
    assert.ok(qs.includes('rm=3'));

    const parsed = parseOptimizerStateFromQuery(`?${qs}`, presets);
    assert.equal(parsed.query.turnsPerRun, 10);
    assert.equal(parsed.query.cacheWriteTokens, 4000);
    assert.equal(parsed.query.contextGrowthPerTurn, 2000);
    assert.equal(parsed.query.reasoningTokenMultiplier, 3);

    const solved = solveWorkload(models, plans, presets, parsed.query);
    assert.ok(solved.recommended);
    const policy = buildRoutingPolicy({
      query: parsed.query,
      mode: 'single',
      singleCandidate: solved.recommended,
      generatedAt: '2026-12-24T00:00:00Z',
    });
    assert.ok(policy);
    const validated = RoutingPolicySchema.safeParse(JSON.parse(JSON.stringify(policy)));
    assert.equal(validated.success, true);
    assert.equal(policy.workload.turnsPerRun, 10);
    assert.equal(policy.workload.cacheWriteTokens, 4000);
    assert.equal(policy.workload.contextGrowthPerTurn, 2000);
    assert.equal(policy.workload.reasoningTokenMultiplier, 3);
  });
});

describe('operational governance filters & distinct-vendor fallback', () => {
  it('filters by allowedProviders, blockedProviders, minProvenanceTier, and excludeReasoningModels with exact ExclusionReasons', () => {
    const projectedModels = projectOptimizerModels(models);

    // 1. Provider allowlist + multi-catalog provenance floor
    const allowQuery: OptimizerQuery = {
      ...createDefaultOptimizerQuery(codingPreset),
      allowedProviders: ['OpenAI', 'Anthropic'],
      minProvenanceTier: 'multi-catalog',
      minScore: null,
      directBenchmarkOnly: false,
    };
    const fullAllow = solveWorkload(models, plans, presets, allowQuery);
    const projAllow = solveWorkload(projectedModels, plans, presets, allowQuery);

    assert.ok(fullAllow.feasible.length > 0, 'expected OpenAI/Anthropic multi-catalog+ models');
    assert.deepEqual(
      projAllow.feasible.map((f) => f.model.id),
      fullAllow.feasible.map((f) => f.model.id),
      'projected models should match full models under governance filters'
    );
    for (const row of fullAllow.feasible) {
      assert.ok(
        row.model.provider === 'OpenAI' || row.model.provider === 'Anthropic',
        `unexpected provider ${row.model.provider}`
      );
      assert.ok(
        meetsProvenanceTier(row.model.pricingProvenance?.tier, 'multi-catalog'),
        `unexpected provenance tier ${row.model.pricingProvenance?.tier}`
      );
    }
    assert.ok(
      fullAllow.excluded.some((e) => e.reasons.includes('provider-not-allowed')),
      'expected provider-not-allowed exclusions'
    );
    assert.ok(
      fullAllow.excluded.some((e) => e.reasons.includes('below-provenance-tier')),
      'expected below-provenance-tier exclusions'
    );

    // 2. Provider blocklist
    const blockQuery: OptimizerQuery = {
      ...createDefaultOptimizerQuery(codingPreset),
      blockedProviders: ['OpenAI'],
      minScore: null,
      directBenchmarkOnly: false,
    };
    const blockRes = solveWorkload(projectedModels, plans, presets, blockQuery);
    assert.ok(blockRes.feasible.every((f) => f.model.provider !== 'OpenAI'));
    assert.ok(
      blockRes.excluded.some(
        (e) => e.model.provider === 'OpenAI' && e.reasons.includes('provider-blocked')
      )
    );

    // 3. Exclude reasoning models (interactive chat filter)
    const nonReasoningQuery: OptimizerQuery = {
      ...createDefaultOptimizerQuery(codingPreset),
      excludeReasoningModels: true,
      minScore: null,
      directBenchmarkOnly: false,
    };
    const nonReasoningFull = solveWorkload(models, plans, presets, nonReasoningQuery);
    const nonReasoningProj = solveWorkload(projectedModels, plans, presets, nonReasoningQuery);
    assert.deepEqual(
      nonReasoningProj.feasible.map((f) => f.model.id),
      nonReasoningFull.feasible.map((f) => f.model.id)
    );
    assert.ok(
      nonReasoningProj.feasible.every((f) => f.model.isReasoning !== true),
      'expected no reasoning models in feasible list'
    );
    assert.ok(
      nonReasoningProj.excluded.some((e) => e.reasons.includes('reasoning-model-excluded')),
      'expected reasoning-model-excluded reason'
    );
  });

  it('reports governance exclusion reasons clearly in infeasibility diagnostics', () => {
    const blockedAllQuery: OptimizerQuery = {
      ...createDefaultOptimizerQuery(codingPreset),
      allowedProviders: ['Cohere'],
      minProvenanceTier: 'first-party-doc',
      minScore: 95,
    };
    const res = solveWorkload(models, plans, presets, blockedAllQuery);
    assert.equal(res.feasible.length, 0);
    assert.ok(res.infeasibility, 'expected infeasibility diagnostic');
    assert.ok(res.infeasibility.countsByReason['provider-not-allowed'] > 0);
    assert.ok(res.infeasibility.countsByReason['below-provenance-tier'] > 0);
    assert.ok(res.infeasibility.summary.length > 0);

    const reasoningOnlyInfeasible: OptimizerQuery = {
      ...createDefaultOptimizerQuery(codingPreset),
      excludeReasoningModels: true,
      minScore: 99,
      directBenchmarkOnly: false,
    };
    const res2 = solveWorkload(models, plans, presets, reasoningOnlyInfeasible);
    assert.equal(res2.feasible.length, 0);
    assert.ok(res2.infeasibility);
    assert.ok(res2.infeasibility.countsByReason['reasoning-model-excluded'] > 0);
  });

  it('enforces distinct-provider fallback and blocks two-tier policy export on violation', () => {
    const query: OptimizerQuery = {
      ...createDefaultOptimizerQuery(codingPreset),
      requireDistinctFallbackProvider: true,
    };

    // Same provider (Anthropic + Anthropic) -> violation & policy blocked
    const sameVendorRes = evaluateTwoTierRouting(models, plans, presets, {
      workload: query,
      primaryModelId: 'anthropic-claude-haiku-5-5',
      fallbackModelId: 'anthropic-claude-fable-5-2',
      primaryTrafficRatio: 0.8,
      constraints: { requireDistinctFallbackProvider: true },
    });
    assert.ok(sameVendorRes);
    assert.equal(sameVendorRes.sameProviderFallbackViolation, true);
    assert.equal(sameVendorRes.hasPolicyViolation, true);

    const blockedPolicy = buildRoutingPolicy({
      query,
      mode: 'two-tier',
      twoTierResult: sameVendorRes,
    });
    assert.equal(blockedPolicy, null, 'buildRoutingPolicy must return null when distinct-provider rule is violated');

    // Cross provider (Anthropic primary + OpenAI fallback) -> valid & schema passes
    const openaiModel = models.find(
      (m) => m.status === 'active' && m.modality === 'text' && m.provider === 'OpenAI' && m.officialPricing.inputPer1M !== null
    )!;
    assert.ok(openaiModel);
    const crossVendorRes = evaluateTwoTierRouting(models, plans, presets, {
      workload: query,
      primaryModelId: 'anthropic-claude-haiku-5-5',
      fallbackModelId: openaiModel.id,
      primaryTrafficRatio: 0.8,
      constraints: { requireDistinctFallbackProvider: true },
    });
    assert.ok(crossVendorRes);
    assert.equal(crossVendorRes.sameProviderFallbackViolation, false);
    assert.equal(crossVendorRes.hasPolicyViolation, false);

    const validPolicy = buildRoutingPolicy({
      query,
      mode: 'two-tier',
      twoTierResult: crossVendorRes,
    });
    assert.ok(validPolicy);
    assert.equal(validPolicy.constraints.requireDistinctFallbackProvider, true);
    assert.equal(RoutingPolicySchema.safeParse(validPolicy).success, true);

    // Schema itself must reject same-provider fallback when requireDistinctFallbackProvider=true
    const tampered = {
      ...validPolicy,
      fallback: {
        ...validPolicy.fallback!,
        provider: validPolicy.primary.provider,
      },
    };
    assert.equal(RoutingPolicySchema.safeParse(tampered).success, false);
  });

  it('flags provider allowlist, blocklist, provenance, and reasoning violations in evaluateTwoTierRouting', () => {
    const res = evaluateTwoTierRouting(models, plans, presets, {
      workload: createDefaultOptimizerQuery(codingPreset),
      primaryModelId: 'anthropic-claude-haiku-5-5',
      fallbackModelId: 'anthropic-claude-fable-5-2',
      primaryTrafficRatio: 0.8,
      constraints: {
        allowedProviders: ['OpenAI'],
        blockedProviders: ['Anthropic'],
      },
    });
    assert.ok(res);
    assert.equal(res.hasPolicyViolation, true);
    assert.ok(res.primaryPolicyViolations.includes('provider-not-allowed'));
    assert.ok(res.primaryPolicyViolations.includes('provider-blocked'));
    assert.ok(res.fallbackPolicyViolations.includes('provider-not-allowed'));
    assert.ok(res.fallbackPolicyViolations.includes('provider-blocked'));
  });

  it('round-trips governance filters through URL query helpers while keeping legacy URLs compatible', () => {
    const query: OptimizerQuery = {
      ...createDefaultOptimizerQuery(codingPreset),
      allowedProviders: ['OpenAI', 'Anthropic'],
      blockedProviders: ['xAI'],
      minProvenanceTier: 'multi-catalog',
      excludeReasoningModels: true,
      requireDistinctFallbackProvider: true,
    };

    const qs = serializeOptimizerStateToQuery({
      query,
      routingEnabled: true,
      primaryModelId: 'anthropic-claude-haiku-5-5',
      fallbackModelId: 'openai-gpt-5-6-sol',
      primaryTrafficRatio: 0.75,
    });
    const parsed = parseOptimizerStateFromQuery(`?${qs}`, presets);

    assert.deepEqual(parsed.query.allowedProviders, ['OpenAI', 'Anthropic']);
    assert.deepEqual(parsed.query.blockedProviders, ['xAI']);
    assert.equal(parsed.query.minProvenanceTier, 'multi-catalog');
    assert.equal(parsed.query.excludeReasoningModels, true);
    assert.equal(parsed.query.requireDistinctFallbackProvider, true);

    // Legacy URL without governance params still parses cleanly with permissive defaults
    const legacyParsed = parseOptimizerStateFromQuery('?preset=coding&runs=1500&obj=min-cost', presets);
    assert.equal(legacyParsed.query.allowedProviders, undefined);
    assert.equal(legacyParsed.query.blockedProviders, undefined);
    assert.equal(legacyParsed.query.minProvenanceTier, undefined);
    assert.equal(legacyParsed.query.excludeReasoningModels, undefined);
    assert.equal(legacyParsed.query.requireDistinctFallbackProvider, undefined);
  });
});

describe('multi-workload portfolio solver & shared credit-capped plan comparisons', () => {
  const textPresets = presets.filter((p) => p.modality === 'text');
  const buildWorkloads = (): PortfolioWorkloadInput[] =>
    textPresets.slice(0, 3).map((p, idx) => ({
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

  it('allocates optimal models across multiple workloads within a shared monthly budget cap', () => {
    const workloads = buildWorkloads();
    const minCostPortfolio = solvePortfolio(models, plans, presets, {
      workloads,
      objective: 'min-cost',
      sharedMonthlyBudgetUsd: null,
    });
    assert.equal(minCostPortfolio.feasible, true);
    assert.equal(minCostPortfolio.allocations.length, 3);
    assert.ok(minCostPortfolio.totalMonthlyApiUsd !== null && minCostPortfolio.totalMonthlyApiUsd > 0);

    // Set shared budget slightly above min-cost total under max-quality objective
    const tightCap = Number((minCostPortfolio.totalMonthlyApiUsd! + 25).toFixed(2));
    const qualityPortfolio = solvePortfolio(models, plans, presets, {
      workloads,
      objective: 'max-quality',
      sharedMonthlyBudgetUsd: tightCap,
    });
    assert.equal(qualityPortfolio.feasible, true);
    assert.ok(qualityPortfolio.totalMonthlyApiUsd !== null);
    assert.ok(
      qualityPortfolio.totalMonthlyApiUsd! <= tightCap + 1e-6,
      `expected total ${qualityPortfolio.totalMonthlyApiUsd} <= cap ${tightCap}`
    );
    assert.ok(
      (qualityPortfolio.weightedAverageScore ?? 0) >= (minCostPortfolio.weightedAverageScore ?? 0),
      'expected max-quality allocation with extra budget to achieve >= min-cost weighted score'
    );

    // Exported portfolio policy validates against RoutingPolicySchema
    const policy = buildRoutingPolicy({
      query: createDefaultOptimizerQuery(codingPreset),
      mode: 'portfolio',
      portfolioResult: qualityPortfolio,
    });
    assert.ok(policy);
    assert.equal(policy.mode, 'portfolio');
    assert.equal(policy.portfolio?.workloads.length, 3);
    assert.equal(RoutingPolicySchema.safeParse(policy).success, true);
  });

  it('reports shared-budget-exceeded when combined minimum cost exceeds sharedMonthlyBudgetUsd', () => {
    const workloads = buildWorkloads();
    const res = solvePortfolio(models, plans, presets, {
      workloads,
      objective: 'max-quality',
      sharedMonthlyBudgetUsd: 0.01,
    });
    assert.equal(res.feasible, false);
    assert.equal(res.infeasibilityReason, 'shared-budget-exceeded');
    assert.ok(res.budgetShortfallUsd !== null && res.budgetShortfallUsd > 0);
    assert.ok(res.infeasibilitySummary && res.infeasibilitySummary.length > 0);
  });

  it('evaluates all active paid plans and computes exact shared monthlyCreditAllowanceUsd overage math', () => {
    const activePaidPlans = plans.filter((p) => p.status === 'active' && p.monthlyPriceUsd > 0);
    const creditCappedPlan = activePaidPlans.find(
      (p) =>
        p.monthlyCreditAllowanceUsd !== null &&
        p.overagePolicy === 'topup-credits' &&
        p.includedModelIds.length > 0
    );
    assert.ok(creditCappedPlan, 'expected at least one credit-capped topup-credits plan in data/plans.json');

    const includedModelId = creditCappedPlan.includedModelIds[0];
    const uncoveredModelId = 'non-existent-uncovered-model';
    const allowance = creditCappedPlan.monthlyCreditAllowanceUsd!;
    const multiplier = creditCappedPlan.overageCreditMultiplier ?? 1;

    // Two covered workloads whose combined API spend exceeds allowance by $50, plus $15 uncovered workload
    const coveredPart1 = allowance * 0.6;
    const coveredPart2 = allowance * 0.4 + 50;
    const uncoveredPart = 15;

    const comparisons = comparePortfolioAgainstPlans(
      [
        { workloadId: 'w1', modelId: includedModelId, monthlyApiUsd: coveredPart1 },
        { workloadId: 'w2', modelId: includedModelId, monthlyApiUsd: coveredPart2 },
        { workloadId: 'w3', modelId: uncoveredModelId, monthlyApiUsd: uncoveredPart },
      ],
      plans
    );

    assert.equal(
      comparisons.length,
      activePaidPlans.length,
      'comparePortfolioAgainstPlans should evaluate every active paid plan'
    );

    const target = comparisons.find((c) => c.plan.id === creditCappedPlan.id)!;
    assert.ok(target);
    assert.equal(target.coveredWorkloadCount, 2);
    assert.equal(target.totalWorkloadCount, 3);
    assert.equal(target.coversAllWorkloads, false);
    assert.equal(target.capExhausted, true);
    assert.ok(Math.abs(target.overageCostUsd - 50 * multiplier) < 1e-6);
    assert.ok(
      Math.abs(
        target.effectiveTotalMonthlyUsd -
          (creditCappedPlan.monthlyPriceUsd + 50 * multiplier + uncoveredPart)
      ) < 1e-6
    );
  });
});
