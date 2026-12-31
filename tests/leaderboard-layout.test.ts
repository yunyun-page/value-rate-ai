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
        metrics.bodyThWidth <= 440,
        `Expected tbody th width <= 440px, got ${metrics.bodyThWidth.toFixed(1)}px`
      );
      assert.ok(
        metrics.lastHeaderRight <= metrics.regionRight + 1,
        `Expected compare header to be unclipped (${metrics.lastHeaderRight} <= ${metrics.regionRight})`
      );
      assert.ok(
        metrics.compareRight <= metrics.regionRight + 1,
        `Expected compare button to be unclipped (${metrics.compareRight} <= ${metrics.regionRight})`
      );

      // Verify 8 complete rows by default with zero mid-row clipping and zero truncated model/provider labels
      const defaultState = await page.evaluate(() => {
        const region = document.querySelector<HTMLElement>('.ledger-table-region');
        if (!region) return null;
        const regionRect = region.getBoundingClientRect();
        const rows = Array.from(region.querySelectorAll<HTMLElement>('tbody tr'));
        const clippedRows = rows.filter((tr) => {
          const r = tr.getBoundingClientRect();
          return r.bottom > regionRect.bottom + 1 || r.top < regionRect.top - 1;
        });

        const truncatedLabels: string[] = [];
        for (const tr of rows) {
          const modelSpan = tr.querySelector<HTMLElement>('tbody th .font-semibold.truncate, th .font-semibold.truncate');
          if (modelSpan && modelSpan.scrollWidth > modelSpan.clientWidth + 1) {
            truncatedLabels.push(`model:${modelSpan.textContent?.trim()}`);
          }
          const providerSpan = tr.querySelector<HTMLElement>('th .tnum span.truncate');
          if (providerSpan && providerSpan.scrollWidth > providerSpan.clientWidth + 1) {
            truncatedLabels.push(`provider:${providerSpan.textContent?.trim()}`);
          }
        }

        // Verify all 7 hero presets are visible without horizontal clipping
        const presetGroup = document.querySelector<HTMLElement>('[role="group"][aria-label="작업 프리셋 선택"]');
        const presetButtons = presetGroup
          ? Array.from(presetGroup.querySelectorAll<HTMLElement>('button'))
          : [];
        const groupRect = presetGroup?.getBoundingClientRect();
        const clippedPresets = presetButtons
          .filter((btn) => {
            if (!groupRect) return true;
            const r = btn.getBoundingClientRect();
            return r.right > groupRect.right + 2 || r.left < groupRect.left - 2;
          })
          .map((btn) => btn.textContent?.trim() ?? '');

        const unifiedToolbars = Array.from(
          document.querySelectorAll<HTMLElement>(
            'section[aria-labelledby="leaderboard-title"] [data-testid="leaderboard-unified-toolbar"]'
          )
        );
        const toolbar = unifiedToolbars[0] ?? null;
        const h1 = document.querySelector<HTMLElement>('#leaderboard-title');
        const requiredGroups = [
          '비용 기준 선택',
          '가성비 산식 선택',
          '추론 수준 표시 모드',
          '가격 기준 선택',
          '성능 티어 필터',
          '정렬 방식',
        ];
        const missingGroups = requiredGroups.filter(
          (label) => !toolbar?.querySelector(`[role="group"][aria-label="${label}"]`)
        );

        return {
          rowCount: rows.length,
          clippedRowCount: clippedRows.length,
          truncatedLabels,
          presetCount: presetButtons.length,
          clippedPresets,
          presetOverflowX: presetGroup ? presetGroup.scrollWidth > presetGroup.clientWidth + 1 : true,
          expandButtonVisible: Boolean(document.querySelector('[data-testid="leaderboard-expand-toggle"]')),
          unifiedToolbarCount: unifiedToolbars.length,
          missingGroups,
          toolbarOverflowX: toolbar ? toolbar.scrollWidth > toolbar.clientWidth + 1 : true,
          heroAboveToolbar:
            h1 && toolbar ? h1.getBoundingClientRect().top < toolbar.getBoundingClientRect().top : false,
        };
      });

      assert.ok(defaultState, 'default leaderboard state should be measurable');
      assert.equal(defaultState.rowCount, 8, `Expected 8 default rows, got ${defaultState.rowCount}`);
      assert.equal(defaultState.clippedRowCount, 0, 'Expected zero clipped rows in default collapsed view');
      assert.deepEqual(
        defaultState.truncatedLabels,
        [],
        `Expected zero truncated model/provider labels, got: ${defaultState.truncatedLabels.join(', ')}`
      );
      assert.equal(defaultState.presetCount, 7, 'Expected all 7 hero presets');
      assert.equal(defaultState.presetOverflowX, false, 'Expected hero presets to wrap without horizontal overflow on desktop');
      assert.deepEqual(defaultState.clippedPresets, [], 'Expected zero clipped hero preset buttons on desktop');
      assert.equal(defaultState.expandButtonVisible, true, 'Expected expand toggle button in footer');
      assert.equal(defaultState.unifiedToolbarCount, 1, 'Expected exactly one unified leaderboard toolbar');
      assert.deepEqual(
        defaultState.missingGroups,
        [],
        `Expected unified toolbar to include all control groups, missing: ${defaultState.missingGroups.join(', ')}`
      );
      assert.equal(defaultState.toolbarOverflowX, false, 'Expected unified toolbar to fit without horizontal overflow on desktop');
      assert.equal(defaultState.heroAboveToolbar, true, 'Expected hero h1 above unified toolbar');
    } finally {
      await page.close();
    }
  });

  it('keeps the unified toolbar primary row on one line and explains value formulas on hover', async () => {
    assert.ok(browser, 'browser must be initialized');
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      await page.waitForSelector('.ledger-table-region table.ledger-table tbody tr');

      const rowMetrics = await page.evaluate(() => {
        const row = document.querySelector<HTMLElement>(
          '[data-testid="leaderboard-toolbar-row-primary"]'
        );
        if (!row) return null;
        const rowRect = row.getBoundingClientRect();
        const buttons = Array.from(row.querySelectorAll<HTMLElement>('button'));
        const tops = buttons.map((button) => button.getBoundingClientRect().top);
        return {
          buttonCount: buttons.length,
          minTop: Math.min(...tops),
          maxTop: Math.max(...tops),
          overflowX: row.scrollWidth > row.clientWidth + 1,
          rightOverflow: buttons.some(
            (button) => button.getBoundingClientRect().right > rowRect.right + 1
          ),
        };
      });

      assert.ok(rowMetrics, 'primary toolbar row should exist');
      assert.ok(
        rowMetrics.buttonCount >= 8,
        `Expected full primary toolbar controls, got ${rowMetrics.buttonCount} buttons`
      );
      assert.ok(
        rowMetrics.maxTop - rowMetrics.minTop <= 8,
        `Expected all primary toolbar buttons on one row at 1280px, got vertical spread ${(
          rowMetrics.maxTop - rowMetrics.minTop
        ).toFixed(1)}px`
      );
      assert.equal(rowMetrics.overflowX, false, 'Primary toolbar row should not overflow horizontally');
      assert.equal(rowMetrics.rightOverflow, false, 'Primary toolbar buttons should stay within the row');

      const formulaGroup = page.locator('[role="group"][aria-label="가성비 산식 선택"]');
      const score3Button = formulaGroup.getByRole('button', { name: '종합 가성비', exact: true });
      const score2Button = formulaGroup.getByRole('button', { name: '순수 가성비', exact: true });
      await score3Button.waitFor({ state: 'visible' });
      await score2Button.waitFor({ state: 'visible' });
      assert.equal(await score3Button.getAttribute('title'), null, 'Formula button should not use native title');

      await score3Button.hover();
      const tooltip = page.locator('[role="tooltip"]').first();
      await tooltip.waitFor({ state: 'visible' });
      const tooltipText = (await tooltip.textContent()) ?? '';
      assert.match(tooltipText, /Score³/, 'Tooltip should include the Score³ formula');
      assert.match(tooltipText, /종합 가성비/, 'Tooltip should name the 종합 가성비 formula');
      assert.equal(
        await score3Button.getAttribute('aria-describedby'),
        await tooltip.getAttribute('id'),
        'Hovered formula button should describe the open tooltip'
      );

      await score2Button.hover();
      await page.waitForTimeout(30);
      const openTooltips = await page.locator('[role="tooltip"]').evaluateAll((elements) =>
        elements.map((element) => element.textContent ?? '')
      );
      assert.equal(
        openTooltips.length,
        1,
        `Expected previous tooltip to close immediately when hovering another button, got ${openTooltips.length}`
      );
      assert.match(openTooltips[0], /Score²/, 'Active tooltip should belong to the newly hovered button');
      assert.equal(
        await score3Button.getAttribute('aria-describedby'),
        null,
        'Previous formula button should no longer reference the closed tooltip'
      );
    } finally {
      await page.close();
    }
  });

  it('expands leaderboard height without shrinking or clipping when toggled and resets on filter change', async () => {
    assert.ok(browser, 'browser must be initialized');
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      await page.waitForSelector('.ledger-table-region table.ledger-table tbody tr');

      const collapsed = await page.evaluate(() => {
        const region = document.querySelector<HTMLElement>('.ledger-table-region');
        if (!region) return null;
        return {
          rowCount: region.querySelectorAll('tbody tr').length,
          height: region.getBoundingClientRect().height,
        };
      });
      assert.ok(collapsed, 'collapsed leaderboard region should exist');
      assert.equal(collapsed.rowCount, 8, `Expected 8 rows when collapsed, got ${collapsed.rowCount}`);

      const expandBtn = page.locator('[data-testid="leaderboard-expand-toggle"]');
      await expandBtn.waitFor({ state: 'visible' });
      await expandBtn.click();

      const result = await page.evaluate(() => {
        const region = document.querySelector<HTMLElement>('.ledger-table-region');
        const fade = document.querySelector<HTMLElement>('.ledger-table-scroll-fade');
        if (!region) return null;
        const regionRect = region.getBoundingClientRect();
        const rows = Array.from(region.querySelectorAll<HTMLElement>('tbody tr'));
        const clippedRowCount = rows.filter((tr) => {
          const r = tr.getBoundingClientRect();
          return r.bottom > regionRect.bottom + 1 || r.top < regionRect.top - 1;
        }).length;

        return {
          rowCount: rows.length,
          height: regionRect.height,
          clippedRowCount,
          hasFade: Boolean(fade),
        };
      });

      assert.ok(result, 'expanded leaderboard region should exist');
      assert.ok(result.rowCount > 8, `Expected more than 8 rows when expanded, got ${result.rowCount}`);
      assert.ok(
        result.height > collapsed.height,
        `Expected expanded height (${result.height}) to exceed collapsed height (${collapsed.height})`
      );
      assert.equal(result.clippedRowCount, 0, 'Expected zero clipped rows when expanded');
      assert.equal(result.hasFade, false, 'Expected no bottom scroll fade when expanded unbounded');

      // Switching tier filter resets to collapsed 8-row state
      const frontierBtn = page.locator('[role="group"][aria-label="성능 티어 필터"] button', { hasText: '프론티어' });
      await frontierBtn.click();
      const collapsedCount = await page.locator('.ledger-table-region tbody tr').count();
      assert.ok(collapsedCount <= 8, `Expected <= 8 rows after tier switch, got ${collapsedCount}`);
    } finally {
      await page.close();
    }
  });

  it('renders 8 complete unclipped rows on /calculator by default and expands via toggle', async () => {
    assert.ok(browser, 'browser must be initialized');
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await page.goto(`${baseUrl}/calculator`, { waitUntil: 'networkidle' });
      await page.waitForSelector('section[aria-label="제약 충족 모델 순위"] .ledger-table-region tbody tr');

      const defaultCalc = await page.evaluate(() => {
        const region = document.querySelector<HTMLElement>(
          'section[aria-label="제약 충족 모델 순위"] .ledger-table-region'
        );
        if (!region) return null;
        const regionRect = region.getBoundingClientRect();
        const rows = Array.from(region.querySelectorAll<HTMLElement>('tbody tr'));
        const clippedRows = rows.filter((tr) => {
          const r = tr.getBoundingClientRect();
          return r.bottom > regionRect.bottom + 1 || r.top < regionRect.top - 1;
        });
        return {
          rowCount: rows.length,
          clippedRowCount: clippedRows.length,
          hasExpandToggle: Boolean(document.querySelector('[data-testid="optimizer-expand-toggle"]')),
        };
      });

      assert.ok(defaultCalc, 'calculator optimizer table should exist');
      assert.ok(defaultCalc.rowCount <= 8 && defaultCalc.rowCount > 0, `Expected 1..8 default rows, got ${defaultCalc.rowCount}`);
      assert.equal(defaultCalc.clippedRowCount, 0, 'Expected zero clipped rows on /calculator default view');
      if (defaultCalc.hasExpandToggle) {
        await page.locator('[data-testid="optimizer-expand-toggle"]').click();
        const expandedCount = await page
          .locator('section[aria-label="제약 충족 모델 순위"] .ledger-table-region tbody tr')
          .count();
        assert.ok(expandedCount > 8, `Expected > 8 rows after expanding /calculator table, got ${expandedCount}`);
      }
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

    // Mobile viewport (< 640px): stacked cards clear max-block-size, scroll shadows, and order metrics cleanly above 비교
    const mobilePage = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
      await mobilePage.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      await mobilePage.waitForSelector('.ledger-table-region table.ledger-table-stacked tbody tr');

      const mobileCheck = await mobilePage.evaluate(() => {
        const region = document.querySelector<HTMLElement>('.ledger-table-region');
        const firstRow = region?.querySelector<HTMLElement>('tbody tr');
        if (!region || !firstRow) return null;
        const style = getComputedStyle(region);
        const cells = Array.from(firstRow.querySelectorAll<HTMLElement>('td'));
        const cellRects = cells.map((td) => {
          const r = td.getBoundingClientRect();
          return {
            col: td.getAttribute('data-col'),
            top: r.top,
            bottom: r.bottom,
            left: r.left,
            right: r.right,
            width: r.width,
          };
        });
        const rowWidth = firstRow.getBoundingClientRect().width;
        const nextCue = document.querySelector<HTMLElement>('[data-testid="preset-scroll-next"]');
        return {
          maxBlockSize: style.maxBlockSize,
          backgroundImage: style.backgroundImage,
          cellRects,
          rowWidth,
          hasNextCue: Boolean(nextCue && getComputedStyle(nextCue).display !== 'none'),
        };
      });

      assert.ok(mobileCheck, 'mobile region and card row should exist');
      assert.equal(mobileCheck.maxBlockSize, 'none');
      assert.equal(mobileCheck.backgroundImage, 'none');
      assert.equal(mobileCheck.hasNextCue, true, 'Expected visible next scroll cue on mobile hero preset strip');
      assert.equal(mobileCheck.cellRects.length, 5, 'Expected 5 data cells in leaderboard mobile card');

      const [c1, c2, c3, c4, c5] = mobileCheck.cellRects;
      assert.ok(Math.abs(c1.top - c2.top) <= 4, 'Metrics 1 and 2 should pair on the same mobile row');
      assert.ok(Math.abs(c3.top - c4.top) <= 4, 'Metrics 3 and 4 (작업당 비용 & 1M 단가) should pair on the same mobile row');
      assert.ok(c4.bottom <= c5.top + 1, `Expected 1M 단가 (col 4, bottom=${c4.bottom}) above 비교 (col 5, top=${c5.top})`);
      assert.ok(
        c5.width >= mobileCheck.rowWidth * 0.85,
        `Expected 비교 cell (td:last-child) to span full card width (${c5.width} vs row ${mobileCheck.rowWidth})`
      );

      // Also verify 6-column stacked table on /calculator has no empty odd slot
      await mobilePage.goto(`${baseUrl}/calculator`, { waitUntil: 'networkidle' });
      await mobilePage.waitForSelector('section[aria-label="제약 충족 모델 순위"] table.ledger-table-stacked tbody tr');

      const calcMobile = await mobilePage.evaluate(() => {
        const firstRow = document.querySelector<HTMLElement>(
          'section[aria-label="제약 충족 모델 순위"] table.ledger-table-stacked tbody tr'
        );
        if (!firstRow) return null;
        const rowWidth = firstRow.getBoundingClientRect().width;
        const cells = Array.from(firstRow.querySelectorAll<HTMLElement>('td')).map((td) => {
          const r = td.getBoundingClientRect();
          return { col: td.getAttribute('data-col'), top: r.top, bottom: r.bottom, width: r.width };
        });
        return { rowWidth, cells };
      });

      assert.ok(calcMobile, '/calculator mobile card row should exist');
      assert.equal(calcMobile.cells.length, 6, 'Expected 6 data cells in /calculator mobile card');
      const [m1, m2, m3, m4, m5, m6] = calcMobile.cells;
      assert.ok(Math.abs(m1.top - m2.top) <= 4, 'Calculator metrics 1 and 2 should pair');
      assert.ok(Math.abs(m3.top - m4.top) <= 4, 'Calculator metrics 3 and 4 should pair');
      assert.ok(
        m5.width >= calcMobile.rowWidth * 0.85,
        'Odd 5th metric should span full width without leaving an empty odd slot'
      );
      assert.ok(
        m6.width >= calcMobile.rowWidth * 0.85 && m5.bottom <= m6.top + 1,
        'Last action cell should span full width below metric 5'
      );
    } finally {
      await mobilePage.close();
    }
  });
});
