import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Browser, Page } from 'playwright';
import { launchTestBrowser, startAstroTestServer, type AstroTestServer } from './helpers/astro-test-server.ts';

const MOBILE_VIEWPORTS = [
  { name: '390x844', width: 390, height: 844 },
  { name: '360x800', width: 360, height: 800 },
] as const;

interface CellAudit {
  col: string | null;
  span: string | null;
  beforeContent: string;
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  scrollWidth: number;
  clientWidth: number;
}

interface TableAudit {
  docOverflow: number;
  regionOverflow: number;
  tableOverflow: number;
  rowCount: number;
  rowWidth: number;
  rowRight: number;
  missingDataColCount: number;
  missingBeforeLabelCount: number;
  firstRowCells: CellAudit[];
  maxCellHorizontalOverflow: number;
  maxCellRightOvershoot: number;
}

async function auditStackedTable(page: Page, regionSelector: string): Promise<TableAudit> {
  return page.evaluate((selector) => {
    const region = document.querySelector<HTMLElement>(selector);
    const table = region?.querySelector<HTMLTableElement>('table.ledger-table-stacked');
    if (!region || !table) {
      throw new Error(`Stacked table not found for selector: ${selector}`);
    }

    const rows = Array.from(table.querySelectorAll<HTMLTableRowElement>('tbody tr'));
    if (rows.length === 0) {
      throw new Error(`No tbody rows rendered for selector: ${selector}`);
    }

    let missingDataColCount = 0;
    let missingBeforeLabelCount = 0;
    let maxCellHorizontalOverflow = 0;
    let maxCellRightOvershoot = 0;

    const allRowCells: CellAudit[][] = [];
    for (const row of rows) {
      const rowRect = row.getBoundingClientRect();
      const rowCells: CellAudit[] = [];
      for (const td of Array.from(row.querySelectorAll<HTMLTableCellElement>('td'))) {
        const col = td.getAttribute('data-col');
        const beforeContent = getComputedStyle(td, '::before').content;
        const rect = td.getBoundingClientRect();

        if (!col) missingDataColCount += 1;
        if (!beforeContent || beforeContent === 'none' || beforeContent === '""') {
          missingBeforeLabelCount += 1;
        }

        const cellOverflow = td.scrollWidth - td.clientWidth;
        if (cellOverflow > maxCellHorizontalOverflow) {
          maxCellHorizontalOverflow = cellOverflow;
        }

        const rightOvershoot = rect.right - rowRect.right;
        if (rightOvershoot > maxCellRightOvershoot) {
          maxCellRightOvershoot = rightOvershoot;
        }

        rowCells.push({
          col,
          span: td.getAttribute('data-span'),
          beforeContent,
          top: rect.top,
          bottom: rect.bottom,
          left: rect.left,
          right: rect.right,
          width: rect.width,
          scrollWidth: td.scrollWidth,
          clientWidth: td.clientWidth,
        });
      }
      allRowCells.push(rowCells);
    }
    const firstRowRect = rows[0].getBoundingClientRect();

    return {
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      regionOverflow: region.scrollWidth - region.clientWidth,
      tableOverflow: table.scrollWidth - table.clientWidth,
      rowCount: rows.length,
      rowWidth: firstRowRect.width,
      rowRight: firstRowRect.right,
      missingDataColCount,
      missingBeforeLabelCount,
      firstRowCells: allRowCells[0],
      maxCellHorizontalOverflow,
      maxCellRightOvershoot,
    };
  }, regionSelector);
}

describe('stacked-ledger mobile layout: zero overflow, complete data-col labels, and full-width dense cells', () => {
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

  for (const vp of MOBILE_VIEWPORTS) {
    it(`/calculator breakeven and optimizer stacked tables have 0px overflow and complete labels at ${vp.name}`, async () => {
      assert.ok(browser, 'browser must be initialized');
      const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
      try {
        await page.goto(`${baseUrl}/calculator`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('[aria-labelledby="breakeven-caption"] table.ledger-table-stacked tbody tr');
        await page.waitForSelector('[aria-labelledby="optimizer-table-caption"] table.ledger-table-stacked tbody tr');

        const breakeven = await auditStackedTable(page, '[aria-labelledby="breakeven-caption"]');
        assert.ok(
          breakeven.docOverflow <= 0,
          `Expected 0px document overflow on /calculator (${vp.name}), got +${breakeven.docOverflow}px`
        );
        assert.ok(
          breakeven.regionOverflow <= 0,
          `Expected 0px breakeven region overflow (${vp.name}), got +${breakeven.regionOverflow}px`
        );
        assert.ok(
          breakeven.tableOverflow <= 0,
          `Expected 0px breakeven table overflow (${vp.name}), got +${breakeven.tableOverflow}px`
        );
        assert.equal(breakeven.missingDataColCount, 0, 'Every breakeven <td> must declare data-col');
        assert.equal(breakeven.missingBeforeLabelCount, 0, 'Every breakeven <td> must render a ::before label');
        assert.ok(
          breakeven.maxCellHorizontalOverflow <= 1,
          `Expected no clipped breakeven cell text (${vp.name}), got +${breakeven.maxCellHorizontalOverflow}px`
        );
        assert.ok(
          breakeven.maxCellRightOvershoot <= 1,
          `Expected breakeven cells to stay inside row bounds (${vp.name}), got +${breakeven.maxCellRightOvershoot.toFixed(1)}px`
        );

        assert.equal(breakeven.firstRowCells.length, 5, 'Expected 5 data cells in breakeven table');
        const expectedLabels = [
          '1회당 비용',
          '월 API 예상액',
          '손익분기 · 한도',
          '구독 실질 · 차액',
          '판정',
        ];
        expectedLabels.forEach((label, idx) => {
          const cell = breakeven.firstRowCells[idx];
          assert.equal(cell.col, String(idx + 1), `Expected data-col="${idx + 1}" on breakeven cell ${idx + 1}`);
          assert.ok(
            cell.beforeContent.includes(label),
            `Expected breakeven cell ${idx + 1} ::before to include "${label}", got ${cell.beforeContent}`
          );
        });

        const [c1, c2, c3, c4, c5] = breakeven.firstRowCells;
        assert.ok(Math.abs(c1.top - c2.top) <= 4, `Expected col 1 and col 2 to pair on one row (${vp.name})`);
        assert.ok(
          c3.width >= breakeven.rowWidth * 0.85,
          `Expected col 3 (손익분기 · 한도) to span full width (${c3.width.toFixed(1)} vs row ${breakeven.rowWidth.toFixed(1)})`
        );
        assert.ok(
          c4.width >= breakeven.rowWidth * 0.85,
          `Expected col 4 (구독 실질 · 차액) to span full width (${c4.width.toFixed(1)} vs row ${breakeven.rowWidth.toFixed(1)})`
        );
        assert.ok(
          c5.width >= breakeven.rowWidth * 0.85,
          `Expected col 5 (판정) to span full width (${c5.width.toFixed(1)} vs row ${breakeven.rowWidth.toFixed(1)})`
        );

        // Peer table on /calculator: WorkloadOptimizer
        const optimizer = await auditStackedTable(page, '[aria-labelledby="optimizer-table-caption"]');
        assert.ok(
          optimizer.regionOverflow <= 0 && optimizer.tableOverflow <= 0,
          `Expected 0px overflow on WorkloadOptimizer (${vp.name}), got region=${optimizer.regionOverflow}, table=${optimizer.tableOverflow}`
        );
        assert.equal(optimizer.missingDataColCount, 0, 'Every WorkloadOptimizer <td> must declare data-col');
        assert.equal(optimizer.missingBeforeLabelCount, 0, 'Every WorkloadOptimizer <td> must render a ::before label');
      } finally {
        await page.close();
      }
    });

    it(`/models table view has 0px overflow, 컨텍스트 label, and full-width pricing/plan rows at ${vp.name}`, async () => {
      assert.ok(browser, 'browser must be initialized');
      const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
      try {
        await page.goto(`${baseUrl}/models`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => !document.querySelector('astro-island[ssr]'), null, { timeout: 30_000 });
        const tableToggle = page.locator('button:has-text("원장 표")');
        await tableToggle.waitFor({ state: 'visible' });
        await tableToggle.click();
        await page.waitForSelector('[aria-labelledby="models-ledger-caption"] table.ledger-table-stacked tbody tr');

        const modelsAudit = await auditStackedTable(page, '[aria-labelledby="models-ledger-caption"]');
        assert.ok(
          modelsAudit.docOverflow <= 0,
          `Expected 0px document overflow on /models table view (${vp.name}), got +${modelsAudit.docOverflow}px`
        );
        assert.ok(
          modelsAudit.regionOverflow <= 0,
          `Expected 0px models table region overflow (${vp.name}), got +${modelsAudit.regionOverflow}px`
        );
        assert.ok(
          modelsAudit.tableOverflow <= 0,
          `Expected 0px models table overflow (${vp.name}), got +${modelsAudit.tableOverflow}px`
        );
        assert.equal(modelsAudit.missingDataColCount, 0, 'Every /models table <td> must declare data-col');
        assert.equal(modelsAudit.missingBeforeLabelCount, 0, 'Every /models table <td> must render a ::before label');
        assert.ok(
          modelsAudit.maxCellHorizontalOverflow <= 1,
          `Expected no clipped /models table cell text (${vp.name}), got +${modelsAudit.maxCellHorizontalOverflow}px`
        );

        assert.equal(modelsAudit.firstRowCells.length, 7, 'Expected 7 data cells in /models table');
        const col3 = modelsAudit.firstRowCells[2];
        const col4 = modelsAudit.firstRowCells[3];
        const col6 = modelsAudit.firstRowCells[5];
        const col7 = modelsAudit.firstRowCells[6];

        assert.equal(col3.col, '3', 'Context window cell must have data-col="3"');
        assert.ok(
          col3.beforeContent.includes('컨텍스트'),
          `Expected data-col="3" ::before to include "컨텍스트", got ${col3.beforeContent}`
        );
        assert.ok(
          col4.width >= modelsAudit.rowWidth * 0.85,
          `Expected col 4 (공식 단가) to span full width (${col4.width.toFixed(1)} vs row ${modelsAudit.rowWidth.toFixed(1)})`
        );
        assert.ok(
          col6.width >= modelsAudit.rowWidth * 0.85,
          `Expected col 6 (플랜) to span full width (${col6.width.toFixed(1)} vs row ${modelsAudit.rowWidth.toFixed(1)})`
        );
        assert.ok(
          col7.width >= modelsAudit.rowWidth * 0.85,
          `Expected col 7 (검증 일시) to span full width (${col7.width.toFixed(1)} vs row ${modelsAudit.rowWidth.toFixed(1)})`
        );

        // Verify plan chips wrap horizontally when a model belongs to multiple plans
        const chipWrapping = await page.evaluate(() => {
          const cells = Array.from(
            document.querySelectorAll<HTMLElement>(
              '[aria-labelledby="models-ledger-caption"] table.ledger-table-stacked tbody td[data-col="6"]'
            )
          );
          let checkedMultiChipRows = 0;
          let rowsWithHorizontalPair = 0;

          for (const td of cells) {
            const chips = Array.from(td.querySelectorAll<HTMLElement>('a, span.vr-badge, button')).filter(
              (el) => el.getBoundingClientRect().width > 0
            );
            if (chips.length < 2) continue;
            checkedMultiChipRows += 1;
            const rects = chips.map((el) => el.getBoundingClientRect());
            const hasSameRowPair = rects.some((r, i) =>
              rects.slice(i + 1).some((other) => Math.abs(r.top - other.top) <= 6)
            );
            if (hasSameRowPair) rowsWithHorizontalPair += 1;
          }

          return { checkedMultiChipRows, rowsWithHorizontalPair };
        });

        if (chipWrapping.checkedMultiChipRows > 0) {
          assert.ok(
            chipWrapping.rowsWithHorizontalPair > 0,
            `Expected multi-plan chip rows to wrap horizontally at ${vp.name} (${chipWrapping.rowsWithHorizontalPair}/${chipWrapping.checkedMultiChipRows})`
          );
        }
      } finally {
        await page.close();
      }
    });

    it(`TaskCostLeaderboard peer stacked table continues reporting 0px overflow at ${vp.name}`, async () => {
      assert.ok(browser, 'browser must be initialized');
      const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
      try {
        await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('[aria-labelledby="task-cost-caption"] table.ledger-table-stacked tbody tr');

        const leaderboard = await auditStackedTable(page, '[aria-labelledby="task-cost-caption"]');
        assert.ok(
          leaderboard.docOverflow <= 0,
          `Expected 0px document overflow on / (${vp.name}), got +${leaderboard.docOverflow}px`
        );
        assert.ok(
          leaderboard.regionOverflow <= 0 && leaderboard.tableOverflow <= 0,
          `Expected 0px overflow on TaskCostLeaderboard (${vp.name}), got region=${leaderboard.regionOverflow}, table=${leaderboard.tableOverflow}`
        );
        assert.equal(leaderboard.missingDataColCount, 0, 'Every TaskCostLeaderboard <td> must declare data-col');
        assert.equal(leaderboard.missingBeforeLabelCount, 0, 'Every TaskCostLeaderboard <td> must render a ::before label');
      } finally {
        await page.close();
      }
    });
  }

  it('preserves standard desktop table layout at 1280x800 on /calculator and /models', async () => {
    assert.ok(browser, 'browser must be initialized');
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await page.goto(`${baseUrl}/calculator`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[aria-labelledby="breakeven-caption"] table.ledger-table-stacked tbody tr');

      const calcDesktop = await page.evaluate(() => {
        const table = document.querySelector<HTMLTableElement>(
          '[aria-labelledby="breakeven-caption"] table.ledger-table-stacked'
        );
        const thead = table?.querySelector('thead');
        const td = table?.querySelector('tbody td[data-span="full"]');
        return {
          theadDisplay: thead ? getComputedStyle(thead).display : null,
          tdDisplay: td ? getComputedStyle(td).display : null,
        };
      });
      assert.equal(calcDesktop.theadDisplay, 'table-header-group', 'Desktop breakeven thead must stay visible');
      assert.equal(calcDesktop.tdDisplay, 'table-cell', 'Desktop breakeven data-span="full" td must stay table-cell');

      await page.goto(`${baseUrl}/models`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => !document.querySelector('astro-island[ssr]'), null, { timeout: 30_000 });
      await page.locator('button:has-text("원장 표")').click();
      await page.waitForSelector('[aria-labelledby="models-ledger-caption"] table.ledger-table-stacked tbody tr');

      const modelsDesktop = await page.evaluate(() => {
        const table = document.querySelector<HTMLTableElement>(
          '[aria-labelledby="models-ledger-caption"] table.ledger-table-stacked'
        );
        const thead = table?.querySelector('thead');
        const td = table?.querySelector('tbody td[data-span="full"]');
        return {
          theadDisplay: thead ? getComputedStyle(thead).display : null,
          tdDisplay: td ? getComputedStyle(td).display : null,
        };
      });
      assert.equal(modelsDesktop.theadDisplay, 'table-header-group', 'Desktop models thead must stay visible');
      assert.equal(modelsDesktop.tdDisplay, 'table-cell', 'Desktop models data-span="full" td must stay table-cell');
    } finally {
      await page.close();
    }
  });
});
