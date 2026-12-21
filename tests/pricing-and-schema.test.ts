import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import {
  PlanSchema,
  PlansDatasetSchema,
  ModelSchema,
  ModelProviderSchema,
  ModelsDatasetSchema,
  PricingProvenanceSchema,
  TaskPresetSchema,
  TaskPresetsDatasetSchema,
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
  formatUtcDate,
  isRecordStale,
  splitInlineCode,
} from '../src/lib/format.ts';
import { getFreshnessSummary } from '../src/lib/data.ts';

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
      muse.apiModelId = 'meta/muse-ember-1.1';
      muse.officialPricing.inputPer1M = 0.07;
      muse.officialPricing.outputPer1M = 0.35;

      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify(plans, null, 2));
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(paidModels, null, 2));
      writeFileSync(join(tempDir, 'data/briefings.json'), JSON.stringify(briefingsRaw, null, 2));
      writeFileSync(join(tempDir, 'data/task-presets.json'), JSON.stringify(presetsRaw, null, 2));

      assert.throws(
        () => loadAndValidateDatasets(tempDir),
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
      assert.doesNotThrow(() => loadAndValidateDatasets(tempDir));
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

  it('computes a unified freshness summary across plans and models', () => {
    const summary = getFreshnessSummary(plans, models, '2026-12-20T12:00:00Z');
    const maxTimestamp = [...plans, ...models].map((r) => r.lastVerifiedAt).sort().at(-1);
    assert.equal(summary.latestVerifiedAt, maxTimestamp);
    assert.equal(summary.cautionModelCount, models.filter((m) => m.status === 'caution').length);
    assert.equal(summary.cautionPlanCount, plans.filter((p) => p.status === 'caution').length);
    assert.equal(summary.cautionCount, summary.cautionModelCount + summary.cautionPlanCount);
    assert.equal(summary.staleCount, summary.staleModelCount + summary.stalePlanCount);
    assert.ok(summary.staleModelCount >= 5);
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
