import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Browser, Page } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import { launchTestBrowser, startAstroTestServer, type AstroTestServer } from './helpers/astro-test-server.ts';

const ROUTES = ['/', '/models', '/plans', '/calculator', '/compare', '/briefings'] as const;
const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

async function getAccessibleName(page: Page, selector: string, index = 0): Promise<string> {
  const snapshot = await page.locator(selector).nth(index).ariaSnapshot();
  const match = snapshot.match(/^-\s+'?link\s+"([^"]+)"'?/m);
  assert.ok(match, `Expected link accessible name in ariaSnapshot for ${selector}[${index}], got:\n${snapshot}`);
  return match[1].trim();
}

describe('WCAG 2.2 SC 2.5.3 Label in Name accessibility audit', () => {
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
    for (const route of ROUTES) {
      it(`has zero label-content-name-mismatch violations on ${route} (${viewport.name} ${viewport.width}x${viewport.height})`, async () => {
        assert.ok(browser, 'Browser must be launched');
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
        });
        const page = await context.newPage();

        try {
          await page.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded' });
          await page.locator('header .brand-lockup a[href="/"]').waitFor({ state: 'visible' });

          if (route === '/') {
            await page.locator('a[href^="/compare?type=models&ids="]').first().waitFor({ state: 'visible' });
          }

          const results = await new AxeBuilder({ page })
            .withRules(['label-content-name-mismatch'])
            .analyze();

          assert.equal(
            results.violations.length,
            0,
            `Expected 0 label-content-name-mismatch violations on ${route} (${viewport.name}), found ${results.violations.length}: ${JSON.stringify(
              results.violations.map((v) => ({
                id: v.id,
                nodes: v.nodes.map((n) => ({ html: n.html, failureSummary: n.failureSummary })),
              })),
              null,
              2
            )}`
          );
        } finally {
          await context.close();
        }
      });
    }
  }

  it('computes expected accessible names for header home link and leaderboard compare links', async () => {
    assert.ok(browser, 'Browser must be launched');
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();

    try {
      await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
      const homeLink = page.locator('header .brand-lockup a[href="/"]');
      await homeLink.waitFor({ state: 'visible' });

      assert.equal(await homeLink.getAttribute('aria-label'), null);
      const homeLinkName = await getAccessibleName(page, 'header .brand-lockup a[href="/"]');
      assert.equal(homeLinkName, 'ValueRate AI 홈으로 이동');

      const badgeInsideLink = await homeLink.locator('text=1차 검증').count();
      assert.equal(badgeInsideLink, 0, 'provenance badge must be outside the home <a> link');

      const disclosureInLockup = await page
        .locator('header .brand-lockup > details[data-provenance-disclosure]', { hasText: '1차 검증' })
        .count();
      assert.equal(disclosureInLockup, 1, 'provenance disclosure must be a sibling inside .brand-lockup');

      const compareLinks = page.locator('a[href^="/compare?type=models&ids="]');
      await compareLinks.first().waitFor({ state: 'visible' });
      const compareCount = await compareLinks.count();
      assert.ok(compareCount > 0, 'Expected at least one leaderboard compare link');

      for (let i = 0; i < compareCount; i++) {
        const link = compareLinks.nth(i);
        assert.equal(await link.getAttribute('aria-label'), null, `Compare link #${i} must not use aria-label`);
        const accName = await getAccessibleName(page, 'a[href^="/compare?type=models&ids="]', i);
        assert.match(
          accName,
          /^비교 .+ 모델$/,
          `Compare link #${i} accessible name "${accName}" must start with standalone "비교 " and include model context`
        );
      }
    } finally {
      await context.close();
    }
  });
});
