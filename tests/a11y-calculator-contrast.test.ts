import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Browser } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import { launchTestBrowser, startAstroTestServer, type AstroTestServer } from './helpers/astro-test-server.ts';

const NON_TEXT_PRESETS = [
  '음성 전사 (10분)',
  '이미지 생성 (4장)',
  '비디오 생성 (10초)',
] as const;

const TEXT_PRESET = '에이전트 코딩';

describe('WCAG 2.2 SC 1.4.3 /calculator non-text preset contrast regression', () => {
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

  it('scopes disabled opacity to #opt-perf-weight and passes axe color-contrast across non-text presets and text restore', async () => {
    assert.ok(browser, 'Browser must be launched');
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();

    try {
      await page.goto(`${baseUrl}/calculator`, { waitUntil: 'networkidle' });
      await page.locator('#opt-perf-weight').waitFor({ state: 'visible' });

      const presetGroup = page.getByRole('group', { name: '최적화 프리셋 템플릿' });

      for (const presetLabel of NON_TEXT_PRESETS) {
        await presetGroup.getByRole('button', { name: presetLabel, exact: true }).click();
        await page.waitForFunction(() => {
          const slider = document.querySelector<HTMLInputElement>('#opt-perf-weight');
          const wrapper = slider?.parentElement;
          const readout = wrapper?.querySelector('span');
          return Boolean(slider?.disabled && readout?.textContent?.trim() === '비용 100%');
        });

        const state = await page.evaluate(() => {
          const slider = document.querySelector<HTMLInputElement>('#opt-perf-weight');
          const wrapper = slider?.parentElement ?? null;
          const label = wrapper?.querySelector<HTMLLabelElement>('label[for="opt-perf-weight"]') ?? null;
          const readout = wrapper?.querySelector<HTMLSpanElement>('span') ?? null;

          if (!slider || !wrapper || !label || !readout) return null;

          const sliderStyle = getComputedStyle(slider);
          const wrapperStyle = getComputedStyle(wrapper);
          const labelStyle = getComputedStyle(label);
          const readoutStyle = getComputedStyle(readout);

          return {
            sliderDisabled: slider.disabled,
            sliderOpacity: sliderStyle.opacity,
            sliderCursor: sliderStyle.cursor,
            wrapperOpacity: wrapperStyle.opacity,
            labelOpacity: labelStyle.opacity,
            readoutOpacity: readoutStyle.opacity,
            readoutText: readout.textContent?.trim() ?? '',
          };
        });

        assert.ok(state, `Expected weight slider controls to render for preset "${presetLabel}"`);
        assert.equal(state.sliderDisabled, true, `Expected #opt-perf-weight to be disabled for "${presetLabel}"`);
        assert.equal(state.sliderOpacity, '0.5', `Expected #opt-perf-weight opacity to be 0.5 for "${presetLabel}"`);
        assert.equal(
          state.sliderCursor,
          'not-allowed',
          `Expected #opt-perf-weight cursor to be not-allowed for "${presetLabel}"`
        );
        assert.equal(state.wrapperOpacity, '1', `Expected wrapper opacity to remain 1 for "${presetLabel}"`);
        assert.equal(state.labelOpacity, '1', `Expected label opacity to remain 1 for "${presetLabel}"`);
        assert.equal(state.readoutOpacity, '1', `Expected readout opacity to remain 1 for "${presetLabel}"`);
        assert.equal(state.readoutText, '비용 100%', `Expected readout text to be "비용 100%" for "${presetLabel}"`);

        await page.waitForTimeout(250);
        const results = await new AxeBuilder({ page })
          .withRules(['color-contrast'])
          .analyze();

        assert.equal(
          results.violations.length,
          0,
          `Expected 0 color-contrast violations for "${presetLabel}", found ${results.violations.length}: ${JSON.stringify(
            results.violations.map((v) => ({
              id: v.id,
              nodes: v.nodes.map((n) => ({ html: n.html, failureSummary: n.failureSummary })),
            })),
            null,
            2
          )}`
        );
      }

      // Switch back to a text preset and verify the slider re-enables at full opacity
      await presetGroup.getByRole('button', { name: TEXT_PRESET, exact: true }).click();
      await page.waitForFunction(() => {
        const slider = document.querySelector<HTMLInputElement>('#opt-perf-weight');
        const wrapper = slider?.parentElement;
        const readout = wrapper?.querySelector('span');
        return Boolean(slider && !slider.disabled && readout?.textContent?.includes('% / '));
      });

      const restoredState = await page.evaluate(() => {
        const slider = document.querySelector<HTMLInputElement>('#opt-perf-weight');
        const wrapper = slider?.parentElement ?? null;
        const readout = wrapper?.querySelector<HTMLSpanElement>('span') ?? null;

        if (!slider || !wrapper || !readout) return null;

        const sliderStyle = getComputedStyle(slider);
        const wrapperStyle = getComputedStyle(wrapper);
        const readoutStyle = getComputedStyle(readout);

        return {
          sliderDisabled: slider.disabled,
          sliderOpacity: sliderStyle.opacity,
          sliderCursor: sliderStyle.cursor,
          wrapperOpacity: wrapperStyle.opacity,
          readoutOpacity: readoutStyle.opacity,
          readoutText: readout.textContent?.trim() ?? '',
        };
      });

      assert.ok(restoredState, 'Expected weight slider controls to render after returning to text preset');
      assert.equal(restoredState.sliderDisabled, false, 'Expected #opt-perf-weight to be enabled for text preset');
      assert.equal(restoredState.sliderOpacity, '1', 'Expected #opt-perf-weight opacity to be 1 for text preset');
      assert.equal(restoredState.sliderCursor, 'pointer', 'Expected #opt-perf-weight cursor to be pointer for text preset');
      assert.equal(restoredState.wrapperOpacity, '1', 'Expected wrapper opacity to remain 1 for text preset');
      assert.equal(restoredState.readoutOpacity, '1', 'Expected readout opacity to remain 1 for text preset');
      assert.match(
        restoredState.readoutText,
        /^\d+% \/ \d+%$/,
        `Expected percentage weight readout after switching back to "${TEXT_PRESET}", got "${restoredState.readoutText}"`
      );
    } finally {
      await context.close();
    }
  });
});
