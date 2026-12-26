import React from 'react';

interface TableSkeletonProps {
  rows?: number;
  label?: string;
}

/**
 * Lightweight skeleton used while a lazy catalog fetch is in flight.
 * Purely decorative (aria-hidden) because an adjacent role="status" announces progress.
 */
export function TableSkeleton({ rows = 4, label }: TableSkeletonProps) {
  return (
    <div
      aria-hidden="true"
      data-catalog-skeleton
      className="surface-frame p-4 space-y-2.5"
    >
      {label && <span className="sr-only">{label}</span>}
      {Array.from({ length: rows }).map((_, idx) => (
        <div key={idx} className="flex items-center gap-3 animate-pulse motion-reduce:animate-none">
          <div className="h-4 w-4 rounded-tag bg-stone-low shrink-0" />
          <div className="h-3 rounded-tag bg-stone-low flex-1" />
          <div className="h-3 w-16 rounded-tag bg-stone-low shrink-0" />
          <div className="h-3 w-12 rounded-tag bg-stone-low shrink-0" />
        </div>
      ))}
    </div>
  );
}

export default TableSkeleton;
