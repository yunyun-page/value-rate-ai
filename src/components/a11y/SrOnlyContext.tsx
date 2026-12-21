import React from 'react';

export interface SrOnlyContextProps {
  children: React.ReactNode;
  /** Leading separator placed inside the visually hidden span (default: single space). */
  prefix?: string;
}

export function SrOnlyContext({ children, prefix = ' ' }: SrOnlyContextProps) {
  if (children === null || children === undefined || children === '') {
    return null;
  }

  return (
    <span className="sr-only">
      {prefix}
      {children}
    </span>
  );
}
