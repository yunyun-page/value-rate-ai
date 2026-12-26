import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Browser, Page } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import { launchTestBrowser, startAstroTestServer, type AstroTestServer } from './helpers/astro-test-server.ts';

const ROUTES = ['/', '/models', '/calculator', '/compare', '/plans', '/briefings'] as const;
const VIEWPORTS = [
  { name: 'desktop-1280', width: 1280, height: 800 },
  { name: 'mobile-390', width: 390, height: 844 },
  { name: 'mobile-320', width: 320, height: 740 },
] as const;
const MIN_TARGET_PX = 24;

async function waitForRouteHydrated(page: Page, route: (typeof ROUTES)[number]): Promise<void> {
  await page.locator('footer a[href="/briefings"]').waitFor({ state: 'visible' });
  if (route === '/') {
    await page.locator('[data-info-tooltip-trigger]').first().waitFor({ state: 'visible' });
  } else if (route === '/models') {
    await page.locator('main [data-info-tooltip-trigger]').first().waitFor({ state: 'visible' });
  } else if (route === '/calculator') {
    await page.locator('main [data-info-tooltip-trigger]').first().waitFor({ state: 'visible' });
  } else if (route === '/compare') {
    await page.locator('main button.vr-preset-tab').first().waitFor({ state: 'visible' });
  }
}

async function assertZeroSpanTitles(page: Page, contextLabel: string): Promise<void> {
  const spanTitles = await page.locator('span[title]').evaluateAll((els) =>
    els.map((el) => ({
      text: (el.textContent ?? '').trim().slice(0, 60),
      title: el.getAttribute('title'),
      className: el.className,
    }))
  );
  assert.deepEqual(
    spanTitles,
    [],
    `Expected 0 non-focusable span[title] elements in ${contextLabel}, found ${spanTitles.length}: ${JSON.stringify(spanTitles)}`
  );
}

describe('Shared InfoTooltip adoption and header provenance disclosure', () => {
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

  it('reports zero non-focusable span[title] elements across all six audited routes and views', async () => {
    assert.ok(browser);
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    try {
      for (const route of ROUTES) {
        await page.goto(`${baseUrl}${route}`, { waitUntil: 'networkidle' });
        await waitForRouteHydrated(page, route);
        await assertZeroSpanTitles(page, route);

        if (route === '/models') {
          // Also inspect table view
          const tableBtn = page.locator('button', { hasText: '원장 표' }).first();
          await tableBtn.click();
          await page.locator('main table [data-info-tooltip-trigger]').first().waitFor({ state: 'visible' });
          await assertZeroSpanTitles(page, '/models (table view)');
        }

        if (route === '/compare') {
          // Also inspect models comparison tab
          const modelsTab = page.locator('button.vr-preset-tab', { hasText: 'AI 모델 비교' }).first();
          await modelsTab.click();
          await page.locator('main [data-info-tooltip-trigger] >> visible=true').first().waitFor({ state: 'visible' });
          await assertZeroSpanTitles(page, '/compare (models tab)');
        }
      }
    } finally {
      await context.close();
    }
  });

  it('opens header provenance disclosure with Enter/Space, shows all 4 counts, and closes on Escape or outside click', async () => {
    assert.ok(browser);
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    try {
      await page.goto(`${baseUrl}/models`, { waitUntil: 'networkidle' });
      const disclosure = page.locator('header details[data-provenance-disclosure]');
      const summary = disclosure.locator('summary');
      const panel = disclosure.locator('[data-provenance-panel]');

      await summary.waitFor({ state: 'visible' });
      const summaryBox = await summary.boundingBox();
      assert.ok(summaryBox, 'Expected header disclosure summary bounding box');
      assert.ok(
        summaryBox.width >= MIN_TARGET_PX && summaryBox.height >= MIN_TARGET_PX,
        `Header disclosure summary measured ${summaryBox.width.toFixed(1)}x${summaryBox.height.toFixed(1)}px, expected >= ${MIN_TARGET_PX}x${MIN_TARGET_PX}px`
      );

      // Open with Enter
      await summary.focus();
      await page.keyboard.press('Enter');
      assert.equal(await disclosure.evaluate((el) => (el as HTMLDetailsElement).open), true);
      await panel.waitFor({ state: 'visible' });

      const panelText = (await panel.textContent()) ?? '';
      for (const expectedLabel of ['1차 문서 검증', '복수 카탈로그 교차', '단일 카탈로그', '정적 시드']) {
        assert.ok(
          panelText.includes(expectedLabel),
          `Expected header provenance panel to contain "${expectedLabel}", got: ${panelText}`
        );
      }

      // Close with Escape and verify focus returns to summary
      await page.keyboard.press('Escape');
      assert.equal(await disclosure.evaluate((el) => (el as HTMLDetailsElement).open), false);
      assert.equal(
        await summary.evaluate((el) => document.activeElement === el),
        true,
        'Escape must return focus to header disclosure summary'
      );

      // Reopen with Space
      await page.keyboard.press('Space');
      assert.equal(await disclosure.evaluate((el) => (el as HTMLDetailsElement).open), true);
      await panel.waitFor({ state: 'visible' });

      // Close on outside click
      await page.locator('main h1').first().click();
      assert.equal(await disclosure.evaluate((el) => (el as HTMLDetailsElement).open), false);
    } finally {
      await context.close();
    }
  });

  it('supports keyboard focus, hover persistence, and Escape dismissal on ModelsCatalog, WorkloadOptimizer, and CompareView InfoTooltips', async () => {
    assert.ok(browser);
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    const verifyTooltipBehavior = async (routeLabel: string, triggerSelector: string) => {
      const trigger = page.locator(triggerSelector).first();
      await trigger.waitFor({ state: 'visible' });
      await trigger.scrollIntoViewIfNeeded();

      // Keyboard focus opens tooltip
      await trigger.focus();
      assert.equal(await trigger.getAttribute('aria-expanded'), 'true', `${routeLabel}: focus should open tooltip`);
      const tooltipId = await trigger.getAttribute('aria-describedby');
      assert.ok(tooltipId, `${routeLabel}: aria-describedby must be set when open`);
      const tooltip = page.locator(`[id="${tooltipId}"]`);
      await tooltip.waitFor({ state: 'visible' });

      // Escape closes tooltip without moving focus
      await page.keyboard.press('Escape');
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false', `${routeLabel}: Escape should close tooltip`);
      assert.equal(await page.locator('[role="tooltip"]').count(), 0);
      assert.equal(
        await trigger.evaluate((el) => document.activeElement === el),
        true,
        `${routeLabel}: Escape must preserve focus on trigger`
      );

      // Move focus away before hover test
      await page.locator('main').focus();

      // Hover opens and stays open when moving pointer onto popover
      await trigger.hover();
      const hoverTooltip = page.locator('[role="tooltip"]').first();
      await hoverTooltip.waitFor({ state: 'visible' });
      const box = await hoverTooltip.boundingBox();
      assert.ok(box, `${routeLabel}: expected tooltip bounding box on hover`);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(220);
      assert.equal(
        await hoverTooltip.isVisible(),
        true,
        `${routeLabel}: tooltip must stay open while pointer hovers popover`
      );

      // Moving pointer away closes tooltip
      await page.mouse.move(5, 5);
      await page.waitForTimeout(250);
      assert.equal(await page.locator('[role="tooltip"]').count(), 0);
    };

    try {
      // 1. /models
      await page.goto(`${baseUrl}/models`, { waitUntil: 'networkidle' });
      await waitForRouteHydrated(page, '/models');
      await verifyTooltipBehavior('/models', 'main [data-info-tooltip-trigger]');

      // 2. /calculator
      await page.goto(`${baseUrl}/calculator`, { waitUntil: 'networkidle' });
      await waitForRouteHydrated(page, '/calculator');
      await verifyTooltipBehavior('/calculator', 'main [data-info-tooltip-trigger]');

      // 3. /compare (models tab)
      await page.goto(`${baseUrl}/compare?type=models`, { waitUntil: 'networkidle' });
      await page.locator('main [data-info-tooltip-trigger] >> visible=true').first().waitFor({ state: 'visible' });
      await verifyTooltipBehavior('/compare', 'main [data-info-tooltip-trigger] >> visible=true');
    } finally {
      await context.close();
    }
  });

  for (const viewport of VIEWPORTS) {
    it(`meets >=24x24px target size and zero axe violations across /models, /calculator, and /compare (${viewport.name})`, async () => {
      assert.ok(browser);
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
      });
      const page = await context.newPage();

      try {
        for (const route of ['/models', '/calculator', '/compare?type=models'] as const) {
          await page.goto(`${baseUrl}${route}`, { waitUntil: 'networkidle' });
          await page.locator('main [data-info-tooltip-trigger] >> visible=true').first().waitFor({ state: 'visible' });

          const triggerBoxes = await page.locator('[data-info-tooltip-trigger]').evaluateAll((els) =>
            els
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
                };
              })
              .filter((item) => item.visible)
          );

          assert.ok(
            triggerBoxes.length > 0,
            `Expected visible InfoTooltip triggers on ${route} (${viewport.name})`
          );

          for (const box of triggerBoxes) {
            assert.ok(
              box.width >= MIN_TARGET_PX && box.height >= MIN_TARGET_PX,
              `InfoTooltip trigger "${box.text || box.ariaLabel}" on ${route} (${viewport.name}) measured ${box.width.toFixed(1)}x${box.height.toFixed(1)}px, expected >= ${MIN_TARGET_PX}x${MIN_TARGET_PX}px`
            );
          }

          const axeResults = await new AxeBuilder({ page })
            .withRules(['target-size', 'label-content-name-mismatch'])
            .analyze();

          assert.equal(
            axeResults.violations.length,
            0,
            `Expected 0 axe violations on ${route} (${viewport.name}), found: ${JSON.stringify(
              axeResults.violations.map((v) => ({
                id: v.id,
                nodes: v.nodes.map((n) => ({ html: n.html, failureSummary: n.failureSummary })),
              })),
              null,
              2
            )}`
          );
        }
      } finally {
        await context.close();
      }
    });
  }
});
