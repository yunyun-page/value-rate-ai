import React from 'react';

interface PaginationControlsProps {
  displayedCount: number;
  totalCount: number;
  remainingCount: number;
  pageSize: number;
  onShowMore: () => void;
  onShowAll: () => void;
  unit?: string;
}

export function PaginationControls({
  displayedCount,
  totalCount,
  remainingCount,
  pageSize,
  onShowMore,
  onShowAll,
  unit = '개',
}: PaginationControlsProps) {
  if (totalCount === 0) return null;

  const showMoreLabel =
    remainingCount > pageSize
      ? `${pageSize}${unit} 더 보기 (남은 ${remainingCount}${unit})`
      : `더 보기 (남은 ${remainingCount}${unit})`;

  return (
    <div
      className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2"
      data-pagination-controls
    >
      <p className="tnum text-xs text-ink-variant" data-pagination-counter>
        표시 중 <strong className="font-semibold text-carbon">{displayedCount} / {totalCount}{unit}</strong>
      </p>
      {remainingCount > 0 && (
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={onShowMore}
            className="vr-btn-primary text-xs px-4 py-2"
            data-pagination-more
          >
            {showMoreLabel}
          </button>
          <button
            type="button"
            onClick={onShowAll}
            className="vr-btn-secondary text-xs px-4 py-2"
            data-pagination-all
          >
            전체 보기 ({totalCount}{unit})
          </button>
        </div>
      )}
    </div>
  );
}
