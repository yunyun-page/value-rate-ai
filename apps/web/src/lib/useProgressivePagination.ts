import { useCallback, useEffect, useRef, useState } from 'react';
import {
  computePaginationSummary,
  DESKTOP_BREAKPOINT_PX,
  DESKTOP_PAGE_SIZE,
  MOBILE_PAGE_SIZE,
  type PaginationSummary,
} from './pagination';

export interface ProgressivePaginationState extends PaginationSummary {
  pageSize: number;
  visibleCount: number;
  showMore: () => void;
  showAll: () => void;
}

/**
 * Viewport-aware progressive pagination hook with deterministic SSR output.
 * Initializes to MOBILE_PAGE_SIZE (12) on both server and initial client render
 * to avoid React hydration mismatches, then syncs to DESKTOP_PAGE_SIZE (20) on
 * viewports >= 768px via matchMedia.
 */
export function useProgressivePagination(
  totalCount: number,
  resetKey: string
): ProgressivePaginationState {
  const [pageSize, setPageSize] = useState<number>(MOBILE_PAGE_SIZE);
  const [visibleCount, setVisibleCount] = useState<number>(MOBILE_PAGE_SIZE);
  const hasExpandedRef = useRef<boolean>(false);
  const prevResetKeyRef = useRef<string>(resetKey);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }

    const mediaQuery = window.matchMedia(`(min-width: ${DESKTOP_BREAKPOINT_PX}px)`);
    const applyViewportPageSize = (isDesktop: boolean) => {
      const nextSize = isDesktop ? DESKTOP_PAGE_SIZE : MOBILE_PAGE_SIZE;
      setPageSize(nextSize);
      setVisibleCount((prev) => {
        if (!hasExpandedRef.current) {
          return nextSize;
        }
        return Math.max(prev, nextSize);
      });
    };

    applyViewportPageSize(mediaQuery.matches);

    const handleChange = (event: MediaQueryListEvent) => {
      applyViewportPageSize(event.matches);
    };

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleChange);
      return () => mediaQuery.removeEventListener('change', handleChange);
    }
    mediaQuery.addListener(handleChange);
    return () => mediaQuery.removeListener(handleChange);
  }, []);

  useEffect(() => {
    if (prevResetKeyRef.current !== resetKey) {
      prevResetKeyRef.current = resetKey;
      hasExpandedRef.current = false;
      setVisibleCount(pageSize);
    }
  }, [resetKey, pageSize]);

  const showMore = useCallback(() => {
    hasExpandedRef.current = true;
    setVisibleCount((prev) => prev + pageSize);
  }, [pageSize]);

  const showAll = useCallback(() => {
    hasExpandedRef.current = true;
    setVisibleCount(Math.max(totalCount, pageSize));
  }, [totalCount, pageSize]);

  const summary = computePaginationSummary(totalCount, visibleCount, pageSize);

  return {
    pageSize,
    visibleCount,
    showMore,
    showAll,
    ...summary,
  };
}
