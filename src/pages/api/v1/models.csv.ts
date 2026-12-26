import type { APIRoute } from 'astro';
import { getVerifiedModels } from '../../../lib/data';
import { csvResponse, toCsv } from '../../../lib/csv';

export const GET: APIRoute = () => {
  const models = getVerifiedModels();
  const rows = models.map((m) => [
    m.id,
    m.apiModelId,
    m.name,
    m.provider,
    m.modality,
    m.status,
    m.performanceTier,
    m.officialPricing.inputPer1M,
    m.officialPricing.cachedInputPer1M,
    m.officialPricing.outputPer1M,
    m.officialPricing.cacheWriteInputPer1M,
    m.pricingProvenance.tier,
    m.pricingProvenance.verifiedAt,
    m.sourceUrls[0] ?? '',
  ]);
  const header = [
    'id',
    'apiModelId',
    'name',
    'provider',
    'modality',
    'status',
    'performanceTier',
    'inputPer1M',
    'cachedInputPer1M',
    'outputPer1M',
    'cacheWriteInputPer1M',
    'provenanceTier',
    'verifiedAt',
    'sourceUrl',
  ];
  return csvResponse(toCsv(header, rows));
};
