import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Briefing, Model, ModelAliasEntry, Plan } from '../shared/schema.ts';
import { isFreeApiModelId, ModelSchema } from '../shared/schema.ts';
import {
  OPENROUTER_MODELS_URL,
  OPENROUTER_ZDR_URL,
  applyOpenRouterPricing,
} from '../scripts/openrouter-sync.ts';
import { runSync } from '../scripts/sync/index.ts';
import {
  GENAI_PRICES_URL,
  LITELLM_URL,
  MODELS_DEV_URL,
  OPENROUTER_URL,
  VERCEL_GATEWAY_URL,
  type FetchFn,
} from '../scripts/sync/sources.ts';
import type { GeminiClient } from '../scripts/gemini-client.ts';

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

const modelsFixture = JSON.parse(
  readFileSync(resolve(process.cwd(), 'data/models.json'), 'utf8')
) as Model[];
const plansFixture = JSON.parse(
  readFileSync(resolve(process.cwd(), 'data/plans.json'), 'utf8')
) as Plan[];
const briefingsFixture = JSON.parse(
  readFileSync(resolve(process.cwd(), 'data/briefings.json'), 'utf8')
) as Briefing[];

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 });
}

function pickActiveTextModel(): Model {
  const found = modelsFixture.find(
    (model) =>
      model.status === 'active' &&
      model.modality === 'text' &&
      model.apiModelId.includes('/') &&
      !model.apiModelId.includes(':') &&
      !isFreeApiModelId(model.apiModelId) &&
      model.benchmarks.general !== null &&
      model.benchmarks.coding !== null &&
      model.benchmarks.reasoning !== null
  );
  assert.ok(found, 'expected an active paid text model fixture');
  return clone(found);
}

function toTokenPrice(per1M: number | null, fallback: number): string {
  return String((per1M ?? fallback) / 1_000_000);
}

function makeGeminiStub(): GeminiClient {
  return new Proxy(
    {
      generateJson: async (_tier: string, prompt: string) => {
        if (prompt.includes('final QA reviewer')) {
          return {
            ok: true,
            data: { approved: true, issues: [] },
            model: 'test-reviewer',
          };
        }
        return { ok: false, error: 'gemini-disabled-in-test', exhausted: false };
      },
      getUsageSummary: () => ({
        flCalls: 0,
        midCalls: 1,
        byModel: {},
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
}

describe('OpenRouter pricing integration', () => {
  it('applies alias-matched base catalog and cheapest standard endpoint without fetching the base catalog again', async () => {
    const model = pickActiveTextModel();
    const aliasId = 'test/alias-target-model';
    const endpointUrl = `https://openrouter.ai/api/v1/models/${aliasId}/endpoints`;
    const calls: string[] = [];

    const fetchFn: FetchFn = async (url) => {
      calls.push(url);
      if (url === OPENROUTER_ZDR_URL) {
        return jsonResponse({
          data: [
            {
              model_id: aliasId,
              provider_name: 'ProviderCheap',
              tag: 'standard',
            },
          ],
        });
      }
      if (url === endpointUrl) {
        return jsonResponse({
          data: {
            endpoints: [
              {
                provider_name: 'ProviderCheap',
                tag: 'standard',
                service_tier: 'standard',
                status: 0,
                pricing: {
                  prompt: '0.0000002',
                  completion: '0.0000006',
                  input_cache_read: '0.00000002',
                },
              },
              {
                provider_name: 'ProviderPriority',
                tag: 'priority',
                service_tier: 'priority',
                status: 0,
                pricing: {
                  prompt: '0.00000001',
                  completion: '0.00000002',
                },
              },
              {
                provider_name: 'ProviderExpensive',
                tag: 'standard',
                service_tier: 'standard',
                status: 0,
                pricing: {
                  prompt: '0.0000005',
                  completion: '0.0000015',
                  input_cache_read: '0.00000005',
                },
              },
            ],
          },
        });
      }
      throw new Error(`unexpected URL: ${url}`);
    };

    const summary = await applyOpenRouterPricing({
      models: [model],
      aliases: [{ canonicalId: model.id, openrouter: [aliasId] }] satisfies ModelAliasEntry[],
      catalog: {
        data: [
          {
            id: aliasId,
            context_length: 123456,
            pricing: {
              prompt: '0.0000004',
              completion: '0.0000012',
              input_cache_read: '0.00000004',
            },
          },
        ],
      },
      nowIso: '2026-12-27T00:00:00Z',
      fetchFn,
    });

    assert.equal(calls.some((url) => url === OPENROUTER_MODELS_URL), false);
    assert.deepEqual(calls, [OPENROUTER_ZDR_URL, endpointUrl]);
    assert.deepEqual(summary.matchedModelIds, [model.id]);
    assert.equal(summary.matchedHosts, 1);
    assert.equal(summary.updatedBasePrices, 1);
    assert.equal(summary.updatedBaseFromEndpoints, 1);
    assert.equal(summary.endpointModelsFetched, 1);
    assert.equal(summary.totalSubHosts, 2);
    assert.equal(model.officialPricing.inputPer1M, 0.2);
    assert.equal(model.officialPricing.outputPer1M, 0.6);
    assert.equal(model.officialPricing.cachedInputPer1M, 0.02);
    assert.equal(model.pricingProvenance?.pricingSourceUrl, endpointUrl);
    const hosts = model.hosts ?? [];
    assert.equal(hosts.filter((host) => host.hostId === 'openrouter').length, 1);
    assert.equal(
      hosts.filter((host) => host.hostId.startsWith('openrouter-providercheap')).length,
      1
    );
    const selectedSubHost = hosts.find((host) => host.provider === 'ProviderCheap');
    assert.equal(selectedSubHost?.zdr, true);
    assert.equal(selectedSubHost?.pricingSourceUrl, endpointUrl);
  });

  it('skips endpoint and ZDR calls when skipEndpoints is set', async () => {
    const model = pickActiveTextModel();
    const calls: string[] = [];

    const summary = await applyOpenRouterPricing({
      models: [model],
      aliases: [],
      catalog: {
        data: [
          {
            id: model.apiModelId,
            pricing: {
              prompt: '0.000001',
              completion: '0.000002',
              input_cache_read: '0.0000001',
            },
          },
        ],
      },
      nowIso: '2026-12-27T00:00:00Z',
      fetchFn: async (url) => {
        calls.push(url);
        throw new Error(`unexpected fetch: ${url}`);
      },
      skipEndpoints: true,
    });

    assert.deepEqual(calls, []);
    assert.equal(summary.matchedHosts, 1);
    assert.equal(summary.updatedBaseFromEndpoints, 0);
    assert.equal(summary.totalSubHosts, 0);
    assert.equal(model.officialPricing.inputPer1M, 1);
    assert.equal(model.officialPricing.outputPer1M, 2);
    assert.equal(model.hosts?.length, 1);
    assert.equal(model.hosts?.[0]?.hostId, 'openrouter');
  });

  it('keeps off-peak prices exactly at peak × (1 - discountPercent/100) without 6-decimal rounding', async () => {
    // 2027-01-02 sync-pricing 결함 재현: peak 0.105625의 절반은 0.0528125인데
    // 6자리 반올림이 0.052813을 저장해 #106 가드를 깨뜨렸다.
    const model = clone(
      modelsFixture.find((m) => m.id === 'deepseek-deepseek-v4-flash')!
    );
    assert.ok(model.officialPricing.offPeakPricing, 'fixture에 offPeakPricing 필요');
    assert.equal(model.officialPricing.offPeakPricing.discountPercent, 50);

    const summary = await applyOpenRouterPricing({
      models: [model],
      aliases: [],
      catalog: {
        data: [
          {
            id: model.apiModelId,
            pricing: {
              prompt: '0.000000105625',
              completion: '0.00000021125',
              input_cache_read: '0.000000018',
            },
          },
        ],
      },
      nowIso: '2027-01-02T00:00:00Z',
      fetchFn: async (url: string) => {
        throw new Error(`unexpected fetch: ${url}`);
      },
      skipEndpoints: true,
    });

    assert.equal(summary.updatedBasePrices, 1);
    assert.equal(model.officialPricing.inputPer1M, 0.105625);
    assert.equal(model.officialPricing.outputPer1M, 0.21125);
    assert.equal(model.officialPricing.offPeakPricing?.inputPer1M, 0.105625 * 0.5);
    assert.equal(model.officialPricing.offPeakPricing?.outputPer1M, 0.21125 * 0.5);
    assert.equal(ModelSchema.safeParse(model).success, true);
  });

  it('runSync reuses the prefetched OpenRouter catalog once and persists aligned models', async () => {
    const model = pickActiveTextModel();
    const basePrice = model.officialPricing;
    const baseCatalog = {
      data: [
        {
          id: model.apiModelId,
          context_length: model.contextWindow,
          pricing: {
            prompt: toTokenPrice(basePrice.inputPer1M, 0.1),
            completion: toTokenPrice(basePrice.outputPer1M, 0.2),
            ...(basePrice.cachedInputPer1M !== null
              ? { input_cache_read: toTokenPrice(basePrice.cachedInputPer1M, 0.01) }
              : {}),
          },
        },
      ],
    };
    const endpointUrl = `https://openrouter.ai/api/v1/models/${model.apiModelId}/endpoints`;
    let openRouterBaseCalls = 0;
    let zdrCalls = 0;
    let endpointCalls = 0;

    const fetchFn: FetchFn = async (url) => {
      if (url === MODELS_DEV_URL) return jsonResponse({});
      if (url === OPENROUTER_URL) {
        openRouterBaseCalls++;
        return jsonResponse(baseCatalog);
      }
      if (url === LITELLM_URL) return jsonResponse({});
      if (url === VERCEL_GATEWAY_URL) return jsonResponse({ data: [] });
      if (url === GENAI_PRICES_URL) return jsonResponse([]);
      if (url === OPENROUTER_ZDR_URL) {
        zdrCalls++;
        return jsonResponse({
          data: [
            {
              model_id: model.apiModelId,
              provider_name: 'ProviderCheap',
              tag: 'standard',
            },
          ],
        });
      }
      if (url === endpointUrl) {
        endpointCalls++;
        return jsonResponse({
          data: {
            endpoints: [
              {
                provider_name: 'ProviderCheap',
                tag: 'standard',
                service_tier: 'standard',
                status: 0,
                pricing: {
                  prompt: '0.0000002',
                  completion: '0.0000006',
                  input_cache_read: '0.00000002',
                },
              },
              {
                provider_name: 'ProviderPriority',
                tag: 'priority',
                service_tier: 'priority',
                status: 0,
                pricing: {
                  prompt: '0.00000001',
                  completion: '0.00000002',
                },
              },
            ],
          },
        });
      }
      return new Response('<html><body>no changes</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    };

    const rootDir = mkdtempSync(join(tmpdir(), 'vr-openrouter-sync-'));
    try {
      const { report, models: outModels } = await runSync({
        dryRun: false,
        fetchFn,
        rootDir,
        catalogCacheDir: null,
        timeoutMs: 2000,
        concurrency: 2,
        models: [clone(model)],
        plans: [clone(plansFixture[0])],
        briefings: clone(briefingsFixture.slice(0, 2)),
        fingerprints: {},
        aliases: [],
        alignOpenRouter: true,
        geminiClient: makeGeminiStub(),
        now: new Date('2026-12-27T00:00:00Z'),
      });

      assert.equal(OPENROUTER_URL, OPENROUTER_MODELS_URL);
      assert.equal(openRouterBaseCalls, 1);
      assert.equal(zdrCalls, 1);
      assert.equal(endpointCalls, 1);

      const aligned = outModels.find((item) => item.id === model.id);
      assert.ok(aligned);
      assert.equal(aligned.officialPricing.inputPer1M, 0.2);
      assert.equal(aligned.officialPricing.outputPer1M, 0.6);
      assert.equal(aligned.officialPricing.cachedInputPer1M, 0.02);
      assert.equal(aligned.pricingProvenance?.pricingSourceUrl, endpointUrl);
      assert.ok(
        report.tier2Notes.some((note) => note.includes('OpenRouter 표준 라우팅 정렬'))
      );

      const modelsPath = resolve(rootDir, 'data/models.json');
      assert.equal(existsSync(modelsPath), true);
      const persisted = JSON.parse(readFileSync(modelsPath, 'utf8')) as Model[];
      const persistedModel = persisted.find((item) => item.id === model.id);
      assert.equal(persistedModel?.officialPricing.inputPer1M, 0.2);
      assert.equal(persistedModel?.officialPricing.outputPer1M, 0.6);
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
    }
  });
});
