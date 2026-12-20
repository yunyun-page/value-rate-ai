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
  buildBriefingUrl,
  buildCalculatorUrl,
  buildCompareUrl,
  buildModelsUrl,
  buildPlansUrl,
  CALCULATOR_DEFAULT_DAILY_RUNS,
  parseCalculatorUrlState,
  parseCompareUrlState,
  parseLeaderboardUrlState,
  parseModelsCatalogUrlState,
  parsePlansUrlState,
  serializeCalculatorUrlState,
  serializeCompareUrlState,
  serializeLeaderboardUrlState,
  serializeModelsCatalogUrlState,
  serializePlansUrlState,
} from '../src/lib/url-state.ts';

const plans = PlansDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/plans.json'), 'utf-8'))
);
const models = ModelsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/models.json'), 'utf-8'))
);
const presets = TaskPresetsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/task-presets.json'), 'utf-8'))
);

const validPresetIds = new Set(presets.map((p) => p.id));
const defaultPresetId = presets[0].id;
const validModelIds = new Set(models.filter((m) => m.status !== 'retired').map((m) => m.id));
const validPlanIds = new Set(plans.map((p) => p.id));
const paidPlans = plans.filter((p) => p.status === 'active' && p.monthlyPriceUsd > 0);
const validPaidPlanIds = new Set(paidPlans.map((p) => p.id));
const defaultPlanId =
  (paidPlans.find((p) => Math.abs(p.monthlyPriceUsd - 20) < 0.001) ?? paidPlans[0]).id;

describe('url-state: leaderboard (/)', () => {
  it('parses valid params and falls back cleanly on invalid ones', () => {
    const parsed = parseLeaderboardUrlState('?preset=reasoning&tier=economy&sort=cost&complete=1', {
      validPresetIds,
      defaultPresetId,
    });
    assert.deepEqual(parsed, {
      presetId: 'reasoning',
      tierFilter: 'economy',
      sortMode: 'cost',
      onlyComplete: true,
    });

    const fallback = parseLeaderboardUrlState('?preset=nope&tier=ultra&sort=random&complete=0', {
      validPresetIds,
      defaultPresetId,
    });
    assert.deepEqual(fallback, {
      presetId: defaultPresetId,
      tierFilter: 'all',
      sortMode: 'value',
      onlyComplete: false,
    });
  });

  it('omits defaults when serializing', () => {
    const empty = serializeLeaderboardUrlState(
      { presetId: defaultPresetId, tierFilter: 'all', sortMode: 'value', onlyComplete: false },
      defaultPresetId
    );
    assert.equal(empty.toString(), '');

    const nonDefault = serializeLeaderboardUrlState(
      { presetId: 'summarize', tierFilter: 'balanced', sortMode: 'intelligence', onlyComplete: true },
      defaultPresetId
    );
    assert.equal(nonDefault.toString(), 'preset=summarize&tier=balanced&sort=intelligence&complete=1');
  });
});

describe('url-state: models catalog (/models)', () => {
  const sampleModelId = models.find((m) => m.status === 'active')!.id;

  it('parses valid params and validates model/minContext/enums', () => {
    const parsed = parseModelsCatalogUrlState(
      `?model=${encodeURIComponent(sampleModelId)}&modality=text&minContext=262144&preset=chat&sort=cost-asc&q=gpt&view=table`,
      { validModelIds, validPresetIds, defaultPresetId }
    );
    assert.deepEqual(parsed, {
      modelId: sampleModelId,
      modality: 'text',
      minContext: 262144,
      presetId: 'chat',
      sortBy: 'cost-asc',
      searchQuery: 'gpt',
      viewMode: 'table',
    });

    const invalid = parseModelsCatalogUrlState(
      '?model=non-existent&modality=3d&minContext=999&preset=bad&sort=bad&view=grid',
      { validModelIds, validPresetIds, defaultPresetId }
    );
    assert.deepEqual(invalid, {
      modelId: null,
      modality: 'all',
      minContext: 0,
      presetId: defaultPresetId,
      sortBy: 'value-desc',
      searchQuery: '',
      viewMode: 'cards',
    });
  });

  it('omits defaults on serialize and builds model URLs', () => {
    const empty = serializeModelsCatalogUrlState(
      {
        modelId: null,
        modality: 'all',
        minContext: 0,
        presetId: defaultPresetId,
        sortBy: 'value-desc',
        searchQuery: '   ',
        viewMode: 'cards',
      },
      defaultPresetId
    );
    assert.equal(empty.toString(), '');
    assert.equal(
      buildModelsUrl({ model: sampleModelId }),
      `/models?model=${encodeURIComponent(sampleModelId)}`
    );
  });
});

describe('url-state: plans directory (/plans)', () => {
  const samplePlanId = plans[0].id;

  it('preserves legacy open and caution query parameters', () => {
    const parsed = parsePlansUrlState(
      `?open=${encodeURIComponent(samplePlanId)}&caution=1&category=coding&bands=free,standard,invalid&q=claude`,
      { validPlanIds }
    );
    assert.deepEqual(parsed, {
      openPlanId: samplePlanId,
      includeCautionRetired: true,
      category: 'coding',
      bands: ['free', 'standard'],
      searchQuery: 'claude',
    });

    const serialized = serializePlansUrlState(parsed);
    assert.equal(serialized.get('open'), samplePlanId);
    assert.equal(serialized.get('caution'), '1');
    assert.equal(serialized.get('category'), 'coding');
    assert.equal(serialized.get('bands'), 'free,standard');
    assert.equal(serialized.get('q'), 'claude');

    assert.equal(buildPlansUrl({ open: samplePlanId }), `/plans?open=${encodeURIComponent(samplePlanId)}`);
  });
});

describe('url-state: calculator (/calculator)', () => {
  const altPaidPlan = paidPlans.find((p) => p.id !== defaultPlanId) ?? paidPlans[0];
  const sampleModelId = models.find((m) => m.status === 'active')!.id;

  it('parses and clamps daily runs, validates plan/preset/model', () => {
    const parsed = parseCalculatorUrlState(
      `?preset=reasoning&daily=75&plan=${encodeURIComponent(altPaidPlan.id)}&model=${encodeURIComponent(sampleModelId)}`,
      { validPresetIds, defaultPresetId, validPaidPlanIds, defaultPlanId, validModelIds }
    );
    assert.deepEqual(parsed, {
      presetId: 'reasoning',
      dailyRuns: 75,
      planId: altPaidPlan.id,
      modelId: sampleModelId,
    });

    const clampedHigh = parseCalculatorUrlState('?daily=9999&plan=free-or-unknown&model=ghost', {
      validPresetIds,
      defaultPresetId,
      validPaidPlanIds,
      defaultPlanId,
      validModelIds,
    });
    assert.deepEqual(clampedHigh, {
      presetId: defaultPresetId,
      dailyRuns: 200,
      planId: defaultPlanId,
      modelId: null,
    });

    const malformedDaily = parseCalculatorUrlState('?daily=abc', {
      validPresetIds,
      defaultPresetId,
      validPaidPlanIds,
      defaultPlanId,
      validModelIds,
    });
    assert.equal(malformedDaily.dailyRuns, CALCULATOR_DEFAULT_DAILY_RUNS);
  });

  it('omits defaults on serialize and builds calculator handoff URLs', () => {
    const empty = serializeCalculatorUrlState(
      {
        presetId: defaultPresetId,
        dailyRuns: CALCULATOR_DEFAULT_DAILY_RUNS,
        planId: defaultPlanId,
        modelId: null,
      },
      { presetId: defaultPresetId, planId: defaultPlanId }
    );
    assert.equal(empty.toString(), '');

    const ctaUrl = buildCalculatorUrl({
      preset: 'summarize',
      daily: 45,
      plan: altPaidPlan.id,
    });
    assert.equal(
      ctaUrl,
      `/calculator?preset=summarize&daily=45&plan=${encodeURIComponent(altPaidPlan.id)}`
    );
  });
});

describe('url-state: compare (/compare) & briefings', () => {
  const [planA, planB] = plans;
  const [modelA, modelB] = models;

  it('preserves legacy type, ids, and modelIds while adding preset', () => {
    const legacy = parseCompareUrlState(
      `?ids=${encodeURIComponent(planA.id)},${encodeURIComponent(planB.id)}&modelIds=${encodeURIComponent(modelA.id)}`,
      { validPlanIds, validModelIds, validPresetIds, defaultPresetId }
    );
    assert.deepEqual(legacy, {
      type: 'plans',
      planIds: [planA.id, planB.id],
      modelIds: [modelA.id],
      presetId: defaultPresetId,
    });

    const modelsCompare = parseCompareUrlState(
      `?type=models&ids=${encodeURIComponent(modelA.id)},${encodeURIComponent(modelB.id)},invalid&preset=reasoning`,
      { validPlanIds, validModelIds, validPresetIds, defaultPresetId }
    );
    assert.deepEqual(modelsCompare, {
      type: 'models',
      planIds: [],
      modelIds: [modelA.id, modelB.id],
      presetId: 'reasoning',
    });

    const serialized = serializeCompareUrlState(modelsCompare, defaultPresetId);
    assert.equal(serialized.get('type'), 'models');
    assert.equal(serialized.get('ids'), `${modelA.id},${modelB.id}`);
    assert.equal(serialized.get('preset'), 'reasoning');

    assert.equal(
      buildCompareUrl({ type: 'models', ids: [modelA.id], preset: 'chat' }),
      `/compare?type=models&ids=${encodeURIComponent(modelA.id)}&preset=chat`
    );
  });

  it('builds anchored briefing URLs', () => {
    assert.equal(
      buildBriefingUrl('brief-2026-12-07-glm-53-flash-drop'),
      '/briefings#brief-2026-12-07-glm-53-flash-drop'
    );
  });
});
