import type { RoutingPolicy, RoutingPolicyEndpoint } from './schema';

export type RouterExportFormat = 'valuerate' | 'litellm' | 'openrouter' | 'portkey';

export interface RouterExportFormatMeta {
  id: RouterExportFormat;
  label: string;
  shortLabel: string;
  extension: 'json' | 'yaml';
  mimeType: string;
}

export const ROUTER_EXPORT_FORMATS: readonly RouterExportFormatMeta[] = [
  {
    id: 'valuerate',
    label: 'ValueRate JSON',
    shortLabel: 'ValueRate',
    extension: 'json',
    mimeType: 'application/json;charset=utf-8',
  },
  {
    id: 'litellm',
    label: 'LiteLLM YAML',
    shortLabel: 'LiteLLM',
    extension: 'yaml',
    mimeType: 'application/yaml;charset=utf-8',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter JSON',
    shortLabel: 'OpenRouter',
    extension: 'json',
    mimeType: 'application/json;charset=utf-8',
  },
  {
    id: 'portkey',
    label: 'Portkey JSON',
    shortLabel: 'Portkey',
    extension: 'json',
    mimeType: 'application/json;charset=utf-8',
  },
] as const;

export interface RouterExportArtifact {
  format: RouterExportFormat;
  label: string;
  extension: 'json' | 'yaml';
  mimeType: string;
  filename: string;
  content: string;
}

const LITELLM_PROVIDER_PREFIX: Record<string, string> = {
  OpenAI: 'openai',
  Anthropic: 'anthropic',
  'Google DeepMind': 'gemini',
  'Meta AI': 'meta_llama',
  DeepSeek: 'deepseek',
  Qwen: 'dashscope',
  'Z.ai': 'zai',
  xAI: 'xai',
  Cohere: 'cohere',
  MiniMax: 'minimax',
  'Mistral AI': 'mistral',
  'Moonshot AI': 'moonshot',
};

const OPENROUTER_PROVIDER_SLUG: Record<string, string> = {
  OpenAI: 'openai',
  Anthropic: 'anthropic',
  'Google DeepMind': 'google',
  'Meta AI': 'meta-llama',
  DeepSeek: 'deepseek',
  Qwen: 'qwen',
  'Z.ai': 'z-ai',
  xAI: 'x-ai',
  Cohere: 'cohere',
  MiniMax: 'minimax',
  'Mistral AI': 'mistralai',
  'Moonshot AI': 'moonshotai',
};

const PORTKEY_PROVIDER_SLUG: Record<string, string> = {
  OpenAI: 'openai',
  Anthropic: 'anthropic',
  'Google DeepMind': 'google',
  'Meta AI': 'meta-llama',
  DeepSeek: 'deepseek',
  Qwen: 'qwen',
  'Z.ai': 'z-ai',
  xAI: 'x-ai',
  Cohere: 'cohere',
  MiniMax: 'minimax',
  'Mistral AI': 'mistral-ai',
  'Moonshot AI': 'moonshot',
};

function slugifyProvider(provider: string): string {
  return provider
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'custom';
}

function stripProviderPrefix(apiModelId: string): string {
  const slashIndex = apiModelId.indexOf('/');
  return slashIndex >= 0 ? apiModelId.slice(slashIndex + 1) : apiModelId;
}

function toLiteLlmModelString(endpoint: RoutingPolicyEndpoint): string {
  const prefix = LITELLM_PROVIDER_PREFIX[endpoint.provider] ?? slugifyProvider(endpoint.provider);
  const bareModel = stripProviderPrefix(endpoint.apiModelId);
  return `${prefix}/${bareModel}`;
}

function toOpenRouterModelString(endpoint: RoutingPolicyEndpoint): string {
  if (endpoint.apiModelId.includes('/')) {
    return endpoint.apiModelId;
  }
  const slug = OPENROUTER_PROVIDER_SLUG[endpoint.provider] ?? slugifyProvider(endpoint.provider);
  return `${slug}/${endpoint.apiModelId}`;
}

function toOpenRouterProviderSlug(provider: string): string {
  return OPENROUTER_PROVIDER_SLUG[provider] ?? slugifyProvider(provider);
}

function toPortkeyProviderSlug(provider: string): string {
  return PORTKEY_PROVIDER_SLUG[provider] ?? slugifyProvider(provider);
}

function yamlScalar(value: string): string {
  if (
    value.length === 0 ||
    /[:#\[\]{}&*!|>'"%@`,?]/.test(value) ||
    /^\s|\s$/.test(value) ||
    /^(true|false|null|yes|no|on|off|~)$/i.test(value) ||
    /^-?\d+(\.\d+)?$/.test(value)
  ) {
    return JSON.stringify(value);
  }
  return value;
}

function sanitizeFilenameSegment(value: string): string {
  return value.replace(/[^a-z0-9-_]+/gi, '-').replace(/^-+|-+$/g, '') || 'policy';
}

export function serializeValueRateJson(policy: RoutingPolicy): string {
  return `${JSON.stringify(policy, null, 2)}\n`;
}

export function serializeLiteLlmYaml(policy: RoutingPolicy): string {
  const presetSlug = sanitizeFilenameSegment(policy.workload.presetId);
  const primaryAlias = `${presetSlug}-primary`;
  const fallbackAlias = `${presetSlug}-fallback`;
  const hasFallback = policy.mode === 'two-tier' && policy.fallback !== null;

  const lines: string[] = [
    '# ValueRate AI — LiteLLM Proxy Router Configuration',
    `# schemaVersion: ${policy.schemaVersion}`,
    `# preset: ${policy.workload.presetId} | mode: ${policy.mode} | batch: ${policy.workload.useBatchDiscount} | offPeak: ${policy.workload.useOffPeakPricing ?? false}`,
    `# generatedAt: ${policy.generatedAt}`,
    'model_list:',
    `  - model_name: ${yamlScalar(primaryAlias)}`,
    '    litellm_params:',
    `      model: ${yamlScalar(toLiteLlmModelString(policy.primary))}`,
    '    model_info:',
    `      id: ${yamlScalar(policy.primary.modelId)}`,
    `      provider: ${yamlScalar(policy.primary.provider)}`,
    `      traffic_ratio: ${policy.primary.trafficRatio}`,
  ];

  if (hasFallback && policy.fallback) {
    lines.push(
      `  - model_name: ${yamlScalar(fallbackAlias)}`,
      '    litellm_params:',
      `      model: ${yamlScalar(toLiteLlmModelString(policy.fallback))}`,
      '    model_info:',
      `      id: ${yamlScalar(policy.fallback.modelId)}`,
      `      provider: ${yamlScalar(policy.fallback.provider)}`,
      `      traffic_ratio: ${policy.fallback.trafficRatio}`
    );
  }

  lines.push('', 'router_settings:', '  routing_strategy: simple-shuffle');

  if (hasFallback) {
    lines.push(
      '  fallbacks:',
      `    - ${yamlScalar(primaryAlias)}:`,
      `        - ${yamlScalar(fallbackAlias)}`
    );
  } else {
    lines.push('  fallbacks: []');
  }

  return `${lines.join('\n')}\n`;
}

export function serializeOpenRouterJson(policy: RoutingPolicy): string {
  const primaryModel = toOpenRouterModelString(policy.primary);
  const hasFallback = policy.mode === 'two-tier' && policy.fallback !== null;
  const models = hasFallback && policy.fallback
    ? [primaryModel, toOpenRouterModelString(policy.fallback)]
    : [primaryModel];

  const providerOrder = Array.from(
    new Set(
      hasFallback && policy.fallback
        ? [
            toOpenRouterProviderSlug(policy.primary.provider),
            toOpenRouterProviderSlug(policy.fallback.provider),
          ]
        : [toOpenRouterProviderSlug(policy.primary.provider)]
    )
  );

  const payload = {
    model: primaryModel,
    models,
    route: 'fallback' as const,
    provider: {
      allow_fallbacks: hasFallback,
      order: providerOrder,
      sort: policy.constraints.objective === 'min-cost' ? 'price' : 'throughput',
    },
    metadata: {
      source: 'valuerate-ai',
      schemaVersion: policy.schemaVersion,
      generatedAt: policy.generatedAt,
      presetId: policy.workload.presetId,
      mode: policy.mode,
      useBatchDiscount: policy.workload.useBatchDiscount,
      useOffPeakPricing: policy.workload.useOffPeakPricing ?? false,
      primaryTrafficRatio: policy.primary.trafficRatio,
      fallbackTrafficRatio: hasFallback && policy.fallback ? policy.fallback.trafficRatio : 0,
      blendedCostPerTaskUsd: policy.summary.blendedCostPerTaskUsd,
    },
  };

  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function serializePortkeyJson(policy: RoutingPolicy): string {
  const hasFallback = policy.mode === 'two-tier' && policy.fallback !== null;

  const targets: Array<{
    provider: string;
    override_params: { model: string };
    weight: number;
  }> = [
    {
      provider: toPortkeyProviderSlug(policy.primary.provider),
      override_params: {
        model: stripProviderPrefix(policy.primary.apiModelId),
      },
      weight: policy.primary.trafficRatio,
    },
  ];

  if (hasFallback && policy.fallback) {
    targets.push({
      provider: toPortkeyProviderSlug(policy.fallback.provider),
      override_params: {
        model: stripProviderPrefix(policy.fallback.apiModelId),
      },
      weight: policy.fallback.trafficRatio,
    });
  }

  const payload = {
    strategy: {
      mode: 'fallback' as const,
    },
    targets,
    metadata: {
      source: 'valuerate-ai',
      schemaVersion: policy.schemaVersion,
      generatedAt: policy.generatedAt,
      presetId: policy.workload.presetId,
      mode: policy.mode,
      useBatchDiscount: policy.workload.useBatchDiscount,
      useOffPeakPricing: policy.workload.useOffPeakPricing ?? false,
      blendedCostPerTaskUsd: policy.summary.blendedCostPerTaskUsd,
    },
  };

  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function serializeRoutingPolicy(
  policy: RoutingPolicy,
  format: RouterExportFormat
): RouterExportArtifact {
  const presetSlug = sanitizeFilenameSegment(policy.workload.presetId);
  const modeSlug = sanitizeFilenameSegment(policy.mode);
  const meta =
    ROUTER_EXPORT_FORMATS.find((f) => f.id === format) ?? ROUTER_EXPORT_FORMATS[0];

  switch (format) {
    case 'litellm':
      return {
        format,
        label: meta.label,
        extension: meta.extension,
        mimeType: meta.mimeType,
        filename: `litellm-router-${presetSlug}-${modeSlug}.yaml`,
        content: serializeLiteLlmYaml(policy),
      };
    case 'openrouter':
      return {
        format,
        label: meta.label,
        extension: meta.extension,
        mimeType: meta.mimeType,
        filename: `openrouter-routing-${presetSlug}-${modeSlug}.json`,
        content: serializeOpenRouterJson(policy),
      };
    case 'portkey':
      return {
        format,
        label: meta.label,
        extension: meta.extension,
        mimeType: meta.mimeType,
        filename: `portkey-config-${presetSlug}-${modeSlug}.json`,
        content: serializePortkeyJson(policy),
      };
    case 'valuerate':
    default:
      return {
        format: 'valuerate',
        label: meta.label,
        extension: meta.extension,
        mimeType: meta.mimeType,
        filename: `valuerate-routing-policy-${presetSlug}-${modeSlug}.json`,
        content: serializeValueRateJson(policy),
      };
  }
}
