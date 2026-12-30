import type { PlansPageModel } from './island-props';

export const PLANS_PAGE_MODELS_SCRIPT_ID = 'plans-page-models';

let serverModels: PlansPageModel[] | null = null;
let browserModelsCache: PlansPageModel[] | null = null;

export function serializePlansPageModels(models: PlansPageModel[]): string {
  return JSON.stringify(models).replaceAll('<', '\\u003c');
}

export function setServerPlansPageModels(models: PlansPageModel[]): void {
  serverModels = models;
}

export function resetPlansPageModelsCache(): void {
  serverModels = null;
  browserModelsCache = null;
}

export function readPlansPageModels(): PlansPageModel[] {
  if (typeof document === 'undefined') {
    return serverModels ?? [];
  }

  if (browserModelsCache !== null) {
    return browserModelsCache;
  }

  const scriptEl = document.getElementById(PLANS_PAGE_MODELS_SCRIPT_ID);
  const rawJson = scriptEl?.textContent?.trim();
  if (!rawJson) {
    return [];
  }

  try {
    const parsed = JSON.parse(rawJson) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }

    browserModelsCache = parsed as PlansPageModel[];
    return browserModelsCache;
  } catch {
    return [];
  }
}
