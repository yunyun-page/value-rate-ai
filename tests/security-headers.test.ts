import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const rootDir = process.cwd();
const distDir = resolve(rootDir, 'dist');

const EXPECTED_HTML_ROUTES = [
  'index.html',
  'models/index.html',
  'plans/index.html',
  'calculator/index.html',
  'compare/index.html',
  'briefings/index.html',
];

function parseHeadersBlocks(content: string): Map<string, string[]> {
  const blocks = new Map<string, string[]>();
  let currentPath: string | null = null;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    if (!rawLine.startsWith(' ') && !rawLine.startsWith('\t')) {
      currentPath = line.trim();
      if (!blocks.has(currentPath)) {
        blocks.set(currentPath, []);
      }
    } else if (currentPath) {
      blocks.get(currentPath)!.push(line.trim());
    }
  }
  return blocks;
}

function assertSecurityHeadersConfig(content: string, label: string) {
  const blocks = parseHeadersBlocks(content);

  const catchAll = blocks.get('/*');
  assert.ok(catchAll, `${label} must define a catch-all /* header block`);
  assert.ok(
    catchAll.includes('X-Content-Type-Options: nosniff'),
    `${label} /* missing X-Content-Type-Options: nosniff`
  );
  assert.ok(
    catchAll.includes('X-Frame-Options: DENY'),
    `${label} /* missing X-Frame-Options: DENY`
  );
  assert.ok(
    catchAll.includes('Referrer-Policy: strict-origin-when-cross-origin'),
    `${label} /* missing Referrer-Policy: strict-origin-when-cross-origin`
  );
  assert.ok(
    catchAll.includes(
      'Permissions-Policy: accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()'
    ),
    `${label} /* missing Permissions-Policy`
  );
  assert.ok(
    catchAll.includes(
      "Content-Security-Policy: frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'"
    ),
    `${label} /* missing Content-Security-Policy`
  );

  // Preserve existing route-specific CORS, Content-Type, and Cache-Control blocks
  for (const route of ['/api/v1/*', '/rss.xml', '/llms.txt', '/_astro/*']) {
    assert.ok(blocks.has(route), `${label} must preserve ${route} block`);
  }

  const versionBlock = blocks.get('/version.json');
  assert.ok(versionBlock, `${label} must define /version.json block`);
  assert.ok(
    versionBlock.includes('Cache-Control: no-store, no-cache, must-revalidate'),
    `${label} /version.json must disable caching`
  );

  const rootBlock = blocks.get('/');
  assert.ok(rootBlock, `${label} must define / HTML cache revalidation block`);
  assert.ok(
    rootBlock.includes('Cache-Control: public, max-age=0, must-revalidate'),
    `${label} / must revalidate on reload`
  );
}

describe('Cloudflare Pages security headers (public/_headers)', () => {
  it('defines catch-all /* security headers while preserving API, feed, and asset rules', () => {
    const headersPath = resolve(rootDir, 'apps/web/public/_headers');
    assert.ok(existsSync(headersPath), 'public/_headers must exist');
    const content = readFileSync(headersPath, 'utf-8');
    assertSecurityHeadersConfig(content, 'public/_headers');
  });
});

describe('built security headers and Astro hash-based CSP in dist/ (when present)', () => {
  it('copies public/_headers to dist/_headers with /* security headers intact', (t) => {
    if (!existsSync(distDir)) {
      t.skip('dist/ has not been built yet (runs after npm run build)');
      return;
    }

    const distHeadersPath = resolve(distDir, '_headers');
    assert.ok(existsSync(distHeadersPath), 'dist/_headers must exist');
    const content = readFileSync(distHeadersPath, 'utf-8');
    assertSecurityHeadersConfig(content, 'dist/_headers');
  });

  it('emits matching dist/version.json buildId and vr-build-id meta tags across HTML routes', (t) => {
    if (!existsSync(distDir)) {
      t.skip('dist/ has not been built yet (runs after npm run build)');
      return;
    }

    const versionPath = resolve(distDir, 'version.json');
    assert.ok(existsSync(versionPath), 'dist/version.json must exist');
    const parsed = JSON.parse(readFileSync(versionPath, 'utf-8')) as { buildId?: string };
    assert.ok(typeof parsed.buildId === 'string' && parsed.buildId.length > 0, 'buildId must be non-empty string');
    assert.notEqual(parsed.buildId, 'dev', 'production dist/version.json must not use dev buildId');

    for (const relPath of EXPECTED_HTML_ROUTES) {
      const htmlPath = resolve(distDir, relPath);
      assert.ok(existsSync(htmlPath), `missing built HTML route dist/${relPath}`);
      const html = readFileSync(htmlPath, 'utf-8');
      const metaMatch = html.match(/<meta\s+name="vr-build-id"\s+content="([^"]+)"/i);
      assert.ok(metaMatch, `dist/${relPath} missing <meta name="vr-build-id">`);
      assert.equal(
        metaMatch[1],
        parsed.buildId,
        `dist/${relPath} vr-build-id (${metaMatch[1]}) must match dist/version.json (${parsed.buildId})`
      );
    }
  });

  it('emits Astro hash-based CSP meta tags without script unsafe-inline across all 6 HTML routes', (t) => {
    if (!existsSync(distDir)) {
      t.skip('dist/ has not been built yet (runs after npm run build)');
      return;
    }

    for (const relPath of EXPECTED_HTML_ROUTES) {
      const htmlPath = resolve(distDir, relPath);
      assert.ok(existsSync(htmlPath), `missing built HTML route dist/${relPath}`);
      const html = readFileSync(htmlPath, 'utf-8');

      const cspMatch = html.match(
        /<meta\s+http-equiv="content-security-policy"\s+content="([^"]+)"/i
      );
      assert.ok(cspMatch, `dist/${relPath} missing <meta http-equiv="content-security-policy">`);

      const cspContent = cspMatch[1];
      const directives = new Map<string, string>();
      for (const rawDirective of cspContent.split(';')) {
        const trimmed = rawDirective.trim();
        if (!trimmed) continue;
        const spaceIdx = trimmed.indexOf(' ');
        if (spaceIdx === -1) {
          directives.set(trimmed, '');
        } else {
          directives.set(trimmed.slice(0, spaceIdx), trimmed.slice(spaceIdx + 1).trim());
        }
      }

      assert.equal(directives.get('default-src'), "'self'", `${relPath} default-src`);
      assert.equal(
        directives.get('img-src'),
        "'self' https://yunyun.page data:",
        `${relPath} img-src`
      );
      assert.equal(directives.get('font-src'), "'self'", `${relPath} font-src`);
      assert.equal(
        directives.get('connect-src'),
        "'self' https://cloudflareinsights.com",
        `${relPath} connect-src`
      );
      assert.equal(directives.get('object-src'), "'none'", `${relPath} object-src`);
      assert.equal(directives.get('base-uri'), "'self'", `${relPath} base-uri`);
      assert.equal(directives.get('form-action'), "'self'", `${relPath} form-action`);

      const styleSrc = directives.get('style-src') ?? '';
      assert.ok(styleSrc.includes("'self'"), `${relPath} style-src must include 'self'`);
      assert.ok(
        styleSrc.includes("'unsafe-inline'"),
        `${relPath} style-src must include 'unsafe-inline'`
      );

      const scriptSrc = directives.get('script-src') ?? '';
      assert.ok(scriptSrc.includes("'self'"), `${relPath} script-src must include 'self'`);
      assert.ok(
        scriptSrc.includes('https://static.cloudflareinsights.com'),
        `${relPath} script-src must include https://static.cloudflareinsights.com`
      );
      assert.match(
        scriptSrc,
        /'sha(?:256|384|512)-[A-Za-z0-9+/=]+'/,
        `${relPath} script-src must include Astro SHA hashes`
      );
      assert.ok(
        !scriptSrc.includes("'unsafe-inline'"),
        `${relPath} script-src must NOT include 'unsafe-inline'`
      );
      assert.ok(
        !scriptSrc.includes("'unsafe-eval'"),
        `${relPath} script-src must NOT include 'unsafe-eval'`
      );

      // 모든 인라인 실행 스크립트는 CSP 해시로 커버되어야 한다 (인라인 이벤트 핸들러 대체 검증).
      const inlineScripts = [
        ...html.matchAll(
          /<script(?![^>]*\bsrc=)(?![^>]*type="application\/(?:ld\+)?json")[^>]*>([\s\S]*?)<\/script>/g
        ),
      ].map((m) => m[1]);
      assert.ok(inlineScripts.length > 0, `${relPath} expected at least one inline script`);
      for (const content of inlineScripts) {
        const hash = createHash('sha256').update(content).digest('base64');
        assert.ok(
          scriptSrc.includes(`'sha256-${hash}'`),
          `${relPath} inline script is not covered by the CSP hash (sha256-${hash})`
        );
      }
    }
  });
});
