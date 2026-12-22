import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
  compareAgainstPlans,
  evaluateTwoTierRouting,
  parseOptimizerStateFromQuery,
  selectCheapestIncludedModelForPreset,
  selectReferencePlanComparison,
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
