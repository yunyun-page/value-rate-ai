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
  planPriceBand,
  valueRateBreakdownForPreset,
} from '../shared/pricing.ts';
import { CANONICAL_PROVIDER_NAMES, normalizeProviderName } from '../shared/providers.ts';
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

describe('canonical provider normalization', () => {
  it('maps all known slugs and display variants to 12 canonical names', () => {
    const expectedMappings: [string, string][] = [
      ['openai', 'OpenAI'],
      ['anthropic', 'Anthropic'],
      ['google', 'Google DeepMind'],
      ['google deepmind', 'Google DeepMind'],
      ['meta', 'Meta AI'],
      ['meta ai', 'Meta AI'],
      ['mistral', 'Mistral'],
      ['mistralai', 'Mistral'],
      ['alibaba', 'Qwen'],
      ['qwen', 'Qwen'],
      ['cohere', 'Cohere'],
      ['zai', 'Z.ai'],
      ['z-ai', 'Z.ai'],
      ['z.ai', 'Z.ai'],
      ['deepseek', 'DeepSeek'],
      ['minimax', 'MiniMax'],
      ['moonshot', 'Moonshot'],
      ['moonshotai', 'Moonshot'],
      ['xai', 'xAI'],
      ['x-ai', 'xAI'],
    ];

    for (const [raw, expected] of expectedMappings) {
      assert.equal(normalizeProviderName(raw), expected, `raw=${raw}`);
      assert.equal(normalizeProviderName(`  ${raw.toUpperCase()}  `), expected, `padded=${raw}`);
    }

    const canonicalSet = new Set(Object.values(CANONICAL_PROVIDER_NAMES));
    assert.equal(canonicalSet.size, 12);

    // Unknown future providers are trimmed and preserved without throwing
    assert.equal(normalizeProviderName('  FutureLab AI  '), 'FutureLab AI');
    assert.equal(normalizeProviderName('constructor'), 'constructor');
  });

  it('every model in data/models.json uses a canonical provider name', () => {
    const canonicalSet = new Set(Object.values(CANONICAL_PROVIDER_NAMES));
    const distinctProviders = new Set<string>();
    for (const m of models) {
      assert.ok(
        canonicalSet.has(m.provider),
        `model ${m.id} has non-canonical provider "${m.provider}"`
      );
      assert.equal(normalizeProviderName(m.provider), m.provider, m.id);
      distinctProviders.add(m.provider);
    }
    assert.equal(distinctProviders.size, 12);
  });
});

describe('contiguous plan price bands', () => {
  it('classifies boundary and high-tier prices without gaps', () => {
    assert.equal(planPriceBand(0), 'free');
    assert.equal(planPriceBand(15), 'budget');
    assert.equal(planPriceBand(41), 'standard');
    assert.equal(planPriceBand(99), 'standard');
    assert.equal(planPriceBand(100), 'power');
    assert.equal(planPriceBand(200), 'power');
    assert.equal(planPriceBand(500), 'power');
  });

  it('covers all active plans in data/plans.json including chatgpt-pro-500', () => {
    const activePlans = plans.filter((p) => p.status === 'active');
    assert.equal(activePlans.length, 19);

    const counts = { free: 0, budget: 0, standard: 0, power: 0 };
    for (const p of activePlans) {
      const band = planPriceBand(p.monthlyPriceUsd);
      counts[band] += 1;
    }

    assert.equal(counts.free + counts.budget + counts.standard + counts.power, activePlans.length);
    const pro500 = activePlans.find((p) => p.id === 'chatgpt-pro-500');
    assert.ok(pro500, 'chatgpt-pro-500 should exist in active plans');
    assert.equal(planPriceBand(pro500.monthlyPriceUsd), 'power');
  });
});
