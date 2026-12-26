import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export interface ScrollablePillStripProps {
  children: React.ReactNode;
  /** Accessible name for the inner role="group" pill strip */
  ariaLabel: string;
  /** Accessible label for the previous (left) scroll cue button */
  prevLabel?: string;
  /** Accessible label for the next (right) scroll cue button */
  nextLabel?: string;
  /** Optional data-testid for the previous scroll cue button */
  prevTestId?: string;
  /** Optional data-testid for the next scroll cue button */
  nextTestId?: string;
  /** Extra classes for the outer relative wrapper (e.g. "min-w-0") */
  wrapperClassName?: string;
  /** Extra classes for the inner .pill-scroller element (e.g. "pill-scroller--wrap-sm") */
  className?: string;
  /** Hide scroll cues at sm+ breakpoint when the strip wraps on sm+ */
  hideCuesOnSm?: boolean;
  /** Horizontal scroll distance per cue click in pixels */
  scrollStep?: number;
}

const OVERFLOW_TOLERANCE_PX = 2;

export function ScrollablePillStrip({
  children,
  ariaLabel,
  prevLabel = '이전 항목 보기',
  nextLabel = '다음 항목 보기',
  prevTestId,
  nextTestId,
  wrapperClassName = '',
  className = '',
  hideCuesOnSm = false,
  scrollStep = 180,
}: ScrollablePillStripProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [canScrollPrev, setCanScrollPrev] = useState(false);
  const [canScrollNext, setCanScrollNext] = useState(false);

  const updateScrollState = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    setCanScrollPrev(el.scrollLeft > OVERFLOW_TOLERANCE_PX);
    setCanScrollNext(
      maxScroll > OVERFLOW_TOLERANCE_PX && el.scrollLeft < maxScroll - OVERFLOW_TOLERANCE_PX
    );
  }, []);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;

    updateScrollState();

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        updateScrollState();
      });
      resizeObserver.observe(el);
    }

    window.addEventListener('resize', updateScrollState);

    let cancelled = false;
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready.then(() => {
        if (!cancelled) updateScrollState();
      });
    }

    return () => {
      cancelled = true;
      resizeObserver?.disconnect();
      window.removeEventListener('resize', updateScrollState);
    };
  }, [updateScrollState, children]);

  const scrollByDelta = useCallback((delta: number) => {
    const el = scrollerRef.current;
    if (!el) return;
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollBy({
      left: delta,
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
    });
  }, []);

  const responsiveCueClass = hideCuesOnSm ? ' sm:hidden' : '';

  return (
    <div className={`relative ${wrapperClassName}`.trim()}>
      <div
        ref={scrollerRef}
        role="group"
        aria-label={ariaLabel}
        onScroll={updateScrollState}
        className={`pill-scroller focus-safe-scroller ${className}`.trim()}
      >
        {children}
      </div>

      {canScrollPrev && (
        <>
          <div
            aria-hidden="true"
            className={`pill-scroller-fade pill-scroller-fade--left${responsiveCueClass}`}
          />
          <button
            type="button"
            aria-label={prevLabel}
            data-testid={prevTestId}
            onClick={() => scrollByDelta(-scrollStep)}
            className={`pill-scroller-cue pill-scroller-cue--prev${responsiveCueClass}`}
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>
        </>
      )}

      {canScrollNext && (
        <>
          <div
            aria-hidden="true"
            className={`pill-scroller-fade pill-scroller-fade--right${responsiveCueClass}`}
          />
          <button
            type="button"
            aria-label={nextLabel}
            data-testid={nextTestId}
            onClick={() => scrollByDelta(scrollStep)}
            className={`pill-scroller-cue pill-scroller-cue--next${responsiveCueClass}`}
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </>
      )}
    </div>
  );
}
