import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Browser } from 'playwright';
import { launchTestBrowser, startAstroTestServer, type AstroTestServer } from './helpers/astro-test-server.ts';

describe('models mobile secondary filter disclosure and vr-select styling', () => {
  let server: AstroTestServer | undefined;
  let browser: Browser | undefined;
  let baseUrl = '';

  before(async () => {
    server = await startAstroTestServer();
    baseUrl = server.baseUrl;
    browser = await launchTestBrowser();
  });

  after(async () => {
    await browser?.close();
    await server?.close();
  });

  it('toggles the secondary filter panel on mobile and keeps vr-select borders intact', async () => {
    assert.ok(browser, 'browser must be initialized');
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
      await page.goto(`${baseUrl}/models`, { waitUntil: 'domcontentloaded' });

      const toggle = page.locator('button[data-mobile-filter-toggle]');
      await toggle.waitFor({ state: 'visible' });
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');

      const panel = page.locator('#models-secondary-filters');
      assert.equal(await panel.isVisible(), false, 'secondary filter panel must be collapsed on mobile initially');

      await toggle.click();
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
      await panel.waitFor({ state: 'visible' });

      // 회귀 가드: provenance select가 border-hairline을 덮어쓰면 형제 vr-select와 테두리가 달라진다
      const borders = await page.evaluate(() => {
        const read = (selector: string) => {
          const el = document.querySelector<HTMLSelectElement>(selector);
          if (!el) return null;
          return { border: getComputedStyle(el).borderTopColor, className: el.className };
        };
        return {
          provenance: read('#provenance-filter-select'),
          minContext: read('#min-context-select'),
        };
      });
      assert.ok(borders.provenance && borders.minContext, 'both filter selects must be rendered');
      assert.match(borders.provenance.className, /vr-select/);
      assert.doesNotMatch(borders.provenance.className, /border-hairline/);
      assert.equal(
        borders.provenance.border,
        borders.minContext.border,
        'provenance select border color must match the shared vr-select control border'
      );

      // onChange 유지 확인: 출처 필터 적용 시 카드 수가 줄어든다
      const beforeCount = await page.locator('article.ledger-card').count();
      await page.selectOption('#provenance-filter-select', 'static-seed');
      await page.waitForFunction(
        (prev) => {
          const n = document.querySelectorAll('article.ledger-card').length;
          return n > 0 && n < prev;
        },
        beforeCount,
        { timeout: 10_000 }
      );
      const afterCount = await page.locator('article.ledger-card').count();
      assert.ok(afterCount < beforeCount, `expected fewer cards after provenance filter (${beforeCount} -> ${afterCount})`);
    } finally {
      await page.close();
    }
  });
});
