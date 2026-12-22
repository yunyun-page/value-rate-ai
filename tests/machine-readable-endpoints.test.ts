import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { APIContext } from 'astro';
import {
  BriefingsDatasetSchema,
  FirstPartyUrlSchema,
  ModelsDatasetSchema,
  PlansDatasetSchema,
  TaskPresetsDatasetSchema,
  type Model,
} from '../shared/schema.ts';
import {
  allowedModalitiesForPreset,
  costPerTaskFromPreset,
  intelligenceForPreset,
  markParetoOptimal,
  valueRateBreakdownForPreset,
} from '../shared/pricing.ts';
import {
  API_SCHEMA_VERSION,
  BriefingsApiResponseSchema,
  ModelsApiResponseSchema,
  PlansApiResponseSchema,
  PresetsApiResponseSchema,
  RankingsApiResponseSchema,
  RouterPolicyApiResponseSchema,
  buildDatasetJsonLd,
  buildRankingsPayload,
  buildRouterPolicyPayload,
  buildRssXml,
  escapeXml,
  type RankingEntry,
} from '../src/lib/machine-readable.ts';
import { GET as getModels } from '../src/pages/api/v1/models.json.ts';
import { GET as getPlans } from '../src/pages/api/v1/plans.json.ts';
import { GET as getPresets } from '../src/pages/api/v1/presets.json.ts';
import { GET as getBriefings } from '../src/pages/api/v1/briefings.json.ts';
import { GET as getRankings } from '../src/pages/api/v1/rankings.json.ts';
import { GET as getRouterPolicy } from '../src/pages/api/v1/router-policy.json.ts';
import { GET as getOpenApi } from '../src/pages/api/v1/openapi.json.ts';
import { GET as getRss } from '../src/pages/rss.xml.ts';
import { GET as getLlmsTxt } from '../src/pages/llms.txt.ts';

const dummyContext = {} as APIContext;
const rootDir = process.cwd();

const rawModels = ModelsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(rootDir, 'data/models.json'), 'utf-8'))
);
const rawPlans = PlansDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(rootDir, 'data/plans.json'), 'utf-8'))
);
const rawPresets = TaskPresetsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(rootDir, 'data/task-presets.json'), 'utf-8'))
);
const rawBriefings = BriefingsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(rootDir, 'data/briefings.json'), 'utf-8'))
);

describe('static JSON API endpoints (/api/v1/*.json)', () => {
  it('models.json returns valid envelope matching ModelsDatasetSchema and 1st-party URLs', async () => {
    const res = await getModels(dummyContext);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /application\/json/);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');

    const payload = ModelsApiResponseSchema.parse(await res.json());
    assert.equal(payload.schemaVersion, API_SCHEMA_VERSION);
    assert.equal(payload.data.length, rawModels.length);
    for (const model of payload.data) {
      for (const url of model.sourceUrls) {
        assert.equal(FirstPartyUrlSchema.safeParse(url).success, true, url);
      }
    }
  });

  it('plans.json returns valid envelope matching PlansDatasetSchema', async () => {
    const res = await getPlans(dummyContext);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');

    const payload = PlansApiResponseSchema.parse(await res.json());
    assert.equal(payload.schemaVersion, API_SCHEMA_VERSION);
    assert.equal(payload.data.length, rawPlans.length);
  });

  it('presets.json returns valid envelope matching all 5 task presets', async () => {
    const res = await getPresets(dummyContext);
    assert.equal(res.status, 200);

    const payload = PresetsApiResponseSchema.parse(await res.json());
    assert.equal(payload.schemaVersion, API_SCHEMA_VERSION);
    assert.equal(payload.data.length, rawPresets.length);
    assert.deepEqual(
      payload.data.map((p) => p.id),
      rawPresets.map((p) => p.id)
    );
  });

  it('briefings.json returns valid envelope sorted newest-first', async () => {
    const res = await getBriefings(dummyContext);
    assert.equal(res.status, 200);

    const payload = BriefingsApiResponseSchema.parse(await res.json());
    assert.equal(payload.schemaVersion, API_SCHEMA_VERSION);
    assert.equal(payload.data.length, rawBriefings.length);
    for (let i = 1; i < payload.data.length; i++) {
      assert.ok(
        payload.data[i - 1].detectedAt >= payload.data[i].detectedAt,
        'briefings should be sorted descending by detectedAt'
      );
    }
  });

  it('rankings.json matches valueRateBreakdownForPreset and markParetoOptimal across all 5 presets', async () => {
    const res = await getRankings(dummyContext);
    assert.equal(res.status, 200);

    const payload = RankingsApiResponseSchema.parse(await res.json());
    assert.equal(payload.schemaVersion, API_SCHEMA_VERSION);
    assert.equal(payload.data.presets.length, rawPresets.length);

    for (const preset of rawPresets) {
      const presetBlock = payload.data.presets.find((p) => p.presetId === preset.id);
      assert.ok(presetBlock, `missing preset ${preset.id} in rankings.json`);

      const allowed = allowedModalitiesForPreset(preset);
      const eligible = rawModels.filter(
        (m) => m.status === 'active' && allowed.includes(m.modality)
      );
      const expectedPareto = markParetoOptimal(
        eligible,
        preset,
        (m) => costPerTaskFromPreset(m, preset),
        (m) => intelligenceForPreset(m, preset.id)
      );

      assert.equal(presetBlock.rankings.length, eligible.length, preset.id);

      for (const model of eligible) {
        const entry: RankingEntry | undefined = presetBlock.rankings.find(
          (r) => r.modelId === model.id
        );
        assert.ok(entry, `missing model ${model.id} in preset ${preset.id}`);

        const expected = valueRateBreakdownForPreset(model, preset);
        assert.equal(entry.valueScore, expected.valueScore, `${preset.id}:${model.id} valueScore`);
        assert.equal(entry.costPerTask, expected.costPerTask, `${preset.id}:${model.id} costPerTask`);
        assert.equal(entry.costPerTaskUsd, expected.costPerTask, `${preset.id}:${model.id} costPerTaskUsd`);
        assert.equal(entry.performanceScore, expected.performanceScore, `${preset.id}:${model.id} performanceScore`);
        assert.equal(entry.costScore, expected.costScore, `${preset.id}:${model.id} costScore`);
        assert.equal(entry.isPareto, expectedPareto.get(model.id) ?? false, `${preset.id}:${model.id} isPareto`);
        assert.deepEqual(
          entry.pricingProvenance,
          model.pricingProvenance,
          `${preset.id}:${model.id} pricingProvenance`
        );
      }

      const expectedParetoIds = new Set(
        eligible.filter((m) => expectedPareto.get(m.id)).map((m) => m.id)
      );
      assert.deepEqual(new Set(presetBlock.paretoModelIds), expectedParetoIds, preset.id);
    }
  });

  it('router-policy.json exposes consistent Pareto frontier and fallback chains across all 5 presets', async () => {
    const res = await getRouterPolicy(dummyContext);
    assert.equal(res.status, 200);

    const payload = RouterPolicyApiResponseSchema.parse(await res.json());
    assert.equal(payload.schemaVersion, API_SCHEMA_VERSION);
    assert.deepEqual(
      Object.keys(payload.data.presets).sort(),
      rawPresets.map((p) => p.id).sort()
    );

    const rankingsPayload = buildRankingsPayload(rawModels, rawPresets);
    for (const presetBlock of rankingsPayload.data.presets) {
      const policy = payload.data.presets[presetBlock.presetId];
      assert.ok(policy, presetBlock.presetId);
      assert.deepEqual(
        policy.paretoFrontier.map((c) => c.modelId),
        presetBlock.paretoModelIds,
        `${presetBlock.presetId} paretoFrontier`
      );
      for (const candidate of policy.paretoFrontier) {
        assert.equal(candidate.isPareto, true);
        assert.notEqual(candidate.costPerTaskUsd, null);
        assert.notEqual(candidate.performanceScore, null);
      }
      // Fallback chain must have no duplicate model IDs
      const fallbackIds = policy.fallbackChain.map((c) => c.modelId);
      assert.equal(new Set(fallbackIds).size, fallbackIds.length);
    }
  });

  it('all 7 /api/v1/*.json handlers emit compact JSON without indentation or trailing newline', async () => {
    const endpoints: Array<[string, typeof getModels]> = [
      ['models.json', getModels],
      ['plans.json', getPlans],
      ['presets.json', getPresets],
      ['briefings.json', getBriefings],
      ['rankings.json', getRankings],
      ['router-policy.json', getRouterPolicy],
      ['openapi.json', getOpenApi],
    ];

    for (const [name, handler] of endpoints) {
      const res = await handler(dummyContext);
      assert.equal(res.status, 200, `${name} status`);
      assert.match(res.headers.get('content-type') ?? '', /application\/json/, `${name} content-type`);
      assert.equal(res.headers.get('access-control-allow-origin'), '*', `${name} CORS`);

      const body = await res.text();
      assert.equal(
        body,
        JSON.stringify(JSON.parse(body)),
        `${name} response body should be compact JSON`
      );
    }
  });
});

describe('null-preserving pricing and benchmark rules', () => {
  it('preserves null for undisclosed pricing and benchmarks in rankings and router policy', () => {
    const undisclosedModel: Model = {
      ...structuredClone(rawModels[0]),
      id: 'synthetic-undisclosed-model',
      apiModelId: 'synthetic/undisclosed',
      name: 'Synthetic Undisclosed',
      modality: 'text',
      status: 'active',
      benchmarks: {
        general: null,
        coding: null,
        reasoning: null,
        sourceUrl: null,
      },
      officialPricing: {
        inputPer1M: null,
        outputPer1M: null,
        cachedInputPer1M: null,
        longContextThreshold: null,
        longContextInputPer1M: null,
        longContextCachedInputPer1M: null,
        longContextOutputPer1M: null,
        batchDiscountPercent: null,
        unitNote: 'Undisclosed enterprise rate',
      },
    };

    const rankings = buildRankingsPayload([undisclosedModel, ...rawModels], rawPresets);
    const coding = rankings.data.presets.find((p) => p.presetId === 'coding')!;
    const entry = coding.rankings.find((r) => r.modelId === 'synthetic-undisclosed-model')!;
    assert.ok(entry);
    assert.equal(entry.rank, null);
    assert.equal(entry.costPerTask, null);
    assert.equal(entry.costPerTaskUsd, null);
    assert.equal(entry.batchCostPerTaskUsd, null);
    assert.equal(entry.effectiveRatePer1M, null);
    assert.equal(entry.performanceScore, null);
    assert.equal(entry.costScore, null);
    assert.equal(entry.valueScore, null);
    assert.equal(entry.metric, null);
    assert.equal(entry.isPareto, false);

    const policy = buildRouterPolicyPayload([undisclosedModel], rawPresets);
    const codingPolicy = policy.data.presets['coding'];
    assert.equal(codingPolicy.bestValue, null);
    assert.equal(codingPolicy.lowestCost, null);
    assert.equal(codingPolicy.highestPerformance, null);
    assert.deepEqual(codingPolicy.paretoFrontier, []);
    assert.deepEqual(codingPolicy.fallbackChain, []);
  });
});

describe('OpenAPI 3.1.0, RSS 2.0, llms.txt, and headers', () => {
  it('openapi.json documents all /api/v1/*.json routes, envelopes, and nullable pricing fields', async () => {
    const res = await getOpenApi(dummyContext);
    assert.equal(res.status, 200);

    const spec = (await res.json()) as {
      openapi: string;
      paths: Record<string, unknown>;
      components: {
        schemas: {
          OfficialPricing: { properties: Record<string, { type: string[] }> };
          ModelsEnvelope: { required: string[] };
        };
      };
    };

    assert.equal(spec.openapi, '3.1.0');
    const expectedPaths = [
      '/api/v1/models.json',
      '/api/v1/plans.json',
      '/api/v1/presets.json',
      '/api/v1/briefings.json',
      '/api/v1/rankings.json',
      '/api/v1/router-policy.json',
      '/api/v1/openapi.json',
    ];
    for (const p of expectedPaths) {
      assert.ok(spec.paths[p], `OpenAPI missing path ${p}`);
    }

    assert.deepEqual(spec.components.schemas.ModelsEnvelope.required, [
      'schemaVersion',
      'generatedAt',
      'latestVerifiedAt',
      'data',
    ]);
    assert.deepEqual(spec.components.schemas.OfficialPricing.properties.inputPer1M.type, [
      'number',
      'null',
    ]);
    assert.deepEqual(spec.components.schemas.OfficialPricing.properties.outputPer1M.type, [
      'number',
      'null',
    ]);
    assert.deepEqual(spec.components.schemas.OfficialPricing.properties.cachedInputPer1M.type, [
      'number',
      'null',
    ]);
  });

  it('rss.xml produces valid RSS 2.0 XML containing every verified briefing', async () => {
    const res = await getRss(dummyContext);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /application\/rss\+xml/);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');

    const xml = await res.text();
    assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.match(xml, /<rss version="2\.0" xmlns:atom="http:\/\/www\.w3\.org\/2005\/Atom">/);
    assert.match(xml, /<channel>/);
    assert.match(xml, /<\/channel>\s*<\/rss>/);

    const itemMatches = xml.match(/<item>/g) ?? [];
    assert.equal(itemMatches.length, rawBriefings.length);

    for (const briefing of rawBriefings) {
      assert.ok(
        xml.includes(`<guid isPermaLink="false">${escapeXml(briefing.id)}</guid>`),
        `missing guid for ${briefing.id}`
      );
      assert.ok(
        xml.includes(`<title>${escapeXml(briefing.title)}</title>`),
        `missing title for ${briefing.id}`
      );
    }

    // Verify XML escaping on special characters
    const specialXml = buildRssXml([
      {
        ...rawBriefings[0],
        id: 'brief-xml-escape-test',
        title: 'Price < $0.50 & "Fast" > \'Old\'',
        summary: 'Summary with <tags> & entities',
      },
    ]);
    assert.ok(specialXml.includes('&lt; $0.50 &amp; &quot;Fast&quot; &gt; &apos;Old&apos;'));
    assert.ok(!specialXml.includes('<tags>'));
  });

  it('llms.txt lists all machine-readable endpoints, schemas, and update cadence', async () => {
    const res = await getLlmsTxt(dummyContext);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/plain/);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');

    const text = await res.text();
    for (const path of [
      '/api/v1/models.json',
      '/api/v1/plans.json',
      '/api/v1/presets.json',
      '/api/v1/briefings.json',
      '/api/v1/rankings.json',
      '/api/v1/router-policy.json',
      '/api/v1/openapi.json',
      '/rss.xml',
      '/llms.txt',
    ]) {
      assert.ok(text.includes(path), `llms.txt missing ${path}`);
    }
    assert.match(text, /00:00 UTC/);
    assert.match(text, /null/);
  });

  it('Dataset JSON-LD includes valid Schema.org Dataset metadata and distributions', () => {
    const jsonLd = buildDatasetJsonLd();
    assert.equal(jsonLd['@context'], 'https://schema.org');
    assert.equal(jsonLd['@type'], 'Dataset');
    assert.ok(jsonLd.distribution.length >= 8);
    assert.ok(jsonLd.distribution.some((d) => d.contentUrl.endsWith('/api/v1/models.json')));
    assert.ok(jsonLd.distribution.some((d) => d.contentUrl.endsWith('/rss.xml')));
  });

  it('public/_headers configures CORS, Content-Type, and Cache-Control for /api/v1/*, /rss.xml, and /llms.txt', () => {
    const headersPath = resolve(rootDir, 'public/_headers');
    assert.ok(existsSync(headersPath), 'public/_headers must exist');
    const content = readFileSync(headersPath, 'utf-8');
    assert.match(content, /^\/api\/v1\/\*/m);
    assert.match(content, /^\/rss\.xml/m);
    assert.match(content, /^\/llms\.txt/m);
    assert.match(content, /Access-Control-Allow-Origin:\s*\*/);
    assert.match(content, /Content-Type:\s*application\/json; charset=utf-8/);
    assert.match(content, /Content-Type:\s*application\/rss\+xml; charset=utf-8/);
    assert.match(content, /Content-Type:\s*text\/plain; charset=utf-8/);
    assert.match(content, /Cache-Control:/);
  });
});

const distDir = resolve(rootDir, 'dist');
describe('built static artifacts in dist/ (when present)', () => {
  it('verifies all emitted JSON, RSS, llms.txt, headers, and HTML discovery tags under dist/', (t) => {
    if (!existsSync(distDir)) {
      t.skip('dist/ has not been built yet (runs after npm run build)');
      return;
    }

    const expectedFiles = [
      'api/v1/models.json',
      'api/v1/plans.json',
      'api/v1/presets.json',
      'api/v1/briefings.json',
      'api/v1/rankings.json',
      'api/v1/router-policy.json',
      'api/v1/openapi.json',
      'rss.xml',
      'llms.txt',
      '_headers',
    ];

    for (const rel of expectedFiles) {
      const fullPath = resolve(distDir, rel);
      assert.ok(existsSync(fullPath), `missing dist/${rel}`);
      const sizeBytes = statSync(fullPath).size;
      assert.ok(sizeBytes > 0, `dist/${rel} should not be empty`);
      if (rel.endsWith('.json')) {
        assert.ok(sizeBytes < 1_000_000, `dist/${rel} exceeds 1 MB (${sizeBytes} bytes)`);
        const content = readFileSync(fullPath, 'utf-8');
        assert.equal(
          content,
          JSON.stringify(JSON.parse(content)),
          `dist/${rel} should be compact JSON`
        );
      }
    }

    ModelsApiResponseSchema.parse(
      JSON.parse(readFileSync(resolve(distDir, 'api/v1/models.json'), 'utf-8'))
    );
    PlansApiResponseSchema.parse(
      JSON.parse(readFileSync(resolve(distDir, 'api/v1/plans.json'), 'utf-8'))
    );
    PresetsApiResponseSchema.parse(
      JSON.parse(readFileSync(resolve(distDir, 'api/v1/presets.json'), 'utf-8'))
    );
    BriefingsApiResponseSchema.parse(
      JSON.parse(readFileSync(resolve(distDir, 'api/v1/briefings.json'), 'utf-8'))
    );
    RankingsApiResponseSchema.parse(
      JSON.parse(readFileSync(resolve(distDir, 'api/v1/rankings.json'), 'utf-8'))
    );
    RouterPolicyApiResponseSchema.parse(
      JSON.parse(readFileSync(resolve(distDir, 'api/v1/router-policy.json'), 'utf-8'))
    );

    const indexHtml = readFileSync(resolve(distDir, 'index.html'), 'utf-8');
    assert.ok(
      indexHtml.includes('<link rel="alternate" type="application/rss+xml" href="/rss.xml"'),
      'index.html missing RSS alternate link'
    );
    assert.ok(
      indexHtml.includes('<link rel="alternate" type="application/openapi+json" href="/api/v1/openapi.json"'),
      'index.html missing OpenAPI alternate link'
    );
    const ldMatch = indexHtml.match(
      /<script type="application\/ld\+json">([\s\S]*?)<\/script>/
    );
    assert.ok(ldMatch, 'index.html missing application/ld+json script block');
    const ldJson = JSON.parse(ldMatch[1]) as { '@type': string; '@context': string };
    assert.equal(ldJson['@context'], 'https://schema.org');
    assert.equal(ldJson['@type'], 'Dataset');
  });
});
