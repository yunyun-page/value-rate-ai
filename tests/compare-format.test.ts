import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ModelsDatasetSchema,
  PlansDatasetSchema,
  TaskPresetsDatasetSchema,
} from '../shared/schema.ts';
import { batchCostPerTaskUsd, valueRateBreakdownForPreset } from '../shared/pricing.ts';
import {
  BEST_FOR_TASK_LABELS,
  formatBestForTask,
  formatLongContextSurcharge,
  formatMonthlyUsd,
  formatOverageCreditMultiplier,
  formatPresetScenario,
  formatTaskCostUsd,
  formatThresholdTokens,
  PERFORMANCE_TIER_LABELS,
} from '../apps/web/src/lib/format.ts';
import {
  projectCompareModels,
  projectComparePlans,
  projectTaskPresets,
} from '../apps/web/src/lib/island-props.ts';

const plans = PlansDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/plans.json'), 'utf-8'))
);
const models = ModelsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/models.json'), 'utf-8'))
);
const presets = TaskPresetsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/task-presets.json'), 'utf-8'))
);

describe('compare Korean label helpers', () => {
  it('maps all ModelPerformanceTier values to Korean labels', () => {
    assert.equal(PERFORMANCE_TIER_LABELS.frontier, '프론티어');
    assert.equal(PERFORMANCE_TIER_LABELS.balanced, '균형형');
    assert.equal(PERFORMANCE_TIER_LABELS.economy, '경제형');
  });

  it('maps known bestForTasks keys to Korean labels and falls back for unknown keys', () => {
    assert.equal(BEST_FOR_TASK_LABELS.coding, '코딩');
    assert.equal(BEST_FOR_TASK_LABELS.chat, '대화');
    assert.equal(BEST_FOR_TASK_LABELS.summarize, '요약');
    assert.equal(BEST_FOR_TASK_LABELS.reasoning, '추론');
    assert.equal(BEST_FOR_TASK_LABELS.multimodal, '멀티모달');

    assert.equal(formatBestForTask('coding'), '코딩');
    assert.equal(formatBestForTask('chat'), '대화');
    assert.equal(formatBestForTask('summarize'), '요약');
    assert.equal(formatBestForTask('reasoning'), '추론');
    assert.equal(formatBestForTask('multimodal'), '멀티모달');
    assert.equal(formatBestForTask('unknown-custom-task'), 'unknown-custom-task');
  });

  it('covers all performanceTier and bestForTasks values present in verified datasets', () => {
    assert.ok(models.length > 0, 'models dataset should be non-empty');
    for (const model of models) {
      const label = PERFORMANCE_TIER_LABELS[model.performanceTier];
      assert.ok(label && label.length > 0, `missing label for ${model.performanceTier}`);
      assert.notEqual(label, model.performanceTier, `label for ${model.id} should be localized`);
    }

    assert.ok(plans.length > 0, 'plans dataset should be non-empty');
    for (const plan of plans) {
      for (const task of plan.bestForTasks) {
        const label = formatBestForTask(task);
        assert.ok(label.length > 0, `empty label for task ${task}`);
        assert.ok(
          task in BEST_FOR_TASK_LABELS,
          `plan ${plan.id} task "${task}" should have a Korean label in BEST_FOR_TASK_LABELS`
        );
      }
    }
  });
});

describe('compare pricing rows and preset-aware scoring helpers', () => {
  it('formats per-task costs with 4 decimals and handles zero and null', () => {
    assert.equal(formatTaskCostUsd(0.0603), '$0.0603');
    assert.equal(formatTaskCostUsd(0.03015), '$0.0302');
    assert.equal(formatTaskCostUsd(0), '$0.0000');
    assert.equal(formatTaskCostUsd(null), '미공개');
  });

  it('formats long-context thresholds and surcharges without inventing missing rates', () => {
    assert.equal(formatThresholdTokens(272_000), '272K');
    assert.equal(formatThresholdTokens(200_000), '200K');
    assert.equal(formatThresholdTokens(1_000_000), '1M');

    assert.equal(
      formatLongContextSurcharge({
        longContextThreshold: null,
        longContextInputPer1M: null,
        longContextOutputPer1M: null,
      }),
      null
    );
    assert.equal(
      formatLongContextSurcharge({
        longContextThreshold: 272_000,
        longContextInputPer1M: 10,
        longContextOutputPer1M: 45,
      }),
      '>272K · $10.00 / $45.00'
    );
    assert.equal(
      formatLongContextSurcharge({
        longContextThreshold: 200_000,
        longContextInputPer1M: null,
        longContextOutputPer1M: null,
      }),
      '>200K · 미공개'
    );
  });

  it('formats overage credit multipliers and handles null', () => {
    assert.equal(formatOverageCreditMultiplier(1), '1x');
    assert.equal(formatOverageCreditMultiplier(1.25), '1.25x');
    assert.equal(formatOverageCreditMultiplier(null), null);
  });

  it('computes reasoning preset scoring, long-context surcharge, batch cost, and plan credit pools on synthetic fixtures', () => {
    const reasoningPreset = {
      id: 'reasoning',
      label: '추론 · 분석',
      modality: 'text' as const,
      inputTokens: 5_000,
      cachedInputTokens: 2_000,
      outputTokens: 3_000,
      runsPerMonthLight: 30,
      runsPerMonthHeavy: 300,
    };
    assert.equal(formatPresetScenario(reasoningPreset), '입력 5,000 / 캐시 2,000 / 출력 3,000 tok');

    const reasoningModel = {
      modality: 'text' as const,
      benchmarks: { general: 87, coding: 79, reasoning: 92.3 },
      officialPricing: {
        inputPer1M: 3,
        cachedInputPer1M: 0.15,
        outputPer1M: 15,
        longContextThreshold: null,
        longContextInputPer1M: null,
        longContextCachedInputPer1M: null,
        longContextOutputPer1M: null,
        batchDiscountPercent: 50,
      },
    };
    const breakdown = valueRateBreakdownForPreset(reasoningModel, reasoningPreset);
    assert.equal(breakdown.valueScore, 67.4);
    assert.equal(breakdown.usedGeneralFallback, false);
    assert.equal(formatTaskCostUsd(breakdown.costPerTask), '$0.0603');
    const batchCost = batchCostPerTaskUsd(reasoningModel, {
      inputTokens: reasoningPreset.inputTokens,
      cachedInputTokens: reasoningPreset.cachedInputTokens,
      outputTokens: reasoningPreset.outputTokens,
    });
    assert.equal(formatTaskCostUsd(batchCost), '$0.0302');
    assert.equal(formatLongContextSurcharge(reasoningModel.officialPricing), null);

    const longContextModel = {
      officialPricing: {
        inputPer1M: 5,
        cachedInputPer1M: 0.5,
        outputPer1M: 30,
        longContextThreshold: 272_000,
        longContextInputPer1M: 10,
        longContextCachedInputPer1M: 1,
        longContextOutputPer1M: 45,
        batchDiscountPercent: 50,
      },
    };
    assert.equal(
      formatLongContextSurcharge(longContextModel.officialPricing),
      '>272K · $10.00 / $45.00'
    );
    assert.equal(longContextModel.officialPricing.batchDiscountPercent, 50);

    const planWith100Credits = {
      monthlyCreditAllowanceUsd: 100,
      overageCreditMultiplier: 1,
    };
    const planWith200Credits = {
      monthlyCreditAllowanceUsd: 200,
      overageCreditMultiplier: 1,
    };
    const planWithoutCredits = {
      monthlyCreditAllowanceUsd: null,
      overageCreditMultiplier: null,
    };
    assert.equal(formatMonthlyUsd(planWith100Credits.monthlyCreditAllowanceUsd), '$100.00');
    assert.equal(formatMonthlyUsd(planWith200Credits.monthlyCreditAllowanceUsd), '$200.00');
    assert.equal(formatMonthlyUsd(planWithoutCredits.monthlyCreditAllowanceUsd), '미공개');
    assert.equal(formatOverageCreditMultiplier(planWith100Credits.overageCreditMultiplier), '1x');
    assert.equal(formatOverageCreditMultiplier(planWith200Credits.overageCreditMultiplier), '1x');
    assert.equal(formatOverageCreditMultiplier(planWithoutCredits.overageCreditMultiplier), null);
  });

  it('preserves formatting invariants and projection parity across live datasets', () => {
    const compareModels = projectCompareModels(models);
    const comparePlans = projectComparePlans(plans);
    const comparePresets = projectTaskPresets(presets);

    assert.ok(models.length > 0 && plans.length > 0 && presets.length > 0);
    assert.equal(compareModels.length, models.length);
    assert.equal(comparePlans.length, plans.length);
    assert.equal(comparePresets.length, presets.length);

    for (let i = 0; i < presets.length; i += 1) {
      const fullPreset = presets[i]!;
      const projectedPreset = comparePresets[i]!;
      const fullScenario = formatPresetScenario(fullPreset);
      const projectedScenario = formatPresetScenario(projectedPreset);
      assert.equal(projectedScenario, fullScenario);
      assert.ok(projectedScenario.length > 0, `empty scenario for preset ${fullPreset.id}`);
      assert.ok(!projectedScenario.includes('NaN'), `NaN in scenario for preset ${fullPreset.id}`);
    }

    for (let i = 0; i < models.length; i += 1) {
      const fullModel = models[i]!;
      const projectedModel = compareModels[i]!;

      const fullSurcharge = formatLongContextSurcharge(fullModel.officialPricing);
      const projectedSurcharge = formatLongContextSurcharge(projectedModel.officialPricing);
      assert.equal(projectedSurcharge, fullSurcharge);
      if (projectedModel.officialPricing.longContextThreshold != null) {
        assert.ok(
          projectedSurcharge !== null &&
            projectedSurcharge.startsWith('>') &&
            !projectedSurcharge.includes('NaN'),
          `invalid long-context surcharge for ${fullModel.id}: ${projectedSurcharge}`
        );
      }

      assert.equal(
        projectedModel.officialPricing.batchDiscountPercent,
        fullModel.officialPricing.batchDiscountPercent
      );

      for (let j = 0; j < presets.length; j += 1) {
        const fullPreset = presets[j]!;
        const projectedPreset = comparePresets[j]!;

        const fullBreakdown = valueRateBreakdownForPreset(fullModel, fullPreset);
        const projectedBreakdown = valueRateBreakdownForPreset(projectedModel, projectedPreset);
        assert.deepEqual(projectedBreakdown, fullBreakdown);

        const formattedCost = formatTaskCostUsd(projectedBreakdown.costPerTask);
        assert.ok(
          !formattedCost.includes('NaN'),
          `NaN task cost for ${fullModel.id} on ${fullPreset.id}`
        );

        if (fullPreset.modality === 'text') {
          const task = {
            inputTokens: projectedPreset.inputTokens,
            cachedInputTokens: projectedPreset.cachedInputTokens,
            outputTokens: projectedPreset.outputTokens,
          };
          const fullBatchCost = batchCostPerTaskUsd(fullModel, task);
          const projectedBatchCost = batchCostPerTaskUsd(projectedModel, task);
          assert.equal(projectedBatchCost, fullBatchCost);

          const formattedBatchCost = formatTaskCostUsd(projectedBatchCost);
          assert.ok(
            !formattedBatchCost.includes('NaN'),
            `NaN batch cost for ${fullModel.id} on ${fullPreset.id}`
          );
          if (
            projectedModel.officialPricing.batchDiscountPercent != null &&
            projectedModel.officialPricing.batchDiscountPercent > 0 &&
            projectedBreakdown.costPerTask !== null
          ) {
            assert.ok(
              projectedBatchCost !== null &&
                projectedBatchCost <= projectedBreakdown.costPerTask &&
                formattedBatchCost.startsWith('$'),
              `invalid batch cost for ${fullModel.id} on ${fullPreset.id}: ${formattedBatchCost}`
            );
          }
        }
      }
    }

    for (let i = 0; i < plans.length; i += 1) {
      const fullPlan = plans[i]!;
      const projectedPlan = comparePlans[i]!;

      assert.equal(projectedPlan.monthlyCreditAllowanceUsd, fullPlan.monthlyCreditAllowanceUsd);
      assert.equal(projectedPlan.overageCreditMultiplier, fullPlan.overageCreditMultiplier);

      const fullCreditLabel = formatMonthlyUsd(fullPlan.monthlyCreditAllowanceUsd);
      const projectedCreditLabel = formatMonthlyUsd(projectedPlan.monthlyCreditAllowanceUsd);
      assert.equal(projectedCreditLabel, fullCreditLabel);
      assert.ok(!projectedCreditLabel.includes('NaN'), `NaN credit label for ${fullPlan.id}`);
      if (projectedPlan.monthlyCreditAllowanceUsd != null) {
        assert.ok(
          projectedCreditLabel.startsWith('$'),
          `expected USD credit label for ${fullPlan.id}: ${projectedCreditLabel}`
        );
      }

      const fullMultiplierLabel = formatOverageCreditMultiplier(fullPlan.overageCreditMultiplier);
      const projectedMultiplierLabel = formatOverageCreditMultiplier(
        projectedPlan.overageCreditMultiplier
      );
      assert.equal(projectedMultiplierLabel, fullMultiplierLabel);
      if (projectedPlan.overageCreditMultiplier != null) {
        assert.ok(
          projectedMultiplierLabel !== null &&
            projectedMultiplierLabel.endsWith('x') &&
            !projectedMultiplierLabel.includes('NaN'),
          `invalid overage multiplier for ${fullPlan.id}: ${projectedMultiplierLabel}`
        );
      }
    }
  });
});
