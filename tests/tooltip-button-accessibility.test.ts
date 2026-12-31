import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Browser } from 'playwright';
import { launchTestBrowser, startAstroTestServer, type AstroTestServer } from './helpers/astro-test-server.ts';

describe('TooltipButton touch, disabled, and calculator toggle accessibility', () => {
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

  it('opens a single tooltip on touch tap, switches on another tap, and closes on outside tap', async () => {
    assert.ok(browser);
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();
    try {
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      const score3 = page.locator('[data-testid="leaderboard-formula-score3"]');
      const score2 = page.locator('[data-testid="leaderboard-formula-score2"]');
      await score3.waitFor({ state: 'visible' });
      await score3.scrollIntoViewIfNeeded();

      await score3.tap();
      const tooltip = page.locator('[role="tooltip"]');
      await tooltip.first().waitFor({ state: 'visible' });
      assert.match((await tooltip.first().textContent()) ?? '', /Score³/);
      assert.equal(
        await score3.getAttribute('aria-describedby'),
        await tooltip.first().getAttribute('id')
      );

      await score2.tap();
      await page.waitForTimeout(80);
      const openTooltips = await page.locator('[role="tooltip"]').evaluateAll((els) =>
        els.map((el) => el.textContent ?? '')
      );
      assert.equal(openTooltips.length, 1, 'Only one tooltip should be open after tapping another button');
      assert.match(openTooltips[0], /Score²/);
      assert.equal(await score3.getAttribute('aria-describedby'), null);

      await page.locator('h1').first().tap();
      await page.waitForTimeout(80);
      assert.equal(await page.locator('[role="tooltip"]').count(), 0, 'Outside tap should dismiss the tooltip');
    } finally {
      await context.close();
    }
  });

  it('keeps the disabled 점수 확정 tooltip reachable via focus and aria-disabled', async () => {
    assert.ok(browser);
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      const presetGroup = page.locator('[role="group"][aria-label="작업 프리셋 선택"]');
      await presetGroup.getByRole('button', { name: /음성 전사/ }).click();
      const toggle = page.getByRole('button', { name: /점수 확정 \(0\)/ });
      await toggle.waitFor({ state: 'visible' });

      assert.equal(await toggle.getAttribute('aria-disabled'), 'true');
      assert.equal(await toggle.getAttribute('disabled'), null, 'aria-disabled keeps the trigger focusable');
      assert.equal(await toggle.getAttribute('title'), null, 'Disabled tooltip must not rely on native title');

      await toggle.focus();
      const tooltip = page.locator('[role="tooltip"]').first();
      await tooltip.waitFor({ state: 'visible' });
      assert.match((await tooltip.textContent()) ?? '', /점수 확정 가능한 모델 없음/);
      assert.equal(await toggle.getAttribute('aria-describedby'), await tooltip.getAttribute('id'));

      await page.keyboard.press('Escape');
      assert.equal(await page.locator('[role="tooltip"]').count(), 0);
    } finally {
      await page.close();
    }
  });

  it('replaces calculator toggle native titles with focusable tooltips', async () => {
    assert.ok(browser);
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await page.goto(`${baseUrl}/calculator`, { waitUntil: 'networkidle' });
      const batch = page.getByRole('button', { name: /Batch API 할인/ });
      await batch.waitFor({ state: 'visible', timeout: 20000 });
      assert.equal(await batch.getAttribute('title'), null);

      await batch.focus();
      const tooltip = page.locator('[role="tooltip"]').first();
      await tooltip.waitFor({ state: 'visible' });
      assert.match((await tooltip.textContent()) ?? '', /Batch API 할인/);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('[role="tooltip"]').count(), 0);
    } finally {
      await page.close();
    }
  });
});
