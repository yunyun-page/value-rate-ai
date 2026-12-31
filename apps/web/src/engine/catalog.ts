import type { PricingProvenanceTier } from '../../../../shared/schema';
import {
  compareCatalogModelsByValueDesc,
  type InitialCatalogModel,
  type CatalogTaskPreset,
} from '../lib/island-props';
import { supplyCostUsdForModel, valueRateBreakdownForPreset } from '../../../../shared/pricing';
import { formatUsdRate } from '../lib/format';

export type ModalityTab = 'all' | 'text' | 'audio' | 'image' | 'video';
export type ProvenanceFilter = 'all' | PricingProvenanceTier;
export type SortKey =
  | 'value-desc'
  | 'intelligence-desc'
  | 'cost-asc'
  | 'input-asc'
  | 'context-desc'
  | 'name-asc';
export type CatalogLoadStatus = 'idle' | 'loading' | 'loaded' | 'error';

export interface CatalogFilterInput {
  modality: ModalityTab;
  provenanceFilter: ProvenanceFilter;
  minContext: number;
  searchQuery: string;
  sortBy: SortKey;
}

export function filterCatalogModels(
  activeModels: InitialCatalogModel[],
  filter: CatalogFilterInput,
  preset: CatalogTaskPreset
): InitialCatalogModel[] {
  const q = filter.searchQuery.trim().toLowerCase();
  const breakdownOf = (m: InitialCatalogModel) => valueRateBreakdownForPreset(m, preset);
  return activeModels
    .filter((m) => {
      if (m.status === 'retired') return false;
      if (filter.modality !== 'all' && m.modality !== filter.modality) return false;
      if (filter.provenanceFilter !== 'all' && m.pricingProvenance.tier !== filter.provenanceFilter)
        return false;
      if (filter.minContext > 0 && (m.contextWindow ?? 0) < filter.minContext) return false;
      if (q) {
        const text = [m.name, m.provider, m.apiModelId, m.summary, ...(m.highlights ?? [])]
          .join(' ')
          .toLowerCase();
        if (!text.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (filter.sortBy === 'value-desc') {
        return compareCatalogModelsByValueDesc(a, b, preset);
      }
      if (filter.sortBy === 'intelligence-desc') {
        const ia = preset.modality === 'text' ? (a.benchmarks.general ?? null) : breakdownOf(a).performanceScore;
        const ib = preset.modality === 'text' ? (b.benchmarks.general ?? null) : breakdownOf(b).performanceScore;
        if (ia !== null && ib !== null && ia !== ib) return ib - ia;
        if ((ia === null) !== (ib === null)) return ia === null ? 1 : -1;
        return a.name.localeCompare(b.name);
      }
      if (filter.sortBy === 'cost-asc') {
        const ca =
          preset.modality === 'text'
            ? supplyCostUsdForModel(a).supplyCostUsd
            : breakdownOf(a).costPerTask;
        const cb =
          preset.modality === 'text'
            ? supplyCostUsdForModel(b).supplyCostUsd
            : breakdownOf(b).costPerTask;
        if (ca === null && cb === null) return 0;
        if (ca === null) return 1;
        if (cb === null) return -1;
        return ca - cb;
      }
      if (filter.sortBy === 'input-asc') {
        return (
          (a.officialPricing.inputPer1M ?? Number.POSITIVE_INFINITY) -
          (b.officialPricing.inputPer1M ?? Number.POSITIVE_INFINITY)
        );
      }
      if (filter.sortBy === 'context-desc') {
        return (b.contextWindow ?? 0) - (a.contextWindow ?? 0);
      }
      return a.name.localeCompare(b.name);
    });
}

export function formatTriple(
  inRate: number | null,
  cacheRate: number | null,
  outRate: number | null
): string {
  if (inRate === null && outRate === null) return '미공개';
  return `${formatUsdRate(inRate)} / ${formatUsdRate(cacheRate)} / ${formatUsdRate(outRate)}`;
}

export function isDefaultUnfilteredCatalogView(
  modality: ModalityTab,
  provenanceFilter: ProvenanceFilter,
  minContext: number,
  searchQuery: string
): boolean {
  return (
    modality === 'all' &&
    provenanceFilter === 'all' &&
    minContext === 0 &&
    searchQuery.trim() === ''
  );
}
