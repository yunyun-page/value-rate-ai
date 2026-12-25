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
  isNativeRateEqual,
  resolveFieldAcrossUrls,
  resolveUpdatedUnitNote,
  verifyExtractedQuote,
} from '../shared/doc-extraction';
import { createEvidenceQuoteVerifier } from '../shared/evidence';
import { type Model, type Plan } from '../shared/schema';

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

  it('isNativeRateEqual and isNativePricingEqual catch sub-cent rate changes while tolerating 0.1% noise', () => {
    // Sub-cent rate shifts previously masked by fixed $0.001 tolerance must be rejected
    assert.equal(isNativeRateEqual(0.002, 0.003), false);
    assert.equal(isNativeRateEqual(0.002, 0.001), false);
    assert.equal(isNativeRateEqual(0.006, 0.007), false);
    assert.equal(isNativeRateEqual(0.006, 0.005), false);
    assert.equal(
      isNativePricingEqual(
        { unit: 'per_audio_minute', rateUsd: 0.002, tierQualifier: null },
        { unit: 'per_audio_minute', rateUsd: 0.003, tierQualifier: null }
      ),
      false
    );
    assert.equal(
      isNativePricingEqual(
        { unit: 'per_audio_minute', rateUsd: 0.006, tierQualifier: null },
        { unit: 'per_audio_minute', rateUsd: 0.007, tierQualifier: null }
      ),
      false
    );

    const subCentConflict = resolveFieldAcrossUrls(
      [
        {
          url: 'https://cohere.com/pricing',
          value: { unit: 'per_audio_minute', rateUsd: 0.002, tierQualifier: null },
        },
        {
          url: 'https://docs.cohere.com',
          value: { unit: 'per_audio_minute', rateUsd: 0.003, tierQualifier: null },
        },
      ],
      isNativePricingEqual
    );
    assert.equal(subCentConflict.status, 'conflict');

    // Floating-point noise within 0.1% relative tolerance and zero epsilon 1e-9 are accepted
    assert.equal(isNativeRateEqual(0.006, 0.006 + 1e-12), true);
    assert.equal(isNativeRateEqual(0.006, 0.006005), true);
    assert.equal(isNativeRateEqual(0.006, 0.00601), false);
    assert.equal(isNativeRateEqual(0, 0), true);
    assert.equal(isNativeRateEqual(0, 5e-10), true);
    assert.equal(isNativeRateEqual(0, 1e-6), false);
    assert.equal(
      isNativePricingEqual(
        { unit: 'per_audio_minute', rateUsd: 0.002, tierQualifier: null },
        { unit: 'per_audio_minute', rateUsd: 0.002001, tierQualifier: null }
      ),
      true
    );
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
});
