import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const ROUTES = [
  'index.html',
  'plans/index.html',
  'models/index.html',
  'calculator/index.html',
  'compare/index.html',
  'briefings/index.html',
] as const;

const MAX_BASE_LAYOUT_GZIP_BYTES = 12 * 1024;
const FORBIDDEN_FONTSOURCE_SUBSETS = /(cyrillic|cyrillic-ext|greek|vietnamese|latin-ext)/i;

let outDir = '';
let viteCacheDir = '';
let astroFiles: string[] = [];

describe('font bundle and critical CSS regression checks', () => {
  before(() => {
    const cwd = process.cwd();
    outDir = mkdtempSync(join(tmpdir(), 'valuerate-font-build-'));
    viteCacheDir = mkdtempSync(join(tmpdir(), 'valuerate-font-vite-'));
    const astroBin = resolve(cwd, 'node_modules/astro/bin/astro.mjs');

    execFileSync(process.execPath, [astroBin, 'build', '--outDir', outDir], {
      cwd,
      stdio: 'pipe',
      env: {
        ...process.env,
        ASTRO_TELEMETRY_DISABLED: '1',
        ASTRO_TEST_VITE_CACHE_DIR: viteCacheDir,
      },
    });

    astroFiles = readdirSync(join(outDir, '_astro'));
  });

  after(() => {
    if (outDir) rmSync(outDir, { recursive: true, force: true });
    if (viteCacheDir) rmSync(viteCacheDir, { recursive: true, force: true });
  });

  it('keeps BaseLayout CSS under 12 KiB gzipped with 7 Latin @font-face rules and 0 Pretendard rules', () => {
    const baseCssFile = astroFiles.find((file) => /^BaseLayout\..*\.css$/.test(file));
    assert.ok(baseCssFile, 'Expected BaseLayout.*.css in build output');

    const raw = readFileSync(join(outDir, '_astro', baseCssFile));
    const gzipped = gzipSync(raw);
    assert.ok(
      gzipped.length < MAX_BASE_LAYOUT_GZIP_BYTES,
      `Expected ${baseCssFile} gzip size (${gzipped.length} bytes) to be under ${MAX_BASE_LAYOUT_GZIP_BYTES} bytes`
    );

    const cssText = raw.toString('utf8');
    const fontFaceBlocks = [...cssText.matchAll(/@font-face\{[^}]*\}/g)].map((m) => m[0]);
    assert.equal(fontFaceBlocks.length, 7, `Expected 7 Latin @font-face rules, found ${fontFaceBlocks.length}`);

    const pretendardRules = fontFaceBlocks.filter((block) => /Pretendard/i.test(block));
    assert.equal(pretendardRules.length, 0, 'BaseLayout CSS must not contain Pretendard @font-face rules');

    const plusJakartaRules = fontFaceBlocks.filter((block) => /Plus Jakarta Sans/i.test(block));
    const jetbrainsRules = fontFaceBlocks.filter((block) => /JetBrains Mono/i.test(block));
    assert.equal(plusJakartaRules.length, 4, 'Expected 4 Plus Jakarta Sans Latin weights (400/500/600/700)');
    assert.equal(jetbrainsRules.length, 3, 'Expected 3 JetBrains Mono Latin weights (400/500/600)');

    for (const block of fontFaceBlocks) {
      assert.doesNotMatch(block, FORBIDDEN_FONTSOURCE_SUBSETS, `Unexpected non-Latin subset in ${block}`);
    }
  });

  it('emits zero non-Latin Fontsource font files in _astro/', () => {
    const nonLatinFiles = astroFiles.filter(
      (file) =>
        /(plus-jakarta-sans|jetbrains-mono)/i.test(file) && FORBIDDEN_FONTSOURCE_SUBSETS.test(file)
    );
    assert.deepEqual(nonLatinFiles, [], `Unexpected non-Latin Fontsource files: ${nonLatinFiles.join(', ')}`);
  });

  it('emits Pretendard dynamic-subset CSS separately with all 92 resolvable .woff2 chunks', () => {
    const pretendardCssFile = astroFiles.find((file) => /pretendard.*\.css$/i.test(file));
    assert.ok(pretendardCssFile, 'Expected separate Pretendard dynamic-subset CSS file in _astro/');

    const cssText = readFileSync(join(outDir, '_astro', pretendardCssFile), 'utf8');
    const fontFaceBlocks = [...cssText.matchAll(/@font-face\{[^}]*\}/g)].map((m) => m[0]);
    assert.equal(fontFaceBlocks.length, 92, `Expected 92 Pretendard @font-face rules, found ${fontFaceBlocks.length}`);

    const urls = [...cssText.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1].replace(/^['"]|['"]$/g, ''));
    assert.equal(urls.length, 92, `Expected 92 Pretendard font URLs, found ${urls.length}`);

    for (const assetUrl of urls) {
      assert.match(assetUrl, /^\/_astro\/PretendardVariable\.subset\.\d+\.[^/]+\.woff2$/);
      const diskPath = join(outDir, assetUrl.replace(/^\//, ''));
      assert.equal(existsSync(diskPath), true, `Missing Pretendard font chunk: ${assetUrl}`);
    }
  });

  it('wires async Pretendard preload without inline handlers, noscript fallback, and 4 Latin woff2 preloads on all 6 routes', () => {
    const pretendardCssFile = astroFiles.find((file) => /pretendard.*\.css$/i.test(file));
    assert.ok(pretendardCssFile, 'Expected separate Pretendard CSS asset');
    const pretendardHref = `/_astro/${pretendardCssFile}`;

    for (const route of ROUTES) {
      const html = readFileSync(join(outDir, route), 'utf8');

      assert.match(
        html,
        new RegExp(
          `<link\\s+rel="preload"\\s+href="${pretendardHref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s+as="style"\\s+data-pretendard-preload>`
        ),
        `${route}: missing async Pretendard preload link`
      );

      // CSP 해시 모드와 충돌하는 인라인 이벤트 핸들러가 없어야 한다
      assert.doesNotMatch(html, /\sonload=/, `${route}: inline onload handler must not remain`);

      assert.match(
        html,
        new RegExp(
          `<noscript><link\\s+rel="stylesheet"\\s+href="${pretendardHref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"></noscript>`
        ),
        `${route}: missing <noscript> Pretendard stylesheet fallback`
      );

      const fontPreloadMatches = [
        ...html.matchAll(/<link\s+rel="preload"\s+href="([^"]+\.woff2)"\s+as="font"\s+type="font\/woff2"\s+crossorigin>/g),
      ];
      assert.equal(fontPreloadMatches.length, 4, `${route}: expected 4 Latin .woff2 preload links`);
      for (const [, href] of fontPreloadMatches) {
        const diskPath = join(outDir, href.replace(/^\//, ''));
        assert.equal(existsSync(diskPath), true, `${route}: missing preloaded Latin font ${href}`);
      }
    }

    const homeHtml = readFileSync(join(outDir, 'index.html'), 'utf8');
    assert.match(
      homeHtml,
      /data-pretendard-preload[\s\S]{0,200}?createElement\([`']link[`']\)/,
      'Expected Astro-hashed inline script that promotes the Pretendard preload to a stylesheet'
    );
  });

  it('configures immutable cache headers for /_astro/* in public/_headers', () => {
    const headers = readFileSync(resolve(process.cwd(), 'public/_headers'), 'utf8');
    assert.match(headers, /\/_astro\/\*\r?\n\s+Cache-Control:\s*public,\s*max-age=31536000,\s*immutable/);
  });
});
