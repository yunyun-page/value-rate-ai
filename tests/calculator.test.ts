import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ModelsDatasetSchema,
  PlansDatasetSchema,
  TaskPresetSchema,
  type Model,
  type TaskPreset,
} from '../shared/schema.ts';
import {
  breakevenForPlan,
  computePresetModelCosts,
  estimateModelApi,
  scalePresetModelCosts,
} from '../shared/calculator.ts';
import { costPerTaskFromPreset } from '../shared/pricing.ts';
import { formatMonthlyUsd } from '../src/lib/format.ts';

const models = ModelsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/models.json'), 'utf-8'))
);
const plans = PlansDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/plans.json'), 'utf-8'))
);
const presets: TaskPreset[] = JSON.parse(
  readFileSync(resolve(process.cwd(), 'data/task-presets.json'), 'utf-8')
).map((p: unknown) => TaskPresetSchema.parse(p));

describe('computePresetModelCosts & scalePresetModelCosts', () => {
  it('matches estimateModelApi across all presets and positive monthlyRuns', () => {
    for (const preset of presets) {
      const baseRows = computePresetModelCosts(models, preset);
      for (const monthlyRuns of [30, 300, 1500, 6000]) {
        const scaled = scalePresetModelCosts(baseRows, monthlyRuns);
        const direct = estimateModelApi(models, { preset, monthlyRuns });
        assert.deepEqual(scaled, direct, `mismatch for preset=${preset.id} runs=${monthlyRuns}`);
      }
    }
  });

  it('preserves modality === null filtering for audio, image, and video models', () => {
    const multimodalPreset: TaskPreset = {
      ...presets[0],
      id: 'multimodal-test',
      modality: null,
    };
    const baseRows = computePresetModelCosts(models, multimodalPreset);
    const modelById = new Map(models.map((m) => [m.id, m]));
    for (const row of baseRows) {
      const m = modelById.get(row.modelId)!;
      assert.equal(m.status, 'active');
      assert.ok(
        ['audio', 'image', 'video'].includes(m.modality),
        `expected multimodal modality, got ${m.modality} for ${m.id}`
      );
    }
  });

  it('excludes inactive models and models with null costPerTask', () => {
    const preset = presets.find((p) => p.modality === 'text') ?? presets[0];
    const activeSample = models.find((m) => m.status === 'active' && m.modality === 'text')!;
    const retiredModel: Model = {
      ...JSON.parse(JSON.stringify(activeSample)),
      id: 'retired-test-model',
      status: 'retired',
    };
    const undisclosedModel: Model = {
      ...JSON.parse(JSON.stringify(activeSample)),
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
      [activeSample.id]
    );
  });

  it('preserves existing monthlyApiUsd sort behavior for non-positive monthlyRuns', () => {
    const preset = presets.find((p) => p.modality === 'text') ?? presets[0];
    const expensive: Model = {
      ...JSON.parse(JSON.stringify(models.find((m) => m.status === 'active' && m.modality === 'text')!)),
      id: 'expensive-model',
      officialPricing: {
        inputPer1M: 10,
        cachedInputPer1M: 5,
        outputPer1M: 20,
        batchDiscountPercent: null,
        longContextThresholdTokens: null,
        longContextInputPer1M: null,
        longContextOutputPer1M: null,
        currency: 'USD',
      },
    };
    const cheap: Model = {
      ...JSON.parse(JSON.stringify(expensive)),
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

describe('breakevenForPlan', () => {
  const paidPlan = plans.find((p) => p.status === 'active' && p.monthlyPriceUsd > 0)!;
  const textPreset = presets.find((p) => p.modality === 'text') ?? presets[0];
  const activeTextModel = models.find(
    (m) => m.status === 'active' && m.modality === 'text' && costPerTaskFromPreset(m, textPreset) !== null
  )!;

  it('produces identical results with and without precomputedCostPerTask', () => {
    const perTask = costPerTaskFromPreset(activeTextModel, textPreset);
    for (const monthlyRuns of [30, 300, 3000, 60000]) {
      const input = { preset: textPreset, monthlyRuns };
      const computed = breakevenForPlan(activeTextModel, paidPlan, input);
      const precomputed = breakevenForPlan(activeTextModel, paidPlan, input, perTask);
      assert.deepEqual(precomputed, computed);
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
      ...JSON.parse(JSON.stringify(activeTextModel)),
      id: 'free-api-model',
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
