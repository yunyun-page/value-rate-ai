import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { normalizeProviderName } from '../shared/providers.ts';
import {
  getModelAuditUrlsForProvider,
  getPlanAuditUrlsForVendor,
  normalizeProviderKey,
  validateAuditRegistryCoverage,
} from '../shared/audit-registry.ts';
import {
  BriefingsDatasetSchema,
  ModelsDatasetSchema,
  PlansDatasetSchema,
  type Model,
} from '../shared/schema.ts';
import {
  isOwnFamilyModelSlug,
  lookupBenchmarkEntry,
  lookupFallbackBenchmarkEntry,
  runSync,
  type FetchFn,
} from '../scripts/sync.ts';

const PROTOTYPE_KEYS = [
  'constructor',
  '__proto__',
  'toString',
  'valueOf',
  'hasOwnProperty',
] as const;

const models = ModelsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/models.json'), 'utf-8'))
);
const plans = PlansDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/plans.json'), 'utf-8'))
);
const briefings = BriefingsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/briefings.json'), 'utf-8'))
);

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

describe('prototype-key lookup guards', () => {
  it('normalizeProviderName returns null for Object.prototype keys and preserves known providers', () => {
    for (const key of PROTOTYPE_KEYS) {
      assert.strictEqual(normalizeProviderName(key), null);
    }
    assert.strictEqual(normalizeProviderName('openai'), 'OpenAI');
    assert.strictEqual(normalizeProviderName('Google DeepMind'), 'Google DeepMind');
    assert.strictEqual(normalizeProviderName('z.ai'), 'Z.ai');
  });

  it('audit-registry helpers ignore Object.prototype keys and preserve known providers/vendors', () => {
    assert.strictEqual(normalizeProviderKey('constructor'), 'constructor');
    assert.strictEqual(normalizeProviderKey('__proto__'), 'proto');
    assert.strictEqual(normalizeProviderKey('toString'), 'tostring');
    assert.strictEqual(normalizeProviderKey('valueOf'), 'valueof');
    assert.strictEqual(normalizeProviderKey('hasOwnProperty'), 'hasownproperty');

    for (const key of PROTOTYPE_KEYS) {
      assert.strictEqual(typeof normalizeProviderKey(key), 'string');
      assert.deepStrictEqual(getModelAuditUrlsForProvider(key), []);
      assert.deepStrictEqual(getPlanAuditUrlsForVendor(key), []);
    }

    assert.strictEqual(normalizeProviderKey('Google DeepMind'), 'google');
    assert.ok(getModelAuditUrlsForProvider('OpenAI').length > 0);
    assert.ok(getPlanAuditUrlsForVendor('OpenAI').length > 0);

    const coverage = validateAuditRegistryCoverage(
      [{ provider: 'constructor' as unknown as Model['provider'], status: 'active' }],
      [{ vendor: 'constructor', status: 'active' }]
    );
    assert.deepStrictEqual(coverage.missingModelProviders, [
      'constructor (normalized: constructor)',
    ]);
    assert.deepStrictEqual(coverage.missingPlanVendors, [
      'constructor (normalized: constructor)',
    ]);
  });

  it('sync slug and benchmark lookup helpers ignore Object.prototype keys', () => {
    const emptyEpochIndex = new Map();
    const emptyFallbackIndex = new Map();

    for (const key of PROTOTYPE_KEYS) {
      assert.strictEqual(isOwnFamilyModelSlug(key, 'gpt-5'), false);
      assert.strictEqual(
        lookupBenchmarkEntry(emptyEpochIndex, {
          id: key,
          name: key,
          apiModelId: `${key}/${key}`,
        }),
        null
      );
      assert.strictEqual(
        lookupFallbackBenchmarkEntry(emptyFallbackIndex, {
          id: key,
          name: key,
          apiModelId: `${key}/${key}`,
        }),
        null
      );
    }

    assert.strictEqual(isOwnFamilyModelSlug('openai', 'gpt-5'), true);
    assert.strictEqual(isOwnFamilyModelSlug('anthropic', 'claude-4-sonnet'), true);
  });

  it('runSync handles Artificial Analysis and Vercel AI Gateway entries with prototype-key providers cleanly', async () => {
    const prevKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    process.env.ARTIFICIAL_ANALYSIS_API_KEY = 'test-key';
    try {
      const vercelPayload = {
        data: [
          {
            id: 'constructor/test-model',
            owned_by: 'constructor',
            name: 'Constructor Test Model',
            pricing: { input: '0.000001', output: '0.000002' },
          },
          {
            id: '__proto__/proto-model',
            owned_by: '__proto__',
            name: 'Proto Test Model',
            pricing: { input: '0.000001', output: '0.000002' },
          },
          {
            id: 'openai/gpt-9-proto-sibling',
            owned_by: 'openai',
            name: 'GPT-9 Proto Sibling',
            context_window: 256000,
            max_tokens: 32768,
            released: Math.floor(new Date('2026-12-19T00:00:00Z').getTime() / 1000),
            modalities: { input: ['text'], output: ['text'] },
            tags: ['reasoning'],
            pricing: { input: '0.000001', output: '0.000004' },
          },
        ],
      };

      const aaPayload = {
        data: [
          {
            name: 'OpenAI Prototype Check',
            model_creator: { name: 'constructor' },
            pricing: { input: 1, output: 2 },
          },
          {
            name: 'OpenAI ToString Check',
            model_creator: { name: 'toString' },
            pricing: { input: 1, output: 2 },
          },
        ],
      };

      const seedModels = clone(models).filter(
        (m: Model) => m.id === 'gemini-3.5-flash-lite'
      );

      const mockFetch: FetchFn = async (url) => {
        if (url.includes('ai-gateway.vercel.sh')) {
          return new Response(JSON.stringify(vercelPayload), { status: 200 });
        }
        if (url.includes('artificialanalysis.ai')) {
          return new Response(JSON.stringify(aaPayload), { status: 200 });
        }
        if (url.includes('models.dev')) {
          return new Response(JSON.stringify({}), { status: 200 });
        }
        if (url.includes('openrouter.ai')) {
          return new Response(JSON.stringify({ data: [] }), { status: 200 });
        }
        if (url.includes('litellm')) {
          return new Response(JSON.stringify({}), { status: 200 });
        }
        if (url.includes('genai-prices')) {
          return new Response(JSON.stringify([]), { status: 200 });
        }
        return new Response('<html>ok</html>', { status: 200 });
      };

      const { report, models: outModels } = await runSync({
        dryRun: true,
        fetchFn: mockFetch,
        plans: clone(plans),
        models: seedModels,
        briefings: clone(briefings),
        now: new Date('2026-12-20T00:00:00Z'),
      });

      assert.strictEqual(
        report.failures.some((f) => f.source === 'tier1-vercel-gateway'),
        false,
        `Unexpected tier1-vercel-gateway failure: ${JSON.stringify(report.failures)}`
      );
      assert.strictEqual(
        report.failures.some((f) => f.source === 'tier1-artificialanalysis'),
        false,
        `Unexpected tier1-artificialanalysis failure: ${JSON.stringify(report.failures)}`
      );
      assert.strictEqual(
        outModels.some((m) => m.id === 'openai-prototype-check'),
        false
      );
      assert.strictEqual(
        outModels.some((m) => m.id === 'openai-gpt-9-proto-sibling'),
        true,
        'Valid sibling model from Vercel AI Gateway should still be ingested'
      );
    } finally {
      if (prevKey !== undefined) {
        process.env.ARTIFICIAL_ANALYSIS_API_KEY = prevKey;
      } else {
        delete process.env.ARTIFICIAL_ANALYSIS_API_KEY;
      }
    }
  });
});
