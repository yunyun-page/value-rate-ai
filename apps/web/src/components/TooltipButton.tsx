import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface TooltipButtonProps {
  /** Bold heading shown at the top of the tooltip popover */
  tooltipTitle?: string;
  /** Detailed explanation shown in the tooltip popover */
  tooltipDescription: string;
  /** Visible button label */
  children: React.ReactNode;
  /** Optional class names applied to the button */
  className?: string;
  /** Current pressed state for segmented controls and toggles */
  ariaPressed?: boolean;
  /** Disables the button action while keeping its tooltip reachable */
  disabled?: boolean;
  /** Click handler for the underlying control action */
  onClick?: () => void;
  /** Optional test identifier */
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

let activeTooltipOwner: string | null = null;
let closeActiveTooltip: (() => void) | null = null;

export function TooltipButton({
  tooltipTitle,
  tooltipDescription,
  children,
  className = '',
  ariaPressed,
  disabled,
  onClick,
  dataTestId,
}: TooltipButtonProps) {
  const tooltipId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isHoveredRef = useRef(false);
  const isFocusedRef = useRef(false);
  const isPopoverHoveredRef = useRef(false);
  const isPinnedRef = useRef(false);
  const isPointerDownRef = useRef(false);
  const pointerTypeRef = useRef<string | null>(null);
  const wasOpenBeforePointerDownRef = useRef(false);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const closeImmediately = useCallback(() => {
    clearCloseTimer();
    isHoveredRef.current = false;
    isFocusedRef.current = false;
    isPopoverHoveredRef.current = false;
    isPinnedRef.current = false;
    if (activeTooltipOwner === tooltipId) {
      activeTooltipOwner = null;
      closeActiveTooltip = null;
    }
    setIsOpen(false);
  }, [clearCloseTimer, tooltipId]);

  const openImmediately = useCallback(() => {
    clearCloseTimer();
    if (activeTooltipOwner !== tooltipId && closeActiveTooltip) {
      closeActiveTooltip();
    }
    activeTooltipOwner = tooltipId;
    closeActiveTooltip = closeImmediately;
    setIsOpen(true);
  }, [clearCloseTimer, closeImmediately, tooltipId]);

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      if (
        !isHoveredRef.current &&
        !isFocusedRef.current &&
        !isPopoverHoveredRef.current &&
        !isPinnedRef.current
      ) {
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
  }, [isOpen, tooltipTitle, tooltipDescription, updatePosition]);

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
      if (activeTooltipOwner === tooltipId) {
        activeTooltipOwner = null;
        closeActiveTooltip = null;
      }
    };
  }, [clearCloseTimer, tooltipId]);

  const handlePointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    isPointerDownRef.current = true;
    pointerTypeRef.current = event.pointerType;
    wasOpenBeforePointerDownRef.current = isOpen;
  };

  const handlePointerEnd = () => {
    isPointerDownRef.current = false;
  };

  const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    isPointerDownRef.current = false;

    // Touch devices have no hover: a tap toggles the tooltip while still
    // preserving the button's control action (except when aria-disabled).
    if (pointerTypeRef.current === 'touch' && event.detail > 0) {
      if (wasOpenBeforePointerDownRef.current) {
        isPinnedRef.current = false;
        closeImmediately();
      } else {
        isPinnedRef.current = true;
        openImmediately();
      }
    }

    pointerTypeRef.current = null;
    if (disabled) return;
    onClick?.();
  };

  const handleFocus = () => {
    if (isPointerDownRef.current) return;
    isFocusedRef.current = true;
    openImmediately();
  };

  const handleBlur = () => {
    isPointerDownRef.current = false;
    isFocusedRef.current = false;
    if (!isHoveredRef.current && !isPopoverHoveredRef.current) {
      closeImmediately();
    }
  };

  const handleTriggerPointerEnter = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === 'touch') return;
    isHoveredRef.current = true;
    openImmediately();
  };

  const handleTriggerPointerLeave = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === 'touch') return;
    isHoveredRef.current = false;
    scheduleClose();
  };

  const handlePopoverPointerEnter = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch') return;
    isPopoverHoveredRef.current = true;
    clearCloseTimer();
  };

  const handlePopoverPointerLeave = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch') return;
    isPopoverHoveredRef.current = false;
    scheduleClose();
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-pressed={ariaPressed}
        aria-disabled={disabled ? true : undefined}
        aria-describedby={isOpen ? tooltipId : undefined}
        data-testid={dataTestId}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onClick={handleClick}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onPointerEnter={handleTriggerPointerEnter}
        onPointerLeave={handleTriggerPointerLeave}
        className={className}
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
            className="max-w-[280px] rounded-btn border border-carbon-soft bg-carbon px-3 py-2 text-left text-xs font-normal leading-relaxed text-paper whitespace-normal shadow-overlay"
          >
            {tooltipTitle && (
              <div className="font-semibold text-paper">{tooltipTitle}</div>
            )}
            <div className={tooltipTitle ? 'mt-1 text-paper/90' : 'text-paper/90'}>
              {tooltipDescription}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
