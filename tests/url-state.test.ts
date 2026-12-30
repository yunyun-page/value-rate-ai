import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ModelsDatasetSchema,
  PlansDatasetSchema,
  TaskPresetsDatasetSchema,
  type Model,
  type Plan,
} from '../shared/schema';
import {
  buildCalculatorUrl,
  buildCompareUrl,
  buildModelUrl,
  DEFAULT_DAILY_RUNS,
  getDefaultCompareModelIds,
  getDefaultComparePlanIds,
  parseCalculatorSearch,
  parseCompareIds,
  parseCompareSearch,
  parseCompareSearchFromIndex,
  parseModelsSearch,
} from '../apps/web/src/lib/url-state';
import { parseOptimizerStateFromQuery } from '../shared/optimizer';

const plans = PlansDatasetSchema.parse(
  JSON.parse(readFileSync(new URL('../data/plans.json', import.meta.url), 'utf8'))
);
const models = ModelsDatasetSchema.parse(
  JSON.parse(readFileSync(new URL('../data/models.json', import.meta.url), 'utf8'))
);
const presets = TaskPresetsDatasetSchema.parse(
  JSON.parse(readFileSync(new URL('../data/task-presets.json', import.meta.url), 'utf8'))
);

describe('url-state helpers', () => {
  it('parseCompareIds trims, deduplicates, and caps at 5 items', () => {
    assert.deepEqual(
      parseCompareIds(' a, b , a, c, d, e, f '),
      ['a', 'b', 'c', 'd', 'e']
    );
    assert.deepEqual(parseCompareIds(null), []);
    assert.deepEqual(parseCompareIds(' , , '), []);
  });

  it('getDefaultComparePlanIds picks 3 representative active plans near $20 across vendors', () => {
    const defaults = getDefaultComparePlanIds(plans, 3);
    assert.equal(defaults.length, 3);
    const resolved = defaults.map((id) => plans.find((p) => p.id === id)!);
    assert.ok(resolved.every((p) => p.status === 'active' && p.monthlyPriceUsd > 0));
    const vendors = new Set(resolved.map((p) => p.vendor));
    assert.equal(vendors.size, 3);
  });

  it('getDefaultCompareModelIds picks top 3 active models for the preset', () => {
    const coding = presets.find((p) => p.id === 'coding')!;
    const defaults = getDefaultCompareModelIds(models, coding, 3);
    assert.equal(defaults.length, 3);
    const resolved = defaults.map((id) => models.find((m) => m.id === id)!);
    assert.ok(resolved.every((m) => m.status === 'active'));
  });

  it('parseCompareSearch falls back to defaults when query is empty or has invalid/retired IDs', () => {
    const empty = parseCompareSearch('', plans, models, presets);
    assert.equal(empty.type, 'plans');
    assert.equal(empty.planIds.length, 3);
    assert.equal(empty.modelIds.length, 3);
    assert.equal(empty.presetId, presets[0].id);

    const retiredPlan: Plan = { ...plans[0], id: 'retired-plan-x', status: 'retired' };
    const retiredModel: Model = { ...models[0], id: 'retired-model-x', status: 'retired' };
    const invalid = parseCompareSearch(
      '?type=models&ids=nonexistent,retired-model-x&preset=invalid-preset',
      [...plans, retiredPlan],
      [...models, retiredModel],
      presets
    );
    assert.equal(invalid.type, 'models');
    assert.equal(invalid.modelIds.length, 3);
    assert.ok(!invalid.modelIds.includes('retired-model-x'));
    assert.equal(invalid.presetId, presets[0].id);
  });

  it('parseCompareSearch preserves valid ids, preset, and legacy modelIds param', () => {
    const activeModels = models.filter((m) => m.status === 'active').slice(0, 2);
    const hydrated = parseCompareSearch(
      `?type=models&ids=${activeModels.map((m) => m.id).join(',')}&preset=reasoning`,
      plans,
      models,
      presets
    );
    assert.equal(hydrated.type, 'models');
    assert.deepEqual(
      hydrated.modelIds,
      activeModels.map((m) => m.id)
    );
    assert.equal(hydrated.presetId, 'reasoning');

    const legacy = parseCompareSearch(
      `?modelIds=${activeModels[0].id}`,
      plans,
      models,
      presets
    );
    assert.equal(legacy.type, 'models');
    assert.deepEqual(legacy.modelIds, [activeModels[0].id]);
  });

  it('parseCompareSearchFromIndex matches parseCompareSearch across defaults, ids, presets, legacy modelIds, and retired filtering', () => {
    const retiredPlan: Plan = { ...plans[0], id: 'retired-plan-idx', status: 'retired' };
    const retiredModel: Model = { ...models[0], id: 'retired-model-idx', status: 'retired' };
    const allPlans = [...plans, retiredPlan];
    const allModels = [...models, retiredModel];

    const defaultPlanIds = getDefaultComparePlanIds(allPlans, 3);
    const presetIds = presets.map((p) => p.id);
    const defaultModelIdsByPreset = Object.fromEntries(
      presets.map((preset) => [preset.id, getDefaultCompareModelIds(allModels, preset, 3)])
    );
    const indexInput = {
      planIndex: allPlans.map((p) => ({ id: p.id, status: p.status })),
      modelIndex: allModels.map((m) => ({ id: m.id, status: m.status })),
      defaultPlanIds,
      defaultModelIdsByPreset,
      presetIds,
    };

    const activeModels = models.filter((m) => m.status === 'active').slice(0, 2);
    const activePlans = plans.filter((p) => p.status === 'active').slice(0, 2);
    const queries = [
      '',
      '?type=models',
      '?type=models&preset=reasoning',
      `?type=plans&ids=${activePlans.map((p) => p.id).join(',')}`,
      `?type=models&ids=${activeModels.map((m) => m.id).join(',')}&preset=reasoning`,
      `?modelIds=${activeModels[0].id}`,
      '?type=models&ids=nonexistent,retired-model-idx&preset=invalid-preset',
      '?type=plans&ids=nonexistent,retired-plan-idx',
    ];

    for (const qs of queries) {
      assert.deepEqual(
        parseCompareSearchFromIndex(qs, indexInput),
        parseCompareSearch(qs, allPlans, allModels, presets),
        `parseCompareSearchFromIndex mismatch for "${qs}"`
      );
    }
  });

  it('buildCompareUrl includes preset only in model mode and caps ids at 5', () => {
    assert.equal(
      buildCompareUrl({ type: 'plans', ids: ['p1', 'p2'], presetId: 'coding' }),
      '/compare?type=plans&ids=p1%2Cp2'
    );
    assert.equal(
      buildCompareUrl({
        type: 'models',
        ids: ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'],
        presetId: 'reasoning',
      }),
      '/compare?type=models&ids=m1%2Cm2%2Cm3%2Cm4%2Cm5&preset=reasoning'
    );
  });

  it('parseCalculatorSearch validates plan, preset, and daily bounds (1..200)', () => {
    const paidPlan = plans.find((p) => p.status === 'active' && p.monthlyPriceUsd > 0)!;
    const freePlan = plans.find((p) => p.status === 'active' && p.monthlyPriceUsd === 0)!;
    const retiredPlan: Plan = { ...paidPlan, id: 'retired-paid', status: 'retired' };

    const valid = parseCalculatorSearch(
      `?plan=${paidPlan.id}&preset=summarize&daily=45`,
      plans,
      presets
    );
    assert.equal(valid.planId, paidPlan.id);
    assert.equal(valid.presetId, 'summarize');
    assert.equal(valid.dailyRuns, 45);

    const invalid = parseCalculatorSearch(
      `?plan=${freePlan.id}&preset=nope&daily=999`,
      plans,
      presets
    );
    assert.notEqual(invalid.planId, freePlan.id);
    assert.equal(invalid.presetId, presets[0].id);
    assert.equal(invalid.dailyRuns, DEFAULT_DAILY_RUNS);

    const retiredAndNan = parseCalculatorSearch(
      '?plan=retired-paid&daily=abc',
      [...plans, retiredPlan],
      presets
    );
    assert.notEqual(retiredAndNan.planId, 'retired-paid');
    assert.equal(retiredAndNan.dailyRuns, DEFAULT_DAILY_RUNS);

    const zeroDaily = parseCalculatorSearch('?daily=0', plans, presets);
    assert.equal(zeroDaily.dailyRuns, DEFAULT_DAILY_RUNS);
  });

  it('buildCalculatorUrl encodes provided options cleanly', () => {
    assert.equal(
      buildCalculatorUrl({ planId: 'claude-pro', presetId: 'coding', dailyRuns: 25 }),
      '/calculator?plan=claude-pro&preset=coding&daily=25'
    );
    assert.equal(buildCalculatorUrl({}), '/calculator');
  });

  it('parseModelsSearch resolves ?model=, falls back on invalid/retired, and reads ?q=', () => {
    const activeModel = models.find((m) => m.status === 'active')!;
    const retiredModel: Model = { ...activeModel, id: 'retired-m', status: 'retired' };

    const byModel = parseModelsSearch(
      `?model=${encodeURIComponent(activeModel.id)}`,
      models,
      presets
    );
    assert.equal(byModel.highlightedModelId, activeModel.id);
    assert.equal(byModel.searchQuery, activeModel.name);

    const byRetired = parseModelsSearch(
      '?model=retired-m&q=fallback-query',
      [...models, retiredModel],
      presets
    );
    assert.equal(byRetired.highlightedModelId, null);
    assert.equal(byRetired.searchQuery, 'fallback-query');

    assert.equal(
      buildModelUrl('claude-sonnet-4'),
      '/models?model=claude-sonnet-4'
    );
  });

  it('hydrates standalone ?batch=1 optimizer URLs and guards batch in WorkloadOptimizer', () => {
    const parsed = parseOptimizerStateFromQuery('?batch=1', presets);
    assert.equal(parsed.query.useBatchDiscount, true);
    assert.equal(parsed.query.presetId, presets[0].id);

    const parsedOff = parseOptimizerStateFromQuery('?batch=0', presets);
    assert.equal(parsedOff.query.useBatchDiscount, false);

    const optimizerSrc = readFileSync(
      new URL('../apps/web/src/components/WorkloadOptimizer.tsx', import.meta.url),
      'utf8'
    );
    const guardMatch = optimizerSrc.match(/const hasOptimizerParam\s*=\s*\[([\s\S]*?)\]\.some/);
    assert.ok(guardMatch, 'WorkloadOptimizer must define hasOptimizerParam key list');
    assert.ok(
      /'batch'/.test(guardMatch[1]),
      "WorkloadOptimizer hasOptimizerParam must include 'batch' for standalone ?batch=1 hydration"
    );
  });
});
