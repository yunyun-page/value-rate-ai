import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  buildModelExtractionPrompt,
  buildPlanExtractionPrompt,
  collectModelExpectedValues,
  collectPlanExpectedValues,
  isNativePricingEqual,
  reconcileOffPeakPricing,
  resolveFieldAcrossUrls,
  resolveUpdatedUnitNote,
  verifyExtractedQuote,
} from '../shared/doc-extraction';
import { createEvidenceQuoteVerifier } from '../shared/evidence';
import { ModelSchema, type Model, type Plan } from '../shared/schema';

const rootDir = process.cwd();
const models: Model[] = JSON.parse(readFileSync(resolve(rootDir, 'data/models.json'), 'utf-8'));
const plans: Plan[] = JSON.parse(readFileSync(resolve(rootDir, 'data/plans.json'), 'utf-8'));

describe('shared/doc-extraction', () => {
  it('buildModelExtractionPrompt includes native pricing fields for both audit and sync modes', () => {
    const sampleModels = [
      models.find((m) => m.modality === 'text')!,
      models.find((m) => m.modality === 'audio')!,
    ];
    for (const includeCurrentValues of [false, true]) {
      const prompt = buildModelExtractionPrompt({
        url: 'https://cohere.com/pricing',
        models: sampleModels,
        documentText: 'Sample pricing page text',
        includeCurrentValues,
      });
      assert.ok(prompt.includes('per-1M-token USD pricing facts'));
      assert.ok(prompt.includes('nativePricingUnit'));
      assert.ok(prompt.includes('nativePricingRateUsd'));
      assert.ok(prompt.includes('nativePricingTierQualifier'));
      assert.ok(prompt.includes('Document URL: https://cohere.com/pricing'));
    }
  });

  it('buildPlanExtractionPrompt includes credit allowance and overage multiplier fields', () => {
    const samplePlan = plans[0];
    const prompt = buildPlanExtractionPrompt({
      url: 'https://www.anthropic.com/pricing',
      plans: [samplePlan],
      documentText: 'Sample plan pricing text',
      vendor: 'anthropic',
      includeUrlField: false,
    });
    assert.ok(prompt.includes('per-plan subscription pricing facts'));
    assert.ok(prompt.includes('monthlyCreditAllowanceUsd'));
    assert.ok(prompt.includes('overageCreditMultiplier'));
    assert.ok(prompt.includes('Document URL: https://www.anthropic.com/pricing'));
  });

  it('collectModelExpectedValues includes all non-null prices even when unchanged', () => {
    const textModel = models.find(
      (m) =>
        m.modality === 'text' &&
        m.officialPricing.inputPer1M !== null &&
        m.officialPricing.outputPer1M !== null
    )!;
    const textValues = collectModelExpectedValues(
      {
        inputPer1M: textModel.officialPricing.inputPer1M,
        cachedInputPer1M: 0.25,
        outputPer1M: textModel.officialPricing.outputPer1M,
        nativePricingRateUsd: null,
        contextWindow: textModel.contextWindow,
        maxOutputTokens: textModel.maxOutputTokens,
      },
      textModel,
      { includeChangedSpecs: true }
    );
    assert.ok(textValues.includes(textModel.officialPricing.inputPer1M!));
    assert.ok(textValues.includes(0.25));
    assert.ok(textValues.includes(textModel.officialPricing.outputPer1M!));

    const audioModel = models.find((m) => m.modality === 'audio')!;
    const nativeValues = collectModelExpectedValues(
      {
        inputPer1M: null,
        cachedInputPer1M: null,
        outputPer1M: null,
        nativePricingRateUsd: audioModel.officialPricing.nativePricing!.rateUsd,
        contextWindow: null,
        maxOutputTokens: null,
      },
      audioModel
    );
    assert.deepEqual(nativeValues, [audioModel.officialPricing.nativePricing!.rateUsd]);
  });

  it('collectPlanExpectedValues and verifyExtractedQuote reject numberless quotes', () => {
    const verifier = createEvidenceQuoteVerifier(
      'Claude Pro costs $20 per month or $17 billed annually. Terms of Service footer.'
    );
    const expected = collectPlanExpectedValues({
      monthlyPriceUsd: 20,
      annualMonthlyPriceUsd: 17,
      monthlyCreditAllowanceUsd: null,
      overageCreditMultiplier: null,
    });
    assert.deepEqual(expected, [20, 17]);
    assert.equal(verifyExtractedQuote(verifier, 'Terms of Service footer.', expected), false);
    assert.equal(
      verifyExtractedQuote(verifier, 'Claude Pro costs $20 per month or $17 billed annually', expected),
      true
    );
  });

  it('resolveFieldAcrossUrls detects nativePricing rate and unit conflicts', () => {
    const rateConflict = resolveFieldAcrossUrls(
      [
        {
          url: 'https://cohere.com/pricing',
          value: { unit: 'per_audio_minute', rateUsd: 0.006, tierQualifier: null },
        },
        {
          url: 'https://docs.cohere.com',
          value: { unit: 'per_audio_minute', rateUsd: 0.012, tierQualifier: null },
        },
      ],
      isNativePricingEqual
    );
    assert.equal(rateConflict.status, 'conflict');

    const unitConflict = resolveFieldAcrossUrls(
      [
        {
          url: 'https://cohere.com/pricing',
          value: { unit: 'per_audio_minute', rateUsd: 0.006, tierQualifier: null },
        },
        {
          url: 'https://docs.cohere.com',
          value: { unit: 'per_image', rateUsd: 0.006, tierQualifier: null },
        },
      ],
      isNativePricingEqual
    );
    assert.equal(unitConflict.status, 'conflict');

    const agreed = resolveFieldAcrossUrls(
      [
        {
          url: 'https://cohere.com/pricing',
          value: { unit: 'per_audio_minute', rateUsd: 0.006, tierQualifier: 'A' },
        },
        {
          url: 'https://docs.cohere.com',
          value: { unit: 'per_audio_minute', rateUsd: 0.006, tierQualifier: 'B' },
        },
      ],
      isNativePricingEqual
    );
    assert.equal(agreed.status, 'agreed');
  });

  it('resolveUpdatedUnitNote preserves descriptive non-text notes and falls back only when absent', () => {
    assert.equal(
      resolveUpdatedUnitNote('audio', '표준 STT 전사 분당 공식 단가', 'fallback'),
      '표준 STT 전사 분당 공식 단가'
    );
    assert.equal(resolveUpdatedUnitNote('audio', null, 'fallback'), 'fallback');
    assert.equal(resolveUpdatedUnitNote('image', '   ', 'fallback'), 'fallback');
    assert.equal(resolveUpdatedUnitNote('text', 'old text note', 'fallback'), 'fallback');
  });

  it('prompts for Peak vs Off-Peak rates, collects offPeak expected values, and reconciles stale offPeakPricing', () => {
    const dsFlash = JSON.parse(
      JSON.stringify(models.find((m) => m.id === 'deepseek-deepseek-v4-flash')!)
    ) as Model;
    const prompt = buildModelExtractionPrompt({
      url: 'https://api-docs.deepseek.com/quick_start/pricing',
      models: [dsFlash],
      documentText: 'Standard $0.30 / $1.20; Off-Peak $0.15 / $0.60 UTC 10:00-01:00',
      includeCurrentValues: true,
    });
    assert.ok(prompt.includes('offPeakInputPer1M'));
    assert.ok(prompt.includes('offPeakOutputPer1M'));
    assert.ok(prompt.includes('offPeakWindowUtc'));
    assert.ok(prompt.includes('offPeakDiscountPercent'));

    const expected = collectModelExpectedValues(
      {
        inputPer1M: 0.3,
        cachedInputPer1M: null,
        outputPer1M: 1.2,
        offPeakInputPer1M: 0.15,
        offPeakCachedInputPer1M: null,
        offPeakOutputPer1M: 0.6,
        nativePricingRateUsd: null,
        contextWindow: null,
        maxOutputTokens: null,
      },
      dsFlash
    );
    assert.ok(expected.includes(0.15));
    assert.ok(expected.includes(0.6));

    // When peak drops below stale offPeak output ($1.20 -> $0.42 while stale offPeak is $0.60),
    // reconcileOffPeakPricing clears stale offPeakPricing so ModelSchema validation passes.
    dsFlash.officialPricing.inputPer1M = 0.28;
    dsFlash.officialPricing.outputPer1M = 0.42;
    const res = reconcileOffPeakPricing(dsFlash);
    assert.equal(res.action, 'cleared');
    assert.equal(dsFlash.officialPricing.offPeakPricing, null);
    assert.equal(ModelSchema.safeParse(dsFlash).success, true);

    // When verified off-peak rates are extracted alongside new peak rates, reconcileOffPeakPricing updates cleanly.
    const updated = reconcileOffPeakPricing(dsFlash, {
      inputPer1M: 0.14,
      outputPer1M: 0.21,
      cachedInputPer1M: null,
      windowUtc: 'UTC 10:00–01:00',
      discountPercent: 50,
    });
    assert.equal(updated.action, 'updated');
    const reconciled = dsFlash.officialPricing.offPeakPricing as unknown as NonNullable<Model['officialPricing']['offPeakPricing']>;
    assert.equal(reconciled.inputPer1M, 0.14);
    assert.equal(reconciled.outputPer1M, 0.21);
    assert.equal(reconciled.discountPercent, 50);
    assert.equal(ModelSchema.safeParse(dsFlash).success, true);
  });
});
