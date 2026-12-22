import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ModelsDatasetSchema, PlansDatasetSchema } from '../shared/schema.ts';
import {
  BEST_FOR_TASK_LABELS,
  formatBestForTask,
  PERFORMANCE_TIER_LABELS,
} from '../src/lib/format.ts';

const plans = PlansDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/plans.json'), 'utf-8'))
);
const models = ModelsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/models.json'), 'utf-8'))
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
