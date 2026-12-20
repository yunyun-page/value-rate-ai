import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ModelSchema,
  PlanSchema,
  PlansDatasetSchema,
  ModelsDatasetSchema,
  isFirstPartyUrl,
  FirstPartyUrlSchema,
} from '../shared/schema.ts';
import {
  allowedModalitiesForPreset,
  batchCostPerTaskUsd,
  computeCostEfficiencyScore,
  computeValueRateScore,
  costPerTaskUsd,
  costPerTaskFromPreset,
  intelligenceDetailForPreset,
  resolveTaskCost,
  valueRateBreakdownForPreset,
} from '../shared/pricing.ts';
import {
  breakevenForPlan,
  estimateModelApi,
  resolvePlanBaseMonthlyPrice,
} from '../shared/calculator.ts';
import { formatUsdRate, splitInlineCode } from '../src/lib/format.ts';

const plans = PlansDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/plans.json'), 'utf-8'))
);
const models = ModelsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/models.json'), 'utf-8'))
);

describe('1st-party whitelist', () => {
  it('allows official domains', () => {
    assert.equal(isFirstPartyUrl('https://openai.com/chatgpt/pricing'), true);
    assert.equal(isFirstPartyUrl('https://www.anthropic.com/pricing'), true);
    assert.equal(isFirstPartyUrl('https://github.com/features/copilot/plans'), true);
    assert.equal(isFirstPartyUrl('https://epoch.ai/data/eci'), true);
  });

  it('rejects secondary blog/community and http', () => {
    assert.equal(isFirstPartyUrl('https://medium.com/some-post'), false);
    assert.equal(isFirstPartyUrl('https://velog.io/post'), false);
    assert.equal(isFirstPartyUrl('http://openai.com/chatgpt/pricing'), false);
    assert.equal(FirstPartyUrlSchema.safeParse('https://dev.to/x').success, false);
  });

  it('every seed plan/model has non-empty sourceUrls and lastVerifiedAt', () => {
    for (const p of plans) {
      assert.ok(p.sourceUrls.length >= 1, p.id);
      assert.ok(p.lastVerifiedAt, p.id);
    }
    for (const m of models) {
      assert.ok(m.sourceUrls.length >= 1, m.id);
      assert.ok(m.lastVerifiedAt, m.id);
    }
  });
});

describe('cost per task formula', () => {
  it('computes (input*cached*output)/1M with cache fallback to input rate', () => {
    const model = models.find((m) => m.id === 'glm-5.3-flash')!;
    const task = { inputTokens: 8000, cachedInputTokens: 6000, outputTokens: 1200 };
    const expected =
      (8000 * model.officialPricing.inputPer1M! +
        6000 * (model.officialPricing.cachedInputPer1M ?? model.officialPricing.inputPer1M!) +
        1200 * model.officialPricing.outputPer1M!) /
      1_000_000;
    assert.equal(costPerTaskUsd(model, task), expected);
  });

  it('returns null when official pricing is undisclosed', () => {
    const model = JSON.parse(JSON.stringify(models[0]));
    model.officialPricing.inputPer1M = null;
    model.officialPricing.outputPer1M = null;
    model.officialPricing.cachedInputPer1M = null;
    assert.equal(
      costPerTaskUsd(model, { inputTokens: 100, cachedInputTokens: 50, outputTokens: 100 }),
      null
    );
  });

  it('preset-based cost matches manual computation', () => {
    const presets = JSON.parse(
      readFileSync(resolve(process.cwd(), 'data/task-presets.json'), 'utf-8')
    );
    const coding = presets.find((p: { id: string }) => p.id === 'coding')!;
    const model = models.find((m) => m.id === 'qwen3.8-flash')!;
    const viaPreset = costPerTaskFromPreset(model, coding);
    const manual = costPerTaskUsd(model, {
      inputTokens: coding.inputTokens,
      cachedInputTokens: coding.cachedInputTokens,
      outputTokens: coding.outputTokens,
    });
    assert.equal(viaPreset, manual);
  });
});

describe('preset intelligence & value score', () => {
  it('prefers preset benchmark and flags general fallback', () => {
    const model = JSON.parse(JSON.stringify(models[0]));
    model.benchmarks = { general: 70, coding: 62, reasoning: null, sourceUrl: null };
    assert.deepEqual(intelligenceDetailForPreset(model, 'coding'), {
      score: 62,
      metric: 'coding',
      usedGeneralFallback: false,
    });
    assert.deepEqual(intelligenceDetailForPreset(model, 'reasoning'), {
      score: 70,
      metric: 'general',
      usedGeneralFallback: true,
    });
    model.benchmarks = { general: null, coding: null, reasoning: null, sourceUrl: null };
    assert.equal(intelligenceDetailForPreset(model, 'coding'), null);
  });

  it('cost efficiency score is bounded 0..100, free=100, decreases with cost', () => {
    assert.equal(computeCostEfficiencyScore(null), null);
    assert.equal(computeCostEfficiencyScore(0, 15200), 100);
    const cheap = computeCostEfficiencyScore(0.001, 15200)!;
    const mid = computeCostEfficiencyScore(0.01, 15200)!;
    const expensive = computeCostEfficiencyScore(0.1, 15200)!;
    assert.ok(cheap > mid && mid > expensive);
    assert.ok(cheap <= 100 && expensive >= 0);
  });

  it('value score is null without inputs, bounded 0..100, and reacts to both axes', () => {
    assert.equal(computeValueRateScore(null, 0.5), null);
    assert.equal(computeValueRateScore(60, null), null);
    const free = computeValueRateScore(60, 0, 15200);
    assert.ok(free !== null && Number.isFinite(free) && free > 0 && free <= 100);
    const higherPerf = computeValueRateScore(90, 0.01, 15200)!;
    const lowerPerf = computeValueRateScore(60, 0.01, 15200)!;
    assert.ok(higherPerf > lowerPerf);
    const cheaper = computeValueRateScore(80, 0.002, 15200)!;
    const pricier = computeValueRateScore(80, 0.05, 15200)!;
    assert.ok(cheaper > pricier);
  });

  it('valueRateBreakdownForPreset returns aligned composite breakdown and active text models have data', () => {
    const presets = JSON.parse(
      readFileSync(resolve(process.cwd(), 'data/task-presets.json'), 'utf-8')
    );
    const coding = presets.find((p: { id: string }) => p.id === 'coding')!;
    const activeText = models.filter((m) => m.status === 'active' && m.modality === 'text');
    const scored = activeText
      .map((m) => valueRateBreakdownForPreset(m, coding))
      .filter((b) => b.valueScore !== null);
    assert.ok(scored.length >= 15, `expected >=15 scored active text models, got ${scored.length}`);
    for (const b of scored) {
      assert.ok(b.valueScore! >= 0 && b.valueScore! <= 100);
      assert.ok(b.performanceScore !== null && b.costScore !== null);
    }
  });

  it('multimodal presets exclude text-only models', () => {
    assert.deepEqual(allowedModalitiesForPreset({ modality: 'text' }), ['text']);
    assert.deepEqual(allowedModalitiesForPreset({ modality: null }), ['audio', 'image', 'video']);
  });
});

describe('plan schema cross-field invariants', () => {
  it('rejects free tier with non-zero monthly price', () => {
    const bad = JSON.parse(JSON.stringify(plans.find((p) => p.priceTier === 'free')));
    bad.monthlyPriceUsd = 5;
    assert.equal(PlanSchema.safeParse(bad).success, false);
  });

  it('rejects caution status without cautionReason', () => {
    const bad = JSON.parse(JSON.stringify(plans[0]));
    bad.status = 'caution';
    bad.cautionReason = null;
    assert.equal(PlanSchema.safeParse(bad).success, false);
  });

  it('rejects quotaSummary present with undisclosed quota type', () => {
    const bad = JSON.parse(JSON.stringify(plans[0]));
    bad.quotaType = 'undisclosed';
    bad.quotaSummary = 'some limit';
    assert.equal(PlanSchema.safeParse(bad).success, false);
  });
});

describe('formatUsdRate precision & UI formatting', () => {
  it('keeps enough digits for sub-cent rates and hides raw (null) in UI', () => {
    assert.match(formatUsdRate(0.042), /0\.042/);
    assert.match(formatUsdRate(0.0019), /0\.0019/);
    assert.equal(formatUsdRate(null), '미공개');
  });

  it('splits inline backtick code spans cleanly', () => {
    assert.deepEqual(splitInlineCode('계정의 `:free` 모델'), [
      { text: '계정의 ', isCode: false },
      { text: ':free', isCode: true },
      { text: ' 모델', isCode: false },
    ]);
  });
});

describe('total-cost modeling: batch, annual, credit-cap overage, long-context', () => {
  const presets = JSON.parse(
    readFileSync(resolve(process.cwd(), 'data/task-presets.json'), 'utf-8')
  );
  const coding = presets.find((p: { id: string }) => p.id === 'coding')!;
  const summarize = presets.find((p: { id: string }) => p.id === 'summarize')!;
  const chat = presets.find((p: { id: string }) => p.id === 'chat')!;

  it('applies batch discounts for all 23 batch-discounted models and updates openai-gpt-6-astra by $290.00/mo on heavy summarize', () => {
    const batchModels = models.filter(
      (m) => m.officialPricing.batchDiscountPercent !== null && m.officialPricing.batchDiscountPercent > 0
    );
    assert.equal(batchModels.length, 23);

    for (const m of batchModels) {
      const std = costPerTaskFromPreset(m, summarize, { executionMode: 'standard' });
      const bat = batchCostPerTaskUsd(m, {
        inputTokens: summarize.inputTokens,
        cachedInputTokens: summarize.cachedInputTokens,
        outputTokens: summarize.outputTokens,
      });
      if (std !== null && std > 0) {
        assert.ok(bat !== null);
        const expected = std * (1 - m.officialPricing.batchDiscountPercent! / 100);
        assert.ok(Math.abs(bat - expected) < 1e-12, m.id);
      }
    }

    const astra = models.find((m) => m.id === 'openai-gpt-6-astra')!;
    const stdRows = estimateModelApi([astra], {
      preset: summarize,
      monthlyRuns: summarize.runsPerMonthHeavy,
      executionMode: 'standard',
    });
    const batchRows = estimateModelApi([astra], {
      preset: summarize,
      monthlyRuns: summarize.runsPerMonthHeavy,
      executionMode: 'batch',
    });
    const delta = stdRows[0].monthlyApiUsd! - batchRows[0].monthlyApiUsd!;
    assert.ok(Math.abs(delta - 290) < 0.01, `expected $290.00/mo delta, got ${delta}`);
    assert.equal(batchRows[0].appliedBatchDiscountPercent, 50);
  });

  it('uses annualMonthlyPriceUsd when available ($17/mo for claude-pro) and falls back cleanly when null', () => {
    const claudePro = plans.find((p) => p.id === 'claude-pro')!;
    const chatgptPlus = plans.find((p) => p.id === 'chatgpt-plus')!;

    const claudeAnnual = resolvePlanBaseMonthlyPrice(claudePro, 'annual');
    assert.equal(claudeAnnual.baseMonthlyPriceUsd, 17);
    assert.equal(claudeAnnual.usedAnnualRate, true);
    assert.equal(claudeAnnual.annualPriceUndisclosed, false);

    const plusAnnual = resolvePlanBaseMonthlyPrice(chatgptPlus, 'annual');
    assert.equal(plusAnnual.baseMonthlyPriceUsd, 20);
    assert.equal(plusAnnual.usedAnnualRate, false);
    assert.equal(plusAnnual.annualPriceUndisclosed, true);

    const opus = models.find((m) => m.id === 'anthropic-claude-opus-5-5')!;
    const cmpAnnual = breakevenForPlan(opus, claudePro, {
      preset: coding,
      monthlyRuns: 300,
      billingPeriod: 'annual',
    });
    assert.equal(cmpAnnual.baseMonthlyPriceUsd, 17);
    assert.equal(cmpAnnual.usedAnnualRate, true);
    assert.equal(cmpAnnual.annualPriceUndisclosed, false);
  });

  it('adds credit-cap top-up overage costs and reports cap exhaustion runs at 6,000 coding runs/mo', () => {
    const opus = models.find((m) => m.id === 'anthropic-claude-opus-5-5')!;
    const copilotPro = plans.find((p) => p.id === 'copilot-pro')!;
    const copilotProPlus = plans.find((p) => p.id === 'copilot-pro-plus')!;
    const copilotMax = plans.find((p) => p.id === 'copilot-max')!;
    const claudeMax = plans.find((p) => p.id === 'claude-max')!;

    // At 6,000 coding runs/mo, anthropic-claude-opus-5-5 API cost = $343.20
    const cmpProPlus = breakevenForPlan(opus, copilotProPlus, {
      preset: coding,
      monthlyRuns: 6000,
    });
    assert.equal(cmpProPlus.capExhausted, true);
    assert.ok(Math.abs(cmpProPlus.overageCostUsd - 273.2) < 0.01);
    assert.ok(Math.abs(cmpProPlus.effectiveMonthlyPlanUsd - 312.2) < 0.01);
    assert.ok(
      cmpProPlus.capExhaustionRunsPerMonth !== null &&
        Math.abs(cmpProPlus.capExhaustionRunsPerMonth - 70 / 0.0572) < 0.01
    );

    const cmpMax = breakevenForPlan(opus, copilotMax, {
      preset: coding,
      monthlyRuns: 6000,
    });
    assert.equal(cmpMax.capExhausted, true);
    assert.ok(Math.abs(cmpMax.overageCostUsd - 143.2) < 0.01);
    assert.ok(Math.abs(cmpMax.effectiveMonthlyPlanUsd - 243.2) < 0.01);

    const cmpPro = breakevenForPlan(opus, copilotPro, {
      preset: coding,
      monthlyRuns: 6000,
    });
    assert.equal(cmpPro.capExhausted, true);
    assert.ok(Math.abs(cmpPro.overageCostUsd - 328.2) < 0.01);
    assert.ok(Math.abs(cmpPro.effectiveMonthlyPlanUsd - 338.2) < 0.01);

    const cmpClaudeMax = breakevenForPlan(opus, claudeMax, {
      preset: coding,
      monthlyRuns: 6000,
    });
    assert.equal(cmpClaudeMax.capExhausted, true);
    assert.ok(Math.abs(cmpClaudeMax.overageCostUsd - 243.2) < 0.01);
    assert.ok(Math.abs(cmpClaudeMax.effectiveMonthlyPlanUsd - 343.2) < 0.01);
    assert.equal(cmpClaudeMax.subscriptionCheaper, false);
  });

  it('switches to long-context rates when disclosed and flags undisclosed surcharges without guessing', () => {
    const grok = models.find((m) => m.id === 'x-ai-grok-4-7')!;
    const task = { inputTokens: 150000, cachedInputTokens: 100000, outputTokens: 2000 };

    // Seed data keeps undisclosed above-threshold rates as null
    const undisclosed = resolveTaskCost(grok, task, { promptContextTokens: 250000 });
    assert.equal(undisclosed.appliedLongContext, false);
    assert.equal(undisclosed.longContextRatesUndisclosed, true);
    assert.equal(undisclosed.costPerTask, costPerTaskUsd(grok, task));

    // When above-threshold rates are published, switch tier above threshold only
    const withTier = JSON.parse(JSON.stringify(grok));
    withTier.officialPricing.longContextInputPer1M = 4;
    withTier.officialPricing.longContextCachedInputPer1M = 1;
    withTier.officialPricing.longContextOutputPer1M = 12;

    const below = resolveTaskCost(withTier, task, { promptContextTokens: 200000 });
    assert.equal(below.appliedLongContext, false);
    assert.equal(below.longContextRatesUndisclosed, false);

    const above = resolveTaskCost(withTier, task, { promptContextTokens: 250000 });
    assert.equal(above.appliedLongContext, true);
    assert.equal(above.longContextRatesUndisclosed, false);
    const expectedAbove = (150000 * 4 + 100000 * 1 + 2000 * 12) / 1_000_000;
    assert.ok(Math.abs(above.costPerTask! - expectedAbove) < 1e-12);
  });

  it('reaches break-even for minimax-m4 and mistralai-mistral-large-4 within heavy chat volume (10,000 runs/mo)', () => {
    const plus = plans.find((p) => p.id === 'chatgpt-plus')!;
    const minimax = models.find((m) => m.id === 'minimax-m4')!;
    const mistral = models.find((m) => m.id === 'mistralai-mistral-large-4')!;

    const cmpMinimax = breakevenForPlan(minimax, plus, {
      preset: chat,
      monthlyRuns: chat.runsPerMonthHeavy,
    });
    const cmpMistral = breakevenForPlan(mistral, plus, {
      preset: chat,
      monthlyRuns: chat.runsPerMonthHeavy,
    });

    assert.equal(chat.runsPerMonthHeavy, 10000);
    assert.ok(cmpMinimax.breakevenRunsPerMonth! > 6000 && cmpMinimax.breakevenRunsPerMonth! < 10000);
    assert.ok(cmpMistral.breakevenRunsPerMonth! > 6000 && cmpMistral.breakevenRunsPerMonth! < 10000);
    assert.equal(cmpMinimax.subscriptionCheaper, true);
    assert.equal(cmpMistral.subscriptionCheaper, true);
  });

  it('validates new schema invariants for credit caps and long-context rates', () => {
    const badPlan = JSON.parse(JSON.stringify(plans[0]));
    badPlan.quotaType = 'undisclosed';
    badPlan.quotaSummary = null;
    badPlan.monthlyCreditAllowanceUsd = 20;
    assert.equal(PlanSchema.safeParse(badPlan).success, false);

    const badModel = JSON.parse(JSON.stringify(models[0]));
    badModel.officialPricing.longContextThreshold = null;
    badModel.officialPricing.longContextInputPer1M = 10;
    assert.equal(ModelSchema.safeParse(badModel).success, false);
  });
});
