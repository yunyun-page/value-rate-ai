#!/usr/bin/env tsx
/**
 * OpenRouter Public API 수집 스크립트.
 * data/aliases.json 매핑으로 canonical model ID를 연결해 data/models.json의 hosts[]를 갱신한다.
 * - :free / $0 모델 자동 isFreeTier: true 태깅
 * - fp4 / int4 양자화 자동 태깅
 * - OpenRouter 크레딧 충전 수수료 platformFeePct: 5.5 기본 설정
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Model, ModelAliasEntry, QuantizationType } from '../shared/schema';

const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';

interface OpenRouterModel {
  id: string;
  name?: string;
  context_length?: number;
  pricing?: {
    prompt?: string | null;
    completion?: string | null;
    input_cache_read?: string | null;
    input_cache_write?: string | null;
    request?: string | null;
  };
}

function per1M(raw: string | null | undefined): number | null {
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 1_000_000 * 1e6) / 1e6;
}

function inferQuantization(id: string): QuantizationType {
  if (/fp4/i.test(id)) return 'fp4';
  if (/int4/i.test(id)) return 'int4';
  if (/fp8/i.test(id)) return 'fp8';
  if (/int8/i.test(id)) return 'int8';
  if (/bf16/i.test(id)) return 'bf16';
  return 'unknown';
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const root = process.cwd();
  const res = await fetch(OPENROUTER_MODELS_URL);
  if (!res.ok) {
    throw new Error(`OpenRouter fetch failed: HTTP ${res.status}`);
  }
  const payload = (await res.json()) as { data?: OpenRouterModel[] };
  const byId = new Map<string, OpenRouterModel>();
  for (const item of payload.data ?? []) {
    byId.set(item.id, item);
  }

  const modelsPath = resolve(root, 'data/models.json');
  const aliasesPath = resolve(root, 'data/aliases.json');
  const models = JSON.parse(readFileSync(modelsPath, 'utf8')) as Model[];
  const aliases = JSON.parse(readFileSync(aliasesPath, 'utf8')) as ModelAliasEntry[];
  const aliasById = new Map(aliases.map((a) => [a.canonicalId, a]));

  const nowIso = new Date().toISOString();
  let updated = 0;

  for (const model of models) {
    const candidates = [model.apiModelId, ...(aliasById.get(model.id)?.openrouter ?? [])];
    const match = candidates.map((id) => byId.get(id)).find(Boolean);
    if (!match) continue;

    const p = match.pricing ?? {};
    const inRate = per1M(p.prompt);
    const outRate = per1M(p.completion);
    const cacheRead = per1M(p.input_cache_read);
    const cacheWrite = per1M(p.input_cache_write);
    const perReq = p.request ? Number(p.request) : 0;
    const isFree = /:free$/i.test(match.id) || (inRate === 0 && outRate === 0 && perReq === 0);

    const hosts = model.hosts ?? [];
    const entry = {
      hostId: 'openrouter',
      hostName: 'OpenRouter',
      hostType: 'gateway' as const,
      available: true,
      router: 'openrouter' as const,
      provider: 'OpenRouter',
      inputPer1M: inRate,
      cachedInputPer1M: cacheRead,
      ...(cacheWrite != null ? { cacheWriteInputPer1M: cacheWrite } : {}),
      outputPer1M: outRate,
      ...(perReq > 0 ? { perRequestFeeUsd: perReq } : {}),
      platformFeePct: isFree ? 0 : 5.5,
      zdr: false,
      quantization: inferQuantization(match.id),
      isFreeTier: isFree,
      contextWindow: match.context_length ?? model.contextWindow ?? undefined,
      provenanceTier: 'host-catalog' as const,
      pricingSourceUrl: OPENROUTER_MODELS_URL,
      verifiedAt: nowIso,
    };

    const idx = hosts.findIndex((h) => h.hostId === 'openrouter');
    if (idx >= 0) hosts[idx] = { ...hosts[idx], ...entry };
    else hosts.push(entry);
    model.hosts = hosts;
    updated++;
  }

  if (!dryRun) {
    writeFileSync(modelsPath, `${JSON.stringify(models, null, 2)}\n`, 'utf8');
  }
  console.log(`[sync-openrouter] matched=${updated} total=${models.length} dryRun=${dryRun}`);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
