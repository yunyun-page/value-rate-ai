import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'yaml';
import {
  ModelSchema,
  RoutingPolicySchema,
  type Model,
  type RoutingPolicy,
} from '../shared/schema.ts';
import {
  buildRealtimeRoutingPolicy,
  buildRoutingPolicy,
  createDefaultOptimizerQuery,
  evaluateTwoTierRouting,
  solveWorkload,
  type OptimizerPlanInput,
  type OptimizerPresetInput,
} from '../shared/optimizer.ts';
import {
  normalizeDirectProviderModelId,
  ROUTER_EXPORT_FORMATS,
  serializeLiteLlmYaml,
  serializeOpenRouterJson,
  serializePortkeyJson,
  serializeRoutingPolicy,
  serializeValueRateJson,
} from '../shared/router-export.ts';

const ROOT = process.cwd();
const MODELS: Model[] = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'data/models.json'), 'utf8')
);
const ACTIVE_MODELS = MODELS.filter((m) => m.status === 'active');
const PLANS: OptimizerPlanInput[] = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'data/plans.json'), 'utf8')
);
const PRESETS: OptimizerPresetInput[] = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'data/task-presets.json'), 'utf8')
);
const TEXT_PRESETS = PRESETS.filter((p) => p.modality === 'text');

const FORBIDDEN_OPENROUTER_AUTHOR_NAMESPACES = new Set([
  'meta-llama',
  'qwen',
  'z-ai',
  'x-ai',
  'google',
  'mistralai',
  'moonshotai',
]);

const singlePolicy: RoutingPolicy = RoutingPolicySchema.parse({
  schemaVersion: '1.0.0',
  generatedAt: '2026-12-20T00:00:00Z',
  workload: {
    presetId: 'coding',
    inputTokens: 8000,
    cachedInputTokens: 6000,
    outputTokens: 1200,
    monthlyRuns: 1500,
    useBatchDiscount: true,
  },
  constraints: {
    objective: 'min-cost',
    minScore: 75,
    maxMonthlyBudgetUsd: null,
    directBenchmarkOnly: true,
    performanceWeight: 0.65,
    costWeight: 0.35,
  },
  mode: 'single',
  primary: {
    modelId: 'openai-gpt-6-luna',
    apiModelId: 'openai/gpt-6-luna',
    modelName: 'GPT-6 Luna',
    provider: 'OpenAI',
    trafficRatio: 1,
    costPerTaskUsd: 0.00073,
    estimatedMonthlyUsd: 1.095,
    benchmarkScore: 49.8,
    benchmarkMetric: 'coding',
    usedGeneralFallback: false,
  },
  fallback: null,
  summary: {
    blendedCostPerTaskUsd: 0.00073,
    blendedMonthlyUsd: 1.095,
    singleFallbackMonthlyUsd: null,
    savingsUsd: null,
    savingsPercent: null,
  },
});

const twoTierPolicy: RoutingPolicy = RoutingPolicySchema.parse({
  schemaVersion: '1.0.0',
  generatedAt: '2026-12-20T00:00:00Z',
  workload: {
    presetId: 'coding',
    inputTokens: 8000,
    cachedInputTokens: 6000,
    outputTokens: 1200,
    monthlyRuns: 1500,
    useBatchDiscount: false,
  },
  constraints: {
    objective: 'composite',
    minScore: 70,
    maxMonthlyBudgetUsd: 25,
    directBenchmarkOnly: false,
    performanceWeight: 0.65,
    costWeight: 0.35,
  },
  mode: 'two-tier',
  primary: {
    modelId: 'google-gemini-3.5-flash-lite',
    apiModelId: 'google/gemini-3.5-flash-lite',
    modelName: 'Gemini 3.5 Flash-Lite',
    provider: 'Google DeepMind',
    trafficRatio: 0.8,
    costPerTaskUsd: 0.0021,
    estimatedMonthlyUsd: 3.15,
    benchmarkScore: 74.2,
    benchmarkMetric: 'coding',
    usedGeneralFallback: false,
  },
  fallback: {
    modelId: 'anthropic-claude-opus-5.5',
    apiModelId: 'anthropic/claude-opus-5.5',
    modelName: 'Claude Opus 5.5',
    provider: 'Anthropic',
    trafficRatio: 0.2,
    costPerTaskUsd: 0.042,
    estimatedMonthlyUsd: 63.0,
    benchmarkScore: 92.4,
    benchmarkMetric: 'coding',
    usedGeneralFallback: false,
  },
  summary: {
    blendedCostPerTaskUsd: 0.01008,
    blendedMonthlyUsd: 15.12,
    singleFallbackMonthlyUsd: 63.0,
    savingsUsd: 47.88,
    savingsPercent: 76.0,
  },
});

function makeSyntheticSinglePolicy(model: Model): RoutingPolicy {
  return RoutingPolicySchema.parse({
    schemaVersion: '1.0.0',
    generatedAt: '2026-12-20T00:00:00Z',
    workload: {
      presetId: 'coding',
      inputTokens: 8000,
      cachedInputTokens: 6000,
      outputTokens: 1200,
      monthlyRuns: 1500,
      useBatchDiscount: false,
    },
    constraints: {
      objective: 'composite',
      minScore: null,
      maxMonthlyBudgetUsd: null,
      directBenchmarkOnly: false,
      performanceWeight: 0.65,
      costWeight: 0.35,
    },
    mode: 'single',
    primary: {
      modelId: model.id,
      apiModelId: model.apiModelId,
      modelName: model.name,
      provider: model.provider,
      trafficRatio: 1,
      costPerTaskUsd: 0.001,
      estimatedMonthlyUsd: 1.5,
      benchmarkScore: model.benchmarks.general,
      benchmarkMetric: model.benchmarks.general !== null ? 'general' : null,
      usedGeneralFallback: false,
    },
    fallback: null,
    summary: {
      blendedCostPerTaskUsd: 0.001,
      blendedMonthlyUsd: 1.5,
      singleFallbackMonthlyUsd: null,
      savingsUsd: null,
      savingsPercent: null,
    },
  });
}

describe('shared/router-export.ts gateway serializers', () => {
  it('exposes all 4 supported export formats with matching extensions and MIME types', () => {
    assert.deepEqual(
      ROUTER_EXPORT_FORMATS.map((f) => f.id),
      ['valuerate', 'litellm', 'openrouter', 'portkey']
    );
    const litellm = ROUTER_EXPORT_FORMATS.find((f) => f.id === 'litellm')!;
    assert.equal(litellm.extension, 'yaml');
    assert.match(litellm.mimeType, /yaml/);
  });

  it('normalizes direct-provider model IDs by stripping :free suffixes and hyphenating Anthropic versions', () => {
    assert.equal(
      normalizeDirectProviderModelId('Meta AI', 'meta/muse-ember-1.1:free'),
      'muse-ember-1.1'
    );
    assert.equal(
      normalizeDirectProviderModelId('Anthropic', 'anthropic/claude-haiku-5.5'),
      'claude-haiku-5-5'
    );
    assert.equal(
      normalizeDirectProviderModelId('Anthropic', 'anthropic/claude-fable-5.2'),
      'claude-fable-5-2'
    );
    assert.equal(
      normalizeDirectProviderModelId('Anthropic', 'anthropic/claude-opus-5.5'),
      'claude-opus-5-5'
    );
    assert.equal(
      normalizeDirectProviderModelId('Google DeepMind', 'google/gemini-3.5-flash-lite'),
      'gemini-3.5-flash-lite'
    );
    assert.equal(
      normalizeDirectProviderModelId('OpenAI', 'openai/gpt-6.2-sol'),
      'gpt-6.2-sol'
    );
  });

  it('serializes ValueRate JSON deterministically and round-trips through RoutingPolicySchema', () => {
    for (const policy of [singlePolicy, twoTierPolicy]) {
      const artifact1 = serializeRoutingPolicy(policy, 'valuerate');
      const artifact2 = serializeRoutingPolicy(policy, 'valuerate');
      assert.equal(artifact1.content, artifact2.content);
      assert.equal(artifact1.content, serializeValueRateJson(policy));
      assert.equal(artifact1.extension, 'json');
      assert.equal(
        artifact1.filename,
        `valuerate-routing-policy-${policy.workload.presetId}-${policy.mode}.json`
      );
      const parsed = RoutingPolicySchema.parse(JSON.parse(artifact1.content));
      assert.deepEqual(parsed, policy);
    }
  });

  it('serializes LiteLLM YAML with shared weighted model_name, normalized IDs, budget settings, and no secrets', () => {
    const singleArtifact = serializeRoutingPolicy(singlePolicy, 'litellm');
    assert.equal(singleArtifact.extension, 'yaml');
    assert.equal(singleArtifact.filename, 'litellm-router-coding-single.yaml');
    assert.equal(singleArtifact.content, serializeLiteLlmYaml(singlePolicy));
    const singleYaml = yaml.parse(singleArtifact.content);
    assert.equal(singleYaml.model_list.length, 1);
    assert.equal(singleYaml.model_list[0].model_name, 'coding-primary');
    assert.equal(singleYaml.model_list[0].litellm_params.model, 'openai/gpt-6-luna');
    assert.equal(singleYaml.router_settings.routing_strategy, 'simple-shuffle');
    assert.deepEqual(singleYaml.router_settings.fallbacks, []);
    assert.equal(singleYaml.litellm_settings, undefined);
    assert.match(singleArtifact.content, /billingMode: realtime/);
    assert.match(singleArtifact.content, /unsupportedConstraints: useBatchDiscount/);
    assert.doesNotMatch(singleArtifact.content, /api_key|virtual_key|os\.environ/i);

    const twoTierArtifact = serializeRoutingPolicy(twoTierPolicy, 'litellm');
    assert.equal(twoTierArtifact.filename, 'litellm-router-coding-two-tier.yaml');
    const twoTierYaml = yaml.parse(twoTierArtifact.content);
    assert.equal(twoTierYaml.model_list.length, 2);
    assert.equal(twoTierYaml.model_list[0].model_name, 'coding-routed');
    assert.equal(twoTierYaml.model_list[1].model_name, 'coding-routed');
    assert.equal(twoTierYaml.model_list[0].litellm_params.model, 'gemini/gemini-3.5-flash-lite');
    assert.equal(twoTierYaml.model_list[0].litellm_params.weight, 0.8);
    assert.equal(twoTierYaml.model_list[1].litellm_params.model, 'anthropic/claude-opus-5-5');
    assert.equal(twoTierYaml.model_list[1].litellm_params.weight, 0.2);
    assert.equal(twoTierYaml.model_list[0].model_info.traffic_ratio, undefined);
    assert.equal(twoTierYaml.model_list[1].model_info.traffic_ratio, undefined);
    assert.equal(twoTierYaml.router_settings.routing_strategy, 'simple-shuffle');
    assert.equal(twoTierYaml.litellm_settings.max_budget, 25);
    assert.equal(twoTierYaml.litellm_settings.budget_duration, '30d');
    assert.doesNotMatch(twoTierArtifact.content, /api_key|virtual_key|os\.environ/i);
  });

  it('serializes OpenRouter JSON with safe provider.order, allow_fallbacks: true, and honest failover-only metadata', () => {
    const singleArtifact = serializeRoutingPolicy(singlePolicy, 'openrouter');
    assert.equal(singleArtifact.extension, 'json');
    assert.equal(singleArtifact.filename, 'openrouter-routing-coding-single.json');
    assert.equal(singleArtifact.content, serializeOpenRouterJson(singlePolicy));
    const singleJson = JSON.parse(singleArtifact.content);
    assert.equal(singleJson.model, 'openai/gpt-6-luna');
    assert.deepEqual(singleJson.models, ['openai/gpt-6-luna']);
    assert.equal(singleJson.route, 'fallback');
    assert.equal(singleJson.provider.allow_fallbacks, true);
    assert.deepEqual(singleJson.provider.order, ['openai']);
    assert.equal(singleJson.provider.sort, 'price');
    assert.equal(singleJson.metadata.routingBehavior, 'single');
    assert.equal(singleJson.metadata.billingMode, 'realtime');
    assert.equal(singleJson.metadata.useBatchDiscount, false);
    assert.equal(singleJson.metadata.primaryCostPerTaskUsd, 0.00073);
    assert.equal(singleJson.metadata.fallbackCostPerTaskUsd, null);
    assert.equal(singleJson.metadata.blendedCostPerTaskUsd, undefined);
    assert.deepEqual(singleJson.metadata.unsupportedConstraints, ['useBatchDiscount']);

    const twoTierArtifact = serializeRoutingPolicy(twoTierPolicy, 'openrouter');
    assert.equal(twoTierArtifact.filename, 'openrouter-routing-coding-two-tier.json');
    const twoTierJson = JSON.parse(twoTierArtifact.content);
    assert.equal(twoTierJson.model, 'google/gemini-3.5-flash-lite');
    assert.deepEqual(twoTierJson.models, [
      'google/gemini-3.5-flash-lite',
      'anthropic/claude-opus-5.5',
    ]);
    assert.equal(twoTierJson.route, 'fallback');
    assert.equal(twoTierJson.provider.allow_fallbacks, true);
    // Google DeepMind is not a verified OpenRouter hosting-provider slug, so provider.order is omitted
    assert.equal(twoTierJson.provider.order, undefined);
    assert.equal(twoTierJson.provider.sort, 'throughput');
    assert.equal(twoTierJson.metadata.routingBehavior, 'failover-only');
    assert.equal(twoTierJson.metadata.billingMode, 'realtime');
    assert.equal(twoTierJson.metadata.useBatchDiscount, false);
    assert.equal(twoTierJson.metadata.primaryCostPerTaskUsd, 0.0021);
    assert.equal(twoTierJson.metadata.fallbackCostPerTaskUsd, 0.042);
    assert.equal(twoTierJson.metadata.primaryTrafficRatio, undefined);
    assert.equal(twoTierJson.metadata.fallbackTrafficRatio, undefined);
    assert.equal(twoTierJson.metadata.blendedCostPerTaskUsd, undefined);
    assert.deepEqual(twoTierJson.metadata.unsupportedConstraints, [
      'weightedTrafficSplit',
      'maxMonthlyBudgetUsd',
    ]);
  });

  it('serializes Portkey JSON with loadbalance mode for two-tier, single mode for single, and normalized model IDs', () => {
    const singleArtifact = serializeRoutingPolicy(singlePolicy, 'portkey');
    assert.equal(singleArtifact.extension, 'json');
    assert.equal(singleArtifact.filename, 'portkey-config-coding-single.json');
    assert.equal(singleArtifact.content, serializePortkeyJson(singlePolicy));
    const singleJson = JSON.parse(singleArtifact.content);
    assert.equal(singleJson.strategy.mode, 'single');
    assert.equal(singleJson.targets.length, 1);
    assert.deepEqual(singleJson.targets[0], {
      provider: 'openai',
      override_params: { model: 'gpt-6-luna' },
    });
    assert.equal(singleJson.metadata.billingMode, 'realtime');
    assert.equal(singleJson.metadata.useBatchDiscount, false);
    assert.deepEqual(singleJson.metadata.unsupportedConstraints, ['useBatchDiscount']);
    assert.doesNotMatch(singleArtifact.content, /api_key|virtual_key/i);

    const twoTierArtifact = serializeRoutingPolicy(twoTierPolicy, 'portkey');
    assert.equal(twoTierArtifact.filename, 'portkey-config-coding-two-tier.json');
    const twoTierJson = JSON.parse(twoTierArtifact.content);
    assert.equal(twoTierJson.strategy.mode, 'loadbalance');
    assert.equal(twoTierJson.targets.length, 2);
    assert.deepEqual(twoTierJson.targets[0], {
      provider: 'google',
      override_params: { model: 'gemini-3.5-flash-lite' },
      weight: 0.8,
    });
    assert.deepEqual(twoTierJson.targets[1], {
      provider: 'anthropic',
      override_params: { model: 'claude-opus-5-5' },
      weight: 0.2,
    });
    assert.equal(twoTierJson.metadata.billingMode, 'realtime');
    assert.equal(twoTierJson.metadata.useBatchDiscount, false);
    assert.deepEqual(twoTierJson.metadata.unsupportedConstraints, ['maxMonthlyBudgetUsd']);
    assert.doesNotMatch(twoTierArtifact.content, /api_key|virtual_key/i);
  });

  it('recalculates standard real-time rates for synchronous gateways when useBatchDiscount is enabled', () => {
    const codingPreset = PRESETS.find((p) => p.id === 'coding')!;
    const batchModel = ACTIVE_MODELS.find(
      (m) =>
        m.modality === 'text' &&
        m.officialPricing.batchDiscountPercent !== null &&
        m.officialPricing.batchDiscountPercent > 0 &&
        m.officialPricing.inputPer1M !== null &&
        m.officialPricing.outputPer1M !== null
    );
    assert.ok(batchModel, 'Expected at least one active text model with a batch discount');

    const fallbackBatchModel = ACTIVE_MODELS.find(
      (m) =>
        m.id !== batchModel.id &&
        m.modality === 'text' &&
        m.officialPricing.batchDiscountPercent !== null &&
        m.officialPricing.batchDiscountPercent > 0 &&
        m.officialPricing.inputPer1M !== null &&
        m.officialPricing.outputPer1M !== null
    );
    assert.ok(fallbackBatchModel, 'Expected a second active text model with a batch discount');

    const batchQuery = {
      ...createDefaultOptimizerQuery(codingPreset),
      useBatchDiscount: true,
    };
    const realtimeQuery = {
      ...batchQuery,
      useBatchDiscount: false,
    };

    const batchTwoTier = evaluateTwoTierRouting(ACTIVE_MODELS, PLANS, PRESETS, {
      workload: batchQuery,
      primaryModelId: batchModel.id,
      fallbackModelId: fallbackBatchModel.id,
      primaryTrafficRatio: 0.8,
    });
    const realtimeTwoTier = evaluateTwoTierRouting(ACTIVE_MODELS, PLANS, PRESETS, {
      workload: realtimeQuery,
      primaryModelId: batchModel.id,
      fallbackModelId: fallbackBatchModel.id,
      primaryTrafficRatio: 0.8,
    });
    assert.ok(batchTwoTier && realtimeTwoTier);

    const valueratePolicy = buildRoutingPolicy({
      query: batchQuery,
      mode: 'two-tier',
      twoTierResult: batchTwoTier,
      generatedAt: '2026-12-20T00:00:00Z',
    })!;
    const realtimePolicy = buildRealtimeRoutingPolicy({
      models: ACTIVE_MODELS,
      plans: PLANS,
      presets: PRESETS,
      query: batchQuery,
      mode: 'two-tier',
      twoTierResult: batchTwoTier,
      generatedAt: '2026-12-20T00:00:00Z',
    })!;
    const expectedRealtimePolicy = buildRoutingPolicy({
      query: realtimeQuery,
      mode: 'two-tier',
      twoTierResult: realtimeTwoTier,
      generatedAt: '2026-12-20T00:00:00Z',
    })!;

    assert.equal(valueratePolicy.workload.useBatchDiscount, true);
    assert.equal(realtimePolicy.workload.useBatchDiscount, false);
    assert.equal(
      realtimePolicy.summary.blendedCostPerTaskUsd,
      expectedRealtimePolicy.summary.blendedCostPerTaskUsd
    );
    assert.ok(
      realtimePolicy.summary.blendedCostPerTaskUsd >
        valueratePolicy.summary.blendedCostPerTaskUsd,
      'Real-time gateway cost must exceed batch-discounted simulation cost'
    );

    const portkeyJson = JSON.parse(
      serializeRoutingPolicy(realtimePolicy, 'portkey', {
        batchDiscountRequested: true,
      }).content
    );
    assert.equal(portkeyJson.metadata.billingMode, 'realtime');
    assert.equal(portkeyJson.metadata.useBatchDiscount, false);
    assert.equal(
      portkeyJson.metadata.blendedCostPerTaskUsd,
      expectedRealtimePolicy.summary.blendedCostPerTaskUsd
    );
    assert.ok(portkeyJson.metadata.unsupportedConstraints.includes('useBatchDiscount'));

    const openrouterJson = JSON.parse(
      serializeRoutingPolicy(realtimePolicy, 'openrouter', {
        batchDiscountRequested: true,
      }).content
    );
    assert.equal(openrouterJson.metadata.billingMode, 'realtime');
    assert.equal(openrouterJson.metadata.useBatchDiscount, false);
    assert.equal(
      openrouterJson.metadata.primaryCostPerTaskUsd,
      expectedRealtimePolicy.primary.costPerTaskUsd
    );
    assert.equal(
      openrouterJson.metadata.fallbackCostPerTaskUsd,
      expectedRealtimePolicy.fallback?.costPerTaskUsd
    );
    assert.ok(openrouterJson.metadata.unsupportedConstraints.includes('useBatchDiscount'));

    // Also verify single-mode real-time recalculation
    const batchSolved = solveWorkload(ACTIVE_MODELS, PLANS, PRESETS, batchQuery);
    const singleBatchCandidate = batchSolved.feasible.find((c) => c.model.id === batchModel.id);
    if (singleBatchCandidate) {
      const singleRealtimePolicy = buildRealtimeRoutingPolicy({
        models: ACTIVE_MODELS,
        plans: PLANS,
        presets: PRESETS,
        query: batchQuery,
        mode: 'single',
        singleCandidate: singleBatchCandidate,
        generatedAt: '2026-12-20T00:00:00Z',
      })!;
      assert.equal(singleRealtimePolicy.workload.useBatchDiscount, false);
      assert.ok(
        singleRealtimePolicy.primary.costPerTaskUsd > singleBatchCandidate.costPerTaskUsd,
        'Single-mode real-time cost must exceed batch-discounted cost'
      );
    }
  });

  it('exports valid gateway configs across every active model in data/models.json', () => {
    assert.ok(ACTIVE_MODELS.length > 0, 'Expected active models in data/models.json');

    for (const model of ACTIVE_MODELS) {
      // Every live model must pass tightened ModelSchema
      assert.equal(
        ModelSchema.safeParse(model).success,
        true,
        `Active model ${model.id} should pass ModelSchema`
      );

      const policy = makeSyntheticSinglePolicy(model);

      // LiteLLM YAML: parses as one document, no :free suffix, no dot-versioned Anthropic IDs
      const litellmYamlStr = serializeLiteLlmYaml(policy);
      const litellmParsed = yaml.parse(litellmYamlStr);
      const litellmModel: string = litellmParsed.model_list[0].litellm_params.model;
      assert.doesNotMatch(
        litellmModel,
        /:free$/i,
        `LiteLLM model for ${model.id} must not leak :free (${litellmModel})`
      );
      if (model.provider === 'Anthropic') {
        assert.doesNotMatch(
          litellmModel,
          /\d+\.\d+/,
          `LiteLLM Anthropic model for ${model.id} must not use dot-versioning (${litellmModel})`
        );
      }

      // Portkey JSON: no :free suffix, no dot-versioned Anthropic IDs
      const portkeyJson = JSON.parse(serializePortkeyJson(policy));
      const portkeyModel: string = portkeyJson.targets[0].override_params.model;
      assert.doesNotMatch(
        portkeyModel,
        /:free$/i,
        `Portkey model for ${model.id} must not leak :free (${portkeyModel})`
      );
      if (model.provider === 'Anthropic') {
        assert.doesNotMatch(
          portkeyModel,
          /\d+\.\d+/,
          `Portkey Anthropic model for ${model.id} must not use dot-versioning (${portkeyModel})`
        );
      }

      // OpenRouter JSON: never emit model-author namespaces in provider.order, always allow_fallbacks: true
      const openrouterJson = JSON.parse(serializeOpenRouterJson(policy));
      assert.equal(
        openrouterJson.provider.allow_fallbacks,
        true,
        `OpenRouter allow_fallbacks must default to true for ${model.id}`
      );
      if (openrouterJson.provider.order) {
        for (const slug of openrouterJson.provider.order as string[]) {
          assert.equal(
            FORBIDDEN_OPENROUTER_AUTHOR_NAMESPACES.has(slug),
            false,
            `OpenRouter provider.order must not emit author namespace "${slug}" for ${model.id}`
          );
          // Verified hosting slug must match the model prefix when emitted
          const modelPrefix = (openrouterJson.model as string).split('/')[0];
          assert.equal(
            slug,
            modelPrefix,
            `OpenRouter provider.order slug "${slug}" must align with model prefix "${modelPrefix}" for ${model.id}`
          );
        }
      }
      if (model.provider === 'Meta AI') {
        assert.match(
          openrouterJson.model,
          /^meta\//,
          `Meta AI OpenRouter model for ${model.id} should use meta/ prefix`
        );
        assert.equal(
          openrouterJson.provider.order,
          undefined,
          `Meta AI model ${model.id} must omit invalid meta-llama provider.order`
        );
      }
    }
  });

  it('exports valid weighted two-tier configs across all text presets in data/task-presets.json', () => {
    assert.ok(TEXT_PRESETS.length > 0, 'Expected text presets in data/task-presets.json');
    const pricedTextModels = ACTIVE_MODELS.filter(
      (m) =>
        m.modality === 'text' &&
        m.officialPricing.inputPer1M !== null &&
        m.officialPricing.outputPer1M !== null
    );
    assert.ok(pricedTextModels.length >= 2);
    const primary = pricedTextModels[0];
    const fallback = pricedTextModels[pricedTextModels.length - 1];

    for (const preset of TEXT_PRESETS) {
      const query = {
        ...createDefaultOptimizerQuery(preset),
        maxMonthlyBudgetUsd: 50,
      };
      const twoTier = evaluateTwoTierRouting(ACTIVE_MODELS, PLANS, PRESETS, {
        workload: query,
        primaryModelId: primary.id,
        fallbackModelId: fallback.id,
        primaryTrafficRatio: 0.8,
      });
      assert.ok(twoTier, `Expected valid two-tier evaluation for preset ${preset.id}`);
      const policy = buildRoutingPolicy({
        query,
        mode: 'two-tier',
        twoTierResult: twoTier,
        generatedAt: '2026-12-20T00:00:00Z',
      });
      assert.ok(policy, `Expected valid RoutingPolicy for preset ${preset.id}`);

      const litellmParsed = yaml.parse(serializeLiteLlmYaml(policy));
      assert.equal(litellmParsed.model_list.length, 2);
      assert.equal(
        litellmParsed.model_list[0].model_name,
        litellmParsed.model_list[1].model_name
      );
      assert.equal(litellmParsed.model_list[0].litellm_params.weight, 0.8);
      assert.equal(litellmParsed.model_list[1].litellm_params.weight, 0.2);
      assert.equal(litellmParsed.litellm_settings.max_budget, 50);
      assert.equal(litellmParsed.litellm_settings.budget_duration, '30d');

      const portkeyJson = JSON.parse(serializePortkeyJson(policy));
      assert.equal(portkeyJson.strategy.mode, 'loadbalance');
      assert.equal(portkeyJson.targets[0].weight, 0.8);
      assert.equal(portkeyJson.targets[1].weight, 0.2);

      const openrouterJson = JSON.parse(serializeOpenRouterJson(policy));
      assert.equal(openrouterJson.route, 'fallback');
      assert.equal(openrouterJson.metadata.routingBehavior, 'failover-only');
      assert.ok(openrouterJson.metadata.unsupportedConstraints.includes('weightedTrafficSplit'));
    }
  });

  it('quotes embedded newlines, control characters, and YAML markers in LiteLLM YAML export', () => {
    const inertApiModelId = 'openai/gpt-5\n...\nmarker';
    const artifact = serializeRoutingPolicy(
      { ...singlePolicy, primary: { ...singlePolicy.primary, apiModelId: inertApiModelId } },
      'litellm'
    );
    assert.equal(artifact.content.split('\n').includes('...'), false);
    const parsed = yaml.parse(artifact.content);
    assert.equal(parsed.model_list[0].litellm_params.model, inertApiModelId);
    assert.ok(parsed.router_settings);

    const trickyValues = [
      'openai/gpt-5\r\n---\r\nevil: true',
      'openai/gpt-5\u0085next-line',
      'openai/gpt-5\u2028line-sep',
      'openai/gpt-5\u2029para-sep',
      'openai/gpt-5\x00null-byte',
    ];
    for (const apiModelId of trickyValues) {
      const yamlText = serializeLiteLlmYaml({
        ...singlePolicy,
        primary: { ...singlePolicy.primary, apiModelId },
      });
      const doc = yaml.parse(yamlText);
      assert.equal(doc.model_list[0].litellm_params.model, apiModelId);
      assert.ok(doc.router_settings);
    }

    // Also ensure YAML document markers or list items in modelId/presetId stay quoted and comments stay single-line
    const commentInjectionYaml = serializeLiteLlmYaml({
      ...singlePolicy,
      generatedAt: '2026-12-20T00:00:00Z\nmodel_list: []',
      workload: { ...singlePolicy.workload, presetId: 'coding\n...\nevil' },
      primary: { ...singlePolicy.primary, modelId: '- injected', provider: '...' },
    });
    assert.equal(commentInjectionYaml.split('\n').includes('...'), false);
    const commentDoc = yaml.parse(commentInjectionYaml);
    assert.equal(commentDoc.model_list[0].model_info.id, '- injected');
    assert.equal(commentDoc.model_list[0].model_info.provider, '...');
    assert.ok(commentDoc.router_settings);
  });
});
