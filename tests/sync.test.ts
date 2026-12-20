import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import {
  PlansDatasetSchema,
  ModelsDatasetSchema,
  BriefingsDatasetSchema,
  type Model,
} from '../shared/schema.ts';
import {
  detectPriceJumps,
  detectPlanPriceJumps,
  evaluateReviewGate,
  isDerivativeModelSlug,
  isOwnFamilyModelSlug,
  lookupBenchmarkEntry,
  meetsDynamicAutoAddCriteria,
  normalizeBenchmarkKey,
  parseEpochBenchmarkData,
  runSync,
  verifyEvidenceQuote,
  normalizeEvidenceText,
  type FetchFn,
  type SourceFingerprintMap,
} from '../scripts/sync.ts';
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

  it('flags $0-to-paid transitions on models and plans while ignoring $0-to-$0', () => {
    const beforeModels = clone(models) as Model[];
    const afterModels = clone(models) as Model[];
    const m = afterModels.find((x) => x.id === 'glm-5.3-flash')!;
    beforeModels.find((x) => x.id === 'glm-5.3-flash')!.officialPricing.inputPer1M = 0;
    m.officialPricing.inputPer1M = 0.25;
    const modelJumps = detectPriceJumps(beforeModels, afterModels);
    assert.equal(modelJumps.length, 1);
    assert.equal(modelJumps[0].before, 0);
    assert.equal(modelJumps[0].after, 0.25);
    assert.equal(Number.isFinite(modelJumps[0].changePercent), true);

    // $0 -> $0 must not trigger
    m.officialPricing.inputPer1M = 0;
    assert.equal(detectPriceJumps(beforeModels, afterModels).length, 0);

    const beforePlans = clone(plans);
    const afterPlans = clone(plans);
    const freePlan = afterPlans.find((p: { id: string }) => p.id === 'chatgpt-free')!;
    freePlan.monthlyPriceUsd = 20;
    const planJumps = detectPlanPriceJumps(beforePlans, afterPlans);
    assert.equal(planJumps.length, 1);
    assert.equal(planJumps[0].planId, 'chatgpt-free');
    assert.equal(planJumps[0].before, 0);
    assert.equal(planJumps[0].after, 20);
    assert.equal(Number.isFinite(planJumps[0].changePercent), true);

    // Gate triggers on both model and plan $0-to-paid jumps
    assert.equal(
      evaluateReviewGate({
        priceJumps: modelJumps,
        planPriceJumps: [],
        quotaChanges: [],
        retiredTransitions: [],
        changedCount: 1,
        totalCount: 100,
      }).requiresReview,
      true
    );
    assert.equal(
      evaluateReviewGate({
        priceJumps: [],
        planPriceJumps: planJumps,
        quotaChanges: [],
        retiredTransitions: [],
        changedCount: 1,
        totalCount: 100,
      }).requiresReview,
      true
    );
  });

  it('review gate triggers on jumps, mass change, retired, and 15% cross-catalog conflicts', () => {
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
    const conflictGate = evaluateReviewGate({
      priceJumps: [],
      planPriceJumps: [],
      quotaChanges: [],
      retiredTransitions: [],
      changedCount: 1,
      totalCount: 100,
      priceConflicts: [
        {
          modelId: 'qwen3.8-flash',
          name: 'Qwen3.8 Flash',
          modelsDevPrice: { inputPer1M: 0.113, outputPer1M: 0.382 },
          altSource: 'litellm',
          altPrice: { inputPer1M: 0.5, outputPer1M: 1.5 },
        },
      ],
    });
    assert.equal(conflictGate.requiresReview, true);
    assert.ok(conflictGate.reasons.some((r) => r.includes('15% 이상 단가 충돌') && r.includes('qwen3.8-flash')));
    assert.equal(
      evaluateReviewGate({ priceJumps: [], planPriceJumps: [], quotaChanges: [], retiredTransitions: [], changedCount: 3, totalCount: 100, priceConflicts: [] }).requiresReview,
      false
    );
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

  it('rejects fabricated numeric quotes reusing 5 genuine source words and mismatched expected prices', () => {
    const source = 'the official pricing shows input at $0.15 per one million tokens for this model tier';
    assert.equal(
      verifyEvidenceQuote(source, 'the official pricing shows input at $99.00 per one million tokens'),
      false
    );
    assert.equal(
      verifyEvidenceQuote(source, 'the official pricing shows input at $300.00 per one million tokens'),
      false
    );
    assert.equal(
      verifyEvidenceQuote(source, 'the official pricing shows input at $0.15 per one million tokens', [99]),
      false
    );
    assert.equal(
      verifyEvidenceQuote(source, 'the official pricing shows input at $0.15 per one million tokens', [0.15]),
      true
    );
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
    assert.ok(outModels.some((m) => m.id === 'google-gemini-9-zephyr'));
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
    assert.deepEqual(report.addedModelIds, ['openai-gpt-9-comet']);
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
                evidenceQuote: null,
              },
            ],
          });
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
      const seedModels = [clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!];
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
                evidenceQuote: 'ChatGPT Go includes expanded message credits',
              },
              {
                url: 'https://chatgpt.com/pricing',
                planId: 'chatgpt-go',
                monthlyPriceUsd: 8,
                annualMonthlyPriceUsd: null,
                quotaSummary: 'Expanded message credits',
                overagePolicy: null,
                isDeprecatedOrRetired: false,
                evidenceQuote: 'ChatGPT Go includes expanded message credits',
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
      return new Response('<html><body>ChatGPT Go includes expanded message credits</body></html>', { status: 200 });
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
            return JSON.stringify({ summary: '초경량 고속 텍스트 모델입니다.', highlights: ['초경량', '고속', '1M 컨텍스트'] });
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

  it('fails closed (requiresReview=true) when Gemini client is unavailable or review call fails on changed records', async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    const prevAltKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    try {
      const modelsDevPayload = {
        alibaba: {
          models: {
            'qwen3.8-flash': {
              name: 'Qwen3.8 Flash',
              release_date: '2026-08-01',
              reasoning: true,
              modalities: { input: ['text'], output: ['text'] },
              cost: { input: 0.12, output: 0.4, cache_read: 0.025 },
              limit: { context: 1000000, output: 131072 },
            },
          },
        },
      };
      const seedModels = clone(models).filter((m: Model) => m.id === 'qwen3.8-flash');
      seedModels[0].officialPricing.inputPer1M = 0.11;
      seedModels[0].officialPricing.outputPer1M = 0.38;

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

      // Case 1: geminiClient is null on a non-empty diff
      const { report: noKeyReport } = await runSync({
        dryRun: true,
        fetchFn: mockFetch,
        plans: clone(plans),
        models: clone(seedModels),
        briefings: clone(briefings),
        now: new Date('2026-12-20T00:00:00Z'),
      });
      assert.ok(noKeyReport.updatedModelIds.includes('qwen3.8-flash'));
      assert.equal(noKeyReport.requiresReview, true);
      assert.ok(noKeyReport.reviewReasons.some((r) => r.includes('미들급 최종 검수 보류')));

      // Case 2: geminiClient fails during final QA review on a non-empty diff
      const failingReviewGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('final QA reviewer')) {
            throw Object.assign(new Error('503 UNAVAILABLE'), { status: 503 });
          }
          return JSON.stringify({ results: [] });
        },
      });
      const { report: errorReport } = await runSync({
        dryRun: true,
        fetchFn: mockFetch,
        plans: clone(plans),
        models: clone(seedModels),
        briefings: clone(briefings),
        geminiClient: failingReviewGemini,
        now: new Date('2026-12-20T00:00:00Z'),
      });
      assert.ok(errorReport.updatedModelIds.includes('qwen3.8-flash'));
      assert.equal(errorReport.requiresReview, true);
      assert.ok(errorReport.reviewReasons.some((r) => r.includes('미들급 최종 검수 호출 실패')));
    } finally {
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
      if (prevAltKey !== undefined) process.env.GOOGLE_GENERATIVE_AI_API_KEY = prevAltKey;
    }
  });

  it('triggers review gate on 15% cross-catalog conflict during runSync', async () => {
    const modelsDevPayload = {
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
        },
      },
    };
    const litellmPayload = {
      'dashscope/qwen3.8-flash': {
        litellm_provider: 'dashscope',
        input_cost_per_token: 0.0000005,
        output_cost_per_token: 0.0000015,
      },
    };
    const seedModels = clone(models).filter((m: Model) => m.id === 'qwen3.8-flash');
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
    const mockFetch: FetchFn = async (url) => {
      if (url === 'https://models.dev/api.json') return new Response(JSON.stringify(modelsDevPayload), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify(litellmPayload), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response('<html>ok</html>', { status: 200 });
    };

    const { report } = await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: clone(plans),
      models: seedModels,
      briefings: clone(briefings),
      geminiClient: mockGemini,
      now: new Date('2026-12-20T00:00:00Z'),
    });
    assert.ok((report.priceConflictsCount ?? 0) >= 1);
    assert.equal(report.requiresReview, true);
    assert.ok(report.reviewReasons.some((r) => r.includes('15% 이상 단가 충돌')));
  });

  it('checks all eligible first-party model URLs in runTier1Models even when >20 URLs exist', async () => {
    const baseModel = clone(models).find((m: Model) => m.id === 'gemini-3.5-flash-lite')!;
    const manyUrls = Array.from({ length: 24 }, (_, i) => `https://openai.com/api/pricing?tier=${i + 1}`);
    const manyModels: Model[] = manyUrls.map((url, i) => ({
      ...clone(baseModel),
      id: `test-model-${i + 1}`,
      apiModelId: `openai/test-model-${i + 1}`,
      name: `Test Model ${i + 1}`,
      sourceUrls: [url],
    }));

    const requestedUrls = new Set<string>();
    const mockFetch: FetchFn = async (url) => {
      requestedUrls.add(url);
      if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
      if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
      return new Response('<html><body>pricing</body></html>', { status: 200 });
    };

    await runSync({
      dryRun: true,
      fetchFn: mockFetch,
      plans: [clone(plans)[0]],
      models: manyModels,
      briefings: clone(briefings),
      fingerprints: {},
      now: new Date('2026-12-20T00:00:00Z'),
    });

    for (const url of manyUrls) {
      assert.equal(requestedUrls.has(url), true, `Expected Tier 1 URL to be fetched without truncation: ${url}`);
    }
  });
});
