import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  PlanSchema,
  PlansDatasetSchema,
  ModelSchema,
  ModelsDatasetSchema,
  PricingProvenanceSchema,
  isFirstPartyUrl,
  FirstPartyUrlSchema,
} from '../shared/schema.ts';
import {
  buildCatalogProvenance,
  buildFirstPartyDocProvenance,
  classifyLegacyPricingProvenance,
  summarizePricingProvenance,
} from '../shared/provenance.ts';
import {
  allowedModalitiesForPreset,
  computeCostEfficiencyScore,
  computeValueRateScore,
  costPerTaskUsd,
  costPerTaskFromPreset,
  intelligenceDetailForPreset,
  valueRateBreakdownForPreset,
} from '../shared/pricing.ts';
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

describe('pricing provenance schema & classification', () => {
  it('requires explicit pricingProvenance on every model and enforces tier invariants', () => {
    assert.equal(models.length, 51);
    const counts = summarizePricingProvenance(models);
    assert.equal(counts.total, 51);
    assert.equal(counts['first-party-doc'], 0);
    assert.equal(counts['multi-catalog'], 27);
    assert.equal(counts['single-catalog'], 16);
    assert.equal(counts['static-seed'], 8);

    // Missing pricingProvenance must fail ModelSchema
    const missingProv = JSON.parse(JSON.stringify(models[0]));
    delete missingProv.pricingProvenance;
    assert.equal(ModelSchema.safeParse(missingProv).success, false);

    // first-party-doc must reject third-party catalog URLs and null
    assert.equal(
      PricingProvenanceSchema.safeParse({
        tier: 'first-party-doc',
        sources: ['first-party-doc'],
        pricingSourceUrl: 'https://models.dev/api.json',
        verifiedAt: '2026-12-20T00:00:00Z',
      }).success,
      false
    );
    assert.equal(
      PricingProvenanceSchema.safeParse({
        tier: 'first-party-doc',
        sources: ['first-party-doc'],
        pricingSourceUrl: null,
        verifiedAt: '2026-12-20T00:00:00Z',
      }).success,
      false
    );
    assert.equal(
      PricingProvenanceSchema.safeParse(
        buildFirstPartyDocProvenance('https://ai.google.dev/gemini-api/docs/pricing', '2026-12-20T00:00:00Z')
      ).success,
      true
    );

    // multi-catalog requires at least 2 sources
    assert.equal(
      PricingProvenanceSchema.safeParse({
        tier: 'multi-catalog',
        sources: ['models.dev'],
        pricingSourceUrl: 'https://models.dev/api.json',
        verifiedAt: '2026-12-20T00:00:00Z',
      }).success,
      false
    );
    assert.equal(
      PricingProvenanceSchema.safeParse(
        buildCatalogProvenance(['models.dev', 'openrouter'], '2026-12-20T00:00:00Z').provenance
      ).success,
      true
    );
  });

  it('classifies legacy unitNotes into explicit provenance tiers without labeling models.dev as first-party', () => {
    const ts = '2026-12-20T00:00:00Z';
    const multi = classifyLegacyPricingProvenance(
      '1차 공식 스펙(models.dev) · 공개 카탈로그(OpenRouter) 교차 검증 단가',
      ts
    );
    assert.equal(multi.provenance.tier, 'multi-catalog');
    assert.deepEqual(multi.provenance.sources, ['models.dev', 'openrouter']);
    assert.equal(multi.provenance.pricingSourceUrl, 'https://models.dev/api.json');
    assert.equal(multi.normalizedUnitNote?.includes('1차 공식 스펙'), false);

    const singleMd = classifyLegacyPricingProvenance('models.dev 공식 스펙 동기화 단가', ts);
    assert.equal(singleMd.provenance.tier, 'single-catalog');
    assert.deepEqual(singleMd.provenance.sources, ['models.dev']);
    assert.equal(singleMd.provenance.pricingSourceUrl, 'https://models.dev/api.json');
    assert.equal(singleMd.normalizedUnitNote?.includes('공식 스펙'), false);

    const singleOr = classifyLegacyPricingProvenance('OpenRouter 0% 패스스루 카탈로그 동기화 단가', ts);
    assert.equal(singleOr.provenance.tier, 'single-catalog');
    assert.deepEqual(singleOr.provenance.sources, ['openrouter']);
    assert.equal(singleOr.provenance.pricingSourceUrl, 'https://openrouter.ai/api/v1/models');

    const seed = classifyLegacyPricingProvenance('1M 토큰 기준 공식 API 단가', ts);
    assert.equal(seed.provenance.tier, 'static-seed');
    assert.deepEqual(seed.provenance.sources, ['static-seed']);
    assert.equal(seed.provenance.pricingSourceUrl, null);

    const doc = classifyLegacyPricingProvenance(
      '1차 공식 문서 LLM 추출 단가 (인용 검증)',
      ts,
      'https://platform.openai.com/docs/pricing'
    );
    assert.equal(doc.provenance.tier, 'first-party-doc');
    assert.equal(doc.provenance.pricingSourceUrl, 'https://platform.openai.com/docs/pricing');
  });
});
