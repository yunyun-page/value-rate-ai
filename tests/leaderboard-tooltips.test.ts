import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Browser, Page } from 'playwright';
import { launchTestBrowser, startAstroTestServer, type AstroTestServer } from './helpers/astro-test-server.ts';

async function tabToElement(page: Page, selector: string, maxTabs = 25): Promise<void> {
  const target = page.locator(selector).first();
  await target.scrollIntoViewIfNeeded();
  // Focus the scroll container right before the table rows so Tab walks naturally into the row triggers
  const region = page.locator('section[aria-labelledby="leaderboard-title"] .ledger-table-region');
  await region.focus();

  for (let i = 0; i < maxTabs; i++) {
    await page.keyboard.press('Tab');
    const isFocused = await target.evaluate((el) => document.activeElement === el);
    if (isFocused) return;
  }
  throw new Error(`Could not reach ${selector} within ${maxTabs} Tab presses`);
}

describe('TaskCostLeaderboard InfoTooltip accessibility', () => {
  let server: AstroTestServer | undefined;
  let browser: Browser | null = null;
  let baseUrl = '';

  before(async () => {
    server = await startAstroTestServer();
    baseUrl = server.baseUrl;
    browser = await launchTestBrowser();
  });

  after(async () => {
    if (browser) {
      await browser.close();
      browser = null;
    }
    await server?.close();
  });

  it('removes title attributes from all non-focusable td and span elements in TaskCostLeaderboard', async () => {
    assert.ok(browser);
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      await page.locator('[data-testid="score-tooltip-trigger"]').first().waitFor({ state: 'visible' });

      const section = page.locator('section[aria-labelledby="leaderboard-title"]');
      const presetButtons = section.locator('[role="group"][aria-label="작업 프리셋 선택"] button');
      const presetCount = await presetButtons.count();
      assert.ok(presetCount > 0, 'Expected at least one preset tab');

      for (let i = 0; i < presetCount; i++) {
        await presetButtons.nth(i).click();
        const titledNonFocusable = await section
          .locator('td[title], span[title]')
          .count();
        assert.equal(
          titledNonFocusable,
          0,
          `Expected 0 td[title] or span[title] elements in preset index ${i}`
        );
      }
    } finally {
      await page.close();
    }
  });

  it('supports Tab, Escape, Enter, and Space on score and PARETO InfoTooltip triggers', async () => {
    assert.ok(browser);
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      await page.locator('[data-testid="score-tooltip-trigger"]').first().waitFor({ state: 'visible' });

      const verifyKeyboardFlow = async (selector: string, expectedText: string) => {
        const trigger = page.locator(selector).first();
        await tabToElement(page, selector);

        // Opened by keyboard focus (Tab)
        assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
        const tooltipId = await trigger.getAttribute('aria-describedby');
        assert.ok(tooltipId, `Expected aria-describedby on ${selector}`);

        const tooltip = page.locator(`[id="${tooltipId}"]`);
        await tooltip.waitFor({ state: 'visible' });
        assert.equal(await tooltip.getAttribute('role'), 'tooltip');

        const tooltipText = (await tooltip.textContent()) ?? '';
        assert.ok(
          tooltipText.includes(expectedText),
          `Expected tooltip text "${tooltipText}" to include "${expectedText}"`
        );

        // Portaled into document.body and within viewport bounds
        const portalCheck = await tooltip.evaluate((el) => {
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          return {
            inBody: el.parentElement === document.body,
            position: style.position,
            top: rect.top,
            left: rect.left,
            bottom: rect.bottom,
            right: rect.right,
            vw: window.innerWidth,
            vh: window.innerHeight,
          };
        });
        assert.equal(portalCheck.inBody, true, 'Tooltip must be portaled into document.body');
        assert.equal(portalCheck.position, 'fixed', 'Tooltip must use fixed viewport positioning');
        assert.ok(portalCheck.top >= 0 && portalCheck.left >= 0, 'Tooltip must not overflow top/left');
        assert.ok(
          portalCheck.bottom <= portalCheck.vh && portalCheck.right <= portalCheck.vw,
          'Tooltip must not overflow bottom/right'
        );

        // Escape dismisses without moving focus
        await page.keyboard.press('Escape');
        assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
        assert.equal(await page.locator('[role="tooltip"]').count(), 0);
        assert.equal(
          await trigger.evaluate((el) => document.activeElement === el),
          true,
          'Escape must keep focus on the trigger button'
        );

        // Enter reopens
        await page.keyboard.press('Enter');
        assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
        await page.locator('[role="tooltip"]').first().waitFor({ state: 'visible' });

        // Escape dismisses again
        await page.keyboard.press('Escape');
        assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
        assert.equal(await page.locator('[role="tooltip"]').count(), 0);

        // Space reopens
        await page.keyboard.press('Space');
        assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
        await page.locator('[role="tooltip"]').first().waitFor({ state: 'visible' });

        // Escape dismisses cleanly before next assertion
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('[role="tooltip"]').count(), 0);
      };

      await verifyKeyboardFlow('[data-testid="pareto-tooltip-trigger"]', '파레토 최적');
      await verifyKeyboardFlow('[data-testid="score-tooltip-trigger"]', 'AA 지능');
    } finally {
      await page.close();
    }
  });

  it('keeps score and PARETO popovers open while pointer hovers over the popover surface', async () => {
    assert.ok(browser);
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      await page.locator('[data-testid="score-tooltip-trigger"]').first().waitFor({ state: 'visible' });

      const verifyHoverable = async (selector: string) => {
        const trigger = page.locator(selector).first();
        await trigger.scrollIntoViewIfNeeded();
        await trigger.hover();

        const tooltip = page.locator('[role="tooltip"]').first();
        await tooltip.waitFor({ state: 'visible' });

        const box = await tooltip.boundingBox();
        assert.ok(box, `Expected bounding box for tooltip of ${selector}`);

        // Move pointer onto the popover surface and wait past the 150ms close delay
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.waitForTimeout(250);
        assert.equal(
          await tooltip.isVisible(),
          true,
          `Tooltip for ${selector} must remain visible while pointer is over the popover`
        );

        // Move pointer away and verify it closes
        await page.mouse.move(5, 5);
        await page.waitForTimeout(300);
        assert.equal(
          await page.locator('[role="tooltip"]').count(),
          0,
          `Tooltip for ${selector} should close after pointer leaves`
        );
      };

      await verifyHoverable('[data-testid="score-tooltip-trigger"]');
      await verifyHoverable('[data-testid="pareto-tooltip-trigger"]');
    } finally {
      await page.close();
    }
  });
});
