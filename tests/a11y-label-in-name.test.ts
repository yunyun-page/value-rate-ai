import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import AxeBuilder from '@axe-core/playwright';

const ROUTES = ['/', '/models', '/plans', '/calculator', '/compare', '/briefings'] as const;
const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

const SYSTEM_CHROMIUM_PATHS = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

async function getFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Failed to allocate free port')));
        return;
      }
      const { port } = address;
      server.close(() => resolvePort(port));
    });
  });
}

async function waitForServer(url: string, proc: ChildProcess, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`Astro dev server exited early with code ${proc.exitCode}`);
    }
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Server not ready yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for Astro dev server at ${url}`);
}

async function launchBrowser(): Promise<Browser> {
  const envExecutable = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (envExecutable) {
    return chromium.launch({
      headless: true,
      executablePath: envExecutable,
      args: ['--no-sandbox'],
    });
  }

  try {
    return await chromium.launch({
      headless: true,
      args: ['--no-sandbox'],
    });
  } catch (err) {
    const systemPath = SYSTEM_CHROMIUM_PATHS.find((p) => existsSync(p));
    if (!systemPath) {
      throw err;
    }
    return chromium.launch({
      headless: true,
      executablePath: systemPath,
      args: ['--no-sandbox'],
    });
  }
}

async function getAccessibleName(page: Page, selector: string, index = 0): Promise<string> {
  const snapshot = await page.locator(selector).nth(index).ariaSnapshot();
  const match = snapshot.match(/^-\s+'?link\s+"([^"]+)"'?/m);
  assert.ok(match, `Expected link accessible name in ariaSnapshot for ${selector}[${index}], got:\n${snapshot}`);
  return match[1].trim();
}

describe('WCAG 2.2 SC 2.5.3 Label in Name accessibility audit', () => {
  let serverProc: ChildProcess | undefined;
  let browser: Browser | undefined;
  let baseUrl = '';

  before(async () => {
    const port = await getFreePort();
    baseUrl = `http://127.0.0.1:${port}`;
    const astroBin = resolve(process.cwd(), 'node_modules/astro/astro.js');
    serverProc = spawn(process.execPath, [astroBin, 'dev', '--host', '127.0.0.1', '--port', String(port)], {
      cwd: process.cwd(),
      stdio: 'pipe',
      env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' },
    });

    await waitForServer(`${baseUrl}/`, serverProc);
    browser = await launchBrowser();
  });

  after(async () => {
    await browser?.close();
    if (serverProc && serverProc.exitCode === null) {
      serverProc.kill('SIGTERM');
      await new Promise<void>((resolveExit) => {
        const timer = setTimeout(() => {
          serverProc?.kill('SIGKILL');
          resolveExit();
        }, 3_000);
        timer.unref();
        serverProc?.once('exit', () => {
          clearTimeout(timer);
          resolveExit();
        });
      });
    }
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

      const badgeInsideLink = await homeLink.locator('span', { hasText: /1차 검증 \d+\/\d+ · 카탈로그 \d+/ }).count();
      assert.equal(badgeInsideLink, 0, 'Provenance badge must be outside the home <a> link');

      const badgeInLockup = await page
        .locator('header .brand-lockup > span', { hasText: /1차 검증 \d+\/\d+ · 카탈로그 \d+/ })
        .count();
      assert.equal(badgeInLockup, 1, 'Provenance badge must be a sibling inside .brand-lockup');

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
