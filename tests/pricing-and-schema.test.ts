import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import {
  BriefingSchema,
  BriefingsDatasetSchema,
  PlanSchema,
  PlansDatasetSchema,
  ModelSchema,
  ModelProviderSchema,
  ModelsDatasetSchema,
  PricingProvenanceSchema,
  RoutingPolicyEndpointSchema,
  TaskPresetSchema,
  TaskPresetsDatasetSchema,
  findMalformedCurrencyTokens,
  isFirstPartyUrl,
  FirstPartyUrlSchema,
  normalizeProviderName,
} from '../shared/schema.ts';
import { loadAndValidateDatasets } from '../scripts/validate-data.ts';
import {
  buildCatalogProvenance,
  buildFirstPartyDocProvenance,
  classifyLegacyPricingProvenance,
  summarizePricingProvenance,
} from '../shared/provenance.ts';
import {
  allowedModalitiesForPreset,
  batchCostPerTaskUsd,
  computeCostEfficiencyScore,
  computeValueRateScore,
  costPerTaskUsd,
  costPerTaskFromPreset,
  intelligenceDetailForPreset,
  isModalityCompatible,
  isOffPeakWindowActive,
  offPeakCostPerTaskUsd,
  resolveTaskCost,
  valueRateBreakdownForPreset,
} from '../shared/pricing.ts';
import {
  breakevenForPlan,
  estimateModelApi,
  resolvePlanBaseMonthlyPrice,
  summarizePlanBreakeven,
} from '../shared/calculator.ts';
import {
  formatNativePricing,
  formatPresetScenario,
  formatPriceTierLabel,
  formatPriceTierRange,
  formatUsdRate,
  formatUtcDate,
  groupPlansByPriceTier,
  isRecordStale,
  PRICE_TIER_ORDER,
  splitInlineCode,
} from '../apps/web/src/lib/format.ts';
import { getFreshnessSummary } from '../apps/web/src/lib/data.ts';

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
    assert.equal(isFirstPartyUrl('https://claude.com/pricing'), true);
    assert.equal(isFirstPartyUrl('https://developer.meta.com/ai/models/'), true);
    assert.equal(isFirstPartyUrl('https://github.com/features/copilot/plans'), true);
    assert.equal(isFirstPartyUrl('https://epoch.ai/data/eci'), true);
  });

  it('rejects secondary blog/community and http', () => {
    assert.equal(isFirstPartyUrl('https://medium.com/some-post'), false);
    assert.equal(isFirstPartyUrl('https://velog.io/post'), false);
    assert.equal(isFirstPartyUrl('http://openai.com/chatgpt/pricing'), false);
    assert.equal(isFirstPartyUrl('https://meta.com/pricing'), false);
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

describe('model schema :free pricing invariant & briefing consistency', () => {
  it('rejects :free apiModelId with any non-zero officialPricing rate and allows null or 0', () => {
    const freeModel = JSON.parse(
      JSON.stringify(models.find((m) => m.id === 'meta-muse-ember-1.1'))
    );
    assert.ok(freeModel);
    assert.equal(ModelSchema.safeParse(freeModel).success, true);

    const zeroPriced = JSON.parse(JSON.stringify(freeModel));
    zeroPriced.officialPricing.inputPer1M = 0;
    zeroPriced.officialPricing.outputPer1M = 0;
    zeroPriced.officialPricing.cachedInputPer1M = 0;
    assert.equal(ModelSchema.safeParse(zeroPriced).success, true);

    const badInput = JSON.parse(JSON.stringify(freeModel));
    badInput.officialPricing.inputPer1M = 0.07;
    assert.equal(ModelSchema.safeParse(badInput).success, false);

    const badOutput = JSON.parse(JSON.stringify(freeModel));
    badOutput.officialPricing.outputPer1M = 0.35;
    assert.equal(ModelSchema.safeParse(badOutput).success, false);

    const badCached = JSON.parse(JSON.stringify(freeModel));
    badCached.officialPricing.cachedInputPer1M = 0.002;
    assert.equal(ModelSchema.safeParse(badCached).success, false);
  });

  it('loadAndValidateDatasets flags stale free-pricing briefings unless superseded by a newer paid briefing', () => {
    const briefingsRaw = JSON.parse(
      readFileSync(resolve(process.cwd(), 'data/briefings.json'), 'utf-8')
    );
    const presetsRaw = JSON.parse(
      readFileSync(resolve(process.cwd(), 'data/task-presets.json'), 'utf-8')
    );

    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-validate-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const paidModels = JSON.parse(JSON.stringify(models));
      const muse = paidModels.find((m: { id: string }) => m.id === 'meta-muse-ember-1.1');
      muse.apiModelId = 'meta/muse-ember-1.1-test';
      muse.officialPricing.inputPer1M = 0.07;
      muse.officialPricing.outputPer1M = 0.35;

      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify(plans, null, 2));
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(paidModels, null, 2));
      writeFileSync(join(tempDir, 'data/briefings.json'), JSON.stringify(briefingsRaw, null, 2));
      writeFileSync(join(tempDir, 'data/task-presets.json'), JSON.stringify(presetsRaw, null, 2));

      const referenceNowMs = Math.max(
        ...paidModels.map((m: { lastVerifiedAt: string }) => Date.parse(m.lastVerifiedAt)),
        ...plans.map((p) => Date.parse(p.lastVerifiedAt))
      );
      assert.throws(
        () => loadAndValidateDatasets(tempDir, referenceNowMs, { enforceFreshness: false }),
        /무료 단가를 표기하지만 참조 모델 "meta-muse-ember-1\.1"은 유료 단가를 갖고 있습니다/
      );

      // Adding a newer briefing that records the paid pricing transition supersedes the historical free briefing
      const updatedBriefings = [
        {
          id: 'brief-2026-12-15-muse-ember-paid',
          date: '2026-12-15',
          detectedAt: '2026-12-15T00:05:00Z',
          type: 'price-drop',
          severity: 'signal',
          title: 'Meta Muse Ember 1.1 유료 API 정식 단가 공개',
          summary: 'Meta Muse Ember 1.1의 유료 API 단가($0.07 / $0.35 per 1M)가 공식 카탈로그에 등록되었습니다.',
          relatedPlanIds: [],
          relatedModelIds: ['meta-muse-ember-1.1'],
          metricsDelta: {
            label: 'Input / Output 1M 단가',
            before: '무료 $0 / $0',
            after: '$0.07 / $0.35 per 1M',
          },
          verifiedBy: 'tier1-api',
          sourceUrls: ['https://ai.meta.com'],
        },
        ...briefingsRaw,
      ];
      writeFileSync(join(tempDir, 'data/briefings.json'), JSON.stringify(updatedBriefings, null, 2));
      assert.doesNotThrow(() =>
        loadAndValidateDatasets(tempDir, referenceNowMs, { enforceFreshness: false })
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects verified provenance tiers on unpriced models while allowing static-seed and explicit 0 rates', () => {
    const baseFree = JSON.parse(
      JSON.stringify(models.find((m) => m.id === 'meta-muse-ember-1.1'))
    );
    assert.ok(baseFree);
    assert.equal(baseFree.pricingProvenance.tier, 'static-seed');
    assert.equal(ModelSchema.safeParse(baseFree).success, true);

    // Unpriced model (all rates null) must reject first-party-doc, multi-catalog, and single-catalog
    const verifiedVariants = [
      {
        tier: 'first-party-doc',
        sources: ['first-party-doc'],
        pricingSourceUrl: 'https://ai.meta.com',
        verifiedAt: '2026-12-21T04:28:43Z',
      },
      {
        tier: 'multi-catalog',
        sources: ['models.dev', 'openrouter'],
        pricingSourceUrl: 'https://models.dev/api.json',
        verifiedAt: '2026-12-21T04:28:43Z',
      },
      {
        tier: 'single-catalog',
        sources: ['openrouter'],
        pricingSourceUrl: 'https://openrouter.ai/api/v1/models',
        verifiedAt: '2026-12-21T04:28:43Z',
      },
    ];

    for (const prov of verifiedVariants) {
      const unpriced = JSON.parse(JSON.stringify(baseFree));
      unpriced.pricingProvenance = prov;
      assert.equal(
        ModelSchema.safeParse(unpriced).success,
        false,
        `expected unpriced model with tier=${prov.tier} to be rejected`
      );

      // Explicit 0 rate on :free model is a confirmed numeric price and MUST be allowed
      const zeroPriced = JSON.parse(JSON.stringify(unpriced));
      zeroPriced.officialPricing.inputPer1M = 0;
      zeroPriced.officialPricing.outputPer1M = 0;
      zeroPriced.officialPricing.cachedInputPer1M = 0;
      assert.equal(
        ModelSchema.safeParse(zeroPriced).success,
        true,
        `expected explicit $0 :free model with tier=${prov.tier} to be accepted`
      );
    }

    // Non-text model with nativePricing.rateUsd === null must also reject verified provenance
    const videoModel = JSON.parse(
      JSON.stringify(models.find((m) => m.id === 'gemini-omni-1.2-flash'))
    );
    videoModel.pricingProvenance = {
      tier: 'first-party-doc',
      sources: ['first-party-doc'],
      pricingSourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing',
      verifiedAt: videoModel.lastVerifiedAt,
    };
    assert.equal(ModelSchema.safeParse(videoModel).success, true);
    videoModel.officialPricing.nativePricing.rateUsd = null;
    assert.equal(ModelSchema.safeParse(videoModel).success, false);
  });

  it('rejects per-1M briefing claims on non-token nativePricing models unless superseded', () => {
    const briefingsRaw = JSON.parse(
      readFileSync(resolve(process.cwd(), 'data/briefings.json'), 'utf-8')
    );
    const presetsRaw = JSON.parse(
      readFileSync(resolve(process.cwd(), 'data/task-presets.json'), 'utf-8')
    );
    const referenceNowMs = Math.max(
      ...models.map((m) => Date.parse(m.lastVerifiedAt)),
      ...plans.map((p) => Date.parse(p.lastVerifiedAt))
    );

    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-unit-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify(plans, null, 2));
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(models, null, 2));
      writeFileSync(join(tempDir, 'data/task-presets.json'), JSON.stringify(presetsRaw, null, 2));

      const mismatchedBriefings = JSON.parse(JSON.stringify(briefingsRaw));
      const cohereBrief = mismatchedBriefings.find(
        (b: { id: string }) => b.id === 'brief-2026-11-29-cohere-transcribe-nano'
      );
      cohereBrief.metricsDelta.after = '$0.12 / $0.30 per 1M';
      writeFileSync(
        join(tempDir, 'data/briefings.json'),
        JSON.stringify(mismatchedBriefings, null, 2)
      );

      assert.throws(
        () => loadAndValidateDatasets(tempDir, referenceNowMs, { enforceFreshness: false }),
        /1M 토큰 단가를 표기하지만 참조 모델 "cohere-transcribe-2\.0"은 비토큰 네이티브 단위\(per_audio_minute\)/
      );

      // Superseding newer briefing with native per-minute pricing clears the conflict
      const supersededBriefings = [
        {
          id: 'brief-2026-12-21-cohere-native-unit',
          date: '2026-12-21',
          detectedAt: '2026-12-21T05:00:00Z',
          type: 'price-drop',
          severity: 'info',
          title: 'Cohere Transcribe 분당 과금 단위 정정',
          summary: 'Cohere Transcribe 2.0($0.006/분) 및 Nano($0.002/분)의 분당 단가를 반영했습니다.',
          relatedPlanIds: [],
          relatedModelIds: ['cohere-transcribe-2.0', 'cohere-transcribe-nano'],
          metricsDelta: {
            label: 'Transcribe Nano 분당 단가',
            before: '$0.12 / $0.30 per 1M',
            after: '$0.002 / 분 (per_audio_minute)',
          },
          verifiedBy: 'tier1-api',
          sourceUrls: ['https://cohere.com/pricing'],
        },
        ...mismatchedBriefings,
      ];
      writeFileSync(
        join(tempDir, 'data/briefings.json'),
        JSON.stringify(supersededBriefings, null, 2)
      );
      assert.doesNotThrow(() =>
        loadAndValidateDatasets(tempDir, referenceNowMs, { enforceFreshness: false })
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects future provenance timestamps, >7d timestamp drift, and stale records while validating production datasets', () => {
    const briefingsRaw = JSON.parse(
      readFileSync(resolve(process.cwd(), 'data/briefings.json'), 'utf-8')
    );
    const presetsRaw = JSON.parse(
      readFileSync(resolve(process.cwd(), 'data/task-presets.json'), 'utf-8')
    );
    const referenceNowMs = Math.max(
      ...models.map((m) => Date.parse(m.lastVerifiedAt)),
      ...plans.map((p) => Date.parse(p.lastVerifiedAt))
    );
    const dayMs = 24 * 60 * 60 * 1000;

    // Full production dataset validation passes deterministically at referenceNowMs
    // Full production dataset validation passes deterministically at referenceNowMs (enforceFreshness: false skips stale static-seed caution records)
    assert.doesNotThrow(() =>
      loadAndValidateDatasets(process.cwd(), referenceNowMs, { enforceFreshness: false })
    );

    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-freshness-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify(plans, null, 2));
      writeFileSync(join(tempDir, 'data/briefings.json'), JSON.stringify(briefingsRaw, null, 2));
      writeFileSync(join(tempDir, 'data/task-presets.json'), JSON.stringify(presetsRaw, null, 2));

      const freshBase = () => {
        const cloned = JSON.parse(JSON.stringify(models));
        const iso = new Date(referenceNowMs).toISOString();
        for (const m of cloned) {
          if (referenceNowMs - Date.parse(m.lastVerifiedAt) > 7 * dayMs) {
            m.lastVerifiedAt = iso;
          }
          if (referenceNowMs - Date.parse(m.pricingProvenance.verifiedAt) > 7 * dayMs) {
            m.pricingProvenance.verifiedAt = iso;
          }
        }
        return cloned;
      };

      // 1. Future pricingProvenance.verifiedAt (>24h ahead)
      const futureProvModels = freshBase();
      futureProvModels[0].pricingProvenance.verifiedAt = new Date(
        referenceNowMs + 2 * dayMs
      ).toISOString();
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(futureProvModels, null, 2));
      assert.throws(
        () => loadAndValidateDatasets(tempDir, referenceNowMs),
        /pricingProvenance\.verifiedAt이 미래입니다/
      );

      // 2. Drift > 7 days between lastVerifiedAt and pricingProvenance.verifiedAt
      const driftModels = freshBase();
      driftModels[0].lastVerifiedAt = new Date(referenceNowMs + 12 * 60 * 60 * 1000).toISOString();
      driftModels[0].pricingProvenance.verifiedAt = new Date(
        referenceNowMs - 7 * dayMs + 60 * 60 * 1000
      ).toISOString();
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(driftModels, null, 2));
      assert.throws(
        () => loadAndValidateDatasets(tempDir, referenceNowMs),
        /차이가 7일을 초과합니다/
      );

      // 3. Stale lastVerifiedAt (> STALE_THRESHOLD_DAYS = 7 days old)
      const staleModels = freshBase();
      const staleIso = new Date(referenceNowMs - 7 * dayMs - 1000).toISOString();
      staleModels[0].lastVerifiedAt = staleIso;
      staleModels[0].pricingProvenance.verifiedAt = staleIso;
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(staleModels, null, 2));
      assert.throws(
        () => loadAndValidateDatasets(tempDir, referenceNowMs),
        /lastVerifiedAt이 7일 기준을 초과해 만료\(stale\)되었습니다/
      );

      // 4. Exactly 7 days old is NOT stale (boundary check)
      const boundaryModels = freshBase();
      const boundaryIso = new Date(referenceNowMs - 7 * dayMs).toISOString();
      boundaryModels[0].lastVerifiedAt = boundaryIso;
      boundaryModels[0].pricingProvenance.verifiedAt = boundaryIso;
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(boundaryModels, null, 2));
      assert.doesNotThrow(() => loadAndValidateDatasets(tempDir, referenceNowMs));
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('canonical model provider schema & normalization', () => {
  it('rejects raw provider slugs in ModelSchema and accepts all 12 canonical names', () => {
    for (const rawSlug of ['openai', 'anthropic', 'google', 'meta', 'z-ai', 'x-ai', 'mistralai', 'moonshotai', 'alibaba', 'unknown']) {
      const bad = JSON.parse(JSON.stringify(models[0]));
      bad.provider = rawSlug;
      assert.equal(ModelSchema.safeParse(bad).success, false, `Expected raw slug "${rawSlug}" to be rejected`);
    }

    for (const canonical of ModelProviderSchema.options) {
      const good = JSON.parse(JSON.stringify(models[0]));
      good.provider = canonical;
      assert.equal(ModelSchema.safeParse(good).success, true, `Expected canonical "${canonical}" to be accepted`);
    }
  });

  it('validates that data/models.json uses only the 12 canonical provider names', () => {
    const raw = JSON.parse(readFileSync(resolve(process.cwd(), 'data/models.json'), 'utf-8'));
    const parsed = ModelsDatasetSchema.parse(raw);
    const providers = new Set(parsed.map((m) => m.provider));
    assert.equal(providers.size, 12);
    for (const p of providers) {
      assert.equal(ModelProviderSchema.safeParse(p).success, true, `Unexpected provider: ${p}`);
    }
  });

  it('maps every canonical name and supported alias via normalizeProviderName and returns null for unmapped values', () => {
    const cases: [string, string][] = [
      ['openai', 'OpenAI'],
      ['OpenAI', 'OpenAI'],
      ['anthropic', 'Anthropic'],
      ['google', 'Google DeepMind'],
      ['Google DeepMind', 'Google DeepMind'],
      ['deepmind', 'Google DeepMind'],
      ['meta', 'Meta AI'],
      ['Meta AI', 'Meta AI'],
      ['meta-llama', 'Meta AI'],
      ['deepseek', 'DeepSeek'],
      ['qwen', 'Qwen'],
      ['alibaba', 'Qwen'],
      ['Alibaba Cloud', 'Qwen'],
      ['z.ai', 'Z.ai'],
      ['z-ai', 'Z.ai'],
      ['zai', 'Z.ai'],
      ['zhipu', 'Z.ai'],
      ['xai', 'xAI'],
      ['x-ai', 'xAI'],
      ['cohere', 'Cohere'],
      ['minimax', 'MiniMax'],
      ['mistral', 'Mistral AI'],
      ['mistralai', 'Mistral AI'],
      ['Mistral AI', 'Mistral AI'],
      ['moonshot', 'Moonshot AI'],
      ['moonshotai', 'Moonshot AI'],
      ['Moonshot AI', 'Moonshot AI'],
      ['kimi', 'Moonshot AI'],
      ['  GOOGLE   DEEPMIND  ', 'Google DeepMind'],
    ];

    for (const [input, expected] of cases) {
      assert.equal(normalizeProviderName(input), expected, `normalizeProviderName("${input}")`);
    }
    assert.equal(normalizeProviderName('unknown-lab'), null);
    assert.equal(normalizeProviderName(''), null);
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

  it('formats UTC dates and flags records older than 7 days as stale', () => {
    assert.equal(formatUtcDate('2026-12-20T10:44:40Z'), '2026-12-20');
    assert.equal(isRecordStale('2026-12-10T02:14:09Z', '2026-12-20T12:00:00Z'), true);
    assert.equal(isRecordStale('2026-12-19T00:00:00Z', '2026-12-20T12:00:00Z'), false);
    assert.equal(isRecordStale('2026-12-13T12:00:00Z', '2026-12-20T12:00:00Z'), false);
  });

  it('computes a unified freshness summary across plans and models using pricingProvenance.verifiedAt for models', () => {
    const maxTimestamp = [...plans, ...models].map((r) => r.lastVerifiedAt).sort().at(-1)!;
    const refNow = maxTimestamp;
    const summary = getFreshnessSummary(plans, models, refNow);
    const expectedStaleModels = models.filter(
      (m) => m.status !== 'retired' && isRecordStale(m.pricingProvenance.verifiedAt, refNow)
    ).length;
    const expectedStalePlans = plans.filter(
      (p) => p.status !== 'retired' && isRecordStale(p.lastVerifiedAt, refNow)
    ).length;
    assert.equal(summary.latestVerifiedAt, maxTimestamp);
    assert.equal(summary.cautionModelCount, models.filter((m) => m.status === 'caution').length);
    assert.equal(summary.cautionPlanCount, plans.filter((p) => p.status === 'caution').length);
    assert.equal(summary.cautionCount, summary.cautionModelCount + summary.cautionPlanCount);
    assert.equal(summary.staleModelCount, expectedStaleModels);
    assert.equal(summary.stalePlanCount, expectedStalePlans);
    assert.equal(summary.staleCount, expectedStaleModels + expectedStalePlans);

    // Models with 11-day-old pricingProvenance.verifiedAt (even if lastVerifiedAt is recent) must be counted as stale
    const cohereModels = models
      .filter((m) => ['cohere-transcribe-2.0', 'cohere-transcribe-nano'].includes(m.id))
      .map((m) => ({
        ...m,
        lastVerifiedAt: '2026-12-21T00:00:00Z',
        pricingProvenance: {
          ...m.pricingProvenance,
          verifiedAt: '2026-12-10T02:14:09Z',
        },
      }));
    assert.equal(cohereModels.length, 2);
    const cohereSummary = getFreshnessSummary([], cohereModels, refNow);
    assert.equal(cohereSummary.staleModelCount, 2);
    assert.equal(cohereSummary.staleCount, 2);

    const futureSummary = getFreshnessSummary(plans, models, '2027-01-15T00:00:00Z');
    assert.equal(futureSummary.staleModelCount, models.length);
    assert.equal(futureSummary.stalePlanCount, plans.length);
  });
});

describe('pricing provenance schema & classification', () => {
  it('requires explicit pricingProvenance on every model and enforces tier invariants', () => {
    assert.equal(models.length, 56);
    const counts = summarizePricingProvenance(models);
    assert.equal(counts.total, models.length);
    assert.equal(
      counts['first-party-doc'] + counts['multi-catalog'] + counts['single-catalog'] + counts['static-seed'],
      counts.total
    );
    assert.ok(counts['first-party-doc'] >= 1);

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

describe('total-cost modeling: batch, annual, credit-cap overage, long-context', () => {
  const presets = JSON.parse(
    readFileSync(resolve(process.cwd(), 'data/task-presets.json'), 'utf-8')
  );
  const coding = presets.find((p: { id: string }) => p.id === 'coding')!;
  const summarize = presets.find((p: { id: string }) => p.id === 'summarize')!;
  const chat = presets.find((p: { id: string }) => p.id === 'chat')!;

  it('applies batch discounts for all 29 batch-discounted models and updates openai-gpt-6-astra by $290.00/mo on heavy summarize', () => {
    const batchModels = models.filter(
      (m) => m.officialPricing.batchDiscountPercent !== null && m.officialPricing.batchDiscountPercent > 0
    );
    assert.equal(batchModels.length, 29);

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

    // summarizePlanBreakeven must match breakevenForPlan across all active credit-capped plans
    const creditCappedPlans = plans.filter(
      (p) => p.status === 'active' && p.monthlyCreditAllowanceUsd !== null
    );
    assert.ok(creditCappedPlans.length >= 5);
    const modelMap = new Map(models.map((m) => [m.id, m]));
    for (const monthlyRuns of [3000, 10000]) {
      for (const plan of creditCappedPlans) {
        const input = { preset: coding, monthlyRuns };
        const summary = summarizePlanBreakeven(models, plan, input);
        const includedPriced = summary.includedRows.filter((r) => r.monthlyApiUsd !== null);
        const expectedSub = includedPriced.filter(
          (r) =>
            breakevenForPlan(modelMap.get(r.modelId)!, plan, input, r.costPerTask).costVerdict ===
            'subscription-cheaper'
        ).length;
        const expectedParity = includedPriced.filter(
          (r) =>
            breakevenForPlan(modelMap.get(r.modelId)!, plan, input, r.costPerTask).costVerdict ===
            'cost-parity'
        ).length;
        const expectedCap = includedPriced.filter(
          (r) => breakevenForPlan(modelMap.get(r.modelId)!, plan, input, r.costPerTask).capExhausted
        ).length;
        assert.equal(summary.subCheaperCount, expectedSub, `${plan.id}@${monthlyRuns}`);
        assert.equal(summary.parityCount, expectedParity, `${plan.id}@${monthlyRuns}`);
        assert.equal(
          summary.apiCheaperCount,
          includedPriced.length - expectedSub - expectedParity,
          `${plan.id}@${monthlyRuns}`
        );
        assert.equal(summary.capExhaustedCount, expectedCap, `${plan.id}@${monthlyRuns}`);
      }
    }
  });

  it('switches to long-context rates when disclosed and flags undisclosed surcharges without guessing', () => {
    const grok = models.find((m) => m.id === 'x-ai-grok-4-7')!;
    const task = { inputTokens: 150000, cachedInputTokens: 100000, outputTokens: 2000 };

    // When above-threshold rates are undisclosed (null), flag without guessing
    const withoutTier = JSON.parse(JSON.stringify(grok));
    withoutTier.officialPricing.longContextInputPer1M = null;
    withoutTier.officialPricing.longContextCachedInputPer1M = null;
    withoutTier.officialPricing.longContextOutputPer1M = null;

    const undisclosed = resolveTaskCost(withoutTier, task, { promptContextTokens: 250000 });
    assert.equal(undisclosed.appliedLongContext, false);
    assert.equal(undisclosed.longContextRatesUndisclosed, true);
    assert.equal(undisclosed.costPerTask, costPerTaskUsd(withoutTier, task));

    // When above-threshold rates are published, switch tier above threshold only
    const below = resolveTaskCost(grok, task, { promptContextTokens: 200000 });
    assert.equal(below.appliedLongContext, false);
    assert.equal(below.longContextRatesUndisclosed, false);

    const above = resolveTaskCost(grok, task, { promptContextTokens: 250000 });
    assert.equal(above.appliedLongContext, true);
    assert.equal(above.longContextRatesUndisclosed, false);
    const expectedAbove = (150000 * 4 + 100000 * 1 + 2000 * 12) / 1_000_000;
    assert.ok(Math.abs(above.costPerTask! - expectedAbove) < 1e-12);
  });

  it('reaches break-even for minimax-m4 and mistralai-mistral-large-4 within heavy chat volume (10,000 runs/mo)', () => {
    const plus = {
      ...plans.find((p) => p.id === 'chatgpt-plus')!,
      includedModelIds: ['minimax-m4', 'mistralai-mistral-large-4'],
    };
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
    assert.equal(cmpMinimax.subscriptionCheaper, true);
    // mistralai-mistral-large-4 dropped to $0.50/$1.50 (cached $0.07), pushing breakeven past 10,000 runs/mo
    assert.ok(cmpMistral.breakevenRunsPerMonth! > 10000);
    assert.equal(cmpMistral.subscriptionCheaper, false);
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

describe('off-peak dual pricing schema invariants and #106 model resolutions', () => {
  it('validates offPeakPricing invariants (<= peak, non-empty rates, :free guard)', () => {
    const base = JSON.parse(
      JSON.stringify(models.find((m) => m.id === 'deepseek-deepseek-v4-flash'))
    );
    assert.ok(base);
    assert.equal(ModelSchema.safeParse(base).success, true);

    const higherInput = JSON.parse(JSON.stringify(base));
    higherInput.officialPricing.offPeakPricing.inputPer1M = 0.5;
    assert.equal(ModelSchema.safeParse(higherInput).success, false);

    const higherOutput = JSON.parse(JSON.stringify(base));
    higherOutput.officialPricing.offPeakPricing.outputPer1M = 2.0;
    assert.equal(ModelSchema.safeParse(higherOutput).success, false);

    const allNull = JSON.parse(JSON.stringify(base));
    allNull.officialPricing.offPeakPricing.inputPer1M = null;
    allNull.officialPricing.offPeakPricing.outputPer1M = null;
    assert.equal(ModelSchema.safeParse(allNull).success, false);

    const freeWithPositiveOffPeak = JSON.parse(
      JSON.stringify(models.find((m) => m.id === 'meta-muse-ember-1.1'))
    );
    freeWithPositiveOffPeak.officialPricing.offPeakPricing = {
      inputPer1M: 0.05,
      outputPer1M: 0.1,
      cachedInputPer1M: null,
      windowUtc: 'UTC 10:00–01:00',
      discountPercent: 50,
    };
    assert.equal(ModelSchema.safeParse(freeWithPositiveOffPeak).success, false);
  });

  it('tracks #106 resolved models as first-party-doc with expected peak and off-peak rates', () => {
    const qwen = models.find((m) => m.id === 'qwen3.8-flash')!;
    assert.equal(qwen.pricingProvenance.tier, 'first-party-doc');
    assert.equal(qwen.officialPricing.inputPer1M, 0.15);
    assert.equal(qwen.officialPricing.outputPer1M, 0.47);
    assert.equal(qwen.officialPricing.cachedInputPer1M, 0.016);

    const gemini = models.find((m) => m.id === 'google-gemini-3.8-flash')!;
    assert.equal(gemini.pricingProvenance.tier, 'first-party-doc');
    assert.equal(gemini.officialPricing.inputPer1M, 0.75);
    assert.equal(gemini.officialPricing.outputPer1M, 3.75);
    assert.equal(gemini.officialPricing.cachedInputPer1M, 0.075);

    const dsPro = models.find((m) => m.id === 'deepseek-deepseek-v4-pro')!;
    assert.equal(dsPro.pricingProvenance.tier, 'first-party-doc');
    assert.equal(dsPro.officialPricing.inputPer1M, 1.32);
    assert.equal(dsPro.officialPricing.outputPer1M, 3.96);
    assert.equal(dsPro.officialPricing.offPeakPricing?.inputPer1M, 0.66);
    assert.equal(dsPro.officialPricing.offPeakPricing?.outputPer1M, 1.98);

    const dsFlash = models.find((m) => m.id === 'deepseek-deepseek-v4-flash')!;
    assert.equal(dsFlash.pricingProvenance.tier, 'first-party-doc');
    assert.equal(dsFlash.officialPricing.inputPer1M, 0.3);
    assert.equal(dsFlash.officialPricing.outputPer1M, 1.2);
    assert.equal(dsFlash.officialPricing.offPeakPricing?.inputPer1M, 0.15);
    assert.equal(dsFlash.officialPricing.offPeakPricing?.outputPer1M, 0.6);
    assert.ok(Array.isArray(dsPro.officialPricing.offPeakPricing?.scheduleUtc));
    assert.ok(Array.isArray(dsFlash.officialPricing.offPeakPricing?.scheduleUtc));
  });

  it('rejects contradictory discountPercent (>1%p off) and invalid scheduleUtc bounds', () => {
    const base = JSON.parse(
      JSON.stringify(models.find((m) => m.id === 'deepseek-deepseek-v4-flash'))
    );
    const badDiscount = JSON.parse(JSON.stringify(base));
    badDiscount.officialPricing.offPeakPricing.discountPercent = 99;
    assert.equal(ModelSchema.safeParse(badDiscount).success, false);

    const equalMinutes = JSON.parse(JSON.stringify(base));
    equalMinutes.officialPricing.offPeakPricing.scheduleUtc = [
      { daysOfWeek: [1, 2, 3, 4, 5], startMinuteUtc: 600, endMinuteUtc: 600 },
    ];
    assert.equal(ModelSchema.safeParse(equalMinutes).success, false);

    const emptyDays = JSON.parse(JSON.stringify(base));
    emptyDays.officialPricing.offPeakPricing.scheduleUtc = [
      { daysOfWeek: [], startMinuteUtc: 600, endMinuteUtc: 60 },
    ];
    assert.equal(ModelSchema.safeParse(emptyDays).success, false);
  });

  it('computes exact off-peak costs for DeepSeek V4 models without stacking batch discount or mutating peak-only models', () => {
    const presets = TaskPresetsDatasetSchema.parse(
      JSON.parse(readFileSync(resolve(process.cwd(), 'data/task-presets.json'), 'utf-8'))
    );
    const summarize = presets.find((p) => p.id === 'summarize')!;
    const dsPro = models.find((m) => m.id === 'deepseek-deepseek-v4-pro')!;
    const dsFlash = models.find((m) => m.id === 'deepseek-deepseek-v4-flash')!;
    const peakOnly = models.find((m) => m.id === 'anthropic-claude-sonnet-5-5')!;

    // DeepSeek V4 Pro on heavy summarize (2000 runs): $66.00/mo -> $33.66/mo
    const proPeak = resolveTaskCost(dsPro, summarize, { pricingWindow: 'peak' });
    const proOffPeak = resolveTaskCost(dsPro, summarize, { pricingWindow: 'off-peak' });
    assert.equal(proPeak.appliedOffPeak, false);
    assert.equal(proOffPeak.appliedOffPeak, true);
    assert.equal(proOffPeak.appliedOffPeakDiscountPercent, 50);
    assert.equal(Number((proPeak.costPerTask! * summarize.runsPerMonthHeavy).toFixed(2)), 66.0);
    assert.equal(Number((proOffPeak.costPerTask! * summarize.runsPerMonthHeavy).toFixed(2)), 33.66);
    assert.equal(offPeakCostPerTaskUsd(dsPro, summarize), proOffPeak.costPerTask);

    // DeepSeek V4 Flash on heavy summarize (2000 runs): $15.69/mo -> $7.89/mo (cachedInputPer1M=0.003, off-peak cached un-discounted)
    const flashPeak = resolveTaskCost(dsFlash, summarize, { pricingWindow: 'standard' });
    const flashOffPeak = resolveTaskCost(dsFlash, summarize, { pricingWindow: 'off-peak' });
    assert.equal(Number((flashPeak.costPerTask! * summarize.runsPerMonthHeavy).toFixed(2)), 15.69);
    assert.equal(Number((flashOffPeak.costPerTask! * summarize.runsPerMonthHeavy).toFixed(2)), 7.89);
    for (const presetId of ['coding', 'summarize', 'reasoning', 'chat']) {
      const preset = presets.find((p) => p.id === presetId)!;
      const peakCost = resolveTaskCost(dsFlash, preset, { pricingWindow: 'standard' }).costPerTask!;
      const offPeakCost = resolveTaskCost(dsFlash, preset, { pricingWindow: 'off-peak' }).costPerTask!;
      assert.ok(
        Math.abs(offPeakCost / peakCost - 0.5) < 0.01,
        `expected ~50% off-peak reduction for ${presetId}`
      );
    }

    // Peak-only model unchanged under off-peak pricingWindow and null from offPeakCostPerTaskUsd
    const peakOnlyStd = resolveTaskCost(peakOnly, summarize, { pricingWindow: 'standard' });
    const peakOnlyOff = resolveTaskCost(peakOnly, summarize, { pricingWindow: 'off-peak' });
    assert.equal(peakOnlyOff.costPerTask, peakOnlyStd.costPerTask);
    assert.equal(peakOnlyOff.appliedOffPeak, false);
    assert.equal(offPeakCostPerTaskUsd(peakOnly, summarize), null);

    // Non-stacking: batchDiscountPercent must NEVER stack on top of offPeakPricing
    const dsWithBatch = JSON.parse(JSON.stringify(dsFlash));
    dsWithBatch.officialPricing.batchDiscountPercent = 50;
    const combined = resolveTaskCost(dsWithBatch, summarize, {
      executionMode: 'batch',
      pricingWindow: 'off-peak',
    });
    assert.equal(combined.appliedOffPeak, true);
    assert.equal(combined.appliedBatchDiscountPercent, null);
    assert.equal(combined.costPerTask, flashOffPeak.costPerTask);
  });

  it('evaluates isOffPeakWindowActive across weekday peak, weekday wrap-around off-peak, and weekends', () => {
    const dsPro = models.find((m) => m.id === 'deepseek-deepseek-v4-pro')!;
    const schedule = dsPro.officialPricing.offPeakPricing!.scheduleUtc!;

    // Weekday peak: Wednesday 2026-12-23 at 05:00 UTC (between 01:00 and 10:00)
    assert.equal(isOffPeakWindowActive(schedule, new Date('2026-12-23T05:00:00Z')), false);
    // Weekday boundary start of peak: 01:00 UTC
    assert.equal(isOffPeakWindowActive(schedule, new Date('2026-12-23T01:00:00Z')), false);
    // Weekday off-peak before midnight wrap: 10:00 UTC and 23:30 UTC
    assert.equal(isOffPeakWindowActive(schedule, new Date('2026-12-23T10:00:00Z')), true);
    assert.equal(isOffPeakWindowActive(schedule, new Date('2026-12-23T23:30:00Z')), true);
    // Weekday off-peak after midnight wrap: 00:30 UTC
    assert.equal(isOffPeakWindowActive(schedule, new Date('2026-12-23T00:30:00Z')), true);
    // Weekend all-day off-peak: Saturday 2026-12-26 05:00 UTC & Sunday 2026-12-27 05:00 UTC
    assert.equal(isOffPeakWindowActive(schedule, new Date('2026-12-26T05:00:00Z')), true);
    assert.equal(isOffPeakWindowActive(schedule, new Date('2026-12-27T05:00:00Z')), true);
    // Null/empty schedule always returns false
    assert.equal(isOffPeakWindowActive(null, new Date('2026-12-26T05:00:00Z')), false);
    assert.equal(isOffPeakWindowActive([], new Date('2026-12-26T05:00:00Z')), false);
  });

  it('rejects newlines, control characters, and whitespace in apiModelId while preserving :free IDs', () => {
    const baseModel = JSON.parse(JSON.stringify(models[0]));
    const unsafeIds = [
      'openai/gpt-5\n...\nmarker',
      'openai/gpt-5\r\nfoo',
      'openai/gpt-5\u0085nel',
      'openai/gpt-5\u2028ls',
      'openai/gpt-5\u2029ps',
      'openai/gpt-5\x00null',
      'openai/gpt-5 with space',
    ];

    for (const unsafeId of unsafeIds) {
      const badModel = { ...baseModel, apiModelId: unsafeId };
      assert.equal(
        ModelSchema.safeParse(badModel).success,
        false,
        `ModelSchema must reject unsafe apiModelId: ${JSON.stringify(unsafeId)}`
      );

      const badEndpoint = {
        modelId: 'openai-gpt-5',
        apiModelId: unsafeId,
        modelName: 'GPT-5',
        provider: 'OpenAI',
        trafficRatio: 1,
        costPerTaskUsd: 0.001,
        estimatedMonthlyUsd: 1.5,
        benchmarkScore: 80,
        benchmarkMetric: 'coding',
        usedGeneralFallback: false,
      };
      assert.equal(
        RoutingPolicyEndpointSchema.safeParse(badEndpoint).success,
        false,
        `RoutingPolicyEndpointSchema must reject unsafe apiModelId: ${JSON.stringify(unsafeId)}`
      );
    }

    const freeModel = models.find((m) => /:free$/i.test(m.apiModelId));
    assert.ok(freeModel, 'Expected a :free model in data/models.json');
    assert.equal(ModelSchema.safeParse(freeModel).success, true);
  });
});

describe('currency syntax validation & repaired production prose', () => {
  it('verifies production datasets contain zero orphaned leading-decimal fragments and complete repaired amounts', () => {
    const dataDir = resolve(process.cwd(), 'data');
    const jsonFiles = readdirSync(dataDir).filter((f) => f.endsWith('.json'));
    for (const file of jsonFiles) {
      const content = readFileSync(join(dataDir, file), 'utf-8');
      const tokens = findMalformedCurrencyTokens(content);
      assert.deepEqual(tokens, [], `Expected zero malformed currency tokens in data/${file}`);
    }

    const briefings = BriefingsDatasetSchema.parse(
      JSON.parse(readFileSync(join(dataDir, 'briefings.json'), 'utf-8'))
    );
    const geminiBrief = briefings.find(
      (b) => b.id === 'brief-2026-12-23-gemini-3-8-flash-price-increase-notice'
    )!;
    assert.ok(geminiBrief.summary.includes('$0.75/$3.75'));
    assert.ok(geminiBrief.summary.includes('$0.075'));
    assert.ok(geminiBrief.summary.includes('$1.50/$7.50'));
    assert.ok(geminiBrief.summary.includes('$0.15'));
    assert.equal(geminiBrief.metricsDelta?.before, '$0.75 / $3.75 per 1M');
    assert.equal(geminiBrief.metricsDelta?.after, '$1.50 / $7.50 per 1M');

    const dsPro = models.find((m) => m.id === 'deepseek-deepseek-v4-pro')!;
    assert.ok(dsPro.officialPricing.unitNote?.includes('$0.66/$1.98'));

    const gemini = models.find((m) => m.id === 'google-gemini-3.8-flash')!;
    assert.ok(gemini.officialPricing.unitNote?.includes('$0.75/$3.75'));
    assert.ok(gemini.officialPricing.unitNote?.includes('$1.50/$7.50'));
    assert.ok(gemini.officialPricing.unitNote?.includes('$0.15'));

    const dsFlash = models.find((m) => m.id === 'deepseek-deepseek-v4-flash')!;
    assert.ok(dsFlash.officialPricing.unitNote?.includes('$0.15/$0.60'));

    const referenceNowMs = Math.max(
      ...models.map((m) => Date.parse(m.lastVerifiedAt)),
      ...plans.map((p) => Date.parse(p.lastVerifiedAt))
    );
    // Full production dataset validation passes deterministically at referenceNowMs (enforceFreshness: false skips stale static-seed caution records)
    assert.doesNotThrow(() =>
      loadAndValidateDatasets(process.cwd(), referenceNowMs, { enforceFreshness: false })
    );
  });

  it('rejects orphaned leading-decimal fragments in ModelSchema and BriefingSchema while allowing valid non-currency tokens', () => {
    const baseModel = JSON.parse(
      JSON.stringify(models.find((m) => m.id === 'deepseek-deepseek-v4-pro'))
    );
    const briefingsRaw = JSON.parse(
      readFileSync(resolve(process.cwd(), 'data/briefings.json'), 'utf-8')
    );
    const baseBriefing = JSON.parse(JSON.stringify(briefingsRaw[0]));

    for (const badText of ['.75 / .75 per 1M', '.50 / .50 per 1M', '할인 .66/.98', '할인 .15/.60', '캐시 .075']) {
      const badModel = JSON.parse(JSON.stringify(baseModel));
      badModel.officialPricing.unitNote = badText;
      assert.equal(
        ModelSchema.safeParse(badModel).success,
        false,
        `Expected ModelSchema to reject unitNote="${badText}"`
      );

      const badSummaryBrief = JSON.parse(JSON.stringify(baseBriefing));
      badSummaryBrief.summary = `단가 변경: ${badText}`;
      assert.equal(
        BriefingSchema.safeParse(badSummaryBrief).success,
        false,
        `Expected BriefingSchema to reject summary containing "${badText}"`
      );

      const badBeforeBrief = JSON.parse(JSON.stringify(baseBriefing));
      badBeforeBrief.metricsDelta.before = badText;
      assert.equal(
        BriefingSchema.safeParse(badBeforeBrief).success,
        false,
        `Expected BriefingSchema to reject metricsDelta.before="${badText}"`
      );

      const badAfterBrief = JSON.parse(JSON.stringify(baseBriefing));
      badAfterBrief.metricsDelta.after = badText;
      assert.equal(
        BriefingSchema.safeParse(badAfterBrief).success,
        false,
        `Expected BriefingSchema to reject metricsDelta.after="${badText}"`
      );
    }

    for (const validText of [
      '$0.75 / $3.75 per 1M',
      'Gemini 3.8 Flash 공식 문서 (ai.google.dev)',
      'data/models.json 기준 업데이트...',
      'Off-Peak 50% 할인 $0.66/$1.98 별도 제공',
    ]) {
      const goodModel = JSON.parse(JSON.stringify(baseModel));
      goodModel.officialPricing.unitNote = validText;
      assert.equal(
        ModelSchema.safeParse(goodModel).success,
        true,
        `Expected ModelSchema to accept unitNote="${validText}"`
      );

      const goodBrief = JSON.parse(JSON.stringify(baseBriefing));
      goodBrief.summary = validText;
      goodBrief.metricsDelta.before = validText;
      goodBrief.metricsDelta.after = validText;
      assert.equal(
        BriefingSchema.safeParse(goodBrief).success,
        true,
        `Expected BriefingSchema to accept valid text="${validText}"`
      );
    }
  });

  it('loadAndValidateDatasets throws a descriptive error with record ID, field, and token on malformed currency fixtures', () => {
    const briefingsRaw = JSON.parse(
      readFileSync(resolve(process.cwd(), 'data/briefings.json'), 'utf-8')
    );
    const presetsRaw = JSON.parse(
      readFileSync(resolve(process.cwd(), 'data/task-presets.json'), 'utf-8')
    );
    const referenceNowMs = Math.max(
      ...models.map((m) => Date.parse(m.lastVerifiedAt)),
      ...plans.map((p) => Date.parse(p.lastVerifiedAt))
    );

    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-currency-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify(plans, null, 2));
      writeFileSync(join(tempDir, 'data/task-presets.json'), JSON.stringify(presetsRaw, null, 2));

      // 1. Malformed unitNote in data/models.json
      const badModels = JSON.parse(JSON.stringify(models));
      const dsPro = badModels.find((m: { id: string }) => m.id === 'deepseek-deepseek-v4-pro');
      dsPro.officialPricing.unitNote = 'Off-Peak 50% 할인 .66/.98 별도 제공';
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(badModels, null, 2));
      writeFileSync(join(tempDir, 'data/briefings.json'), JSON.stringify(briefingsRaw, null, 2));
      assert.throws(
        () => loadAndValidateDatasets(tempDir, referenceNowMs),
        /deepseek-deepseek-v4-pro.*officialPricing\.unitNote.*\.66, \.98/
      );

      // Restore valid models.json for briefing fixture checks
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(models, null, 2));

      // 2. Malformed summary in data/briefings.json
      const geminiId = 'brief-2026-12-23-gemini-3-8-flash-price-increase-notice';
      const badSummaryBriefings = JSON.parse(JSON.stringify(briefingsRaw));
      badSummaryBriefings.find((b: { id: string }) => b.id === geminiId).summary =
        '현행 단가(.75/.75, 캐시 .075)';
      writeFileSync(
        join(tempDir, 'data/briefings.json'),
        JSON.stringify(badSummaryBriefings, null, 2)
      );
      assert.throws(
        () => loadAndValidateDatasets(tempDir, referenceNowMs, { enforceFreshness: false }),
        /brief-2026-12-23-gemini-3-8-flash-price-increase-notice.*summary.*\.75/
      );

      // 3. Malformed metricsDelta.before in data/briefings.json
      const badBeforeBriefings = JSON.parse(JSON.stringify(briefingsRaw));
      badBeforeBriefings.find((b: { id: string }) => b.id === geminiId).metricsDelta.before =
        '.75 / .75 per 1M';
      writeFileSync(
        join(tempDir, 'data/briefings.json'),
        JSON.stringify(badBeforeBriefings, null, 2)
      );
      assert.throws(
        () => loadAndValidateDatasets(tempDir, referenceNowMs, { enforceFreshness: false }),
        /brief-2026-12-23-gemini-3-8-flash-price-increase-notice.*metricsDelta\.before.*\.75/
      );

      // 4. Malformed metricsDelta.after in data/briefings.json
      const badAfterBriefings = JSON.parse(JSON.stringify(briefingsRaw));
      badAfterBriefings.find((b: { id: string }) => b.id === geminiId).metricsDelta.after =
        '.50 / .50 per 1M';
      writeFileSync(
        join(tempDir, 'data/briefings.json'),
        JSON.stringify(badAfterBriefings, null, 2)
      );
      assert.throws(
        () => loadAndValidateDatasets(tempDir, referenceNowMs, { enforceFreshness: false }),
        /brief-2026-12-23-gemini-3-8-flash-price-increase-notice.*metricsDelta\.after.*\.50/
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('free-plan annualMonthlyPriceUsd schema guard', () => {
  it('rejects positive annualMonthlyPriceUsd on free plans and allows null or 0', () => {
    const baseFree = JSON.parse(
      JSON.stringify(plans.find((p) => p.priceTier === 'free'))
    );
    assert.ok(baseFree, 'expected at least one free plan fixture');

    const withNull = { ...baseFree, annualMonthlyPriceUsd: null };
    assert.equal(PlanSchema.safeParse(withNull).success, true);

    const withZero = { ...baseFree, annualMonthlyPriceUsd: 0 };
    assert.equal(PlanSchema.safeParse(withZero).success, true);

    const withPositive = { ...baseFree, annualMonthlyPriceUsd: 17 };
    const failed = PlanSchema.safeParse(withPositive);
    assert.equal(failed.success, false);
    assert.ok(
      failed.error.issues.some((i) => i.path.includes('annualMonthlyPriceUsd')),
      'expected validation issue on annualMonthlyPriceUsd'
    );

    const basePaid = JSON.parse(
      JSON.stringify(plans.find((p) => p.priceTier !== 'free'))
    );
    assert.ok(basePaid, 'expected at least one paid plan fixture');
    assert.equal(
      PlanSchema.safeParse({ ...basePaid, annualMonthlyPriceUsd: 17 }).success,
      true
    );
  });

  it('loadAndValidateDatasets rejects corrupted free-plan annualMonthlyPriceUsd via PlansDatasetSchema', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-free-annual-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const corruptedPlans = JSON.parse(
        readFileSync(resolve(process.cwd(), 'data/plans.json'), 'utf-8')
      );
      const freePlan = corruptedPlans.find(
        (p: { priceTier: string }) => p.priceTier === 'free'
      );
      assert.ok(freePlan);
      freePlan.annualMonthlyPriceUsd = 19.99;

      writeFileSync(
        join(tempDir, 'data/plans.json'),
        JSON.stringify(corruptedPlans, null, 2)
      );
      for (const file of ['models.json', 'briefings.json', 'task-presets.json']) {
        writeFileSync(
          join(tempDir, 'data', file),
          readFileSync(resolve(process.cwd(), 'data', file), 'utf-8')
        );
      }

      assert.throws(
        () => loadAndValidateDatasets(tempDir, new Date(freePlan.lastVerifiedAt).getTime()),
        /annualMonthlyPriceUsd/
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('cache-write pricing & multi-turn agentic cost model', () => {
  it('defaults cacheWriteInputPer1M and longContextCacheWriteInputPer1M to null and enforces :free and longContext guards', () => {
    const baseModel = JSON.parse(
      JSON.stringify(models.find((m) => m.id === 'anthropic-claude-sonnet-5-5')!)
    );
    delete baseModel.officialPricing.cacheWriteInputPer1M;
    delete baseModel.officialPricing.longContextCacheWriteInputPer1M;
    const parsed = ModelSchema.parse(baseModel);
    assert.equal(parsed.officialPricing.cacheWriteInputPer1M, null);
    assert.equal(parsed.officialPricing.longContextCacheWriteInputPer1M, null);

    // :free models reject positive cacheWriteInputPer1M
    const freeModel = JSON.parse(
      JSON.stringify(models.find((m) => m.id === 'meta-muse-ember-1.1')!)
    );
    freeModel.officialPricing.cacheWriteInputPer1M = 0.25;
    assert.equal(ModelSchema.safeParse(freeModel).success, false);

    // longContextCacheWriteInputPer1M requires longContextThreshold
    const noThreshold = JSON.parse(JSON.stringify(baseModel));
    noThreshold.officialPricing.longContextThreshold = null;
    noThreshold.officialPricing.longContextCacheWriteInputPer1M = 3.75;
    assert.equal(ModelSchema.safeParse(noThreshold).success, false);
  });

  it('prices Anthropic cache-write surcharges when disclosed and flags cacheWriteRatesUndisclosed when null without fabricating surcharges', () => {
    const sonnetBase = JSON.parse(
      JSON.stringify(models.find((m) => m.id === 'anthropic-claude-sonnet-5-5')!)
    );
    // Suppose Anthropic 1.25x cache-write rate: inputPer1M = 2.0, cacheWriteInputPer1M = 2.5
    const sonnetWithCw = JSON.parse(JSON.stringify(sonnetBase));
    sonnetWithCw.officialPricing.cacheWriteInputPer1M = 2.5;

    const task = {
      inputTokens: 2000,
      cachedInputTokens: 6000,
      cacheWriteTokens: 6000,
      outputTokens: 1200,
    };

    const withRate = resolveTaskCost(sonnetWithCw, task);
    const expectedWithRate =
      (2000 * 2 + 6000 * 0.1 + 6000 * 2.5 + 1200 * 10) / 1_000_000;
    assert.ok(withRate.costPerTask !== null);
    assert.ok(Math.abs(withRate.costPerTask - expectedWithRate) < 1e-12);
    assert.equal(withRate.cacheWriteRatesUndisclosed, false);

    // Undisclosed cacheWriteInputPer1M falls back to inputPer1M (never fabricates surcharge) and sets disclosure flag
    const sonnetUndisclosed = JSON.parse(JSON.stringify(sonnetBase));
    sonnetUndisclosed.officialPricing.cacheWriteInputPer1M = null;
    const fallback = resolveTaskCost(sonnetUndisclosed, task);
    const expectedFallback =
      (2000 * 2 + 6000 * 0.1 + 6000 * 2 + 1200 * 10) / 1_000_000;
    assert.ok(fallback.costPerTask !== null);
    assert.ok(Math.abs(fallback.costPerTask - expectedFallback) < 1e-12);
    assert.equal(fallback.cacheWriteRatesUndisclosed, true);

    // Zero cacheWriteTokens never triggers cacheWriteRatesUndisclosed
    const zeroCw = resolveTaskCost(sonnetUndisclosed, {
      inputTokens: 8000,
      cachedInputTokens: 6000,
      cacheWriteTokens: 0,
      outputTokens: 1200,
    });
    assert.equal(zeroCw.cacheWriteRatesUndisclosed, false);
  });

  it('applies 3x reasoningTokenMultiplier strictly to isReasoning: true models and ignores it on non-reasoning models', () => {
    const reasoningModel = models.find((m) => m.id === 'anthropic-claude-sonnet-5-5')!;
    const nonReasoningModel = models.find((m) => m.id === 'anthropic-claude-haiku-5-5')!;
    assert.equal(reasoningModel.isReasoning, true);
    assert.equal(nonReasoningModel.isReasoning, false);

    const baseTask = { inputTokens: 5000, cachedInputTokens: 2000, outputTokens: 3000 };
    const reasoningTask = { ...baseTask, reasoningTokenMultiplier: 3 };

    const rBase = resolveTaskCost(reasoningModel, baseTask).costPerTask!;
    const r3x = resolveTaskCost(reasoningModel, reasoningTask).costPerTask!;
    const expectedDelta = (3000 * 2 * reasoningModel.officialPricing.outputPer1M!) / 1_000_000;
    assert.ok(Math.abs(r3x - rBase - expectedDelta) < 1e-12);

    const nrBase = resolveTaskCost(nonReasoningModel, baseTask).costPerTask!;
    const nr3x = resolveTaskCost(nonReasoningModel, reasoningTask).costPerTask!;
    assert.equal(nr3x, nrBase);
  });

  it('checks longContextThreshold per turn for openai-gpt-5-6-sol, x-ai-grok-4-7, and meta-muse-ember-1.0', () => {
    const targets = [
      { id: 'openai-gpt-5-6-sol', threshold: 272_000, startIn: 250_000, growth: 15_000, turns: 4 },
      { id: 'x-ai-grok-4-7', threshold: 200_000, startIn: 180_000, growth: 15_000, turns: 4 },
      { id: 'meta-muse-ember-1.0', threshold: 200_000, startIn: 180_000, growth: 15_000, turns: 4 },
    ];

    for (const t of targets) {
      const model = models.find((m) => m.id === t.id)!;
      assert.equal(model.officialPricing.longContextThreshold, t.threshold);

      const resolved = resolveTaskCost(model, {
        inputTokens: t.startIn,
        cachedInputTokens: 0,
        outputTokens: 1000,
        turnsPerRun: t.turns,
        contextGrowthPerTurn: t.growth,
      });

      // Manually compute per-turn cost checking threshold on each turn
      let manual = 0;
      const p = model.officialPricing;
      for (let turn = 0; turn < t.turns; turn++) {
        const turnIn = t.startIn + turn * t.growth;
        const isLong = turnIn > t.threshold;
        const inRate = isLong ? p.longContextInputPer1M! : p.inputPer1M!;
        const outRate = isLong ? p.longContextOutputPer1M! : p.outputPer1M!;
        manual += (turnIn * inRate + 1000 * outRate) / 1_000_000;
      }

      assert.equal(resolved.appliedLongContext, true, `${t.id} should cross threshold on later turns`);
      assert.ok(
        resolved.costPerTask !== null && Math.abs(resolved.costPerTask - manual) < 1e-12,
        `${t.id} multi-turn cost mismatch: got ${resolved.costPerTask}, expected ${manual}`
      );
    }
  });

  it('keeps non-text modalities on native unit pricing regardless of text agentic fields', () => {
    const audioModel = models.find((m) => m.id === 'cohere-transcribe-2.0')!;
    const baseAudio = costPerTaskFromPreset(audioModel, {
      modality: 'audio',
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      audioMinutes: 10,
    });
    const agenticAudio = costPerTaskFromPreset(audioModel, {
      modality: 'audio',
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      turnsPerRun: 5,
      contextGrowthPerTurn: 10_000,
      cacheWriteTokens: 5_000,
      reasoningTokenMultiplier: 3,
      audioMinutes: 10,
    });
    assert.equal(agenticAudio, baseAudio);
  });
});

