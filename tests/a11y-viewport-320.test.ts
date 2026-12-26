import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Browser } from 'playwright';
import { launchTestBrowser, startAstroTestServer, type AstroTestServer } from './helpers/astro-test-server';

const ROUTES = ['/', '/plans', '/models', '/calculator', '/compare', '/briefings'] as const;

describe('320px viewport horizontal scroll guard', () => {
  let server: AstroTestServer | undefined;
  let browser: Browser | undefined;

  before(async () => {
    server = await startAstroTestServer();
    browser = await launchTestBrowser();
  });

  after(async () => {
    await browser?.close();
    await server?.close();
  });

  for (const route of ROUTES) {
    it(`keeps no horizontal page scroll from 320px up on ${route}`, async () => {
      assert.ok(browser, 'Browser must be launched');
      const context = await browser.newContext({ viewport: { width: 320, height: 800 } });
      const page = await context.newPage();
      try {
        await page.goto(`${server!.baseUrl}${route === '/' ? '/' : route}`, { waitUntil: 'networkidle' });
        const metrics = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
        }));
        assert.ok(
          metrics.scrollWidth <= metrics.clientWidth + 1,
          `${route}: horizontal overflow scrollWidth=${metrics.scrollWidth} > clientWidth=${metrics.clientWidth}`
        );
      } finally {
        await context.close();
      }
    });
  }
});
