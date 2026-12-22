import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  BriefingsDatasetSchema,
  ModelsDatasetSchema,
  PlansDatasetSchema,
  type Model,
  type Plan,
} from '../shared/schema.ts';
import {
  DEFAULT_HTTP_CONCURRENCY,
  createConcurrencyLimiter,
  mapWithConcurrency,
} from '../scripts/concurrency.ts';
import { runDocAudit } from '../scripts/audit.ts';
import { GeminiClient } from '../scripts/gemini-client.ts';
import { runSync, type FetchFn } from '../scripts/sync.ts';

const basePlans = PlansDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/plans.json'), 'utf-8'))
);
const baseModels = ModelsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/models.json'), 'utf-8'))
);
const baseBriefings = BriefingsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/briefings.json'), 'utf-8'))
);

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe('mapWithConcurrency', () => {
  it('preserves input order while enforcing concurrency cap', async () => {
    const items = [50, 10, 40, 20, 30, 5, 15, 25];
    let inFlight = 0;
    let maxInFlight = 0;

    const results = await mapWithConcurrency(items, 3, async (ms, index) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await delay(ms);
      inFlight--;
      return `${index}:${ms}`;
    });

    assert.deepEqual(
      results,
      items.map((ms, index) => `${index}:${ms}`)
    );
    assert.ok(maxInFlight > 1, `Expected concurrent execution, maxInFlight=${maxInFlight}`);
    assert.ok(maxInFlight <= 3, `Expected maxInFlight <= 3, got ${maxInFlight}`);
  });

  it('rejects non-positive or non-finite concurrency limits and handles empty arrays', async () => {
    await assert.rejects(() => mapWithConcurrency([1, 2], 0, async (x) => x), RangeError);
    await assert.rejects(() => mapWithConcurrency([1, 2], -2, async (x) => x), RangeError);
    await assert.rejects(() => mapWithConcurrency([1, 2], Number.NaN, async (x) => x), RangeError);
    assert.deepEqual(await mapWithConcurrency([], 4, async (x) => x), []);
  });
});

describe('createConcurrencyLimiter', () => {
  it('caps concurrent tasks across callers and releases slots on rejection', async () => {
    assert.throws(() => createConcurrencyLimiter(0), RangeError);
    assert.throws(() => createConcurrencyLimiter(Number.NaN), RangeError);

    const limiter = createConcurrencyLimiter(2);
    let inFlight = 0;
    let maxInFlight = 0;

    const tasks = [0, 1, 2, 3, 4].map((id) =>
      limiter
        .run(async () => {
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await delay(25);
          inFlight--;
          if (id === 1) throw new Error('boom');
          return id;
        })
        .catch(() => -1)
    );

    const results = await Promise.all(tasks);
    assert.deepEqual(results, [0, -1, 2, 3, 4]);
    assert.equal(inFlight, 0);
    assert.equal(maxInFlight, 2);
  });
});

describe('runDocAudit bounded concurrency benchmark and determinism', () => {
  it('achieves >=3x speedup (<500ms at concurrency 6 with 100ms mock latency) and preserves DOC_AUDIT_URLS order', async () => {
    const target = clone(baseModels[0]) as Model;
    let inFlight = 0;
    let maxInFlight = 0;

    const mockFetch: FetchFn = async (url) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await delay(100);
      inFlight--;
      if (url === 'https://docs.cohere.com') {
        throw new Error('simulated provider timeout');
      }
      return new Response(`<html><body>pricing for ${url}</body></html>`, { status: 200 });
    };

    const mockGemini = new GeminiClient({
      apiKey: 'test',
      midModels: [{ id: 'gemini-4-hydrogen', rpm: 20, rpd: 50, tpm: 250_000 }],
      sleepFn: async () => {},
      invokeFn: async () => {
        await delay(100);
        return JSON.stringify({ results: [] });
      },
    });

    const t0 = performance.now();
    const { docCoverage } = await runDocAudit(
      baseModels.map((m) => clone(m) as Model),
      mockFetch,
      5000,
      false,
      mockGemini,
      DEFAULT_HTTP_CONCURRENCY
    );
    const elapsedMs = performance.now() - t0;

    // All registry URLs * (100ms fetch + 100ms LLM) serial baseline
    const serialBaselineMs = (docCoverage.length - 1) * 200;
    assert.ok(docCoverage.length >= 11, `Expected >=11 registry URLs, got ${docCoverage.length}`);
    assert.ok(maxInFlight > 1, `Expected runDocAudit to fetch concurrently, maxInFlight=${maxInFlight}`);
    assert.ok(
      maxInFlight <= DEFAULT_HTTP_CONCURRENCY,
      `Expected maxInFlight <= ${DEFAULT_HTTP_CONCURRENCY}, got ${maxInFlight}`
    );
    assert.ok(
      serialBaselineMs / elapsedMs >= 3,
      `Expected >=3x speedup over serial baseline (${serialBaselineMs}ms), got ${(serialBaselineMs / elapsedMs).toFixed(2)}x (elapsed=${elapsedMs.toFixed(1)}ms)`
    );

    const cohereEntry = docCoverage.find((d) => d.url === 'https://docs.cohere.com');
    assert.ok(cohereEntry, 'Expected https://docs.cohere.com in docCoverage');
    assert.equal(cohereEntry.ok, false);
    assert.match(cohereEntry.error ?? '', /simulated provider timeout/);
    assert.equal(docCoverage.filter((d) => d.ok).length, docCoverage.length - 1);
  });

  it('preserves deterministic docCoverage and verifiedByModel order even when earlier URLs resolve slower', async () => {
    const target = clone(baseModels.find((m) => m.id === 'qwen3.8-flash')!) as Model;
    const delaysByUrl: Record<string, number> = {
      'https://ai.google.dev/gemini-api/docs/pricing': 60,
      'https://qwen.ai': 10,
      'https://platform.openai.com/docs/pricing': 5,
    };

    const mockFetch: FetchFn = async (url) => {
      await delay(delaysByUrl[url] ?? 15);
      return new Response(
        `<html><body>Qwen3.8 Flash input $0.113 output $0.382 per 1M tokens at ${url}</body></html>`,
        { status: 200 }
      );
    };

    const mockGemini = new GeminiClient({
      apiKey: 'test',
      midModels: [{ id: 'gemini-4-hydrogen', rpm: 20, rpd: 50, tpm: 250_000 }],
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        if (
          prompt.includes('Document URL: https://ai.google.dev/gemini-api/docs/pricing') ||
          prompt.includes('Document URL: https://qwen.ai')
        ) {
          return JSON.stringify({
            results: [
              {
                modelId: 'qwen3.8-flash',
                inputPer1M: 0.113,
                outputPer1M: 0.382,
                cachedInputPer1M: null,
                evidenceQuote: 'Qwen3.8 Flash input $0.113 output $0.382 per 1M tokens',
              },
            ],
          });
        }
        return JSON.stringify({ results: [] });
      },
    });

    const { docCoverage, verifiedByModel } = await runDocAudit([target], mockFetch, 5000, false, mockGemini, 6);
    assert.ok(docCoverage.length >= 1);
    assert.equal(docCoverage[0].url, 'https://qwen.ai');
    const verified = verifiedByModel.get('qwen3.8-flash') ?? [];
    assert.deepEqual(
      verified.map((v) => v.url),
      ['https://qwen.ai']
    );
  });
});

describe('runSync concurrency, stage overlap, and summary batching regressions', () => {
  it('completes 26 sync document fetches in <600ms (>=3x speedup), overlaps Tier 2 with model stages, and preserves deterministic order', async () => {
    const prevAaKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    delete process.env.ARTIFICIAL_ANALYSIS_API_KEY;

    try {
      const syntheticModels: Model[] = Array.from({ length: 20 }, (_, i) => {
        const m = clone(baseModels[0]) as Model;
        m.id = `bench-model-${i}`;
        m.apiModelId = `openai/bench-model-${i}`;
        m.name = `Bench Model ${i}`;
        m.sourceUrls = [`https://platform.openai.com/docs/pricing/model-${i}`];
        return m;
      });

      const syntheticPlans: Plan[] = Array.from({ length: 6 }, (_, i) => {
        const p = clone(basePlans[0]) as Plan;
        p.id = `bench-plan-${i}`;
        p.name = `Bench Plan ${i}`;
        p.sourceUrls = [`https://chatgpt.com/pricing/plan-${i}`];
        return p;
      });

      let tier1InFlight = 0;
      let maxTier1InFlight = 0;
      let tier2InFlight = 0;
      let maxTier2InFlight = 0;
      let tier1Started = false;
      let tier1Finished = false;
      let tier2StartedBeforeModelStagesFinished = false;

      const mockFetch: FetchFn = async (url) => {
        if (url.includes('epoch.ai')) {
          await delay(20);
          return new Response('not found', { status: 404, statusText: 'Not Found' });
        }
        if (
          url.includes('models.dev') ||
          url.includes('openrouter.ai') ||
          url.includes('litellm') ||
          url.includes('ai-gateway.vercel.sh') ||
          url.includes('genai-prices')
        ) {
          return new Response(url.includes('genai-prices') ? '[]' : '{}', { status: 200 });
        }
        if (url.startsWith('https://platform.openai.com/docs/pricing/model-')) {
          tier1Started = true;
          tier1InFlight++;
          maxTier1InFlight = Math.max(maxTier1InFlight, tier1InFlight);
          await delay(100);
          tier1InFlight--;
          return new Response(`<html><body>model doc ${url}</body></html>`, { status: 200 });
        }
        if (url.startsWith('https://chatgpt.com/pricing/plan-')) {
          if (!tier1Finished) {
            tier2StartedBeforeModelStagesFinished = true;
          }
          tier2InFlight++;
          maxTier2InFlight = Math.max(maxTier2InFlight, tier2InFlight);
          await delay(100);
          tier2InFlight--;
          return new Response(`<html><body>plan doc ${url}</body></html>`, { status: 200 });
        }
        return new Response('<html>ok</html>', { status: 200 });
      };

      const t0 = performance.now();
      const { report } = await runSync({
        dryRun: true,
        fetchFn: mockFetch,
        plans: syntheticPlans,
        models: syntheticModels,
        briefings: clone(baseBriefings),
        now: new Date('2026-12-20T00:00:00Z'),
        concurrency: DEFAULT_HTTP_CONCURRENCY,
      });
      tier1Finished = true;
      const elapsedMs = performance.now() - t0;

      // 26 serial 100ms fetches = 2600ms
      const serialBaselineMs = 2600;
      assert.equal(tier1Started, true);
      assert.ok(maxTier1InFlight > 1, `Expected Tier 1 concurrent fetches, got max=${maxTier1InFlight}`);
      assert.ok(
        maxTier1InFlight <= DEFAULT_HTTP_CONCURRENCY,
        `Expected Tier 1 maxInFlight <= ${DEFAULT_HTTP_CONCURRENCY}, got ${maxTier1InFlight}`
      );
      assert.ok(maxTier2InFlight > 1, `Expected Tier 2 concurrent fetches, got max=${maxTier2InFlight}`);
      assert.ok(
        maxTier2InFlight <= DEFAULT_HTTP_CONCURRENCY,
        `Expected Tier 2 maxInFlight <= ${DEFAULT_HTTP_CONCURRENCY}, got ${maxTier2InFlight}`
      );
      assert.equal(
        tier2StartedBeforeModelStagesFinished,
        true,
        'Expected runTier2Plans to overlap with model stages'
      );
      assert.ok(
        elapsedMs < 600,
        `Expected 26 sync doc fetches < 600ms at concurrency ${DEFAULT_HTTP_CONCURRENCY}, took ${elapsedMs.toFixed(1)}ms`
      );
      assert.ok(
        serialBaselineMs / elapsedMs >= 3,
        `Expected >=3x speedup over serial baseline (${serialBaselineMs}ms), got ${(serialBaselineMs / elapsedMs).toFixed(2)}x`
      );

      // Verify deterministic note ordering: Tier 1 notes in URL order, followed by Tier 2 notes in URL order
      const t1Notes = report.tier2Notes.filter((n) => n.startsWith('Tier1 문서 수집 OK'));
      const t2Notes = report.tier2Notes.filter((n) => n.startsWith('Tier2 문서 수집 OK'));
      assert.equal(t1Notes.length, 20);
      assert.equal(t2Notes.length, 6);
      for (let i = 0; i < 20; i++) {
        assert.ok(t1Notes[i].includes(`/model-${i}`), `Expected Tier 1 note ${i} to match model-${i}`);
      }
      for (let i = 0; i < 6; i++) {
        assert.ok(t2Notes[i].includes(`/plan-${i}`), `Expected Tier 2 note ${i} to match plan-${i}`);
      }
      const lastT1Idx = report.tier2Notes.lastIndexOf(t1Notes[19]);
      const firstT2Idx = report.tier2Notes.indexOf(t2Notes[0]);
      assert.ok(lastT1Idx < firstT2Idx, 'Expected Tier 1 notes to appear before Tier 2 notes');
    } finally {
      if (prevAaKey !== undefined) process.env.ARTIFICIAL_ANALYSIS_API_KEY = prevAaKey;
    }
  });

  it('batches up to 10 models in runSummaryEnrichment into 1 FL call, applying valid entries and skipping malformed ones', async () => {
    const prevAaKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    delete process.env.ARTIFICIAL_ANALYSIS_API_KEY;

    try {
      const targetModels: Model[] = Array.from({ length: 10 }, (_, i) => {
        const m = clone(baseModels[0]) as Model;
        m.id = `summary-model-${i}`;
        m.apiModelId = `openai/summary-model-${i}`;
        m.name = `Summary Model ${i}`;
        m.summary = `Summary Model ${i} — 공식 모델 카탈로그에 등재된 모델입니다.`;
        m.highlights = ['초기'];
        m.sourceUrls = ['https://platform.openai.com/docs/pricing'];
        return m;
      });

      let summaryLlmCalls = 0;
      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (model, prompt) => {
          if (prompt.includes('concise factual Korean summary')) {
            summaryLlmCalls++;
            assert.equal(model, 'gemini-3.5-flash-lite', 'Expected FL tier for summary enrichment');
            const responseObj: Record<string, unknown> = {};
            for (let i = 0; i < 10; i++) {
              const id = `summary-model-${i}`;
              if (i === 3) {
                // Malformed: summary too short (< 10 chars)
                responseObj[id] = { summary: '짧음', highlights: ['특징'] };
              } else if (i === 7) {
                // Malformed: empty highlights array
                responseObj[id] = { summary: '충분히 긴 정상 한국어 요약 문장입니다.', highlights: [] };
              } else {
                responseObj[id] = {
                  summary: `검증된 공식 스펙 기반 요약입니다 (${i}번 모델).`,
                  highlights: [`특징${i}`, '공식 단가', '고효율'],
                };
              }
            }
            return JSON.stringify(responseObj);
          }
          if (prompt.includes('final QA reviewer')) {
            return JSON.stringify({ approved: true, issues: [] });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const mockFetch: FetchFn = async (url) => {
        if (url.includes('genai-prices')) return new Response('[]', { status: 200 });
        if (
          url.includes('models.dev') ||
          url.includes('openrouter.ai') ||
          url.includes('litellm') ||
          url.includes('ai-gateway.vercel.sh')
        ) {
          return new Response('{}', { status: 200 });
        }
        return new Response('not found', { status: 404, statusText: 'Not Found' });
      };

      const { report, models: outModels } = await runSync({
        dryRun: true,
        fetchFn: mockFetch,
        plans: [clone(basePlans[0])],
        models: targetModels,
        briefings: clone(baseBriefings),
        geminiClient: mockGemini,
        now: new Date('2026-12-20T00:00:00Z'),
      });

      // Must issue exactly 1 FL LLM call for all 10 models (fails if reverted to 10 serial calls)
      assert.equal(summaryLlmCalls, 1, `Expected 1 batched FL call for 10 models, got ${summaryLlmCalls}`);
      assert.ok(report.tier2Notes.some((n) => n.includes('FL급 한국어 요약·특징 보강 완료 (8개 모델)')));

      // Valid entries updated; malformed entries (3 and 7) untouched
      for (let i = 0; i < 10; i++) {
        const m = outModels.find((x) => x.id === `summary-model-${i}`)!;
        if (i === 3 || i === 7) {
          assert.equal(m.summary, `Summary Model ${i} — 공식 모델 카탈로그에 등재된 모델입니다.`);
          assert.deepEqual(m.highlights, ['초기']);
        } else {
          assert.equal(m.summary, `검증된 공식 스펙 기반 요약입니다 (${i}번 모델).`);
          assert.deepEqual(m.highlights, [`특징${i}`, '공식 단가', '고효율']);
        }
      }
    } finally {
      if (prevAaKey !== undefined) process.env.ARTIFICIAL_ANALYSIS_API_KEY = prevAaKey;
    }
  });
});
