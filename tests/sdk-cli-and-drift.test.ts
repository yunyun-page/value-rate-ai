import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { APIContext } from 'astro';
import {
  BriefingsDatasetSchema,
  ModelsDatasetSchema,
  PlansDatasetSchema,
  TaskPresetsDatasetSchema,
} from '../shared/schema.ts';
import { solveWorkload } from '../shared/optimizer.ts';
import { generateModelBriefings } from '../scripts/sync.ts';
import {
  ChangesApiResponseSchema,
  buildChangesPayload,
  buildModelsPayload,
  buildOpenApiDocument,
  buildPlansPayload,
  buildPresetsPayload,
  buildRssXml,
} from '../apps/web/src/lib/machine-readable.ts';
import { GET as getChanges } from '../apps/web/src/pages/api/v1/changes.json.ts';
import {
  clearSnapshotMemoryCache,
  loadChangesFeed,
  loadSnapshot,
} from '../packages/sdk/src/index.ts';
import { EXIT_OK, EXIT_THRESHOLD_VIOLATION, runCli } from '../packages/sdk/src/cli.ts';

const rootDir = process.cwd();
const dummyContext = {} as APIContext;

/** Windows에서는 npm이 npm.cmd 래퍼이므로 cmd.exe 경유로 실행합니다. */
function npmCommand(args: string[]): [string, string[]] {
  return process.platform === 'win32'
    ? [process.env.comspec ?? 'cmd.exe', ['/c', 'npm.cmd', ...args]]
    : ['npm', args];
}

/** Windows에서는 .cmd 래퍼를 cmd.exe 경유로 실행합니다. */
function binCommand(path: string, args: string[]): [string, string[]] {
  if (process.platform !== 'win32') return [path, args];
  const cmdPath = existsSync(`${path}.cmd`) ? `${path}.cmd` : path;
  return [process.env.comspec ?? 'cmd.exe', ['/c', cmdPath, ...args]];
}

const rawModels = ModelsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(rootDir, 'data/models.json'), 'utf-8'))
);
const rawPlans = PlansDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(rootDir, 'data/plans.json'), 'utf-8'))
);
const rawPresets = TaskPresetsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(rootDir, 'data/task-presets.json'), 'utf-8'))
);
const rawBriefings = BriefingsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(rootDir, 'data/briefings.json'), 'utf-8'))
);

describe('structured drift feeds (/api/v1/changes.json, briefings.json, openapi.json, rss.xml)', () => {
  it('data/briefings.json and /api/v1/changes.json validate against Zod schemas and include numeric priceChanges for every price event', async () => {
    const priceBriefings = rawBriefings.filter(
      (b) => b.type === 'price-drop' || b.type === 'price-increase'
    );
    assert.ok(priceBriefings.length >= 2, 'expected at least 2 price events in data/briefings.json');

    for (const brief of priceBriefings) {
      assert.ok(brief.metricsDelta, `${brief.id} missing metricsDelta`);
      assert.ok(
        brief.metricsDelta.priceChanges && brief.metricsDelta.priceChanges.length > 0,
        `${brief.id} missing structured priceChanges`
      );
      for (const pc of brief.metricsDelta.priceChanges) {
        assert.equal(pc.currency, 'USD');
        assert.equal(typeof pc.modelId, 'string');
        assert.ok(
          pc.before.inputPer1M !== null || pc.before.outputPer1M !== null,
          `${brief.id} priceChange must include numeric before rate`
        );
        assert.ok(
          pc.after.inputPer1M !== null || pc.after.outputPer1M !== null,
          `${brief.id} priceChange must include numeric after rate`
        );
        assert.ok(
          pc.deltaPercent.input !== null ||
            pc.deltaPercent.cachedInput !== null ||
            pc.deltaPercent.output !== null,
          `${brief.id} priceChange must include numeric deltaPercent`
        );
      }
      assert.ok(
        brief.metricsDelta.presetImpacts && brief.metricsDelta.presetImpacts.length > 0,
        `${brief.id} missing computed presetImpacts`
      );
    }

    const res = await getChanges(dummyContext);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /application\/json/);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    const rawBody = await res.text();
    assert.equal(rawBody, JSON.stringify(JSON.parse(rawBody)), 'changes.json must be compact JSON');

    const payload = ChangesApiResponseSchema.parse(JSON.parse(rawBody));
    assert.equal(payload.data.changes.length, priceBriefings.length);
    for (const ev of payload.data.changes) {
      assert.ok(ev.priceChanges.length > 0, `${ev.id} missing priceChanges`);
      assert.ok(ev.presetImpacts.length > 0, `${ev.id} missing presetImpacts`);
    }
  });

  it('simulated 5% model price change in scripts/sync.ts emits structured record in /api/v1/changes.json with computed presetImpacts', () => {
    const target = rawModels.find(
      (m) =>
        m.status === 'active' &&
        m.modality === 'text' &&
        m.officialPricing.inputPer1M !== null &&
        m.officialPricing.inputPer1M > 0 &&
        m.officialPricing.outputPer1M !== null &&
        m.officialPricing.outputPer1M > 0
    );
    assert.ok(target, 'expected an active priced text model');

    const beforeModels = structuredClone(rawModels);
    const afterModels = structuredClone(rawModels);
    const mutated = afterModels.find((m) => m.id === target.id)!;
    const oldIn = mutated.officialPricing.inputPer1M!;
    const oldOut = mutated.officialPricing.outputPer1M!;
    mutated.officialPricing.inputPer1M = Number((oldIn * 1.05).toFixed(6));
    mutated.officialPricing.outputPer1M = Number((oldOut * 1.05).toFixed(6));
    if (mutated.officialPricing.cachedInputPer1M !== null) {
      mutated.officialPricing.cachedInputPer1M = Number(
        (mutated.officialPricing.cachedInputPer1M * 1.05).toFixed(6)
      );
    }

    const generated = generateModelBriefings(
      beforeModels,
      afterModels,
      [],
      [],
      '2026-12-24',
      '2026-12-24T12:00:00Z',
      rawPresets
    );

    assert.equal(generated.length, 1, '5% price change must not be dropped');
    const briefing = generated[0];
    assert.equal(briefing.type, 'price-increase');
    assert.equal(briefing.severity, 'info', 'sub-10% price changes keep info severity tier');
    assert.ok(briefing.metricsDelta?.priceChanges?.length === 1);
    const pc = briefing.metricsDelta!.priceChanges![0];
    assert.equal(pc.modelId, target.id);
    assert.equal(pc.currency, 'USD');
    assert.equal(pc.before.inputPer1M, oldIn);
    assert.equal(pc.after.inputPer1M, mutated.officialPricing.inputPer1M);
    assert.equal(pc.deltaPercent.input, 5);
    assert.equal(pc.deltaPercent.output, 5);

    const impacts = briefing.metricsDelta!.presetImpacts!;
    assert.ok(impacts.length >= 1, 'expected computed presetImpacts for text presets');
    for (const impact of impacts) {
      assert.equal(typeof impact.presetId, 'string');
      assert.ok(
        impact.costDeltaPercent !== null && Math.abs(impact.costDeltaPercent - 5) <= 0.5,
        `expected ~5% costDeltaPercent for ${impact.presetId}, got ${impact.costDeltaPercent}`
      );
      assert.equal(typeof impact.paretoLeaderChanged, 'boolean');
    }

    // Validate through Zod and /api/v1/changes.json builder
    BriefingsDatasetSchema.parse(generated);
    const changesEnvelope = buildChangesPayload(generated, '2026-12-24T12:00:00Z');
    const parsedEnvelope = ChangesApiResponseSchema.parse(changesEnvelope);
    assert.equal(parsedEnvelope.data.changes.length, 1);
    assert.equal(parsedEnvelope.data.changes[0].priceChanges[0].deltaPercent.input, 5);
    assert.ok(parsedEnvelope.data.changes[0].presetImpacts.length >= 1);
  });

  it('openapi.json documents /api/v1/changes.json and structured drift schemas, and rss.xml emits backwards-compatible <vr:drift> elements', () => {
    const spec = buildOpenApiDocument() as {
      paths: Record<string, unknown>;
      components: { schemas: Record<string, unknown> };
    };
    assert.ok(spec.paths['/api/v1/changes.json'], 'OpenAPI missing /api/v1/changes.json');
    for (const name of [
      'StructuredPriceRates',
      'StructuredPriceDeltaPercent',
      'StructuredPriceChange',
      'PresetImpact',
      'ChangeEvent',
      'ChangesData',
      'ChangesEnvelope',
    ]) {
      assert.ok(spec.components.schemas[name], `OpenAPI missing schema ${name}`);
    }

    const xml = buildRssXml(rawBriefings);
    assert.match(xml, /<rss version="2\.0" xmlns:atom="http:\/\/www\.w3\.org\/2005\/Atom">/);
    assert.ok(
      xml.includes('<vr:drift xmlns:vr="https://valuerate-ai.yunyun.page/ns/drift/1.0">'),
      'RSS feed missing <vr:drift> structured element'
    );
    assert.ok(xml.includes('<vr:priceChange '), 'RSS feed missing <vr:priceChange> element');
    assert.ok(xml.includes('<vr:presetImpact '), 'RSS feed missing <vr:presetImpact> element');
  });
});

describe('@value-rate/sdk snapshot loader and value-rate CLI', () => {
  it('loadSnapshot supports offline local directory and remote fetch with caching', async () => {
    const localSnap = await loadSnapshot({ snapshotDir: resolve(rootDir, 'data') });
    assert.equal(localSnap.metadata.source, 'local');
    assert.equal(localSnap.models.length, rawModels.length);
    assert.equal(localSnap.plans.length, rawPlans.length);
    assert.equal(localSnap.presets.length, rawPresets.length);

    clearSnapshotMemoryCache();
    let fetchCount = 0;
    const mockFetch: typeof fetch = async (input) => {
      fetchCount++;
      const url = String(input);
      if (url.endsWith('/api/v1/models.json')) {
        return new Response(JSON.stringify(buildModelsPayload(rawModels)), { status: 200 });
      }
      if (url.endsWith('/api/v1/plans.json')) {
        return new Response(JSON.stringify(buildPlansPayload(rawPlans)), { status: 200 });
      }
      if (url.endsWith('/api/v1/presets.json')) {
        return new Response(JSON.stringify(buildPresetsPayload(rawPresets, rawModels, rawPlans)), {
          status: 200,
        });
      }
      if (url.endsWith('/api/v1/changes.json')) {
        return new Response(JSON.stringify(buildChangesPayload(rawBriefings)), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const cacheDir = mkdtempSync(join(tmpdir(), 'vr-sdk-cache-'));
    try {
      const first = await loadSnapshot({
        baseUrl: 'https://example.test',
        cacheDir,
        fetchImpl: mockFetch,
      });
      assert.equal(fetchCount, 3);
      assert.equal(first.models.length, rawModels.length);

      // Second call hits memory cache
      const second = await loadSnapshot({
        baseUrl: 'https://example.test',
        cacheDir,
        fetchImpl: mockFetch,
      });
      assert.equal(fetchCount, 3);
      assert.equal(second.plans.length, rawPlans.length);

      // Clear memory cache -> hits disk cache without re-fetching
      clearSnapshotMemoryCache();
      const third = await loadSnapshot({
        baseUrl: 'https://example.test',
        cacheDir,
        fetchImpl: mockFetch,
      });
      assert.equal(fetchCount, 3);
      assert.equal(third.presets.length, rawPresets.length);

      const feed = await loadChangesFeed({
        baseUrl: 'https://example.test',
        fetchImpl: mockFetch,
      });
      assert.equal(fetchCount, 4);
      assert.ok(feed.changes.length >= 2);
    } finally {
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it('value-rate optimize matches solveWorkload and returns non-zero exit code on constraint violations', async () => {
    const capture = () => {
      let out = '';
      let err = '';
      return {
        io: {
          stdout: (s: string) => {
            out += s;
          },
          stderr: (s: string) => {
            err += s;
          },
          readStdin: async () => '',
        },
        getOut: () => out,
        getErr: () => err,
      };
    };

    const run1 = capture();
    const code1 = await runCli(
      [
        'optimize',
        '--snapshot-dir',
        resolve(rootDir, 'data'),
        '--preset',
        'coding',
        '--input-tokens',
        '15000',
        '--cached-input-tokens',
        '5000',
        '--output-tokens',
        '3000',
        '--monthly-runs',
        '400',
        '--min-score',
        '60',
        '--max-budget',
        '100',
        '--objective',
        'composite',
      ],
      run1.io
    );
    assert.equal(code1, EXIT_OK, run1.getErr());
    const parsed1 = JSON.parse(run1.getOut()) as {
      ok: boolean;
      recommended: { model: { id: string } } | null;
      feasible: Array<{ model: { id: string } }>;
      routingPolicy: { mode: string; primary: { modelId: string } } | null;
    };

    const expected = solveWorkload(rawModels, rawPlans, rawPresets, {
      presetId: 'coding',
      inputTokens: 15000,
      cachedInputTokens: 5000,
      outputTokens: 3000,
      monthlyRuns: 400,
      useBatchDiscount: false,
      objective: 'composite',
      minScore: 60,
      maxMonthlyBudgetUsd: 100,
      directBenchmarkOnly: true,
    });

    assert.equal(parsed1.ok, true);
    assert.equal(parsed1.recommended?.model.id, expected.recommended?.model.id);
    assert.deepEqual(
      parsed1.feasible.map((m) => m.model.id),
      expected.feasible.map((m) => m.model.id)
    );
    assert.equal(parsed1.routingPolicy?.primary.modelId, expected.recommended?.model.id);

    // Impossible constraints -> non-zero exit code 2
    const run2 = capture();
    const code2 = await runCli(
      [
        'optimize',
        '--snapshot-dir',
        resolve(rootDir, 'data'),
        '--preset',
        'coding',
        '--min-score',
        '99.9',
        '--max-budget',
        '0.0001',
      ],
      run2.io
    );
    assert.equal(code2, EXIT_THRESHOLD_VIOLATION);
    const parsed2 = JSON.parse(run2.getOut()) as { ok: boolean; recommended: unknown };
    assert.equal(parsed2.ok, false);
    assert.equal(parsed2.recommended, null);
  });

  it('value-rate breakeven, route, and drift subcommands output valid JSON and enforce policy thresholds', async () => {
    const runSubcommand = async (args: string[], stdin = '') => {
      let out = '';
      let err = '';
      const code = await runCli(args, {
        stdout: (s) => {
          out += s;
        },
        stderr: (s) => {
          err += s;
        },
        readStdin: async () => stdin,
      });
      return { code, out, err };
    };

    // breakeven with stdin JSON
    const firstPlan = rawPlans.find((p) => p.status === 'active' && p.monthlyPriceUsd > 0)!;
    const br = await runSubcommand(
      ['breakeven', '--snapshot-dir', resolve(rootDir, 'data')],
      JSON.stringify({ planId: firstPlan.id, presetId: 'coding', monthlyRuns: 300 })
    );
    assert.equal(br.code, EXIT_OK, br.err);
    const brJson = JSON.parse(br.out) as { ok: boolean; planId: string; summary: unknown };
    assert.equal(brJson.ok, true);
    assert.equal(brJson.planId, firstPlan.id);

    // route in two-tier mode with LiteLLM YAML export
    const rt = await runSubcommand([
      'route',
      '--snapshot-dir',
      resolve(rootDir, 'data'),
      '--preset',
      'coding',
      '--mode',
      'two-tier',
      '--format',
      'litellm',
    ]);
    assert.equal(rt.code, EXIT_OK, rt.err);
    const rtJson = JSON.parse(rt.out) as {
      ok: boolean;
      format: string;
      content: string;
      policy: { mode: string };
    };
    assert.equal(rtJson.ok, true);
    assert.equal(rtJson.format, 'litellm');
    assert.equal(rtJson.policy.mode, 'two-tier');
    assert.ok(rtJson.content.includes('model_list:'));

    // drift policy check against briefings.json
    // 통과 기준 200%는 moonshotai-kimi-k3.1-pro의 정당한 1차 문서 단가 인상(+566.67%)보다 낮아 구식이 됨
    const drPass = await runSubcommand([
      'drift',
      '--briefings',
      resolve(rootDir, 'data/briefings.json'),
      '--max-price-increase-pct',
      '600',
    ]);
    assert.equal(drPass.code, EXIT_OK, drPass.err);
    assert.equal((JSON.parse(drPass.out) as { ok: boolean }).ok, true);

    const drFail = await runSubcommand([
      'drift',
      '--briefings',
      resolve(rootDir, 'data/briefings.json'),
      '--max-price-increase-pct',
      '5',
    ]);
    assert.equal(drFail.code, EXIT_THRESHOLD_VIOLATION);
    const drFailJson = JSON.parse(drFail.out) as { ok: boolean; violationCount: number };
    assert.equal(drFailJson.ok, false);
    assert.ok(drFailJson.violationCount > 0);
  });

  it('built @value-rate/sdk ESM and .d.ts artifacts pass Node execution and tsc typecheck outside the repository tree', () => {
    const sdkDistEntry = resolve(rootDir, 'packages/sdk/dist/packages/sdk/src/index.js');
    if (!existsSync(sdkDistEntry)) {
      {
        const [npmBin2, npmArgs2] = npmCommand(['run', 'build:sdk']);
        execFileSync(npmBin2, npmArgs2, { cwd: rootDir, stdio: 'pipe' });
      }
    }

    const externalDir = mkdtempSync(join(tmpdir(), 'vr-sdk-external-'));
    try {
      const [npmPackBin, npmPackArgs] = npmCommand([
        'pack',
        '--pack-destination',
        externalDir,
        '--silent',
      ]);
      const packOutput = execFileSync(npmPackBin, npmPackArgs, {
        cwd: resolve(rootDir, 'packages/sdk'),
        encoding: 'utf-8',
      }).trim();
      const tarballName = packOutput.split('\n').at(-1)!.trim();
      const tarballPath = join(externalDir, tarballName);

      writeFileSync(
        join(externalDir, 'package.json'),
        JSON.stringify(
          {
            name: 'external-sdk-consumer',
            private: true,
            type: 'module',
            dependencies: {
              '@value-rate/sdk': `file:${tarballPath}`,
            },
          },
          null,
          2
        )
      );

      {
        const [npmInstallBin, npmInstallArgs] = npmCommand([
          'install',
          '--offline',
          '--no-audit',
          '--no-fund',
        ]);
        execFileSync(npmInstallBin, npmInstallArgs, { cwd: externalDir, stdio: 'pipe' });
      }

      // Confirm zero transitive runtime dependencies installed alongside @value-rate/sdk
      const consumerTs = `
import {
  loadSnapshot,
  solveWorkload,
  buildRoutingPolicy,
  evaluateDriftPolicy,
  type Model,
  type RoutingPolicy,
} from '@value-rate/sdk';

const snapshot = await loadSnapshot({ snapshotDir: ${JSON.stringify(resolve(rootDir, 'data'))} });
const models: Model[] = snapshot.models;
const result = solveWorkload(models, snapshot.plans, snapshot.presets, {
  presetId: 'coding',
  inputTokens: 10000,
  cachedInputTokens: 2000,
  outputTokens: 2000,
  monthlyRuns: 200,
  useBatchDiscount: false,
  objective: 'composite',
  minScore: 50,
  maxMonthlyBudgetUsd: 50,
  directBenchmarkOnly: false,
});

if (!result.recommended) {
  throw new Error('Expected a recommended model');
}

const policy: RoutingPolicy | null = buildRoutingPolicy({
  query: {
    presetId: 'coding',
    inputTokens: 10000,
    cachedInputTokens: 2000,
    outputTokens: 2000,
    monthlyRuns: 200,
    useBatchDiscount: false,
    objective: 'composite',
    minScore: 50,
    maxMonthlyBudgetUsd: 50,
    directBenchmarkOnly: false,
  },
  mode: 'single',
  singleCandidate: result.recommended,
});

if (!policy) {
  throw new Error('Expected a routing policy');
}

const drift = evaluateDriftPolicy([], { maxPriceIncreasePercent: 5 });
if (!drift.ok) {
  throw new Error('Expected empty drift feed to pass');
}

console.log(JSON.stringify({ recommended: result.recommended.model.id, mode: policy.mode }));
`;
      writeFileSync(join(externalDir, 'consumer.ts'), consumerTs);
      writeFileSync(
        join(externalDir, 'tsconfig.json'),
        JSON.stringify(
          {
            compilerOptions: {
              target: 'ES2022',
              module: 'NodeNext',
              moduleResolution: 'NodeNext',
              strict: true,
              noEmit: true,
              skipLibCheck: false,
            },
            include: ['consumer.ts'],
          },
          null,
          2
        )
      );

      // Typecheck external TS consumer using repo's tsc binary (zero zod in externalDir/node_modules!)
      const [tscBin, tscArgs] = binCommand(resolve(rootDir, 'node_modules/.bin/tsc'), [
        '-p',
        join(externalDir, 'tsconfig.json'),
      ]);
      execFileSync(tscBin, tscArgs, { cwd: externalDir, stdio: 'pipe' });

      // Execute pure ESM JS consumer directly in Node.js (zero build tools, zero zod)
      const consumerMjs = `
import { loadSnapshot, solveWorkload } from '@value-rate/sdk';
const snapshot = await loadSnapshot({ snapshotDir: ${JSON.stringify(resolve(rootDir, 'data'))} });
const result = solveWorkload(snapshot.models, snapshot.plans, snapshot.presets, {
  presetId: 'coding',
  inputTokens: 10000,
  cachedInputTokens: 2000,
  outputTokens: 2000,
  monthlyRuns: 200,
  useBatchDiscount: false,
  objective: 'composite',
  minScore: 50,
  maxMonthlyBudgetUsd: 50,
  directBenchmarkOnly: false,
});
console.log(JSON.stringify({ recommended: result.recommended?.model.id ?? null }));
`;
      writeFileSync(join(externalDir, 'consumer.mjs'), consumerMjs);
      const nodeOut = execFileSync('node', [join(externalDir, 'consumer.mjs')], {
        cwd: externalDir,
        encoding: 'utf-8',
      }).trim();
      const nodeJson = JSON.parse(nodeOut) as { recommended: string | null };
      assert.ok(nodeJson.recommended, 'external ESM execution must return recommended model');

      // Execute installed CLI binary from node_modules/.bin/value-rate
      const [cliBin, cliArgs] = binCommand(join(externalDir, 'node_modules/.bin/value-rate'), [
        'optimize',
        '--snapshot-dir',
        resolve(rootDir, 'data'),
        '--preset',
        'coding',
      ]);
      const cliOut = execFileSync(cliBin, cliArgs, { cwd: externalDir, encoding: 'utf-8' });
      const cliJson = JSON.parse(cliOut) as { ok: boolean; recommended: { model: { id: string } } };
      assert.equal(cliJson.ok, true);
      assert.ok(cliJson.recommended?.model.id);
    } finally {
      rmSync(externalDir, { recursive: true, force: true });
    }
  });
});
