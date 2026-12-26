import React from 'react';
import { ErrorBoundary } from './ErrorBoundary';
import type { BreakevenModel, BreakevenPlan, ProjectedTaskPreset } from '../lib/island-props';
import { useSubscriptionBreakeven } from '../hooks/useSubscriptionBreakeven';
import { BreakevenSection } from '../views/BreakevenView';

interface SubscriptionBreakevenProps {
  models?: BreakevenModel[];
  plans?: BreakevenPlan[];
  presets?: ProjectedTaskPreset[];
  compactPreview?: boolean;
}

export function SubscriptionBreakeven(props: SubscriptionBreakevenProps) {
  return (
    <ErrorBoundary label="구독 vs API 손익분기 계산기">
      <SubscriptionBreakevenInner {...props} />
    </ErrorBoundary>
  );
}

function SubscriptionBreakevenInner(props: SubscriptionBreakevenProps) {
  const bag = useSubscriptionBreakeven(props);
  return <BreakevenSection bag={bag} />;
}
