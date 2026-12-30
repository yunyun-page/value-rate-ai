import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ModelsDatasetSchema,
  PlansDatasetSchema,
  TaskPresetsDatasetSchema,
  type Model,
} from '../shared/schema.ts';
import {
  breakevenForPlan,
  computePresetModelCosts,
  estimateModelApi,
  resolvePlanMonthlyPrice,
  scalePresetModelCosts,
  summarizePlanBreakeven,
  taskInputForBreakeven,
} from '../shared/calculator.ts';
import {
  checkModelTokenLimits,
  costPerTaskFromPreset,
  isModelFeasibleForTask,
  resolveTaskCost,
} from '../shared/pricing.ts';
import { checkModelTokenLimits as optimizerCheckModelTokenLimits } from '../shared/optimizer.ts';
import { formatMonthlyUsd } from '../apps/web/src/lib/format.ts';

const plans = PlansDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/plans.json'), 'utf-8'))
);
const models = ModelsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/models.json'), 'utf-8'))
);
const presets = TaskPresetsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/task-presets.json'), 'utf-8'))
);
const codingPreset = presets.find((p) => p.id === 'coding')!;

describe('breakeven calculator scoping & plan model inclusion', () => {
  it('evaluates only chatgpt-plus 4 included models at 200 runs/day and never flags excluded openai-gpt-6-astra', () => {
    const chatgptPlus = plans.find((p) => p.id === 'chatgpt-plus')!;
    const astra = models.find((m) => m.id === 'openai-gpt-6-astra')!;
    const input = { preset: codingPreset, monthlyRuns: 200 * 30 };

    const summary = summarizePlanBreakeven(models, chatgptPlus, input);
    assert.equal(summary.includedRows.length, 4);
    assert.equal(summary.pricedCount, 4);
    assert.equal(
      summary.apiCheaperCount + summary.subCheaperCount,
      summary.includedRows.length
    );

    const astraResult = breakevenForPlan(astra, chatgptPlus, input);
    assert.equal(astraResult.isIncluded, false);
    assert.equal(astraResult.subscriptionCheaper, false);
    assert.equal(astraResult.breakevenRunsPerMonth, null);
    assert.equal(astraResult.quotaCaveat, false);
  });

  it('maintains exact credit-cap parity between summarizePlanBreakeven and breakevenForPlan across all active credit-capped plans', () => {
    const creditCappedPlans = plans.filter(
      (p) => p.status === 'active' && p.monthlyCreditAllowanceUsd !== null
    );
    assert.ok(creditCappedPlans.length >= 5, 'expected at least 5 active credit-capped plans');

    const modelById = new Map(models.map((m) => [m.id, m]));
    for (const monthlyRuns of [300, 3000, 10000]) {
      const input = { preset: codingPreset, monthlyRuns };
      for (const plan of creditCappedPlans) {
        const summary = summarizePlanBreakeven(models, plan, input);
        const includedPriced = summary.includedRows.filter((r) => r.monthlyApiUsd !== null);

        let expectedApiCheaper = 0;
        let expectedSubCheaper = 0;
        let expectedParity = 0;
        let expectedCapExhausted = 0;
        for (const row of includedPriced) {
          const cmp = breakevenForPlan(modelById.get(row.modelId)!, plan, input, row.costPerTask);
          assert.equal(cmp.isIncluded, true, `${plan.id} should include ${row.modelId}`);
          if (cmp.costVerdict === 'subscription-cheaper') {
            expectedSubCheaper += 1;
          } else if (cmp.costVerdict === 'cost-parity') {
            expectedParity += 1;
          } else {
            expectedApiCheaper += 1;
          }
          if (cmp.capExhausted) {
            expectedCapExhausted += 1;
          }
        }

        assert.equal(
          summary.apiCheaperCount,
          expectedApiCheaper,
          `${plan.id} apiCheaperCount mismatch at ${monthlyRuns} runs`
        );
        assert.equal(
          summary.subCheaperCount,
          expectedSubCheaper,
          `${plan.id} subCheaperCount mismatch at ${monthlyRuns} runs`
        );
        assert.equal(
          summary.parityCount,
          expectedParity,
          `${plan.id} parityCount mismatch at ${monthlyRuns} runs`
        );
        assert.equal(
          summary.capExhaustedCount,
          expectedCapExhausted,
          `${plan.id} capExhaustedCount mismatch at ${monthlyRuns} runs`
        );
        assert.equal(
          summary.apiCheaperCount + summary.subCheaperCount + summary.parityCount,
          summary.pricedCount
        );
        assert.ok(
          summary.capExhaustedCount <= summary.pricedCount,
          `${plan.id} capExhaustedCount must never exceed included priced models`
        );

        if (summary.cheapest && summary.cheapest.monthlyApiUsd !== null) {
          const cheapestCmp = breakevenForPlan(
            modelById.get(summary.cheapest.modelId)!,
            plan,
            input,
            summary.cheapest.costPerTask
          );
          assert.ok(
            summary.bestDiff !== null &&
              Math.abs(
                summary.bestDiff -
                  (cheapestCmp.effectiveMonthlyPlanUsd - summary.cheapest.monthlyApiUsd)
              ) < 1e-9,
            `${plan.id} bestDiff mismatch at ${monthlyRuns} runs`
          );
        }
      }
    }
  });

  it('scopes capExhaustedCount and credit-cap overage verdicts strictly to included models on deterministic fixtures', () => {
    const templateModel = models.find((m) => m.status === 'active' && m.modality === 'text')!;
    const templatePlan = plans.find((p) => p.id === 'claude-max')!;

    const makeModel = (id: string, inputPer1M: number, outputPer1M: number): Model => ({
      ...structuredClone(templateModel),
      id,
      name: id,
      officialPricing: {
        ...templateModel.officialPricing,
        inputPer1M,
        cachedInputPer1M: inputPer1M,
        outputPer1M,
        batchDiscountPercent: null,
        longContextThreshold: null,
        longContextInputPer1M: null,
        longContextCachedInputPer1M: null,
        longContextOutputPer1M: null,
      },
    });

    // At 3,000 coding runs (14k input+cached, 1.2k output):
    // low: ~$16.80/mo (under $100 allowance -> API cheaper)
    // high: ~$168.00/mo (over $100 allowance -> 1:1 topup makes effective plan = $168.00 -> cost-parity, NOT subscriptionCheaper)
    // externalHigh: ~$336.00/mo (NOT included -> must not affect counts or capExhaustedCount)
    const low = makeModel('synth-low', 0.35, 0.5);
    const high = makeModel('synth-high', 3.5, 5.0);
    const externalHigh = makeModel('synth-external-high', 7.0, 10.0);

    const creditPlan = {
      ...structuredClone(templatePlan),
      id: 'synth-credit-100',
      monthlyPriceUsd: 100,
      annualMonthlyPriceUsd: null,
      monthlyCreditAllowanceUsd: 100,
      overagePolicy: 'topup-credits' as const,
      overageCreditMultiplier: 1,
      includedModelIds: [low.id, high.id],
    };

    const summary = summarizePlanBreakeven([low, high, externalHigh], creditPlan, {
      preset: codingPreset,
      monthlyRuns: 3000,
    });

    assert.equal(summary.includedRows.length, 2);
    assert.equal(summary.capExhaustedCount, 1);
    assert.equal(summary.subCheaperCount, 0);
    assert.equal(summary.apiCheaperCount, 1);
    assert.equal(summary.parityCount, 1);
    assert.equal(summary.quotaCaveat, false);
  });

  it('returns empty includedRows and null verdict fields when plan includes no models for preset modality', () => {
    const audioPreset = presets.find((p) => p.modality === 'audio')!;
    const chatgptPlus = plans.find((p) => p.id === 'chatgpt-plus')!;

    const summary = summarizePlanBreakeven(models, chatgptPlus, {
      preset: audioPreset,
      monthlyRuns: 300,
    });

    assert.equal(summary.includedRows.length, 0);
    assert.equal(summary.pricedCount, 0);
    assert.equal(summary.apiCheaperCount, 0);
    assert.equal(summary.subCheaperCount, 0);
    assert.equal(summary.capExhaustedCount, 0);
    assert.equal(summary.cheapest, null);
    assert.equal(summary.bestDiff, null);
  });

  it('never flags any excluded model as subscriptionCheaper across all active paid plans', () => {
    const activePaidPlans = plans.filter(
      (p) => p.status === 'active' && p.monthlyPriceUsd > 0
    );
    assert.ok(activePaidPlans.length >= 15, `Expected >= 15 active paid plans, got ${activePaidPlans.length}`);

    const input = { preset: codingPreset, monthlyRuns: 6000 };
    for (const plan of activePaidPlans) {
      const included = new Set(plan.includedModelIds);
      for (const model of models) {
        if (model.status !== 'active') continue;
        const result = breakevenForPlan(model, plan, input);
        if (!included.has(model.id)) {
          assert.equal(
            result.isIncluded,
            false,
            `${plan.id} should exclude ${model.id}`
          );
          assert.equal(
            result.subscriptionCheaper,
            false,
            `${plan.id} must not flag excluded ${model.id} as subscriptionCheaper`
          );
          assert.equal(
            result.breakevenRunsPerMonth,
            null,
            `${plan.id} should not report breakeven runs for excluded ${model.id}`
          );
        }
      }
    }
  });
});

describe('annual billing toggle & fallback', () => {
  it('shifts claude-pro breakeven for anthropic-claude-sonnet-5-5 from 699 to 594 runs/month', () => {
    const claudePro = plans.find((p) => p.id === 'claude-pro')!;
    const sonnet = models.find((m) => m.id === 'anthropic-claude-sonnet-5-5')!;

    const monthlyCmp = breakevenForPlan(sonnet, claudePro, {
      preset: codingPreset,
      monthlyRuns: 650,
      billingCycle: 'monthly',
    });
    const annualCmp = breakevenForPlan(sonnet, claudePro, {
      preset: codingPreset,
      monthlyRuns: 650,
      billingCycle: 'annual',
    });

    assert.equal(monthlyCmp.monthlyPriceUsd, 20);
    assert.equal(monthlyCmp.usedAnnualPrice, false);
    assert.equal(Math.round(monthlyCmp.breakevenRunsPerMonth!), 699);
    assert.equal(monthlyCmp.subscriptionCheaper, false);

    assert.equal(annualCmp.monthlyPriceUsd, 17);
    assert.equal(annualCmp.usedAnnualPrice, true);
    assert.equal(annualCmp.annualAvailable, true);
    assert.equal(Math.round(annualCmp.breakevenRunsPerMonth!), 594);
    assert.equal(annualCmp.subscriptionCheaper, true);
    assert.equal(annualCmp.quotaCaveat, true);
  });

  it('falls back to monthly price when annualMonthlyPriceUsd is null', () => {
    const chatgptPlus = plans.find((p) => p.id === 'chatgpt-plus')!;
    const resolved = resolvePlanMonthlyPrice(chatgptPlus, 'annual');
    assert.equal(resolved.annualAvailable, false);
    assert.equal(resolved.usedAnnualPrice, false);
    assert.equal(resolved.effectiveMonthlyPriceUsd, chatgptPlus.monthlyPriceUsd);
  });
});

describe('quota disclosures and caveats', () => {
  it('surfaces verified quota metadata and caveats for copilot-pro, chatgpt-plus, and grok-plus', () => {
    const targetIds = ['copilot-pro', 'chatgpt-plus', 'grok-plus'];
    for (const planId of targetIds) {
      const plan = plans.find((p) => p.id === planId)!;
      const summary = summarizePlanBreakeven(models, plan, {
        preset: codingPreset,
        monthlyRuns: 6000,
      });

      assert.equal(summary.quotaType, plan.quotaType);
      assert.equal(summary.quotaSummary, plan.quotaSummary);
      assert.equal(summary.overagePolicy, plan.overagePolicy);
      assert.equal(summary.hasQuotaLimit, true);
      assert.ok(summary.quotaSummary && summary.quotaSummary.length > 0, planId);
      assert.ok(summary.subCheaperCount > 0, `${planId} should have >=1 sub-cheaper included model at 6000 runs`);
      assert.equal(summary.quotaCaveat, true, `${planId} must attach quotaCaveat`);
    }
  });

  it('does not attach quotaCaveat for unlimited plans', () => {
    const unlimitedPlan = structuredClone(plans.find((p) => p.id === 'chatgpt-plus')!);
    unlimitedPlan.quotaType = 'unlimited';
    const includedModel = models.find((m) => m.id === unlimitedPlan.includedModelIds[0])!;

    const cmp = breakevenForPlan(includedModel, unlimitedPlan, {
      preset: codingPreset,
      monthlyRuns: 6000,
    });
    assert.equal(cmp.subscriptionCheaper, true);
    assert.equal(cmp.hasQuotaLimit, false);
    assert.equal(cmp.quotaCaveat, false);
  });

  it('returns credit-allowance-unknown warning for grok-plus, grok-premium, grok-super, and grok-ultra when credit allowance is null and overagePolicy is unknown', () => {
    const grokIds = ['grok-plus', 'grok-premium', 'grok-super', 'grok-ultra'];
    const grokModel = models.find((m) => m.id === 'x-ai-grok-4-7')!;

    for (const planId of grokIds) {
      const plan = plans.find((p) => p.id === planId)!;
      assert.equal(plan.quotaType, 'credits', planId);
      assert.equal(plan.monthlyCreditAllowanceUsd, null, planId);
      assert.equal(plan.overagePolicy, 'unknown', planId);

      const cmp = breakevenForPlan(grokModel, plan, {
        preset: codingPreset,
        monthlyRuns: 300,
      });
      assert.equal(cmp.quotaWarningType, 'credit-allowance-unknown', planId);
      assert.equal(cmp.hasQuotaWarning, true, planId);
      assert.equal(cmp.overageCostUsd, 0, planId);
    }

    // Also warn when a credit plan has a known allowance but unknown overagePolicy
    const creditUnknownOverage = structuredClone(plans.find((p) => p.id === 'copilot-pro')!);
    creditUnknownOverage.overagePolicy = 'unknown';
    const copilotModel = models.find((m) => m.id === creditUnknownOverage.includedModelIds[0])!;
    const cmpUnknownOverage = breakevenForPlan(copilotModel, creditUnknownOverage, {
      preset: codingPreset,
      monthlyRuns: 300,
    });
    assert.equal(cmpUnknownOverage.quotaWarningType, 'credit-allowance-unknown');
    assert.equal(cmpUnknownOverage.hasQuotaWarning, true);
  });
});

describe('undisclosed API pricing preservation', () => {
  it('preserves active models with null API pricing and reports undisclosedCount > 0', () => {
    const chatgptPlus = plans.find((p) => p.id === 'chatgpt-plus')!;
    const modelsWithUnpriced = structuredClone(models);
    const includedTarget = modelsWithUnpriced.find(
      (m) => m.id === chatgptPlus.includedModelIds[0]
    )!;
    includedTarget.officialPricing.inputPer1M = null;
    includedTarget.officialPricing.outputPer1M = null;
    includedTarget.officialPricing.cachedInputPer1M = null;

    const input = { preset: codingPreset, monthlyRuns: 300 };
    const rows = estimateModelApi(modelsWithUnpriced, input);
    const unpricedRow = rows.find((r) => r.modelId === includedTarget.id);
    assert.ok(unpricedRow, 'estimateModelApi should preserve active unpriced models');
    assert.equal(unpricedRow.costPerTask, null);
    assert.equal(unpricedRow.monthlyApiUsd, null);

    const baselineSummary = summarizePlanBreakeven(models, chatgptPlus, input);
    const summary = summarizePlanBreakeven(modelsWithUnpriced, chatgptPlus, input);
    assert.equal(summary.includedUndisclosedCount, baselineSummary.includedUndisclosedCount + 1);
    assert.equal(summary.undisclosedCount, baselineSummary.undisclosedCount + 1);
    assert.equal(summary.pricedCount, chatgptPlus.includedModelIds.length - 1);
  });

  it('reports undisclosedCount > 0 even when the unpriced active model is outside the selected plan', () => {
    const grokPlus = plans.find((p) => p.id === 'grok-plus')!;
    const modelsWithUnpriced = structuredClone(models);
    const excludedTarget = modelsWithUnpriced.find(
      (m) => m.status === 'active' && m.modality === 'text' && !grokPlus.includedModelIds.includes(m.id)
    )!;
    excludedTarget.officialPricing.inputPer1M = null;
    excludedTarget.officialPricing.outputPer1M = null;

    const summary = summarizePlanBreakeven(modelsWithUnpriced, grokPlus, {
      preset: codingPreset,
      monthlyRuns: 300,
    });
    assert.equal(summary.includedUndisclosedCount, 0);
    assert.equal(summary.undisclosedCount, 1);
  });
});

describe('computePresetModelCosts & scalePresetModelCosts', () => {
  it('matches estimateModelApi across all presets, execution modes, prompt contexts, and positive monthlyRuns', () => {
    const optionCases = [
      {},
      { executionMode: 'batch' as const },
      { promptContextTokens: 250_000 },
      { executionMode: 'batch' as const, promptContextTokens: 300_000 },
    ];
    for (const preset of presets) {
      for (const options of optionCases) {
        const baseRows = computePresetModelCosts(models, preset, options);
        for (const monthlyRuns of [30, 300, 1500, 6000]) {
          const scaled = scalePresetModelCosts(baseRows, monthlyRuns);
          const direct = estimateModelApi(models, { preset, monthlyRuns, ...options });
          assert.deepEqual(
            scaled,
            direct,
            `mismatch for preset=${preset.id} runs=${monthlyRuns} options=${JSON.stringify(options)}`
          );
        }
      }
    }
  });

  it('excludes inactive models and places active undisclosed models at the end', () => {
    const preset = presets.find((p) => p.modality === 'text') ?? presets[0];
    const activeSample = models.find((m) => m.status === 'active' && m.modality === 'text')!;
    const retiredModel: Model = {
      ...structuredClone(activeSample),
      id: 'retired-test-model',
      status: 'retired',
    };
    const undisclosedModel: Model = {
      ...structuredClone(activeSample),
      id: 'undisclosed-test-model',
      officialPricing: {
        ...activeSample.officialPricing,
        inputPer1M: null,
        outputPer1M: null,
        cachedInputPer1M: null,
      },
    };
    const result = computePresetModelCosts([activeSample, retiredModel, undisclosedModel], preset);
    assert.deepEqual(
      result.map((r) => r.modelId),
      [activeSample.id, undisclosedModel.id]
    );
    assert.equal(result[1].costPerTask, null);
  });

  it('preserves existing monthlyApiUsd sort behavior for non-positive monthlyRuns', () => {
    const preset = presets.find((p) => p.modality === 'text') ?? presets[0];
    const sample = models.find((m) => m.status === 'active' && m.modality === 'text')!;
    const expensive: Model = {
      ...structuredClone(sample),
      id: 'expensive-model',
      officialPricing: {
        ...sample.officialPricing,
        inputPer1M: 10,
        cachedInputPer1M: 5,
        outputPer1M: 20,
        batchDiscountPercent: null,
        longContextThreshold: null,
        longContextInputPer1M: null,
        longContextCachedInputPer1M: null,
        longContextOutputPer1M: null,
      },
    };
    const cheap: Model = {
      ...structuredClone(expensive),
      id: 'cheap-model',
      officialPricing: {
        ...expensive.officialPricing,
        inputPer1M: 0.1,
        cachedInputPer1M: 0.05,
        outputPer1M: 0.2,
      },
    };

    // monthlyRuns === 0 -> all monthlyApiUsd are 0, stable sort keeps input order [expensive, cheap]
    const atZero = estimateModelApi([expensive, cheap], { preset, monthlyRuns: 0 });
    assert.deepEqual(
      atZero.map((r) => r.modelId),
      ['expensive-model', 'cheap-model']
    );
    assert.deepEqual(
      atZero.map((r) => r.monthlyApiUsd),
      [0, 0]
    );

    // monthlyRuns < 0 -> more expensive model has more negative monthlyApiUsd, sorts first
    const atNegative = estimateModelApi([cheap, expensive], { preset, monthlyRuns: -10 });
    assert.deepEqual(
      atNegative.map((r) => r.modelId),
      ['expensive-model', 'cheap-model']
    );
    assert.ok(atNegative[0].monthlyApiUsd! < atNegative[1].monthlyApiUsd!);

    // scalePresetModelCosts also sorts ascending when monthlyRuns < 0
    const base = computePresetModelCosts([cheap, expensive], preset);
    assert.deepEqual(scalePresetModelCosts(base, -10), atNegative);
  });
});

describe('breakevenForPlan precomputedCostPerTask', () => {
  const paidPlan = plans.find((p) => p.id === 'chatgpt-plus') ?? plans.find((p) => p.status === 'active' && p.monthlyPriceUsd > 0)!;
  const textPreset = presets.find((p) => p.modality === 'text') ?? presets[0];
  const activeTextModel = models.find(
    (m) =>
      m.status === 'active' &&
      m.modality === 'text' &&
      paidPlan.includedModelIds.includes(m.id) &&
      costPerTaskFromPreset(m, textPreset) !== null
  )!;

  it('produces identical results with and without precomputedCostPerTask', () => {
    const task = taskInputForBreakeven(textPreset, 250_000);
    const batchLongCost = resolveTaskCost(activeTextModel, task, {
      executionMode: 'batch',
      promptContextTokens: 250_000,
    }).costPerTask;

    for (const monthlyRuns of [30, 300, 3000, 60000]) {
      const stdInput = { preset: textPreset, monthlyRuns };
      const stdPerTask = costPerTaskFromPreset(activeTextModel, textPreset);
      assert.deepEqual(
        breakevenForPlan(activeTextModel, paidPlan, stdInput, stdPerTask),
        breakevenForPlan(activeTextModel, paidPlan, stdInput)
      );

      const batchInput = {
        preset: textPreset,
        monthlyRuns,
        executionMode: 'batch' as const,
        promptContextTokens: 250_000,
      };
      assert.deepEqual(
        breakevenForPlan(activeTextModel, paidPlan, batchInput, batchLongCost),
        breakevenForPlan(activeTextModel, paidPlan, batchInput)
      );
    }
  });

  it('handles null and zero costs without division by zero', () => {
    const input = { preset: textPreset, monthlyRuns: 300 };

    const nullRes = breakevenForPlan(activeTextModel, paidPlan, input, null);
    assert.equal(nullRes.breakevenRunsPerMonth, null);
    assert.equal(nullRes.subscriptionCheaper, false);

    const zeroRes = breakevenForPlan(activeTextModel, paidPlan, input, 0);
    assert.equal(zeroRes.breakevenRunsPerMonth, null);
    assert.equal(zeroRes.subscriptionCheaper, false);

    const zeroModel: Model = {
      ...structuredClone(activeTextModel),
      officialPricing: {
        ...activeTextModel.officialPricing,
        inputPer1M: 0,
        cachedInputPer1M: 0,
        outputPer1M: 0,
      },
    };
    assert.deepEqual(breakevenForPlan(zeroModel, paidPlan, input), zeroRes);
  });

  it('populates appliedBatchDiscountPercent for discounted non-text presets in batch mode', () => {
    const videoPreset = presets.find((p) => p.id === 'video-generation')!;
    const omni = models.find((m) => m.id === 'gemini-omni-1.2-flash')!;
    const undiscountedVideo: Model = {
      ...structuredClone(omni),
      id: 'synthetic-video-zero-discount',
      name: 'Synthetic Video Zero Discount',
      officialPricing: {
        ...omni.officialPricing,
        batchDiscountPercent: 0,
      },
    };
    const nullDiscountVideo: Model = {
      ...structuredClone(omni),
      id: 'synthetic-video-null-discount',
      name: 'Synthetic Video Null Discount',
      officialPricing: {
        ...omni.officialPricing,
        batchDiscountPercent: null,
      },
    };
    const testModels = [omni, undiscountedVideo, nullDiscountVideo];

    // Standard mode: no batch discount applied
    const standardCosts = computePresetModelCosts(testModels, videoPreset, {
      executionMode: 'standard',
    });
    const omniStandard = standardCosts.find((r) => r.modelId === omni.id)!;
    assert.equal(omniStandard.costPerTask, 1.5);
    assert.equal(omniStandard.appliedBatchDiscountPercent, null);

    // Batch mode via computePresetModelCosts
    const batchCosts = computePresetModelCosts(testModels, videoPreset, {
      executionMode: 'batch',
    });
    const omniBatch = batchCosts.find((r) => r.modelId === omni.id)!;
    assert.equal(omniBatch.costPerTask, 0.75);
    assert.equal(omniBatch.appliedBatchDiscountPercent, 50);

    const zeroBatch = batchCosts.find((r) => r.modelId === undiscountedVideo.id)!;
    assert.equal(zeroBatch.costPerTask, 1.5);
    assert.equal(zeroBatch.appliedBatchDiscountPercent, null);

    const nullBatch = batchCosts.find((r) => r.modelId === nullDiscountVideo.id)!;
    assert.equal(nullBatch.costPerTask, 1.5);
    assert.equal(nullBatch.appliedBatchDiscountPercent, null);

    // Batch mode via estimateModelApi (both positive monthlyRuns and 0 monthlyRuns branches)
    for (const monthlyRuns of [20, 0]) {
      const estimates = estimateModelApi(testModels, {
        preset: videoPreset,
        monthlyRuns,
        executionMode: 'batch',
      });
      const omniEst = estimates.find((r) => r.modelId === omni.id)!;
      assert.equal(omniEst.costPerTask, 0.75);
      assert.equal(omniEst.monthlyApiUsd, 0.75 * monthlyRuns);
      assert.equal(omniEst.appliedBatchDiscountPercent, 50);

      const zeroEst = estimates.find((r) => r.modelId === undiscountedVideo.id)!;
      assert.equal(zeroEst.appliedBatchDiscountPercent, null);
    }
  });
});

describe('shared token limit checks & infeasible breakeven verdicts', () => {
  it('re-exports identical checkModelTokenLimits from shared/optimizer.ts and shared/pricing.ts', () => {
    assert.strictEqual(optimizerCheckModelTokenLimits, checkModelTokenLimits);
  });

  it('returns null verdict and infeasibleCount=1 for grok-plus at 600,000 prompt tokens on coding', () => {
    const grokPlus = plans.find((p) => p.id === 'grok-plus')!;
    const summary = summarizePlanBreakeven(models, grokPlus, {
      preset: codingPreset,
      monthlyRuns: 300,
      promptContextTokens: 600_000,
    });

    assert.equal(summary.includedRows.length, 1);
    assert.equal(summary.includedRows[0].exceedsContextWindow, true);
    assert.equal(summary.includedRows[0].isFeasible, false);
    assert.ok(
      summary.includedRows[0].costPerTask !== null && summary.includedRows[0].monthlyApiUsd !== null,
      'infeasible row should keep costPerTask and monthlyApiUsd populated for table inspection'
    );
    assert.equal(summary.cheapest, null);
    assert.equal(summary.bestDiff, null);
    assert.equal(summary.pricedCount, 0);
    assert.equal(summary.apiCheaperCount, 0);
    assert.equal(summary.subCheaperCount, 0);
    assert.equal(summary.capExhaustedCount, 0);
    assert.equal(summary.infeasibleCount, 1);
    assert.equal(summary.quotaCaveat, false);
  });

  it('ranks only feasible 1,050,000-context models for copilot-pro at 1,020,000 prompt tokens and excludes anthropic-claude-haiku-5-5', () => {
    const copilotPro = plans.find((p) => p.id === 'copilot-pro')!;
    const summary = summarizePlanBreakeven(models, copilotPro, {
      preset: codingPreset,
      monthlyRuns: 300,
      promptContextTokens: 1_020_000,
    });

    const haikuRow = summary.includedRows.find((r) => r.modelId === 'anthropic-claude-haiku-5-5');
    assert.ok(haikuRow, 'anthropic-claude-haiku-5-5 should remain visible in includedRows');
    assert.equal(haikuRow.exceedsContextWindow, true);
    assert.equal(haikuRow.isFeasible, false);

    assert.ok(summary.cheapest !== null, 'expected a feasible 1,050,000-context model to be selected');
    assert.notEqual(summary.cheapest.modelId, 'anthropic-claude-haiku-5-5');
    assert.equal(summary.cheapest.isFeasible, true);
    const cheapestModel = models.find((m) => m.id === summary.cheapest!.modelId)!;
    assert.ok(
      cheapestModel.contextWindow !== null && cheapestModel.contextWindow >= 1_050_000,
      `expected cheapest model ${cheapestModel.id} to have >= 1,050,000 context window`
    );
    assert.ok(summary.infeasibleCount >= 1);
    assert.equal(summary.apiCheaperCount + summary.subCheaperCount, summary.pricedCount);
  });

  it('agrees between computePresetModelCosts and checkModelTokenLimits at boundary 500,000 prompt tokens on coding and reasoning', () => {
    const reasoningPreset = presets.find((p) => p.id === 'reasoning')!;
    const grok47 = models.find((m) => m.id === 'x-ai-grok-4-7')!;

    for (const preset of [codingPreset, reasoningPreset]) {
      const promptContextTokens = 500_000;
      const task = taskInputForBreakeven(preset, promptContextTokens);
      const limitCheck = checkModelTokenLimits(grok47, task, preset);
      const rows = computePresetModelCosts(models, preset, { promptContextTokens });
      const grokRow = rows.find((r) => r.modelId === 'x-ai-grok-4-7')!;

      assert.equal(limitCheck.exceedsContextWindow, true, `${preset.id}: optimizer limit check should flag grok 4.7`);
      assert.equal(grokRow.exceedsContextWindow, true, `${preset.id}: calculator should flag grok 4.7`);
      assert.equal(grokRow.exceedsMaxOutput, limitCheck.exceedsMaxOutput);
      assert.equal(grokRow.isFeasible, false);
      assert.equal(isModelFeasibleForTask(grok47, task, preset), false);

      // Verify full parity across all active text models for this boundary workload
      for (const row of rows) {
        const model = models.find((m) => m.id === row.modelId)!;
        const expected = checkModelTokenLimits(model, task, preset);
        assert.equal(row.exceedsContextWindow, expected.exceedsContextWindow, `${preset.id} ${model.id}`);
        assert.equal(row.exceedsMaxOutput, expected.exceedsMaxOutput, `${preset.id} ${model.id}`);
        assert.equal(row.isFeasible, isModelFeasibleForTask(model, task, preset), `${preset.id} ${model.id}`);
      }
    }
  });

  it('flags models exceeding maxOutputTokens and excludes them from breakeven verdicts', () => {
    const templateModel = models.find((m) => m.status === 'active' && m.modality === 'text')!;
    const templatePlan = plans.find((p) => p.status === 'active' && p.monthlyPriceUsd > 0)!;

    const smallOutputCheap: Model = {
      ...structuredClone(templateModel),
      id: 'synth-small-output',
      name: 'Synth Small Output',
      contextWindow: 1_000_000,
      maxOutputTokens: 500,
      officialPricing: {
        ...templateModel.officialPricing,
        inputPer1M: 0.1,
        cachedInputPer1M: 0.05,
        outputPer1M: 0.2,
      },
    };
    const adequateOutputModel: Model = {
      ...structuredClone(templateModel),
      id: 'synth-adequate-output',
      name: 'Synth Adequate Output',
      contextWindow: 1_000_000,
      maxOutputTokens: 8_000,
      officialPricing: {
        ...templateModel.officialPricing,
        inputPer1M: 2.0,
        cachedInputPer1M: 1.0,
        outputPer1M: 8.0,
      },
    };
    const synthPlan = {
      ...structuredClone(templatePlan),
      id: 'synth-output-plan',
      monthlyPriceUsd: 20,
      annualMonthlyPriceUsd: null,
      monthlyCreditAllowanceUsd: null,
      includedModelIds: [smallOutputCheap.id, adequateOutputModel.id],
    };

    // codingPreset has outputTokens = 1,200 > 500
    const summary = summarizePlanBreakeven([smallOutputCheap, adequateOutputModel], synthPlan, {
      preset: codingPreset,
      monthlyRuns: 300,
    });

    const smallRow = summary.includedRows.find((r) => r.modelId === smallOutputCheap.id)!;
    assert.equal(smallRow.exceedsContextWindow, false);
    assert.equal(smallRow.exceedsMaxOutput, true);
    assert.equal(smallRow.isFeasible, false);
    assert.ok(smallRow.costPerTask !== null && smallRow.monthlyApiUsd !== null);

    assert.equal(summary.infeasibleCount, 1);
    assert.equal(summary.pricedCount, 1);
    assert.equal(summary.cheapest?.modelId, adequateOutputModel.id);

    // Also verify all-infeasible when only the small-output model is included
    const onlySmallPlan = { ...synthPlan, includedModelIds: [smallOutputCheap.id] };
    const allInfeasibleSummary = summarizePlanBreakeven([smallOutputCheap], onlySmallPlan, {
      preset: codingPreset,
      monthlyRuns: 300,
    });
    assert.equal(allInfeasibleSummary.cheapest, null);
    assert.equal(allInfeasibleSummary.bestDiff, null);
    assert.equal(allInfeasibleSummary.infeasibleCount, 1);
    assert.equal(allInfeasibleSummary.apiCheaperCount, 0);
    assert.equal(allInfeasibleSummary.subCheaperCount, 0);
  });
});

describe('formatMonthlyUsd', () => {
  it('matches fresh Intl.NumberFormat output across edge values', () => {
    const reference = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });

    assert.equal(formatMonthlyUsd(null), '미공개');
    assert.equal(formatMonthlyUsd(Number.NaN), '미공개');

    for (const value of [0, 0.004, 0.005, 0.01, 1.5, 20, 199.995, 1234.56, 1000000.789, -12.34]) {
      assert.equal(formatMonthlyUsd(value), reference.format(value));
    }
  });
});

describe('credit-cap breakeven guards, overage policies, and three-way parity verdicts', () => {
  const templateModel = models.find((m) => m.status === 'active' && m.modality === 'text')!;
  const templatePlan = plans.find((p) => p.id === 'claude-max')!;

  it('returns null breakevenRunsPerMonth and cost-parity verdicts above cap for 1:1 credit-matched claude-max and claude-ultra', () => {
    const cases = [
      { planId: 'claude-max', monthlyRuns: 15_000 },
      { planId: 'claude-ultra', monthlyRuns: 20_000 },
    ] as const;

    for (const { planId, monthlyRuns } of cases) {
      const plan = plans.find((p) => p.id === planId)!;
      assert.ok(plan, `expected ${planId} in plans.json`);
      const summary = summarizePlanBreakeven(models, plan, {
        preset: codingPreset,
        monthlyRuns,
        promptContextTokens: 200_000,
      });

      assert.ok(summary.pricedCount > 0, `expected priced models for ${planId}`);
      assert.equal(summary.subCheaperCount, 0, `${planId} must never beat API`);
      assert.equal(
        summary.parityCount,
        summary.pricedCount,
        `${planId} at ${monthlyRuns}x200K must tie on all priced models`
      );
      assert.equal(summary.apiCheaperCount, 0);

      for (const row of summary.includedRows) {
        if (row.costPerTask === null) continue;
        const model = models.find((m) => m.id === row.modelId)!;
        const cmp = breakevenForPlan(
          model,
          plan,
          { preset: codingPreset, monthlyRuns, promptContextTokens: 200_000 },
          row.costPerTask
        );
        assert.equal(cmp.breakevenRunsPerMonth, null, `${planId}/${row.modelId} must have null breakeven`);
        assert.ok(cmp.capExhaustionRunsPerMonth !== null && cmp.capExhaustionRunsPerMonth > 0);
        assert.equal(cmp.costVerdict, 'cost-parity');
        assert.equal(cmp.subscriptionCheaper, false);
      }
    }
  });

  it('preserves positive breakeven counts and subscription-cheaper verdicts on subsidized Copilot credit plans', () => {
    for (const planId of ['copilot-pro', 'copilot-pro-plus', 'copilot-max']) {
      const plan = plans.find((p) => p.id === planId)!;
      assert.ok(plan, `expected ${planId} in plans.json`);
      assert.ok(
        plan.monthlyCreditAllowanceUsd !== null && plan.monthlyCreditAllowanceUsd > plan.monthlyPriceUsd,
        `${planId} should have credit allowance above base fee`
      );
      const includedModel = models.find(
        (m) =>
          m.status === 'active' &&
          m.modality === 'text' &&
          plan.includedModelIds.includes(m.id) &&
          costPerTaskFromPreset(m, codingPreset) !== null
      )!;
      assert.ok(includedModel, `expected priced included model for ${planId}`);

      const perTask = costPerTaskFromPreset(includedModel, codingPreset)!;
      const expectedBreakeven = plan.monthlyPriceUsd / perTask;
      const runsAboveCap = Math.ceil((plan.monthlyCreditAllowanceUsd! * 1.5) / perTask);
      const cmp = breakevenForPlan(
        includedModel,
        plan,
        { preset: codingPreset, monthlyRuns: runsAboveCap },
        perTask
      );

      assert.ok(cmp.breakevenRunsPerMonth !== null);
      assert.ok(Math.abs(cmp.breakevenRunsPerMonth - expectedBreakeven) < 1e-6);
      assert.equal(cmp.costVerdict, 'subscription-cheaper');
      assert.equal(cmp.subscriptionCheaper, true);
    }
  });

  it('computes 1:1 overage and guards unreachable breakeven for payg-api and hard-cap credit plans', () => {
    const paygPlan = {
      ...structuredClone(templatePlan),
      id: 'synth-payg-100',
      monthlyPriceUsd: 100,
      annualMonthlyPriceUsd: null,
      monthlyCreditAllowanceUsd: 100,
      overagePolicy: 'payg-api' as const,
      overageCreditMultiplier: null,
      includedModelIds: [templateModel.id],
    };

    const paygOverCap = breakevenForPlan(
      templateModel,
      paygPlan,
      { preset: codingPreset, monthlyRuns: 1 },
      150
    );
    assert.equal(paygOverCap.capExhausted, true);
    assert.equal(paygOverCap.overageCostUsd, 50);
    assert.equal(paygOverCap.effectiveMonthlyPlanUsd, 150);
    assert.equal(paygOverCap.breakevenRunsPerMonth, null);
    assert.equal(paygOverCap.costVerdict, 'cost-parity');
    assert.equal(paygOverCap.subscriptionCheaper, false);

    const hardCapPlan = {
      ...structuredClone(templatePlan),
      id: 'synth-hardcap-100',
      monthlyPriceUsd: 100,
      annualMonthlyPriceUsd: null,
      monthlyCreditAllowanceUsd: 100,
      overagePolicy: 'hard-cap' as const,
      overageCreditMultiplier: null,
      includedModelIds: [templateModel.id],
    };

    const hardCapCmp = breakevenForPlan(
      templateModel,
      hardCapPlan,
      { preset: codingPreset, monthlyRuns: 1 },
      80
    );
    assert.equal(hardCapCmp.breakevenRunsPerMonth, null);
    assert.equal(hardCapCmp.costVerdict, 'api-cheaper');
    assert.equal(hardCapCmp.subscriptionCheaper, false);
  });

  it('handles non-1:1 topup-credits multipliers (>1 unreachable, <1 exact post-cap breakeven) and $0.005 parity tolerance', () => {
    const premiumOveragePlan = {
      ...structuredClone(templatePlan),
      id: 'synth-topup-1.5x',
      monthlyPriceUsd: 100,
      annualMonthlyPriceUsd: null,
      monthlyCreditAllowanceUsd: 100,
      overagePolicy: 'topup-credits' as const,
      overageCreditMultiplier: 1.5,
      includedModelIds: [templateModel.id],
    };

    const overCapPremium = breakevenForPlan(
      templateModel,
      premiumOveragePlan,
      { preset: codingPreset, monthlyRuns: 1 },
      140
    );
    assert.equal(overCapPremium.overageCostUsd, 60);
    assert.equal(overCapPremium.effectiveMonthlyPlanUsd, 160);
    assert.equal(overCapPremium.breakevenRunsPerMonth, null);
    assert.equal(overCapPremium.costVerdict, 'api-cheaper');
    assert.equal(overCapPremium.subscriptionCheaper, false);

    // Base $100, allowance $80, discounted overage 0.5x -> breakeven at API spend = (100 - 80*0.5) / (1 - 0.5) = $120
    const discountedOveragePlan = {
      ...structuredClone(templatePlan),
      id: 'synth-topup-0.5x',
      monthlyPriceUsd: 100,
      annualMonthlyPriceUsd: null,
      monthlyCreditAllowanceUsd: 80,
      overagePolicy: 'topup-credits' as const,
      overageCreditMultiplier: 0.5,
      includedModelIds: [templateModel.id],
    };

    // At $0.50/run, breakeven is $120 / $0.50 = 240 runs/month
    const atBreakeven = breakevenForPlan(
      templateModel,
      discountedOveragePlan,
      { preset: codingPreset, monthlyRuns: 240 },
      0.5
    );
    assert.ok(atBreakeven.breakevenRunsPerMonth !== null);
    assert.ok(Math.abs(atBreakeven.breakevenRunsPerMonth - 240) < 1e-9);
    assert.equal(atBreakeven.effectiveMonthlyPlanUsd, 120);
    assert.equal(atBreakeven.costVerdict, 'cost-parity');
    assert.equal(atBreakeven.subscriptionCheaper, false);

    // Above breakeven (260 runs -> $130 API vs $100 + $50*0.5 = $125 plan)
    const aboveBreakeven = breakevenForPlan(
      templateModel,
      discountedOveragePlan,
      { preset: codingPreset, monthlyRuns: 260 },
      0.5
    );
    assert.equal(aboveBreakeven.effectiveMonthlyPlanUsd, 125);
    assert.equal(aboveBreakeven.costVerdict, 'subscription-cheaper');
    assert.equal(aboveBreakeven.subscriptionCheaper, true);

    // Display-precision tolerance ($0.005): $100.004 API vs $100 plan -> cost-parity
    const nearTie = breakevenForPlan(
      templateModel,
      {
        ...structuredClone(templatePlan),
        id: 'synth-flat-100',
        monthlyPriceUsd: 100,
        annualMonthlyPriceUsd: null,
        monthlyCreditAllowanceUsd: null,
        overagePolicy: 'slow-queue' as const,
        overageCreditMultiplier: null,
        includedModelIds: [templateModel.id],
      },
      { preset: codingPreset, monthlyRuns: 1 },
      100.004
    );
    assert.equal(nearTie.costVerdict, 'cost-parity');
    assert.equal(nearTie.subscriptionCheaper, false);
  });
});

describe('multi-turn agentic breakeven & peak token limit validation', () => {
  it('preserves agentic fields in taskInputForBreakeven and validates peak final-turn context and scaled reasoning output', () => {
    const agenticPreset = {
      ...codingPreset,
      inputTokens: 100_000,
      cachedInputTokens: 0,
      cacheWriteTokens: 10_000,
      outputTokens: 50_000,
      turnsPerRun: 6,
      contextGrowthPerTurn: 100_000,
      reasoningTokenMultiplier: 3,
    };

    const task = taskInputForBreakeven(agenticPreset);
    assert.equal(task.turnsPerRun, 6);
    assert.equal(task.contextGrowthPerTurn, 100_000);
    assert.equal(task.cacheWriteTokens, 10_000);
    assert.equal(task.reasoningTokenMultiplier, 3);

    // Peak prompt = 100k + 10k + 5 * 100k = 610k
    // x-ai-grok-4-7 has contextWindow=500k (exceeded!) and maxOutputTokens=500k (150k <= 500k)
    // anthropic-claude-sonnet-5-5 has contextWindow=1M (610k <= 1M), isReasoning=true, maxOutputTokens=128k (50k * 3 = 150k > 128k -> exceeded!)
    // anthropic-claude-haiku-5-5 has contextWindow=1M, isReasoning=false, maxOutputTokens=128k (50k * 1 = 50k <= 128k -> OK!)
    const rows = computePresetModelCosts(models, agenticPreset);
    const grok = rows.find((r) => r.modelId === 'x-ai-grok-4-7')!;
    const sonnet = rows.find((r) => r.modelId === 'anthropic-claude-sonnet-5-5')!;
    const haiku = rows.find((r) => r.modelId === 'anthropic-claude-haiku-5-5')!;

    assert.equal(grok.exceedsContextWindow, true);
    assert.equal(grok.exceedsMaxOutput, false);
    assert.equal(sonnet.exceedsContextWindow, false);
    assert.equal(sonnet.exceedsMaxOutput, true);
    assert.equal(sonnet.cacheWriteRatesUndisclosed, false);
    assert.equal(haiku.exceedsContextWindow, false);
    assert.equal(haiku.exceedsMaxOutput, false);
  });
});

describe('off-peak pricingWindow in calculator', () => {
  it('propagates pricingWindow="off-peak" in computePresetModelCosts, estimateModelApi, and breakevenForPlan', () => {
    const summarizePreset = presets.find((p) => p.id === 'summarize')!;
    const stdRows = estimateModelApi(models, {
      preset: summarizePreset,
      monthlyRuns: summarizePreset.runsPerMonthHeavy,
      pricingWindow: 'standard',
    });
    const offPeakRows = estimateModelApi(models, {
      preset: summarizePreset,
      monthlyRuns: summarizePreset.runsPerMonthHeavy,
      pricingWindow: 'off-peak',
    });

    const proStd = stdRows.find((r) => r.modelId === 'deepseek-deepseek-v4-pro')!;
    const proOff = offPeakRows.find((r) => r.modelId === 'deepseek-deepseek-v4-pro')!;
    assert.ok(proStd.monthlyApiUsd !== null && proStd.monthlyApiUsd > 0);
    assert.ok(proOff.monthlyApiUsd !== null && proOff.monthlyApiUsd < proStd.monthlyApiUsd);
    assert.ok(Math.abs(proOff.monthlyApiUsd / proStd.monthlyApiUsd - 0.5) < 0.05);
    assert.equal(proOff.appliedOffPeak, true);
    assert.equal(proOff.appliedOffPeakDiscountPercent, 50);

    const flashStd = stdRows.find((r) => r.modelId === 'deepseek-deepseek-v4-flash')!;
    const flashOff = offPeakRows.find((r) => r.modelId === 'deepseek-deepseek-v4-flash')!;
    assert.ok(flashStd.monthlyApiUsd !== null && flashStd.monthlyApiUsd > 0);
    assert.ok(flashOff.monthlyApiUsd !== null && flashOff.monthlyApiUsd < flashStd.monthlyApiUsd);
    assert.ok(flashOff.monthlyApiUsd / flashStd.monthlyApiUsd <= 0.65);
    assert.equal(flashOff.appliedOffPeak, true);

    // Peak-only model stays unchanged
    const sonnetStd = stdRows.find((r) => r.modelId === 'anthropic-claude-sonnet-5-5')!;
    const sonnetOff = offPeakRows.find((r) => r.modelId === 'anthropic-claude-sonnet-5-5')!;
    assert.equal(sonnetOff.monthlyApiUsd, sonnetStd.monthlyApiUsd);
    assert.equal(sonnetOff.appliedOffPeak, false);

    // computePresetModelCosts + scalePresetModelCosts matches estimateModelApi for off-peak
    const scaled = scalePresetModelCosts(
      computePresetModelCosts(models, summarizePreset, { pricingWindow: 'off-peak' }),
      summarizePreset.runsPerMonthHeavy
    );
    assert.deepEqual(scaled, offPeakRows);

    // breakevenForPlan uses off-peak cost when pricingWindow is off-peak
    const dsFlash = models.find((m) => m.id === 'deepseek-deepseek-v4-flash')!;
    const synthPlan = {
      ...structuredClone(plans.find((p) => p.id === 'chatgpt-plus')!),
      includedModelIds: ['deepseek-deepseek-v4-flash'],
    };
    const bePeak = breakevenForPlan(dsFlash, synthPlan, {
      preset: summarizePreset,
      monthlyRuns: summarizePreset.runsPerMonthHeavy,
      pricingWindow: 'standard',
    });
    const beOff = breakevenForPlan(dsFlash, synthPlan, {
      preset: summarizePreset,
      monthlyRuns: summarizePreset.runsPerMonthHeavy,
      pricingWindow: 'off-peak',
    });
    // cachedInputPer1M=0.003 drops standard summarize monthly API to $15.69 (< $20 Plus)
    assert.equal(bePeak.subscriptionCheaper, false);
    assert.equal(beOff.subscriptionCheaper, false);
    assert.ok(beOff.breakevenRunsPerMonth! > bePeak.breakevenRunsPerMonth!);
  });
});
