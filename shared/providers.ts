/**
 * Canonical display names for AI model providers.
 * Maps lowercase catalog slugs and display variants to 12 canonical provider names.
 */
export const CANONICAL_PROVIDER_NAMES: Readonly<Record<string, string>> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google DeepMind',
  'google deepmind': 'Google DeepMind',
  meta: 'Meta AI',
  'meta ai': 'Meta AI',
  mistral: 'Mistral',
  mistralai: 'Mistral',
  alibaba: 'Qwen',
  qwen: 'Qwen',
  cohere: 'Cohere',
  zai: 'Z.ai',
  'z-ai': 'Z.ai',
  'z.ai': 'Z.ai',
  deepseek: 'DeepSeek',
  minimax: 'MiniMax',
  moonshot: 'Moonshot',
  moonshotai: 'Moonshot',
  xai: 'xAI',
  'x-ai': 'xAI',
};

/**
 * Normalizes a raw provider slug or display variant to its canonical display name.
 * Unknown providers are trimmed and returned as-is without throwing.
 */
export function normalizeProviderName(raw: string): string {
  const trimmed = raw.trim();
  const key = trimmed.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(CANONICAL_PROVIDER_NAMES, key)) {
    return CANONICAL_PROVIDER_NAMES[key];
  }
  return trimmed;
}
