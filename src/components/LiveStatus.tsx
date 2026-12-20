import React, { useEffect, useRef, useState } from 'react';

export interface LiveStatusProps {
  /** Status text to announce. Empty string / null / undefined keeps the live region mounted and quiet. */
  message?: string | null;
  /** Optional debounce delay in milliseconds before committing updates. Defaults to 0 (immediate). */
  debounceMs?: number;
  /** When true, hides the container visually with `sr-only` while keeping it in the accessibility tree. */
  visuallyHidden?: boolean;
  /**
   * When false, suppresses announcing the initial `message` on first mount so page load stays quiet.
   * Defaults to `false` when `visuallyHidden` is true, and `true` when visible.
   */
  announceOnMount?: boolean;
  /**
   * Optional monotonic key/counter. Changing this value forces a re-announcement even when
   * `message` has the exact same string value as the previous announcement.
   */
  announcementKey?: number | string;
  /** ARIA live-region role. Defaults to "status" per WCAG 2.2 ARIA22. */
  role?: 'status' | 'alert';
  /** ARIA live politeness level. Defaults to "polite" for status and "assertive" for alert. */
  politeness?: 'polite' | 'assertive';
  /** CSS class names applied when the status region is visible and non-empty. */
  className?: string;
  /** Optional DOM id. */
  id?: string;
  /** Wrapper element tag. Defaults to "div". */
  as?: 'div' | 'p' | 'span';
}

const REANNOUNCE_RESET_MS = 20;

export function LiveStatus({
  message,
  debounceMs = 0,
  visuallyHidden = false,
  announceOnMount,
  announcementKey,
  role = 'status',
  politeness,
  className,
  id,
  as: Tag = 'div',
}: LiveStatusProps) {
  const normalized = message ?? '';
  const shouldAnnounceOnMount = announceOnMount ?? !visuallyHidden;
  const ariaLive = politeness ?? (role === 'alert' ? 'assertive' : 'polite');

  const [announced, setAnnounced] = useState<string>(() =>
    shouldAnnounceOnMount ? normalized : ''
  );

  const initialPayloadRef = useRef<{ message: string; key: number | string | undefined }>({
    message: normalized,
    key: announcementKey,
  });
  const hasChangedRef = useRef<boolean>(false);
  const lastCommittedRef = useRef<string>(shouldAnnounceOnMount ? normalized : '');

  useEffect(() => {
    if (!shouldAnnounceOnMount && !hasChangedRef.current) {
      if (
        normalized === initialPayloadRef.current.message &&
        announcementKey === initialPayloadRef.current.key
      ) {
        return;
      }
      hasChangedRef.current = true;
    }

    let debounceTimer: ReturnType<typeof setTimeout> | undefined;
    let reannounceTimer: ReturnType<typeof setTimeout> | undefined;

    const commit = () => {
      if (normalized === '') {
        lastCommittedRef.current = '';
        setAnnounced('');
        return;
      }

      if (normalized === lastCommittedRef.current) {
        setAnnounced('');
        reannounceTimer = setTimeout(() => {
          setAnnounced(normalized);
        }, REANNOUNCE_RESET_MS);
        return;
      }

      lastCommittedRef.current = normalized;
      setAnnounced(normalized);
    };

    if (debounceMs > 0 && normalized !== '') {
      debounceTimer = setTimeout(commit, debounceMs);
    } else {
      commit();
    }

    return () => {
      if (debounceTimer !== undefined) clearTimeout(debounceTimer);
      if (reannounceTimer !== undefined) clearTimeout(reannounceTimer);
    };
  }, [normalized, announcementKey, debounceMs, shouldAnnounceOnMount]);

  const resolvedClassName = visuallyHidden
    ? className
      ? `sr-only ${className}`
      : 'sr-only'
    : announced
      ? className
      : 'sr-only';

  return (
    <Tag
      id={id}
      role={role}
      aria-live={ariaLive}
      aria-atomic="true"
      className={resolvedClassName}
    >
      {announced}
    </Tag>
  );
}
