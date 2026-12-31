import type { LeaderboardModel } from './island-props';

export const LEADERBOARD_MODELS_SCRIPT_ID = 'leaderboard-models';

let serverModels: LeaderboardModel[] | null = null;
let browserModelsCache: LeaderboardModel[] | null = null;

export function serializeLeaderboardModels(models: LeaderboardModel[]): string {
  return JSON.stringify(models).replaceAll('<', '\\u003c');
}

export function setServerLeaderboardModels(models: LeaderboardModel[]): void {
  serverModels = models;
}

export function resetLeaderboardModelsCache(): void {
  serverModels = null;
  browserModelsCache = null;
}

export function readLeaderboardModels(): LeaderboardModel[] {
  if (typeof document === 'undefined') {
    return serverModels ?? [];
  }

  if (browserModelsCache !== null) {
    return browserModelsCache;
  }

  const scriptEl = document.getElementById(LEADERBOARD_MODELS_SCRIPT_ID);
  const rawJson = scriptEl?.textContent?.trim();
  if (!rawJson) {
    return [];
  }

  try {
    const parsed = JSON.parse(rawJson) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }

    browserModelsCache = parsed as LeaderboardModel[];
    return browserModelsCache;
  } catch {
    return [];
  }
}
