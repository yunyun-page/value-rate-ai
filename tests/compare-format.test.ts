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
} from '../src/lib/format.ts';
import {
  projectCompareModels,
  projectComparePlans,
  projectTaskPresets,
} from '../src/lib/island-props.ts';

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

  it('matches reasoning preset scoring, long-context surcharge, batch cost, and plan credit pools on verified data', () => {
    const compareModels = projectCompareModels(models);
    const comparePlans = projectComparePlans(plans);
    const comparePresets = projectTaskPresets(presets);

    const reasoningPreset = comparePresets.find((p) => p.id === 'reasoning');
    assert.ok(reasoningPreset, 'Expected reasoning preset');
    assert.equal(reasoningPreset.label, '추론 · 분석');
    assert.equal(formatPresetScenario(reasoningPreset), '입력 5,000 / 캐시 2,000 / 출력 3,000 tok');

    const geminiNeon = compareModels.find((m) => m.id === 'google-gemini-4-neon');
    assert.ok(geminiNeon, 'Expected google-gemini-4-neon');
    const neonBreakdown = valueRateBreakdownForPreset(geminiNeon, reasoningPreset);
    assert.equal(neonBreakdown.valueScore, 67.4);
    assert.equal(formatTaskCostUsd(neonBreakdown.costPerTask), '$0.0603');
    const neonBatchCost = batchCostPerTaskUsd(geminiNeon, {
      inputTokens: reasoningPreset.inputTokens,
      cachedInputTokens: reasoningPreset.cachedInputTokens,
      outputTokens: reasoningPreset.outputTokens,
    });
    assert.equal(formatTaskCostUsd(neonBatchCost), '$0.0302');

    const gpt56Sol = compareModels.find((m) => m.id === 'openai-gpt-5-6-sol');
    assert.ok(gpt56Sol, 'Expected openai-gpt-5-6-sol');
    assert.equal(
      formatLongContextSurcharge(gpt56Sol.officialPricing),
      '>272K · $10.00 / $45.00'
    );
    assert.equal(gpt56Sol.officialPricing.batchDiscountPercent, 50);

    const claudeMax = comparePlans.find((p) => p.id === 'claude-max');
    const copilotMax = comparePlans.find((p) => p.id === 'copilot-max');
    assert.ok(claudeMax && copilotMax, 'Expected claude-max and copilot-max');
    assert.equal(formatMonthlyUsd(claudeMax.monthlyCreditAllowanceUsd), '$100.00');
    assert.equal(formatMonthlyUsd(copilotMax.monthlyCreditAllowanceUsd), '$200.00');
    assert.equal(formatOverageCreditMultiplier(claudeMax.overageCreditMultiplier), '1x');
    assert.equal(formatOverageCreditMultiplier(copilotMax.overageCreditMultiplier), '1x');
  });
});
