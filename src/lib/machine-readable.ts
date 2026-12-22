import { z } from 'zod';
import {
  BriefingsDatasetSchema,
  IsoDateTimeSchema,
  ModelsDatasetSchema,
  PlansDatasetSchema,
  TaskPresetsDatasetSchema,
  type Briefing,
  type Model,
  type ModelPerformanceTier,
  type Plan,
  type TaskPreset,
} from '../../shared/schema';
import {
  allowedModalitiesForPreset,
  batchCostPerTaskUsd,
  costPerTaskFromPreset,
  intelligenceForPreset,
  markParetoOptimal,
  presetTotalTokens,
  valueRateBreakdownForPreset,
} from '../../shared/pricing';
import {
  getTaskPresets,
  getVerifiedBriefings,
  getVerifiedModels,
  getVerifiedPlans,
} from './data';

export const SITE_URL = 'https://valuerate-ai.yunyun.page';
export const API_SCHEMA_VERSION = '1.0.0';

export interface ApiEnvelope<T> {
  schemaVersion: string;
  generatedAt: string;
  latestVerifiedAt: string;
  data: T;
}

export function createApiEnvelopeSchema<T extends z.ZodTypeAny>(dataSchema: T) {
  return z.object({
    schemaVersion: z.string().min(1),
    generatedAt: IsoDateTimeSchema,
    latestVerifiedAt: IsoDateTimeSchema,
    data: dataSchema,
  });
}

export function computeLatestVerifiedAt(timestamps: string[]): string {
  const valid = timestamps.filter((t) => typeof t === 'string' && t.length > 0).sort();
  return valid.at(-1) ?? new Date().toISOString();
}

export function getOverallLatestVerifiedAt(
  models: Model[] = getVerifiedModels(),
  plans: Plan[] = getVerifiedPlans(),
  briefings: Briefing[] = getVerifiedBriefings()
): string {
  return computeLatestVerifiedAt([
    ...models.map((m) => m.lastVerifiedAt),
    ...plans.map((p) => p.lastVerifiedAt),
    ...briefings.map((b) => b.detectedAt),
  ]);
}

export function createApiEnvelope<T>(
  data: T,
  latestVerifiedAt: string,
  generatedAt: string = new Date().toISOString()
): ApiEnvelope<T> {
  return {
    schemaVersion: API_SCHEMA_VERSION,
    generatedAt,
    latestVerifiedAt,
    data,
  };
}

export function jsonResponse(payload: unknown): Response {
  return new Response(`${JSON.stringify(payload, null, 2)}\n`, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

export function xmlResponse(xml: string): Response {
  return new Response(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/rss+xml; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

export function textResponse(text: string): Response {
  return new Response(text, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

export interface RankingEntry {
  rank: number | null;
  modelId: string;
  apiModelId: string;
  name: string;
  provider: string;
  modality: Model['modality'];
  performanceTier: ModelPerformanceTier;
  isReasoning: boolean;
  valueScore: number | null;
  performanceScore: number | null;
  costScore: number | null;
  costPerTask: number | null;
  costPerTaskUsd: number | null;
  batchCostPerTaskUsd: number | null;
  effectiveRatePer1M: number | null;
  metric: 'coding' | 'reasoning' | 'general' | null;
  usedGeneralFallback: boolean;
  isPareto: boolean;
  sourceUrls: string[];
  lastVerifiedAt: string;
}

export interface PresetRankings {
  presetId: string;
  label: string;
  description: string | null;
  modality: TaskPreset['modality'];
  allowedModalities: string[];
  tokenProfile: {
    inputTokens: number;
    cachedInputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
  paretoModelIds: string[];
  rankings: RankingEntry[];
}

export interface RankingsData {
  presets: PresetRankings[];
}

export interface RouterPolicyCandidate {
  modelId: string;
  apiModelId: string;
  name: string;
  provider: string;
  modality: Model['modality'];
  performanceTier: ModelPerformanceTier;
  isReasoning: boolean;
  costPerTask: number | null;
  costPerTaskUsd: number | null;
  batchCostPerTaskUsd: number | null;
  valueScore: number | null;
  performanceScore: number | null;
  costScore: number | null;
  isPareto: boolean;
}

export interface PresetRouterPolicy {
  presetId: string;
  label: string;
  allowedModalities: string[];
  bestValue: RouterPolicyCandidate | null;
  lowestCost: RouterPolicyCandidate | null;
  highestPerformance: RouterPolicyCandidate | null;
  paretoFrontier: RouterPolicyCandidate[];
  fallbackChain: RouterPolicyCandidate[];
  byTier: Record<ModelPerformanceTier, RouterPolicyCandidate | null>;
}

export interface RouterPolicyData {
  presets: Record<string, PresetRouterPolicy>;
}

export const RankingEntrySchema = z.object({
  rank: z.number().int().positive().nullable(),
  modelId: z.string().min(1),
  apiModelId: z.string().min(1),
  name: z.string().min(1),
  provider: z.string().min(1),
  modality: z.enum(['text', 'audio', 'image', 'video']),
  performanceTier: z.enum(['frontier', 'balanced', 'economy']),
  isReasoning: z.boolean(),
  valueScore: z.number().min(0).max(100).nullable(),
  performanceScore: z.number().min(0).max(100).nullable(),
  costScore: z.number().min(0).max(100).nullable(),
  costPerTask: z.number().min(0).nullable(),
  costPerTaskUsd: z.number().min(0).nullable(),
  batchCostPerTaskUsd: z.number().min(0).nullable(),
  effectiveRatePer1M: z.number().min(0).nullable(),
  metric: z.enum(['coding', 'reasoning', 'general']).nullable(),
  usedGeneralFallback: z.boolean(),
  isPareto: z.boolean(),
  sourceUrls: z.array(z.string().url()).min(1),
  lastVerifiedAt: IsoDateTimeSchema,
});

export const PresetRankingsSchema = z.object({
  presetId: z.string().min(1),
  label: z.string().min(1),
  description: z.string().nullable(),
  modality: z.enum(['text', 'audio', 'image', 'video']).nullable(),
  allowedModalities: z.array(z.string().min(1)).min(1),
  tokenProfile: z.object({
    inputTokens: z.number().int().nonnegative(),
    cachedInputTokens: z.number().int().min(0),
    outputTokens: z.number().int().nonnegative(),
    totalTokens: z.number().int().nonnegative(),
  }),
  paretoModelIds: z.array(z.string().min(1)),
  rankings: z.array(RankingEntrySchema),
});

export const RankingsDataSchema = z.object({
  presets: z.array(PresetRankingsSchema).min(1),
});

export const RouterPolicyCandidateSchema = z.object({
  modelId: z.string().min(1),
  apiModelId: z.string().min(1),
  name: z.string().min(1),
  provider: z.string().min(1),
  modality: z.enum(['text', 'audio', 'image', 'video']),
  performanceTier: z.enum(['frontier', 'balanced', 'economy']),
  isReasoning: z.boolean(),
  costPerTask: z.number().min(0).nullable(),
  costPerTaskUsd: z.number().min(0).nullable(),
  batchCostPerTaskUsd: z.number().min(0).nullable(),
  valueScore: z.number().min(0).max(100).nullable(),
  performanceScore: z.number().min(0).max(100).nullable(),
  costScore: z.number().min(0).max(100).nullable(),
  isPareto: z.boolean(),
});

export const PresetRouterPolicySchema = z.object({
  presetId: z.string().min(1),
  label: z.string().min(1),
  allowedModalities: z.array(z.string().min(1)).min(1),
  bestValue: RouterPolicyCandidateSchema.nullable(),
  lowestCost: RouterPolicyCandidateSchema.nullable(),
  highestPerformance: RouterPolicyCandidateSchema.nullable(),
  paretoFrontier: z.array(RouterPolicyCandidateSchema),
  fallbackChain: z.array(RouterPolicyCandidateSchema),
  byTier: z.object({
    frontier: RouterPolicyCandidateSchema.nullable(),
    balanced: RouterPolicyCandidateSchema.nullable(),
    economy: RouterPolicyCandidateSchema.nullable(),
  }),
});

export const RouterPolicyDataSchema = z.object({
  presets: z.record(z.string(), PresetRouterPolicySchema),
});

export const ModelsApiResponseSchema = createApiEnvelopeSchema(ModelsDatasetSchema);
export const PlansApiResponseSchema = createApiEnvelopeSchema(PlansDatasetSchema);
export const PresetsApiResponseSchema = createApiEnvelopeSchema(TaskPresetsDatasetSchema);
export const BriefingsApiResponseSchema = createApiEnvelopeSchema(BriefingsDatasetSchema);
export const RankingsApiResponseSchema = createApiEnvelopeSchema(RankingsDataSchema);
export const RouterPolicyApiResponseSchema = createApiEnvelopeSchema(RouterPolicyDataSchema);

export function buildModelsPayload(
  models: Model[] = getVerifiedModels(),
  generatedAt?: string
): ApiEnvelope<Model[]> {
  return createApiEnvelope(
    models,
    computeLatestVerifiedAt(models.map((m) => m.lastVerifiedAt)),
    generatedAt
  );
}

export function buildPlansPayload(
  plans: Plan[] = getVerifiedPlans(),
  generatedAt?: string
): ApiEnvelope<Plan[]> {
  return createApiEnvelope(
    plans,
    computeLatestVerifiedAt(plans.map((p) => p.lastVerifiedAt)),
    generatedAt
  );
}

export function buildPresetsPayload(
  presets: TaskPreset[] = getTaskPresets(),
  models: Model[] = getVerifiedModels(),
  plans: Plan[] = getVerifiedPlans(),
  generatedAt?: string
): ApiEnvelope<TaskPreset[]> {
  return createApiEnvelope(
    presets,
    computeLatestVerifiedAt([
      ...models.map((m) => m.lastVerifiedAt),
      ...plans.map((p) => p.lastVerifiedAt),
    ]),
    generatedAt
  );
}

export function buildBriefingsPayload(
  briefings: Briefing[] = getVerifiedBriefings(),
  generatedAt?: string
): ApiEnvelope<Briefing[]> {
  return createApiEnvelope(
    briefings,
    computeLatestVerifiedAt(briefings.map((b) => b.detectedAt)),
    generatedAt
  );
}

function sortRankingEntries(a: RankingEntry, b: RankingEntry): number {
  if (a.valueScore !== null && b.valueScore !== null && a.valueScore !== b.valueScore) {
    return b.valueScore - a.valueScore;
  }
  if ((a.valueScore === null) !== (b.valueScore === null)) {
    return a.valueScore === null ? 1 : -1;
  }
  if (a.costPerTask !== null && b.costPerTask !== null && a.costPerTask !== b.costPerTask) {
    return a.costPerTask - b.costPerTask;
  }
  if ((a.costPerTask === null) !== (b.costPerTask === null)) {
    return a.costPerTask === null ? 1 : -1;
  }
  if (
    a.performanceScore !== null &&
    b.performanceScore !== null &&
    a.performanceScore !== b.performanceScore
  ) {
    return b.performanceScore - a.performanceScore;
  }
  return a.name.localeCompare(b.name);
}

export function computePresetRankings(
  models: Model[],
  preset: TaskPreset
): PresetRankings {
  const allowedModalities = allowedModalitiesForPreset(preset);
  const eligible = models.filter(
    (m) => m.status === 'active' && allowedModalities.includes(m.modality)
  );
  const paretoMap = markParetoOptimal(
    eligible,
    preset,
    (m) => costPerTaskFromPreset(m, preset),
    (m) => intelligenceForPreset(m, preset.id)
  );

  const taskInput = {
    inputTokens: preset.inputTokens,
    cachedInputTokens: preset.cachedInputTokens,
    outputTokens: preset.outputTokens,
  };

  const unsorted: RankingEntry[] = eligible.map((model) => {
    const breakdown = valueRateBreakdownForPreset(model, preset);
    const batchCost = batchCostPerTaskUsd(model, taskInput);
    return {
      rank: null,
      modelId: model.id,
      apiModelId: model.apiModelId,
      name: model.name,
      provider: model.provider,
      modality: model.modality,
      performanceTier: model.performanceTier,
      isReasoning: model.isReasoning,
      valueScore: breakdown.valueScore,
      performanceScore: breakdown.performanceScore,
      costScore: breakdown.costScore,
      costPerTask: breakdown.costPerTask,
      costPerTaskUsd: breakdown.costPerTask,
      batchCostPerTaskUsd: batchCost,
      effectiveRatePer1M: breakdown.effectiveRatePer1M,
      metric: breakdown.metric,
      usedGeneralFallback: breakdown.usedGeneralFallback,
      isPareto: paretoMap.get(model.id) ?? false,
      sourceUrls: model.sourceUrls,
      lastVerifiedAt: model.lastVerifiedAt,
    };
  });

  const sorted = [...unsorted].sort(sortRankingEntries);
  let nextRank = 1;
  const rankings = sorted.map((entry) => {
    if (entry.valueScore !== null) {
      return { ...entry, rank: nextRank++ };
    }
    return entry;
  });

  const paretoModelIds = rankings.filter((r) => r.isPareto).map((r) => r.modelId);

  return {
    presetId: preset.id,
    label: preset.label,
    description: preset.description,
    modality: preset.modality,
    allowedModalities,
    tokenProfile: {
      inputTokens: preset.inputTokens,
      cachedInputTokens: preset.cachedInputTokens,
      outputTokens: preset.outputTokens,
      totalTokens: presetTotalTokens(preset),
    },
    paretoModelIds,
    rankings,
  };
}

export function buildRankingsPayload(
  models: Model[] = getVerifiedModels(),
  presets: TaskPreset[] = getTaskPresets(),
  generatedAt?: string
): ApiEnvelope<RankingsData> {
  const presetRankings = presets.map((preset) => computePresetRankings(models, preset));
  return createApiEnvelope(
    { presets: presetRankings },
    computeLatestVerifiedAt(models.map((m) => m.lastVerifiedAt)),
    generatedAt
  );
}

function toRouterCandidate(entry: RankingEntry): RouterPolicyCandidate {
  return {
    modelId: entry.modelId,
    apiModelId: entry.apiModelId,
    name: entry.name,
    provider: entry.provider,
    modality: entry.modality,
    performanceTier: entry.performanceTier,
    isReasoning: entry.isReasoning,
    costPerTask: entry.costPerTask,
    costPerTaskUsd: entry.costPerTaskUsd,
    batchCostPerTaskUsd: entry.batchCostPerTaskUsd,
    valueScore: entry.valueScore,
    performanceScore: entry.performanceScore,
    costScore: entry.costScore,
    isPareto: entry.isPareto,
  };
}

export function buildRouterPolicyPayload(
  models: Model[] = getVerifiedModels(),
  presets: TaskPreset[] = getTaskPresets(),
  generatedAt?: string
): ApiEnvelope<RouterPolicyData> {
  const policyByPreset: Record<string, PresetRouterPolicy> = {};

  for (const preset of presets) {
    const { rankings, allowedModalities } = computePresetRankings(models, preset);
    const scored = rankings.filter((r) => r.valueScore !== null);
    const priced = [...rankings]
      .filter((r) => r.costPerTaskUsd !== null)
      .sort(
        (a, b) =>
          (a.costPerTaskUsd as number) - (b.costPerTaskUsd as number) ||
          (b.performanceScore ?? -1) - (a.performanceScore ?? -1) ||
          a.name.localeCompare(b.name)
      );
    const benchmarked = [...rankings]
      .filter((r) => r.performanceScore !== null)
      .sort(
        (a, b) =>
          (b.performanceScore as number) - (a.performanceScore as number) ||
          (a.costPerTaskUsd ?? Number.POSITIVE_INFINITY) -
            (b.costPerTaskUsd ?? Number.POSITIVE_INFINITY) ||
          a.name.localeCompare(b.name)
      );

    const paretoFrontier = rankings.filter((r) => r.isPareto).map(toRouterCandidate);

    // Fallback order: Pareto leaders (by valueScore desc), then remaining scored models, then priced-only models
    const seen = new Set<string>();
    const fallbackChain: RouterPolicyCandidate[] = [];
    for (const candidate of [
      ...rankings.filter((r) => r.isPareto),
      ...scored,
      ...priced,
    ]) {
      if (seen.has(candidate.modelId)) continue;
      seen.add(candidate.modelId);
      fallbackChain.push(toRouterCandidate(candidate));
    }

    const pickByTier = (tier: ModelPerformanceTier): RouterPolicyCandidate | null => {
      const match =
        scored.find((r) => r.performanceTier === tier) ??
        priced.find((r) => r.performanceTier === tier) ??
        null;
      return match ? toRouterCandidate(match) : null;
    };

    policyByPreset[preset.id] = {
      presetId: preset.id,
      label: preset.label,
      allowedModalities,
      bestValue: scored[0] ? toRouterCandidate(scored[0]) : null,
      lowestCost: priced[0] ? toRouterCandidate(priced[0]) : null,
      highestPerformance: benchmarked[0] ? toRouterCandidate(benchmarked[0]) : null,
      paretoFrontier,
      fallbackChain,
      byTier: {
        frontier: pickByTier('frontier'),
        balanced: pickByTier('balanced'),
        economy: pickByTier('economy'),
      },
    };
  }

  return createApiEnvelope(
    { presets: policyByPreset },
    computeLatestVerifiedAt(models.map((m) => m.lastVerifiedAt)),
    generatedAt
  );
}

export function buildOpenApiDocument(
  latestVerifiedAt: string = getOverallLatestVerifiedAt(),
  generatedAt: string = new Date().toISOString()
) {
  const nullableNumber = { type: ['number', 'null'] };
  const nullableInteger = { type: ['integer', 'null'] };
  const nullableString = { type: ['string', 'null'] };

  const envelopeSchema = (dataRef: string, description: string) => ({
    type: 'object',
    description,
    required: ['schemaVersion', 'generatedAt', 'latestVerifiedAt', 'data'],
    properties: {
      schemaVersion: { type: 'string', example: API_SCHEMA_VERSION },
      generatedAt: { type: 'string', format: 'date-time' },
      latestVerifiedAt: { type: 'string', format: 'date-time' },
      data: { $ref: dataRef },
    },
  });

  const jsonGetOp = (
    operationId: string,
    summary: string,
    description: string,
    responseSchemaRef: string
  ) => ({
    get: {
      operationId,
      summary,
      description,
      responses: {
        '200': {
          description: 'Static JSON payload served from Cloudflare Pages CDN with CORS enabled.',
          headers: {
            'Access-Control-Allow-Origin': {
              description: 'Wildcard CORS header for browser and autonomous agent clients.',
              schema: { type: 'string', enum: ['*'] },
            },
          },
          content: {
            'application/json': {
              schema: { $ref: responseSchemaRef },
            },
          },
        },
      },
    },
  });

  return {
    openapi: '3.1.0',
    info: {
      title: 'ValueRate AI Static API',
      version: API_SCHEMA_VERSION,
      summary: '1st-party verified AI model pricing, subscription plans, benchmarks, and Pareto rankings.',
      description:
        'Static machine-readable JSON endpoints compiled at build time from ValueRate AI verified datasets. Undisclosed or unverified pricing and benchmark fields are strictly preserved as null (no estimation).',
      contact: {
        name: 'ValueRate AI',
        url: SITE_URL,
      },
    },
    'x-schema-version': API_SCHEMA_VERSION,
    'x-generated-at': generatedAt,
    'x-latest-verified-at': latestVerifiedAt,
    servers: [
      {
        url: SITE_URL,
        description: 'Production Cloudflare Pages static CDN',
      },
    ],
    paths: {
      '/api/v1/models.json': jsonGetOp(
        'getModels',
        'List verified AI models',
        'Returns all 1st-party verified AI models with official API pricing, benchmarks, and metadata. Undisclosed pricing and benchmark values are null.',
        '#/components/schemas/ModelsEnvelope'
      ),
      '/api/v1/plans.json': jsonGetOp(
        'getPlans',
        'List verified AI subscription plans',
        'Returns all 1st-party verified AI subscription plans with monthly/annual pricing, quota policies, and included model IDs.',
        '#/components/schemas/PlansEnvelope'
      ),
      '/api/v1/presets.json': jsonGetOp(
        'getPresets',
        'List task token presets',
        'Returns the 5 canonical workload presets used for cost-per-task and ValueRate score calculations.',
        '#/components/schemas/PresetsEnvelope'
      ),
      '/api/v1/briefings.json': jsonGetOp(
        'getBriefings',
        'List verified pricing and catalog briefings',
        'Returns verified change briefings sorted newest-first by detectedAt.',
        '#/components/schemas/BriefingsEnvelope'
      ),
      '/api/v1/rankings.json': jsonGetOp(
        'getRankings',
        'Get precomputed cost-per-task and ValueRate rankings',
        'Returns precomputed valueRateBreakdownForPreset and markParetoOptimal rankings across all 5 task presets for active models.',
        '#/components/schemas/RankingsEnvelope'
      ),
      '/api/v1/router-policy.json': jsonGetOp(
        'getRouterPolicy',
        'Get precomputed LLM router policies',
        'Returns per-preset Pareto leaders, lowest-cost picks, highest-performance picks, tier picks, and deterministic fallback chains for LLM routers.',
        '#/components/schemas/RouterPolicyEnvelope'
      ),
      '/api/v1/openapi.json': {
        get: {
          operationId: 'getOpenApiSpec',
          summary: 'Get OpenAPI 3.1.0 specification',
          description: 'Returns this OpenAPI 3.1.0 JSON document.',
          responses: {
            '200': {
              description: 'OpenAPI 3.1.0 JSON document.',
              content: {
                'application/json': {
                  schema: { type: 'object' },
                },
              },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        OfficialPricing: {
          type: 'object',
          description:
            'Official 1st-party API pricing per 1M tokens in USD. Any undisclosed rate is strictly null.',
          required: [
            'inputPer1M',
            'outputPer1M',
            'cachedInputPer1M',
            'longContextThreshold',
            'batchDiscountPercent',
            'unitNote',
          ],
          properties: {
            inputPer1M: { ...nullableNumber, minimum: 0 },
            outputPer1M: { ...nullableNumber, minimum: 0 },
            cachedInputPer1M: { ...nullableNumber, minimum: 0 },
            longContextThreshold: { ...nullableNumber, minimum: 0 },
            batchDiscountPercent: { ...nullableNumber, minimum: 0, maximum: 100 },
            unitNote: nullableString,
          },
        },
        ModelBenchmarks: {
          type: 'object',
          description: 'Normalized 0-100 benchmark scores. Unmeasured scores are strictly null.',
          required: ['general', 'coding', 'reasoning', 'sourceUrl'],
          properties: {
            general: { ...nullableNumber, minimum: 0, maximum: 100 },
            coding: { ...nullableNumber, minimum: 0, maximum: 100 },
            reasoning: { ...nullableNumber, minimum: 0, maximum: 100 },
            sourceUrl: { ...nullableString, format: 'uri' },
            provenance: {
              type: 'object',
              description: 'Optional per-metric benchmark source provenance (general, coding, reasoning).',
              properties: {
                general: {
                  type: ['object', 'null'],
                  properties: {
                    source: {
                      type: 'string',
                      enum: [
                        'epoch-ai',
                        'artificial-analysis',
                        'swebench',
                        'livebench',
                        'arena',
                        'first-party-card',
                      ],
                    },
                    sourceUrl: { type: 'string', format: 'uri' },
                    verifiedAt: { type: 'string', format: 'date-time' },
                  },
                },
                coding: {
                  type: ['object', 'null'],
                  properties: {
                    source: {
                      type: 'string',
                      enum: [
                        'epoch-ai',
                        'artificial-analysis',
                        'swebench',
                        'livebench',
                        'arena',
                        'first-party-card',
                      ],
                    },
                    sourceUrl: { type: 'string', format: 'uri' },
                    verifiedAt: { type: 'string', format: 'date-time' },
                  },
                },
                reasoning: {
                  type: ['object', 'null'],
                  properties: {
                    source: {
                      type: 'string',
                      enum: [
                        'epoch-ai',
                        'artificial-analysis',
                        'swebench',
                        'livebench',
                        'arena',
                        'first-party-card',
                      ],
                    },
                    sourceUrl: { type: 'string', format: 'uri' },
                    verifiedAt: { type: 'string', format: 'date-time' },
                  },
                },
              },
            },
          },
        },
        Model: {
          type: 'object',
          required: [
            'id',
            'apiModelId',
            'name',
            'provider',
            'modality',
            'status',
            'performanceTier',
            'isReasoning',
            'benchmarks',
            'contextWindow',
            'maxOutputTokens',
            'officialPricing',
            'highlights',
            'summary',
            'cautionReason',
            'sourceUrls',
            'lastVerifiedAt',
          ],
          properties: {
            id: { type: 'string' },
            apiModelId: { type: 'string' },
            name: { type: 'string' },
            provider: { type: 'string' },
            modality: { type: 'string', enum: ['text', 'audio', 'image', 'video'] },
            status: { type: 'string', enum: ['active', 'caution', 'retired'] },
            performanceTier: { type: 'string', enum: ['frontier', 'balanced', 'economy'] },
            isReasoning: { type: 'boolean' },
            benchmarks: { $ref: '#/components/schemas/ModelBenchmarks' },
            contextWindow: { ...nullableInteger, minimum: 1 },
            maxOutputTokens: { ...nullableInteger, minimum: 1 },
            officialPricing: { $ref: '#/components/schemas/OfficialPricing' },
            highlights: { type: 'array', items: { type: 'string' } },
            summary: { type: 'string' },
            cautionReason: nullableString,
            sourceUrls: { type: 'array', items: { type: 'string', format: 'uri' }, minItems: 1 },
            lastVerifiedAt: { type: 'string', format: 'date-time' },
          },
        },
        Plan: {
          type: 'object',
          required: [
            'id',
            'vendor',
            'name',
            'category',
            'priceTier',
            'monthlyPriceUsd',
            'annualMonthlyPriceUsd',
            'quotaType',
            'quotaSummary',
            'overagePolicy',
            'includedModelIds',
            'bestForTasks',
            'status',
            'cautionReason',
            'sourceUrls',
            'lastVerifiedAt',
          ],
          properties: {
            id: { type: 'string' },
            vendor: { type: 'string' },
            name: { type: 'string' },
            category: { type: 'string', enum: ['general', 'coding', 'multimodal', 'team'] },
            priceTier: { type: 'string', enum: ['free', 'budget', 'standard', 'power', 'team'] },
            monthlyPriceUsd: { type: 'number', minimum: 0 },
            annualMonthlyPriceUsd: { ...nullableNumber, minimum: 0 },
            quotaType: {
              type: 'string',
              enum: ['rolling-window', 'credits', 'fast-slow-pool', 'unlimited', 'undisclosed'],
            },
            quotaSummary: nullableString,
            overagePolicy: {
              type: 'string',
              enum: ['hard-cap', 'slow-queue', 'payg-api', 'topup-credits', 'unknown'],
            },
            includedModelIds: { type: 'array', items: { type: 'string' }, minItems: 1 },
            bestForTasks: { type: 'array', items: { type: 'string' }, minItems: 1 },
            status: { type: 'string', enum: ['active', 'caution', 'retired'] },
            cautionReason: nullableString,
            sourceUrls: { type: 'array', items: { type: 'string', format: 'uri' }, minItems: 1 },
            lastVerifiedAt: { type: 'string', format: 'date-time' },
          },
        },
        TaskPreset: {
          type: 'object',
          required: [
            'id',
            'label',
            'description',
            'inputTokens',
            'cachedInputTokens',
            'outputTokens',
            'runsPerMonthLight',
            'runsPerMonthHeavy',
            'modality',
          ],
          properties: {
            id: { type: 'string' },
            label: { type: 'string' },
            description: nullableString,
            inputTokens: { type: 'integer', minimum: 1 },
            cachedInputTokens: { type: 'integer', minimum: 0 },
            outputTokens: { type: 'integer', minimum: 1 },
            runsPerMonthLight: { type: 'integer', minimum: 1 },
            runsPerMonthHeavy: { type: 'integer', minimum: 1 },
            modality: { type: ['string', 'null'], enum: ['text', 'audio', 'image', 'video', null] },
          },
        },
        BriefingDelta: {
          type: 'object',
          required: ['label', 'before', 'after'],
          properties: {
            label: { type: 'string' },
            before: nullableString,
            after: { type: 'string' },
          },
        },
        Briefing: {
          type: 'object',
          required: [
            'id',
            'date',
            'detectedAt',
            'type',
            'severity',
            'title',
            'summary',
            'relatedPlanIds',
            'relatedModelIds',
            'metricsDelta',
            'verifiedBy',
            'sourceUrls',
          ],
          properties: {
            id: { type: 'string' },
            date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
            detectedAt: { type: 'string', format: 'date-time' },
            type: {
              type: 'string',
              enum: ['price-drop', 'new-model', 'plan-price-change', 'quota-change', 'deprecation'],
            },
            severity: { type: 'string', enum: ['signal', 'info', 'caution'] },
            title: { type: 'string' },
            summary: { type: 'string' },
            relatedPlanIds: { type: 'array', items: { type: 'string' } },
            relatedModelIds: { type: 'array', items: { type: 'string' } },
            metricsDelta: {
              oneOf: [{ $ref: '#/components/schemas/BriefingDelta' }, { type: 'null' }],
            },
            verifiedBy: { type: 'string', enum: ['tier1-api', 'tier2-llm-doc', 'seed-audit'] },
            sourceUrls: { type: 'array', items: { type: 'string', format: 'uri' }, minItems: 1 },
          },
        },
        RankingEntry: {
          type: 'object',
          required: [
            'rank',
            'modelId',
            'apiModelId',
            'name',
            'provider',
            'modality',
            'performanceTier',
            'isReasoning',
            'valueScore',
            'performanceScore',
            'costScore',
            'costPerTask',
            'costPerTaskUsd',
            'batchCostPerTaskUsd',
            'effectiveRatePer1M',
            'metric',
            'usedGeneralFallback',
            'isPareto',
            'sourceUrls',
            'lastVerifiedAt',
          ],
          properties: {
            rank: { ...nullableInteger, minimum: 1 },
            modelId: { type: 'string' },
            apiModelId: { type: 'string' },
            name: { type: 'string' },
            provider: { type: 'string' },
            modality: { type: 'string', enum: ['text', 'audio', 'image', 'video'] },
            performanceTier: { type: 'string', enum: ['frontier', 'balanced', 'economy'] },
            isReasoning: { type: 'boolean' },
            valueScore: { ...nullableNumber, minimum: 0, maximum: 100 },
            performanceScore: { ...nullableNumber, minimum: 0, maximum: 100 },
            costScore: { ...nullableNumber, minimum: 0, maximum: 100 },
            costPerTask: { ...nullableNumber, minimum: 0 },
            costPerTaskUsd: { ...nullableNumber, minimum: 0 },
            batchCostPerTaskUsd: { ...nullableNumber, minimum: 0 },
            effectiveRatePer1M: { ...nullableNumber, minimum: 0 },
            metric: { type: ['string', 'null'], enum: ['coding', 'reasoning', 'general', null] },
            usedGeneralFallback: { type: 'boolean' },
            isPareto: { type: 'boolean' },
            sourceUrls: { type: 'array', items: { type: 'string', format: 'uri' }, minItems: 1 },
            lastVerifiedAt: { type: 'string', format: 'date-time' },
          },
        },
        PresetRankings: {
          type: 'object',
          required: [
            'presetId',
            'label',
            'description',
            'modality',
            'allowedModalities',
            'tokenProfile',
            'paretoModelIds',
            'rankings',
          ],
          properties: {
            presetId: { type: 'string' },
            label: { type: 'string' },
            description: nullableString,
            modality: { type: ['string', 'null'], enum: ['text', 'audio', 'image', 'video', null] },
            allowedModalities: { type: 'array', items: { type: 'string' } },
            tokenProfile: {
              type: 'object',
              required: ['inputTokens', 'cachedInputTokens', 'outputTokens', 'totalTokens'],
              properties: {
                inputTokens: { type: 'integer' },
                cachedInputTokens: { type: 'integer' },
                outputTokens: { type: 'integer' },
                totalTokens: { type: 'integer' },
              },
            },
            paretoModelIds: { type: 'array', items: { type: 'string' } },
            rankings: { type: 'array', items: { $ref: '#/components/schemas/RankingEntry' } },
          },
        },
        RankingsData: {
          type: 'object',
          required: ['presets'],
          properties: {
            presets: { type: 'array', items: { $ref: '#/components/schemas/PresetRankings' } },
          },
        },
        RouterPolicyCandidate: {
          type: 'object',
          required: [
            'modelId',
            'apiModelId',
            'name',
            'provider',
            'modality',
            'performanceTier',
            'isReasoning',
            'costPerTask',
            'costPerTaskUsd',
            'batchCostPerTaskUsd',
            'valueScore',
            'performanceScore',
            'costScore',
            'isPareto',
          ],
          properties: {
            modelId: { type: 'string' },
            apiModelId: { type: 'string' },
            name: { type: 'string' },
            provider: { type: 'string' },
            modality: { type: 'string', enum: ['text', 'audio', 'image', 'video'] },
            performanceTier: { type: 'string', enum: ['frontier', 'balanced', 'economy'] },
            isReasoning: { type: 'boolean' },
            costPerTask: { ...nullableNumber, minimum: 0 },
            costPerTaskUsd: { ...nullableNumber, minimum: 0 },
            batchCostPerTaskUsd: { ...nullableNumber, minimum: 0 },
            valueScore: { ...nullableNumber, minimum: 0, maximum: 100 },
            performanceScore: { ...nullableNumber, minimum: 0, maximum: 100 },
            costScore: { ...nullableNumber, minimum: 0, maximum: 100 },
            isPareto: { type: 'boolean' },
          },
        },
        PresetRouterPolicy: {
          type: 'object',
          required: [
            'presetId',
            'label',
            'allowedModalities',
            'bestValue',
            'lowestCost',
            'highestPerformance',
            'paretoFrontier',
            'fallbackChain',
            'byTier',
          ],
          properties: {
            presetId: { type: 'string' },
            label: { type: 'string' },
            allowedModalities: { type: 'array', items: { type: 'string' } },
            bestValue: {
              oneOf: [{ $ref: '#/components/schemas/RouterPolicyCandidate' }, { type: 'null' }],
            },
            lowestCost: {
              oneOf: [{ $ref: '#/components/schemas/RouterPolicyCandidate' }, { type: 'null' }],
            },
            highestPerformance: {
              oneOf: [{ $ref: '#/components/schemas/RouterPolicyCandidate' }, { type: 'null' }],
            },
            paretoFrontier: {
              type: 'array',
              items: { $ref: '#/components/schemas/RouterPolicyCandidate' },
            },
            fallbackChain: {
              type: 'array',
              items: { $ref: '#/components/schemas/RouterPolicyCandidate' },
            },
            byTier: {
              type: 'object',
              required: ['frontier', 'balanced', 'economy'],
              properties: {
                frontier: {
                  oneOf: [{ $ref: '#/components/schemas/RouterPolicyCandidate' }, { type: 'null' }],
                },
                balanced: {
                  oneOf: [{ $ref: '#/components/schemas/RouterPolicyCandidate' }, { type: 'null' }],
                },
                economy: {
                  oneOf: [{ $ref: '#/components/schemas/RouterPolicyCandidate' }, { type: 'null' }],
                },
              },
            },
          },
        },
        RouterPolicyData: {
          type: 'object',
          required: ['presets'],
          properties: {
            presets: {
              type: 'object',
              additionalProperties: { $ref: '#/components/schemas/PresetRouterPolicy' },
            },
          },
        },
        ModelsList: { type: 'array', items: { $ref: '#/components/schemas/Model' } },
        PlansList: { type: 'array', items: { $ref: '#/components/schemas/Plan' } },
        PresetsList: { type: 'array', items: { $ref: '#/components/schemas/TaskPreset' } },
        BriefingsList: { type: 'array', items: { $ref: '#/components/schemas/Briefing' } },
        ModelsEnvelope: envelopeSchema('#/components/schemas/ModelsList', 'Verified models response envelope.'),
        PlansEnvelope: envelopeSchema('#/components/schemas/PlansList', 'Verified plans response envelope.'),
        PresetsEnvelope: envelopeSchema('#/components/schemas/PresetsList', 'Task presets response envelope.'),
        BriefingsEnvelope: envelopeSchema('#/components/schemas/BriefingsList', 'Verified briefings response envelope.'),
        RankingsEnvelope: envelopeSchema('#/components/schemas/RankingsData', 'Precomputed rankings response envelope.'),
        RouterPolicyEnvelope: envelopeSchema('#/components/schemas/RouterPolicyData', 'Precomputed router policy response envelope.'),
      },
    },
  };
}

export function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function buildRssXml(
  briefings: Briefing[] = getVerifiedBriefings(),
  buildDate: Date = new Date()
): string {
  const latestDetected = briefings[0]?.detectedAt
    ? new Date(briefings[0].detectedAt)
    : buildDate;

  const itemsXml = briefings
    .map((b) => {
      const deltaLine = b.metricsDelta
        ? ` | ${b.metricsDelta.label}: ${b.metricsDelta.before ?? 'undisclosed'} -> ${b.metricsDelta.after}`
        : '';
      const sourcesLine = ` | Sources: ${b.sourceUrls.join(', ')}`;
      const fullDescription = `${b.summary}${deltaLine}${sourcesLine}`;
      const itemLink = `${SITE_URL}/briefings#${encodeURIComponent(b.id)}`;
      const pubDate = new Date(b.detectedAt).toUTCString();

      return [
        '    <item>',
        `      <title>${escapeXml(b.title)}</title>`,
        `      <link>${escapeXml(itemLink)}</link>`,
        `      <guid isPermaLink="false">${escapeXml(b.id)}</guid>`,
        `      <pubDate>${escapeXml(pubDate)}</pubDate>`,
        `      <category>${escapeXml(b.type)}</category>`,
        `      <category>${escapeXml(b.severity)}</category>`,
        `      <description>${escapeXml(fullDescription)}</description>`,
        '    </item>',
      ].join('\n');
    })
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    '  <channel>',
    '    <title>ValueRate AI — Verified Pricing &amp; Model Briefings</title>',
    `    <link>${SITE_URL}/briefings</link>`,
    '    <description>1st-party verified AI model price drops, new releases, subscription plan updates, and deprecation briefings from ValueRate AI.</description>',
    '    <language>ko</language>',
    `    <lastBuildDate>${escapeXml(latestDetected.toUTCString())}</lastBuildDate>`,
    `    <atom:link href="${SITE_URL}/rss.xml" rel="self" type="application/rss+xml" />`,
    itemsXml,
    '  </channel>',
    '</rss>',
    '',
  ].join('\n');
}

export function buildLlmsTxt(
  models: Model[] = getVerifiedModels(),
  plans: Plan[] = getVerifiedPlans(),
  presets: TaskPreset[] = getTaskPresets(),
  briefings: Briefing[] = getVerifiedBriefings()
): string {
  const latestVerifiedAt = getOverallLatestVerifiedAt(models, plans, briefings);
  const activeModelsCount = models.filter((m) => m.status === 'active').length;
  const activePlansCount = plans.filter((p) => p.status === 'active').length;

  return [
    '# ValueRate AI',
    '',
    '> 1st-party verified AI model cost-per-task pricing, benchmark rankings, Pareto leaders, and subscription plan ledger.',
    '> All machine-readable endpoints are compiled statically at build time, served with `Access-Control-Allow-Origin: *`, and preserve `null` for any undisclosed or unverified pricing/benchmark field.',
    '',
    '## Machine-Readable API Endpoints (v1)',
    '',
    `- [Verified Models (${models.length} total, ${activeModelsCount} active)](${SITE_URL}/api/v1/models.json): Official API pricing per 1M tokens, context windows, benchmarks, and 1st-party source URLs.`,
    `- [Verified Subscription Plans (${plans.length} total, ${activePlansCount} active)](${SITE_URL}/api/v1/plans.json): Monthly/annual prices, quota types, overage policies, and included models.`,
    `- [Task Presets (${presets.length} workloads)](${SITE_URL}/api/v1/presets.json): Canonical token profiles (input, cached input, output, light/heavy monthly runs) for coding, summarize, reasoning, chat, and multimodal.`,
    `- [Verified Briefings (${briefings.length} entries)](${SITE_URL}/api/v1/briefings.json): Automated 1st-party price drops, new models, plan updates, and deprecations sorted newest-first.`,
    `- [Precomputed Rankings](${SITE_URL}/api/v1/rankings.json): Precomputed \`costPerTask\`, \`costPerTaskUsd\`, \`valueScore\`, \`performanceScore\`, \`costScore\`, and \`isPareto\` flags across all ${presets.length} presets.`,
    `- [LLM Router Policy](${SITE_URL}/api/v1/router-policy.json): Per-preset \`bestValue\`, \`lowestCost\`, \`highestPerformance\`, \`paretoFrontier\`, \`fallbackChain\`, and tier picks for automated routing.`,
    `- [OpenAPI 3.1.0 Specification](${SITE_URL}/api/v1/openapi.json): Complete machine-readable schema for all \`/api/v1/*.json\` endpoints and nullable pricing fields.`,
    '',
    '## Feeds & Discovery',
    '',
    `- [RSS 2.0 Feed](${SITE_URL}/rss.xml): Verified change briefings for CI pipelines and feed readers.`,
    `- [llms.txt](${SITE_URL}/llms.txt): This plain-text capability index.`,
    '',
    '## Response Envelope & Data Policies',
    '',
    `- Schema version: \`${API_SCHEMA_VERSION}\``,
    `- Latest verified watermark: \`${latestVerifiedAt}\``,
    '- Standard JSON envelope: `{ "schemaVersion", "generatedAt", "latestVerifiedAt", "data" }`',
    '- Update cadence: Daily automated 1st-party sync at 00:00 UTC + weekly catalog audit.',
    '- Source policy: Strict 1st-party whitelist only (secondary blogs, reviews, and forums are rejected).',
    '- Null policy: Undisclosed or unverified pricing and benchmark numbers are strictly `null` (never estimated).',
    '',
    '## Human-Readable Pages',
    '',
    `- [Task Leaderboard](${SITE_URL}/)`,
    `- [All Models](${SITE_URL}/models)`,
    `- [Subscription Plans](${SITE_URL}/plans)`,
    `- [Breakeven Calculator](${SITE_URL}/calculator)`,
    `- [Model Compare](${SITE_URL}/compare)`,
    `- [Daily Briefings](${SITE_URL}/briefings)`,
    '',
  ].join('\n');
}

export function buildDatasetJsonLd(
  latestVerifiedAt: string = getOverallLatestVerifiedAt()
) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    name: 'ValueRate AI — 1st-Party Verified AI Model Pricing & Subscription Plan Ledger',
    description:
      '1st-party verified AI model API pricing, Epoch AI benchmarks, cost-per-task rankings, Pareto leaders, and subscription plan catalog updated daily.',
    url: SITE_URL,
    version: API_SCHEMA_VERSION,
    dateModified: latestVerifiedAt,
    isAccessibleForFree: true,
    creator: {
      '@type': 'Organization',
      name: 'ValueRate AI',
      url: SITE_URL,
    },
    distribution: [
      {
        '@type': 'DataDownload',
        name: 'Verified AI Models (JSON)',
        encodingFormat: 'application/json',
        contentUrl: `${SITE_URL}/api/v1/models.json`,
      },
      {
        '@type': 'DataDownload',
        name: 'Verified Subscription Plans (JSON)',
        encodingFormat: 'application/json',
        contentUrl: `${SITE_URL}/api/v1/plans.json`,
      },
      {
        '@type': 'DataDownload',
        name: 'Task Presets (JSON)',
        encodingFormat: 'application/json',
        contentUrl: `${SITE_URL}/api/v1/presets.json`,
      },
      {
        '@type': 'DataDownload',
        name: 'Verified Briefings (JSON)',
        encodingFormat: 'application/json',
        contentUrl: `${SITE_URL}/api/v1/briefings.json`,
      },
      {
        '@type': 'DataDownload',
        name: 'Precomputed Cost-per-Task & ValueRate Rankings (JSON)',
        encodingFormat: 'application/json',
        contentUrl: `${SITE_URL}/api/v1/rankings.json`,
      },
      {
        '@type': 'DataDownload',
        name: 'LLM Router Policy & Pareto Frontier (JSON)',
        encodingFormat: 'application/json',
        contentUrl: `${SITE_URL}/api/v1/router-policy.json`,
      },
      {
        '@type': 'DataDownload',
        name: 'OpenAPI 3.1.0 Specification (JSON)',
        encodingFormat: 'application/openapi+json',
        contentUrl: `${SITE_URL}/api/v1/openapi.json`,
      },
      {
        '@type': 'DataDownload',
        name: 'Verified Briefings Feed (RSS 2.0)',
        encodingFormat: 'application/rss+xml',
        contentUrl: `${SITE_URL}/rss.xml`,
      },
    ],
  };
}
