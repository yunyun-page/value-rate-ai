import React from 'react';

interface AssumptionsDisclosureProps {
  /** Data domain label, e.g. "작업당 비용 리더보드". */
  scope: string;
  /** ISO timestamp of the newest verified record used by this view. */
  latestVerifiedAt?: string | null;
  /** Number of models or records rendered. */
  recordCount?: number;
  /** Number of records with missing/undisclosed values in this view. */
  undisclosedCount?: number;
  /** Preset/workload assumptions summary string. */
  scenario?: string | null;
  /** Extra rows specific to the caller. */
  extra?: { label: string; value: string }[];
}

const DEFAULT_EXCLUSIONS =
  '세금·지역별 가격·협상 할인·툴/검색 호출 수수료·결제 수수료는 제외. 단가는 각 모델의 공식 표준(peak) 단가 기준이며, 미공개 값은 추정하지 않고 null/미공개로 표시.';

/**
 * 결과 옆에 가정·제외 항목·마지막 확인일을 항상 노출하는 공통 패널.
 * (PromptSpend "assumptions are visible", ToolColumn/measuredlab "range, not a point" 패턴)
 */
export function AssumptionsDisclosure({
  scope,
  latestVerifiedAt,
  recordCount,
  undisclosedCount,
  scenario,
  extra = [],
}: AssumptionsDisclosureProps) {
  const verifiedLabel = latestVerifiedAt ? latestVerifiedAt.slice(0, 10) : '미확인';
  return (
    <details
      className="surface-frame px-4 py-2.5 text-xs text-ink-variant"
      data-assumptions-disclosure
    >
      <summary className="cursor-pointer select-none font-medium text-carbon min-h-6 inline-flex items-center gap-1.5">
        <span>가정 · 한계 · 마지막 확인일</span>
        <span className="tnum font-normal text-ink-variant">({verifiedLabel})</span>
      </summary>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <div className="space-y-1">
          <p className="font-semibold text-carbon">적용 범위</p>
          <p>{scope}</p>
          {scenario && (
            <p>
              <span className="font-medium text-carbon">기준 시나리오:</span> {scenario}
            </p>
          )}
          {recordCount !== undefined && (
            <p className="tnum">
              대상 레코드 {recordCount}건
              {undisclosedCount !== undefined ? ` · 미공개 ${undisclosedCount}건` : ''}
            </p>
          )}
        </div>
        <div className="space-y-1">
          <p className="font-semibold text-carbon">제외·해석 주의</p>
          <p className="leading-relaxed">{DEFAULT_EXCLUSIONS}</p>
          {extra.map((item) => (
            <p key={item.label}>
              <span className="font-medium text-carbon">{item.label}:</span> {item.value}
            </p>
          ))}
        </div>
      </div>
    </details>
  );
}

export default AssumptionsDisclosure;
