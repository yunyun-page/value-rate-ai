import type {
  Model as ModelT,
  ModelBenchmarks,
  ModelModality,
  NativePricingUnit,
  OffPeakScheduleWindow,
  OfficialPricing,
  TaskPreset,
} from './types.js';

export type PricedModel = {
  isReasoning?: boolean;
  officialPricing: Pick<OfficialPricing, 'inputPer1M' | 'cachedInputPer1M' | 'outputPer1M'> &
    Partial<
      Pick<
        OfficialPricing,
        | 'cacheWriteInputPer1M'
        | 'longContextThreshold'
        | 'longContextInputPer1M'
        | 'longContextCachedInputPer1M'
        | 'longContextCacheWriteInputPer1M'
        | 'longContextOutputPer1M'
        | 'batchDiscountPercent'
        | 'nativePricing'
        | 'offPeakPricing'
        | 'serviceTiers'
        | 'cacheWriteByTtl'
        | 'cacheStoragePerHourUsd'
      >
    >;
};

export type BatchPricedModel = PricedModel;

export type PresetPricedModel = Pick<ModelT, 'modality'> & PricedModel;

export type PresetCostInput = Pick<
  TaskPreset,
  | 'modality'
  | 'inputTokens'
  | 'cachedInputTokens'
  | 'outputTokens'
  | 'turnsPerRun'
  | 'contextGrowthPerTurn'
  | 'cacheWriteTokens'
  | 'reasoningTokenMultiplier'
  | 'audioMinutes'
  | 'imageCount'
  | 'videoSeconds'
>;

export type BenchmarkedModel = Pick<ModelT, 'modality'> & {
  benchmarks: Pick<ModelBenchmarks, 'general' | 'coding' | 'reasoning'>;
};

export type ValueRateModel = PresetPricedModel & BenchmarkedModel;

export type ValueRatePreset = Pick<TaskPreset, 'id'> & PresetCostInput;

/**
 * 작업 1회당 가성비(Cost per Task) 계산 유틸
 *
 * 공식:
 * Cost per Task = (inputTokens * inputPer1M + cachedInputTokens * cachedInputPer1M + outputTokens * outputPer1M) / 1_000_000
 * 캐시 단가(cachedInputPer1M)를 지원하지 않는 모델은 캐시 입력분도 inputPer1M으로 과금한다.
 * 공식 단가가 하나라도 null(미공개)이면 null을 반환하며 UI에서는 미공개로 표기한다 (추측 금지).
 */

export type ExecutionMode = 'standard' | 'batch';
export type PricingWindow = 'standard' | 'peak' | 'off-peak';
export type BillingPeriod = 'monthly' | 'annual';

export interface TaskCostInput {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  cacheWriteTokens?: number;
  cacheTtl?: string;
  turnsPerRun?: number;
  contextGrowthPerTurn?: number;
  reasoningTokenMultiplier?: number;
}

export interface TaskCostOptions {
  executionMode?: ExecutionMode;
  pricingWindow?: PricingWindow;
  promptContextTokens?: number | null;
  serviceTier?: string | null;
}

export interface ResolvedTaskCost {
  costPerTask: number | null;
  appliedLongContext: boolean;
  cliffTurnIndex: number | null;
  longContextRatesUndisclosed: boolean;
  cacheWriteRatesUndisclosed: boolean;
  appliedBatchDiscountPercent: number | null;
  appliedOffPeak: boolean;
  appliedOffPeakDiscountPercent: number | null;
  appliedServiceTier: string | null;
  appliedCacheTtl: string | null;
}

/**
 * 구조화된 UTC 스케줄 규칙(scheduleUtc)과 기준 시각(date)으로 현재 오프피크 할인 구간 여부를 판정한다.
 * startMinuteUtc > endMinuteUtc인 경우 자정 넘김(wrap-around) 구간으로 처리한다.
 */
export function isOffPeakWindowActive(
  scheduleUtc: readonly OffPeakScheduleWindow[] | null | undefined,
  date: Date = new Date()
): boolean {
  if (!scheduleUtc || scheduleUtc.length === 0) return false;
  const day = date.getUTCDay();
  const minuteOfDay = date.getUTCHours() * 60 + date.getUTCMinutes();
  for (const win of scheduleUtc) {
    if (!win.daysOfWeek.includes(day)) continue;
    if (win.startMinuteUtc < win.endMinuteUtc) {
      if (minuteOfDay >= win.startMinuteUtc && minuteOfDay < win.endMinuteUtc) {
        return true;
      }
    } else if (win.startMinuteUtc > win.endMinuteUtc) {
      if (minuteOfDay >= win.startMinuteUtc || minuteOfDay < win.endMinuteUtc) {
        return true;
      }
    }
  }
  return false;
}

export interface ModelTokenLimitCheck {
  exceedsContextWindow: boolean;
  exceedsMaxOutput: boolean;
}

export function checkModelTokenLimits(
  model: Pick<ModelT, 'contextWindow' | 'maxOutputTokens'> & Partial<Pick<ModelT, 'isReasoning'>>,
  task: TaskCostInput,
  preset?: Pick<TaskPreset, 'modality'>
): ModelTokenLimitCheck {
  if (preset && preset.modality !== 'text') {
    return { exceedsContextWindow: false, exceedsMaxOutput: false };
  }
  const turns = Math.max(1, Math.floor(task.turnsPerRun ?? 1));
  const growth = Math.max(0, Math.floor(task.contextGrowthPerTurn ?? 0));
  const cacheWriteTokens = Math.max(0, Math.floor(task.cacheWriteTokens ?? 0));
  const reasoningMult =
    model.isReasoning &&
    task.reasoningTokenMultiplier !== undefined &&
    Number.isFinite(task.reasoningTokenMultiplier)
      ? Math.max(1, task.reasoningTokenMultiplier)
      : 1;
  const effectiveOutputTokens = task.outputTokens * reasoningMult;
  const peakPromptTokens =
    task.inputTokens + task.cachedInputTokens + cacheWriteTokens + (turns - 1) * growth;
  const peakTotalTokens = peakPromptTokens + effectiveOutputTokens;
  const exceedsContextWindow =
    model.contextWindow !== null && peakTotalTokens > model.contextWindow;
  const exceedsMaxOutput =
    model.maxOutputTokens !== null && effectiveOutputTokens > model.maxOutputTokens;
  return { exceedsContextWindow, exceedsMaxOutput };
}

export function isModelFeasibleForTask(
  model: Pick<ModelT, 'contextWindow' | 'maxOutputTokens'> & Partial<Pick<ModelT, 'isReasoning'>>,
  task: TaskCostInput,
  preset?: Pick<TaskPreset, 'modality'>
): boolean {
  const limits = checkModelTokenLimits(model, task, preset);
  return !limits.exceedsContextWindow && !limits.exceedsMaxOutput;
}

/**
 * 멀티턴 에이전트 루프의 총 명목 토큰 수(또는 추론 배수 반영 토큰 수)를 계산한다.
 * 단일 턴 기본값(turnsPerRun=1, contextGrowthPerTurn=0, cacheWriteTokens=0, reasoningTokenMultiplier=1)에서는
 * 기존 inputTokens + cachedInputTokens + outputTokens와 동일하다.
 */
export function effectiveTaskTotalTokens(
  task: TaskCostInput,
  isReasoning = false
): number {
  const turns = Math.max(1, Math.floor(task.turnsPerRun ?? 1));
  const growth = Math.max(0, Math.floor(task.contextGrowthPerTurn ?? 0));
  const cacheWrite = Math.max(0, Math.floor(task.cacheWriteTokens ?? 0));
  const mult =
    isReasoning &&
    task.reasoningTokenMultiplier !== undefined &&
    Number.isFinite(task.reasoningTokenMultiplier)
      ? Math.max(1, task.reasoningTokenMultiplier)
      : 1;
  const effectiveOut = task.outputTokens * mult;
  const baseTurn = task.inputTokens + task.cachedInputTokens + cacheWrite + effectiveOut;
  const growthSum = growth * ((turns * (turns - 1)) / 2);
  return turns * baseTurn + growthSum;
}

/**
 * 프리셋이 대상으로 하는 모델 모달리티.
 * 모든 프리셋은 단일 명시 모달리티에만 매핑되며 서로 다른 모달리티를 혼합하지 않는다.
 */
export function allowedModalitiesForPreset(
  preset: Pick<TaskPreset, 'modality'>
): ModelModality[] {
  return [preset.modality];
}

export function isModalityCompatible(
  model: Pick<ModelT, 'modality'>,
  preset: Pick<TaskPreset, 'modality'>
): boolean {
  return allowedModalitiesForPreset(preset).includes(model.modality);
}

export function expectedNativeUnitForModality(
  modality: ModelModality
): NativePricingUnit {
  switch (modality) {
    case 'text':
      return 'per_1m_tokens';
    case 'audio':
      return 'per_audio_minute';
    case 'image':
      return 'per_image';
    case 'video':
      return 'per_video_second';
  }
}

export function effectiveCachedInputRate(
  model: { officialPricing: Pick<OfficialPricing, 'inputPer1M' | 'cachedInputPer1M'> }
): number | null {
  const official = model.officialPricing;
  if (official.inputPer1M === null) return null;
  return official.cachedInputPer1M ?? official.inputPer1M;
}

/**
 * 작업 1회당 비용을 실행 모드(표준/배치), 멀티턴 컨텍스트 누적(turnsPerRun·contextGrowthPerTurn),
 * 캐시 쓰기(cacheWriteTokens), 추론 토큰 배수(isReasoning && reasoningTokenMultiplier),
 * 그리고 턴별 프롬프트 컨텍스트 길이(장문 할증 구간)까지 반영해 산출한다.
 * - 장문 할증 기준을 초과했으나 초과 단가가 미공개(null)이면 기본 단가로 계산하고 longContextRatesUndisclosed=true로 표시한다.
 * - cacheWriteTokens > 0이나 캐시 쓰기 단가가 미공개(null)이면 할증을 임의로 지어내지 않고
 *   입력 단가(inputPer1M / longContextInputPer1M)로 하한 계산하되 cacheWriteRatesUndisclosed=true로 표시한다.
 */
export function resolveTaskCost(
  model: PricedModel,
  task: TaskCostInput,
  options: TaskCostOptions = {}
): ResolvedTaskCost {
  const p = model.officialPricing;
  const turns = Math.max(1, Math.floor(task.turnsPerRun ?? 1));
  const growth = Math.max(0, Math.floor(task.contextGrowthPerTurn ?? 0));
  const cacheWriteTokens = Math.max(0, Math.floor(task.cacheWriteTokens ?? 0));
  const reasoningMult =
    model.isReasoning &&
    task.reasoningTokenMultiplier !== undefined &&
    Number.isFinite(task.reasoningTokenMultiplier)
      ? Math.max(1, task.reasoningTokenMultiplier)
      : 1;
  const effectiveOutputTokens = task.outputTokens * reasoningMult;

  const basePromptTokens =
    options.promptContextTokens !== undefined && options.promptContextTokens !== null
      ? options.promptContextTokens
      : task.inputTokens + task.cachedInputTokens + cacheWriteTokens;

  const requestedServiceTier = options.serviceTier ?? null;
  const tierEntry = requestedServiceTier
    ? (p.serviceTiers?.find((entry) => entry.tier === requestedServiceTier) ?? null)
    : null;

  const baseInputRate = tierEntry ? tierEntry.inputPer1M : p.inputPer1M;
  const baseCachedRate = tierEntry
    ? (tierEntry.cachedInputPer1M ?? tierEntry.inputPer1M)
    : effectiveCachedInputRate(model);
  const baseOutputRate = tierEntry ? tierEntry.outputPer1M : p.outputPer1M;

  const cacheTtl = task.cacheTtl ?? null;
  const ttlWriteRate = cacheTtl
    ? (p.cacheWriteByTtl?.find((entry) => entry.ttl === cacheTtl)?.pricePer1M ?? null)
    : null;
  const configuredCacheWriteRate = ttlWriteRate ?? p.cacheWriteInputPer1M ?? null;

  let appliedLongContext = false;
  let cliffTurnIndex: number | null = null;
  let longContextRatesUndisclosed = false;
  let cacheWriteRatesUndisclosed = false;
  let appliedOffPeak = false;
  let appliedOffPeakDiscountPercent: number | null = null;
  let totalCost = 0;
  let peakTotalCost = 0;

  const offPeak = p.offPeakPricing ?? null;
  const hasOffPeakRate =
    offPeak !== null &&
    (offPeak.inputPer1M !== null ||
      offPeak.outputPer1M !== null ||
      offPeak.cachedInputPer1M !== null);

  for (let turn = 0; turn < turns; turn++) {
    const turnGrowth = turn * growth;
    const turnPromptTokens = basePromptTokens + turnGrowth;
    const exceedsThreshold =
      p.longContextThreshold != null && turnPromptTokens > p.longContextThreshold;

    let inputRate: number | null = baseInputRate;
    let cachedRate: number | null = baseCachedRate;
    let cacheWriteRate: number | null = configuredCacheWriteRate ?? baseInputRate;
    let outputRate: number | null = baseOutputRate;
    let turnAppliedOffPeak = false;

    if (exceedsThreshold) {
      if (cliffTurnIndex === null) {
        cliffTurnIndex = turn + 1;
      }
      if (p.longContextInputPer1M != null && p.longContextOutputPer1M != null) {
        inputRate = p.longContextInputPer1M;
        cachedRate = p.longContextCachedInputPer1M ?? p.longContextInputPer1M;
        outputRate = p.longContextOutputPer1M;
        appliedLongContext = true;
        if (p.longContextCacheWriteInputPer1M != null) {
          cacheWriteRate = p.longContextCacheWriteInputPer1M;
        } else {
          cacheWriteRate = p.longContextInputPer1M;
          if (cacheWriteTokens > 0) {
            cacheWriteRatesUndisclosed = true;
          }
        }
      } else {
        longContextRatesUndisclosed = true;
        if (cacheWriteTokens > 0 && configuredCacheWriteRate == null) {
          cacheWriteRatesUndisclosed = true;
        }
      }
    } else if (options.pricingWindow === 'off-peak' && hasOffPeakRate && offPeak) {
      inputRate = offPeak.inputPer1M ?? p.inputPer1M;
      outputRate = offPeak.outputPer1M ?? p.outputPer1M;
      if (inputRate !== null) {
        if (offPeak.cachedInputPer1M !== null) {
          cachedRate = offPeak.cachedInputPer1M;
        } else if (p.cachedInputPer1M !== null) {
          cachedRate = Math.min(p.cachedInputPer1M, inputRate);
        } else {
          cachedRate = inputRate;
        }
        cacheWriteRate = configuredCacheWriteRate ?? inputRate;
      } else {
        cachedRate = null;
        cacheWriteRate = null;
      }
      if (cacheWriteTokens > 0 && configuredCacheWriteRate == null) {
        cacheWriteRatesUndisclosed = true;
      }
      appliedOffPeak = true;
      turnAppliedOffPeak = true;
    } else if (cacheWriteTokens > 0 && configuredCacheWriteRate == null) {
      cacheWriteRatesUndisclosed = true;
    }

    if (inputRate === null || outputRate === null || cachedRate === null || cacheWriteRate === null) {
      return {
        costPerTask: null,
        appliedLongContext,
        cliffTurnIndex,
        longContextRatesUndisclosed,
        cacheWriteRatesUndisclosed,
        appliedBatchDiscountPercent: null,
        appliedOffPeak: false,
        appliedOffPeakDiscountPercent: null,
        appliedServiceTier: tierEntry ? tierEntry.tier : null,
        appliedCacheTtl: ttlWriteRate !== null ? cacheTtl : null,
      };
    }

    const turnInputTokens = task.inputTokens + turnGrowth;
    const inputUsd = turnInputTokens * inputRate;
    const cachedUsd = task.cachedInputTokens * cachedRate;
    const cacheWriteUsd = cacheWriteTokens * cacheWriteRate;
    const outputUsd = effectiveOutputTokens * outputRate;
    totalCost += (inputUsd + cachedUsd + cacheWriteUsd + outputUsd) / 1_000_000;

    if (turnAppliedOffPeak && baseInputRate !== null && baseOutputRate !== null) {
      const peakCached = baseCachedRate ?? baseInputRate;
      const peakCacheWrite = configuredCacheWriteRate ?? baseInputRate;
      peakTotalCost +=
        (turnInputTokens * baseInputRate +
          task.cachedInputTokens * peakCached +
          cacheWriteTokens * peakCacheWrite +
          effectiveOutputTokens * baseOutputRate) /
        1_000_000;
    }
  }

  let cost = totalCost;
  if (appliedOffPeak && offPeak) {
    if (offPeak.discountPercent !== null) {
      appliedOffPeakDiscountPercent = offPeak.discountPercent;
    } else if (peakTotalCost > 0) {
      appliedOffPeakDiscountPercent =
        Math.round(((peakTotalCost - cost) / peakTotalCost) * 1000) / 10;
    }
  }
  let appliedBatchDiscountPercent: number | null = null;
  // 배치 할인과 오프피크 할인은 제조사 공식 문서에서 중복 적용이 확인되지 않으므로 중첩하지 않는다
  if (!appliedOffPeak && options.executionMode === 'batch') {
    const discount = p.batchDiscountPercent ?? null;
    if (discount !== null && discount > 0) {
      cost = cost * (1 - discount / 100);
      appliedBatchDiscountPercent = discount;
    }
  }

  return {
    costPerTask: cost,
    appliedLongContext,
    cliffTurnIndex,
    longContextRatesUndisclosed,
    cacheWriteRatesUndisclosed,
    appliedBatchDiscountPercent,
    appliedOffPeak,
    appliedOffPeakDiscountPercent,
    appliedServiceTier: tierEntry ? tierEntry.tier : null,
    appliedCacheTtl: ttlWriteRate !== null ? cacheTtl : null,
  };
}

export function costPerTaskUsd(
  model: PricedModel,
  task: TaskCostInput,
  options?: TaskCostOptions
): number | null {
  return resolveTaskCost(model, task, options).costPerTask;
}

export function resolvePresetTaskCost(
  model: PresetPricedModel,
  preset: PresetCostInput,
  options: TaskCostOptions = {}
): ResolvedTaskCost {
  const emptyResolved = (
    appliedServiceTier: string | null,
    appliedCacheTtl: string | null
  ): ResolvedTaskCost => ({
    costPerTask: null,
    appliedLongContext: false,
    cliffTurnIndex: null,
    longContextRatesUndisclosed: false,
    cacheWriteRatesUndisclosed: false,
    appliedBatchDiscountPercent: null,
    appliedOffPeak: false,
    appliedOffPeakDiscountPercent: null,
    appliedServiceTier,
    appliedCacheTtl,
  });

  if (!isModalityCompatible(model, preset)) {
    return emptyResolved(null, null);
  }

  if (preset.modality === 'text') {
    return resolveTaskCost(
      model,
      {
        inputTokens: preset.inputTokens,
        cachedInputTokens: preset.cachedInputTokens,
        outputTokens: preset.outputTokens,
        ...(preset.cacheWriteTokens !== undefined ? { cacheWriteTokens: preset.cacheWriteTokens } : {}),
        ...(preset.turnsPerRun !== undefined ? { turnsPerRun: preset.turnsPerRun } : {}),
        ...(preset.contextGrowthPerTurn !== undefined ? { contextGrowthPerTurn: preset.contextGrowthPerTurn } : {}),
        ...(preset.reasoningTokenMultiplier !== undefined
          ? { reasoningTokenMultiplier: preset.reasoningTokenMultiplier }
          : {}),
      },
      options
    );
  }

  // 비텍스트 모달리티는 네이티브 과금 단위로만 계산하며 cachedInputPer1M 폴백을 적용하지 않는다.
  const np = model.officialPricing.nativePricing;
  if (!np || np.rateUsd === null || np.unit !== expectedNativeUnitForModality(preset.modality)) {
    return emptyResolved(null, null);
  }

  let quantity: number | null | undefined = null;
  if (preset.modality === 'audio') {
    quantity = preset.audioMinutes;
  } else if (preset.modality === 'image') {
    quantity = preset.imageCount;
  } else if (preset.modality === 'video') {
    quantity = preset.videoSeconds;
  }

  if (quantity == null || quantity <= 0) {
    return emptyResolved(null, null);
  }

  let cost = np.rateUsd * quantity;
  let appliedBatchDiscountPercent: number | null = null;
  if (options.executionMode === 'batch') {
    const discount = model.officialPricing.batchDiscountPercent ?? null;
    if (discount !== null && discount > 0) {
      cost = cost * (1 - discount / 100);
      appliedBatchDiscountPercent = discount;
    }
  }

  return {
    costPerTask: cost,
    appliedLongContext: false,
    cliffTurnIndex: null,
    longContextRatesUndisclosed: false,
    cacheWriteRatesUndisclosed: false,
    appliedBatchDiscountPercent,
    appliedOffPeak: false,
    appliedOffPeakDiscountPercent: null,
    appliedServiceTier: null,
    appliedCacheTtl: null,
  };
}

export function costPerTaskFromPreset(
  model: PresetPricedModel,
  preset: PresetCostInput,
  options?: TaskCostOptions
): number | null {
  return resolvePresetTaskCost(model, preset, options).costPerTask;
}

/**
 * 프리셋 기준 배치 API 할인(batchDiscountPercent) 적용 시 작업당 비용 (배치 할인이 미공개이면 null)
 */
export function batchCostPerTaskFromPreset(
  model: PresetPricedModel,
  preset: PresetCostInput,
  options?: Omit<TaskCostOptions, 'executionMode'>
): number | null {
  const resolved = resolvePresetTaskCost(model, preset, {
    ...options,
    executionMode: 'batch',
  });
  if (resolved.appliedBatchDiscountPercent === null) {
    return null;
  }
  return resolved.costPerTask;
}

/**
 * 배치 API 할인(batchDiscountPercent) 적용 시 작업당 비용 (배치 할인이 미공개이면 null)
 */
export function batchCostPerTaskUsd(
  model: BatchPricedModel,
  task: TaskCostInput,
  options?: Omit<TaskCostOptions, 'executionMode'>
): number | null {
  const resolved = resolveTaskCost(model, task, {
    ...options,
    executionMode: 'batch',
  });
  if (resolved.appliedBatchDiscountPercent === null) {
    return null;
  }
  return resolved.costPerTask;
}

/**
 * 오프피크 할인(offPeakPricing) 적용 시 작업당 비용 (오프피크 단가가 미공개이면 null)
 */
export function offPeakCostPerTaskUsd(
  model: PricedModel,
  task: TaskCostInput,
  options?: Omit<TaskCostOptions, 'pricingWindow'>
): number | null {
  const resolved = resolveTaskCost(model, task, {
    ...options,
    pricingWindow: 'off-peak',
  });
  if (!resolved.appliedOffPeak) {
    return null;
  }
  return resolved.costPerTask;
}

/**
 * 월간 API 종량제 예상액 = 작업당 비용 × 월간 실행 횟수
 * (runsPerMonth 가정치는 프리셋 light/heavy 중 선택)
 */
export function monthlyApiCostUsd(
  model: PricedModel,
  task: TaskCostInput,
  runsPerMonth: number,
  options?: TaskCostOptions
): number | null {
  const perTask = costPerTaskUsd(model, task, options);
  if (perTask === null) return null;
  return perTask * runsPerMonth;
}

export interface PresetIntelligence {
  score: number;
  metric: 'coding' | 'reasoning' | 'general';
  /** 전용 벤치마크가 없어 종합 점수(general)로 대체했는지 여부 */
  usedGeneralFallback: boolean;
}

/**
 * 프리셋별 지능 점수와 출처를 함께 반환한다.
 * 전용 벤치마크가 없으면 종합 점수로 대체하되, 대체 사실을 호출부에서 표시할 수 있게 한다.
 */
export function intelligenceDetailForPreset(
  model: BenchmarkedModel,
  presetId: string
): PresetIntelligence | null {
  if (model.modality !== 'text') return null;
  const b = model.benchmarks;
  if (!b) return null;
  if (presetId === 'coding') {
    if (b.coding !== null) return { score: b.coding, metric: 'coding', usedGeneralFallback: false };
    if (b.general !== null) return { score: b.general, metric: 'general', usedGeneralFallback: true };
    return null;
  }
  if (presetId === 'reasoning') {
    if (b.reasoning !== null) return { score: b.reasoning, metric: 'reasoning', usedGeneralFallback: false };
    if (b.general !== null) return { score: b.general, metric: 'general', usedGeneralFallback: true };
    return null;
  }
  if (b.general !== null) return { score: b.general, metric: 'general', usedGeneralFallback: false };
  return null;
}

/**
 * 프리셋별 지능 점수 선택 매핑
 */
export function intelligenceForPreset(
  model: BenchmarkedModel,
  presetId: string
): number | null {
  return intelligenceDetailForPreset(model, presetId)?.score ?? null;
}

/**
 * 프리셋 총 토큰 수 (입력 + 캐시 입력 + 출력)
 */
export function presetTotalTokens(
  preset: Pick<TaskPreset, 'inputTokens' | 'cachedInputTokens' | 'outputTokens'>
): number {
  return preset.inputTokens + preset.cachedInputTokens + preset.outputTokens;
}

/**
 * 비용 효율 점수 (0–100)
 * 프리셋 기준 1M 토큰당 가중 평균 단가(effectiveRatePer1M)를 로그 스케일로 환산한다.
 * 기준점: $0.05/1M 이하 = 100점, 단가 10배 상승마다 -30점.
 */
export function computeCostEfficiencyScore(
  costPerTask: number | null,
  totalTokens = 15200
): number | null {
  if (costPerTask === null || costPerTask < 0) return null;
  if (costPerTask === 0) return 100;
  const denom = totalTokens > 0 ? totalTokens : 15200;
  const effectiveRatePer1M = (costPerTask / denom) * 1_000_000;
  const raw = 100 - 30 * Math.log10(Math.max(effectiveRatePer1M, 0.05) / 0.05);
  return Math.round(Math.max(0, Math.min(100, raw)) * 10) / 10;
}

export interface ValueRateWeights {
  /** 성능 가중치 (0–1, 기본값 0.65) */
  performanceWeight?: number;
  /** 비용 효율 가중치 (0–1, 기본값 0.35) */
  costWeight?: number;
}

export const DEFAULT_PERFORMANCE_WEIGHT = 0.65;
export const DEFAULT_COST_WEIGHT = 0.35;

export function normalizeValueRateWeights(
  weights?: ValueRateWeights
): { performanceWeight: number; costWeight: number } {
  if (!weights || (weights.performanceWeight === undefined && weights.costWeight === undefined)) {
    return {
      performanceWeight: DEFAULT_PERFORMANCE_WEIGHT,
      costWeight: DEFAULT_COST_WEIGHT,
    };
  }
  if (weights.performanceWeight !== undefined && weights.costWeight === undefined) {
    const perf = Math.max(0, Math.min(1, weights.performanceWeight));
    return { performanceWeight: perf, costWeight: Math.round((1 - perf) * 10000) / 10000 };
  }
  if (weights.performanceWeight === undefined && weights.costWeight !== undefined) {
    const cost = Math.max(0, Math.min(1, weights.costWeight));
    return { performanceWeight: Math.round((1 - cost) * 10000) / 10000, costWeight: cost };
  }
  const rawPerf = Math.max(0, weights.performanceWeight ?? 0);
  const rawCost = Math.max(0, weights.costWeight ?? 0);
  const sum = rawPerf + rawCost;
  if (sum <= 0) {
    return {
      performanceWeight: DEFAULT_PERFORMANCE_WEIGHT,
      costWeight: DEFAULT_COST_WEIGHT,
    };
  }
  return {
    performanceWeight: rawPerf / sum,
    costWeight: rawCost / sum,
  };
}

/**
 * 종합 가성비 지수 (ValueRate Score, 0–100)
 * 기본 성능(65%) × 비용 효율(35%) 가중 기하평균 (weights로 사용자 지정 가능).
 * 한쪽 축이 현저히 낮으면 종합 점수가 내려가도록 설계한다.
 */
export function computeValueRateScore(
  intelligence: number | null,
  costPerTask: number | null,
  totalTokens = 15200,
  weights?: ValueRateWeights
): number | null {
  if (intelligence === null || costPerTask === null) return null;
  if (intelligence <= 0 || costPerTask < 0) return null;
  const costScore = computeCostEfficiencyScore(costPerTask, totalTokens);
  if (costScore === null) return null;
  const perfScore = Math.max(0, Math.min(100, intelligence));
  const { performanceWeight, costWeight } = normalizeValueRateWeights(weights);
  const composite =
    Math.pow(perfScore, performanceWeight) * Math.pow(Math.max(costScore, 1), costWeight);
  return Math.round(composite * 10) / 10;
}

export function valueRateScoreForPreset(
  model: ValueRateModel,
  preset: ValueRatePreset,
  weights?: ValueRateWeights,
  options?: TaskCostOptions
): number | null {
  if (!isModalityCompatible(model, preset)) return null;
  if (preset.modality !== 'text') return null;
  const intelligence = intelligenceForPreset(model, preset.id);
  const cost = costPerTaskFromPreset(model, preset, options);
  return computeValueRateScore(intelligence, cost, presetTotalTokens(preset), weights);
}

export interface ValueRateBreakdown {
  valueScore: number | null;
  performanceScore: number | null;
  costScore: number | null;
  costPerTask: number | null;
  effectiveRatePer1M: number | null;
  metric: 'coding' | 'reasoning' | 'general' | null;
  usedGeneralFallback: boolean;
  appliedOffPeak: boolean;
}

export function valueRateBreakdownForPreset(
  model: ValueRateModel,
  preset: ValueRatePreset,
  weights?: ValueRateWeights,
  options?: TaskCostOptions
): ValueRateBreakdown {
  if (!isModalityCompatible(model, preset)) {
    return {
      valueScore: null,
      performanceScore: null,
      costScore: null,
      costPerTask: null,
      effectiveRatePer1M: null,
      metric: null,
      usedGeneralFallback: false,
      appliedOffPeak: false,
    };
  }

  if (preset.modality !== 'text') {
    const costPerTask = costPerTaskFromPreset(model, preset, options);
    return {
      valueScore: null,
      performanceScore: null,
      costScore: null,
      costPerTask,
      effectiveRatePer1M: null,
      metric: null,
      usedGeneralFallback: false,
      appliedOffPeak: false,
    };
  }

  const resolved = resolveTaskCost(
    model,
    {
      inputTokens: preset.inputTokens,
      cachedInputTokens: preset.cachedInputTokens,
      outputTokens: preset.outputTokens,
    },
    options
  );
  const costPerTask = resolved.costPerTask;

  const detail = intelligenceDetailForPreset(model, preset.id);
  const totalTokens = presetTotalTokens(preset);
  const effectiveRatePer1M =
    costPerTask !== null && totalTokens > 0
      ? (costPerTask / totalTokens) * 1_000_000
      : null;
  const costScore = computeCostEfficiencyScore(costPerTask, totalTokens);
  const performanceScore = detail?.score ?? null;
  const valueScore = computeValueRateScore(performanceScore, costPerTask, totalTokens, weights);

  return {
    valueScore,
    performanceScore,
    costScore,
    costPerTask,
    effectiveRatePer1M,
    metric: detail?.metric ?? null,
    usedGeneralFallback: detail?.usedGeneralFallback ?? false,
    appliedOffPeak: resolved.appliedOffPeak,
  };
}

/**
 * 파레토 최적 판정: 같은 프리셋 내 유효 모델 중
 * cost <= target.cost && intelligence >= target.intelligence 이면서
 * 둘 중 하나가 엄격히 우수한 다른 모델이 없으면 isPareto true
 */
export function markParetoOptimal<M extends Pick<ModelT, 'id'>>(
  models: M[],
  _preset: Pick<TaskPreset, 'id'>,
  costOf: (m: M) => number | null,
  intelligenceOf: (m: M) => number | null
): Map<string, boolean> {
  const result = new Map<string, boolean>();
  const rows = models.map((m) => ({
    id: m.id,
    cost: costOf(m),
    intelligence: intelligenceOf(m),
  }));
  const valid = rows.filter(
    (r): r is { id: string; cost: number; intelligence: number } =>
      r.cost !== null && r.intelligence !== null
  );
  for (const target of rows) {
    if (target.cost === null || target.intelligence === null) {
      result.set(target.id, false);
      continue;
    }
    let dominated = false;
    for (const other of valid) {
      if (other.id === target.id) continue;
      if (
        other.cost <= (target.cost as number) &&
        other.intelligence >= (target.intelligence as number) &&
        (other.cost < (target.cost as number) ||
          other.intelligence > (target.intelligence as number))
      ) {
        dominated = true;
        break;
      }
    }
    result.set(target.id, !dominated);
  }
  return result;
}

export interface HostPricingSummary {
  hostId: string;
  hostName: string;
  hostType: 'first-party' | 'cloud' | 'gateway' | 'reseller';
  available: boolean;
  inputPer1M: number | null;
  outputPer1M: number | null;
  cachedInputPer1M: number | null;
  contextWindow: number | null;
  blendedRatePer1M: number | null;
  provenanceTier: string | null;
  pricingSourceUrl: string | null;
  verifiedAt: string;
}

/**
 * 호스트별 단가를 blended ratio(input×0.75 + output×0.25) 기준으로 정렬해 요약한다.
 * 입력/출력 중 하나라도 미공개면 blendedRatePer1M=null로 보존한다(추측 금지).
 */
export function summarizeHostPricing(
  model: Pick<ModelT, 'hosts'>
): HostPricingSummary[] {
  const hosts = model.hosts ?? [];
  const summaries = hosts.map((host) => {
    const blendedRatePer1M =
      host.inputPer1M !== null && host.outputPer1M !== null
        ? host.inputPer1M * 0.75 + host.outputPer1M * 0.25
        : null;
    return {
      hostId: host.hostId,
      hostName: host.hostName,
      hostType: host.hostType,
      available: host.available,
      inputPer1M: host.inputPer1M,
      outputPer1M: host.outputPer1M,
      cachedInputPer1M: host.cachedInputPer1M,
      contextWindow: host.contextWindow ?? null,
      blendedRatePer1M,
      provenanceTier: host.provenanceTier ?? null,
      pricingSourceUrl: host.pricingSourceUrl ?? null,
      verifiedAt: host.verifiedAt,
    };
  });
  return summaries.sort((a, b) => {
    if (a.available !== b.available) return a.available ? -1 : 1;
    if (a.blendedRatePer1M !== null && b.blendedRatePer1M !== null && a.blendedRatePer1M !== b.blendedRatePer1M) {
      return a.blendedRatePer1M - b.blendedRatePer1M;
    }
    if ((a.blendedRatePer1M === null) !== (b.blendedRatePer1M === null)) {
      return a.blendedRatePer1M === null ? 1 : -1;
    }
    return a.hostName.localeCompare(b.hostName);
  });
}

export function cheapestHostPricing(
  model: Pick<ModelT, 'hosts'>
): HostPricingSummary | null {
  const available = summarizeHostPricing(model).filter(
    (host) => host.available && host.blendedRatePer1M !== null
  );
  return available[0] ?? null;
}

export interface EmpiricalComparison {
  modeledUsd: number | null;
  empiricalUsd: number | null;
  deltaPercent: number | null;
}

/**
 * 가정 기반 작업당 비용과 실측 프로파일(예: Artificial Analysis Cost per Task)을 병행 비교한다.
 */
export function compareEmpiricalAndModeled(
  modeledUsd: number | null,
  empiricalProfile: { taskCostUsd: number | null } | null | undefined
): EmpiricalComparison {
  const empiricalUsd = empiricalProfile?.taskCostUsd ?? null;
  if (modeledUsd === null || empiricalUsd === null || empiricalUsd === 0) {
    return { modeledUsd, empiricalUsd, deltaPercent: null };
  }
  return {
    modeledUsd,
    empiricalUsd,
    deltaPercent: Math.round(((empiricalUsd - modeledUsd) / empiricalUsd) * 1000) / 10,
  };
}

/**
 * 표준 공급 워크로드:
 * 1억 토큰 입력(미캐시 3M + 캐시 97M, 캐시 적중률 97%), 입력:출력 100:1(출력 1M).
 */
export const STANDARD_SUPPLY_WORKLOAD = {
  totalInputTokens: 100_000_000,
  cacheHitRate: 0.97,
  inputTokens: 3_000_000,
  cachedInputTokens: 97_000_000,
  outputTokens: 1_000_000,
  outputToInputRatio: 0.01,
} as const;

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

/**
 * 공식 단가 기준 1억 입력 · 캐시 97% · 입력:출력 100:1 공급 단가(USD)를 계산한다.
 * - 누적 공급량 기준이므로 단일 턴 longContextThreshold 할증을 적용하지 않는다.
 * - 캐시 단가 미지원(null/undefined) 시 inputPer1M으로 대체한다.
 * - Off-Peak와 Batch 할인은 중복 적용하지 않는다(Off-Peak 우선).
 */
export function supplyCostUsdForModel(
  model: PricedModel,
  options: Pick<TaskCostOptions, 'pricingWindow' | 'executionMode'> = {}
): {
  supplyCostUsd: number | null;
  appliedOffPeak: boolean;
  usedFallbackCachedRate: boolean;
} {
  const p = model.officialPricing;
  const offPeak =
    options.pricingWindow === 'off-peak' ? (p.offPeakPricing ?? null) : null;
  const useOffPeakRates =
    offPeak !== null && (offPeak.inputPer1M !== null || offPeak.outputPer1M !== null);

  const inputPer1M = useOffPeakRates
    ? (offPeak.inputPer1M ?? p.inputPer1M)
    : p.inputPer1M;
  const outputPer1M = useOffPeakRates
    ? (offPeak.outputPer1M ?? p.outputPer1M)
    : p.outputPer1M;
  const rawCachedPer1M = useOffPeakRates
    ? (offPeak.cachedInputPer1M ?? p.cachedInputPer1M)
    : p.cachedInputPer1M;

  if (inputPer1M === null || outputPer1M === null) {
    return {
      supplyCostUsd: null,
      appliedOffPeak: false,
      usedFallbackCachedRate: false,
    };
  }

  const usedFallbackCachedRate = rawCachedPer1M == null;
  const cachedPer1M = usedFallbackCachedRate ? inputPer1M : (rawCachedPer1M as number);

  let supplyCostUsd =
    (STANDARD_SUPPLY_WORKLOAD.inputTokens * inputPer1M +
      STANDARD_SUPPLY_WORKLOAD.cachedInputTokens * cachedPer1M +
      STANDARD_SUPPLY_WORKLOAD.outputTokens * outputPer1M) /
    1_000_000;

  let appliedOffPeak = false;
  if (useOffPeakRates) {
    appliedOffPeak = true;
  } else if (
    options.executionMode === 'batch' &&
    p.batchDiscountPercent != null &&
    p.batchDiscountPercent > 0
  ) {
    supplyCostUsd *= 1 - Math.min(100, p.batchDiscountPercent) / 100;
  }

  return {
    supplyCostUsd,
    appliedOffPeak,
    usedFallbackCachedRate,
  };
}

