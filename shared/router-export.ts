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

export interface RouterExportOptions {
  /**
   * True when the user enabled batch discounts in the optimizer, even if the
   * policy passed to a synchronous gateway exporter was already recalculated at
   * standard real-time rates.
   */
  batchDiscountRequested?: boolean;
}

const LITELLM_PROVIDER_PREFIX: ReadonlyMap<string, string> = new Map([
  ['OpenAI', 'openai'],
  ['Anthropic', 'anthropic'],
  ['Google DeepMind', 'gemini'],
  ['Meta AI', 'meta_llama'],
  ['DeepSeek', 'deepseek'],
  ['Qwen', 'dashscope'],
  ['Z.ai', 'zai'],
  ['xAI', 'xai'],
  ['Cohere', 'cohere'],
  ['MiniMax', 'minimax'],
  ['Mistral AI', 'mistral'],
  ['Moonshot AI', 'moonshot'],
]);

/**
 * OpenRouter model-slug prefixes (used only when an endpoint apiModelId has no
 * leading "<prefix>/" namespace). Aligned with data/models.json (e.g. Meta AI -> "meta").
 */
const OPENROUTER_MODEL_PREFIX: ReadonlyMap<string, string> = new Map([
  ['OpenAI', 'openai'],
  ['Anthropic', 'anthropic'],
  ['Google DeepMind', 'google'],
  ['Meta AI', 'meta'],
  ['DeepSeek', 'deepseek'],
  ['Qwen', 'qwen'],
  ['Z.ai', 'z-ai'],
  ['xAI', 'x-ai'],
  ['Cohere', 'cohere'],
  ['MiniMax', 'minimax'],
  ['Mistral AI', 'mistralai'],
  ['Moonshot AI', 'moonshotai'],
]);

/**
 * Verified OpenRouter hosting-provider slugs safe for `provider.order`.
 * Model-author namespaces (meta-llama, qwen, z-ai, x-ai, google, mistralai,
 * moonshotai) are intentionally omitted so OpenRouter does not reject requests
 * or fail routing when hosting-provider slugs differ from author namespaces.
 */
const OPENROUTER_HOSTING_PROVIDER_SLUG: ReadonlyMap<string, string> = new Map([
  ['OpenAI', 'openai'],
  ['Anthropic', 'anthropic'],
  ['DeepSeek', 'deepseek'],
  ['Cohere', 'cohere'],
  ['MiniMax', 'minimax'],
]);

const PORTKEY_PROVIDER_SLUG: ReadonlyMap<string, string> = new Map([
  ['OpenAI', 'openai'],
  ['Anthropic', 'anthropic'],
  ['Google DeepMind', 'google'],
  ['Meta AI', 'meta-llama'],
  ['DeepSeek', 'deepseek'],
  ['Qwen', 'qwen'],
  ['Z.ai', 'z-ai'],
  ['xAI', 'x-ai'],
  ['Cohere', 'cohere'],
  ['MiniMax', 'minimax'],
  ['Mistral AI', 'mistral-ai'],
  ['Moonshot AI', 'moonshot'],
]);

function slugifyProvider(provider: string): string {
  return (
    provider
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'custom'
  );
}

function stripProviderPrefix(apiModelId: string): string {
  const slashIndex = apiModelId.indexOf('/');
  return slashIndex >= 0 ? apiModelId.slice(slashIndex + 1) : apiModelId;
}

/**
 * Normalizes an OpenRouter-style apiModelId into a direct upstream provider
 * model identifier for LiteLLM and Portkey:
 * 1. Strips leading "<provider>/" prefix.
 * 2. Strips OpenRouter-only ":free" suffix.
 * 3. Converts OpenRouter dot-versioned Anthropic slugs (e.g. claude-haiku-5.5)
 *    into hyphenated Anthropic API IDs (claude-haiku-5-5).
 */
export function normalizeDirectProviderModelId(provider: string, apiModelId: string): string {
  let bare = stripProviderPrefix(apiModelId).replace(/:free$/i, '');
  if (
    provider === 'Anthropic' ||
    apiModelId.toLowerCase().startsWith('anthropic/')
  ) {
    bare = bare.replace(/(\d+)\.(\d+)/g, '$1-$2');
  }
  return bare;
}

function toLiteLlmModelString(endpoint: RoutingPolicyEndpoint): string {
  const prefix = LITELLM_PROVIDER_PREFIX.get(endpoint.provider) ?? slugifyProvider(endpoint.provider);
  const bareModel = normalizeDirectProviderModelId(endpoint.provider, endpoint.apiModelId);
  return `${prefix}/${bareModel}`;
}

function toOpenRouterModelString(endpoint: RoutingPolicyEndpoint): string {
  if (endpoint.apiModelId.includes('/')) {
    return endpoint.apiModelId;
  }
  const slug = OPENROUTER_MODEL_PREFIX.get(endpoint.provider) ?? slugifyProvider(endpoint.provider);
  return `${slug}/${endpoint.apiModelId}`;
}

function toVerifiedOpenRouterHostingProvider(provider: string): string | null {
  return OPENROUTER_HOSTING_PROVIDER_SLUG.get(provider) ?? null;
}

function toPortkeyProviderSlug(provider: string): string {
  return PORTKEY_PROVIDER_SLUG.get(provider) ?? slugifyProvider(provider);
}

const YAML_CONTROL_OR_LINEBREAK_RE = /[\x00-\x1f\x7f\u0085\u2028\u2029]/;

function yamlScalar(value: string): string {
  if (
    value.length === 0 ||
    YAML_CONTROL_OR_LINEBREAK_RE.test(value) ||
    /[:#\[\]{}&*!|>'"%@`,?]/.test(value) ||
    /^\s|\s$/.test(value) ||
    /^[-?](?:\s|$)/.test(value) ||
    /^(---|\.\.\.)$/.test(value) ||
    /^(true|false|null|yes|no|on|off|~)$/i.test(value) ||
    /^-?\d+(\.\d+)?$/.test(value)
  ) {
    return JSON.stringify(value);
  }
  return value;
}

function sanitizeYamlComment(value: string): string {
  return value
    .replace(/[\r\n\u0085\u2028\u2029]+/g, ' ')
    .replace(/[\x00-\x1f\x7f]/g, '');
}

function sanitizeFilenameSegment(value: string): string {
  return value.replace(/[^a-z0-9-_]+/gi, '-').replace(/^-+|-+$/g, '') || 'policy';
}

export function serializeValueRateJson(policy: RoutingPolicy): string {
  return `${JSON.stringify(policy, null, 2)}\n`;
}

export function serializeLiteLlmYaml(
  policy: RoutingPolicy,
  options?: RouterExportOptions
): string {
  const presetSlug = sanitizeFilenameSegment(policy.workload.presetId);
  const hasFallback = policy.mode === 'two-tier' && policy.fallback !== null;
  const sharedAlias = hasFallback ? `${presetSlug}-routed` : `${presetSlug}-primary`;
  const batchRequested = Boolean(options?.batchDiscountRequested || policy.workload.useBatchDiscount);
  const unsupportedConstraints: string[] = [];
  if (batchRequested) {
    unsupportedConstraints.push('useBatchDiscount');
  }

  const lines: string[] = [
    '# ValueRate AI — LiteLLM Proxy Router Configuration',
    `# schemaVersion: ${sanitizeYamlComment(policy.schemaVersion)}`,
    `# preset: ${sanitizeYamlComment(policy.workload.presetId)} | mode: ${sanitizeYamlComment(policy.mode)} | billingMode: realtime`,
    `# generatedAt: ${sanitizeYamlComment(policy.generatedAt)}`,
  ];

  if (unsupportedConstraints.length > 0) {
    lines.push(
      `# unsupportedConstraints: ${unsupportedConstraints.join(', ')} (synchronous proxy bills at standard real-time rates)`
    );
  }

  lines.push('model_list:');

  if (hasFallback && policy.fallback) {
    lines.push(
      `  - model_name: ${yamlScalar(sharedAlias)}`,
      '    litellm_params:',
      `      model: ${yamlScalar(toLiteLlmModelString(policy.primary))}`,
      `      weight: ${policy.primary.trafficRatio}`,
      '    model_info:',
      `      id: ${yamlScalar(policy.primary.modelId)}`,
      `      provider: ${yamlScalar(policy.primary.provider)}`,
      '      role: primary',
      `  - model_name: ${yamlScalar(sharedAlias)}`,
      '    litellm_params:',
      `      model: ${yamlScalar(toLiteLlmModelString(policy.fallback))}`,
      `      weight: ${policy.fallback.trafficRatio}`,
      '    model_info:',
      `      id: ${yamlScalar(policy.fallback.modelId)}`,
      `      provider: ${yamlScalar(policy.fallback.provider)}`,
      '      role: fallback'
    );
  } else {
    lines.push(
      `  - model_name: ${yamlScalar(sharedAlias)}`,
      '    litellm_params:',
      `      model: ${yamlScalar(toLiteLlmModelString(policy.primary))}`,
      '    model_info:',
      `      id: ${yamlScalar(policy.primary.modelId)}`,
      `      provider: ${yamlScalar(policy.primary.provider)}`
    );
  }

  lines.push('', 'router_settings:', '  routing_strategy: simple-shuffle');
  if (hasFallback) {
    lines.push('  num_retries: 2');
  }
  lines.push('  fallbacks: []');

  if (policy.constraints.maxMonthlyBudgetUsd !== null) {
    lines.push(
      '',
      'litellm_settings:',
      `  max_budget: ${policy.constraints.maxMonthlyBudgetUsd}`,
      '  budget_duration: 30d'
    );
  }

  return `${lines.join('\n')}\n`;
}

export function serializeOpenRouterJson(
  policy: RoutingPolicy,
  options?: RouterExportOptions
): string {
  const primaryModel = toOpenRouterModelString(policy.primary);
  const hasFallback = policy.mode === 'two-tier' && policy.fallback !== null;
  const models =
    hasFallback && policy.fallback
      ? [primaryModel, toOpenRouterModelString(policy.fallback)]
      : [primaryModel];

  const endpoints = hasFallback && policy.fallback
    ? [policy.primary, policy.fallback]
    : [policy.primary];

  const hostingSlugs = endpoints.map((ep) => toVerifiedOpenRouterHostingProvider(ep.provider));
  const verifiedProviderOrder = hostingSlugs.every((slug): slug is string => slug !== null)
    ? Array.from(new Set(hostingSlugs))
    : null;

  const batchRequested = Boolean(options?.batchDiscountRequested || policy.workload.useBatchDiscount);
  const unsupportedConstraints: string[] = [];
  if (hasFallback) {
    unsupportedConstraints.push('weightedTrafficSplit');
  }
  if (policy.constraints.maxMonthlyBudgetUsd !== null) {
    unsupportedConstraints.push('maxMonthlyBudgetUsd');
  }
  if (batchRequested) {
    unsupportedConstraints.push('useBatchDiscount');
  }

  const providerConfig: {
    allow_fallbacks: boolean;
    order?: string[];
    sort: 'price' | 'throughput';
  } = {
    allow_fallbacks: true,
    ...(verifiedProviderOrder && verifiedProviderOrder.length > 0
      ? { order: verifiedProviderOrder }
      : {}),
    sort: policy.constraints.objective === 'min-cost' ? 'price' : 'throughput',
  };

  const payload = {
    model: primaryModel,
    models,
    route: 'fallback' as const,
    provider: providerConfig,
    metadata: {
      source: 'valuerate-ai',
      schemaVersion: policy.schemaVersion,
      generatedAt: policy.generatedAt,
      presetId: policy.workload.presetId,
      mode: policy.mode,
      routingBehavior: hasFallback ? ('failover-only' as const) : ('single' as const),
      billingMode: 'realtime' as const,
      useBatchDiscount: false,
      primaryCostPerTaskUsd: policy.primary.costPerTaskUsd,
      fallbackCostPerTaskUsd:
        hasFallback && policy.fallback ? policy.fallback.costPerTaskUsd : null,
      unsupportedConstraints,
    },
  };

  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function serializePortkeyJson(
  policy: RoutingPolicy,
  options?: RouterExportOptions
): string {
  const hasFallback = policy.mode === 'two-tier' && policy.fallback !== null;
  const batchRequested = Boolean(options?.batchDiscountRequested || policy.workload.useBatchDiscount);
  const unsupportedConstraints: string[] = [];
  if (policy.constraints.maxMonthlyBudgetUsd !== null) {
    unsupportedConstraints.push('maxMonthlyBudgetUsd');
  }
  if (batchRequested) {
    unsupportedConstraints.push('useBatchDiscount');
  }

  const targets: Array<{
    provider: string;
    override_params: { model: string };
    weight?: number;
  }> = [
    {
      provider: toPortkeyProviderSlug(policy.primary.provider),
      override_params: {
        model: normalizeDirectProviderModelId(policy.primary.provider, policy.primary.apiModelId),
      },
      ...(hasFallback ? { weight: policy.primary.trafficRatio } : {}),
    },
  ];

  if (hasFallback && policy.fallback) {
    targets.push({
      provider: toPortkeyProviderSlug(policy.fallback.provider),
      override_params: {
        model: normalizeDirectProviderModelId(policy.fallback.provider, policy.fallback.apiModelId),
      },
      weight: policy.fallback.trafficRatio,
    });
  }

  const payload = {
    strategy: {
      mode: hasFallback ? ('loadbalance' as const) : ('single' as const),
    },
    targets,
    metadata: {
      source: 'valuerate-ai',
      schemaVersion: policy.schemaVersion,
      generatedAt: policy.generatedAt,
      presetId: policy.workload.presetId,
      mode: policy.mode,
      billingMode: 'realtime' as const,
      useBatchDiscount: false,
      blendedCostPerTaskUsd: policy.summary.blendedCostPerTaskUsd,
      unsupportedConstraints,
    },
  };

  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function serializeRoutingPolicy(
  policy: RoutingPolicy,
  format: RouterExportFormat,
  options?: RouterExportOptions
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
        content: serializeLiteLlmYaml(policy, options),
      };
    case 'openrouter':
      return {
        format,
        label: meta.label,
        extension: meta.extension,
        mimeType: meta.mimeType,
        filename: `openrouter-routing-${presetSlug}-${modeSlug}.json`,
        content: serializeOpenRouterJson(policy, options),
      };
    case 'portkey':
      return {
        format,
        label: meta.label,
        extension: meta.extension,
        mimeType: meta.mimeType,
        filename: `portkey-config-${presetSlug}-${modeSlug}.json`,
        content: serializePortkeyJson(policy, options),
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
