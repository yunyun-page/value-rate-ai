import { z } from 'zod';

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
  'ai.meta.com',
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
  'huggingface.co',

  // AI 구독 요금제 공식 페이지 (가성비 구독 플랜 원장 기준)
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
  'replit.com',
  'perplexity.ai',

  // 공식 벤치마크 출처 (Artificial Analysis Data API, Epoch AI Benchmarking Hub)
  'artificialanalysis.ai',
  'epoch.ai',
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
    overagePolicy: OveragePolicySchema,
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
    // 주의/종료 상태는 사유가 필수
    if (plan.status !== 'active' && !plan.cautionReason) {
      issue(['cautionReason'], 'status가 active가 아닌데 cautionReason이 없습니다.');
    }
    // quotaSummary가 있으면 quotaType이 undisclosed이면 안 된다 (공개 한도 요약이 있으면 유형도 공개)
    if (plan.quotaSummary !== null && plan.quotaType === 'undisclosed') {
      issue(['quotaType'], 'quotaSummary가 있는데 quotaType=undisclosed 입니다.');
    }
  });
export type Plan = z.infer<typeof PlanSchema>;

export const ModelModalitySchema = z.enum(['text', 'audio', 'image', 'video']);
export type ModelModality = z.infer<typeof ModelModalitySchema>;

export const ModelBenchmarksSchema = z.object({
  general: z.number().min(0).max(100).nullable(),
  coding: z.number().min(0).max(100).nullable(),
  reasoning: z.number().min(0).max(100).nullable(),
  sourceUrl: FirstPartyUrlSchema.nullable(),
});
export type ModelBenchmarks = z.infer<typeof ModelBenchmarksSchema>;

export const ModelPerformanceTierSchema = z.enum([
  'frontier',
  'balanced',
  'economy',
]);
export type ModelPerformanceTier = z.infer<typeof ModelPerformanceTierSchema>;

export const OfficialPricingSchema = z.object({
  inputPer1M: z.number().min(0).nullable(),
  outputPer1M: z.number().min(0).nullable(),
  cachedInputPer1M: z.number().min(0).nullable(),
  longContextThreshold: z.number().min(0).nullable(),
  batchDiscountPercent: z.number().min(0).max(100).nullable(),
  unitNote: z.string().nullable(),
});
export type OfficialPricing = z.infer<typeof OfficialPricingSchema>;

export const ModelSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9.-]+$/),
    apiModelId: z.string().min(1),
    name: z.string().min(1),
    provider: z.string().min(1),
    modality: ModelModalitySchema,
    status: RecordStatusSchema,
    performanceTier: ModelPerformanceTierSchema,
    isReasoning: z.boolean(),
    benchmarks: ModelBenchmarksSchema,
    contextWindow: z.number().int().positive().nullable(),
    maxOutputTokens: z.number().int().positive().nullable(),
    officialPricing: OfficialPricingSchema,
    highlights: z.array(z.string().min(1)).min(1),
    summary: z.string().min(1),
    // 감사에서 카탈로그 미발견 시 채워지는 사유 (기존 데이터 호환을 위해 default null)
    cautionReason: z.string().nullable().default(null),
    sourceUrls: z.array(FirstPartyUrlSchema).min(1),
    lastVerifiedAt: IsoDateTimeSchema,
  })
  .superRefine((model, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });
    if (model.status !== 'active' && !model.cautionReason) {
      issue(['cautionReason'], 'status가 active가 아닌데 cautionReason이 없습니다.');
    }
    // 장문 컨텍스트 할증 기준이 있는 모델은 컨텍스트 윈도우가 공개돼 있어야 한다
    if (model.officialPricing.longContextThreshold !== null && model.contextWindow === null) {
      issue(['officialPricing', 'longContextThreshold'], 'longContextThreshold가 있는데 contextWindow가 null 입니다.');
    }
  });
export type Model = z.infer<typeof ModelSchema>;

export const TaskPresetSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  label: z.string().min(1),
  description: z.string().nullable(),
  inputTokens: z.number().int().positive(),
  cachedInputTokens: z.number().int().min(0),
  outputTokens: z.number().int().positive(),
  runsPerMonthLight: z.number().int().positive(),
  runsPerMonthHeavy: z.number().int().positive(),
  modality: ModelModalitySchema.nullable(),
});
export type TaskPreset = z.infer<typeof TaskPresetSchema>;

export const BriefingTypeSchema = z.enum([
  'price-drop',
  'new-model',
  'plan-price-change',
  'quota-change',
  'deprecation',
]);
export type BriefingType = z.infer<typeof BriefingTypeSchema>;

export const BriefingSeveritySchema = z.enum(['signal', 'info', 'caution']);
export type BriefingSeverity = z.infer<typeof BriefingSeveritySchema>;

export const BriefingDeltaSchema = z.object({
  label: z.string().min(1),
  before: z.string().nullable(),
  after: z.string().min(1),
});

export const BriefingSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  detectedAt: IsoDateTimeSchema,
  type: BriefingTypeSchema,
  severity: BriefingSeveritySchema,
  title: z.string().min(1),
  summary: z.string().min(1),
  relatedPlanIds: z.array(z.string()),
  relatedModelIds: z.array(z.string()),
  metricsDelta: BriefingDeltaSchema.nullable(),
  verifiedBy: z.enum(['tier1-api', 'tier2-llm-doc', 'seed-audit']),
  sourceUrls: z.array(FirstPartyUrlSchema).min(1),
});
export type Briefing = z.infer<typeof BriefingSchema>;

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
  overagePolicy: z.string().nullable(),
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
  apiModelId: z.string().min(1),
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

export const RoutingPolicySchema = z
  .object({
    schemaVersion: z.literal('1.0.0'),
    generatedAt: IsoDateTimeSchema,
    workload: z.object({
      presetId: z.string().min(1),
      inputTokens: z.number().int().min(0),
      cachedInputTokens: z.number().int().min(0),
      outputTokens: z.number().int().min(0),
      monthlyRuns: z.number().int().positive(),
      useBatchDiscount: z.boolean(),
    }),
    constraints: z.object({
      objective: OptimizationObjectiveSchema,
      minScore: z.number().min(0).max(100).nullable(),
      maxMonthlyBudgetUsd: z.number().min(0).nullable(),
      directBenchmarkOnly: z.boolean(),
      performanceWeight: z.number().min(0).max(1),
      costWeight: z.number().min(0).max(1),
    }),
    mode: z.enum(['single', 'two-tier']),
    primary: RoutingPolicyEndpointSchema,
    fallback: RoutingPolicyEndpointSchema.nullable(),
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
    } else {
      if (policy.fallback === null) {
        issue(['fallback'], 'fallback is required when mode is two-tier.');
      } else {
        const ratioSum = policy.primary.trafficRatio + policy.fallback.trafficRatio;
        if (Math.abs(ratioSum - 1) > 1e-4) {
          issue(['primary', 'trafficRatio'], 'primary and fallback trafficRatio must sum to 1.');
        }
      }
    }
  });
export type RoutingPolicy = z.infer<typeof RoutingPolicySchema>;
