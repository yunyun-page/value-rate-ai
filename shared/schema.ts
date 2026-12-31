import { z } from 'zod';
import {
  CANONICAL_MODEL_PROVIDERS,
  normalizeProviderName,
  type ModelProvider,
} from './providers';

export { CANONICAL_MODEL_PROVIDERS, normalizeProviderName, type ModelProvider };

/**
 * 1차 공식 출처(1st-Party) 허용 도메인 화이트리스트
 * 2차 블로그·리뷰·커뮤니티 도메인은 원천 차단한다.
 *
 * v2 (구독 요금제 원장 전환): 라우터·게이트웨이·코딩 에이전트 허브 도메인은 제거하고
 * 모델 제조사 공식 API·문서 도메인 + 주요 AI 구독 서비스 공식 도메인으로 교체한다.
 */
export const FIRST_PARTY_DOMAINS = [
  // Model Labs (원가·스펙 기준)
  'deepmind.google',
  'ai.google.dev',
  'aistudio.google.com',
  'cloud.google.com',
  'openai.com',
  'platform.openai.com',
  'developers.openai.com',
  'chatgpt.com',
  'anthropic.com',
  'docs.anthropic.com',
  'claude.ai',
  'claude.com',
  'ai.meta.com',
  'developer.meta.com',
  'dev.meta.ai',
  'llama.com',
  'cohere.com',
  'docs.cohere.com',
  'mistral.ai',
  'docs.mistral.ai',
  'deepseek.com',
  'api-docs.deepseek.com',
  'platform.deepseek.com',
  'qwen.ai',
  'qwenlm.github.io',
  'alibabacloud.com',
  'z.ai',
  'docs.z.ai',
  'open.bigmodel.cn',
  'minimax.io',
  'platform.minimax.io',
  'moonshot.ai',
  'platform.moonshot.ai',
  'kimi.ai',
  'platform.kimi.ai',
  'tencent.com',
  'cloud.tencent.com',
  'hunyuan.tencent.com',
  'huggingface.co',

  // AI 구독 요금제 공식 페이지 (가성비 구독 플랜 원장 기준)
  'gemini.google',
  'gemini.google.com',
  'one.google.com',
  'workspace.google.com',
  'github.com',
  'docs.github.com',
  'github.blog',
  'grok.com',
  'docs.grok.com',
  'x.ai',
  'cursor.com',
  'windsurf.com',
  'devin.ai',
  'replit.com',
  'lovable.dev',
  'v0.app',
  'vercel.com',
  'bolt.new',
  'kiro.dev',
  'trae.ai',
  'factory.com',
  'warp.dev',
  'ampcode.com',
  'augmentcode.com',
  'jetbrains.com',
  'kilo.ai',
  'qodo.ai',
  'perplexity.ai',
  'manus.im',
  'kimi.com',
  'poe.com',

  // 공식 벤치마크 출처 (Artificial Analysis Data API, Epoch AI Benchmarking Hub, 공용 폴백 리더보드)
  'artificialanalysis.ai',
  'epoch.ai',
  'swebench.com',
  'livebench.ai',
  'lmarena.ai',
  'arena.ai',
] as const;

export const BLOCKED_SECOND_PARTY_DOMAINS = [
  'medium.com',
  'substack.com',
  'reddit.com',
  'news.ycombinator.com',
  'dev.to',
  'velog.io',
  'tistory.com',
  'towardsdatascience.com',
  'x.com',
  'twitter.com',
  'youtube.com',
] as const;

/**
 * URL이 1차 공식 도메인 화이트리스트에 속하는지 검증한다.
 */
export function isFirstPartyUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();

    if (
      BLOCKED_SECOND_PARTY_DOMAINS.some(
        (blocked) => host === blocked || host.endsWith(`.${blocked}`)
      )
    ) {
      return false;
    }

    return FIRST_PARTY_DOMAINS.some(
      (allowed) => host === allowed || host.endsWith(`.${allowed}`)
    );
  } catch {
    return false;
  }
}

export const FirstPartyUrlSchema = z
  .string()
  .url('유효한 HTTPS URL이어야 합니다.')
  .refine(
    isFirstPartyUrl,
    '1차 공식 출처(1st-Party Whitelist) 도메인 URL만 허용됩니다.'
  );

export const IsoDateTimeSchema = z
  .string()
  .datetime({ offset: true, message: 'ISO-8601 UTC 타임스탬프 형식이어야 합니다.' });

/**
 * 셸 변수 확장($0, $1, $3 등)으로 정수부와 '$' 기호가 유실된 잘린 통화 표기(.75, .50, .98, .075 등)를 탐지한다.
 * 모델 버전(3.8), 도메인(ai.google.dev), 확장자(.json), 말줄임표(...), 정상 통화($0.75)는 허용한다.
 */
export const ORPHANED_DECIMAL_CURRENCY_RE = /(?<![\w$.])\.\d+/g;

export function findMalformedCurrencyTokens(text: string): string[] {
  return text.match(ORPHANED_DECIMAL_CURRENCY_RE) ?? [];
}

export function hasMalformedCurrencyText(text: string): boolean {
  return findMalformedCurrencyTokens(text).length > 0;
}

function validateCurrencyProse(value: string, ctx: z.RefinementCtx): void {
  const tokens = findMalformedCurrencyTokens(value);
  if (tokens.length > 0) {
    ctx.addIssue({
      code: 'custom',
      message: `잘린 통화 표기(${tokens.join(', ')})가 포함되어 있습니다. '$' 기호와 정수부를 함께 표기해야 합니다.`,
    });
  }
}

export const RecordStatusSchema = z.enum(['active', 'caution', 'retired']);
export type RecordStatus = z.infer<typeof RecordStatusSchema>;

/**
 * 구독 요금제 원장 카테고리
 */
export const PlanCategorySchema = z.enum([
  'general',
  'coding',
  'multimodal',
  'team',
]);
export type PlanCategory = z.infer<typeof PlanCategorySchema>;

export const PriceTierSchema = z.enum([
  'free',
  'budget',
  'standard',
  'power',
  'team',
]);
export type PriceTier = z.infer<typeof PriceTierSchema>;

export const QuotaTypeSchema = z.enum([
  'rolling-window',
  'credits',
  'fast-slow-pool',
  'unlimited',
  'undisclosed',
]);
export type QuotaType = z.infer<typeof QuotaTypeSchema>;

export const OveragePolicySchema = z.enum([
  'hard-cap',
  'slow-queue',
  'payg-api',
  'topup-credits',
  'unknown',
]);
export type OveragePolicy = z.infer<typeof OveragePolicySchema>;

export const QuotaWindowSchema = z.enum(['5h', 'daily', 'weekly', 'monthly']);
export type QuotaWindow = z.infer<typeof QuotaWindowSchema>;

export const QuotaUnitSchema = z.enum(['requests', 'tokens', 'credits', 'usd', 'energy_kwh']);
export type QuotaUnit = z.infer<typeof QuotaUnitSchema>;

export const QuotaBasisSchema = z.enum(['published', 'estimated']);
export type QuotaBasis = z.infer<typeof QuotaBasisSchema>;

export const PlanQuotaWindowSchema = z.object({
  window: QuotaWindowSchema,
  limit: z.number().positive(),
  unit: QuotaUnitSchema,
  basis: QuotaBasisSchema,
  shared: z.boolean().optional(),
  sourceUrl: FirstPartyUrlSchema.nullable().optional(),
  note: z.string().nullable().optional(),
});
export type PlanQuotaWindow = z.infer<typeof PlanQuotaWindowSchema>;

export const PriceHistoryDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD 형식이어야 합니다.');

export const PriceHistoryEntrySchema = z
  .object({
    from: PriceHistoryDateSchema,
    to: PriceHistoryDateSchema.nullable(),
    inputPer1M: z.number().min(0).nullable().optional(),
    outputPer1M: z.number().min(0).nullable().optional(),
    cachedInputPer1M: z.number().min(0).nullable().optional(),
    cacheWriteInputPer1M: z.number().min(0).nullable().optional(),
    monthlyPriceUsd: z.number().min(0).nullable().optional(),
    annualMonthlyPriceUsd: z.number().min(0).nullable().optional(),
    note: z.string().min(1).nullable().optional(),
    sourceUrl: FirstPartyUrlSchema.nullable().optional(),
  })
  .superRefine((entry, ctx) => {
    if (entry.to !== null && entry.to < entry.from) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: 'priceHistory.to는 from보다 빠를 수 없습니다.',
      });
    }
    if (entry.to !== null && entry.to === entry.from) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: 'priceHistory 구간은 반열린 구간 [from, to)이므로 to가 from과 같을 수 없습니다.',
      });
    }
  });
export type PriceHistoryEntry = z.infer<typeof PriceHistoryEntrySchema>;

const MAX_PRICE_HISTORY_DATE = '9999-12-31';

export const PriceHistoryListSchema = z
  .array(PriceHistoryEntrySchema)
  .max(64)
  .superRefine((entries, ctx) => {
    const sorted = entries
      .map((entry, index) => ({ entry, index }))
      .sort((a, b) => (a.entry.from < b.entry.from ? -1 : a.entry.from > b.entry.from ? 1 : a.index - b.index));
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1].entry;
      const curr = sorted[i].entry;
      const prevEnd = prev.to ?? MAX_PRICE_HISTORY_DATE;
      if (prevEnd > curr.from) {
        ctx.addIssue({
          code: 'custom',
          path: [sorted[i].index, 'from'],
          message: `priceHistory 반열린 구간이 겹칩니다 ([${prev.from}, ${prev.to ?? '∞'})와 [${curr.from}, ${curr.to ?? '∞'})).`,
        });
      }
    }
  });

export const QuantizationTypeSchema = z.enum([
  'native',
  'bf16',
  'fp16',
  'fp8',
  'int8',
  'fp4',
  'int4',
  'unknown',
]);
export type QuantizationType = z.infer<typeof QuantizationTypeSchema>;

export const EndpointRouterSchema = z.enum([
  'official',
  'openrouter',
  'direct_serverless',
]);
export type EndpointRouter = z.infer<typeof EndpointRouterSchema>;

export const EffortLevelSchema = z.enum([
  'none',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);
export type EffortLevel = z.infer<typeof EffortLevelSchema>;

export const MeteringTypeSchema = z.enum([
  '5h_rolling',
  'weekly_cap',
  'monthly_credit_pool',
  'rate_limited_unlimited',
]);
export type MeteringType = z.infer<typeof MeteringTypeSchema>;

export const LimitRiskLevelSchema = z.enum(['low', 'medium', 'high']);
export type LimitRiskLevel = z.infer<typeof LimitRiskLevelSchema>;

export const MeasurementTypeSchema = z.enum([
  'official',
  'measured',
  'community',
  'estimated',
]);
export type MeasurementType = z.infer<typeof MeasurementTypeSchema>;

export const PlanLimitRiskBaseSchema = z.object({
  steady: LimitRiskLevelSchema,
  bursty: LimitRiskLevelSchema,
});
export type PlanLimitRiskBase = z.infer<typeof PlanLimitRiskBaseSchema>;

export const PlanPerksSchema = z.object({
  apiCreditRebateUsd: z.number().min(0).optional(),
  storageTb: z.number().min(0).optional(),
  storageValuationUsdPerTb: z.number().min(0).optional(),
  includesCodingAgent: z.boolean().optional(),
  notes: z.array(z.string().min(1)).optional(),
});
export type PlanPerks = z.infer<typeof PlanPerksSchema>;

export const PlanRegionalPriceSchema = z.object({
  webUsd: z.number().min(0).optional(),
  appStoreUsd: z.number().min(0).optional(),
  localCurrency: z.string().min(3).max(4).optional(),
  localAmount: z.number().min(0).optional(),
});
export type PlanRegionalPrice = z.infer<typeof PlanRegionalPriceSchema>;

export const ModelEffortBenchmarkSchema = z.object({
  effort: EffortLevelSchema,
  overallScore: z.number().min(0).max(100).optional(),
  codingScore: z.number().min(0).max(100).optional(),
  reasoningScore: z.number().min(0).max(100).optional(),
  agentScore: z.number().min(0).max(100).optional(),
  taskCostUsd: z.number().min(0).nullable().optional(),
  reasoningTokenMultiplier: z.number().min(1).default(1),
  avgTimePerTaskMin: z.number().min(0).optional(),
  isScoreConfirmed: z.boolean(),
});
export type ModelEffortBenchmark = z.infer<typeof ModelEffortBenchmarkSchema>;

export const FxRatesSchema = z.object({
  base: z.literal('USD'),
  rates: z.record(z.string(), z.number().positive()),
  updatedAt: IsoDateTimeSchema,
  source: z.string().min(1),
});
export type FxRates = z.infer<typeof FxRatesSchema>;

export const ChangelogEntrySchema = z.object({
  id: z.string().min(1),
  date: PriceHistoryDateSchema,
  detectedAt: IsoDateTimeSchema,
  category: z.enum(['official-price', 'router-street', 'plan', 'new-model', 'endpoint']),
  targetType: z.enum(['model', 'plan', 'endpoint']),
  targetId: z.string().min(1),
  title: z.string().min(1),
  summary: z.string().min(1),
  deltaPct: z.number().nullable().optional(),
  sourceUrl: z.string().url().optional(),
});
export type ChangelogEntry = z.infer<typeof ChangelogEntrySchema>;

export const ModelAliasEntrySchema = z.object({
  canonicalId: z.string().min(1),
  openrouter: z.array(z.string().min(1)).optional(),
  litellm: z.array(z.string().min(1)).optional(),
  genaiPrices: z.array(z.string().min(1)).optional(),
});
export type ModelAliasEntry = z.infer<typeof ModelAliasEntrySchema>;

export const PlanSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    vendor: z.string().min(1),
    name: z.string().min(1),
    category: PlanCategorySchema,
    priceTier: PriceTierSchema,
    monthlyPriceUsd: z.number().min(0),
    annualMonthlyPriceUsd: z.number().min(0).nullable(),
    quotaType: QuotaTypeSchema,
    quotaSummary: z.string().min(1).nullable(),
    quotaWindows: z.array(PlanQuotaWindowSchema).max(16).optional(),
    sharedQuota: z.boolean().optional(),
    overagePolicy: OveragePolicySchema,
    monthlyCreditAllowanceUsd: z.number().min(0).nullable().default(null),
    overageCreditMultiplier: z.number().min(0).nullable().default(null),
    promotionPriceUsd: z.number().min(0).nullable().optional(),
    promotionEndsAt: PriceHistoryDateSchema.nullable().optional(),
    listPriceUsd: z.number().min(0).nullable().optional(),
    priceHistory: PriceHistoryListSchema.optional(),
    meteringType: MeteringTypeSchema.optional(),
    limitRiskBase: PlanLimitRiskBaseSchema.optional(),
    apiValueMultiplier: z.number().min(0).nullable().optional(),
    valueMeasurementType: MeasurementTypeSchema.optional(),
    perks: PlanPerksSchema.optional(),
    regionalPrices: z.record(z.string(), PlanRegionalPriceSchema).optional(),
    includedModelIds: z.array(z.string().min(1)).min(1),
    bestForTasks: z.array(z.string().min(1)).min(1),
    status: RecordStatusSchema,
    cautionReason: z.string().nullable(),
    sourceUrls: z.array(FirstPartyUrlSchema).min(1),
    lastVerifiedAt: IsoDateTimeSchema,
  })
  .superRefine((plan, ctx) => {
    const issue = (path: string[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });
    // 무료 플랜은 월 요금이 확정 0이어야 한다
    if (plan.priceTier === 'free' && plan.monthlyPriceUsd !== 0) {
      issue(['monthlyPriceUsd'], 'priceTier=free 인데 monthlyPriceUsd가 0이 아닙니다.');
    }
    // 무료 플랜은 연간 월환산 요금도 null 또는 0이어야 한다
    if (
      plan.priceTier === 'free' &&
      plan.annualMonthlyPriceUsd !== null &&
      plan.annualMonthlyPriceUsd !== 0
    ) {
      issue(
        ['annualMonthlyPriceUsd'],
        'priceTier=free 인데 annualMonthlyPriceUsd가 null 또는 0이 아닙니다.'
      );
    }
    // 주의/종료 상태는 사유가 필수
    if (plan.status !== 'active' && !plan.cautionReason) {
      issue(['cautionReason'], 'status가 active가 아닌데 cautionReason이 없습니다.');
    }
    // quotaSummary가 있으면 quotaType이 undisclosed이면 안 된다 (공개 한도 요약이 있으면 유형도 공개)
    if (plan.quotaSummary !== null && plan.quotaType === 'undisclosed') {
      issue(['quotaType'], 'quotaSummary가 있는데 quotaType=undisclosed 입니다.');
    }
    if (plan.monthlyCreditAllowanceUsd !== null && plan.quotaType === 'undisclosed') {
      issue(['quotaType'], 'monthlyCreditAllowanceUsd가 있는데 quotaType=undisclosed 입니다.');
    }
    if (plan.quotaWindows !== undefined && plan.quotaWindows.length > 0) {
      const seen = new Set<string>();
      for (const win of plan.quotaWindows) {
        const key = `${win.window}:${win.unit}`;
        if (seen.has(key)) {
          issue(['quotaWindows'], `quotaWindows에 중복된 창/단위(${key})가 있습니다.`);
        }
        seen.add(key);
      }
    }
    if (
      plan.promotionPriceUsd != null &&
      plan.listPriceUsd != null &&
      plan.promotionPriceUsd > plan.listPriceUsd
    ) {
      issue(['promotionPriceUsd'], 'promotionPriceUsd는 listPriceUsd를 초과할 수 없습니다.');
    }
  });
export type Plan = z.infer<typeof PlanSchema>;

export const ModelModalitySchema = z.enum(['text', 'audio', 'image', 'video']);
export type ModelModality = z.infer<typeof ModelModalitySchema>;

export const BenchmarkSourceIdSchema = z.enum([
  'epoch-ai',
  'artificial-analysis',
  'swebench',
  'livebench',
  'arena',
  'first-party-card',
]);
export type BenchmarkSourceId = z.infer<typeof BenchmarkSourceIdSchema>;

export const BenchmarkMetricProvenanceSchema = z.object({
  source: BenchmarkSourceIdSchema,
  sourceUrl: FirstPartyUrlSchema,
  verifiedAt: IsoDateTimeSchema,
});
export type BenchmarkMetricProvenance = z.infer<typeof BenchmarkMetricProvenanceSchema>;

export const ModelBenchmarkProvenanceSchema = z.object({
  general: BenchmarkMetricProvenanceSchema.nullable().optional(),
  coding: BenchmarkMetricProvenanceSchema.nullable().optional(),
  reasoning: BenchmarkMetricProvenanceSchema.nullable().optional(),
});
export type ModelBenchmarkProvenance = z.infer<typeof ModelBenchmarkProvenanceSchema>;

export const ModelBenchmarksSchema = z.object({
  general: z.number().min(0).max(100).nullable(),
  coding: z.number().min(0).max(100).nullable(),
  reasoning: z.number().min(0).max(100).nullable(),
  sourceUrl: FirstPartyUrlSchema.nullable(),
  provenance: ModelBenchmarkProvenanceSchema.optional(),
});
export type ModelBenchmarks = z.infer<typeof ModelBenchmarksSchema>;

export const ModelPerformanceTierSchema = z.enum([
  'frontier',
  'balanced',
  'economy',
]);
export type ModelPerformanceTier = z.infer<typeof ModelPerformanceTierSchema>;

export const PricingProvenanceTierSchema = z.enum([
  'first-party-doc',
  'multi-catalog',
  'single-catalog',
  'static-seed',
]);
export type PricingProvenanceTier = z.infer<typeof PricingProvenanceTierSchema>;

export const PricingSourceUrlSchema = z
  .string()
  .url('유효한 HTTPS URL이어야 합니다.')
  .refine((raw) => {
    try {
      return new URL(raw).protocol === 'https:';
    } catch {
      return false;
    }
  }, 'HTTPS URL만 허용됩니다.');

export const PricingProvenanceSchema = z
  .object({
    tier: PricingProvenanceTierSchema,
    sources: z.array(z.string().min(1)).min(1),
    pricingSourceUrl: PricingSourceUrlSchema.nullable(),
    verifiedAt: IsoDateTimeSchema,
  })
  .superRefine((prov, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });
    if (prov.tier === 'first-party-doc') {
      if (!prov.pricingSourceUrl || !isFirstPartyUrl(prov.pricingSourceUrl)) {
        issue(
          ['pricingSourceUrl'],
          'first-party-doc 티어는 1차 공식 도메인의 pricingSourceUrl이 필수입니다.'
        );
      }
    }
    if (prov.tier === 'multi-catalog' && prov.sources.length < 2) {
      issue(
        ['sources'],
        'multi-catalog 티어는 최소 2개 이상의 카탈로그 출처가 필요합니다.'
      );
    }
    if (
      (prov.tier === 'multi-catalog' || prov.tier === 'single-catalog') &&
      !prov.pricingSourceUrl
    ) {
      issue(
        ['pricingSourceUrl'],
        `${prov.tier} 티어는 실제 단가 출처 pricingSourceUrl이 필수입니다.`
      );
    }
  });
export type PricingProvenance = z.infer<typeof PricingProvenanceSchema>;

export const NativePricingUnitSchema = z.enum([
  'per_1m_tokens',
  'per_audio_minute',
  'per_image',
  'per_video_second',
]);
export type NativePricingUnit = z.infer<typeof NativePricingUnitSchema>;

export const NativePricingSchema = z.object({
  unit: NativePricingUnitSchema,
  rateUsd: z.number().min(0).nullable(),
  tierQualifier: z.string().min(1).nullable().optional(),
  sourceUrl: FirstPartyUrlSchema.nullable().optional(),
});
export type NativePricing = z.infer<typeof NativePricingSchema>;

export const OffPeakScheduleWindowSchema = z
  .object({
    daysOfWeek: z.array(z.number().int().min(0).max(6)).min(1),
    startMinuteUtc: z.number().int().min(0).max(1439),
    endMinuteUtc: z.number().int().min(1).max(1440),
  })
  .superRefine((win, ctx) => {
    if (win.startMinuteUtc === win.endMinuteUtc) {
      ctx.addIssue({
        code: 'custom',
        path: ['endMinuteUtc'],
        message: 'startMinuteUtc와 endMinuteUtc는 같을 수 없습니다.',
      });
    }
    if (new Set(win.daysOfWeek).size !== win.daysOfWeek.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['daysOfWeek'],
        message: 'daysOfWeek에 중복된 요일이 포함되어 있습니다.',
      });
    }
  });
export type OffPeakScheduleWindow = z.infer<typeof OffPeakScheduleWindowSchema>;

export const OffPeakPricingSchema = z.object({
  inputPer1M: z.number().min(0).nullable(),
  outputPer1M: z.number().min(0).nullable(),
  cachedInputPer1M: z.number().min(0).nullable().default(null),
  windowUtc: z.string().min(1),
  discountPercent: z.number().min(0).max(100).nullable().default(null),
  scheduleUtc: z.array(OffPeakScheduleWindowSchema).min(1).optional(),
});
export type OffPeakPricing = z.infer<typeof OffPeakPricingSchema>;

export const ServiceTierPricingSchema = z.object({
  tier: z.string().min(1),
  inputPer1M: z.number().min(0).nullable(),
  cachedInputPer1M: z.number().min(0).nullable().default(null),
  outputPer1M: z.number().min(0).nullable(),
  note: z.string().nullable().optional(),
});
export type ServiceTierPricing = z.infer<typeof ServiceTierPricingSchema>;

export const CacheWriteTtlSchema = z.object({
  ttl: z.string().min(1),
  pricePer1M: z.number().min(0),
});
export type CacheWriteTtl = z.infer<typeof CacheWriteTtlSchema>;

export const OfficialPricingSchema = z.object({
  inputPer1M: z.number().min(0).nullable(),
  outputPer1M: z.number().min(0).nullable(),
  cachedInputPer1M: z.number().min(0).nullable(),
  cacheWriteInputPer1M: z.number().min(0).nullable().default(null),
  longContextThreshold: z.number().min(0).nullable(),
  longContextInputPer1M: z.number().min(0).nullable().default(null),
  longContextCachedInputPer1M: z.number().min(0).nullable().default(null),
  longContextCacheWriteInputPer1M: z.number().min(0).nullable().default(null),
  longContextOutputPer1M: z.number().min(0).nullable().default(null),
  batchDiscountPercent: z.number().min(0).max(100).nullable(),
  unitNote: z.string().superRefine(validateCurrencyProse).nullable(),
  nativePricing: NativePricingSchema.nullable().optional(),
  offPeakPricing: OffPeakPricingSchema.nullable().optional(),
  serviceTiers: z.array(ServiceTierPricingSchema).max(16).optional(),
  cacheWriteByTtl: z.array(CacheWriteTtlSchema).max(16).optional(),
  cacheStoragePerHourUsd: z.number().min(0).nullable().optional(),
});
export type OfficialPricing = z.infer<typeof OfficialPricingSchema>;

export const ModelHostPricingSchema = z.object({
  hostId: z.string().regex(/^[a-z0-9.-]+$/),
  hostName: z.string().min(1),
  hostType: z.enum(['first-party', 'cloud', 'gateway', 'reseller']),
  available: z.boolean().default(true),
  router: EndpointRouterSchema.optional(),
  provider: z.string().min(1).optional(),
  inputPer1M: z.number().min(0).nullable(),
  cachedInputPer1M: z.number().min(0).nullable().default(null),
  cacheWriteInputPer1M: z.number().min(0).nullable().optional(),
  outputPer1M: z.number().min(0).nullable(),
  perRequestFeeUsd: z.number().min(0).optional(),
  platformFeePct: z.number().min(0).max(100).optional(),
  zdr: z.boolean().optional(),
  quantization: QuantizationTypeSchema.optional(),
  isFreeTier: z.boolean().optional(),
  freeRateLimitNote: z.string().optional(),
  contextWindow: z.number().int().positive().nullable().optional(),
  maxOutputTokens: z.number().int().positive().nullable().optional(),
  tps: z.number().min(0).nullable().optional(),
  ttftMs: z.number().min(0).nullable().optional(),
  uptimePct: z.number().min(0).max(100).nullable().optional(),
  provenanceTier: z
    .enum(['first-party-doc', 'multi-catalog', 'single-catalog', 'static-seed', 'host-catalog'])
    .optional(),
  pricingSourceUrl: PricingSourceUrlSchema.nullable().optional(),
  verifiedAt: IsoDateTimeSchema,
});
export type ModelHostPricing = z.infer<typeof ModelHostPricingSchema>;

export const EmpiricalProfileSchema = z.object({
  source: z.enum(['artificial-analysis', 'measured']),
  taskCostUsd: z.number().min(0).nullable(),
  outputTokensPerTask: z.number().min(0).nullable().default(null),
  outputSpeedTps: z.number().min(0).nullable().default(null),
  timeToFirstAnswerTokenSec: z.number().min(0).nullable().default(null),
  avgTimePerTaskMin: z.number().min(0).nullable().optional(),
  aaInputPer1M: z.number().min(0).nullable().optional(),
  aaCachedInputPer1M: z.number().min(0).nullable().optional(),
  aaOutputPer1M: z.number().min(0).nullable().optional(),
  measuredAt: IsoDateTimeSchema,
  sourceUrl: PricingSourceUrlSchema.nullable(),
});
export type EmpiricalProfile = z.infer<typeof EmpiricalProfileSchema>;

export function isFreeApiModelId(apiModelId: string): boolean {
  return /:free$/i.test(apiModelId);
}

const UNSAFE_API_MODEL_ID_RE = /[\x00-\x1f\x7f\u0085\u2028\u2029\s]/;

export const ApiModelIdSchema = z
  .string()
  .min(1)
  .refine((value) => !UNSAFE_API_MODEL_ID_RE.test(value), {
    message: 'apiModelId must not contain control characters or whitespace.',
  });

export const ModelProviderSchema = z.enum(CANONICAL_MODEL_PROVIDERS);

export const ModelSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9.-]+$/),
    apiModelId: ApiModelIdSchema,
    name: z.string().min(1),
    provider: ModelProviderSchema,
    modality: ModelModalitySchema,
    status: RecordStatusSchema,
    performanceTier: ModelPerformanceTierSchema,
    isReasoning: z.boolean(),
    benchmarks: ModelBenchmarksSchema,
    contextWindow: z.number().int().positive().nullable(),
    maxOutputTokens: z.number().int().positive().nullable(),
    officialPricing: OfficialPricingSchema,
    pricingProvenance: PricingProvenanceSchema,
    highlights: z.array(z.string().min(1)).min(1),
    summary: z.string().min(1),
    // 감사에서 카탈로그 미발견 시 채워지는 사유 (기존 데이터 호환을 위해 default null)
    cautionReason: z.string().nullable().default(null),
    sourceUrls: z.array(FirstPartyUrlSchema).min(1),
    lastVerifiedAt: IsoDateTimeSchema,
    firstSeenAt: IsoDateTimeSchema.optional(),
    empiricalProfile: EmpiricalProfileSchema.nullable().optional(),
    hosts: z.array(ModelHostPricingSchema).max(64).optional(),
    priceHistory: PriceHistoryListSchema.optional(),
    openWeights: z.boolean().optional(),
    knowledgeCutoff: z.string().min(1).optional(),
    effortBenchmarks: z.array(ModelEffortBenchmarkSchema).max(16).optional(),
    selfHostEstMonthlyUsd: z.number().min(0).nullable().optional(),
  })
  .superRefine((model, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });
    if (model.status !== 'active' && !model.cautionReason) {
      issue(['cautionReason'], 'status가 active가 아닌데 cautionReason이 없습니다.');
    }
    // :free 변형 모델은 0보다 큰 유료 단가를 가질 수 없다 (null 미공개 또는 0만 허용)
    if (isFreeApiModelId(model.apiModelId)) {
      const {
        inputPer1M,
        outputPer1M,
        cachedInputPer1M,
        cacheWriteInputPer1M,
        longContextCacheWriteInputPer1M,
      } = model.officialPricing;
      if (inputPer1M !== null && inputPer1M > 0) {
        issue(['officialPricing', 'inputPer1M'], ':free 변형 모델인데 officialPricing.inputPer1M이 0보다 큽니다.');
      }
      if (outputPer1M !== null && outputPer1M > 0) {
        issue(['officialPricing', 'outputPer1M'], ':free 변형 모델인데 officialPricing.outputPer1M이 0보다 큽니다.');
      }
      if (cachedInputPer1M !== null && cachedInputPer1M > 0) {
        issue(['officialPricing', 'cachedInputPer1M'], ':free 변형 모델인데 officialPricing.cachedInputPer1M이 0보다 큽니다.');
      }
      if (cacheWriteInputPer1M !== null && cacheWriteInputPer1M > 0) {
        issue(['officialPricing', 'cacheWriteInputPer1M'], ':free 변형 모델인데 officialPricing.cacheWriteInputPer1M이 0보다 큽니다.');
      }
      if (longContextCacheWriteInputPer1M !== null && longContextCacheWriteInputPer1M > 0) {
        issue(['officialPricing', 'longContextCacheWriteInputPer1M'], ':free 변형 모델인데 officialPricing.longContextCacheWriteInputPer1M이 0보다 큽니다.');
      }
    }
    // 장문 컨텍스트 할증 기준이 있는 모델은 컨텍스트 윈도우가 공개돼 있어야 한다
    if (model.officialPricing.longContextThreshold !== null && model.contextWindow === null) {
      issue(['officialPricing', 'longContextThreshold'], 'longContextThreshold가 있는데 contextWindow가 null 입니다.');
    }
    // 네이티브 단위 단가가 지정된 경우 모달리티와 과금 단위가 일치해야 한다
    const np = model.officialPricing.nativePricing;
    if (np) {
      const expectedUnitByModality: Record<ModelModality, NativePricingUnit> = {
        text: 'per_1m_tokens',
        audio: 'per_audio_minute',
        image: 'per_image',
        video: 'per_video_second',
      };
      const expected = expectedUnitByModality[model.modality];
      if (np.unit !== expected) {
        issue(
          ['officialPricing', 'nativePricing', 'unit'],
          `modality=${model.modality} 모델의 nativePricing.unit은 ${expected}이어야 합니다.`
        );
      }
    }
    // 장문 컨텍스트 초과 단가가 있으면 longContextThreshold도 함께 공개돼 있어야 한다
    if (
      model.officialPricing.longContextThreshold === null &&
      (model.officialPricing.longContextInputPer1M !== null ||
        model.officialPricing.longContextCachedInputPer1M !== null ||
        model.officialPricing.longContextCacheWriteInputPer1M !== null ||
        model.officialPricing.longContextOutputPer1M !== null)
    ) {
      issue(
        ['officialPricing', 'longContextThreshold'],
        '장문 컨텍스트 단가가 있는데 longContextThreshold가 null 입니다.'
      );
    }
    // 오프피크 이중 요금제 불변조건 검증
    const offPeak = model.officialPricing.offPeakPricing;
    if (offPeak) {
      if (offPeak.inputPer1M === null && offPeak.outputPer1M === null) {
        issue(
          ['officialPricing', 'offPeakPricing'],
          'offPeakPricing이 지정된 경우 inputPer1M 또는 outputPer1M 중 하나 이상이 필요합니다.'
        );
      }
      if (isFreeApiModelId(model.apiModelId)) {
        if (offPeak.inputPer1M !== null && offPeak.inputPer1M > 0) {
          issue(
            ['officialPricing', 'offPeakPricing', 'inputPer1M'],
            ':free 변형 모델인데 offPeakPricing.inputPer1M이 0보다 큽니다.'
          );
        }
        if (offPeak.outputPer1M !== null && offPeak.outputPer1M > 0) {
          issue(
            ['officialPricing', 'offPeakPricing', 'outputPer1M'],
            ':free 변형 모델인데 offPeakPricing.outputPer1M이 0보다 큽니다.'
          );
        }
        if (offPeak.cachedInputPer1M !== null && offPeak.cachedInputPer1M > 0) {
          issue(
            ['officialPricing', 'offPeakPricing', 'cachedInputPer1M'],
            ':free 변형 모델인데 offPeakPricing.cachedInputPer1M이 0보다 큽니다.'
          );
        }
      }
      if (
        offPeak.inputPer1M !== null &&
        model.officialPricing.inputPer1M !== null &&
        offPeak.inputPer1M > model.officialPricing.inputPer1M
      ) {
        issue(
          ['officialPricing', 'offPeakPricing', 'inputPer1M'],
          'offPeakPricing.inputPer1M은 기본(peak) inputPer1M을 초과할 수 없습니다.'
        );
      }
      if (
        offPeak.outputPer1M !== null &&
        model.officialPricing.outputPer1M !== null &&
        offPeak.outputPer1M > model.officialPricing.outputPer1M
      ) {
        issue(
          ['officialPricing', 'offPeakPricing', 'outputPer1M'],
          'offPeakPricing.outputPer1M은 기본(peak) outputPer1M을 초과할 수 없습니다.'
        );
      }
      if (offPeak.discountPercent !== null) {
        if (
          offPeak.inputPer1M !== null &&
          model.officialPricing.inputPer1M !== null &&
          model.officialPricing.inputPer1M > 0
        ) {
          const impliedInputDiscount =
            ((model.officialPricing.inputPer1M - offPeak.inputPer1M) /
              model.officialPricing.inputPer1M) *
            100;
          if (Math.abs(offPeak.discountPercent - impliedInputDiscount) > 1) {
            issue(
              ['officialPricing', 'offPeakPricing', 'discountPercent'],
              `offPeakPricing.discountPercent(${offPeak.discountPercent}%)가 입력 단가 할인율(${impliedInputDiscount.toFixed(1)}%)과 1%p 이상 불일치합니다.`
            );
          }
        }
        if (
          offPeak.outputPer1M !== null &&
          model.officialPricing.outputPer1M !== null &&
          model.officialPricing.outputPer1M > 0
        ) {
          const impliedOutputDiscount =
            ((model.officialPricing.outputPer1M - offPeak.outputPer1M) /
              model.officialPricing.outputPer1M) *
            100;
          if (Math.abs(offPeak.discountPercent - impliedOutputDiscount) > 1) {
            issue(
              ['officialPricing', 'offPeakPricing', 'discountPercent'],
              `offPeakPricing.discountPercent(${offPeak.discountPercent}%)가 출력 단가 할인율(${impliedOutputDiscount.toFixed(1)}%)과 1%p 이상 불일치합니다.`
            );
          }
        }
      }
    }
    // 공식 단가가 모두 null(미공개)인 모델은 검증된 단가 출처 티어를 가질 수 없다 (명시적 0 단가는 허용)
    const hasNumericPrice =
      model.officialPricing.inputPer1M !== null ||
      model.officialPricing.outputPer1M !== null ||
      model.officialPricing.cachedInputPer1M !== null ||
      (model.officialPricing.nativePricing != null &&
        model.officialPricing.nativePricing.rateUsd !== null);
    if (!hasNumericPrice && model.pricingProvenance.tier !== 'static-seed') {
      issue(
        ['pricingProvenance', 'tier'],
        `공식 단가가 모두 미공개(null)인데 pricingProvenance.tier가 ${model.pricingProvenance.tier}입니다. 미공개 단가는 static-seed만 허용됩니다.`
      );
    }
  });
export type Model = z.infer<typeof ModelSchema>;

export const TaskPresetSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    label: z.string().min(1),
    description: z.string().nullable(),
    inputTokens: z.number().int().min(0).default(0),
    cachedInputTokens: z.number().int().min(0).default(0),
    outputTokens: z.number().int().min(0).default(0),
    turnsPerRun: z.number().int().min(1).optional(),
    contextGrowthPerTurn: z.number().int().min(0).optional(),
    cacheWriteTokens: z.number().int().min(0).optional(),
    reasoningTokenMultiplier: z.number().min(1).optional(),
    audioMinutes: z.number().positive().nullable().optional(),
    imageCount: z.number().int().positive().nullable().optional(),
    videoSeconds: z.number().positive().nullable().optional(),
    runsPerMonthLight: z.number().int().positive(),
    runsPerMonthHeavy: z.number().int().positive(),
    modality: ModelModalitySchema,
  })
  .superRefine((preset, ctx) => {
    const issue = (path: string[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });
    if (preset.modality === 'text') {
      if (preset.inputTokens <= 0) {
        issue(['inputTokens'], 'text 프리셋은 inputTokens가 양수여야 합니다.');
      }
      if (preset.outputTokens <= 0) {
        issue(['outputTokens'], 'text 프리셋은 outputTokens가 양수여야 합니다.');
      }
    } else if (preset.modality === 'audio') {
      if (preset.audioMinutes == null || preset.audioMinutes <= 0) {
        issue(['audioMinutes'], 'audio 프리셋은 audioMinutes가 양수여야 합니다.');
      }
    } else if (preset.modality === 'image') {
      if (preset.imageCount == null || preset.imageCount <= 0) {
        issue(['imageCount'], 'image 프리셋은 imageCount가 양수여야 합니다.');
      }
    } else if (preset.modality === 'video') {
      if (preset.videoSeconds == null || preset.videoSeconds <= 0) {
        issue(['videoSeconds'], 'video 프리셋은 videoSeconds가 양수여야 합니다.');
      }
    }
  });
export type TaskPreset = z.infer<typeof TaskPresetSchema>;

export const BriefingTypeSchema = z.enum([
  'price-drop',
  'price-increase',
  'new-model',
  'plan-price-change',
  'quota-change',
  'deprecation',
  'promotion-start',
  'promotion-end',
]);
export type BriefingType = z.infer<typeof BriefingTypeSchema>;

export const BriefingSeveritySchema = z.enum(['signal', 'info', 'caution']);
export type BriefingSeverity = z.infer<typeof BriefingSeveritySchema>;

export const StructuredPriceRatesSchema = z.object({
  inputPer1M: z.number().min(0).nullable(),
  cachedInputPer1M: z.number().min(0).nullable(),
  outputPer1M: z.number().min(0).nullable(),
});
export type StructuredPriceRates = z.infer<typeof StructuredPriceRatesSchema>;

export const StructuredPriceDeltaPercentSchema = z.object({
  input: z.number().nullable(),
  cachedInput: z.number().nullable(),
  output: z.number().nullable(),
});
export type StructuredPriceDeltaPercent = z.infer<typeof StructuredPriceDeltaPercentSchema>;

export const StructuredPriceChangeSchema = z.object({
  modelId: z.string().min(1),
  currency: z.literal('USD').default('USD'),
  unit: NativePricingUnitSchema.default('per_1m_tokens'),
  before: StructuredPriceRatesSchema,
  after: StructuredPriceRatesSchema,
  deltaPercent: StructuredPriceDeltaPercentSchema,
});
export type StructuredPriceChange = z.infer<typeof StructuredPriceChangeSchema>;

export const PresetImpactSchema = z.object({
  presetId: z.string().min(1),
  costDeltaPercent: z.number().nullable(),
  previousParetoLeader: z.string().min(1).nullable(),
  newParetoLeader: z.string().min(1).nullable(),
  paretoLeaderChanged: z.boolean(),
});
export type PresetImpact = z.infer<typeof PresetImpactSchema>;

export const BriefingDeltaSchema = z.object({
  label: z.string().min(1),
  before: z.string().superRefine(validateCurrencyProse).nullable(),
  after: z.string().min(1).superRefine(validateCurrencyProse),
  priceChanges: z.array(StructuredPriceChangeSchema).optional(),
  presetImpacts: z.array(PresetImpactSchema).optional(),
});
export type BriefingDelta = z.infer<typeof BriefingDeltaSchema>;

export const BriefingSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  detectedAt: IsoDateTimeSchema,
  type: BriefingTypeSchema,
  severity: BriefingSeveritySchema,
  title: z.string().min(1),
  summary: z.string().min(1).superRefine(validateCurrencyProse),
  relatedPlanIds: z.array(z.string()),
  relatedModelIds: z.array(z.string()),
  metricsDelta: BriefingDeltaSchema.nullable(),
  verifiedBy: z.enum(['tier1-api', 'tier2-llm-doc', 'seed-audit']),
  sourceUrls: z.array(FirstPartyUrlSchema).min(1),
});
export type Briefing = z.infer<typeof BriefingSchema>;

export const ChangeEventSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  detectedAt: IsoDateTimeSchema,
  type: BriefingTypeSchema,
  severity: BriefingSeveritySchema,
  title: z.string().min(1),
  summary: z.string().min(1),
  relatedModelIds: z.array(z.string()),
  relatedPlanIds: z.array(z.string()),
  verifiedBy: z.enum(['tier1-api', 'tier2-llm-doc', 'seed-audit']),
  sourceUrls: z.array(FirstPartyUrlSchema).min(1),
  priceChanges: z.array(StructuredPriceChangeSchema),
  presetImpacts: z.array(PresetImpactSchema),
});
export type ChangeEvent = z.infer<typeof ChangeEventSchema>;

export const ChangesDataSchema = z.object({
  changes: z.array(ChangeEventSchema),
});
export type ChangesData = z.infer<typeof ChangesDataSchema>;

export const CorrectionEntrySchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  date: PriceHistoryDateSchema,
  detectedAt: IsoDateTimeSchema,
  targetType: z.enum(['model', 'plan']),
  targetId: z.string().min(1),
  field: z.string().min(1),
  reportedValue: z.string().min(1),
  officialValue: z.string().min(1),
  sourceUrl: FirstPartyUrlSchema,
  status: z.enum(['open', 'resolved']),
  resolutionNote: z.string().min(1).nullable().optional(),
  resolvedAt: IsoDateTimeSchema.nullable().optional(),
});
export type CorrectionEntry = z.infer<typeof CorrectionEntrySchema>;

export const CorrectionsDatasetSchema = z.array(CorrectionEntrySchema);
export type CorrectionsDataset = z.infer<typeof CorrectionsDatasetSchema>;

export const PlansDatasetSchema = z.array(PlanSchema).min(1);
export const ModelsDatasetSchema = z.array(ModelSchema).min(1);
export const BriefingsDatasetSchema = z.array(BriefingSchema).min(1);
export const TaskPresetsDatasetSchema = z.array(TaskPresetSchema).min(5);

/**
 * Tier 2 LLM Structured Output 추출 스키마 (구독 요금제 원장 전용)
 * 확인되지 않은 수치는 반드시 null 반환
 */
export const PlanDocExtractionSchema = z.object({
  monthlyPriceUsd: z.number().min(0).nullable(),
  annualMonthlyPriceUsd: z.number().min(0).nullable(),
  quotaSummary: z.string().nullable(),
  overagePolicy: OveragePolicySchema.nullable(),
  monthlyCreditAllowanceUsd: z.number().min(0).nullable().default(null),
  overageCreditMultiplier: z.number().min(0).nullable().default(null),
  isDeprecatedOrRetired: z.boolean(),
  evidenceQuote: z.string().nullable(),
});
export type PlanDocExtraction = z.infer<typeof PlanDocExtractionSchema>;

/**
 * 클라이언트 측 제약 최적화 및 2-티어 라우팅 정책 JSON 스키마 (v1.0.0)
 */
export const OptimizationObjectiveSchema = z.enum([
  'min-cost',
  'max-quality',
  'composite',
]);
export type OptimizationObjective = z.infer<typeof OptimizationObjectiveSchema>;

export const BenchmarkMetricSchema = z.enum(['coding', 'reasoning', 'general']);
export type BenchmarkMetric = z.infer<typeof BenchmarkMetricSchema>;

export const RoutingPolicyEndpointSchema = z.object({
  modelId: z.string().min(1),
  apiModelId: ApiModelIdSchema,
  modelName: z.string().min(1),
  provider: z.string().min(1),
  trafficRatio: z.number().min(0).max(1),
  costPerTaskUsd: z.number().min(0),
  estimatedMonthlyUsd: z.number().min(0),
  benchmarkScore: z.number().min(0).max(100).nullable(),
  benchmarkMetric: BenchmarkMetricSchema.nullable(),
  usedGeneralFallback: z.boolean(),
});
export type RoutingPolicyEndpoint = z.infer<typeof RoutingPolicyEndpointSchema>;

export const RoutingPolicyPortfolioAllocationSchema = z.object({
  workloadId: z.string().min(1),
  presetId: z.string().min(1),
  label: z.string().min(1),
  monthlyRuns: z.number().int().positive(),
  minScore: z.number().min(0).max(100).nullable(),
  weight: z.number().positive(),
  useBatchDiscount: z.boolean(),
  endpoint: RoutingPolicyEndpointSchema,
});
export type RoutingPolicyPortfolioAllocation = z.infer<
  typeof RoutingPolicyPortfolioAllocationSchema
>;

export const RoutingPolicySchema = z
  .object({
    schemaVersion: z.literal('1.0.0'),
    generatedAt: IsoDateTimeSchema,
    workload: z.object({
      presetId: z.string().min(1),
      inputTokens: z.number().int().min(0),
      cachedInputTokens: z.number().int().min(0),
      outputTokens: z.number().int().min(0),
      cacheWriteTokens: z.number().int().min(0).optional(),
      turnsPerRun: z.number().int().min(1).optional(),
      contextGrowthPerTurn: z.number().int().min(0).optional(),
      reasoningTokenMultiplier: z.number().min(1).optional(),
      audioMinutes: z.number().positive().nullable().optional(),
      imageCount: z.number().int().positive().nullable().optional(),
      videoSeconds: z.number().positive().nullable().optional(),
      monthlyRuns: z.number().int().positive(),
      useBatchDiscount: z.boolean(),
      useOffPeakPricing: z.boolean().default(false),
    }),
    constraints: z.object({
      objective: OptimizationObjectiveSchema,
      minScore: z.number().min(0).max(100).nullable(),
      maxMonthlyBudgetUsd: z.number().min(0).nullable(),
      directBenchmarkOnly: z.boolean(),
      performanceWeight: z.number().min(0).max(1),
      costWeight: z.number().min(0).max(1),
      allowedProviders: z.array(z.string().min(1)).optional(),
      blockedProviders: z.array(z.string().min(1)).optional(),
      minProvenanceTier: PricingProvenanceTierSchema.nullable().optional(),
      excludeReasoningModels: z.boolean().optional(),
      requireDistinctFallbackProvider: z.boolean().optional(),
    }),
    mode: z.enum(['single', 'two-tier', 'portfolio']),
    primary: RoutingPolicyEndpointSchema,
    fallback: RoutingPolicyEndpointSchema.nullable(),
    portfolio: z
      .object({
        sharedMonthlyBudgetUsd: z.number().min(0).nullable(),
        totalMonthlyApiUsd: z.number().min(0),
        workloads: z.array(RoutingPolicyPortfolioAllocationSchema).min(1),
      })
      .optional(),
    summary: z.object({
      blendedCostPerTaskUsd: z.number().min(0),
      blendedMonthlyUsd: z.number().min(0),
      singleFallbackMonthlyUsd: z.number().min(0).nullable(),
      savingsUsd: z.number().nullable(),
      savingsPercent: z.number().nullable(),
    }),
  })
  .superRefine((policy, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });

    const weightSum = policy.constraints.performanceWeight + policy.constraints.costWeight;
    if (Math.abs(weightSum - 1) > 1e-4) {
      issue(['constraints', 'performanceWeight'], 'performanceWeight + costWeight must equal 1.');
    }

    if (policy.mode === 'single') {
      if (policy.fallback !== null) {
        issue(['fallback'], 'fallback must be null when mode is single.');
      }
      if (Math.abs(policy.primary.trafficRatio - 1) > 1e-4) {
        issue(['primary', 'trafficRatio'], 'primary.trafficRatio must equal 1 when mode is single.');
      }
    } else if (policy.mode === 'two-tier') {
      if (policy.fallback === null) {
        issue(['fallback'], 'fallback is required when mode is two-tier.');
      } else {
        const ratioSum = policy.primary.trafficRatio + policy.fallback.trafficRatio;
        if (Math.abs(ratioSum - 1) > 1e-4) {
          issue(['primary', 'trafficRatio'], 'primary and fallback trafficRatio must sum to 1.');
        }
        if (
          policy.constraints.requireDistinctFallbackProvider === true &&
          policy.primary.provider === policy.fallback.provider
        ) {
          issue(
            ['fallback', 'provider'],
            'fallback.provider must differ from primary.provider when requireDistinctFallbackProvider is true.'
          );
        }
      }
    } else if (policy.mode === 'portfolio') {
      if (policy.fallback !== null) {
        issue(['fallback'], 'fallback must be null when mode is portfolio.');
      }
      if (!policy.portfolio || policy.portfolio.workloads.length === 0) {
        issue(['portfolio', 'workloads'], 'portfolio.workloads is required when mode is portfolio.');
      }
    }
  });
export type RoutingPolicy = z.infer<typeof RoutingPolicySchema>;
