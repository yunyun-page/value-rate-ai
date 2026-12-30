import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function evaluateCspDirectives(token: string | undefined): string[] {
  const env = { ...process.env };
  delete env.PUBLIC_CF_ANALYTICS_TOKEN;
  if (token !== undefined) env.PUBLIC_CF_ANALYTICS_TOKEN = token;
  const stdout = execFileSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '--eval',
      'const m = await import("./apps/web/astro.config.mjs"); console.log(JSON.stringify(m.default.security.csp.directives));',
    ],
    { cwd: process.cwd(), env, encoding: 'utf-8' }
  );
  return JSON.parse(stdout.trim()) as string[];
}

function connectSrcDirectives(directives: string[]): string[] {
  return directives.filter((d) => /^connect-src(?:\s|$)/.test(d));
}

describe('CSP consistency checks', () => {
  it('keeps connect-src self-only unless an analytics token is configured at build time', () => {
    const config = readFileSync(resolve(process.cwd(), 'apps/web/astro.config.mjs'), 'utf-8');
    assert.match(config, /connect-src 'self'/, 'astro.config.mjs must keep connect-src self');
    assert.doesNotMatch(config, /static\.cloudflareinsights\.com/, 'default CSP must not admit external origins');
    const headers = readFileSync(resolve(process.cwd(), 'apps/web/public/_headers'), 'utf-8');
    assert.match(headers, /frame-ancestors 'none'/, '_headers frame-ancestors');
  });

  it('emits exactly one connect-src and admits cloudflareinsights.com only when the token env var is non-empty', () => {
    for (const unsetValue of [undefined, '']) {
      const withoutToken = evaluateCspDirectives(unsetValue);
      const connectSrc = connectSrcDirectives(withoutToken);
      assert.equal(connectSrc.length, 1, `expected single connect-src for token=${String(unsetValue)}`);
      assert.equal(connectSrc[0], "connect-src 'self'");
      assert.ok(!withoutToken.some((d) => d.includes('cloudflareinsights.com')));
    }

    const withToken = evaluateCspDirectives('test-analytics-token');
    const connectSrc = connectSrcDirectives(withToken);
    assert.equal(connectSrc.length, 1, 'duplicate connect-src would cause browsers to ignore analytics origin');
    assert.equal(connectSrc[0], "connect-src 'self' https://cloudflareinsights.com");
  });
});
