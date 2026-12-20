import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  PlanSchema,
  PlansDatasetSchema,
  ModelsDatasetSchema,
  isFirstPartyUrl,
  FirstPartyUrlSchema,
} from '../shared/schema.ts';
import {
  allowedModalitiesForPreset,
  computeCostEfficiencyScore,
  computeValueRateScore,
  costPerTaskUsd,
  costPerTaskFromPreset,
  intelligenceDetailForPreset,
  valueRateBreakdownForPreset,
} from '../shared/pricing.ts';
import {
  formatPriceTierLabel,
  formatPriceTierRange,
  formatUsdRate,
  groupPlansByPriceTier,
  PRICE_TIER_ORDER,
  splitInlineCode,
} from '../src/lib/format.ts';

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

describe('price tier grouping & range formatting', () => {
  it('groups active plans by priceTier without dropping or misclassifying plans', () => {
    const activePlans = plans.filter((p) => p.status === 'active');
    assert.ok(activePlans.length > 0, 'expected at least one active plan');

    const grouped = groupPlansByPriceTier(activePlans);
    const totalGrouped = PRICE_TIER_ORDER.reduce(
      (sum, tier) => sum + grouped[tier].length,
      0
    );
    assert.equal(totalGrouped, activePlans.length);

    const powerIds = grouped.power.map((p) => p.id);
    const standardIds = grouped.standard.map((p) => p.id);
    assert.ok(powerIds.includes('chatgpt-pro-500'), 'chatgpt-pro-500 should map to power');
    assert.ok(powerIds.includes('copilot-pro-plus'), 'copilot-pro-plus should map to power');
    assert.equal(
      standardIds.includes('chatgpt-pro-500'),
      false,
      'chatgpt-pro-500 must not map to standard'
    );
    assert.equal(
      standardIds.includes('copilot-pro-plus'),
      false,
      'copilot-pro-plus must not map to standard'
    );
  });

  it('formats price tier ranges and labels using deterministic synthetic fixtures', () => {
    const syntheticPlans = [
      { id: 'free-a', priceTier: 'free' as const, monthlyPriceUsd: 0 },
      { id: 'free-b', priceTier: 'free' as const, monthlyPriceUsd: 0 },
      { id: 'budget-a', priceTier: 'budget' as const, monthlyPriceUsd: 8 },
      { id: 'budget-b', priceTier: 'budget' as const, monthlyPriceUsd: 10 },
      { id: 'standard-a', priceTier: 'standard' as const, monthlyPriceUsd: 20 },
      { id: 'power-a', priceTier: 'power' as const, monthlyPriceUsd: 39 },
      { id: 'power-b', priceTier: 'power' as const, monthlyPriceUsd: 500 },
    ];
    const grouped = groupPlansByPriceTier(syntheticPlans);

    // Single price
    assert.equal(formatPriceTierRange(grouped.free), '$0');
    assert.equal(formatPriceTierLabel('free', grouped.free), '$0 무료');
    assert.equal(formatPriceTierRange(grouped.standard), '$20');
    assert.equal(formatPriceTierLabel('standard', grouped.standard), '$20 표준');

    // Integer range
    assert.equal(formatPriceTierRange(grouped.budget), '$8–$10');
    assert.equal(formatPriceTierLabel('budget', grouped.budget), '$8–$10 경량 유료');
    assert.equal(formatPriceTierRange(grouped.power), '$39–$500');
    assert.equal(formatPriceTierLabel('power', grouped.power), '$39–$500 고용량');

    // Decimal range
    const decimalPlans = [{ monthlyPriceUsd: 9.5 }, { monthlyPriceUsd: 19.99 }];
    assert.equal(formatPriceTierRange(decimalPlans), '$9.50–$19.99');
    assert.equal(formatPriceTierLabel('budget', decimalPlans), '$9.50–$19.99 경량 유료');

    // Empty tier
    assert.equal(grouped.team.length, 0);
    assert.equal(formatPriceTierRange(grouped.team), null);
    assert.equal(formatPriceTierLabel('team', grouped.team), '팀');

    // Team tier (single price and range)
    const withSingleTeam = groupPlansByPriceTier([
      ...syntheticPlans,
      { id: 'acme-team', priceTier: 'team' as const, monthlyPriceUsd: 25 },
    ]);
    assert.equal(withSingleTeam.team.length, 1);
    assert.equal(formatPriceTierRange(withSingleTeam.team), '$25');
    assert.equal(formatPriceTierLabel('team', withSingleTeam.team), '$25 팀');

    const withTeamRange = groupPlansByPriceTier([
      ...syntheticPlans,
      { id: 'acme-team', priceTier: 'team' as const, monthlyPriceUsd: 25 },
      { id: 'enterprise-team', priceTier: 'team' as const, monthlyPriceUsd: 60 },
    ]);
    assert.equal(withTeamRange.team.length, 2);
    assert.equal(formatPriceTierRange(withTeamRange.team), '$25–$60');
    assert.equal(formatPriceTierLabel('team', withTeamRange.team), '$25–$60 팀');
  });
});
