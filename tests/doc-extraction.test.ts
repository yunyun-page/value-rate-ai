import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  buildModelExtractionPrompt,
  buildPlanExtractionPrompt,
  collectModelEvidenceRequirements,
  collectModelExpectedValues,
  collectPlanEvidenceRequirements,
  collectPlanExpectedValues,
  isNativePricingEqual,
  isNativeRateEqual,
  MAX_QUOTA_SUMMARY_LENGTH,
  MAX_TIER_QUALIFIER_LENGTH,
  reconcileOffPeakPricing,
  resolveFieldAcrossUrls,
  resolveUpdatedUnitNote,
  verifyDeprecationQuote,
  verifyExtractedQuote,
  verifyOveragePolicyQuote,
  verifyQuotaSummaryQuote,
  verifyTierQualifierQuote,
} from '../shared/doc-extraction';
import {
  createDetailedEvidenceQuoteVerifier,
  createEvidenceQuoteVerifier,
  formatEvidenceQuoteFailure,
  summarizeEvidenceSource,
  verifyEvidenceQuote,
} from '../shared/evidence';
import { offPeakMislabelFactor } from '../scripts/sync/tier1';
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

  it('rejects empty expectedValues arrays and empty EvidenceRequirements objects', () => {
    const page = 'Official pricing page overview for standard plans. Standard rate is $0.006 per unit.';
    const verifier = createEvidenceQuoteVerifier(page);
    const activeTextModel = models.find((m) => m.modality === 'text' && m.status === 'active')!;
    const depExpected = collectModelExpectedValues(
      {
        inputPer1M: null,
        cachedInputPer1M: null,
        outputPer1M: null,
        nativePricingRateUsd: null,
        contextWindow: null,
        maxOutputTokens: null,
      },
      activeTextModel
    );
    assert.deepEqual(depExpected, []);
    assert.equal(
      verifyExtractedQuote(verifier, 'Official pricing page overview for standard plans.', depExpected),
      false
    );
    assert.equal(
      verifyExtractedQuote(verifier, 'Official pricing page overview for standard plans.', {}),
      false
    );
    assert.equal(
      verifyEvidenceQuote(page, 'Official pricing page overview for standard plans.', []),
      false
    );
    // Backward compatibility: omitting expected still verifies verbatim presence
    assert.equal(
      verifyEvidenceQuote(page, 'Official pricing page overview for standard plans.'),
      true
    );
  });

  it('verifies isDeprecatedOrRetired quotes in English and Korean and blocks unrelated or shingle-appended quotes', () => {
    const benignPage = 'Official pricing page overview for standard plans. Standard rate is $0.006 per unit.';
    const benignVerifier = createEvidenceQuoteVerifier(benignPage);
    assert.equal(
      verifyDeprecationQuote(benignVerifier, 'Official pricing page overview for standard plans.'),
      false
    );
    // Shingle-append attack: verbatim 5-word prefix + fabricated deprecation claim
    assert.equal(
      verifyDeprecationQuote(
        benignVerifier,
        'Official pricing page overview for standard plans. This model is deprecated and retired.'
      ),
      false
    );
    // Substring boundary check: "creole" must not satisfy "eol"
    const creolePage = 'Supports French and Creole language translation models at standard rates.';
    assert.equal(
      verifyDeprecationQuote(
        createEvidenceQuoteVerifier(creolePage),
        'Supports French and Creole language translation models'
      ),
      false
    );

    const enPage = 'Legacy Model X has been deprecated and will be retired on December 31.';
    assert.equal(
      verifyDeprecationQuote(
        createEvidenceQuoteVerifier(enPage),
        'Legacy Model X has been deprecated and will be retired'
      ),
      true
    );

    const koPage = '구버전 요금제는 공식 단종되었으며 2026년 말 지원 종료 예정입니다.';
    assert.equal(
      verifyDeprecationQuote(
        createEvidenceQuoteVerifier(koPage),
        '구버전 요금제는 공식 단종되었으며 2026년 말 지원 종료 예정입니다.'
      ),
      true
    );
  });

  it('verifies overagePolicy enum evidence for all concrete policies (EN + KO) and blocks mismatches', () => {
    const benignPage = 'Official pricing page overview for standard plans. Standard rate is $0.006 per unit.';
    const benignVerifier = createEvidenceQuoteVerifier(benignPage);
    for (const policy of ['hard-cap', 'slow-queue', 'payg-api', 'topup-credits'] as const) {
      assert.equal(
        verifyOveragePolicyQuote(
          benignVerifier,
          'Official pricing page overview for standard plans.',
          policy
        ),
        false,
        `expected ${policy} to fail on benign page`
      );
    }

    const cases: Array<{
      policy: 'hard-cap' | 'slow-queue' | 'payg-api' | 'topup-credits';
      validQuote: string;
      wrongPolicy: 'hard-cap' | 'slow-queue' | 'payg-api' | 'topup-credits';
    }> = [
      {
        policy: 'hard-cap',
        validQuote: 'Pro plan enforces a daily message limit and resets every 5 hours',
        wrongPolicy: 'payg-api',
      },
      {
        policy: 'hard-cap',
        validQuote: '기본 요금제는 한도 도달 시 초기화까지 사용 제한이 적용됩니다',
        wrongPolicy: 'topup-credits',
      },
      {
        policy: 'slow-queue',
        validQuote: 'After fast requests run out, queries continue in the slow queue',
        wrongPolicy: 'hard-cap',
      },
      {
        policy: 'slow-queue',
        validQuote: '빠른 요청 소진 후 저속 대기열로 자동 전환됩니다',
        wrongPolicy: 'payg-api',
      },
      {
        policy: 'payg-api',
        validQuote: 'Extra usage beyond the included tier is billed pay-as-you-go at API rates',
        wrongPolicy: 'slow-queue',
      },
      {
        policy: 'payg-api',
        validQuote: '기본 포함량 초과 시 종량 API 단가로 추가 사용료가 청구됩니다',
        wrongPolicy: 'hard-cap',
      },
      {
        policy: 'topup-credits',
        validQuote: 'You can purchase additional credits with top-up packs anytime',
        wrongPolicy: 'slow-queue',
      },
      {
        policy: 'topup-credits',
        validQuote: '한도 소진 시 선불 크레딧 충전으로 계속 이용할 수 있습니다',
        wrongPolicy: 'hard-cap',
      },
    ];

    for (const tc of cases) {
      const verifier = createEvidenceQuoteVerifier(tc.validQuote);
      assert.equal(verifyOveragePolicyQuote(verifier, tc.validQuote, tc.policy), true, tc.validQuote);
      assert.equal(
        verifyOveragePolicyQuote(verifier, tc.validQuote, tc.wrongPolicy),
        false,
        `${tc.wrongPolicy} should not match ${tc.validQuote}`
      );
    }
  });

  it('grounds nativePricingTierQualifier and quotaSummary in verified quotes and enforces length bounds', () => {
    const page =
      'Audio Transcribe HD 1080p standard rate is $0.006 per minute. Pro plan includes 500 fast requests per month with optional top-up credits.';
    const verifier = createEvidenceQuoteVerifier(page);

    // Unverified arbitrary markers must be rejected
    assert.equal(
      verifyTierQualifierQuote(
        verifier,
        'Audio Transcribe HD 1080p standard rate is $0.006 per minute.',
        'UNVERIFIED_QUALIFIER_MARKER'
      ),
      false
    );
    assert.equal(
      verifyQuotaSummaryQuote(
        verifier,
        'Pro plan includes 500 fast requests per month with optional top-up credits.',
        'UNVERIFIED_QUOTA_MARKER'
      ),
      false
    );

    // Oversized strings must be rejected even if tokens overlap
    assert.equal(
      verifyTierQualifierQuote(
        verifier,
        'Audio Transcribe HD 1080p standard rate is $0.006 per minute.',
        'Audio '.repeat(Math.ceil((MAX_TIER_QUALIFIER_LENGTH + 10) / 6))
      ),
      false
    );
    assert.equal(
      verifyQuotaSummaryQuote(
        verifier,
        'Pro plan includes 500 fast requests per month with optional top-up credits.',
        'Pro plan '.repeat(Math.ceil((MAX_QUOTA_SUMMARY_LENGTH + 10) / 9))
      ),
      false
    );

    // Grounded strings must be accepted
    assert.equal(
      verifyTierQualifierQuote(
        verifier,
        'Audio Transcribe HD 1080p standard rate is $0.006 per minute.',
        'HD 1080p standard'
      ),
      true
    );
    assert.equal(
      verifyQuotaSummaryQuote(
        verifier,
        'Pro plan includes 500 fast requests per month with optional top-up credits.',
        '500 fast requests per month with top-up credits'
      ),
      true
    );

    // collectModelEvidenceRequirements + collectPlanEvidenceRequirements integration
    const activeTextModel = models.find((m) => m.modality === 'text' && m.status === 'active')!;
    const depReqs = collectModelEvidenceRequirements(
      {
        inputPer1M: null,
        cachedInputPer1M: null,
        outputPer1M: null,
        nativePricingRateUsd: null,
        nativePricingTierQualifier: null,
        contextWindow: null,
        maxOutputTokens: null,
        isDeprecatedOrRetired: true,
      },
      activeTextModel
    );
    assert.equal(
      verifyExtractedQuote(
        verifier,
        'Audio Transcribe HD 1080p standard rate is $0.006 per minute.',
        depReqs
      ),
      false
    );

    const planReqs = collectPlanEvidenceRequirements({
      monthlyPriceUsd: null,
      annualMonthlyPriceUsd: null,
      monthlyCreditAllowanceUsd: null,
      overageCreditMultiplier: null,
      overagePolicy: 'topup-credits',
      quotaSummary: '500 fast requests per month with top-up credits',
      isDeprecatedOrRetired: false,
    });
    assert.equal(
      verifyExtractedQuote(
        verifier,
        'Pro plan includes 500 fast requests per month with optional top-up credits.',
        planReqs
      ),
      true
    );
    assert.equal(
      verifyExtractedQuote(
        verifier,
        'Audio Transcribe HD 1080p standard rate is $0.006 per minute.',
        planReqs
      ),
      false
    );
  });
});

describe('evidence quote failure reason codes', () => {
  const source = 'Claude Pro costs $20 per month or $17 billed annually with 500 fast requests.';

  it('classifies source, quote-shape, requirement, and shingle failures into distinct codes', () => {
    const verify = createDetailedEvidenceQuoteVerifier(source);

    assert.equal(verify(null).code, 'empty_quote');
    assert.equal(createDetailedEvidenceQuoteVerifier('')('Claude Pro costs $20 per month').code, 'empty_source');
    assert.equal(verify('too short').code, 'quote_too_short');
    assert.equal(verify('$20 $20 $20 $20').code, 'too_few_distinct_tokens');
    assert.equal(verify('Claude Pro costs $20 per month', []).code, 'requirements_empty');
    assert.equal(verify('Claude Pro costs $20 per month', {}).code, 'requirements_empty');

    const missingNumbers = verify('Claude Pro costs $20 per month', [20, 17]);
    assert.equal(missingNumbers.code, 'missing_numeric_values');
    assert.equal(missingNumbers.detail, 'missing=17');
    assert.equal(formatEvidenceQuoteFailure(missingNumbers), 'missing_numeric_values(missing=17)');

    const missingKeyword = verify('Claude Pro costs $20 per month', {
      requiredKeywordGroups: [['deprecated', 'retired']],
    });
    assert.equal(missingKeyword.code, 'missing_keyword_group');
    assert.equal(missingKeyword.detail, 'group=0');

    const ungrounded = verify('Claude Pro costs $20 per month', {
      groundedTexts: [{ text: '500 fast requests per month with top-up credits', maxLength: 280 }],
    });
    assert.equal(ungrounded.code, 'ungrounded_text');
    assert.match(ungrounded.detail ?? '', /^text=0;len=\d+;max=280$/);

    const tooFewWords = verify('Claude Pro $99 monthly');
    assert.equal(tooFewWords.code, 'quote_not_in_source');

    const fabricated = verify('Completely fabricated pricing claim about many tokens');
    assert.equal(fabricated.code, 'shingle_no_match');

    const partial = verify(
      'Claude Pro costs $20 per month and $17 is mentioned later in this fabricated sentence',
      [17]
    );
    assert.equal(partial.code, 'shingle_missing_requirements');
    assert.match(partial.detail ?? '', /^inner=missing_numeric_values;missing=17$/);
  });

  it('returns ok for verbatim and shingle-tolerated quotes and preserves boolean verifier parity', () => {
    const verify = createDetailedEvidenceQuoteVerifier(source);
    const exact = verify('Claude Pro costs $20 per month or $17 billed annually', [20, 17]);
    assert.deepEqual(exact, { ok: true, code: 'ok' });

    const shingle = verify(
      'Claude Pro costs $20 per month or $17 billed annually. This model is deprecated.',
      [20]
    );
    assert.equal(shingle.ok, true);

    const booleanVerifier = createEvidenceQuoteVerifier(source);
    for (const quote of [
      null,
      'too short',
      'Claude Pro costs $20 per month',
      'Completely fabricated pricing claim about many tokens',
      'Claude Pro costs $20 per month or $17 billed annually',
    ]) {
      for (const expected of [undefined, [] as number[], [20] as number[]]) {
        assert.equal(
          booleanVerifier(quote, expected),
          createDetailedEvidenceQuoteVerifier(source)(quote, expected).ok
        );
      }
    }
  });

  it('summarizes source diagnostics with length, dollar count, and first dollar offset', () => {
    assert.equal(
      summarizeEvidenceSource('Plan A costs $20 per month.'),
      'src_chars=27;src_dollars=1;first_dollar=13'
    );
    assert.equal(summarizeEvidenceSource('No prices here'), 'src_chars=14;src_dollars=0;first_dollar=-1');
  });
});

describe('quotaSummary grounding tolerance', () => {
  const page =
    'Pro plan includes 500 fast-requests per month, 15 GB storage, 5 active projects, and 1M tokens/month with rollover. Limits reset every 5 hours.';

  it('accepts summaries that differ only in hyphenation, unit joining, or singular/plural form', () => {
    const verifier = createEvidenceQuoteVerifier(page);
    const accepted = [
      '500 fast requests per month with rollover', // 하이픈 복합어 분리
      '15GB storage and 5 active project', // 숫자+단위 결합, 단수/복수 어형
      '1M tokens per month with rollover', // 슬래시 구분자 분리
      '500 fast-request per month', // 요약 쪽 복합어·단수형
    ];
    for (const summary of accepted) {
      assert.equal(
        verifyQuotaSummaryQuote(verifier, page, summary),
        true,
        `should accept: ${summary}`
      );
    }
  });

  it('keeps negation and limit words informative so contradictory summaries still fail', () => {
    const source = 'Pro plan includes 500 credits per month.';
    const verifier = createEvidenceQuoteVerifier(source);
    // without/under가 불용어가 되면 각각 1/1, 2/3로 통과해버리는 문장들
    assert.equal(verifyQuotaSummaryQuote(verifier, source, '500 credits without rollover'), false);
    assert.equal(verifyQuotaSummaryQuote(verifier, source, 'under 500 credits monthly'), false);
    assert.equal(verifyQuotaSummaryQuote(verifier, source, 'unlimited credits with priority support'), false);
  });

  it('does not collapse plural words into different stems such as notes -> not', () => {
    const source = 'Plan notes apply to 500 credits per month.';
    const verifier = createEvidenceQuoteVerifier(source);
    assert.equal(verifyQuotaSummaryQuote(verifier, source, 'not apply'), false);
    assert.equal(verifyQuotaSummaryQuote(verifier, source, 'plan notes apply'), true);
  });
});

describe('reconcileOffPeakPricing', () => {
  const cloneDeepSeekPro = (): Model => {
    const found = models.find((m) => m.id === 'deepseek-deepseek-v4-pro')!;
    const cloned = JSON.parse(JSON.stringify(found)) as Model;
    assert.ok(cloned.officialPricing.offPeakPricing, 'dsPro 픽스처에 offPeakPricing 필요');
    return cloned;
  };

  it('leaves consistent off-peak pricing unchanged', () => {
    const model = cloneDeepSeekPro();
    const p = model.officialPricing;
    // 픽스처 데이터 상태와 무관하게 항상 정합 상태를 만든다
    p.inputPer1M = 0.66;
    p.outputPer1M = 1.98;
    p.offPeakPricing = {
      ...p.offPeakPricing!,
      inputPer1M: 0.33,
      outputPer1M: 0.99,
      discountPercent: 50,
    };
    const before = JSON.parse(JSON.stringify(p.offPeakPricing));
    const result = reconcileOffPeakPricing(model);
    assert.equal(result.changed, false);
    assert.equal(result.action, 'unchanged');
    assert.deepEqual(p.offPeakPricing, before);
  });

  it('re-derives off-peak prices from the standing discount policy when peak prices change without fresh extracted rates', () => {
    // 2027-01-02 동기화 결함 재현: 피크 단가만 갱신되면 낡은 오프피크 단가가
    // 남아 #106 가드(offPeak = peak × 0.5)와 스키마 할인율 ±1%p 불변조건을 깨뜨린다.
    const model = cloneDeepSeekPro();
    const p = model.officialPricing;
    p.inputPer1M = 0.66;
    p.outputPer1M = 1.98;
    p.offPeakPricing = {
      ...p.offPeakPricing!,
      inputPer1M: 0.21125,
      outputPer1M: 0.4225,
      discountPercent: 50,
    };
    const result = reconcileOffPeakPricing(model);
    assert.equal(result.changed, true);
    assert.equal(result.action, 'updated');
    assert.equal(p.offPeakPricing?.inputPer1M, 0.66 * 0.5);
    assert.equal(p.offPeakPricing?.outputPer1M, 1.98 * 0.5);
    assert.equal(p.offPeakPricing?.discountPercent, 50);
    assert.ok(
      (p.offPeakPricing?.scheduleUtc?.length ?? 0) > 0,
      '기존 scheduleUtc 정책은 보존해야 한다'
    );
    assert.equal(ModelSchema.safeParse(model).success, true);
  });

  it('prefers freshly extracted first-party doc rates over re-derivation', () => {
    const model = cloneDeepSeekPro();
    const p = model.officialPricing;
    p.inputPer1M = 0.66;
    p.outputPer1M = 1.98;
    p.offPeakPricing = {
      ...p.offPeakPricing!,
      inputPer1M: 0.21125,
      outputPer1M: 0.4225,
      discountPercent: 50,
    };
    const result = reconcileOffPeakPricing(model, {
      inputPer1M: 0.198,
      outputPer1M: 0.594,
      cachedInputPer1M: null,
      windowUtc: 'UTC 10:00–01:00',
      discountPercent: null,
    });
    assert.equal(result.changed, true);
    assert.equal(p.offPeakPricing?.inputPer1M, 0.198);
    assert.equal(p.offPeakPricing?.outputPer1M, 0.594);
    // 균일한 암시 할인율(70%)은 discountPercent로 유도된다
    assert.equal(p.offPeakPricing?.discountPercent, 70);
  });

  it('clears off-peak pricing that exceeds the new peak price', () => {
    const model = cloneDeepSeekPro();
    const p = model.officialPricing;
    p.inputPer1M = 0.1;
    p.outputPer1M = 0.2;
    p.offPeakPricing = {
      ...p.offPeakPricing!,
      inputPer1M: 0.3,
      outputPer1M: 0.5,
      cachedInputPer1M: 0.05,
      discountPercent: 50,
    };
    const result = reconcileOffPeakPricing(model);
    assert.equal(result.changed, true);
    assert.equal(result.action, 'cleared');
    assert.equal(p.offPeakPricing, null);
  });
});

describe('offPeakMislabelFactor', () => {
  const mk = (i: number | null, o: number | null) => ({ inputPer1M: i, outputPer1M: o });
  const modelWithOffPeak50 = {
    officialPricing: { offPeakPricing: { discountPercent: 50 } },
  } as unknown as Model;
  const modelWithoutOffPeak = {
    officialPricing: { offPeakPricing: null },
  } as unknown as Model;

  it('flags standing 50% off-peak exact halving as mislabel (DeepSeek V4 2x case)', () => {
    // models.dev 0.66/1.98 vs litellm 1.32/3.96: 정확히 50% 균일 → mislabel
    assert.equal(offPeakMislabelFactor(modelWithOffPeak50, mk(0.66, 1.98), mk(1.32, 3.96), []), 0.5);
    assert.equal(offPeakMislabelFactor(modelWithOffPeak50, mk(0.15, 0.6), mk(0.3, 1.2), []), 0.5);
  });

  it('requires corroboration when no standing discount policy exists', () => {
    // deepseek-v4.1-flash: models.dev 0.15/0.6 vs litellm 0.30/1.20, vercel 합의 → mislabel
    assert.equal(offPeakMislabelFactor(modelWithoutOffPeak, mk(0.15, 0.6), mk(0.3, 1.2), [mk(0.3, 1.2)]), 0.5);
    // 합의 출처 없음 → 안전하게 null
    assert.equal(offPeakMislabelFactor(modelWithoutOffPeak, mk(0.15, 0.6), mk(0.3, 1.2), []), null);
  });

  it('rejects non-uniform ratios and discount mismatches', () => {
    // qwen3.8-flash: 0.113/0.382 vs 0.15/0.47 비균일 → null
    assert.equal(offPeakMislabelFactor(modelWithoutOffPeak, mk(0.113, 0.382), mk(0.15, 0.47), []), null);
    // standing 50%인데 실제 비율 25% → null
    assert.equal(offPeakMislabelFactor(modelWithOffPeak50, mk(0.33, 0.99), mk(1.32, 3.96), []), null);
    // factor 1.0 (동일) → null (할인 아님)
    assert.equal(offPeakMislabelFactor(modelWithOffPeak50, mk(1.32, 3.96), mk(1.32, 3.96), []), null);
  });
});
