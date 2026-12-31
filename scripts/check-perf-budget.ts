import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

export interface RouteBudget {
  path: string;
  maxGzipBytes: number;
}

export interface PerfBudget {
  totalJsGzipMaxBytes: number;
  totalCssGzipMaxBytes: number;
  totalFontRawMaxBytes: number;
  routes: RouteBudget[];
}

export const DEFAULT_PERF_BUDGET: PerfBudget = {
  // Current baseline: ~152 KB gzip total JS; keep headroom while preventing regressions.
  totalJsGzipMaxBytes: 220 * 1024,
  totalCssGzipMaxBytes: 16 * 1024,
  // woff2-only fonts: ~170 KB raw total ceiling.
  totalFontRawMaxBytes: 260 * 1024,
  routes: [
    // Accommodates 90 inline per-effort AA benchmark records in #leaderboard-models for zero-fetch SSR hydration.
    { path: 'index.html', maxGzipBytes: 24 * 1024 },
    { path: 'models/index.html', maxGzipBytes: 26 * 1024 },
    { path: 'calculator/index.html', maxGzipBytes: 32 * 1024 },
    { path: 'compare/index.html', maxGzipBytes: 18 * 1024 },
    { path: 'plans/index.html', maxGzipBytes: 18 * 1024 },
    { path: 'briefings/index.html', maxGzipBytes: 14 * 1024 },
  ],
};

export interface PerfReport {
  jsGzipBytes: number;
  cssGzipBytes: number;
  fontRawBytes: number;
  routes: { path: string; gzipBytes: number; maxGzipBytes: number }[];
  violations: string[];
}

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

export function evaluatePerfBudget(
  distDir: string,
  budget: PerfBudget = DEFAULT_PERF_BUDGET
): PerfReport {
  const violations: string[] = [];
  if (!existsSync(distDir)) {
    return {
      jsGzipBytes: 0,
      cssGzipBytes: 0,
      fontRawBytes: 0,
      routes: [],
      violations: [`dist directory not found: ${distDir}`],
    };
  }
  const files = walkFiles(distDir);
  let jsGzipBytes = 0;
  let cssGzipBytes = 0;
  let fontRawBytes = 0;
  for (const file of files) {
    const rel = relative(distDir, file).split(sep).join('/');
    // API JSON and HTML are handled separately; only executable styles/scripts count in bundles.
    if (rel.startsWith('api/')) continue;
    if (file.endsWith('.js')) jsGzipBytes += gzipSync(readFileSync(file)).length;
    else if (file.endsWith('.css')) cssGzipBytes += gzipSync(readFileSync(file)).length;
    else if (/\.(woff2?|ttf|otf)$/i.test(file)) fontRawBytes += statSync(file).size;
  }
  if (jsGzipBytes > budget.totalJsGzipMaxBytes) {
    violations.push(
      `Total JS gzip ${(jsGzipBytes / 1024).toFixed(1)}KB exceeds budget ${(budget.totalJsGzipMaxBytes / 1024).toFixed(1)}KB`
    );
  }
  if (cssGzipBytes > budget.totalCssGzipMaxBytes) {
    violations.push(
      `Total CSS gzip ${(cssGzipBytes / 1024).toFixed(1)}KB exceeds budget ${(budget.totalCssGzipMaxBytes / 1024).toFixed(1)}KB`
    );
  }
  if (fontRawBytes > budget.totalFontRawMaxBytes) {
    violations.push(
      `Total font raw ${(fontRawBytes / 1024).toFixed(1)}KB exceeds budget ${(budget.totalFontRawMaxBytes / 1024).toFixed(1)}KB`
    );
  }

  const routes = budget.routes.map((routeBudget) => {
    const filePath = resolve(distDir, routeBudget.path);
    if (!existsSync(filePath)) {
      violations.push(`Missing built route ${routeBudget.path}`);
      return { path: routeBudget.path, gzipBytes: 0, maxGzipBytes: routeBudget.maxGzipBytes };
    }
    const gzipBytes = gzipSync(readFileSync(filePath)).length;
    if (gzipBytes > routeBudget.maxGzipBytes) {
      violations.push(
        `${routeBudget.path} gzip ${(gzipBytes / 1024).toFixed(1)}KB exceeds budget ${(routeBudget.maxGzipBytes / 1024).toFixed(1)}KB`
      );
    }
    return { path: routeBudget.path, gzipBytes, maxGzipBytes: routeBudget.maxGzipBytes };
  });

  return { jsGzipBytes, cssGzipBytes, fontRawBytes, routes, violations };
}

function main() {
  const distDir = resolve(process.cwd(), process.argv[2] ?? 'dist');
  const report = evaluatePerfBudget(distDir);
  console.log(
    `[perf] JS gzip ${(report.jsGzipBytes / 1024).toFixed(1)}KB · CSS gzip ${(report.cssGzipBytes / 1024).toFixed(1)}KB · fonts raw ${(report.fontRawBytes / 1024).toFixed(1)}KB`
  );
  for (const route of report.routes) {
    console.log(
      `[perf] ${route.path}: ${(route.gzipBytes / 1024).toFixed(1)}KB gzip (limit ${(route.maxGzipBytes / 1024).toFixed(0)}KB)`
    );
  }
  if (report.violations.length > 0) {
    for (const v of report.violations) console.error(`[perf][FAIL] ${v}`);
    process.exit(1);
  }
  console.log('[perf] All performance budgets passed.');
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main();
}
