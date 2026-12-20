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
import { breakevenForPlan, estimateModelApi } from '../shared/calculator.ts';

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
const multimodalPreset = presets.find((p) => p.id === 'multimodal')!;

function cloneModel(
  base: Model,
  overrides: Omit<Partial<Model>, 'officialPricing'> & {
    officialPricing?: Partial<Model['officialPricing']>;
  }
): Model {
  const cloned: Model = JSON.parse(JSON.stringify(base));
  const { officialPricing, ...rest } = overrides;
  return {
    ...cloned,
    ...rest,
    officialPricing: officialPricing
      ? { ...cloned.officialPricing, ...officialPricing }
      : cloned.officialPricing,
  };
}

describe('estimateModelApi', () => {
  it('sorts priced rows by monthlyApiUsd ascending and places null-priced rows after priced rows', () => {
    const base = models.find((m) => m.status === 'active' && m.modality === 'text')!;
    const expensive = cloneModel(base, {
      id: 'test-expensive',
      name: 'Expensive Model',
      officialPricing: { inputPer1M: 10, outputPer1M: 30, cachedInputPer1M: 5 },
    });
    const cheap = cloneModel(base, {
      id: 'test-cheap',
      name: 'Cheap Model',
      officialPricing: { inputPer1M: 0.2, outputPer1M: 0.8, cachedInputPer1M: 0.1 },
    });
    const undisclosed = cloneModel(base, {
      id: 'test-undisclosed',
      name: 'Undisclosed Model',
      officialPricing: { inputPer1M: null, outputPer1M: null, cachedInputPer1M: null },
    });
    const retired = cloneModel(base, {
      id: 'test-retired',
      name: 'Retired Model',
      status: 'retired',
    });

    const rows = estimateModelApi([undisclosed, expensive, retired, cheap], {
      preset: codingPreset,
      monthlyRuns: 300,
    });

    assert.equal(rows.length, 3);
    assert.deepEqual(
      rows.map((r) => r.modelId),
      ['test-cheap', 'test-expensive', 'test-undisclosed']
    );
    assert.ok(rows[0].monthlyApiUsd !== null && rows[1].monthlyApiUsd !== null);
    assert.ok(rows[0].monthlyApiUsd < rows[1].monthlyApiUsd);
    assert.equal(rows[2].costPerTask, null);
    assert.equal(rows[2].monthlyApiUsd, null);
  });

  it('preserves all null-priced rows when every matching model has undisclosed pricing', () => {
    const base = models.find((m) => m.status === 'active' && m.modality === 'text')!;
    const undisclosedA = cloneModel(base, {
      id: 'test-null-a',
      officialPricing: { inputPer1M: null, outputPer1M: null, cachedInputPer1M: null },
    });
    const undisclosedB = cloneModel(base, {
      id: 'test-null-b',
      officialPricing: { inputPer1M: null, outputPer1M: null, cachedInputPer1M: null },
    });

    const rows = estimateModelApi([undisclosedA, undisclosedB], {
      preset: codingPreset,
      monthlyRuns: 300,
    });
    const priced = rows.filter((r) => r.monthlyApiUsd !== null);
    assert.equal(rows.length, 2);
    assert.equal(priced.length, 0);
    assert.equal(rows.length - priced.length, 2);
  });

  it('filters models by preset modality including multimodal (audio/image/video)', () => {
    const multimodalRows = estimateModelApi(models, {
      preset: multimodalPreset,
      monthlyRuns: 300,
    });
    assert.ok(multimodalRows.length > 0);
    const modelById = new Map(models.map((m) => [m.id, m]));
    for (const row of multimodalRows) {
      const model = modelById.get(row.modelId)!;
      assert.notEqual(model.modality, 'text');
      assert.equal(model.status, 'active');
    }
  });
});

describe('breakevenForPlan', () => {
  it('returns null breakeven and subscriptionCheaper=false for models excluded from plan.includedModelIds', () => {
    const chatgptPlus = plans.find((p) => p.id === 'chatgpt-plus')!;
    const excludedModel = models.find(
      (m) =>
        m.status === 'active' &&
        m.modality === 'text' &&
        !chatgptPlus.includedModelIds.includes(m.id)
    )!;

    const result = breakevenForPlan(excludedModel, chatgptPlus, {
      preset: codingPreset,
      monthlyRuns: 100_000,
    });

    assert.equal(result.planId, chatgptPlus.id);
    assert.equal(result.breakevenRunsPerMonth, null);
    assert.equal(result.subscriptionCheaper, false);
  });

  it('computes breakevenRunsPerMonth and subscriptionCheaper for models included in plan.includedModelIds', () => {
    const chatgptPlus = plans.find((p) => p.id === 'chatgpt-plus')!;
    const includedModel = models.find((m) => m.id === chatgptPlus.includedModelIds[0])!;

    const lowUsage = breakevenForPlan(includedModel, chatgptPlus, {
      preset: codingPreset,
      monthlyRuns: 1,
    });
    assert.ok(lowUsage.breakevenRunsPerMonth !== null && lowUsage.breakevenRunsPerMonth > 0);
    assert.equal(lowUsage.subscriptionCheaper, false);

    const highUsage = breakevenForPlan(includedModel, chatgptPlus, {
      preset: codingPreset,
      monthlyRuns: Math.ceil(lowUsage.breakevenRunsPerMonth) + 10,
    });
    assert.equal(highUsage.breakevenRunsPerMonth, lowUsage.breakevenRunsPerMonth);
    assert.equal(highUsage.subscriptionCheaper, true);
  });

  it('returns null breakeven and subscriptionCheaper=false when an included model has undisclosed pricing', () => {
    const chatgptPlus = plans.find((p) => p.id === 'chatgpt-plus')!;
    const includedBase = models.find((m) => m.id === chatgptPlus.includedModelIds[0])!;
    const undisclosedIncluded = cloneModel(includedBase, {
      officialPricing: { inputPer1M: null, outputPer1M: null, cachedInputPer1M: null },
    });

    const result = breakevenForPlan(undisclosedIncluded, chatgptPlus, {
      preset: codingPreset,
      monthlyRuns: 5000,
    });
    assert.equal(result.breakevenRunsPerMonth, null);
    assert.equal(result.subscriptionCheaper, false);
  });
});

describe('production dataset plan scoping', () => {
  it('scopes ChatGPT Plus breakeven strictly to its includedModelIds at 10 and 50 runs/day', () => {
    const chatgptPlus = plans.find((p) => p.id === 'chatgpt-plus')!;
    const includedSet = new Set(chatgptPlus.includedModelIds);
    const includedModels = models.filter((m) => m.status === 'active' && includedSet.has(m.id));
    const excludedModels = models.filter((m) => m.status === 'active' && !includedSet.has(m.id));

    for (const monthlyRuns of [300, 1500]) {
      const input = { preset: codingPreset, monthlyRuns };
      const includedRows = estimateModelApi(includedModels, input);

      assert.equal(includedRows.length, chatgptPlus.includedModelIds.length);
      for (const row of includedRows) {
        assert.ok(includedSet.has(row.modelId), `${row.modelId} should be in includedModelIds`);
      }

      for (const model of excludedModels) {
        const cmp = breakevenForPlan(model, chatgptPlus, input);
        assert.equal(cmp.breakevenRunsPerMonth, null, `${model.id} should not have breakeven`);
        assert.equal(cmp.subscriptionCheaper, false, `${model.id} should never be subscriptionCheaper`);
      }
    }
  });

  it('never flags any excluded model as subscriptionCheaper across all active paid plans', () => {
    const paidPlans = plans.filter((p) => p.status === 'active' && p.monthlyPriceUsd > 0);
    const activeModels = models.filter((m) => m.status === 'active');
    const input = { preset: codingPreset, monthlyRuns: 1500 };

    for (const plan of paidPlans) {
      const includedSet = new Set(plan.includedModelIds);
      for (const model of activeModels) {
        if (includedSet.has(model.id)) continue;
        const cmp = breakevenForPlan(model, plan, input);
        assert.equal(cmp.breakevenRunsPerMonth, null, `${plan.id} vs ${model.id}`);
        assert.equal(cmp.subscriptionCheaper, false, `${plan.id} vs ${model.id}`);
      }
    }
  });

  it('returns zero included rows when a plan has no models matching the multimodal preset', () => {
    const chatgptPlus = plans.find((p) => p.id === 'chatgpt-plus')!;
    const includedSet = new Set(chatgptPlus.includedModelIds);
    const includedModels = models.filter((m) => m.status === 'active' && includedSet.has(m.id));

    const includedMultimodalRows = estimateModelApi(includedModels, {
      preset: multimodalPreset,
      monthlyRuns: 300,
    });
    assert.equal(includedMultimodalRows.length, 0);
  });
});
