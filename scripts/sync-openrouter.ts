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
  type ModelHostPricing,
  type QuantizationType,
} from '../shared/schema';
import { buildCatalogProvenance } from '../shared/provenance';
import { mapWithConcurrency } from './concurrency';

const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
const OPENROUTER_ZDR_URL = 'https://openrouter.ai/api/v1/endpoints/zdr';
const MAX_SUB_HOSTS_PER_MODEL = 12;

interface OpenRouterPricing {
  prompt?: string | null;
  completion?: string | null;
  input_cache_read?: string | null;
  input_cache_write?: string | null;
  request?: string | null;
}

interface OpenRouterModel {
  id: string;
  name?: string;
  context_length?: number;
  pricing?: OpenRouterPricing;
}

interface OpenRouterEndpoint {
  name?: string;
  model_id?: string;
  provider_name?: string;
  tag?: string;
  quantization?: string | null;
  context_length?: number | null;
  status?: number;
  uptime_last_30m?: number | null;
  latency_last_30m?: number | { p50?: number | null } | null;
  throughput_last_30m?: number | { p50?: number | null } | null;
  pricing?: OpenRouterPricing;
}

function per1M(raw: string | null | undefined): number | null {
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 1_000_000 * 1e6) / 1e6;
}

function normalizeQuantization(raw: string | null | undefined, tagOrId = ''): QuantizationType {
  const s = `${raw ?? ''} ${tagOrId}`.toLowerCase();
  if (/mxfp4|fp4/.test(s)) return 'fp4';
  if (/int4/.test(s)) return 'int4';
  if (/fp8/.test(s)) return 'fp8';
  if (/int8/.test(s)) return 'int8';
  if (/bf16/.test(s)) return 'bf16';
  if (/fp16/.test(s)) return 'fp16';
  return 'unknown';
}

function slugifyHost(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'host';
}

function metricNumber(val: number | { p50?: number | null } | null | undefined): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return Math.round(val * 10) / 10;
  if (val && typeof val === 'object' && typeof val.p50 === 'number' && Number.isFinite(val.p50)) {
    return Math.round(val.p50 * 10) / 10;
  }
  return null;
}

function supplyScore100m(inRate: number | null, cacheRate: number | null, outRate: number | null): number {
  if (inRate === null || outRate === null) return Number.POSITIVE_INFINITY;
  const c = cacheRate ?? inRate;
  return 2 * inRate + 98 * c + outRate;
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

async function fetchZdrKeySet(): Promise<{ byTag: Set<string>; byProvider: Set<string> }> {
  const byTag = new Set<string>();
  const byProvider = new Set<string>();
  try {
    const res = await fetch(OPENROUTER_ZDR_URL, { signal: AbortSignal.timeout(12_000) });
    if (!res.ok) return { byTag, byProvider };
    const payload = (await res.json()) as { data?: OpenRouterEndpoint[] };
    for (const ep of payload.data ?? []) {
      const mid = (ep.model_id ?? '').toLowerCase();
      const prov = (ep.provider_name ?? '').toLowerCase();
      const tag = (ep.tag ?? '').toLowerCase();
      if (mid && prov) byProvider.add(`${mid}|${prov}`);
      if (mid && prov && tag) byTag.add(`${mid}|${prov}|${tag}`);
    }
  } catch {
    // ZDR lookup failure is isolated; continue with base catalog & endpoints
  }
  return { byTag, byProvider };
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const skipEndpoints = process.argv.includes('--skip-endpoints');
  const root = process.cwd();

  const [modelsRes, zdrSets] = await Promise.all([
    fetch(OPENROUTER_MODELS_URL, { signal: AbortSignal.timeout(15_000) }),
    skipEndpoints ? Promise.resolve({ byTag: new Set<string>(), byProvider: new Set<string>() }) : fetchZdrKeySet(),
  ]);
  if (!modelsRes.ok) {
    throw new Error(`OpenRouter fetch failed: HTTP ${modelsRes.status}`);
  }
  const payload = (await modelsRes.json()) as { data?: OpenRouterModel[] };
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
  let endpointModelsFetched = 0;
  let totalSubHosts = 0;

  const matchedPairs: Array<{ model: Model; match: OpenRouterModel }> = [];

  for (const model of models) {
    const candidates = [model.apiModelId, ...(aliasById.get(model.id)?.openrouter ?? [])];
    const match = candidates.map((id) => byId.get(id)).find(Boolean);
    if (!match) continue;
    matchedPairs.push({ model, match });

    const p = match.pricing ?? {};
    const inRate = per1M(p.prompt);
    const outRate = per1M(p.completion);
    const cacheRead = per1M(p.input_cache_read);
    const cacheWrite = per1M(p.input_cache_write);
    const perReq = p.request ? Number(p.request) : 0;
    const isFree = /:free$/i.test(match.id) || (inRate === 0 && outRate === 0 && perReq === 0);

    const existingNonOpenRouter = (model.hosts ?? []).filter(
      (h) => h.hostId !== 'openrouter' && !h.hostId.startsWith('openrouter-')
    );
    const baseEntry: ModelHostPricing = {
      hostId: 'openrouter',
      hostName: 'OpenRouter',
      hostType: 'gateway',
      available: true,
      router: 'openrouter',
      provider: 'OpenRouter',
      inputPer1M: inRate,
      cachedInputPer1M: cacheRead,
      ...(cacheWrite != null ? { cacheWriteInputPer1M: cacheWrite } : {}),
      outputPer1M: outRate,
      ...(perReq > 0 ? { perRequestFeeUsd: perReq } : {}),
      platformFeePct: isFree ? 0 : 5.5,
      zdr: false,
      quantization: normalizeQuantization(null, match.id),
      isFreeTier: isFree,
      contextWindow: match.context_length ?? model.contextWindow ?? undefined,
      provenanceTier: 'host-catalog',
      pricingSourceUrl: OPENROUTER_MODELS_URL,
      verifiedAt: nowIso,
    };
    model.hosts = [...existingNonOpenRouter, baseEntry];
    matchedHosts++;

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

  // 하위 공급사 엔드포인트 크롤링 (동시성 6, ZDR/양자화/가동률/TPS 수집)
  if (!skipEndpoints) {
    const endpointTargets = matchedPairs.filter(
      ({ model, match }) => model.status === 'active' && model.modality === 'text' && match.id.includes('/')
    );
    await mapWithConcurrency(endpointTargets, 6, async ({ model, match }) => {
      const epUrl = `https://openrouter.ai/api/v1/models/${match.id}/endpoints`;
      try {
        const res = await fetch(epUrl, { signal: AbortSignal.timeout(10_000) });
        if (!res.ok) return;
        const json = (await res.json()) as { data?: { endpoints?: OpenRouterEndpoint[] } };
        const eps = json.data?.endpoints ?? [];
        if (eps.length === 0) return;
        endpointModelsFetched++;

        const seenIds = new Set<string>();
        const subHosts: ModelHostPricing[] = [];

        for (const ep of eps) {
          if (ep.status != null && ep.status !== 0) continue;
          const provName = (ep.provider_name ?? '').trim();
          if (!provName) continue;
          const inR = per1M(ep.pricing?.prompt);
          const outR = per1M(ep.pricing?.completion);
          if (inR === null || outR === null) continue;
          const cacheR = per1M(ep.pricing?.input_cache_read);
          const cacheW = per1M(ep.pricing?.input_cache_write);
          const reqFee = ep.pricing?.request ? Number(ep.pricing.request) : 0;
          const quant = normalizeQuantization(ep.quantization, ep.tag ?? '');
          const isZdr =
            zdrSets.byTag.has(`${match.id.toLowerCase()}|${provName.toLowerCase()}|${(ep.tag ?? '').toLowerCase()}`) ||
            zdrSets.byProvider.has(`${match.id.toLowerCase()}|${provName.toLowerCase()}`);
          const isFreeEp = /:free$/i.test(match.id) || (inR === 0 && outR === 0 && reqFee === 0);
          const hostIdRaw = `openrouter-${slugifyHost(provName)}-${slugifyHost(ep.tag ?? quant)}`;
          const hostId = seenIds.has(hostIdRaw) ? `${hostIdRaw}-${subHosts.length}` : hostIdRaw;
          seenIds.add(hostId);

          const uptime = metricNumber(ep.uptime_last_30m);
          const tps = metricNumber(ep.throughput_last_30m);
          const ttft = metricNumber(ep.latency_last_30m);

          subHosts.push({
            hostId,
            hostName: `${provName} (OpenRouter)`,
            hostType: 'gateway',
            available: true,
            router: 'openrouter',
            provider: provName,
            inputPer1M: inR,
            cachedInputPer1M: cacheR,
            ...(cacheW != null ? { cacheWriteInputPer1M: cacheW } : {}),
            outputPer1M: outR,
            ...(reqFee > 0 ? { perRequestFeeUsd: reqFee } : {}),
            platformFeePct: isFreeEp ? 0 : 5.5,
            zdr: isZdr,
            quantization: quant,
            isFreeTier: isFreeEp,
            ...(uptime != null ? { uptimePct: Math.min(100, Math.max(0, uptime)) } : {}),
            ...(tps != null && tps >= 0 ? { tps } : {}),
            ...(ttft != null && ttft >= 0 ? { ttftMs: ttft } : {}),
            ...(ep.context_length != null && ep.context_length > 0 ? { contextWindow: ep.context_length } : {}),
            provenanceTier: 'host-catalog',
            pricingSourceUrl: epUrl,
            verifiedAt: nowIso,
          });
        }

        subHosts.sort((a, b) => {
          const sa = supplyScore100m(a.inputPer1M, a.cachedInputPer1M, a.outputPer1M);
          const sb = supplyScore100m(b.inputPer1M, b.cachedInputPer1M, b.outputPer1M);
          if (sa !== sb) return sa - sb;
          return (b.zdr ? 1 : 0) - (a.zdr ? 1 : 0);
        });

        const selected = subHosts.slice(0, MAX_SUB_HOSTS_PER_MODEL);
        if (selected.length > 0) {
          model.hosts = [...(model.hosts ?? []), ...selected];
          totalSubHosts += selected.length;
        }
      } catch {
        // 개별 엔드포인트 실패는 격리
      }
    });
  }

  if (!dryRun) {
    writeFileSync(modelsPath, `${JSON.stringify(models, null, 2)}\n`, 'utf8');
  }
  console.log(
    `[sync-openrouter] matchedHosts=${matchedHosts} updatedBasePrices=${updatedBasePrices} endpointModels=${endpointModelsFetched} subHosts=${totalSubHosts} zdrEntries=${zdrSets.byProvider.size} dryRun=${dryRun}`
  );
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
