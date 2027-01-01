import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ModelsDatasetSchema,
  PlansDatasetSchema,
  TaskPresetsDatasetSchema,
  type Model,
  type Plan,
} from '../shared/schema.ts';
import {
  allowedModalitiesForPreset,
  batchCostPerTaskUsd,
  costPerTaskFromPreset,
  intelligenceForPreset,
  markParetoOptimal,
  valueRateBreakdownForPreset,
} from '../shared/pricing.ts';
import { breakevenForPlan, estimateModelApi } from '../shared/calculator.ts';
import {
  buildRoutingPolicy,
  createDefaultOptimizerQuery,
  evaluateTwoTierRouting,
  parseOptimizerStateFromQuery,
  solveWorkload,
  type OptimizationObjective,
  type OptimizerQuery,
} from '../shared/optimizer.ts';
import {
  projectActivePlanRefs,
  projectBreakevenModels,
  projectBreakevenPlans,
  projectCatalogModels,
  projectCompareModelIndex,
  projectCompareModels,
  projectComparePlanIndex,
  projectComparePlans,
  projectLeaderboardModels,
  projectOptimizerModels,
  projectOptimizerPlans,
  projectPlansPageModels,
  projectTaskPresets,
  type BreakevenModel,
} from '../apps/web/src/lib/island-props.ts';
import {
  PLANS_PAGE_MODELS_SCRIPT_ID,
  readPlansPageModels,
  resetPlansPageModelsCache,
  setServerPlansPageModels,
} from '../apps/web/src/lib/plans-page-models.ts';
import {
  CALCULATOR_CATALOG_SCRIPT_ID,
  readCalculatorCatalog,
  resetCalculatorCatalogCache,
  serializeCalculatorCatalog,
  setServerCalculatorCatalog,
  type CalculatorCatalog,
} from '../apps/web/src/lib/calculator-catalog.ts';
import { WorkloadOptimizer } from '../apps/web/src/components/WorkloadOptimizer.tsx';
import { SubscriptionBreakeven } from '../apps/web/src/components/SubscriptionBreakeven.tsx';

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

  it('CompareView projections preserve all records, preset breakdowns, pricing tiers, credit pools, and plan source counts', () => {
    const projectedModels = projectCompareModels(models);
    const projectedPlans = projectComparePlans(plans);
    const projectedPresets = projectTaskPresets(presets);

    assert.equal(projectedModels.length, models.length);
    assert.equal(projectedPlans.length, plans.length);
    assert.equal(projectedPresets.length, presets.length);

    for (let i = 0; i < models.length; i++) {
      const full = models[i];
      const proj = projectedModels[i];
      assert.equal(proj.contextWindow, full.contextWindow);
      assert.equal(proj.maxOutputTokens, full.maxOutputTokens);
      assert.equal(proj.isReasoning, full.isReasoning);
      assert.equal(
        proj.officialPricing.longContextThreshold,
        full.officialPricing.longContextThreshold
      );
      assert.equal(
        proj.officialPricing.longContextInputPer1M,
        full.officialPricing.longContextInputPer1M
      );
      assert.equal(
        proj.officialPricing.longContextCachedInputPer1M,
        full.officialPricing.longContextCachedInputPer1M
      );
      assert.equal(
        proj.officialPricing.longContextOutputPer1M,
        full.officialPricing.longContextOutputPer1M
      );
      assert.equal(
        proj.officialPricing.batchDiscountPercent,
        full.officialPricing.batchDiscountPercent
      );

      for (let pIdx = 0; pIdx < presets.length; pIdx++) {
        const fullPreset = presets[pIdx];
        const projPreset = projectedPresets[pIdx];
        assert.deepEqual(
          valueRateBreakdownForPreset(proj, projPreset),
          valueRateBreakdownForPreset(full, fullPreset),
          `CompareModel breakdown mismatch for ${full.id} on preset ${fullPreset.id}`
        );
        if (fullPreset.modality === 'text' && full.modality === 'text') {
          const task = {
            inputTokens: fullPreset.inputTokens,
            cachedInputTokens: fullPreset.cachedInputTokens,
            outputTokens: fullPreset.outputTokens,
          };
          assert.equal(
            batchCostPerTaskUsd(proj, task),
            batchCostPerTaskUsd(full, task),
            `CompareModel batch cost mismatch for ${full.id} on preset ${fullPreset.id}`
          );
        }
      }
    }

    const creditPlans = projectedPlans.filter((p) => p.monthlyCreditAllowanceUsd !== null);
    assert.ok(creditPlans.length >= 5, 'Expected credit-bearing plans to retain monthlyCreditAllowanceUsd');

    for (let i = 0; i < plans.length; i++) {
      assert.equal(projectedPlans[i].sourceCount, plans[i].sourceUrls.length);
      assert.deepEqual(projectedPlans[i].includedModelIds, plans[i].includedModelIds);
      assert.deepEqual(projectedPlans[i].bestForTasks, plans[i].bestForTasks);
      assert.equal(
        projectedPlans[i].monthlyCreditAllowanceUsd,
        plans[i].monthlyCreditAllowanceUsd
      );
      assert.equal(
        projectedPlans[i].overageCreditMultiplier,
        plans[i].overageCreditMultiplier
      );
    }

    const planIndex = projectComparePlanIndex(plans);
    const modelIndex = projectCompareModelIndex(models);
    assert.equal(planIndex.length, plans.length);
    assert.equal(modelIndex.length, models.length);
    for (let i = 0; i < plans.length; i++) {
      assert.deepEqual(Object.keys(planIndex[i]).sort(), [
        'id',
        'includedModelIds',
        'name',
        'status',
        'vendor',
      ]);
      assert.equal(planIndex[i].id, plans[i].id);
      assert.deepEqual(planIndex[i].includedModelIds, plans[i].includedModelIds);
    }
    for (let i = 0; i < models.length; i++) {
      assert.deepEqual(Object.keys(modelIndex[i]).sort(), ['id', 'name', 'provider', 'status']);
      assert.equal(modelIndex[i].id, models[i].id);
      assert.equal(modelIndex[i].provider, models[i].provider);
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

  it('WorkloadOptimizer projections produce identical solver, two-tier routing, and policy outputs across presets and objectives', () => {
    const projectedModels = projectOptimizerModels(models);
    const projectedPlans = projectOptimizerPlans(plans);
    const projectedPresets = projectTaskPresets(presets);

    const objectives: OptimizationObjective[] = ['min-cost', 'max-quality', 'composite'];
    const fixedGeneratedAt = '2026-12-20T00:00:00Z';

    const normalizeSolveResult = (res: ReturnType<typeof solveWorkload>) => ({
      presetId: res.preset.id,
      normalizedWeights: res.normalizedWeights,
      totalEvaluatedCount: res.totalEvaluatedCount,
      recommendedId: res.recommended?.model.id ?? null,
      feasible: res.feasible.map((item) => ({
        modelId: item.model.id,
        apiModelId: item.model.apiModelId,
        name: item.model.name,
        provider: item.model.provider,
        performanceTier: item.model.performanceTier,
        costPerTaskUsd: item.costPerTaskUsd,
        monthlyApiUsd: item.monthlyApiUsd,
        baseCostPerTaskUsd: item.baseCostPerTaskUsd,
        batchDiscountAppliedPercent: item.batchDiscountAppliedPercent,
        benchmarkScore: item.benchmarkScore,
        benchmarkMetric: item.benchmarkMetric,
        usedGeneralFallback: item.usedGeneralFallback,
        costEfficiencyScore: item.costEfficiencyScore,
        compositeScore: item.compositeScore,
        isPareto: item.isPareto,
        marginBelowBudgetUsd: item.marginBelowBudgetUsd,
        marginAboveQualityFloor: item.marginAboveQualityFloor,
      })),
      excluded: res.excluded.map((ex) => ({
        modelId: ex.model.id,
        reasons: ex.reasons,
        costPerTaskUsd: ex.costPerTaskUsd,
        monthlyApiUsd: ex.monthlyApiUsd,
        benchmarkScore: ex.benchmarkScore,
        benchmarkMetric: ex.benchmarkMetric,
        usedGeneralFallback: ex.usedGeneralFallback,
        scoreShortfall: ex.scoreShortfall,
        budgetOverageUsd: ex.budgetOverageUsd,
      })),
      infeasibility: res.infeasibility
        ? {
            closestCandidateId: res.infeasibility.closestCandidate?.model.id ?? null,
            primaryEliminatingConstraint: res.infeasibility.primaryEliminatingConstraint,
            summary: res.infeasibility.summary,
            countsByReason: res.infeasibility.countsByReason,
          }
        : null,
      planComparisons: res.planComparisons.map((c) => ({
        planId: c.plan.id,
        vendor: c.plan.vendor,
        name: c.plan.name,
        apiMonthlyUsd: c.apiMonthlyUsd,
        planMonthlyUsd: c.planMonthlyUsd,
        apiSavingsVsPlanUsd: c.apiSavingsVsPlanUsd,
        subscriptionCheaper: c.subscriptionCheaper,
        includesPrimaryModel: c.includesPrimaryModel,
      })),
    });

    const normalizeRoutingResult = (res: ReturnType<typeof evaluateTwoTierRouting>) =>
      res
        ? {
            primaryId: res.primary.id,
            fallbackId: res.fallback.id,
            primaryTrafficRatio: res.primaryTrafficRatio,
            fallbackTrafficRatio: res.fallbackTrafficRatio,
            primaryCostPerTaskUsd: res.primaryCostPerTaskUsd,
            fallbackCostPerTaskUsd: res.fallbackCostPerTaskUsd,
            primaryMonthlyUsd: res.primaryMonthlyUsd,
            fallbackMonthlyUsd: res.fallbackMonthlyUsd,
            blendedCostPerTaskUsd: res.blendedCostPerTaskUsd,
            blendedMonthlyUsd: res.blendedMonthlyUsd,
            savingsUsd: res.savingsUsd,
            savingsPercent: res.savingsPercent,
            primaryScore: res.primaryScore,
            primaryMetric: res.primaryMetric,
            primaryUsedGeneralFallback: res.primaryUsedGeneralFallback,
            fallbackScore: res.fallbackScore,
            fallbackMetric: res.fallbackMetric,
            fallbackUsedGeneralFallback: res.fallbackUsedGeneralFallback,
            blendedScore: res.blendedScore,
            planComparisons: res.planComparisons.map((c) => ({
              planId: c.plan.id,
              apiMonthlyUsd: c.apiMonthlyUsd,
              planMonthlyUsd: c.planMonthlyUsd,
              apiSavingsVsPlanUsd: c.apiSavingsVsPlanUsd,
              subscriptionCheaper: c.subscriptionCheaper,
              includesPrimaryModel: c.includesPrimaryModel,
            })),
          }
        : null;

    for (let i = 0; i < presets.length; i++) {
      const fullPreset = presets[i];
      const projPreset = projectedPresets[i];

      assert.deepEqual(
        createDefaultOptimizerQuery(projPreset),
        createDefaultOptimizerQuery(fullPreset)
      );

      for (const objective of objectives) {
        for (const useBatchDiscount of [false, true]) {
          const query: OptimizerQuery = {
            ...createDefaultOptimizerQuery(fullPreset),
            objective,
            useBatchDiscount,
            minScore: objective === 'min-cost' ? 75 : null,
            maxMonthlyBudgetUsd: objective === 'max-quality' ? 15 : null,
            directBenchmarkOnly: objective !== 'composite',
          };

          const fullRes = solveWorkload(models, plans, presets, query);
          const projRes = solveWorkload(projectedModels, projectedPlans, projectedPresets, query);

          assert.deepEqual(
            normalizeSolveResult(projRes),
            normalizeSolveResult(fullRes),
            `solveWorkload mismatch for preset=${fullPreset.id}, objective=${objective}, batch=${useBatchDiscount}`
          );

          const fullSinglePolicy = buildRoutingPolicy({
            query,
            mode: 'single',
            singleCandidate: fullRes.recommended,
            generatedAt: fixedGeneratedAt,
          });
          const projSinglePolicy = buildRoutingPolicy({
            query,
            mode: 'single',
            singleCandidate: projRes.recommended,
            generatedAt: fixedGeneratedAt,
          });
          assert.deepEqual(
            projSinglePolicy,
            fullSinglePolicy,
            `single RoutingPolicy mismatch for preset=${fullPreset.id}, objective=${objective}`
          );

          if (fullRes.feasible.length >= 2) {
            const primaryModelId = fullRes.feasible[0].model.id;
            const fallbackModelId = fullRes.feasible[fullRes.feasible.length - 1].model.id;
            const routingInput = {
              workload: query,
              primaryModelId,
              fallbackModelId,
              primaryTrafficRatio: 0.8,
            };

            const fullRouting = evaluateTwoTierRouting(models, plans, presets, routingInput);
            const projRouting = evaluateTwoTierRouting(
              projectedModels,
              projectedPlans,
              projectedPresets,
              routingInput
            );

            assert.deepEqual(
              normalizeRoutingResult(projRouting),
              normalizeRoutingResult(fullRouting),
              `evaluateTwoTierRouting mismatch for preset=${fullPreset.id}, objective=${objective}`
            );

            const fullTwoTierPolicy = buildRoutingPolicy({
              query,
              mode: 'two-tier',
              twoTierResult: fullRouting,
              generatedAt: fixedGeneratedAt,
            });
            const projTwoTierPolicy = buildRoutingPolicy({
              query,
              mode: 'two-tier',
              twoTierResult: projRouting,
              generatedAt: fixedGeneratedAt,
            });
            assert.deepEqual(
              projTwoTierPolicy,
              fullTwoTierPolicy,
              `two-tier RoutingPolicy mismatch for preset=${fullPreset.id}, objective=${objective}`
            );
          }
        }
      }
    }

    const search = '?preset=coding&in=6000&cache=2000&out=1500&runs=2000&obj=max-quality&budget=12&rt=1&split=75';
    assert.deepEqual(
      parseOptimizerStateFromQuery(search, projectedPresets, 'p1', 'f1'),
      parseOptimizerStateFromQuery(search, presets, 'p1', 'f1')
    );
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
      assert.equal('status' in m, false, 'LeaderboardModel leaked "status"');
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

    const forbiddenOptimizerModelKeys = [
      'summary',
      'highlights',
      'sourceUrls',
      'lastVerifiedAt',
      'cautionReason',
    ];
    const forbiddenOptimizerPricingKeys = ['unitNote'];
    const forbiddenOptimizerPlanKeys = [
      'sourceUrls',
      'lastVerifiedAt',
      'cautionReason',
      'bestForTasks',
      'category',
      'priceTier',
    ];

    for (const m of projectOptimizerModels(models)) {
      for (const key of forbiddenOptimizerModelKeys) {
        assert.equal(key in m, false, `OptimizerModel leaked "${key}"`);
      }
      assert.equal(typeof m.isReasoning, 'boolean', 'OptimizerModel must preserve isReasoning');
      assert.equal(
        'cacheWriteInputPer1M' in m.officialPricing,
        true,
        'OptimizerModel must preserve officialPricing.cacheWriteInputPer1M'
      );
      assert.equal(
        'longContextCacheWriteInputPer1M' in m.officialPricing,
        true,
        'OptimizerModel must preserve officialPricing.longContextCacheWriteInputPer1M'
      );
      assert.equal('sourceUrl' in m.benchmarks, false, 'OptimizerModel leaked benchmarks.sourceUrl');
      assert.equal(
        'pricingSourceUrl' in (m.pricingProvenance ?? {}),
        false,
        'OptimizerModel leaked pricingProvenance.pricingSourceUrl'
      );
      for (const key of forbiddenOptimizerPricingKeys) {
        assert.equal(
          key in m.officialPricing,
          false,
          `OptimizerModel leaked officialPricing.${key}`
        );
      }
    }

    for (const p of projectOptimizerPlans(plans)) {
      for (const key of forbiddenOptimizerPlanKeys) {
        assert.equal(key in p, false, `OptimizerPlan leaked "${key}"`);
      }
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
      projectOptimizerModels(mixedModels).map((m) => m.id),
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
      projectOptimizerPlans(mixedPlans).map((p) => p.id),
      [paidPlan.id]
    );
    assert.deepEqual(
      projectComparePlans(mixedPlans).map((p) => p.id),
      [paidPlan.id, freePlan.id, cautionPlan.id]
    );
  });

  it('preserves offPeakPricing across leaderboard, breakeven, optimizer, and compare projections', () => {
    // deepseek-deepseek-v4-flash는 단종(retired)되어 leaderboard/breakeven/optimizer에서 제외되므로 compare에서만 검사
    const expectedIds = ['deepseek-deepseek-v4-pro'];
    const retiredCompareOnly = ['deepseek-deepseek-v4-flash'];
    const projections = [
      ['leaderboard', projectLeaderboardModels(models)],
      ['breakeven', projectBreakevenModels(models)],
      ['optimizer', projectOptimizerModels(models)],
      ['compare', projectCompareModels(models)],
    ] as const;

    for (const [label, projected] of projections) {
      for (const id of expectedIds) {
        const source = models.find((m) => m.id === id)!;
        const item = projected.find((m) => m.id === id)!;
        assert.ok(item, `${label} missing ${id}`);
        assert.deepEqual(
          item.officialPricing.offPeakPricing,
          source.officialPricing.offPeakPricing,
          `${label} stripped or mutated offPeakPricing for ${id}`
        );
      }
    }
    const compareProjected = projectCompareModels(models);
    for (const id of retiredCompareOnly) {
      const source = models.find((m) => m.id === id)!;
      const item = compareProjected.find((m) => m.id === id)!;
      assert.ok(item, `compare missing ${id}`);
      assert.deepEqual(
        item.officialPricing.offPeakPricing,
        source.officialPricing.offPeakPricing,
        `compare stripped or mutated offPeakPricing for ${id}`
      );
    }
  });
});

describe('shared calculator JSON catalog helper & built HTML regressions', () => {
  it('escapes < as \\u003c during serialization and round-trips cleanly', () => {
    const projectedModels = projectOptimizerModels(models).slice(0, 1);
    const projectedPlans = projectOptimizerPlans(plans).slice(0, 1);
    const projectedPresets = projectTaskPresets(presets).slice(0, 1);
    const catalog: CalculatorCatalog = {
      models: [
        {
          ...projectedModels[0],
          name: `${projectedModels[0].name} </script><script>alert(1)</script>`,
        },
      ],
      plans: projectedPlans,
      presets: projectedPresets,
    };

    const serialized = serializeCalculatorCatalog(catalog);
    assert.equal(serialized.includes('<'), false, 'serialized JSON must not contain raw <');
    assert.equal(
      serialized.includes('\\u003c/script>'),
      true,
      'serialized JSON must escape < as \\u003c'
    );
    assert.deepEqual(JSON.parse(serialized), catalog);
  });

  it('returns SSR catalog on the server and empty arrays when unset', () => {
    resetCalculatorCatalogCache();
    assert.deepEqual(readCalculatorCatalog(), { models: [], plans: [], presets: [] });

    const catalog: CalculatorCatalog = {
      models: projectOptimizerModels(models),
      plans: projectOptimizerPlans(plans),
      presets: projectTaskPresets(presets),
    };
    setServerCalculatorCatalog(catalog);
    assert.equal(readCalculatorCatalog(), catalog);
    resetCalculatorCatalogCache();
  });

  it('parses #calculator-catalog once in browser environments and caches the payload', () => {
    resetCalculatorCatalogCache();
    const catalog: CalculatorCatalog = {
      models: projectOptimizerModels(models).slice(0, 2),
      plans: projectOptimizerPlans(plans).slice(0, 2),
      presets: projectTaskPresets(presets).slice(0, 2),
    };
    const serialized = serializeCalculatorCatalog(catalog);

    let getElementByIdCalls = 0;
    let jsonParseCalls = 0;
    const originalDocument = (globalThis as { document?: unknown }).document;
    const originalJsonParse = JSON.parse;

    try {
      (globalThis as { document?: unknown }).document = {
        getElementById(id: string) {
          getElementByIdCalls += 1;
          if (id === CALCULATOR_CATALOG_SCRIPT_ID) {
            return { textContent: serialized };
          }
          return null;
        },
      };
      JSON.parse = ((...args: Parameters<typeof JSON.parse>) => {
        jsonParseCalls += 1;
        return originalJsonParse(...args);
      }) as typeof JSON.parse;

      const first = readCalculatorCatalog();
      const second = readCalculatorCatalog();

      assert.equal(getElementByIdCalls, 1, 'should query #calculator-catalog only once');
      assert.equal(jsonParseCalls, 1, 'should parse JSON payload only once');
      assert.equal(first, second, 'should return cached catalog reference');
      assert.deepEqual(first, catalog);
    } finally {
      JSON.parse = originalJsonParse;
      if (originalDocument === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = originalDocument;
      }
      resetCalculatorCatalogCache();
    }
  });

  it('fails safely with empty arrays when #calculator-catalog is missing or invalid in browser', () => {
    const originalDocument = (globalThis as { document?: unknown }).document;
    const cases: Array<{ label: string; textContent: string | null | undefined; missing?: boolean }> = [
      { label: 'missing element', textContent: null, missing: true },
      { label: 'empty textContent', textContent: '   ' },
      { label: 'invalid JSON', textContent: '{not valid json' },
      { label: 'null JSON', textContent: 'null' },
      { label: 'malformed shape', textContent: JSON.stringify({ models: 'bad', plans: [], presets: [] }) },
    ];

    try {
      for (const testCase of cases) {
        resetCalculatorCatalogCache();
        (globalThis as { document?: unknown }).document = {
          getElementById() {
            return testCase.missing ? null : { textContent: testCase.textContent };
          },
        };
        assert.deepEqual(
          readCalculatorCatalog(),
          { models: [], plans: [], presets: [] },
          `expected safe empty fallback for ${testCase.label}`
        );
      }
    } finally {
      if (originalDocument === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = originalDocument;
      }
      resetCalculatorCatalogCache();
    }
  });

  it('allows explicit props on WorkloadOptimizer and SubscriptionBreakeven to override shared catalog fallback', () => {
    const sharedCatalog: CalculatorCatalog = {
      models: projectOptimizerModels(models),
      plans: projectOptimizerPlans(plans),
      presets: projectTaskPresets(presets),
    };
    const customPreset = {
      ...sharedCatalog.presets[0],
      id: 'coding',
      label: 'CUSTOM_OVERRIDE_PRESET_LABEL',
    };

    try {
      setServerCalculatorCatalog(sharedCatalog);

      const fallbackOptimizerHtml = renderToStaticMarkup(React.createElement(WorkloadOptimizer));
      assert.ok(
        fallbackOptimizerHtml.includes(sharedCatalog.presets[0].label),
        'WorkloadOptimizer should render from shared catalog when props are omitted'
      );

      const overrideOptimizerHtml = renderToStaticMarkup(
        React.createElement(WorkloadOptimizer, {
          models: sharedCatalog.models,
          plans: sharedCatalog.plans,
          presets: [customPreset],
        })
      );
      assert.ok(
        overrideOptimizerHtml.includes('CUSTOM_OVERRIDE_PRESET_LABEL'),
        'WorkloadOptimizer explicit presets prop should override shared catalog'
      );

      const fallbackBreakevenHtml = renderToStaticMarkup(React.createElement(SubscriptionBreakeven));
      assert.ok(
        fallbackBreakevenHtml.includes(sharedCatalog.presets[0].label),
        'SubscriptionBreakeven should render from shared catalog when props are omitted'
      );

      const overrideBreakevenHtml = renderToStaticMarkup(
        React.createElement(SubscriptionBreakeven, {
          models: sharedCatalog.models as unknown as BreakevenModel[],
          plans: sharedCatalog.plans,
          presets: [customPreset],
        })
      );
      assert.ok(
        overrideBreakevenHtml.includes('CUSTOM_OVERRIDE_PRESET_LABEL'),
        'SubscriptionBreakeven explicit presets prop should override shared catalog'
      );
    } finally {
      resetCalculatorCatalogCache();
    }
  });

  it('emits one shared JSON catalog script, empty island props, preserved SSR, and reduced dist/calculator/index.html size (when dist/ is present)', (t) => {
    const calculatorHtmlPath = resolve(process.cwd(), 'dist/calculator/index.html');
    if (!existsSync(calculatorHtmlPath)) {
      t.skip('dist/calculator/index.html has not been built yet (runs after npm run build)');
      return;
    }

    const htmlBuf = readFileSync(calculatorHtmlPath);
    const html = htmlBuf.toString('utf-8');

    const catalogScripts = [
      ...html.matchAll(
        /<script\s+type="application\/json"\s+id="calculator-catalog"[^>]*>([\s\S]*?)<\/script>/g
      ),
    ];
    assert.equal(
      catalogScripts.length,
      1,
      'dist/calculator/index.html must contain exactly one #calculator-catalog JSON script block'
    );

    const parsedCatalog = JSON.parse(catalogScripts[0][1]) as CalculatorCatalog;
    assert.deepEqual(parsedCatalog, {
      models: projectOptimizerModels(models),
      plans: projectOptimizerPlans(plans),
      presets: projectTaskPresets(presets),
    });

    const islands = [...html.matchAll(/<astro-island\b([^>]*)>([\s\S]*?)<\/astro-island>/g)];
    assert.ok(islands.length >= 1, 'expected at least 1 astro-island block on /calculator');
    if (islands.length === 1) {
      assert.ok(
        islands[0][1].includes('component-export="CalculatorHub"'),
        'unified /calculator page should mount CalculatorHub island'
      );
      return;
    }

    const optimizerIsland = islands.find((m) =>
      m[1].includes('component-export="WorkloadOptimizer"')
    );
    const breakevenIsland = islands.find((m) =>
      m[1].includes('component-export="SubscriptionBreakeven"')
    );
    assert.ok(optimizerIsland, 'missing WorkloadOptimizer island');
    assert.ok(breakevenIsland, 'missing SubscriptionBreakeven island');

    assert.ok(
      optimizerIsland[1].includes('client="load"'),
      'WorkloadOptimizer must keep client:load'
    );
    assert.ok(
      breakevenIsland[1].includes('client="visible"'),
      'SubscriptionBreakeven must keep client:visible'
    );
    assert.ok(
      optimizerIsland[1].includes('props="{}"'),
      'WorkloadOptimizer island props must be empty'
    );
    assert.ok(
      breakevenIsland[1].includes('props="{}"'),
      'SubscriptionBreakeven island props must be empty'
    );

    // Static SSR output must remain populated inside both islands
    assert.ok(
      optimizerIsland[2].length > 1000 && optimizerIsland[2].includes(presets[0].label),
      'WorkloadOptimizer SSR HTML must be preserved'
    );
    assert.ok(
      breakevenIsland[2].length > 1000 && breakevenIsland[2].includes(presets[0].label),
      'SubscriptionBreakeven SSR HTML must be preserved'
    );

    // Size regression guard: single shared catalog stays well below duplicate-prop HTML (~230 KB+ raw / ~30 KB+ gzipped)
    const rawBytes = htmlBuf.length;
    const gzipBytes = gzipSync(htmlBuf).length;
    assert.ok(
      rawBytes < 180_000,
      `expected dist/calculator/index.html raw size < 180,000 B (single shared catalog), got ${rawBytes} B`
    );
    assert.ok(
      gzipBytes < 30_000,
      `expected dist/calculator/index.html gzipped size < 30,000 B (single shared catalog + assumptions disclosure), got ${gzipBytes} B`
    );
  });
});

describe('plans-page-models SSR store and dist/plans regression guard', () => {
  it('returns server-registered seed models during SSR without document', () => {
    resetPlansPageModelsCache();
    const projected = projectPlansPageModels(models).slice(0, 3);
    setServerPlansPageModels(projected);
    assert.deepEqual(readPlansPageModels(), projected);
  });

  it('renders /plans SSR HTML with #plans-page-models and zero empty-model placeholders', (t) => {
    const plansHtmlPath = resolve(process.cwd(), 'dist/plans/index.html');
    if (!existsSync(plansHtmlPath)) {
      t.skip('dist/plans/index.html has not been built yet (runs after npm run build)');
      return;
    }

    const html = readFileSync(plansHtmlPath, 'utf-8');
    assert.ok(
      html.includes(`id="${PLANS_PAGE_MODELS_SCRIPT_ID}"`),
      `dist/plans/index.html must include #${PLANS_PAGE_MODELS_SCRIPT_ID} JSON script`
    );
    assert.equal(
      (html.match(/포함 모델 없음/g) ?? []).length,
      0,
      'dist/plans/index.html must not SSR-render "포함 모델 없음" placeholders'
    );
  });
});
