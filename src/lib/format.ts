import type {
  BriefingType,
  Model,
  ModelModality,
  ModelPerformanceTier,
  NativePricingUnit,
  OfficialPricing,
  OveragePolicy,
  Plan,
  PlanCategory,
  PriceTier,
  PricingProvenance,
  PricingProvenanceTier,
  QuotaType,
  RecordStatus,
  TaskPreset,
} from '../../shared/schema';
import { CATALOG_SOURCE_DISPLAY_NAMES } from '../../shared/provenance';

export function formatUsdRate(value: number | null, decimals = 2): string {
  if (value === null || Number.isNaN(value)) {
    return '미공개';
  }
  if (value === 0) {
    return '$0.00';
  }
  const precision =
    value < 0.01 ? 4 : value < 0.1 ? 3 : value % 0.01 !== 0 ? 4 : decimals;
  return `$${value.toFixed(precision).replace(/\.?0+$/, (m) => (m.includes('.') ? '.00' : ''))}`;
}

const MONTHLY_USD_FORMATTER = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatMonthlyUsd(value: number | null): string {
  if (value === null || Number.isNaN(value)) {
    return '미공개';
  }
  return MONTHLY_USD_FORMATTER.format(value);
}

export function formatTaskCostUsd(value: number | null): string {
  if (value === null || Number.isNaN(value)) {
    return '미공개';
  }
  if (value === 0) {
    return '$0.0000';
  }
  const rounded = Math.round((value + Number.EPSILON) * 10_000) / 10_000;
  return `$${rounded.toFixed(4)}`;
}

export function formatThresholdTokens(tokens: number): string {
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    const k = tokens / 1_000;
    return `${Number.isInteger(k) ? k : Math.round(k)}K`;
  }
  return `${tokens}`;
}

export function formatLongContextSurcharge(
  pricing: Pick<
    OfficialPricing,
    'longContextThreshold' | 'longContextInputPer1M' | 'longContextOutputPer1M'
  >
): string | null {
  if (pricing.longContextThreshold == null) {
    return null;
  }
  const threshold = formatThresholdTokens(pricing.longContextThreshold);
  if (pricing.longContextInputPer1M == null && pricing.longContextOutputPer1M == null) {
    return `>${threshold} · 미공개`;
  }
  const inRate = formatUsdRate(pricing.longContextInputPer1M);
  const outRate = formatUsdRate(pricing.longContextOutputPer1M);
  return `>${threshold} · ${inRate} / ${outRate}`;
}

export function formatOverageCreditMultiplier(multiplier: number | null): string | null {
  if (multiplier === null || Number.isNaN(multiplier)) {
    return null;
  }
  return `${multiplier}x`;
}

export function formatFeeDeltaLabel(extraFeesUsd: number): string {
  if (extraFeesUsd < -0.001) {
    return `공식가 대비 ${formatMonthlyUsd(-extraFeesUsd)} 저렴`;
  }
  if (extraFeesUsd <= 0.001) {
    return '$0.00 (0%)';
  }
  return `+${formatMonthlyUsd(extraFeesUsd)}`;
}

export interface InlineCodeSegment {
  text: string;
  isCode: boolean;
}

export function splitInlineCode(text: string): InlineCodeSegment[] {
  return text
    .split(/(`[^`]+`)/g)
    .filter((part) => part.length > 0)
    .map((part) =>
      part.startsWith('`') && part.endsWith('`') && part.length >= 2
        ? { text: part.slice(1, -1), isCode: true }
        : { text: part, isCode: false }
    );
}

export function formatContextTokens(tokens: number | null): string {
  if (tokens === null) return '미공개';
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  return `${Math.round(tokens / 1024)}K`;
}

export const STALE_THRESHOLD_DAYS = 7;

export function formatUtcDate(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  } catch {
    return iso;
  }
}

export function isRecordStale(
  lastVerifiedAt: string,
  referenceTime: Date | string = new Date(),
  thresholdDays = STALE_THRESHOLD_DAYS
): boolean {
  const verifiedMs = Date.parse(lastVerifiedAt);
  const refMs = typeof referenceTime === 'string' ? Date.parse(referenceTime) : referenceTime.getTime();
  if (Number.isNaN(verifiedMs) || Number.isNaN(refMs)) return false;
  return refMs - verifiedMs > thresholdDays * 24 * 60 * 60 * 1000;
}

export function formatUtcTimestamp(iso: string): string {
  try {
    const d = new Date(iso);
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const min = String(d.getUTCMinutes()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`;
  } catch {
    return iso;
  }
}

export const PLAN_CATEGORY_LABELS: Record<PlanCategory, string> = {
  general: '일반 · 일상',
  coding: '코딩 · 개발',
  multimodal: '멀티모달 · 생성',
  team: '팀 · 조직',
};

export const PRICE_TIER_ORDER: readonly PriceTier[] = [
  'free',
  'budget',
  'standard',
  'power',
  'team',
] as const;

export const PRICE_TIER_LABELS: Record<PriceTier, string> = {
  free: '무료',
  budget: '경량 유료',
  standard: '표준',
  power: '고용량',
  team: '팀',
};

function formatTierUsd(value: number): string {
  if (Number.isInteger(value)) {
    return `$${value}`;
  }
  return `$${value.toFixed(2)}`;
}

export function groupPlansByPriceTier<T extends Pick<Plan, 'priceTier'>>(
  plans: readonly T[]
): Record<PriceTier, T[]> {
  const grouped: Record<PriceTier, T[]> = {
    free: [],
    budget: [],
    standard: [],
    power: [],
    team: [],
  };
  for (const plan of plans) {
    grouped[plan.priceTier].push(plan);
  }
  return grouped;
}

export function formatPriceTierRange(
  plans: readonly Pick<Plan, 'monthlyPriceUsd'>[]
): string | null {
  if (plans.length === 0) {
    return null;
  }
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const plan of plans) {
    if (plan.monthlyPriceUsd < min) min = plan.monthlyPriceUsd;
    if (plan.monthlyPriceUsd > max) max = plan.monthlyPriceUsd;
  }
  if (min === max) {
    return formatTierUsd(min);
  }
  return `${formatTierUsd(min)}–${formatTierUsd(max)}`;
}

export function formatPriceTierLabel(
  tier: PriceTier,
  plans: readonly Pick<Plan, 'monthlyPriceUsd'>[]
): string {
  const range = formatPriceTierRange(plans);
  const label = PRICE_TIER_LABELS[tier];
  return range ? `${range} ${label}` : label;
}

export const QUOTA_TYPE_LABELS: Record<QuotaType, string> = {
  'rolling-window': '기간 롤링 한도',
  credits: '크레딧 과금',
  'fast-slow-pool': '속도 티어 풀',
  unlimited: '무제한',
  undisclosed: '미공개',
};

export const OVERAGE_POLICY_LABELS: Record<OveragePolicy, string> = {
  'hard-cap': '초과 차단',
  'slow-queue': '지연 대기열',
  'payg-api': 'API 종량제 전환',
  'topup-credits': '크레딧 추가 구매',
  unknown: '미공개',
};

export const MODEL_MODALITY_LABELS: Record<ModelModality, string> = {
  text: '텍스트',
  audio: '음성',
  image: '이미지',
  video: '비디오',
};

export const PERFORMANCE_TIER_LABELS: Record<ModelPerformanceTier, string> = {
  frontier: '프론티어',
  balanced: '균형형',
  economy: '경제형',
};

export const BEST_FOR_TASK_LABELS: Record<string, string> = {
  coding: '코딩',
  chat: '대화',
  summarize: '요약',
  reasoning: '추론',
  multimodal: '멀티모달',
};

export function formatBestForTask(task: string): string {
  return BEST_FOR_TASK_LABELS[task] ?? task;
}

export const NATIVE_UNIT_LABELS: Record<NativePricingUnit, string> = {
  per_1m_tokens: '1M 토큰',
  per_audio_minute: '오디오 1분',
  per_image: '이미지 1장',
  per_video_second: '비디오 1초',
};

export const NATIVE_UNIT_RATE_SUFFIX: Record<NativePricingUnit, string> = {
  per_1m_tokens: '/ 1M tok',
  per_audio_minute: '/ 분',
  per_image: '/ 장',
  per_video_second: '/ 초',
};

export function formatNativePricing(
  pricing: Pick<OfficialPricing, 'nativePricing'>
): string | null {
  const np = pricing.nativePricing;
  if (!np || np.rateUsd === null) return null;
  return `${formatUsdRate(np.rateUsd)} ${NATIVE_UNIT_RATE_SUFFIX[np.unit]}`;
}

export function hasAnyOfficialRate(
  model: Pick<Model, 'modality'> & {
    officialPricing: Pick<
      OfficialPricing,
      'inputPer1M' | 'cachedInputPer1M' | 'outputPer1M' | 'nativePricing'
    >;
  }
): boolean {
  const p = model.officialPricing;
  if (model.modality !== 'text') {
    return p.nativePricing != null && p.nativePricing.rateUsd !== null;
  }
  return p.inputPer1M !== null || p.cachedInputPer1M !== null || p.outputPer1M !== null;
}

export function formatPresetScenario(
  preset: Pick<
    TaskPreset,
    | 'modality'
    | 'inputTokens'
    | 'cachedInputTokens'
    | 'outputTokens'
    | 'audioMinutes'
    | 'imageCount'
    | 'videoSeconds'
  >
): string {
  if (preset.modality === 'audio') {
    return `오디오 ${preset.audioMinutes ?? 0}분 전사 (분당 과금)`;
  }
  if (preset.modality === 'image') {
    return `이미지 ${preset.imageCount ?? 0}장 생성 (장당 과금)`;
  }
  if (preset.modality === 'video') {
    return `비디오 ${preset.videoSeconds ?? 0}초 생성 (초당 과금)`;
  }
  return `입력 ${preset.inputTokens.toLocaleString()} / 캐시 ${preset.cachedInputTokens.toLocaleString()} / 출력 ${preset.outputTokens.toLocaleString()} tok`;
}

export const STATUS_LABELS: Record<RecordStatus, string> = {
  active: '검증 활성',
  caution: '제한 · 주의',
  retired: '종료 · 단종',
};

export const BRIEFING_TYPE_LABELS: Record<BriefingType, string> = {
  'price-drop': '가격 인하',
  'price-increase': '가격 인상',
  'new-model': '신규 모델 출시',
  'plan-price-change': '구독료 변동',
  'quota-change': '한도 · 정책 변경',
  deprecation: '서비스 종료 · 주의',
  'promotion-start': '프로모션 시작',
  'promotion-end': '프로모션 종료',
};

export const QUOTA_WINDOW_LABELS: Record<string, string> = {
  '5h': '5시간',
  daily: '일간',
  weekly: '주간',
  monthly: '월간',
};

export const QUOTA_UNIT_LABELS: Record<string, string> = {
  requests: '요청',
  tokens: '토큰',
  credits: '크레딧',
  usd: 'USD',
  energy_kwh: 'kWh',
};

export function formatQuotaWindowLabel(windowKey: string, unit: string): string {
  return `${QUOTA_WINDOW_LABELS[windowKey] ?? windowKey} ${unit}`;
}

export function formatCapacityValue(capacity: number | null): string {
  if (capacity === null || Number.isNaN(capacity)) return '미확인';
  if (capacity >= 1000) {
    return `${Math.round(capacity).toLocaleString('en-US')}회/월`;
  }
  return `${capacity.toFixed(1)}회/월`;
}

export function formatLastVerified(iso: string | null | undefined): string {
  if (!iso) return '미확인';
  return formatUtcDate(iso);
}

export function formatPromotionLabel(plan: {
  monthlyPriceUsd: number;
  promotionPriceUsd?: number | null;
  promotionEndsAt?: string | null;
}): string | null {
  if (plan.promotionPriceUsd == null) return null;
  const price = formatMonthlyUsd(plan.promotionPriceUsd);
  return plan.promotionEndsAt
    ? `프로모션 ${price}/월 · ${plan.promotionEndsAt}까지`
    : `프로모션 ${price}/월`;
}

export interface VerdictSentenceInput {
  planName: string;
  verdict: 'api-cheaper' | 'subscription-cheaper' | 'cost-parity' | 'undisclosed';
  effectiveMonthlyPlanUsd: number | null;
  monthlyApiUsd: number | null;
  hasQuotaLimit?: boolean;
  quotaCaveat?: boolean;
}

/**
 * 계산 결과를 사용자가 바로 이해할 수 있는 한 문장으로 요약한다(계산기 클러스터 패턴).
 */
export function formatVerdictSentence(input: VerdictSentenceInput): string {
  const { planName, verdict, effectiveMonthlyPlanUsd, monthlyApiUsd } = input;
  if (verdict === 'undisclosed' || monthlyApiUsd === null || effectiveMonthlyPlanUsd === null) {
    return `${planName}: API 비용 또는 플랜 가격이 미공개라 판정할 수 없습니다.`;
  }
  const planCost = formatMonthlyUsd(effectiveMonthlyPlanUsd);
  const apiCost = formatMonthlyUsd(monthlyApiUsd);
  if (verdict === 'cost-parity') {
    return `${planName}: 구독 ${planCost}/월과 API ${apiCost}/월이 사실상 동일합니다.`;
  }
  if (verdict === 'subscription-cheaper') {
    const diff = formatMonthlyUsd(effectiveMonthlyPlanUsd - monthlyApiUsd);
    const quotaNote = input.hasQuotaLimit
      ? ' 단, 포함 한도·롤링 창 초과 시 추가 비용이 발생할 수 있습니다.'
      : '';
    return `${planName}: 구독 ${planCost}/월이 API ${apiCost}/월보다 ${diff}/월 저렴합니다.${quotaNote}`;
  }
  const diff = formatMonthlyUsd(monthlyApiUsd - effectiveMonthlyPlanUsd);
  return `${planName}: API ${apiCost}/월이 구독 ${planCost}/월보다 ${diff}/월 저렴합니다.`;
}

export const PROVENANCE_TIER_LABELS: Record<PricingProvenanceTier, string> = {
  'first-party-doc': '1차 문서 검증',
  'multi-catalog': '복수 카탈로그 교차',
  'single-catalog': '단일 카탈로그',
  'static-seed': '정적 시드',
};

export const PROVENANCE_TIER_SHORT_LABELS: Record<PricingProvenanceTier, string> = {
  'first-party-doc': '1차 검증',
  'multi-catalog': '복수 카탈로그',
  'single-catalog': '단일 카탈로그',
  'static-seed': '정적 시드',
};

export const PROVENANCE_TIER_BADGE_CLASS: Record<PricingProvenanceTier, string> = {
  'first-party-doc': 'vr-badge vr-badge--accent',
  'multi-catalog': 'vr-badge vr-badge--soft',
  'single-catalog': 'vr-badge vr-badge--caution',
  'static-seed': 'vr-badge vr-badge--outline',
};

export const PROVENANCE_TIER_DESCRIPTIONS: Record<PricingProvenanceTier, string> = {
  'first-party-doc': '제조사 공식 가격 문서에서 인용 검증으로 직접 확인된 단가',
  'multi-catalog': '2개 이상 공개 API 카탈로그(예: models.dev · OpenRouter)에서 교차 일치 확인된 단가',
  'single-catalog': '단일 공개 API 카탈로그 피드에서 동기화된 단가 (1차 문서 미검증)',
  'static-seed': '수동 시드 단가 (자동 카탈로그·1차 문서 미검증)',
};

export function formatProvenanceSources(prov: Pick<PricingProvenance, 'sources'>): string {
  return prov.sources
    .map((s) => CATALOG_SOURCE_DISPLAY_NAMES[s] ?? s)
    .join(' · ');
}
