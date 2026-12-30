import React from 'react';

type ToggleGroupLabelProps =
  | { 'aria-label': string; 'aria-labelledby'?: string }
  | { 'aria-label'?: string; 'aria-labelledby': string };

export type ToggleGroupProps = Omit<
  React.HTMLAttributes<HTMLDivElement>,
  'role' | 'aria-label' | 'aria-labelledby'
> &
  ToggleGroupLabelProps;

export function ToggleGroup({ children, ...props }: ToggleGroupProps) {
  return (
    <div role="group" {...props}>
      {children}
    </div>
  );
}
