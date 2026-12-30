import type { APIRoute } from 'astro';
import { getVerifiedModels } from '../../../lib/data';
import { csvResponse, toCsv } from '../../../lib/csv';
import { calcSupplyCostPerIntelligence } from '../../../../../../shared/pricing';
import { selectBestSupplyEndpoint } from '../../../../../../packages/pricing-core/src/index';

export const GET: APIRoute = () => {
  const models = getVerifiedModels();
  const rows = models.map((m) => {
    const isText = m.modality === 'text';
    const supplySel = isText
      ? selectBestSupplyEndpoint(m, { priceBasis: 'router-min', includePlatformFee: false })
      : null;
    const supplyCost100m = supplySel?.costUsd ?? null;
    const aaGeneral = m.benchmarks.general;
    const cpi = isText ? calcSupplyCostPerIntelligence(supplyCost100m, aaGeneral) : null;
    const orHostCount = (m.hosts ?? []).filter(
      (h) => h.available && (h.router === 'openrouter' || h.hostId.startsWith('openrouter'))
    ).length;

    return [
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
      aaGeneral,
      m.benchmarks.coding,
      m.benchmarks.reasoning,
      supplyCost100m !== null ? Math.round(supplyCost100m * 10000) / 10000 : '',
      cpi !== null ? Math.round(cpi * 1_000_000) / 1_000_000 : '',
      orHostCount,
    ];
  });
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
    'aaIntelligenceIndex',
    'aaCoding',
    'aaReasoning',
    'supplyCost100mUsd',
    'costPerIntelligenceUsd',
    'openrouterHostCount',
  ];
  return csvResponse(toCsv(header, rows));
};
