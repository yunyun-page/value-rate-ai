import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ModelSchema,
  PlanSchema,
  PlansDatasetSchema,
  ModelsDatasetSchema,
  TaskPresetSchema,
  TaskPresetsDatasetSchema,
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
  isModalityCompatible,
  valueRateBreakdownForPreset,
} from '../shared/pricing.ts';
import { estimateModelApi } from '../shared/calculator.ts';
import {
  formatNativePricing,
  formatPresetScenario,
  formatUsdRate,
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

  it('every preset maps to a single explicit modality and never pools non-text modalities', () => {
    assert.deepEqual(allowedModalitiesForPreset({ modality: 'text' }), ['text']);
    assert.deepEqual(allowedModalitiesForPreset({ modality: 'audio' }), ['audio']);
    assert.deepEqual(allowedModalitiesForPreset({ modality: 'image' }), ['image']);
    assert.deepEqual(allowedModalitiesForPreset({ modality: 'video' }), ['video']);
  });
});

describe('native unit pricing & single-modality presets', () => {
  const presets = TaskPresetsDatasetSchema.parse(
    JSON.parse(readFileSync(resolve(process.cwd(), 'data/task-presets.json'), 'utf-8'))
  );

  it('has separate single-modality presets for audio, image, and video (total >= 5)', () => {
    assert.ok(presets.length >= 5);
    assert.equal(presets.some((p) => p.id === 'multimodal'), false);
    assert.ok(presets.find((p) => p.modality === 'audio' && p.audioMinutes === 10));
    assert.ok(presets.find((p) => p.modality === 'image' && (p.imageCount ?? 0) > 0));
    assert.ok(presets.find((p) => p.modality === 'video' && (p.videoSeconds ?? 0) > 0));
  });

  it('rejects presets with missing modality or missing modality-specific workload quantity', () => {
    assert.equal(
      TaskPresetSchema.safeParse({
        id: 'bad-audio',
        label: 'Bad Audio',
        description: null,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        runsPerMonthLight: 10,
        runsPerMonthHeavy: 100,
        modality: 'audio',
      }).success,
      false
    );
    assert.equal(
      TaskPresetSchema.safeParse({
        id: 'bad-null',
        label: 'Bad Null',
        description: null,
        inputTokens: 1000,
        cachedInputTokens: 0,
        outputTokens: 500,
        runsPerMonthLight: 10,
        runsPerMonthHeavy: 100,
        modality: null,
      }).success,
      false
    );
  });

  it('enforces 1st-party domain whitelist and modality-unit consistency on nativePricing', () => {
    const audioModel = JSON.parse(
      JSON.stringify(models.find((m) => m.id === 'cohere-transcribe-2.0')!)
    );
    assert.equal(ModelSchema.safeParse(audioModel).success, true);

    const wrongUnit = JSON.parse(JSON.stringify(audioModel));
    wrongUnit.officialPricing.nativePricing.unit = 'per_image';
    assert.equal(ModelSchema.safeParse(wrongUnit).success, false);

    const badSource = JSON.parse(JSON.stringify(audioModel));
    badSource.officialPricing.nativePricing.sourceUrl = 'https://medium.com/fake-pricing';
    assert.equal(ModelSchema.safeParse(badSource).success, false);
  });

  it('computes native task costs without cached-token fallback and returns null on modality mismatch', () => {
    const coding = presets.find((p) => p.id === 'coding')!;
    const audioPreset = presets.find((p) => p.modality === 'audio')!;
    const imagePreset = presets.find((p) => p.modality === 'image')!;
    const videoPreset = presets.find((p) => p.modality === 'video')!;

    const audioModel = models.find((m) => m.id === 'cohere-transcribe-2.0')!;
    const imageModel = models.find((m) => m.id === 'nano-banana-3')!;
    const videoModel = models.find((m) => m.id === 'gemini-omni-1.2-flash')!;
    const textModel = models.find((m) => m.id === 'qwen3.8-flash')!;

    // Modality mismatch returns null
    assert.equal(isModalityCompatible(audioModel, coding), false);
    assert.equal(costPerTaskFromPreset(audioModel, coding), null);
    assert.equal(costPerTaskFromPreset(imageModel, coding), null);
    assert.equal(costPerTaskFromPreset(videoModel, coding), null);
    assert.equal(costPerTaskFromPreset(textModel, audioPreset), null);
    assert.equal(costPerTaskFromPreset(audioModel, imagePreset), null);

    const mismatchBreakdown = valueRateBreakdownForPreset(audioModel, coding);
    assert.equal(mismatchBreakdown.costPerTask, null);
    assert.equal(mismatchBreakdown.valueScore, null);
    assert.equal(mismatchBreakdown.performanceScore, null);

    // Exact native unit calculation
    assert.ok(
      Math.abs(
        costPerTaskFromPreset(audioModel, audioPreset)! -
          audioModel.officialPricing.nativePricing!.rateUsd! * audioPreset.audioMinutes!
      ) < 1e-9
    );
    assert.ok(
      Math.abs(
        costPerTaskFromPreset(imageModel, imagePreset)! -
          imageModel.officialPricing.nativePricing!.rateUsd! * imagePreset.imageCount!
      ) < 1e-9
    );
    assert.ok(
      Math.abs(
        costPerTaskFromPreset(videoModel, videoPreset)! -
          videoModel.officialPricing.nativePricing!.rateUsd! * videoPreset.videoSeconds!
      ) < 1e-9
    );

    // Never falls back to token/cached rates when nativePricing is missing
    const undisclosedAudio = JSON.parse(JSON.stringify(audioModel));
    undisclosedAudio.officialPricing.nativePricing = null;
    undisclosedAudio.officialPricing.inputPer1M = 0.5;
    undisclosedAudio.officialPricing.outputPer1M = 1.0;
    assert.equal(costPerTaskFromPreset(undisclosedAudio, audioPreset), null);
  });

  it('estimateModelApi isolates each modality preset and computes native monthly API spend', () => {
    const audioPreset = presets.find((p) => p.modality === 'audio')!;
    const imagePreset = presets.find((p) => p.modality === 'image')!;
    const videoPreset = presets.find((p) => p.modality === 'video')!;

    const audioEstimates = estimateModelApi(models, { preset: audioPreset, monthlyRuns: 100 });
    assert.ok(audioEstimates.length >= 1);
    for (const est of audioEstimates) {
      const m = models.find((x) => x.id === est.modelId)!;
      assert.equal(m.modality, 'audio');
    }

    const imageEstimates = estimateModelApi(models, { preset: imagePreset, monthlyRuns: 100 });
    assert.ok(imageEstimates.length >= 1);
    for (const est of imageEstimates) {
      const m = models.find((x) => x.id === est.modelId)!;
      assert.equal(m.modality, 'image');
      assert.ok(Math.abs(est.monthlyApiUsd! - est.costPerTask! * 100) < 1e-9);
    }

    const videoEstimates = estimateModelApi(models, { preset: videoPreset, monthlyRuns: 50 });
    assert.ok(videoEstimates.length >= 1);
    for (const est of videoEstimates) {
      const m = models.find((x) => x.id === est.modelId)!;
      assert.equal(m.modality, 'video');
    }
  });

  it('formats native unit rates and modality preset scenarios clearly', () => {
    const audioModel = models.find((m) => m.id === 'cohere-transcribe-2.0')!;
    const imageModel = models.find((m) => m.id === 'nano-banana-3')!;
    const videoModel = models.find((m) => m.id === 'gemini-omni-1.2-flash')!;

    assert.match(formatNativePricing(audioModel.officialPricing)!, /\/ 분$/);
    assert.match(formatNativePricing(imageModel.officialPricing)!, /\/ 장$/);
    assert.match(formatNativePricing(videoModel.officialPricing)!, /\/ 초$/);

    const audioPreset = presets.find((p) => p.modality === 'audio')!;
    assert.match(formatPresetScenario(audioPreset), /10분/);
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
