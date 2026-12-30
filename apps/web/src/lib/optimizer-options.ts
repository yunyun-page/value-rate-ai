import type { OptimizationObjective, PricingProvenanceTier } from '../../../../shared/optimizer';

export const OBJECTIVE_OPTIONS: { id: OptimizationObjective; label: string; hint: string }[] = [
  { id: 'min-cost', label: '최저 비용 (품질 하한)', hint: '품질 하한을 만족하는 최저가 모델 탐색' },
  { id: 'max-quality', label: '최고 품질 (예산 상한)', hint: '월 예산 상한 내 최고 성능 모델 탐색' },
  { id: 'composite', label: '가중 가성비', hint: '사용자 지정 성능·비용 가중 기하평균 순위' },
];

export const PROVENANCE_FILTER_OPTIONS: { value: '' | PricingProvenanceTier; label: string }[] = [
  { value: '', label: '제한 없음 (전체 등급)' },
  { value: 'single-catalog', label: '단일 카탈로그 이상 (정적 시드 제외)' },
  { value: 'multi-catalog', label: '복수 카탈로그 이상 (교차 검증)' },
  { value: 'first-party-doc', label: '1차 공식 문서만' },
];
