import type {
  BriefingType,
  ModelModality,
  OveragePolicy,
  Plan,
  PlanCategory,
  PriceTier,
  QuotaType,
  RecordStatus,
} from '../../shared/schema';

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

export function formatMonthlyUsd(value: number | null): string {
  if (value === null || Number.isNaN(value)) {
    return '미공개';
  }
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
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

export const STATUS_LABELS: Record<RecordStatus, string> = {
  active: '검증 활성',
  caution: '제한 · 주의',
  retired: '종료 · 단종',
};

export const BRIEFING_TYPE_LABELS: Record<BriefingType, string> = {
  'price-drop': '가격 인하',
  'new-model': '신규 모델 출시',
  'plan-price-change': '구독료 변동',
  'quota-change': '한도 · 정책 변경',
  deprecation: '서비스 종료 · 주의',
};
