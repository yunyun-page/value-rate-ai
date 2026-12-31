import { useEffect } from 'react';
import { buildCompareUrl, MAX_COMPARE_ITEMS, type CompareType } from '../lib/url-state';

export interface CompareDockProps {
  ids: string[];
  labels: string[];
  type: CompareType;
  presetId?: string;
  onClear: () => void;
  maxItems?: number;
}

export function CompareDock({
  ids,
  labels,
  type,
  presetId,
  onClear,
  maxItems = MAX_COMPARE_ITEMS,
}: CompareDockProps) {
  useEffect(() => {
    if (ids.length === 0) return;
    document.body.dataset.compareDockActive = 'true';
    return () => {
      delete document.body.dataset.compareDockActive;
    };
  }, [ids.length]);

  if (ids.length === 0) return null;

  const href = buildCompareUrl({
    type,
    ids,
    presetId: type === 'models' ? presetId : undefined,
  });

  const ctaLabel = type === 'plans' ? '플랜 비교하기 →' : '모델 비교하기 →';
  const summaryText = labels.join(', ');

  return (
    <div
      role="region"
      aria-label="비교함"
      aria-live="polite"
      className="vr-focus-on-dark compare-dock sticky z-20 mx-auto max-w-2xl rounded-card sm:rounded-full bg-carbon text-paper px-4 sm:px-5 py-2.5 sm:py-3 border border-outline-strong shadow-overlay flex flex-wrap items-center justify-between gap-2.5 sm:gap-3"
    >
      <div className="flex items-center gap-2.5 text-xs min-w-0 flex-1">
        <span className="inline-flex h-6 min-w-6 px-1.5 shrink-0 items-center justify-center rounded-full bg-signal tnum font-bold text-carbon">
          {ids.length}
          <span className="sr-only"> 최대 {maxItems}개 선택 가능</span>
        </span>
        <span className="truncate font-semibold">
          비교함 ({ids.length}/{maxItems}): {summaryText}
        </span>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={onClear}
          className="inline-flex min-h-11 sm:min-h-6 items-center justify-center cursor-pointer rounded-full px-3 sm:px-2.5 py-1 text-xs text-paper/80 hover:text-paper transition-colors"
        >
          해제
        </button>
        <a
          href={href}
          className="inline-flex min-h-11 sm:min-h-6 items-center gap-1 rounded-full bg-accent px-4 py-1.5 text-xs font-semibold text-paper hover:bg-accent-hover transition-colors whitespace-nowrap"
        >
          <span>{ctaLabel}</span>
        </a>
      </div>
    </div>
  );
}
