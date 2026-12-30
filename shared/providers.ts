export const CANONICAL_MODEL_PROVIDERS = [
  'OpenAI',
  'Anthropic',
  'Google DeepMind',
  'Meta AI',
  'DeepSeek',
  'Qwen',
  'Z.ai',
  'xAI',
  'Cohere',
  'MiniMax',
  'Mistral AI',
  'Moonshot AI',
  'Tencent',
] as const;

export type ModelProvider = (typeof CANONICAL_MODEL_PROVIDERS)[number];

const PROVIDER_NAME_ALIASES: ReadonlyMap<string, ModelProvider> = new Map([
  ['openai', 'OpenAI'],
  ['anthropic', 'Anthropic'],
  ['google', 'Google DeepMind'],
  ['google deepmind', 'Google DeepMind'],
  ['deepmind', 'Google DeepMind'],
  ['meta', 'Meta AI'],
  ['meta ai', 'Meta AI'],
  ['meta-llama', 'Meta AI'],
  ['deepseek', 'DeepSeek'],
  ['qwen', 'Qwen'],
  ['alibaba', 'Qwen'],
  ['alibaba cloud', 'Qwen'],
  ['z.ai', 'Z.ai'],
  ['z-ai', 'Z.ai'],
  ['zai', 'Z.ai'],
  ['zhipu', 'Z.ai'],
  ['zhipu ai', 'Z.ai'],
  ['xai', 'xAI'],
  ['x-ai', 'xAI'],
  ['cohere', 'Cohere'],
  ['minimax', 'MiniMax'],
  ['mistral', 'Mistral AI'],
  ['mistralai', 'Mistral AI'],
  ['mistral ai', 'Mistral AI'],
  ['moonshot', 'Moonshot AI'],
  ['moonshotai', 'Moonshot AI'],
  ['moonshot ai', 'Moonshot AI'],
  ['kimi', 'Moonshot AI'],
  ['tencent', 'Tencent'],
  ['hunyuan', 'Tencent'],
]);

export function normalizeProviderName(raw: string): ModelProvider | null {
  const key = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  return PROVIDER_NAME_ALIASES.get(key) ?? null;
}
