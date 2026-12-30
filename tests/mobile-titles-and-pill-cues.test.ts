import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Browser } from 'playwright';
import { launchTestBrowser, startAstroTestServer, type AstroTestServer } from './helpers/astro-test-server.ts';

const MOBILE_VIEWPORT = { width: 390, height: 844 } as const;
const DESKTOP_VIEWPORT = { width: 1280, height: 800 } as const;

describe('mobile two-line titles and shared ScrollablePillStrip cues', () => {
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

  it('wraps /models card headings without clipping and exposes interactive modality scroll cues at 390x844', async () => {
    assert.ok(browser, 'browser must be initialized');
    const page = await browser.newPage({ viewport: MOBILE_VIEWPORT });
    try {
      await page.goto(`${baseUrl}/models`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => !document.querySelector('astro-island[ssr]'), null, { timeout: 30_000 });
      await page.locator('article.ledger-card h2').first().waitFor({ state: 'visible' });

      // 1. Check that no visible model card heading is horizontally or vertically clipped
      const headingAudit = await page.evaluate(() => {
        const headings = Array.from(document.querySelectorAll<HTMLElement>('article.ledger-card h2'));
        return headings.map((h) => {
          const style = getComputedStyle(h);
          return {
            text: (h.textContent ?? '').trim(),
            scrollWidth: h.scrollWidth,
            clientWidth: h.clientWidth,
            scrollHeight: h.scrollHeight,
            clientHeight: h.clientHeight,
            textOverflow: style.textOverflow,
          };
        });
      });

      assert.ok(headingAudit.length > 0, 'Expected model cards on /models');
      const clippedHeadings = headingAudit.filter(
        (h) => h.scrollWidth > h.clientWidth + 1 || h.scrollHeight > h.clientHeight + 2
      );
      assert.deepEqual(
        clippedHeadings,
        [],
        `Expected zero clipped model headings on /models at 390x844, got: ${JSON.stringify(clippedHeadings)}`
      );

      // Specifically verify Anthropic Claude 5.5 models when searched
      const searchInput = page.locator('main input[type="search"]').first();
      await searchInput.fill('Anthropic: Claude');
      await page.waitForFunction(() => {
        const texts = Array.from(document.querySelectorAll('article.ledger-card h2')).map(
          (el) => (el.textContent ?? '').trim()
        );
        return (
          texts.some((t) => t.includes('Anthropic: Claude Haiku 5.5')) &&
          texts.some((t) => t.includes('Anthropic: Claude Sonnet 5.5')) &&
          texts.some((t) => t.includes('Anthropic: Claude Opus 5.5'))
        );
      });

      const anthropicAudit = await page.evaluate(() => {
        const headings = Array.from(document.querySelectorAll<HTMLElement>('article.ledger-card h2'));
        return headings.map((h) => ({
          text: (h.textContent ?? '').trim(),
          scrollWidth: h.scrollWidth,
          clientWidth: h.clientWidth,
          scrollHeight: h.scrollHeight,
          clientHeight: h.clientHeight,
        }));
      });
      for (const expectedName of [
        'Anthropic: Claude Haiku 5.5',
        'Anthropic: Claude Sonnet 5.5',
        'Anthropic: Claude Opus 5.5',
      ]) {
        const match = anthropicAudit.find((h) => h.text === expectedName);
        assert.ok(match, `Expected card heading "${expectedName}" to be visible`);
        assert.ok(
          match.scrollWidth <= match.clientWidth + 1 && match.scrollHeight <= match.clientHeight + 2,
          `Expected "${expectedName}" to render without clipping, got ${JSON.stringify(match)}`
        );
      }

      // 2. Verify right .pill-scroller-cue button on modality strip
      const nextCue = page.locator('[data-testid="modality-scroll-next"]');
      await nextCue.waitFor({ state: 'visible' });
      const nextLabel = await nextCue.getAttribute('aria-label');
      assert.ok(nextLabel && nextLabel.length > 0, 'Next cue button must have an accessible aria-label');
      const nextBox = await nextCue.boundingBox();
      assert.ok(nextBox && nextBox.width >= 24 && nextBox.height >= 24, 'Next cue must meet >=24x24px target size');

      // Keyboard focus works
      await nextCue.focus();
      assert.equal(
        await nextCue.evaluate((el) => document.activeElement === el),
        true,
        'Next cue button must be keyboard focusable'
      );

      // Clicking next cue scrolls 비디오 into view and reveals prev cue
      await nextCue.click();
      await page.waitForFunction(() => {
        const scroller = document.querySelector<HTMLElement>('[role="group"][aria-label="모달리티 필터"]');
        return Boolean(scroller && scroller.scrollLeft > 0);
      });

      const videoBtn = page.locator('[role="group"][aria-label="모달리티 필터"] button', { hasText: '비디오' });
      await page.waitForFunction(() => {
        const scroller = document.querySelector<HTMLElement>('[role="group"][aria-label="모달리티 필터"]');
        const btn = Array.from(scroller?.querySelectorAll<HTMLElement>('button') ?? []).find(
          (b) => b.textContent?.trim() === '비디오'
        );
        if (!scroller || !btn) return false;
        const sRect = scroller.getBoundingClientRect();
        const bRect = btn.getBoundingClientRect();
        return bRect.right <= sRect.right + 2 && bRect.left >= sRect.left - 2;
      });
      assert.equal(await videoBtn.isVisible(), true, '비디오 tab should be scrolled into view');

      const prevCue = page.locator('[data-testid="modality-scroll-prev"]');
      await prevCue.waitFor({ state: 'visible' });
      const prevLabel = await prevCue.getAttribute('aria-label');
      assert.ok(prevLabel && prevLabel.length > 0, 'Prev cue button must have an accessible aria-label');
    } finally {
      await page.close();
    }
  });

  it('exposes interactive category scroll cues on /plans at 390x844 and scrolls 팀 · 조직 into view', async () => {
    assert.ok(browser, 'browser must be initialized');
    const page = await browser.newPage({ viewport: MOBILE_VIEWPORT });
    try {
      await page.goto(`${baseUrl}/plans`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => !document.querySelector('astro-island[ssr]'), null, { timeout: 30_000 });

      const nextCue = page.locator('[data-testid="plan-category-scroll-next"]');
      await nextCue.waitFor({ state: 'visible' });
      const nextLabel = await nextCue.getAttribute('aria-label');
      assert.ok(nextLabel && nextLabel.length > 0, 'Plans next cue must have an accessible aria-label');
      const nextBox = await nextCue.boundingBox();
      assert.ok(nextBox && nextBox.width >= 24 && nextBox.height >= 24, 'Plans next cue must be >=24x24px');

      await nextCue.focus();
      assert.equal(
        await nextCue.evaluate((el) => document.activeElement === el),
        true,
        'Plans next cue must be keyboard focusable'
      );

      // Click next cue until 팀 · 조직 is fully inside the scroller viewport
      for (let i = 0; i < 3; i++) {
        const isInView = await page.evaluate(() => {
          const scroller = document.querySelector<HTMLElement>('[role="group"][aria-label="카테고리 필터 탭"]');
          const btn = Array.from(scroller?.querySelectorAll<HTMLElement>('button') ?? []).find(
            (b) => b.textContent?.trim() === '팀 · 조직'
          );
          if (!scroller || !btn) return false;
          const sRect = scroller.getBoundingClientRect();
          const bRect = btn.getBoundingClientRect();
          return bRect.right <= sRect.right + 2 && bRect.left >= sRect.left - 2;
        });
        if (isInView) break;
        if (await nextCue.isVisible()) {
          await nextCue.click();
          await page.waitForTimeout(350);
        }
      }

      const teamInView = await page.evaluate(() => {
        const scroller = document.querySelector<HTMLElement>('[role="group"][aria-label="카테고리 필터 탭"]');
        const btn = Array.from(scroller?.querySelectorAll<HTMLElement>('button') ?? []).find(
          (b) => b.textContent?.trim() === '팀 · 조직'
        );
        if (!scroller || !btn) return null;
        const sRect = scroller.getBoundingClientRect();
        const bRect = btn.getBoundingClientRect();
        return {
          inView: bRect.right <= sRect.right + 2 && bRect.left >= sRect.left - 2,
          scrollLeft: scroller.scrollLeft,
        };
      });
      assert.ok(teamInView && teamInView.inView, `Expected 팀 · 조직 to scroll into view, got ${JSON.stringify(teamInView)}`);

      const prevCue = page.locator('[data-testid="plan-category-scroll-prev"]');
      await prevCue.waitFor({ state: 'visible' });
    } finally {
      await page.close();
    }
  });

  it('renders all 8 quick-plan titles and credit subtitles on /calculator without ellipsis truncation at 390x844', async () => {
    assert.ok(browser, 'browser must be initialized');
    const page = await browser.newPage({ viewport: MOBILE_VIEWPORT });
    try {
      await page.goto(`${baseUrl}/calculator`, { waitUntil: 'networkidle' });

      const quickPlanGroup = page.locator('[role="group"][aria-label="빠른 월간 구독 기준선 선택"]');
      await quickPlanGroup.scrollIntoViewIfNeeded();
      await quickPlanGroup.waitFor({ state: 'visible' });

      const planAudit = await quickPlanGroup.evaluate((group) => {
        const buttons = Array.from(group.querySelectorAll<HTMLButtonElement>('button'));
        return buttons.map((btn) => {
          const textDivs = Array.from(btn.querySelectorAll<HTMLElement>(':scope > div:first-child > div'));
          const [titleEl, subtitleEl] = textDivs;
          return {
            title: titleEl?.textContent?.trim() ?? '',
            subtitle: subtitleEl?.textContent?.trim() ?? '',
            titleClipped: titleEl ? titleEl.scrollWidth > titleEl.clientWidth + 1 : true,
            subtitleClipped: subtitleEl ? subtitleEl.scrollWidth > subtitleEl.clientWidth + 1 : true,
            titleTextOverflow: titleEl ? getComputedStyle(titleEl).textOverflow : '',
            subtitleTextOverflow: subtitleEl ? getComputedStyle(subtitleEl).textOverflow : '',
          };
        });
      });

      assert.equal(planAudit.length, 8, `Expected 8 quick-plan buttons on /calculator, got ${planAudit.length}`);
      for (const item of planAudit) {
        assert.equal(item.titleClipped, false, `Quick-plan title "${item.title}" must not be clipped`);
        assert.equal(item.subtitleClipped, false, `Quick-plan subtitle "${item.subtitle}" for "${item.title}" must not be clipped`);
        assert.notEqual(item.titleTextOverflow, 'ellipsis', `Quick-plan title "${item.title}" must not use ellipsis`);
        assert.notEqual(item.subtitleTextOverflow, 'ellipsis', `Quick-plan subtitle "${item.subtitle}" must not use ellipsis`);
      }
    } finally {
      await page.close();
    }
  });

  it('renders leaderboard model names on / without clipping beside PARETO badges at 390x844', async () => {
    assert.ok(browser, 'browser must be initialized');
    const page = await browser.newPage({ viewport: MOBILE_VIEWPORT });
    try {
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      await page.waitForSelector('.ledger-table-region table.ledger-table tbody tr');

      const rowAudit = await page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll<HTMLElement>('.ledger-table-region tbody tr'));
        return rows.map((tr) => {
          const nameSpan = tr.querySelector<HTMLElement>('th .font-semibold');
          const paretoBadge = tr.querySelector<HTMLElement>('[data-testid="pareto-tooltip-trigger"]');
          return {
            name: nameSpan?.textContent?.trim() ?? '',
            hasPareto: Boolean(paretoBadge),
            scrollWidth: nameSpan?.scrollWidth ?? 0,
            clientWidth: nameSpan?.clientWidth ?? 0,
            textOverflow: nameSpan ? getComputedStyle(nameSpan).textOverflow : '',
          };
        });
      });

      assert.ok(rowAudit.length > 0, 'Expected leaderboard rows on /');
      for (const row of rowAudit) {
        assert.ok(
          row.scrollWidth <= row.clientWidth + 1,
          `Leaderboard model "${row.name}" must not clip horizontally on mobile (${row.scrollWidth} > ${row.clientWidth})`
        );
        assert.notEqual(row.textOverflow, 'ellipsis', `Leaderboard model "${row.name}" must not use ellipsis`);
      }
    } finally {
      await page.close();
    }
  });

  it('preserves desktop 1280x800 layouts with zero overflow across /, /models, /plans, /calculator, and /compare', async () => {
    assert.ok(browser, 'browser must be initialized');
    const page = await browser.newPage({ viewport: DESKTOP_VIEWPORT });
    try {
      for (const route of ['/', '/models', '/plans', '/calculator', '/compare']) {
        await page.goto(`${baseUrl}${route}`, { waitUntil: 'networkidle' });
        const overflow = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
        }));
        assert.ok(
          overflow.scrollWidth <= overflow.clientWidth,
          `Expected zero horizontal overflow on ${route} at 1280x800, got ${overflow.scrollWidth} > ${overflow.clientWidth}`
        );
      }
    } finally {
      await page.close();
    }
  });
});
