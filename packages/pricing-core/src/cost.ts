import type { ModelHostPricing, OfficialPricing } from './schema.js';

export interface CoreWorkloadInput {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  cacheWriteTokens?: number;
  reasoningTokenMultiplier?: number;
  turnsPerRun?: number;
  contextGrowthPerTurn?: number;
}

export interface CoreCostRate {
  inputPer1M: number | null;
  outputPer1M: number | null;
  cachedInputPer1M?: number | null;
  cacheWriteInputPer1M?: number | null;
  perRequestFeeUsd?: number;
  platformFeePct?: number;
  batchDiscountPercent?: number | null;
  offPeakDiscountPercent?: number | null;
  longContextThreshold?: number | null;
  longContextInputPer1M?: number | null;
  longContextCachedInputPer1M?: number | null;
  longContextCacheWriteInputPer1M?: number | null;
  longContextOutputPer1M?: number | null;
}

export const STANDARD_SUPPLY_WORKLOAD = {
  totalInputTokens: 100_000_000,
  cacheHitRate: 0.98,
  inputTokens: 2_000_000,
  cachedInputTokens: 98_000_000,
  outputTokens: 1_000_000,
  outputToInputRatio: 0.01,
} as const;

export interface CoreCostOptions {
  useBatchDiscount?: boolean;
  useOffPeakDiscount?: boolean;
  includePlatformFee?: boolean;
  overridePlatformFeePct?: number;
  isReasoning?: boolean;
  ignoreLongContext?: boolean;
}

export interface CoreTaskCostResult {
  costUsd: number | null;
  baseCostUsd: number | null;
  platformFeeUsd: number;
  appliedDiscountPct: number;
  usedFallbackCachedRate: boolean;
  effectiveOutputTokens: number;
}

export interface CoreAgentLoopResult extends CoreTaskCostResult {
  turns: number;
  peakTurnPromptTokens: number;
  appliedLongContext: boolean;
  cliffTurnIndex: number | null;
}

export function rateFromOfficialPricing(
  pricing: Pick<OfficialPricing, 'inputPer1M' | 'outputPer1M' | 'cachedInputPer1M'> &
    Partial<
      Pick<
        OfficialPricing,
        | 'cacheWriteInputPer1M'
        | 'batchDiscountPercent'
        | 'longContextThreshold'
        | 'longContextInputPer1M'
        | 'longContextCachedInputPer1M'
        | 'longContextCacheWriteInputPer1M'
        | 'longContextOutputPer1M'
        | 'offPeakPricing'
      >
    >
): CoreCostRate {
  return {
    inputPer1M: pricing.inputPer1M,
    outputPer1M: pricing.outputPer1M,
    cachedInputPer1M: pricing.cachedInputPer1M,
    cacheWriteInputPer1M: pricing.cacheWriteInputPer1M ?? null,
    perRequestFeeUsd: 0,
    platformFeePct: 0,
    batchDiscountPercent: pricing.batchDiscountPercent ?? null,
    offPeakDiscountPercent: pricing.offPeakPricing?.discountPercent ?? null,
    longContextThreshold: pricing.longContextThreshold ?? null,
    longContextInputPer1M: pricing.longContextInputPer1M ?? null,
    longContextCachedInputPer1M: pricing.longContextCachedInputPer1M ?? null,
    longContextCacheWriteInputPer1M: pricing.longContextCacheWriteInputPer1M ?? null,
    longContextOutputPer1M: pricing.longContextOutputPer1M ?? null,
  };
}

export function rateFromHostEndpoint(
  host: Pick<
    ModelHostPricing,
    | 'inputPer1M'
    | 'outputPer1M'
    | 'cachedInputPer1M'
    | 'cacheWriteInputPer1M'
    | 'perRequestFeeUsd'
    | 'platformFeePct'
    | 'hostId'
    | 'router'
  >
): CoreCostRate {
  const defaultFee = host.router === 'openrouter' || host.hostId.startsWith('openrouter') ? 5.5 : 0;
  return {
    inputPer1M: host.inputPer1M,
    outputPer1M: host.outputPer1M,
    cachedInputPer1M: host.cachedInputPer1M,
    cacheWriteInputPer1M: host.cacheWriteInputPer1M ?? null,
    perRequestFeeUsd: host.perRequestFeeUsd ?? 0,
    platformFeePct: host.platformFeePct ?? defaultFee,
  };
}

/**
 * 단일 작업(1회) 비용을 계산한다.
 * - 캐시 단가 미지원(null/undefined) 시 inputPer1M으로 대체 (캐시 미지원 역전 방지)
 * - 요청당 고정 과금(perRequestFeeUsd) 합산
 * - Off-Peak와 Batch 할인은 중복 적용하지 않음 (Off-Peak 우선)
 * - 플랫폼 수수료(includePlatformFee !== false) 적용
 */
export function calcTaskCost(
  rate: CoreCostRate,
  workload: CoreWorkloadInput,
  options: CoreCostOptions = {}
): CoreTaskCostResult {
  const inputRate = rate.inputPer1M;
  const outputRate = rate.outputPer1M;
  const mult =
    options.isReasoning === false
      ? 1
      : Math.max(1, Number.isFinite(workload.reasoningTokenMultiplier ?? 1) ? (workload.reasoningTokenMultiplier ?? 1) : 1);
  const effectiveOutputTokens = Math.max(0, workload.outputTokens) * mult;

  if (inputRate === null || outputRate === null) {
    return {
      costUsd: null,
      baseCostUsd: null,
      platformFeeUsd: 0,
      appliedDiscountPct: 0,
      usedFallbackCachedRate: false,
      effectiveOutputTokens,
    };
  }

  const uncachedIn = Math.max(0, workload.inputTokens);
  const cachedIn = Math.max(0, workload.cachedInputTokens);
  const cacheWrite = Math.max(0, workload.cacheWriteTokens ?? 0);

  const usedFallbackCachedRate = rate.cachedInputPer1M == null;
  const cachedRate = usedFallbackCachedRate ? inputRate : (rate.cachedInputPer1M as number);
  const cacheWriteRate = rate.cacheWriteInputPer1M ?? inputRate;
  const perReq = Math.max(0, rate.perRequestFeeUsd ?? 0);

  const rawTokenCost =
    (uncachedIn * inputRate +
      cachedIn * cachedRate +
      cacheWrite * cacheWriteRate +
      effectiveOutputTokens * outputRate) /
    1_000_000;

  let appliedDiscountPct = 0;
  if (options.useOffPeakDiscount && rate.offPeakDiscountPercent != null && rate.offPeakDiscountPercent > 0) {
    appliedDiscountPct = Math.min(100, rate.offPeakDiscountPercent);
  } else if (options.useBatchDiscount && rate.batchDiscountPercent != null && rate.batchDiscountPercent > 0) {
    appliedDiscountPct = Math.min(100, rate.batchDiscountPercent);
  }

  const discounted = (rawTokenCost + perReq) * (1 - appliedDiscountPct / 100);
  const includeFee = options.includePlatformFee !== false;
  const feePct = includeFee ? Math.max(0, options.overridePlatformFeePct ?? rate.platformFeePct ?? 0) : 0;
  const platformFeeUsd = discounted * (feePct / 100);

  return {
    costUsd: discounted + platformFeeUsd,
    baseCostUsd: discounted,
    platformFeeUsd,
    appliedDiscountPct,
    usedFallbackCachedRate,
    effectiveOutputTokens,
  };
}

/**
 * 멀티턴 에이전트 루프 비용과 롱컨텍스트 가격 절벽(cliffTurnIndex, 1-based)을 계산한다.
 */
export function calcAgentLoopCost(
  rate: CoreCostRate,
  workload: CoreWorkloadInput,
  options: CoreCostOptions = {}
): CoreAgentLoopResult {
  const turns = Math.max(1, Math.floor(workload.turnsPerRun ?? 1));
  const growth = Math.max(0, Math.floor(workload.contextGrowthPerTurn ?? 0));
  const baseIn = Math.max(0, workload.inputTokens);
  const cachedIn = Math.max(0, workload.cachedInputTokens);
  const cacheWrite = Math.max(0, workload.cacheWriteTokens ?? 0);
  const threshold = rate.longContextThreshold ?? null;

  let totalCost = 0;
  let totalBase = 0;
  let totalFee = 0;
  let peakTurnPromptTokens = 0;
  let appliedLongContext = false;
  let cliffTurnIndex: number | null = null;
  let usedFallbackCachedRate = false;
  let appliedDiscountPct = 0;
  let effectiveOutputTokens = 0;

  for (let t = 0; t < turns; t++) {
    const turnIn = baseIn + t * growth;
    const turnPrompt = turnIn + cachedIn + cacheWrite;
    if (turnPrompt > peakTurnPromptTokens) peakTurnPromptTokens = turnPrompt;

    const exceeds = !options.ignoreLongContext && threshold !== null && turnPrompt > threshold;
    if (exceeds && cliffTurnIndex === null) {
      cliffTurnIndex = t + 1;
    }

    const turnRate: CoreCostRate =
      exceeds && rate.longContextInputPer1M != null && rate.longContextOutputPer1M != null
        ? {
            ...rate,
            inputPer1M: rate.longContextInputPer1M,
            cachedInputPer1M: rate.longContextCachedInputPer1M ?? rate.longContextInputPer1M,
            cacheWriteInputPer1M: rate.longContextCacheWriteInputPer1M ?? rate.longContextInputPer1M,
            outputPer1M: rate.longContextOutputPer1M,
          }
        : rate;

    if (exceeds && rate.longContextInputPer1M != null && rate.longContextOutputPer1M != null) {
      appliedLongContext = true;
    }

    const res = calcTaskCost(
      turnRate,
      {
        inputTokens: turnIn,
        cachedInputTokens: cachedIn,
        outputTokens: workload.outputTokens,
        cacheWriteTokens: cacheWrite,
        reasoningTokenMultiplier: workload.reasoningTokenMultiplier,
      },
      options
    );
    if (res.costUsd === null || res.baseCostUsd === null) {
      return {
        costUsd: null,
        baseCostUsd: null,
        platformFeeUsd: 0,
        appliedDiscountPct: 0,
        usedFallbackCachedRate: false,
        effectiveOutputTokens: res.effectiveOutputTokens,
        turns,
        peakTurnPromptTokens,
        appliedLongContext,
        cliffTurnIndex,
      };
    }

    totalCost += res.costUsd;
    totalBase += res.baseCostUsd;
    totalFee += res.platformFeeUsd;
    usedFallbackCachedRate = usedFallbackCachedRate || res.usedFallbackCachedRate;
    appliedDiscountPct = Math.max(appliedDiscountPct, res.appliedDiscountPct);
    effectiveOutputTokens = res.effectiveOutputTokens;
  }

  return {
    costUsd: totalCost,
    baseCostUsd: totalBase,
    platformFeeUsd: totalFee,
    appliedDiscountPct,
    usedFallbackCachedRate,
    effectiveOutputTokens,
    turns,
    peakTurnPromptTokens,
    appliedLongContext,
    cliffTurnIndex,
  };
}

/**
 * 표준 공급 워크로드(1억 입력 · 캐시 98% · 입출력 1:100)의 공급 단가(USD)를 계산한다.
 */
export function calcStandardSupplyCost(
  rate: CoreCostRate,
  options: CoreCostOptions = {}
): CoreTaskCostResult {
  return calcTaskCost(rate, STANDARD_SUPPLY_WORKLOAD, options);
}

/**
 * 지능 인덱스 당 공급 단가(USD/pt)를 계산한다.
 * 낮을수록 가격 대비 지능 효율이 우수하다.
 */
export function calcSupplyCostPerIntelligence(
  supplyCostUsd: number | null,
  intelligenceIndex: number | null
): number | null {
  if (
    supplyCostUsd === null ||
    intelligenceIndex === null ||
    !Number.isFinite(supplyCostUsd) ||
    !Number.isFinite(intelligenceIndex) ||
    supplyCostUsd < 0 ||
    intelligenceIndex <= 0
  ) {
    return null;
  }
  return supplyCostUsd / intelligenceIndex;
}
