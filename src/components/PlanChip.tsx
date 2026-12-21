import React from 'react';

export type PlanChipVariant = 'chip' | 'action' | 'signal' | 'card';

interface PlanChipProps {
  planId: string;
  label?: string;
  variant?: PlanChipVariant;
  className?: string;
  children?: React.ReactNode;
}

const VARIANT_CLASSES: Record<PlanChipVariant, string> = {
  chip: 'vr-plan-chip',
  action:
    'inline-flex items-center gap-1 rounded-btn border border-hairline bg-paper px-2.5 py-1.5 text-xs font-semibold text-primary hover:bg-stone-low transition-colors',
  signal: 'vr-badge vr-badge--signal hover:bg-signal hover:text-carbon transition-colors',
  card: 'ledger-card p-5 flex flex-col justify-between gap-4 h-full hover:bg-stone-low',
};

export function planDetailHref(planId: string): string {
  return `/plans?open=${encodeURIComponent(planId)}`;
}

export function PlanChip({
  planId,
  label,
  variant = 'chip',
  className,
  children,
}: PlanChipProps) {
  const combinedClass = className
    ? `${VARIANT_CLASSES[variant]} ${className}`
    : VARIANT_CLASSES[variant];

  return (
    <a href={planDetailHref(planId)} className={combinedClass}>
      {children ?? label}
    </a>
  );
}
