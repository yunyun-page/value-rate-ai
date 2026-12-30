import type { CompareModel, CompareModelIndexItem, ComparePlanIndexItem } from '../lib/island-props';
import type { PricingWindow } from '../../../../shared/pricing';

export function compareEffectiveInputOf(
  m: CompareModel,
  pricingWindow: PricingWindow
): number | null {
  if (pricingWindow === 'off-peak' && m.officialPricing.offPeakPricing?.inputPer1M != null) {
    return m.officialPricing.offPeakPricing.inputPer1M;
  }
  return m.officialPricing.inputPer1M;
}

export function filterComparePickerItems(
  allItems: (ComparePlanIndexItem | CompareModelIndexItem)[],
  pickerQuery: string
): (ComparePlanIndexItem | CompareModelIndexItem)[] {
  const q = pickerQuery.trim().toLowerCase();
  if (!q) return allItems;
  return allItems.filter((item) => {
    const vendor = 'vendor' in item ? item.vendor : '';
    const provider = 'provider' in item ? item.provider : '';
    return `${item.name} ${item.id} ${vendor} ${provider}`.toLowerCase().includes(q);
  });
}

export function buildPickerStatusMessage(filteredCount: number, totalCount: number): string {
  return filteredCount === 0
    ? '검색어와 일치하는 항목이 없습니다.'
    : `전체 ${totalCount}개 중 ${filteredCount}개 표시 중.`;
}
