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
import { costPerTaskFromPreset, resolveTaskCost } from '../shared/pricing.ts';
import { formatMonthlyUsd } from '../src/lib/format.ts';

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

  it('never flags any excluded model as subscriptionCheaper across all 15 active paid plans', () => {
    const activePaidPlans = plans.filter(
      (p) => p.status === 'active' && p.monthlyPriceUsd > 0
    );
    assert.equal(activePaidPlans.length, 15);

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
