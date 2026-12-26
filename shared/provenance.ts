import type { Model, PricingProvenance, PricingProvenanceTier } from './schema';

export const CATALOG_SOURCE_URLS = {
  'models.dev': 'https://models.dev/api.json',
  openrouter: 'https://openrouter.ai/api/v1/models',
  'vercel-ai-gateway': 'https://ai-gateway.vercel.sh/v1/models',
  'artificial-analysis': 'https://artificialanalysis.ai/api/v2/language/models',
} as const;

export type CatalogSourceId = keyof typeof CATALOG_SOURCE_URLS;

export const CATALOG_SOURCE_DISPLAY_NAMES: Record<string, string> = {
  'first-party-doc': '1차 공식 문서',
  'models.dev': 'models.dev',
  openrouter: 'OpenRouter',
  'vercel-ai-gateway': 'Vercel AI Gateway',
  'artificial-analysis': 'Artificial Analysis',
  'static-seed': '정적 시드',
};

export interface ProvenanceCounts {
  'first-party-doc': number;
  'multi-catalog': number;
  'single-catalog': number;
  'static-seed': number;
  total: number;
}

export function summarizePricingProvenance(
  models: ReadonlyArray<Pick<Model, 'pricingProvenance'>>
): ProvenanceCounts {
  const counts: ProvenanceCounts = {
    'first-party-doc': 0,
    'multi-catalog': 0,
    'single-catalog': 0,
    'static-seed': 0,
    total: models.length,
  };
  for (const model of models) {
    counts[model.pricingProvenance.tier]++;
  }
  return counts;
}

export function formatProvenanceSummaryLine(counts: ProvenanceCounts): string {
  return `단가 출처 현황: 1차 문서 검증 ${counts['first-party-doc']} · 복수 카탈로그 ${counts['multi-catalog']} · 단일 카탈로그 ${counts['single-catalog']} · 정적 시드 ${counts['static-seed']} (전체 ${counts.total}개)`;
}

export function buildFirstPartyDocProvenance(
  docUrl: string,
  verifiedAt: string
): PricingProvenance {
  return {
    tier: 'first-party-doc',
    sources: ['first-party-doc'],
    pricingSourceUrl: docUrl,
    verifiedAt,
  };
}

export function buildCatalogProvenance(
  sources: CatalogSourceId[],
  verifiedAt: string
): { provenance: PricingProvenance; unitNote: string } {
  const uniqueSources = [...new Set(sources)];
  const primary = uniqueSources[0] ?? 'models.dev';
  const tier: PricingProvenanceTier =
    uniqueSources.length >= 2 ? 'multi-catalog' : 'single-catalog';
  const displayNames = uniqueSources.map((s) =>
    Object.hasOwn(CATALOG_SOURCE_DISPLAY_NAMES, s)
      ? CATALOG_SOURCE_DISPLAY_NAMES[s]
      : s
  );
  const unitNote =
    tier === 'multi-catalog'
      ? `복수 카탈로그 교차 검증 단가 (${displayNames.join(' · ')})`
      : `단일 카탈로그 동기화 단가 (${displayNames[0]})`;

  return {
    provenance: {
      tier,
      sources: uniqueSources,
      pricingSourceUrl: CATALOG_SOURCE_URLS[primary],
      verifiedAt,
    },
    unitNote,
  };
}

/**
 * 기존 unitNote 문자열을 명시적 PricingProvenance 레코드로 분류한다.
 * (마이그레이션 및 회귀 테스트용)
 */
export function classifyLegacyPricingProvenance(
  unitNote: string | null | undefined,
  verifiedAt: string,
  firstPartyDocUrl?: string | null
): { provenance: PricingProvenance; normalizedUnitNote: string | null } {
  const note = (unitNote ?? '').trim();

  if (
    firstPartyDocUrl &&
    (note.includes('1차 공식 문서 LLM 추출 단가') ||
      note.includes('주간 공식 문서 감사 인용 검증 단가'))
  ) {
    return {
      provenance: buildFirstPartyDocProvenance(firstPartyDocUrl, verifiedAt),
      normalizedUnitNote: note,
    };
  }

  if (note.includes('교차 검증 단가') || note.includes('복수 0% 카탈로그 교차합치 단가')) {
    const sources: CatalogSourceId[] = note.includes('Vercel')
      ? ['models.dev', 'vercel-ai-gateway']
      : ['models.dev', 'openrouter'];
    const { provenance, unitNote: normalized } = buildCatalogProvenance(
      sources,
      verifiedAt
    );
    return {
      provenance,
      normalizedUnitNote: note.includes('audit ')
        ? note
        : normalized,
    };
  }

  if (note.includes('models.dev')) {
    const { provenance, unitNote: normalized } = buildCatalogProvenance(
      ['models.dev'],
      verifiedAt
    );
    return { provenance, normalizedUnitNote: normalized };
  }

  if (note.includes('Vercel AI Gateway')) {
    const { provenance, unitNote: normalized } = buildCatalogProvenance(
      ['vercel-ai-gateway'],
      verifiedAt
    );
    return { provenance, normalizedUnitNote: normalized };
  }

  if (note.includes('OpenRouter')) {
    const { provenance, unitNote: normalized } = buildCatalogProvenance(
      ['openrouter'],
      verifiedAt
    );
    return { provenance, normalizedUnitNote: normalized };
  }

  if (note.includes('Artificial Analysis')) {
    const { provenance, unitNote: normalized } = buildCatalogProvenance(
      ['artificial-analysis'],
      verifiedAt
    );
    return { provenance, normalizedUnitNote: normalized };
  }

  return {
    provenance: {
      tier: 'static-seed',
      sources: ['static-seed'],
      pricingSourceUrl: null,
      verifiedAt,
    },
    normalizedUnitNote: note || null,
  };
}
