import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Browser, Page } from 'playwright';
import { launchTestBrowser, startAstroTestServer, type AstroTestServer } from './helpers/astro-test-server.ts';

const ROUTES = ['/', '/plans', '/models', '/calculator', '/compare', '/briefings'] as const;
const MOBILE_VIEWPORT = { width: 390, height: 844 } as const;
const MIN_TARGET_PX = 24;
const MIN_TOUCH_TARGET_PX = 44;

interface TargetViolation {
  tag: string;
  text: string;
  ariaLabel: string | null;
  className: string;
  width: number;
  height: number;
}

async function waitForRouteReady(page: Page, route: (typeof ROUTES)[number]): Promise<void> {
  await page.locator('footer a[href="/briefings"]').waitFor({ state: 'visible' });

  if (route === '/') {
    await page.locator('a[href^="/compare?type=models&ids="]').first().waitFor({ state: 'visible' });
  } else if (route === '/plans') {
    await page.locator('button.vr-card-title-btn').first().waitFor({ state: 'visible' });
  } else if (route === '/models') {
    await page.locator('main input[type="search"]').first().waitFor({ state: 'visible' });
  } else if (route === '/calculator') {
    await page.locator('button', { hasText: '제외된 모델' }).first().waitFor({ state: 'visible' });
  } else if (route === '/compare') {
    await page.locator('main button.vr-preset-tab').first().waitFor({ state: 'visible' });
  }
}

async function auditSub24pxTargets(page: Page, route: string): Promise<TargetViolation[]> {
  return page.evaluate(
    ({ currentRoute, minPx }) => {
      const selector = [
        'a[href]',
        'button',
        'input:not([type="hidden"])',
        'select',
        'textarea',
        'summary',
        '[role="button"]',
        '[role="link"]',
        '[role="tab"]',
      ].join(', ');

      const violations: TargetViolation[] = [];
      const elements = document.querySelectorAll<HTMLElement>(selector);

      for (const el of elements) {
        if (el.hasAttribute('hidden') || el.closest('[hidden]')) continue;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') continue;

        const rect = el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;

        // Explicit allowlist of out-of-scope controls tracked under separate issues:
        // 1. Visually-hidden `.skip-link` (expands to full size on keyboard focus).
        // 2. Leaderboard `InfoTooltip` badge/score trigger buttons on `/` (tracked separately under Web Accessibility).
        // 3. `/compare` table header remove buttons (tracked separately in the `/compare` clipping insight).
        const isSkipLink = el.classList.contains('skip-link');
        const isLeaderboardTooltipBadge =
          currentRoute === '/' &&
          el.tagName === 'BUTTON' &&
          el.hasAttribute('aria-expanded') &&
          Boolean(el.closest('table'));
        const isCompareTableRemoveBtn =
          currentRoute === '/compare' &&
          el.tagName === 'BUTTON' &&
          el.classList.contains('vr-icon-btn') &&
          (el.getAttribute('aria-label') ?? '').endsWith('비교에서 제거');

        if (isSkipLink || isLeaderboardTooltipBadge || isCompareTableRemoveBtn) continue;

        const width = Math.round(rect.width * 10) / 10;
        const height = Math.round(rect.height * 10) / 10;
        if (width < minPx || height < minPx) {
          violations.push({
            tag: el.tagName.toLowerCase(),
            text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60),
            ariaLabel: el.getAttribute('aria-label'),
            className: typeof el.className === 'string' ? el.className : '',
            width,
            height,
          });
        }
      }

      return violations;
    },
    { currentRoute: route, minPx: MIN_TARGET_PX }
  );
}

describe('Mobile touch-target accessibility guard (390x844)', () => {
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

  for (const route of ROUTES) {
    it(`has zero non-badge interactive targets below 24px and 44px footer link on ${route}`, async () => {
      assert.ok(browser, 'Browser must be launched');
      const context = await browser.newContext({ viewport: MOBILE_VIEWPORT });
      const page = await context.newPage();

      try {
        await page.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded' });
        await waitForRouteReady(page, route);

        const violations = await auditSub24pxTargets(page, route);
        assert.deepEqual(
          violations,
          [],
          `Expected 0 non-badge interactive targets below ${MIN_TARGET_PX}px on ${route} (${MOBILE_VIEWPORT.width}x${MOBILE_VIEWPORT.height}), found ${violations.length}:\n${JSON.stringify(
            violations,
            null,
            2
          )}`
        );

        const footerLink = page.locator('footer a[href="/briefings"]');
        const footerBox = await footerLink.boundingBox();
        assert.ok(footerBox, `Expected footer briefing link bounding box on ${route}`);
        assert.ok(
          footerBox.height >= MIN_TOUCH_TARGET_PX,
          `Expected footer link on ${route} to be >= ${MIN_TOUCH_TARGET_PX}px tall on mobile, got ${footerBox.height}px`
        );
      } finally {
        await context.close();
      }
    });
  }

  it('enforces >= 44px touch targets for plan titles, 원장, and 비교 buttons on /plans without overflow', async () => {
    assert.ok(browser, 'Browser must be launched');
    const context = await browser.newContext({ viewport: MOBILE_VIEWPORT });
    const page = await context.newPage();

    try {
      await page.goto(`${baseUrl}/plans`, { waitUntil: 'domcontentloaded' });
      await waitForRouteReady(page, '/plans');

      const titleButtons = page.locator('button.vr-card-title-btn');
      const ledgerButtons = page.locator('article button', { hasText: '원장' });
      const compareButtons = page.locator('article button', { hasText: '비교' });

      const titleCount = await titleButtons.count();
      const ledgerCount = await ledgerButtons.count();
      const compareCount = await compareButtons.count();

      assert.ok(titleCount > 0, 'Expected at least one plan-title button on /plans');
      assert.equal(ledgerCount, titleCount, 'Expected one 원장 button per plan card');
      assert.equal(compareCount, titleCount, 'Expected one 비교 button per plan card');

      for (const [label, locator, count] of [
        ['plan-title', titleButtons, titleCount],
        ['원장', ledgerButtons, ledgerCount],
        ['비교', compareButtons, compareCount],
      ] as const) {
        for (let i = 0; i < count; i++) {
          const box = await locator.nth(i).boundingBox();
          assert.ok(box, `Expected bounding box for ${label} button #${i}`);
          assert.ok(
            box.height >= MIN_TOUCH_TARGET_PX,
            `Expected ${label} button #${i} height >= ${MIN_TOUCH_TARGET_PX}px, got ${box.height}px`
          );
        }
      }

      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      assert.ok(
        overflow.scrollWidth <= overflow.clientWidth,
        `Expected no horizontal overflow on /plans at 390px, got scrollWidth=${overflow.scrollWidth} > clientWidth=${overflow.clientWidth}`
      );
    } finally {
      await context.close();
    }
  });

  it('enforces >= 44px touch targets for homepage inline CTA links on / without overflow', async () => {
    assert.ok(browser, 'Browser must be launched');
    const context = await browser.newContext({ viewport: MOBILE_VIEWPORT });
    const page = await context.newPage();

    try {
      await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
      await waitForRouteReady(page, '/');

      const ctaPatterns = [
        { selector: 'main a[href="/plans"]', text: /구독 플랜 \d+개 비교/ },
        { selector: 'main a[href="/models"]', text: /전체 \d+개 모델 보기 →/ },
        { selector: 'main a[href="/plans"]', text: /구독 플랜 \d+개 →/ },
        { selector: 'main a[href="/briefings"]', text: /브리핑 전체 →/ },
      ];

      for (const { selector, text } of ctaPatterns) {
        const link = page.locator(selector, { hasText: text }).first();
        await link.waitFor({ state: 'visible' });
        const box = await link.boundingBox();
        assert.ok(box, `Expected bounding box for homepage CTA matching ${text}`);
        assert.ok(
          box.height >= MIN_TOUCH_TARGET_PX,
          `Expected homepage CTA matching ${text} height >= ${MIN_TOUCH_TARGET_PX}px, got ${box.height}px`
        );
      }

      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      assert.ok(
        overflow.scrollWidth <= overflow.clientWidth,
        `Expected no horizontal overflow on / at 390px, got scrollWidth=${overflow.scrollWidth} > clientWidth=${overflow.clientWidth}`
      );
    } finally {
      await context.close();
    }
  });

  it('enforces >= 44px touch target for excluded-models disclosure button on /calculator without overflow', async () => {
    assert.ok(browser, 'Browser must be launched');
    const context = await browser.newContext({ viewport: MOBILE_VIEWPORT });
    const page = await context.newPage();

    try {
      await page.goto(`${baseUrl}/calculator`, { waitUntil: 'domcontentloaded' });
      await waitForRouteReady(page, '/calculator');

      const disclosureBtn = page.locator('button', { hasText: /제외된 모델 \d+개 사유 투명 공개/ }).first();
      await disclosureBtn.waitFor({ state: 'visible' });
      const box = await disclosureBtn.boundingBox();
      assert.ok(box, 'Expected bounding box for excluded-models disclosure button');
      assert.ok(
        box.height >= MIN_TOUCH_TARGET_PX,
        `Expected excluded-models disclosure button height >= ${MIN_TOUCH_TARGET_PX}px, got ${box.height}px`
      );

      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      assert.ok(
        overflow.scrollWidth <= overflow.clientWidth,
        `Expected no horizontal overflow on /calculator at 390px, got scrollWidth=${overflow.scrollWidth} > clientWidth=${overflow.clientWidth}`
      );
    } finally {
      await context.close();
    }
  });
});
