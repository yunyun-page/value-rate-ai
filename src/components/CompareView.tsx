import React from 'react';
import { ErrorBoundary } from './ErrorBoundary';
import type {
  CatalogTaskPreset,
  CompareModel,
  CompareModelIndexItem,
  ComparePlan,
  ComparePlanIndexItem,
} from '../lib/island-props';
import { useCompareView } from '../hooks/useCompareView';
import { CompareSection } from '../views/CompareViewPresentation';

interface CompareViewProps {
  initialPlans: ComparePlan[];
  initialModels: CompareModel[];
  planIndex: ComparePlanIndexItem[];
  modelIndex: CompareModelIndexItem[];
  defaultPlanIds: string[];
  defaultModelIdsByPreset: Record<string, string[]>;
  presetIds: string[];
  defaultPreset?: CatalogTaskPreset;
}

export function CompareView(props: CompareViewProps) {
  return (
    <ErrorBoundary label="나란히 비교">
      <CompareViewInner {...props} />
    </ErrorBoundary>
  );
}

function CompareViewInner(props: CompareViewProps) {
  const bag = useCompareView(props);
  return <CompareSection bag={bag} />;
}
