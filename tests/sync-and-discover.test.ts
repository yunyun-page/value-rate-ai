import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
  lookupBenchmarkEntry,
  normalizeBenchmarkKey,
  parseEpochBenchmarkData,
  runSync,
  verifyEvidenceQuote,
  normalizeEvidenceText,
  type FetchFn,
} from '../scripts/sync.ts';
import { runDiscover } from '../scripts/discover.ts';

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

  it('discover --offline returns empty candidates without touching network', async () => {
    const report = await runDiscover({
      dryRun: true,
      offline: true,
      plans: clone(plans),
      now: new Date('2026-12-10T00:00:00Z'),
    });
    assert.equal(report.candidates.length, 0);
    assert.equal(report.failures.length, 0);
  });

  it('discover isolates GitHub search failures', async () => {
    const failingFetch = async () => {
      throw new Error('429 rate limited (simulated)');
    };
    const report = await runDiscover({
      dryRun: true,
      fetchFn: failingFetch,
      plans: clone(plans),
      now: new Date('2026-12-10T00:00:00Z'),
    });
    assert.ok(report.failures.length >= 3);
    assert.equal(report.candidates.length, 0);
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
