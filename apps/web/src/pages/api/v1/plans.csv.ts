import type { APIRoute } from 'astro';
import { getVerifiedPlans } from '../../../lib/data';
import { csvResponse, toCsv } from '../../../lib/csv';

export const GET: APIRoute = () => {
  const plans = getVerifiedPlans();
  const rows = plans.map((p) => [
    p.id,
    p.vendor,
    p.name,
    p.category,
    p.priceTier,
    p.monthlyPriceUsd,
    p.annualMonthlyPriceUsd,
    p.quotaType,
    p.quotaSummary,
    p.overagePolicy,
    p.monthlyCreditAllowanceUsd,
    p.overageCreditMultiplier,
    p.includedModelIds.join('|'),
    p.status,
    p.lastVerifiedAt,
    p.sourceUrls[0] ?? '',
  ]);
  const header = [
    'id',
    'vendor',
    'name',
    'category',
    'priceTier',
    'monthlyPriceUsd',
    'annualMonthlyPriceUsd',
    'quotaType',
    'quotaSummary',
    'overagePolicy',
    'monthlyCreditAllowanceUsd',
    'overageCreditMultiplier',
    'includedModelIds',
    'status',
    'lastVerifiedAt',
    'sourceUrl',
  ];
  return csvResponse(toCsv(header, rows));
};
