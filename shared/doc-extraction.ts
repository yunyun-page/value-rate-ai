import { z } from 'zod';
import {
  NativePricingUnitSchema,
  OveragePolicySchema,
  PlanDocExtractionSchema,
  type Model,
  type NativePricingUnit,
  type OffPeakPricing,
  type OveragePolicy,
  type Plan,
} from './schema';
import { type EvidenceQuoteVerifier } from './evidence';
import { expectedNativeUnitForModality } from './pricing';

/**
 * 모델 1차 공식 문서 LLM 추출 단건 스키마 (주간 감사 및 시간별 동기화 공용).
 * 텍스트(토큰 단가·한도)와 비텍스트(네이티브 단위 단가) 필드를 모두 포함한다.
 */
export const ModelDocExtractionItemSchema = z
  .object({
    modelId: z.string(),
    inputPer1M: z.number().min(0).nullable(),
    outputPer1M: z.number().min(0).nullable(),
    cachedInputPer1M: z.number().min(0).nullable(),
    contextWindow: z.number().int().nullable().optional().default(null),
    maxOutputTokens: z.number().int().nullable().optional().default(null),
    nativePricingUnit: NativePricingUnitSchema.nullable().optional().default(null),
    nativePricingRateUsd: z.number().min(0).nullable().optional().default(null),
    nativePricingTierQualifier: z.string().nullable().optional().default(null),
    offPeakInputPer1M: z.number().min(0).nullable().optional().default(null),
    offPeakOutputPer1M: z.number().min(0).nullable().optional().default(null),
    offPeakCachedInputPer1M: z.number().min(0).nullable().optional().default(null),
    offPeakWindowUtc: z.string().nullable().optional().default(null),
    offPeakDiscountPercent: z.number().min(0).max(100).nullable().optional().default(null),
    isDeprecatedOrRetired: z.boolean().optional().default(false),
    evidenceQuote: z.string().nullable(),
  })
  .passthrough();

export type ModelDocExtractionItem = z.infer<typeof ModelDocExtractionItemSchema>;

export const ModelDocExtractionBatchSchema = z.preprocess(
  (val) => (Array.isArray(val) ? { results: val } : val),
  z.object({
    results: z.array(ModelDocExtractionItemSchema),
  })
);

/**
 * 구독 요금제 1차 공식 문서 LLM 추출 단건 스키마 (주간 감사 및 시간별 동기화 공용).
 * PlanDocExtractionSchema(monthlyCreditAllowanceUsd, overageCreditMultiplier 포함)를 확장한다.
 */
export const PlanDocExtractionItemSchema = PlanDocExtractionSchema.extend({
  planId: z.string(),
  url: z.string().optional(),
}).passthrough();

export type PlanDocExtractionItem = z.infer<typeof PlanDocExtractionItemSchema>;

export const PlanDocExtractionBatchSchema = z.preprocess(
  (val) => (Array.isArray(val) ? { results: val } : val),
  z.object({
    results: z.array(PlanDocExtractionItemSchema),
  })
);

export interface VerifiedNativePricing {
  unit: NativePricingUnit;
  rateUsd: number;
  tierQualifier: string | null;
}

export const PRICING_CONFLICT_FIELDS: ReadonlySet<string> = new Set([
  'inputPer1M',
  'outputPer1M',
  'cachedInputPer1M',
  'nativePricing',
]);

export const isPriceEqual = (a: number, b: number): boolean => Math.abs(a - b) <= 0.001;
export const isIntEqual = (a: number, b: number): boolean => a === b;
export const isTextEqual = (a: string, b: string): boolean => a.trim() === b.trim();
export const isBoolEqual = (a: boolean, b: boolean): boolean => a === b;
export const isNativePricingEqual = (
  a: VerifiedNativePricing,
  b: VerifiedNativePricing
): boolean => a.unit === b.unit && isPriceEqual(a.rateUsd, b.rateUsd);

export function parseOveragePolicy(raw: string | null | undefined): OveragePolicy | null {
  if (!raw) return null;
  const parsed = OveragePolicySchema.safeParse(raw.trim());
  return parsed.success ? parsed.data : null;
}

export function normalizePositiveInt(value: number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  return Number.isInteger(value) && value > 0 ? value : null;
}

/**
 * 다중 공식 문서 URL 간 동일 필드의 합의 또는 충돌을 판정한다.
 */
export function resolveFieldAcrossUrls<T>(
  entries: ReadonlyArray<{ url: string; value: T | null }>,
  isEqual: (a: T, b: T) => boolean
):
  | { status: 'absent' }
  | { status: 'agreed'; value: T }
  | { status: 'conflict'; values: { url: string; value: T }[] } {
  const present = entries.filter((e): e is { url: string; value: T } => e.value !== null);
  if (present.length === 0) return { status: 'absent' };
  const first = present[0].value;
  for (let i = 1; i < present.length; i++) {
    if (!isEqual(first, present[i].value)) {
      return { status: 'conflict', values: present };
    }
  }
  return { status: 'agreed', value: first };
}

export interface BuildModelExtractionPromptOptions {
  url: string;
  models: readonly Model[];
  documentText: string;
  maxTextChars?: number;
  includeCurrentValues?: boolean;
}

/**
 * 모델 1차 공식 문서 추출 공용 프롬프트.
 * 텍스트 모델의 토큰 단가·한도 및 비텍스트 모델의 nativePricingUnit / nativePricingRateUsd / nativePricingTierQualifier를 모두 요청한다.
 */
export function buildModelExtractionPrompt(options: BuildModelExtractionPromptOptions): string {
  const { url, models, documentText, maxTextChars, includeCurrentValues = false } = options;
  const list = models
    .map((m) => {
      if (m.modality !== 'text') {
        const expectedUnit = expectedNativeUnitForModality(m.modality);
        const np = m.officialPricing.nativePricing;
        const oursSuffix =
          includeCurrentValues
            ? ` oursNative=${np && np.rateUsd !== null ? `${np.rateUsd} ${np.unit}` : 'null'}`
            : '';
        return `- modelId=${m.id} apiModelId=${m.apiModelId} name="${m.name}" modality=${m.modality} expectedUnit=${expectedUnit}${oursSuffix}`;
      }
      const oursSuffix = includeCurrentValues
        ? ` ours=${m.officialPricing.inputPer1M}/${m.officialPricing.cachedInputPer1M}/${m.officialPricing.outputPer1M} per 1M tokens contextWindow=${m.contextWindow} maxOutputTokens=${m.maxOutputTokens}`
        : '';
      return `- modelId=${m.id} apiModelId=${m.apiModelId} name="${m.name}"${oursSuffix}`;
    })
    .join('\n');

  const bodyText =
    typeof maxTextChars === 'number' ? documentText.slice(0, maxTextChars) : documentText;

  return [
    'You extract per-1M-token USD pricing facts and token limits (for text models) or native unit pricing (for audio/image/video models) from an official provider pricing/specification document.',
    'Return ONLY JSON matching: {"results":[{"modelId":"...","inputPer1M":number|null,"cachedInputPer1M":number|null,"outputPer1M":number|null,"contextWindow":number|null,"maxOutputTokens":number|null,"nativePricingUnit":"per_audio_minute"|"per_image"|"per_video_second"|null,"nativePricingRateUsd":number|null,"nativePricingTierQualifier":string|null,"offPeakInputPer1M":number|null,"offPeakCachedInputPer1M":number|null,"offPeakOutputPer1M":number|null,"offPeakWindowUtc":string|null,"offPeakDiscountPercent":number|null,"isDeprecatedOrRetired":boolean,"evidenceQuote":string|null}]}',
    'When a document lists separate Peak (standard) and Off-Peak (discounted UTC window) pricing tables, put Peak/standard rates in inputPer1M/cachedInputPer1M/outputPer1M and Off-Peak rates in offPeakInputPer1M/offPeakCachedInputPer1M/offPeakOutputPer1M with offPeakWindowUtc and offPeakDiscountPercent.',
    'Use null for any price, off-peak rate, native rate, or token limit not explicitly stated for that model. Never guess or convert native units into token prices.',
    'contextWindow and maxOutputTokens must be positive integers (exact token count, e.g. 128000 for 128K) or null.',
    'evidenceQuote must be a verbatim short quote from the document supporting every extracted numeric value (including any extracted off-peak rates).',
    `Document URL: ${url}`,
    'Target models for this document (use ONLY these exact modelId values):',
    list,
    bodyText,
  ].join('\n');
}

export interface BuildPlanExtractionPromptOptions {
  url: string;
  plans: readonly Plan[];
  documentText: string;
  vendor?: string;
  includeUrlField?: boolean;
  maxTextChars?: number;
}

/**
 * 구독 요금제 1차 공식 문서 추출 공용 프롬프트.
 * monthlyPriceUsd, annualMonthlyPriceUsd, quotaSummary, overagePolicy, monthlyCreditAllowanceUsd, overageCreditMultiplier, isDeprecatedOrRetired를 모두 요청한다.
 */
export function buildPlanExtractionPrompt(options: BuildPlanExtractionPromptOptions): string {
  const {
    url,
    plans,
    documentText,
    vendor,
    includeUrlField = false,
    maxTextChars,
  } = options;

  const planList = plans
    .map((p) => {
      if (includeUrlField) {
        return `- planId=${p.id} name="${p.name}" priceTier=${p.priceTier} currentMonthlyUsd=${p.monthlyPriceUsd}`;
      }
      return `- planId=${p.id} name="${p.name}" priceTier=${p.priceTier} monthlyPriceUsd=${p.monthlyPriceUsd} annualMonthlyPriceUsd=${p.annualMonthlyPriceUsd} overagePolicy=${p.overagePolicy} status=${p.status} quotaSummary=${JSON.stringify(p.quotaSummary)}`;
    })
    .join('\n');

  const urlFieldPrefix = includeUrlField ? '"url":"...",' : '';
  const jsonTemplate = `{"results":[{${urlFieldPrefix}"planId":"...","monthlyPriceUsd":number|null,"annualMonthlyPriceUsd":number|null,"quotaSummary":string|null,"overagePolicy":"hard-cap"|"slow-queue"|"payg-api"|"topup-credits"|"unknown"|null,"monthlyCreditAllowanceUsd":number|null,"overageCreditMultiplier":number|null,"isDeprecatedOrRetired":boolean,"evidenceQuote":string|null}]}`;
  const bodyText =
    typeof maxTextChars === 'number' ? documentText.slice(0, maxTextChars) : documentText;

  const lines = [
    'You extract per-plan subscription pricing facts, quota summary, overage policy, credit allowance, and retirement status from an official vendor pricing page.',
    'Return ONLY JSON matching this shape:',
    jsonTemplate,
    'Return one entry per listed planId using ONLY the exact planId values provided. Never assign paid prices to priceTier=free plans. Use null for anything not explicitly stated (never guess credit caps or multipliers). Include a short verbatim evidenceQuote from THAT page supporting every extracted numeric price.',
  ];
  if (vendor) {
    lines.push(`Vendor: ${vendor}`);
  }
  lines.push(`Document URL: ${url}`);
  lines.push(`--- URL: ${url} ---\nTarget plans:\n${planList}\n\nDocument text:\n${bodyText}`);
  return lines.join('\n\n');
}

export interface CollectModelExpectedValuesOptions {
  includeChangedSpecs?: boolean;
}

/**
 * 모델 추출 결과에서 인용문에 반드시 포함되어야 할 기대 수치를 수집한다.
 * 저장된 카탈로그 값과 동일하더라도 추출된 모든 non-null 가격(텍스트 토큰 단가·비텍스트 네이티브 단가)을 포함한다.
 */
export function collectModelExpectedValues(
  entry: Pick<
    ModelDocExtractionItem,
    | 'inputPer1M'
    | 'cachedInputPer1M'
    | 'outputPer1M'
    | 'nativePricingRateUsd'
    | 'contextWindow'
    | 'maxOutputTokens'
  > &
    Partial<
      Pick<
        ModelDocExtractionItem,
        'offPeakInputPer1M' | 'offPeakCachedInputPer1M' | 'offPeakOutputPer1M'
      >
    >,
  target: Pick<Model, 'modality' | 'contextWindow' | 'maxOutputTokens'>,
  options: CollectModelExpectedValuesOptions = {}
): number[] {
  const expected: number[] = [];

  if (target.modality !== 'text') {
    if (entry.nativePricingRateUsd !== null && entry.nativePricingRateUsd !== undefined) {
      expected.push(entry.nativePricingRateUsd);
    }
  } else {
    if (entry.inputPer1M !== null) {
      expected.push(entry.inputPer1M);
    }
    if (entry.cachedInputPer1M !== null) {
      expected.push(entry.cachedInputPer1M);
    }
    if (entry.outputPer1M !== null) {
      expected.push(entry.outputPer1M);
    }
    if (entry.offPeakInputPer1M !== null && entry.offPeakInputPer1M !== undefined) {
      expected.push(entry.offPeakInputPer1M);
    }
    if (entry.offPeakCachedInputPer1M !== null && entry.offPeakCachedInputPer1M !== undefined) {
      expected.push(entry.offPeakCachedInputPer1M);
    }
    if (entry.offPeakOutputPer1M !== null && entry.offPeakOutputPer1M !== undefined) {
      expected.push(entry.offPeakOutputPer1M);
    }
  }

  if (options.includeChangedSpecs) {
    const ctx = normalizePositiveInt(entry.contextWindow);
    if (ctx !== null && ctx !== target.contextWindow) {
      expected.push(ctx);
    }
    const maxOut = normalizePositiveInt(entry.maxOutputTokens);
    if (maxOut !== null && maxOut !== target.maxOutputTokens) {
      expected.push(maxOut);
    }
  }

  return expected;
}

/**
 * 구독 요금제 추출 결과에서 인용문에 반드시 포함되어야 할 기대 수치를 수집한다.
 * 저장된 요금과 동일하더라도 추출된 모든 non-null 월간/연간 요금 및 월간 크레딧 한도를 포함한다.
 */
export function collectPlanExpectedValues(
  entry: Pick<
    PlanDocExtractionItem,
    'monthlyPriceUsd' | 'annualMonthlyPriceUsd' | 'monthlyCreditAllowanceUsd' | 'overageCreditMultiplier'
  >
): number[] {
  const expected: number[] = [];
  if (entry.monthlyPriceUsd !== null && entry.monthlyPriceUsd !== undefined) {
    expected.push(entry.monthlyPriceUsd);
  }
  if (entry.annualMonthlyPriceUsd !== null && entry.annualMonthlyPriceUsd !== undefined) {
    expected.push(entry.annualMonthlyPriceUsd);
  }
  if (entry.monthlyCreditAllowanceUsd !== null && entry.monthlyCreditAllowanceUsd !== undefined) {
    expected.push(entry.monthlyCreditAllowanceUsd);
  }
  if (entry.overageCreditMultiplier !== null && entry.overageCreditMultiplier !== undefined) {
    expected.push(entry.overageCreditMultiplier);
  }
  return expected;
}

/**
 * 페이지당 1회 생성된 verifier를 사용하여 인용문 및 기대 수치를 검증한다.
 */
export function verifyExtractedQuote(
  verifier: EvidenceQuoteVerifier,
  quote: string | null,
  expectedValues: readonly number[]
): boolean {
  if (!quote) return false;
  return verifier(quote, expectedValues);
}

/**
 * 비텍스트 모델에 기존 설명형 unitNote가 있으면 보존하고,
 * 비어 있거나 텍스트 모델인 경우에만 폴백 라벨을 적용한다.
 */
export function resolveUpdatedUnitNote(
  modality: Model['modality'],
  currentUnitNote: string | null | undefined,
  fallbackNote: string
): string {
  if (modality !== 'text' && currentUnitNote && currentUnitNote.trim().length > 0) {
    return currentUnitNote;
  }
  return fallbackNote;
}

export interface ExtractedOffPeakPricing {
  inputPer1M: number | null;
  outputPer1M: number | null;
  cachedInputPer1M: number | null;
  windowUtc: string | null;
  discountPercent: number | null;
}

export interface ReconcileOffPeakResult {
  changed: boolean;
  action: 'unchanged' | 'updated' | 'cleared';
  warning: string | null;
}

/**
 * 피크(기본) 단가 갱신 또는 1차 공식 문서의 오프피크 추출 결과를 바탕으로
 * model.officialPricing.offPeakPricing의 스키마 불변조건을 결정적으로 정합화한다.
 */
export function reconcileOffPeakPricing(
  model: Model,
  extracted?: ExtractedOffPeakPricing | null
): ReconcileOffPeakResult {
  const p = model.officialPricing;
  const existing = p.offPeakPricing ?? null;

  const hasExtractedRates =
    extracted != null &&
    (extracted.inputPer1M !== null || extracted.outputPer1M !== null);

  if (hasExtractedRates && extracted) {
    const nextIn = extracted.inputPer1M;
    const nextOut = extracted.outputPer1M;
    const nextCached = extracted.cachedInputPer1M ?? null;
    const exceedsPeak =
      (nextIn !== null && p.inputPer1M !== null && nextIn > p.inputPer1M) ||
      (nextOut !== null && p.outputPer1M !== null && nextOut > p.outputPer1M);

    if (!exceedsPeak) {
      const windowUtc =
        extracted.windowUtc?.trim() || existing?.windowUtc || 'Off-Peak UTC';
      let discountPercent = extracted.discountPercent ?? null;
      const impliedRatios: number[] = [];
      if (nextIn !== null && p.inputPer1M !== null && p.inputPer1M > 0) {
        impliedRatios.push(((p.inputPer1M - nextIn) / p.inputPer1M) * 100);
      }
      if (nextOut !== null && p.outputPer1M !== null && p.outputPer1M > 0) {
        impliedRatios.push(((p.outputPer1M - nextOut) / p.outputPer1M) * 100);
      }
      if (discountPercent !== null) {
        const inconsistent = impliedRatios.some(
          (ratio) => Math.abs(discountPercent! - ratio) > 1
        );
        if (inconsistent) {
          discountPercent = null;
        }
      } else if (
        impliedRatios.length > 0 &&
        impliedRatios.every((r) => Math.abs(r - impliedRatios[0]) <= 1)
      ) {
        discountPercent = Math.round(impliedRatios[0]);
      }

      const nextOffPeak: OffPeakPricing = {
        inputPer1M: nextIn,
        outputPer1M: nextOut,
        cachedInputPer1M: nextCached,
        windowUtc,
        discountPercent,
        ...(existing?.scheduleUtc ? { scheduleUtc: existing.scheduleUtc } : {}),
      };

      const isSame =
        existing !== null &&
        existing.inputPer1M === nextOffPeak.inputPer1M &&
        existing.outputPer1M === nextOffPeak.outputPer1M &&
        existing.cachedInputPer1M === nextOffPeak.cachedInputPer1M &&
        existing.windowUtc === nextOffPeak.windowUtc &&
        existing.discountPercent === nextOffPeak.discountPercent;

      if (!isSame) {
        p.offPeakPricing = nextOffPeak;
        return { changed: true, action: 'updated', warning: null };
      }
      return { changed: false, action: 'unchanged', warning: null };
    }
  }

  if (!existing) {
    return { changed: false, action: 'unchanged', warning: null };
  }

  const inputExceedsPeak =
    existing.inputPer1M !== null &&
    p.inputPer1M !== null &&
    existing.inputPer1M > p.inputPer1M;
  const outputExceedsPeak =
    existing.outputPer1M !== null &&
    p.outputPer1M !== null &&
    existing.outputPer1M > p.outputPer1M;

  if (inputExceedsPeak || outputExceedsPeak) {
    p.offPeakPricing = null;
    return {
      changed: true,
      action: 'cleared',
      warning: `[offPeakPricing 정리] ${model.id}: 피크 단가($${p.inputPer1M}/$${p.outputPer1M})가 기존 오프피크 단가($${existing.inputPer1M}/$${existing.outputPer1M})보다 낮아져 stale offPeakPricing을 null로 초기화했습니다.`,
    };
  }

  if (existing.discountPercent !== null) {
    const impliedRatios: number[] = [];
    if (existing.inputPer1M !== null && p.inputPer1M !== null && p.inputPer1M > 0) {
      impliedRatios.push(((p.inputPer1M - existing.inputPer1M) / p.inputPer1M) * 100);
    }
    if (existing.outputPer1M !== null && p.outputPer1M !== null && p.outputPer1M > 0) {
      impliedRatios.push(((p.outputPer1M - existing.outputPer1M) / p.outputPer1M) * 100);
    }
    const inconsistent = impliedRatios.some(
      (ratio) => Math.abs(existing.discountPercent! - ratio) > 1
    );
    if (inconsistent) {
      const uniform =
        impliedRatios.length > 0 &&
        impliedRatios.every((r) => Math.abs(r - impliedRatios[0]) <= 1);
      const nextDiscount = uniform ? Math.round(impliedRatios[0]) : null;
      p.offPeakPricing = {
        ...existing,
        discountPercent: nextDiscount,
      };
      return {
        changed: true,
        action: 'updated',
        warning: `[offPeakPricing 할인율 정합화] ${model.id}: 피크 단가 변동에 따라 discountPercent를 ${existing.discountPercent}% → ${nextDiscount === null ? 'null' : `${nextDiscount}%`}로 갱신했습니다.`,
      };
    }
  }

  return { changed: false, action: 'unchanged', warning: null };
}
