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
import { computeValueRateScore } from '../shared/pricing.ts';
import {
  buildRoutingPolicy,
  evaluateTwoTierRouting,
  parseOptimizerStateFromQuery,
  serializeOptimizerStateToQuery,
  solveWorkload,
  type OptimizerQuery,
} from '../shared/optimizer.ts';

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
    assert.ok(result.recommended.benchmarkScore >= 75);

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
    // meta-muse-ember-1.1 pricing was reset to null by PR #42 (:free guard), so the solver picks the next best fallback model.
    assert.equal(relaxedRes.recommended?.model.id, 'mistralai-mistral-5-flash');
    assert.equal(relaxedRes.recommended?.usedGeneralFallback, true);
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
    assert.ok(perfHeavy.recommended.benchmarkScore >= costHeavy.recommended.benchmarkScore);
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
    const optimizerChunk = jsFiles.find((file) => /^WorkloadOptimizer\..+\.js$/.test(file));
    assert.ok(optimizerChunk, 'expected built dist/_astro/WorkloadOptimizer.*.js chunk');

    const optimizerPath = resolve(astroAssetsDir, optimizerChunk);
    const optimizerSize = statSync(optimizerPath).size;
    assert.ok(
      optimizerSize < 70_000,
      `expected ${optimizerChunk} to stay under 70 KB without Zod, got ${optimizerSize} bytes`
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
});
