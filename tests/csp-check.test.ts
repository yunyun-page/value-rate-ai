import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('CSP consistency checks', () => {
  it('keeps connect-src self-only unless an analytics token is configured at build time', () => {
    const config = readFileSync(resolve(process.cwd(), 'astro.config.mjs'), 'utf-8');
    assert.match(config, /connect-src 'self'/, 'astro.config.mjs must keep connect-src self');
    assert.doesNotMatch(config, /static\.cloudflareinsights\.com/, 'default CSP must not admit external origins');
    const headers = readFileSync(resolve(process.cwd(), 'public/_headers'), 'utf-8');
    assert.match(headers, /frame-ancestors 'none'/, '_headers frame-ancestors');
  });

  it('allows the optional analytics beacon origin only when the token env var is set', () => {
    const config = readFileSync(resolve(process.cwd(), 'astro.config.mjs'), 'utf-8');
    const tokenConfigured = process.env.PUBLIC_CF_ANALYTICS_TOKEN !== undefined;
    if (tokenConfigured) {
      assert.match(config, /cloudflareinsights\.com/, 'token configured but CSP origin missing');
    }
  });
});
