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

  for (const viewport of VIEWPORTS) {
    it(`enforces target-size minimums for .vr-plan-chip and .vr-btn-sm and localized tier badges on /models (${viewport.name} ${viewport.width}x${viewport.height})`, async () => {
      assert.ok(browser, 'Browser must be launched');
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
      });
      const page = await context.newPage();

      try {
        await page.goto(`${baseUrl}/models`, { waitUntil: 'networkidle' });
        await page.locator('article .vr-btn-sm').first().waitFor({ state: 'visible' });
        await page.locator('a.vr-plan-chip').first().waitFor({ state: 'visible' });

        const axeResults = await new AxeBuilder({ page })
          .withRules(['target-size'])
          .analyze();

        assert.equal(
          axeResults.violations.length,
          0,
          `Expected 0 target-size violations on /models (${viewport.name}), found ${axeResults.violations.length}: ${JSON.stringify(
            axeResults.violations.map((v) => ({
              id: v.id,
              nodes: v.nodes.map((n) => ({ html: n.html, failureSummary: n.failureSummary })),
            })),
            null,
            2
          )}`
        );

        const expectedChipHeight = viewport.name === 'mobile' ? 44 : 28;
        const expectedBtnHeight = viewport.name === 'mobile' ? 44 : 32;

        const planChipBoxes = await page.locator('a.vr-plan-chip').evaluateAll((elements) =>
          elements
            .map((el) => {
              const style = window.getComputedStyle(el);
              const rect = el.getBoundingClientRect();
              return {
                visible:
                  style.display !== 'none' &&
                  style.visibility !== 'hidden' &&
                  rect.width > 0 &&
                  rect.height > 0,
                width: rect.width,
                height: rect.height,
                text: (el.textContent ?? '').trim(),
              };
            })
            .filter((item) => item.visible)
        );

        assert.ok(planChipBoxes.length > 0, `Expected visible .vr-plan-chip links on /models (${viewport.name})`);
        for (const box of planChipBoxes) {
          assert.ok(
            box.width >= MIN_TARGET_SIZE_PX && box.height >= expectedChipHeight,
            `.vr-plan-chip "${box.text}" on /models (${viewport.name}) measured ${box.width.toFixed(2)}x${box.height.toFixed(2)}px, expected >= ${MIN_TARGET_SIZE_PX}x${expectedChipHeight}px`
          );
        }

        const footerBtnBoxes = await page.locator('article .vr-btn-sm').evaluateAll((elements) =>
          elements
            .map((el) => {
              const style = window.getComputedStyle(el);
              const rect = el.getBoundingClientRect();
              return {
                visible:
                  style.display !== 'none' &&
                  style.visibility !== 'hidden' &&
                  rect.width > 0 &&
                  rect.height > 0,
                width: rect.width,
                height: rect.height,
                text: (el.textContent ?? '').trim(),
              };
            })
            .filter((item) => item.visible)
        );

        assert.ok(footerBtnBoxes.length > 0, `Expected visible .vr-btn-sm footer controls on /models (${viewport.name})`);
        for (const box of footerBtnBoxes) {
          assert.ok(
            box.width >= MIN_TARGET_SIZE_PX && box.height >= expectedBtnHeight,
            `.vr-btn-sm "${box.text}" on /models (${viewport.name}) measured ${box.width.toFixed(2)}x${box.height.toFixed(2)}px, expected >= ${MIN_TARGET_SIZE_PX}x${expectedBtnHeight}px`
          );
        }

        const badgeTexts = await page.locator('article .vr-badge').evaluateAll((elements) =>
          elements.map((el) => (el.textContent ?? '').trim())
        );
        const rawTiers = new Set(['frontier', 'balanced', 'economy']);
        const localizedTiers = new Set(['프론티어', '균형형', '경제형']);
        for (const text of badgeTexts) {
          assert.ok(
            !rawTiers.has(text.toLowerCase()),
            `Found raw English performanceTier badge "${text}" on /models (${viewport.name})`
          );
        }
        assert.ok(
          badgeTexts.some((text) => localizedTiers.has(text)),
          `Expected localized Korean performanceTier badges on /models (${viewport.name})`
        );
      } finally {
        await context.close();
      }
    });

    it(`enforces target-size minimums and matching 28px desktop chip heights on /briefings (${viewport.name} ${viewport.width}x${viewport.height})`, async () => {
      assert.ok(browser, 'Browser must be launched');
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
      });
      const page = await context.newPage();

      try {
        await page.goto(`${baseUrl}/briefings`, { waitUntil: 'networkidle' });
        await page.locator('a.vr-plan-chip').first().waitFor({ state: 'visible' });

        const axeResults = await new AxeBuilder({ page })
          .withRules(['target-size'])
          .analyze();

        assert.equal(
          axeResults.violations.length,
          0,
          `Expected 0 target-size violations on /briefings (${viewport.name}), found ${axeResults.violations.length}: ${JSON.stringify(
            axeResults.violations.map((v) => ({
              id: v.id,
              nodes: v.nodes.map((n) => ({ html: n.html, failureSummary: n.failureSummary })),
            })),
            null,
            2
          )}`
        );

        const expectedChipHeight = viewport.name === 'mobile' ? 44 : 28;
        const planChipBoxes = await page.locator('a.vr-plan-chip').evaluateAll((elements) =>
          elements
            .map((el) => {
              const rect = el.getBoundingClientRect();
              return {
                width: rect.width,
                height: rect.height,
                text: (el.textContent ?? '').trim(),
              };
            })
            .filter((item) => item.width > 0 && item.height > 0)
        );

        assert.ok(planChipBoxes.length > 0, `Expected visible .vr-plan-chip links on /briefings (${viewport.name})`);
        for (const box of planChipBoxes) {
          assert.ok(
            box.width >= MIN_TARGET_SIZE_PX && box.height >= expectedChipHeight,
            `.vr-plan-chip "${box.text}" on /briefings (${viewport.name}) measured ${box.width.toFixed(2)}x${box.height.toFixed(2)}px, expected >= ${MIN_TARGET_SIZE_PX}x${expectedChipHeight}px`
          );
        }

        if (viewport.name === 'desktop') {
          const relatedModelBoxes = await page
            .locator('a[href^="/models?model="]')
            .evaluateAll((elements) =>
              elements
                .map((el) => {
                  const rect = el.getBoundingClientRect();
                  return {
                    width: rect.width,
                    height: rect.height,
                    text: (el.textContent ?? '').trim(),
                  };
                })
                .filter((item) => item.width > 0 && item.height > 0)
            );

          assert.ok(relatedModelBoxes.length > 0, 'Expected visible relatedModelIds links on /briefings (desktop)');
          for (const chip of planChipBoxes) {
            assert.ok(
              Math.abs(chip.height - 28) <= 0.5,
              `Expected .vr-plan-chip "${chip.text}" on /briefings (desktop) to be 28px tall, got ${chip.height.toFixed(2)}px`
            );
          }
          for (const modelLink of relatedModelBoxes) {
            assert.ok(
              Math.abs(modelLink.height - 28) <= 0.5,
              `Expected relatedModelIds link "${modelLink.text}" on /briefings (desktop) to be 28px tall, got ${modelLink.height.toFixed(2)}px`
            );
          }
        }
      } finally {
        await context.close();
      }
    });
  }

  it('renders localized Korean performanceTier badges with zero raw enum keys on /calculator', async () => {
    assert.ok(browser, 'Browser must be launched');
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();

    try {
      await page.goto(`${baseUrl}/calculator`, { waitUntil: 'networkidle' });
      await page.locator('table tbody tr .vr-badge').first().waitFor({ state: 'visible' });

      const badgeTexts = await page.locator('table tbody tr .vr-badge').evaluateAll((elements) =>
        elements.map((el) => (el.textContent ?? '').trim())
      );
      const rawTiers = new Set(['frontier', 'balanced', 'economy']);
      const localizedTiers = new Set(['프론티어', '균형형', '경제형']);

      for (const text of badgeTexts) {
        assert.ok(
          !rawTiers.has(text.toLowerCase()),
          `Found raw English performanceTier badge "${text}" on /calculator`
        );
      }
      assert.ok(
        badgeTexts.some((text) => localizedTiers.has(text)),
        'Expected localized Korean performanceTier badges on /calculator'
      );
    } finally {
      await context.close();
    }
  });
});
