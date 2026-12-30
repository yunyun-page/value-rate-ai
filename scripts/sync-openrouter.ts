#!/usr/bin/env tsx
/**
 * OpenRouter Public API 기준 가격 동기화 스크립트.
 * - 모든 매칭 모델의 hosts[] OpenRouter 항목을 최신 단가로 갱신한다.
 * - 유료 텍스트 모델(!:free && modality==='text')은 officialPricing 단가 기준도
 *   OpenRouter 표시 단가로 동기화하고, longContext* / batchDiscountPercent / summary / highlights를 보존한다.
 * - offPeakPricing이 새 기본 단가를 초과하면 ModelSchema 불변조건에 맞춰 비율 보정한다.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  isFreeApiModelId,
  type Model,
  type ModelAliasEntry,
  type QuantizationType,
} from '../shared/schema';
import { buildCatalogProvenance } from '../shared/provenance';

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

function reconcileOffPeakForNewBase(model: Model): void {
  const off = model.officialPricing.offPeakPricing;
  const baseIn = model.officialPricing.inputPer1M;
  const baseOut = model.officialPricing.outputPer1M;
  if (!off || baseIn === null || baseOut === null) return;

  const pct = off.discountPercent;
  if (pct !== null && pct > 0 && pct <= 100) {
    const factor = 1 - pct / 100;
    off.inputPer1M = Math.round(baseIn * factor * 1e6) / 1e6;
    off.outputPer1M = Math.round(baseOut * factor * 1e6) / 1e6;
    if (off.cachedInputPer1M !== null && model.officialPricing.cachedInputPer1M !== null) {
      off.cachedInputPer1M = Math.min(
        off.cachedInputPer1M,
        Math.round(model.officialPricing.cachedInputPer1M * 1e6) / 1e6
      );
    }
    return;
  }

  if (off.inputPer1M !== null && off.inputPer1M > baseIn) {
    off.inputPer1M = baseIn;
  }
  if (off.outputPer1M !== null && off.outputPer1M > baseOut) {
    off.outputPer1M = baseOut;
  }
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
  let matchedHosts = 0;
  let updatedBasePrices = 0;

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
    matchedHosts++;

    // 유료 텍스트 모델의 기준 단가(officialPricing)를 OpenRouter 가격으로 직접 동기화
    if (
      !isFreeApiModelId(model.apiModelId) &&
      !isFree &&
      model.modality === 'text' &&
      inRate !== null &&
      outRate !== null
    ) {
      model.officialPricing.inputPer1M = inRate;
      model.officialPricing.outputPer1M = outRate;
      if (cacheRead !== null) {
        model.officialPricing.cachedInputPer1M = cacheRead;
      }
      if (cacheWrite !== null) {
        model.officialPricing.cacheWriteInputPer1M = cacheWrite;
      }
      reconcileOffPeakForNewBase(model);
      const built = buildCatalogProvenance(['openrouter'], nowIso);
      model.pricingProvenance = built.provenance;
      model.officialPricing.unitNote = 'OpenRouter 공개 카탈로그 기준 단가';
      model.lastVerifiedAt = nowIso;
      updatedBasePrices++;
    }
  }

  if (!dryRun) {
    writeFileSync(modelsPath, `${JSON.stringify(models, null, 2)}\n`, 'utf8');
  }
  console.log(
    `[sync-openrouter] matchedHosts=${matchedHosts} updatedBasePrices=${updatedBasePrices} total=${models.length} dryRun=${dryRun}`
  );
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
