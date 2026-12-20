import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ModelSchema,
  PlanSchema,
  PlansDatasetSchema,
  ModelsDatasetSchema,
  TaskPresetsDatasetSchema,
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
  isLongContextTask,
  monthlyApiCostUsd,
  valueRateBreakdownForPreset,
  valueRateScoreForPreset,
} from '../shared/pricing.ts';
import { breakevenForPlan, estimateModelApi } from '../shared/calculator.ts';
import { formatTokenThreshold, formatUsdRate, splitInlineCode } from '../src/lib/format.ts';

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
    const presets = TaskPresetsDatasetSchema.parse(
      JSON.parse(readFileSync(resolve(process.cwd(), 'data/task-presets.json'), 'utf-8'))
    );
    const coding = presets.find((p) => p.id === 'coding')!;
    const model = models.find((m) => m.id === 'qwen3.8-flash')!;
    const viaPreset = costPerTaskFromPreset(model, coding);
    const manual = costPerTaskUsd(model, {
      inputTokens: coding.inputTokens,
      cachedInputTokens: coding.cachedInputTokens,
      outputTokens: coding.outputTokens,
    });
    assert.equal(viaPreset, manual);
  });

  it('batchCostPerTaskUsd applies batchDiscountPercent and keeps non-batch models at standard rate', () => {
    const discounted = JSON.parse(JSON.stringify(models[0]));
    discounted.officialPricing.inputPer1M = 2;
    discounted.officialPricing.cachedInputPer1M = 0.5;
    discounted.officialPricing.outputPer1M = 10;
    discounted.officialPricing.longContextThreshold = null;
    discounted.officialPricing.batchDiscountPercent = 50;

    const task = { inputTokens: 100_000, cachedInputTokens: 50_000, outputTokens: 10_000 };
    const std = costPerTaskUsd(discounted, task, 'standard')!;
    const batch = batchCostPerTaskUsd(discounted, task)!;
    assert.ok(Math.abs(batch - std * 0.5) < 1e-12);
    assert.equal(costPerTaskUsd(discounted, task, 'batch'), batch);
    assert.equal(monthlyApiCostUsd(discounted, task, 100, 'batch'), batch * 100);

    const noBatch = JSON.parse(JSON.stringify(discounted));
    noBatch.officialPricing.batchDiscountPercent = null;
    assert.equal(batchCostPerTaskUsd(noBatch, task), std);

    const undisclosed = JSON.parse(JSON.stringify(discounted));
    undisclosed.officialPricing.inputPer1M = null;
    assert.equal(batchCostPerTaskUsd(undisclosed, task), null);
  });

  it('switches to long-context tier rates strictly above longContextThreshold with cache fallback', () => {
    const tiered = JSON.parse(JSON.stringify(models[0]));
    tiered.contextWindow = 1_000_000;
    tiered.officialPricing.inputPer1M = 2;
    tiered.officialPricing.cachedInputPer1M = 0.5;
    tiered.officialPricing.outputPer1M = 6;
    tiered.officialPricing.longContextThreshold = 200_000;
    tiered.officialPricing.longContextInputPer1M = 4;
    tiered.officialPricing.longContextOutputPer1M = 12;
    tiered.officialPricing.longContextCachedInputPer1M = 1;
    tiered.officialPricing.batchDiscountPercent = 50;

    // Exactly at threshold -> base tier
    const atThreshold = { inputTokens: 150_000, cachedInputTokens: 50_000, outputTokens: 10_000 };
    assert.equal(isLongContextTask(tiered, atThreshold), false);
    const expectedBase = (150_000 * 2 + 50_000 * 0.5 + 10_000 * 6) / 1_000_000;
    assert.ok(Math.abs(costPerTaskUsd(tiered, atThreshold)! - expectedBase) < 1e-12);

    // Above threshold -> long-context tier
    const aboveThreshold = { inputTokens: 150_001, cachedInputTokens: 50_000, outputTokens: 10_000 };
    assert.equal(isLongContextTask(tiered, aboveThreshold), true);
    const expectedLong = (150_001 * 4 + 50_000 * 1 + 10_000 * 12) / 1_000_000;
    assert.ok(Math.abs(costPerTaskUsd(tiered, aboveThreshold)! - expectedLong) < 1e-12);

    // Batch discount applies on top of long-context tier
    assert.ok(Math.abs(batchCostPerTaskUsd(tiered, aboveThreshold)! - expectedLong * 0.5) < 1e-12);

    // Missing longContextCachedInputPer1M falls back to longContextInputPer1M
    const noLcCache = JSON.parse(JSON.stringify(tiered));
    noLcCache.officialPricing.longContextCachedInputPer1M = null;
    const expectedFallback = (150_001 * 4 + 50_000 * 4 + 10_000 * 12) / 1_000_000;
    assert.ok(Math.abs(costPerTaskUsd(noLcCache, aboveThreshold)! - expectedFallback) < 1e-12);
  });

  it('returns null when task exceeds longContextThreshold and long-context rates are null', () => {
    const tieredUndisclosed = JSON.parse(JSON.stringify(models[0]));
    tieredUndisclosed.contextWindow = 1_000_000;
    tieredUndisclosed.officialPricing.inputPer1M = 2;
    tieredUndisclosed.officialPricing.outputPer1M = 6;
    tieredUndisclosed.officialPricing.longContextThreshold = 200_000;
    tieredUndisclosed.officialPricing.longContextInputPer1M = null;
    tieredUndisclosed.officialPricing.longContextOutputPer1M = null;
    tieredUndisclosed.officialPricing.longContextCachedInputPer1M = null;

    const above = { inputTokens: 180_000, cachedInputTokens: 120_000, outputTokens: 4_000 };
    assert.equal(costPerTaskUsd(tieredUndisclosed, above), null);
    assert.equal(batchCostPerTaskUsd(tieredUndisclosed, above), null);

    // Partial long-context rate (only input, missing output) also returns null
    tieredUndisclosed.officialPricing.longContextInputPer1M = 4;
    assert.equal(costPerTaskUsd(tieredUndisclosed, above), null);
  });

  it('supports long-context preset and batch billing mode across pricing & calculator', () => {
    const presets = TaskPresetsDatasetSchema.parse(
      JSON.parse(readFileSync(resolve(process.cwd(), 'data/task-presets.json'), 'utf-8'))
    );
    const longPreset = presets.find((p) => p.inputTokens + p.cachedInputTokens > 200_000);
    assert.ok(longPreset, 'expected a long-context preset exceeding 200,000 total input tokens');

    const coding = presets.find((p) => p.id === 'coding')!;
    const batchModels = models.filter(
      (m) =>
        m.status === 'active' &&
        m.modality === 'text' &&
        m.officialPricing.batchDiscountPercent !== null &&
        m.officialPricing.batchDiscountPercent > 0 &&
        costPerTaskFromPreset(m, coding, 'standard') !== null
    );
    assert.ok(batchModels.length >= 20, `expected >=20 active batch text models, got ${batchModels.length}`);

    for (const m of batchModels) {
      const stdCost = costPerTaskFromPreset(m, coding, 'standard')!;
      const batchCost = costPerTaskFromPreset(m, coding, 'batch')!;
      const pct = m.officialPricing.batchDiscountPercent!;
      assert.ok(Math.abs(batchCost - stdCost * (1 - pct / 100)) < 1e-12, m.id);
      const stdScore = valueRateScoreForPreset(m, coding, 'standard');
      const batchScore = valueRateScoreForPreset(m, coding, 'batch');
      if (stdScore !== null && batchScore !== null) {
        assert.ok(batchScore >= stdScore, m.id);
      }
    }

    const plan = plans.find((p) => p.monthlyPriceUsd > 0)!;
    const sampleBatchModel = batchModels[0];
    const stdBe = breakevenForPlan(sampleBatchModel, plan, { preset: coding, monthlyRuns: 300, billingMode: 'standard' });
    const batchBe = breakevenForPlan(sampleBatchModel, plan, { preset: coding, monthlyRuns: 300, billingMode: 'batch' });
    assert.ok(
      batchBe.breakevenRunsPerMonth! > stdBe.breakevenRunsPerMonth!,
      'batch discount should raise monthly breakeven runs'
    );

    const longEstimates = estimateModelApi(models, { preset: longPreset!, monthlyRuns: 100, billingMode: 'standard' });
    const tieredActive = models.filter(
      (m) => m.status === 'active' && m.officialPricing.longContextThreshold !== null
    );
    assert.ok(tieredActive.length >= 3);
    for (const m of tieredActive) {
      const b = valueRateBreakdownForPreset(m, longPreset!, 'standard');
      assert.equal(b.isLongContext, true, m.id);
      if (m.officialPricing.longContextInputPer1M === null || m.officialPricing.longContextOutputPer1M === null) {
        assert.equal(b.longContextUndisclosed, true, m.id);
        assert.equal(b.costPerTask, null, m.id);
        const est = longEstimates.find((e) => e.modelId === m.id);
        assert.ok(est && est.longContextUndisclosed && est.monthlyApiUsd === null, m.id);
      }
    }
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

describe('model schema long-context invariants', () => {
  it('defaults omitted long-context rate fields to null for backward compatibility', () => {
    const raw = JSON.parse(JSON.stringify(models[0]));
    delete raw.officialPricing.longContextInputPer1M;
    delete raw.officialPricing.longContextOutputPer1M;
    delete raw.officialPricing.longContextCachedInputPer1M;
    const parsed = ModelSchema.parse(raw);
    assert.equal(parsed.officialPricing.longContextInputPer1M, null);
    assert.equal(parsed.officialPricing.longContextOutputPer1M, null);
    assert.equal(parsed.officialPricing.longContextCachedInputPer1M, null);
  });

  it('rejects non-null long-context rate when longContextThreshold is null', () => {
    for (const field of [
      'longContextInputPer1M',
      'longContextOutputPer1M',
      'longContextCachedInputPer1M',
    ] as const) {
      const bad = JSON.parse(JSON.stringify(models[0]));
      bad.officialPricing.longContextThreshold = null;
      bad.officialPricing.longContextInputPer1M = null;
      bad.officialPricing.longContextOutputPer1M = null;
      bad.officialPricing.longContextCachedInputPer1M = null;
      bad.officialPricing[field] = 5;
      assert.equal(ModelSchema.safeParse(bad).success, false, `expected failure for ${field}`);
    }
  });

  it('accepts non-null long-context rates when longContextThreshold and contextWindow are set', () => {
    const good = JSON.parse(JSON.stringify(models[0]));
    good.contextWindow = 1_000_000;
    good.officialPricing.longContextThreshold = 200_000;
    good.officialPricing.longContextInputPer1M = 4;
    good.officialPricing.longContextOutputPer1M = 12;
    good.officialPricing.longContextCachedInputPer1M = 1;
    assert.equal(ModelSchema.safeParse(good).success, true);
  });
});

describe('formatUsdRate precision & UI formatting', () => {
  it('keeps enough digits for sub-cent rates and hides raw (null) in UI', () => {
    assert.match(formatUsdRate(0.042), /0\.042/);
    assert.match(formatUsdRate(0.0019), /0\.0019/);
    assert.equal(formatUsdRate(null), '미공개');
    assert.equal(formatTokenThreshold(200_000), '200K');
    assert.equal(formatTokenThreshold(272_000), '272K');
    assert.equal(formatTokenThreshold(1_000_000), '1M');
    assert.equal(formatTokenThreshold(null), '미공개');
  });

  it('splits inline backtick code spans cleanly', () => {
    assert.deepEqual(splitInlineCode('계정의 `:free` 모델'), [
      { text: '계정의 ', isCode: false },
      { text: ':free', isCode: true },
      { text: ' 모델', isCode: false },
    ]);
  });
});
