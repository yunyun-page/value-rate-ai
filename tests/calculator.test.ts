import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ModelsDatasetSchema,
  PlansDatasetSchema,
  TaskPresetsDatasetSchema,
} from '../shared/schema.ts';
import {
  breakevenForPlan,
  estimateModelApi,
  resolvePlanMonthlyPrice,
  summarizePlanBreakeven,
} from '../shared/calculator.ts';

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
