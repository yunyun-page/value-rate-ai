import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser } from 'playwright';
import {
  ModelsDatasetSchema,
  PlansDatasetSchema,
  TaskPresetsDatasetSchema,
  type Model,
} from '../shared/schema.ts';
import { valueRateBreakdownForPreset } from '../shared/pricing.ts';
import {
  compareCatalogModelsByValueDesc,
  projectActivePlanRefs,
  projectCatalogModels,
  projectCatalogPlanRefs,
  projectCatalogTaskPresets,
  projectInitialCatalogModels,
  projectTaskPresets,
} from '../apps/web/src/lib/island-props.ts';
import {
  loadFullCatalogModels,
  MODELS_CATALOG_API_URL,
  resetFullCatalogModelsCache,
} from '../apps/web/src/lib/catalog-loader.ts';
import { DESKTOP_PAGE_SIZE, MOBILE_PAGE_SIZE } from '../apps/web/src/lib/pagination.ts';
import {
  launchTestBrowser,
  startAstroTestServer,
  type AstroTestServer,
} from './helpers/astro-test-server.ts';

const plans = PlansDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/plans.json'), 'utf-8'))
);
const models = ModelsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/models.json'), 'utf-8'))
);
const presets = TaskPresetsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/task-presets.json'), 'utf-8'))
);

const nonRetiredModels = models.filter((m) => m.status !== 'retired');
const expectedActiveCount = nonRetiredModels.filter((m) => m.status === 'active').length;
const expectedCautionCount = nonRetiredModels.filter((m) => m.status === 'caution').length;
const defaultPreset = presets[0];

const sortedFullModels = [...nonRetiredModels].sort((a, b) =>
  compareCatalogModelsByValueDesc(a, b, defaultPreset)
);

const modelAfterTop20 = sortedFullModels[DESKTOP_PAGE_SIZE + 5] ?? sortedFullModels[DESKTOP_PAGE_SIZE];

function findHighlightOnlyKeyword(): { keyword: string; expectedModelIds: string[] } {
  for (const m of nonRetiredModels) {
    for (const h of m.highlights) {
      const tokens = h
        .split(/[\s,·()/]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 4);
      for (const token of tokens) {
        const lower = token.toLowerCase();
        const inBase = [m.name, m.provider, m.apiModelId, m.summary]
          .join(' ')
          .toLowerCase()
          .includes(lower);
        if (!inBase) {
          const matches = nonRetiredModels
            .filter((cand) =>
              [cand.name, cand.provider, cand.apiModelId, cand.summary, ...cand.highlights]
                .join(' ')
                .toLowerCase()
                .includes(lower)
            )
            .map((cand) => cand.id);
          if (matches.length > 0 && matches.length <= 10) {
            return { keyword: token, expectedModelIds: matches };
          }
        }
      }
    }
  }
  throw new Error('Could not find a highlights-only keyword in data/models.json');
}

describe('slim initial catalog projections and default sort parity', () => {
  it('omits highlights, null cautionReason, duplicate sourceUrls[0], plan status, and preset run counts', () => {
    const initialModels = projectInitialCatalogModels(models, defaultPreset, DESKTOP_PAGE_SIZE);
    const catalogPlans = projectCatalogPlanRefs(plans);
    const catalogPresets = projectCatalogTaskPresets(presets);

    assert.equal(initialModels.length, Math.min(DESKTOP_PAGE_SIZE, nonRetiredModels.length));

    for (const m of initialModels) {
      assert.equal('highlights' in m, false, `InitialCatalogModel ${m.id} must omit highlights`);
      if (m.cautionReason !== undefined) {
        assert.notEqual(m.cautionReason, null, `InitialCatalogModel ${m.id} must omit null cautionReason`);
      }
      if (m.sourceUrls !== undefined) {
        assert.equal(m.sourceUrls.length, 1);
        assert.notEqual(
          m.sourceUrls[0],
          m.pricingProvenance.pricingSourceUrl,
          `InitialCatalogModel ${m.id} must omit duplicate sourceUrls[0]`
        );
      }
    }

    for (const p of catalogPlans) {
      assert.equal('status' in p, false, `CatalogPlanRef ${p.id} must omit status`);
    }

    for (const preset of catalogPresets) {
      assert.equal('runsPerMonthLight' in preset, false, `CatalogTaskPreset ${preset.id} must omit runsPerMonthLight`);
      assert.equal('runsPerMonthHeavy' in preset, false, `CatalogTaskPreset ${preset.id} must omit runsPerMonthHeavy`);
    }
  });

  it('produces identical ordering to full client value-desc sort for the default preset', () => {
    const initialModels = projectInitialCatalogModels(models, defaultPreset, DESKTOP_PAGE_SIZE);
    const fullProjected = projectCatalogModels(models).sort((a, b) => {
      const va = valueRateBreakdownForPreset(a, defaultPreset).valueScore;
      const vb = valueRateBreakdownForPreset(b, defaultPreset).valueScore;
      if (va !== null && vb !== null && va !== vb) return vb - va;
      if ((va === null) !== (vb === null)) return va === null ? 1 : -1;
      const ca = valueRateBreakdownForPreset(a, defaultPreset).costPerTask;
      const cb = valueRateBreakdownForPreset(b, defaultPreset).costPerTask;
      if (ca !== null && cb !== null && ca !== cb) return ca - cb;
      return a.name.localeCompare(b.name);
    });

    assert.deepEqual(
      initialModels.map((m) => m.id),
      fullProjected.slice(0, DESKTOP_PAGE_SIZE).map((m) => m.id),
      'initial 20 models must match full client value-desc sort order exactly'
    );
  });
});

describe('loadFullCatalogModels caching, deduplication, and retry', () => {
  it('deduplicates concurrent in-flight requests, caches resolved models, and recovers after failure', async () => {
    resetFullCatalogModelsCache();

    let callCount = 0;
    let shouldFail = true;
    const mockFetch: typeof fetch = async (input) => {
      callCount += 1;
      assert.equal(String(input), MODELS_CATALOG_API_URL);
      await new Promise((r) => setTimeout(r, 15));
      if (shouldFail) {
        return new Response('server error', { status: 500 });
      }
      return new Response(
        JSON.stringify({
          schemaVersion: '1.0',
          generatedAt: '2026-12-24T00:00:00Z',
          lastVerifiedAt: '2026-12-24T00:00:00Z',
          data: models as Model[],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    // First attempt fails
    await assert.rejects(() => loadFullCatalogModels(mockFetch), /HTTP 500/);
    assert.equal(callCount, 1);

    // Retry with two concurrent callers should share a single fetch
    shouldFail = false;
    const [first, second] = await Promise.all([
      loadFullCatalogModels(mockFetch),
      loadFullCatalogModels(mockFetch),
    ]);
    assert.equal(callCount, 2, 'concurrent retry calls must deduplicate into one fetch');
    assert.equal(first.length, nonRetiredModels.length);
    assert.strictEqual(first, second);

    // Subsequent call uses in-memory cache with zero extra fetches
    const third = await loadFullCatalogModels(mockFetch);
    assert.equal(callCount, 2, 'subsequent call must hit in-memory cache');
    assert.strictEqual(third, first);

    resetFullCatalogModelsCache();
  });
});

describe('models build output size ceiling and SSR parity', () => {
  const MAX_HTML_BYTES = 145_000;
  const MIN_PROPS_JSON_REDUCTION_BYTES = 35_000;
  const MIN_PROPS_JSON_REDUCTION_RATIO = 0.6;
  const MAX_ISLAND_PROPS_BYTES = 40_000;

  let outDir = '';
  let viteCacheDir = '';
  let modelsHtml = '';

  before(() => {
    const cwd = process.cwd();
    outDir = mkdtempSync(join(tmpdir(), 'valuerate-models-build-'));
    viteCacheDir = mkdtempSync(join(tmpdir(), 'valuerate-models-vite-'));
    const astroBin = resolve(cwd, 'node_modules/astro/bin/astro.mjs');

    execFileSync(process.execPath, [astroBin, 'build', '--outDir', outDir], {
      cwd,
      stdio: 'pipe',
      env: {
        ...process.env,
        ASTRO_TELEMETRY_DISABLED: '1',
        ASTRO_TEST_VITE_CACHE_DIR: viteCacheDir,
      },
    });

    modelsHtml = readFileSync(join(outDir, 'models', 'index.html'), 'utf-8');
  });

  after(() => {
    if (outDir) rmSync(outDir, { recursive: true, force: true });
    if (viteCacheDir) rmSync(viteCacheDir, { recursive: true, force: true });
  });

  it('keeps dist/models/index.html bounded, shrinks serialized catalog props by >=60%, and keeps astro-island props under 40,000 B', () => {
    const rawBytes = Buffer.byteLength(modelsHtml, 'utf-8');
    assert.ok(
      rawBytes < MAX_HTML_BYTES,
      `Expected models/index.html (${rawBytes} B) to stay below ${MAX_HTML_BYTES} B`
    );

    const fullCatalogPropsBytes = Buffer.byteLength(
      JSON.stringify({
        models: projectCatalogModels(models),
        plans: projectActivePlanRefs(plans),
        presets: projectTaskPresets(presets),
      }),
      'utf-8'
    );
    const slimCatalogPropsBytes = Buffer.byteLength(
      JSON.stringify({
        models: projectInitialCatalogModels(models, presets[0], DESKTOP_PAGE_SIZE),
        plans: projectCatalogPlanRefs(plans),
        presets: projectCatalogTaskPresets(presets),
      }),
      'utf-8'
    );
    const jsonReduction = fullCatalogPropsBytes - slimCatalogPropsBytes;
    const jsonReductionRatio = jsonReduction / fullCatalogPropsBytes;
    assert.ok(
      jsonReduction >= MIN_PROPS_JSON_REDUCTION_BYTES &&
        jsonReductionRatio >= MIN_PROPS_JSON_REDUCTION_RATIO,
      `Expected slim catalog props JSON to shrink by at least ${MIN_PROPS_JSON_REDUCTION_BYTES} B and ${MIN_PROPS_JSON_REDUCTION_RATIO * 100}%, got ${jsonReduction} B (${(jsonReductionRatio * 100).toFixed(1)}%)`
    );

    const match = modelsHtml.match(/<astro-island[^>]*props="([^"]*)"/);
    assert.ok(match, 'Expected <astro-island props="..."> in models/index.html');
    const propsBytes = Buffer.byteLength(match[1], 'utf-8');
    assert.ok(
      propsBytes < MAX_ISLAND_PROPS_BYTES,
      `Expected <astro-island props> (${propsBytes} B) to stay below ${MAX_ISLAND_PROPS_BYTES} B`
    );

    // SSR renders initial 12 cards and full catalog counts
    const ssrCardMatches = modelsHtml.match(/<article class="ledger-card/g) ?? [];
    assert.equal(ssrCardMatches.length, MOBILE_PAGE_SIZE, 'SSR should render 12 initial model cards');
    const normalizedHtml = modelsHtml.replace(/<!--\s*-->/g, '');
    assert.ok(
      normalizedHtml.includes(`${expectedActiveCount}</strong>종`),
      `SSR should display full active count (${expectedActiveCount})`
    );
    assert.ok(
      normalizedHtml.includes(`주의 · 미검증 ${expectedCautionCount}종`),
      `SSR should display full caution count (${expectedCautionCount})`
    );
    assert.ok(
      normalizedHtml.includes(`${MOBILE_PAGE_SIZE} / ${nonRetiredModels.length}개`),
      `SSR pagination should display ${MOBILE_PAGE_SIZE} / ${nonRetiredModels.length}개`
    );
  });
});

describe('models catalog lazy-fetch hydration behavior (Playwright)', () => {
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

  it('loads mobile (<768px) and desktop (>=768px) default views with zero API requests and exact counts', async () => {
    assert.ok(browser);

    // Mobile viewport
    const mobilePage = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const mobileApiRequests: string[] = [];
    const mobileErrors: string[] = [];
    mobilePage.on('request', (req) => {
      if (req.url().includes('/api/v1/models.json')) mobileApiRequests.push(req.url());
    });
    mobilePage.on('console', (msg) => {
      if (msg.type() === 'error') mobileErrors.push(msg.text());
    });

    try {
      await mobilePage.goto(`${baseUrl}/models`, { waitUntil: 'networkidle' });
      await mobilePage.waitForFunction(() => !document.querySelector('astro-island[ssr]'), null, { timeout: 30_000 });
      assert.equal(await mobilePage.locator('article.ledger-card').count(), MOBILE_PAGE_SIZE);
      assert.equal(mobileApiRequests.length, 0, 'mobile default load must trigger 0 /api/v1/models.json requests');
      assert.deepEqual(mobileErrors, [], 'mobile hydration must produce 0 console errors');
      const mobileCounter = await mobilePage.locator('[data-pagination-counter]').textContent();
      assert.match(mobileCounter ?? '', new RegExp(`${MOBILE_PAGE_SIZE}\\s*/\\s*${nonRetiredModels.length}개`));
    } finally {
      await mobilePage.close();
    }

    // Desktop viewport
    const desktopPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const desktopApiRequests: string[] = [];
    const desktopErrors: string[] = [];
    desktopPage.on('request', (req) => {
      if (req.url().includes('/api/v1/models.json')) desktopApiRequests.push(req.url());
    });
    desktopPage.on('console', (msg) => {
      if (msg.type() === 'error') desktopErrors.push(msg.text());
    });

    try {
      await desktopPage.goto(`${baseUrl}/models`, { waitUntil: 'networkidle' });
      await desktopPage.waitForFunction(() => !document.querySelector('astro-island[ssr]'), null, { timeout: 30_000 });
      await desktopPage.waitForFunction(
        (expected) => document.querySelectorAll('article.ledger-card').length === expected,
        DESKTOP_PAGE_SIZE,
        { timeout: 10_000 }
      );
      assert.equal(desktopApiRequests.length, 0, 'desktop default load must trigger 0 /api/v1/models.json requests');
      assert.deepEqual(desktopErrors, [], 'desktop hydration must produce 0 console errors');
      const desktopCounter = await desktopPage.locator('[data-pagination-counter]').textContent();
      assert.match(desktopCounter ?? '', new RegExp(`${DESKTOP_PAGE_SIZE}\\s*/\\s*${nonRetiredModels.length}개`));
    } finally {
      await desktopPage.close();
    }
  });

  it('fetches /api/v1/models.json at most once across pagination, highlights search, filters, sort, and view mode', async () => {
    assert.ok(browser);
    const { keyword, expectedModelIds } = findHighlightOnlyKeyword();
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    let fetchCount = 0;
    page.on('request', (req) => {
      if (req.url().includes('/api/v1/models.json')) fetchCount += 1;
    });

    try {
      await page.goto(`${baseUrl}/models`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => !document.querySelector('astro-island[ssr]'), null, { timeout: 30_000 });
      await page.waitForFunction(
        (expected) => document.querySelectorAll('article.ledger-card').length === expected,
        DESKTOP_PAGE_SIZE,
        { timeout: 10_000 }
      );
      assert.equal(fetchCount, 0);

      // 1. Click Show More -> fetches once and expands beyond 20
      await page.locator('[data-pagination-more]').click();
      await page.waitForFunction(
        (minCount) => document.querySelectorAll('article.ledger-card').length > minCount,
        DESKTOP_PAGE_SIZE,
        { timeout: 10_000 }
      );
      assert.equal(fetchCount, 1, 'show more must trigger exactly 1 fetch');

      // 2. Click Show All -> reuses cache (still 1 fetch) and renders all models
      await page.locator('[data-pagination-all]').click();
      await page.waitForFunction(
        (expected) => document.querySelectorAll('article.ledger-card').length === expected,
        nonRetiredModels.length,
        { timeout: 10_000 }
      );
      assert.equal(fetchCount, 1, 'show all must reuse cached catalog without refetching');

      // 3. Search by highlights-only keyword -> matches full-catalog highlights
      const searchInput = page.locator('input[aria-label="모델 카탈로그 검색"]');
      await searchInput.fill(keyword);
      await page.waitForFunction(
        (expected) => document.querySelectorAll('article.ledger-card').length === expected,
        expectedModelIds.length,
        { timeout: 10_000 }
      );
      assert.equal(fetchCount, 1, 'highlights search must reuse cached catalog');

      // Clear search and test modality/provenance/preset/sort/table view
      await searchInput.fill('');
      await page.selectOption('#provenance-filter-select', 'first-party-doc');
      await page.selectOption('#preset-select', presets[1].id);
      await page.selectOption('#model-sort-select', 'name-asc');
      await page.getByRole('button', { name: '원장 표' }).click();
      await page.locator('table.ledger-table').waitFor({ state: 'visible' });
      assert.equal(fetchCount, 1, 'subsequent filters, sort, and view switches must not trigger duplicate fetches');
    } finally {
      await page.close();
    }
  });

  it('resolves /models?model=<id> deep links for models ranked after position 20 with a single fetch', async () => {
    assert.ok(browser);
    assert.ok(modelAfterTop20, 'expected a model ranked after position 20');
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    let fetchCount = 0;
    page.on('request', (req) => {
      if (req.url().includes('/api/v1/models.json')) fetchCount += 1;
    });

    try {
      await page.goto(`${baseUrl}/models?model=${encodeURIComponent(modelAfterTop20.id)}`, {
        waitUntil: 'networkidle',
      });
      await page.waitForFunction(() => !document.querySelector('astro-island[ssr]'), null, { timeout: 30_000 });
      await page.waitForFunction(
        (expectedName) => {
          const headings = Array.from(document.querySelectorAll('article.ledger-card h2'));
          return headings.some((h) => h.textContent?.trim() === expectedName);
        },
        modelAfterTop20.name,
        { timeout: 10_000 }
      );
      assert.equal(fetchCount, 1, 'deep link outside initial 20 must fetch /api/v1/models.json once');
    } finally {
      await page.close();
    }
  });

  it('displays an accessible error notice with retry on fetch failure while keeping initial 20 models usable', async () => {
    assert.ok(browser);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    let shouldFail = true;
    let interceptedCount = 0;

    await page.route('**/api/v1/models.json', async (route) => {
      interceptedCount += 1;
      if (shouldFail) {
        await route.fulfill({ status: 503, body: 'Service Unavailable' });
      } else {
        await route.continue();
      }
    });

    try {
      await page.goto(`${baseUrl}/models`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => !document.querySelector('astro-island[ssr]'), null, { timeout: 30_000 });
      await page.waitForFunction(
        (expected) => document.querySelectorAll('article.ledger-card').length === expected,
        DESKTOP_PAGE_SIZE,
        { timeout: 10_000 }
      );

      // Trigger fetch failure via Show All
      await page.locator('[data-pagination-all]').click();
      const alert = page.locator('[role="alert"][data-catalog-error]');
      await alert.waitFor({ state: 'visible', timeout: 10_000 });
      assert.equal(interceptedCount, 1);

      // Initial 20 models remain rendered and usable
      assert.equal(await page.locator('article.ledger-card').count(), DESKTOP_PAGE_SIZE);

      // Click Retry -> recovers and renders all 54 models
      shouldFail = false;
      await page.locator('[data-catalog-retry]').click();
      await page.waitForFunction(
        (expected) => document.querySelectorAll('article.ledger-card').length === expected,
        nonRetiredModels.length,
        { timeout: 10_000 }
      );
      assert.equal(interceptedCount, 2);
      assert.equal(await alert.count(), 0, 'error notice should disappear after successful retry');
    } finally {
      await page.close();
    }
  });
});
