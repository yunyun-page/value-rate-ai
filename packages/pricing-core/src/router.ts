import type { Model, ModelHostPricing, OfficialPricing, PriceBasis, QuantizationType } from './schema.js';
import {
  calcAgentLoopCost,
  rateFromHostEndpoint,
  rateFromOfficialPricing,
  STANDARD_SUPPLY_WORKLOAD,
  type CoreCostOptions,
  type CoreWorkloadInput,
} from './cost.js';

export const VERIFIED_QUANTIZATIONS = new Set<QuantizationType>([
  'native',
  'bf16',
  'fp16',
  'fp8',
]);

export const LOW_PRECISION_QUANTIZATIONS = new Set<QuantizationType>([
  'fp4',
  'int4',
]);

export interface SelectEndpointOptions extends CoreCostOptions {
  priceBasis?: PriceBasis;
  includeFreeTier?: boolean;
  minTps?: number | null;
  allowProviders?: string[];
  blockProviders?: string[];
}

export interface SelectedEndpointResult {
  basis: PriceBasis;
  costUsd: number | null;
  officialCostUsd: number | null;
  endpoint: ModelHostPricing | null;
  providerLabel: string;
  routerLabel: 'official' | 'openrouter' | 'direct_serverless';
  platformFeePct: number;
  isQuantized: boolean;
  isZdr: boolean;
  isFreeTier: boolean;
  usedFallbackCachedRate: boolean;
  fallbackToOfficial: boolean;
  savingsPctVsOfficial: number | null;
  cliffTurnIndex: number | null;
  appliedLongContext: boolean;
}

export type RouterSelectableModel = Pick<Model, 'id' | 'provider'> & {
  officialPricing: Pick<OfficialPricing, 'inputPer1M' | 'outputPer1M' | 'cachedInputPer1M'> &
    Partial<OfficialPricing>;
} & Partial<Pick<Model, 'isReasoning' | 'hosts'>>;

function matchesProviderFilter(
  provider: string,
  allowProviders?: string[],
  blockProviders?: string[]
): boolean {
  const norm = provider.toLowerCase();
  if (blockProviders && blockProviders.length > 0) {
    if (blockProviders.some((p) => norm.includes(p.toLowerCase()))) return false;
  }
  if (allowProviders && allowProviders.length > 0) {
    return allowProviders.some((p) => norm.includes(p.toLowerCase()));
  }
  return true;
}

export function isVerifiedEndpoint(
  host: ModelHostPricing,
  options: Pick<SelectEndpointOptions, 'includeFreeTier' | 'minTps' | 'allowProviders' | 'blockProviders'> = {}
): boolean {
  if (!host.available) return false;
  if (host.isFreeTier && !options.includeFreeTier) return false;
  if (host.zdr !== true) return false;
  if (!host.quantization || !VERIFIED_QUANTIZATIONS.has(host.quantization)) return false;
  if (host.uptimePct != null && host.uptimePct < 99.0) return false;
  if (options.minTps != null && options.minTps > 0) {
    if (host.tps == null || host.tps < options.minTps) return false;
  }
  const providerName = host.provider ?? host.hostName;
  if (!matchesProviderFilter(providerName, options.allowProviders, options.blockProviders)) {
    return false;
  }
  return true;
}

/**
 * 워크로드와 가격 기준(official / router-min / router-verified)에 따라 최적 엔드포인트를 선택한다.
 */
export function selectBestEndpoint(
  model: RouterSelectableModel,
  workload: CoreWorkloadInput,
  options: SelectEndpointOptions = {}
): SelectedEndpointResult {
  const basis: PriceBasis = options.priceBasis ?? 'official';
  const officialRes = calcAgentLoopCost(
    rateFromOfficialPricing(model.officialPricing),
    workload,
    {
      ...options,
      includePlatformFee: false,
      isReasoning: model.isReasoning,
    }
  );

  const officialFallback: SelectedEndpointResult = {
    basis,
    costUsd: officialRes.costUsd,
    officialCostUsd: officialRes.costUsd,
    endpoint: null,
    providerLabel: model.provider,
    routerLabel: 'official',
    platformFeePct: 0,
    isQuantized: false,
    isZdr: true,
    isFreeTier: false,
    usedFallbackCachedRate: officialRes.usedFallbackCachedRate,
    fallbackToOfficial: basis !== 'official',
    savingsPctVsOfficial: null,
    cliffTurnIndex: officialRes.cliffTurnIndex,
    appliedLongContext: officialRes.appliedLongContext,
  };

  if (basis === 'official') {
    return { ...officialFallback, fallbackToOfficial: false };
  }

  const hosts = (model.hosts ?? []).filter((h) => h.available);
  const candidates = hosts.filter((host) => {
    if (host.isFreeTier && !options.includeFreeTier) return false;
    if (basis === 'router-verified') {
      return isVerifiedEndpoint(host, options);
    }
    const providerName = host.provider ?? host.hostName;
    if (!matchesProviderFilter(providerName, options.allowProviders, options.blockProviders)) {
      return false;
    }
    if (options.minTps != null && options.minTps > 0 && host.tps != null && host.tps < options.minTps) {
      return false;
    }
    return true;
  });

  let best: {
    host: ModelHostPricing;
    costUsd: number;
    platformFeePct: number;
    usedFallbackCachedRate: boolean;
    cliffTurnIndex: number | null;
    appliedLongContext: boolean;
  } | null = null;

  for (const host of candidates) {
    const rate = rateFromHostEndpoint(host);
    const res = calcAgentLoopCost(rate, workload, {
      ...options,
      isReasoning: model.isReasoning,
    });
    if (res.costUsd === null) continue;
    if (best === null || res.costUsd < best.costUsd) {
      best = {
        host,
        costUsd: res.costUsd,
        platformFeePct: options.includePlatformFee === false ? 0 : (rate.platformFeePct ?? 0),
        usedFallbackCachedRate: res.usedFallbackCachedRate,
        cliffTurnIndex: res.cliffTurnIndex ?? null,
        appliedLongContext: res.appliedLongContext === true,
      };
    }
  }

  if (!best) {
    return officialFallback;
  }

  // 공식 단가가 존재하고 공식 단가가 더 저렴하면 공식 단가 유지 (router-min에서도 실거래 최저가 반영)
  if (officialRes.costUsd !== null && officialRes.costUsd < best.costUsd && basis === 'router-verified') {
    return { ...officialFallback, fallbackToOfficial: false };
  }

  const quant = best.host.quantization ?? 'unknown';
  const savingsPct =
    officialRes.costUsd !== null && officialRes.costUsd > 0
      ? Math.round(((officialRes.costUsd - best.costUsd) / officialRes.costUsd) * 1000) / 10
      : null;

  return {
    basis,
    costUsd: best.costUsd,
    officialCostUsd: officialRes.costUsd,
    endpoint: best.host,
    providerLabel: best.host.provider ?? best.host.hostName,
    routerLabel: best.host.router ?? (best.host.hostId.startsWith('openrouter') ? 'openrouter' : 'direct_serverless'),
    platformFeePct: best.platformFeePct,
    isQuantized: LOW_PRECISION_QUANTIZATIONS.has(quant),
    isZdr: best.host.zdr === true,
    isFreeTier: best.host.isFreeTier === true,
    usedFallbackCachedRate: best.usedFallbackCachedRate,
    fallbackToOfficial: false,
    savingsPctVsOfficial: savingsPct,
    cliffTurnIndex: best.cliffTurnIndex,
    appliedLongContext: best.appliedLongContext,
  };
}

/**
 * 표준 공급 워크로드(1억 입력 · 캐시 97% · 입력:출력 100:1)에 대해
 * 롱컨텍스트 할증을 적용하지 않고 최적 공급 엔드포인트를 선택한다.
 */
export function selectBestSupplyEndpoint(
  model: RouterSelectableModel,
  options: SelectEndpointOptions = {}
): SelectedEndpointResult {
  return selectBestEndpoint(model, STANDARD_SUPPLY_WORKLOAD, {
    ...options,
    ignoreLongContext: true,
  });
}
