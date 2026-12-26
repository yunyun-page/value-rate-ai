import React from 'react';
import { ErrorBoundary } from './ErrorBoundary';
import type { LeaderboardModel, ProjectedTaskPreset } from '../lib/island-props';
import { useTaskCostLeaderboard } from '../hooks/useTaskCostLeaderboard';
import { LeaderboardSection } from '../views/LeaderboardView';

interface TaskCostLeaderboardProps {
  models: LeaderboardModel[];
  presets: ProjectedTaskPreset[];
  activeModelCount?: number;
  activePlanCount: number;
}

export function TaskCostLeaderboard(props: TaskCostLeaderboardProps) {
  return (
    <ErrorBoundary label="작업별 가성비 리더보드">
      <TaskCostLeaderboardInner {...props} />
    </ErrorBoundary>
  );
}

function TaskCostLeaderboardInner({
  models,
  presets,
  activeModelCount,
  activePlanCount,
}: TaskCostLeaderboardProps) {
  const ctrl = useTaskCostLeaderboard(models, presets, activeModelCount);
  return (
    <LeaderboardSection
      ctrl={ctrl}
      models={models}
      presets={presets}
      activePlanCount={activePlanCount}
    />
  );
}
