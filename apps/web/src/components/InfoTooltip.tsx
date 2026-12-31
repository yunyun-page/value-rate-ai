import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface InfoTooltipProps {
  /** Explanatory text or node rendered inside the tooltip popover */
  content: React.ReactNode;
  /** Trigger button contents */
  children: React.ReactNode;
  /** Optional accessible label for the trigger button */
  ariaLabel?: string;
  /** Optional class names applied to the trigger button */
  className?: string;
  /** Optional class names applied to the popover surface */
  popoverClassName?: string;
  /** Optional test/selector identifier on the trigger button */
  dataTestId?: string;
}

interface PopoverCoords {
  top: number;
  left: number;
  placement: 'top' | 'bottom';
}

const CLOSE_DELAY_MS = 150;
const VIEWPORT_MARGIN = 12;
const POPOVER_GAP = 8;

export function InfoTooltip({
  content,
  children,
  ariaLabel,
  className = '',
  popoverClassName = '',
  dataTestId,
}: InfoTooltipProps) {
  const tooltipId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isHoveredRef = useRef(false);
  const isFocusedRef = useRef(false);
  const isPinnedRef = useRef(false);
  const isPointerDownRef = useRef(false);
  const wasOpenBeforePointerDownRef = useRef(false);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const closeImmediately = useCallback(() => {
    clearCloseTimer();
    isPinnedRef.current = false;
    setIsOpen(false);
  }, [clearCloseTimer]);

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      if (!isHoveredRef.current && !isFocusedRef.current && !isPinnedRef.current) {
        setIsOpen(false);
      }
    }, CLOSE_DELAY_MS);
  }, [clearCloseTimer]);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    const popover = popoverRef.current;
    if (!trigger || !popover) return;

    const triggerRect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    // Close if trigger has scrolled completely out of the viewport
    if (
      triggerRect.bottom < 0 ||
      triggerRect.top > vh ||
      triggerRect.right < 0 ||
      triggerRect.left > vw
    ) {
      closeImmediately();
      return;
    }

    const popoverRect = popover.getBoundingClientRect();
    const popoverWidth = popoverRect.width;
    const popoverHeight = popoverRect.height;

    const spaceAbove = triggerRect.top - VIEWPORT_MARGIN;
    const spaceBelow = vh - triggerRect.bottom - VIEWPORT_MARGIN;

    let placement: 'top' | 'bottom' = 'top';
    let top = triggerRect.top - popoverHeight - POPOVER_GAP;

    if (spaceAbove < popoverHeight + POPOVER_GAP && spaceBelow >= spaceAbove) {
      placement = 'bottom';
      top = triggerRect.bottom + POPOVER_GAP;
    }

    // Clamp vertically within viewport as a safety net
    top = Math.max(VIEWPORT_MARGIN, Math.min(top, vh - popoverHeight - VIEWPORT_MARGIN));

    const centeredLeft = triggerRect.left + triggerRect.width / 2 - popoverWidth / 2;
    const left = Math.max(
      VIEWPORT_MARGIN,
      Math.min(centeredLeft, vw - popoverWidth - VIEWPORT_MARGIN)
    );

    setCoords({ top, left, placement });
  }, [closeImmediately]);

  useLayoutEffect(() => {
    if (!isOpen) {
      setCoords(null);
      return;
    }
    updatePosition();
  }, [isOpen, content, updatePosition]);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closeImmediately();
      }
    };

    const handlePointerDownOutside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return;
      }
      isHoveredRef.current = false;
      isFocusedRef.current = false;
      closeImmediately();
    };

    const handleScrollOrResize = () => {
      updatePosition();
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDownOutside);
    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDownOutside);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
    };
  }, [isOpen, closeImmediately, updatePosition]);

  useEffect(() => {
    return () => {
      clearCloseTimer();
    };
  }, [clearCloseTimer]);

  const handlePointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    isPointerDownRef.current = true;
    wasOpenBeforePointerDownRef.current = isOpen;
  };

  const handleClick = () => {
    clearCloseTimer();
    if (isPointerDownRef.current) {
      isPointerDownRef.current = false;
      if (wasOpenBeforePointerDownRef.current && isPinnedRef.current) {
        isPinnedRef.current = false;
        setIsOpen(false);
      } else if (wasOpenBeforePointerDownRef.current && !isHoveredRef.current) {
        isPinnedRef.current = false;
        setIsOpen(false);
      } else {
        isPinnedRef.current = true;
        setIsOpen(true);
      }
      return;
    }

    // Keyboard activation via Enter or Space
    setIsOpen((prev) => {
      const next = !prev;
      isPinnedRef.current = next;
      return next;
    });
  };

  const handleFocus = () => {
    isFocusedRef.current = true;
    if (isPointerDownRef.current) return;
    clearCloseTimer();
    setIsOpen(true);
  };

  const handleBlur = (event: React.FocusEvent<HTMLButtonElement>) => {
    isFocusedRef.current = false;
    isPointerDownRef.current = false;
    const nextTarget = event.relatedTarget as Node | null;
    if (nextTarget && popoverRef.current?.contains(nextTarget)) {
      return;
    }
    isPinnedRef.current = false;
    if (!isHoveredRef.current) {
      setIsOpen(false);
    }
  };

  const handleTriggerPointerEnter = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === 'touch') return;
    isHoveredRef.current = true;
    clearCloseTimer();
    setIsOpen(true);
  };

  const handleTriggerPointerLeave = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === 'touch') return;
    isHoveredRef.current = false;
    scheduleClose();
  };

  const handlePopoverPointerEnter = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch') return;
    isHoveredRef.current = true;
    clearCloseTimer();
  };

  const handlePopoverPointerLeave = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch') return;
    isHoveredRef.current = false;
    scheduleClose();
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel}
        aria-expanded={isOpen}
        aria-describedby={isOpen ? tooltipId : undefined}
        data-info-tooltip-trigger=""
        data-testid={dataTestId}
        onPointerDown={handlePointerDown}
        onClick={handleClick}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onPointerEnter={handleTriggerPointerEnter}
        onPointerLeave={handleTriggerPointerLeave}
        className={`min-h-11 min-w-11 sm:min-h-6 sm:min-w-6 inline-flex items-center justify-center${className ? ` ${className}` : ''}`}
      >
        {children}
      </button>

      {isOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            id={tooltipId}
            role="tooltip"
            data-placement={coords?.placement ?? 'top'}
            onPointerEnter={handlePopoverPointerEnter}
            onPointerLeave={handlePopoverPointerLeave}
            style={{
              position: 'fixed',
              top: coords ? `${coords.top}px` : '-9999px',
              left: coords ? `${coords.left}px` : '-9999px',
              visibility: coords ? 'visible' : 'hidden',
              zIndex: 60,
            }}
            className={`max-w-[280px] rounded-btn border border-carbon-soft bg-carbon px-3 py-2 text-left text-xs font-normal leading-relaxed text-paper whitespace-normal shadow-overlay ${popoverClassName}`}
          >
            {content}
          </div>,
          document.body
        )}
    </>
  );
}
