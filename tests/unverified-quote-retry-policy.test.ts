import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_UNVERIFIED_QUOTE_CAP_COOLDOWN_MS,
  UNVERIFIED_QUOTE_RETRY_RECORD_TTL_MS,
  getUnverifiedQuoteRetryStatus,
  loadUnverifiedQuoteRetryState,
  pruneExpiredUnverifiedQuoteRetries,
  recordUnverifiedQuoteAttempt,
  type UnverifiedQuoteRetryTracker,
} from '../scripts/sync/sources.ts';
import { runSync } from '../scripts/sync/index.ts';
import { GeminiClient } from '../scripts/gemini-client.ts';
import { hashNormalizedContent } from '../scripts/sync/sources.ts';
import { normalizeHtmlToText } from '../shared/html.ts';
import type { FetchFn } from '../scripts/sync/sources.ts';
import type { Plan } from '../shared/schema.ts';
import modelsFixture from '../data/models.json' with { type: 'json' };
import plansFixture from '../data/plans.json' with { type: 'json' };
import briefingsFixture from '../data/briefings.json' with { type: 'json' };

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

function makeTracker(): UnverifiedQuoteRetryTracker {
  return { state: {}, changed: false };
}

describe('unverified quote negative-cache policy', () => {
  it('extracts immediately for unseen URLs and whenever contentHash changes', () => {
    const tracker = makeTracker();
    recordUnverifiedQuoteAttempt(tracker, 'https://example.com/p', 'hash-v1', '2026-12-27T00:00:00Z');
    recordUnverifiedQuoteAttempt(tracker, 'https://example.com/p', 'hash-v1', '2026-12-27T00:01:00Z');

    const unseen = getUnverifiedQuoteRetryStatus(tracker, 'https://example.com/new', 'hash-v1', 3, '2026-12-27T00:02:00Z');
    assert.deepEqual(unseen, { attempts: 0, capped: false, backoffSkipped: false, retryAfterMs: 0 });

    const changed = getUnverifiedQuoteRetryStatus(
      tracker,
      'https://example.com/p',
      'hash-v2',
      3,
      '2026-12-27T00:02:00Z'
    );
    assert.deepEqual(changed, { attempts: 0, capped: false, backoffSkipped: false, retryAfterMs: 0 });
  });

  it('backs off unchanged content exponentially (30m -> 1h -> 2h, capped at 6h) and releases after backoff elapses', () => {
    const tracker = makeTracker();
    const url = 'https://example.com/pricing';
    recordUnverifiedQuoteAttempt(tracker, url, 'hash-1', '2026-12-27T00:00:00Z');

    const withinFirstBackoff = getUnverifiedQuoteRetryStatus(tracker, url, 'hash-1', 5, '2026-12-27T00:29:00Z');
    assert.equal(withinFirstBackoff.backoffSkipped, true);
    assert.equal(withinFirstBackoff.capped, false);
    assert.equal(withinFirstBackoff.retryAfterMs, 60_000);

    const afterFirstBackoff = getUnverifiedQuoteRetryStatus(tracker, url, 'hash-1', 5, '2026-12-27T00:30:00Z');
    assert.equal(afterFirstBackoff.backoffSkipped, false);

    recordUnverifiedQuoteAttempt(tracker, url, 'hash-1', '2026-12-27T00:30:00Z');
    const secondBackoff = getUnverifiedQuoteRetryStatus(tracker, url, 'hash-1', 5, '2026-12-27T01:20:00Z');
    assert.equal(secondBackoff.backoffSkipped, true, 'attempt 2 requires 1h backoff');
    assert.equal(secondBackoff.retryAfterMs, 10 * 60_000);

    recordUnverifiedQuoteAttempt(tracker, url, 'hash-1', '2026-12-27T01:30:00Z');
    recordUnverifiedQuoteAttempt(tracker, url, 'hash-1', '2026-12-27T03:30:00Z');
    const cappedAtMaxBackoff = getUnverifiedQuoteRetryStatus(tracker, url, 'hash-1', 20, '2026-12-27T05:30:00Z');
    assert.equal(cappedAtMaxBackoff.backoffSkipped, true, '2h elapsed is below max backoff once attempts grow');
    recordUnverifiedQuoteAttempt(tracker, url, 'hash-1', '2026-12-27T05:30:00Z');
    const maxBackoffCapped = getUnverifiedQuoteRetryStatus(
      tracker,
      url,
      'hash-1',
      20,
      '2026-12-27T11:30:00Z'
    );
    assert.equal(maxBackoffCapped.backoffSkipped, false, 'never backs off longer than maxBackoffMs (default 6h)');
  });

  it('honors cap until capCooldownMs elapses, then allows a probation retry and restarts attempt cycle', () => {
    const tracker = makeTracker();
    const url = 'https://example.com/capped';
    recordUnverifiedQuoteAttempt(tracker, url, 'hash-c', '2026-12-27T00:00:00Z');
    recordUnverifiedQuoteAttempt(tracker, url, 'hash-c', '2026-12-27T01:00:00Z');
    recordUnverifiedQuoteAttempt(tracker, url, 'hash-c', '2026-12-27T03:00:00Z');
    assert.equal(tracker.state[url].attempts, 3);

    const cappedSoon = getUnverifiedQuoteRetryStatus(tracker, url, 'hash-c', 3, '2026-12-28T02:59:59Z');
    assert.equal(cappedSoon.capped, true);
    assert.equal(cappedSoon.backoffSkipped, false);

    const afterCooldown = getUnverifiedQuoteRetryStatus(
      tracker,
      url,
      'hash-c',
      3,
      '2026-12-28T03:00:00Z'
    );
    assert.equal(afterCooldown.capped, false);
    assert.equal(afterCooldown.backoffSkipped, false);

    const nextAttempt = recordUnverifiedQuoteAttempt(
      tracker,
      url,
      'hash-c',
      '2026-12-28T03:00:01Z'
    );
    assert.equal(nextAttempt, 1, 'probation attempt after cap cooldown starts a fresh cycle');
    assert.equal(tracker.state[url].attempts, 1);
    assert.equal(DEFAULT_UNVERIFIED_QUOTE_CAP_COOLDOWN_MS, 24 * 60 * 60_000);
  });

  it('does not deadlock on legacy records missing lastAttemptAt and disables cap when cap <= 0 while still applying backoff', () => {
    const tracker = makeTracker();
    tracker.state['https://example.com/legacy'] = {
      contentHash: 'hash-l',
      attempts: 1,
      lastAttemptAt: '',
    };
    const legacy = getUnverifiedQuoteRetryStatus(
      tracker,
      'https://example.com/legacy',
      'hash-l',
      3,
      '2026-12-27T00:00:00Z'
    );
    assert.equal(legacy.backoffSkipped, false);
    assert.equal(legacy.capped, false);

    tracker.state['https://example.com/uncapped'] = {
      contentHash: 'hash-u',
      attempts: 50,
      lastAttemptAt: '2026-12-26T00:00:00Z',
    };
    const uncapped = getUnverifiedQuoteRetryStatus(
      tracker,
      'https://example.com/uncapped',
      'hash-u',
      0,
      '2026-12-27T00:00:00Z'
    );
    assert.equal(uncapped.capped, false);
  });

  it('prunes retry records older than TTL or with invalid timestamps and marks tracker changed only when modified', () => {
    const nowIso = '2026-12-27T00:00:00Z';
    const tracker = makeTracker();
    tracker.state = {
      'https://example.com/recent': {
        contentHash: 'r',
        attempts: 2,
        lastAttemptAt: '2026-12-26T00:00:00Z',
      },
      'https://example.com/old': {
        contentHash: 'o',
        attempts: 1,
        lastAttemptAt: new Date(Date.parse(nowIso) - UNVERIFIED_QUOTE_RETRY_RECORD_TTL_MS - 60_000).toISOString(),
      },
      'https://example.com/bad-ts': {
        contentHash: 'b',
        attempts: 1,
        lastAttemptAt: 'not-a-date',
      },
    };

    const removed = pruneExpiredUnverifiedQuoteRetries(tracker, nowIso);
    assert.equal(removed, 2);
    assert.deepEqual(Object.keys(tracker.state), ['https://example.com/recent']);
    assert.equal(tracker.changed, true);

    tracker.changed = false;
    assert.equal(pruneExpiredUnverifiedQuoteRetries(tracker, nowIso), 0);
    assert.equal(tracker.changed, false);
  });
});

describe('runSync unverified quote negative caching', () => {
  it('skips identical unverified pages during backoff, respects cap, and retries after cap cooldown without persisting unverified fingerprints', async () => {
    const prevAaKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    delete process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-quote-backoff-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const singlePlan = clone(plansFixture as unknown as Plan[]).find((p) => p.id === 'chatgpt-free')!;
      const seedModels = clone(modelsFixture).filter(
        (m: { id: string }) => m.id === 'gemini-3.5-flash-lite'
      );
      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify([singlePlan], null, 2));
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(seedModels, null, 2));
      writeFileSync(join(tempDir, 'data/briefings.json'), JSON.stringify(clone(briefingsFixture), null, 2));

      const expiredUrl = 'https://example.com/expired-stale-record';
      writeFileSync(
        join(tempDir, 'data/unverified-quote-retries.json'),
        JSON.stringify(
          {
            [expiredUrl]: {
              contentHash: 'stale-hash',
              attempts: 2,
              lastAttemptAt: '2026-10-01T00:00:00Z',
            },
          },
          null,
          2
        )
      );

      const pageHtml = '<html><body>Gemini 3.5 Flash-Lite input $0.30 output $2.50 per 1M tokens</body></html>';
      const pageHash = hashNormalizedContent(normalizeHtmlToText(pageHtml, 60000));
      const mockFetch: FetchFn = async (url) => {
        if (url.includes('models.dev')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('openrouter.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('ai-gateway.vercel.sh')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        if (url.includes('epoch.ai')) return new Response('not found', { status: 404 });
        return new Response(pageHtml, { status: 200, headers: { 'Content-Type': 'text/html' } });
      };

      let tier1Calls = 0;
      let tier2Calls = 0;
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
                  evidenceQuote: 'fabricated quote absent from source document',
                },
              ],
            });
          }
          if (prompt.includes('per-plan subscription pricing facts')) {
            tier2Calls++;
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
          maxUnverifiedQuoteRetries: 3,
          now: new Date(iso),
        });

      // Run 1 (t0): cold — extracts and records attempt=1 per URL, prunes 30-day-old stale record.
      await run('2026-12-20T00:00:00Z');
      const coldTier1Calls = tier1Calls;
      const coldTier2Calls = tier2Calls;
      assert.ok(coldTier1Calls > 0);
      assert.ok(coldTier2Calls > 0);
      const coldState = loadUnverifiedQuoteRetryState(tempDir);
      assert.equal(coldState[expiredUrl], undefined, 'stale retry record pruned on non-offline run');
      const trackedUrls = Object.keys(coldState).filter((u) => coldState[u].contentHash === pageHash);
      assert.ok(trackedUrls.length > 0);
      assert.ok(trackedUrls.every((u) => coldState[u].attempts === 1));

      // Run 2 (t0 + 10m): identical contentHash in 30m backoff -> zero new Tier1 LLM calls, fingerprints still withheld.
      const run2 = await run('2026-12-20T00:10:00Z');
      assert.equal(tier1Calls, coldTier1Calls, 'no Tier1 LLM calls on identical pages during backoff');
      assert.equal(tier2Calls, coldTier2Calls, 'no Tier2 LLM calls on identical pages during backoff');
      assert.ok(
        run2.report.tier2Notes.some((n) => n.includes('Tier1 근거 인용 미검증 백오프 대기 — 추출 생략')),
        'expected Tier1 backoff skip note'
      );
      assert.ok(
        run2.report.tier2Notes.some((n) => n.includes('Tier2 근거 인용 미검증 백오프 대기 — 추출 생략')),
        'expected Tier2 backoff skip note'
      );
      const stateAfterBackoff = loadUnverifiedQuoteRetryState(tempDir);
      assert.ok(trackedUrls.every((u) => stateAfterBackoff[u].attempts === 1), 'backoff skip must not burn attempts');

      // Run 3 (t0 + 40m): past 30m backoff -> attempt 2 runs and is recorded.
      await run('2026-12-20T00:40:00Z');
      const afterThirdRunCalls = tier1Calls;
      assert.ok(afterThirdRunCalls > coldTier1Calls, 'retry allowed after backoff elapses');
      const stateAfterThird = loadUnverifiedQuoteRetryState(tempDir);
      assert.ok(trackedUrls.every((u) => stateAfterThird[u].attempts === 2));

      // Run 4 (t0 + 50m): 10m since attempt 2 < 1h second-step backoff -> skipped again.
      await run('2026-12-20T00:50:00Z');
      assert.equal(tier1Calls, afterThirdRunCalls, 'second-step exponential backoff suppresses immediate re-extraction');

      // Run 5 (t0 + 2h): past 1h backoff -> attempt 3 reaches cap 3.
      await run('2026-12-20T02:00:00Z');
      const capReachedCalls = tier1Calls;
      assert.ok(capReachedCalls > afterThirdRunCalls);
      const stateAtCap = loadUnverifiedQuoteRetryState(tempDir);
      assert.ok(trackedUrls.every((u) => stateAtCap[u].attempts === 3));

      // Run 6 (t0 + 3h): capped and within 24h cap cooldown -> skipped with cap note.
      const run6 = await run('2026-12-20T03:00:00Z');
      assert.equal(tier1Calls, capReachedCalls, 'no LLM calls while capped within cap cooldown');
      assert.ok(
        run6.report.tier2Notes.some((n) => n.includes('재시도 상한 도달 — 추출 생략')),
        'expected cap skip note while capped'
      );

      // Run 7 (t0 + 26h, i.e. 24h after attempt 3 at 02:00): cap cooldown elapsed -> probation retry allowed.
      await run('2026-12-21T02:00:00Z');
      assert.ok(tier1Calls > capReachedCalls, 'probation retry runs after 24h cap cooldown for unchanged content');
      const afterProbation = loadUnverifiedQuoteRetryState(tempDir);
      assert.ok(trackedUrls.every((u) => afterProbation[u].attempts === 1));

      const fpPath = join(tempDir, 'data/source-fingerprints.json');
      const savedFp = existsSync(fpPath)
        ? (JSON.parse(readFileSync(fpPath, 'utf-8')) as Record<string, unknown>)
        : {};
      for (const u of trackedUrls) {
        assert.equal(savedFp[u], undefined, `unverified fingerprint must never be persisted for ${u}`);
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
      if (prevAaKey !== undefined) process.env.ARTIFICIAL_ANALYSIS_API_KEY = prevAaKey;
    }
  });
});
