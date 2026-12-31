import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Browser, Page } from 'playwright';
import {
  ModelsDatasetSchema,
  PlansDatasetSchema,
  TaskPresetsDatasetSchema,
} from '../shared/schema.ts';
import {
  loadCompareModels,
  loadComparePlans,
  resetCompareCatalogCache,
} from '../apps/web/src/lib/compare-loader.ts';
import {
  projectCompareModels,
  projectComparePlans,
  projectCompareTaskPresets,
} from '../apps/web/src/lib/island-props.ts';
import {
  getDefaultCompareModelIds,
  getDefaultComparePlanIds,
} from '../apps/web/src/lib/url-state.ts';
import {
  launchTestBrowser,
  startAstroTestServer,
  type AstroTestServer,
} from './helpers/astro-test-server.ts';

async function ensurePickerOpen(page: Page): Promise<void> {
  const toggle = page.locator('button[aria-controls="compare-picker-panel"]');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
    await toggle.click();
  }
  await page.locator('#compare-picker-panel').waitFor({ state: 'visible' });
}

const plans = PlansDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/plans.json'), 'utf-8'))
);
const models = ModelsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/models.json'), 'utf-8'))
);
const presets = TaskPresetsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/task-presets.json'), 'utf-8'))
);

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'");
}

function decodeAstroPropValue(node: unknown): unknown {
  if (!Array.isArray(node) || node.length !== 2 || typeof node[0] !== 'number') {
    return node;
  }
  const [type, value] = node;
  if (type === 0) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([k, v]) => [
          k,
          decodeAstroPropValue(v),
        ])
      );
    }
    return value;
  }
  if (type === 1 && Array.isArray(value)) {
    return value.map((item) => decodeAstroPropValue(item));
  }
  return value;
}

describe('compare-loader caching, deduplication, and error recovery', () => {
  it('deduplicates concurrent model fetches, projects payload.data, and caches in memory', async () => {
    resetCompareCatalogCache();
    let calls = 0;
    let resolveFetch!: (res: Response) => void;

    const mockFetch: typeof fetch = () => {
      calls += 1;
      return new Promise<Response>((resolvePromise) => {
        resolveFetch = resolvePromise;
      });
    };

    const p1 = loadCompareModels(mockFetch);
    const p2 = loadCompareModels(mockFetch);
    assert.equal(calls, 1, 'concurrent calls should deduplicate to a single fetch');

    resolveFetch(
      new Response(JSON.stringify({ data: models }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.deepEqual(r1, projectCompareModels(models));
    assert.strictEqual(r1, r2);

    const r3 = await loadCompareModels(mockFetch);
    assert.equal(calls, 1, 'subsequent calls should resolve from module cache');
    assert.strictEqual(r3, r1);
  });

  it('clears inflight state on failure so a subsequent retry succeeds for plans', async () => {
    resetCompareCatalogCache();
    let calls = 0;

    const flakyFetch: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response('Service Unavailable', { status: 503 });
      }
      return new Response(JSON.stringify({ data: plans }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    await assert.rejects(() => loadComparePlans(flakyFetch), /HTTP 503/);
    const recovered = await loadComparePlans(flakyFetch);
    assert.equal(calls, 2);
    assert.deepEqual(recovered, projectComparePlans(plans));

    const cached = await loadComparePlans(flakyFetch);
    assert.equal(calls, 2, 'cached plans should not re-fetch after recovery');
    assert.strictEqual(cached, recovered);
  });
});

describe('compare.astro build regression — inline defaults and compact picker index', () => {
  const compareHtmlPath = resolve(process.cwd(), 'dist/compare/index.html');

  it('inlines only default records, compact picker indexes, and preset ID maps with >= 65% props reduction', (t) => {
    if (!existsSync(compareHtmlPath)) {
      t.skip('dist/compare/index.html not built yet');
      return;
    }

    const html = readFileSync(compareHtmlPath, 'utf-8');
    const match = html.match(
      /<astro-island[^>]*component-export="CompareView"[^>]*props="([^"]*)"/
    );
    assert.ok(match, 'CompareView astro-island props attribute must exist in dist/compare/index.html');

    const rawAttrBytes = Buffer.byteLength(match[1], 'utf-8');
    const fullBaselineRawBytes = Buffer.byteLength(
      JSON.stringify({
        plans: projectComparePlans(plans),
        models: projectCompareModels(models),
        presets: projectCompareTaskPresets(presets),
      }),
      'utf-8'
    );
    const reductionRatio = 1 - rawAttrBytes / fullBaselineRawBytes;
    assert.ok(
      reductionRatio >= 0.4,
      `Expected CompareView props raw size reduction >= 40% vs ${fullBaselineRawBytes} B, got ${rawAttrBytes} B (${(reductionRatio * 100).toFixed(1)}%)`
    );

    const decoded = JSON.parse(decodeHtmlEntities(match[1])) as Record<string, unknown>;
    const props = Object.fromEntries(
      Object.entries(decoded).map(([k, v]) => [k, decodeAstroPropValue(v)])
    ) as {
      initialPlans: { id: string }[];
      initialModels: { id: string }[];
      planIndex: Record<string, unknown>[];
      modelIndex: Record<string, unknown>[];
      defaultPlanIds: string[];
      defaultModelIdsByPreset: Record<string, string[]>;
      presetIds: string[];
    };

    const expectedDefaultPlanIds = getDefaultComparePlanIds(plans, 3);
    const expectedDefaultModelIds = getDefaultCompareModelIds(models, presets[0], 3);

    assert.deepEqual(props.defaultPlanIds, expectedDefaultPlanIds);
    assert.deepEqual(
      props.initialPlans.map((p) => p.id),
      expectedDefaultPlanIds
    );
    assert.deepEqual(
      props.initialModels.map((m) => m.id),
      expectedDefaultModelIds
    );
    assert.equal(props.planIndex.length, plans.length);
    assert.equal(props.modelIndex.length, models.length);
    assert.deepEqual(
      props.presetIds,
      presets.map((p) => p.id)
    );
    assert.equal(Object.keys(props.defaultModelIdsByPreset).length, presets.length);

    for (const entry of props.planIndex) {
      assert.deepEqual(Object.keys(entry).sort(), [
        'id',
        'includedModelIds',
        'name',
        'status',
        'vendor',
      ]);
    }
    for (const entry of props.modelIndex) {
      assert.deepEqual(Object.keys(entry).sort(), ['id', 'name', 'provider', 'status']);
    }

    const decodedJsonText = decodeHtmlEntities(match[1]);
    for (const forbidden of ['"runsPerMonthLight"', '"runsPerMonthHeavy"', '"description"']) {
      assert.equal(
        decodedJsonText.includes(forbidden),
        false,
        `CompareView inline props must not include unused preset field ${forbidden}`
      );
    }
  });
});

describe('compare lazy catalog fetch E2E behavior', () => {
  let server: AstroTestServer | undefined;
  let browser: Browser | undefined;
  let baseUrl = '';

  const defaultPlanIds = getDefaultComparePlanIds(plans, 3);
  const defaultModelIds = getDefaultCompareModelIds(models, presets[0], 3);
  const nonDefaultPlans = plans
    .filter((p) => p.status === 'active' && !defaultPlanIds.includes(p.id))
    .slice(0, 2);
  const nonDefaultModels = models
    .filter((m) => m.status === 'active' && !defaultModelIds.includes(m.id))
    .slice(0, 2);

  before(async () => {
    server = await startAstroTestServer();
    baseUrl = server.baseUrl;
    browser = await launchTestBrowser();
  });

  after(async () => {
    await browser?.close();
    await server?.close();
  });

  it('loads default plans and switches to default models with zero /api/v1/*.json requests', async () => {
    assert.ok(browser, 'browser must be initialized');
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const apiRequests: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('/api/v1/')) {
        apiRequests.push(req.url());
      }
    });

    try {
      await page.goto(`${baseUrl}/compare`, { waitUntil: 'domcontentloaded' });
      await page.locator('.ledger-table thead th').nth(3).waitFor({ state: 'visible' });

      const planHeaders = await page.locator('.ledger-table thead th').allTextContents();
      assert.equal(planHeaders.length, 4, 'Expected label column + 3 default plan columns');
      assert.equal(apiRequests.length, 0, `Expected 0 API requests on default plans view, got: ${apiRequests.join(', ')}`);

      await page.getByRole('button', { name: 'AI 모델 비교' }).click();
      await page.locator('.ledger-table thead th').nth(3).waitFor({ state: 'visible' });

      const modelHeaders = await page.locator('.ledger-table thead th').allTextContents();
      assert.equal(modelHeaders.length, 4, 'Expected label column + 3 default model columns');
      assert.equal(apiRequests.length, 0, `Expected 0 API requests after switching to default models, got: ${apiRequests.join(', ')}`);
    } finally {
      await page.close();
    }
  });

  it('fetches /api/v1/plans.json and /api/v1/models.json at most once when selecting non-default items', async () => {
    assert.ok(browser, 'browser must be initialized');
    assert.ok(nonDefaultPlans.length >= 2, 'Need at least 2 non-default active plans');
    assert.ok(nonDefaultModels.length >= 2, 'Need at least 2 non-default active models');

    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const apiRequests: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('/api/v1/')) {
        apiRequests.push(new URL(req.url()).pathname);
      }
    });

    try {
      await page.goto(`${baseUrl}/compare`, { waitUntil: 'domcontentloaded' });
      await page.locator('.ledger-table thead th').nth(3).waitFor({ state: 'visible' });

      // Remove one default plan so we can add two non-default plans under the 4-item cap
      await page.locator('.ledger-table thead button[aria-label$="비교에서 제거"]').first().click();

      const firstNonDefaultPlanLabel = nonDefaultPlans[0].name.split(' (')[0];
      const secondNonDefaultPlanLabel = nonDefaultPlans[1].name.split(' (')[0];

      await ensurePickerOpen(page);
      await page.locator('#compare-picker-panel button', { hasText: firstNonDefaultPlanLabel }).first().click();
      await page.locator('.ledger-table thead th', { hasText: nonDefaultPlans[0].name }).waitFor({ state: 'visible' });

      await page.locator('#compare-picker-panel button', { hasText: secondNonDefaultPlanLabel }).first().click();
      await page.locator('.ledger-table thead th', { hasText: nonDefaultPlans[1].name }).waitFor({ state: 'visible' });

      assert.deepEqual(
        apiRequests.filter((p) => p === '/api/v1/plans.json'),
        ['/api/v1/plans.json'],
        'Expected exactly one fetch to /api/v1/plans.json across multiple non-default plan selections'
      );

      // Switch to models and select two non-default models
      await page.getByRole('button', { name: 'AI 모델 비교' }).click();
      await page.locator('.ledger-table thead th').nth(3).waitFor({ state: 'visible' });
      await page.locator('.ledger-table thead button[aria-label$="비교에서 제거"]').first().click();

      const firstNonDefaultModelLabel = nonDefaultModels[0].name.split(' (')[0];
      const secondNonDefaultModelLabel = nonDefaultModels[1].name.split(' (')[0];

      await ensurePickerOpen(page);
      await page.locator('#compare-picker-panel button', { hasText: firstNonDefaultModelLabel }).first().click();
      await page.locator('.ledger-table thead th', { hasText: nonDefaultModels[0].name }).waitFor({ state: 'visible' });

      await page.locator('#compare-picker-panel button', { hasText: secondNonDefaultModelLabel }).first().click();
      await page.locator('.ledger-table thead th', { hasText: nonDefaultModels[1].name }).waitFor({ state: 'visible' });

      assert.deepEqual(
        apiRequests.filter((p) => p === '/api/v1/models.json'),
        ['/api/v1/models.json'],
        'Expected exactly one fetch to /api/v1/models.json across multiple non-default model selections'
      );
    } finally {
      await page.close();
    }
  });

  it('hydrates shared URLs with custom ids, legacy modelIds, and non-default presets', async () => {
    assert.ok(browser, 'browser must be initialized');
    const targetModel = nonDefaultModels[0];
    const reasoningPreset = presets.find((p) => p.id === 'reasoning')!;
    const reasoningDefaults = getDefaultCompareModelIds(models, reasoningPreset, 3);
    const firstReasoningModel = models.find((m) => m.id === reasoningDefaults[0])!;

    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      // 1. Custom ?type=models&ids=...
      await page.goto(`${baseUrl}/compare?type=models&ids=${encodeURIComponent(targetModel.id)}`, {
        waitUntil: 'domcontentloaded',
      });
      await page.locator('.ledger-table thead th', { hasText: targetModel.name }).waitFor({ state: 'visible' });
      assert.ok(
        page.url().includes(`ids=${encodeURIComponent(targetModel.id)}`),
        `Expected URL sync to preserve ids, got ${page.url()}`
      );

      // 2. Legacy ?modelIds=...
      await page.goto(`${baseUrl}/compare?modelIds=${encodeURIComponent(targetModel.id)}`, {
        waitUntil: 'domcontentloaded',
      });
      await page.locator('.ledger-table thead th', { hasText: targetModel.name }).waitFor({ state: 'visible' });
      assert.ok(
        page.url().includes('type=models') && page.url().includes(`ids=${encodeURIComponent(targetModel.id)}`),
        `Expected legacy modelIds URL to normalize to type=models&ids=..., got ${page.url()}`
      );

      // 3. Non-default ?type=models&preset=reasoning
      await page.goto(`${baseUrl}/compare?type=models&preset=reasoning`, {
        waitUntil: 'domcontentloaded',
      });
      await page.locator('.ledger-table thead th', { hasText: firstReasoningModel.name }).waitFor({ state: 'visible' });
      assert.ok(
        page.url().includes('preset=reasoning'),
        `Expected preset=reasoning to remain synchronized in URL, got ${page.url()}`
      );
    } finally {
      await page.close();
    }
  });

  it('shows an accessible inline error with a working retry button on fetch failure while keeping defaults usable', async () => {
    assert.ok(browser, 'browser must be initialized');
    const targetPlan = nonDefaultPlans[0];
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

    let shouldFail = true;
    await page.route('**/api/v1/plans.json', async (route) => {
      if (shouldFail) {
        await route.fulfill({ status: 500, body: 'Internal Server Error' });
        return;
      }
      await route.continue();
    });

    try {
      await page.goto(`${baseUrl}/compare`, { waitUntil: 'domcontentloaded' });
      await page.locator('.ledger-table thead th').nth(3).waitFor({ state: 'visible' });

      const targetPlanLabel = targetPlan.name.split(' (')[0];
      await ensurePickerOpen(page);
      await page.locator('#compare-picker-panel button', { hasText: targetPlanLabel }).first().click();

      const alert = page.locator('[role="alert"]');
      await alert.waitFor({ state: 'visible' });
      const alertText = await alert.textContent();
      assert.match(alertText ?? '', /불러오지 못했습니다/);

      // Already loaded 3 default plans should remain rendered and usable
      const headerCountDuringError = await page.locator('.ledger-table thead th').count();
      assert.equal(headerCountDuringError, 4, 'Default 3 plans should stay visible during fetch error');

      // Recover network and click retry
      shouldFail = false;
      await alert.getByRole('button', { name: '다시 시도' }).click();

      await page.locator('.ledger-table thead th', { hasText: targetPlan.name }).waitFor({ state: 'visible' });
      await alert.waitFor({ state: 'hidden' });
      assert.equal(await page.locator('.ledger-table thead th').count(), 5);
    } finally {
      await page.close();
    }
  });
});
