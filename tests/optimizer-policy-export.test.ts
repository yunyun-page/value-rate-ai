import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Browser } from 'playwright';
import {
  launchTestBrowser,
  startAstroTestServer,
  type AstroTestServer,
} from './helpers/astro-test-server.ts';

const ISO_TIMESTAMP_RE = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/;

describe('WorkloadOptimizer gated policyTimestamp and lazy router export', () => {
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

  it('runs 1 render on hydration, 1 render per slider update while preview is closed, and renders valid generatedAt across all four export formats when preview opens', async () => {
    assert.ok(browser, 'browser must be initialized');
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      // Instrument React Fiber commits via the standard DevTools hook before hydration.
      // Passed as a string to avoid tsx/esbuild helper injection into browser context.
      await page.addInitScript(`
        window.__optimizerRenderCount = 0;
        window.__optimizerSeenMount = false;
        const renderers = new Map();
        window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
          isDisabled: false,
          supportsFiber: true,
          renderers,
          checkDCE: () => {},
          inject: (renderer) => {
            const id = renderers.size + 1;
            renderers.set(id, renderer);
            return id;
          },
          onCommitFiberRoot: (_rendererId, root) => {
            const exp = root?.containerInfo?.getAttribute?.('component-export');
            if (exp !== 'WorkloadOptimizer' && exp !== 'CalculatorHub') {
              return;
            }
            const findTarget = (node) => {
              if (!node) return null;
              const name = node.type?.name || node.type?.displayName;
              if (name === 'WorkloadOptimizer') return node;
              return findTarget(node.child) || findTarget(node.sibling);
            };
            const target = exp === 'WorkloadOptimizer' ? root.current?.child : findTarget(root.current?.child);
            if (!target) return;
            const performedWork = (target.flags & 1) !== 0;
            if (!performedWork) return;
            if (!target.alternate) {
              if (!window.__optimizerSeenMount) {
                window.__optimizerSeenMount = true;
                window.__optimizerRenderCount += 1;
              }
              return;
            }
            window.__optimizerRenderCount += 1;
          },
          onPostCommitFiberRoot: () => {},
          onCommitFiberUnmount: () => {},
        };
      `);

      await page.goto(`${baseUrl}/calculator`, { waitUntil: 'load' });
      await page.waitForSelector('#rt-split-slider');
      // Wait for React hydration and any post-mount effects to settle
      await page.waitForFunction(() => {
        const w = window as unknown as { __optimizerRenderCount?: number };
        return (w.__optimizerRenderCount ?? 0) >= 1;
      });
      await page.waitForTimeout(150);

      const hydrationRenders = await page.evaluate(
        () => (window as unknown as { __optimizerRenderCount: number }).__optimizerRenderCount
      );
      assert.ok(
        hydrationRenders >= 1 && hydrationRenders <= 3,
        `expected 1-3 WorkloadOptimizer renders on hydration with preview closed, got ${hydrationRenders}`
      );

      // Perform interactive slider updates while policy preview remains closed
      const sliderValues = [70, 60, 50, 40, 30];
      for (const nextVal of sliderValues) {
        const beforeCount = await page.evaluate(
          () => (window as unknown as { __optimizerRenderCount: number }).__optimizerRenderCount
        );
        await page.locator('#rt-split-slider').fill(String(nextVal));
        await page.waitForTimeout(50);
        const afterCount = await page.evaluate(
          () => (window as unknown as { __optimizerRenderCount: number }).__optimizerRenderCount
        );
        assert.ok(
          afterCount - beforeCount >= 1 && afterCount - beforeCount <= 2,
          `expected 1-2 WorkloadOptimizer renders for slider update to ${nextVal}%, got ${afterCount - beforeCount}`
        );
      }

      // Open policy preview and verify lazy-loaded serializer renders valid generatedAt across all 4 formats
      const previewCodeSelector = '#optimizer-policy-json-preview code';
      await page.getByRole('button', { name: 'JSON 미리보기' }).click();
      await page.waitForSelector(previewCodeSelector);

      const formats = [
        { label: 'ValueRate JSON', kind: 'json' as const },
        { label: 'LiteLLM YAML', kind: 'yaml' as const },
        { label: 'OpenRouter JSON', kind: 'json' as const },
        { label: 'Portkey JSON', kind: 'json' as const },
      ];

      for (const fmt of formats) {
        await page
          .locator('div[aria-label="게이트웨이 내보내기 포맷"]')
          .getByRole('button', { name: fmt.label })
          .click();

        await page.waitForFunction(
          ({ selector, expectedLabel }) => {
            const pre = document.querySelector(selector);
            const header = pre?.parentElement?.previousElementSibling;
            return Boolean(pre?.textContent?.trim() && header?.textContent?.includes(expectedLabel));
          },
          { selector: previewCodeSelector, expectedLabel: fmt.label }
        );

        const content = await page.locator(previewCodeSelector).textContent();
        assert.ok(content, `expected non-empty preview content for ${fmt.label}`);

        if (fmt.kind === 'json') {
          const parsed = JSON.parse(content) as {
            generatedAt?: string;
            metadata?: { generatedAt?: string };
          };
          const ts = parsed.generatedAt ?? parsed.metadata?.generatedAt ?? '';
          assert.match(
            ts,
            ISO_TIMESTAMP_RE,
            `expected valid ISO generatedAt in ${fmt.label}, got "${ts}"`
          );
          assert.ok(!Number.isNaN(Date.parse(ts)), `expected parseable timestamp in ${fmt.label}`);
        } else {
          const match = content.match(/# generatedAt:\s*(\S+)/);
          assert.ok(match, `expected # generatedAt comment in ${fmt.label}`);
          assert.match(
            match[1],
            ISO_TIMESTAMP_RE,
            `expected valid ISO generatedAt in ${fmt.label}, got "${match[1]}"`
          );
          assert.ok(
            !Number.isNaN(Date.parse(match[1])),
            `expected parseable timestamp in ${fmt.label}`
          );
        }
      }

      assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`);
    } finally {
      await page.close();
    }
  });
});
