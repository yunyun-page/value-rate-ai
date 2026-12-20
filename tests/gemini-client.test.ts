import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FL_MODELS,
  DEFAULT_MID_MODELS,
  GeminiClient,
  isNonRetryableClientError,
  isQuotaOrRateLimitError,
} from '../scripts/gemini-client.ts';

describe('GeminiClient fallback, retry, and rate limits', () => {
  it('recognizes quota and rate limit errors', () => {
    assert.equal(isQuotaOrRateLimitError(Object.assign(new Error('nope'), { status: 429 })), true);
    assert.equal(isQuotaOrRateLimitError(new Error('RESOURCE_EXHAUSTED: quota exceeded')), true);
    assert.equal(isQuotaOrRateLimitError(new Error('500 Internal Server Error')), false);
  });

  it('falls back immediately across Mid-tier models in exact order on quota error without 10s retry sleep', async () => {
    const called: string[] = [];
    const sleeps: number[] = [];
    const client = new GeminiClient({
      apiKey: 'test',
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
      nowFn: () => 1_000_000,
      invokeFn: async (model) => {
        called.push(model);
        if (model !== 'gemini-3.6-flash') {
          const err = new Error('429 RESOURCE_EXHAUSTED');
          (err as { status?: number }).status = 429;
          throw err;
        }
        return '{"ok":true}';
      },
    });

    const res = await client.generateText('mid', 'test prompt');
    assert.equal(res.ok, true);
    if (res.ok) assert.equal(res.model, 'gemini-3.6-flash');
    assert.deepEqual(
      called,
      DEFAULT_MID_MODELS.map((m) => m.id)
    );
    assert.deepEqual(sleeps, []);
  });

  it('retries non-quota errors exactly 3 times with 10s delay before moving on', async () => {
    const called: string[] = [];
    const sleeps: number[] = [];
    const client = new GeminiClient({
      apiKey: 'test',
      flModels: DEFAULT_FL_MODELS,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
      nowFn: () => 1_000_000,
      invokeFn: async (model) => {
        called.push(model);
        throw new Error('503 Service Unavailable');
      },
    });

    const res = await client.generateText('fl', 'hello');
    assert.equal(res.ok, false);
    assert.equal(called.length, 4);
    assert.ok(called.every((m) => m === 'gemini-3.5-flash-lite'));
    assert.deepEqual(sleeps, [10_000, 10_000, 10_000]);
  });

  it('skips RPD-exhausted models automatically on subsequent Mid-tier calls', async () => {
    const called: string[] = [];
    const client = new GeminiClient({
      apiKey: 'test',
      midModels: [
        { id: 'gemini-4-hydrogen', rpm: 5, rpd: 1, tpm: 250_000 },
        { id: 'gemini-helium', rpm: 5, rpd: 2, tpm: 250_000 },
      ],
      sleepFn: async () => {},
      nowFn: () => 1_000_000,
      invokeFn: async (model) => {
        called.push(model);
        return '{"ok":true}';
      },
    });

    const r1 = await client.generateText('mid', 'one');
    const r2 = await client.generateText('mid', 'two');
    assert.equal(r1.ok && r1.model, 'gemini-4-hydrogen');
    assert.equal(r2.ok && r2.model, 'gemini-helium');
    assert.deepEqual(called, ['gemini-4-hydrogen', 'gemini-helium']);
  });

  it('skips 10s retry sleep on non-retryable 4xx client errors and records error details', async () => {
    const called: string[] = [];
    const sleeps: number[] = [];
    const client = new GeminiClient({
      apiKey: 'test',
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
      nowFn: () => 1_000_000,
      invokeFn: async (model) => {
        called.push(model);
        if (model === 'gemini-4-hydrogen') {
          const err = new Error('NOT_FOUND: model not supported on generateContent');
          (err as { status?: number }).status = 404;
          throw err;
        }
        return '{"ok":true}';
      },
    });

    assert.equal(isNonRetryableClientError(Object.assign(new Error('bad'), { status: 400 })), true);
    assert.equal(isNonRetryableClientError(Object.assign(new Error('quota'), { status: 429 })), false);
    assert.equal(isNonRetryableClientError(Object.assign(new Error('server'), { status: 503 })), false);

    const res = await client.generateText('mid', 'hello');
    assert.equal(res.ok && res.model, 'gemini-helium');
    assert.deepEqual(called, ['gemini-4-hydrogen', 'gemini-helium']);
    assert.deepEqual(sleeps, []);
    const summary = client.getUsageSummary();
    assert.equal(summary.errors.length, 1);
    assert.equal(summary.errors[0].kind, 'non-retryable');
    assert.equal(summary.errors[0].model, 'gemini-4-hydrogen');
  });

  it('cools down degraded model after transient exhaustion and does not burn RPD on failed 503 attempts', async () => {
    const called: string[] = [];
    const client = new GeminiClient({
      apiKey: 'test',
      midModels: [
        { id: 'gemini-4-hydrogen', rpm: 5, rpd: 1, tpm: 250_000 },
        { id: 'gemini-helium', rpm: 5, rpd: 5, tpm: 250_000 },
      ],
      sleepFn: async () => {},
      nowFn: () => 1_000_000,
      invokeFn: async (model) => {
        called.push(model);
        if (model === 'gemini-4-hydrogen') {
          throw Object.assign(new Error('503 UNAVAILABLE'), { status: 503 });
        }
        return '{"ok":true}';
      },
    });

    const r1 = await client.generateText('mid', 'first');
    assert.equal(r1.ok && r1.model, 'gemini-helium');
    assert.deepEqual(called, [
      'gemini-4-hydrogen',
      'gemini-4-hydrogen',
      'gemini-4-hydrogen',
      'gemini-4-hydrogen',
      'gemini-helium',
    ]);

    // Subsequent call within cooldown must skip degraded gemini-4-hydrogen immediately
    const callsBeforeSecond = called.length;
    const r2 = await client.generateText('mid', 'second');
    assert.equal(r2.ok && r2.model, 'gemini-helium');
    assert.deepEqual(called.slice(callsBeforeSecond), ['gemini-helium']);
    // Failed 503 attempts must NOT mark gemini-4-hydrogen RPD exhausted
    assert.equal(client.getUsageSummary().exhaustedModels.includes('gemini-4-hydrogen'), false);
  });
});
