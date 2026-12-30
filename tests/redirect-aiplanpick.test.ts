import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import worker, { buildRedirectLocation } from '../apps/redirect-aiplanpick/src/index.ts';

describe('aiplanpick 301 redirect worker', () => {
  it('preserves legacy AiPlanPick query parameters with HTTP 301', async () => {
    const src =
      'https://aiplanpick.yunyun.page/?tab=20&mode=balanced&metric=tasks&preset=coding-agent&cutline=0.9&billing=monthly';
    const res = await worker.fetch(new Request(src));
    assert.equal(res.status, 301);
    const location = res.headers.get('Location');
    assert.ok(location);
    const dest = new URL(location);
    assert.equal(dest.origin, 'https://valuerate-ai.yunyun.page');
    assert.equal(dest.pathname, '/plans/');
    assert.equal(dest.searchParams.get('tab'), '20');
    assert.equal(dest.searchParams.get('mode'), 'balanced');
    assert.equal(dest.searchParams.get('metric'), 'tasks');
    assert.equal(dest.searchParams.get('preset'), 'coding-agent');
    assert.equal(dest.searchParams.get('cutline'), '0.9');
    assert.equal(dest.searchParams.get('billing'), 'monthly');
  });

  it('normalizes tab=best-tier to tab=best', () => {
    const location = buildRedirectLocation('https://aiplanpick.yunyun.page/?tab=best-tier&mode=sota');
    const dest = new URL(location);
    assert.equal(dest.searchParams.get('tab'), 'best');
    assert.equal(dest.searchParams.get('mode'), 'sota');
  });
});
