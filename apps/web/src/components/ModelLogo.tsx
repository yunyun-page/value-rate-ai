import {
  normalizeProviderName,
  type ModelProvider,
} from '../../../../shared/providers';

const providerLogos: Record<ModelProvider, string> = {
  OpenAI: 'openai',
  Anthropic: 'anthropic',
  'Google DeepMind': 'google-color',
  'Meta AI': 'meta-color',
  DeepSeek: 'deepseek-color',
  Qwen: 'qwen-color',
  'Z.ai': 'zhipu-color',
  xAI: 'xai',
  Cohere: 'cohere-color',
  MiniMax: 'minimax-color',
  'Mistral AI': 'mistral-color',
  'Moonshot AI': 'moonshot',
  Tencent: 'tencent-color',
};

export const MONOCHROME_LOGOS = new Set([
  'openai',
  'anthropic',
  'grok',
  'xai',
  'moonshot',
  'kimi',
  'zai',
]);

export interface ModelLogoModel {
  apiModelId?: string | null;
  id?: string | null;
  name?: string | null;
  provider: string;
}

export function resolveModelLogo(model: ModelLogoModel): {
  logo: string | undefined;
  isMonochrome: boolean;
} {
  const key = (model.apiModelId ?? model.id ?? model.name ?? '').toLowerCase();
  const family = key.includes('claude')
    ? 'claude-color'
    : key.includes('gemini')
      ? 'gemini-color'
      : key.includes('grok')
        ? 'grok'
        : key.includes('hy4') || key.includes('hunyuan')
          ? 'hunyuan-color'
          : key.includes('kimi')
            ? 'kimi'
            : key.includes('glm')
              ? 'zhipu-color'
              : undefined;
  const canonicalProvider = normalizeProviderName(model.provider);
  const logo = family ?? (canonicalProvider ? providerLogos[canonicalProvider] : undefined);
  return {
    logo,
    isMonochrome: logo ? MONOCHROME_LOGOS.has(logo) : false,
  };
}

interface ModelLogoProps {
  model: ModelLogoModel;
  size?: 'sm' | 'md';
  boxed?: boolean;
}

export function ModelLogo({ model, size = 'sm', boxed = false }: ModelLogoProps) {
  const { logo, isMonochrome } = resolveModelLogo(model);
  const px = size === 'md' ? 20 : 16;
  const monoClass = isMonochrome ? ' vr-logo-mono' : '';

  if (boxed) {
    const boxSize = size === 'md' ? 'h-9 w-9' : 'h-8 w-8';
    const imgSize = size === 'md' ? 'h-5 w-5' : 'h-4 w-4';
    return (
      <span
        className={`inline-flex ${boxSize} shrink-0 items-center justify-center rounded-btn border border-hairline bg-stone-low`}
        aria-hidden="true"
      >
        {logo ? (
          <img
            src={`/logos/${logo}.svg`}
            alt=""
            width={px}
            height={px}
            loading="lazy"
            className={`block ${imgSize} object-contain${monoClass}`}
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
      className={`inline-block shrink-0 mr-2 align-middle${monoClass}`}
    />
  );
}
