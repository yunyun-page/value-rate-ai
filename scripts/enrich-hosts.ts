#!/usr/bin/env tsx
/**
 * OpenRouter 공개 카탈로그에서 호스트별(게이트웨이) 단가를 수집해
 * data/models.json의 model.hosts에 host-catalog 티어로 기록한다.
 * 1차 공식 단가에는 영향을 주지 않으며 hostType=gateway로 격리해 표시한다.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface OpenRouterModel {
  id: string;
  name?: string;
  pricing?: {
    prompt?: string | null;
    completion?: string | null;
    input_cache_read?: string | null;
    input_cache_write?: string | null;
  };
}

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/models';

function per1M(raw: string | null | undefined): number | null {
  if (raw == null) return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.round(value * 1_000_000 * 1e9) / 1e9;
}

async function main() {
  const response = await fetch(OPENROUTER_URL);
  if (!response.ok) {
    throw new Error(`OpenRouter catalog fetch failed: HTTP ${response.status}`);
  }
  const payload = (await response.json()) as { data: OpenRouterModel[] };
  const catalog = new Map<string, OpenRouterModel>();
  for (const model of payload.data ?? []) catalog.set(model.id, model);

  const modelsPath = resolve(process.cwd(), 'data/models.json');
  const models = JSON.parse(readFileSync(modelsPath, 'utf-8')) as Array<Record<string, unknown>>;
  let added = 0;
  let skipped = 0;
  for (const model of models) {
    const apiModelId = typeof model.apiModelId === 'string' ? model.apiModelId : '';
    const entry = catalog.get(apiModelId);
    if (!entry) {
      skipped += 1;
      continue;
    }
    const pricing = entry.pricing ?? {};
    const hosts = (model.hosts as Array<Record<string, unknown>> | undefined) ?? [];
    if (hosts.some((host) => host.hostId === 'openrouter')) {
      skipped += 1;
      continue;
    }
    hosts.push({
      hostId: 'openrouter',
      hostName: 'OpenRouter',
      hostType: 'gateway',
      available: true,
      inputPer1M: per1M(pricing.prompt),
      cachedInputPer1M: per1M(pricing.input_cache_read),
      outputPer1M: per1M(pricing.completion),
      provenanceTier: 'host-catalog',
      pricingSourceUrl: OPENROUTER_URL,
      verifiedAt: new Date().toISOString(),
    });
    model.hosts = hosts;
    added += 1;
  }
  writeFileSync(modelsPath, `${JSON.stringify(models, null, 2)}\n`, 'utf-8');
  console.log(`[enrich-hosts] added=${added} skipped=${skipped}`);
}

if (process.argv[1]?.endsWith('enrich-hosts.ts')) {
  void main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
