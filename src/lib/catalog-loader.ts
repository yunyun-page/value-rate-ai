import type { Model } from '../../shared/schema';
import type { ApiEnvelope } from './machine-readable';
import { projectCatalogModels, type CatalogModel } from './island-props';

export const MODELS_CATALOG_API_URL = '/api/v1/models.json';

let cachedFullCatalog: CatalogModel[] | null = null;
let inFlightCatalogPromise: Promise<CatalogModel[]> | null = null;

export function getCachedFullCatalogModels(): CatalogModel[] | null {
  return cachedFullCatalog;
}

export function resetFullCatalogModelsCache(): void {
  cachedFullCatalog = null;
  inFlightCatalogPromise = null;
}

export async function loadFullCatalogModels(
  fetchImpl: typeof fetch = fetch
): Promise<CatalogModel[]> {
  if (cachedFullCatalog !== null) {
    return cachedFullCatalog;
  }
  if (inFlightCatalogPromise !== null) {
    return inFlightCatalogPromise;
  }

  const request = (async () => {
    const response = await fetchImpl(MODELS_CATALOG_API_URL, {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error(`Failed to load models catalog: HTTP ${response.status}`);
    }
    const payload = (await response.json()) as Partial<ApiEnvelope<Model[]>>;
    if (!payload || !Array.isArray(payload.data)) {
      throw new Error('Invalid models catalog response payload');
    }
    const projected = projectCatalogModels(payload.data);
    cachedFullCatalog = projected;
    return projected;
  })();

  inFlightCatalogPromise = request;
  try {
    return await request;
  } finally {
    if (inFlightCatalogPromise === request) {
      inFlightCatalogPromise = null;
    }
  }
}
