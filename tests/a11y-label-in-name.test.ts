import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Browser, Locator, Page } from 'playwright';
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

async function getControlAccessibleName(locator: Locator): Promise<string> {
  const snapshot = await locator.ariaSnapshot();
  const match = snapshot.match(/^-\s+'?[a-z]+\s+"((?:\\.|[^"\\])*)"'?/m);
  assert.ok(match, `Expected accessible name in ariaSnapshot, got:\n${snapshot}`);
  return match[1].replace(/\\"/g, '"').trim();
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

  it('aligns /calculator labeled input names and exposes ARIA states on optimizer routing and JSON preview buttons', async () => {
    assert.ok(browser, 'Browser must be launched');
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();

    try {
      await page.goto(`${baseUrl}/calculator`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => !document.querySelector('astro-island[ssr]'), null, { timeout: 30_000 });

      const perfWeight = page.locator('#opt-perf-weight');
      const splitSlider = page.locator('#rt-split-slider');
      const breakevenContext = page.locator('#breakeven-context-input');

      await perfWeight.waitFor({ state: 'visible' });
      await splitSlider.waitFor({ state: 'visible' });
      await breakevenContext.waitFor({ state: 'visible' });

      assert.equal(await perfWeight.getAttribute('aria-label'), null);
      assert.equal(await splitSlider.getAttribute('aria-label'), null);
      assert.equal(await breakevenContext.getAttribute('aria-label'), null);

      const labeledInputs = await page.evaluate(() => {
        const items: { id: string; labelText: string }[] = [];
        for (const label of Array.from(document.querySelectorAll('label[for]'))) {
          const forId = label.getAttribute('for');
          if (!forId) continue;
          const control = document.getElementById(forId);
          if (!(control instanceof HTMLInputElement)) continue;
          const rect = control.getBoundingClientRect();
          if (rect.width === 0 && rect.height === 0) continue;
          const labelText = (label.textContent ?? '').replace(/\s+/g, ' ').trim();
          if (labelText) {
            items.push({ id: forId, labelText });
          }
        }
        return items;
      });

      assert.ok(
        labeledInputs.length >= 3,
        `Expected at least 3 labeled inputs on /calculator, found ${labeledInputs.length}`
      );
      for (const requiredId of ['opt-perf-weight', 'rt-split-slider', 'breakeven-context-input']) {
        assert.ok(
          labeledInputs.some((item) => item.id === requiredId),
          `Expected labeled input #${requiredId} to be present on /calculator`
        );
      }

      for (const { id, labelText } of labeledInputs) {
        const control = page.locator(`#${id}`);
        if (!(await control.isVisible())) continue;
        const accName = (await getControlAccessibleName(control))
          .replace(/\s+/g, ' ')
          .trim();
        assert.ok(
          accName.includes(labelText),
          `Input #${id} accessible name "${accName}" must contain visible label "${labelText}"`
        );
      }

      const routingRows = page.locator('section[aria-label="제약 충족 모델 순위"] tbody tr');
      await routingRows.first().waitFor({ state: 'visible' });
      const rowCount = await routingRows.count();
      assert.ok(rowCount > 0, 'Expected at least one feasible model row in optimizer table');

      let primaryPressedCount = 0;
      let fallbackPressedCount = 0;
      for (let i = 0; i < rowCount; i++) {
        const row = routingRows.nth(i);
        const modelName = (await row.locator('th .font-semibold.truncate').first().innerText()).trim();
        assert.ok(modelName.length > 0, `Expected model name in row #${i}`);

        const primaryBtn = row.locator('td[data-col="6"] button').nth(0);
        const fallbackBtn = row.locator('td[data-col="6"] button').nth(1);

        const primaryPressed = await primaryBtn.getAttribute('aria-pressed');
        const fallbackPressed = await fallbackBtn.getAttribute('aria-pressed');
        assert.ok(
          primaryPressed === 'true' || primaryPressed === 'false',
          `Row #${i} 1차 button must expose aria-pressed`
        );
        assert.ok(
          fallbackPressed === 'true' || fallbackPressed === 'false',
          `Row #${i} 폴백 button must expose aria-pressed`
        );
        if (primaryPressed === 'true') primaryPressedCount += 1;
        if (fallbackPressed === 'true') fallbackPressedCount += 1;

        const primaryName = await getControlAccessibleName(primaryBtn);
        const fallbackName = await getControlAccessibleName(fallbackBtn);
        assert.equal(
          primaryName,
          `1차 ${modelName}`,
          `Row #${i} 1차 button accessible name "${primaryName}" must start with "1차 " and include "${modelName}"`
        );
        assert.equal(
          fallbackName,
          `폴백 ${modelName}`,
          `Row #${i} 폴백 button accessible name "${fallbackName}" must start with "폴백 " and include "${modelName}"`
        );
      }
      assert.ok(primaryPressedCount <= 1 && fallbackPressedCount <= 1);

      const firstPrimaryBtn = routingRows.first().locator('td[data-col="6"] button').nth(0);
      const beforePressed = await firstPrimaryBtn.getAttribute('aria-pressed');
      await firstPrimaryBtn.click();
      assert.equal(
        await firstPrimaryBtn.getAttribute('aria-pressed'),
        beforePressed === 'true' ? 'false' : 'true'
      );

      const jsonToggleBtn = page.getByRole('button', { name: 'JSON 미리보기' });
      await jsonToggleBtn.waitFor({ state: 'visible' });
      const previewPre = page.locator('#optimizer-policy-json-preview');

      assert.equal(await jsonToggleBtn.getAttribute('aria-expanded'), 'false');
      assert.equal(await jsonToggleBtn.getAttribute('aria-controls'), null);
      assert.equal(await previewPre.count(), 0);

      await jsonToggleBtn.click();
      const jsonCloseBtn = page.getByRole('button', { name: 'JSON 닫기' });
      await jsonCloseBtn.waitFor({ state: 'visible' });
      await previewPre.waitFor({ state: 'visible' });
      assert.equal(await jsonCloseBtn.getAttribute('aria-expanded'), 'true');
      assert.equal(await jsonCloseBtn.getAttribute('aria-controls'), 'optimizer-policy-json-preview');

      await jsonCloseBtn.click();
      await jsonToggleBtn.waitFor({ state: 'visible' });
      assert.equal(await jsonToggleBtn.getAttribute('aria-expanded'), 'false');
      assert.equal(await jsonToggleBtn.getAttribute('aria-controls'), null);
      assert.equal(await previewPre.count(), 0);
    } finally {
      await context.close();
    }
  });
});
