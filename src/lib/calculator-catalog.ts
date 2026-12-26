import type {
  OptimizerModel,
  OptimizerPlan,
  ProjectedTaskPreset,
} from './island-props';

export const CALCULATOR_CATALOG_SCRIPT_ID = 'calculator-catalog';

export interface CalculatorCatalog {
  models: OptimizerModel[];
  plans: OptimizerPlan[];
  presets: ProjectedTaskPreset[];
}

const EMPTY_CATALOG: CalculatorCatalog = {
  models: [],
  plans: [],
  presets: [],
};

let serverCatalog: CalculatorCatalog | null = null;
let browserCatalogCache: CalculatorCatalog | null = null;

export function serializeCalculatorCatalog(catalog: CalculatorCatalog): string {
  return JSON.stringify(catalog).replaceAll('<', '\\u003c');
}

export function setServerCalculatorCatalog(catalog: CalculatorCatalog): void {
  serverCatalog = catalog;
}

export function resetCalculatorCatalogCache(): void {
  serverCatalog = null;
  browserCatalogCache = null;
}

export function readCalculatorCatalog(): CalculatorCatalog {
  if (typeof document === 'undefined') {
    return serverCatalog ?? EMPTY_CATALOG;
  }

  if (browserCatalogCache !== null) {
    return browserCatalogCache;
  }

  const scriptEl = document.getElementById(CALCULATOR_CATALOG_SCRIPT_ID);
  const rawJson = scriptEl?.textContent?.trim();
  if (!rawJson) {
    return EMPTY_CATALOG;
  }

  try {
    const parsed = JSON.parse(rawJson) as Partial<CalculatorCatalog> | null;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !Array.isArray(parsed.models) ||
      !Array.isArray(parsed.plans) ||
      !Array.isArray(parsed.presets)
    ) {
      return EMPTY_CATALOG;
    }

    browserCatalogCache = {
      models: parsed.models,
      plans: parsed.plans,
      presets: parsed.presets,
    };
    return browserCatalogCache;
  } catch {
    return EMPTY_CATALOG;
  }
}
