import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  calcAgentLoopCost,
  calcPlanMetrics,
  calcStandardSupplyCost,
  calcSupplyCostPerIntelligence,
  calcTaskCost,
  calcTripleBreakEven,
  calcValueIndex,
  computeParetoFrontier,
  buildPlanStacks,
  parseGlobalUrlState,
  pruneDominatedModels,
  repriceEmpiricalTaskCost,
  selectBestEndpoint,
  selectBestSupplyEndpoint,
  serializeGlobalUrlState,
  STANDARD_SUPPLY_WORKLOAD,
  type Model,
  type PlanMetricInput,
  type PlanMetricModel,
} from '../src/index.js';

function makeModel(overrides: Partial<PlanMetricModel> & { id: string }): PlanMetricModel {
  return {
    name: overrides.id,
    provider: 'OpenAI',
    modality: 'text',
    isReasoning: false,
    benchmarks: {
      general: 85,
      coding: 85,
      reasoning: 85,
    },
    officialPricing: {
      inputPer1M: 3,
      outputPer1M: 15,
      cachedInputPer1M: 0.3,
      cacheWriteInputPer1M: null,
      longContextThreshold: 200_000,
      longContextInputPer1M: 6,
      longContextCachedInputPer1M: 0.6,
      longContextCacheWriteInputPer1M: null,
      longContextOutputPer1M: 22.5,
      batchDiscountPercent: 50,
      unitNote: null,
    },
    hosts: [],
    ...overrides,
  };
}

describe('@value-rate/pricing-core — 10 edge-case guardrails', () => {
  it('1. excludes FP4/INT4 quantized endpoints from router-verified and flags them in router-min', () => {
    const model = makeModel({
      id: 'q-model',
      hosts: [
        {
          hostId: 'openrouter-fp4',
          hostName: 'CheapFP4',
          hostType: 'gateway',
          available: true,
          router: 'openrouter',
          provider: 'CheapFP4',
          inputPer1M: 0.5,
          cachedInputPer1M: 0.1,
          outputPer1M: 1.0,
          platformFeePct: 5.5,
          zdr: true,
          quantization: 'fp4',
          isFreeTier: false,
          verifiedAt: '2026-12-29T00:00:00Z',
        },
        {
          hostId: 'openrouter-fp8',
          hostName: 'SafeFP8',
          hostType: 'gateway',
          available: true,
          router: 'openrouter',
          provider: 'SafeFP8',
          inputPer1M: 1.5,
          cachedInputPer1M: 0.2,
          outputPer1M: 4.0,
          platformFeePct: 5.5,
          zdr: true,
          quantization: 'fp8',
          isFreeTier: false,
          uptimePct: 99.8,
          verifiedAt: '2026-12-29T00:00:00Z',
        },
      ],
    });

    const minRes = selectBestEndpoint(
      model,
      { inputTokens: 8000, cachedInputTokens: 6000, outputTokens: 1200 },
      { priceBasis: 'router-min' }
    );
    assert.equal(minRes.providerLabel, 'CheapFP4');
    assert.equal(minRes.isQuantized, true);

    const verRes = selectBestEndpoint(
      model,
      { inputTokens: 8000, cachedInputTokens: 6000, outputTokens: 1200 },
      { priceBasis: 'router-verified' }
    );
    assert.equal(verRes.providerLabel, 'SafeFP8');
    assert.equal(verRes.isQuantized, false);
    assert.equal(verRes.isZdr, true);
  });

  it('2. excludes :free tier endpoints unless includeFreeTier is true', () => {
    const model = makeModel({
      id: 'free-test',
      hosts: [
        {
          hostId: 'openrouter-free',
          hostName: 'FreeTier',
          hostType: 'gateway',
          available: true,
          router: 'openrouter',
          provider: 'FreeTier',
          inputPer1M: 0,
          cachedInputPer1M: 0,
          outputPer1M: 0,
          platformFeePct: 0,
          isFreeTier: true,
          verifiedAt: '2026-12-29T00:00:00Z',
        },
      ],
    });

    const excluded = selectBestEndpoint(
      model,
      { inputTokens: 1000, cachedInputTokens: 0, outputTokens: 500 },
      { priceBasis: 'router-min' }
    );
    assert.equal(excluded.fallbackToOfficial, true);
    assert.ok((excluded.costUsd ?? 0) > 0);

    const included = selectBestEndpoint(
      model,
      { inputTokens: 1000, cachedInputTokens: 0, outputTokens: 500 },
      { priceBasis: 'router-min', includeFreeTier: true }
    );
    assert.equal(included.costUsd, 0);
    assert.equal(included.isFreeTier, true);
  });

  it('3. handles cache-unsupported router inversion when cache hit rate is high', () => {
    const model = makeModel({
      id: 'cache-inversion',
      hosts: [
        {
          hostId: 'openrouter-nocache',
          hostName: 'NoCacheCheap',
          hostType: 'gateway',
          available: true,
          router: 'openrouter',
          provider: 'NoCacheCheap',
          inputPer1M: 1.5,
          cachedInputPer1M: null,
          outputPer1M: 4.0,
          platformFeePct: 0,
          verifiedAt: '2026-12-29T00:00:00Z',
        },
        {
          hostId: 'openrouter-withcache',
          hostName: 'WithCache',
          hostType: 'gateway',
          available: true,
          router: 'openrouter',
          provider: 'WithCache',
          inputPer1M: 2.0,
          cachedInputPer1M: 0.2,
          outputPer1M: 4.0,
          platformFeePct: 0,
          verifiedAt: '2026-12-29T00:00:00Z',
        },
      ],
    });

    // Low cache hit: NoCacheCheap wins
    const lowCache = selectBestEndpoint(
      model,
      { inputTokens: 10000, cachedInputTokens: 0, outputTokens: 500 },
      { priceBasis: 'router-min' }
    );
    assert.equal(lowCache.providerLabel, 'NoCacheCheap');
    assert.equal(lowCache.usedFallbackCachedRate, true);

    // High cache hit (80%): WithCache wins!
    const highCache = selectBestEndpoint(
      model,
      { inputTokens: 2000, cachedInputTokens: 8000, outputTokens: 500 },
      { priceBasis: 'router-min' }
    );
    assert.equal(highCache.providerLabel, 'WithCache');
    assert.equal(highCache.usedFallbackCachedRate, false);
  });

  it('4. toggles OpenRouter 5.5% platform fee correctly', () => {
    const workload = { inputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 0 };
    const withFee = calcTaskCost(
      { inputPer1M: 10, outputPer1M: 0, platformFeePct: 5.5 },
      workload,
      { includePlatformFee: true }
    );
    const noFee = calcTaskCost(
      { inputPer1M: 10, outputPer1M: 0, platformFeePct: 5.5 },
      workload,
      { includePlatformFee: false }
    );
    assert.equal(Math.round((withFee.costUsd ?? 0) * 1000) / 1000, 10.55);
    assert.equal(noFee.costUsd, 10);
  });

  it('5. includes perRequestFeeUsd in task cost calculation', () => {
    const res = calcTaskCost(
      { inputPer1M: 0, outputPer1M: 0, perRequestFeeUsd: 0.05, platformFeePct: 0 },
      { inputTokens: 5000, cachedInputTokens: 0, outputTokens: 500 }
    );
    assert.equal(res.costUsd, 0.05);
  });

  it('6. multiplies visible output tokens by reasoningTokenMultiplier', () => {
    const base = calcTaskCost(
      { inputPer1M: 0, outputPer1M: 10, platformFeePct: 0 },
      { inputTokens: 0, cachedInputTokens: 0, outputTokens: 1000, reasoningTokenMultiplier: 1 }
    );
    const expanded = calcTaskCost(
      { inputPer1M: 0, outputPer1M: 10, platformFeePct: 0 },
      { inputTokens: 0, cachedInputTokens: 0, outputTokens: 1000, reasoningTokenMultiplier: 10 }
    );
    assert.equal(base.costUsd, 0.01);
    assert.equal(expanded.costUsd, 0.1);
    assert.equal(expanded.effectiveOutputTokens, 10000);
  });

  it('7. detects multi-turn long-context price cliff and reports exact 1-based cliffTurnIndex', () => {
    const loop = calcAgentLoopCost(
      {
        inputPer1M: 3,
        outputPer1M: 15,
        longContextThreshold: 200_000,
        longContextInputPer1M: 6,
        longContextOutputPer1M: 22.5,
        platformFeePct: 0,
      },
      {
        inputTokens: 100_000,
        cachedInputTokens: 0,
        outputTokens: 1000,
        turnsPerRun: 4,
        contextGrowthPerTurn: 60_000,
      }
    );
    // Turn 1: 100K, Turn 2: 160K, Turn 3: 220K (>200K!)
    assert.equal(loop.appliedLongContext, true);
    assert.equal(loop.cliffTurnIndex, 3);
  });

  it('8. applies netEffectiveCost only when toggled ON', () => {
    const model = makeModel({ id: 'm1' });
    const plan: PlanMetricInput = {
      id: 'max-plan',
      name: 'Max Plan',
      vendor: 'Lab',
      category: 'coding',
      priceTier: 'power',
      monthlyPriceUsd: 100,
      annualMonthlyPriceUsd: null,
      quotaType: 'credits',
      quotaSummary: '$100 credits',
      overagePolicy: 'topup-credits',
      monthlyCreditAllowanceUsd: 100,
      includedModelIds: ['m1'],
      status: 'active',
      perks: { apiCreditRebateUsd: 50, storageTb: 2, storageValuationUsdPerTb: 2 },
    };
    const off = calcPlanMetrics([plan], [model], {
      workload: { inputTokens: 8000, cachedInputTokens: 6000, outputTokens: 1200 },
      netEffectiveCost: false,
    })[0];
    const on = calcPlanMetrics([plan], [model], {
      workload: { inputTokens: 8000, cachedInputTokens: 6000, outputTokens: 1200 },
      netEffectiveCost: true,
    })[0];
    assert.equal(off.effectivePlanPriceUsd, 100);
    assert.equal(on.effectivePlanPriceUsd, 46);
  });

  it('9. elevates limitRisk for 5h_rolling plans in bursty usage mode', () => {
    const model = makeModel({ id: 'm1' });
    const plan: PlanMetricInput = {
      id: 'rolling',
      name: 'Rolling Plan',
      vendor: 'Lab',
      category: 'coding',
      priceTier: 'standard',
      monthlyPriceUsd: 20,
      annualMonthlyPriceUsd: null,
      quotaType: 'rolling-window',
      quotaSummary: '5-hour rolling cap',
      overagePolicy: 'topup-credits',
      monthlyCreditAllowanceUsd: null,
      includedModelIds: ['m1'],
      status: 'active',
      meteringType: '5h_rolling',
    };
    const steady = calcPlanMetrics([plan], [model], {
      workload: { inputTokens: 8000, cachedInputTokens: 6000, outputTokens: 1200 },
      usagePattern: 'steady',
    })[0];
    const bursty = calcPlanMetrics([plan], [model], {
      workload: { inputTokens: 8000, cachedInputTokens: 6000, outputTokens: 1200 },
      usagePattern: 'bursty',
    })[0];
    assert.equal(steady.limitRisk, 'medium');
    assert.equal(bursty.limitRisk, 'high');
  });

  it('10. marks plans without official allowance using community measurementType', () => {
    const model = makeModel({ id: 'm1' });
    const plan: PlanMetricInput = {
      id: 'comm-plan',
      name: 'Community Plan',
      vendor: 'Lab',
      category: 'general',
      priceTier: 'standard',
      monthlyPriceUsd: 20,
      annualMonthlyPriceUsd: null,
      quotaType: 'rolling-window',
      quotaSummary: 'Undisclosed cap',
      overagePolicy: 'unknown',
      monthlyCreditAllowanceUsd: null,
      includedModelIds: ['m1'],
      status: 'active',
      apiValueMultiplier: 12,
      valueMeasurementType: 'community',
    };
    const res = calcPlanMetrics([plan], [model], {
      workload: { inputTokens: 8000, cachedInputTokens: 6000, outputTokens: 1200 },
    })[0];
    assert.equal(res.valueMeasurementType, 'community');
    assert.ok((res.monthlyTasks ?? 0) > 0);
    assert.ok((res.officialValueMultiplier ?? 0) > 0);
  });
});

describe('@value-rate/pricing-core — URL state, Pareto, Stack Builder, Triple Break-Even', () => {
  it('round-trips AiPlanPick legacy query string cleanly', () => {
    const parsed = parseGlobalUrlState(
      '?tab=best-tier&mode=balanced&metric=tasks&preset=coding-agent&cutline=0.9&billing=monthly'
    );
    assert.equal(parsed.tab, 'best');
    assert.equal(parsed.mode, 'balanced');
    assert.equal(parsed.metric, 'tasks');
    assert.equal(parsed.preset, 'coding-agent');
    assert.equal(parsed.cutline, 0.9);
    assert.equal(parsed.billing, 'monthly');

    const serialized = serializeGlobalUrlState({
      tab: 'best',
      priceBasis: 'router-verified',
      netCost: true,
      usage: 'bursty',
      currency: 'KRW',
    }).toString();
    assert.ok(serialized.includes('tab=best'));
    assert.ok(serialized.includes('priceBasis=router-verified'));
    assert.ok(serialized.includes('netCost=1'));
    assert.ok(serialized.includes('usage=bursty'));
    assert.ok(serialized.includes('currency=KRW'));
  });

  it('computes Pareto frontier and prunes dominated models', () => {
    const pts = [
      { id: 'cheap-low', cost: 0.01, score: 70 },
      { id: 'dominated', cost: 0.05, score: 65 },
      { id: 'mid-good', cost: 0.04, score: 85 },
      { id: 'exp-best', cost: 0.2, score: 95 },
    ];
    const frontier = computeParetoFrontier(pts);
    assert.deepEqual(frontier.map((p) => p.id), ['cheap-low', 'mid-good', 'exp-best']);
    const pruned = pruneDominatedModels(pts);
    assert.equal(pruned.some((p) => p.id === 'dominated'), false);
  });

  it('builds multi-plan stacks and triple break-even curves', () => {
    const m1 = makeModel({
      id: 'm1',
      hosts: [
        {
          hostId: 'openrouter',
          hostName: 'OpenRouter',
          hostType: 'gateway',
          available: true,
          router: 'openrouter',
          provider: 'DeepInfra',
          inputPer1M: 1.5,
          cachedInputPer1M: 0.15,
          outputPer1M: 7.5,
          platformFeePct: 5.5,
          zdr: true,
          quantization: 'fp8',
          verifiedAt: '2026-12-29T00:00:00Z',
        },
      ],
    });
    const m2 = makeModel({
      id: 'm2',
      provider: 'Anthropic',
      officialPricing: {
        ...m1.officialPricing,
        inputPer1M: 0.8,
        outputPer1M: 2.0,
        cachedInputPer1M: 0.1,
      },
    });
    const plans: PlanMetricInput[] = [
      {
        id: 'p1',
        name: 'Plan A',
        vendor: 'VendorA',
        category: 'coding',
        priceTier: 'standard',
        monthlyPriceUsd: 20,
        annualMonthlyPriceUsd: 17,
        quotaType: 'credits',
        quotaSummary: '$200 credits',
        overagePolicy: 'topup-credits',
        monthlyCreditAllowanceUsd: 200,
        includedModelIds: ['m1'],
        status: 'active',
      },
      {
        id: 'p2',
        name: 'Plan B',
        vendor: 'VendorB',
        category: 'coding',
        priceTier: 'standard',
        monthlyPriceUsd: 20,
        annualMonthlyPriceUsd: null,
        quotaType: 'credits',
        quotaSummary: '$200 credits',
        overagePolicy: 'topup-credits',
        monthlyCreditAllowanceUsd: 200,
        includedModelIds: ['m2'],
        status: 'active',
      },
    ];

    const metrics = calcPlanMetrics(plans, [m1, m2], {
      workload: { inputTokens: 8000, cachedInputTokens: 6000, outputTokens: 1200 },
    });
    const stacks = buildPlanStacks(metrics, 40, 2);
    assert.ok(stacks.some((s) => s.isMultiPlan && s.distinctVendors === 2));

    const be = calcTripleBreakEven(
      {
        monthlyPriceUsd: 20,
        annualMonthlyPriceUsd: 17,
        monthlyCreditAllowanceUsd: null,
        overagePolicy: 'unknown',
        overageCreditMultiplier: null,
      },
      m1 as Model,
      m2 as Model,
      { workload: { inputTokens: 8000, cachedInputTokens: 6000, outputTokens: 1200 }, maxTasks: 1000, steps: 10 }
    );
    assert.equal(be.points.length, 11);
    assert.ok(be.breakevenOfficialTasks !== null && be.breakevenStreetTasks !== null);
    assert.ok(be.breakevenStreetTasks > be.breakevenOfficialTasks);
  });
});

describe('@value-rate/pricing-core — Supply Cost per Intelligence Index (100M / 97% cache / 100:1 input:output)', () => {
  it('defines STANDARD_SUPPLY_WORKLOAD as 100M input (3M uncached + 97M cached) and 1M output', () => {
    assert.equal(STANDARD_SUPPLY_WORKLOAD.totalInputTokens, 100_000_000);
    assert.equal(STANDARD_SUPPLY_WORKLOAD.cacheHitRate, 0.97);
    assert.equal(
      STANDARD_SUPPLY_WORKLOAD.inputTokens + STANDARD_SUPPLY_WORKLOAD.cachedInputTokens,
      100_000_000
    );
    assert.equal(STANDARD_SUPPLY_WORKLOAD.inputTokens, 3_000_000);
    assert.equal(STANDARD_SUPPLY_WORKLOAD.cachedInputTokens, 97_000_000);
    assert.equal(STANDARD_SUPPLY_WORKLOAD.outputTokens, 1_000_000);
  });

  it('computes 3*in + 97*cache + 1*out and applies optional 5.5% fee', () => {
    const rate = { inputPer1M: 1, cachedInputPer1M: 0.05, outputPer1M: 5, platformFeePct: 5.5 };
    const base = calcStandardSupplyCost(rate, { includePlatformFee: false });
    const withFee = calcStandardSupplyCost(rate, { includePlatformFee: true });
    // 3*1 + 97*0.05 + 1*5 = 3 + 4.85 + 5 = 12.85
    assert.equal(Math.round((base.costUsd ?? 0) * 1000) / 1000, 12.85);
    assert.equal(Math.round((withFee.costUsd ?? 0) * 1000) / 1000, Math.round(12.85 * 1.055 * 1000) / 1000);
  });

  it('does not trigger longContextThreshold on 100M cumulative supply volume', () => {
    const model = makeModel({ id: 'lc-supply' });
    const res = selectBestSupplyEndpoint(model, { priceBasis: 'official' });
    // officialPricing: in=3, cached=0.3, out=15 => 3*3 + 97*0.3 + 1*15 = 9 + 29.1 + 15 = 53.1
    assert.equal(res.appliedLongContext, false);
    assert.equal(Math.round((res.costUsd ?? 0) * 1000) / 1000, 53.1);
  });

  it('falls back to inputPer1M for all 97M cached tokens when cachedInputPer1M is null', () => {
    const model = makeModel({
      id: 'no-cache-supply',
      officialPricing: {
        inputPer1M: 2,
        outputPer1M: 10,
        cachedInputPer1M: null,
        cacheWriteInputPer1M: null,
        longContextThreshold: null,
        longContextInputPer1M: null,
        longContextCachedInputPer1M: null,
        longContextCacheWriteInputPer1M: null,
        longContextOutputPer1M: null,
        batchDiscountPercent: null,
        unitNote: null,
      },
    });
    const res = selectBestSupplyEndpoint(model, { priceBasis: 'official' });
    // 3*2 + 97*2 + 1*10 = 200 + 10 = 210
    assert.equal(res.usedFallbackCachedRate, true);
    assert.equal(Math.round((res.costUsd ?? 0) * 1000) / 1000, 210);
  });

  it('computes cost per intelligence point and guards invalid inputs', () => {
    assert.equal(calcSupplyCostPerIntelligence(11.9, 47.1), 11.9 / 47.1);
    assert.equal(calcSupplyCostPerIntelligence(null, 40), null);
    assert.equal(calcSupplyCostPerIntelligence(10, null), null);
    assert.equal(calcSupplyCostPerIntelligence(10, 0), null);
    assert.equal(calcSupplyCostPerIntelligence(10, -5), null);
    assert.equal(calcSupplyCostPerIntelligence(-1, 40), null);

    const ranked = [
      { id: 'b', cpi: calcSupplyCostPerIntelligence(10, 50)! },
      { id: 'a', cpi: calcSupplyCostPerIntelligence(1.68, 34.2)! },
    ].sort((x, y) => x.cpi - y.cpi);
    assert.equal(ranked[0].id, 'a');
  });

  it('computes value index (Score^3 / (sqrt(Cost) * Time^0.25)) and guards invalid inputs', () => {
    const astraMed = calcValueIndex(52.7, 1.2046, 2.96)!;
    const solMax = calcValueIndex(54.9, 1.1421, 9.42)!;
    assert.ok(Math.abs(astraMed - (52.7 ** 3) / (Math.sqrt(1.2046) * (2.96 ** 0.25))) < 1e-6);
    assert.ok(astraMed > solMax, 'faster GPT-6.3 Astra Medium (2.96m) should outrank slower GPT-6.2 Sol Max (9.42m)');

    const withoutTime = calcValueIndex(41.9, 0.0932)!;
    assert.ok(Math.abs(withoutTime - (41.9 ** 3) / Math.sqrt(0.0932)) < 1e-6);

    const emberScore2 = calcValueIndex(37.4, 0.0932, 6.73, 'score2-cost')!;
    const opusLowScore2 = calcValueIndex(58.7, 1.4432, 4.36, 'score2-cost')!;
    assert.ok(Math.abs(emberScore2 - (37.4 ** 2) / Math.sqrt(0.0932)) < 1e-6);
    assert.equal(
      calcValueIndex(37.4, 0.0932, 999, 'score2-cost'),
      emberScore2,
      'score2-cost must ignore timeMinutes'
    );
    assert.equal(
      calcValueIndex(37.4, 0.0932, 0, 'score2-cost'),
      emberScore2,
      'score2-cost must ignore non-positive timeMinutes'
    );
    assert.ok(emberScore2 > opusLowScore2, 'score2-cost should rank Muse Ember 1.1 above Claude Opus 5.6 Low');

    const emberScore3 = calcValueIndex(37.4, 0.0932, 6.73, 'score3-cost-time')!;
    const opusLowScore3 = calcValueIndex(58.7, 1.4432, 4.36, 'score3-cost-time')!;
    assert.ok(opusLowScore3 > emberScore3, 'score3-cost-time should rank Claude Opus 5.6 Low above Muse Ember 1.1');

    assert.equal(calcValueIndex(null, 0.1, 2), null);
    assert.equal(calcValueIndex(40, null, 2), null);
    assert.equal(calcValueIndex(0, 0.1, 2), null);
    assert.equal(calcValueIndex(-5, 0.1, 2), null);
    assert.equal(calcValueIndex(40, 0, 2), null);
    assert.equal(calcValueIndex(40, -1, 2), null);
    assert.equal(calcValueIndex(40, 0.1, 0), null);
    assert.equal(calcValueIndex(40, 0.1, -3), null);
    assert.equal(calcValueIndex(40, 0.1, Number.NaN), null);
    assert.equal(calcValueIndex(40, 0.1, Number.POSITIVE_INFINITY), null);
    assert.equal(calcValueIndex(Number.NaN, 0.1), null);
    assert.equal(calcValueIndex(40, Number.POSITIVE_INFINITY), null);
  });

  it('reprices AA empirical task cost using live API token rates', () => {
    // Cache-aware ratio: AA (3*0.3 + 97*0.006 + 1.2 = 2.682) -> Live (3*0.15 + 97*0.003 + 0.6 = 1.341) => 0.5x
    const scaled = repriceEmpiricalTaskCost(
      {
        taskCostUsd: 1.0,
        aaInputPer1M: 0.3,
        aaCachedInputPer1M: 0.006,
        aaOutputPer1M: 1.2,
      },
      { inputPer1M: 0.15, cachedInputPer1M: 0.003, outputPer1M: 0.6 }
    );
    assert.ok(scaled);
    assert.equal(scaled.repriced, true);
    assert.equal(Math.round(scaled.priceRatio * 1000) / 1000, 0.5);
    assert.equal(Math.round(scaled.taskCostUsd * 1000) / 1000, 0.5);

    // Identical rates => 1.0x unchanged, with 5.5% fee
    const withFee = repriceEmpiricalTaskCost(
      {
        taskCostUsd: 0.1,
        aaInputPer1M: 0.07,
        aaCachedInputPer1M: 0.002,
        aaOutputPer1M: 0.35,
      },
      { inputPer1M: 0.07, cachedInputPer1M: 0.002, outputPer1M: 0.35 },
      { includePlatformFee: true }
    );
    assert.ok(withFee);
    assert.equal(withFee.repriced, true);
    assert.equal(Math.round(withFee.taskCostUsd * 10000) / 10000, 0.1055);

    // Missing AA baseline rates => fallback to raw AA task cost
    const fallback = repriceEmpiricalTaskCost(
      { taskCostUsd: 0.25 },
      { inputPer1M: 0.1, cachedInputPer1M: 0.01, outputPer1M: 0.5 }
    );
    assert.ok(fallback);
    assert.equal(fallback.repriced, false);
    assert.equal(fallback.priceRatio, 1);
    assert.equal(fallback.taskCostUsd, 0.25);

    // Invalid / null empirical profile => null
    assert.equal(repriceEmpiricalTaskCost(null, { inputPer1M: 1, outputPer1M: 2 }), null);
    assert.equal(repriceEmpiricalTaskCost({ taskCostUsd: null }, { inputPer1M: 1, outputPer1M: 2 }), null);
  });
});
