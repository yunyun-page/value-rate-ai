export const MOBILE_PAGE_SIZE = 12;
export const DESKTOP_PAGE_SIZE = 20;
export const DESKTOP_BREAKPOINT_PX = 768;

export interface PaginationSummary {
  displayedCount: number;
  remainingCount: number;
  nextChunk: number;
  hasMore: boolean;
}

export function getPageSizeForWidth(width: number): number {
  return width >= DESKTOP_BREAKPOINT_PX ? DESKTOP_PAGE_SIZE : MOBILE_PAGE_SIZE;
}

export function computePaginationSummary(
  totalCount: number,
  visibleCount: number,
  pageSize: number
): PaginationSummary {
  const safeTotal = Math.max(0, totalCount);
  const safeVisible = Math.max(0, visibleCount);
  const safePageSize = Math.max(1, pageSize);
  const displayedCount = Math.min(safeTotal, safeVisible);
  const remainingCount = Math.max(0, safeTotal - displayedCount);
  const nextChunk = Math.min(safePageSize, remainingCount);
  return {
    displayedCount,
    remainingCount,
    nextChunk,
    hasMore: remainingCount > 0,
  };
}
