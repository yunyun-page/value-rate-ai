import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Browser } from 'playwright';
import { launchTestBrowser, startAstroTestServer, type AstroTestServer } from './helpers/astro-test-server.ts';

describe('mobile header controls, top-pick truncation, and touch targets', () => {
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

  it('exposes currency toggle and command palette inside the mobile menu', async () => {
    assert.ok(browser);
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      await page.locator('details[data-mobile-nav] summary').click();
      const currencyBtn = page.locator('#currency-toggle-btn-mobile');
      await currencyBtn.waitFor({ state: 'visible' });
      assert.match((await currencyBtn.innerText()).replace(/\s+/g, ' '), /통화\s*USD/);

      await currencyBtn.click();
      await page.waitForTimeout(50);
      assert.match((await currencyBtn.innerText()).replace(/\s+/g, ' '), /통화\s*KRW/);
      assert.equal(await page.evaluate(() => localStorage.getItem('valuerate-currency')), 'KRW');
      assert.ok(page.url().includes('currency=KRW'), 'URL should reflect KRW selection');

      await currencyBtn.click();
      await page.waitForTimeout(50);
      assert.match((await currencyBtn.innerText()).replace(/\s+/g, ' '), /통화\s*USD/);
      assert.equal(page.url().includes('currency='), false, 'USD selection should clear the currency param');

      await page.locator('#command-palette-open-mobile').click();
      const palette = page.locator('#command-palette');
      await palette.waitFor({ state: 'visible' });
      assert.equal(
        await page.evaluate(() => document.activeElement?.id),
        'command-palette-input',
        'palette input should receive focus after opening from mobile menu'
      );
      await page.keyboard.press('Escape');
      await palette.waitFor({ state: 'hidden' });
    } finally {
      await page.close();
    }
  });

  it('does not truncate the top-pick provider name on 390px', async () => {
    assert.ok(browser);
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      await page.locator('[data-testid="leaderboard-unified-toolbar"]').waitFor({ state: 'visible' });
      const metrics = await page.evaluate(() => {
        const badge = Array.from(document.querySelectorAll('span')).find((el) =>
          (el.textContent ?? '').includes('RANK #01')
        );
        const row = badge?.parentElement;
        const provider = row
          ? Array.from(row.querySelectorAll('span')).find((el) => el !== badge)
          : null;
        if (!provider) return null;
        const rect = provider.getBoundingClientRect();
        return {
          text: (provider.textContent ?? '').trim(),
          width: rect.width,
          scrollWidth: provider.scrollWidth,
          clientWidth: provider.clientWidth,
          className: provider.className,
        };
      });
      assert.ok(metrics, 'top-pick provider span should exist');
      assert.ok(metrics.text.length > 0);
      assert.equal(metrics.className.includes('truncate'), false, 'provider span should not use truncate');
      assert.ok(
        metrics.scrollWidth <= metrics.clientWidth + 1,
        `provider should not be clipped: scrollWidth=${metrics.scrollWidth} clientWidth=${metrics.clientWidth}`
      );
    } finally {
      await page.close();
    }
  });

  it('keeps mobile header links, tooltip triggers, and leaderboard compare links at least 44px tall', async () => {
    assert.ok(browser);
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      await page.locator('[data-testid="leaderboard-unified-toolbar"]').waitFor({ state: 'visible' });
      const metrics = (await page.evaluate(`(() => {
        const rectsFor = (selector) =>
          Array.from(document.querySelectorAll(selector))
            .map((el) => el.getBoundingClientRect())
            .filter((r) => r.width > 0 && r.height > 0)
            .map((r) => ({ w: r.width, h: r.height }));
        return {
          hubLogo: rectsFor('.brand-lockup a[href="https://yunyun.page"]'),
          homeLogo: rectsFor('.brand-lockup a[href="/"]'),
          infoTriggers: rectsFor('[data-info-tooltip-trigger]').slice(0, 12),
          compareLinks: rectsFor('a[href^="/compare?type=models"]').slice(0, 6),
        };
      })()`)) as {
        hubLogo: Array<{ w: number; h: number }>;
        homeLogo: Array<{ w: number; h: number }>;
        infoTriggers: Array<{ w: number; h: number }>;
        compareLinks: Array<{ w: number; h: number }>;
      };

      for (const rect of metrics.hubLogo) {
        assert.ok(rect.w >= 44 && rect.h >= 44, `hub logo link should be >=44x44: ${rect.w}x${rect.h}`);
      }
      for (const rect of metrics.homeLogo) {
        assert.ok(rect.h >= 44, `home logo link should be >=44px tall: ${rect.h}`);
      }
      assert.ok(metrics.infoTriggers.length > 0, 'expected visible InfoTooltip triggers');
      for (const rect of metrics.infoTriggers) {
        assert.ok(
          rect.w >= 44 && rect.h >= 44,
          `mobile InfoTooltip trigger should be >=44x44: ${rect.w.toFixed(1)}x${rect.h.toFixed(1)}`
        );
      }
      assert.ok(metrics.compareLinks.length > 0, 'expected visible leaderboard compare links');
      for (const rect of metrics.compareLinks) {
        assert.ok(
          rect.h >= 44,
          `mobile leaderboard compare link should be >=44px tall: ${rect.h.toFixed(1)}`
        );
      }
    } finally {
      await page.close();
    }
  });
});
