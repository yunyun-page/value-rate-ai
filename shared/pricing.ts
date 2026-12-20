import type { Model as ModelT, TaskPreset } from './schema';

/**
 * 작업 1회당 가성비(Cost per Task) 계산 유틸
 *
 * 공식:
 * Cost per Task = (inputTokens * inputPer1M + cachedInputTokens * cachedInputPer1M + outputTokens * outputPer1M) / 1_000_000
 * 캐시 단가(cachedInputPer1M)를 지원하지 않는 모델은 캐시 입력분도 inputPer1M으로 과금한다.
 * 공식 단가가 하나라도 null(미공개)이면 null을 반환하며 UI에서는 미공개로 표기한다 (추측 금지).
 */

export type BillingMode = 'standard' | 'batch';

export interface TaskCostInput {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

/**
 * 입력 토큰 합계(inputTokens + cachedInputTokens)가 모델의 장문 할증 기준을 초과하는지 판정한다.
 */
export function isLongContextTask(model: ModelT, task: Pick<TaskCostInput, 'inputTokens' | 'cachedInputTokens'>): boolean {
  const threshold = model.officialPricing.longContextThreshold;
  if (threshold === null) return false;
  return task.inputTokens + task.cachedInputTokens > threshold;
}

/**
 * 프리셋이 대상으로 하는 모델 모달리티.
 * modality가 null인 멀티모달 프리셋은 텍스트 전용 모델을 제외한다.
 */
export function allowedModalitiesForPreset(preset: Pick<TaskPreset, 'modality'>): string[] {
  if (preset.modality === null) return ['audio', 'image', 'video'];
  return [preset.modality];
}

export function effectiveCachedInputRate(model: ModelT): number | null {
  const official = model.officialPricing;
  if (official.inputPer1M === null) return null;
  return official.cachedInputPer1M ?? official.inputPer1M;
}

function standardCostPerTaskUsd(model: ModelT, task: TaskCostInput): number | null {
  const p = model.officialPricing;
  if (isLongContextTask(model, task)) {
    const lcIn = p.longContextInputPer1M ?? null;
    const lcOut = p.longContextOutputPer1M ?? null;
    if (lcIn === null || lcOut === null) return null;
    const lcCache = p.longContextCachedInputPer1M ?? lcIn;
    const inputUsd = task.inputTokens * lcIn;
    const cachedUsd = task.cachedInputTokens * lcCache;
    const outputUsd = task.outputTokens * lcOut;
    return (inputUsd + cachedUsd + outputUsd) / 1_000_000;
  }

  if (p.inputPer1M === null || p.outputPer1M === null) return null;
  const cachedRate = effectiveCachedInputRate(model);
  if (cachedRate === null) return null;

  const inputUsd = task.inputTokens * p.inputPer1M;
  const cachedUsd = task.cachedInputTokens * cachedRate;
  const outputUsd = task.outputTokens * p.outputPer1M;
  return (inputUsd + cachedUsd + outputUsd) / 1_000_000;
}

export function costPerTaskUsd(
  model: ModelT,
  task: TaskCostInput,
  billingMode: BillingMode = 'standard'
): number | null {
  if (billingMode === 'batch') {
    return batchCostPerTaskUsd(model, task);
  }
  return standardCostPerTaskUsd(model, task);
}

export function costPerTaskFromPreset(
  model: ModelT,
  preset: TaskPreset,
  billingMode: BillingMode = 'standard'
): number | null {
  return costPerTaskUsd(
    model,
    {
      inputTokens: preset.inputTokens,
      cachedInputTokens: preset.cachedInputTokens,
      outputTokens: preset.outputTokens,
    },
    billingMode
  );
}

/**
 * 배치 API 할인(batchDiscountPercent) 적용 시 작업당 비용 (null이면 미공개)
 * 장문 컨텍스트 할증 구간이 활성화된 경우 장문 구간 비용에 배치 할인을 적용한다.
 */
export function batchCostPerTaskUsd(
  model: ModelT,
  task: TaskCostInput
): number | null {
  const base = standardCostPerTaskUsd(model, task);
  if (base === null) return null;
  const discount = model.officialPricing.batchDiscountPercent;
  if (discount === null || discount <= 0) return base;
  return base * (1 - discount / 100);
}

/**
 * 월간 API 종량제 예상액 = 작업당 비용 × 월간 실행 횟수
 * (runsPerMonth 가정치는 프리셋 light/heavy 중 선택)
 */
export function monthlyApiCostUsd(
  model: ModelT,
  task: TaskCostInput,
  runsPerMonth: number,
  billingMode: BillingMode = 'standard'
): number | null {
  const perTask = costPerTaskUsd(model, task, billingMode);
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
  model: ModelT,
  presetId: string
): PresetIntelligence | null {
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
  model: ModelT,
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

/**
 * 종합 가성비 지수 (ValueRate Score, 0–100)
 * 성능(65%) × 비용 효율(35%) 가중 기하평균.
 * 한쪽 축이 현저히 낮으면 종합 점수가 내려가도록 설계한다.
 */
export function computeValueRateScore(
  intelligence: number | null,
  costPerTask: number | null,
  totalTokens = 15200
): number | null {
  if (intelligence === null || costPerTask === null) return null;
  if (intelligence <= 0 || costPerTask < 0) return null;
  const costScore = computeCostEfficiencyScore(costPerTask, totalTokens);
  if (costScore === null) return null;
  const perfScore = Math.max(0, Math.min(100, intelligence));
  const composite = Math.pow(perfScore, 0.65) * Math.pow(Math.max(costScore, 1), 0.35);
  return Math.round(composite * 10) / 10;
}

export function valueRateScoreForPreset(
  model: ModelT,
  preset: TaskPreset,
  billingMode: BillingMode = 'standard'
): number | null {
  const intelligence = intelligenceForPreset(model, preset.id);
  const cost = costPerTaskFromPreset(model, preset, billingMode);
  return computeValueRateScore(intelligence, cost, presetTotalTokens(preset));
}

export interface ValueRateBreakdown {
  valueScore: number | null;
  performanceScore: number | null;
  costScore: number | null;
  costPerTask: number | null;
  effectiveRatePer1M: number | null;
  metric: 'coding' | 'reasoning' | 'general' | null;
  usedGeneralFallback: boolean;
  isLongContext: boolean;
  longContextUndisclosed: boolean;
}

export function valueRateBreakdownForPreset(
  model: ModelT,
  preset: TaskPreset,
  billingMode: BillingMode = 'standard'
): ValueRateBreakdown {
  const detail = intelligenceDetailForPreset(model, preset.id);
  const isLongContext = isLongContextTask(model, preset);
  const longContextUndisclosed =
    isLongContext &&
    (model.officialPricing.longContextInputPer1M === null ||
      model.officialPricing.longContextOutputPer1M === null);
  const costPerTask = costPerTaskFromPreset(model, preset, billingMode);
  const totalTokens = presetTotalTokens(preset);
  const effectiveRatePer1M =
    costPerTask !== null && totalTokens > 0
      ? (costPerTask / totalTokens) * 1_000_000
      : null;
  const costScore = computeCostEfficiencyScore(costPerTask, totalTokens);
  const performanceScore = detail?.score ?? null;
  const valueScore = computeValueRateScore(performanceScore, costPerTask, totalTokens);

  return {
    valueScore,
    performanceScore,
    costScore,
    costPerTask,
    effectiveRatePer1M,
    metric: detail?.metric ?? null,
    usedGeneralFallback: detail?.usedGeneralFallback ?? false,
    isLongContext,
    longContextUndisclosed,
  };
}

/**
 * 파레토 최적 판정: 같은 프리셋 내 유효 모델 중
 * cost <= target.cost && intelligence >= target.intelligence 이면서
 * 둘 중 하나가 엄격히 우수한 다른 모델이 없으면 isPareto true
 */
export function markParetoOptimal(
  models: ModelT[],
  preset: TaskPreset,
  costOf: (m: ModelT) => number | null,
  intelligenceOf: (m: ModelT) => number | null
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

