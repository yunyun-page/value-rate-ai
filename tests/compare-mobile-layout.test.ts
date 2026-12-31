import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Browser } from 'playwright';
import { launchTestBrowser, startAstroTestServer, type AstroTestServer } from './helpers/astro-test-server.ts';

const MOBILE_VIEWPORTS = [
  { name: '390x844', width: 390, height: 844 },
  { name: '320x568', width: 320, height: 568 },
] as const;

const COMPARE_MODES = [
  { mode: 'plans', path: '/compare', cardAria: '구독 플랜 항목별 비교 카드' },
  { mode: 'models', path: '/compare?type=models', cardAria: 'AI 모델 항목별 비교 카드' },
] as const;

describe('compare mobile cards, collapsible picker, touch targets, and Korean labels', () => {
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
    for (const cfg of COMPARE_MODES) {
      it(`renders zero-overflow mobile cards above the fold on ${cfg.mode} (${vp.name})`, async () => {
        assert.ok(browser, 'browser must be initialized');
        const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
        try {
          await page.goto(`${baseUrl}${cfg.path}`, { waitUntil: 'domcontentloaded' });
          const cardsSection = page.locator(`section[aria-label="${cfg.cardAria}"]`);
          await cardsSection.waitFor({ state: 'visible' });

          const toggleBtn = page.locator('button[aria-controls="compare-picker-panel"]');
          await toggleBtn.waitFor({ state: 'visible' });
          assert.equal(await toggleBtn.getAttribute('aria-expanded'), 'false');

          const pickerPanel = page.locator('#compare-picker-panel');
          assert.equal(await pickerPanel.isVisible(), false, 'picker panel should be collapsed initially on mobile');

          const metrics = await page.evaluate((cardAria) => {
            const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
            const cards = document.querySelector<HTMLElement>(`section[aria-label="${cardAria}"]`);
            const firstCard = cards?.querySelector<HTMLElement>('article');
            const desktopTable = document.querySelector<HTMLElement>('.ledger-table-region');

            const removeButtons = Array.from(
              document.querySelectorAll<HTMLButtonElement>('button[aria-label$="비교에서 제거"]')
            )
              .map((btn) => {
                const rect = btn.getBoundingClientRect();
                return { label: btn.getAttribute('aria-label') ?? '', width: rect.width, height: rect.height };
              })
              .filter((b) => b.width > 0 || b.height > 0);

            const cardTexts = Array.from(cards?.querySelectorAll<HTMLElement>('article') ?? []).map((article) => ({
              heading: article.querySelector('h2')?.textContent?.trim() ?? '',
              body: article.querySelector('dl')?.textContent?.trim() ?? '',
            }));

            return {
              docOverflow,
              firstCardTop: firstCard ? firstCard.getBoundingClientRect().top : null,
              desktopTableVisible: desktopTable ? getComputedStyle(desktopTable).display !== 'none' : false,
              removeButtons,
              cardTexts,
            };
          }, cfg.cardAria);

          assert.ok(
            metrics.docOverflow <= 0,
            `Expected zero horizontal overflow on ${cfg.mode} (${vp.name}), got +${metrics.docOverflow}px`
          );
          assert.equal(metrics.desktopTableVisible, false, 'desktop table should be hidden on mobile');
          assert.ok(
            metrics.firstCardTop !== null && metrics.firstCardTop < vp.height,
            `Expected first comparison card above fold (< ${vp.height}px), got y=${metrics.firstCardTop}`
          );

          assert.ok(metrics.removeButtons.length > 0, 'Expected visible selected-item remove buttons');
          for (const btn of metrics.removeButtons) {
            assert.ok(
              btn.width >= 28 && btn.height >= 28,
              `Remove button "${btn.label}" must be >= 28x28px, got ${btn.width.toFixed(1)}x${btn.height.toFixed(1)}`
            );
          }

          if (cfg.mode === 'plans') {
            const tasksCard = metrics.cardTexts.find((c) => c.heading === '적합 작업');
            assert.ok(tasksCard, 'Expected 적합 작업 card in plans mode');
            assert.doesNotMatch(
              tasksCard.body,
              /\b(coding|chat|summarize|reasoning|multimodal)\b/i,
              `적합 작업 should render Korean labels, got: ${tasksCard.body}`
            );
            assert.match(tasksCard.body, /(코딩|대화|요약|추론|멀티모달)/);

            const actionCard = metrics.cardTexts.find((c) => c.heading === '요금 원장 열기');
            assert.ok(actionCard, 'Expected 요금 원장 열기 action card in plans mode');
          } else {
            const tierCard = metrics.cardTexts.find((c) => c.heading === '성능 티어');
            assert.ok(tierCard, 'Expected 성능 티어 card in models mode');
            assert.doesNotMatch(
              tierCard.body,
              /\b(frontier|balanced|economy)\b/i,
              `성능 티어 should render Korean labels, got: ${tierCard.body}`
            );
            assert.match(tierCard.body, /(프론티어|균형형|경제형)/);

            const actionCard = metrics.cardTexts.find((c) => c.heading === '제공 구독 플랜');
            assert.ok(actionCard, 'Expected 제공 구독 플랜 action card in models mode');
          }

          // Toggle picker open and closed
          await toggleBtn.click();
          assert.equal(await toggleBtn.getAttribute('aria-expanded'), 'true');
          assert.equal(await pickerPanel.isVisible(), true);
          await toggleBtn.click();
          assert.equal(await toggleBtn.getAttribute('aria-expanded'), 'false');
          assert.equal(await pickerPanel.isVisible(), false);
        } finally {
          await page.close();
        }
      });
    }
  }

  it('auto-expands the mobile picker when the last selected item is removed', async () => {
    assert.ok(browser, 'browser must be initialized');
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
      await page.goto(`${baseUrl}/compare`, { waitUntil: 'domcontentloaded' });
      const toggleBtn = page.locator('button[aria-controls="compare-picker-panel"]');
      await toggleBtn.waitFor({ state: 'visible' });
      assert.equal(await toggleBtn.getAttribute('aria-expanded'), 'false');

      const chipRemoveButtons = page.locator('section[aria-label="비교 대상 선택"] button[aria-label$="비교에서 제거"]');
      await chipRemoveButtons.first().waitFor({ state: 'visible' });
      const initialCount = await chipRemoveButtons.count();
      assert.ok(initialCount > 0, 'Expected hydrated selected chips before removal');
      while ((await chipRemoveButtons.count()) > 0) {
        await chipRemoveButtons.first().click();
      }

      assert.equal(await toggleBtn.getAttribute('aria-expanded'), 'true');
      assert.equal(await page.locator('#compare-picker-panel').isVisible(), true);
    } finally {
      await page.close();
    }
  });

  it('shows the desktop comparison table above the fold with a collapsed picker, then expands the picker on demand', async () => {
    assert.ok(browser, 'browser must be initialized');
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await page.goto(`${baseUrl}/compare`, { waitUntil: 'domcontentloaded' });
      await page.locator('.ledger-table-region table.ledger-table tbody tr').first().waitFor({ state: 'visible' });

      const toggleBtn = page.locator('button[aria-controls="compare-picker-panel"]');
      await toggleBtn.waitFor({ state: 'visible' });
      assert.equal(await toggleBtn.getAttribute('aria-expanded'), 'false');
      assert.equal(
        await page.locator('#compare-picker-panel').isVisible(),
        false,
        'picker panel should be collapsed by default on desktop'
      );

      const collapsedMetrics = await page.evaluate(() => {
        const table = document.querySelector<HTMLElement>('.ledger-table-region table.ledger-table');
        const mobileCards = document.querySelector<HTMLElement>('section[aria-label="구독 플랜 항목별 비교 카드"]');
        return {
          tableTop: table ? table.getBoundingClientRect().top : null,
          mobileCardsVisible: mobileCards ? getComputedStyle(mobileCards).display !== 'none' : false,
        };
      });
      assert.ok(
        collapsedMetrics.tableTop !== null && collapsedMetrics.tableTop < 800,
        `Expected desktop comparison table above the fold (< 800px), got top=${collapsedMetrics.tableTop}`
      );
      assert.equal(collapsedMetrics.mobileCardsVisible, false, 'mobile cards should be hidden on desktop');

      await toggleBtn.click();
      assert.equal(await toggleBtn.getAttribute('aria-expanded'), 'true');
      assert.equal(await page.locator('#compare-picker-panel').isVisible(), true, 'picker should expand on desktop');

      const headerButtons = await page.evaluate(() =>
        Array.from(
          document.querySelectorAll<HTMLButtonElement>('.ledger-table thead button[aria-label$="비교에서 제거"]')
        ).map((btn) => {
          const rect = btn.getBoundingClientRect();
          return { width: rect.width, height: rect.height };
        })
      );
      assert.ok(headerButtons.length > 0, 'Expected desktop table header remove buttons');
      for (const btn of headerButtons) {
        assert.ok(
          btn.width >= 28 && btn.height >= 28,
          `Desktop header remove button must be >= 28x28px, got ${btn.width.toFixed(1)}x${btn.height.toFixed(1)}`
        );
      }
    } finally {
      await page.close();
    }
  });
});
