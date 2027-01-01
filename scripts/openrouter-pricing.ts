/**
 * OpenRouter 엔드포인트 가격 해석 유틸리티.
 * - 표준 서비스 티어(null/standard/default)만 가격 기준 후보로 사용한다.
 * - 엔드포인트 pricing.discount는 청구가에 곱해지는 비율 할인이다.
 */

export interface OpenRouterRateCandidate {
  inputPer1M: number | null;
  cachedInputPer1M: number | null;
  outputPer1M: number | null;
  zdr?: boolean;
}

function discountFactor(discount: string | number | null | undefined): number {
  if (discount == null || discount === '') return 1;
  const n = typeof discount === 'number' ? discount : Number(discount);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.max(0, 1 - Math.min(1, n));
}

/** OpenRouter 달러/토큰 문자열을 1M 토큰 단가로 변환하고 discount를 적용한다. */
export function parseOpenRouterRatePer1M(
  raw: string | number | null | undefined,
  discount?: string | number | null
): number | null {
  if (raw == null || raw === '') return null;
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  const effective = n * discountFactor(discount);
  return Math.round(effective * 1_000_000 * 1e6) / 1e6;
}

/** OpenRouter service_tier가 실제 표준 라우팅에 해당하는지 판별한다. */
export function isStandardServiceTier(serviceTier: string | null | undefined): boolean {
  if (serviceTier == null) return true;
  const normalized = serviceTier.trim().toLowerCase();
  return normalized === '' || normalized === 'standard' || normalized === 'default';
}

/** 1억 토큰 공급 워크로드(미캐시 2M + 캐시 98M + 출력 1M)의 상대 비용 점수. */
export function openRouterSupplyScore100m(candidate: OpenRouterRateCandidate): number {
  const { inputPer1M, cachedInputPer1M, outputPer1M } = candidate;
  if (inputPer1M === null || outputPer1M === null) return Number.POSITIVE_INFINITY;
  const cached = cachedInputPer1M ?? inputPer1M;
  return 2 * inputPer1M + 98 * cached + outputPer1M;
}

/** 표준 엔드포인트 후보 중 1억 공급 워크로드 비용이 가장 낮은 항목을 선택한다. */
export function selectCheapestOpenRouterEndpoint<T extends OpenRouterRateCandidate>(
  candidates: readonly T[]
): T | null {
  let best: T | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const score = openRouterSupplyScore100m(candidate);
    if (!Number.isFinite(score)) continue;
    if (
      best === null ||
      score < bestScore ||
      (score === bestScore && candidate.zdr === true && best.zdr !== true)
    ) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}
