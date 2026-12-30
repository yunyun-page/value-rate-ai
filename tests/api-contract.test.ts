import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { APIContext } from 'astro';
import { GET as getModels } from '../apps/web/src/pages/api/v1/models.json.ts';
import { GET as getPlans } from '../apps/web/src/pages/api/v1/plans.json.ts';
import { GET as getPresets } from '../apps/web/src/pages/api/v1/presets.json.ts';
import { GET as getBriefings } from '../apps/web/src/pages/api/v1/briefings.json.ts';
import { GET as getRankings } from '../apps/web/src/pages/api/v1/rankings.json.ts';
import { GET as getRouterPolicy } from '../apps/web/src/pages/api/v1/router-policy.json.ts';
import { GET as getHistory } from '../apps/web/src/pages/api/v1/history.json.ts';
import { GET as getCorrections } from '../apps/web/src/pages/api/v1/corrections.json.ts';
import { GET as getIndex } from '../apps/web/src/pages/api/v1/index.json.ts';
import { API_SCHEMA_VERSION, HistoryApiResponseSchema } from '../apps/web/src/lib/machine-readable';
import {
  ModelSchema,
  PriceHistoryListSchema,
  type PriceHistoryEntry,
} from '../shared/schema.ts';
import modelsFixture from '../data/models.json' with { type: 'json' };

const dummyContext = {} as APIContext;

describe('static API contract', () => {
  it('emits stable envelope schemaVersion and ISO timestamps across every endpoint', async () => {
    const handlers: Array<[string, () => Promise<Response> | Response]> = [
      ['models.json', () => getModels(dummyContext)],
      ['plans.json', () => getPlans(dummyContext)],
      ['presets.json', () => getPresets(dummyContext)],
      ['briefings.json', () => getBriefings(dummyContext)],
      ['rankings.json', () => getRankings(dummyContext)],
      ['router-policy.json', () => getRouterPolicy(dummyContext)],
      ['history.json', () => getHistory(dummyContext)],
      ['corrections.json', () => getCorrections(dummyContext)],
      ['index.json', () => getIndex(dummyContext)],
    ];
    for (const [name, handler] of handlers) {
      const res = await handler();
      assert.equal(res.status, 200, name);
      const payload = (await res.json()) as {
        schemaVersion: string;
        generatedAt: string;
        latestVerifiedAt: string;
        data?: unknown;
      };
      assert.equal(payload.schemaVersion, API_SCHEMA_VERSION, `${name} schemaVersion`);
      assert.ok(!Number.isNaN(Date.parse(payload.generatedAt)), `${name} generatedAt`);
      assert.ok(!Number.isNaN(Date.parse(payload.latestVerifiedAt)), `${name} latestVerifiedAt`);
      assert.ok('data' in payload, `${name} envelope data`);
    }
  });

  it('index manifest carries dataset hashes and provenance summary', async () => {
    const res = await getIndex(dummyContext);
    const payload = (await res.json()) as {
      data: {
        datasets: Array<{ id: string; path: string; hash: string; bytes: number; recordCount: number }>;
        provenanceSummary: { total: number; firstPartyDoc: number };
      };
    };
    assert.ok(payload.data.datasets.length >= 7, 'expected dataset manifest entries');
    for (const entry of payload.data.datasets) {
      assert.match(entry.hash, /^[0-9a-f]{16}$/, entry.id);
      assert.ok(entry.bytes > 0, entry.id);
    }
    assert.ok(payload.data.provenanceSummary.total > 0);
  });

  it('history payload preserves half-open intervals without overlapping spans', async () => {
    const res = await getHistory(dummyContext);
    assert.equal(res.status, 200);
    const raw = await res.json();
    const payload = HistoryApiResponseSchema.parse(raw);

    const allSeries = [...payload.data.models, ...payload.data.plans];
    for (const series of allSeries) {
      const entries: PriceHistoryEntry[] = series.entries;
      for (const entry of entries) {
        if (entry.to !== null) {
          assert.ok(entry.to > entry.from, `${series.id}: [${entry.from}, ${entry.to}) must be non-empty half-open`);
        }
      }
      for (let i = 0; i < entries.length; i++) {
        for (let j = i + 1; j < entries.length; j++) {
          const a = entries[i];
          const b = entries[j];
          const overlap = (a.to === null || a.to > b.from) && (b.to === null || b.to > a.from);
          assert.ok(!overlap, `${series.id}: spans [${a.from}, ${a.to}) and [${b.from}, ${b.to}) overlap`);
        }
      }
    }

    const adjacent = [
      { from: '2026-01-01', to: '2026-02-01' },
      { from: '2026-02-01', to: null },
    ];
    assert.equal(PriceHistoryListSchema.safeParse(adjacent).success, true);
    assert.equal(
      PriceHistoryListSchema.safeParse([
        { from: '2026-01-01', to: '2026-03-01' },
        { from: '2026-02-15', to: null },
      ]).success,
      false
    );
    assert.equal(
      PriceHistoryListSchema.safeParse([
        { from: '2026-01-01', to: null },
        { from: '2026-02-01', to: '2026-03-01' },
      ]).success,
      false
    );

    const baseModel = modelsFixture.find((m) => m.id === 'deepseek-deepseek-v4-pro')!;
    const overlappingModel = {
      ...baseModel,
      priceHistory: [
        { from: '2026-01-01', to: '2026-03-01' },
        { from: '2026-02-01', to: '2026-02-20' },
      ],
    };
    assert.equal(ModelSchema.safeParse(overlappingModel).success, false);
  });
});
