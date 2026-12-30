import { isFirstPartyUrl, type Model, type Plan } from './schema';

/**
 * Provider / vendor alias table mapping display names and slugs to canonical registry keys.
 */
const PROVIDER_ALIASES: ReadonlyMap<string, string> = new Map([
  ['openai', 'openai'],
  ['anthropic', 'anthropic'],
  ['google', 'google'],
  ['google-deepmind', 'google'],
  ['google deepmind', 'google'],
  ['deepmind', 'google'],
  ['meta', 'meta'],
  ['meta-ai', 'meta'],
  ['meta ai', 'meta'],
  ['xai', 'x-ai'],
  ['x-ai', 'x-ai'],
  ['x.ai', 'x-ai'],
  ['moonshot', 'moonshotai'],
  ['moonshot-ai', 'moonshotai'],
  ['moonshot ai', 'moonshotai'],
  ['moonshotai', 'moonshotai'],
  ['deepseek', 'deepseek'],
  ['qwen', 'qwen'],
  ['z-ai', 'z-ai'],
  ['z.ai', 'z-ai'],
  ['zai', 'z-ai'],
  ['minimax', 'minimax'],
  ['cohere', 'cohere'],
  ['mistral', 'mistralai'],
  ['mistral-ai', 'mistralai'],
  ['mistral ai', 'mistralai'],
  ['mistralai', 'mistralai'],
  ['tencent', 'tencent'],
  ['hunyuan', 'tencent'],
  ['github', 'github'],
  ['cognition', 'devin'],
  ['devin', 'devin'],
  ['windsurf', 'devin'],
  ['replit', 'replit'],
  ['lovable', 'lovable'],
  ['v0', 'vercel'],
  ['vercel', 'vercel'],
  ['bolt', 'stackblitz'],
  ['bolt.new', 'stackblitz'],
  ['stackblitz', 'stackblitz'],
  ['kiro', 'kiro'],
  ['aws-kiro', 'kiro'],
  ['amazon-kiro', 'kiro'],
  ['trae', 'trae'],
  ['bytedance-trae', 'trae'],
  ['factory', 'factory'],
  ['factory-ai', 'factory'],
  ['warp', 'warp'],
  ['amp', 'amp'],
  ['amp-code', 'amp'],
  ['sourcegraph-amp', 'amp'],
  ['augment', 'augment'],
  ['augment-code', 'augment'],
  ['augment code', 'augment'],
  ['jetbrains', 'jetbrains'],
  ['jetbrains-ai', 'jetbrains'],
  ['kilo', 'kilo'],
  ['kilo-code', 'kilo'],
  ['kilo code', 'kilo'],
  ['qodo', 'qodo'],
  ['perplexity', 'perplexity'],
  ['manus', 'manus'],
  ['kimi', 'moonshotai'],
  ['moonshot-kimi', 'moonshotai'],
  ['poe', 'poe'],
  ['quora-poe', 'poe'],
]);

/**
 * Normalizes a model provider or plan vendor string into a canonical registry key.
 * Example: "Meta AI" -> "meta", "Google DeepMind" -> "google", "Z.ai" -> "z-ai".
 */
export function normalizeProviderKey(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  const direct = PROVIDER_ALIASES.get(trimmed);
  if (direct !== undefined) {
    return direct;
  }
  const slug = trimmed.replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
  return PROVIDER_ALIASES.get(slug) ?? slug;
}

/**
 * Curated 1st-party pricing & specification URLs per normalized model provider.
 * Ordered by priority. Every URL must pass isFirstPartyUrl().
 */
export const MODEL_AUDIT_REGISTRY: Readonly<Record<string, readonly string[]>> = {
  openai: [
    'https://platform.openai.com/docs/pricing',
    'https://platform.openai.com/docs/models',
  ],
  anthropic: ['https://www.anthropic.com/pricing'],
  google: ['https://ai.google.dev/gemini-api/docs/pricing'],
  meta: ['https://www.llama.com/models/'],
  'x-ai': ['https://docs.x.ai/docs/models'],
  moonshotai: ['https://platform.moonshot.ai/docs/pricing/chat'],
  deepseek: ['https://api-docs.deepseek.com/quick_start/pricing'],
  qwen: ['https://www.alibabacloud.com/help/en/model-studio/models'],
  'z-ai': ['https://docs.z.ai/guides/overview/pricing'],
  minimax: ['https://platform.minimax.io/docs/pricing/overview'],
  cohere: ['https://cohere.com/pricing', 'https://docs.cohere.com'],
  mistralai: ['https://mistral.ai/pricing', 'https://docs.mistral.ai'],
  tencent: ['https://cloud.tencent.com/document/product/1729/97731'],
};

/**
 * Curated 1st-party subscription pricing URLs per normalized plan vendor.
 * Ordered by priority. Every URL must pass isFirstPartyUrl().
 */
export const PLAN_AUDIT_REGISTRY: Readonly<Record<string, readonly string[]>> = {
  openai: [
    'https://chatgpt.com/pricing',
    'https://help.openai.com/en/articles/9793128-about-chatgpt-pro-tiers',
  ],
  anthropic: ['https://www.anthropic.com/pricing'],
  github: ['https://github.com/features/copilot/plans'],
  'x-ai': ['https://grok.com/pricing'],
  google: [
    'https://gemini.google/subscriptions/',
    'https://one.google.com/about/google-ai-plans/',
  ],
  devin: ['https://devin.ai/pricing'],
  replit: ['https://replit.com/pricing'],
  lovable: ['https://lovable.dev/pricing'],
  vercel: ['https://v0.app/pricing'],
  stackblitz: ['https://bolt.new/pricing'],
  mistralai: ['https://mistral.ai/pricing/'],
  kiro: ['https://kiro.dev/pricing/'],
  trae: ['https://www.trae.ai/pricing'],
  factory: ['https://factory.com/pricing'],
  warp: ['https://www.warp.dev/pricing'],
  amp: ['https://ampcode.com/pricing'],
  augment: ['https://www.augmentcode.com/pricing'],
  jetbrains: ['https://www.jetbrains.com/store/ai/'],
  kilo: ['https://kilo.ai/pricing'],
  qodo: ['https://www.qodo.ai/pricing/'],
  perplexity: ['https://www.perplexity.ai/pro'],
  manus: ['https://manus.im/pricing'],
  'z-ai': ['https://z.ai/subscribe', 'https://docs.z.ai/devpack/overview'],
  minimax: ['https://platform.minimax.io/docs/m-plan/intro'],
  moonshotai: [
    'https://www.kimi.com/membership/pricing',
    'https://www.kimi.com/code/docs/',
  ],
  poe: ['https://poe.com/pricing'],
};

export function getModelAuditUrlsForProvider(provider: string): readonly string[] {
  const key = normalizeProviderKey(provider);
  return Object.hasOwn(MODEL_AUDIT_REGISTRY, key) ? MODEL_AUDIT_REGISTRY[key] : [];
}

export function getPlanAuditUrlsForVendor(vendor: string): readonly string[] {
  const key = normalizeProviderKey(vendor);
  return Object.hasOwn(PLAN_AUDIT_REGISTRY, key) ? PLAN_AUDIT_REGISTRY[key] : [];
}

export interface AuditRegistryCoverageResult {
  missingModelProviders: string[];
  missingPlanVendors: string[];
  invalidUrls: string[];
}

/**
 * Validates that:
 * 1. Every URL in MODEL_AUDIT_REGISTRY and PLAN_AUDIT_REGISTRY passes isFirstPartyUrl().
 * 2. Every active model provider in `models` has at least one curated URL in MODEL_AUDIT_REGISTRY.
 * 3. Every active plan vendor in `plans` has at least one curated URL in PLAN_AUDIT_REGISTRY.
 */
export function validateAuditRegistryCoverage(
  models: readonly Pick<Model, 'provider' | 'status'>[],
  plans: readonly Pick<Plan, 'vendor' | 'status'>[]
): AuditRegistryCoverageResult {
  const invalidUrls: string[] = [];
  for (const urls of [
    ...Object.values(MODEL_AUDIT_REGISTRY),
    ...Object.values(PLAN_AUDIT_REGISTRY),
  ]) {
    for (const url of urls) {
      if (!isFirstPartyUrl(url) && !invalidUrls.includes(url)) {
        invalidUrls.push(url);
      }
    }
  }

  const missingModelProvidersSet = new Set<string>();
  for (const model of models) {
    if (model.status !== 'active') continue;
    const key = normalizeProviderKey(model.provider);
    const urls = Object.hasOwn(MODEL_AUDIT_REGISTRY, key)
      ? MODEL_AUDIT_REGISTRY[key]
      : undefined;
    if (!urls || urls.length === 0) {
      missingModelProvidersSet.add(`${model.provider} (normalized: ${key})`);
    }
  }

  const missingPlanVendorsSet = new Set<string>();
  for (const plan of plans) {
    if (plan.status !== 'active') continue;
    const key = normalizeProviderKey(plan.vendor);
    const urls = Object.hasOwn(PLAN_AUDIT_REGISTRY, key)
      ? PLAN_AUDIT_REGISTRY[key]
      : undefined;
    if (!urls || urls.length === 0) {
      missingPlanVendorsSet.add(`${plan.vendor} (normalized: ${key})`);
    }
  }

  return {
    missingModelProviders: [...missingModelProvidersSet],
    missingPlanVendors: [...missingPlanVendorsSet],
    invalidUrls,
  };
}

export function assertAuditRegistryCoverage(
  models: readonly Pick<Model, 'provider' | 'status'>[],
  plans: readonly Pick<Plan, 'vendor' | 'status'>[]
): void {
  const { missingModelProviders, missingPlanVendors, invalidUrls } =
    validateAuditRegistryCoverage(models, plans);
  const errors: string[] = [];
  if (invalidUrls.length > 0) {
    errors.push(
      `Curated audit registry contains non-1st-party URL(s): ${invalidUrls.join(', ')}`
    );
  }
  if (missingModelProviders.length > 0) {
    errors.push(
      `Active model provider(s) missing from MODEL_AUDIT_REGISTRY: ${missingModelProviders.join(', ')}`
    );
  }
  if (missingPlanVendors.length > 0) {
    errors.push(
      `Active plan vendor(s) missing from PLAN_AUDIT_REGISTRY: ${missingPlanVendors.join(', ')}`
    );
  }
  if (errors.length > 0) {
    throw new Error(errors.join(' | '));
  }
}
