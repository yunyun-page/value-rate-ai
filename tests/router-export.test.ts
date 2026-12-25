import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { RoutingPolicySchema, type RoutingPolicy } from '../shared/schema.ts';
import {
  ROUTER_EXPORT_FORMATS,
  serializeLiteLlmYaml,
  serializeOpenRouterJson,
  serializePortkeyJson,
  serializeRoutingPolicy,
  serializeValueRateJson,
} from '../shared/router-export.ts';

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

  it('serializes LiteLLM YAML for single and two-tier policies without secret fields', () => {
    const singleArtifact = serializeRoutingPolicy(singlePolicy, 'litellm');
    assert.equal(singleArtifact.extension, 'yaml');
    assert.equal(singleArtifact.filename, 'litellm-router-coding-single.yaml');
    assert.equal(singleArtifact.content, serializeLiteLlmYaml(singlePolicy));
    assert.match(singleArtifact.content, /^model_list:/m);
    assert.match(singleArtifact.content, /model_name: coding-primary/);
    assert.match(singleArtifact.content, /model: openai\/gpt-6-luna/);
    assert.match(singleArtifact.content, /^router_settings:/m);
    assert.match(singleArtifact.content, /fallbacks: \[\]/);
    assert.doesNotMatch(singleArtifact.content, /api_key|virtual_key|os\.environ/i);

    const twoTierArtifact = serializeRoutingPolicy(twoTierPolicy, 'litellm');
    assert.equal(twoTierArtifact.filename, 'litellm-router-coding-two-tier.yaml');
    assert.match(twoTierArtifact.content, /model_name: coding-primary/);
    assert.match(twoTierArtifact.content, /model: gemini\/gemini-3\.5-flash-lite/);
    assert.match(twoTierArtifact.content, /model_name: coding-fallback/);
    assert.match(twoTierArtifact.content, /model: anthropic\/claude-opus-5\.5/);
    assert.match(twoTierArtifact.content, /fallbacks:\n\s+- coding-primary:\n\s+- coding-fallback/);
    assert.doesNotMatch(twoTierArtifact.content, /api_key|virtual_key|os\.environ/i);
  });

  it('serializes OpenRouter JSON with models fallback array and provider config', () => {
    const singleArtifact = serializeRoutingPolicy(singlePolicy, 'openrouter');
    assert.equal(singleArtifact.extension, 'json');
    assert.equal(singleArtifact.filename, 'openrouter-routing-coding-single.json');
    assert.equal(singleArtifact.content, serializeOpenRouterJson(singlePolicy));
    const singleJson = JSON.parse(singleArtifact.content);
    assert.equal(singleJson.model, 'openai/gpt-6-luna');
    assert.deepEqual(singleJson.models, ['openai/gpt-6-luna']);
    assert.equal(singleJson.route, 'fallback');
    assert.equal(singleJson.provider.allow_fallbacks, false);
    assert.deepEqual(singleJson.provider.order, ['openai']);
    assert.equal(singleJson.provider.sort, 'price');

    const twoTierArtifact = serializeRoutingPolicy(twoTierPolicy, 'openrouter');
    assert.equal(twoTierArtifact.filename, 'openrouter-routing-coding-two-tier.json');
    const twoTierJson = JSON.parse(twoTierArtifact.content);
    assert.equal(twoTierJson.model, 'google/gemini-3.5-flash-lite');
    assert.deepEqual(twoTierJson.models, [
      'google/gemini-3.5-flash-lite',
      'anthropic/claude-opus-5.5',
    ]);
    assert.equal(twoTierJson.provider.allow_fallbacks, true);
    assert.deepEqual(twoTierJson.provider.order, ['google', 'anthropic']);
    assert.equal(twoTierJson.provider.sort, 'throughput');
  });

  it('serializes Portkey JSON with strategy.mode="fallback" and targets without secrets', () => {
    const singleArtifact = serializeRoutingPolicy(singlePolicy, 'portkey');
    assert.equal(singleArtifact.extension, 'json');
    assert.equal(singleArtifact.filename, 'portkey-config-coding-single.json');
    assert.equal(singleArtifact.content, serializePortkeyJson(singlePolicy));
    const singleJson = JSON.parse(singleArtifact.content);
    assert.equal(singleJson.strategy.mode, 'fallback');
    assert.equal(singleJson.targets.length, 1);
    assert.deepEqual(singleJson.targets[0], {
      provider: 'openai',
      override_params: { model: 'gpt-6-luna' },
      weight: 1,
    });
    assert.doesNotMatch(singleArtifact.content, /api_key|virtual_key/i);

    const twoTierArtifact = serializeRoutingPolicy(twoTierPolicy, 'portkey');
    assert.equal(twoTierArtifact.filename, 'portkey-config-coding-two-tier.json');
    const twoTierJson = JSON.parse(twoTierArtifact.content);
    assert.equal(twoTierJson.strategy.mode, 'fallback');
    assert.equal(twoTierJson.targets.length, 2);
    assert.deepEqual(twoTierJson.targets[0], {
      provider: 'google',
      override_params: { model: 'gemini-3.5-flash-lite' },
      weight: 0.8,
    });
    assert.deepEqual(twoTierJson.targets[1], {
      provider: 'anthropic',
      override_params: { model: 'claude-opus-5.5' },
      weight: 0.2,
    });
    assert.doesNotMatch(twoTierArtifact.content, /api_key|virtual_key/i);
  });

  it('includes useOffPeakPricing metadata across LiteLLM, OpenRouter, and Portkey exports', () => {
    const offPeakPolicy: RoutingPolicy = RoutingPolicySchema.parse({
      ...singlePolicy,
      workload: {
        ...singlePolicy.workload,
        useOffPeakPricing: true,
      },
    });

    const litellm = serializeLiteLlmYaml(offPeakPolicy);
    assert.match(litellm, /offPeak: true/);

    const openrouter = JSON.parse(serializeOpenRouterJson(offPeakPolicy));
    assert.equal(openrouter.metadata.useOffPeakPricing, true);

    const portkey = JSON.parse(serializePortkeyJson(offPeakPolicy));
    assert.equal(portkey.metadata.useOffPeakPricing, true);
  });
});
