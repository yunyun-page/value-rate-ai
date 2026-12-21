import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Browser } from 'playwright';
import { launchTestBrowser, startAstroTestServer, type AstroTestServer } from './helpers/astro-test-server.ts';

describe('leaderboard layout and sticky table headers', () => {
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

  it('fits all 8 leaderboard columns within 1280x800 desktop without horizontal overflow', async () => {
    assert.ok(browser, 'browser must be initialized');
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      await page.waitForSelector('.ledger-table-region table.ledger-table tbody tr');

      const metrics = await page.evaluate(() => {
        const region = document.querySelector<HTMLElement>('.ledger-table-region');
        const firstBodyTh = region?.querySelector<HTMLElement>('tbody th');
        const lastHeaderTh = region?.querySelector<HTMLElement>('thead th:last-child');
        const firstCompareLink = region?.querySelector<HTMLElement>('tbody tr td:last-child a');

        if (!region || !firstBodyTh || !lastHeaderTh || !firstCompareLink) {
          return null;
        }

        const regionRect = region.getBoundingClientRect();
        const bodyThRect = firstBodyTh.getBoundingClientRect();
        const lastHeaderRect = lastHeaderTh.getBoundingClientRect();
        const compareRect = firstCompareLink.getBoundingClientRect();

        return {
          clientWidth: region.clientWidth,
          scrollWidth: region.scrollWidth,
          bodyThWidth: bodyThRect.width,
          regionRight: regionRect.right,
          lastHeaderRight: lastHeaderRect.right,
          compareRight: compareRect.right,
        };
      });

      assert.ok(metrics, 'leaderboard table elements should exist');
      assert.ok(
        metrics.scrollWidth <= metrics.clientWidth,
        `Expected no horizontal overflow at 1280x800, got scrollWidth=${metrics.scrollWidth} > clientWidth=${metrics.clientWidth}`
      );
      assert.ok(
        metrics.bodyThWidth <= 340,
        `Expected tbody th width <= 340px, got ${metrics.bodyThWidth.toFixed(1)}px`
      );
      assert.ok(
        metrics.lastHeaderRight <= metrics.regionRight + 1,
        `Expected compare header to be unclipped (${metrics.lastHeaderRight} <= ${metrics.regionRight})`
      );
      assert.ok(
        metrics.compareRight <= metrics.regionRight + 1,
        `Expected compare button to be unclipped (${metrics.compareRight} <= ${metrics.regionRight})`
      );
    } finally {
      await page.close();
    }
  });

  it('pins thead vertically during scroll inside bounded .ledger-table-region', async () => {
    assert.ok(browser, 'browser must be initialized');
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      await page.waitForSelector('.ledger-table-region table.ledger-table tbody tr');

      const result = await page.evaluate(() => {
        const region = document.querySelector<HTMLElement>('.ledger-table-region');
        const thead = region?.querySelector<HTMLElement>('thead');
        const firstHeadCell = region?.querySelector<HTMLElement>('thead th:first-child');
        if (!region || !thead || !firstHeadCell) return null;

        const canScrollY = region.scrollHeight > region.clientHeight;
        region.scrollTop = 260;

        const regionRect = region.getBoundingClientRect();
        const theadRect = thead.getBoundingClientRect();
        const firstHeadRect = firstHeadCell.getBoundingClientRect();
        const firstHeadStyle = getComputedStyle(firstHeadCell);

        return {
          canScrollY,
          scrollTop: region.scrollTop,
          regionTop: regionRect.top,
          theadTop: theadRect.top,
          firstHeadTop: firstHeadRect.top,
          firstHeadPosition: firstHeadStyle.position,
          firstHeadZIndex: firstHeadStyle.zIndex,
        };
      });

      assert.ok(result, 'table header elements should exist');
      assert.equal(result.canScrollY, true, 'leaderboard region should bound vertical height for tall tables');
      assert.ok(result.scrollTop > 0, 'leaderboard region should scroll vertically');
      assert.ok(
        Math.abs(result.theadTop - result.regionTop) <= 1.5,
        `Expected sticky thead top (${result.theadTop}) to align with region top (${result.regionTop})`
      );
      assert.ok(
        Math.abs(result.firstHeadTop - result.regionTop) <= 1.5,
        `Expected sticky thead th:first-child top (${result.firstHeadTop}) to align with region top (${result.regionTop})`
      );
      assert.equal(result.firstHeadPosition, 'sticky');
      assert.equal(result.firstHeadZIndex, '3');
    } finally {
      await page.close();
    }
  });

  it('pins thead th:first-child horizontally on tablet overflow and clears bounds on mobile stacked cards', async () => {
    assert.ok(browser, 'browser must be initialized');

    // Tablet viewport: horizontal scroll should keep top-left header pinned
    const tabletPage = await browser.newPage({ viewport: { width: 820, height: 800 } });
    try {
      await tabletPage.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      await tabletPage.waitForSelector('.ledger-table-region table.ledger-table tbody tr');

      const tabletMetrics = await tabletPage.evaluate(() => {
        const region = document.querySelector<HTMLElement>('.ledger-table-region');
        const firstHeadCell = region?.querySelector<HTMLElement>('thead th:first-child');
        if (!region || !firstHeadCell) return null;

        const canScrollX = region.scrollWidth > region.clientWidth;
        region.scrollLeft = 180;
        region.scrollTop = 180;

        const regionRect = region.getBoundingClientRect();
        const firstHeadRect = firstHeadCell.getBoundingClientRect();
        const regionStyle = getComputedStyle(region);

        return {
          canScrollX,
          scrollLeft: region.scrollLeft,
          regionLeft: regionRect.left,
          regionTop: regionRect.top,
          firstHeadLeft: firstHeadRect.left,
          firstHeadTop: firstHeadRect.top,
          backgroundImage: regionStyle.backgroundImage,
        };
      });

      assert.ok(tabletMetrics, 'tablet table elements should exist');
      assert.equal(tabletMetrics.canScrollX, true, 'tablet viewport should overflow horizontally');
      assert.ok(tabletMetrics.scrollLeft > 0, 'tablet region should scroll horizontally');
      assert.ok(
        Math.abs(tabletMetrics.firstHeadLeft - tabletMetrics.regionLeft) <= 1.5,
        `Expected thead th:first-child left (${tabletMetrics.firstHeadLeft}) to stay pinned at region left (${tabletMetrics.regionLeft})`
      );
      assert.ok(
        Math.abs(tabletMetrics.firstHeadTop - tabletMetrics.regionTop) <= 1.5,
        `Expected thead th:first-child top (${tabletMetrics.firstHeadTop}) to stay pinned at region top (${tabletMetrics.regionTop})`
      );
      assert.notEqual(
        tabletMetrics.backgroundImage,
        'none',
        'tablet .ledger-table-region should include scroll-shadow gradients'
      );
    } finally {
      await tabletPage.close();
    }

    // Mobile viewport (< 640px): stacked cards clear max-block-size and scroll shadows
    const mobilePage = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
      await mobilePage.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      await mobilePage.waitForSelector('.ledger-table-region table.ledger-table-stacked tbody tr');

      const mobileStyle = await mobilePage.evaluate(() => {
        const region = document.querySelector<HTMLElement>('.ledger-table-region');
        if (!region) return null;
        const style = getComputedStyle(region);
        return {
          maxBlockSize: style.maxBlockSize,
          backgroundImage: style.backgroundImage,
        };
      });

      assert.ok(mobileStyle, 'mobile region should exist');
      assert.equal(mobileStyle.maxBlockSize, 'none');
      assert.equal(mobileStyle.backgroundImage, 'none');
    } finally {
      await mobilePage.close();
    }
  });
});
