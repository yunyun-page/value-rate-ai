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

  it('distributes 11 mid-tier calls across sibling models with zero rate-limit sleep and uses full 20 RPM pool', async () => {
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
        return '{"ok":true}';
      },
    });

    for (let i = 0; i < 11; i++) {
      const res = await client.generateText('mid', `audit prompt ${i}`);
      assert.equal(res.ok, true);
    }

    assert.deepEqual(sleeps, []);
    assert.deepEqual(called, [
      'gemini-4-hydrogen',
      'gemini-4-hydrogen',
      'gemini-4-hydrogen',
      'gemini-4-hydrogen',
      'gemini-4-hydrogen',
      'gemini-helium',
      'gemini-helium',
      'gemini-helium',
      'gemini-helium',
      'gemini-helium',
      'gemini-3.8-flash',
    ]);

    // Continue up to 20 calls within the same 60s window — all 4 models should be used with 0 sleep
    for (let i = 11; i < 20; i++) {
      const res = await client.generateText('mid', `audit prompt ${i}`);
      assert.equal(res.ok, true);
    }

    assert.deepEqual(sleeps, []);
    const summary = client.getUsageSummary();
    assert.equal(summary.midCalls, 20);
    for (const spec of DEFAULT_MID_MODELS) {
      assert.equal(summary.byModel[spec.id], 5);
    }
  });

  it('sleeps on the earliest window reset across the pool when all eligible models are saturated', async () => {
    let now = 1_000_000;
    const sleeps: number[] = [];
    const called: string[] = [];
    const client = new GeminiClient({
      apiKey: 'test',
      midModels: [
        { id: 'model-a', rpm: 1, rpd: 20, tpm: 250_000 },
        { id: 'model-b', rpm: 1, rpd: 20, tpm: 250_000 },
      ],
      nowFn: () => now,
      sleepFn: async (ms) => {
        sleeps.push(ms);
        now += ms;
      },
      invokeFn: async (model) => {
        called.push(model);
        return '{"ok":true}';
      },
    });

    // t=1_000_000 -> model-a
    const r1 = await client.generateText('mid', 'p1');
    assert.equal(r1.ok && r1.model, 'model-a');

    // t=1_010_000 -> model-b (model-a is still saturated)
    now = 1_010_000;
    const r2 = await client.generateText('mid', 'p2');
    assert.equal(r2.ok && r2.model, 'model-b');

    // t=1_065_000 -> model-a window reset, model-b still active until 1_070_250
    now = 1_065_000;
    const r3 = await client.generateText('mid', 'p3');
    assert.equal(r3.ok && r3.model, 'model-a');

    // t=1_066_000 -> both saturated; model-b resets in 4_250ms while model-a resets in 59_250ms
    now = 1_066_000;
    const r4 = await client.generateText('mid', 'p4');
    assert.equal(r4.ok && r4.model, 'model-b');
    assert.deepEqual(sleeps, [4_250]);
    assert.deepEqual(called, ['model-a', 'model-b', 'model-a', 'model-b']);
  });

  it('enforces 5 RPM under 8 parallel callers via synchronous slot reservation', async () => {
    let now = 1_000_000;
    const dispatchTimes: number[] = [];
    const sleeps: number[] = [];
    const pendingTimers: { wakeAt: number; resolve: () => void }[] = [];

    const flushTimers = async (): Promise<void> => {
      while (pendingTimers.length > 0) {
        pendingTimers.sort((a, b) => a.wakeAt - b.wakeAt);
        const nextWake = pendingTimers[0].wakeAt;
        if (nextWake > now) {
          now = nextWake;
        }
        const ready: (() => void)[] = [];
        while (pendingTimers.length > 0 && pendingTimers[0].wakeAt <= now) {
          ready.push(pendingTimers.shift()!.resolve);
        }
        for (const resolve of ready) {
          resolve();
        }
        // Let resumed callers run until they either finish or schedule another sleep
        await new Promise((r) => setImmediate(r));
      }
    };

    const client = new GeminiClient({
      apiKey: 'test',
      midModels: [{ id: 'gemini-4-hydrogen', rpm: 5, rpd: 20, tpm: 250_000 }],
      nowFn: () => now,
      sleepFn: (ms) => {
        sleeps.push(ms);
        return new Promise<void>((resolve) => {
          pendingTimers.push({ wakeAt: now + ms, resolve });
        });
      },
      invokeFn: async () => {
        dispatchTimes.push(now);
        await Promise.resolve();
        return '{"ok":true}';
      },
    });

    const requests = Promise.all(
      Array.from({ length: 8 }, (_, i) => client.generateText('mid', `parallel-${i}`))
    );
    await new Promise((r) => setImmediate(r));
    await flushTimers();
    const results = await requests;

    assert.equal(results.length, 8);
    assert.ok(results.every((r) => r.ok));
    assert.equal(dispatchTimes.length, 8);
    assert.equal(sleeps.length, 3);

    // Every 60-second sliding window must contain at most 5 dispatches
    for (const start of dispatchTimes) {
      const countInWindow = dispatchTimes.filter((t) => t >= start && t < start + 60_000).length;
      assert.ok(countInWindow <= 5, `Expected <= 5 dispatches in 60s window from ${start}, got ${countInWindow}`);
    }
    assert.equal(dispatchTimes.filter((t) => t === 1_000_000).length, 5);
    assert.equal(dispatchTimes.filter((t) => t === 1_060_250).length, 3);
  });

  it('routes to sibling model immediately when first model is TPM-saturated', async () => {
    const called: string[] = [];
    const sleeps: number[] = [];
    const client = new GeminiClient({
      apiKey: 'test',
      midModels: [
        { id: 'model-a', rpm: 5, rpd: 20, tpm: 100 },
        { id: 'model-b', rpm: 5, rpd: 20, tpm: 100 },
      ],
      nowFn: () => 1_000_000,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
      invokeFn: async (model) => {
        called.push(model);
        return '{"ok":true}';
      },
    });

    const prompt = 'x'.repeat(210); // ~60 tokens; two prompts would exceed 100 TPM
    const r1 = await client.generateText('mid', prompt);
    const r2 = await client.generateText('mid', prompt);
    assert.equal(r1.ok && r1.model, 'model-a');
    assert.equal(r2.ok && r2.model, 'model-b');
    assert.deepEqual(called, ['model-a', 'model-b']);
    assert.deepEqual(sleeps, []);
  });

  it('rolls back reserved window slot and falls back when RPD is reached before retry invoke', async () => {
    let now = 1_000_000;
    const called: string[] = [];
    let releaseRetrySleep!: () => void;
    let modelACalls = 0;

    const client = new GeminiClient({
      apiKey: 'test',
      midModels: [
        { id: 'model-a', rpm: 5, rpd: 1, tpm: 250_000 },
        { id: 'model-b', rpm: 5, rpd: 5, tpm: 250_000 },
      ],
      maxRetries: 1,
      retryDelayMs: 1_000,
      nowFn: () => now,
      sleepFn: async (ms) => {
        now += ms;
        await new Promise<void>((resolve) => {
          releaseRetrySleep = resolve;
        });
      },
      invokeFn: async (model) => {
        called.push(model);
        if (model === 'model-a') {
          modelACalls++;
          if (modelACalls === 1) {
            throw Object.assign(new Error('503 UNAVAILABLE'), { status: 503 });
          }
        }
        return '{"ok":true}';
      },
    });

    // Caller 1 hits transient 503 on model-a and pauses in retryDelayMs
    const req1 = client.generateText('mid', 'req1');
    await new Promise((r) => setImmediate(r));

    // Caller 2 succeeds on model-a, consuming its single RPD allowance
    const res2 = await client.generateText('mid', 'req2');
    assert.equal(res2.ok && res2.model, 'model-a');

    // Resume Caller 1 — it must detect model-a RPD exhaustion before invoke and fall back to model-b
    releaseRetrySleep();
    const res1 = await req1;
    assert.equal(res1.ok && res1.model, 'model-b');
    assert.deepEqual(called, ['model-a', 'model-a', 'model-b']);
  });

  it('enforces RPM limits strictly across concurrent calls without bypassing window accounting', async () => {
    let now = 1_000_000;
    const sleeps: number[] = [];
    const callTimestamps: number[] = [];
    const client = new GeminiClient({
      apiKey: 'test',
      flModels: [{ id: 'gemini-3.5-flash-lite', rpm: 2, rpd: 50, tpm: 250_000 }],
      nowFn: () => now,
      sleepFn: async (ms) => {
        sleeps.push(ms);
        now += ms;
      },
      invokeFn: async () => {
        callTimestamps.push(now);
        await new Promise((r) => setTimeout(r, 10));
        return '{"ok":true}';
      },
    });

    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) => client.generateText('fl', `prompt-${i}`))
    );
    assert.ok(results.every((r) => r.ok));
    assert.equal(callTimestamps.length, 5);
    // Verify no 60s sliding window ever contains more than 2 calls
    for (const ts of callTimestamps) {
      const inWindow = callTimestamps.filter((t) => t >= ts && t < ts + 60_000).length;
      assert.ok(inWindow <= 2, `Expected <=2 calls in 60s window starting at ${ts}, got ${inWindow}`);
    }
    assert.ok(sleeps.length >= 2, `Expected at least 2 RPM window sleeps, got ${sleeps.length}`);
  });

  it('enforces TPM limits strictly across concurrent calls', async () => {
    let now = 2_000_000;
    const sleeps: number[] = [];
    const callTimestamps: number[] = [];
    // Each prompt is 1400 chars => ~400 tokens; with tpm=900, at most 2 fit in one 60s window
    const prompt = 'a'.repeat(1400);
    const client = new GeminiClient({
      apiKey: 'test',
      flModels: [{ id: 'gemini-3.5-flash-lite', rpm: 15, rpd: 50, tpm: 900 }],
      nowFn: () => now,
      sleepFn: async (ms) => {
        sleeps.push(ms);
        now += ms;
      },
      invokeFn: async () => {
        callTimestamps.push(now);
        await new Promise((r) => setTimeout(r, 10));
        return '{"ok":true}';
      },
    });

    const results = await Promise.all([
      client.generateText('fl', prompt),
      client.generateText('fl', prompt),
      client.generateText('fl', prompt),
    ]);
    assert.ok(results.every((r) => r.ok));
    assert.equal(callTimestamps.length, 3);
    assert.ok(sleeps.length >= 1, 'Expected at least 1 TPM window sleep');
    const firstWindowCalls = callTimestamps.filter((t) => t < 2_000_000 + 60_000).length;
    assert.equal(firstWindowCalls, 2);
  });

  it('enforces RPD limits strictly across concurrent calls and falls back to next model', async () => {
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
        await new Promise((r) => setTimeout(r, 15));
        return '{"ok":true}';
      },
    });

    const results = await Promise.all([
      client.generateText('mid', 'one'),
      client.generateText('mid', 'two'),
      client.generateText('mid', 'three'),
    ]);
    assert.ok(results.every((r) => r.ok));
    const hydrogenCalls = called.filter((m) => m === 'gemini-4-hydrogen').length;
    const heliumCalls = called.filter((m) => m === 'gemini-helium').length;
    assert.equal(hydrogenCalls, 1, `Expected hydrogen RPD=1 to cap at 1 call, got ${hydrogenCalls}`);
    assert.equal(heliumCalls, 2, `Expected helium RPD=2 to handle remaining 2 calls, got ${heliumCalls}`);
  });
});
