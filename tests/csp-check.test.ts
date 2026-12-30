import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function evaluateCspConfig(): {
  directives: string[];
  scriptResources: string[];
} {
  const stdout = execFileSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '--eval',
      'const m = await import("./apps/web/astro.config.mjs"); const csp = m.default.security.csp; console.log(JSON.stringify({ directives: csp.directives, scriptResources: csp.scriptDirective?.resources ?? [] }));',
    ],
    { cwd: process.cwd(), encoding: 'utf-8' }
  );
  return JSON.parse(stdout.trim()) as {
    directives: string[];
    scriptResources: string[];
  };
}

function connectSrcDirectives(directives: string[]): string[] {
  return directives.filter((d) => /^connect-src(?:\s|$)/.test(d));
}

describe('CSP consistency checks', () => {
  it('allows Cloudflare Web Analytics without weakening script-src hash-based CSP', () => {
    const config = readFileSync(resolve(process.cwd(), 'apps/web/astro.config.mjs'), 'utf-8');
    assert.match(config, /connect-src 'self' https:\/\/cloudflareinsights\.com/, 'astro.config.mjs must allow Cloudflare Insights beacon endpoint');
    assert.match(config, /https:\/\/static\.cloudflareinsights\.com/, 'astro.config.mjs must allow Cloudflare Insights script origin');
    const headers = readFileSync(resolve(process.cwd(), 'apps/web/public/_headers'), 'utf-8');
    assert.match(headers, /frame-ancestors 'none'/, '_headers frame-ancestors');
  });

  it('emits exactly one connect-src and keeps scriptDirective free of unsafe-inline/unsafe-eval', () => {
    const { directives, scriptResources } = evaluateCspConfig();
    const connectSrc = connectSrcDirectives(directives);
    assert.equal(connectSrc.length, 1, 'duplicate connect-src would cause browsers to ignore analytics origin');
    assert.equal(connectSrc[0], "connect-src 'self' https://cloudflareinsights.com");

    assert.ok(scriptResources.includes("'self'"), "scriptDirective must include 'self'");
    assert.ok(
      scriptResources.includes('https://static.cloudflareinsights.com'),
      'scriptDirective must include https://static.cloudflareinsights.com'
    );
    assert.ok(
      !scriptResources.includes("'unsafe-inline'"),
      "scriptDirective must NOT include 'unsafe-inline'"
    );
    assert.ok(
      !scriptResources.includes("'unsafe-eval'"),
      "scriptDirective must NOT include 'unsafe-eval'"
    );
  });
});
