import {
  normalizeProviderName,
  type ModelProvider,
} from '../../../../shared/providers';
import type { Model } from '../../../../shared/schema';

const providerLogos: Record<ModelProvider, string> = {
  OpenAI: 'openai',
  Anthropic: 'anthropic',
  'Google DeepMind': 'google-color',
  'Meta AI': 'meta-color',
  DeepSeek: 'deepseek-color',
  Qwen: 'qwen-color',
  'Z.ai': 'zai',
  xAI: 'xai',
  Cohere: 'cohere-color',
  MiniMax: 'minimax-color',
  'Mistral AI': 'mistral-color',
  'Moonshot AI': 'moonshot',
  Tencent: 'tencent',
};

export type ModelLogoModel = Pick<Model, 'apiModelId' | 'provider'>;

interface ModelLogoProps {
  model: ModelLogoModel;
  size?: 'sm' | 'md';
  boxed?: boolean;
}

export function ModelLogo({ model, size = 'sm', boxed = false }: ModelLogoProps) {
  const id = (model.apiModelId ?? '').toLowerCase();
  const family = id.startsWith('anthropic/claude-')
    ? 'claude-color'
    : id.startsWith('google/gemini-')
      ? 'gemini-color'
      : id.startsWith('x-ai/grok-')
        ? 'grok'
        : undefined;
  const canonicalProvider = normalizeProviderName(model.provider);
  const logo = family ?? (canonicalProvider ? providerLogos[canonicalProvider] : undefined);
  const px = size === 'md' ? 18 : 16;

  if (boxed) {
    return (
      <span
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-btn border border-hairline bg-stone-low"
        aria-hidden="true"
      >
        {logo ? (
          <img
            src={`/logos/${logo}.svg`}
            alt=""
            width={px}
            height={px}
            loading="lazy"
            className="block h-4 w-4 object-contain"
          />
        ) : (
          <span className="tnum text-xs font-semibold text-ink-variant">
            {model.provider.slice(0, 2).toUpperCase()}
          </span>
        )}
      </span>
    );
  }

  if (!logo) return null;
  return (
    <img
      src={`/logos/${logo}.svg`}
      alt=""
      width={px}
      height={px}
      loading="lazy"
      className="inline-block shrink-0 mr-2 align-middle"
    />
  );
}
