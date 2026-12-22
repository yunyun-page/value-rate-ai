import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Browser } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import { launchTestBrowser, startAstroTestServer, type AstroTestServer } from './helpers/astro-test-server.ts';

const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

const MIN_TARGET_SIZE_PX = 24;

describe('WCAG 2.2 SC 2.5.8 Target Size (Minimum) audit on /', () => {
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

  for (const viewport of VIEWPORTS) {
    it(`has zero target-size violations and >=24x24px InfoTooltip triggers across all task presets (${viewport.name} ${viewport.width}x${viewport.height})`, async () => {
      assert.ok(browser, 'Browser must be launched');
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
      });
      const page = await context.newPage();

      try {
        await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
        const section = page.locator('section[aria-labelledby="leaderboard-title"]');
        const presetButtons = section.locator('[role="group"][aria-label="작업 프리셋 선택"] button');
        await presetButtons.first().waitFor({ state: 'visible' });

        const presetCount = await presetButtons.count();
        assert.ok(presetCount > 0, `Expected at least one task preset on /, found ${presetCount}`);

        for (let i = 0; i < presetCount; i++) {
          const presetButton = presetButtons.nth(i);
          const presetLabel = ((await presetButton.textContent()) ?? '').trim();
          await presetButton.click();
          await section.locator('[data-info-tooltip-trigger]').first().waitFor({ state: 'visible' });

          const axeResults = await new AxeBuilder({ page })
            .withRules(['target-size'])
            .analyze();

          assert.equal(
            axeResults.violations.length,
            0,
            `Expected 0 target-size violations on / preset "${presetLabel}" (${viewport.name}), found ${axeResults.violations.length}: ${JSON.stringify(
              axeResults.violations.map((v) => ({
                id: v.id,
                nodes: v.nodes.map((n) => ({ html: n.html, failureSummary: n.failureSummary })),
              })),
              null,
              2
            )}`
          );

          const triggerBoxes = await page.locator('[data-info-tooltip-trigger]').evaluateAll((elements) =>
            elements
              .map((el) => {
                const style = window.getComputedStyle(el);
                const rect = el.getBoundingClientRect();
                const visible =
                  style.display !== 'none' &&
                  style.visibility !== 'hidden' &&
                  rect.width > 0 &&
                  rect.height > 0;
                return {
                  visible,
                  width: rect.width,
                  height: rect.height,
                  text: (el.textContent ?? '').trim(),
                  ariaLabel: el.getAttribute('aria-label') ?? '',
                  testId: el.getAttribute('data-testid') ?? '',
                };
              })
              .filter((item) => item.visible)
          );

          assert.ok(
            triggerBoxes.length > 0,
            `Expected visible InfoTooltip triggers for preset "${presetLabel}" (${viewport.name})`
          );

          for (const box of triggerBoxes) {
            assert.ok(
              box.width >= MIN_TARGET_SIZE_PX && box.height >= MIN_TARGET_SIZE_PX,
              `InfoTooltip trigger "${box.text || box.ariaLabel}" (${box.testId || 'no-testid'}) in preset "${presetLabel}" (${viewport.name}) measured ${box.width.toFixed(2)}x${box.height.toFixed(2)}px, expected >= ${MIN_TARGET_SIZE_PX}x${MIN_TARGET_SIZE_PX}px`
            );
          }
        }
      } finally {
        await context.close();
      }
    });
  }

  it('opens and dismisses InfoTooltip on mobile touch tap', async () => {
    assert.ok(browser, 'Browser must be launched');
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();

    try {
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      const paretoTrigger = page.locator('[data-testid="pareto-tooltip-trigger"]').first();
      await paretoTrigger.waitFor({ state: 'visible' });
      await paretoTrigger.scrollIntoViewIfNeeded();

      await paretoTrigger.tap();
      assert.equal(await paretoTrigger.getAttribute('aria-expanded'), 'true');
      const tooltip = page.locator('[role="tooltip"]').first();
      await tooltip.waitFor({ state: 'visible' });

      await paretoTrigger.tap();
      assert.equal(await paretoTrigger.getAttribute('aria-expanded'), 'false');
      assert.equal(await page.locator('[role="tooltip"]').count(), 0);
    } finally {
      await context.close();
    }
  });
});
