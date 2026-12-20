import React from 'react';
import type { Model } from '../../shared/schema';

const providerLogos = new Map([
  ['alibaba', 'qwen-color'],
  ['anthropic', 'anthropic'],
  ['cohere', 'cohere-color'],
  ['deepseek', 'deepseek-color'],
  ['google', 'google-color'],
  ['google deepmind', 'google-color'],
  ['meta', 'meta-color'],
  ['meta ai', 'meta-color'],
  ['minimax', 'minimax-color'],
  ['openai', 'openai'],
  ['qwen', 'qwen-color'],
  ['x-ai', 'xai'],
  ['xai', 'xai'],
  ['z.ai', 'zai'],
  ['z-ai', 'zai'],
]);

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
  const logo = family ?? providerLogos.get(model.provider.trim().toLowerCase());
  const px = size === 'md' ? 18 : 16;

  if (boxed) {
    return (
      <span
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px] border border-hairline bg-stone-low"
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
          <span className="tnum text-[11px] font-semibold text-ink-variant">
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
