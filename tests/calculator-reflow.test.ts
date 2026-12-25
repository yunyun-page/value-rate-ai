import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Browser } from 'playwright';
import { launchTestBrowser, startAstroTestServer, type AstroTestServer } from './helpers/astro-test-server.ts';

describe('calculator 320px reflow layout', () => {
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

  it('reflows ranking header and token badge within 320x640 viewport for default and large custom token counts', async () => {
    assert.ok(browser, 'browser must be initialized');
    const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
    try {
      await page.goto(`${baseUrl}/calculator`, { waitUntil: 'networkidle' });
      await page.waitForSelector('section[aria-label="제약 충족 모델 순위"] h3');
      await page.waitForSelector('#opt-input-tokens');

      const measureReflow = async () =>
        page.evaluate(() => {
          const section = document.querySelector<HTMLElement>('section[aria-label="제약 충족 모델 순위"]');
          const heading = section?.querySelector<HTMLElement>('h3');
          const badge = section?.querySelector<HTMLElement>('.vr-badge');
          if (!section || !heading || !badge) return null;

          const headingRect = heading.getBoundingClientRect();
          const badgeRect = badge.getBoundingClientRect();
          const badgeStyle = getComputedStyle(badge);

          return {
            innerWidth: window.innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            headingRight: headingRect.right,
            badgeRight: badgeRect.right,
            badgeWidth: badgeRect.width,
            badgeText: badge.textContent?.trim() ?? '',
            badgeWhiteSpace: badgeStyle.whiteSpace,
            badgeMaxWidth: badgeStyle.maxWidth,
          };
        });

      const defaultMetrics = await measureReflow();
      assert.ok(defaultMetrics, 'ranking header and token badge should render on /calculator');
      assert.ok(
        defaultMetrics.scrollWidth <= defaultMetrics.innerWidth,
        `Expected no horizontal overflow at 320px (default preset), got scrollWidth=${defaultMetrics.scrollWidth} > innerWidth=${defaultMetrics.innerWidth}`
      );
      assert.ok(
        defaultMetrics.headingRight <= defaultMetrics.innerWidth + 1,
        `Expected ranking heading to stay within 320px viewport, got right=${defaultMetrics.headingRight.toFixed(1)}`
      );
      assert.ok(
        defaultMetrics.badgeRight <= defaultMetrics.innerWidth + 1,
        `Expected token badge to stay within 320px viewport, got right=${defaultMetrics.badgeRight.toFixed(1)}`
      );
      assert.equal(defaultMetrics.badgeWhiteSpace, 'normal');
      assert.equal(defaultMetrics.badgeMaxWidth, '100%');

      // Enter large custom token counts to verify long badge text wraps internally without overflow
      await page.fill('#opt-input-tokens', '999999999');
      await page.fill('#opt-cached-tokens', '888888888');
      await page.fill('#opt-output-tokens', '777777777');

      await page.waitForFunction(() => {
        const badge = document.querySelector<HTMLElement>('section[aria-label="제약 충족 모델 순위"] .vr-badge');
        return Boolean(badge?.textContent?.includes('999,999,999'));
      });

      const largeTokenMetrics = await measureReflow();
      assert.ok(largeTokenMetrics, 'ranking header and token badge should remain rendered after custom token update');
      assert.ok(
        largeTokenMetrics.badgeText.includes('999,999,999') &&
          largeTokenMetrics.badgeText.includes('888,888,888') &&
          largeTokenMetrics.badgeText.includes('777,777,777'),
        `Expected token badge to reflect large custom token counts, got "${largeTokenMetrics.badgeText}"`
      );
      assert.ok(
        largeTokenMetrics.scrollWidth <= largeTokenMetrics.innerWidth,
        `Expected no horizontal overflow at 320px (large custom tokens), got scrollWidth=${largeTokenMetrics.scrollWidth} > innerWidth=${largeTokenMetrics.innerWidth}`
      );
      assert.ok(
        largeTokenMetrics.badgeRight <= largeTokenMetrics.innerWidth + 1,
        `Expected large token badge to stay within 320px viewport, got right=${largeTokenMetrics.badgeRight.toFixed(1)}`
      );
    } finally {
      await page.close();
    }
  });

  it('keeps ranking header and token badge on one line at 1280x800 desktop without overflow', async () => {
    assert.ok(browser, 'browser must be initialized');
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await page.goto(`${baseUrl}/calculator`, { waitUntil: 'networkidle' });
      await page.waitForSelector('section[aria-label="제약 충족 모델 순위"] h3');

      const desktopMetrics = await page.evaluate(() => {
        const section = document.querySelector<HTMLElement>('section[aria-label="제약 충족 모델 순위"]');
        const heading = section?.querySelector<HTMLElement>('h3');
        const badge = section?.querySelector<HTMLElement>('.vr-badge');
        if (!section || !heading || !badge) return null;

        const headingRect = heading.getBoundingClientRect();
        const badgeRect = badge.getBoundingClientRect();

        return {
          innerWidth: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          headingTop: headingRect.top,
          headingBottom: headingRect.bottom,
          badgeTop: badgeRect.top,
          badgeBottom: badgeRect.bottom,
          badgeLeft: badgeRect.left,
          headingRight: headingRect.right,
        };
      });

      assert.ok(desktopMetrics, 'ranking header and token badge should render on desktop');
      assert.ok(
        desktopMetrics.scrollWidth <= desktopMetrics.innerWidth,
        `Expected no horizontal overflow at 1280px, got scrollWidth=${desktopMetrics.scrollWidth} > innerWidth=${desktopMetrics.innerWidth}`
      );
      assert.ok(
        desktopMetrics.badgeLeft >= desktopMetrics.headingRight - 1,
        `Expected token badge to sit beside heading on desktop (badgeLeft=${desktopMetrics.badgeLeft}, headingRight=${desktopMetrics.headingRight})`
      );
      assert.ok(
        desktopMetrics.badgeTop < desktopMetrics.headingBottom && desktopMetrics.badgeBottom > desktopMetrics.headingTop,
        'Expected heading and token badge to align on the same horizontal row on desktop'
      );
    } finally {
      await page.close();
    }
  });

  it('frames excluded models disclosure with surface-frame, toggles cleanly, and avoids 320px overflow', async () => {
    assert.ok(browser, 'browser must be initialized');
    const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
    try {
      await page.goto(`${baseUrl}/calculator`, { waitUntil: 'networkidle' });
      const toggle = page.locator('section[aria-label="제약 충족 모델 순위"] button', {
        hasText: '제외된 모델',
      });
      await toggle.waitFor({ state: 'visible' });

      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');

      const collapsedMetrics = await toggle.evaluate((button) => {
        const wrapper = button.parentElement;
        if (!wrapper) return null;
        const style = getComputedStyle(wrapper);
        return {
          className: wrapper.className,
          backgroundColor: style.backgroundColor,
          borderTopWidth: style.borderTopWidth,
          borderTopStyle: style.borderTopStyle,
          borderTopLeftRadius: parseFloat(style.borderTopLeftRadius),
          innerWidth: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
        };
      });

      assert.ok(collapsedMetrics, 'excluded models disclosure wrapper should exist');
      assert.ok(
        collapsedMetrics.className.includes('surface-frame'),
        `Expected wrapper to use surface-frame class, got "${collapsedMetrics.className}"`
      );
      assert.notEqual(
        collapsedMetrics.backgroundColor,
        'rgba(0, 0, 0, 0)',
        'Expected non-transparent background color on excluded models disclosure wrapper'
      );
      assert.notEqual(
        collapsedMetrics.backgroundColor,
        'transparent',
        'Expected non-transparent background color on excluded models disclosure wrapper'
      );
      assert.equal(collapsedMetrics.borderTopWidth, '1px');
      assert.equal(collapsedMetrics.borderTopStyle, 'solid');
      assert.ok(
        collapsedMetrics.borderTopLeftRadius > 0,
        `Expected positive border-radius, got ${collapsedMetrics.borderTopLeftRadius}`
      );
      assert.ok(
        collapsedMetrics.scrollWidth <= collapsedMetrics.innerWidth,
        `Expected no horizontal overflow at 320px (collapsed), got scrollWidth=${collapsedMetrics.scrollWidth} > innerWidth=${collapsedMetrics.innerWidth}`
      );

      // Expand disclosure and verify excluded model cards render without 320px overflow
      await toggle.click();
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true');

      const expandedMetrics = await toggle.evaluate((button) => {
        const wrapper = button.parentElement;
        const grid = wrapper?.querySelector<HTMLElement>('.grid');
        return {
          hasGrid: Boolean(grid),
          cardCount: grid ? grid.children.length : 0,
          innerWidth: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
        };
      });

      assert.equal(expandedMetrics.hasGrid, true, 'Expected excluded models grid to render when expanded');
      assert.ok(expandedMetrics.cardCount > 0, 'Expected at least one excluded model card when expanded');
      assert.ok(
        expandedMetrics.scrollWidth <= expandedMetrics.innerWidth,
        `Expected no horizontal overflow at 320px (expanded), got scrollWidth=${expandedMetrics.scrollWidth} > innerWidth=${expandedMetrics.innerWidth}`
      );

      // Collapse disclosure again
      await toggle.click();
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      const gridCountAfterCollapse = await toggle.evaluate(
        (button) => button.parentElement?.querySelectorAll('.grid').length ?? 0
      );
      assert.equal(gridCountAfterCollapse, 0, 'Expected excluded models grid to collapse on second click');
    } finally {
      await page.close();
    }
  });
});
