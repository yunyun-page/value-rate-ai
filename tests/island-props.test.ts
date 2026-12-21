import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ModelsDatasetSchema,
  PlansDatasetSchema,
  TaskPresetsDatasetSchema,
  type Model,
  type Plan,
} from '../shared/schema.ts';
import {
  allowedModalitiesForPreset,
  computeValueRateScore,
  costPerTaskFromPreset,
  costPerTaskUsd,
  intelligenceForPreset,
  markParetoOptimal,
  valueRateBreakdownForPreset,
} from '../shared/pricing.ts';
import { breakevenForPlan, estimateModelApi } from '../shared/calculator.ts';
import {
  projectActivePlanRefs,
  projectBreakevenModels,
  projectBreakevenPlans,
  projectCatalogModels,
  projectCompareModels,
  projectComparePlans,
  projectLeaderboardModels,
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

describe('island prop projections — behavioral equivalence', () => {
  it('TaskCostLeaderboard projections produce identical rankings, breakdowns, Pareto flags, and plan mappings', () => {
    const projectedModels = projectLeaderboardModels(models);
    const projectedPlans = projectActivePlanRefs(plans);
    const projectedPresets = projectTaskPresets(presets);

    assert.equal(projectedPresets.length, presets.length);

    const buildPlanMap = (list: { id: string; status: string; includedModelIds: string[] }[]) => {
      const map = new Map<string, string[]>();
      for (const plan of list.filter((p) => p.status === 'active')) {
        for (const mid of plan.includedModelIds) {
          const ids = map.get(mid) ?? [];
          if (!ids.includes(plan.id)) ids.push(plan.id);
          map.set(mid, ids);
        }
      }
      return map;
    };

    assert.deepEqual(buildPlanMap(projectedPlans), buildPlanMap(plans));

    for (let i = 0; i < presets.length; i++) {
      const fullPreset = presets[i];
      const projPreset = projectedPresets[i];

      const fullActive = models
        .filter((m) => m.status === 'active')
        .filter((m) => allowedModalitiesForPreset(fullPreset).includes(m.modality));
      const projActive = projectedModels.filter((m) =>
        allowedModalitiesForPreset(projPreset).includes(m.modality)
      );

      assert.deepEqual(
        projActive.map((m) => m.id),
        fullActive.map((m) => m.id),
        `preset ${fullPreset.id} model list mismatch`
      );

      const fullBreakdowns = fullActive.map((m) => ({
        id: m.id,
        breakdown: valueRateBreakdownForPreset(m, fullPreset),
      }));
      const projBreakdowns = projActive.map((m) => ({
        id: m.id,
        breakdown: valueRateBreakdownForPreset(m, projPreset),
      }));
      assert.deepEqual(projBreakdowns, fullBreakdowns);

      const fullPareto = markParetoOptimal(
        fullActive,
        fullPreset,
        (m) => costPerTaskFromPreset(m, fullPreset),
        (m) => intelligenceForPreset(m, fullPreset.id)
      );
      const projPareto = markParetoOptimal(
        projActive,
        projPreset,
        (m) => costPerTaskFromPreset(m, projPreset),
        (m) => intelligenceForPreset(m, projPreset.id)
      );
      assert.deepEqual(projPareto, fullPareto);
    }
  });

  it('SubscriptionBreakeven projections produce identical API estimates and breakeven verdicts', () => {
    const projectedModels = projectBreakevenModels(models);
    const projectedPlans = projectBreakevenPlans(plans);
    const projectedPresets = projectTaskPresets(presets);

    const fullPaidPlans = plans.filter((p) => p.status === 'active' && p.monthlyPriceUsd > 0);
    assert.deepEqual(
      projectedPlans.map((p) => ({
        id: p.id,
        vendor: p.vendor,
        name: p.name,
        monthlyPriceUsd: p.monthlyPriceUsd,
      })),
      fullPaidPlans.map((p) => ({
        id: p.id,
        vendor: p.vendor,
        name: p.name,
        monthlyPriceUsd: p.monthlyPriceUsd,
      }))
    );

    const compareFullPlan =
      fullPaidPlans.find((p) => Math.abs(p.monthlyPriceUsd - 20) < 0.001) ?? fullPaidPlans[0];
    const compareProjPlan =
      projectedPlans.find((p) => p.id === compareFullPlan.id)!;

    const scenarios = [
      { monthlyRuns: 300, executionMode: 'standard' as const, billingPeriod: 'monthly' as const, promptContextTokens: null },
      { monthlyRuns: 1500, executionMode: 'batch' as const, billingPeriod: 'annual' as const, promptContextTokens: 250_000 },
    ];

    for (const scenario of scenarios) {
      for (let i = 0; i < presets.length; i++) {
        const fullInput = { preset: presets[i], ...scenario };
        const projInput = { preset: projectedPresets[i], ...scenario };

        const fullRows = estimateModelApi(models, fullInput);
        const projRows = estimateModelApi(projectedModels, projInput);
        assert.deepEqual(projRows, fullRows);

        for (const row of fullRows) {
          const fullModel = models.find((m) => m.id === row.modelId)!;
          const projModel = projectedModels.find((m) => m.id === row.modelId)!;
          assert.deepEqual(
            breakevenForPlan(projModel, compareProjPlan, projInput),
            breakevenForPlan(fullModel, compareFullPlan, fullInput)
          );
        }
      }
    }
  });

  it('CompareView projections preserve all records, coding scores, and plan source counts', () => {
    const projectedModels = projectCompareModels(models);
    const projectedPlans = projectComparePlans(plans);

    assert.equal(projectedModels.length, models.length);
    assert.equal(projectedPlans.length, plans.length);

    const codingTask = { inputTokens: 8000, cachedInputTokens: 6000, outputTokens: 1200 };
    const codingTotal = 15200;

    for (let i = 0; i < models.length; i++) {
      const full = models[i];
      const proj = projectedModels[i];
      const fullScore = computeValueRateScore(
        intelligenceForPreset(full, 'coding'),
        costPerTaskUsd(full, codingTask),
        codingTotal
      );
      const projScore = computeValueRateScore(
        intelligenceForPreset(proj, 'coding'),
        costPerTaskUsd(proj, codingTask),
        codingTotal
      );
      assert.equal(projScore, fullScore);
      assert.equal(proj.contextWindow, full.contextWindow);
      assert.equal(proj.maxOutputTokens, full.maxOutputTokens);
      assert.equal(proj.isReasoning, full.isReasoning);
    }

    for (let i = 0; i < plans.length; i++) {
      assert.equal(projectedPlans[i].sourceCount, plans[i].sourceUrls.length);
      assert.deepEqual(projectedPlans[i].includedModelIds, plans[i].includedModelIds);
      assert.deepEqual(projectedPlans[i].bestForTasks, plans[i].bestForTasks);
    }
  });

  it('ModelsCatalog projections preserve search fields (summary, highlights, apiModelId) and breakdowns', () => {
    const projectedModels = projectCatalogModels(models);
    const projectedPresets = projectTaskPresets(presets);
    const expectedNonRetired = models.filter((m) => m.status !== 'retired');

    assert.deepEqual(
      projectedModels.map((m) => m.id),
      expectedNonRetired.map((m) => m.id)
    );

    const queries = ['claude', 'gemini', 'reasoning', '코딩', 'flash'];
    for (const q of queries) {
      const fullHits = expectedNonRetired
        .filter((m) =>
          [m.name, m.provider, m.apiModelId, m.summary, ...m.highlights]
            .join(' ')
            .toLowerCase()
            .includes(q)
        )
        .map((m) => m.id);
      const projHits = projectedModels
        .filter((m) =>
          [m.name, m.provider, m.apiModelId, m.summary, ...m.highlights]
            .join(' ')
            .toLowerCase()
            .includes(q)
        )
        .map((m) => m.id);
      assert.deepEqual(projHits, fullHits, `catalog search mismatch for query "${q}"`);
    }

    for (let i = 0; i < expectedNonRetired.length; i++) {
      assert.equal(projectedModels[i].sourceUrls[0], expectedNonRetired[i].sourceUrls[0]);
      assert.deepEqual(
        valueRateBreakdownForPreset(projectedModels[i], projectedPresets[0]),
        valueRateBreakdownForPreset(expectedNonRetired[i], presets[0])
      );
    }
  });
});

describe('island prop projections — field stripping & status filtering regressions', () => {
  it('strips unused metadata fields from projected island props', () => {
    const forbiddenModelKeys = ['summary', 'highlights', 'sourceUrls', 'lastVerifiedAt', 'cautionReason'];
    const forbiddenCompareModelKeys = ['summary', 'highlights', 'lastVerifiedAt', 'cautionReason'];
    const forbiddenActivePlanKeys = ['sourceUrls', 'lastVerifiedAt', 'quotaSummary', 'overagePolicy', 'cautionReason'];
    const forbiddenBreakevenPlanKeys = ['sourceUrls', 'lastVerifiedAt', 'cautionReason', 'bestForTasks', 'category', 'priceTier'];

    for (const m of projectLeaderboardModels(models)) {
      for (const key of forbiddenModelKeys) {
        assert.equal(key in m, false, `LeaderboardModel leaked "${key}"`);
      }
      assert.equal('sourceUrl' in m.benchmarks, false, 'LeaderboardModel leaked benchmarks.sourceUrl');
      assert.equal('unitNote' in m.officialPricing, false, 'LeaderboardModel leaked officialPricing.unitNote');
      assert.equal(
        'pricingSourceUrl' in m.pricingProvenance,
        false,
        'LeaderboardModel leaked pricingProvenance.pricingSourceUrl'
      );
    }

    for (const m of projectBreakevenModels(models)) {
      for (const key of forbiddenModelKeys) {
        assert.equal(key in m, false, `BreakevenModel leaked "${key}"`);
      }
      assert.equal('benchmarks' in m, false, 'BreakevenModel leaked benchmarks');
      assert.equal('apiModelId' in m, false, 'BreakevenModel leaked apiModelId');
      assert.equal('pricingProvenance' in m, false, 'BreakevenModel leaked pricingProvenance');
    }

    for (const p of projectBreakevenPlans(plans)) {
      for (const key of forbiddenBreakevenPlanKeys) {
        assert.equal(key in p, false, `BreakevenPlan leaked "${key}"`);
      }
    }

    for (const p of projectActivePlanRefs(plans)) {
      for (const key of forbiddenActivePlanKeys) {
        assert.equal(key in p, false, `ActivePlanRef leaked "${key}"`);
      }
    }

    for (const m of projectCompareModels(models)) {
      for (const key of forbiddenCompareModelKeys) {
        assert.equal(key in m, false, `CompareModel leaked "${key}"`);
      }
      assert.ok(m.sourceUrls.length <= 1, 'CompareModel should only serialize the first sourceUrl');
    }
  });

  it('filters inactive and retired records according to each island predicate', () => {
    const baseModel: Model = models[0];
    const cautionModel: Model = {
      ...baseModel,
      id: 'synthetic-caution-model',
      status: 'caution',
      cautionReason: 'Pending verification',
    };
    const retiredModel: Model = {
      ...baseModel,
      id: 'synthetic-retired-model',
      status: 'retired',
      cautionReason: 'Deprecated',
    };
    const mixedModels = [baseModel, cautionModel, retiredModel];

    assert.deepEqual(
      projectLeaderboardModels(mixedModels).map((m) => m.id),
      [baseModel.id]
    );
    assert.deepEqual(
      projectBreakevenModels(mixedModels).map((m) => m.id),
      [baseModel.id]
    );
    assert.deepEqual(
      projectCatalogModels(mixedModels).map((m) => m.id),
      [baseModel.id, cautionModel.id]
    );
    assert.deepEqual(
      projectCompareModels(mixedModels).map((m) => m.id),
      [baseModel.id, cautionModel.id, retiredModel.id]
    );

    const paidPlan: Plan = plans.find((p) => p.status === 'active' && p.monthlyPriceUsd > 0)!;
    const freePlan: Plan = plans.find((p) => p.status === 'active' && p.monthlyPriceUsd === 0)!;
    const cautionPlan: Plan = {
      ...paidPlan,
      id: 'synthetic-caution-plan',
      status: 'caution',
      cautionReason: 'Price change pending',
    };
    const mixedPlans = [paidPlan, freePlan, cautionPlan];

    assert.deepEqual(
      projectActivePlanRefs(mixedPlans).map((p) => p.id),
      [paidPlan.id, freePlan.id]
    );
    assert.deepEqual(
      projectBreakevenPlans(mixedPlans).map((p) => p.id),
      [paidPlan.id]
    );
    assert.deepEqual(
      projectComparePlans(mixedPlans).map((p) => p.id),
      [paidPlan.id, freePlan.id, cautionPlan.id]
    );
  });
});
