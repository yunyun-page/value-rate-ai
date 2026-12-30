import type { AstroIntegration } from 'astro';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import subsetFont from 'subset-font';

export const PRETENDARD_CORE_PLACEHOLDER = '/_astro/__pretendard-kr-core__.woff2';
export const PRETENDARD_EXT_PLACEHOLDER = '/_astro/__pretendard-kr-ext__.woff2';
export const PRETENDARD_EXT_RANGE_PLACEHOLDER = 'U+10FFFF';

export const PRETENDARD_WEIGHT_RANGE = { min: 400, max: 700, default: 400 } as const;

/**
 * Hangul characters rendered immediately upon desktop React island hydration
 * (e.g., CompareView comparison table headers and ModelsCatalog desktop page rows)
 * that may be deferred behind mobile-first SSR markup.
 */
const HYDRATED_FIRST_PAINT_KOREAN_CHARS = '첫째십강싱웹갖양태테환매열';

/**
 * Curated safety margin of high-frequency Korean UI, pricing, date, and status syllables.
 * Included in the on-demand extended subset so newly added copy or interactive states
 * render in Pretendard Variable without inflating first-load core transfer.
 */
const CURATED_KOREAN_SAFETY_MARGIN =
  '가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허고노도로모보소오조초코토포호구누두루무부수우주추쿠투푸후그느드르므브스으즈츠크트프흐기니디리미비시이지치키티피히' +
  '개내대래매배새애재채캐태패해게네데레메베세에제체케테페헤권원월일년시분초건종명회차배약총평균최대최소이상이하미만초과무료유료할인결제구독요금플랜모델비교계산결과확인취소닫기열기검색필터정렬선택저장복사공유업데이트변경추가삭제오류경고안내성공완료진행대기주의검증출처공식문서기준단가비용성능속도품질지원제공포함제외적용해제';

export function isKoreanGlyphCodePoint(cp: number): boolean {
  return (
    (cp >= 0xac00 && cp <= 0xd7a3) || // Hangul Syllables
    (cp >= 0x1100 && cp <= 0x11ff) || // Hangul Jamo
    (cp >= 0x3130 && cp <= 0x318f) || // Hangul Compatibility Jamo
    (cp >= 0x3000 && cp <= 0x303f) || // CJK Symbols and Punctuation
    (cp >= 0xff00 && cp <= 0xffef) // Halfwidth and Fullwidth Forms (incl. ₩)
  );
}

function decodeNumericHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    });
}

/**
 * Extracts all visible Korean glyph characters from built HTML (`<body>` text,
 * excluding `<script>`, `<style>`, `<noscript>`, `<template>`, comments, and tags).
 */
export function extractVisibleKoreanCharsFromHtml(html: string): Set<string> {
  const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const target = bodyMatch ? bodyMatch[1] : html;
  const stripped = decodeNumericHtmlEntities(
    target
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  );

  const chars = new Set<string>();
  for (const ch of stripped) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined && isKoreanGlyphCodePoint(cp)) {
      chars.add(ch);
    }
  }
  return chars;
}

function collectFilesRecursive(dir: string, predicate: (name: string) => boolean, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursive(fullPath, predicate, out);
    } else if (predicate(entry.name)) {
      out.push(fullPath);
    }
  }
  return out;
}

/**
 * Scans `src/`, `shared/`, and `data/` (comments stripped) plus the curated safety margin
 * to collect Korean glyph characters used in interactive/client-only UI states and data.
 */
export function collectCodebaseKoreanChars(rootDir: string): Set<string> {
  const chars = new Set<string>();
  const dirs = [
    existsSync(join(rootDir, 'apps/web/src')) ? join(rootDir, 'apps/web/src') : join(rootDir, 'src'),
    join(rootDir, 'packages/pricing-core/src'),
    join(rootDir, 'shared'),
    join(rootDir, 'data'),
  ];

  for (const dir of dirs) {
    const files = collectFilesRecursive(dir, (name) => /\.(astro|tsx?|json)$/i.test(name));
    for (const filePath of files) {
      let text = readFileSync(filePath, 'utf8');
      if (!filePath.endsWith('.json')) {
        text = text
          .replace(/\/\*[\s\S]*?\*\//g, ' ')
          .replace(/<!--[\s\S]*?-->/g, ' ')
          .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');
      }
      for (const ch of text) {
        const cp = ch.codePointAt(0);
        if (cp !== undefined && isKoreanGlyphCodePoint(cp)) {
          chars.add(ch);
        }
      }
    }
  }

  for (const ch of CURATED_KOREAN_SAFETY_MARGIN) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined && isKoreanGlyphCodePoint(cp)) {
      chars.add(ch);
    }
  }

  return chars;
}

function resolvePretendardVariableTtf(rootDir: string): string {
  const ttfPath = resolve(rootDir, 'node_modules/pretendard/dist/public/variable/PretendardVariable.ttf');
  if (!existsSync(ttfPath)) {
    throw new Error(`Missing PretendardVariable.ttf at ${ttfPath}. Ensure "pretendard" is installed.`);
  }
  return ttfPath;
}

export async function generatePretendardWoff2(
  chars: Iterable<string>,
  rootDir: string = process.cwd()
): Promise<Buffer> {
  const sorted = [...new Set(chars)].sort((a, b) => (a.codePointAt(0) ?? 0) - (b.codePointAt(0) ?? 0));
  if (sorted.length === 0) {
    throw new Error('Cannot generate Pretendard WOFF2 subset from an empty character set.');
  }

  const ttfBuffer = readFileSync(resolvePretendardVariableTtf(rootDir));
  const subset = await subsetFont(ttfBuffer, sorted.join(''), {
    targetFormat: 'woff2',
    variationAxes: {
      wght: PRETENDARD_WEIGHT_RANGE,
    },
  });
  return Buffer.from(subset);
}

function shortContentHash(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex').slice(0, 8);
}

/**
 * Formats a set of characters into a compact CSS `unicode-range` descriptor
 * (merging consecutive code points into `U+XXXX-YYYY` ranges).
 */
export function formatUnicodeRange(chars: Iterable<string>): string {
  const codePoints = [...new Set([...chars].map((ch) => ch.codePointAt(0)).filter((cp): cp is number => cp !== undefined))].sort(
    (a, b) => a - b
  );
  if (codePoints.length === 0) return PRETENDARD_EXT_RANGE_PLACEHOLDER;

  const ranges: string[] = [];
  let start = codePoints[0];
  let prev = codePoints[0];

  for (let i = 1; i < codePoints.length; i++) {
    const cp = codePoints[i];
    if (cp === prev + 1) {
      prev = cp;
    } else {
      ranges.push(
        start === prev
          ? `U+${start.toString(16).toUpperCase()}`
          : `U+${start.toString(16).toUpperCase()}-${prev.toString(16).toUpperCase()}`
      );
      start = cp;
      prev = cp;
    }
  }
  ranges.push(
    start === prev
      ? `U+${start.toString(16).toUpperCase()}`
      : `U+${start.toString(16).toUpperCase()}-${prev.toString(16).toUpperCase()}`
  );
  return ranges.join(',');
}

export function pretendardSubsetIntegration(): AstroIntegration {
  let rootDir = process.cwd();

  return {
    name: 'valuerate-pretendard-subset',
    hooks: {
      'astro:config:setup': ({ config, updateConfig }) => {
        const configRoot = fileURLToPath(config.root);
        rootDir = existsSync(join(configRoot, 'node_modules/pretendard'))
          ? configRoot
          : resolve(configRoot, '../..');

        let devFontPromise: Promise<Buffer> | null = null;
        const getDevFont = () => {
          if (!devFontPromise) {
            devFontPromise = generatePretendardWoff2(collectCodebaseKoreanChars(rootDir), rootDir);
          }
          return devFontPromise;
        };

        updateConfig({
          vite: {
            plugins: [
              {
                name: 'vite-plugin-pretendard-subset-dev',
                configureServer(server) {
                  server.middlewares.use(async (req, res, next) => {
                    const urlPath = req.url?.split('?')[0];
                    if (
                      urlPath !== PRETENDARD_CORE_PLACEHOLDER &&
                      urlPath !== PRETENDARD_EXT_PLACEHOLDER
                    ) {
                      return next();
                    }
                    try {
                      const fontBuf = await getDevFont();
                      res.statusCode = 200;
                      res.setHeader('Content-Type', 'font/woff2');
                      res.setHeader('Cache-Control', 'no-store');
                      res.end(fontBuf);
                    } catch (err) {
                      next(err);
                    }
                  });
                },
              },
            ],
          },
        });
      },

      'astro:build:done': async ({ dir, logger }) => {
        const outDir = fileURLToPath(dir);
        const astroDir = join(outDir, '_astro');
        if (!existsSync(astroDir)) return;

        // 1. Collect all visible Korean characters rendered across all built HTML routes,
        //    plus characters rendered immediately on desktop React island hydration.
        const htmlFiles = collectFilesRecursive(outDir, (name) => name.endsWith('.html'));
        const coreChars = new Set<string>();
        for (const htmlFile of htmlFiles) {
          const html = readFileSync(htmlFile, 'utf8');
          for (const ch of extractVisibleKoreanCharsFromHtml(html)) {
            coreChars.add(ch);
          }
        }
        for (const ch of HYDRATED_FIRST_PAINT_KOREAN_CHARS) {
          const cp = ch.codePointAt(0);
          if (cp !== undefined && isKoreanGlyphCodePoint(cp)) {
            coreChars.add(ch);
          }
        }

        // 2. Collect interactive / codebase + safety-margin Korean characters not in core.
        const codebaseChars = collectCodebaseKoreanChars(rootDir);
        const extChars = new Set<string>();
        for (const ch of codebaseChars) {
          if (!coreChars.has(ch)) {
            extChars.add(ch);
          }
        }
        // Fallback guard if core somehow covers 100% of codebase + safety margin.
        if (extChars.size === 0) {
          extChars.add('가');
        }

        // 3. Build both weight-clamped (400..700) WOFF2 subsets in parallel.
        const [coreWoff2, extWoff2] = await Promise.all([
          generatePretendardWoff2(coreChars, rootDir),
          generatePretendardWoff2(extChars, rootDir),
        ]);

        const coreFilename = `pretendard-kr-core.${shortContentHash(coreWoff2)}.woff2`;
        const extFilename = `pretendard-kr-ext.${shortContentHash(extWoff2)}.woff2`;
        const coreUrl = `/_astro/${coreFilename}`;
        const extUrl = `/_astro/${extFilename}`;

        writeFileSync(join(astroDir, coreFilename), coreWoff2);
        writeFileSync(join(astroDir, extFilename), extWoff2);

        // 4. Rewrite placeholder URLs & disjoint ext unicode-range in emitted CSS,
        //    and re-hash updated CSS filenames so /_astro/* immutable caching stays content-addressed.
        const extUnicodeRange = formatUnicodeRange(extChars);
        const cssRenames = new Map<string, string>();
        for (const fileName of readdirSync(astroDir)) {
          if (!fileName.endsWith('.css')) continue;
          const filePath = join(astroDir, fileName);
          const css = readFileSync(filePath, 'utf8');
          if (
            !css.includes(PRETENDARD_CORE_PLACEHOLDER) &&
            !css.includes(PRETENDARD_EXT_PLACEHOLDER)
          ) {
            continue;
          }

          const updatedCss = css
            .replaceAll(PRETENDARD_CORE_PLACEHOLDER, coreUrl)
            .replaceAll(PRETENDARD_EXT_PLACEHOLDER, extUrl)
            .replace(/U\+10FFFF/gi, extUnicodeRange);

          const newHash = shortContentHash(updatedCss);
          const renamedFile = fileName.replace(/\.[^.]+\.css$/, `.${newHash}.css`);
          const targetFileName = renamedFile === fileName ? fileName : renamedFile;

          writeFileSync(filePath, updatedCss, 'utf8');
          if (targetFileName !== fileName) {
            renameSync(filePath, join(astroDir, targetFileName));
            cssRenames.set(`/_astro/${fileName}`, `/_astro/${targetFileName}`);
          }
        }

        // 5. Rewrite preload placeholder URLs and any re-hashed CSS hrefs in all built HTML files.
        for (const htmlFile of htmlFiles) {
          let html = readFileSync(htmlFile, 'utf8');
          let changed = false;

          if (html.includes(PRETENDARD_CORE_PLACEHOLDER)) {
            html = html.replaceAll(PRETENDARD_CORE_PLACEHOLDER, coreUrl);
            changed = true;
          }
          if (html.includes(PRETENDARD_EXT_PLACEHOLDER)) {
            html = html.replaceAll(PRETENDARD_EXT_PLACEHOLDER, extUrl);
            changed = true;
          }
          for (const [oldCssUrl, newCssUrl] of cssRenames) {
            if (html.includes(oldCssUrl)) {
              html = html.replaceAll(oldCssUrl, newCssUrl);
              changed = true;
            }
          }

          if (changed) {
            writeFileSync(htmlFile, html, 'utf8');
          }
        }

        logger.info(
          `Generated Pretendard Variable WOFF2 subsets (wght 400..700): ` +
            `${coreFilename} (${coreChars.size} glyphs, ${(coreWoff2.length / 1024).toFixed(2)} KiB), ` +
            `${extFilename} (${extChars.size} glyphs, ${(extWoff2.length / 1024).toFixed(2)} KiB)`
        );
      },
    },
  };
}
