#!/usr/bin/env tsx
/**
 * 1차 공식 구독 요금제 페이지 크롤러 (26개 벤더 · 80+ 플랜 대상).
 * - 각 플랜의 sourceUrls[]를 동시성 6으로 조회하고 정규화 텍스트 해시·가격 토큰을 추출한다.
 * - 개별 URL 실패(봇 차단/타임아웃/404)는 격리하고 reports/plans-crawl-report.json에 기록한다.
 * - HTTP 200 OK 응답이 확인된 URL에 연결된 활성 플랜의 lastVerifiedAt을 갱신한다(--dry-run 시 생략).
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plan } from '../shared/schema';
import { safeFetch } from '../shared/safe-fetch';
import { mapWithConcurrency } from './concurrency';

interface CrawlEntry {
  url: string;
  status: number | null;
  ok: boolean;
  changed: boolean;
  browserRendered?: boolean;
  contentHash: string | null;
  priceTokens: string[];
  error?: string;
}

const PRICE_TOKEN_RE =
  /(?:\$|¥|€)\s?\d+(?:,\d{3})*(?:\.\d{1,2})?(?:\s*\/\s*(?:mo|month|user|seat|yr|year|월))?/gi;

function extractPriceTokens(text: string): string[] {
  return [...new Set((text.match(PRICE_TOKEN_RE) ?? []).map((s) => s.replace(/\s+/g, ' ').trim()))].slice(0, 24);
}

function normalizeText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const useBrowser = process.argv.includes('--browser');
  const root = process.cwd();
  const plansPath = resolve(root, 'data/plans.json');
  const fpPath = resolve(root, 'data/source-fingerprints.json');
  const reportDir = resolve(root, 'reports');
  const reportPath = resolve(reportDir, 'plans-crawl-report.json');

  const plans = JSON.parse(readFileSync(plansPath, 'utf8')) as Plan[];
  const fingerprints: Record<string, { contentHash?: string; lastCheckedAt?: string }> =
    existsSync(fpPath) ? JSON.parse(readFileSync(fpPath, 'utf8')) : {};

  const urls = [...new Set(plans.filter((p) => p.status === 'active').flatMap((p) => p.sourceUrls))];
  const nowIso = new Date().toISOString();

  const results = await mapWithConcurrency(urls, 6, async (url): Promise<CrawlEntry> => {
    try {
      const res = await safeFetch(url, {
        signal: AbortSignal.timeout(10_000),
        hostPolicy: (u) => u.protocol === 'https:',
        headers: {
          'User-Agent': 'Mozilla/5.0 ValueRateAI-PlanSync/1.0',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });
      if (!res.ok) {
        return { url, status: res.status, ok: false, changed: false, contentHash: null, priceTokens: [], error: `HTTP ${res.status}` };
      }
      const html = await res.text();
      const text = normalizeText(html);
      const hash = createHash('sha256').update(text).digest('hex');
      const prevHash = fingerprints[url]?.contentHash ?? null;
      const changed = prevHash !== null && prevHash !== hash;
      const priceTokens = extractPriceTokens(text);
      return { url, status: res.status, ok: true, changed, contentHash: hash, priceTokens };
    } catch (err) {
      return {
        url,
        status: null,
        ok: false,
        changed: false,
        contentHash: null,
        priceTokens: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  // CSR(JS 렌더링) 전용 페이지 폴백: priceTokens가 0건인 URL을 Playwright Chromium으로 재추출
  let browserRecovered = 0;
  if (useBrowser) {
    const csrTargets = results.filter((r) => r.ok && r.priceTokens.length === 0);
    if (csrTargets.length > 0) {
      try {
        const pw = await import('playwright');
        const browser = await pw.chromium.launch({ headless: true });
        try {
          for (const entry of csrTargets) {
            const page = await browser.newPage({ locale: 'en-US' });
            try {
              if (!/^https?:\/\//.test(entry.url)) throw new Error(`non-http(s) target ${entry.url}`);
              await page.goto(entry.url, { waitUntil: 'networkidle', timeout: 15_000 });
              const renderedText = (await page.evaluate(() => document.body?.innerText ?? ''))
                .replace(/\s+/g, ' ')
                .trim();
              const tokens = extractPriceTokens(renderedText);
              if (tokens.length > 0) {
                const hash = createHash('sha256').update(renderedText).digest('hex');
                const prevHash = fingerprints[entry.url]?.contentHash ?? null;
                entry.priceTokens = tokens;
                entry.contentHash = hash;
                entry.changed = prevHash !== null && prevHash !== hash;
                entry.browserRendered = true;
                browserRecovered++;
              }
            } catch (err) {
              console.warn(
                `[sync-plans][BROWSER-SKIP] ${entry.url} — ${err instanceof Error ? err.message : String(err)}`
              );
            } finally {
              await page.close();
            }
          }
        } finally {
          await browser.close();
        }
      } catch (err) {
        console.warn(
          `[sync-plans][BROWSER-UNAVAILABLE] ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  }

  const okUrls = new Set(results.filter((r) => r.ok).map((r) => r.url));
  const withPricesCount = results.filter((r) => r.ok && r.priceTokens.length > 0).length;
  let updatedPlans = 0;

  if (!dryRun) {
    for (const r of results) {
      if (r.ok && r.contentHash) {
        fingerprints[r.url] = {
          ...(fingerprints[r.url] ?? {}),
          contentHash: r.contentHash,
          lastCheckedAt: nowIso,
        };
      }
    }
    for (const plan of plans) {
      if (plan.status === 'active' && plan.sourceUrls.some((u) => okUrls.has(u))) {
        plan.lastVerifiedAt = nowIso;
        updatedPlans++;
      }
    }
    writeFileSync(plansPath, `${JSON.stringify(plans, null, 2)}\n`, 'utf8');
    writeFileSync(fpPath, `${JSON.stringify(fingerprints, null, 2)}\n`, 'utf8');
  }

  mkdirSync(reportDir, { recursive: true });
  writeFileSync(
    reportPath,
    `${JSON.stringify({ checkedAt: nowIso, dryRun, useBrowser, totalUrls: urls.length, okCount: okUrls.size, withPricesCount, browserRecovered, results }, null, 2)}\n`,
    'utf8'
  );

  const failed = results.filter((r) => !r.ok);
  const changed = results.filter((r) => r.changed);
  console.log(
    `[sync-plans] urls=${urls.length} ok=${okUrls.size} withPrices=${withPricesCount} browserRecovered=${browserRecovered} failed=${failed.length} changed=${changed.length} updatedPlans=${updatedPlans} dryRun=${dryRun}`
  );
  for (const f of failed) {
    console.warn(`[sync-plans][SKIP] ${f.url} — ${f.error}`);
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
