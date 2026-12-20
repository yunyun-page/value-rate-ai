import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FL_MODELS,
  DEFAULT_MID_MODELS,
  GeminiClient,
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
});
