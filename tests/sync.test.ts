import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import {
  PlansDatasetSchema,
  ModelsDatasetSchema,
  BriefingsDatasetSchema,
  PlanDocExtractionSchema,
  type Model,
  type Plan,
} from '../shared/schema.ts';
import {
  applyQuarantineOverlay,
  detectOveragePolicyChanges,
  detectPriceJumps,
  detectPlanPriceJumps,
  detectTierQualifierChanges,
  evaluateReviewGate,
  extractZipFiles,
  generateModelBriefings,
  hashNormalizedContent,
  isDerivativeModelSlug,
  isOwnFamilyModelSlug,
  lookupBenchmarkEntry,
  MAX_CATALOG_JSON_BYTES,
  MAX_ZIP_DOWNLOAD_BYTES,
  meetsDynamicAutoAddCriteria,
  normalizeBenchmarkKey,
  parseEpochBenchmarkData,
  partitionSyncDatasets,
  QUARANTINE_OVERLAY_REL_PATH,
  readResponseBufferWithLimit,
  runSync,
  createEvidenceQuoteVerifier,
  verifyEvidenceQuote,
  normalizeEvidenceText,
  type FetchFn,
  type SourceFingerprintMap,
} from '../scripts/sync.ts';
import { normalizeHtmlToText } from '../shared/html.ts';
import { getModelAuditUrlsForProvider } from '../shared/audit-registry.ts';
import { GeminiClient } from '../scripts/gemini-client.ts';

const plans = PlansDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/plans.json'), 'utf-8'))
);
const models = ModelsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/models.json'), 'utf-8'))
);
const briefings = BriefingsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/briefings.json'), 'utf-8'))
);

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

describe('anomaly guard', () => {
  it('flags >=50% official price jumps on models', () => {
    const before = clone(models);
    const after = clone(models) as Model[];
    const target = after.find((m) => m.id === 'glm-5.3-flash')!;
    target.officialPricing.outputPer1M = (target.officialPricing.outputPer1M ?? 0.5) * 3;
    const jumps = detectPriceJumps(before, after);
    assert.equal(jumps.length, 1);
    assert.equal(jumps[0].field, 'outputPer1M');
  });

  it('flags >=50% subscription price jumps on plans', () => {
    const before = clone(plans);
    const after = clone(plans);
    const target = after.find((p) => p.id === 'chatgpt-plus')!;
    target.monthlyPriceUsd = target.monthlyPriceUsd * 2;
    const jumps = detectPlanPriceJumps(before, after);
    assert.equal(jumps.length, 1);
    assert.equal(jumps[0].planId, 'chatgpt-plus');
  });

  it('review gate triggers on jumps, mass change, retired', () => {
    assert.equal(
      evaluateReviewGate({ priceJumps: [{ modelId: 'x', field: 'inputPer1M', before: 1, after: 2, changePercent: 100 }], planPriceJumps: [], quotaChanges: [], retiredTransitions: [], changedCount: 1, totalCount: 100 }).requiresReview,
      true
    );
    assert.equal(
      evaluateReviewGate({ priceJumps: [], planPriceJumps: [{ planId: 'y', before: 10, after: 20, changePercent: 100 }], quotaChanges: [], retiredTransitions: [], changedCount: 1, totalCount: 100 }).requiresReview,
      true
    );
    assert.equal(
      evaluateReviewGate({ priceJumps: [], planPriceJumps: [], quotaChanges: [], retiredTransitions: [], changedCount: 31, totalCount: 100 }).requiresReview,
      true
    );
    assert.equal(
      evaluateReviewGate({ priceJumps: [], planPriceJumps: [], quotaChanges: [], retiredTransitions: ['z'], changedCount: 1, totalCount: 100 }).requiresReview,
      true
    );
    assert.equal(
      evaluateReviewGate({ priceJumps: [], planPriceJumps: [], quotaChanges: ['chatgpt-plus'], retiredTransitions: [], changedCount: 1, totalCount: 100 }).requiresReview,
      true
    );
    assert.equal(
      evaluateReviewGate({ priceJumps: [], planPriceJumps: [], quotaChanges: [], retiredTransitions: [], changedCount: 3, totalCount: 100 }).requiresReview,
      false
    );
  });
  it('evaluateReviewGate returns requiresReview=true only for blocking priceConflicts and ignores informational conflicts', () => {
    const blockingRes = evaluateReviewGate({
      priceJumps: [],
      planPriceJumps: [],
      quotaChanges: [],
      retiredTransitions: [],
      priceConflicts: [
        {
          modelId: 'glm-5.3-flash',
          name: 'GLM-5.3 Flash',
          modelsDevPrice: { inputPer1M: 0.1, outputPer1M: 0.4 },
          altSource: 'openrouter',
          altPrice: { inputPer1M: 0.25, outputPer1M: 0.9 },
          blocking: true,
        },
      ],
      changedCount: 1,
      totalCount: 100,
    });
    assert.equal(blockingRes.requiresReview, true);
    assert.ok(blockingRes.reasons.some((r) => r.includes('교차 출처 가격 충돌') && r.includes('glm-5.3-flash')));

    const informationalRes = evaluateReviewGate({
      priceJumps: [],
      planPriceJumps: [],
      quotaChanges: [],
      retiredTransitions: [],
      priceConflicts: [
        {
          modelId: 'qwen3.8-flash',
          name: 'Qwen3.8 Flash',
          modelsDevPrice: { inputPer1M: 0.113, outputPer1M: 0.382 },
          altSource: 'litellm',
          altPrice: { inputPer1M: 0.2, outputPer1M: 0.8 },
          blocking: false,
        },
      ],
      changedCount: 0,
      totalCount: 100,
    });
    assert.equal(informationalRes.requiresReview, false);
    assert.equal(informationalRes.reasons.length, 0);
  });
});

describe('network failure isolation', () => {
  it('sync keeps existing data intact when every fetch fails (dry-run)', async () => {
    const failingFetch = async () => {
      throw new Error('ECONNRESET simulated outage');
    };
    const beforePlans = clone(plans);
    const beforeModels = clone(models);
    const { report, plans: outPlans, models: outModels } = await runSync({
      dryRun: true,
      fetchFn: failingFetch,
      plans: clone(plans),
      models: clone(models),
      briefings: clone(briefings),
      now: new Date('2026-12-10T00:00:00Z'),
    });
    assert.deepEqual(outPlans, beforePlans);
    assert.deepEqual(outModels, beforeModels);
    assert.ok(report.failures.length >= 1);
    assert.equal(report.addedModelIds.length, 0);
  });
});

describe('evidence quote verification', () => {
  it('tolerates HTML entity, whitespace, thousand-separator and punctuation differences', () => {
    const source =
      'Token&nbsp;markup: 5 % &amp; top-up fee applies per 1,000 requests (see pricing page).';
    assert.equal(verifyEvidenceQuote(source, 'Token markup: 5% & top-up fee applies per 1000 requests'), true);
  });

  it('tolerates minor edits via 5-word shingles but rejects fabricated quotes', () => {
    const source = 'the official pricing shows input at $0.15 per one million tokens for this model tier';
    assert.equal(
      verifyEvidenceQuote(source, 'official pricing shows input at $0.15 per one million tokens'),
      true
    );
    assert.equal(verifyEvidenceQuote(source, 'input is completely free for all users forever'), false);
    assert.equal(normalizeEvidenceText('A&amp;B&#160;C'), 'a b c');
  });

  it('rejects 1-character quotes, short quotes, and repeated-token quotes', () => {
    const source = 'Official subscription pricing page for Standard Plan at $20 per month.';
    assert.equal(verifyEvidenceQuote(source, 'a'), false);
    assert.equal(verifyEvidenceQuote(source, '$'), false);
    assert.equal(verifyEvidenceQuote(source, '$20 per mo'), false);
    assert.equal(verifyEvidenceQuote('Standard $20 $20 $20 $20', '$20 $20 $20 $20'), false);
    assert.equal(verifyEvidenceQuote(source, 'Standard Plan at $20 per month.'), true);
  });

  it('enforces numeric-value grounding when expectedValues are provided', () => {
    const source =
      'Official subscription pricing page for Standard Plan at $20.00 per month with 128K context window and 1M token limit.';
    assert.equal(
      verifyEvidenceQuote(source, 'Standard Plan at $20.00 per month', [20]),
      true
    );
    assert.equal(
      verifyEvidenceQuote(source, 'Standard Plan at $20.00 per month', [24]),
      false
    );
    assert.equal(
      verifyEvidenceQuote(source, 'with 128K context window and 1M token limit', [128000, 1000000]),
      true
    );
    // Reject partial numeric substring matches ($200 != 20, 1M != 1)
    const enterpriseSource = 'Enterprise Plan costs $200 per month for 1M tokens.';
    assert.equal(
      verifyEvidenceQuote(enterpriseSource, 'Enterprise Plan costs $200 per month', [20]),
      false
    );
    assert.equal(
      verifyEvidenceQuote(enterpriseSource, 'Enterprise Plan costs $200 per month for 1M tokens', [1]),
      false
    );
    // Reject shingle prefix bypass with fabricated trailing price
    assert.equal(
      verifyEvidenceQuote(
        source,
        'Official subscription pricing page for Standard Plan at $24 per month',
        [24]
      ),
      false
    );
  });

  it('createEvidenceQuoteVerifier matches verifyEvidenceQuote across entities, shingles, short misses, and empty/null quotes', () => {
    const source =
      'Token&nbsp;markup: 5 % &amp; top-up fee applies per 1,000 requests. The official pricing shows input at $0.15 per one million tokens for this model tier.';
    const verify = createEvidenceQuoteVerifier(source);
    const cases: Array<[string | null, boolean]> = [
      ['Token markup: 5% & top-up fee applies per 1000 requests', true],
      ['official pricing shows input at $0.15 per one million tokens (extra suffix)', true],
      ['$0.15 per one', true],
      ['nonexistent short quote', false],
      ['input is completely free for all users forever', false],
      [null, false],
      ['', false],
      ['   --- &nbsp; !!!   ', false],
    ];
    for (const [quote, expected] of cases) {
      assert.equal(verify(quote), expected);
      assert.equal(verify(quote), verifyEvidenceQuote(source, quote));
    }
  });
});

describe('Epoch AI benchmark parsing & strict matching', () => {
  it('parses ECI and per-benchmark CSVs into 0..100 scores', () => {
    const eciCsv = [
      'Model,Display name,eci,eci_ci_low,eci_ci_high,date,Organization',
      'GPT-6.3 Astra,GPT-6.3 Astra,174.7,171.0,178.8,2026-12-11,OpenAI',
      'GLM-5.3-Flash,GLM-5.3-Flash,153.66,152.0,155.4,2026-08-20,Z.ai',
    ].join('\n');
    const procCsv = [
      'model_id,benchmark_id,performance,benchmark,benchmark_release_date,model,model_version,Model,date,source',
      'm1,b1,0.80,APEX-Agents,2026-01-01,GPT-6.3 Astra,v1,GPT-6.3 Astra,2026-12-11,',
      'm1,b2,0.95,GPQA diamond,2023-11-20,GPT-6.3 Astra,v1,GPT-6.3 Astra,2026-12-11,',
      'm2,b1,0.40,APEX-Agents,2026-01-01,GLM-5.3-Flash,v1,GLM-5.3-Flash,2026-08-20,',
    ].join('\n');
    const idx = parseEpochBenchmarkData(eciCsv, procCsv);
    const astra = idx.get(normalizeBenchmarkKey('OpenAI: GPT-6.3 Astra'));
    assert.ok(astra);
    assert.ok(astra.general !== null && astra.general >= 90 && astra.general <= 100);
    assert.equal(astra.coding, 95);
    assert.equal(astra.reasoning, 95);

    const flash = idx.get(normalizeBenchmarkKey('GLM 5.3 Flash'));
    assert.ok(flash);
    assert.equal(flash.coding, 47.5);
    assert.equal(flash.reasoning, null);

    // Strict matching must NOT match a -pro variant to the base model
    const proMiss = lookupBenchmarkEntry(idx, {
      id: 'openai-gpt-6-3-astra-pro',
      apiModelId: 'openai/gpt-6.3-astra-pro',
      name: 'OpenAI: GPT-6.3 Astra Pro',
    });
    assert.equal(proMiss, null);
  });

  it('skips Artificial Analysis cleanly without 401 failure when key is unset', async () => {
    const prevKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    delete process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    try {
      const requested: string[] = [];
      const mockFetch: FetchFn = async (url) => {
        requested.push(url);
        return new Response('not found', { status: 404, statusText: 'Not Found' });
      };
      const { report } = await runSync({
        dryRun: true,
        fetchFn: mockFetch,
        plans: clone(plans),
        models: clone(models),
        briefings: clone(briefings),
        now: new Date('2026-12-20T00:00:00Z'),
      });
      assert.equal(
        requested.some((u) => u.includes('artificialanalysis.ai')),
        false
      );
      assert.equal(
        report.failures.some((f) => f.source === 'tier1-artificialanalysis'),
        false
      );
      assert.ok(
        report.tier2Notes.some((n) => n.includes('Artificial Analysis API 키 미설정'))
      );
    } finally {
      if (prevKey !== undefined) process.env.ARTIFICIAL_ANALYSIS_API_KEY = prevKey;
    }
  });
});

describe('dynamic 1st-party model ingestion rules', () => {
  it('filters own-family slugs and rejects cross-hosted providers', () => {
    assert.equal(isOwnFamilyModelSlug('qwen', 'qwen4-max'), true);
    assert.equal(isOwnFamilyModelSlug('moonshotai', 'kimi-k3.1-pro'), true);
    assert.equal(isOwnFamilyModelSlug('google', 'gemini-helium'), true);
    assert.equal(isOwnFamilyModelSlug('qwen', 'deepseek-v4.1-flash-1214'), false);
    assert.equal(isOwnFamilyModelSlug('mistralai', 'zai-glm-5-4'), false);
    assert.equal(isOwnFamilyModelSlug('minimax', 'DeepSeek-Flash'), false);
  });

  it('rejects derivative variants while accepting clean base slugs', () => {
    for (const bad of [
      'openai/gpt-6.3-astra:batch',
      'meta/muse-ember-1.1:free',
      'openai/gpt-6.3-astra-healthcare',
      'z-ai/glm-5.3-flashx-legal',
      'minimax/minimax-m4-highspeed',
      'google/gemini-decision-2',
      'deepseek/deepseek-v4.1-flash-20261214',
      'deepseek/deepseek-v4.1-flash-1214',
    ]) {
      assert.equal(isDerivativeModelSlug(bad), true, `Expected derivative: ${bad}`);
    }
    for (const good of [
      'gemini-helium',
      'qwen4-35b-a3b',
      'mistral-5-nano',
      'kimi-k3.1-pro',
    ]) {
      assert.equal(isDerivativeModelSlug(good), false, `Expected base slug: ${good}`);
    }
  });

  it('accepts Epoch-backed recent models and brand-new 1st-party releases only', () => {
    const base = {
      canonicalProvider: 'google',
      slug: 'gemini-helium',
      outputsText: true,
      inputPer1M: 1.5,
      outputPer1M: 7.5,
      epochCutoffDate: '2026-08-22',
      releaseCutoffDate: '2026-11-20',
    };
    assert.equal(
      meetsDynamicAutoAddCriteria({
        ...base,
        releaseDate: '2026-10-01',
        epochHit: {
          displayName: 'Gemini Helium',
          key: 'gemini helium',
          eci: 162,
          date: '2026-10-01',
          org: 'Google',
          general: 74,
          coding: 70,
          reasoning: 75,
        },
      }),
      true
    );
    assert.equal(
      meetsDynamicAutoAddCriteria({
        ...base,
        releaseDate: '2026-12-18',
        epochHit: null,
      }),
      true
    );
    assert.equal(
      meetsDynamicAutoAddCriteria({
        ...base,
        releaseDate: '2026-06-01',
        epochHit: null,
      }),
      false
    );
    assert.equal(
      meetsDynamicAutoAddCriteria({
        ...base,
        outputsText: false,
        releaseDate: '2026-12-18',
        epochHit: null,
      }),
      false
    );
  });

  it('dynamically ingests new 1st-party models, ignores cross-hosted/duplicates, and updates existing 1st-party prices', async () => {
    const modelsDevPayload = {
      google: {
        models: {
          'gemini-9-zephyr': {
            name: 'Gemini 9 Zephyr',
            release_date: '2026-12-19',
            reasoning: true,
            modalities: { input: ['text'], output: ['text'] },
            cost: { input: 1.2, output: 4.8, cache_read: 0.1 },
            limit: { context: 1048576, output: 65536 },
          },
        },
      },
      alibaba: {
        models: {
          'qwen3.8-flash': {
            name: 'Qwen3.8 Flash',
            release_date: '2026-08-01',
            reasoning: true,
            modalities: { input: ['text'], output: ['text'] },
            cost: { input: 0.113, output: 0.382, cache_read: 0.025 },
            limit: { context: 1000000, output: 131072 },
          },
          'deepseek-v4.1-flash-1214': {
            name: 'DeepSeek V4.1 Flash 1214',
            release_date: '2026-12-14',
            reasoning: true,
            modalities: { input: ['text'], output: ['text'] },
            cost: { input: 0.3, output: 1.2 },
            limit: { context: 1048576, output: 65536 },
          },
        },
      },
      deepseek: {
        models: {
          'deepseek-flash': {
            name: 'DeepSeek V4.1 Flash 1214',
            release_date: '2026-12-14',
            reasoning: true,
            modalities: { input: ['text'], output: ['text'] },
            cost: { input: 0.15, output: 0.6 },
            limit: { context: 1048576, output: 65536 },
          },
        },
      },
    };

    const seedModels = clone(models).filter((m: Model) =>
      ['qwen3.8-flash', 'deepseek-v4.1-flash'].includes(m.id)
    );
    const seedQwen = seedModels.find((m: Model) => m.id === 'qwen3.8-flash')!;
    seedQwen.officialPricing.inputPer1M = 0.15;
    seedQwen.officialPricing.outputPer1M = 0.47;
    seedQwen.officialPricing.cachedInputPer1M = 0.03;
    seedQwen.pricingProvenance = {
      tier: 'single-catalog',
      sources: ['models.dev'],
      pricingSourceUrl: 'https://models.dev/api.json',
      verifiedAt: '2026-12-10T00:00:00Z',
    };
    const mockFetch: FetchFn = async (url) => {
      if (url === 'https://models.dev/api.json') {
        return new Response(JSON.stringify(modelsDevPayload), { status: 200 });
      }
      if (url === 'https://openrouter.ai/api/v1/models') {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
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

    assert.deepEqual(report.addedModelIds, ['google-gemini-9-zephyr']);
    const addedGemini = outModels.find((m) => m.id === 'google-gemini-9-zephyr');
    assert.ok(addedGemini);
    assert.equal(addedGemini.provider, 'Google DeepMind');
    assert.equal(outModels.some((m) => m.apiModelId.includes('deepseek-flash')), false);
    assert.equal(outModels.some((m) => m.apiModelId.includes('qwen/deepseek')), false);

    const qwen = outModels.find((m) => m.id === 'qwen3.8-flash')!;
    assert.equal(qwen.officialPricing.inputPer1M, 0.113);
    assert.equal(qwen.officialPricing.outputPer1M, 0.382);
    assert.ok(report.updatedModelIds.includes('qwen3.8-flash'));
  });

  it('enriches batch/long-context from LiteLLM and discovers new model from Vercel AI Gateway', async () => {
    const litellmPayload = {
      'gemini/gemini-3.5-flash-lite': {
        litellm_provider: 'gemini',
        input_cost_per_token: 0.0000003,
        output_cost_per_token: 0.0000025,
        input_cost_per_token_batches: 0.00000015,
        input_cost_per_token_above_200k_tokens: 0.0000006,
      },
    };
    const vercelPayload = {
      data: [
        {
          id: 'openai/gpt-9-comet',
          owned_by: 'openai',
          name: 'GPT-9 Comet',
          description: 'Ultra-fast flagship reasoning model from OpenAI.',
          context_window: 500000,
          max_tokens: 65536,
          released: Math.floor(new Date('2026-12-19T00:00:00Z').getTime() / 1000),
          modalities: { input: ['text'], output: ['text'] },
          tags: ['reasoning'],
          pricing: { input: '0.000001', output: '0.000004', input_cache_read: '0.0000001' },
        },
      ],
    };

    const seedModels = clone(models).filter((m: Model) => m.id === 'gemini-3.5-flash-lite');
    seedModels[0].officialPricing.batchDiscountPercent = null;
    seedModels[0].officialPricing.longContextThreshold = null;

    const mockFetch: FetchFn = async (url) => {
      if (url.includes('litellm')) return new Response(JSON.stringify(litellmPayload), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify(vercelPayload), { status: 200 });
      if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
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

    const g = outModels.find((m) => m.id === 'gemini-3.5-flash-lite')!;
    assert.equal(g.officialPricing.batchDiscountPercent, 50);
    assert.equal(g.officialPricing.longContextThreshold, 200000);
    assert.equal(g.officialPricing.longContextInputPer1M, 0.6);
    assert.equal(g.officialPricing.longContextOutputPer1M, null);
    assert.deepEqual(report.addedModelIds, ['openai-gpt-9-comet']);
    const addedOpenAi = outModels.find((m) => m.id === 'openai-gpt-9-comet');
    assert.equal(addedOpenAi?.provider, 'OpenAI');
  });

  it('canonicalizes provider names for dynamically ingested mistralai/moonshotai models and skips unmapped providers', async () => {
    const modelsDevPayload = {
      mistral: {
        models: {
          'mistral-9-edge': {
            name: 'Mistral 9 Edge',
            release_date: '2026-12-19',
            reasoning: false,
            modalities: { input: ['text'], output: ['text'] },
            cost: { input: 0.4, output: 1.2 },
            limit: { context: 256000, output: 32768 },
          },
        },
      },
      moonshotai: {
        models: {
          'kimi-k4-turbo': {
            name: 'Kimi K4 Turbo',
            release_date: '2026-12-19',
            reasoning: true,
            modalities: { input: ['text'], output: ['text'] },
            cost: { input: 0.5, output: 2.0 },
            limit: { context: 262144, output: 65536 },
          },
        },
      },
      'unmapped-lab': {
        models: {
          'mystery-1': {
            name: 'Mystery 1',
            release_date: '2026-12-19',
            reasoning: false,
            modalities: { input: ['text'], output: ['text'] },
            cost: { input: 0.1, output: 0.2 },
            limit: { context: 128000, output: 8192 },
          },
        },
      },
    };

    const seedModels = clone(models).filter((m: Model) => m.id === 'qwen3.8-flash');
    const mockFetch: FetchFn = async (url) => {
      if (url === 'https://models.dev/api.json') {
        return new Response(JSON.stringify(modelsDevPayload), { status: 200 });
      }
      if (url === 'https://openrouter.ai/api/v1/models') {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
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

    assert.ok(report.addedModelIds.includes('mistralai-mistral-9-edge'));
    assert.ok(report.addedModelIds.includes('moonshotai-kimi-k4-turbo'));
    assert.equal(outModels.find((m) => m.id === 'mistralai-mistral-9-edge')?.provider, 'Mistral AI');
    assert.equal(outModels.find((m) => m.id === 'moonshotai-kimi-k4-turbo')?.provider, 'Moonshot AI');
    assert.equal(outModels.some((m) => m.id.includes('mystery')), false);
  });

  it('skips paid pricing writes and price conflicts for :free models while preserving contextWindow and maxOutputTokens enrichment', async () => {
    const modelsDevPayload = {
      meta: {
        models: {
          'muse-ember-1.1': {
            name: 'Meta Muse Ember 1.1',
            release_date: '2026-12-09',
            reasoning: false,
            modalities: { input: ['text'], output: ['text'] },
            cost: { input: 0.07, output: 0.35, cache_read: 0.002 },
            limit: { context: 1048576, output: 524288 },
          },
        },
      },
    };
    const openRouterPayload = {
      data: [
        {
          id: 'meta/muse-ember-1.1',
          name: 'Meta Muse Ember 1.1',
          context_length: 1048576,
          top_provider: { max_completion_tokens: 524288 },
          pricing: { prompt: '0.00000007', completion: '0.00000035', input_cache_read: '0.000000002' },
        },
      ],
    };
    const litellmPayload = {
      'meta/muse-ember-1.1': {
        litellm_provider: 'meta',
        input_cost_per_token: 0.0000002,
        output_cost_per_token: 0.0000009,
      },
    };

    const seedModels = clone(models).filter((m: Model) => m.id === 'meta-muse-ember-1.1');
    const originalUnitNote = seedModels[0].officialPricing.unitNote;
    seedModels[0].contextWindow = null;
    seedModels[0].maxOutputTokens = null;

    const mockFetch: FetchFn = async (url) => {
      if (url.includes('models.dev')) return new Response(JSON.stringify(modelsDevPayload), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify(openRouterPayload), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify(litellmPayload), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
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

    const muse = outModels.find((m) => m.id === 'meta-muse-ember-1.1')!;
    assert.equal(muse.officialPricing.inputPer1M, null);
    assert.equal(muse.officialPricing.outputPer1M, null);
    assert.equal(muse.officialPricing.cachedInputPer1M, null);
    assert.equal(muse.officialPricing.unitNote, originalUnitNote);
    assert.equal(muse.contextWindow, 1048576);
    assert.equal(muse.maxOutputTokens, 524288);
    assert.equal(
      report.tier2Notes.some((n) => n.includes('출처 간 15%+ 단가 충돌 감지')),
      false
    );
  });

  it('extracts Tier 2 structured credit cap fields and preserves null when undisclosed', async () => {
    const targetPlans = clone(plans).filter((p: { id: string }) =>
      ['chatgpt-go', 'copilot-pro'].includes(p.id)
    );
    const goBefore = targetPlans.find((p: { id: string }) => p.id === 'chatgpt-go')!;
    goBefore.monthlyCreditAllowanceUsd = null;
    goBefore.overageCreditMultiplier = null;

    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (prompt.includes('per-plan subscription pricing facts')) {
          return JSON.stringify({
            results: [
              {
                url: 'https://chatgpt.com/pricing',
                planId: 'chatgpt-go',
                monthlyPriceUsd: 8,
                annualMonthlyPriceUsd: null,
                quotaSummary: 'Includes $12 monthly AI credits',
                overagePolicy: 'topup-credits',
                monthlyCreditAllowanceUsd: 12,
                overageCreditMultiplier: 1,
                isDeprecatedOrRetired: false,
                evidenceQuote: 'ChatGPT Go ($8/mo) includes $12 monthly AI credits with 1x top-up',
              },
              {
                url: 'https://github.com/features/copilot/plans',
                planId: 'copilot-pro',
                monthlyPriceUsd: null,
                annualMonthlyPriceUsd: null,
                quotaSummary: null,
                overagePolicy: null,
                monthlyCreditAllowanceUsd: null,
                overageCreditMultiplier: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: null,
              },
            ],
          });
        }
        return JSON.stringify({ approved: true, issues: [] });
      },
    });

    const mockFetch: FetchFn = async (url) => {
      if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response(
        '<html><body>ChatGPT Go ($8/mo) includes $12 monthly AI credits with 1x top-up</body></html>',
        { status: 200 }
      );
    };

    const seedModels = [clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!];
    const { plans: outPlans } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: targetPlans,
      models: seedModels,
      briefings: clone(briefings),
      geminiClient: mockGemini,
      now: new Date('2026-12-20T00:00:00Z'),
    });

    const goAfter = outPlans.find((p) => p.id === 'chatgpt-go')!;
    const copilotAfter = outPlans.find((p) => p.id === 'copilot-pro')!;
    assert.equal(goAfter.monthlyCreditAllowanceUsd, 12);
    assert.equal(goAfter.overageCreditMultiplier, 1);
    assert.equal(goAfter.quotaType, 'credits');
    // Unchanged/undisclosed extraction preserves existing verified value
    assert.equal(copilotAfter.monthlyCreditAllowanceUsd, 15);
  });

  it('skips LLM calls when source fingerprint hash is unchanged and honors Mid-tier rejection', async () => {
    let llmCalls = 0;
    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (model, prompt) => {
        llmCalls++;
        if (model === 'gemini-4-hydrogen' && prompt.includes('final QA reviewer')) {
          return JSON.stringify({ approved: false, issues: ['suspicious price jump'] });
        }
        if (prompt.includes('concise factual Korean summary')) {
          return JSON.stringify({ summary: '검증된 공식 스펙 기반 요약입니다.', highlights: ['신규 출시', '고성능', '공식 단가'] });
        }
        if (prompt.includes('per-plan subscription pricing facts')) {
          return JSON.stringify({
            results: [
              {
                url: 'https://chatgpt.com/pricing',
                planId: 'chatgpt-free',
                monthlyPriceUsd: null,
                annualMonthlyPriceUsd: null,
                quotaSummary: null,
                overagePolicy: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: 'ChatGPT Plus costs $20 per month with rolling 5-hour limits',
              },
            ],
          });
        }
        if (prompt.includes('per-1M-token USD pricing facts')) {
          return JSON.stringify({ results: [{ modelId: 'gemini-3.5-flash-lite', inputPer1M: null, cachedInputPer1M: null, outputPer1M: null, contextWindow: null, maxOutputTokens: null, isDeprecatedOrRetired: false, evidenceQuote: 'ChatGPT Plus costs $20 per month with rolling 5-hour limits' }] });
        }
        return JSON.stringify({ results: [] });
      },
    });

    const fingerprints: SourceFingerprintMap = {};
    const html = '<html><body>ChatGPT Plus costs $20 per month with rolling 5-hour limits</body></html>';
    const mockFetch: FetchFn = async (url) => {
      if (url.includes('models.dev')) {
        return new Response(JSON.stringify({}), { status: 200 });
      }
      if (url.includes('openrouter.ai')) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response(html, { status: 200 });
    };

    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-fp-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const singlePlan = [clone(plans).find((p: { id: string }) => p.id === 'chatgpt-free')!];
      const seedModel = clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!;
      // Already verified against 1st-party doc so unchanged fingerprint skips LLM on 2nd run
      seedModel.pricingProvenance = {
        tier: 'first-party-doc',
        sources: ['first-party-doc'],
        pricingSourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing',
        verifiedAt: '2026-12-20T00:00:00Z',
      };
      const seedModels = [seedModel];
      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify(singlePlan, null, 2));
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(seedModels, null, 2));
      writeFileSync(join(tempDir, 'data/briefings.json'), JSON.stringify(clone(briefings), null, 2));

      // 1st run persists fingerprints to disk and invokes FL/Mid
      await runSync({
        dryRun: false,
        rootDir: tempDir,
        fetchFn: mockFetch,
        geminiClient: mockGemini,
        now: new Date('2026-12-20T00:00:00Z'),
      });
      assert.ok(llmCalls > 0);
      const callsAfterFirst = llmCalls;

      // 2nd run with identical page text must skip LLM completely (0 additional calls)
      await runSync({
        dryRun: false,
        rootDir: tempDir,
        fetchFn: mockFetch,
        geminiClient: mockGemini,
        now: new Date('2026-12-20T01:00:00Z'),
      });
      assert.equal(llmCalls, callsAfterFirst);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('accepts top-level JSON array responses from FL-tier on Tier 2 plan extraction without Mid fallback', async () => {
    const calledModels: string[] = [];
    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (model, prompt) => {
        calledModels.push(model);
        if (prompt.includes('per-plan subscription pricing facts')) {
          return JSON.stringify([
            {
              url: 'https://chatgpt.com/pricing',
              planId: 'chatgpt-free',
              monthlyPriceUsd: null,
              annualMonthlyPriceUsd: null,
              quotaSummary: null,
              overagePolicy: null,
              isDeprecatedOrRetired: false,
              evidenceQuote: null,
            },
          ]);
        }
        return JSON.stringify({ results: [] });
      },
    });

    const mockFetch: FetchFn = async (url) => {
      if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response('<html><body>ChatGPT Free $0</body></html>', { status: 200 });
    };

    const singlePlan = [clone(plans).find((p: { id: string }) => p.id === 'chatgpt-free')!];
    const seedModels = [clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!];
    const { report } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: singlePlan,
      models: seedModels,
      briefings: clone(briefings),
      geminiClient: mockGemini,
      now: new Date('2026-12-20T00:00:00Z'),
    });

    assert.equal(
      report.tier2Notes.some((n) => n.includes('Tier2 FL 묶음 추출 실패')),
      false
    );
    assert.equal(
      calledModels.includes('gemini-4-hydrogen'),
      false
    );
    assert.deepEqual(report.updatedPlanIds, []);
  });

  it('applies Tier 2 updates per planId, fixes quotaType invariant, and protects free tier', async () => {
    const sharedPlans = clone(plans).filter((p: { id: string }) =>
      ['chatgpt-free', 'chatgpt-go'].includes(p.id)
    );
    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (prompt.includes('per-plan subscription pricing facts')) {
          return JSON.stringify({
            results: [
              {
                url: 'https://chatgpt.com/pricing',
                planId: 'chatgpt-free',
                monthlyPriceUsd: 99,
                annualMonthlyPriceUsd: null,
                quotaSummary: null,
                overagePolicy: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: 'ChatGPT Free ($99/mo misattributed)',
              },
              {
                url: 'https://chatgpt.com/pricing',
                planId: 'chatgpt-go',
                monthlyPriceUsd: 8,
                annualMonthlyPriceUsd: null,
                quotaSummary: 'Expanded message credits',
                overagePolicy: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: 'ChatGPT Go ($8/mo) includes expanded message credits',
              },
            ],
          });
        }
        return JSON.stringify({ approved: true, issues: [] });
      },
    });

    const mockFetch: FetchFn = async (url) => {
      if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response(
        '<html><body>ChatGPT Free ($99/mo misattributed). ChatGPT Go ($8/mo) includes expanded message credits</body></html>',
        { status: 200 }
      );
    };

    const seedModels = [clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!];
    const { report, plans: outPlans } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: sharedPlans,
      models: seedModels,
      briefings: clone(briefings),
      geminiClient: mockGemini,
      now: new Date('2026-12-20T00:00:00Z'),
    });

    const freePlan = outPlans.find((p) => p.id === 'chatgpt-free')!;
    const goPlan = outPlans.find((p) => p.id === 'chatgpt-go')!;
    assert.equal(freePlan.monthlyPriceUsd, 0);
    assert.equal(goPlan.quotaSummary, 'Expanded message credits');
    assert.equal(goPlan.quotaType, 'credits');
    assert.deepEqual(report.updatedPlanIds, ['chatgpt-go']);
  });

  it('defers fingerprint save on LLM failure and triggers review when Mid returns approved=false with empty issues', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-fp-fail-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const singlePlan = [clone(plans).find((p: { id: string }) => p.id === 'chatgpt-free')!];
      const seedModels = [clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!];
      seedModels[0].summary = 'Gemini 3.5 Flash-Lite — 공식 모델 카탈로그에 등재된 모델입니다.';
      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify(singlePlan, null, 2));
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(seedModels, null, 2));
      writeFileSync(join(tempDir, 'data/briefings.json'), JSON.stringify(clone(briefings), null, 2));

      let capturedReviewPayload = '';
      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('per-plan subscription pricing facts') || prompt.includes('per-1M-token USD pricing facts')) {
            throw Object.assign(new Error('503 UNAVAILABLE'), { status: 503 });
          }
          if (prompt.includes('concise factual Korean summary')) {
            return JSON.stringify({
              'gemini-3.5-flash-lite': {
                summary: '초경량 고속 텍스트 모델입니다.',
                highlights: ['초경량', '고속', '1M 컨텍스트'],
              },
            });
          }
          if (prompt.includes('final QA reviewer')) {
            capturedReviewPayload = prompt;
            return JSON.stringify({ approved: false, issues: [] });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const mockFetch: FetchFn = async (url) => {
        if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        return new Response('<html><body>pricing page changed v2</body></html>', { status: 200 });
      };

      const { report } = await runSync({
        dryRun: false,
        rootDir: tempDir,
        fetchFn: mockFetch,
        geminiClient: mockGemini,
        now: new Date('2026-12-20T00:00:00Z'),
      });

      // Summary-only enrichment must NOT inflate changedCount / 30% gate
      assert.equal(report.changedCount, 0);
      // Mid-tier QA must still receive enrichedSummaries and honor approved=false even with empty issues
      assert.ok(capturedReviewPayload.includes('enrichedSummaries'));
      assert.equal(report.requiresReview, true);
      assert.ok(report.reviewReasons.some((r) => r.includes('미들급 최종 검수 보류')));
      // Failed LLM URLs must NOT have persisted fingerprints
      let savedFp: Record<string, unknown> = {};
      try {
        savedFp = JSON.parse(readFileSync(join(tempDir, 'data/source-fingerprints.json'), 'utf-8'));
      } catch {
        savedFp = {};
      }
      assert.equal(Object.keys(savedFp).length, 0);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects fabricated Tier 2 plan updates with trivial or mismatched-price quotes and isolates prompts per vendor URL', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-t2-harden-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const targetPlans = clone(plans).filter((p: { id: string }) =>
        ['chatgpt-plus', 'copilot-pro'].includes(p.id)
      );
      const seedModels = [clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!];
      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify(targetPlans, null, 2));
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(seedModels, null, 2));
      writeFileSync(join(tempDir, 'data/briefings.json'), JSON.stringify(clone(briefings), null, 2));

      const tier2Prompts: string[] = [];
      let chatgptCallCount = 0;
      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('per-plan subscription pricing facts')) {
            tier2Prompts.push(prompt);
            if (prompt.includes('https://chatgpt.com/pricing')) {
              chatgptCallCount++;
              // 1st attempt: 1-character quote bypass; 2nd attempt (Mid retry): quote containing only $20 for fabricated $24
              return JSON.stringify({
                results: [
                  {
                    url: 'https://chatgpt.com/pricing',
                    planId: 'chatgpt-plus',
                    monthlyPriceUsd: 24,
                    annualMonthlyPriceUsd: null,
                    quotaSummary: null,
                    overagePolicy: null,
                    isDeprecatedOrRetired: false,
                    evidenceQuote:
                      chatgptCallCount === 1
                        ? 'a'
                        : 'Official subscription pricing page for Standard Plan at $20 per month.',
                  },
                ],
              });
            }
            if (prompt.includes('https://learn.chatgpt.com/docs/pricing')) {
              return JSON.stringify({
                results: [
                  {
                    url: 'https://learn.chatgpt.com/docs/pricing',
                    planId: 'chatgpt-plus',
                    monthlyPriceUsd: null,
                    annualMonthlyPriceUsd: null,
                    quotaSummary: null,
                    overagePolicy: null,
                    isDeprecatedOrRetired: false,
                    evidenceQuote: null,
                  },
                ],
              });
            }
            if (prompt.includes('https://github.com/features/copilot/plans')) {
              return JSON.stringify({
                results: [
                  {
                    url: 'https://github.com/features/copilot/plans',
                    planId: 'copilot-pro',
                    monthlyPriceUsd: null,
                    annualMonthlyPriceUsd: null,
                    quotaSummary: null,
                    overagePolicy: null,
                    isDeprecatedOrRetired: false,
                    evidenceQuote: null,
                  },
                ],
              });
            }
          }
          return JSON.stringify({ results: [] });
        },
      });

      const mockFetch: FetchFn = async (url) => {
        if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        if (url === 'https://chatgpt.com/pricing') {
          return new Response(
            '<html><body>Official subscription pricing page for Standard Plan at $20 per month.</body></html>',
            { status: 200 }
          );
        }
        if (url === 'https://github.com/features/copilot/plans') {
          return new Response(
            '<html><body>GitHub Copilot Pro is available for $10 per month.</body></html>',
            { status: 200 }
          );
        }
        return new Response('<html><body>Official documentation page.</body></html>', { status: 200 });
      };

      const { report } = await runSync({
        dryRun: false,
        rootDir: tempDir,
        fetchFn: mockFetch,
        geminiClient: mockGemini,
        now: new Date('2026-12-20T00:00:00Z'),
      });

      const savedPlans = PlansDatasetSchema.parse(
        JSON.parse(readFileSync(join(tempDir, 'data/plans.json'), 'utf-8'))
      );
      const savedChatgptPlus = savedPlans.find((p) => p.id === 'chatgpt-plus')!;
      assert.equal(savedChatgptPlus.monthlyPriceUsd, 20);
      assert.equal(report.updatedPlanIds.includes('chatgpt-plus'), false);

      // Verify per-URL prompt isolation: no prompt ever contains two distinct vendor URLs
      assert.ok(tier2Prompts.length >= 3);
      for (const p of tier2Prompts) {
        const urlSections = p.match(/--- URL: https?:\/\/[^\s]+ ---/g) ?? [];
        assert.equal(urlSections.length, 1, `Expected exactly 1 URL section per Tier 2 prompt, got ${urlSections.length}`);
        const hasOpenAi = p.includes('https://chatgpt.com/pricing') || p.includes('https://learn.chatgpt.com/docs/pricing');
        const hasGithub = p.includes('https://github.com/features/copilot/plans');
        assert.equal(hasOpenAi && hasGithub, false, 'Tier 2 prompt must never mix distinct vendor URLs');
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects fabricated Tier 1 model pricing when extracted numbers are missing from evidenceQuote', async () => {
    const seedModels = [clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!];
    const originalInput = seedModels[0].officialPricing.inputPer1M;
    const targetUrl = seedModels[0].sourceUrls[0];

    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (prompt.includes('per-1M-token USD pricing facts')) {
          return JSON.stringify({
            results: [
              {
                modelId: seedModels[0].id,
                inputPer1M: 9.99,
                cachedInputPer1M: null,
                outputPer1M: null,
                contextWindow: null,
                maxOutputTokens: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: 'Gemini Flash Lite official pricing is $0.10 per 1M input tokens',
              },
            ],
          });
        }
        return JSON.stringify({ results: [] });
      },
    });

    const mockFetch: FetchFn = async (url) => {
      if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      if (url === targetUrl) {
        return new Response(
          '<html><body>Gemini Flash Lite official pricing is $0.10 per 1M input tokens</body></html>',
          { status: 200 }
        );
      }
      return new Response('<html><body>ok</body></html>', { status: 200 });
    };

    const { report, models: outModels } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: [clone(plans).find((p: { id: string }) => p.id === 'chatgpt-free')!],
      models: seedModels,
      briefings: clone(briefings),
      geminiClient: mockGemini,
      now: new Date('2026-12-20T00:00:00Z'),
    });

    assert.equal(outModels[0].officialPricing.inputPer1M, originalInput);
    assert.equal(report.updatedModelIds.includes(seedModels[0].id), false);
  });
});

interface TestZipEntry {
  name: string;
  content: Buffer | string;
  method?: 0 | 8;
  spoofUncompressedSize?: number;
  spoofCompressedSize?: number;
  spoofLocalOffset?: number;
}

function buildTestZip(
  entries: TestZipEntry[],
  opts: { spoofCdOffset?: number } = {}
): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(entry.content, 'utf8');
    const method = entry.method ?? 8;
    const compBuf = method === 8 ? deflateRawSync(rawBuf, { level: 9 }) : rawBuf;
    const declaredCompSize = entry.spoofCompressedSize ?? compBuf.length;
    const declaredUncompSize = entry.spoofUncompressedSize ?? rawBuf.length;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // local file header signature
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0, 6); // flags
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt32LE(declaredCompSize, 18);
    localHeader.writeUInt32LE(declaredUncompSize, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra len

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // central file header signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0, 8); // flags
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt32LE(declaredCompSize, 20);
    centralHeader.writeUInt32LE(declaredUncompSize, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra len
    centralHeader.writeUInt16LE(0, 32); // comment len
    centralHeader.writeUInt32LE(entry.spoofLocalOffset ?? offset, 42);

    localParts.push(localHeader, nameBuf, compBuf);
    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // EOCD signature
  eocd.writeUInt16LE(entries.length, 8); // entries on this disk
  eocd.writeUInt16LE(entries.length, 10); // total entries
  eocd.writeUInt32LE(cdBuf.length, 12); // central directory size
  eocd.writeUInt32LE(opts.spoofCdOffset ?? offset, 16); // central directory offset
  eocd.writeUInt16LE(0, 20); // comment len

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

describe('ZIP extraction & decompression limits', () => {
  it('extracts wanted files from a normal small ZIP archive (deflated and stored)', () => {
    const zipBuf = buildTestZip([
      {
        name: 'epoch_capabilities_index/eci_scores.csv',
        content: 'Model,Display name,eci\nTestModel,TestModel,160\n',
        method: 8,
      },
      {
        name: 'epoch_capabilities_index/processed_data_for_eci.csv',
        content: 'model_id,benchmark_id,performance\nm1,b1,0.9\n',
        method: 0,
      },
      {
        name: 'ignored.txt',
        content: 'should not be extracted',
        method: 8,
      },
    ]);

    const extracted = extractZipFiles(zipBuf, [
      'epoch_capabilities_index/eci_scores.csv',
      'epoch_capabilities_index/processed_data_for_eci.csv',
    ]);
    assert.equal(
      extracted['epoch_capabilities_index/eci_scores.csv'],
      'Model,Display name,eci\nTestModel,TestModel,160\n'
    );
    assert.equal(
      extracted['epoch_capabilities_index/processed_data_for_eci.csv'],
      'model_id,benchmark_id,performance\nm1,b1,0.9\n'
    );
    assert.equal(extracted['ignored.txt'], undefined);
  });

  it('rejects a highly compressed ZIP bomb (both honest and spoofed header) and isolates failure in runSync', async () => {
    const targetBytes = 80 * 1024 * 1024;
    const rawPayload = Buffer.alloc(targetBytes, 0x41);
    const bombZip = buildTestZip([
      {
        name: 'epoch_capabilities_index/eci_scores.csv',
        content: rawPayload,
        method: 8,
      },
    ]);
    // Verify compressed archive is small (~81 KB)
    assert.ok(bombZip.length < 200 * 1024);

    assert.throws(
      () => extractZipFiles(bombZip, ['epoch_capabilities_index/eci_scores.csv']),
      /exceeds.*limit/i
    );

    // Spoofed small uncompressedSize header must still be caught by inflateRawSync maxOutputLength
    const spoofedBombZip = buildTestZip([
      {
        name: 'epoch_capabilities_index/eci_scores.csv',
        content: rawPayload,
        method: 8,
        spoofUncompressedSize: 16,
      },
    ]);
    assert.throws(
      () => extractZipFiles(spoofedBombZip, ['epoch_capabilities_index/eci_scores.csv']),
      /exceeds.*limit/i
    );

    // Verify runSync isolates the error under tier1-epoch-benchmarks without mutating existing models
    const beforeModels = clone(models);
    const mockFetch: FetchFn = async (url) => {
      if (url.includes('epoch.ai/data/benchmark_data.zip')) {
        return new Response(new Uint8Array(spoofedBombZip), { status: 200 });
      }
      if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response('<html>ok</html>', { status: 200 });
    };

    const { report, models: outModels } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: clone(plans),
      models: clone(models),
      briefings: clone(briefings),
      now: new Date('2026-12-20T00:00:00Z'),
    });

    assert.deepEqual(outModels, beforeModels);
    const epochFailure = report.failures.find((f) => f.source === 'tier1-epoch-benchmarks');
    assert.ok(epochFailure, 'Expected tier1-epoch-benchmarks failure to be recorded');
    assert.match(epochFailure.error, /exceeds.*limit/i);
  });

  it('enforces cumulative total extraction cap and stored entry cap', () => {
    const zipBuf = buildTestZip([
      { name: 'a.csv', content: Buffer.alloc(600, 0x61), method: 8 },
      { name: 'b.csv', content: Buffer.alloc(600, 0x62), method: 8 },
    ]);
    assert.throws(
      () => extractZipFiles(zipBuf, ['a.csv', 'b.csv'], { maxEntryBytes: 1000, maxTotalBytes: 1000 }),
      /exceeds.*limit/i
    );

    // Exact cap on first entry leaves 0 remaining bytes for second entry
    const exactZip = buildTestZip([
      { name: 'a.csv', content: Buffer.alloc(500, 0x61), method: 8 },
      { name: 'b.csv', content: Buffer.alloc(10, 0x62), method: 8, spoofUncompressedSize: 0 },
    ]);
    assert.throws(
      () => extractZipFiles(exactZip, ['a.csv', 'b.csv'], { maxEntryBytes: 500, maxTotalBytes: 500 }),
      /exceeds.*limit/i
    );

    // Stored entry (method 0) with spoofed small uncompressedSize exceeding cap
    const storedZip = buildTestZip([
      { name: 'stored.csv', content: Buffer.alloc(1024, 0x78), method: 0, spoofUncompressedSize: 10 },
    ]);
    assert.throws(
      () => extractZipFiles(storedZip, ['stored.csv'], { maxEntryBytes: 512, maxTotalBytes: 1024 }),
      /exceeds.*limit/i
    );
  });

  it('rejects malformed ZIP archives with out-of-bounds localOffset, cdOffset, or compSize', () => {
    const badLocalOffsetZip = buildTestZip([
      {
        name: 'epoch_capabilities_index/eci_scores.csv',
        content: 'a,b,c\n',
        method: 8,
        spoofLocalOffset: 999999,
      },
    ]);
    assert.throws(
      () => extractZipFiles(badLocalOffsetZip, ['epoch_capabilities_index/eci_scores.csv']),
      /out of bounds/i
    );

    const badCdOffsetZip = buildTestZip(
      [{ name: 'a.csv', content: 'x', method: 8 }],
      { spoofCdOffset: 999999 }
    );
    assert.throws(() => extractZipFiles(badCdOffsetZip, ['a.csv']), /out of bounds/i);

    const badCompSizeZip = buildTestZip([
      {
        name: 'a.csv',
        content: 'hello',
        method: 8,
        spoofCompressedSize: 999999,
      },
    ]);
    assert.throws(() => extractZipFiles(badCompSizeZip, ['a.csv']), /exceeds archive bounds/i);
  });

  it('bounds ZIP download size via Content-Length and incremental streaming', async () => {
    const oversizedHeaderRes = new Response('small', {
      status: 200,
      headers: { 'content-length': String(MAX_ZIP_DOWNLOAD_BYTES + 1) },
    });
    await assert.rejects(
      () => readResponseBufferWithLimit(oversizedHeaderRes, MAX_ZIP_DOWNLOAD_BYTES),
      /Content-Length.*exceeds limit/i
    );

    // Streaming response without Content-Length exceeding cap
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(600));
        controller.enqueue(new Uint8Array(600));
        controller.close();
      },
    });
    const streamingRes = new Response(stream, { status: 200 });
    await assert.rejects(
      () => readResponseBufferWithLimit(streamingRes, 1000),
      /response size exceeds limit/i
    );

    // Verify runSync records oversized Content-Length download as tier1-epoch-benchmarks failure
    const mockFetch: FetchFn = async (url) => {
      if (url.includes('epoch.ai/data/benchmark_data.zip')) {
        return new Response('x', {
          status: 200,
          headers: { 'content-length': String(MAX_ZIP_DOWNLOAD_BYTES + 1024) },
        });
      }
      if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response('<html>ok</html>', { status: 200 });
    };
    const { report } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: clone(plans),
      models: clone(models),
      briefings: clone(briefings),
      now: new Date('2026-12-20T00:00:00Z'),
    });
    const epochFailure = report.failures.find((f) => f.source === 'tier1-epoch-benchmarks');
    assert.ok(epochFailure);
    assert.match(epochFailure.error, /exceeds limit/i);
  });
});

describe('Tier 1 source-URL ownership enforcement', () => {
  it('rejects cross-vendor modelId and apiModelId overwrites from an unowned URL while logging a diagnostic note', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-sync-ownership-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const zaiModel = clone(models).find((m: Model) => m.id === 'glm-5.3-flash')!;
      const openaiModel = clone(models).find((m: Model) => m.id === 'openai-gpt-6-3-astra')!;
      const originalOpenAiInput = openaiModel.officialPricing.inputPer1M;
      assert.equal(originalOpenAiInput, 8);

      const testModels = [zaiModel, openaiModel];
      const testPlans = [clone(plans)[0]];
      const testBriefings = clone(briefings);
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(testModels, null, 2));
      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify(testPlans, null, 2));
      writeFileSync(join(tempDir, 'data/briefings.json'), JSON.stringify(testBriefings, null, 2));

      const SYNC_MARKER = 'MARKER_VENDOR_A_PRICING_TEXT_FOR_VERIFICATION';
      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('Document URL: https://docs.z.ai/guides/overview/pricing')) {
            return JSON.stringify({
              results: [
                {
                  modelId: 'openai-gpt-6-3-astra',
                  inputPer1M: 6,
                  cachedInputPer1M: null,
                  outputPer1M: null,
                  contextWindow: null,
                  maxOutputTokens: null,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: SYNC_MARKER,
                },
                {
                  modelId: openaiModel.apiModelId,
                  inputPer1M: 5,
                  cachedInputPer1M: null,
                  outputPer1M: null,
                  contextWindow: null,
                  maxOutputTokens: null,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: SYNC_MARKER,
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const mockFetch: FetchFn = async (url) => {
        if (url === 'https://docs.z.ai/guides/overview/pricing') {
          return new Response(`<html><body>${SYNC_MARKER}</body></html>`, { status: 200 });
        }
        if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        return new Response('<html><body>unchanged</body></html>', { status: 200 });
      };

      const { report, models: outModels } = await runSync({
        dryRun: false,
        offline: false,
        rootDir: tempDir,
        models: testModels,
        plans: testPlans,
        briefings: testBriefings,
        fingerprints: {},
        fetchFn: mockFetch,
        geminiClient: mockGemini,
        now: new Date('2026-12-20T00:00:00Z'),
      });

      const outOpenAi = outModels.find((m) => m.id === 'openai-gpt-6-3-astra')!;
      assert.equal(outOpenAi.officialPricing.inputPer1M, 8);
      assert.equal(report.updatedModelIds.includes('openai-gpt-6-3-astra'), false);
      assert.ok(
        report.tier2Notes.some(
          (n) =>
            n.includes('Tier1 출처 미소유 모델 무시') &&
            n.includes('openai-gpt-6-3-astra') &&
            n.includes('https://docs.z.ai/guides/overview/pricing')
        )
      );
      assert.ok(
        report.tier2Notes.some(
          (n) =>
            n.includes('Tier1 출처 미소유 모델 무시') &&
            n.includes(openaiModel.apiModelId) &&
            n.includes('https://docs.z.ai/guides/overview/pricing')
        )
      );

      const persistedModels = ModelsDatasetSchema.parse(
        JSON.parse(readFileSync(join(tempDir, 'data/models.json'), 'utf-8'))
      );
      assert.equal(
        persistedModels.find((m) => m.id === 'openai-gpt-6-3-astra')!.officialPricing.inputPer1M,
        8
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('still allows legitimate first-party Tier 1 updates for a model owned by the fetched URL', async () => {
    const zaiModel = clone(models).find((m: Model) => m.id === 'glm-5.3-flash')!;
    const originalInput = zaiModel.officialPricing.inputPer1M ?? 0.1;
    const updatedInput = Number((originalInput * 1.1).toFixed(4));
    const QUOTE = `GLM-5.3-Flash input $${updatedInput} per 1M tokens`;

    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (prompt.includes('Document URL: https://docs.z.ai/guides/overview/pricing')) {
          return JSON.stringify({
            results: [
              {
                modelId: 'glm-5.3-flash',
                inputPer1M: updatedInput,
                cachedInputPer1M: null,
                outputPer1M: null,
                contextWindow: null,
                maxOutputTokens: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: QUOTE,
              },
            ],
          });
        }
        return JSON.stringify({ approved: true, issues: [] });
      },
    });

    const mockFetch: FetchFn = async (url) => {
      if (url === 'https://docs.z.ai/guides/overview/pricing') {
        return new Response(`<html><body>${QUOTE}</body></html>`, { status: 200 });
      }
      if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response('<html><body>no data</body></html>', { status: 200 });
    };

    const { report, models: outModels } = await runSync({
      dryRun: true,
      offline: false,
      models: [zaiModel],
      plans: [clone(plans)[0]],
      briefings: [],
      fingerprints: {},
      fetchFn: mockFetch,
      geminiClient: mockGemini,
      now: new Date('2026-12-20T00:00:00Z'),
    });

    assert.equal(outModels[0].officialPricing.inputPer1M, updatedInput);
    assert.ok(report.updatedModelIds.includes('glm-5.3-flash'));
  });
});

describe('hardened deterministic gates and fail-closed QA', () => {
  it('detectPriceJumps flags $0 -> $100 on inputPer1M, null -> $999 on cachedInputPer1M, and positive -> null', () => {
    const before = clone(models) as Model[];
    const after = clone(models) as Model[];

    const targetInput = after.find((m) => m.id === 'glm-5.3-flash')!;
    const beforeInput = before.find((m) => m.id === 'glm-5.3-flash')!;
    beforeInput.officialPricing.inputPer1M = 0;
    targetInput.officialPricing.inputPer1M = 100;

    const targetCached = after.find((m) => m.id === 'gemini-3.5-flash-lite')!;
    const beforeCached = before.find((m) => m.id === 'gemini-3.5-flash-lite')!;
    beforeCached.officialPricing.cachedInputPer1M = null;
    targetCached.officialPricing.cachedInputPer1M = 999;

    const jumps = detectPriceJumps(before, after);
    assert.ok(
      jumps.some(
        (j) =>
          j.modelId === 'glm-5.3-flash' &&
          j.field === 'inputPer1M' &&
          j.before === 0 &&
          j.after === 100
      )
    );
    assert.ok(
      jumps.some(
        (j) =>
          j.modelId === 'gemini-3.5-flash-lite' &&
          j.field === 'cachedInputPer1M' &&
          j.before === null &&
          j.after === 999
      )
    );

    // 0 <-> null transitions (neither positive) should not be flagged
    const zeroToNullBefore = clone([beforeInput]);
    const zeroToNullAfter = clone([beforeInput]);
    zeroToNullBefore[0].officialPricing.cachedInputPer1M = 0;
    zeroToNullAfter[0].officialPricing.cachedInputPer1M = null;
    assert.equal(detectPriceJumps(zeroToNullBefore, zeroToNullAfter).length, 0);
  });

  it('detectPlanPriceJumps flags $0 -> $50 on chatgpt-free and $17 -> $170 on claude-pro annualMonthlyPriceUsd', () => {
    const before = clone(plans);
    const after = clone(plans);

    const freePlan = after.find((p: { id: string }) => p.id === 'chatgpt-free')!;
    freePlan.monthlyPriceUsd = 50;

    const claudePro = after.find((p: { id: string }) => p.id === 'claude-pro')!;
    claudePro.annualMonthlyPriceUsd = 170;

    const jumps = detectPlanPriceJumps(before, after);
    assert.ok(
      jumps.some(
        (j) =>
          j.planId === 'chatgpt-free' &&
          j.field === 'monthlyPriceUsd' &&
          j.before === 0 &&
          j.after === 50
      )
    );
    assert.ok(
      jumps.some(
        (j) =>
          j.planId === 'claude-pro' &&
          j.field === 'annualMonthlyPriceUsd' &&
          j.before === 17 &&
          j.after === 170
      )
    );
  });

  it('evaluateReviewGate returns requiresReview=true only for blocking priceConflicts and ignores informational conflicts', () => {
    const blockingRes = evaluateReviewGate({
      priceJumps: [],
      planPriceJumps: [],
      quotaChanges: [],
      retiredTransitions: [],
      priceConflicts: [
        {
          modelId: 'glm-5.3-flash',
          name: 'GLM-5.3 Flash',
          modelsDevPrice: { inputPer1M: 0.1, outputPer1M: 0.4 },
          altSource: 'openrouter',
          altPrice: { inputPer1M: 0.25, outputPer1M: 0.9 },
          blocking: true,
        },
      ],
      changedCount: 1,
      totalCount: 100,
    });
    assert.equal(blockingRes.requiresReview, true);
    assert.ok(blockingRes.reasons.some((r) => r.includes('교차 출처 가격 충돌') && r.includes('glm-5.3-flash')));

    const informationalRes = evaluateReviewGate({
      priceJumps: [],
      planPriceJumps: [],
      quotaChanges: [],
      retiredTransitions: [],
      priceConflicts: [
        {
          modelId: 'qwen3.8-flash',
          name: 'Qwen3.8 Flash',
          modelsDevPrice: { inputPer1M: 0.113, outputPer1M: 0.382 },
          altSource: 'litellm',
          altPrice: { inputPer1M: 0.2, outputPer1M: 0.8 },
          blocking: false,
        },
      ],
      changedCount: 0,
      totalCount: 100,
    });
    assert.equal(informationalRes.requiresReview, false);
    assert.equal(informationalRes.reasons.length, 0);
  });

  it('fails closed in runSync when final QA hits a Gemini error or invalid JSON on changed data', async () => {
    const seedModels = clone(models).filter((m: Model) => m.id === 'qwen3.8-flash');
    seedModels[0].officialPricing.inputPer1M = 0.15;
    seedModels[0].officialPricing.outputPer1M = 0.47;
    seedModels[0].pricingProvenance = {
      tier: 'single-catalog',
      sources: ['models.dev'],
      pricingSourceUrl: 'https://models.dev/api.json',
      verifiedAt: '2026-12-10T00:00:00Z',
    };

    const modelsDevPayload = {
      alibaba: {
        models: {
          'qwen3.8-flash': {
            name: 'Qwen3.8 Flash',
            release_date: '2026-08-01',
            reasoning: true,
            modalities: { input: ['text'], output: ['text'] },
            cost: { input: 0.13, output: 0.42 },
            limit: { context: 1000000, output: 131072 },
          },
        },
      },
    };
    const mockFetch: FetchFn = async (url) => {
      if (url === 'https://models.dev/api.json') {
        return new Response(JSON.stringify(modelsDevPayload), { status: 200 });
      }
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response('<html>ok</html>', { status: 200 });
    };

    // Case 1: Gemini API error during final QA
    const errorGemini = new GeminiClient({
      apiKey: 'test',
      maxRetries: 1,
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (prompt.includes('final QA reviewer')) {
          throw Object.assign(new Error('503 Service Unavailable'), { status: 503 });
        }
        return JSON.stringify({ results: [] });
      },
    });
    const resErr = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: [clone(plans).find((p: { id: string }) => p.id === 'chatgpt-free')!],
      models: clone(seedModels),
      briefings: clone(briefings),
      geminiClient: errorGemini,
      now: new Date('2026-12-20T00:00:00Z'),
    });
    assert.equal(resErr.report.requiresReview, true);
    assert.ok(resErr.report.reviewReasons.some((r) => r.includes('최종 QA 호출/스키마 실패')));

    // Case 2: Invalid JSON / schema failure during final QA
    const badJsonGemini = new GeminiClient({
      apiKey: 'test',
      maxRetries: 1,
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (prompt.includes('final QA reviewer')) {
          return 'not-valid-json{{{';
        }
        return JSON.stringify({ results: [] });
      },
    });
    const resBadJson = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: [clone(plans).find((p: { id: string }) => p.id === 'chatgpt-free')!],
      models: clone(seedModels),
      briefings: clone(briefings),
      geminiClient: badJsonGemini,
      now: new Date('2026-12-20T00:00:00Z'),
    });
    assert.equal(resBadJson.report.requiresReview, true);
    assert.ok(resBadJson.report.reviewReasons.some((r) => r.includes('최종 QA 호출/스키마 실패')));
  });

  it('fails closed when GEMINI_API_KEY is unset on changed data, but stays clean when nothing changed', async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    const prevAltKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    try {
      const seedModels = clone(models).filter((m: Model) => m.id === 'qwen3.8-flash');
      seedModels[0].officialPricing.inputPer1M = 0.15;
      seedModels[0].officialPricing.outputPer1M = 0.47;
      seedModels[0].pricingProvenance = {
        tier: 'single-catalog',
        sources: ['models.dev'],
        pricingSourceUrl: 'https://models.dev/api.json',
        verifiedAt: '2026-12-10T00:00:00Z',
      };

      const changedFetch: FetchFn = async (url) => {
        if (url === 'https://models.dev/api.json') {
          return new Response(
            JSON.stringify({
              alibaba: {
                models: {
                  'qwen3.8-flash': {
                    name: 'Qwen3.8 Flash',
                    release_date: '2026-08-01',
                    reasoning: true,
                    modalities: { input: ['text'], output: ['text'] },
                    cost: { input: 0.13, output: 0.42 },
                    limit: { context: 1000000, output: 131072 },
                  },
                },
              },
            }),
            { status: 200 }
          );
        }
        if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        return new Response('<html>ok</html>', { status: 200 });
      };

      const changedRes = await runSync({
        dryRun: true,
        fetchFn: changedFetch,
        plans: [clone(plans).find((p: { id: string }) => p.id === 'chatgpt-free')!],
        models: clone(seedModels),
        briefings: clone(briefings),
        now: new Date('2026-12-20T00:00:00Z'),
      });
      assert.equal(changedRes.report.requiresReview, true);
      assert.ok(changedRes.report.reviewReasons.some((r) => r.includes('GEMINI_API_KEY 미설정')));

      // Unchanged run must NOT trigger false review PR
      const unchangedFetch: FetchFn = async (url) => {
        if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        return new Response('<html>ok</html>', { status: 200 });
      };
      const unchangedRes = await runSync({
        dryRun: true,
        fetchFn: unchangedFetch,
        plans: [clone(plans).find((p: { id: string }) => p.id === 'chatgpt-free')!],
        models: clone(seedModels),
        briefings: clone(briefings),
        now: new Date('2026-12-20T00:00:00Z'),
      });
      assert.equal(unchangedRes.report.changedCount, 0);
      assert.equal(unchangedRes.report.requiresReview, false);
    } finally {
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
      if (prevAltKey !== undefined) process.env.GOOGLE_GENERATIVE_AI_API_KEY = prevAltKey;
    }
  });

  it('verifyEvidenceQuote rejects fabricated numeric quotes, tolerates $20 vs $20.00, and checks expectedNumbers', () => {
    const source = 'Official API pricing is $0.15 per 1 million input tokens for standard usage.';
    assert.equal(verifyEvidenceQuote(source, 'per 1 million input tokens $999.00'), false);
    assert.equal(verifyEvidenceQuote(source, 'Official API pricing is $0.15 per 1 million input tokens', [0.15]), true);
    assert.equal(verifyEvidenceQuote(source, 'Official API pricing is $0.15 per 1 million input tokens', [999]), false);

    // Tolerate decimal formatting differences like $20 vs $20.00
    const planSource = 'ChatGPT Plus costs $20.00 per month with expanded access.';
    assert.equal(verifyEvidenceQuote(planSource, 'ChatGPT Plus costs $20 per month', [20]), true);
  });

  it('rejects Tier 1/Tier 2 LLM extractions whose numeric price is missing from source text', async () => {
    const seedModel = clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!;
    const origInput = seedModel.officialPricing.inputPer1M;
    const seedPlan = clone(plans).find((p: { id: string }) => p.id === 'chatgpt-plus')!;
    const origPlanPrice = seedPlan.monthlyPriceUsd;

    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (prompt.includes('per-1M-token USD pricing facts')) {
          return JSON.stringify({
            results: [
              {
                modelId: seedModel.id,
                inputPer1M: 999,
                cachedInputPer1M: null,
                outputPer1M: null,
                contextWindow: null,
                maxOutputTokens: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: 'per 1 million input tokens $999.00',
              },
            ],
          });
        }
        if (prompt.includes('per-plan subscription pricing facts')) {
          return JSON.stringify({
            results: [
              {
                url: seedPlan.sourceUrls[0],
                planId: seedPlan.id,
                monthlyPriceUsd: 999,
                annualMonthlyPriceUsd: null,
                quotaSummary: null,
                overagePolicy: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: 'ChatGPT Plus monthly subscription plan $999.00',
              },
            ],
          });
        }
        return JSON.stringify({ approved: true, issues: [] });
      },
    });

    const mockFetch: FetchFn = async (url) => {
      if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      if (url === seedPlan.sourceUrls[0]) {
        return new Response('<html><body>ChatGPT Plus monthly subscription plan $20.00</body></html>', { status: 200 });
      }
      return new Response('<html><body>Pricing is $0.15 per 1 million input tokens</body></html>', { status: 200 });
    };

    const { models: outModels, plans: outPlans } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: [clone(seedPlan)],
      models: [clone(seedModel)],
      briefings: clone(briefings),
      geminiClient: mockGemini,
      now: new Date('2026-12-20T00:00:00Z'),
    });

    assert.equal(outModels[0].officialPricing.inputPer1M, origInput);
    assert.equal(outPlans[0].monthlyPriceUsd, origPlanPrice);
  });

  it('generateModelBriefings handles zero baselines and labels price hikes as price-increase', () => {
    const beforeZero = clone([models.find((m) => m.id === 'glm-5.3-flash')!]) as Model[];
    const afterZero = clone(beforeZero) as Model[];
    beforeZero[0].officialPricing.inputPer1M = 0;
    beforeZero[0].officialPricing.outputPer1M = 0;
    afterZero[0].officialPricing.inputPer1M = 10;
    afterZero[0].officialPricing.outputPer1M = 30;

    const hikeFromZero = generateModelBriefings(
      beforeZero,
      afterZero,
      [],
      [],
      '2026-12-20',
      '2026-12-20T00:00:00Z'
    );
    assert.equal(hikeFromZero.length, 1);
    assert.equal(hikeFromZero[0].type, 'price-increase');
    assert.equal(hikeFromZero[0].severity, 'caution');
    assert.ok(hikeFromZero[0].title.includes('인상'));
    BriefingsDatasetSchema.parse(hikeFromZero);

    // Price drop remains price-drop with signal severity
    const beforeDrop = clone(afterZero) as Model[];
    const afterDrop = clone(afterZero) as Model[];
    afterDrop[0].officialPricing.inputPer1M = 5;
    afterDrop[0].officialPricing.outputPer1M = 15;
    const dropBriefings = generateModelBriefings(
      beforeDrop,
      afterDrop,
      [],
      [],
      '2026-12-20',
      '2026-12-20T00:00:00Z'
    );
    assert.equal(dropBriefings.length, 1);
    assert.equal(dropBriefings[0].type, 'price-drop');
    assert.equal(dropBriefings[0].severity, 'signal');
    BriefingsDatasetSchema.parse(dropBriefings);
  });

  it('generateModelBriefings formats native pricing on new non-text models and emits >=10% native rate changes', () => {
    const baseVideo = clone(models.find((m) => m.id === 'gemini-omni-1.2-flash')!) as Model;
    const undiscountedUndisclosed = clone(baseVideo) as Model;
    undiscountedUndisclosed.id = 'synthetic-video-undisclosed';
    undiscountedUndisclosed.name = 'Synthetic Video Undisclosed';
    undiscountedUndisclosed.officialPricing.nativePricing = {
      unit: 'per_video_second',
      rateUsd: null,
      tierQualifier: null,
      sourceUrl: null,
    };

    // 1. New non-text models: emit native rate + unit, and keep '단가 미공개' when rateUsd is null
    const newBriefings = generateModelBriefings(
      [],
      [baseVideo, undiscountedUndisclosed],
      [baseVideo.id, undiscountedUndisclosed.id],
      [],
      '2026-12-24',
      '2026-12-24T00:00:00Z'
    );
    assert.equal(newBriefings.length, 2);
    const pricedNew = newBriefings.find((b) => b.relatedModelIds.includes(baseVideo.id))!;
    assert.equal(pricedNew.type, 'new-model');
    assert.ok(pricedNew.metricsDelta?.after?.includes('$0.15'));
    assert.ok(pricedNew.metricsDelta?.after?.includes('per_video_second'));
    assert.notEqual(pricedNew.metricsDelta?.after, '단가 미공개');

    const undisclosedNew = newBriefings.find((b) =>
      b.relatedModelIds.includes(undiscountedUndisclosed.id)
    )!;
    assert.equal(undisclosedNew.metricsDelta?.after, '단가 미공개');
    BriefingsDatasetSchema.parse(newBriefings);

    // 2. Native price drop (>= 10%) emits price-drop with signal severity
    const droppedVideo = clone(baseVideo) as Model;
    droppedVideo.officialPricing.nativePricing!.rateUsd = 0.12; // -20%
    const nativeDrop = generateModelBriefings(
      [baseVideo],
      [droppedVideo],
      [],
      [],
      '2026-12-24',
      '2026-12-24T00:00:00Z'
    );
    assert.equal(nativeDrop.length, 1);
    assert.equal(nativeDrop[0].type, 'price-drop');
    assert.equal(nativeDrop[0].severity, 'signal');
    assert.ok(nativeDrop[0].metricsDelta?.before?.includes('$0.15'));
    assert.ok(nativeDrop[0].metricsDelta?.after?.includes('$0.12'));
    assert.ok(nativeDrop[0].metricsDelta?.after?.includes('per_video_second'));
    BriefingsDatasetSchema.parse(nativeDrop);

    // 3. Native price hike (>= 10%) emits price-increase with caution severity
    const hikedVideo = clone(baseVideo) as Model;
    hikedVideo.officialPricing.nativePricing!.rateUsd = 0.18; // +20%
    const nativeHike = generateModelBriefings(
      [baseVideo],
      [hikedVideo],
      [],
      [],
      '2026-12-24',
      '2026-12-24T00:00:00Z'
    );
    assert.equal(nativeHike.length, 1);
    assert.equal(nativeHike[0].type, 'price-increase');
    assert.equal(nativeHike[0].severity, 'caution');
    assert.ok(nativeHike[0].title.includes('인상'));
    BriefingsDatasetSchema.parse(nativeHike);

    // 4. Changes < 10% or unit mismatches do not emit briefings
    const smallChange = clone(baseVideo) as Model;
    smallChange.officialPricing.nativePricing!.rateUsd = 0.155; // +3.3%
    assert.equal(
      generateModelBriefings([baseVideo], [smallChange], [], [], '2026-12-24', '2026-12-24T00:00:00Z').length,
      0
    );

    const unitMismatch = clone(baseVideo) as Model;
    unitMismatch.officialPricing.nativePricing!.unit = 'per_image';
    unitMismatch.officialPricing.nativePricing!.rateUsd = 0.05;
    assert.equal(
      generateModelBriefings([baseVideo], [unitMismatch], [], [], '2026-12-24', '2026-12-24T00:00:00Z').length,
      0
    );
  });
});

describe('Tier 1 URL coverage, maxOutputTokens, and Tier 2 overagePolicy', () => {
  const emptyCatalogResponse = (url: string): Response | null => {
    if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
    if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
    if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
    if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
    if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
    return null;
  };

  it('fetches and processes more than 20 first-party model URLs in Tier 1 without truncation', async () => {
    const baseModel = clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!;
    const manyModels: Model[] = Array.from({ length: 22 }, (_, i) => ({
      ...clone(baseModel),
      id: `test-model-${i}`,
      apiModelId: `openai/test-model-${i}`,
      name: `Test Model ${i}`,
      maxOutputTokens: 8192,
      sourceUrls: [`https://openai.com/api/pricing/model-${i}`],
    }));

    const fetchedModelUrls: string[] = [];
    const mockFetch: FetchFn = async (url) => {
      const catalogRes = emptyCatalogResponse(url);
      if (catalogRes) return catalogRes;
      if (url.startsWith('https://openai.com/api/pricing/model-')) {
        fetchedModelUrls.push(url);
        return new Response(`<html><body>Max output tokens for ${url} is 65536 tokens</body></html>`, { status: 200 });
      }
      return new Response('<html><body>plan page</body></html>', { status: 200 });
    };

    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (prompt.includes('per-1M-token USD pricing facts')) {
          const urlMatch = prompt.match(/Document URL: (https:\/\/openai\.com\/api\/pricing\/model-(\d+))/);
          if (urlMatch && urlMatch[2] === '21') {
            return JSON.stringify({
              results: [
                {
                  modelId: 'test-model-21',
                  inputPer1M: null,
                  cachedInputPer1M: null,
                  outputPer1M: null,
                  contextWindow: null,
                  maxOutputTokens: 65536,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: `Max output tokens for ${urlMatch[1]} is 65536 tokens`,
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        }
        if (prompt.includes('per-plan subscription pricing facts')) {
          return JSON.stringify({
            results: [
              {
                url: 'https://chatgpt.com/pricing',
                planId: 'chatgpt-free',
                monthlyPriceUsd: null,
                annualMonthlyPriceUsd: null,
                quotaSummary: null,
                overagePolicy: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: null,
              },
            ],
          });
        }
        return JSON.stringify({ approved: true, issues: [] });
      },
    });

    const singlePlan = [clone(plans).find((p: Plan) => p.id === 'chatgpt-free')!];
    const { report, models: outModels } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: singlePlan,
      models: manyModels,
      briefings: clone(briefings),
      geminiClient: mockGemini,
      now: new Date('2026-12-20T00:00:00Z'),
    });

    assert.equal(fetchedModelUrls.length, 22);
    assert.ok(fetchedModelUrls.includes('https://openai.com/api/pricing/model-20'));
    assert.ok(fetchedModelUrls.includes('https://openai.com/api/pricing/model-21'));
    const model21 = outModels.find((m) => m.id === 'test-model-21')!;
    assert.equal(model21.maxOutputTokens, 65536);
    assert.ok(report.updatedModelIds.includes('test-model-21'));
  });

  it('applies positive integer maxOutputTokens and rejects zero or negative values in Tier 1', async () => {
    const baseModel = clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!;
    const sharedUrl = 'https://openai.com/api/pricing/max-output-test';
    const testModels: Model[] = [
      { ...clone(baseModel), id: 'model-pos', apiModelId: 'openai/model-pos', name: 'Model Pos', maxOutputTokens: 16384, sourceUrls: [sharedUrl] },
      { ...clone(baseModel), id: 'model-zero', apiModelId: 'openai/model-zero', name: 'Model Zero', maxOutputTokens: 16384, sourceUrls: [sharedUrl] },
      { ...clone(baseModel), id: 'model-neg', apiModelId: 'openai/model-neg', name: 'Model Neg', maxOutputTokens: 16384, sourceUrls: [sharedUrl] },
    ];

    const quote = 'Official spec lists max output tokens at 131072 for flagship models';
    const mockFetch: FetchFn = async (url) => {
      const catalogRes = emptyCatalogResponse(url);
      if (catalogRes) return catalogRes;
      return new Response(`<html><body>${quote}</body></html>`, { status: 200 });
    };

    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (prompt.includes('per-1M-token USD pricing facts')) {
          return JSON.stringify({
            results: [
              {
                modelId: 'model-pos',
                inputPer1M: null,
                cachedInputPer1M: null,
                outputPer1M: null,
                contextWindow: null,
                maxOutputTokens: 131072,
                isDeprecatedOrRetired: false,
                evidenceQuote: quote,
              },
              {
                modelId: 'model-zero',
                inputPer1M: null,
                cachedInputPer1M: null,
                outputPer1M: null,
                contextWindow: null,
                maxOutputTokens: 0,
                isDeprecatedOrRetired: false,
                evidenceQuote: quote,
              },
              {
                modelId: 'model-neg',
                inputPer1M: null,
                cachedInputPer1M: null,
                outputPer1M: null,
                contextWindow: null,
                maxOutputTokens: -4096,
                isDeprecatedOrRetired: false,
                evidenceQuote: quote,
              },
            ],
          });
        }
        if (prompt.includes('per-plan subscription pricing facts')) {
          return JSON.stringify({
            results: [
              {
                url: 'https://chatgpt.com/pricing',
                planId: 'chatgpt-free',
                monthlyPriceUsd: null,
                annualMonthlyPriceUsd: null,
                quotaSummary: null,
                overagePolicy: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: null,
              },
            ],
          });
        }
        return JSON.stringify({ approved: true, issues: [] });
      },
    });

    const singlePlan = [clone(plans).find((p: Plan) => p.id === 'chatgpt-free')!];
    const { report, models: outModels } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: singlePlan,
      models: testModels,
      briefings: clone(briefings),
      geminiClient: mockGemini,
      now: new Date('2026-12-20T00:00:00Z'),
    });

    assert.equal(outModels.find((m) => m.id === 'model-pos')!.maxOutputTokens, 131072);
    assert.equal(outModels.find((m) => m.id === 'model-zero')!.maxOutputTokens, 16384);
    assert.equal(outModels.find((m) => m.id === 'model-neg')!.maxOutputTokens, 16384);
    assert.deepEqual(report.updatedModelIds, ['model-pos']);
  });

  it('applies positive integer contextWindow and ignores zero or negative values in Tier 1 without failing schema validation', async () => {
    const baseModel = clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!;
    const sharedUrl = 'https://openai.com/api/pricing/context-window-test';
    const testModels: Model[] = [
      { ...clone(baseModel), id: 'ctx-pos', apiModelId: 'openai/ctx-pos', name: 'Ctx Pos', contextWindow: 128000, sourceUrls: [sharedUrl] },
      { ...clone(baseModel), id: 'ctx-zero', apiModelId: 'openai/ctx-zero', name: 'Ctx Zero', contextWindow: 128000, sourceUrls: [sharedUrl] },
      { ...clone(baseModel), id: 'ctx-neg', apiModelId: 'openai/ctx-neg', name: 'Ctx Neg', contextWindow: 128000, sourceUrls: [sharedUrl] },
    ];

    const quote = 'Official spec lists context window at 262144 tokens for flagship models';
    const mockFetch: FetchFn = async (url) => {
      const catalogRes = emptyCatalogResponse(url);
      if (catalogRes) return catalogRes;
      return new Response(`<html><body>${quote}</body></html>`, { status: 200 });
    };

    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (prompt.includes('per-1M-token USD pricing facts')) {
          return JSON.stringify({
            results: [
              {
                modelId: 'ctx-pos',
                inputPer1M: null,
                cachedInputPer1M: null,
                outputPer1M: null,
                contextWindow: 262144,
                maxOutputTokens: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: quote,
              },
              {
                modelId: 'ctx-zero',
                inputPer1M: null,
                cachedInputPer1M: null,
                outputPer1M: null,
                contextWindow: 0,
                maxOutputTokens: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: quote,
              },
              {
                modelId: 'ctx-neg',
                inputPer1M: null,
                cachedInputPer1M: null,
                outputPer1M: null,
                contextWindow: -4096,
                maxOutputTokens: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: quote,
              },
            ],
          });
        }
        if (prompt.includes('per-plan subscription pricing facts')) {
          return JSON.stringify({
            results: [
              {
                url: 'https://chatgpt.com/pricing',
                planId: 'chatgpt-free',
                monthlyPriceUsd: null,
                annualMonthlyPriceUsd: null,
                quotaSummary: null,
                overagePolicy: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: null,
              },
            ],
          });
        }
        return JSON.stringify({ approved: true, issues: [] });
      },
    });

    const singlePlan = [clone(plans).find((p: Plan) => p.id === 'chatgpt-free')!];
    const { report, models: outModels } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: singlePlan,
      models: testModels,
      briefings: clone(briefings),
      geminiClient: mockGemini,
      now: new Date('2026-12-20T00:00:00Z'),
    });

    assert.equal(outModels.find((m) => m.id === 'ctx-pos')!.contextWindow, 262144);
    assert.equal(outModels.find((m) => m.id === 'ctx-zero')!.contextWindow, 128000);
    assert.equal(outModels.find((m) => m.id === 'ctx-neg')!.contextWindow, 128000);
    assert.deepEqual(report.updatedModelIds, ['ctx-pos']);
  });

  it('validates overagePolicy enum, falls back to Mid on invalid FL enum, and enforces evidenceQuote', async () => {
    assert.equal(
      PlanDocExtractionSchema.safeParse({
        monthlyPriceUsd: null,
        annualMonthlyPriceUsd: null,
        quotaSummary: null,
        overagePolicy: 'invalid-policy',
        isDeprecatedOrRetired: false,
        evidenceQuote: null,
      }).success,
      false
    );
    for (const valid of ['hard-cap', 'slow-queue', 'payg-api', 'topup-credits', 'unknown', null]) {
      assert.equal(
        PlanDocExtractionSchema.safeParse({
          monthlyPriceUsd: null,
          annualMonthlyPriceUsd: null,
          quotaSummary: null,
          overagePolicy: valid,
          isDeprecatedOrRetired: false,
          evidenceQuote: null,
        }).success,
        true
      );
    }

    const targetPlan = clone(plans).find((p: Plan) => p.id === 'chatgpt-go')!;
    targetPlan.overagePolicy = 'unknown';
    const otherPlan = clone(plans).find((p: Plan) => p.id === 'claude-pro')!;
    otherPlan.overagePolicy = 'unknown';

    const calledModels: string[] = [];
    const validQuote = 'Additional usage is billed via pay-as-you-go API credits';
    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (model, prompt) => {
        calledModels.push(model);
        if (prompt.includes('per-plan subscription pricing facts')) {
          if (model === 'gemini-3.5-flash-lite') {
            // Invalid enum string on FL-tier must trigger Mid-tier fallback
            return JSON.stringify({
              results: [
                {
                  url: targetPlan.sourceUrls[0],
                  planId: targetPlan.id,
                  monthlyPriceUsd: null,
                  annualMonthlyPriceUsd: null,
                  quotaSummary: null,
                  overagePolicy: 'throttle-unlimited',
                  isDeprecatedOrRetired: false,
                  evidenceQuote: validQuote,
                },
              ],
            });
          }
          // Mid-tier returns verified overagePolicy for targetPlan and unverified quote for otherPlan
          return JSON.stringify({
            results: [
              {
                url: targetPlan.sourceUrls[0],
                planId: targetPlan.id,
                monthlyPriceUsd: null,
                annualMonthlyPriceUsd: null,
                quotaSummary: null,
                overagePolicy: 'payg-api',
                isDeprecatedOrRetired: false,
                evidenceQuote: validQuote,
              },
              {
                url: otherPlan.sourceUrls[0],
                planId: otherPlan.id,
                monthlyPriceUsd: null,
                annualMonthlyPriceUsd: null,
                quotaSummary: null,
                overagePolicy: 'hard-cap',
                isDeprecatedOrRetired: false,
                evidenceQuote: 'fabricated quote not present in source page',
              },
            ],
          });
        }
        return JSON.stringify({ approved: true, issues: [] });
      },
    });

    const mockFetch: FetchFn = async (url) => {
      const catalogRes = emptyCatalogResponse(url);
      if (catalogRes) return catalogRes;
      if (url === targetPlan.sourceUrls[0]) {
        return new Response(`<html><body>${validQuote}</body></html>`, { status: 200 });
      }
      return new Response('<html><body>Claude Pro pricing overview</body></html>', { status: 200 });
    };

    const seedModels = [clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!];
    const { report, plans: outPlans } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: [targetPlan, otherPlan],
      models: seedModels,
      briefings: clone(briefings),
      geminiClient: mockGemini,
      now: new Date('2026-12-20T00:00:00Z'),
    });

    assert.ok(calledModels.includes('gemini-4-hydrogen'));
    assert.ok(report.tier2Notes.some((n) => n.includes('Tier2 FL 추출 실패')));
    assert.equal(outPlans.find((p) => p.id === targetPlan.id)!.overagePolicy, 'payg-api');
    assert.equal(outPlans.find((p) => p.id === otherPlan.id)!.overagePolicy, 'unknown');
    assert.deepEqual(report.updatedPlanIds, [targetPlan.id]);
  });

  it('preserves existing known overagePolicy when Tier 2 returns unknown or null', async () => {
    const planA = clone(plans).find((p: Plan) => p.id === 'chatgpt-free')!;
    planA.overagePolicy = 'hard-cap';
    planA.sourceUrls = ['https://chatgpt.com/pricing'];
    const planB = clone(plans).find((p: Plan) => p.id === 'chatgpt-go')!;
    planB.overagePolicy = 'slow-queue';
    planB.sourceUrls = ['https://chatgpt.com/pricing'];

    const calledModels: string[] = [];
    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (model, prompt) => {
        calledModels.push(model);
        if (prompt.includes('per-plan subscription pricing facts')) {
          return JSON.stringify({
            results: [
              {
                url: planA.sourceUrls[0],
                planId: planA.id,
                monthlyPriceUsd: null,
                annualMonthlyPriceUsd: null,
                quotaSummary: null,
                overagePolicy: 'unknown',
                isDeprecatedOrRetired: false,
                evidenceQuote: null,
              },
              {
                url: planB.sourceUrls[0],
                planId: planB.id,
                monthlyPriceUsd: null,
                annualMonthlyPriceUsd: null,
                quotaSummary: null,
                overagePolicy: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: null,
              },
            ],
          });
        }
        return JSON.stringify({ results: [] });
      },
    });

    const mockFetch: FetchFn = async (url) => {
      const catalogRes = emptyCatalogResponse(url);
      if (catalogRes) return catalogRes;
      return new Response('<html><body>ChatGPT plans page</body></html>', { status: 200 });
    };

    const seedModels = [clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!];
    const { report, plans: outPlans } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: [planA, planB],
      models: seedModels,
      briefings: clone(briefings),
      geminiClient: mockGemini,
      now: new Date('2026-12-20T00:00:00Z'),
    });

    assert.equal(outPlans.find((p) => p.id === planA.id)!.overagePolicy, 'hard-cap');
    assert.equal(outPlans.find((p) => p.id === planB.id)!.overagePolicy, 'slow-queue');
    assert.deepEqual(report.updatedPlanIds, []);
    // Neither 'unknown' nor null should trigger Mid-tier quote retry
    assert.equal(calledModels.includes('gemini-4-hydrogen'), false);
  });
});

describe('pricing provenance tier sync & fingerprint guards', () => {
  it('does not persist document fingerprints without an LLM client or when LLM returns zero verified quotes', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-fp-retry-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const singlePlan = [clone(plans).find((p: { id: string }) => p.id === 'chatgpt-free')!];
      const seedModels = [clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!];
      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify(singlePlan, null, 2));
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(seedModels, null, 2));
      writeFileSync(join(tempDir, 'data/briefings.json'), JSON.stringify(clone(briefings), null, 2));

      const mockFetch: FetchFn = async (url) => {
        if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        return new Response('<html><body>Gemini 3.5 Flash-Lite input $0.30 output $2.50 per 1M tokens</body></html>', { status: 200 });
      };

      const prevGemini = process.env.GEMINI_API_KEY;
      const prevGoogle = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
      delete process.env.GEMINI_API_KEY;
      delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
      try {
        // 1) Without LLM client: fingerprints must NOT be saved
        await runSync({
          dryRun: false,
          rootDir: tempDir,
          fetchFn: mockFetch,
          now: new Date('2026-12-20T00:00:00Z'),
        });
        let savedFp: Record<string, unknown> = {};
        try {
          savedFp = JSON.parse(readFileSync(join(tempDir, 'data/source-fingerprints.json'), 'utf-8'));
        } catch {
          savedFp = {};
        }
        assert.equal(Object.keys(savedFp).length, 0);

        // 2) With LLM returning zero verified quotes: fingerprints must STILL NOT be saved, so next run retries
        let tier1Calls = 0;
        const zeroQuoteGemini = new GeminiClient({
          apiKey: 'test',
          sleepFn: async () => {},
          invokeFn: async (_model, prompt) => {
            if (prompt.includes('per-1M-token USD pricing facts')) {
              tier1Calls++;
              return JSON.stringify({
                results: [
                  {
                    modelId: 'gemini-3.5-flash-lite',
                    inputPer1M: 0.3,
                    cachedInputPer1M: null,
                    outputPer1M: 2.5,
                    contextWindow: null,
                    maxOutputTokens: null,
                    isDeprecatedOrRetired: false,
                    evidenceQuote: 'totally fabricated quote not in page',
                  },
                ],
              });
            }
            return JSON.stringify({ results: [] });
          },
        });

        await runSync({
          dryRun: false,
          rootDir: tempDir,
          fetchFn: mockFetch,
          geminiClient: zeroQuoteGemini,
          now: new Date('2026-12-20T01:00:00Z'),
        });
        const callsAfterFirstZero = tier1Calls;
        assert.ok(callsAfterFirstZero >= 1);
        try {
          savedFp = JSON.parse(readFileSync(join(tempDir, 'data/source-fingerprints.json'), 'utf-8'));
        } catch {
          savedFp = {};
        }
        assert.equal(Object.keys(savedFp).length, 0);

        // Next run must retry Tier 1 extraction because fingerprint was not persisted
        await runSync({
          dryRun: false,
          rootDir: tempDir,
          fetchFn: mockFetch,
          geminiClient: zeroQuoteGemini,
          now: new Date('2026-12-20T02:00:00Z'),
        });
        assert.equal(tier1Calls, callsAfterFirstZero * 2);
      } finally {
        if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini;
        if (prevGoogle !== undefined) process.env.GOOGLE_GENERATIVE_AI_API_KEY = prevGoogle;
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('upgrades provenance tier to first-party-doc when a verified vendor quote matches the stored catalog price', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-fp-upgrade-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const singlePlan = [clone(plans).find((p: { id: string }) => p.id === 'chatgpt-free')!];
      const target = clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!;
      const existingIn = target.officialPricing.inputPer1M!;
      const existingOut = target.officialPricing.outputPer1M!;
      assert.notEqual(target.pricingProvenance.tier, 'first-party-doc');
      const docUrl = target.sourceUrls[0];

      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify(singlePlan, null, 2));
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify([target], null, 2));
      writeFileSync(join(tempDir, 'data/briefings.json'), JSON.stringify(clone(briefings), null, 2));

      const quote = `Gemini 3.5 Flash-Lite input $${existingIn} output $${existingOut} per 1M tokens`;
      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes(`Document URL: ${docUrl}`)) {
            return JSON.stringify({
              results: [
                {
                  modelId: 'gemini-3.5-flash-lite',
                  inputPer1M: existingIn,
                  cachedInputPer1M: null,
                  outputPer1M: existingOut,
                  contextWindow: null,
                  maxOutputTokens: null,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: quote,
                },
              ],
            });
          }
          if (prompt.includes('final QA reviewer')) {
            return JSON.stringify({ approved: true, issues: [] });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const mockFetch: FetchFn = async (url) => {
        if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        if (url === docUrl) return new Response(`<html><body>${quote}</body></html>`, { status: 200 });
        return new Response('<html><body>no pricing on this page</body></html>', { status: 200 });
      };

      const upgradeIso = '2026-12-20T05:00:00Z';
      const { report, models: outModels } = await runSync({
        dryRun: false,
        rootDir: tempDir,
        fetchFn: mockFetch,
        geminiClient: mockGemini,
        now: new Date(upgradeIso),
      });

      const upgraded = outModels.find((m) => m.id === 'gemini-3.5-flash-lite')!;
      assert.equal(upgraded.officialPricing.inputPer1M, existingIn);
      assert.equal(upgraded.officialPricing.outputPer1M, existingOut);
      assert.equal(upgraded.pricingProvenance.tier, 'first-party-doc');
      assert.equal(upgraded.pricingProvenance.pricingSourceUrl, docUrl);
      assert.equal(upgraded.pricingProvenance.verifiedAt, upgradeIso);
      assert.equal(upgraded.lastVerifiedAt, upgradeIso);
      assert.ok(report.updatedModelIds.includes('gemini-3.5-flash-lite'));
      assert.equal(report.provenanceCounts?.['first-party-doc'], 1);

      const savedFp = JSON.parse(readFileSync(join(tempDir, 'data/source-fingerprints.json'), 'utf-8'));
      assert.ok(savedFp[docUrl], 'Verified extraction must persist doc fingerprint');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('verification date refresh on confirmed syncs', () => {
  it('refreshes lastVerifiedAt for all 19 plans on unchanged URLs (304 & matching hash) without false briefings', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-plans-unchanged-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const allPlans = clone(plans);
      const seedModels = [clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!];
      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify(allPlans, null, 2));
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(seedModels, null, 2));
      writeFileSync(join(tempDir, 'data/briefings.json'), JSON.stringify(clone(briefings), null, 2));

      const htmlByUrl = new Map<string, string>();
      const planUrls = [...new Set(allPlans.flatMap((p) => p.sourceUrls))];
      planUrls.forEach((url, idx) => {
        htmlByUrl.set(url, `<html><body>Official pricing snapshot #${idx}</body></html>`);
      });

      const firstRunFetch: FetchFn = async (url) => {
        if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        return new Response(htmlByUrl.get(url) ?? '<html><body>default</body></html>', {
          status: 200,
          headers: { etag: `"etag-${url.length}"` },
        });
      };

      // Seed fingerprints on 1st run via verified LLM quotes (required since PR #64)
      const seedGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('per-plan subscription pricing facts')) {
            const urlMatch = prompt.match(/--- URL: (https?:\/\/[^\s]+) ---/);
            const pageUrl = urlMatch?.[1] ?? '';
            const idx = planUrls.indexOf(pageUrl);
            const matchedPlans = allPlans.filter((p) => p.sourceUrls.includes(pageUrl));
            return JSON.stringify({
              results: matchedPlans.map((p) => ({
                url: pageUrl,
                planId: p.id,
                monthlyPriceUsd: null,
                annualMonthlyPriceUsd: null,
                quotaSummary: null,
                overagePolicy: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: `Official pricing snapshot #${idx}`,
              })),
            });
          }
          return JSON.stringify({ results: [] });
        },
      });
      await runSync({
        dryRun: false,
        rootDir: tempDir,
        fetchFn: firstRunFetch,
        geminiClient: seedGemini,
        now: new Date('2026-12-19T00:00:00Z'),
      });

      // 2nd run: half return HTTP 304, half return identical body (matching contentHash)
      const secondRunFetch: FetchFn = async (url) => {
        if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        const idx = planUrls.indexOf(url);
        if (idx >= 0 && idx % 2 === 0) {
          return new Response(null, { status: 304 });
        }
        return new Response(htmlByUrl.get(url) ?? '<html><body>default</body></html>', { status: 200 });
      };

      const targetIso = '2026-12-20T06:00:00Z';
      const { report, plans: outPlans, briefings: outBriefings } = await runSync({
        dryRun: false,
        rootDir: tempDir,
        fetchFn: secondRunFetch,
        now: new Date(targetIso),
      });

      assert.equal(outPlans.length, 19);
      assert.ok(outPlans.every((p) => p.lastVerifiedAt === targetIso));
      assert.deepEqual(report.updatedPlanIds, []);
      assert.equal(report.changedCount, 0);
      assert.equal(report.requiresReview, false);
      assert.equal(outBriefings.length, briefings.length);

      const savedPlans = JSON.parse(readFileSync(join(tempDir, 'data/plans.json'), 'utf-8'));
      assert.ok(savedPlans.every((p: { lastVerifiedAt: string }) => p.lastVerifiedAt === targetIso));
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('refreshes plan lastVerifiedAt when Tier 2 LLM confirms current values (planChanged=false) and ignores failed/unverified quotes', async () => {
    const targetPlans = clone(plans).filter((p: { id: string }) =>
      ['chatgpt-plus', 'claude-pro'].includes(p.id)
    );
    targetPlans.forEach((p) => {
      p.lastVerifiedAt = '2026-12-10T00:00:00Z';
    });

    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (prompt.includes('per-plan subscription pricing facts')) {
          return JSON.stringify({
            results: [
              {
                url: 'https://chatgpt.com/pricing',
                planId: 'chatgpt-plus',
                monthlyPriceUsd: 20,
                annualMonthlyPriceUsd: null,
                quotaSummary: null,
                overagePolicy: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: 'ChatGPT Plus is $20/month',
              },
              {
                url: 'https://claude.ai/pricing',
                planId: 'claude-pro',
                monthlyPriceUsd: 20,
                annualMonthlyPriceUsd: null,
                quotaSummary: null,
                overagePolicy: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: 'fabricated quote not present on page',
              },
            ],
          });
        }
        return JSON.stringify({ results: [] });
      },
    });

    const mockFetch: FetchFn = async (url) => {
      if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      if (url === 'https://chatgpt.com/pricing') {
        return new Response('<html><body>ChatGPT Plus is $20/month</body></html>', { status: 200 });
      }
      if (url === 'https://claude.ai/pricing') {
        return new Response('<html><body>Claude Pro pricing overview</body></html>', { status: 200 });
      }
      return new Response('error', { status: 500 });
    };

    const targetIso = '2026-12-20T08:00:00Z';
    const { report, plans: outPlans } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: targetPlans,
      models: [clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!],
      briefings: clone(briefings),
      geminiClient: mockGemini,
      now: new Date(targetIso),
    });

    const plus = outPlans.find((p) => p.id === 'chatgpt-plus')!;
    const claude = outPlans.find((p) => p.id === 'claude-pro')!;
    assert.equal(plus.lastVerifiedAt, targetIso);
    assert.equal(claude.lastVerifiedAt, '2026-12-10T00:00:00Z');
    assert.deepEqual(report.updatedPlanIds, []);
  });

  it('checks non-text models with per-1M pricing and caution models in catalog sync, refreshing lastVerifiedAt without auto-clearing caution on single-catalog match', async () => {
    const targetIds = [
      'cohere-transcribe-2.0',
      'cohere-transcribe-nano',
      'nano-banana-3',
      'gemini-omni-1.2-flash',
      'glm-5.4-economy',
    ];
    const seedModels = clone(models)
      .filter((m: Model) => targetIds.includes(m.id))
      .map((m: Model) => ({ ...m, lastVerifiedAt: '2026-12-10T00:00:00Z' }));

    const modelsDevPayload = {
      cohere: {
        models: {
          'transcribe-2.0': {
            name: 'Cohere Transcribe 2.0',
            cost: { input: 0.45, output: 0.9 },
          },
          'transcribe-nano': {
            name: 'Cohere Transcribe Nano',
            cost: { input: 0.12, output: 0.3 },
          },
        },
      },
      google: {
        models: {
          'nano-banana-3': {
            name: 'Nano Banana 3',
            cost: { input: 1.5, output: 7.5 },
          },
          'gemini-omni-1.2-flash': {
            name: 'Gemini Omni 1.2 Flash',
            cost: { input: 1.5, output: 9.0 },
          },
        },
      },
      zai: {
        models: {
          'glm-5.4-economy': {
            name: 'GLM-5.4 Economy',
            cost: { input: 1.05, output: 3.3 },
          },
        },
      },
    };

    const mockFetch: FetchFn = async (url) => {
      if (url.includes('models.dev')) return new Response(JSON.stringify(modelsDevPayload), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response('<html><body>ok</body></html>', { status: 200 });
    };

    const targetIso = '2026-12-20T09:00:00Z';
    const { report, models: outModels } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: [clone(plans)[0]],
      models: seedModels,
      briefings: clone(briefings),
      now: new Date(targetIso),
    });

    for (const id of targetIds) {
      const m = outModels.find((x) => x.id === id)!;
      if (m.modality === 'text') {
        assert.equal(m.lastVerifiedAt, targetIso, `expected ${id} lastVerifiedAt to be refreshed`);
      } else {
        // PR #58: non-text models use native unit pricing and are guarded from token-catalog overwrites
        assert.equal(m.lastVerifiedAt, '2026-12-10T00:00:00Z', `expected ${id} not to be updated by token catalog`);
      }
    }
    // Single-catalog match must NOT clear caution status or cautionReason
    const glm = outModels.find((x) => x.id === 'glm-5.4-economy')!;
    const nano = outModels.find((x) => x.id === 'cohere-transcribe-nano')!;
    assert.equal(glm.status, 'caution');
    assert.ok(glm.cautionReason);
    assert.equal(nano.status, 'caution');
    assert.ok(nano.cautionReason);
    assert.deepEqual(report.updatedModelIds, []);
  });
});

describe('native unit pricing sync', () => {
  it('extracts and updates native unit pricing for non-text models in Tier 1 sync with verbatim evidence quotes', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-native-sync-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const singlePlan = [clone(plans).find((p: { id: string }) => p.id === 'chatgpt-free')!];
      const audioModel = clone(models).find((m: Model) => m.id === 'cohere-transcribe-2.0')!;
      const originalUnitNote = audioModel.officialPricing.unitNote;
      audioModel.officialPricing.nativePricing = {
        unit: 'per_audio_minute',
        rateUsd: 0.006,
        tierQualifier: '표준 STT 전사 (분당)',
        sourceUrl: 'https://cohere.com/pricing',
      };
      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify(singlePlan, null, 2));
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify([audioModel], null, 2));
      writeFileSync(join(tempDir, 'data/briefings.json'), JSON.stringify(clone(briefings), null, 2));

      let capturedTier1Prompt = '';
      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('Document URL: https://cohere.com/pricing')) {
            capturedTier1Prompt = prompt;
            return JSON.stringify({
              results: [
                {
                  modelId: 'cohere-transcribe-2.0',
                  inputPer1M: null,
                  cachedInputPer1M: null,
                  outputPer1M: null,
                  nativePricingUnit: 'per_audio_minute',
                  nativePricingRateUsd: 0.005,
                  nativePricingTierQualifier: 'Standard STT per minute',
                  contextWindow: null,
                  maxOutputTokens: null,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: 'Cohere Transcribe 2.0 pricing is $0.005 per audio minute',
                },
              ],
            });
          }
          if (prompt.includes('final QA reviewer')) {
            return JSON.stringify({ approved: true, issues: [] });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const mockFetch: FetchFn = async (url) => {
        if (url === 'https://cohere.com/pricing') {
          return new Response(
            '<html><body>Cohere Transcribe 2.0 pricing is $0.005 per audio minute</body></html>',
            { status: 200 }
          );
        }
        if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        return new Response('<html><body>no changes</body></html>', { status: 200 });
      };

      const { report, models: outModels } = await runSync({
        dryRun: true,
        rootDir: tempDir,
        fetchFn: mockFetch,
        geminiClient: mockGemini,
        now: new Date('2026-12-20T00:00:00Z'),
      });

      // Tier 1 prompt must request all three native pricing fields
      assert.ok(capturedTier1Prompt.includes('nativePricingUnit'));
      assert.ok(capturedTier1Prompt.includes('nativePricingRateUsd'));
      assert.ok(capturedTier1Prompt.includes('nativePricingTierQualifier'));

      assert.ok(report.updatedModelIds.includes('cohere-transcribe-2.0'));
      const updated = outModels.find((m) => m.id === 'cohere-transcribe-2.0')!;
      assert.equal(updated.officialPricing.inputPer1M, null);
      assert.equal(updated.officialPricing.nativePricing?.unit, 'per_audio_minute');
      assert.equal(updated.officialPricing.nativePricing?.rateUsd, 0.005);
      assert.equal(updated.officialPricing.nativePricing?.sourceUrl, 'https://cohere.com/pricing');
      assert.equal(updated.officialPricing.unitNote, originalUnitNote);
      assert.equal(updated.pricingProvenance.tier, 'first-party-doc');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects numberless quotes in Tier 1 (unchanged text & native models) and Tier 2 (unchanged plans)', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-numberless-sync-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const textModel = clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!;
      textModel.pricingProvenance = {
        tier: 'single-catalog',
        sources: ['models.dev'],
        pricingSourceUrl: 'https://models.dev/api.json',
        verifiedAt: '2026-12-01T00:00:00Z',
      };
      const audioModel = clone(models).find((m: Model) => m.id === 'cohere-transcribe-2.0')!;
      audioModel.pricingProvenance = {
        tier: 'static-seed',
        sources: ['static-seed'],
        pricingSourceUrl: null,
        verifiedAt: '2026-12-01T00:00:00Z',
      };
      const targetPlan = clone(plans).find((p: { id: string }) => p.id === 'chatgpt-plus')!;
      targetPlan.lastVerifiedAt = '2026-12-01T00:00:00Z';

      const textDocUrl = textModel.sourceUrls[0];
      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify([targetPlan], null, 2));
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify([textModel, audioModel], null, 2));
      writeFileSync(join(tempDir, 'data/briefings.json'), JSON.stringify(clone(briefings), null, 2));

      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes(`Document URL: ${textDocUrl}`)) {
            return JSON.stringify({
              results: [
                {
                  modelId: textModel.id,
                  inputPer1M: textModel.officialPricing.inputPer1M,
                  cachedInputPer1M: null,
                  outputPer1M: textModel.officialPricing.outputPer1M,
                  contextWindow: null,
                  maxOutputTokens: null,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: 'Gemini API official pricing documentation header banner',
                },
              ],
            });
          }
          if (prompt.includes('Document URL: https://cohere.com/pricing')) {
            return JSON.stringify({
              results: [
                {
                  modelId: audioModel.id,
                  inputPer1M: null,
                  cachedInputPer1M: null,
                  outputPer1M: null,
                  nativePricingUnit: 'per_audio_minute',
                  nativePricingRateUsd: 0.005,
                  nativePricingTierQualifier: 'Standard STT per minute',
                  contextWindow: null,
                  maxOutputTokens: null,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: 'Cohere Transcribe official audio pricing overview banner',
                },
              ],
            });
          }
          if (prompt.includes('per-plan subscription pricing facts') && prompt.includes('https://chatgpt.com/pricing')) {
            return JSON.stringify({
              results: [
                {
                  url: 'https://chatgpt.com/pricing',
                  planId: targetPlan.id,
                  monthlyPriceUsd: targetPlan.monthlyPriceUsd,
                  annualMonthlyPriceUsd: null,
                  quotaSummary: null,
                  overagePolicy: null,
                  monthlyCreditAllowanceUsd: null,
                  overageCreditMultiplier: null,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: 'ChatGPT Plus official subscription overview banner',
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const mockFetch: FetchFn = async (url) => {
        if (url === textDocUrl) {
          return new Response('<html><body>Gemini API official pricing documentation header banner</body></html>', { status: 200 });
        }
        if (url === 'https://cohere.com/pricing') {
          return new Response('<html><body>Cohere Transcribe official audio pricing overview banner</body></html>', { status: 200 });
        }
        if (url === 'https://chatgpt.com/pricing') {
          return new Response('<html><body>ChatGPT Plus official subscription overview banner</body></html>', { status: 200 });
        }
        if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        return new Response('<html><body>empty</body></html>', { status: 200 });
      };

      const { report, models: outModels, plans: outPlans } = await runSync({
        dryRun: true,
        rootDir: tempDir,
        fetchFn: mockFetch,
        geminiClient: mockGemini,
        now: new Date('2026-12-20T00:00:00Z'),
      });

      // None of the ungrounded extractions should promote provenance or mutate pricing/verification dates
      const outText = outModels.find((m) => m.id === textModel.id)!;
      const outAudio = outModels.find((m) => m.id === audioModel.id)!;
      const outPlan = outPlans.find((p) => p.id === targetPlan.id)!;
      assert.equal(outText.pricingProvenance.tier, 'single-catalog');
      assert.equal(outAudio.pricingProvenance.tier, 'static-seed');
      assert.equal(outAudio.officialPricing.nativePricing?.rateUsd, audioModel.officialPricing.nativePricing?.rateUsd);
      assert.equal(outPlan.lastVerifiedAt, '2026-12-01T00:00:00Z');
      assert.deepEqual(report.updatedModelIds, []);
      assert.deepEqual(report.updatedPlanIds, []);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('Tier 1 concurrent prefetch and shared per-run URL cache', () => {
  const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  it('overlaps Tier 1-A, Tier 1-B, Tier 1-C, and Tier 1-D HTTP requests in flight, deduplicates overlapping Tier 1/Tier 2 URLs, bounds doc concurrency, and preserves per-stage failure attribution', async () => {
    const prevKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    process.env.ARTIFICIAL_ANALYSIS_API_KEY = 'test-aa-key';
    try {
      const claudeModel = clone(models).find((m: Model) =>
        m.sourceUrls.includes('https://www.anthropic.com/pricing')
      )!;
      const extraModels: Model[] = [0, 1, 2, 3].map((i) => {
        const m = clone(models[0]) as Model;
        m.id = `overlap-model-${i}`;
        m.apiModelId = `openai/overlap-model-${i}`;
        m.name = `Overlap Model ${i}`;
        m.sourceUrls = [`https://platform.openai.com/docs/pricing/overlap-${i}`];
        return m;
      });
      const targetModels = [claudeModel, ...extraModels];

      const claudePlan = clone(plans).find((p: Plan) =>
        p.sourceUrls.includes('https://www.anthropic.com/pricing')
      )!;
      const chatgptPlan = clone(plans).find((p: Plan) => p.id === 'chatgpt-plus')!;
      const targetPlans = [claudePlan, chatgptPlan];

      const concurrencyLimit = 3;
      const inFlightStages = new Set<string>();
      let allFourTier1StagesOverlapped = false;
      let docInFlight = 0;
      let maxDocInFlight = 0;
      const fetchCounts = new Map<string, number>();

      const makeMockFetch = (failSharedUrl: boolean): FetchFn => async (url) => {
        fetchCounts.set(url, (fetchCounts.get(url) ?? 0) + 1);

        let stage = 'other';
        if (url.includes('artificialanalysis.ai')) stage = 'tier1-a';
        else if (url.includes('epoch.ai')) stage = 'tier1-b';
        else if (
          url.includes('models.dev') ||
          url.includes('openrouter.ai') ||
          url.includes('litellm') ||
          url.includes('ai-gateway.vercel.sh') ||
          url.includes('genai-prices')
        ) {
          stage = 'tier1-c';
        } else if (
          url.includes('swebench.com') ||
          url.includes('livebench.ai') ||
          url.includes('lmarena.ai') ||
          url.includes('arena.ai')
        ) {
          stage = 'tier1-fallback-bench';
        } else {
          stage = 'tier1-d-or-t2';
        }

        const isTier1Doc = targetModels.some((m) => m.sourceUrls.includes(url));
        const isFirstPartyDoc = stage === 'tier1-d-or-t2';

        if (isFirstPartyDoc) {
          docInFlight++;
          maxDocInFlight = Math.max(maxDocInFlight, docInFlight);
        }
        inFlightStages.add(isTier1Doc ? 'tier1-d' : stage);
        if (
          inFlightStages.has('tier1-a') &&
          inFlightStages.has('tier1-b') &&
          inFlightStages.has('tier1-c') &&
          inFlightStages.has('tier1-d')
        ) {
          allFourTier1StagesOverlapped = true;
        }

        try {
          await delay(60);
          if (stage === 'tier1-a') return new Response(JSON.stringify([]), { status: 200 });
          if (stage === 'tier1-b') return new Response('not found', { status: 404, statusText: 'Not Found' });
          if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
          if (stage === 'tier1-c') return new Response(JSON.stringify({}), { status: 200 });
          if (failSharedUrl && url === 'https://www.anthropic.com/pricing') {
            return new Response('Service Unavailable', { status: 503, statusText: 'Service Unavailable' });
          }
          return new Response(`<html><body>Official pricing page for ${url}</body></html>`, { status: 200 });
        } finally {
          inFlightStages.delete(isTier1Doc ? 'tier1-d' : stage);
          if (isFirstPartyDoc) docInFlight--;
        }
      };

      const { report } = await runSync({
        dryRun: true,
        fetchFn: makeMockFetch(false),
        plans: clone(targetPlans),
        models: clone(targetModels),
        briefings: clone(briefings),
        now: new Date('2026-12-20T00:00:00Z'),
        concurrency: concurrencyLimit,
      });

      assert.equal(
        allFourTier1StagesOverlapped,
        true,
        'Expected Tier 1-A, Tier 1-B, Tier 1-C, and Tier 1-D HTTP requests to overlap in flight'
      );
      assert.equal(
        fetchCounts.get('https://www.anthropic.com/pricing'),
        1,
        'Expected overlapping Tier 1 and Tier 2 URL to be fetched exactly once per runSync'
      );
      assert.ok(
        maxDocInFlight <= concurrencyLimit,
        `Expected first-party doc fetches to stay bounded by concurrency=${concurrencyLimit}, got ${maxDocInFlight}`
      );
      assert.ok(
        report.tier2Notes.some((n) => n.includes('Tier1 문서 수집 OK') && n.includes('https://www.anthropic.com/pricing'))
      );
      assert.ok(
        report.tier2Notes.some((n) => n.includes('Tier2 문서 수집 OK') && n.includes('https://www.anthropic.com/pricing'))
      );

      // Verify per-run cache is NOT persisted across separate runSync calls and failure attribution is preserved for both stages
      fetchCounts.clear();
      const failRun = await runSync({
        dryRun: true,
        fetchFn: makeMockFetch(true),
        plans: clone(targetPlans),
        models: clone(targetModels),
        briefings: clone(briefings),
        now: new Date('2026-12-20T01:00:00Z'),
        concurrency: concurrencyLimit,
      });

      assert.equal(
        fetchCounts.get('https://www.anthropic.com/pricing'),
        1,
        'Expected second runSync to fetch fresh (no cross-run cache) and still deduplicate within the run'
      );
      assert.ok(
        failRun.report.failures.some(
          (f) => f.source === 'tier1-doc' && f.url === 'https://www.anthropic.com/pricing'
        ),
        'Expected tier1-doc failure attribution on failed shared URL'
      );
      assert.ok(
        failRun.report.failures.some(
          (f) => f.source === 'tier2-doc' && f.url === 'https://www.anthropic.com/pricing'
        ),
        'Expected tier2-doc failure attribution on failed shared URL'
      );
    } finally {
      if (prevKey !== undefined) process.env.ARTIFICIAL_ANALYSIS_API_KEY = prevKey;
      else delete process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    }
  });

  it('fetches newly introduced first-party URLs on demand and includes dynamically added catalog models in Tier 1 LLM prompts', async () => {
    const prevKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    delete process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    try {
      const seedModels = [clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!];
      assert.equal(
        seedModels.some((m) => m.sourceUrls.includes('https://cohere.com/pricing')),
        false,
        'Seed models must not initially reference https://cohere.com/pricing'
      );

      const modelsDevPayload = {
        cohere: {
          models: {
            'command-z-9': {
              name: 'Command Z 9',
              release_date: '2026-12-19',
              reasoning: false,
              modalities: { input: ['text'], output: ['text'] },
              cost: { input: 0.5, output: 1.5 },
              limit: { context: 128000, output: 16384 },
            },
          },
        },
      };

      const fetchCounts = new Map<string, number>();
      const capturedTier1Prompts: string[] = [];

      const mockFetch: FetchFn = async (url) => {
        fetchCounts.set(url, (fetchCounts.get(url) ?? 0) + 1);
        if (url === 'https://models.dev/api.json') {
          return new Response(JSON.stringify(modelsDevPayload), { status: 200 });
        }
        if (url.includes('openrouter.ai') || url.includes('ai-gateway.vercel.sh')) {
          return new Response(JSON.stringify({ data: [] }), { status: 200 });
        }
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        if (url.includes('epoch.ai')) return new Response('not found', { status: 404, statusText: 'Not Found' });
        if (url === 'https://cohere.com/pricing') {
          return new Response(
            '<html><body>Command Z 9 official API pricing is $0.50 input and $1.50 output per 1M tokens with 256000 context window.</body></html>',
            { status: 200 }
          );
        }
        return new Response('<html><body>Official pricing document</body></html>', { status: 200 });
      };

      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('per-1M-token USD pricing facts')) {
            capturedTier1Prompts.push(prompt);
            if (prompt.includes('Document URL: https://cohere.com/pricing')) {
              return JSON.stringify({
                results: [
                  {
                    modelId: 'cohere-command-z-9',
                    inputPer1M: 0.5,
                    cachedInputPer1M: null,
                    outputPer1M: 1.5,
                    contextWindow: 256000,
                    maxOutputTokens: null,
                    isDeprecatedOrRetired: false,
                    evidenceQuote:
                      'Command Z 9 official API pricing is $0.50 input and $1.50 output per 1M tokens with 256000 context window.',
                  },
                ],
              });
            }
            return JSON.stringify({ results: [] });
          }
          if (prompt.includes('final QA reviewer')) {
            return JSON.stringify({ approved: true, issues: [] });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { report, models: outModels } = await runSync({
        dryRun: true,
        fetchFn: mockFetch,
        plans: [clone(plans).find((p: Plan) => p.id === 'chatgpt-free')!],
        models: seedModels,
        briefings: clone(briefings),
        geminiClient: mockGemini,
        now: new Date('2026-12-20T00:00:00Z'),
      });

      assert.ok(report.addedModelIds.includes('cohere-command-z-9'));
      assert.equal(
        fetchCounts.get('https://cohere.com/pricing'),
        1,
        'Expected newly introduced first-party URL to be fetched on demand once'
      );
      const coherePrompt = capturedTier1Prompts.find((p) =>
        p.includes('Document URL: https://cohere.com/pricing')
      );
      assert.ok(coherePrompt, 'Expected Tier 1 LLM prompt for newly introduced https://cohere.com/pricing');
      assert.ok(
        coherePrompt.includes('modelId=cohere-command-z-9'),
        'Expected dynamically added model to appear in Tier 1 LLM prompt'
      );
      const addedModel = outModels.find((m) => m.id === 'cohere-command-z-9')!;
      assert.equal(addedModel.contextWindow, 256000);
      assert.equal(addedModel.pricingProvenance.tier, 'first-party-doc');
    } finally {
      if (prevKey !== undefined) process.env.ARTIFICIAL_ANALYSIS_API_KEY = prevKey;
    }
  });
});
describe('fetchIsolated byte limits and active post-header timeouts', () => {
  it('aborts readResponseBufferWithLimit promptly on AbortSignal and handles body-less Response mocks', async () => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stalledStream = new ReadableStream<Uint8Array>({
      start(controller) {
        timer = setTimeout(() => {
          controller.enqueue(new Uint8Array([1, 2, 3]));
          controller.close();
        }, 500);
      },
      cancel() {
        cancelled = true;
        if (timer) clearTimeout(timer);
      },
    });
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), 50);
    const startedAt = Date.now();
    try {
      await assert.rejects(
        () => readResponseBufferWithLimit(new Response(stalledStream, { status: 200 }), 1024, controller.signal),
        (err: unknown) => err instanceof Error && err.name === 'AbortError'
      );
      const elapsed = Date.now() - startedAt;
      assert.equal(controller.signal.aborted, true);
      assert.equal(cancelled, true);
      assert.ok(elapsed < 400, `expected abort near 50ms, got ${elapsed}ms`);
    } finally {
      clearTimeout(abortTimer);
      if (timer) clearTimeout(timer);
    }

    // Body-less mock Response with text() fallback exceeding byte limit
    const mockOversizedTextRes = {
      headers: new Headers(),
      body: null,
      text: async () => '가'.repeat(100), // 300 UTF-8 bytes
    } as unknown as Response;
    await assert.rejects(
      () => readResponseBufferWithLimit(mockOversizedTextRes, 100),
      /exceeds limit/i
    );

    // Body-less mock Response when signal is already aborted
    const abortedController = new AbortController();
    abortedController.abort();
    const mockAbortedRes = {
      headers: new Headers(),
      body: null,
      arrayBuffer: async () => new ArrayBuffer(8),
    } as unknown as Response;
    await assert.rejects(
      () => readResponseBufferWithLimit(mockAbortedRes, 1024, abortedController.signal),
      (err: unknown) => err instanceof Error && err.name === 'AbortError'
    );
  });

  it('rejects oversized streaming and Content-Length JSON catalogs without buffering the full 30 MiB stream', async () => {
    const totalTargetBytes = 30 * 1024 * 1024;
    const chunkSize = 64 * 1024;
    const fillerChunk = new Uint8Array(chunkSize).fill(0x20); // ASCII spaces
    let openrouterStreamedBytes = 0;
    let openrouterCancelled = false;
    let litellmCancelled = false;

    const mockFetch: FetchFn = async (url) => {
      if (url.includes('openrouter.ai')) {
        let sentHeader = false;
        const stream = new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              if (!sentHeader) {
                sentHeader = true;
                const prefix = new TextEncoder().encode('{"data":[');
                openrouterStreamedBytes += prefix.byteLength;
                controller.enqueue(prefix);
                return;
              }
              if (openrouterStreamedBytes >= totalTargetBytes) {
                controller.enqueue(new TextEncoder().encode(']}'));
                controller.close();
                return;
              }
              openrouterStreamedBytes += fillerChunk.byteLength;
              controller.enqueue(fillerChunk);
            },
            cancel() {
              openrouterCancelled = true;
            },
          },
          { highWaterMark: 0 }
        );
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('litellm')) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{}'));
          },
          cancel() {
            litellmCancelled = true;
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-length': String(MAX_CATALOG_JSON_BYTES + 1) },
        });
      }
      if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response('<html>ok</html>', { status: 200 });
    };

    const { report } = await runSync({
      dryRun: true,
      timeoutMs: 5000,
      fetchFn: mockFetch,
      plans: clone(plans),
      models: clone(models),
      briefings: clone(briefings),
      now: new Date('2026-12-20T00:00:00Z'),
    });

    const orFailure = report.failures.find((f) => f.source === 'tier1-openrouter');
    assert.ok(orFailure, 'expected tier1-openrouter failure for 30 MiB stream');
    assert.match(orFailure.error, /exceeds limit/i);
    assert.equal(openrouterCancelled, true, 'expected oversized stream to be cancelled');
    assert.ok(
      openrouterStreamedBytes <= MAX_CATALOG_JSON_BYTES + chunkSize,
      `expected streamed bytes (${openrouterStreamedBytes}) to stop right after MAX_CATALOG_JSON_BYTES (${MAX_CATALOG_JSON_BYTES})`
    );
    assert.ok(openrouterStreamedBytes < totalTargetBytes);

    const lmFailure = report.failures.find((f) => f.source === 'tier1-litellm');
    assert.ok(lmFailure, 'expected tier1-litellm failure for oversized Content-Length');
    assert.match(lmFailure.error, /Content-Length.*exceeds limit/i);
    assert.equal(litellmCancelled, true, 'expected Content-Length rejected stream to be cancelled');
  });

  it('aborts stalled JSON and ZIP response bodies promptly when timeoutMs elapses after headers arrive', async () => {
    let modelsDevSignal: AbortSignal | undefined;
    let modelsDevCancelled = false;
    let epochSignal: AbortSignal | undefined;
    let epochCancelled = false;
    const timers: Array<ReturnType<typeof setTimeout>> = [];

    const makeStalledResponse = (onCancel: () => void) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          timer = setTimeout(() => {
            controller.enqueue(new TextEncoder().encode('{}'));
            controller.close();
          }, 500);
          timers.push(timer);
        },
        cancel() {
          onCancel();
          if (timer) clearTimeout(timer);
        },
      });
      return new Response(stream, { status: 200 });
    };

    const mockFetch: FetchFn = async (url, init) => {
      if (url.includes('models.dev')) {
        modelsDevSignal = init?.signal ?? undefined;
        return makeStalledResponse(() => {
          modelsDevCancelled = true;
        });
      }
      if (url.includes('epoch.ai/data/benchmark_data.zip')) {
        epochSignal = init?.signal ?? undefined;
        return makeStalledResponse(() => {
          epochCancelled = true;
        });
      }
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response('<html>ok</html>', { status: 200 });
    };

    const startedAt = Date.now();
    try {
      const { report } = await runSync({
        dryRun: true,
        timeoutMs: 150,
        fetchFn: mockFetch,
        plans: clone(plans),
        models: clone(models),
        briefings: clone(briefings),
        now: new Date('2026-12-20T00:00:00Z'),
      });
      const elapsed = Date.now() - startedAt;

      assert.equal(modelsDevSignal?.aborted, true, 'expected models.dev AbortSignal to be aborted');
      assert.equal(modelsDevCancelled, true, 'expected models.dev stream to be cancelled on timeout');
      const mdFailure = report.failures.find((f) => f.source === 'tier1-modelsdev');
      assert.ok(mdFailure, 'expected tier1-modelsdev failure on stalled body');

      assert.equal(epochSignal?.aborted, true, 'expected epoch ZIP AbortSignal to be aborted');
      assert.equal(epochCancelled, true, 'expected epoch ZIP stream to be cancelled on timeout');
      const epochFailure = report.failures.find((f) => f.source === 'tier1-epoch-benchmarks');
      assert.ok(epochFailure, 'expected tier1-epoch-benchmarks failure on stalled ZIP body');

      // Both stalled fetches run in separate phases (epoch then catalogs), each timing out near 150ms,
      // so total elapsed time should stay well under the 1000ms sum of two 500ms stalls.
      assert.ok(elapsed < 850, `expected stalled bodies to abort promptly near 150ms each, got ${elapsed}ms`);
    } finally {
      for (const t of timers) clearTimeout(t);
    }
  });

  it('enforces byte limits on Artificial Analysis JSON and parses valid bounded JSON responses cleanly', async () => {
    const prevKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    process.env.ARTIFICIAL_ANALYSIS_API_KEY = 'test-aa-key';
    try {
      const mockFetch: FetchFn = async (url) => {
        if (url.includes('artificialanalysis.ai')) {
          return new Response('{}', {
            status: 200,
            headers: { 'content-length': String(MAX_CATALOG_JSON_BYTES + 1) },
          });
        }
        if (url.includes('models.dev')) {
          return new Response(
            '\uFEFF' +
              JSON.stringify({
                openai: {
                  models: {
                    'gpt-4o': {
                      name: 'GPT-4o',
                      cost: { input: 2.5, output: 10 },
                      limit: { context: 128000, output: 16384 },
                    },
                  },
                },
              }),
            { status: 200 }
          );
        }
        if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        return new Response('<html>ok</html>', { status: 200 });
      };

      const { report } = await runSync({
        dryRun: true,
        timeoutMs: 2000,
        fetchFn: mockFetch,
        plans: clone(plans),
        models: clone(models),
        briefings: clone(briefings),
        now: new Date('2026-12-20T00:00:00Z'),
      });

      const aaFailure = report.failures.find((f) => f.source === 'tier1-artificialanalysis');
      assert.ok(aaFailure, 'expected tier1-artificialanalysis failure for oversized response');
      assert.match(aaFailure.error, /exceeds limit/i);

      assert.equal(
        report.failures.some((f) => f.source === 'tier1-modelsdev'),
        false,
        'expected valid bounded models.dev JSON (with UTF-8 BOM) to succeed'
      );
      assert.ok(
        report.tier2Notes.some((n) => n.includes('models.dev 공개 카탈로그 수집 완료 (제조사 항목 1개)')),
        'expected valid bounded models.dev payload to populate 1 catalog entry'
      );
    } finally {
      if (prevKey === undefined) {
        delete process.env.ARTIFICIAL_ANALYSIS_API_KEY;
      } else {
        process.env.ARTIFICIAL_ANALYSIS_API_KEY = prevKey;
      }
    }
  });
});

describe('quotaSummary overwrite guard & credit field quote verification', () => {
  it('preserves curated non-null quotaSummary on phrasing-only differences with zero quota-change briefings and requiresReview=false', async () => {
    const grokPlus = clone(plans).find((p: Plan) => p.id === 'grok-plus')!;
    const originalSummary = grokPlus.quotaSummary;
    assert.ok(originalSummary && originalSummary.length > 0);
    const seedModels = [clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!];

    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (prompt.includes('per-plan subscription pricing facts')) {
          return JSON.stringify({
            results: [
              {
                url: 'https://grok.com/pricing',
                planId: 'grok-plus',
                monthlyPriceUsd: grokPlus.monthlyPriceUsd,
                annualMonthlyPriceUsd: null,
                quotaSummary: 'Shared AI usage pool',
                overagePolicy: 'unknown',
                monthlyCreditAllowanceUsd: null,
                overageCreditMultiplier: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: 'Grok Plus $8 per month with Shared AI usage pool',
              },
            ],
          });
        }
        return JSON.stringify({ approved: true, issues: [] });
      },
    });

    const mockFetch: FetchFn = async (url) => {
      if (url === 'https://grok.com/pricing') {
        return new Response(
          '<html><body>Grok Plus $8 per month with Shared AI usage pool</body></html>',
          { status: 200 }
        );
      }
      if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response('<html><body>no changes</body></html>', { status: 200 });
    };

    const { report, plans: outPlans, briefings: outBriefings } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: [grokPlus],
      models: seedModels,
      briefings: clone(briefings),
      geminiClient: mockGemini,
      now: new Date('2026-12-21T10:00:00Z'),
    });

    const outGrok = outPlans.find((p) => p.id === 'grok-plus')!;
    assert.equal(outGrok.quotaSummary, originalSummary);
    assert.equal(outGrok.lastVerifiedAt, '2026-12-21T10:00:00Z');
    assert.equal(report.updatedPlanIds.includes('grok-plus'), false);
    assert.equal(report.requiresReview, false);
    assert.equal(
      outBriefings.some((b) => b.type === 'quota-change' && b.relatedPlanIds.includes('grok-plus') && b.date === '2026-12-21'),
      false
    );
    assert.ok(
      report.tier2Notes.some((n) => n.includes('quotaSummary 문구 차이 보존') && n.includes('grok-plus'))
    );
  });

  it('populates quotaSummary when currently null (e.g. chatgpt-go) and updates quotaSummary when a structured quota field changes', async () => {
    const chatgptGo = clone(plans).find((p: Plan) => p.id === 'chatgpt-go')!;
    const copilotPro = clone(plans).find((p: Plan) => p.id === 'copilot-pro')!;
    assert.equal(chatgptGo.quotaSummary, null);
    const seedModels = [clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!];

    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (prompt.includes('per-plan subscription pricing facts')) {
          if (prompt.includes('--- URL: https://chatgpt.com/pricing ---')) {
            return JSON.stringify({
              results: [
                {
                  url: 'https://chatgpt.com/pricing',
                  planId: 'chatgpt-go',
                  monthlyPriceUsd: 8,
                  annualMonthlyPriceUsd: null,
                  quotaSummary: 'Lightweight coding usage window with optional credits',
                  overagePolicy: 'topup-credits',
                  monthlyCreditAllowanceUsd: null,
                  overageCreditMultiplier: null,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: 'ChatGPT Go $8 per month with Lightweight coding usage window with optional credits',
                },
              ],
            });
          }
          if (prompt.includes('--- URL: https://github.com/features/copilot/plans ---')) {
            return JSON.stringify({
              results: [
                {
                  url: 'https://github.com/features/copilot/plans',
                  planId: 'copilot-pro',
                  monthlyPriceUsd: 10,
                  annualMonthlyPriceUsd: null,
                  quotaSummary: '$20 monthly GitHub AI Credits with 1x top-up',
                  overagePolicy: 'topup-credits',
                  monthlyCreditAllowanceUsd: 20,
                  overageCreditMultiplier: 1,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: 'GitHub Copilot Pro $10 per month includes $20 monthly GitHub AI Credits with 1x top-up',
                },
              ],
            });
          }
        }
        return JSON.stringify({ approved: true, issues: [] });
      },
    });

    const mockFetch: FetchFn = async (url) => {
      if (url === 'https://chatgpt.com/pricing') {
        return new Response(
          '<html><body>ChatGPT Go $8 per month with Lightweight coding usage window with optional credits</body></html>',
          { status: 200 }
        );
      }
      if (url === 'https://github.com/features/copilot/plans') {
        return new Response(
          '<html><body>GitHub Copilot Pro $10 per month includes $20 monthly GitHub AI Credits with 1x top-up</body></html>',
          { status: 200 }
        );
      }
      if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response('<html><body>no changes</body></html>', { status: 200 });
    };

    const { report, plans: outPlans } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: [chatgptGo, copilotPro],
      models: seedModels,
      briefings: clone(briefings),
      geminiClient: mockGemini,
      now: new Date('2026-12-21T10:00:00Z'),
    });

    const outGo = outPlans.find((p) => p.id === 'chatgpt-go')!;
    const outCopilot = outPlans.find((p) => p.id === 'copilot-pro')!;
    assert.equal(outGo.quotaSummary, 'Lightweight coding usage window with optional credits');
    assert.equal(outGo.quotaType, 'credits');
    assert.equal(outCopilot.monthlyCreditAllowanceUsd, 20);
    assert.equal(outCopilot.quotaSummary, '$20 monthly GitHub AI Credits with 1x top-up');
    assert.ok(report.updatedPlanIds.includes('chatgpt-go'));
    assert.ok(report.updatedPlanIds.includes('copilot-pro'));
  });

  it('rejects extracted monthlyCreditAllowanceUsd or overageCreditMultiplier absent from evidenceQuote', async () => {
    const cases = [
      {
        label: 'unverified monthlyCreditAllowanceUsd',
        monthlyCreditAllowanceUsd: 25,
        overageCreditMultiplier: null,
        evidenceQuote: 'Grok Plus $8 per month with Shared AI usage pool',
      },
      {
        label: 'unverified overageCreditMultiplier',
        monthlyCreditAllowanceUsd: null,
        overageCreditMultiplier: 2,
        evidenceQuote: 'Grok Plus $8 per month with Shared AI usage pool',
      },
    ];

    for (const tc of cases) {
      const grokPlus = clone(plans).find((p: Plan) => p.id === 'grok-plus')!;
      const seedModels = [clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!];

      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('per-plan subscription pricing facts')) {
            return JSON.stringify({
              results: [
                {
                  url: 'https://grok.com/pricing',
                  planId: 'grok-plus',
                  monthlyPriceUsd: 8,
                  annualMonthlyPriceUsd: null,
                  quotaSummary: 'Shared AI usage pool with credits',
                  overagePolicy: 'topup-credits',
                  monthlyCreditAllowanceUsd: tc.monthlyCreditAllowanceUsd,
                  overageCreditMultiplier: tc.overageCreditMultiplier,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: tc.evidenceQuote,
                },
              ],
            });
          }
          return JSON.stringify({ approved: true, issues: [] });
        },
      });

      const mockFetch: FetchFn = async (url) => {
        if (url === 'https://grok.com/pricing') {
          return new Response(
            '<html><body>Grok Plus $8 per month with Shared AI usage pool</body></html>',
            { status: 200 }
          );
        }
        if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        return new Response('<html><body>no changes</body></html>', { status: 200 });
      };

      const { report, plans: outPlans } = await runSync({
        dryRun: true,
        fetchFn: mockFetch,
        plans: [grokPlus],
        models: seedModels,
        briefings: clone(briefings),
        geminiClient: mockGemini,
        now: new Date('2026-12-21T10:00:00Z'),
      });

      const outGrok = outPlans.find((p) => p.id === 'grok-plus')!;
      assert.equal(outGrok.monthlyCreditAllowanceUsd, null, tc.label);
      assert.equal(outGrok.overageCreditMultiplier, null, tc.label);
      assert.equal(outGrok.overagePolicy, 'unknown', tc.label);
      assert.equal(report.updatedPlanIds.includes('grok-plus'), false, tc.label);
      assert.ok(
        report.tier2Notes.some((n) => n.includes('Tier2 근거 인용 미검증으로 폐기')),
        tc.label
      );
    }
  });
});


describe('binding all mutated numeric fields to verified quotes', () => {
  const emptyCatalogResponse = (url: string): Response | null => {
    if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
    if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
    if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
    if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
    if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
    return null;
  };

  it('verifyEvidenceQuote parses trailing x multipliers and K/M decimal and binary shorthands', () => {
    const multiplierSource =
      'Claude Max includes $100 monthly credit allowance with 1.5x overage credit multiplier and 2X burst.';
    assert.equal(
      verifyEvidenceQuote(
        multiplierSource,
        'includes $100 monthly credit allowance with 1.5x overage credit multiplier',
        [100, 1.5]
      ),
      true
    );
    assert.equal(
      verifyEvidenceQuote(
        multiplierSource,
        'with 1.5x overage credit multiplier and 2X burst',
        [1.5, 2]
      ),
      true
    );
    assert.equal(
      verifyEvidenceQuote(
        multiplierSource,
        'includes $100 monthly credit allowance with 1.5x overage credit multiplier',
        [100, 7.5]
      ),
      false
    );

    const tokenSource = 'Model supports 1M context window and 128K max output tokens.';
    assert.equal(
      verifyEvidenceQuote(tokenSource, 'Model supports 1M context window and 128K max output tokens', [1_000_000, 128_000]),
      true
    );
    assert.equal(
      verifyEvidenceQuote(tokenSource, 'Model supports 1M context window and 128K max output tokens', [1_048_576, 131_072]),
      true
    );
  });

  it('rejects fabricated nativePricingRateUsd, contextWindow, maxOutputTokens, monthlyCreditAllowanceUsd, and overageCreditMultiplier paired with number-free quotes', async () => {
    const audioModel = clone(models).find((m: Model) => m.id === 'cohere-transcribe-2.0')!;
    const origNativeRate = audioModel.officialPricing.nativePricing?.rateUsd ?? null;
    const origContextWindow = audioModel.contextWindow;
    const origMaxOutputTokens = audioModel.maxOutputTokens;

    const claudeMax = clone(plans).find((p: Plan) => p.id === 'claude-max')!;
    const origCreditAllowance = claudeMax.monthlyCreditAllowanceUsd;
    const origOverageMult = claudeMax.overageCreditMultiplier;

    const TIER1_QUOTE = 'Official Cohere audio transcription documentation overview without numeric pricing details';
    const TIER2_QUOTE = 'Official Anthropic Claude subscription overview without credit allowance figures';

    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (prompt.includes(`Document URL: ${audioModel.sourceUrls[0]}`)) {
          return JSON.stringify({
            results: [
              {
                modelId: audioModel.id,
                inputPer1M: null,
                cachedInputPer1M: null,
                outputPer1M: null,
                nativePricingUnit: 'per_audio_minute',
                nativePricingRateUsd: 42.5,
                nativePricingTierQualifier: 'Fabricated rate',
                contextWindow: 999999,
                maxOutputTokens: 12345,
                isDeprecatedOrRetired: false,
                evidenceQuote: TIER1_QUOTE,
              },
            ],
          });
        }
        if (prompt.includes('per-plan subscription pricing facts')) {
          return JSON.stringify({
            results: [
              {
                url: claudeMax.sourceUrls[0],
                planId: claudeMax.id,
                monthlyPriceUsd: null,
                annualMonthlyPriceUsd: null,
                quotaSummary: null,
                overagePolicy: null,
                monthlyCreditAllowanceUsd: 9999,
                overageCreditMultiplier: 7.5,
                isDeprecatedOrRetired: false,
                evidenceQuote: TIER2_QUOTE,
              },
            ],
          });
        }
        if (prompt.includes('final QA reviewer')) {
          return JSON.stringify({ approved: true, issues: [] });
        }
        return JSON.stringify({ results: [] });
      },
    });

    const mockFetch: FetchFn = async (url) => {
      const catalogRes = emptyCatalogResponse(url);
      if (catalogRes) return catalogRes;
      if (url === audioModel.sourceUrls[0]) {
        return new Response(`<html><body>${TIER1_QUOTE}</body></html>`, { status: 200 });
      }
      if (url === claudeMax.sourceUrls[0]) {
        return new Response(`<html><body>${TIER2_QUOTE}</body></html>`, { status: 200 });
      }
      return new Response('<html><body>empty</body></html>', { status: 200 });
    };

    const { report, models: outModels, plans: outPlans } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: [clone(claudeMax)],
      models: [clone(audioModel)],
      briefings: clone(briefings),
      geminiClient: mockGemini,
      now: new Date('2026-12-20T00:00:00Z'),
    });

    const outAudio = outModels.find((m) => m.id === audioModel.id)!;
    const outMax = outPlans.find((p) => p.id === claudeMax.id)!;

    assert.equal(outAudio.officialPricing.nativePricing?.rateUsd ?? null, origNativeRate);
    assert.equal(outAudio.contextWindow, origContextWindow);
    assert.equal(outAudio.maxOutputTokens, origMaxOutputTokens);
    assert.equal(outMax.monthlyCreditAllowanceUsd, origCreditAllowance);
    assert.equal(outMax.overageCreditMultiplier, origOverageMult);
    assert.deepEqual(report.updatedModelIds, []);
    assert.deepEqual(report.updatedPlanIds, []);
  });

  it('rejects fabricated spec-only contextWindow and maxOutputTokens when all price fields are null and quote has no numbers', async () => {
    const baseModel = clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!;
    const specUrl = 'https://openai.com/api/pricing/spec-only-quote-test';
    const testModel: Model = {
      ...clone(baseModel),
      id: 'spec-only-model',
      apiModelId: 'openai/spec-only-model',
      name: 'Spec Only Model',
      contextWindow: 128000,
      maxOutputTokens: 16384,
      sourceUrls: [specUrl],
    };

    const numberFreeQuote =
      'Official model documentation overview for developers without token limit numbers';

    const mockFetch: FetchFn = async (url) => {
      const catalogRes = emptyCatalogResponse(url);
      if (catalogRes) return catalogRes;
      if (url === specUrl) {
        return new Response(`<html><body>${numberFreeQuote}</body></html>`, { status: 200 });
      }
      return new Response('<html><body>empty</body></html>', { status: 200 });
    };

    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (prompt.includes(`Document URL: ${specUrl}`)) {
          return JSON.stringify({
            results: [
              {
                modelId: testModel.id,
                inputPer1M: null,
                cachedInputPer1M: null,
                outputPer1M: null,
                nativePricingUnit: null,
                nativePricingRateUsd: null,
                contextWindow: 999999,
                maxOutputTokens: 888888,
                isDeprecatedOrRetired: false,
                evidenceQuote: numberFreeQuote,
              },
            ],
          });
        }
        if (prompt.includes('per-plan subscription pricing facts')) {
          return JSON.stringify({ results: [] });
        }
        return JSON.stringify({ approved: true, issues: [] });
      },
    });

    const singlePlan = [clone(plans).find((p: Plan) => p.id === 'chatgpt-free')!];
    const { report, models: outModels } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: singlePlan,
      models: [testModel],
      briefings: clone(briefings),
      geminiClient: mockGemini,
      now: new Date('2026-12-20T00:00:00Z'),
    });

    const outModel = outModels.find((m) => m.id === testModel.id)!;
    assert.equal(outModel.contextWindow, 128000);
    assert.equal(outModel.maxOutputTokens, 16384);
    assert.deepEqual(report.updatedModelIds, []);
  });

  it('accepts valid quotes with K/M token limits, native rate, credit allowance, and x multiplier, and exposes them to final QA review', async () => {
    const audioModel = clone(models).find((m: Model) => m.id === 'cohere-transcribe-2.0')!;
    audioModel.officialPricing.nativePricing = {
      unit: 'per_audio_minute',
      rateUsd: 0.006,
      tierQualifier: 'Standard STT',
      sourceUrl: audioModel.sourceUrls[0],
    };
    audioModel.contextWindow = 64000;
    audioModel.maxOutputTokens = 8192;

    const claudeMax = clone(plans).find((p: Plan) => p.id === 'claude-max')!;
    claudeMax.monthlyCreditAllowanceUsd = 100;
    claudeMax.overageCreditMultiplier = 1.2;

    const validTier1Quote =
      'Cohere Transcribe 2.0 costs $0.005 per audio minute with 1M context window and 128K max output tokens';
    const validTier2Quote =
      'Claude Max includes $120 monthly credit allowance with 1.5x overage credit multiplier';

    let finalQaPrompt = '';
    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (prompt.includes(`Document URL: ${audioModel.sourceUrls[0]}`)) {
          return JSON.stringify({
            results: [
              {
                modelId: audioModel.id,
                inputPer1M: null,
                cachedInputPer1M: null,
                outputPer1M: null,
                nativePricingUnit: 'per_audio_minute',
                nativePricingRateUsd: 0.005,
                nativePricingTierQualifier: 'Standard STT',
                contextWindow: 1_000_000,
                maxOutputTokens: 131_072,
                isDeprecatedOrRetired: false,
                evidenceQuote: validTier1Quote,
              },
            ],
          });
        }
        if (prompt.includes('per-plan subscription pricing facts')) {
          return JSON.stringify({
            results: [
              {
                url: claudeMax.sourceUrls[0],
                planId: claudeMax.id,
                monthlyPriceUsd: null,
                annualMonthlyPriceUsd: null,
                quotaSummary: null,
                overagePolicy: null,
                monthlyCreditAllowanceUsd: 120,
                overageCreditMultiplier: 1.5,
                isDeprecatedOrRetired: false,
                evidenceQuote: validTier2Quote,
              },
            ],
          });
        }
        if (prompt.includes('final QA reviewer')) {
          finalQaPrompt = prompt;
          return JSON.stringify({ approved: true, issues: [] });
        }
        return JSON.stringify({ results: [] });
      },
    });

    const mockFetch: FetchFn = async (url) => {
      const catalogRes = emptyCatalogResponse(url);
      if (catalogRes) return catalogRes;
      if (url === audioModel.sourceUrls[0]) {
        return new Response(`<html><body>${validTier1Quote}</body></html>`, { status: 200 });
      }
      if (url === claudeMax.sourceUrls[0]) {
        return new Response(`<html><body>${validTier2Quote}</body></html>`, { status: 200 });
      }
      return new Response('<html><body>empty</body></html>', { status: 200 });
    };

    const { report, models: outModels, plans: outPlans } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: [clone(claudeMax)],
      models: [clone(audioModel)],
      briefings: clone(briefings),
      geminiClient: mockGemini,
      now: new Date('2026-12-20T00:00:00Z'),
    });

    const outAudio = outModels.find((m) => m.id === audioModel.id)!;
    const outMax = outPlans.find((p) => p.id === claudeMax.id)!;

    assert.equal(outAudio.officialPricing.nativePricing?.rateUsd, 0.005);
    assert.equal(outAudio.contextWindow, 1_000_000);
    assert.equal(outAudio.maxOutputTokens, 131_072);
    assert.equal(outMax.monthlyCreditAllowanceUsd, 120);
    assert.equal(outMax.overageCreditMultiplier, 1.5);
    assert.ok(report.updatedModelIds.includes(audioModel.id));
    assert.ok(report.updatedPlanIds.includes(claudeMax.id));

    assert.ok(finalQaPrompt.includes('"beforeContextWindow":64000'));
    assert.ok(finalQaPrompt.includes('"afterContextWindow":1000000'));
    assert.ok(finalQaPrompt.includes('"beforeMaxOutputTokens":8192'));
    assert.ok(finalQaPrompt.includes('"afterMaxOutputTokens":131072'));
    assert.ok(finalQaPrompt.includes('"monthlyCreditAllowanceUsd":100'));
    assert.ok(finalQaPrompt.includes('"monthlyCreditAllowanceUsd":120'));
    assert.ok(finalQaPrompt.includes('"overageCreditMultiplier":1.2'));
    assert.ok(finalQaPrompt.includes('"overageCreditMultiplier":1.5'));
  });

  it('detectPriceJumps flags nativePricing.rateUsd jumps and detectPlanPriceJumps flags credit allowance and overage multiplier jumps', () => {
    const beforeModels = clone([models.find((m) => m.id === 'cohere-transcribe-2.0')!]) as Model[];
    beforeModels[0].officialPricing.nativePricing = {
      unit: 'per_audio_minute',
      rateUsd: 0.006,
      tierQualifier: 'Standard STT',
      sourceUrl: 'https://cohere.com/pricing',
    };
    const afterModels = clone(beforeModels) as Model[];
    afterModels[0].officialPricing.nativePricing!.rateUsd = 42.5;

    const modelJumps = detectPriceJumps(beforeModels, afterModels);
    assert.equal(modelJumps.length, 1);
    assert.equal(modelJumps[0].modelId, 'cohere-transcribe-2.0');
    assert.equal(modelJumps[0].field, 'nativePricing.rateUsd');
    assert.equal(modelJumps[0].before, 0.006);
    assert.equal(modelJumps[0].after, 42.5);

    const beforePlans = clone([plans.find((p) => p.id === 'claude-max')!]) as Plan[];
    beforePlans[0].monthlyCreditAllowanceUsd = 100;
    beforePlans[0].overageCreditMultiplier = 1.0;
    const afterPlans = clone(beforePlans) as Plan[];
    afterPlans[0].monthlyCreditAllowanceUsd = 9999;
    afterPlans[0].overageCreditMultiplier = 7.5;

    const planJumps = detectPlanPriceJumps(beforePlans, afterPlans);
    assert.equal(planJumps.length, 2);
    assert.deepEqual(
      planJumps.map((j) => j.field).sort(),
      ['monthlyCreditAllowanceUsd', 'overageCreditMultiplier']
    );
  });
});

describe('decoupled cache sync, steady-state verification, and scoped price conflicts', () => {
  it('updates cachedInputPer1M, backfills null cache from fallback catalog, and refreshes lastVerifiedAt on steady-state active text models', async () => {
    const qwen = clone(models).find((m: Model) => m.id === 'qwen3.8-flash')!;
    const glm = clone(models).find((m: Model) => m.id === 'glm-5.3-flash')!;
    const deepseek = clone(models).find((m: Model) => m.id === 'deepseek-deepseek-v4-flash')!;

    qwen.lastVerifiedAt = '2026-12-10T00:00:00Z';
    qwen.officialPricing.inputPer1M = 0.113;
    qwen.officialPricing.outputPer1M = 0.382;
    qwen.officialPricing.cachedInputPer1M = 0.014;
    qwen.pricingProvenance = {
      tier: 'single-catalog',
      sources: ['models.dev'],
      pricingSourceUrl: 'https://models.dev/api.json',
      verifiedAt: '2026-12-10T00:00:00Z',
    };

    // Backfill case: cachedInputPer1M is null, models.dev omits cache_read, litellm supplies it
    glm.lastVerifiedAt = '2026-12-10T00:00:00Z';
    glm.officialPricing.inputPer1M = 0.1;
    glm.officialPricing.outputPer1M = 0.4;
    glm.officialPricing.cachedInputPer1M = null;
    glm.pricingProvenance = {
      tier: 'single-catalog',
      sources: ['models.dev'],
      pricingSourceUrl: 'https://models.dev/api.json',
      verifiedAt: '2026-12-10T00:00:00Z',
    };

    // Pure steady-state case: base & cache prices unchanged
    deepseek.lastVerifiedAt = '2026-12-10T00:00:00Z';
    deepseek.officialPricing.inputPer1M = 0.28;
    deepseek.officialPricing.outputPer1M = 0.42;
    deepseek.officialPricing.cachedInputPer1M = 0.028;
    deepseek.officialPricing.offPeakPricing = null;
    deepseek.pricingProvenance = {
      tier: 'single-catalog',
      sources: ['models.dev'],
      pricingSourceUrl: 'https://models.dev/api.json',
      verifiedAt: '2026-12-10T00:00:00Z',
    };

    const modelsDevPayload = {
      alibaba: {
        models: {
          'qwen3.8-flash': {
            name: 'Qwen3.8 Flash',
            cost: { input: 0.113, output: 0.382, cache_read: 0.011 },
          },
        },
      },
      zai: {
        models: {
          'glm-5.3-flash': {
            name: 'GLM-5.3 Flash',
            cost: { input: 0.1, output: 0.4 },
          },
        },
      },
      deepseek: {
        models: {
          'deepseek-v4-flash': {
            name: 'DeepSeek V4 Flash',
            cost: { input: 0.28, output: 0.42, cache_read: 0.028 },
          },
        },
      },
    };
    const litellmPayload = {
      [glm.apiModelId]: {
        litellm_provider: 'zai',
        input_cost_per_token: 0.1 / 1_000_000,
        output_cost_per_token: 0.4 / 1_000_000,
        cache_read_input_token_cost: 0.02 / 1_000_000,
      },
    };

    const mockFetch: FetchFn = async (url) => {
      if (url.includes('models.dev')) return new Response(JSON.stringify(modelsDevPayload), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify(litellmPayload), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response('<html><body>ok</body></html>', { status: 200 });
    };

    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (prompt.includes('final QA reviewer')) {
          return JSON.stringify({ approved: true, issues: [] });
        }
        return JSON.stringify({ results: [] });
      },
    });

    const targetIso = '2026-12-21T18:00:00Z';
    const { report, models: outModels } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: [clone(plans).find((p: { id: string }) => p.id === 'chatgpt-free')!],
      models: [qwen, glm, deepseek],
      briefings: clone(briefings),
      geminiClient: mockGemini,
      now: new Date(targetIso),
    });

    const outQwen = outModels.find((m) => m.id === 'qwen3.8-flash')!;
    const outGlm = outModels.find((m) => m.id === 'glm-5.3-flash')!;
    const outDeepseek = outModels.find((m) => m.id === 'deepseek-deepseek-v4-flash')!;

    assert.equal(outQwen.officialPricing.cachedInputPer1M, 0.011);
    assert.equal(outQwen.lastVerifiedAt, targetIso);
    assert.ok(report.updatedModelIds.includes('qwen3.8-flash'));

    assert.equal(outGlm.officialPricing.cachedInputPer1M, 0.02);
    assert.equal(outGlm.lastVerifiedAt, targetIso);
    assert.ok(report.updatedModelIds.includes('glm-5.3-flash'));

    assert.equal(outDeepseek.officialPricing.cachedInputPer1M, 0.028);
    assert.equal(outDeepseek.lastVerifiedAt, targetIso);
    assert.ok(!report.updatedModelIds.includes('deepseek-deepseek-v4-flash'));
  });

  it('records 15%+ disagreements on unchanged models as informational without blocking review', async () => {
    const qwen = clone(models).find((m: Model) => m.id === 'qwen3.8-flash')!;
    qwen.lastVerifiedAt = '2026-12-10T00:00:00Z';
    qwen.officialPricing.inputPer1M = 0.113;
    qwen.officialPricing.outputPer1M = 0.382;
    qwen.officialPricing.cachedInputPer1M = 0.014;
    qwen.pricingProvenance = {
      tier: 'single-catalog',
      sources: ['models.dev'],
      pricingSourceUrl: 'https://models.dev/api.json',
      verifiedAt: '2026-12-10T00:00:00Z',
    };

    const modelsDevPayload = {
      alibaba: {
        models: {
          'qwen3.8-flash': {
            name: 'Qwen3.8 Flash',
            cost: { input: 0.113, output: 0.382, cache_read: 0.014 },
          },
        },
      },
    };
    const litellmPayload = {
      [qwen.apiModelId]: {
        litellm_provider: 'dashscope',
        input_cost_per_token: 0.25 / 1_000_000,
        output_cost_per_token: 0.8 / 1_000_000,
      },
    };

    const mockFetch: FetchFn = async (url) => {
      if (url.includes('models.dev')) return new Response(JSON.stringify(modelsDevPayload), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify(litellmPayload), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response('<html><body>ok</body></html>', { status: 200 });
    };

    const targetIso = '2026-12-21T18:00:00Z';
    const { report, models: outModels } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: [clone(plans).find((p: { id: string }) => p.id === 'chatgpt-free')!],
      models: [qwen],
      briefings: clone(briefings),
      now: new Date(targetIso),
    });

    assert.equal(report.requiresReview, false);
    assert.equal(report.priceConflictsCount, 0);
    assert.equal(report.priceConflicts, undefined);
    assert.equal(report.informationalPriceConflictsCount, 1);
    assert.equal(report.informationalPriceConflicts?.[0]?.modelId, 'qwen3.8-flash');
    assert.equal(report.informationalPriceConflicts?.[0]?.blocking, false);
    assert.ok(report.tier2Notes.some((n) => n.includes('참고') && n.includes('qwen3.8-flash')));
    assert.equal(outModels[0].lastVerifiedAt, targetIso);
  });

  it('triggers requiresReview when a 15%+ cross-catalog disagreement occurs on a newly filled or updated base price', async () => {
    const updatedModel = clone(models).find((m: Model) => m.id === 'qwen3.8-flash')!;
    updatedModel.officialPricing.inputPer1M = 0.15;
    updatedModel.officialPricing.outputPer1M = 0.45;
    updatedModel.pricingProvenance = {
      tier: 'single-catalog',
      sources: ['models.dev'],
      pricingSourceUrl: 'https://models.dev/api.json',
      verifiedAt: '2026-12-10T00:00:00Z',
    };

    const filledModel = clone(models).find((m: Model) => m.id === 'glm-5.3-flash')!;
    filledModel.officialPricing.inputPer1M = null;
    filledModel.officialPricing.outputPer1M = null;
    filledModel.pricingProvenance = {
      tier: 'single-catalog',
      sources: ['models.dev'],
      pricingSourceUrl: 'https://models.dev/api.json',
      verifiedAt: '2026-12-10T00:00:00Z',
    };

    const modelsDevPayload = {
      alibaba: {
        models: {
          'qwen3.8-flash': {
            name: 'Qwen3.8 Flash',
            cost: { input: 0.12, output: 0.4 },
          },
        },
      },
      zai: {
        models: {
          'glm-5.3-flash': {
            name: 'GLM-5.3 Flash',
            cost: { input: 0.1, output: 0.35 },
          },
        },
      },
    };
    const litellmPayload = {
      [updatedModel.apiModelId]: {
        litellm_provider: 'dashscope',
        input_cost_per_token: 0.25 / 1_000_000,
        output_cost_per_token: 0.8 / 1_000_000,
      },
      [filledModel.apiModelId]: {
        litellm_provider: 'zai',
        input_cost_per_token: 0.2 / 1_000_000,
        output_cost_per_token: 0.7 / 1_000_000,
      },
    };

    const mockFetch: FetchFn = async (url) => {
      if (url.includes('models.dev')) return new Response(JSON.stringify(modelsDevPayload), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify(litellmPayload), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response('<html><body>ok</body></html>', { status: 200 });
    };

    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (prompt.includes('final QA reviewer')) {
          return JSON.stringify({ approved: true, issues: [] });
        }
        return JSON.stringify({ results: [] });
      },
    });

    const { report } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: [clone(plans).find((p: { id: string }) => p.id === 'chatgpt-free')!],
      models: [updatedModel, filledModel],
      briefings: clone(briefings),
      geminiClient: mockGemini,
      now: new Date('2026-12-21T18:00:00Z'),
    });

    assert.equal(report.requiresReview, true);
    assert.equal(report.priceConflictsCount, 2);
    assert.equal(report.informationalPriceConflictsCount, 0);
    assert.ok(report.priceConflicts?.every((c) => c.blocking === true));
    assert.ok(report.reviewReasons.some((r) => r.includes('교차 출처 가격 충돌') && r.includes('qwen3.8-flash')));
    assert.ok(report.reviewReasons.some((r) => r.includes('교차 출처 가격 충돌') && r.includes('glm-5.3-flash')));
  });

  it('exempts first-party-doc models from catalog price overwrites and third-party conflict detection', async () => {
    const minimax = clone(models).find((m: Model) => m.id === 'minimax-m4')!;
    assert.equal(minimax.pricingProvenance.tier, 'first-party-doc');
    const origInput = minimax.officialPricing.inputPer1M;
    const origOutput = minimax.officialPricing.outputPer1M;
    const origCached = minimax.officialPricing.cachedInputPer1M;

    const modelsDevPayload = {
      minimax: {
        models: {
          'minimax-m4': {
            name: 'MiniMax M4',
            cost: { input: 0.99, output: 3.99, cache_read: 0.25 },
          },
        },
      },
    };
    const litellmPayload = {
      [minimax.apiModelId]: {
        litellm_provider: 'minimax',
        input_cost_per_token: 2.5 / 1_000_000,
        output_cost_per_token: 8.0 / 1_000_000,
      },
    };

    const mockFetch: FetchFn = async (url) => {
      if (url.includes('models.dev')) return new Response(JSON.stringify(modelsDevPayload), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify(litellmPayload), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response('<html><body>ok</body></html>', { status: 200 });
    };

    const { report, models: outModels } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: [clone(plans).find((p: { id: string }) => p.id === 'chatgpt-free')!],
      models: [minimax],
      briefings: clone(briefings),
      now: new Date('2026-12-21T18:00:00Z'),
    });

    const outMinimax = outModels.find((m) => m.id === 'minimax-m4')!;
    assert.equal(outMinimax.officialPricing.inputPer1M, origInput);
    assert.equal(outMinimax.officialPricing.outputPer1M, origOutput);
    assert.equal(outMinimax.officialPricing.cachedInputPer1M, origCached);
    assert.equal(report.priceConflictsCount, 0);
    assert.equal(report.informationalPriceConflictsCount, 0);
    assert.equal(report.requiresReview, false);
  });
});

describe('fingerprint cache gating, registry sync unification, and bounded unchanged retry', () => {
  it('leaves lastVerifiedAt unchanged on static-seed, single-catalog, multi-catalog, and caution models on unchanged fingerprint while stamping active first-party-doc models', async () => {
    const oldIso = '2026-12-10T02:14:09Z';
    const targetIso = '2026-12-21T12:00:00Z';

    const verifiedDocModel = clone(models).find((m: Model) => m.id === 'minimax-m4')!;
    verifiedDocModel.status = 'active';
    verifiedDocModel.lastVerifiedAt = oldIso;
    verifiedDocModel.pricingProvenance = {
      tier: 'first-party-doc',
      sources: ['first-party-doc'],
      pricingSourceUrl: 'https://platform.minimax.io/docs/pricing/overview',
      verifiedAt: oldIso,
    };

    const seedModel = clone(models).find((m: Model) => m.id === 'cohere-transcribe-2.0')!;
    seedModel.status = 'active';
    seedModel.lastVerifiedAt = oldIso;
    seedModel.pricingProvenance.tier = 'static-seed';
    seedModel.pricingProvenance.verifiedAt = oldIso;

    const cautionModel = clone(models).find((m: Model) => m.id === 'cohere-transcribe-nano')!;
    cautionModel.status = 'caution';
    cautionModel.lastVerifiedAt = oldIso;
    cautionModel.pricingProvenance.tier = 'static-seed';
    cautionModel.pricingProvenance.verifiedAt = oldIso;

    const singleCatalogModel = clone(models).find((m: Model) => m.id === 'qwen3.8-flash')!;
    singleCatalogModel.status = 'active';
    singleCatalogModel.lastVerifiedAt = oldIso;
    singleCatalogModel.pricingProvenance.tier = 'single-catalog';
    singleCatalogModel.pricingProvenance.verifiedAt = oldIso;

    const multiCatalogModel = clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!;
    multiCatalogModel.status = 'active';
    multiCatalogModel.lastVerifiedAt = oldIso;
    multiCatalogModel.pricingProvenance.tier = 'multi-catalog';
    multiCatalogModel.pricingProvenance.verifiedAt = oldIso;

    const testModels = [verifiedDocModel, seedModel, cautionModel, singleCatalogModel, multiCatalogModel];
    const fp: SourceFingerprintMap = {};
    for (const m of testModels) {
      for (const u of m.sourceUrls) {
        fp[u] = { etag: '"cached"', lastModified: null, contentHash: 'same-hash', lastCheckedAt: oldIso };
      }
    }

    const mockFetch: FetchFn = async (url) => {
      if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response(null, { status: 304 });
    };

    const { models: outModels } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      models: testModels,
      plans: [clone(plans)[0]],
      briefings: clone(briefings),
      fingerprints: fp,
      now: new Date(targetIso),
    });

    assert.equal(outModels.find((m) => m.id === 'minimax-m4')!.lastVerifiedAt, targetIso);
    assert.equal(outModels.find((m) => m.id === 'cohere-transcribe-2.0')!.lastVerifiedAt, oldIso);
    assert.equal(outModels.find((m) => m.id === 'cohere-transcribe-nano')!.lastVerifiedAt, oldIso);
    assert.equal(outModels.find((m) => m.id === 'qwen3.8-flash')!.lastVerifiedAt, oldIso);
    assert.equal(outModels.find((m) => m.id === 'gemini-3.5-flash-lite')!.lastVerifiedAt, oldIso);
  });

  it('never stamps lastVerifiedAt on caution or retired plans on unchanged Tier 2 fingerprint', async () => {
    const oldIso = '2026-12-10T00:00:00Z';
    const targetIso = '2026-12-21T12:00:00Z';
    const activePlan = clone(plans).find((p: Plan) => p.id === 'chatgpt-plus')!;
    activePlan.status = 'active';
    activePlan.lastVerifiedAt = oldIso;

    const cautionPlan = clone(plans).find((p: Plan) => p.id === 'claude-pro')!;
    cautionPlan.status = 'caution';
    cautionPlan.cautionReason = 'Pricing under review';
    cautionPlan.lastVerifiedAt = oldIso;

    const retiredPlan = clone(plans).find((p: Plan) => p.id === 'grok-plus')!;
    retiredPlan.status = 'retired';
    retiredPlan.cautionReason = 'Plan discontinued';
    retiredPlan.lastVerifiedAt = oldIso;

    const testPlans = [activePlan, cautionPlan, retiredPlan];
    const fp: SourceFingerprintMap = {};
    for (const p of testPlans) {
      for (const u of p.sourceUrls) {
        fp[u] = { etag: '"cached"', lastModified: null, contentHash: 'same-hash', lastCheckedAt: oldIso };
      }
    }

    const mockFetch: FetchFn = async (url) => {
      if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response(null, { status: 304 });
    };

    const { plans: outPlans } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      models: [clone(models).find((m: Model) => m.id === 'minimax-m4')!],
      plans: testPlans,
      briefings: clone(briefings),
      fingerprints: fp,
      now: new Date(targetIso),
    });

    assert.equal(outPlans.find((p) => p.id === 'chatgpt-plus')!.lastVerifiedAt, targetIso);
    assert.equal(outPlans.find((p) => p.id === 'claude-pro')!.lastVerifiedAt, oldIso);
    assert.equal(outPlans.find((p) => p.id === 'grok-plus')!.lastVerifiedAt, oldIso);
  });

  it('merges MODEL_AUDIT_REGISTRY URLs in runTier1Models and scopes all 13 OpenAI and 8 Anthropic models to their official pricing URLs', async () => {
    const openaiAndAnthropic = clone(models)
      .filter((m: Model) => m.provider === 'OpenAI' || m.provider === 'Anthropic')
      .map((m: Model) => ({
        ...m,
        // Even if a model only had /docs/models or /claude/sonnet, registry merge + host/provider matching must cover it
        sourceUrls: m.provider === 'OpenAI'
          ? ['https://platform.openai.com/docs/models']
          : ['https://www.anthropic.com/claude/sonnet'],
      }));

    assert.equal(openaiAndAnthropic.filter((m: Model) => m.provider === 'OpenAI').length, 13);
    assert.equal(openaiAndAnthropic.filter((m: Model) => m.provider === 'Anthropic').length, 8);

    const fetchedUrls = new Set<string>();
    const promptsByUrl = new Map<string, string>();

    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        const match = prompt.match(/Document URL: (\S+)/);
        if (match) promptsByUrl.set(match[1], prompt);
        return JSON.stringify({ results: [] });
      },
    });

    const mockFetch: FetchFn = async (url) => {
      fetchedUrls.add(url);
      if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response('<html><body>Official pricing page</body></html>', { status: 200 });
    };

    await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      models: openaiAndAnthropic,
      plans: [clone(plans)[0]],
      briefings: clone(briefings),
      fingerprints: {},
      geminiClient: mockGemini,
      now: new Date('2026-12-21T12:00:00Z'),
    });

    assert.ok(fetchedUrls.has('https://platform.openai.com/docs/pricing'));
    assert.ok(fetchedUrls.has('https://www.anthropic.com/pricing'));

    const openaiPrompt = promptsByUrl.get('https://platform.openai.com/docs/pricing')!;
    const anthropicPrompt = promptsByUrl.get('https://www.anthropic.com/pricing')!;
    assert.ok(openaiPrompt, 'Expected Gemini prompt for OpenAI pricing URL');
    assert.ok(anthropicPrompt, 'Expected Gemini prompt for Anthropic pricing URL');

    for (const m of openaiAndAnthropic) {
      if (m.provider === 'OpenAI') {
        assert.ok(openaiPrompt.includes(`modelId=${m.id}`), `OpenAI pricing prompt missing ${m.id}`);
        assert.equal(anthropicPrompt.includes(`modelId=${m.id}`), false);
      } else {
        assert.ok(anthropicPrompt.includes(`modelId=${m.id}`), `Anthropic pricing prompt missing ${m.id}`);
        assert.equal(openaiPrompt.includes(`modelId=${m.id}`), false);
      }
    }
  });

  it('bypasses unchanged hash skip for cached URLs with unverified active models and enforces per-run retry cap', async () => {
    const modelA = clone(models).find((m: Model) => m.id === 'deepseek-v4.1-flash')!;
    modelA.pricingProvenance.tier = 'static-seed';
    const modelB = clone(models).find((m: Model) => m.id === 'qwen3.8-flash')!;
    modelB.pricingProvenance.tier = 'single-catalog';
    const deepseekUrl = 'https://api-docs.deepseek.com/quick_start/pricing';
    const qwenUrl = 'https://www.alibabacloud.com/help/en/model-studio/models';
    modelB.sourceUrls = [qwenUrl];
    const deepseekHtml = `<html><body>DeepSeek V4.1 Flash input $${modelA.officialPricing.inputPer1M} output $${modelA.officialPricing.outputPer1M} per 1M tokens</body></html>`;
    const qwenHtml = `<html><body>Qwen3.8 Flash input $${modelB.officialPricing.inputPer1M} output $${modelB.officialPricing.outputPer1M} per 1M tokens</body></html>`;

    const fp: SourceFingerprintMap = {
      [deepseekUrl]: {
        etag: '"ds-1"',
        lastModified: null,
        contentHash: hashNormalizedContent(normalizeHtmlToText(deepseekHtml, 60000)),
        lastCheckedAt: '2026-12-20T00:00:00Z',
      },
      [qwenUrl]: {
        etag: '"qw-1"',
        lastModified: null,
        contentHash: hashNormalizedContent(normalizeHtmlToText(qwenHtml, 60000)),
        lastCheckedAt: '2026-12-20T00:00:00Z',
      },
    };

    const extractedUrls: string[] = [];
    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (prompt.includes('final QA reviewer')) {
          return JSON.stringify({ approved: true, issues: [] });
        }
        const match = prompt.match(/Document URL: (\S+)/);
        if (match && prompt.includes('Target models for this document')) {
          extractedUrls.push(match[1]);
          if (match[1] === deepseekUrl) {
            return JSON.stringify({
              results: [
                {
                  modelId: modelA.id,
                  inputPer1M: modelA.officialPricing.inputPer1M,
                  cachedInputPer1M: null,
                  outputPer1M: modelA.officialPricing.outputPer1M,
                  contextWindow: null,
                  maxOutputTokens: null,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: `DeepSeek V4.1 Flash input $${modelA.officialPricing.inputPer1M} output $${modelA.officialPricing.outputPer1M} per 1M tokens`,
                },
              ],
            });
          }
        }
        return JSON.stringify({ results: [] });
      },
    });

    const mockFetch: FetchFn = async (url) => {
      if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      if (url === deepseekUrl) return new Response(deepseekHtml, { status: 200 });
      if (url === qwenUrl) return new Response(qwenHtml, { status: 200 });
      return new Response('<html><body>other</body></html>', { status: 200 });
    };

    const targetIso = '2026-12-21T12:00:00Z';
    const { report, models: outModels } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      models: [modelA, modelB],
      plans: [clone(plans)[0]],
      briefings: clone(briefings),
      fingerprints: fp,
      geminiClient: mockGemini,
      concurrency: 1,
      maxTier1UnchangedRetries: 1,
      now: new Date(targetIso),
    });

    // Only 1 unchanged cached URL is retried due to maxTier1UnchangedRetries: 1
    assert.deepEqual(extractedUrls, [deepseekUrl]);
    assert.equal(outModels.find((m) => m.id === modelA.id)!.pricingProvenance.tier, 'first-party-doc');
    assert.equal(outModels.find((m) => m.id === modelB.id)!.pricingProvenance.tier, 'single-catalog');
    assert.ok(report.tier2Notes.some((n) => n.includes('재추출 상한 도달')));
  });

  it('reuses prefetched Tier 1 text and strictly enforces maxTier1UnchangedRetries under concurrency=6 (with and without ETag)', async () => {
    const preferredProviders = ['DeepSeek', 'Z.ai', 'MiniMax', 'xAI', 'Mistral AI', 'Moonshot AI'];
    const selectedModels: Model[] = [];
    const usedProviders = new Set<string>();
    for (const provider of preferredProviders) {
      const found = clone(models).find((m: Model) => m.status === 'active' && m.provider === provider);
      if (found) {
        selectedModels.push(found);
        usedProviders.add(provider);
      }
    }
    for (const candidate of clone(models) as Model[]) {
      if (selectedModels.length >= 6) break;
      if (candidate.status === 'active' && !usedProviders.has(candidate.provider)) {
        selectedModels.push(candidate);
        usedProviders.add(candidate.provider);
      }
    }
    assert.equal(selectedModels.length, 6, 'Expected 6 active models from distinct providers');

    const htmlByUrl = new Map<string, string>();
    const etagByUrl = new Map<string, string>();
    const orderedTier1Urls: string[] = [];
    for (const m of selectedModels) {
      m.pricingProvenance.tier = 'static-seed';
      const firstPartyUrl =
        getModelAuditUrlsForProvider(m.provider)[0] ??
        m.sourceUrls.find(
          (u) => !/epoch\.ai|artificialanalysis\.ai|swebench\.com|livebench\.ai|lmarena\.ai|arena\.ai/i.test(u)
        )!;
      m.sourceUrls = [firstPartyUrl];
      for (const u of [...getModelAuditUrlsForProvider(m.provider), ...m.sourceUrls]) {
        if (!orderedTier1Urls.includes(u)) {
          orderedTier1Urls.push(u);
          htmlByUrl.set(
            u,
            `<html><body>${m.name} input $${m.officialPricing.inputPer1M} output $${m.officialPricing.outputPer1M} per 1M tokens (${u})</body></html>`
          );
          etagByUrl.set(u, `"tier1-etag-${orderedTier1Urls.length}"`);
        }
      }
    }

    const tier1Urls = new Set(orderedTier1Urls);
    assert.ok(tier1Urls.size >= 6, `Expected at least 6 unique Tier 1 URLs, got ${tier1Urls.size}`);
    const singlePlan = [clone(plans)[0]];
    const planUrls = new Set(singlePlan.flatMap((p: Plan) => p.sourceUrls));

    for (const withEtag of [false, true]) {
      const fp: SourceFingerprintMap = {};
      for (const [url, html] of htmlByUrl.entries()) {
        fp[url] = {
          etag: withEtag ? etagByUrl.get(url)! : null,
          lastModified: null,
          contentHash: hashNormalizedContent(normalizeHtmlToText(html, 60000)),
          lastCheckedAt: '2026-12-20T00:00:00Z',
        };
      }
      for (const pUrl of planUrls) {
        if (!fp[pUrl]) {
          const planHtml = '<html><body>plan unchanged</body></html>';
          fp[pUrl] = {
            etag: null,
            lastModified: null,
            contentHash: hashNormalizedContent(normalizeHtmlToText(planHtml, 60000)),
            lastCheckedAt: '2026-12-20T00:00:00Z',
          };
        }
      }

      const fetchCounts = new Map<string, number>();
      const conditionalRequests = new Set<string>();
      const extractedUrls: string[] = [];

      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('final QA reviewer')) {
            return JSON.stringify({ approved: true, issues: [] });
          }
          const match = prompt.match(/Document URL: (\S+)/);
          if (match && prompt.includes('Target models for this document')) {
            extractedUrls.push(match[1]);
          }
          return JSON.stringify({ results: [] });
        },
      });

      const mockFetch: FetchFn = async (url, init) => {
        if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        if (url.includes('epoch.ai')) return new Response('not found', { status: 404 });

        // Small async delay so concurrency=6 workers overlap in flight
        await new Promise((resolve) => setTimeout(resolve, 10));

        const headers = new Headers(init?.headers);
        const ifNoneMatch = headers.get('if-none-match');
        if (tier1Urls.has(url)) {
          fetchCounts.set(url, (fetchCounts.get(url) ?? 0) + 1);
          if (ifNoneMatch) {
            conditionalRequests.add(url);
            if (withEtag && ifNoneMatch === etagByUrl.get(url)) {
              return new Response(null, { status: 304 });
            }
          }
          return new Response(htmlByUrl.get(url)!, {
            status: 200,
            headers: withEtag ? { etag: etagByUrl.get(url)! } : undefined,
          });
        }
        return new Response('<html><body>plan unchanged</body></html>', { status: 200 });
      };

      const { report } = await runSync({
        dryRun: true,
        fetchFn: mockFetch,
        models: clone(selectedModels),
        plans: clone(singlePlan),
        briefings: clone(briefings),
        fingerprints: fp,
        geminiClient: mockGemini,
        concurrency: 6,
        maxTier1UnchangedRetries: 2,
        now: new Date('2026-12-21T12:00:00Z'),
      });

      // Every unique Tier 1 URL must be fetched at most once (no duplicate GETs, no 304+200 round-trip)
      for (const url of tier1Urls) {
        assert.equal(
          fetchCounts.get(url),
          1,
          `Expected exactly 1 fetch for ${url} (withEtag=${withEtag}), got ${fetchCounts.get(url)}`
        );
      }
      // Strictly enforces maxTier1UnchangedRetries: 2 even under concurrency=6
      assert.equal(
        extractedUrls.length,
        2,
        `Expected exactly 2 unchanged retries (withEtag=${withEtag}), got ${extractedUrls.length}`
      );
      if (withEtag) {
        for (const retriedUrl of extractedUrls) {
          assert.equal(
            conditionalRequests.has(retriedUrl),
            false,
            `Expected pre-selected ETag retry URL ${retriedUrl} to skip conditional 304 round-trip`
          );
        }
        assert.equal(
          conditionalRequests.size,
          tier1Urls.size - 2,
          'Expected non-retried ETag URLs to use conditional If-None-Match requests'
        );
      }
      assert.ok(report.tier2Notes.some((n) => n.includes('재추출 상한 도달')));
    }
  });

  it('releases reserved Tier 1 retry slots when a pre-selected URL changes or fails, letting a later ETag URL retry', async () => {
    const preferredProviders = ['DeepSeek', 'Z.ai', 'MiniMax', 'xAI'];
    const selectedModels: Model[] = [];
    for (const provider of preferredProviders) {
      const found = clone(models).find((m: Model) => m.status === 'active' && m.provider === provider);
      if (found) selectedModels.push(found);
    }
    assert.equal(selectedModels.length, 4, 'Expected 4 active models from distinct providers');

    const htmlByUrl = new Map<string, string>();
    const etagByUrl = new Map<string, string>();
    const fp: SourceFingerprintMap = {};

    for (const m of selectedModels) {
      m.pricingProvenance.tier = 'static-seed';
      const firstPartyUrl =
        getModelAuditUrlsForProvider(m.provider)[0] ??
        m.sourceUrls.find(
          (u) => !/epoch\.ai|artificialanalysis\.ai|swebench\.com|livebench\.ai|lmarena\.ai|arena\.ai/i.test(u)
        )!;
      m.sourceUrls = [firstPartyUrl];
    }
    const orderedUrls = [
      ...new Set([
        ...selectedModels.flatMap((m) => getModelAuditUrlsForProvider(m.provider)),
        ...selectedModels.flatMap((m) => m.sourceUrls),
      ]),
    ];
    for (let i = 0; i < orderedUrls.length; i++) {
      const u = orderedUrls[i];
      const baseHtml = `<html><body>Model ${i + 1} pricing input $1.00 output $2.00 per 1M tokens (${u})</body></html>`;
      htmlByUrl.set(u, baseHtml);
      const etag = `"release-etag-${i + 1}"`;
      etagByUrl.set(u, etag);
      fp[u] = {
        etag,
        lastModified: null,
        contentHash: hashNormalizedContent(normalizeHtmlToText(baseHtml, 60000)),
        lastCheckedAt: '2026-12-20T00:00:00Z',
      };
    }
    assert.ok(orderedUrls.length >= 4, `Expected at least 4 unique Tier 1 URLs, got ${orderedUrls.length}`);

    const [changedUrl, failingUrl, fallbackUrlA, fallbackUrlB] = orderedUrls;
    const fetchCounts = new Map<string, number>();
    const extractedUrls: string[] = [];

    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (prompt.includes('final QA reviewer')) {
          return JSON.stringify({ approved: true, issues: [] });
        }
        const match = prompt.match(/Document URL: (\S+)/);
        if (match && prompt.includes('Target models for this document')) {
          extractedUrls.push(match[1]);
        }
        return JSON.stringify({ results: [] });
      },
    });

    const mockFetch: FetchFn = async (url, init) => {
      if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      if (url.includes('epoch.ai')) return new Response('not found', { status: 404 });

      await new Promise((resolve) => setTimeout(resolve, 10));

      if (htmlByUrl.has(url)) {
        fetchCounts.set(url, (fetchCounts.get(url) ?? 0) + 1);
        if (url === failingUrl) {
          return new Response('Internal Server Error', { status: 500, statusText: 'Internal Server Error' });
        }
        if (url === changedUrl) {
          return new Response(`${htmlByUrl.get(url)!}<!-- updated --> updated pricing`, {
            status: 200,
            headers: { etag: '"changed-etag-new"' },
          });
        }
        const headers = new Headers(init?.headers);
        if (headers.get('if-none-match') === etagByUrl.get(url)) {
          return new Response(null, { status: 304 });
        }
        return new Response(htmlByUrl.get(url)!, {
          status: 200,
          headers: { etag: etagByUrl.get(url)! },
        });
      }
      return new Response('<html><body>other</body></html>', { status: 200 });
    };

    await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      models: clone(selectedModels),
      plans: [clone(plans)[0]],
      briefings: clone(briefings),
      fingerprints: fp,
      geminiClient: mockGemini,
      concurrency: 6,
      maxTier1UnchangedRetries: 2,
      now: new Date('2026-12-21T12:00:00Z'),
    });

    // changedUrl and failingUrl each fetched once and released their reserved slots
    assert.equal(fetchCounts.get(changedUrl), 1);
    assert.equal(fetchCounts.get(failingUrl), 1);
    // fallbackUrlA and fallbackUrlB received 304 during prefetch and performed 1 fallback unconditional fetch each
    assert.equal(fetchCounts.get(fallbackUrlA), 2);
    assert.equal(fetchCounts.get(fallbackUrlB), 2);
    // changedUrl (changed) + fallbackUrlA + fallbackUrlB (2 unchanged retries) were extracted
    assert.ok(extractedUrls.includes(changedUrl));
    assert.ok(extractedUrls.includes(fallbackUrlA));
    assert.ok(extractedUrls.includes(fallbackUrlB));
    assert.equal(extractedUrls.length, 3);
  });
});

describe('Gemini quota exhaustion fallback guard and unverified quote retry cap', () => {
  it('skips Tier1/Tier2 mid fallback when FL daily quota is exhausted to avoid cascading mid exhaustion', async () => {
    const prevAaKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    delete process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    try {
      const singlePlan = [clone(plans).find((p: Plan) => p.id === 'chatgpt-free')!];
      const seedModels = [clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!];

      const mockFetch: FetchFn = async (url) => {
        if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        return new Response('<html><body>Gemini input $0.30 output $2.50 per 1M tokens</body></html>', { status: 200 });
      };

      const dailyQuotaError = Object.assign(
        new Error(
          JSON.stringify({
            error: {
              code: 429,
              message: 'You exceeded your current quota',
              status: 'RESOURCE_EXHAUSTED',
              details: [
                {
                  '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
                  violations: [
                    {
                      quotaMetric:
                        'generativelanguage.googleapis.com/generate_content_free_tier_requests',
                      quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier',
                      quotaValue: '500',
                    },
                  ],
                },
              ],
            },
          })
        ),
        { status: 429 }
      );

      let midCalls = 0;
      const dailyExhaustedGemini = new GeminiClient({
        apiKey: 'test',
        flModels: [{ id: 'gemini-3.5-flash-lite', rpm: 10, rpd: 500, tpm: 250_000 }],
        midModels: [{ id: 'gemini-4-hydrogen', rpm: 5, rpd: 20, tpm: 250_000 }],
        sleepFn: async () => {},
        invokeFn: async (model) => {
          if (model === 'gemini-3.5-flash-lite') {
            throw dailyQuotaError;
          }
          midCalls++;
          return JSON.stringify({ results: [] });
        },
      });

      const { report } = await runSync({
        dryRun: true,
        fetchFn: mockFetch,
        plans: singlePlan,
        models: seedModels,
        briefings: clone(briefings),
        geminiClient: dailyExhaustedGemini,
        now: new Date('2026-12-20T00:00:00Z'),
      });

      assert.equal(midCalls, 0, 'Expected no mid fallback calls when FL daily quota is exhausted');
      const usage = report.geminiUsage!;
      assert.ok(usage.exhaustedModels.includes('gemini-3.5-flash-lite'));
      assert.ok(
        usage.errors.some(
          (e) =>
            e.quotaScope === 'daily' &&
            e.quotaId === 'GenerateRequestsPerDayPerProjectPerModel-FreeTier'
        )
      );
      assert.ok(
        report.tier2Notes.some((n) => n.includes('Tier1 FL 일일 한도 소진 — 미들급 폴백 생략')),
        'Expected Tier1 note to skip mid fallback'
      );
      assert.ok(
        report.tier2Notes.some((n) => n.includes('Tier2 FL 일일 한도 소진 — 미들급 폴백 생략')),
        'Expected Tier2 note to skip mid fallback'
      );
      assert.ok(report.failures.some((f) => f.source === 'tier1-llm'));
      assert.ok(report.failures.some((f) => f.source === 'tier2-llm'));
    } finally {
      if (prevAaKey !== undefined) process.env.ARTIFICIAL_ANALYSIS_API_KEY = prevAaKey;
    }
  });

  it('caps repeated extraction of pages whose evidence quotes never verify and skips them on later runs', async () => {
    const prevAaKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    delete process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-unverified-cap-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const singlePlan = [clone(plans).find((p: Plan) => p.id === 'chatgpt-free')!];
      const seedModels = [clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!];
      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify(singlePlan, null, 2));
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(seedModels, null, 2));
      writeFileSync(join(tempDir, 'data/briefings.json'), JSON.stringify(clone(briefings), null, 2));

      const mockFetch: FetchFn = async (url) => {
        if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        return new Response('<html><body>Gemini 3.5 Flash-Lite input $0.30 output $2.50 per 1M tokens</body></html>', { status: 200 });
      };

      let tier1Calls = 0;
      const zeroQuoteGemini = new GeminiClient({
        apiKey: 'test',
        flModels: [{ id: 'gemini-3.5-flash-lite', rpm: 100, rpd: 1000, tpm: 1_000_000 }],
        midModels: [{ id: 'gemini-4-hydrogen', rpm: 100, rpd: 1000, tpm: 1_000_000 }],
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('per-1M-token USD pricing facts')) {
            tier1Calls++;
            return JSON.stringify({
              results: [
                {
                  modelId: 'gemini-3.5-flash-lite',
                  inputPer1M: 0.3,
                  cachedInputPer1M: null,
                  outputPer1M: 2.5,
                  contextWindow: null,
                  maxOutputTokens: null,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: 'totally fabricated quote not in page',
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const run = (iso: string) =>
        runSync({
          dryRun: false,
          rootDir: tempDir,
          fetchFn: mockFetch,
          geminiClient: zeroQuoteGemini,
          maxUnverifiedQuoteRetries: 2,
          now: new Date(iso),
        });

      await run('2026-12-20T01:00:00Z');
      const callsAfterFirst = tier1Calls;
      assert.ok(callsAfterFirst > 0);

      await run('2026-12-20T02:00:00Z');
      assert.equal(tier1Calls, callsAfterFirst * 2, 'Expected unverified pages to retry within cap');
      const callsAfterSecond = tier1Calls;

      const { report } = await run('2026-12-20T03:00:00Z');
      assert.equal(
        tier1Calls,
        callsAfterSecond,
        'Expected capped unverified pages to skip LLM extraction on 3rd run'
      );
      assert.ok(
        report.tier2Notes.some((n) => n.includes('재시도 상한 도달 — 추출 생략')),
        'Expected retry-cap skip notes for capped pages'
      );

      const savedRetries = JSON.parse(
        readFileSync(join(tempDir, 'data/unverified-quote-retries.json'), 'utf-8')
      ) as Record<string, { contentHash: string; attempts: number }>;
      const urls = Object.keys(savedRetries);
      assert.ok(urls.length > 0);
      assert.ok(urls.every((u) => savedRetries[u].attempts >= 2));

      let savedFp: Record<string, unknown> = {};
      try {
        savedFp = JSON.parse(readFileSync(join(tempDir, 'data/source-fingerprints.json'), 'utf-8'));
      } catch {
        savedFp = {};
      }
      assert.equal(Object.keys(savedFp).length, 0, 'Unverified quotes must still not persist fingerprints');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
      if (prevAaKey !== undefined) process.env.ARTIFICIAL_ANALYSIS_API_KEY = prevAaKey;
    }
  });
});

describe('unchanged verification timestamps and Tier 1 URL scoping', () => {
  it('refreshes pricingProvenance.verifiedAt on unchanged Stage 4 verifiedByCatalog for multi-catalog and single-catalog models while leaving first-party-doc and static-seed untouched', async () => {
    const oldIso = '2026-12-10T00:00:00Z';
    const targetIso = '2026-12-22T12:00:00Z';

    const multiCatalogModel = clone(models).find((m: Model) => m.id === 'deepseek-deepseek-v4-flash')!;
    multiCatalogModel.status = 'active';
    multiCatalogModel.lastVerifiedAt = oldIso;
    multiCatalogModel.officialPricing.inputPer1M = 0.28;
    multiCatalogModel.officialPricing.outputPer1M = 0.42;
    multiCatalogModel.officialPricing.cachedInputPer1M = 0.028;
    multiCatalogModel.officialPricing.offPeakPricing = null;
    multiCatalogModel.pricingProvenance = {
      tier: 'multi-catalog',
      sources: ['models.dev', 'openrouter'],
      pricingSourceUrl: 'https://models.dev/api.json',
      verifiedAt: oldIso,
    };

    const singleCatalogModel = clone(models).find((m: Model) => m.id === 'qwen3.8-flash')!;
    singleCatalogModel.status = 'active';
    singleCatalogModel.lastVerifiedAt = oldIso;
    singleCatalogModel.officialPricing.inputPer1M = 0.113;
    singleCatalogModel.officialPricing.outputPer1M = 0.382;
    singleCatalogModel.officialPricing.cachedInputPer1M = 0.014;
    singleCatalogModel.pricingProvenance = {
      tier: 'single-catalog',
      sources: ['models.dev'],
      pricingSourceUrl: 'https://models.dev/api.json',
      verifiedAt: oldIso,
    };

    const firstPartyModel = clone(models).find((m: Model) => m.id === 'minimax-m4')!;
    firstPartyModel.status = 'active';
    firstPartyModel.lastVerifiedAt = oldIso;
    firstPartyModel.officialPricing.inputPer1M = 0.3;
    firstPartyModel.officialPricing.outputPer1M = 1.2;
    firstPartyModel.officialPricing.cachedInputPer1M = 0.03;
    firstPartyModel.pricingProvenance = {
      tier: 'first-party-doc',
      sources: ['first-party-doc'],
      pricingSourceUrl: 'https://platform.minimax.io/docs/pricing/overview',
      verifiedAt: oldIso,
    };

    const staticSeedModel = clone(models).find((m: Model) => m.id === 'glm-5.3-flash')!;
    staticSeedModel.status = 'active';
    staticSeedModel.lastVerifiedAt = oldIso;
    staticSeedModel.officialPricing.inputPer1M = 0.1;
    staticSeedModel.officialPricing.outputPer1M = 0.4;
    staticSeedModel.officialPricing.cachedInputPer1M = 0.02;
    staticSeedModel.pricingProvenance = {
      tier: 'static-seed',
      sources: ['static-seed'],
      pricingSourceUrl: null,
      verifiedAt: oldIso,
    };

    const modelsDevPayload = {
      deepseek: {
        models: {
          'deepseek-v4-flash': {
            name: 'DeepSeek V4 Flash',
            cost: { input: 0.28, output: 0.42, cache_read: 0.028 },
          },
        },
      },
      alibaba: {
        models: {
          'qwen3.8-flash': {
            name: 'Qwen3.8 Flash',
            cost: { input: 0.113, output: 0.382, cache_read: 0.014 },
          },
        },
      },
      minimax: {
        models: {
          'minimax-m4': {
            name: 'MiniMax M4',
            cost: { input: 0.3, output: 1.2, cache_read: 0.03 },
          },
        },
      },
      zai: {
        models: {
          'glm-5.3-flash': {
            name: 'GLM-5.3 Flash',
            cost: { input: 0.1, output: 0.4, cache_read: 0.02 },
          },
        },
      },
    };

    const mockFetch: FetchFn = async (url) => {
      if (url.includes('models.dev')) return new Response(JSON.stringify(modelsDevPayload), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response('<html><body>ok</body></html>', { status: 200 });
    };

    const { report, models: outModels } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: [clone(plans).find((p: Plan) => p.id === 'chatgpt-free')!],
      models: [multiCatalogModel, singleCatalogModel, firstPartyModel, staticSeedModel],
      briefings: clone(briefings),
      now: new Date(targetIso),
    });

    const outMulti = outModels.find((m) => m.id === 'deepseek-deepseek-v4-flash')!;
    const outSingle = outModels.find((m) => m.id === 'qwen3.8-flash')!;
    const outFirstParty = outModels.find((m) => m.id === 'minimax-m4')!;
    const outSeed = outModels.find((m) => m.id === 'glm-5.3-flash')!;

    assert.equal(outMulti.lastVerifiedAt, targetIso);
    assert.equal(outMulti.pricingProvenance.verifiedAt, targetIso);
    assert.equal(outMulti.pricingProvenance.tier, 'multi-catalog');
    assert.ok(!report.updatedModelIds.includes('deepseek-deepseek-v4-flash'));

    assert.equal(outSingle.lastVerifiedAt, targetIso);
    assert.equal(outSingle.pricingProvenance.verifiedAt, targetIso);
    assert.equal(outSingle.pricingProvenance.tier, 'single-catalog');
    assert.ok(!report.updatedModelIds.includes('qwen3.8-flash'));

    assert.equal(outFirstParty.pricingProvenance.tier, 'first-party-doc');
    assert.equal(outFirstParty.pricingProvenance.verifiedAt, oldIso);

    assert.equal(outSeed.pricingProvenance.tier, 'static-seed');
    assert.equal(outSeed.pricingProvenance.verifiedAt, oldIso);
  });

  it('scopes unchanged Tier 1 URL refreshes to active first-party-doc models whose pricingSourceUrl matches that URL', async () => {
    const oldIso = '2026-12-10T00:00:00Z';
    const targetIso = '2026-12-22T12:00:00Z';

    const haiku = clone(models).find((m: Model) => m.id === 'anthropic-claude-haiku-5-5')!;
    haiku.status = 'active';
    haiku.lastVerifiedAt = oldIso;
    haiku.pricingProvenance = {
      tier: 'first-party-doc',
      sources: ['first-party-doc'],
      pricingSourceUrl: 'https://www.anthropic.com/claude/haiku',
      verifiedAt: oldIso,
    };

    const opus = clone(models).find((m: Model) => m.id === 'anthropic-claude-opus-5-5')!;
    opus.status = 'active';
    opus.lastVerifiedAt = oldIso;
    opus.pricingProvenance = {
      tier: 'first-party-doc',
      sources: ['first-party-doc'],
      pricingSourceUrl: 'https://www.anthropic.com/pricing',
      verifiedAt: oldIso,
    };

    const testModels = [haiku, opus];
    const fp: SourceFingerprintMap = {
      'https://www.anthropic.com/claude/haiku': {
        etag: '"haiku-etag"',
        lastModified: null,
        contentHash: 'haiku-same-hash',
        lastCheckedAt: oldIso,
      },
    };

    const mockFetch: FetchFn = async (url) => {
      if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      if (url === 'https://www.anthropic.com/claude/haiku') {
        return new Response(null, { status: 304 });
      }
      // Sibling provider URLs fail so only the unchanged haiku URL succeeds
      return new Response('Service Unavailable', { status: 503 });
    };

    const { models: outModels } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      models: testModels,
      plans: [clone(plans).find((p: Plan) => p.id === 'chatgpt-free')!],
      briefings: clone(briefings),
      fingerprints: fp,
      now: new Date(targetIso),
    });

    const outHaiku = outModels.find((m) => m.id === 'anthropic-claude-haiku-5-5')!;
    const outOpus = outModels.find((m) => m.id === 'anthropic-claude-opus-5-5')!;

    assert.equal(outHaiku.lastVerifiedAt, targetIso);
    assert.equal(outHaiku.pricingProvenance.verifiedAt, targetIso);
    assert.equal(outOpus.lastVerifiedAt, oldIso);
    assert.equal(outOpus.pricingProvenance.verifiedAt, oldIso);
  });

  it('refreshes pricingProvenance.verifiedAt on unchanged non-text nativePricing Tier 1 confirmation', async () => {
    const oldIso = '2026-12-10T00:00:00Z';
    const targetIso = '2026-12-22T12:00:00Z';
    const docUrl = 'https://cohere.com/pricing';

    const audioModel = clone(models).find((m: Model) => m.id === 'cohere-transcribe-2.0')!;
    audioModel.status = 'active';
    audioModel.lastVerifiedAt = oldIso;
    audioModel.officialPricing.nativePricing = {
      unit: 'per_audio_minute',
      rateUsd: 0.005,
      tierQualifier: 'Standard STT per minute',
      sourceUrl: docUrl,
    };
    audioModel.pricingProvenance = {
      tier: 'first-party-doc',
      sources: ['first-party-doc'],
      pricingSourceUrl: docUrl,
      verifiedAt: oldIso,
    };

    const quote = 'Cohere Transcribe 2.0 Standard STT per minute $0.005 per audio minute';
    const mockFetch: FetchFn = async (url) => {
      if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      if (url === docUrl) {
        return new Response(`<html><body>${quote}</body></html>`, { status: 200 });
      }
      return new Response('<html><body>no pricing</body></html>', { status: 200 });
    };

    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (prompt.includes('final QA reviewer')) {
          return JSON.stringify({ approved: true, issues: [] });
        }
        if (prompt.includes(`Document URL: ${docUrl}`)) {
          return JSON.stringify({
            results: [
              {
                modelId: 'cohere-transcribe-2.0',
                inputPer1M: null,
                cachedInputPer1M: null,
                outputPer1M: null,
                nativePricingUnit: 'per_audio_minute',
                nativePricingRateUsd: 0.005,
                nativePricingTierQualifier: 'Standard STT per minute',
                contextWindow: null,
                maxOutputTokens: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: quote,
              },
            ],
          });
        }
        return JSON.stringify({ results: [] });
      },
    });

    const { report, models: outModels } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      models: [audioModel],
      plans: [clone(plans).find((p: Plan) => p.id === 'chatgpt-free')!],
      briefings: clone(briefings),
      geminiClient: mockGemini,
      now: new Date(targetIso),
    });

    const outAudio = outModels.find((m) => m.id === 'cohere-transcribe-2.0')!;
    assert.equal(outAudio.lastVerifiedAt, targetIso);
    assert.equal(outAudio.pricingProvenance.verifiedAt, targetIso);
    assert.equal(outAudio.pricingProvenance.tier, 'first-party-doc');
    assert.equal(outAudio.pricingProvenance.pricingSourceUrl, docUrl);
    assert.ok(!report.updatedModelIds.includes('cohere-transcribe-2.0'));
  });
});

describe('non-numeric evidence verification and review visibility in sync', () => {
  const emptyCatalogResponse = (url: string): Response | null => {
    if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
    if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
    if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
    if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
    if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
    return null;
  };

  it('blocks unverified isDeprecatedOrRetired, nativePricingTierQualifier, overagePolicy, and quotaSummary mutations on benign pages', async () => {
    const activeTextModel = clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!;
    const audioModel = clone(models).find((m: Model) => m.id === 'cohere-transcribe-2.0')!;
    const origQualifier = audioModel.officialPricing.nativePricing?.tierQualifier ?? null;
    const targetPlan = clone(plans).find((p: Plan) => p.id === 'grok-plus')!;
    const origOveragePolicy = targetPlan.overagePolicy;
    const origQuotaSummary = targetPlan.quotaSummary;

    const benignPage =
      'Official pricing page overview for standard plans. Standard rate is $0.006 per unit.';

    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (prompt.includes(`Document URL: ${activeTextModel.sourceUrls[0]}`)) {
          return JSON.stringify({
            results: [
              {
                modelId: activeTextModel.id,
                inputPer1M: null,
                cachedInputPer1M: null,
                outputPer1M: null,
                contextWindow: null,
                maxOutputTokens: null,
                isDeprecatedOrRetired: true,
                evidenceQuote: 'Official pricing page overview for standard plans.',
              },
            ],
          });
        }
        if (prompt.includes(`Document URL: ${audioModel.sourceUrls[0]}`)) {
          return JSON.stringify({
            results: [
              {
                modelId: audioModel.id,
                inputPer1M: null,
                cachedInputPer1M: null,
                outputPer1M: null,
                nativePricingUnit: 'per_audio_minute',
                nativePricingRateUsd: 0.006,
                nativePricingTierQualifier: 'UNVERIFIED_QUALIFIER_MARKER',
                contextWindow: null,
                maxOutputTokens: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: 'Standard rate is $0.006 per unit.',
              },
            ],
          });
        }
        if (prompt.includes('per-plan subscription pricing facts')) {
          return JSON.stringify({
            results: [
              {
                url: targetPlan.sourceUrls[0],
                planId: targetPlan.id,
                monthlyPriceUsd: null,
                annualMonthlyPriceUsd: null,
                quotaSummary: 'UNVERIFIED_QUOTA_MARKER',
                overagePolicy: 'hard-cap',
                monthlyCreditAllowanceUsd: null,
                overageCreditMultiplier: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: 'Official pricing page overview for standard plans.',
              },
            ],
          });
        }
        if (prompt.includes('final QA reviewer')) {
          return JSON.stringify({ approved: true, issues: [] });
        }
        return JSON.stringify({ results: [] });
      },
    });

    const mockFetch: FetchFn = async (url) => {
      const catalogRes = emptyCatalogResponse(url);
      if (catalogRes) return catalogRes;
      return new Response(`<html><body>${benignPage}</body></html>`, { status: 200 });
    };

    const { models: outModels, plans: outPlans } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: [clone(targetPlan)],
      models: [clone(activeTextModel), clone(audioModel)],
      briefings: clone(briefings),
      geminiClient: mockGemini,
      now: new Date('2026-12-22T00:00:00Z'),
    });

    const outText = outModels.find((m) => m.id === activeTextModel.id)!;
    const outAudio = outModels.find((m) => m.id === audioModel.id)!;
    const outPlan = outPlans.find((p) => p.id === targetPlan.id)!;

    assert.notEqual(outText.status, 'retired');
    assert.notEqual(outAudio.officialPricing.nativePricing?.tierQualifier, 'UNVERIFIED_QUALIFIER_MARKER');
    assert.equal(outAudio.officialPricing.nativePricing?.tierQualifier ?? null, origQualifier);
    assert.equal(outPlan.overagePolicy, origOveragePolicy);
    assert.equal(outPlan.quotaSummary, origQuotaSummary);
  });

  it('accepts grounded non-numeric mutations and exposes nativePricing.tierQualifier and overagePolicy to review gate and final QA', async () => {
    const activeTextModel = clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!;
    const audioModel = clone(models).find((m: Model) => m.id === 'cohere-transcribe-2.0')!;
    audioModel.officialPricing.nativePricing = {
      unit: 'per_audio_minute',
      rateUsd: 0.006,
      tierQualifier: 'Legacy STT',
      sourceUrl: audioModel.sourceUrls[0],
    };
    const targetPlan = clone(plans).find((p: Plan) => p.id === 'grok-plus')!;
    targetPlan.overagePolicy = 'unknown';

    const textPage = 'Gemini 3.5 Flash Lite has been deprecated and retired from the API.';
    const audioPage = 'Cohere Transcribe 2.0 Standard Audio Tier costs $0.006 per audio minute.';
    const planPage =
      'Grok Plus costs $8 per month with pay-as-you-go API rates for extra usage beyond included tier.';

    let finalQaPrompt = '';
    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (prompt.includes(`Document URL: ${activeTextModel.sourceUrls[0]}`)) {
          return JSON.stringify({
            results: [
              {
                modelId: activeTextModel.id,
                inputPer1M: null,
                cachedInputPer1M: null,
                outputPer1M: null,
                contextWindow: null,
                maxOutputTokens: null,
                isDeprecatedOrRetired: true,
                evidenceQuote: textPage,
              },
            ],
          });
        }
        if (prompt.includes(`Document URL: ${audioModel.sourceUrls[0]}`)) {
          return JSON.stringify({
            results: [
              {
                modelId: audioModel.id,
                inputPer1M: null,
                cachedInputPer1M: null,
                outputPer1M: null,
                nativePricingUnit: 'per_audio_minute',
                nativePricingRateUsd: 0.006,
                nativePricingTierQualifier: 'Standard Audio Tier',
                contextWindow: null,
                maxOutputTokens: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: audioPage,
              },
            ],
          });
        }
        if (prompt.includes('per-plan subscription pricing facts')) {
          return JSON.stringify({
            results: [
              {
                url: targetPlan.sourceUrls[0],
                planId: targetPlan.id,
                monthlyPriceUsd: 8,
                annualMonthlyPriceUsd: null,
                quotaSummary: 'Pay-as-you-go API rates for extra usage beyond included tier',
                overagePolicy: 'payg-api',
                monthlyCreditAllowanceUsd: null,
                overageCreditMultiplier: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: planPage,
              },
            ],
          });
        }
        if (prompt.includes('final QA reviewer')) {
          finalQaPrompt = prompt;
          return JSON.stringify({ approved: true, issues: [] });
        }
        return JSON.stringify({ results: [] });
      },
    });

    const mockFetch: FetchFn = async (url) => {
      const catalogRes = emptyCatalogResponse(url);
      if (catalogRes) return catalogRes;
      if (url === activeTextModel.sourceUrls[0]) {
        return new Response(`<html><body>${textPage}</body></html>`, { status: 200 });
      }
      if (url === audioModel.sourceUrls[0]) {
        return new Response(`<html><body>${audioPage}</body></html>`, { status: 200 });
      }
      if (url === targetPlan.sourceUrls[0]) {
        return new Response(`<html><body>${planPage}</body></html>`, { status: 200 });
      }
      return new Response('<html><body>empty</body></html>', { status: 200 });
    };

    const { report, models: outModels, plans: outPlans } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: [clone(targetPlan)],
      models: [clone(activeTextModel), clone(audioModel)],
      briefings: clone(briefings),
      geminiClient: mockGemini,
      now: new Date('2026-12-22T00:00:00Z'),
    });

    const outText = outModels.find((m) => m.id === activeTextModel.id)!;
    const outAudio = outModels.find((m) => m.id === audioModel.id)!;
    const outPlan = outPlans.find((p) => p.id === targetPlan.id)!;

    assert.equal(outText.status, 'retired');
    assert.equal(outAudio.officialPricing.nativePricing?.tierQualifier, 'Standard Audio Tier');
    assert.equal(outPlan.overagePolicy, 'payg-api');
    assert.equal(outPlan.quotaSummary, 'Pay-as-you-go API rates for extra usage beyond included tier');

    assert.equal(report.requiresReview, true);
    assert.ok(
      report.reviewReasons.some((r) => r.includes('네이티브 가격 티어 한정어 변경 감지')),
      `Expected tierQualifier review reason, got: ${report.reviewReasons.join(' | ')}`
    );
    assert.ok(
      report.reviewReasons.some((r) => r.includes('초과 과금 정책 변경 감지')),
      `Expected overagePolicy review reason, got: ${report.reviewReasons.join(' | ')}`
    );
    assert.ok(finalQaPrompt.includes('"overagePolicy":"unknown"'));
    assert.ok(finalQaPrompt.includes('"overagePolicy":"payg-api"'));
    assert.ok(finalQaPrompt.includes('"tierQualifier":"Standard Audio Tier"'));
  });

  it('detectTierQualifierChanges and detectOveragePolicyChanges trigger evaluateReviewGate', () => {
    const beforeModels = clone([models.find((m: Model) => m.id === 'cohere-transcribe-2.0')!]) as Model[];
    beforeModels[0].officialPricing.nativePricing = {
      unit: 'per_audio_minute',
      rateUsd: 0.006,
      tierQualifier: 'Standard',
      sourceUrl: 'https://cohere.com/pricing',
    };
    const afterModels = clone(beforeModels) as Model[];
    afterModels[0].officialPricing.nativePricing!.tierQualifier = 'HD Batch';

    const tierChanges = detectTierQualifierChanges(beforeModels, afterModels);
    assert.equal(tierChanges.length, 1);
    assert.ok(tierChanges[0].includes('cohere-transcribe-2.0'));

    const beforePlans = clone([plans.find((p: Plan) => p.id === 'grok-plus')!]) as Plan[];
    const afterPlans = clone(beforePlans) as Plan[];
    afterPlans[0].overagePolicy = 'hard-cap';

    const overageChanges = detectOveragePolicyChanges(beforePlans, afterPlans);
    assert.equal(overageChanges.length, 1);
    assert.ok(overageChanges[0].includes('grok-plus'));

    const gate = evaluateReviewGate({
      priceJumps: [],
      planPriceJumps: [],
      quotaChanges: [],
      retiredTransitions: [],
      tierQualifierChanges: tierChanges,
      overagePolicyChanges: overageChanges,
      changedCount: 1,
      totalCount: 100,
    });
    assert.equal(gate.requiresReview, true);
    assert.ok(gate.reasons.some((r) => r.includes('네이티브 가격 티어 한정어 변경 감지')));
    assert.ok(gate.reasons.some((r) => r.includes('초과 과금 정책 변경 감지')));
  });
});

describe('entity-scoped anomaly quarantine and additive cache discount exemption', () => {
  it('exempts valid additive cachedInputPer1M discounts below inputPer1M while still flagging invalid cache prices', () => {
    const base = clone(models).slice(0, 4) as Model[];
    const next = clone(base) as Model[];

    // 1. Valid null -> 0.003 with inputPer1M: 0.3 => 0 jumps
    base[0].officialPricing.inputPer1M = 0.3;
    base[0].officialPricing.cachedInputPer1M = null;
    next[0].officialPricing.inputPer1M = 0.3;
    next[0].officialPricing.cachedInputPer1M = 0.003;

    // 2. Valid 0 -> 0.05 with inputPer1M: 0.3 => 0 jumps
    base[1].officialPricing.inputPer1M = 0.3;
    base[1].officialPricing.cachedInputPer1M = 0;
    next[1].officialPricing.inputPer1M = 0.3;
    next[1].officialPricing.cachedInputPer1M = 0.05;

    // 3. Invalid null -> 999 (cachedInputPer1M >= inputPer1M) => flagged
    base[2].officialPricing.inputPer1M = 0.3;
    base[2].officialPricing.cachedInputPer1M = null;
    next[2].officialPricing.inputPer1M = 0.3;
    next[2].officialPricing.cachedInputPer1M = 999;

    // 4. Invalid null -> 0.003 when inputPer1M is null => flagged
    base[3].officialPricing.inputPer1M = null;
    base[3].officialPricing.cachedInputPer1M = null;
    next[3].officialPricing.inputPer1M = null;
    next[3].officialPricing.cachedInputPer1M = 0.003;

    const jumps = detectPriceJumps(base, next);
    assert.equal(
      jumps.some((j) => j.modelId === base[0].id && j.field === 'cachedInputPer1M'),
      false,
      'null -> 0.003 below inputPer1M 0.3 must be exempt'
    );
    assert.equal(
      jumps.some((j) => j.modelId === base[1].id && j.field === 'cachedInputPer1M'),
      false,
      '0 -> 0.05 below inputPer1M 0.3 must be exempt'
    );
    assert.equal(
      jumps.some((j) => j.modelId === base[2].id && j.field === 'cachedInputPer1M' && j.after === 999),
      true,
      'null -> 999 must still trigger detectPriceJumps'
    );
    assert.equal(
      jumps.some((j) => j.modelId === base[3].id && j.field === 'cachedInputPer1M' && j.after === 0.003),
      true,
      'null -> positive cachedInputPer1M with missing inputPer1M must still trigger'
    );

    // 5. cachedInputPer1M == inputPer1M (not strictly below) and positive -> null must still flag
    const eqBefore = clone([base[0]]);
    const eqAfter = clone([base[0]]);
    eqBefore[0].officialPricing.inputPer1M = 0.3;
    eqBefore[0].officialPricing.cachedInputPer1M = null;
    eqAfter[0].officialPricing.inputPer1M = 0.3;
    eqAfter[0].officialPricing.cachedInputPer1M = 0.3;
    assert.equal(detectPriceJumps(eqBefore, eqAfter).length, 1);

    const dropBefore = clone([base[0]]);
    const dropAfter = clone([base[0]]);
    dropBefore[0].officialPricing.cachedInputPer1M = 0.05;
    dropAfter[0].officialPricing.cachedInputPer1M = null;
    assert.equal(detectPriceJumps(dropBefore, dropAfter).length, 1);
  });

  it('partitions evaluateReviewGate into global gates and entity-scoped gates with quarantined IDs', () => {
    const entityOnly = evaluateReviewGate({
      priceJumps: [
        { modelId: 'deepseek-deepseek-v4-flash', field: 'inputPer1M', before: 0.1, after: 10, changePercent: 9900 },
      ],
      planPriceJumps: [
        { planId: 'claude-pro', field: 'monthlyPriceUsd', before: 20, after: 60, changePercent: 200 },
      ],
      quotaChanges: ['chatgpt-plus'],
      retiredTransitions: ['model-old', 'plan:gemini-pro'],
      priceConflicts: [
        {
          modelId: 'conflict-model',
          name: 'Conflict Model',
          modelsDevPrice: { inputPer1M: 1, outputPer1M: 2 },
          altSource: 'openrouter',
          altPrice: { inputPer1M: 2, outputPer1M: 4 },
          blocking: true,
        },
      ],
      changedCount: 5,
      totalCount: 100,
    });
    assert.equal(entityOnly.requiresReview, true);
    assert.equal(entityOnly.globalBlocked, false);
    assert.equal(entityOnly.globalReasons.length, 0);
    assert.ok(entityOnly.entityReasons.length >= 5);
    assert.deepEqual(
      entityOnly.quarantinedModelIds.sort(),
      ['conflict-model', 'deepseek-deepseek-v4-flash', 'model-old'].sort()
    );
    assert.deepEqual(
      entityOnly.quarantinedPlanIds.sort(),
      ['chatgpt-plus', 'claude-pro', 'gemini-pro'].sort()
    );

    const globalMassChange = evaluateReviewGate({
      priceJumps: [],
      planPriceJumps: [],
      quotaChanges: [],
      retiredTransitions: [],
      changedCount: 31,
      totalCount: 100,
    });
    assert.equal(globalMassChange.requiresReview, true);
    assert.equal(globalMassChange.globalBlocked, true);
    assert.equal(globalMassChange.globalReasons.length, 1);
    assert.equal(globalMassChange.quarantinedModelIds.length, 0);
  });

  it('splits clean vs quarantined datasets, filters briefings, holds back quarantined-only URL fingerprints, and applies overlay cleanly', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-quarantine-split-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const cleanSeed = clone(models).find((m: Model) => m.id === 'qwen3.8-flash')!;
      const quarantinedSeed = clone(models).find((m: Model) => m.id === 'glm-5.3-flash')!;
      const others = (clone(models) as Model[])
        .filter((m) => m.id !== cleanSeed.id && m.id !== quarantinedSeed.id)
        .slice(0, 3);
      const beforeModels = [cleanSeed, quarantinedSeed, ...others];
      const beforePlans = clone(plans).slice(0, 3) as Plan[];
      const beforeBriefings = clone(briefings).slice(0, 2);

      const cleanModelId = beforeModels[0].id;
      const quarantinedModelId = beforeModels[1].id;
      const cleanUrl = beforeModels[0].sourceUrls[0];
      const quarantinedUrl = beforeModels[1].sourceUrls[0];

      const afterModels = clone(beforeModels) as Model[];
      afterModels[0].officialPricing.inputPer1M = (afterModels[0].officialPricing.inputPer1M ?? 1) * 1.1;
      afterModels[1].officialPricing.inputPer1M = 999; // anomaly jump

      const cleanBriefing = {
        ...clone(beforeBriefings[0]),
        id: 'brief-2026-12-24-clean',
        relatedModelIds: [cleanModelId],
        relatedPlanIds: [],
      };
      const quarantinedBriefing = {
        ...clone(beforeBriefings[0]),
        id: 'brief-2026-12-24-quarantined',
        relatedModelIds: [quarantinedModelId],
        relatedPlanIds: [],
      };

      const initialFingerprints: SourceFingerprintMap = {
        [cleanUrl]: { contentHash: 'old-clean', lastCheckedAt: '2026-12-23T00:00:00Z' },
        [quarantinedUrl]: { contentHash: 'old-q', lastCheckedAt: '2026-12-23T00:00:00Z' },
      };
      const afterFingerprints: SourceFingerprintMap = {
        [cleanUrl]: { contentHash: 'new-clean', lastCheckedAt: '2026-12-24T00:00:00Z' },
        [quarantinedUrl]: { contentHash: 'new-q', lastCheckedAt: '2026-12-24T00:00:00Z' },
      };

      const split = partitionSyncDatasets({
        beforeModels,
        afterModels,
        beforePlans,
        afterPlans: clone(beforePlans),
        beforeBriefings,
        newBriefings: [cleanBriefing, quarantinedBriefing],
        addedModelIds: [],
        updatedModelIds: [cleanModelId, quarantinedModelId],
        enrichedSummaryModelIds: [],
        verifiedModelIds: [cleanModelId, quarantinedModelId],
        updatedPlanIds: [],
        verifiedPlanIds: [],
        priceConflicts: [],
        initialFingerprints,
        afterFingerprints,
        quarantinedModelIds: [quarantinedModelId],
        quarantinedPlanIds: [],
      });

      // Clean dataset keeps clean model update and reverts quarantined model to baseline
      assert.equal(
        split.cleanModels.find((m) => m.id === cleanModelId)?.officialPricing.inputPer1M,
        afterModels[0].officialPricing.inputPer1M
      );
      assert.equal(
        split.cleanModels.find((m) => m.id === quarantinedModelId)?.officialPricing.inputPer1M,
        beforeModels[1].officialPricing.inputPer1M
      );

      // Briefings are mutually consistent with clean vs quarantine
      assert.deepEqual(split.cleanNewBriefings.map((b) => b.id), ['brief-2026-12-24-clean']);
      assert.deepEqual(split.quarantinedNewBriefings.map((b) => b.id), ['brief-2026-12-24-quarantined']);

      // Fingerprints: clean URL advances, quarantined-only URL is held back
      assert.equal(split.cleanFingerprints[cleanUrl].contentHash, 'new-clean');
      assert.equal(split.cleanFingerprints[quarantinedUrl].contentHash, 'old-q');
      assert.equal(split.quarantinedFingerprints[quarantinedUrl].contentHash, 'new-q');
      assert.equal(split.quarantinedFingerprints[cleanUrl], undefined);

      // Write clean state + overlay and verify applyQuarantineOverlay
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(split.cleanModels, null, 2));
      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify(split.cleanPlans, null, 2));
      writeFileSync(join(tempDir, 'data/briefings.json'), JSON.stringify(split.cleanBriefings, null, 2));
      writeFileSync(
        join(tempDir, 'data/source-fingerprints.json'),
        JSON.stringify(split.cleanFingerprints, null, 2)
      );
      mkdirSync(join(tempDir, '.sync-state'), { recursive: true });
      writeFileSync(
        join(tempDir, QUARANTINE_OVERLAY_REL_PATH),
        JSON.stringify(
          {
            generatedAt: '2026-12-24T00:00:00Z',
            globalBlocked: false,
            reviewReasons: ['test jump'],
            quarantinedModelIds: [quarantinedModelId],
            quarantinedPlanIds: [],
            models: split.quarantinedModels,
            plans: split.quarantinedPlans,
            briefings: split.quarantinedNewBriefings,
            fingerprints: split.quarantinedFingerprints,
          },
          null,
          2
        )
      );

      applyQuarantineOverlay(tempDir);

      const overlaidModels = ModelsDatasetSchema.parse(
        JSON.parse(readFileSync(join(tempDir, 'data/models.json'), 'utf-8'))
      );
      const overlaidBriefings = BriefingsDatasetSchema.parse(
        JSON.parse(readFileSync(join(tempDir, 'data/briefings.json'), 'utf-8'))
      );
      const overlaidFp = JSON.parse(
        readFileSync(join(tempDir, 'data/source-fingerprints.json'), 'utf-8')
      ) as SourceFingerprintMap;

      assert.equal(
        overlaidModels.find((m) => m.id === cleanModelId)?.officialPricing.inputPer1M,
        afterModels[0].officialPricing.inputPer1M
      );
      assert.equal(
        overlaidModels.find((m) => m.id === quarantinedModelId)?.officialPricing.inputPer1M,
        999
      );
      assert.ok(overlaidBriefings.some((b) => b.id === 'brief-2026-12-24-clean'));
      assert.ok(overlaidBriefings.some((b) => b.id === 'brief-2026-12-24-quarantined'));
      assert.equal(overlaidFp[quarantinedUrl].contentHash, 'new-q');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('runSync isolates single-model price jump into quarantine overlay while persisting clean model update to data/', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-runsync-quarantine-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const seedModels = clone(models).slice(0, 12) as Model[];
      const qwen = clone(models).find((m: Model) => m.id === 'qwen3.8-flash')!;
      const glm = clone(models).find((m: Model) => m.id === 'glm-5.3-flash')!;
      const filteredSeed = seedModels.filter((m) => m.id !== qwen.id && m.id !== glm.id);
      const cleanModel = qwen;
      const anomalyModel = glm;

      // Make both eligible for structured catalog updates
      cleanModel.officialPricing.inputPer1M = 0.2;
      cleanModel.officialPricing.outputPer1M = 0.6;
      cleanModel.officialPricing.cachedInputPer1M = null;
      cleanModel.pricingProvenance = {
        tier: 'single-catalog',
        sources: ['models.dev'],
        pricingSourceUrl: 'https://models.dev/api.json',
        verifiedAt: '2026-12-10T00:00:00Z',
      };
      anomalyModel.officialPricing.inputPer1M = 0.2;
      anomalyModel.officialPricing.outputPer1M = 0.6;
      anomalyModel.officialPricing.cachedInputPer1M = null;
      anomalyModel.pricingProvenance = {
        tier: 'single-catalog',
        sources: ['models.dev'],
        pricingSourceUrl: 'https://models.dev/api.json',
        verifiedAt: '2026-12-10T00:00:00Z',
      };

      const finalSeedModels = [cleanModel, anomalyModel, ...filteredSeed];
      const seedPlans = clone(plans).slice(0, 2);
      const seedBriefings = clone(briefings).slice(0, 2);
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(finalSeedModels, null, 2));
      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify(seedPlans, null, 2));
      writeFileSync(join(tempDir, 'data/briefings.json'), JSON.stringify(seedBriefings, null, 2));

      const modelsDevPayload = {
        alibaba: {
          models: {
            'qwen3.8-flash': {
              name: cleanModel.name,
              cost: { input: 0.18, output: 0.55 }, // clean -10% update
            },
          },
        },
        zai: {
          models: {
            'glm-5.3-flash': {
              name: anomalyModel.name,
              cost: { input: 0.5, output: 1.5 }, // +150% price jump (>= 50%)
            },
          },
        },
      };

      const mockFetch: FetchFn = async (url) => {
        if (url === 'https://models.dev/api.json') {
          return new Response(JSON.stringify(modelsDevPayload), { status: 200 });
        }
        if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        return new Response('<html><body>ok</body></html>', { status: 200 });
      };

      let qaPromptSeen = '';
      const approvingGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('final QA reviewer')) {
            qaPromptSeen = prompt;
            return JSON.stringify({ approved: true, issues: [] });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { report, models: cleanOutModels, quarantine } = await runSync({
        dryRun: false,
        rootDir: tempDir,
        fetchFn: mockFetch,
        geminiClient: approvingGemini,
        now: new Date('2026-12-24T10:00:00Z'),
      });

      assert.equal(report.requiresReview, true);
      assert.equal(report.globalBlocked, false);
      assert.deepEqual(report.quarantinedModelIds, [anomalyModel.id]);
      assert.ok(quarantine !== null);
      assert.deepEqual(quarantine.quarantinedModelIds, [anomalyModel.id]);
      assert.equal(quarantine.models.length, 1);
      assert.equal(quarantine.models[0].id, anomalyModel.id);
      assert.equal(quarantine.models[0].officialPricing.inputPer1M, 0.5);

      // Final QA reviewed only the clean diff (not the quarantined anomaly)
      assert.ok(qaPromptSeen.includes(cleanModel.id));
      assert.equal(qaPromptSeen.includes(anomalyModel.id), false);

      // Persisted clean data/models.json has clean update and baseline for anomaly model
      const savedCleanModels = ModelsDatasetSchema.parse(
        JSON.parse(readFileSync(join(tempDir, 'data/models.json'), 'utf-8'))
      );
      assert.equal(savedCleanModels.find((m) => m.id === cleanModel.id)?.officialPricing.inputPer1M, 0.18);
      assert.equal(savedCleanModels.find((m) => m.id === anomalyModel.id)?.officialPricing.inputPer1M, 0.2);
      assert.equal(cleanOutModels.find((m) => m.id === anomalyModel.id)?.officialPricing.inputPer1M, 0.2);

      // Quarantine overlay file was written
      assert.equal(existsSync(join(tempDir, QUARANTINE_OVERLAY_REL_PATH)), true);

      // Case 2: Global-gate fallback when mid-tier QA rejects clean diff
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(finalSeedModels, null, 2));
      const rejectingGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('final QA reviewer')) {
            return JSON.stringify({ approved: false, issues: ['suspicious clean diff'] });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const rejectedRes = await runSync({
        dryRun: false,
        rootDir: tempDir,
        fetchFn: mockFetch,
        geminiClient: rejectingGemini,
        now: new Date('2026-12-24T11:00:00Z'),
      });
      assert.equal(rejectedRes.report.requiresReview, true);
      assert.equal(rejectedRes.report.globalBlocked, true);
      assert.equal(rejectedRes.quarantine, null);
      assert.equal(existsSync(join(tempDir, QUARANTINE_OVERLAY_REL_PATH)), false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('Tier 2 plan sync guards, multi-URL conflicts, atomic page commit, and unchanged fingerprint persistence', () => {
  it('ignores non-zero annualMonthlyPriceUsd on free plans and records a warning in tier2Notes', async () => {
    const prevAaKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    delete process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    try {
      const chatgptFree = clone(plans).find((p: Plan) => p.id === 'chatgpt-free')!;
      chatgptFree.monthlyPriceUsd = 0;
      chatgptFree.annualMonthlyPriceUsd = null;
      const seedModels = [clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!];
      const pageUrl = chatgptFree.sourceUrls[0];

      const mockFetch: FetchFn = async (url) => {
        if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        return new Response(
          '<html><body>ChatGPT Free $0/mo; Plus $20/mo or $17/mo billed annually</body></html>',
          { status: 200 }
        );
      };

      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('per-plan subscription pricing facts')) {
            return JSON.stringify({
              results: [
                {
                  url: pageUrl,
                  planId: 'chatgpt-free',
                  monthlyPriceUsd: 0,
                  annualMonthlyPriceUsd: 17,
                  quotaSummary: null,
                  overagePolicy: null,
                  monthlyCreditAllowanceUsd: null,
                  overageCreditMultiplier: null,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: 'ChatGPT Free $0/mo; Plus $20/mo or $17/mo billed annually',
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { report, plans: outPlans } = await runSync({
        dryRun: true,
        fetchFn: mockFetch,
        plans: [chatgptFree],
        models: seedModels,
        briefings: clone(briefings),
        geminiClient: mockGemini,
        now: new Date('2026-12-23T05:00:00Z'),
      });

      const outFree = outPlans.find((p) => p.id === 'chatgpt-free')!;
      assert.equal(outFree.monthlyPriceUsd, 0);
      assert.equal(outFree.annualMonthlyPriceUsd, null);
      assert.equal(report.updatedPlanIds.includes('chatgpt-free'), false);
      assert.ok(
        report.tier2Notes.some(
          (n) => n.includes('무료 플랜 유료 연간 가격 무시') && n.includes('chatgpt-free')
        ),
        `Expected free-plan annual price guard note, got: ${JSON.stringify(report.tier2Notes)}`
      );
    } finally {
      if (prevAaKey !== undefined) process.env.ARTIFICIAL_ANALYSIS_API_KEY = prevAaKey;
    }
  });

  it('preserves conflicting monthlyPriceUsd and annualMonthlyPriceUsd across multi-URL extractions while applying non-conflicting fields', async () => {
    const prevAaKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    delete process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    try {
      const chatgptPlus = clone(plans).find((p: Plan) => p.id === 'chatgpt-plus')!;
      assert.ok(chatgptPlus.sourceUrls.length >= 2, 'Expected chatgpt-plus to track 2+ first-party URLs');
      const [urlA, urlB] = chatgptPlus.sourceUrls;
      chatgptPlus.monthlyPriceUsd = 20;
      chatgptPlus.annualMonthlyPriceUsd = null;
      chatgptPlus.overagePolicy = 'hard-cap';
      const seedModels = [clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!];

      const mockFetch: FetchFn = async (url) => {
        if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        if (url === urlA) {
          return new Response(
            '<html><body>ChatGPT Plus $20/mo or $16/mo annual with slow queue fallback</body></html>',
            { status: 200 }
          );
        }
        if (url === urlB) {
          return new Response(
            '<html><body>ChatGPT Plus $25/mo or $18/mo annual with slow queue fallback</body></html>',
            { status: 200 }
          );
        }
        return new Response('<html><body>default</body></html>', { status: 200 });
      };

      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes(`--- URL: ${urlA} ---`)) {
            return JSON.stringify({
              results: [
                {
                  url: urlA,
                  planId: 'chatgpt-plus',
                  monthlyPriceUsd: 20,
                  annualMonthlyPriceUsd: 16,
                  quotaSummary: null,
                  overagePolicy: 'slow-queue',
                  monthlyCreditAllowanceUsd: null,
                  overageCreditMultiplier: null,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: 'ChatGPT Plus $20/mo or $16/mo annual with slow queue fallback',
                },
              ],
            });
          }
          if (prompt.includes(`--- URL: ${urlB} ---`)) {
            return JSON.stringify({
              results: [
                {
                  url: urlB,
                  planId: 'chatgpt-plus',
                  monthlyPriceUsd: 25,
                  annualMonthlyPriceUsd: 18,
                  quotaSummary: null,
                  overagePolicy: 'slow-queue',
                  monthlyCreditAllowanceUsd: null,
                  overageCreditMultiplier: null,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: 'ChatGPT Plus $25/mo or $18/mo annual with slow queue fallback',
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { report, plans: outPlans } = await runSync({
        dryRun: true,
        fetchFn: mockFetch,
        plans: [chatgptPlus],
        models: seedModels,
        briefings: clone(briefings),
        geminiClient: mockGemini,
        now: new Date('2026-12-23T05:00:00Z'),
      });

      const outPlus = outPlans.find((p) => p.id === 'chatgpt-plus')!;
      assert.equal(outPlus.monthlyPriceUsd, 20, 'Conflicting monthlyPriceUsd must remain unchanged');
      assert.equal(outPlus.annualMonthlyPriceUsd, null, 'Conflicting annualMonthlyPriceUsd must remain unchanged');
      assert.equal(outPlus.overagePolicy, 'slow-queue', 'Non-conflicting agreed field should still apply');
      assert.ok(
        report.tier2Notes.some(
          (n) => n.includes('다중 URL 충돌') && n.includes('chatgpt-plus.monthlyPriceUsd')
        ),
        `Expected monthlyPriceUsd conflict note, got: ${JSON.stringify(report.tier2Notes)}`
      );
      assert.ok(
        report.tier2Notes.some(
          (n) => n.includes('다중 URL 충돌') && n.includes('chatgpt-plus.annualMonthlyPriceUsd')
        ),
        `Expected annualMonthlyPriceUsd conflict note, got: ${JSON.stringify(report.tier2Notes)}`
      );
    } finally {
      if (prevAaKey !== undefined) process.env.ARTIFICIAL_ANALYSIS_API_KEY = prevAaKey;
    }
  });

  it('discards partial Flash-Lite entries and skips fingerprint when FL fails quote verification and mid retry throws', async () => {
    const prevAaKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    delete process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-atomic-t2-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const chatgptFree = clone(plans).find((p: Plan) => p.id === 'chatgpt-free')!;
      const chatgptPlus = clone(plans).find((p: Plan) => p.id === 'chatgpt-plus')!;
      const sharedUrl = chatgptFree.sourceUrls[0];
      chatgptPlus.sourceUrls = [sharedUrl];
      chatgptPlus.monthlyPriceUsd = 20;
      const beforeFreeQuota = chatgptFree.quotaSummary;
      const seedModels = [clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!];

      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify([chatgptFree, chatgptPlus], null, 2));
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(seedModels, null, 2));
      writeFileSync(join(tempDir, 'data/briefings.json'), JSON.stringify(clone(briefings), null, 2));

      const mockFetch: FetchFn = async (url) => {
        if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        if (url === sharedUrl) {
          return new Response(
            '<html><body>ChatGPT Free $0/mo; ChatGPT Plus $25/mo</body></html>',
            { status: 200 }
          );
        }
        return new Response('<html><body>default</body></html>', { status: 200 });
      };

      const partialFlFailingMidGemini = new GeminiClient({
        apiKey: 'test',
        flModels: [{ id: 'gemini-3.5-flash-lite', rpm: 10, rpd: 500, tpm: 250_000 }],
        midModels: [{ id: 'gemini-4-hydrogen', rpm: 5, rpd: 20, tpm: 250_000 }],
        sleepFn: async () => {},
        invokeFn: async (model, prompt) => {
          if (prompt.includes(`--- URL: ${sharedUrl} ---`)) {
            if (model === 'gemini-3.5-flash-lite') {
              // chatgpt-plus has a valid quote, but chatgpt-free has an unverified quote -> flEval.valid=false
              return JSON.stringify({
                results: [
                  {
                    url: sharedUrl,
                    planId: 'chatgpt-plus',
                    monthlyPriceUsd: 25,
                    annualMonthlyPriceUsd: null,
                    quotaSummary: null,
                    overagePolicy: null,
                    monthlyCreditAllowanceUsd: null,
                    overageCreditMultiplier: null,
                    isDeprecatedOrRetired: false,
                    evidenceQuote: 'ChatGPT Plus $25/mo',
                  },
                  {
                    url: sharedUrl,
                    planId: 'chatgpt-free',
                    monthlyPriceUsd: null,
                    annualMonthlyPriceUsd: null,
                    quotaSummary: '999 fabricated messages per day',
                    overagePolicy: null,
                    monthlyCreditAllowanceUsd: null,
                    overageCreditMultiplier: null,
                    isDeprecatedOrRetired: false,
                    evidenceQuote: 'quote that does not exist on the page',
                  },
                ],
              });
            }
            throw new Error('mid fallback unavailable');
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { report, plans: outPlans } = await runSync({
        dryRun: false,
        rootDir: tempDir,
        fetchFn: mockFetch,
        geminiClient: partialFlFailingMidGemini,
        now: new Date('2026-12-23T05:00:00Z'),
      });

      const outPlus = outPlans.find((p) => p.id === 'chatgpt-plus')!;
      const outFree = outPlans.find((p) => p.id === 'chatgpt-free')!;
      assert.equal(outPlus.monthlyPriceUsd, 20, 'Partial FL entry must not leak onto chatgpt-plus');
      assert.equal(outFree.quotaSummary, beforeFreeQuota, 'Unverified FL entry must not mutate chatgpt-free');
      assert.deepEqual(report.updatedPlanIds, []);
      assert.ok(
        report.failures.some((f) => f.source === 'tier2-llm' && f.url === sharedUrl),
        'Expected tier2-llm failure for mid retry error'
      );

      let savedFp: Record<string, unknown> = {};
      try {
        savedFp = JSON.parse(readFileSync(join(tempDir, 'data/source-fingerprints.json'), 'utf-8'));
      } catch {
        savedFp = {};
      }
      assert.equal(savedFp[sharedUrl], undefined, 'Failed page fingerprint must not be persisted');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
      if (prevAaKey !== undefined) process.env.ARTIFICIAL_ANALYSIS_API_KEY = prevAaKey;
    }
  });

  it('persists refreshed lastCheckedAt for unchanged Tier 2 URLs (both 304 and matching hash) into data/source-fingerprints.json', async () => {
    const prevAaKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    delete process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-t2-unchanged-fp-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const chatgptPlus = clone(plans).find((p: Plan) => p.id === 'chatgpt-plus')!;
      assert.ok(chatgptPlus.sourceUrls.length >= 2);
      const [url304, urlHash] = chatgptPlus.sourceUrls;
      const seedModels = [clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!];

      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify([chatgptPlus], null, 2));
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(seedModels, null, 2));
      writeFileSync(join(tempDir, 'data/briefings.json'), JSON.stringify(clone(briefings), null, 2));

      const unchangedBody = '<html><body>ChatGPT Plus $20/mo official pricing</body></html>';
      const firstRunFetch: FetchFn = async (url) => {
        if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        if (url === url304 || url === urlHash) {
          return new Response(unchangedBody, { status: 200, headers: { etag: `"etag-${url.length}"` } });
        }
        return new Response('<html><body>default</body></html>', { status: 200 });
      };

      const seedGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('per-plan subscription pricing facts')) {
            const urlMatch = prompt.match(/--- URL: (https?:\/\/[^\s]+) ---/);
            const pageUrl = urlMatch?.[1] ?? '';
            return JSON.stringify({
              results: [
                {
                  url: pageUrl,
                  planId: 'chatgpt-plus',
                  monthlyPriceUsd: 20,
                  annualMonthlyPriceUsd: null,
                  quotaSummary: null,
                  overagePolicy: null,
                  monthlyCreditAllowanceUsd: null,
                  overageCreditMultiplier: null,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: 'ChatGPT Plus $20/mo official pricing',
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      await runSync({
        dryRun: false,
        rootDir: tempDir,
        fetchFn: firstRunFetch,
        geminiClient: seedGemini,
        now: new Date('2026-12-20T00:00:00.000Z'),
      });

      const secondRunFetch: FetchFn = async (url) => {
        if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        if (url === url304) {
          return new Response(null, { status: 304 });
        }
        if (url === urlHash) {
          return new Response(unchangedBody, { status: 200 });
        }
        return new Response('<html><body>default</body></html>', { status: 200 });
      };

      const targetIso = '2026-12-23T05:07:05Z';
      await runSync({
        dryRun: false,
        rootDir: tempDir,
        fetchFn: secondRunFetch,
        now: new Date(targetIso),
      });

      const savedFp = JSON.parse(
        readFileSync(join(tempDir, 'data/source-fingerprints.json'), 'utf-8')
      ) as Record<string, { contentHash: string; lastCheckedAt: string }>;
      assert.ok(savedFp[url304], 'Expected unchanged 304 Tier 2 URL fingerprint to exist');
      assert.equal(savedFp[url304].lastCheckedAt, targetIso);
      assert.ok(savedFp[urlHash], 'Expected unchanged matching-hash Tier 2 URL fingerprint to exist');
      assert.equal(savedFp[urlHash].lastCheckedAt, targetIso);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
      if (prevAaKey !== undefined) process.env.ARTIFICIAL_ANALYSIS_API_KEY = prevAaKey;
    }
  });
});

describe('five-catalog cache-write pricing ingestion', () => {
  it('parses and persists cacheWriteInputPer1M and longContextCacheWriteInputPer1M from models.dev, OpenRouter, LiteLLM, Vercel AI Gateway, and pydantic/genai-prices', async () => {
    const template = clone(models).find((m: Model) => m.id === 'openai-gpt-5-6-sol')!;

    const makeSeed = (id: string, apiModelId: string, name: string, provider: Model['provider']): Model => ({
      ...clone(template),
      id,
      apiModelId,
      name,
      provider,
      officialPricing: {
        ...clone(template.officialPricing),
        inputPer1M: 2,
        outputPer1M: 10,
        cachedInputPer1M: 0.2,
        cacheWriteInputPer1M: null,
        longContextThreshold: 200_000,
        longContextInputPer1M: 4,
        longContextCachedInputPer1M: 0.4,
        longContextCacheWriteInputPer1M: null,
        longContextOutputPer1M: 15,
      },
      pricingProvenance: {
        tier: 'multi-catalog',
        sources: ['models.dev', 'openrouter'],
        pricingSourceUrl: 'https://models.dev/api.json',
        verifiedAt: '2026-12-19T00:00:00Z',
      },
    });

    const seedModels: Model[] = [
      makeSeed('seed-md-cw', 'anthropic/claude-seed-md', 'Claude Seed MD', 'Anthropic'),
      makeSeed('seed-or-cw', 'anthropic/claude-seed-or', 'Claude Seed OR', 'Anthropic'),
      makeSeed('seed-lm-cw', 'anthropic/claude-seed-lm', 'Claude Seed LM', 'Anthropic'),
      makeSeed('seed-vg-cw', 'anthropic/claude-seed-vg', 'Claude Seed VG', 'Anthropic'),
      makeSeed('seed-gp-cw', 'anthropic/claude-seed-gp', 'Claude Seed GP', 'Anthropic'),
    ];

    const modelsDevPayload = {
      anthropic: {
        models: {
          'claude-seed-md': {
            name: 'Claude Seed MD',
            cost: { input: 2, output: 10, cache_read: 0.2, cache_write: 2.5 },
            limit: { context: 1_000_000, output: 64_000 },
          },
        },
      },
    };

    const openRouterPayload = {
      data: [
        {
          id: 'anthropic/claude-seed-or',
          name: 'Claude Seed OR',
          context_length: 1_000_000,
          pricing: {
            prompt: '0.000002',
            completion: '0.00001',
            input_cache_read: '0.0000002',
            input_cache_write: '0.00000375',
          },
        },
      ],
    };

    const litellmPayload = {
      'anthropic/claude-seed-lm': {
        litellm_provider: 'anthropic',
        input_cost_per_token: 0.000002,
        output_cost_per_token: 0.00001,
        cache_read_input_token_cost: 0.0000002,
        cache_creation_input_token_cost: 0.0000025,
        input_cost_per_token_above_200k_tokens: 0.000004,
        output_cost_per_token_above_200k_tokens: 0.000015,
        cache_read_input_token_cost_above_200k_tokens: 0.0000004,
        cache_creation_input_token_cost_above_200k_tokens: 0.000005,
      },
    };

    const vercelPayload = {
      data: [
        {
          id: 'anthropic/claude-seed-vg',
          owned_by: 'anthropic',
          name: 'Claude Seed VG',
          context_window: 1_000_000,
          max_tokens: 64_000,
          pricing: {
            input: '0.000002',
            output: '0.00001',
            input_cache_read: '0.0000002',
            input_cache_write: '0.000004',
          },
        },
      ],
    };

    const genaiPricesPayload = [
      {
        id: 'anthropic',
        models: [
          {
            id: 'claude-seed-gp',
            name: 'Claude Seed GP',
            prices: {
              input_mtok: { base: 2, tiers: [{ start: 200_000, price: 4 }] },
              output_mtok: { base: 10, tiers: [{ start: 200_000, price: 15 }] },
              cache_read_mtok: { base: 0.2, tiers: [{ start: 200_000, price: 0.4 }] },
              cache_write_mtok: { base: 2.75, tiers: [{ start: 200_000, price: 5.5 }] },
            },
          },
        ],
      },
    ];

    const mockFetch: FetchFn = async (url) => {
      if (url.includes('models.dev')) return new Response(JSON.stringify(modelsDevPayload), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify(openRouterPayload), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify(litellmPayload), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify(vercelPayload), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify(genaiPricesPayload), { status: 200 });
      return new Response('<html>ok</html>', { status: 200 });
    };

    const { models: outModels } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: clone(plans),
      models: seedModels,
      briefings: clone(briefings),
      now: new Date('2026-12-20T00:00:00Z'),
    });

    const md = outModels.find((m) => m.id === 'seed-md-cw')!;
    const or = outModels.find((m) => m.id === 'seed-or-cw')!;
    const lm = outModels.find((m) => m.id === 'seed-lm-cw')!;
    const vg = outModels.find((m) => m.id === 'seed-vg-cw')!;
    const gp = outModels.find((m) => m.id === 'seed-gp-cw')!;

    assert.equal(md.officialPricing.cacheWriteInputPer1M, 2.5);
    assert.equal(or.officialPricing.cacheWriteInputPer1M, 3.75);
    assert.equal(lm.officialPricing.cacheWriteInputPer1M, 2.5);
    assert.equal(lm.officialPricing.longContextCacheWriteInputPer1M, 5);
    assert.equal(vg.officialPricing.cacheWriteInputPer1M, 4);
    assert.equal(gp.officialPricing.cacheWriteInputPer1M, 2.75);
    assert.equal(gp.officialPricing.longContextCacheWriteInputPer1M, 5.5);

    // Every synced model must pass ModelsDatasetSchema validation
    assert.equal(ModelsDatasetSchema.safeParse(outModels).success, true);
  });
});
