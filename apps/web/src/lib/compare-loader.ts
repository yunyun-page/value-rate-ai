import type { Model, Plan, TaskPreset } from '../../../../shared/schema';
import {
  projectCompareModels,
  projectComparePlans,
  projectCompareTaskPresets,
  type CatalogTaskPreset,
  type CompareModel,
  type ComparePlan,
} from './island-props';

type FetchFn = typeof fetch;

let cachedModels: CompareModel[] | null = null;
let inflightModels: Promise<CompareModel[]> | null = null;

let cachedPlans: ComparePlan[] | null = null;
let inflightPlans: Promise<ComparePlan[]> | null = null;

let cachedTaskPresets: CatalogTaskPreset[] | null = null;
let inflightTaskPresets: Promise<CatalogTaskPreset[]> | null = null;

async function fetchApiDataArray<T>(url: string, fetchImpl: FetchFn): Promise<T[]> {
  const response = await fetchImpl(url, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${response.status}`);
  }
  const payload = (await response.json()) as { data?: unknown };
  if (!payload || !Array.isArray(payload.data)) {
    throw new Error(`Invalid API envelope from ${url}`);
  }
  return payload.data as T[];
}

export function loadCompareModels(fetchImpl: FetchFn = fetch): Promise<CompareModel[]> {
  if (cachedModels) {
    return Promise.resolve(cachedModels);
  }
  if (inflightModels) {
    return inflightModels;
  }

  inflightModels = fetchApiDataArray<Model>('/api/v1/models.json', fetchImpl)
    .then((models) => {
      const projected = projectCompareModels(models);
      cachedModels = projected;
      return projected;
    })
    .finally(() => {
      inflightModels = null;
    });

  return inflightModels;
}

export function loadComparePlans(fetchImpl: FetchFn = fetch): Promise<ComparePlan[]> {
  if (cachedPlans) {
    return Promise.resolve(cachedPlans);
  }
  if (inflightPlans) {
    return inflightPlans;
  }

  inflightPlans = fetchApiDataArray<Plan>('/api/v1/plans.json', fetchImpl)
    .then((plans) => {
      const projected = projectComparePlans(plans);
      cachedPlans = projected;
      return projected;
    })
    .finally(() => {
      inflightPlans = null;
    });

  return inflightPlans;
}

export function resetCompareCatalogCache(): void {
  cachedModels = null;
  inflightModels = null;
  cachedPlans = null;
  inflightPlans = null;
  cachedTaskPresets = null;
  inflightTaskPresets = null;
}

export function loadCompareTaskPresets(fetchImpl: FetchFn = fetch): Promise<CatalogTaskPreset[]> {
  if (cachedTaskPresets) {
    return Promise.resolve(cachedTaskPresets);
  }
  if (inflightTaskPresets) {
    return inflightTaskPresets;
  }

  inflightTaskPresets = fetchApiDataArray<TaskPreset>('/api/v1/presets.json', fetchImpl)
    .then((rawPresets) => {
      const projected = projectCompareTaskPresets(rawPresets);
      cachedTaskPresets = projected;
      return projected;
    })
    .finally(() => {
      inflightTaskPresets = null;
    });

  return inflightTaskPresets;
}
