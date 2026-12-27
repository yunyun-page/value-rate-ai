import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  EPOCH_ZIP_URL,
  GENAI_PRICES_URL,
  LITELLM_URL,
  MODELS_DEV_URL,
  OPENROUTER_URL,
  VERCEL_GATEWAY_URL,
  prefetchEpochZip,
  prefetchJsonIsolated,
  prefetchStructuredCatalogs,
  type FetchFn,
} from '../scripts/sync/sources.ts';
import { runSync } from '../scripts/sync/index.ts';
import type { GeminiClient } from '../scripts/gemini-client.ts';
import modelsFixture from '../data/models.json' with { type: 'json' };
import plansFixture from '../data/plans.json' with { type: 'json' };
import briefingsFixture from '../data/briefings.json' with { type: 'json' };

const CATALOG_URLS = [
  MODELS_DEV_URL,
  OPENROUTER_URL,
  LITELLM_URL,
  VERCEL_GATEWAY_URL,
  GENAI_PRICES_URL,
] as const;

const CATALOG_SOURCES = [
  'tier1-modelsdev',
  'tier1-openrouter',
  'tier1-litellm',
  'tier1-vercel-gateway',
  'tier1-genai-prices',
] as const;

const DEFAULT_PAYLOADS: Record<string, unknown> = {
  [MODELS_DEV_URL]: { openai: { models: { 'gpt-test': { name: 'GPT Test' } } } },
  [OPENROUTER_URL]: { data: [{ id: 'openai/gpt-test' }] },
  [LITELLM_URL]: { 'gpt-test': { input_cost_per_token: 0.000001 } },
  [VERCEL_GATEWAY_URL]: { data: [{ id: 'openai/gpt-test' }] },
  [GENAI_PRICES_URL]: [{ id: 'openai', models: [{ id: 'gpt-test' }] }],
};

const ETAGS: Record<string, string> = {
  [MODELS_DEV_URL]: '"md-v1"',
  [OPENROUTER_URL]: '"or-v1"',
  [LITELLM_URL]: '"lm-v1"',
  [VERCEL_GATEWAY_URL]: '"vg-v1"',
  [GENAI_PRICES_URL]: '"gp-v1"',
};

function headerValue(init: RequestInit | undefined, name: string): string | null {
  return new Headers(init?.headers).get(name);
}

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe('conditional catalog and epoch prefetch caching', () => {
  const tempDirs: string[] = [];

  after(() => {
    for (const dir of tempDirs) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('caches 200 bodies with validators and serves subsequent 304 responses from cache with zero downloaded bytes', async () => {
    const cacheDir = join(makeTempDir('vr-cat-cache-'), 'nested-cache');
    tempDirs.push(resolve(cacheDir, '..'));
    const seenConditionalHeaders: Array<{ url: string; inm: string | null; ims: string | null }> = [];

    const coldFetch: FetchFn = async (url, init) => {
      seenConditionalHeaders.push({
        url,
        inm: headerValue(init, 'if-none-match'),
        ims: headerValue(init, 'if-modified-since'),
      });
      const body = JSON.stringify(DEFAULT_PAYLOADS[url] ?? {});
      const headers: Record<string, string> =
        url === OPENROUTER_URL
          ? { 'Last-Modified': 'Wed, 23 Dec 2026 00:00:00 GMT', ETag: ETAGS[url] }
          : { ETag: ETAGS[url] ?? '"default-v1"' };
      return new Response(body, { status: 200, headers });
    };

    const cold = await prefetchStructuredCatalogs(coldFetch, 5000, { cacheDir });
    assert.ok(cold.every((r) => r.ok));
    for (const entry of cold) {
      assert.equal(entry.ok && entry.meta?.status, 200);
      assert.equal(entry.ok && entry.meta?.fromCache, false);
      assert.equal(entry.ok && entry.meta?.notModified, false);
      assert.ok((entry.ok ? entry.meta?.downloadedBytes ?? 0 : 0) > 0);
    }
    assert.ok(seenConditionalHeaders.every((h) => h.inm === null && h.ims === null));

    for (const source of CATALOG_SOURCES) {
      assert.ok(existsSync(resolve(cacheDir, `${source}.body`)), `${source}.body cached`);
      const meta = JSON.parse(
        readFileSync(resolve(cacheDir, `${source}.meta.json`), 'utf-8')
      ) as Record<string, unknown>;
      assert.deepEqual(Object.keys(meta).sort(), ['etag', 'lastModified', 'url']);
    }

    const warmFetch: FetchFn = async (url, init) => {
      const inm = headerValue(init, 'if-none-match');
      if (inm !== (ETAGS[url] ?? '"default-v1"')) {
        throw new Error(`Unexpected If-None-Match for ${url}: ${String(inm)}`);
      }
      return new Response(null, { status: 304, headers: { ETag: inm } });
    };
    const warm = await prefetchStructuredCatalogs(warmFetch, 5000, { cacheDir });
    for (let i = 0; i < warm.length; i++) {
      const entry = warm[i];
      assert.equal(entry.ok, true);
      assert.deepEqual(entry.ok ? entry.data : null, cold[i].ok ? cold[i].data : null);
      assert.equal(entry.ok && entry.meta?.status, 304);
      assert.equal(entry.ok && entry.meta?.notModified, true);
      assert.equal(entry.ok && entry.meta?.fromCache, true);
      assert.equal(entry.ok ? entry.meta?.downloadedBytes : -1, 0);
    }
  });

  it('uses Last-Modified fallback when only Last-Modified validator exists', async () => {
    const cacheDir = makeTempDir('vr-lm-cache-');
    tempDirs.push(cacheDir);
    const lastModified = 'Wed, 23 Dec 2026 00:00:00 GMT';
    await prefetchStructuredCatalogs(async (url) => {
      return new Response(JSON.stringify(DEFAULT_PAYLOADS[url] ?? {}), {
        status: 200,
        headers: url === MODELS_DEV_URL ? { 'Last-Modified': lastModified } : {},
      });
    }, 5000, { cacheDir });

    let modelsDevIms: string | null = null;
    await prefetchStructuredCatalogs(async (url, init) => {
      if (url === MODELS_DEV_URL) {
        modelsDevIms = headerValue(init, 'if-modified-since');
        if (modelsDevIms === lastModified) {
          return new Response(null, { status: 304 });
        }
      }
      return new Response(JSON.stringify(DEFAULT_PAYLOADS[url] ?? {}), { status: 200 });
    }, 5000, { cacheDir });
    assert.equal(modelsDevIms, lastModified);
  });

  it('refreshes cache on changed 200 and serves 304 from updated body on next run', async () => {
    const cacheDir = makeTempDir('vr-refresh-cache-');
    tempDirs.push(cacheDir);
    const mdV1 = { openai: { models: { 'gpt-test': { name: 'V1' } } } };
    const mdV2 = { openai: { models: { 'gpt-test': { name: 'V2' } } } };

    await prefetchStructuredCatalogs(async (url) => {
      return new Response(JSON.stringify(url === MODELS_DEV_URL ? mdV1 : DEFAULT_PAYLOADS[url] ?? {}), {
        status: 200,
        headers: { ETag: url === MODELS_DEV_URL ? '"v1"' : '"other-v1"' },
      });
    }, 5000, { cacheDir });

    const changedRun = await prefetchStructuredCatalogs(async (url, init) => {
      if (url === MODELS_DEV_URL) {
        assert.equal(headerValue(init, 'if-none-match'), '"v1"');
        return new Response(JSON.stringify(mdV2), {
          status: 200,
          headers: { ETag: '"v2"' },
        });
      }
      return new Response(null, { status: 304 });
    }, 5000, { cacheDir });
    assert.equal(changedRun[0].ok && changedRun[0].meta?.notModified, false);
    assert.deepEqual(changedRun[0].ok ? changedRun[0].data : null, mdV2);

    const nextRun = await prefetchStructuredCatalogs(async (url, init) => {
      if (url === MODELS_DEV_URL) {
        assert.equal(headerValue(init, 'if-none-match'), '"v2"');
      }
      return new Response(null, { status: 304 });
    }, 5000, { cacheDir });
    assert.deepEqual(nextRun[0].ok ? nextRun[0].data : null, mdV2);
    assert.equal(nextRun[0].ok && nextRun[0].meta?.fromCache, true);
  });

  it('falls back to unconditional refetch when 304 arrives without cached body or with corrupt cached JSON', async () => {
    const cacheDir = makeTempDir('vr-fallback-cache-');
    tempDirs.push(cacheDir);

    // Unsolicited 304 on empty cache -> unconditional GET retry.
    const mdCalls: Array<string | null> = [];
    const noCacheResult = await prefetchStructuredCatalogs(async (url, init) => {
      if (url === MODELS_DEV_URL) {
        mdCalls.push(headerValue(init, 'if-none-match'));
        if (mdCalls.length === 1) return new Response(null, { status: 304 });
        return new Response(JSON.stringify(DEFAULT_PAYLOADS[url]), {
          status: 200,
          headers: { ETag: '"md-recovered"' },
        });
      }
      return new Response(JSON.stringify(DEFAULT_PAYLOADS[url] ?? {}), { status: 200 });
    }, 5000, { cacheDir });
    assert.deepEqual(mdCalls, [null, null]);
    assert.equal(noCacheResult[0].ok && noCacheResult[0].meta?.status, 200);

    // Corrupt cached JSON body -> 304 parse failure -> unconditional GET repair.
    writeFileSync(resolve(cacheDir, 'tier1-modelsdev.body'), '{ broken json', 'utf-8');
    writeFileSync(
      resolve(cacheDir, 'tier1-modelsdev.meta.json'),
      JSON.stringify({ url: MODELS_DEV_URL, etag: '"corrupt"', lastModified: null }),
      'utf-8'
    );
    const corruptCalls: Array<string | null> = [];
    const recovered = await prefetchStructuredCatalogs(async (url, init) => {
      if (url === MODELS_DEV_URL) {
        const inm = headerValue(init, 'if-none-match');
        corruptCalls.push(inm);
        if (inm === '"corrupt"') return new Response(null, { status: 304 });
        return new Response(JSON.stringify(DEFAULT_PAYLOADS[url]), {
          status: 200,
          headers: { ETag: '"md-repaired"' },
        });
      }
      return new Response(null, { status: 304 });
    }, 5000, { cacheDir });
    assert.deepEqual(corruptCalls, ['"corrupt"', null]);
    assert.deepEqual(recovered[0].ok ? recovered[0].data : null, DEFAULT_PAYLOADS[MODELS_DEV_URL]);
    assert.equal(recovered[0].ok && recovered[0].meta?.status, 200);

    const repairedCacheRun = await prefetchStructuredCatalogs(async (url, init) => {
      if (url === MODELS_DEV_URL) {
        assert.equal(headerValue(init, 'if-none-match'), '"md-repaired"');
        return new Response(null, { status: 304 });
      }
      return new Response(JSON.stringify(DEFAULT_PAYLOADS[url] ?? {}), { status: 200 });
    }, 5000, { cacheDir });
    assert.equal(repairedCacheRun[0].ok && repairedCacheRun[0].meta?.fromCache, true);
  });

  it('keeps HTTP failures as SourceFailure without masking with stale cache or leaking 304 into unconditional fetch', async () => {
    const cacheDir = makeTempDir('vr-error-cache-');
    tempDirs.push(cacheDir);
    await prefetchStructuredCatalogs(async (url) => {
      return new Response(JSON.stringify(DEFAULT_PAYLOADS[url] ?? {}), {
        status: 200,
        headers: { ETag: ETAGS[url] ?? '"v1"' },
      });
    }, 5000, { cacheDir });

    const failed = await prefetchStructuredCatalogs(async () => {
      return new Response('boom', { status: 500, statusText: 'Internal Server Error' });
    }, 5000, { cacheDir });
    for (const entry of failed) {
      assert.equal(entry.ok, false);
      assert.ok(!entry.ok && entry.failure.error.includes('HTTP 500'));
    }

    const unconditional304 = await prefetchJsonIsolated(
      'test-unconditional',
      MODELS_DEV_URL,
      async () => new Response(null, { status: 304, statusText: 'Not Modified' }),
      5000,
      undefined,
      (u) => u.hostname === 'models.dev'
    );
    assert.equal(unconditional304.ok, false);
    assert.ok(!unconditional304.ok && unconditional304.failure.error.includes('HTTP 304'));

    // Original cache body remains intact after HTTP 500.
    const afterError304 = await prefetchStructuredCatalogs(async () => {
      return new Response(null, { status: 304 });
    }, 5000, { cacheDir });
    assert.deepEqual(afterError304[0].ok ? afterError304[0].data : null, DEFAULT_PAYLOADS[MODELS_DEV_URL]);
  });

  it('caches Epoch ZIP binary and skips caching entirely when cacheDir is omitted', async () => {
    const cacheDir = makeTempDir('vr-epoch-cache-');
    tempDirs.push(cacheDir);
    const zipBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6]);

    const coldZip = await prefetchEpochZip(async (url) => {
      assert.equal(url, EPOCH_ZIP_URL);
      return new Response(new Uint8Array(zipBytes), {
        status: 200,
        headers: { ETag: '"epoch-v1"' },
      });
    }, 5000, { cacheDir });
    assert.equal(coldZip.ok, true);
    assert.ok(coldZip.ok && coldZip.buffer.equals(zipBytes));

    const warmZip = await prefetchEpochZip(async (_url, init) => {
      assert.equal(headerValue(init, 'if-none-match'), '"epoch-v1"');
      return new Response(null, { status: 304 });
    }, 5000, { cacheDir });
    assert.equal(warmZip.ok, true);
    assert.ok(warmZip.ok && warmZip.buffer.equals(zipBytes));
    assert.equal(warmZip.ok && warmZip.meta?.downloadedBytes, 0);
    assert.equal(warmZip.ok && warmZip.meta?.fromCache, true);

    let secondRunSawConditional = false;
    const noCacheFetch: FetchFn = async (_url, init) => {
      if (headerValue(init, 'if-none-match')) secondRunSawConditional = true;
      return new Response(JSON.stringify(DEFAULT_PAYLOADS[MODELS_DEV_URL]), {
        status: 200,
        headers: { ETag: '"nocache"' },
      });
    };
    await prefetchStructuredCatalogs(noCacheFetch, 5000);
    const res = await prefetchStructuredCatalogs(noCacheFetch, 5000);
    assert.equal(secondRunSawConditional, false);
    assert.equal(res[0].ok && res[0].meta?.fromCache, false);
  });
});

describe('runSync stage and fetch metrics', () => {
  it('populates stage durations, conditional fetch metrics, and LLM call counts while caching under rootDir', async () => {
    const rootDir = makeTempDir('vr-sync-metrics-');
    try {
      const catalogCalls: string[] = [];
      let phase: 'cold' | 'warm' = 'cold';

      const mockFetch: FetchFn = async (url, init) => {
        if ((CATALOG_URLS as readonly string[]).includes(url)) {
          catalogCalls.push(url);
          const inm = headerValue(init, 'if-none-match');
          if (phase === 'warm') {
            if (!inm) throw new Error(`Expected If-None-Match on warm run for ${url}`);
            return new Response(null, { status: 304, headers: { ETag: inm } });
          }
          return new Response(JSON.stringify(DEFAULT_PAYLOADS[url] ?? {}), {
            status: 200,
            headers: { ETag: ETAGS[url] ?? '"v1"' },
          });
        }
        if (url === EPOCH_ZIP_URL) {
          if (phase === 'warm') return new Response(null, { status: 304 });
          return new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), {
            status: 200,
            headers: { ETag: '"epoch-metrics-1"' },
          });
        }
        return new Response('<html><body>no changes</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      };

      const geminiStub = new Proxy(
        {
          getUsageSummary: () => ({
            flCalls: 2,
            midCalls: 1,
            byModel: { 'test-fl': 2, 'test-mid': 1 },
            exhaustedModels: [],
            errors: [],
          }),
        },
        {
          get(target, prop) {
            if (prop in target) {
              return (target as Record<PropertyKey, unknown>)[prop];
            }
            return async () => ({ ok: false, error: 'gemini-disabled-in-test', exhausted: false });
          },
        }
      ) as unknown as GeminiClient;

      const baseOpts = {
        dryRun: true,
        fetchFn: mockFetch,
        rootDir,
        timeoutMs: 1000,
        models: JSON.parse(JSON.stringify(modelsFixture.slice(0, 2))),
        plans: JSON.parse(JSON.stringify(plansFixture.slice(0, 1))),
        briefings: JSON.parse(JSON.stringify(briefingsFixture.slice(0, 2))),
        fingerprints: {},
        geminiClient: geminiStub,
        now: new Date('2026-12-27T00:00:00Z'),
      };

      const first = await runSync(baseOpts);
      const m1 = first.report.metrics;
      assert.ok(m1, 'metrics present on cold run');
      assert.ok(m1.durationMs >= 0);
      for (const stage of [
        'tier2-plans',
        'epoch-benchmarks',
        'structured-catalogs',
        'artificial-analysis',
        'fallback-benchmarks',
        'tier1-models',
      ]) {
        assert.ok(typeof m1.stages[stage]?.durationMs === 'number', `${stage} duration recorded`);
        assert.ok(m1.stages[stage].durationMs >= 0);
      }
      assert.deepEqual(
        m1.prefetches.catalogs.map((c) => c.source),
        [...CATALOG_SOURCES]
      );
      assert.ok(m1.prefetches.catalogs.every((c) => c.status === 200 && !c.notModified));
      assert.equal(m1.totals.cacheHitCount, 0);
      assert.ok(m1.totals.prefetchDownloadedBytes > 0);
      assert.deepEqual(m1.llm, { enabled: true, flCalls: 2, midCalls: 1, totalCalls: 3 });
      assert.equal(first.report.geminiUsage?.flCalls, 2);

      assert.ok(
        existsSync(resolve(rootDir, '.sync-state/catalog-cache/tier1-modelsdev.body')),
        'catalog cache persisted under rootDir/.sync-state/catalog-cache'
      );

      phase = 'warm';
      const second = await runSync(baseOpts);
      const m2 = second.report.metrics;
      assert.ok(m2);
      assert.equal(m2.totals.notModifiedCount, 6);
      assert.equal(m2.totals.cacheHitCount, 6);
      assert.equal(m2.prefetches.epochZip?.notModified, true);
      assert.ok(m2.prefetches.catalogs.every((c) => c.downloadedBytes === 0 && c.status === 304));
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
    }
  });
});
