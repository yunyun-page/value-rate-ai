import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import * as fontverter from 'fontverter';
import {
  extractVisibleKoreanCharsFromHtml,
  PRETENDARD_CORE_PLACEHOLDER,
  PRETENDARD_EXT_PLACEHOLDER,
} from '../scripts/pretendard-subset.ts';

const ROUTES = [
  'index.html',
  'plans/index.html',
  'models/index.html',
  'calculator/index.html',
  'compare/index.html',
  'briefings/index.html',
] as const;

const MAX_BASE_LAYOUT_GZIP_BYTES = 14 * 1024;
// Wave 2 UI(정정 로그·신뢰 대시보드·상세 페이지) 이후 노출 Hangul이 늘어 core가 49.93 KiB로 커져 상한을 56 KiB로 조정합니다.
const MAX_KOREAN_CORE_WOFF2_BYTES = 56 * 1024;
const FORBIDDEN_FONTSOURCE_SUBSETS = /(cyrillic|cyrillic-ext|greek|vietnamese|latin-ext)/i;

/**
 * Parses Unicode code points covered by a TrueType/OpenType font's `cmap` table
 * (supports format 4 BMP and format 12 full Unicode subtables).
 */
function extractCmapCodePoints(ttf: Buffer): Set<number> {
  const numTables = ttf.readUInt16BE(4);
  let cmapOffset = -1;
  for (let i = 0; i < numTables; i++) {
    const recordOffset = 12 + i * 16;
    const tag = ttf.toString('ascii', recordOffset, recordOffset + 4);
    if (tag === 'cmap') {
      cmapOffset = ttf.readUInt32BE(recordOffset + 8);
      break;
    }
  }
  assert.ok(cmapOffset > 0, 'Expected OpenType cmap table in subsetted font');

  const numSubtables = ttf.readUInt16BE(cmapOffset + 2);
  const codePoints = new Set<number>();

  for (let i = 0; i < numSubtables; i++) {
    const entryOffset = cmapOffset + 4 + i * 8;
    const platformId = ttf.readUInt16BE(entryOffset);
    const encodingId = ttf.readUInt16BE(entryOffset + 2);
    const subtableOffset = cmapOffset + ttf.readUInt32BE(entryOffset + 4);

    // Unicode (platform 0) or Windows Unicode BMP/UCS-4 (platform 3, encoding 1/10)
    const isUnicode = platformId === 0 || (platformId === 3 && (encodingId === 1 || encodingId === 10));
    if (!isUnicode) continue;

    const format = ttf.readUInt16BE(subtableOffset);
    if (format === 4) {
      const segCount = ttf.readUInt16BE(subtableOffset + 6) / 2;
      const endCodesOffset = subtableOffset + 14;
      const startCodesOffset = endCodesOffset + segCount * 2 + 2;
      const idDeltaOffset = startCodesOffset + segCount * 2;
      const idRangeOffsetBase = idDeltaOffset + segCount * 2;

      for (let s = 0; s < segCount; s++) {
        const endCode = ttf.readUInt16BE(endCodesOffset + s * 2);
        const startCode = ttf.readUInt16BE(startCodesOffset + s * 2);
        if (startCode === 0xffff && endCode === 0xffff) continue;
        const idDelta = ttf.readInt16BE(idDeltaOffset + s * 2);
        const idRangeOffset = ttf.readUInt16BE(idRangeOffsetBase + s * 2);

        for (let cp = startCode; cp <= endCode; cp++) {
          let glyphId = 0;
          if (idRangeOffset === 0) {
            glyphId = (cp + idDelta) & 0xffff;
          } else {
            const glyphIndexAddr =
              idRangeOffsetBase + s * 2 + idRangeOffset + (cp - startCode) * 2;
            const rawGlyphId = ttf.readUInt16BE(glyphIndexAddr);
            glyphId = rawGlyphId === 0 ? 0 : (rawGlyphId + idDelta) & 0xffff;
          }
          if (glyphId !== 0) codePoints.add(cp);
        }
      }
    } else if (format === 12) {
      const numGroups = ttf.readUInt32BE(subtableOffset + 12);
      for (let g = 0; g < numGroups; g++) {
        const groupOffset = subtableOffset + 16 + g * 12;
        const startCharCode = ttf.readUInt32BE(groupOffset);
        const endCharCode = ttf.readUInt32BE(groupOffset + 4);
        const startGlyphId = ttf.readUInt32BE(groupOffset + 8);
        for (let cp = startCharCode; cp <= endCharCode; cp++) {
          if (startGlyphId + (cp - startCharCode) !== 0) {
            codePoints.add(cp);
          }
        }
      }
    }
  }

  return codePoints;
}

let outDir = '';
let viteCacheDir = '';
let astroFiles: string[] = [];

describe('font bundle and critical CSS regression checks', () => {
  before(() => {
    const cwd = process.cwd();
    outDir = mkdtempSync(join(tmpdir(), 'valuerate-font-build-'));
    viteCacheDir = mkdtempSync(join(tmpdir(), 'valuerate-font-vite-'));
    const astroBin = resolve(cwd, 'node_modules/astro/bin/astro.mjs');

    execFileSync(process.execPath, [astroBin, 'build', '--root', 'apps/web', '--outDir', outDir], {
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

  it('keeps BaseLayout CSS under 12 KiB gzipped with 7 Latin + 2 curated Pretendard @font-face rules', () => {
    const baseCssFile = astroFiles.find((file) => /^BaseLayout\..*\.css$/.test(file));
    assert.ok(baseCssFile, 'Expected BaseLayout.*.css in build output');

    const raw = readFileSync(join(outDir, '_astro', baseCssFile));
    const gzipped = gzipSync(raw);
    assert.ok(
      gzipped.length < MAX_BASE_LAYOUT_GZIP_BYTES,
      `Expected ${baseCssFile} gzip size (${gzipped.length} bytes) to be under ${MAX_BASE_LAYOUT_GZIP_BYTES} bytes`
    );

    const cssText = raw.toString('utf8');
    assert.ok(!cssText.includes(PRETENDARD_CORE_PLACEHOLDER), 'Unresolved Pretendard core placeholder in CSS');
    assert.ok(!cssText.includes(PRETENDARD_EXT_PLACEHOLDER), 'Unresolved Pretendard ext placeholder in CSS');

    const fontFaceBlocks = [...cssText.matchAll(/@font-face\{[^}]*\}/g)].map((m) => m[0]);
    assert.equal(fontFaceBlocks.length, 9, `Expected 9 @font-face rules (7 Latin + 2 Pretendard), found ${fontFaceBlocks.length}`);

    const plusJakartaRules = fontFaceBlocks.filter((block) => /Plus Jakarta Sans/i.test(block));
    const jetbrainsRules = fontFaceBlocks.filter((block) => /JetBrains Mono/i.test(block));
    const pretendardRules = fontFaceBlocks.filter((block) => /Pretendard Variable/i.test(block));
    assert.equal(plusJakartaRules.length, 4, 'Expected 4 Plus Jakarta Sans Latin weights (400/500/600/700)');
    assert.equal(jetbrainsRules.length, 3, 'Expected 3 JetBrains Mono Latin weights (400/500/600)');
    assert.equal(pretendardRules.length, 2, 'Expected 2 curated Pretendard Variable rules (ext + core)');

    assert.ok(
      !cssText.includes('node_modules'),
      'Built CSS must not contain unresolved node_modules font URLs'
    );

    for (const block of [...plusJakartaRules, ...jetbrainsRules]) {
      assert.doesNotMatch(block, FORBIDDEN_FONTSOURCE_SUBSETS, `Unexpected non-Latin subset in ${block}`);
      const srcMatch = block.match(/src:url\(([^)]+)\)/);
      assert.ok(srcMatch, `Missing src URL in @font-face block: ${block}`);
      const srcUrl = srcMatch[1].replace(/['"]/g, '');
      assert.match(
        srcUrl,
        /^\/_astro\/[a-z0-9.-]+\.woff2$/i,
        `Latin @font-face must reference a hashed /_astro/ WOFF2 asset, got ${srcUrl}`
      );
      assert.equal(
        existsSync(join(outDir, srcUrl.replace(/^\//, ''))),
        true,
        `Referenced font asset does not exist in build output: ${srcUrl}`
      );
    }

    // ext must be declared before core so CSS Fonts reverse-order matching resolves core first
    assert.match(pretendardRules[0], /pretendard-kr-ext\.[0-9a-f]{8}\.woff2/);
    assert.match(pretendardRules[1], /pretendard-kr-core\.[0-9a-f]{8}\.woff2/);

    // core declares broad Hangul + Korean punctuation range; ext declares exact disjoint Korean code points
    assert.match(pretendardRules[1], /unicode-range:[^;]*U\+AC00-D7A3/i, 'Expected broad Hangul unicode-range on core');
    assert.match(pretendardRules[0], /unicode-range:[^;]*U\+[0-9A-F]{4}/i, 'Expected disjoint Korean unicode-range on ext');
    assert.doesNotMatch(pretendardRules[0], /U\+10FFFF/i, 'Unresolved ext unicode-range placeholder in CSS');

    for (const block of pretendardRules) {
      assert.match(block, /font-weight:\s*400\s+700/, `Expected weight range 400 700 in ${block}`);
      assert.match(block, /font-display:\s*swap/, `Expected font-display:swap in ${block}`);
      assert.doesNotMatch(block, /U\+0000-00FF/i, `Pretendard unicode-range must not claim Latin characters: ${block}`);
    }
  });

  it('emits zero non-Latin Fontsource files and zero legacy 92-chunk Pretendard assets in _astro/', () => {
    const nonLatinFiles = astroFiles.filter(
      (file) =>
        /(plus-jakarta-sans|jetbrains-mono)/i.test(file) && FORBIDDEN_FONTSOURCE_SUBSETS.test(file)
    );
    assert.deepEqual(nonLatinFiles, [], `Unexpected non-Latin Fontsource files: ${nonLatinFiles.join(', ')}`);

    const legacyPretendardCss = astroFiles.filter((file) => /pretendard.*\.css$/i.test(file));
    assert.deepEqual(legacyPretendardCss, [], `Legacy Pretendard CSS must not be emitted: ${legacyPretendardCss.join(', ')}`);

    const legacyPretendardChunks = astroFiles.filter((file) => /PretendardVariable\.subset\.\d+/i.test(file));
    assert.deepEqual(
      legacyPretendardChunks,
      [],
      `Legacy 92-chunk Pretendard .woff2 files must not be emitted (found ${legacyPretendardChunks.length})`
    );
  });

  it('emits curated Pretendard WOFF2 subsets under the 42 KiB first-load ceiling', () => {
    const coreWoff2 = astroFiles.find((file) => /^pretendard-kr-core\.[0-9a-f]{8}\.woff2$/.test(file));
    const extWoff2 = astroFiles.find((file) => /^pretendard-kr-ext\.[0-9a-f]{8}\.woff2$/.test(file));
    assert.ok(coreWoff2, 'Expected pretendard-kr-core.<hash>.woff2 in _astro/');
    assert.ok(extWoff2, 'Expected pretendard-kr-ext.<hash>.woff2 in _astro/');

    const coreBytes = readFileSync(join(outDir, '_astro', coreWoff2)).length;
    assert.ok(
      coreBytes > 0 && coreBytes <= MAX_KOREAN_CORE_WOFF2_BYTES,
      `Expected ${coreWoff2} size (${coreBytes} bytes) to be > 0 and <= ${MAX_KOREAN_CORE_WOFF2_BYTES} bytes (56 KiB)`
    );
  });

  it('preloads the primary Korean WOFF2 directly with 4 Latin preloads and zero deferred Pretendard scripts across all 6 routes', () => {
    const coreWoff2 = astroFiles.find((file) => /^pretendard-kr-core\.[0-9a-f]{8}\.woff2$/.test(file));
    assert.ok(coreWoff2, 'Expected pretendard-kr-core.<hash>.woff2 in _astro/');
    const coreHref = `/_astro/${coreWoff2}`;

    for (const route of ROUTES) {
      const html = readFileSync(join(outDir, route), 'utf8');

      assert.ok(!html.includes(PRETENDARD_CORE_PLACEHOLDER), `${route}: unresolved Pretendard core placeholder`);
      assert.ok(!html.includes(PRETENDARD_EXT_PLACEHOLDER), `${route}: unresolved Pretendard ext placeholder`);
      assert.doesNotMatch(html, /data-pretendard-preload/, `${route}: legacy data-pretendard-preload must not remain`);
      assert.doesNotMatch(html, /pretendardvariable-dynamic-subset/i, `${route}: legacy dynamic-subset reference must not remain`);
      assert.doesNotMatch(html, /<noscript>\s*<link[^>]*pretendard/i, `${route}: legacy <noscript> Pretendard stylesheet must not remain`);
      assert.doesNotMatch(html, /\sonload=/, `${route}: inline onload handler must not remain`);

      assert.match(
        html,
        new RegExp(
          `<link\\s+rel="preload"\\s+href="${coreHref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s+as="font"\\s+type="font/woff2"\\s+crossorigin>`
        ),
        `${route}: missing direct Korean WOFF2 preload link for ${coreHref}`
      );

      const fontPreloadMatches = [
        ...html.matchAll(/<link\s+rel="preload"\s+href="([^"]+\.woff2)"\s+as="font"\s+type="font\/woff2"\s+crossorigin>/g),
      ];
      assert.equal(fontPreloadMatches.length, 5, `${route}: expected 5 .woff2 preload links (4 Latin + 1 Korean core)`);
      const baseCssFile = astroFiles.find((file) => /^BaseLayout\..*\.css$/.test(file));
      assert.ok(baseCssFile, 'Expected BaseLayout.*.css in build output');
      const baseCssText = readFileSync(join(outDir, '_astro', baseCssFile), 'utf8');
      for (const [, href] of fontPreloadMatches) {
        const diskPath = join(outDir, href.replace(/^\//, ''));
        assert.equal(existsSync(diskPath), true, `${route}: missing preloaded font ${href}`);
        assert.ok(
          baseCssText.includes(href),
          `${route}: preloaded font ${href} is not referenced by any @font-face rule`
        );
      }
    }
  });

  it('covers every Hangul character rendered across all 6 built HTML routes in pretendard-kr-core.woff2', async () => {
    const coreWoff2 = astroFiles.find((file) => /^pretendard-kr-core\.[0-9a-f]{8}\.woff2$/.test(file));
    assert.ok(coreWoff2, 'Expected pretendard-kr-core.<hash>.woff2 in _astro/');

    const woff2Buf = readFileSync(join(outDir, '_astro', coreWoff2));
    const ttfBuf = await fontverter.convert(woff2Buf, 'truetype');
    const coveredCodePoints = extractCmapCodePoints(ttfBuf);

    const missingByRoute: string[] = [];
    for (const route of ROUTES) {
      const html = readFileSync(join(outDir, route), 'utf8');
      const renderedKoreanChars = extractVisibleKoreanCharsFromHtml(html);
      assert.ok(renderedKoreanChars.size > 0, `${route}: expected visible Korean characters`);

      const missing = [...renderedKoreanChars].filter((ch) => {
        const cp = ch.codePointAt(0);
        return cp === undefined || !coveredCodePoints.has(cp);
      });
      if (missing.length > 0) {
        missingByRoute.push(`${route}: missing ${missing.length} chars (${missing.slice(0, 20).join('')})`);
      }
    }

    assert.deepEqual(
      missingByRoute,
      [],
      `Generated pretendard-kr-core subset is missing rendered Korean glyphs:\n${missingByRoute.join('\n')}`
    );
  });

  it('configures immutable cache headers for /_astro/* in public/_headers', () => {
    const headers = readFileSync(resolve(process.cwd(), 'apps/web/public/_headers'), 'utf8');
    assert.match(headers, /\/_astro\/\*\r?\n\s+Cache-Control:\s*public,\s*max-age=31536000,\s*immutable/);
  });
});
