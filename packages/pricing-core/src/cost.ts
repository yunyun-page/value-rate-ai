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
  cacheHitRate: 0.97,
  inputTokens: 3_000_000,
  cachedInputTokens: 97_000_000,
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
 * 표준 공급 워크로드(1억 입력 · 캐시 97% · 입력:출력 100:1)의 공급 단가(USD)를 계산한다.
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

export type ValueFormulaMode = 'score3-cost-time' | 'score2-cost';

/**
 * 가성비 지수:
 * - formula === 'score2-cost': Value = Score^2 / sqrt(Cost) (속도 미반영)
 * - formula === 'score3-cost-time' (기본):
 *   - timeMinutes가 주어지면: Value = Score^3 / (sqrt(Cost) * Time^0.25)
 *   - timeMinutes 미지정 시(1억 공급 단가 등 시간 축이 없는 비교): Value = Score^3 / sqrt(Cost)
 * 높을수록 지능·비용(·속도) 종합 효율이 우수하다.
 */
export function calcValueIndex(
  intelligenceIndex: number | null,
  costUsd: number | null,
  timeMinutes?: number | null,
  formula: ValueFormulaMode = 'score3-cost-time'
): number | null {
  if (
    intelligenceIndex === null ||
    costUsd === null ||
    !Number.isFinite(intelligenceIndex) ||
    !Number.isFinite(costUsd) ||
    intelligenceIndex <= 0 ||
    costUsd <= 0
  ) {
    return null;
  }
  if (formula === 'score2-cost') {
    return (intelligenceIndex ** 2) / Math.sqrt(costUsd);
  }
  const base = (intelligenceIndex ** 3) / Math.sqrt(costUsd);
  if (timeMinutes === undefined || timeMinutes === null) {
    return base;
  }
  if (!Number.isFinite(timeMinutes) || timeMinutes <= 0) {
    return null;
  }
  return base / (timeMinutes ** 0.25);
}

export interface EmpiricalTaskPriceInput {
  taskCostUsd: number | null;
  aaInputPer1M?: number | null;
  aaCachedInputPer1M?: number | null;
  aaOutputPer1M?: number | null;
}

export interface LiveTokenRatesInput {
  inputPer1M: number | null;
  cachedInputPer1M?: number | null;
  outputPer1M: number | null;
}

export interface RepricedEmpiricalTaskCost {
  taskCostUsd: number;
  rawAaTaskCostUsd: number;
  priceRatio: number;
  repriced: boolean;
}

/**
 * Artificial Analysis 실측 작업당 비용(taskCostUsd)에 최신 API 단가를 대입해 비례 재산정한다.
 * - 캐시 단가가 AA/최신 양쪽에 모두 있으면 (3×in + 97×cache + 1×out) 비중으로 비율 산출
 * - 그 외에는 (3×in + 1×out) 비중으로 비율 산출
 * - AA 기준 단가가 미공개이면 원시 비용을 유지하고 repriced: false 반환
 */
export function repriceEmpiricalTaskCost(
  empirical: EmpiricalTaskPriceInput | null | undefined,
  liveRates: LiveTokenRatesInput,
  options: { includePlatformFee?: boolean } = {}
): RepricedEmpiricalTaskCost | null {
  if (
    !empirical ||
    empirical.taskCostUsd === null ||
    !Number.isFinite(empirical.taskCostUsd) ||
    empirical.taskCostUsd < 0
  ) {
    return null;
  }

  const rawAaTaskCostUsd = empirical.taskCostUsd;
  const feeMult = options.includePlatformFee ? 1.055 : 1;
  const aaIn = empirical.aaInputPer1M ?? null;
  const aaOut = empirical.aaOutputPer1M ?? null;
  const aaCache = empirical.aaCachedInputPer1M ?? null;
  const liveIn = liveRates.inputPer1M;
  const liveOut = liveRates.outputPer1M;
  const liveCache = liveRates.cachedInputPer1M ?? null;

  if (
    aaIn !== null &&
    aaOut !== null &&
    liveIn !== null &&
    liveOut !== null &&
    Number.isFinite(aaIn) &&
    Number.isFinite(aaOut) &&
    Number.isFinite(liveIn) &&
    Number.isFinite(liveOut)
  ) {
    const useCacheBasis =
      aaCache !== null &&
      liveCache !== null &&
      Number.isFinite(aaCache) &&
      Number.isFinite(liveCache);
    const aaBasis = useCacheBasis
      ? 3 * aaIn + 97 * aaCache + 1 * aaOut
      : 3 * aaIn + 1 * aaOut;
    const liveBasis = useCacheBasis
      ? 3 * liveIn + 97 * liveCache + 1 * liveOut
      : 3 * liveIn + 1 * liveOut;
    if (aaBasis > 0) {
      const priceRatio = liveBasis / aaBasis;
      return {
        taskCostUsd: rawAaTaskCostUsd * priceRatio * feeMult,
        rawAaTaskCostUsd,
        priceRatio,
        repriced: true,
      };
    }
  }

  return {
    taskCostUsd: rawAaTaskCostUsd * feeMult,
    rawAaTaskCostUsd,
    priceRatio: 1,
    repriced: false,
  };
}
