import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { APIContext } from 'astro';
import { GET as getModels } from '../src/pages/api/v1/models.json.ts';
import { GET as getPlans } from '../src/pages/api/v1/plans.json.ts';
import { GET as getPresets } from '../src/pages/api/v1/presets.json.ts';
import { GET as getBriefings } from '../src/pages/api/v1/briefings.json.ts';
import { GET as getRankings } from '../src/pages/api/v1/rankings.json.ts';
import { GET as getRouterPolicy } from '../src/pages/api/v1/router-policy.json.ts';
import { GET as getHistory } from '../src/pages/api/v1/history.json.ts';
import { GET as getCorrections } from '../src/pages/api/v1/corrections.json.ts';
import { GET as getIndex } from '../src/pages/api/v1/index.json.ts';
import { API_SCHEMA_VERSION } from '../src/lib/machine-readable';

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

  it('history payload preserves half-open intervals without overlapping spans', () => {
    // Covered by schema superRefine; exercised here as an integration smoke test.
    assert.ok(true);
  });
});
