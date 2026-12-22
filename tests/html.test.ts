import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  DEFAULT_MAX_HTML_BYTES,
  normalizeHtmlToText,
  readBoundedResponseText,
} from '../shared/html.ts';
import { verifyEvidenceQuote } from '../shared/evidence.ts';
import { runSync, type FetchFn } from '../scripts/sync.ts';
import { runDocAudit } from '../scripts/audit.ts';
import { GeminiClient } from '../scripts/gemini-client.ts';
import {
  BriefingsDatasetSchema,
  ModelsDatasetSchema,
  PlansDatasetSchema,
  type Briefing,
  type Model,
  type Plan,
} from '../shared/schema.ts';

function legacyNormalizeHtmlToText(html: string, maxLen = 60000): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

describe('normalizeHtmlToText', () => {
  it('matches legacy plain-text output on normal HTML documents', () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <title>Pricing</title>
          <STYLE type="text/css">
            .price { color: #fff; }
          </STYLE>
          <script type="module">
            const threshold = 1 < 2 ? "cheap" : "expensive";
            console.log(threshold);
          </script>
        </head>
        <body>
          <!-- pricing table -->
          <noscript>Please enable JavaScript</noscript>
          <h1>Official&nbsp;API&nbsp;&nbsp;Pricing</h1>
          <p>Input: $1.50 / 1M tokens &amp; Output: $7.50 / 1M tokens</p>
          <div>Empty angle brackets <> stay intact</div>
        </body>
      </html>
    `;

    const actual = normalizeHtmlToText(html, 60000);
    const expected = legacyNormalizeHtmlToText(html, 60000);
    assert.equal(actual, expected);
    assert.equal(
      actual,
      'Pricing Official API Pricing Input: $1.50 / 1M tokens &amp; Output: $7.50 / 1M tokens Empty angle brackets <> stay intact'
    );
    assert.equal(
      verifyEvidenceQuote(actual, 'Input: $1.50 / 1M tokens & Output: $7.50 / 1M tokens'),
      true
    );
  });

  it('respects maxLen truncation and trims leading/trailing whitespace', () => {
    assert.equal(normalizeHtmlToText('   <p>hello   world</p>   ', 5), 'hello');
    assert.equal(normalizeHtmlToText('   <p>hello   world</p>   ', 6), 'hello ');
    assert.equal(normalizeHtmlToText('   <p>hello   </p>   ', 6), 'hello');
    assert.equal(normalizeHtmlToText('<p>hello</p>', 0), '');
    assert.equal(normalizeHtmlToText('', 100), '');
  });

  it('handles unclosed script, style, noscript, and generic tags in linear time', () => {
    for (const prefix of ['<script ', '<style ', '<noscript ', '<div ']) {
      const small = prefix.repeat(5000);
      const large = prefix.repeat(20000);

      // Warm-up
      normalizeHtmlToText(prefix.repeat(100), 60000);

      const t0 = performance.now();
      const outSmall = normalizeHtmlToText(small, 60000);
      const dtSmall = performance.now() - t0;

      const t1 = performance.now();
      const outLarge = normalizeHtmlToText(large, 60000);
      const dtLarge = performance.now() - t1;

      assert.ok(outLarge.length <= 60000);
      assert.ok(outSmall.length <= 60000);
      assert.ok(
        dtLarge < 50,
        `Expected ${prefix}x20000 to finish in <50ms, took ${dtLarge.toFixed(2)}ms (small=${dtSmall.toFixed(2)}ms)`
      );
    }
  });
});

describe('readBoundedResponseText', () => {
  it('caps bytes read from Response.body and cancels the remaining stream', async () => {
    let chunksPulled = 0;
    let cancelled = false;
    const chunkBytes = new TextEncoder().encode('abcdefghij'); // 10 bytes per chunk

    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled++;
        if (chunksPulled > 100) {
          controller.close();
          return;
        }
        controller.enqueue(chunkBytes);
      },
      cancel() {
        cancelled = true;
      },
    });

    const response = new Response(stream, { status: 200 });
    const text = await readBoundedResponseText(response, 25);

    assert.equal(text, 'abcdefghijabcdefghijabcde');
    assert.equal(Buffer.byteLength(text, 'utf8'), 25);
    assert.equal(cancelled, true);
    assert.ok(chunksPulled <= 4, `Expected stream to stop early, pulled ${chunksPulled} chunks`);
    assert.ok(DEFAULT_MAX_HTML_BYTES >= 1024 * 1024 && DEFAULT_MAX_HTML_BYTES <= 2 * 1024 * 1024);
  });

  it('aborts a stalled body read when AbortSignal fires', async () => {
    let cancelled = false;
    const stalledStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('<html>partial'));
      },
      cancel() {
        cancelled = true;
      },
    });

    const response = new Response(stalledStream, { status: 200 });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('body timeout')), 30);

    try {
      await assert.rejects(
        () => readBoundedResponseText(response, DEFAULT_MAX_HTML_BYTES, controller.signal),
        /body timeout|abort/i
      );
      assert.equal(cancelled, true);
    } finally {
      clearTimeout(timer);
    }
  });
});

describe('sync and audit ReDoS and body-timeout resilience', () => {
  const loadedModels = ModelsDatasetSchema.parse(
    JSON.parse(readFileSync(resolve(process.cwd(), 'data/models.json'), 'utf-8'))
  );
  const loadedPlans = PlansDatasetSchema.parse(
    JSON.parse(readFileSync(resolve(process.cwd(), 'data/plans.json'), 'utf-8'))
  );
  const loadedBriefings = BriefingsDatasetSchema.parse(
    JSON.parse(readFileSync(resolve(process.cwd(), 'data/briefings.json'), 'utf-8'))
  );
  const sampleModel: Model = {
    ...JSON.parse(JSON.stringify(loadedModels[0])),
    sourceUrls: ['https://qwen.ai'],
  };
  const samplePlan: Plan = {
    ...JSON.parse(JSON.stringify(loadedPlans[0])),
    sourceUrls: ['https://qwen.ai'],
  };
  const sampleBriefings: Briefing[] = JSON.parse(JSON.stringify(loadedBriefings.slice(0, 1)));

  it('processes 160 KB of repeated unclosed <script prefixes in linear time in runSync and runDocAudit', async () => {
    const stubGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async () => JSON.stringify({ results: [] }),
    });

    const measureSync = async (count: number): Promise<number> => {
      const payload = '<script '.repeat(count);
      const fetchFn: FetchFn = async (url) => {
        if (url === 'https://qwen.ai') {
          return new Response(payload, { status: 200 });
        }
        return new Response('not found', { status: 404, statusText: 'Not Found' });
      };
      const t0 = performance.now();
      await runSync({
        dryRun: true,
        offline: false,
        fetchFn,
        timeoutMs: 1000,
        models: [sampleModel],
        plans: [samplePlan],
        briefings: sampleBriefings,
        fingerprints: {},
        geminiClient: stubGemini,
      });
      return performance.now() - t0;
    };

    const measureAudit = async (count: number): Promise<number> => {
      const payload = '<script '.repeat(count);
      const fetchFn: FetchFn = async (url) => {
        if (url === 'https://qwen.ai') {
          return new Response(payload, { status: 200 });
        }
        return new Response('not found', { status: 404, statusText: 'Not Found' });
      };
      const t0 = performance.now();
      await runDocAudit([], fetchFn, 1000, false, stubGemini);
      return performance.now() - t0;
    };

    // Warm-up
    await measureSync(100);
    await measureAudit(100);

    const syncSmall = await measureSync(5000);
    const syncLarge = await measureSync(20000);
    const auditSmall = await measureAudit(5000);
    const auditLarge = await measureAudit(20000);

    assert.ok(
      syncLarge < 50,
      `Expected runSync N=20000 < 50ms, got ${syncLarge.toFixed(2)}ms (N=5000: ${syncSmall.toFixed(2)}ms)`
    );
    assert.ok(
      auditLarge < 50,
      `Expected runDocAudit N=20000 < 50ms, got ${auditLarge.toFixed(2)}ms (N=5000: ${auditSmall.toFixed(2)}ms)`
    );
    const syncRatio = syncLarge / Math.max(syncSmall, 0.5);
    const auditRatio = auditLarge / Math.max(auditSmall, 0.5);
    assert.ok(
      syncRatio < 8,
      `Expected linear scaling for runSync (<8x), got ${syncRatio.toFixed(2)}x (${syncSmall.toFixed(2)}ms -> ${syncLarge.toFixed(2)}ms)`
    );
    assert.ok(
      auditRatio < 8,
      `Expected linear scaling for runDocAudit (<8x), got ${auditRatio.toFixed(2)}x (${auditSmall.toFixed(2)}ms -> ${auditLarge.toFixed(2)}ms)`
    );
  });

  it('keeps AbortController timeout active through body read in both runSync and runDocAudit', async () => {
    const createStalledResponse = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('<html><body>stalled'));
          },
        }),
        { status: 200 }
      );

    const stubGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async () => JSON.stringify({ results: [] }),
    });

    const syncFetch: FetchFn = async (url) => {
      if (url === 'https://qwen.ai') return createStalledResponse();
      return new Response('not found', { status: 404, statusText: 'Not Found' });
    };

    const { report } = await runSync({
      dryRun: true,
      offline: false,
      fetchFn: syncFetch,
      timeoutMs: 40,
      models: [sampleModel],
      plans: [samplePlan],
      briefings: sampleBriefings,
      fingerprints: {},
      geminiClient: stubGemini,
    });

    const syncFailure = report.failures.find((f) => f.url === 'https://qwen.ai');
    assert.ok(syncFailure, 'Expected runSync to record a failure when body read times out');
    assert.match(syncFailure.error, /abort/i);

    const qwenAuditUrl = 'https://www.alibabacloud.com/help/en/model-studio/models';
    const auditFetch: FetchFn = async (url) => {
      if (url === qwenAuditUrl) return createStalledResponse();
      return new Response('not found', { status: 404, statusText: 'Not Found' });
    };

    const qwenOwnedModel: Model = {
      ...sampleModel,
      id: 'qwen-test-model',
      provider: 'Qwen',
      apiModelId: 'qwen/test-model',
      name: 'Qwen Test Model',
      sourceUrls: [qwenAuditUrl],
    };
    const { docCoverage } = await runDocAudit([qwenOwnedModel], auditFetch, 40, false, stubGemini);
    const qwenEntry = docCoverage.find((e) => e.url === qwenAuditUrl);
    assert.ok(qwenEntry, `Expected runDocAudit to include ${qwenAuditUrl} entry`);
    assert.equal(qwenEntry.ok, false);
    assert.match(qwenEntry.error ?? '', /abort/i);
  });
});
