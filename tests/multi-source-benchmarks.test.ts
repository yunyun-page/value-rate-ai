import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  BriefingsDatasetSchema,
  isFirstPartyUrl,
  ModelBenchmarksSchema,
  ModelsDatasetSchema,
  PlansDatasetSchema,
  TaskPresetsDatasetSchema,
  type Model,
} from '../shared/schema.ts';
import { solveWorkload } from '../shared/optimizer.ts';
import {
  buildRouterPolicyPayload,
  computePresetRankings,
} from '../apps/web/src/lib/machine-readable.ts';
import { assertPricingProvenanceHygiene } from '../scripts/validate-data.ts';
import {
  applyBenchmarkScoresWithPrecedence,
  calibrateArenaElo,
  calibratePercentageScore,
  getBenchmarkSourcePriority,
  parseArenaLeaderboardData,
  parseFirstPartyModelCardBenchmarks,
  parseLiveBenchData,
  parseSweBenchData,
  runSync,
  type FetchFn,
} from '../scripts/sync.ts';

const livePlans = PlansDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/plans.json'), 'utf-8'))
);
const liveModels = ModelsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/models.json'), 'utf-8'))
);
const liveBriefings = BriefingsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/briefings.json'), 'utf-8'))
);
const livePresets = TaskPresetsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/task-presets.json'), 'utf-8'))
);

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

function makeSyntheticModel(overrides: Partial<Model> = {}): Model {
  const base = clone(liveModels.find((m) => m.modality === 'text' && m.officialPricing.inputPer1M !== null)!);
  return {
    ...base,
    id: 'synthetic-frontier-1',
    apiModelId: 'openai/synthetic-frontier-1',
    name: 'Synthetic Frontier 1',
    provider: 'OpenAI',
    modality: 'text',
    status: 'active',
    performanceTier: 'frontier',
    benchmarks: {
      general: null,
      coding: null,
      reasoning: null,
      sourceUrl: null,
    },
    sourceUrls: ['https://platform.openai.com/docs/models'],
    ...overrides,
  };
}

describe('benchmark domain whitelist and per-metric provenance schema', () => {
  it('whitelists public fallback benchmark leaderboard domains while blocking 2nd-party blogs', () => {
    assert.equal(isFirstPartyUrl('https://dev.meta.ai/models/'), true);
    assert.equal(isFirstPartyUrl('https://www.swebench.com/'), true);
    assert.equal(isFirstPartyUrl('https://swebench.com/leaderboards.json'), true);
    assert.equal(isFirstPartyUrl('https://livebench.ai/'), true);
    assert.equal(isFirstPartyUrl('https://lmarena.ai/'), true);
    assert.equal(isFirstPartyUrl('https://arena.ai/leaderboard'), true);
    assert.equal(isFirstPartyUrl('https://medium.com/some-benchmark'), false);
    assert.equal(isFirstPartyUrl('https://reddit.com/r/LocalLLaMA'), false);
  });

  it('validates backward-compatible ModelBenchmarks with and without per-metric provenance', () => {
    const legacy = ModelBenchmarksSchema.parse({
      general: 85.2,
      coding: null,
      reasoning: 88.1,
      sourceUrl: 'https://epoch.ai/data/eci',
    });
    assert.equal(legacy.provenance, undefined);

    const extended = ModelBenchmarksSchema.parse({
      general: 85.2,
      coding: 74.6,
      reasoning: 88.1,
      sourceUrl: 'https://epoch.ai/data/eci',
      provenance: {
        general: {
          source: 'epoch-ai',
          sourceUrl: 'https://epoch.ai/data/eci',
          verifiedAt: '2026-12-20T00:00:00Z',
        },
        coding: {
          source: 'swebench',
          sourceUrl: 'https://www.swebench.com/',
          verifiedAt: '2026-12-20T00:00:00Z',
        },
      },
    });
    assert.equal(extended.provenance?.coding?.source, 'swebench');

    assert.throws(() =>
      ModelBenchmarksSchema.parse({
        general: 80,
        coding: null,
        reasoning: null,
        sourceUrl: 'https://epoch.ai/data/eci',
        provenance: {
          general: {
            source: 'arena',
            sourceUrl: 'https://medium.com/untrusted',
            verifiedAt: '2026-12-20T00:00:00Z',
          },
        },
      })
    );
  });
});

describe('deterministic 0-to-100 calibration and fallback benchmark parsers', () => {
  it('calibrates percentage scores strictly and rejects out-of-range or NaN inputs', () => {
    assert.equal(calibratePercentageScore(74.56), 74.6);
    assert.equal(calibratePercentageScore('81.2%'), 81.2);
    assert.equal(calibratePercentageScore(0.745, true), 74.5);
    assert.equal(calibratePercentageScore('0.8%', true), 0.8);
    assert.equal(calibratePercentageScore(-1), null);
    assert.equal(calibratePercentageScore(100.1), null);
    assert.equal(calibratePercentageScore('NaN'), null);
    assert.equal(calibratePercentageScore(null), null);
  });

  it('calibrates Arena Elo linearly on [1000, 1500] -> [0, 100] and rejects non-Elo values', () => {
    assert.equal(calibrateArenaElo(1000), 0);
    assert.equal(calibrateArenaElo(1250), 50);
    assert.equal(calibrateArenaElo(1400), 80);
    assert.equal(calibrateArenaElo(1500), 100);
    assert.equal(calibrateArenaElo(1600), 100);
    assert.equal(calibrateArenaElo(50), null);
    assert.equal(calibrateArenaElo(599), null);
    assert.equal(calibrateArenaElo(2500), null);
    assert.equal(calibrateArenaElo('invalid'), null);
  });

  it('parses SWE-bench Verified over Lite and leaves general/reasoning null', () => {
    const idx = parseSweBenchData({
      leaderboards: [
        {
          name: 'Lite',
          results: [{ name: 'Synthetic Frontier 1', resolved: 0.55 }],
        },
        {
          name: 'Verified',
          results: [
            { name: 'Synthetic Frontier 1', resolved: 76.4 },
            { name: 'Invalid Score Model', resolved: 145 },
          ],
        },
      ],
    });
    const hit = idx.get('synthetic frontier 1');
    assert.ok(hit);
    assert.equal(hit.coding, 76.4);
    assert.equal(hit.general, null);
    assert.equal(hit.reasoning, null);
    assert.equal(hit.source, 'swebench');
    assert.equal(idx.has('invalid score model'), false);
  });

  it('parses SWE-bench HTML embedded leaderboard-data JSON array and indexes model_display alongside name', () => {
    const html = `<!doctype html>
      <html>
        <head><title>SWE-bench</title></head>
        <body>
          <script type="application/json" id="leaderboard-data">
            [
              {
                "name": "Lite",
                "results": [
                  { "name": "Scaffold + Synthetic Frontier 1", "model_display": "Synthetic Frontier 1", "resolved": 52.3 }
                ]
              },
              {
                "name": "Verified",
                "results": [
                  { "name": "Agent A + Synthetic Frontier 1", "model_display": "Synthetic Frontier 1", "resolved": 78.6 },
                  { "name": "Agent B + Synthetic Frontier 1", "model_display": "Synthetic Frontier 1", "resolved": 71.2 },
                  { "name": "Only Name Model", "resolved": 64.5 }
                ]
              }
            ]
          </script>
        </body>
      </html>`;
    const idx = parseSweBenchData(html);
    const hitByDisplay = idx.get('synthetic frontier 1');
    assert.ok(hitByDisplay);
    assert.equal(hitByDisplay.coding, 78.6);
    assert.equal(hitByDisplay.general, null);
    assert.equal(hitByDisplay.reasoning, null);
    assert.equal(hitByDisplay.source, 'swebench');

    const hitByName = idx.get('only name model');
    assert.ok(hitByName);
    assert.equal(hitByName.coding, 64.5);

    assert.equal(parseSweBenchData('<html><body>no embedded script</body></html>').size, 0);
  });

  it('parses LiveBench CSV and JSON without imputing missing columns', () => {
    const csv = [
      'model,Global Average,Reasoning Average,Coding Average',
      'Synthetic Frontier 1,82.4,89.1,77.3',
      'Partial Model,68.0,,',
    ].join('\n');
    const idx = parseLiveBenchData(csv);
    const full = idx.get('synthetic frontier 1');
    assert.ok(full);
    assert.equal(full.general, 82.4);
    assert.equal(full.reasoning, 89.1);
    assert.equal(full.coding, 77.3);

    const partial = idx.get('partial model');
    assert.ok(partial);
    assert.equal(partial.general, 68.0);
    assert.equal(partial.coding, null);
    assert.equal(partial.reasoning, null);
  });

  it('parses Arena leaderboard JSON and CSV into calibrated general/coding scores', () => {
    const idx = parseArenaLeaderboardData({
      data: [
        { model: 'Synthetic Frontier 1', rating: 1425, coding_rating: 1450 },
        { model: 'Broken Elo', rating: 99 },
      ],
    });
    const hit = idx.get('synthetic frontier 1');
    assert.ok(hit);
    assert.equal(hit.general, 85);
    assert.equal(hit.coding, 90);
    assert.equal(hit.reasoning, null);
    assert.equal(idx.has('broken elo'), false);
  });

  it('parses first-party model card benchmarks without cross-model contamination', () => {
    const m1 = makeSyntheticModel({
      id: 'openai-alpha-1',
      apiModelId: 'openai/alpha-1',
      name: 'Alpha 1',
    });
    const m2 = makeSyntheticModel({
      id: 'openai-beta-2',
      apiModelId: 'openai/beta-2',
      name: 'Beta 2',
    });
    const html = `
      <section>
        <h2>Alpha 1</h2>
        <p>Alpha 1 achieves SWE-bench Verified: 74.2% and GPQA Diamond: 86.0%.</p>
      </section>
      <section>
        <h2>Beta 2</h2>
        <p>Beta 2 achieves MMLU-Pro: 79.5% on general reasoning tasks.</p>
      </section>
    `;
    const res = parseFirstPartyModelCardBenchmarks(
      html,
      'https://platform.openai.com/docs/models',
      [m1, m2]
    );
    const hit1 = res.get('openai-alpha-1');
    assert.ok(hit1);
    assert.equal(hit1.coding, 74.2);
    assert.equal(hit1.reasoning, 86.0);
    assert.equal(hit1.general, null);

    const hit2 = res.get('openai-beta-2');
    assert.ok(hit2);
    assert.equal(hit2.general, 79.5);
    assert.equal(hit2.coding, null);
    assert.equal(hit2.reasoning, null);
  });

  it('assigns distant scores in single-target mode even beyond maxWindowChars', () => {
    const textModel = makeSyntheticModel({
      id: 'openai-solo-1',
      apiModelId: 'openai/solo-1',
      name: 'Solo Model',
    });
    const imageModel = makeSyntheticModel({
      id: 'openai-solo-img',
      apiModelId: 'openai/solo-img',
      name: 'Solo Image',
      modality: 'image',
    });
    const text = `Solo Model overview. ${'x'.repeat(500)} SWE-bench Verified: 76.8% and MMLU-Pro: 83.4%.`;
    const res = parseFirstPartyModelCardBenchmarks(
      text,
      'https://platform.openai.com/docs/models',
      [textModel, imageModel]
    );
    assert.equal(res.size, 1);
    const hit = res.get('openai-solo-1');
    assert.ok(hit);
    assert.equal(hit.coding, 76.8);
    assert.equal(hit.general, 83.4);
    assert.equal(hit.reasoning, null);
  });

  it('breaks multi-model preceding ties in favor of the first model in targetModels order', () => {
    const gpt5 = makeSyntheticModel({
      id: 'openai-gpt-5',
      apiModelId: 'openai/gpt-5',
      name: 'GPT-5',
    });
    const gpt5Pro = makeSyntheticModel({
      id: 'openai-gpt-5-pro',
      apiModelId: 'openai/gpt-5-pro',
      name: 'GPT-5 Pro',
    });
    const text = 'GPT-5 Pro achieves SWE-bench Verified: 78.4% and GPQA Diamond: 88.2%.';

    const forward = parseFirstPartyModelCardBenchmarks(
      text,
      'https://platform.openai.com/docs/models',
      [gpt5, gpt5Pro]
    );
    assert.equal(forward.get('openai-gpt-5')?.coding, 78.4);
    assert.equal(forward.get('openai-gpt-5')?.reasoning, 88.2);
    assert.equal(forward.has('openai-gpt-5-pro'), false);

    const reversed = parseFirstPartyModelCardBenchmarks(
      text,
      'https://platform.openai.com/docs/models',
      [gpt5Pro, gpt5]
    );
    assert.equal(reversed.get('openai-gpt-5-pro')?.coding, 78.4);
    assert.equal(reversed.get('openai-gpt-5-pro')?.reasoning, 88.2);
    assert.equal(reversed.has('openai-gpt-5'), false);
  });

  it('awards fallback nearest-following ties to all models tied at minimum distance within window', () => {
    const gpt5 = makeSyntheticModel({
      id: 'openai-gpt-5',
      apiModelId: 'openai/gpt-5',
      name: 'GPT-5',
    });
    const gpt5Pro = makeSyntheticModel({
      id: 'openai-gpt-5-pro',
      apiModelId: 'openai/gpt-5-pro',
      name: 'GPT-5 Pro',
    });
    const other = makeSyntheticModel({
      id: 'openai-other',
      apiModelId: 'openai/other-model',
      name: 'Other Model',
    });
    const text = 'SWE-bench Verified: 81.5% is achieved by GPT-5 Pro, ahead of Other Model.';

    const res = parseFirstPartyModelCardBenchmarks(
      text,
      'https://platform.openai.com/docs/models',
      [gpt5, gpt5Pro, other]
    );
    assert.equal(res.get('openai-gpt-5')?.coding, 81.5);
    assert.equal(res.get('openai-gpt-5-pro')?.coding, 81.5);
    assert.equal(res.has('openai-other'), false);
  });

  it('enforces exact 240-character maxWindowChars boundaries for preceding and following mentions', () => {
    const alpha = makeSyntheticModel({
      id: 'openai-alpha-1',
      apiModelId: 'openai/alpha-1',
      name: 'Alpha 1',
    });
    const beta = makeSyntheticModel({
      id: 'openai-beta-2',
      apiModelId: 'openai/beta-2',
      name: 'Beta 2',
    });

    // Preceding mention at exact distance 240 -> included
    const precAt240 = `Alpha 1${' '.repeat(240 - 'Alpha 1'.length)}MMLU-Pro: 80.0%${' '.repeat(300)}Beta 2`;
    const resPrec240 = parseFirstPartyModelCardBenchmarks(
      precAt240,
      'https://platform.openai.com/docs/models',
      [alpha, beta]
    );
    assert.equal(resPrec240.get('openai-alpha-1')?.general, 80.0);
    assert.equal(resPrec240.has('openai-beta-2'), false);

    // Preceding mention at distance 241 -> excluded
    const precAt241 = `Alpha 1${' '.repeat(241 - 'Alpha 1'.length)}MMLU-Pro: 80.0%${' '.repeat(300)}Beta 2`;
    const resPrec241 = parseFirstPartyModelCardBenchmarks(
      precAt241,
      'https://platform.openai.com/docs/models',
      [alpha, beta]
    );
    assert.equal(resPrec241.size, 0);

    // Following mention at exact distance 240 (matchIdx=0, mention at index 240) -> included via fallback
    const scoreText = 'MMLU-Pro: 82.0%';
    const follAt240 = `${scoreText}${' '.repeat(240 - scoreText.length)}Alpha 1${' '.repeat(300)}Beta 2`;
    const resFoll240 = parseFirstPartyModelCardBenchmarks(
      follAt240,
      'https://platform.openai.com/docs/models',
      [alpha, beta]
    );
    assert.equal(resFoll240.get('openai-alpha-1')?.general, 82.0);
    assert.equal(resFoll240.has('openai-beta-2'), false);

    // Following mention at distance 241 -> excluded
    const follAt241 = `${scoreText}${' '.repeat(241 - scoreText.length)}Alpha 1${' '.repeat(300)}Beta 2`;
    const resFoll241 = parseFirstPartyModelCardBenchmarks(
      follAt241,
      'https://platform.openai.com/docs/models',
      [alpha, beta]
    );
    assert.equal(resFoll241.size, 0);
  });

  it('handles unsorted multi-term mentions (slug before name) accurately', () => {
    const gamma = makeSyntheticModel({
      id: 'openai-gamma-1',
      apiModelId: 'openai/gamma-slug-1',
      name: 'Gamma One',
    });
    const delta = makeSyntheticModel({
      id: 'openai-delta-2',
      apiModelId: 'openai/delta-slug-2',
      name: 'Delta Two',
    });
    // Slug appears before display name so raw findModelMentions output is unsorted
    const text = [
      'gamma-slug-1 reaches SWE-bench Verified: 72.0%.',
      ' '.repeat(260),
      'Delta Two reaches SWE-bench Verified: 65.0%.',
      ' '.repeat(260),
      'Gamma One reaches GPQA Diamond: 84.5%.',
    ].join('');

    const res = parseFirstPartyModelCardBenchmarks(
      text,
      'https://platform.openai.com/docs/models',
      [gamma, delta]
    );
    assert.equal(res.get('openai-gamma-1')?.coding, 72.0);
    assert.equal(res.get('openai-gamma-1')?.reasoning, 84.5);
    assert.equal(res.get('openai-delta-2')?.coding, 65.0);
    assert.equal(res.get('openai-delta-2')?.reasoning, null);
  });

  it('scales efficiently on 60 KB (13 models) and 120 KB (50 models) multi-model documents', () => {
    const buildMultiModelDoc = (modelCount: number, targetChars: number) => {
      const models = Array.from({ length: modelCount }, (_, i) => {
        const tag = String(i + 1).padStart(3, '0');
        return makeSyntheticModel({
          id: `openai-scale-${tag}`,
          apiModelId: `openai/scale-model-${tag}`,
          name: `Scale Model ${tag}`,
        });
      });
      const chunks: string[] = [];
      let idx = 0;
      while (chunks.join('\n').length < targetChars) {
        const m = models[idx % modelCount];
        const coding = (60 + (idx % 20)).toFixed(1);
        const reasoning = (70 + (idx % 20)).toFixed(1);
        const general = (75 + (idx % 20)).toFixed(1);
        chunks.push(
          `${m.name} (${m.apiModelId.split('/')[1]}) overview: ` +
            `SWE-bench Verified: ${coding}% GPQA Diamond: ${reasoning}% MMLU-Pro: ${general}%. ` +
            'Documentation filler for realistic multi-model card spacing. '.repeat(3)
        );
        idx++;
      }
      return { models, text: chunks.join('\n').slice(0, targetChars) };
    };

    const doc60 = buildMultiModelDoc(13, 60_000);
    const t60Start = performance.now();
    const res60 = parseFirstPartyModelCardBenchmarks(
      doc60.text,
      'https://platform.openai.com/docs/models',
      doc60.models
    );
    const elapsed60Ms = performance.now() - t60Start;
    assert.equal(res60.size, 13);
    assert.deepEqual(
      [...res60.keys()],
      doc60.models.map((m) => m.id)
    );
    assert.ok(elapsed60Ms < 250, `Expected 60 KB / 13 models parse < 250ms, got ${elapsed60Ms.toFixed(2)}ms`);

    const doc120 = buildMultiModelDoc(50, 120_000);
    const t120Start = performance.now();
    const res120 = parseFirstPartyModelCardBenchmarks(
      doc120.text,
      'https://platform.openai.com/docs/models',
      doc120.models
    );
    const elapsed120Ms = performance.now() - t120Start;
    assert.equal(res120.size, 50);
    assert.deepEqual(
      [...res120.keys()],
      doc120.models.map((m) => m.id)
    );
    assert.ok(elapsed120Ms < 500, `Expected 120 KB / 50 models parse < 500ms, got ${elapsed120Ms.toFixed(2)}ms`);
  });
});

describe('deterministic source precedence and non-text scope guard', () => {
  it('enforces Artificial Analysis > Epoch AI > public fallbacks without overwriting higher-priority scores', () => {
    assert.ok(
      getBenchmarkSourcePriority('artificial-analysis') < getBenchmarkSourcePriority('epoch-ai')
    );
    assert.ok(
      getBenchmarkSourcePriority('epoch-ai') < getBenchmarkSourcePriority('swebench')
    );
    assert.ok(
      getBenchmarkSourcePriority('swebench') < getBenchmarkSourcePriority('livebench')
    );
    assert.ok(getBenchmarkSourcePriority('livebench') < getBenchmarkSourcePriority('arena'));
    assert.ok(getBenchmarkSourcePriority('arena') < getBenchmarkSourcePriority('first-party-card'));

    const model = makeSyntheticModel({
      benchmarks: {
        general: 88.5,
        coding: null,
        reasoning: 91.0,
        sourceUrl: 'https://epoch.ai/data/eci',
      },
    });

    // Lower-priority SWE-bench fills missing coding, never overwrites Epoch general/reasoning
    const changedSwe = applyBenchmarkScoresWithPrecedence(model, {
      general: 60.0,
      coding: 78.4,
      reasoning: 50.0,
      source: 'swebench',
      sourceUrl: 'https://www.swebench.com/',
      verifiedAt: '2026-12-20T00:00:00Z',
    });
    assert.equal(changedSwe, true);
    assert.equal(model.benchmarks.general, 88.5);
    assert.equal(model.benchmarks.reasoning, 91.0);
    assert.equal(model.benchmarks.coding, 78.4);
    assert.equal(model.benchmarks.sourceUrl, 'https://epoch.ai/data/eci');
    assert.equal(model.benchmarks.provenance?.coding?.source, 'swebench');

    // Highest-priority Artificial Analysis upgrades both SWE-bench coding and Epoch general
    const changedAa = applyBenchmarkScoresWithPrecedence(model, {
      general: 70.0,
      coding: 82.1,
      reasoning: null,
      source: 'artificial-analysis',
      sourceUrl: 'https://artificialanalysis.ai/api/v2/language/models',
      verifiedAt: '2026-12-20T01:00:00Z',
    });
    assert.equal(changedAa, true);
    assert.equal(model.benchmarks.general, 70.0);
    assert.equal(model.benchmarks.coding, 82.1);
    assert.equal(model.benchmarks.provenance?.coding?.source, 'artificial-analysis');
    assert.equal(model.benchmarks.sourceUrl, 'https://artificialanalysis.ai/api/v2/language/models');

    // Non-text models must remain untouched
    const audioModel = makeSyntheticModel({ modality: 'audio' });
    const audioChanged = applyBenchmarkScoresWithPrecedence(audioModel, {
      general: 80,
      coding: 80,
      reasoning: 80,
      source: 'epoch-ai',
      sourceUrl: 'https://epoch.ai/data/eci',
      verifiedAt: '2026-12-20T00:00:00Z',
    });
    assert.equal(audioChanged, false);
    assert.equal(audioModel.benchmarks.general, null);
  });
});

describe('free-tier pricing provenance hygiene', () => {
  it('enforces zero stale catalog provenance on live data/models.json and rejects violations', () => {
    assert.doesNotThrow(() => assertPricingProvenanceHygiene(liveModels));

    const badMulti = makeSyntheticModel({
      id: 'bad-free-multi',
      apiModelId: 'meta/bad-free:free',
      officialPricing: {
        ...makeSyntheticModel().officialPricing,
        inputPer1M: null,
        outputPer1M: null,
        cachedInputPer1M: null,
      },
      pricingProvenance: {
        tier: 'multi-catalog',
        sources: ['models.dev', 'openrouter'],
        pricingSourceUrl: 'https://models.dev/api.json',
        verifiedAt: '2026-12-20T00:00:00Z',
      },
    });
    assert.throws(() => assertPricingProvenanceHygiene([badMulti]), /multi-catalog/);

    const badSingle = {
      ...badMulti,
      id: 'bad-free-single',
      pricingProvenance: {
        tier: 'single-catalog' as const,
        sources: ['openrouter'],
        pricingSourceUrl: 'https://openrouter.ai/api/v1/models',
        verifiedAt: '2026-12-20T00:00:00Z',
      },
    };
    assert.throws(() => assertPricingProvenanceHygiene([badSingle]), /single-catalog/);
  });

  it('clears stale multi-catalog provenance on :free SKUs and tracks paid SKU separately when listed', async () => {
    const prevAaKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    delete process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    try {
      const freeMuse = clone(liveModels.find((m) => m.id === 'meta-muse-ember-1.1')!);
      freeMuse.pricingProvenance = {
        tier: 'multi-catalog',
        sources: ['models.dev', 'openrouter'],
        pricingSourceUrl: 'https://models.dev/api.json',
        verifiedAt: '2026-12-19T00:00:00Z',
      };

      const mockFetch: FetchFn = async (url) => {
        if (url.includes('models.dev')) {
          return new Response(
            JSON.stringify({
              meta: {
                models: {
                  'muse-ember-1.1': {
                    name: 'Meta Muse Ember 1.1',
                    release_date: '2026-12-15',
                    reasoning: false,
                    modalities: { input: ['text'], output: ['text'] },
                    cost: { input: 0.12, output: 0.48 },
                    limit: { context: 1048576, output: 524288 },
                  },
                },
              },
            }),
            { status: 200 }
          );
        }
        if (url.includes('openrouter.ai') || url.includes('ai-gateway.vercel.sh')) {
          return new Response(JSON.stringify({ data: [] }), { status: 200 });
        }
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        return new Response('not found', { status: 404, statusText: 'Not Found' });
      };

      const { report, models: outModels } = await runSync({
        dryRun: true,
        fetchFn: mockFetch,
        plans: clone(livePlans),
        models: [freeMuse],
        briefings: clone(liveBriefings),
        now: new Date('2026-12-20T00:00:00Z'),
      });

      const outFree = outModels.find((m) => m.id === 'meta-muse-ember-1.1')!;
      assert.equal(outFree.officialPricing.inputPer1M, null);
      assert.equal(outFree.officialPricing.outputPer1M, null);
      assert.equal(outFree.pricingProvenance.tier, 'static-seed');
      assert.equal(outFree.pricingProvenance.pricingSourceUrl, null);

      const outPaid = outModels.find((m) => m.id === 'meta-muse-ember-1.1-paid');
      assert.ok(outPaid, 'expected separate paid SKU to be tracked when listed in catalog');
      assert.equal(outPaid.apiModelId, 'meta/muse-ember-1.1');
      assert.equal(outPaid.officialPricing.inputPer1M, 0.12);
      assert.equal(outPaid.officialPricing.outputPer1M, 0.48);

      assert.doesNotThrow(() => assertPricingProvenanceHygiene(outModels));
      assert.ok(
        report.warnings.some((w) => w.includes('ARTIFICIAL_ANALYSIS_API_KEY')),
        'expected visible warning when ARTIFICIAL_ANALYSIS_API_KEY is missing'
      );
    } finally {
      if (prevAaKey !== undefined) process.env.ARTIFICIAL_ANALYSIS_API_KEY = prevAaKey;
    }
  });
});

describe('end-to-end multi-source ingestion, unscored reporting, rankings, and optimizer', () => {
  it('populates frontier and coding-fallback models via AA + public fallbacks, isolates failures, ranks in APIs, and reduces directBenchmarkOnly exclusions', async () => {
    const prevAaKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    const prevLiveBenchUrl = process.env.LIVEBENCH_TABLE_URL;
    const prevArenaUrl = process.env.ARENA_LEADERBOARD_URL;
    process.env.ARTIFICIAL_ANALYSIS_API_KEY = 'test-aa-key';
    process.env.LIVEBENCH_TABLE_URL = 'https://livebench.ai/table_latest.csv';
    process.env.ARENA_LEADERBOARD_URL = 'https://lmarena.ai/api/leaderboard';
    try {
      const unscoredFrontier = makeSyntheticModel({
        id: 'openai-gpt-6-2-astra-pro',
        apiModelId: 'openai/gpt-6.2-astra-pro',
        name: 'GPT-6.2 Astra Pro',
        provider: 'OpenAI',
        performanceTier: 'frontier',
        officialPricing: {
          ...makeSyntheticModel().officialPricing,
          inputPer1M: 5,
          outputPer1M: 20,
          cachedInputPer1M: 0.5,
        },
      });
      const codingFallbackModel = makeSyntheticModel({
        id: 'mistralai-mistral-5-flash',
        apiModelId: 'mistralai/mistral-5-flash',
        name: 'Mistral 5 Flash',
        provider: 'Mistral AI',
        performanceTier: 'economy',
        benchmarks: {
          general: 72.0,
          coding: null,
          reasoning: 80.1,
          sourceUrl: 'https://epoch.ai/data/eci',
        },
        officialPricing: {
          ...makeSyntheticModel().officialPricing,
          inputPer1M: 0.2,
          outputPer1M: 0.6,
          cachedInputPer1M: 0.05,
        },
        sourceUrls: ['https://mistral.ai/pricing'],
      });
      const cardOnlyModel = makeSyntheticModel({
        id: 'anthropic-claude-mythos-5-2',
        apiModelId: 'anthropic/claude-mythos-5.2',
        name: 'Claude Mythos 5.2',
        provider: 'Anthropic',
        performanceTier: 'frontier',
        officialPricing: {
          ...makeSyntheticModel().officialPricing,
          inputPer1M: 4,
          outputPer1M: 18,
          cachedInputPer1M: 0.4,
        },
        sourceUrls: ['https://www.anthropic.com/pricing'],
      });

      const codingPreset = livePresets.find((p) => p.id === 'coding')!;
      const codingQuery = {
        presetId: 'coding',
        inputTokens: codingPreset.inputTokens,
        cachedInputTokens: codingPreset.cachedInputTokens,
        outputTokens: codingPreset.outputTokens,
        monthlyRuns: 1000,
        objective: 'composite' as const,
        minScore: null,
        maxMonthlyBudgetUsd: null,
        useBatchDiscount: false,
        directBenchmarkOnly: true,
        performanceWeight: 0.65,
        costWeight: 0.35,
      };
      const beforeOpt = solveWorkload(
        [unscoredFrontier, codingFallbackModel, cardOnlyModel],
        livePlans,
        livePresets,
        codingQuery
      );
      assert.equal(beforeOpt.excluded.length, 3);

      const mockFetch: FetchFn = async (url) => {
        if (url.includes('artificialanalysis.ai')) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  name: 'GPT-6.2 Astra Pro',
                  slug: 'gpt-6.2-astra-pro',
                  provider: 'OpenAI',
                  evaluations: {
                    artificial_analysis_intelligence_index: 91.4,
                    artificial_analysis_coding_index: 89.2,
                    artificial_analysis_math_index: 93.0,
                  },
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (url.includes('swebench.com')) {
          return new Response(
            `<html><body><script type="application/json" id="leaderboard-data">${JSON.stringify([
              {
                name: 'Verified',
                results: [
                  {
                    name: 'Agent + Mistral 5 Flash',
                    model_display: 'Mistral 5 Flash',
                    resolved: 71.8,
                  },
                ],
              },
            ])}</script></body></html>`,
            { status: 200, headers: { 'content-type': 'text/html' } }
          );
        }
        // Simulate isolated LiveBench outage
        if (url.includes('livebench.ai')) {
          return new Response('Service Unavailable', { status: 503, statusText: 'Service Unavailable' });
        }
        if (url.includes('lmarena.ai')) {
          return new Response(JSON.stringify({ data: [] }), { status: 200 });
        }
        if (url.includes('models.dev')) {
          return new Response(
            JSON.stringify({
              openai: {
                models: {
                  'gpt-6.5-unscored': {
                    name: 'GPT-6.5 Unscored',
                    release_date: '2026-12-18',
                    reasoning: true,
                    modalities: { input: ['text'], output: ['text'] },
                    cost: { input: 3, output: 12 },
                    limit: { context: 256000, output: 32768 },
                  },
                },
              },
            }),
            { status: 200 }
          );
        }
        if (url.includes('openrouter.ai') || url.includes('ai-gateway.vercel.sh')) {
          return new Response(JSON.stringify({ data: [] }), { status: 200 });
        }
        if (url.includes('litellm')) return new Response(JSON.stringify({}), { status: 200 });
        if (url.includes('genai-prices')) return new Response(JSON.stringify([]), { status: 200 });
        if (url.includes('anthropic.com/pricing')) {
          return new Response(
            '<html><body><h1>Claude Mythos 5.2</h1><p>Claude Mythos 5.2 scores SWE-bench Verified: 81.5% and GPQA Diamond: 87.2%.</p></body></html>',
            { status: 200 }
          );
        }
        return new Response('not found', { status: 404, statusText: 'Not Found' });
      };

      const { report, models: outModels } = await runSync({
        dryRun: true,
        fetchFn: mockFetch,
        plans: clone(livePlans),
        models: [unscoredFrontier, codingFallbackModel, cardOnlyModel],
        briefings: clone(liveBriefings),
        now: new Date('2026-12-20T00:00:00Z'),
      });

      // LiveBench outage is isolated and downgraded to warnings (not failures)
      assert.equal(report.failures.some((f) => f.source === 'tier1-livebench'), false);
      assert.ok(report.warnings.some((w) => w.includes('tier1-livebench')));

      // AA scored GPT-6.2 Astra Pro
      const astra = outModels.find((m) => m.id === 'openai-gpt-6-2-astra-pro')!;
      assert.equal(astra.benchmarks.general, 91.4);
      assert.equal(astra.benchmarks.coding, 89.2);
      assert.equal(astra.benchmarks.reasoning, 93.0);
      assert.equal(astra.benchmarks.provenance?.general?.source, 'artificial-analysis');

      // SWE-bench filled Mistral 5 Flash coding without overwriting Epoch AI general/reasoning
      const mistral = outModels.find((m) => m.id === 'mistralai-mistral-5-flash')!;
      assert.equal(mistral.benchmarks.general, 72.0);
      assert.equal(mistral.benchmarks.reasoning, 80.1);
      assert.equal(mistral.benchmarks.coding, 71.8);
      assert.equal(mistral.benchmarks.sourceUrl, 'https://epoch.ai/data/eci');
      assert.equal(mistral.benchmarks.provenance?.coding?.source, 'swebench');

      // First-party model card scored Claude Mythos 5.2
      const mythos = outModels.find((m) => m.id === 'anthropic-claude-mythos-5-2')!;
      assert.equal(mythos.benchmarks.coding, 81.5);
      assert.equal(mythos.benchmarks.reasoning, 87.2);
      assert.equal(mythos.benchmarks.provenance?.coding?.source, 'first-party-card');

      // Brand-new auto-added release with 0 benchmark matches is reported in unscoredActiveModels
      const unscoredEntry = report.unscoredActiveModels.find(
        (u) => u.modelId === 'openai-gpt-6.5-unscored'
      );
      assert.ok(unscoredEntry, 'expected brand-new unscored model in SyncReport.unscoredActiveModels');
      assert.equal(unscoredEntry.newlyAdded, true);

      // Machine-readable rankings and router-policy rank the newly scored models
      const rankings = computePresetRankings(outModels, codingPreset);
      for (const scoredId of [
        'openai-gpt-6-2-astra-pro',
        'mistralai-mistral-5-flash',
        'anthropic-claude-mythos-5-2',
      ]) {
        const entry = rankings.rankings.find((r) => r.modelId === scoredId);
        assert.ok(entry && entry.rank !== null && entry.valueScore !== null, `expected ${scoredId} to be ranked`);
      }

      const routerPolicy = buildRouterPolicyPayload(outModels, [codingPreset]);
      const codingPolicy = routerPolicy.data.presets['coding'];
      assert.ok(codingPolicy.bestValue !== null);
      assert.ok(codingPolicy.paretoFrontier.length >= 1);

      // Optimizer in directBenchmarkOnly mode now includes all 3 newly scored models
      const afterOpt = solveWorkload(
        [astra, mistral, mythos],
        livePlans,
        livePresets,
        codingQuery
      );
      assert.equal(afterOpt.excluded.length, 0);
      assert.equal(afterOpt.feasible.length, 3);
    } finally {
      if (prevAaKey === undefined) {
        delete process.env.ARTIFICIAL_ANALYSIS_API_KEY;
      } else {
        process.env.ARTIFICIAL_ANALYSIS_API_KEY = prevAaKey;
      }
      if (prevLiveBenchUrl === undefined) {
        delete process.env.LIVEBENCH_TABLE_URL;
      } else {
        process.env.LIVEBENCH_TABLE_URL = prevLiveBenchUrl;
      }
      if (prevArenaUrl === undefined) {
        delete process.env.ARENA_LEADERBOARD_URL;
      } else {
        process.env.ARENA_LEADERBOARD_URL = prevArenaUrl;
      }
    }
  });

  it('skips LiveBench and LMArena by default when env URLs are unset and records SWE-bench outages in warnings', async () => {
    const prevAaKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    const prevLiveBenchUrl = process.env.LIVEBENCH_TABLE_URL;
    const prevArenaUrl = process.env.ARENA_LEADERBOARD_URL;
    delete process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    delete process.env.LIVEBENCH_TABLE_URL;
    delete process.env.ARENA_LEADERBOARD_URL;
    try {
      const requestedUrls: string[] = [];
      const unscored = makeSyntheticModel({
        id: 'openai-unscored-default-test',
        apiModelId: 'openai/unscored-default-test',
        name: 'Unscored Default Test',
      });

      const mockFetch: FetchFn = async (url) => {
        requestedUrls.push(url);
        if (url.includes('swebench.com')) {
          return new Response('Service Unavailable', { status: 503, statusText: 'Service Unavailable' });
        }
        if (url.includes('models.dev') || url.includes('litellm')) {
          return new Response('{}', { status: 200 });
        }
        if (url.includes('openrouter.ai') || url.includes('ai-gateway.vercel.sh')) {
          return new Response(JSON.stringify({ data: [] }), { status: 200 });
        }
        if (url.includes('genai-prices')) {
          return new Response('[]', { status: 200 });
        }
        return new Response('not found', { status: 404, statusText: 'Not Found' });
      };

      const { report } = await runSync({
        dryRun: true,
        fetchFn: mockFetch,
        plans: [clone(livePlans[0])],
        models: [unscored],
        briefings: clone(liveBriefings),
        now: new Date('2026-12-20T00:00:00Z'),
      });

      assert.ok(requestedUrls.some((u) => u === 'https://www.swebench.com/'));
      assert.equal(requestedUrls.some((u) => u.includes('livebench.ai')), false);
      assert.equal(requestedUrls.some((u) => u.includes('lmarena.ai') || u.includes('arena.ai')), false);
      assert.equal(report.failures.some((f) => f.source === 'tier1-swebench'), false);
      assert.equal(report.failures.some((f) => f.source === 'tier1-livebench'), false);
      assert.equal(report.failures.some((f) => f.source === 'tier1-arena'), false);
      assert.ok(report.warnings.some((w) => w.includes('tier1-swebench')));
    } finally {
      if (prevAaKey !== undefined) process.env.ARTIFICIAL_ANALYSIS_API_KEY = prevAaKey;
      if (prevLiveBenchUrl !== undefined) process.env.LIVEBENCH_TABLE_URL = prevLiveBenchUrl;
      if (prevArenaUrl !== undefined) process.env.ARENA_LEADERBOARD_URL = prevArenaUrl;
    }
  });

  it(
    'live endpoint contract: fetches https://www.swebench.com/ and parses embedded leaderboard-data',
    { skip: process.env.RUN_LIVE_FEED_TESTS !== '1' },
    async () => {
      const res = await fetch('https://www.swebench.com/', {
        headers: { Accept: 'text/html,application/json', 'User-Agent': 'ValueRateAI-ContractTest/1.0' },
      });
      assert.equal(res.ok, true, `Expected HTTP 200 from swebench.com, got ${res.status}`);
      const html = await res.text();
      const idx = parseSweBenchData(html);
      assert.ok(idx.size > 0, 'Expected non-empty SWE-bench leaderboard entries from live HTML');
    }
  );
});
