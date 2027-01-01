import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { APIContext } from 'astro';
import {
  BriefingsDatasetSchema,
  FirstPartyUrlSchema,
  ModelsDatasetSchema,
  PlansDatasetSchema,
  TaskPresetsDatasetSchema,
  type Model,
} from '../shared/schema.ts';
import {
  allowedModalitiesForPreset,
  batchCostPerTaskUsd,
  costPerTaskFromPreset,
  intelligenceForPreset,
  markParetoOptimal,
  resolveTaskCost,
  valueRateBreakdownForPreset,
} from '../shared/pricing.ts';
import { evaluateTwoTierRouting, solveWorkload } from '../shared/optimizer.ts';
import {
  API_SCHEMA_VERSION,
  BriefingsApiResponseSchema,
  ModelsApiResponseSchema,
  PlansApiResponseSchema,
  PresetsApiResponseSchema,
  RankingsApiResponseSchema,
  RouterPolicyApiResponseSchema,
  buildBriefingsPayload,
  buildDatasetJsonLd,
  buildLlmsTxt,
  buildModelsPayload,
  buildOpenApiDocument,
  buildPlansPayload,
  buildPresetsPayload,
  buildRankingsPayload,
  buildRouterPolicyPayload,
  buildRssXml,
  escapeXml,
  type RankingEntry,
  type RouterPolicyCandidate,
} from '../apps/web/src/lib/machine-readable.ts';
import { getModelProvenanceSummary } from '../apps/web/src/lib/data.ts';
import { GET as getModels } from '../apps/web/src/pages/api/v1/models.json.ts';
import { GET as getPlans } from '../apps/web/src/pages/api/v1/plans.json.ts';
import { GET as getPresets } from '../apps/web/src/pages/api/v1/presets.json.ts';
import { GET as getBriefings } from '../apps/web/src/pages/api/v1/briefings.json.ts';
import { GET as getRankings } from '../apps/web/src/pages/api/v1/rankings.json.ts';
import { GET as getRouterPolicy } from '../apps/web/src/pages/api/v1/router-policy.json.ts';
import { GET as getHistory } from '../apps/web/src/pages/api/v1/history.json.ts';
import { GET as getCorrections } from '../apps/web/src/pages/api/v1/corrections.json.ts';
import { GET as getIndex } from '../apps/web/src/pages/api/v1/index.json.ts';
import { GET as getOpenApi } from '../apps/web/src/pages/api/v1/openapi.json.ts';
import { GET as getRss } from '../apps/web/src/pages/rss.xml.ts';
import { GET as getLlmsTxt } from '../apps/web/src/pages/llms.txt.ts';

const dummyContext = {} as APIContext;
const rootDir = process.cwd();

const rawModels = ModelsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(rootDir, 'data/models.json'), 'utf-8'))
);
const rawPlans = PlansDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(rootDir, 'data/plans.json'), 'utf-8'))
);
const rawPresets = TaskPresetsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(rootDir, 'data/task-presets.json'), 'utf-8'))
);
const rawBriefings = BriefingsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(rootDir, 'data/briefings.json'), 'utf-8'))
);

const modelsById = new Map(rawModels.map((m) => [m.id, m]));

const FOUR_PROVENANCE_TIERS = [
  'first-party-doc',
  'multi-catalog',
  'single-catalog',
  'static-seed',
] as const;

type JsonSchema = Record<string, unknown>;

function matchesJsonType(value: unknown, expectedType: string): boolean {
  switch (expectedType) {
    case 'null':
      return value === null;
    case 'boolean':
      return typeof value === 'boolean';
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'array':
      return Array.isArray(value);
    case 'object':
      return typeof value === 'object' && value !== null && !Array.isArray(value);
    default:
      return false;
  }
}

function validateAgainstOpenApiSchema(
  value: unknown,
  schema: JsonSchema,
  componentSchemas: Record<string, JsonSchema>,
  path = '$'
): string[] {
  const errors: string[] = [];

  if (typeof schema.$ref === 'string') {
    const prefix = '#/components/schemas/';
    if (!schema.$ref.startsWith(prefix)) {
      return [`${path}: unsupported $ref ${schema.$ref}`];
    }
    const targetName = schema.$ref.slice(prefix.length);
    const targetSchema = componentSchemas[targetName];
    if (!targetSchema) {
      return [`${path}: unresolved $ref ${schema.$ref}`];
    }
    return validateAgainstOpenApiSchema(value, targetSchema, componentSchemas, path);
  }

  if (Array.isArray(schema.anyOf)) {
    const branches = schema.anyOf as JsonSchema[];
    const anyValid = branches.some(
      (branch) => validateAgainstOpenApiSchema(value, branch, componentSchemas, path).length === 0
    );
    if (!anyValid) {
      errors.push(`${path}: value does not satisfy anyOf schema`);
    }
  }

  if (Array.isArray(schema.oneOf)) {
    const branches = schema.oneOf as JsonSchema[];
    const matchCount = branches.filter(
      (branch) => validateAgainstOpenApiSchema(value, branch, componentSchemas, path).length === 0
    ).length;
    if (matchCount !== 1) {
      errors.push(`${path}: value matched ${matchCount} branches of oneOf (expected 1)`);
    }
  }

  if (Array.isArray(schema.allOf)) {
    for (const branch of schema.allOf as JsonSchema[]) {
      errors.push(...validateAgainstOpenApiSchema(value, branch, componentSchemas, path));
    }
  }

  if (schema.const !== undefined && value !== schema.const) {
    errors.push(`${path}: expected const ${JSON.stringify(schema.const)}`);
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`${path}: value ${JSON.stringify(value)} not in enum ${JSON.stringify(schema.enum)}`);
  }

  if (schema.type !== undefined) {
    const allowedTypes = Array.isArray(schema.type)
      ? (schema.type as string[])
      : [schema.type as string];
    if (!allowedTypes.some((t) => matchesJsonType(value, t))) {
      errors.push(`${path}: expected type ${allowedTypes.join('|')}, got ${value === null ? 'null' : typeof value}`);
      return errors;
    }
  }

  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      errors.push(`${path}: string length ${value.length} < minLength ${schema.minLength}`);
    }
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      errors.push(`${path}: string length ${value.length} > maxLength ${schema.maxLength}`);
    }
    if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern).test(value)) {
      errors.push(`${path}: string "${value}" does not match pattern ${schema.pattern}`);
    }
    if (schema.format === 'uri') {
      try {
        new URL(value);
      } catch {
        errors.push(`${path}: invalid uri "${value}"`);
      }
    }
    if (schema.format === 'date-time' && Number.isNaN(Date.parse(value))) {
      errors.push(`${path}: invalid date-time "${value}"`);
    }
  }

  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      errors.push(`${path}: ${value} < minimum ${schema.minimum}`);
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      errors.push(`${path}: ${value} > maximum ${schema.maximum}`);
    }
    if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum) {
      errors.push(`${path}: ${value} <= exclusiveMinimum ${schema.exclusiveMinimum}`);
    }
    if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum) {
      errors.push(`${path}: ${value} >= exclusiveMaximum ${schema.exclusiveMaximum}`);
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      errors.push(`${path}: array length ${value.length} < minItems ${schema.minItems}`);
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      errors.push(`${path}: array length ${value.length} > maxItems ${schema.maxItems}`);
    }
    if (schema.items && typeof schema.items === 'object' && !Array.isArray(schema.items)) {
      const itemSchema = schema.items as JsonSchema;
      for (let i = 0; i < value.length; i++) {
        errors.push(
          ...validateAgainstOpenApiSchema(value[i], itemSchema, componentSchemas, `${path}[${i}]`)
        );
      }
    }
  }

  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;

    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required as string[]) {
        if (!(reqKey in record)) {
          errors.push(`${path}: missing required property "${reqKey}"`);
        }
      }
    }

    for (const [key, propValue] of Object.entries(record)) {
      if (schema.propertyNames && typeof schema.propertyNames === 'object') {
        errors.push(
          ...validateAgainstOpenApiSchema(
            key,
            schema.propertyNames as JsonSchema,
            componentSchemas,
            `${path}.<key:${key}>`
          )
        );
      }
      if (key in properties) {
        errors.push(
          ...validateAgainstOpenApiSchema(
            propValue,
            properties[key],
            componentSchemas,
            `${path}.${key}`
          )
        );
      } else if (schema.additionalProperties === false) {
        errors.push(`${path}: unexpected additional property "${key}"`);
      } else if (
        schema.additionalProperties &&
        typeof schema.additionalProperties === 'object'
      ) {
        errors.push(
          ...validateAgainstOpenApiSchema(
            propValue,
            schema.additionalProperties as JsonSchema,
            componentSchemas,
            `${path}.${key}`
          )
        );
      }
    }
  }

  return errors;
}

function allowsNull(propSchema: JsonSchema): boolean {
  if (Array.isArray(propSchema.type) && propSchema.type.includes('null')) {
    return true;
  }
  if (Array.isArray(propSchema.anyOf)) {
    return (propSchema.anyOf as JsonSchema[]).some((b) => b.type === 'null');
  }
  if (Array.isArray(propSchema.oneOf)) {
    return (propSchema.oneOf as JsonSchema[]).some((b) => b.type === 'null');
  }
  return false;
}

describe('static JSON API endpoints (/api/v1/*.json)', () => {
  it('models.json returns valid envelope matching ModelsDatasetSchema and 1st-party URLs', async () => {
    const res = await getModels(dummyContext);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /application\/json/);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');

    const payload = ModelsApiResponseSchema.parse(await res.json());
    assert.equal(payload.schemaVersion, API_SCHEMA_VERSION);
    assert.equal(payload.data.length, rawModels.length);
    for (const model of payload.data) {
      for (const url of model.sourceUrls) {
        assert.equal(FirstPartyUrlSchema.safeParse(url).success, true, url);
      }
    }
  });

  it('plans.json returns valid envelope matching PlansDatasetSchema', async () => {
    const res = await getPlans(dummyContext);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');

    const payload = PlansApiResponseSchema.parse(await res.json());
    assert.equal(payload.schemaVersion, API_SCHEMA_VERSION);
    assert.equal(payload.data.length, rawPlans.length);
  });

  it('presets.json returns valid envelope matching all task presets', async () => {
    const res = await getPresets(dummyContext);
    assert.equal(res.status, 200);

    const payload = PresetsApiResponseSchema.parse(await res.json());
    assert.equal(payload.schemaVersion, API_SCHEMA_VERSION);
    assert.equal(payload.data.length, rawPresets.length);
    assert.deepEqual(
      payload.data.map((p) => p.id),
      rawPresets.map((p) => p.id)
    );
  });

  it('briefings.json returns valid envelope sorted newest-first', async () => {
    const res = await getBriefings(dummyContext);
    assert.equal(res.status, 200);

    const payload = BriefingsApiResponseSchema.parse(await res.json());
    assert.equal(payload.schemaVersion, API_SCHEMA_VERSION);
    assert.equal(payload.data.length, rawBriefings.length);
    for (let i = 1; i < payload.data.length; i++) {
      assert.ok(
        payload.data[i - 1].detectedAt >= payload.data[i].detectedAt,
        'briefings should be sorted descending by detectedAt'
      );
    }
  });

  it('rankings.json matches valueRateBreakdownForPreset and markParetoOptimal across all task presets', async () => {
    const res = await getRankings(dummyContext);
    assert.equal(res.status, 200);

    const payload = RankingsApiResponseSchema.parse(await res.json());
    assert.equal(payload.schemaVersion, API_SCHEMA_VERSION);
    assert.equal(payload.data.presets.length, rawPresets.length);

    for (const preset of rawPresets) {
      const presetBlock = payload.data.presets.find((p) => p.presetId === preset.id);
      assert.ok(presetBlock, `missing preset ${preset.id} in rankings.json`);

      const allowed = allowedModalitiesForPreset(preset);
      const eligible = rawModels.filter(
        (m) => m.status === 'active' && allowed.includes(m.modality)
      );
      const expectedPareto = markParetoOptimal(
        eligible,
        preset,
        (m) => costPerTaskFromPreset(m, preset),
        (m) => intelligenceForPreset(m, preset.id)
      );

      assert.equal(presetBlock.rankings.length, eligible.length, preset.id);
      assert.equal(presetBlock.audioMinutes, preset.audioMinutes ?? null, `${preset.id} audioMinutes`);
      assert.equal(presetBlock.imageCount, preset.imageCount ?? null, `${preset.id} imageCount`);
      assert.equal(presetBlock.videoSeconds, preset.videoSeconds ?? null, `${preset.id} videoSeconds`);

      for (const model of eligible) {
        const entry: RankingEntry | undefined = presetBlock.rankings.find(
          (r) => r.modelId === model.id
        );
        assert.ok(entry, `missing model ${model.id} in preset ${preset.id}`);

        const expected = valueRateBreakdownForPreset(model, preset);
        assert.equal(entry.valueScore, expected.valueScore, `${preset.id}:${model.id} valueScore`);
        assert.equal(entry.costPerTask, expected.costPerTask, `${preset.id}:${model.id} costPerTask`);
        assert.equal(entry.costPerTaskUsd, expected.costPerTask, `${preset.id}:${model.id} costPerTaskUsd`);
        assert.equal(entry.performanceScore, expected.performanceScore, `${preset.id}:${model.id} performanceScore`);
        assert.equal(entry.costScore, expected.costScore, `${preset.id}:${model.id} costScore`);
        assert.equal(entry.isPareto, expectedPareto.get(model.id) ?? false, `${preset.id}:${model.id} isPareto`);
        assert.deepEqual(
          entry.pricingProvenance,
          model.pricingProvenance,
          `${preset.id}:${model.id} pricingProvenance`
        );

        const discount = model.officialPricing.batchDiscountPercent;
        if (discount === null || discount <= 0 || expected.costPerTask === null) {
          assert.equal(
            entry.batchCostPerTaskUsd,
            null,
            `${preset.id}:${model.id} undiscounted model must have batchCostPerTaskUsd === null`
          );
        } else {
          const expectedBatch = expected.costPerTask * (1 - discount / 100);
          assert.ok(
            entry.batchCostPerTaskUsd !== null &&
              Math.abs(entry.batchCostPerTaskUsd - expectedBatch) < 1e-12,
            `${preset.id}:${model.id} batchCostPerTaskUsd`
          );
        }
      }

      const expectedParetoIds = new Set(
        eligible.filter((m) => expectedPareto.get(m.id)).map((m) => m.id)
      );
      assert.deepEqual(new Set(presetBlock.paretoModelIds), expectedParetoIds, preset.id);
    }
  });

  it('router-policy.json exposes consistent Pareto frontier and fallback chains across all task presets', async () => {
    const res = await getRouterPolicy(dummyContext);
    assert.equal(res.status, 200);

    const payload = RouterPolicyApiResponseSchema.parse(await res.json());
    assert.equal(payload.schemaVersion, API_SCHEMA_VERSION);
    assert.deepEqual(
      Object.keys(payload.data.presets).sort(),
      rawPresets.map((p) => p.id).sort()
    );

    const assertCandidateIntegrity = (candidate: RouterPolicyCandidate | null, context: string) => {
      if (!candidate) return;
      const sourceModel = modelsById.get(candidate.modelId);
      assert.ok(sourceModel, `${context}: unknown modelId ${candidate.modelId}`);
      assert.deepEqual(
        candidate.pricingProvenance,
        sourceModel.pricingProvenance,
        `${context}: pricingProvenance mismatch`
      );
      if (
        sourceModel.officialPricing.batchDiscountPercent === null ||
        sourceModel.officialPricing.batchDiscountPercent <= 0
      ) {
        assert.equal(
          candidate.batchCostPerTaskUsd,
          null,
          `${context}: undiscounted model must have null batchCostPerTaskUsd`
        );
      }
    };

    const rankingsPayload = buildRankingsPayload(rawModels, rawPresets);
    const modelById = new Map(rawModels.map((m) => [m.id, m]));
    const presetById = new Map(rawPresets.map((p) => [p.id, p]));

    for (const presetBlock of rankingsPayload.data.presets) {
      const policy = payload.data.presets[presetBlock.presetId];
      const preset = presetById.get(presetBlock.presetId)!;
      assert.ok(policy, presetBlock.presetId);
      assert.deepEqual(
        policy.paretoFrontier.map((c) => c.modelId),
        presetBlock.paretoModelIds,
        `${presetBlock.presetId} paretoFrontier`
      );
      assertCandidateIntegrity(policy.bestValue, `${presetBlock.presetId}.bestValue`);
      assertCandidateIntegrity(policy.lowestCost, `${presetBlock.presetId}.lowestCost`);
      assertCandidateIntegrity(policy.highestPerformance, `${presetBlock.presetId}.highestPerformance`);
      assertCandidateIntegrity(policy.byTier.frontier, `${presetBlock.presetId}.byTier.frontier`);
      assertCandidateIntegrity(policy.byTier.balanced, `${presetBlock.presetId}.byTier.balanced`);
      assertCandidateIntegrity(policy.byTier.economy, `${presetBlock.presetId}.byTier.economy`);
      for (const candidate of policy.paretoFrontier) {
        assert.equal(candidate.isPareto, true);
        assert.notEqual(candidate.costPerTaskUsd, null);
        assert.notEqual(candidate.performanceScore, null);
        assertCandidateIntegrity(candidate, `${presetBlock.presetId}.paretoFrontier:${candidate.modelId}`);
      }
      for (const candidate of policy.fallbackChain) {
        assertCandidateIntegrity(candidate, `${presetBlock.presetId}.fallbackChain:${candidate.modelId}`);
      }

      // Fallback chain must have no duplicate model IDs, respect the length cap, and retain all Pareto leaders
      const fallbackIds = policy.fallbackChain.map((c) => c.modelId);
      assert.equal(new Set(fallbackIds).size, fallbackIds.length);
      assert.ok(
        policy.fallbackChain.length <= Math.max(10, policy.paretoFrontier.length),
        `${presetBlock.presetId} fallbackChain exceeds cap (${policy.fallbackChain.length})`
      );
      const fallbackIdSet = new Set(fallbackIds);
      for (const paretoCandidate of policy.paretoFrontier) {
        assert.ok(
          fallbackIdSet.has(paretoCandidate.modelId),
          `${presetBlock.presetId} fallbackChain missing Pareto leader ${paretoCandidate.modelId}`
        );
      }

      // Verify all 6 added candidate metadata fields match ModelSchema values exactly
      const allCandidates = [
        ...policy.fallbackChain,
        ...policy.unbenchmarkedPriced,
        ...(policy.batchPolicy?.fallbackChain ?? []),
      ];
      for (const candidate of allCandidates) {
        const source = modelById.get(candidate.modelId);
        assert.ok(source, `missing source model ${candidate.modelId}`);
        assert.equal(candidate.contextWindow, source.contextWindow);
        assert.equal(candidate.maxOutputTokens, source.maxOutputTokens);
        assert.equal(candidate.longContextThreshold, source.officialPricing.longContextThreshold);
        assert.equal(candidate.batchDiscountPercent, source.officialPricing.batchDiscountPercent);
        assert.deepEqual(candidate.pricingProvenance, source.pricingProvenance);
        assert.equal(candidate.lastVerifiedAt, source.lastVerifiedAt);
      }

      if (preset.modality === 'text') {
        // Quality gate: zero unbenchmarked models in text fallbackChain
        for (const candidate of policy.fallbackChain) {
          assert.notEqual(
            candidate.performanceScore,
            null,
            `${preset.id} fallbackChain must not include unbenchmarked model ${candidate.modelId}`
          );
        }

        // Provider diversity: avoid consecutive duplicate providers when multiple providers exist
        const uniqueProviders = new Set(policy.fallbackChain.map((c) => c.provider));
        if (uniqueProviders.size > 1) {
          for (let i = 1; i < policy.fallbackChain.length; i++) {
            assert.notEqual(
              policy.fallbackChain[i].provider,
              policy.fallbackChain[i - 1].provider,
              `${preset.id} fallbackChain has consecutive duplicate provider at index ${i}`
            );
          }
        }

        // Batch policy matches solveWorkload(useBatchDiscount=true) and flips lowestCost to a batch-discounted winner
        assert.ok(policy.batchPolicy, `${preset.id} must include batchPolicy`);
        assertCandidateIntegrity(policy.batchPolicy.bestValue, `${preset.id}.batchPolicy.bestValue`);
        assertCandidateIntegrity(policy.batchPolicy.lowestCost, `${preset.id}.batchPolicy.lowestCost`);
        assertCandidateIntegrity(
          policy.batchPolicy.highestPerformance,
          `${preset.id}.batchPolicy.highestPerformance`
        );
        assertCandidateIntegrity(
          policy.batchPolicy.byTier.frontier,
          `${preset.id}.batchPolicy.byTier.frontier`
        );
        assertCandidateIntegrity(
          policy.batchPolicy.byTier.balanced,
          `${preset.id}.batchPolicy.byTier.balanced`
        );
        assertCandidateIntegrity(
          policy.batchPolicy.byTier.economy,
          `${preset.id}.batchPolicy.byTier.economy`
        );
        for (const candidate of policy.batchPolicy.paretoFrontier) {
          assert.equal(candidate.isPareto, true);
          assertCandidateIntegrity(
            candidate,
            `${preset.id}.batchPolicy.paretoFrontier:${candidate.modelId}`
          );
        }

        const taskInput = {
          inputTokens: preset.inputTokens,
          cachedInputTokens: preset.cachedInputTokens,
          outputTokens: preset.outputTokens,
        };
        const standardById = new Map(policy.fallbackChain.map((c) => [c.modelId, c]));
        const batchCandidates = [
          policy.batchPolicy.bestValue,
          policy.batchPolicy.lowestCost,
          policy.batchPolicy.highestPerformance,
          policy.batchPolicy.byTier.frontier,
          policy.batchPolicy.byTier.balanced,
          policy.batchPolicy.byTier.economy,
          ...policy.batchPolicy.paretoFrontier,
          ...policy.batchPolicy.fallbackChain,
        ].filter((c): c is RouterPolicyCandidate => c !== null);

        for (const candidate of batchCandidates) {
          assertCandidateIntegrity(
            candidate,
            `${preset.id}.batchPolicy:${candidate.modelId}`
          );
          assert.ok(
            candidate.batchDiscountPercent !== null && candidate.batchDiscountPercent > 0,
            `${preset.id}.batchPolicy:${candidate.modelId} must have batchDiscountPercent > 0`
          );
          assert.notEqual(
            candidate.batchCostPerTaskUsd,
            null,
            `${preset.id}.batchPolicy:${candidate.modelId} must have non-null batchCostPerTaskUsd`
          );
          const source = modelById.get(candidate.modelId)!;
          assert.equal(
            candidate.batchCostPerTaskUsd,
            batchCostPerTaskUsd(source, taskInput),
            `${preset.id}.batchPolicy:${candidate.modelId} batchCostPerTaskUsd must match shared/pricing`
          );
          const matchingStandard = standardById.get(candidate.modelId);
          if (matchingStandard) {
            assert.equal(
              candidate.batchCostPerTaskUsd,
              matchingStandard.batchCostPerTaskUsd,
              `${preset.id}.batchPolicy:${candidate.modelId} batchCostPerTaskUsd must match standard fallbackChain`
            );
          }
        }

        // Batch fallback chain must be deduplicated, capped, retain Pareto leaders, and maintain provider diversity
        const batchFallbackIds = policy.batchPolicy.fallbackChain.map((c) => c.modelId);
        assert.equal(new Set(batchFallbackIds).size, batchFallbackIds.length);
        assert.ok(
          policy.batchPolicy.fallbackChain.length <=
            Math.max(10, policy.batchPolicy.paretoFrontier.length),
          `${preset.id} batchPolicy.fallbackChain exceeds cap (${policy.batchPolicy.fallbackChain.length})`
        );
        const batchFallbackIdSet = new Set(batchFallbackIds);
        for (const paretoCandidate of policy.batchPolicy.paretoFrontier) {
          assert.ok(
            batchFallbackIdSet.has(paretoCandidate.modelId),
            `${preset.id} batchPolicy.fallbackChain missing Pareto leader ${paretoCandidate.modelId}`
          );
        }
        const uniqueBatchProviders = new Set(policy.batchPolicy.fallbackChain.map((c) => c.provider));
        if (uniqueBatchProviders.size > 1) {
          for (let i = 1; i < policy.batchPolicy.fallbackChain.length; i++) {
            assert.notEqual(
              policy.batchPolicy.fallbackChain[i].provider,
              policy.batchPolicy.fallbackChain[i - 1].provider,
              `${preset.id} batchPolicy.fallbackChain has consecutive duplicate provider at index ${i}`
            );
          }
        }

        // batchPolicy는 batch 할인 공개 모델만 집계하므로 기대치도 동일 모델 집합에서 계산
        const batchDomainModels = rawModels.filter(
          (m) =>
            m.officialPricing.batchDiscountPercent !== null &&
            m.officialPricing.batchDiscountPercent > 0
        );
        const expectedBatchMinCost = solveWorkload(batchDomainModels, [], rawPresets, {
          presetId: preset.id,
          inputTokens: preset.inputTokens,
          cachedInputTokens: preset.cachedInputTokens,
          outputTokens: preset.outputTokens,
          monthlyRuns: preset.runsPerMonthHeavy,
          useBatchDiscount: true,
          objective: 'min-cost',
          minScore: null,
          maxMonthlyBudgetUsd: null,
          directBenchmarkOnly: false,
        });
        assert.equal(
          policy.batchPolicy.lowestCost?.modelId,
          expectedBatchMinCost.recommended?.model.id,
          `${preset.id} batchPolicy.lowestCost must match solveWorkload`
        );
        assert.ok(
          policy.lowestCost && policy.batchPolicy.lowestCost,
          `${preset.id} must have standard and batch lowestCost picks`
        );
        assert.ok(
          (policy.batchPolicy.lowestCost.batchCostPerTaskUsd ?? Number.POSITIVE_INFINITY) <=
            (policy.batchPolicy.lowestCost.costPerTaskUsd ?? 0),
          `${preset.id} batchPolicy.lowestCost batch discount must reduce its own standard cost`
        );

        // Two-tier policies match evaluateTwoTierRouting in shared/optimizer.ts
        assert.ok(policy.twoTierPolicies.length >= 1, `${preset.id} must emit at least one twoTierPolicies entry`);
        for (const entry of policy.twoTierPolicies) {
          const expected = evaluateTwoTierRouting(rawModels, [], rawPresets, {
            workload: {
              presetId: preset.id,
              inputTokens: preset.inputTokens,
              cachedInputTokens: preset.cachedInputTokens,
              outputTokens: preset.outputTokens,
              monthlyRuns: entry.monthlyRuns,
              useBatchDiscount: entry.useBatchDiscount,
            },
            primaryModelId: entry.primary.modelId,
            fallbackModelId: entry.fallback.modelId,
            primaryTrafficRatio: entry.primaryTrafficRatio,
          });
          assert.ok(expected, `${preset.id}:${entry.id} evaluateTwoTierRouting`);
          assert.equal(entry.blendedCostPerTaskUsd, expected.blendedCostPerTaskUsd);
          assert.equal(entry.blendedMonthlyUsd, expected.blendedMonthlyUsd);
          assert.equal(entry.singleFallbackMonthlyUsd, expected.fallbackMonthlyUsd);
          assert.equal(entry.savingsUsd, expected.savingsUsd);
          assert.equal(entry.savingsPercent, expected.savingsPercent);
          assert.equal(entry.blendedScore, expected.blendedScore);
          assert.equal(entry.providerDiverse, entry.primary.provider !== entry.fallback.provider);
        }
      } else {
        // Non-text presets omit twoTierPolicies, emit batchCostPerTaskUsd for discounted models,
        // and emit batchPolicy whenever at least one active model offers a batch discount.
        assert.deepEqual(policy.twoTierPolicies, [], `${preset.id} twoTierPolicies must be empty`);
        const discountedEntries = presetBlock.rankings.filter((r) => r.batchCostPerTaskUsd !== null);

        for (const entry of presetBlock.rankings) {
          const src = modelById.get(entry.modelId)!;
          const discount = src.officialPricing.batchDiscountPercent;
          if (discount !== null && discount > 0 && entry.costPerTaskUsd !== null) {
            const expectedBatch = entry.costPerTaskUsd * (1 - discount / 100);
            assert.ok(
              entry.batchCostPerTaskUsd !== null &&
                Math.abs(entry.batchCostPerTaskUsd - expectedBatch) < 1e-12,
              `rankings ${preset.id}:${entry.modelId} batchCostPerTaskUsd mismatch`
            );
          } else {
            assert.equal(
              entry.batchCostPerTaskUsd,
              null,
              `rankings ${preset.id}:${entry.modelId} undiscounted batchCostPerTaskUsd must be null`
            );
          }
        }

        if (discountedEntries.length === 0) {
          assert.equal(policy.batchPolicy, null, `${preset.id} batchPolicy must be null when no model has batch discount`);
        } else {
          assert.ok(policy.batchPolicy, `${preset.id} must emit batchPolicy when discounted non-text models exist`);
          assert.ok(
            policy.batchPolicy.lowestCost && policy.batchPolicy.lowestCost.batchCostPerTaskUsd !== null,
            `${preset.id} batchPolicy.lowestCost must reflect discounted non-text model`
          );
          if (preset.id === 'video-generation') {
            assert.equal(policy.batchPolicy.lowestCost.modelId, 'gemini-omni-1.2-flash');
            assert.equal(policy.batchPolicy.lowestCost.batchCostPerTaskUsd, 0.75);
          }
        }
      }
    }
  });

  it('all 10 /api/v1/*.json handlers emit compact JSON without indentation or trailing newline', async () => {
    const endpoints: Array<[string, typeof getModels]> = [
      ['models.json', getModels],
      ['plans.json', getPlans],
      ['presets.json', getPresets],
      ['briefings.json', getBriefings],
      ['rankings.json', getRankings],
      ['router-policy.json', getRouterPolicy],
      ['history.json', getHistory],
      ['corrections.json', getCorrections],
      ['index.json', getIndex],
      ['openapi.json', getOpenApi],
    ];

    for (const [name, handler] of endpoints) {
      const res = await handler(dummyContext);
      assert.equal(res.status, 200, `${name} status`);
      assert.match(res.headers.get('content-type') ?? '', /application\/json/, `${name} content-type`);
      assert.equal(res.headers.get('access-control-allow-origin'), '*', `${name} CORS`);

      const body = await res.text();
      assert.equal(
        body,
        JSON.stringify(JSON.parse(body)),
        `${name} response body should be compact JSON`
      );
    }
  });
});

describe('null-preserving pricing and benchmark rules', () => {
  it('preserves null for undisclosed pricing and benchmarks in rankings and router policy', () => {
    const undisclosedModel: Model = {
      ...structuredClone(rawModels[0]),
      id: 'synthetic-undisclosed-model',
      apiModelId: 'synthetic/undisclosed',
      name: 'Synthetic Undisclosed',
      modality: 'text',
      status: 'active',
      benchmarks: {
        general: null,
        coding: null,
        reasoning: null,
        sourceUrl: null,
      },
      officialPricing: {
        inputPer1M: null,
        outputPer1M: null,
        cachedInputPer1M: null,
        cacheWriteInputPer1M: null,
        longContextThreshold: null,
        longContextInputPer1M: null,
        longContextCachedInputPer1M: null,
        longContextCacheWriteInputPer1M: null,
        longContextOutputPer1M: null,
        batchDiscountPercent: null,
        unitNote: 'Undisclosed enterprise rate',
      },
    };

    const rankings = buildRankingsPayload([undisclosedModel, ...rawModels], rawPresets);
    const coding = rankings.data.presets.find((p) => p.presetId === 'coding')!;
    const entry = coding.rankings.find((r) => r.modelId === 'synthetic-undisclosed-model')!;
    assert.ok(entry);
    assert.equal(entry.rank, null);
    assert.equal(entry.costPerTask, null);
    assert.equal(entry.costPerTaskUsd, null);
    assert.equal(entry.batchCostPerTaskUsd, null);
    assert.equal(entry.effectiveRatePer1M, null);
    assert.equal(entry.performanceScore, null);
    assert.equal(entry.costScore, null);
    assert.equal(entry.valueScore, null);
    assert.equal(entry.metric, null);
    assert.equal(entry.isPareto, false);

    const policy = buildRouterPolicyPayload([undisclosedModel], rawPresets);
    const codingPolicy = policy.data.presets['coding'];
    assert.equal(codingPolicy.bestValue, null);
    assert.equal(codingPolicy.lowestCost, null);
    assert.equal(codingPolicy.highestPerformance, null);
    assert.deepEqual(codingPolicy.paretoFrontier, []);
    assert.deepEqual(codingPolicy.fallbackChain, []);
  });

  it('ranks non-text batchPolicy by effective batch cost and emits null when no model has a batch discount', () => {
    const videoPreset = rawPresets.find((p) => p.id === 'video-generation')!;
    const omni = rawModels.find((m) => m.id === 'gemini-omni-1.2-flash')!;
    const cheaperStandardUndiscounted: Model = {
      ...structuredClone(omni),
      id: 'synthetic-video-standard-cheap',
      name: 'Synthetic Video Standard Cheap',
      provider: 'OpenAI',
      officialPricing: {
        ...omni.officialPricing,
        batchDiscountPercent: null,
        nativePricing: {
          unit: 'per_video_second',
          rateUsd: 0.1, // $1.00 for 10s (cheaper than $1.50 standard, pricier than $0.75 batch)
          tierQualifier: null,
          sourceUrl: null,
        },
      },
    };
    const zeroDiscountVideo: Model = {
      ...structuredClone(omni),
      id: 'synthetic-video-zero-batch',
      name: 'Synthetic Video Zero Batch',
      officialPricing: {
        ...omni.officialPricing,
        batchDiscountPercent: 0,
      },
    };

    const mixedPolicy = buildRouterPolicyPayload(
      [omni, cheaperStandardUndiscounted],
      [videoPreset]
    ).data.presets[videoPreset.id];
    assert.equal(mixedPolicy.lowestCost?.modelId, cheaperStandardUndiscounted.id);
    assert.equal(mixedPolicy.lowestCost?.costPerTaskUsd, 1.0);
    assert.equal(mixedPolicy.lowestCost?.batchCostPerTaskUsd, null);
    assert.ok(mixedPolicy.batchPolicy, 'batchPolicy must be present when any non-text model has a discount');
    assert.equal(mixedPolicy.batchPolicy.lowestCost?.modelId, omni.id);
    assert.equal(mixedPolicy.batchPolicy.lowestCost?.batchCostPerTaskUsd, 0.75);
    assert.equal(mixedPolicy.batchPolicy.fallbackChain[0]?.modelId, omni.id);

    const undiscountedOnlyPolicy = buildRouterPolicyPayload(
      [cheaperStandardUndiscounted, zeroDiscountVideo],
      [videoPreset]
    ).data.presets[videoPreset.id];
    assert.equal(undiscountedOnlyPolicy.batchPolicy, null);
  });

  it('returns null from batchCostPerTaskUsd for undiscounted models while preserving resolveTaskCost standard fallback', () => {
    const codingPreset = rawPresets.find((p) => p.id === 'coding')!;
    const task = {
      inputTokens: codingPreset.inputTokens,
      cachedInputTokens: codingPreset.cachedInputTokens,
      outputTokens: codingPreset.outputTokens,
    };

    const pricedActiveText = rawModels.filter(
      (m) =>
        m.status === 'active' &&
        m.modality === 'text' &&
        m.officialPricing.inputPer1M !== null &&
        m.officialPricing.outputPer1M !== null
    );
    assert.ok(pricedActiveText.length > 0);

    let discountedCount = 0;
    let undiscountedCount = 0;
    for (const model of pricedActiveText) {
      const std = resolveTaskCost(model, task, { executionMode: 'standard' }).costPerTask;
      const resolvedBatch = resolveTaskCost(model, task, { executionMode: 'batch' });
      const batch = batchCostPerTaskUsd(model, task);

      if (model.officialPricing.batchDiscountPercent === null || model.officialPricing.batchDiscountPercent <= 0) {
        undiscountedCount++;
        assert.equal(batch, null, `${model.id} should return null batchCostPerTaskUsd`);
        assert.equal(
          resolvedBatch.costPerTask,
          std,
          `${model.id} resolveTaskCost must keep standard-cost fallback`
        );
        assert.equal(resolvedBatch.appliedBatchDiscountPercent, null);
      } else {
        discountedCount++;
        assert.ok(batch !== null, `${model.id} should return numeric batchCostPerTaskUsd`);
        const expected = std! * (1 - model.officialPricing.batchDiscountPercent / 100);
        assert.ok(Math.abs(batch - expected) < 1e-12, model.id);
      }
    }
    assert.ok(discountedCount > 0, 'expected at least one batch-discounted model');
    assert.ok(undiscountedCount > 0, 'expected at least one undiscounted model');
  });

  it('sets batchPolicy to null when no active text models have a batch discount', () => {
    const undiscountedModels = rawModels.filter(
      (m) =>
        m.officialPricing.batchDiscountPercent === null ||
        m.officialPricing.batchDiscountPercent <= 0
    );
    assert.ok(undiscountedModels.length > 0, 'expected undiscounted models in catalog');

    const policy = buildRouterPolicyPayload(undiscountedModels, rawPresets);
    for (const preset of rawPresets) {
      const presetPolicy = policy.data.presets[preset.id];
      assert.ok(presetPolicy, preset.id);
      assert.equal(presetPolicy.batchPolicy, null, `${preset.id} batchPolicy must be null`);
      for (const candidate of presetPolicy.fallbackChain) {
        assert.equal(
          candidate.batchCostPerTaskUsd,
          null,
          `${preset.id}:${candidate.modelId} batchCostPerTaskUsd must be null`
        );
      }
    }
  });

  it('keeps /api/v1/router-policy.json payload size bounded below the uncapped baseline', () => {
    const rawJson = JSON.stringify(buildRouterPolicyPayload(rawModels, rawPresets));
    const byteLength = Buffer.byteLength(rawJson, 'utf-8');
    assert.ok(
      byteLength < 260_000,
      `expected router-policy.json raw size < 260,000 B after batch filtering, fallback cap, and off-peak policy (#159), got ${byteLength} B`
    );
  });
});

describe('OpenAPI 3.1.0, RSS 2.0, llms.txt, and headers', () => {
  it('openapi.json derives schemas from Zod, includes all fields, reflects dynamic preset count, and validates all live /api/v1/*.json payloads', async () => {
    const res = await getOpenApi(dummyContext);
    assert.equal(res.status, 200);

    const spec = (await res.json()) as {
      openapi: string;
      info: { summary: string; description: string };
      paths: Record<
        string,
        {
          get: {
            description: string;
            responses: {
              '200': {
                content: { 'application/json': { schema: JsonSchema } };
              };
            };
          };
        }
      >;
      components: {
        schemas: Record<string, JsonSchema>;
      };
    };

    assert.equal(spec.openapi, '3.1.0');
    const expectedPaths = [
      '/api/v1/models.json',
      '/api/v1/plans.json',
      '/api/v1/presets.json',
      '/api/v1/briefings.json',
      '/api/v1/rankings.json',
      '/api/v1/router-policy.json',
      '/api/v1/openapi.json',
    ];
    for (const p of expectedPaths) {
      assert.ok(spec.paths[p], `OpenAPI missing path ${p}`);
    }

    // Dynamic preset count in OpenAPI path descriptions (no hardcoded 5)
    assert.ok(
      spec.paths['/api/v1/presets.json'].get.description.includes(`${rawPresets.length}`),
      'presets.json description should include dynamic preset count'
    );
    assert.ok(
      spec.paths['/api/v1/rankings.json'].get.description.includes(`${rawPresets.length}`),
      'rankings.json description should include dynamic preset count'
    );
    assert.ok(
      !spec.paths['/api/v1/presets.json'].get.description.includes('5 canonical'),
      'presets.json description must not hardcode 5 presets'
    );

    // Accurate four-tier provenance copy (no blanket 1st-party verified model claims)
    for (const tier of FOUR_PROVENANCE_TIERS) {
      assert.ok(spec.info.summary.includes(tier), `OpenAPI info.summary missing tier ${tier}`);
      assert.ok(spec.info.description.includes(tier), `OpenAPI info.description missing tier ${tier}`);
    }
    assert.ok(
      !/1st-party verified AI model/i.test(spec.info.summary),
      'OpenAPI info.summary must not claim all models are 1st-party verified'
    );

    // Verify all newer fields & constraints are present in generated OpenAPI schemas
    const schemas = spec.components.schemas;
    assert.deepEqual(schemas.ModelsEnvelope.required, [
      'schemaVersion',
      'generatedAt',
      'latestVerifiedAt',
      'data',
    ]);
    const officialPricingProps = schemas.OfficialPricing.properties as Record<string, JsonSchema>;
    for (const field of [
      'inputPer1M',
      'outputPer1M',
      'cachedInputPer1M',
      'longContextInputPer1M',
      'longContextCachedInputPer1M',
      'longContextOutputPer1M',
      'nativePricing',
    ]) {
      assert.ok(field in officialPricingProps, `OfficialPricing missing ${field}`);
      assert.equal(allowsNull(officialPricingProps[field]), true, `OfficialPricing.${field} should allow null`);
    }

    const modelProps = schemas.Model.properties as Record<string, JsonSchema>;
    assert.equal(modelProps.pricingProvenance.$ref, '#/components/schemas/PricingProvenance');
    const rankingProps = schemas.RankingEntry.properties as Record<string, JsonSchema>;
    assert.equal(rankingProps.pricingProvenance.$ref, '#/components/schemas/PricingProvenance');
    const routerCandidateProps = schemas.RouterPolicyCandidate.properties as Record<string, JsonSchema>;
    assert.equal(routerCandidateProps.pricingProvenance.$ref, '#/components/schemas/PricingProvenance');

    // Verify all new RouterPolicyCandidate and PresetRouterPolicy fields are documented in OpenAPI
    const candidateRequired = (schemas.RouterPolicyCandidate.required ?? []) as string[];
    for (const field of [
      'contextWindow',
      'maxOutputTokens',
      'longContextThreshold',
      'batchDiscountPercent',
      'pricingProvenance',
      'lastVerifiedAt',
    ]) {
      assert.ok(routerCandidateProps[field], `OpenAPI RouterPolicyCandidate missing property ${field}`);
      assert.ok(candidateRequired.includes(field), `OpenAPI RouterPolicyCandidate missing required ${field}`);
    }

    const presetPolicyProps = schemas.PresetRouterPolicy.properties as Record<string, JsonSchema>;
    const presetPolicyRequired = (schemas.PresetRouterPolicy.required ?? []) as string[];
    for (const field of ['batchPolicy', 'twoTierPolicies', 'unbenchmarkedPriced']) {
      assert.ok(presetPolicyProps[field], `OpenAPI PresetRouterPolicy missing property ${field}`);
      assert.ok(presetPolicyRequired.includes(field), `OpenAPI PresetRouterPolicy missing required ${field}`);
    }
    assert.ok(schemas.PricingProvenance, 'OpenAPI missing PricingProvenance');
    assert.ok(schemas.BatchRouterPolicy, 'OpenAPI missing BatchRouterPolicy');
    assert.ok(schemas.TwoTierPolicyEntry, 'OpenAPI missing TwoTierPolicyEntry');

    const planProps = schemas.Plan.properties as Record<string, JsonSchema>;
    assert.ok('monthlyCreditAllowanceUsd' in planProps, 'Plan missing monthlyCreditAllowanceUsd');
    assert.ok('overageCreditMultiplier' in planProps, 'Plan missing overageCreditMultiplier');

    const presetProps = schemas.TaskPreset.properties as Record<string, JsonSchema>;
    assert.ok('audioMinutes' in presetProps, 'TaskPreset missing audioMinutes');
    assert.ok('imageCount' in presetProps, 'TaskPreset missing imageCount');
    assert.ok('videoSeconds' in presetProps, 'TaskPreset missing videoSeconds');
    assert.equal(presetProps.inputTokens.minimum, 0, 'TaskPreset.inputTokens must allow 0');
    assert.equal(presetProps.outputTokens.minimum, 0, 'TaskPreset.outputTokens must allow 0');

    const briefingTypeEnum = (
      (schemas.Briefing.properties as Record<string, JsonSchema>).type.enum ?? []
    ) as string[];
    assert.ok(briefingTypeEnum.includes('price-increase'), 'Briefing.type must include price-increase');

    // Negative sanity checks: confirm our OpenAPI schema validator actually rejects invalid payloads
    assert.ok(
      validateAgainstOpenApiSchema({ invalid: true }, { $ref: '#/components/schemas/ModelsEnvelope' }, schemas).length > 0,
      'validator must reject missing required fields'
    );
    assert.ok(
      validateAgainstOpenApiSchema(
        { ...rawPresets[0], inputTokens: -1 },
        { $ref: '#/components/schemas/TaskPreset' },
        schemas
      ).length > 0,
      'validator must reject negative inputTokens'
    );
    assert.ok(
      validateAgainstOpenApiSchema(
        { ...rawPresets[0], unexpectedExtraField: true },
        { $ref: '#/components/schemas/TaskPreset' },
        schemas
      ).length > 0,
      'validator must reject unexpected additionalProperties'
    );

    // Validate every live /api/v1/*.json payload against its OpenAPI 3.1.0 response schema
    const liveEndpoints: Array<[string, () => Response | Promise<Response>]> = [
      ['/api/v1/models.json', () => getModels(dummyContext)],
      ['/api/v1/plans.json', () => getPlans(dummyContext)],
      ['/api/v1/presets.json', () => getPresets(dummyContext)],
      ['/api/v1/briefings.json', () => getBriefings(dummyContext)],
      ['/api/v1/rankings.json', () => getRankings(dummyContext)],
      ['/api/v1/router-policy.json', () => getRouterPolicy(dummyContext)],
    ];

    for (const [route, handler] of liveEndpoints) {
      const endpointRes = await handler();
      assert.equal(endpointRes.status, 200, route);
      const payload = await endpointRes.json();
      const responseSchema = spec.paths[route].get.responses['200'].content['application/json'].schema;
      const errors = validateAgainstOpenApiSchema(payload, responseSchema, schemas);
      assert.deepEqual(errors, [], `OpenAPI schema validation failed for ${route}: ${errors.slice(0, 5).join('; ')}`);
    }

    // Verify dynamic preset count responds to custom preset list
    const customSpec = buildOpenApiDocument(undefined, undefined, rawPresets.slice(0, 3));
    assert.ok(customSpec.paths['/api/v1/presets.json'].get.description.includes('3 canonical'));
  });

  it('validates every live /api/v1/*.json payload against its OpenAPI 3.1.0 response schema with zero drift', () => {
    type JsonSchema = {
      $ref?: string;
      type?: string | string[];
      properties?: Record<string, JsonSchema>;
      required?: string[];
      additionalProperties?: boolean | JsonSchema;
      items?: JsonSchema;
      minItems?: number;
      minimum?: number;
      maximum?: number;
      exclusiveMinimum?: number;
      exclusiveMaximum?: number;
      minLength?: number;
      pattern?: string;
      enum?: unknown[];
      const?: unknown;
      anyOf?: JsonSchema[];
      oneOf?: JsonSchema[];
      format?: string;
    };

    const spec = buildOpenApiDocument() as {
      paths: Record<
        string,
        {
          get: {
            description: string;
            responses: {
              '200': {
                content: {
                  'application/json'?: { schema: JsonSchema };
                  'text/csv'?: { schema: JsonSchema };
                };
              };
            };
          };
        }
      >;
      components: { schemas: Record<string, JsonSchema> };
    };

    const schemas = spec.components.schemas;

    // 1. Ensure no $schema or $id keywords leak into OpenAPI 3.1.0 components.schemas
    const forbiddenKeywords: string[] = [];
    const scanForForbidden = (node: unknown, path: string) => {
      if (Array.isArray(node)) {
        node.forEach((item, idx) => scanForForbidden(item, `${path}[${idx}]`));
        return;
      }
      if (!node || typeof node !== 'object') return;
      for (const [k, v] of Object.entries(node)) {
        if (k === '$schema' || k === '$id') {
          forbiddenKeywords.push(`${path}.${k}`);
        }
        scanForForbidden(v, `${path}.${k}`);
      }
    };
    scanForForbidden(schemas, 'components.schemas');
    assert.deepEqual(forbiddenKeywords, [], 'components.schemas must not contain $schema or $id');

    // 2. Verify expected component schemas, property counts, and previously drifted constraints
    for (const componentName of [
      'OfficialPricing',
      'NativePricing',
      'OffPeakPricing',
      'PricingProvenance',
      'ModelBenchmarks',
      'Model',
      'Plan',
      'TaskPreset',
      'BriefingDelta',
      'Briefing',
      'RankingEntry',
      'PresetRankings',
      'RankingsData',
      'RouterPolicyCandidate',
      'BatchRouterPolicy',
      'TwoTierPolicyEntry',
      'PresetRouterPolicy',
      'RouterPolicyData',
      'ModelsEnvelope',
      'PlansEnvelope',
      'PresetsEnvelope',
      'BriefingsEnvelope',
      'RankingsEnvelope',
      'RouterPolicyEnvelope',
    ]) {
      assert.ok(schemas[componentName], `OpenAPI missing component schema ${componentName}`);
    }

    assert.equal(Object.keys(schemas.Model.properties ?? {}).length, 26);
    assert.equal(Object.keys(schemas.OfficialPricing.properties ?? {}).length, 16);
    assert.ok(schemas.OfficialPricing.properties?.cacheWriteInputPer1M);
    assert.ok(schemas.OfficialPricing.properties?.longContextCacheWriteInputPer1M);
    assert.ok(schemas.OfficialPricing.properties?.serviceTiers);
    assert.ok(schemas.OfficialPricing.properties?.cacheWriteByTtl);
    assert.ok(schemas.Model.properties?.hosts);
    assert.equal(Object.keys(schemas.Plan.properties ?? {}).length, 30);
    assert.equal(Object.keys(schemas.TaskPreset.properties ?? {}).length, 16);
    assert.ok(schemas.TaskPreset.properties?.turnsPerRun);
    assert.ok(schemas.TaskPreset.properties?.contextGrowthPerTurn);
    assert.ok(schemas.TaskPreset.properties?.cacheWriteTokens);
    assert.ok(schemas.TaskPreset.properties?.reasoningTokenMultiplier);
    assert.equal(schemas.TaskPreset.properties?.inputTokens?.minimum, 0);
    assert.equal(schemas.TaskPreset.properties?.outputTokens?.minimum, 0);
    assert.ok(schemas.PresetRankings.properties?.tokenProfile, 'PresetRankings must preserve tokenProfile');
    assert.ok(schemas.PresetRankings.properties?.audioMinutes, 'PresetRankings must expose audioMinutes');
    assert.ok(schemas.PresetRankings.properties?.imageCount, 'PresetRankings must expose imageCount');
    assert.ok(schemas.PresetRankings.properties?.videoSeconds, 'PresetRankings must expose videoSeconds');
    assert.equal(schemas.Briefing.properties?.type?.enum?.length, 8);
    assert.ok(schemas.Briefing.properties?.type?.enum?.includes('price-increase'));

    // 3. Verify path descriptions dynamically reflect live preset count
    assert.ok(
      spec.paths['/api/v1/presets.json'].get.description.includes(String(rawPresets.length)),
      'presets.json OpenAPI description must reflect live preset count'
    );
    assert.ok(
      spec.paths['/api/v1/rankings.json'].get.description.includes(String(rawPresets.length)),
      'rankings.json OpenAPI description must reflect live preset count'
    );

    // 4. Strict recursive JSON Schema 2020-12 validator against live payloads
    const resolveRef = (ref: string): JsonSchema => {
      const prefix = '#/components/schemas/';
      assert.ok(ref.startsWith(prefix), `Unsupported $ref: ${ref}`);
      const key = ref.slice(prefix.length);
      const target = schemas[key];
      assert.ok(target, `Unresolved $ref target: ${ref}`);
      return target;
    };

    const matchesType = (value: unknown, expected: string): boolean => {
      switch (expected) {
        case 'null':
          return value === null;
        case 'boolean':
          return typeof value === 'boolean';
        case 'string':
          return typeof value === 'string';
        case 'number':
          return typeof value === 'number' && Number.isFinite(value);
        case 'integer':
          return typeof value === 'number' && Number.isInteger(value);
        case 'array':
          return Array.isArray(value);
        case 'object':
          return value !== null && typeof value === 'object' && !Array.isArray(value);
        default:
          return false;
      }
    };

    const validate = (value: unknown, schema: JsonSchema, path: string): string[] => {
      if (schema.$ref) {
        return validate(value, resolveRef(schema.$ref), path);
      }

      if (schema.anyOf) {
        const branchErrors = schema.anyOf.map((branch) => validate(value, branch, path));
        if (branchErrors.some((errs) => errs.length === 0)) {
          return [];
        }
        return [`${path}: failed all anyOf branches (${branchErrors.map((e) => e[0]).join(' | ')})`];
      }

      if (schema.oneOf) {
        const passing = schema.oneOf.filter((branch) => validate(value, branch, path).length === 0);
        if (passing.length === 1) {
          return [];
        }
        return [`${path}: expected exactly 1 matching oneOf branch, matched ${passing.length}`];
      }

      const errors: string[] = [];

      if (schema.type !== undefined) {
        const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
        if (!allowed.some((t) => matchesType(value, t))) {
          errors.push(`${path}: expected type ${allowed.join('|')}, got ${value === null ? 'null' : typeof value}`);
          return errors;
        }
      }

      if (schema.enum !== undefined && !schema.enum.includes(value)) {
        errors.push(`${path}: value ${JSON.stringify(value)} not in enum ${JSON.stringify(schema.enum)}`);
      }

      if (schema.const !== undefined && value !== schema.const) {
        errors.push(`${path}: expected const ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`);
      }

      if (typeof value === 'number') {
        if (schema.minimum !== undefined && value < schema.minimum) {
          errors.push(`${path}: ${value} < minimum ${schema.minimum}`);
        }
        if (schema.maximum !== undefined && value > schema.maximum) {
          errors.push(`${path}: ${value} > maximum ${schema.maximum}`);
        }
        if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
          errors.push(`${path}: ${value} <= exclusiveMinimum ${schema.exclusiveMinimum}`);
        }
        if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) {
          errors.push(`${path}: ${value} >= exclusiveMaximum ${schema.exclusiveMaximum}`);
        }
      }

      if (typeof value === 'string') {
        if (schema.minLength !== undefined && value.length < schema.minLength) {
          errors.push(`${path}: length ${value.length} < minLength ${schema.minLength}`);
        }
        if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) {
          errors.push(`${path}: string ${JSON.stringify(value)} failed pattern ${schema.pattern}`);
        }
        if (schema.format === 'uri') {
          try {
            new URL(value);
          } catch {
            errors.push(`${path}: invalid uri ${JSON.stringify(value)}`);
          }
        }
        if (schema.format === 'date-time' && Number.isNaN(Date.parse(value))) {
          errors.push(`${path}: invalid date-time ${JSON.stringify(value)}`);
        }
      }

      if (Array.isArray(value)) {
        if (schema.minItems !== undefined && value.length < schema.minItems) {
          errors.push(`${path}: array length ${value.length} < minItems ${schema.minItems}`);
        }
        if (schema.items) {
          value.forEach((item, idx) => {
            errors.push(...validate(item, schema.items!, `${path}[${idx}]`));
          });
        }
      }

      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        const obj = value as Record<string, unknown>;
        const props = schema.properties ?? {};
        for (const reqKey of schema.required ?? []) {
          if (!(reqKey in obj) || obj[reqKey] === undefined) {
            errors.push(`${path}: missing required property "${reqKey}"`);
          }
        }
        for (const [k, v] of Object.entries(obj)) {
          if (v === undefined) continue;
          if (k in props) {
            errors.push(...validate(v, props[k], `${path}.${k}`));
          } else if (schema.additionalProperties === false) {
            errors.push(`${path}: undocumented property "${k}"`);
          } else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
            errors.push(...validate(v, schema.additionalProperties, `${path}.${k}`));
          }
        }
      }

      return errors;
    };

    const endpointPayloads: Array<[string, unknown]> = [
      ['/api/v1/models.json', buildModelsPayload()],
      ['/api/v1/plans.json', buildPlansPayload()],
      ['/api/v1/presets.json', buildPresetsPayload()],
      ['/api/v1/briefings.json', buildBriefingsPayload()],
      ['/api/v1/rankings.json', buildRankingsPayload()],
      ['/api/v1/router-policy.json', buildRouterPolicyPayload()],
    ];

    for (const [route, payload] of endpointPayloads) {
      const responseSchema = spec.paths[route].get.responses['200'].content['application/json']!.schema;
      const errors = validate(payload, responseSchema, route);
      assert.deepEqual(errors, [], `OpenAPI validation failed for ${route}:\n${errors.slice(0, 10).join('\n')}`);
    }
  });

  it('rss.xml produces valid RSS 2.0 XML containing every verified briefing', async () => {
    const res = await getRss(dummyContext);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /application\/rss\+xml/);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');

    const xml = await res.text();
    assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.match(xml, /<rss version="2\.0" xmlns:atom="http:\/\/www\.w3\.org\/2005\/Atom">/);
    assert.match(xml, /<channel>/);
    assert.match(xml, /<\/channel>\s*<\/rss>/);
    assert.ok(!/1st-party verified/i.test(xml), 'rss.xml must not claim blanket 1st-party verification');
    for (const tier of FOUR_PROVENANCE_TIERS) {
      assert.ok(xml.includes(tier), `rss.xml missing provenance tier ${tier}`);
    }

    const itemMatches = xml.match(/<item>/g) ?? [];
    assert.equal(itemMatches.length, rawBriefings.length);

    for (const briefing of rawBriefings) {
      assert.ok(
        xml.includes(`<guid isPermaLink="false">${escapeXml(briefing.id)}</guid>`),
        `missing guid for ${briefing.id}`
      );
      assert.ok(
        xml.includes(`<title>${escapeXml(briefing.title)}</title>`),
        `missing title for ${briefing.id}`
      );
    }

    // Verify XML escaping on special characters
    const specialXml = buildRssXml([
      {
        ...rawBriefings[0],
        id: 'brief-xml-escape-test',
        title: 'Price < $0.50 & "Fast" > \'Old\'',
        summary: 'Summary with <tags> & entities',
      },
    ]);
    assert.ok(specialXml.includes('&lt; $0.50 &amp; &quot;Fast&quot; &gt; &apos;Old&apos;'));
    assert.ok(!specialXml.includes('<tags>'));
  });

  it('llms.txt lists all machine-readable endpoints, schemas, and update cadence', async () => {
    const res = await getLlmsTxt(dummyContext);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/plain/);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');

    const text = await res.text();
    for (const path of [
      '/api/v1/models.json',
      '/api/v1/plans.json',
      '/api/v1/presets.json',
      '/api/v1/briefings.json',
      '/api/v1/rankings.json',
      '/api/v1/router-policy.json',
      '/api/v1/openapi.json',
      '/rss.xml',
      '/llms.txt',
    ]) {
      assert.ok(text.includes(path), `llms.txt missing ${path}`);
    }
    assert.match(text, /00:00 UTC/);
    assert.match(text, /null/);

    // Verify all live preset IDs appear in llms.txt
    for (const preset of rawPresets) {
      assert.ok(text.includes(preset.id), `llms.txt missing live preset ID ${preset.id}`);
    }

    // Verify WorkloadOptimizer and RoutingPolicy are documented
    assert.ok(text.includes('WorkloadOptimizer'), 'llms.txt missing WorkloadOptimizer documentation');
    assert.ok(text.includes('RoutingPolicy'), 'llms.txt missing RoutingPolicy documentation');

    // Verify live pricing provenance tier counts are reported accurately
    const provenance = getModelProvenanceSummary(rawModels);
    assert.ok(
      text.includes(`\`first-party-doc\`: ${provenance['first-party-doc']}`),
      'llms.txt missing live first-party-doc provenance count'
    );
    assert.ok(
      text.includes(`\`multi-catalog\`: ${provenance['multi-catalog']}`),
      'llms.txt missing live multi-catalog provenance count'
    );
    assert.ok(
      text.includes(`\`single-catalog\`: ${provenance['single-catalog']}`),
      'llms.txt missing live single-catalog provenance count'
    );
    assert.ok(
      text.includes(`\`static-seed\`: ${provenance['static-seed']}`),
      'llms.txt missing live static-seed provenance count'
    );
    assert.ok(
      !text.includes('Strict 1st-party whitelist only'),
      'llms.txt should not claim strict 1st-party whitelist only for pricing'
    );
  });

  it('Dataset JSON-LD includes valid Schema.org Dataset metadata, four-tier provenance copy, and distributions', () => {
    const jsonLd = buildDatasetJsonLd();
    assert.equal(jsonLd['@context'], 'https://schema.org');
    assert.equal(jsonLd['@type'], 'Dataset');
    assert.ok(!/1st-party verified/i.test(jsonLd.name), 'Dataset JSON-LD name must not claim 1st-party verified');
    assert.ok(!/1st-party verified/i.test(jsonLd.description), 'Dataset JSON-LD description must not claim 1st-party verified');
    for (const tier of FOUR_PROVENANCE_TIERS) {
      assert.ok(jsonLd.description.includes(tier), `Dataset JSON-LD missing provenance tier ${tier}`);
    }
    assert.ok(
      jsonLd.description.includes(`${rawPresets.length} task presets`),
      'Dataset JSON-LD description should state dynamic preset count'
    );
    assert.ok(jsonLd.distribution.length >= 8);
    assert.ok(jsonLd.distribution.some((d) => d.contentUrl.endsWith('/api/v1/models.json')));
    assert.ok(jsonLd.distribution.some((d) => d.contentUrl.endsWith('/rss.xml')));
  });

  it('public/_headers configures CORS, Content-Type, and Cache-Control for /api/v1/*, /rss.xml, and /llms.txt', () => {
    const headersPath = resolve(rootDir, 'apps/web/public/_headers');
    assert.ok(existsSync(headersPath), 'public/_headers must exist');
    const content = readFileSync(headersPath, 'utf-8');
    assert.match(content, /^\/api\/v1\/\*/m);
    assert.match(content, /^\/rss\.xml/m);
    assert.match(content, /^\/llms\.txt/m);
    assert.match(content, /Access-Control-Allow-Origin:\s*\*/);
    assert.match(content, /Content-Type:\s*application\/json; charset=utf-8/);
    assert.match(content, /Content-Type:\s*application\/rss\+xml; charset=utf-8/);
    assert.match(content, /Content-Type:\s*text\/plain; charset=utf-8/);
    assert.match(content, /Cache-Control:/);
  });
});

const distDir = resolve(rootDir, 'dist');
describe('built static artifacts in dist/ (when present)', () => {
  it('verifies all emitted JSON, RSS, llms.txt, headers, and HTML discovery tags under dist/', (t) => {
    if (!existsSync(distDir)) {
      t.skip('dist/ has not been built yet (runs after npm run build)');
      return;
    }

    const expectedFiles = [
      'api/v1/models.json',
      'api/v1/plans.json',
      'api/v1/presets.json',
      'api/v1/briefings.json',
      'api/v1/rankings.json',
      'api/v1/router-policy.json',
      'api/v1/openapi.json',
      'rss.xml',
      'llms.txt',
      '_headers',
    ];

    for (const rel of expectedFiles) {
      const fullPath = resolve(distDir, rel);
      assert.ok(existsSync(fullPath), `missing dist/${rel}`);
      const sizeBytes = statSync(fullPath).size;
      assert.ok(sizeBytes > 0, `dist/${rel} should not be empty`);
      if (rel.endsWith('.json')) {
        assert.ok(sizeBytes < 1_000_000, `dist/${rel} exceeds 1 MB (${sizeBytes} bytes)`);
        const content = readFileSync(fullPath, 'utf-8');
        assert.equal(
          content,
          JSON.stringify(JSON.parse(content)),
          `dist/${rel} should be compact JSON`
        );
      }
    }

    const distOpenApi = JSON.parse(
      readFileSync(resolve(distDir, 'api/v1/openapi.json'), 'utf-8')
    ) as {
      paths: Record<
        string,
        {
          get: {
            responses: {
              '200': {
                content: { 'application/json': { schema: JsonSchema } };
              };
            };
          };
        }
      >;
      components: { schemas: Record<string, JsonSchema> };
    };

    const distPayloadChecks: Array<[string, string]> = [
      ['/api/v1/models.json', 'api/v1/models.json'],
      ['/api/v1/plans.json', 'api/v1/plans.json'],
      ['/api/v1/presets.json', 'api/v1/presets.json'],
      ['/api/v1/briefings.json', 'api/v1/briefings.json'],
      ['/api/v1/rankings.json', 'api/v1/rankings.json'],
      ['/api/v1/router-policy.json', 'api/v1/router-policy.json'],
    ];
    for (const [route, rel] of distPayloadChecks) {
      const distPayload = JSON.parse(readFileSync(resolve(distDir, rel), 'utf-8'));
      const responseSchema =
        distOpenApi.paths[route].get.responses['200'].content['application/json'].schema;
      const errors = validateAgainstOpenApiSchema(
        distPayload,
        responseSchema,
        distOpenApi.components.schemas
      );
      assert.deepEqual(errors, [], `dist/${rel} failed OpenAPI validation: ${errors.slice(0, 5).join('; ')}`);
    }

    ModelsApiResponseSchema.parse(
      JSON.parse(readFileSync(resolve(distDir, 'api/v1/models.json'), 'utf-8'))
    );
    PlansApiResponseSchema.parse(
      JSON.parse(readFileSync(resolve(distDir, 'api/v1/plans.json'), 'utf-8'))
    );
    PresetsApiResponseSchema.parse(
      JSON.parse(readFileSync(resolve(distDir, 'api/v1/presets.json'), 'utf-8'))
    );
    BriefingsApiResponseSchema.parse(
      JSON.parse(readFileSync(resolve(distDir, 'api/v1/briefings.json'), 'utf-8'))
    );
    RankingsApiResponseSchema.parse(
      JSON.parse(readFileSync(resolve(distDir, 'api/v1/rankings.json'), 'utf-8'))
    );
    RouterPolicyApiResponseSchema.parse(
      JSON.parse(readFileSync(resolve(distDir, 'api/v1/router-policy.json'), 'utf-8'))
    );

    const indexHtml = readFileSync(resolve(distDir, 'index.html'), 'utf-8');
    assert.ok(
      indexHtml.includes('<link rel="alternate" type="application/rss+xml" href="/rss.xml"'),
      'index.html missing RSS alternate link'
    );
    assert.ok(
      indexHtml.includes('<link rel="alternate" type="application/openapi+json" href="/api/v1/openapi.json"'),
      'index.html missing OpenAPI alternate link'
    );
    const ldMatch = indexHtml.match(
      /<script type="application\/ld\+json">([\s\S]*?)<\/script>/
    );
    assert.ok(ldMatch, 'index.html missing application/ld+json script block');
    const ldJson = JSON.parse(ldMatch[1]) as { '@type': string; '@context': string };
    assert.equal(ldJson['@context'], 'https://schema.org');
    assert.equal(ldJson['@type'], 'Dataset');

    // Verify visible footer discovery links to machine-readable endpoints
    const footerMatch = indexHtml.match(/<footer[\s\S]*?<\/footer>/);
    assert.ok(footerMatch, 'index.html missing <footer>');
    const footerHtml = footerMatch[0];
    for (const href of [
      '/api/v1/openapi.json',
      '/api/v1/router-policy.json',
      '/llms.txt',
      '/rss.xml',
    ]) {
      assert.ok(
        footerHtml.includes(`href="${href}"`),
        `footer missing visible anchor link to ${href}`
      );
    }
  });

  it('derives model freshness watermarks from pricingProvenance.verifiedAt instead of lastVerifiedAt', () => {
    const pricingIso = '2026-12-12T08:00:00Z';
    const newerMetaIso = '2026-12-22T18:00:00Z';
    const olderPlanIso = '2026-12-11T08:00:00Z';
    const olderBriefingIso = '2026-12-10T08:00:00Z';

    const testModels = rawModels.slice(0, 3).map((m) => ({
      ...m,
      lastVerifiedAt: newerMetaIso,
      pricingProvenance: {
        ...m.pricingProvenance,
        verifiedAt: pricingIso,
      },
    }));
    const testPlans = rawPlans.slice(0, 2).map((p) => ({
      ...p,
      lastVerifiedAt: olderPlanIso,
    }));
    const testBriefings = rawBriefings.slice(0, 1).map((b) => ({
      ...b,
      date: olderBriefingIso.slice(0, 10),
      detectedAt: olderBriefingIso,
    }));

    const modelsPayload = buildModelsPayload(testModels, '2026-12-23T00:00:00Z');
    assert.equal(modelsPayload.latestVerifiedAt, pricingIso);

    const rankingsPayload = buildRankingsPayload(testModels, rawPresets, '2026-12-23T00:00:00Z');
    assert.equal(rankingsPayload.latestVerifiedAt, pricingIso);

    const routerPolicyPayload = buildRouterPolicyPayload(testModels, rawPresets, '2026-12-23T00:00:00Z');
    assert.equal(routerPolicyPayload.latestVerifiedAt, pricingIso);

    const presetsPayload = buildPresetsPayload(rawPresets, testModels, testPlans, '2026-12-23T00:00:00Z');
    assert.equal(presetsPayload.latestVerifiedAt, pricingIso);

    const llmsTxt = buildLlmsTxt(testModels, testPlans, rawPresets, testBriefings);
    assert.ok(
      llmsTxt.includes(pricingIso),
      `Expected llms.txt to include pricing watermark ${pricingIso}`
    );
    assert.ok(
      !llmsTxt.includes(newerMetaIso),
      `Expected llms.txt not to leak metadata-only lastVerifiedAt ${newerMetaIso}`
    );
  });
});
