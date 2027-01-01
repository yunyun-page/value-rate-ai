import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import {
  ModelsDatasetSchema,
  PlansDatasetSchema,
  isFirstPartyUrl,
  type Model,
  type Plan,
} from '../shared/schema.ts';
import {
  MODEL_AUDIT_REGISTRY,
  PLAN_AUDIT_REGISTRY,
  assertAuditRegistryCoverage,
  normalizeProviderKey,
  validateAuditRegistryCoverage,
} from '../shared/audit-registry.ts';
import { runAudit } from '../scripts/audit.ts';
import { GeminiClient } from '../scripts/gemini-client.ts';

const models = ModelsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/models.json'), 'utf-8'))
);
const plans = PlansDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/plans.json'), 'utf-8'))
);

describe('audit --fix verified document comparison', () => {
  it('detects verified pricing mismatches and applies fixes when --fix is enabled', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const target = JSON.parse(JSON.stringify(models.find((m) => m.id === 'qwen3.8-flash')!)) as Model;
      target.officialPricing.inputPer1M = 0.25;
      target.officialPricing.outputPer1M = 0.9;
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify([target], null, 2));

      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('Document URL: https://www.alibabacloud.com/help/en/model-studio/models')) {
            return JSON.stringify({
              results: [
                {
                  modelId: 'qwen3.8-flash',
                  inputPer1M: 0.113,
                  outputPer1M: 0.382,
                  cachedInputPer1M: null,
                  evidenceQuote: 'Qwen3.8 Flash input $0.113 output $0.382 per 1M tokens',
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { report, models: outModels } = await runAudit({
        fix: true,
        rootDir: tempDir,
        models: [target],
        geminiClient: mockGemini,
        fetchFn: async (url) => {
          if (url === 'https://www.alibabacloud.com/help/en/model-studio/models') {
            return new Response('<html><body>Qwen3.8 Flash input $0.113 output $0.382 per 1M tokens</body></html>', { status: 200 });
          }
          return new Response('<html><body>no pricing here</body></html>', { status: 200 });
        },
      });

      assert.equal(report.fixApplied, true);
      assert.equal(report.summary.mismatch, 1);
      assert.equal(report.results[0].verdict, 'mismatch');
      assert.equal(report.results[0].mismatches.length, 2);
      assert.deepEqual(report.results[0].foundIn, ['https://www.alibabacloud.com/help/en/model-studio/models']);
      assert.equal(outModels[0].officialPricing.inputPer1M, 0.113);
      assert.equal(outModels[0].officialPricing.outputPer1M, 0.382);
      assert.equal(outModels[0].pricingProvenance.tier, 'first-party-doc');
      assert.equal(outModels[0].pricingProvenance.pricingSourceUrl, 'https://www.alibabacloud.com/help/en/model-studio/models');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('upgrades provenance tier to first-party-doc on --fix even when verified doc price matches existing catalog price', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-match-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const target = JSON.parse(JSON.stringify(models.find((m) => m.id === 'qwen3.8-flash')!)) as Model;
      target.pricingProvenance = {
        tier: 'single-catalog',
        sources: ['models.dev'],
        pricingSourceUrl: 'https://models.dev/api.json',
        verifiedAt: '2026-12-20T10:05:00Z',
      };
      const curIn = target.officialPricing.inputPer1M!;
      const curOut = target.officialPricing.outputPer1M!;
      assert.notEqual(target.pricingProvenance.tier, 'first-party-doc');
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify([target], null, 2));

      const quote = `Qwen3.8 Flash input $${curIn} output $${curOut} per 1M tokens`;
      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('Document URL: https://www.alibabacloud.com/help/en/model-studio/models')) {
            return JSON.stringify({
              results: [
                {
                  modelId: 'qwen3.8-flash',
                  inputPer1M: curIn,
                  outputPer1M: curOut,
                  cachedInputPer1M: null,
                  evidenceQuote: quote,
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { report, models: outModels } = await runAudit({
        fix: true,
        rootDir: tempDir,
        models: [target],
        geminiClient: mockGemini,
        now: new Date('2026-12-20T06:00:00Z'),
        fetchFn: async (url) => {
          if (url === 'https://www.alibabacloud.com/help/en/model-studio/models') {
            return new Response(`<html><body>${quote}</body></html>`, { status: 200 });
          }
          return new Response('<html><body>no pricing here</body></html>', { status: 200 });
        },
      });

      assert.equal(report.fixApplied, true);
      assert.equal(report.results[0].verdict, 'ok');
      assert.equal(outModels[0].pricingProvenance.tier, 'first-party-doc');
      assert.equal(outModels[0].pricingProvenance.pricingSourceUrl, 'https://www.alibabacloud.com/help/en/model-studio/models');
      assert.equal(outModels[0].pricingProvenance.verifiedAt, '2026-12-20T06:00:00Z');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects cross-vendor modelId returned by an unowned DOC_AUDIT_URLS page and records ignoredUnownedModelIds', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-ownership-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const zaiModel = JSON.parse(JSON.stringify(models.find((m) => m.id === 'glm-5.3-flash')!)) as Model;
      const openaiModel = JSON.parse(JSON.stringify(models.find((m) => m.id === 'openai-gpt-6-3-astra')!)) as Model;
      assert.equal(openaiModel.officialPricing.inputPer1M, 8);

      const testModels = [zaiModel, openaiModel];
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(testModels, null, 2));

      const MARKER = 'MARKER_VENDOR_A_PRICING_TEXT_FOR_VERIFICATION';
      let zaiPrompt = '';
      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('Document URL: https://docs.z.ai/guides/overview/pricing')) {
            zaiPrompt = prompt;
            return JSON.stringify({
              results: [
                {
                  modelId: 'openai-gpt-6-3-astra',
                  inputPer1M: 6,
                  outputPer1M: null,
                  cachedInputPer1M: null,
                  evidenceQuote: MARKER,
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { report, models: outModels } = await runAudit({
        fix: true,
        offline: false,
        rootDir: tempDir,
        models: testModels,
        geminiClient: mockGemini,
        fetchFn: async (url) => {
          if (url === 'https://docs.z.ai/guides/overview/pricing') {
            return new Response(`<html><body>${MARKER}</body></html>`, { status: 200 });
          }
          return new Response('<html><body>no pricing here</body></html>', { status: 200 });
        },
      });

      assert.ok(zaiPrompt.includes('glm-5.3-flash'));
      assert.equal(zaiPrompt.includes('openai-gpt-6-3-astra'), false);
      assert.equal(report.fixApplied, false);
      assert.equal(
        outModels.find((m) => m.id === 'openai-gpt-6-3-astra')!.officialPricing.inputPer1M,
        8
      );
      const zaiCoverage = report.docCoverage.find((d) => d.url === 'https://docs.z.ai/guides/overview/pricing');
      assert.ok(zaiCoverage);
      assert.deepEqual(zaiCoverage.ignoredUnownedModelIds, ['openai-gpt-6-3-astra']);

      const persistedModels = ModelsDatasetSchema.parse(
        JSON.parse(readFileSync(join(tempDir, 'data/models.json'), 'utf-8'))
      );
      assert.equal(
        persistedModels.find((m) => m.id === 'openai-gpt-6-3-astra')!.officialPricing.inputPer1M,
        8
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('matches models whose sourceUrls point to sibling paths on the same vendor domain', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-sibling-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const openaiModel = JSON.parse(JSON.stringify(models.find((m) => m.id === 'openai-gpt-6-3-astra')!)) as Model;
      const anthropicModel = JSON.parse(JSON.stringify(models.find((m) => m.id === 'anthropic-claude-sonnet-5-5')!)) as Model;
      openaiModel.officialPricing.inputPer1M = 9;
      anthropicModel.officialPricing.inputPer1M = 4;

      const testModels = [openaiModel, anthropicModel];
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(testModels, null, 2));

      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('Document URL: https://platform.openai.com/docs/pricing')) {
            return JSON.stringify({
              results: [
                {
                  modelId: 'openai-gpt-6-3-astra',
                  inputPer1M: 8,
                  outputPer1M: null,
                  cachedInputPer1M: null,
                  evidenceQuote: 'GPT-6.3 Astra input $8 per 1M tokens',
                },
              ],
            });
          }
          if (prompt.includes('Document URL: https://www.anthropic.com/pricing')) {
            return JSON.stringify({
              results: [
                {
                  modelId: 'anthropic-claude-sonnet-5-5',
                  inputPer1M: 3,
                  outputPer1M: null,
                  cachedInputPer1M: null,
                  evidenceQuote: 'Claude Sonnet 5.5 input $3 per 1M tokens',
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { report, models: outModels } = await runAudit({
        fix: true,
        offline: false,
        rootDir: tempDir,
        models: testModels,
        geminiClient: mockGemini,
        fetchFn: async (url) => {
          if (url === 'https://platform.openai.com/docs/pricing') {
            return new Response('<html><body>GPT-6.3 Astra input $8 per 1M tokens</body></html>', { status: 200 });
          }
          if (url === 'https://www.anthropic.com/pricing') {
            return new Response('<html><body>Claude Sonnet 5.5 input $3 per 1M tokens</body></html>', { status: 200 });
          }
          return new Response('<html><body>no pricing here</body></html>', { status: 200 });
        },
      });

      assert.equal(report.fixApplied, true);
      assert.equal(
        outModels.find((m) => m.id === 'openai-gpt-6-3-astra')!.officialPricing.inputPer1M,
        8
      );
      assert.equal(
        outModels.find((m) => m.id === 'anthropic-claude-sonnet-5-5')!.officialPricing.inputPer1M,
        3
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects 1-character quotes, short non-numeric quotes, and mismatched numeric prices in runAudit', async () => {
    const cases = [
      {
        label: '1-character quote',
        evidenceQuote: 'a',
        inputPer1M: 0.99,
        outputPer1M: 1.99,
      },
      {
        label: 'short non-numeric quote',
        evidenceQuote: 'Qwen3.8 Flash',
        inputPer1M: 0.99,
        outputPer1M: 1.99,
      },
      {
        label: 'mismatched numeric price in valid quote',
        evidenceQuote: 'Qwen3.8 Flash input $0.113 output $0.382 per 1M tokens',
        inputPer1M: 0.55,
        outputPer1M: 0.382,
      },
    ];

    for (const tc of cases) {
      const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-reject-'));
      try {
        mkdirSync(join(tempDir, 'data'), { recursive: true });
        const target = JSON.parse(JSON.stringify(models.find((m) => m.id === 'qwen3.8-flash')!)) as Model;
        target.officialPricing.inputPer1M = 0.25;
        target.officialPricing.outputPer1M = 0.9;
        writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify([target], null, 2));

        const mockGemini = new GeminiClient({
          apiKey: 'test',
          sleepFn: async () => {},
          invokeFn: async (_model, prompt) => {
            if (prompt.includes('Document URL: https://www.alibabacloud.com/help/en/model-studio/models')) {
              return JSON.stringify({
                results: [
                  {
                    modelId: 'qwen3.8-flash',
                    inputPer1M: tc.inputPer1M,
                    outputPer1M: tc.outputPer1M,
                    cachedInputPer1M: null,
                    evidenceQuote: tc.evidenceQuote,
                  },
                ],
              });
            }
            return JSON.stringify({ results: [] });
          },
        });

        const { report, models: outModels } = await runAudit({
          fix: true,
          rootDir: tempDir,
          models: [target],
          geminiClient: mockGemini,
          fetchFn: async (url) => {
            if (url === 'https://www.alibabacloud.com/help/en/model-studio/models') {
              return new Response(
                '<html><body>Qwen3.8 Flash input $0.113 output $0.382 per 1M tokens</body></html>',
                { status: 200 }
              );
            }
            return new Response('<html><body>no pricing here</body></html>', { status: 200 });
          },
        });

        const qwenDoc = report.docCoverage.find((d) => d.url === 'https://www.alibabacloud.com/help/en/model-studio/models')!;
        assert.equal(qwenDoc.checked[0].verdict, 'unverified', `Expected unverified for ${tc.label}`);
        assert.equal(report.fixApplied, false, `Expected fixApplied=false for ${tc.label}`);
        assert.equal(report.results[0].verdict, 'not-found', `Expected not-found for ${tc.label}`);
        assert.equal(outModels[0].officialPricing.inputPer1M, 0.25, `Expected inputPer1M unchanged for ${tc.label}`);
        assert.equal(outModels[0].officialPricing.outputPer1M, 0.9, `Expected outputPer1M unchanged for ${tc.label}`);
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    }
  });
});

describe('curated provider audit registry & scoping', () => {
  it('normalizes provider aliases and covers 100% of active models and plans with 1st-party URLs', () => {
    assert.equal(normalizeProviderKey('Meta AI'), 'meta');
    assert.equal(normalizeProviderKey('meta'), 'meta');
    assert.equal(normalizeProviderKey('Google DeepMind'), 'google');
    assert.equal(normalizeProviderKey('google'), 'google');
    assert.equal(normalizeProviderKey('Z.ai'), 'z-ai');
    assert.equal(normalizeProviderKey('z-ai'), 'z-ai');
    assert.equal(normalizeProviderKey('DeepSeek'), 'deepseek');
    assert.equal(normalizeProviderKey('deepseek'), 'deepseek');
    assert.equal(normalizeProviderKey('Qwen'), 'qwen');
    assert.equal(normalizeProviderKey('qwen'), 'qwen');
    assert.equal(normalizeProviderKey('xAI'), 'x-ai');
    assert.equal(normalizeProviderKey('x-ai'), 'x-ai');

    // Every curated URL must pass isFirstPartyUrl
    for (const urls of [
      ...Object.values(MODEL_AUDIT_REGISTRY),
      ...Object.values(PLAN_AUDIT_REGISTRY),
    ]) {
      assert.ok(urls.length > 0);
      for (const url of urls) {
        assert.equal(isFirstPartyUrl(url), true, `URL not 1st-party: ${url}`);
      }
    }

    // Current live datasets must have 100% coverage
    assert.doesNotThrow(() => assertAuditRegistryCoverage(models, plans));

    // Missing active model provider must fail coverage check
    const unknownModel: Model = {
      ...JSON.parse(JSON.stringify(models[0])),
      id: 'newlab-1',
      provider: 'NewLab AI',
      status: 'active',
    };
    const missingModelRes = validateAuditRegistryCoverage([unknownModel], plans);
    assert.equal(missingModelRes.missingModelProviders.length, 1);
    assert.throws(
      () => assertAuditRegistryCoverage([unknownModel], plans),
      /missing from MODEL_AUDIT_REGISTRY/i
    );

    // Missing active plan vendor must fail coverage check
    const unknownPlan: Plan = {
      ...JSON.parse(JSON.stringify(plans[0])),
      id: 'newvendor-pro',
      vendor: 'NewVendor',
      status: 'active',
    };
    const missingPlanRes = validateAuditRegistryCoverage(models, [unknownPlan]);
    assert.equal(missingPlanRes.missingPlanVendors.length, 1);
    assert.throws(
      () => assertAuditRegistryCoverage(models, [unknownPlan]),
      /missing from PLAN_AUDIT_REGISTRY/i
    );
  });

  it('scopes each URL prompt to provider-matched models and covers Meta, xAI, and Moonshot', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-scope-'));
    try {
      const metaAiModels = models.filter((m) => m.provider === 'Meta AI');
      const metaAiModel = JSON.parse(JSON.stringify(metaAiModels[0])) as Model;
      const metaSlugModel = JSON.parse(JSON.stringify(metaAiModels[1])) as Model;
      const xaiModel = JSON.parse(
        JSON.stringify(models.find((m) => m.provider === 'xAI')!)
      ) as Model;
      const moonshotModel = JSON.parse(
        JSON.stringify(models.find((m) => m.provider === 'Moonshot AI')!)
      ) as Model;

      const subset = [metaAiModel, metaSlugModel, xaiModel, moonshotModel];
      const promptsByUrl = new Map<string, string>();

      const formatPriceQuote = (m: Model, label: string) =>
        [
          `${m.name} ${label}`,
          m.officialPricing.inputPer1M !== null ? `input $${m.officialPricing.inputPer1M}` : null,
          m.officialPricing.outputPer1M !== null ? `output $${m.officialPricing.outputPer1M}` : null,
          m.officialPricing.cachedInputPer1M !== null ? `cached $${m.officialPricing.cachedInputPer1M}` : null,
          'per 1M tokens',
        ]
          .filter(Boolean)
          .join(' ');
      const metaAiQuote = formatPriceQuote(metaAiModel, 'official pricing');
      const metaSlugQuote = formatPriceQuote(metaSlugModel, 'official pricing');
      const xaiQuote = formatPriceQuote(xaiModel, 'official grok docs');
      const moonshotQuote = formatPriceQuote(moonshotModel, 'official moonshot docs');

      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          const urlMatch = prompt.match(/Document URL: (\S+)/);
          const url = urlMatch?.[1] ?? '';
          promptsByUrl.set(url, prompt);

          if (url === 'https://www.llama.com/models/') {
            return JSON.stringify({
              results: [
                {
                  modelId: metaAiModel.id,
                  inputPer1M: metaAiModel.officialPricing.inputPer1M,
                  outputPer1M: metaAiModel.officialPricing.outputPer1M,
                  cachedInputPer1M: metaAiModel.officialPricing.cachedInputPer1M,
                  contextWindow: metaAiModel.contextWindow,
                  maxOutputTokens: metaAiModel.maxOutputTokens,
                  evidenceQuote: metaAiQuote,
                },
                {
                  modelId: metaSlugModel.id,
                  inputPer1M: metaSlugModel.officialPricing.inputPer1M,
                  outputPer1M: metaSlugModel.officialPricing.outputPer1M,
                  cachedInputPer1M: metaSlugModel.officialPricing.cachedInputPer1M,
                  contextWindow: metaSlugModel.contextWindow,
                  maxOutputTokens: metaSlugModel.maxOutputTokens,
                  evidenceQuote: metaSlugQuote,
                },
              ],
            });
          }
          if (url === 'https://docs.x.ai/docs/models') {
            return JSON.stringify({
              results: [
                {
                  modelId: xaiModel.id,
                  inputPer1M: xaiModel.officialPricing.inputPer1M,
                  outputPer1M: xaiModel.officialPricing.outputPer1M,
                  cachedInputPer1M: xaiModel.officialPricing.cachedInputPer1M,
                  contextWindow: xaiModel.contextWindow,
                  maxOutputTokens: xaiModel.maxOutputTokens,
                  evidenceQuote: xaiQuote,
                },
              ],
            });
          }
          if (url === 'https://platform.moonshot.ai/docs/pricing/chat') {
            return JSON.stringify({
              results: [
                {
                  modelId: moonshotModel.id,
                  inputPer1M: moonshotModel.officialPricing.inputPer1M,
                  outputPer1M: moonshotModel.officialPricing.outputPer1M,
                  cachedInputPer1M: moonshotModel.officialPricing.cachedInputPer1M,
                  contextWindow: moonshotModel.contextWindow,
                  maxOutputTokens: moonshotModel.maxOutputTokens,
                  evidenceQuote: moonshotQuote,
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { report } = await runAudit({
        fix: false,
        rootDir: tempDir,
        models: subset,
        plans: [],
        geminiClient: mockGemini,
        fetchFn: async (url) => {
          if (url === 'https://www.llama.com/models/') {
            return new Response(
              `<html><body>${metaAiQuote}. ${metaSlugQuote}.</body></html>`,
              { status: 200 }
            );
          }
          if (url === 'https://docs.x.ai/docs/models') {
            return new Response(`<html><body>${xaiQuote}</body></html>`, {
              status: 200,
            });
          }
          if (url === 'https://platform.moonshot.ai/docs/pricing/chat') {
            return new Response(
              `<html><body>${moonshotQuote}</body></html>`,
              { status: 200 }
            );
          }
          return new Response('<html><body>empty</body></html>', { status: 200 });
        },
      });

      // Only the 3 provider URLs for our subset should be called
      assert.deepEqual([...promptsByUrl.keys()].sort(), [
        'https://docs.x.ai/docs/models',
        'https://platform.moonshot.ai/docs/pricing/chat',
        'https://www.llama.com/models/',
      ]);

      // Meta prompt includes both Meta AI and meta models, and excludes xAI and Moonshot
      const metaPrompt = promptsByUrl.get('https://www.llama.com/models/')!;
      assert.ok(metaPrompt.includes(`modelId=${metaAiModel.id}`));
      assert.ok(metaPrompt.includes(`modelId=${metaSlugModel.id}`));
      assert.ok(!metaPrompt.includes(`modelId=${xaiModel.id}`));
      assert.ok(!metaPrompt.includes(`modelId=${moonshotModel.id}`));

      // xAI prompt includes only xAI model
      const xaiPrompt = promptsByUrl.get('https://docs.x.ai/docs/models')!;
      assert.ok(xaiPrompt.includes(`modelId=${xaiModel.id}`));
      assert.ok(!xaiPrompt.includes(`modelId=${metaAiModel.id}`));

      // Moonshot prompt includes only Moonshot model
      const moonshotPrompt = promptsByUrl.get('https://platform.moonshot.ai/docs/pricing/chat')!;
      assert.ok(moonshotPrompt.includes(`modelId=${moonshotModel.id}`));
      assert.ok(!moonshotPrompt.includes(`modelId=${xaiModel.id}`));

      assert.equal(report.summary.total, 4);
      assert.equal(report.summary.ok, 4);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('contextWindow, maxOutputTokens, conflict detection, and lastVerifiedAt', () => {
  it('verifies and fixes contextWindow and maxOutputTokens without overwriting with null', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-specs-'));
    try {
      const target = JSON.parse(
        JSON.stringify(models.find((m) => m.id === 'deepseek-v3.2') ?? models.find((m) => normalizeProviderKey(m.provider) === 'deepseek')!)
      ) as Model;
      target.contextWindow = 64000;
      target.maxOutputTokens = 4096;
      const originalLastVerified = '2026-01-01T00:00:00Z';
      target.lastVerifiedAt = originalLastVerified;

      const matchingModel = JSON.parse(
        JSON.stringify(models.find((m) => m.id === 'qwen3.8-flash')!)
      ) as Model;
      matchingModel.lastVerifiedAt = originalLastVerified;
      const preservedCtx = matchingModel.contextWindow;
      const preservedMaxOut = matchingModel.maxOutputTokens;

      const deepseekQuote = [
        'Context window 128K tokens max output 8K tokens',
        `input $${target.officialPricing.inputPer1M}`,
        `output $${target.officialPricing.outputPer1M}`,
        target.officialPricing.cachedInputPer1M !== null
          ? `cached $${target.officialPricing.cachedInputPer1M}`
          : null,
      ]
        .filter(Boolean)
        .join(' ');
      const qwenQuote = [
        'Qwen3.8 Flash official pricing',
        `input $${matchingModel.officialPricing.inputPer1M}`,
        `output $${matchingModel.officialPricing.outputPer1M}`,
        matchingModel.officialPricing.cachedInputPer1M !== null
          ? `cached $${matchingModel.officialPricing.cachedInputPer1M}`
          : null,
      ]
        .filter(Boolean)
        .join(' ');

      const fixedNow = new Date('2026-12-20T00:00:00Z');
      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('Document URL: https://api-docs.deepseek.com/quick_start/pricing')) {
            return JSON.stringify({
              results: [
                {
                  modelId: target.id,
                  inputPer1M: target.officialPricing.inputPer1M,
                  outputPer1M: target.officialPricing.outputPer1M,
                  cachedInputPer1M: target.officialPricing.cachedInputPer1M,
                  contextWindow: 128000,
                  maxOutputTokens: 8192,
                  evidenceQuote: deepseekQuote,
                },
              ],
            });
          }
          if (prompt.includes('Document URL: https://www.alibabacloud.com/help/en/model-studio/models')) {
            // Pricing-only page returns null for contextWindow/maxOutputTokens
            return JSON.stringify({
              results: [
                {
                  modelId: matchingModel.id,
                  inputPer1M: matchingModel.officialPricing.inputPer1M,
                  outputPer1M: matchingModel.officialPricing.outputPer1M,
                  cachedInputPer1M: matchingModel.officialPricing.cachedInputPer1M,
                  contextWindow: null,
                  maxOutputTokens: null,
                  evidenceQuote: qwenQuote,
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { report, models: outModels } = await runAudit({
        fix: true,
        now: fixedNow,
        rootDir: tempDir,
        models: [target, matchingModel],
        plans: [],
        geminiClient: mockGemini,
        fetchFn: async (url) => {
          if (url === 'https://api-docs.deepseek.com/quick_start/pricing') {
            return new Response(`<html><body>${deepseekQuote}</body></html>`, {
              status: 200,
            });
          }
          if (url === 'https://www.alibabacloud.com/help/en/model-studio/models') {
            return new Response(`<html><body>${qwenQuote}</body></html>`, {
              status: 200,
            });
          }
          return new Response('<html><body>empty</body></html>', { status: 200 });
        },
      });

      const outTarget = outModels.find((m) => m.id === target.id)!;
      const outMatching = outModels.find((m) => m.id === matchingModel.id)!;

      // Spec mismatches fixed and lastVerifiedAt updated
      assert.equal(outTarget.contextWindow, 128000);
      assert.equal(outTarget.maxOutputTokens, 8192);
      assert.equal(outTarget.lastVerifiedAt, '2026-12-20T00:00:00Z');

      // Pricing-only page with null specs preserves existing specs AND refreshes lastVerifiedAt on ok
      assert.equal(outMatching.contextWindow, preservedCtx);
      assert.equal(outMatching.maxOutputTokens, preservedMaxOut);
      assert.equal(outMatching.lastVerifiedAt, '2026-12-20T00:00:00Z');

      assert.equal(report.summary.mismatch, 1);
      assert.equal(report.summary.ok, 1);
      assert.equal(report.fixApplied, true);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('flags multi-URL disagreements as conflicts and skips automatic changes for conflicting fields', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-conflict-'));
    try {
      const openaiModel = JSON.parse(
        JSON.stringify(models.find((m) => normalizeProviderKey(m.provider) === 'openai')!)
      ) as Model;
      const originalInput = openaiModel.officialPricing.inputPer1M;
      const originalLastVerified = '2026-01-01T00:00:00Z';
      openaiModel.lastVerifiedAt = originalLastVerified;

      const pricingQuote = `Pricing page states $2.50 per 1M input tokens, $${openaiModel.officialPricing.outputPer1M} output and 128K context`;
      const modelsQuote = `Models page states $3.00 per 1M input tokens, $${openaiModel.officialPricing.outputPer1M} output and 256K context`;
      const fixedNow = new Date('2026-12-20T00:00:00Z');
      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('Document URL: https://platform.openai.com/docs/pricing')) {
            return JSON.stringify({
              results: [
                {
                  modelId: openaiModel.id,
                  inputPer1M: 2.5,
                  outputPer1M: openaiModel.officialPricing.outputPer1M,
                  cachedInputPer1M: null,
                  contextWindow: 128000,
                  maxOutputTokens: null,
                  evidenceQuote: pricingQuote,
                },
              ],
            });
          }
          if (prompt.includes('Document URL: https://platform.openai.com/docs/models')) {
            return JSON.stringify({
              results: [
                {
                  modelId: openaiModel.id,
                  inputPer1M: 3.0,
                  outputPer1M: openaiModel.officialPricing.outputPer1M,
                  cachedInputPer1M: null,
                  contextWindow: 256000,
                  maxOutputTokens: null,
                  evidenceQuote: modelsQuote,
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { report, models: outModels } = await runAudit({
        fix: true,
        now: fixedNow,
        rootDir: tempDir,
        models: [openaiModel],
        plans: [],
        geminiClient: mockGemini,
        fetchFn: async (url) => {
          if (url === 'https://platform.openai.com/docs/pricing') {
            return new Response(`<html><body>${pricingQuote}</body></html>`, { status: 200 });
          }
          if (url === 'https://platform.openai.com/docs/models') {
            return new Response(`<html><body>${modelsQuote}</body></html>`, { status: 200 });
          }
          return new Response('<html><body>empty</body></html>', { status: 200 });
        },
      });

      assert.equal(report.summary.conflict, 1);
      assert.equal(report.results[0].verdict, 'conflict');
      assert.deepEqual(
        report.results[0].conflicts.map((c) => c.field).sort(),
        ['contextWindow', 'inputPer1M']
      );
      // Conflicting fields must remain unchanged
      assert.equal(outModels[0].officialPricing.inputPer1M, originalInput);
      assert.equal(outModels[0].contextWindow, openaiModel.contextWindow);
      // Unmodified conflict record should not refresh lastVerifiedAt
      assert.equal(outModels[0].lastVerifiedAt, originalLastVerified);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('subscription plan auditing', () => {
  it('audits plans with vendor scoping, fixes mismatches, detects conflicts, and refreshes lastVerifiedAt', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-plans-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const claudePro = JSON.parse(
        JSON.stringify(plans.find((p) => p.id === 'claude-pro')!)
      ) as Plan;
      const copilotPro = JSON.parse(
        JSON.stringify(plans.find((p) => p.id === 'copilot-pro')!)
      ) as Plan;
      const chatgptPro100 = JSON.parse(
        JSON.stringify(plans.find((p) => p.id === 'chatgpt-pro-100')!)
      ) as Plan;
      const grokPlus = JSON.parse(
        JSON.stringify(plans.find((p) => p.id === 'grok-plus')!)
      ) as Plan;

      const oldTs = '2026-01-01T00:00:00Z';
      claudePro.lastVerifiedAt = oldTs;
      claudePro.monthlyPriceUsd = 25; // mismatch (doc says 20)
      claudePro.annualMonthlyPriceUsd = 20; // mismatch (doc says 17)
      copilotPro.lastVerifiedAt = oldTs; // will be ok -> should refresh lastVerifiedAt
      chatgptPro100.lastVerifiedAt = oldTs; // will conflict across 2 OpenAI URLs
      grokPlus.lastVerifiedAt = oldTs; // will be marked retired

      const subsetPlans = [claudePro, copilotPro, chatgptPro100, grokPlus];
      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify(subsetPlans, null, 2));

      const planPromptsByUrl = new Map<string, string>();
      const fixedNow = new Date('2026-12-20T00:00:00Z');

      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          const urlMatch = prompt.match(/Document URL: (\S+)/);
          const url = urlMatch?.[1] ?? '';
          planPromptsByUrl.set(url, prompt);

          if (url === 'https://www.anthropic.com/pricing') {
            return JSON.stringify({
              results: [
                {
                  planId: 'claude-pro',
                  monthlyPriceUsd: 20,
                  annualMonthlyPriceUsd: 17,
                  quotaSummary: claudePro.quotaSummary,
                  overagePolicy: 'topup-credits',
                  isDeprecatedOrRetired: false,
                  evidenceQuote: 'Claude Pro $20 per month or $17 billed annually',
                },
              ],
            });
          }
          if (url === 'https://github.com/features/copilot/plans') {
            return JSON.stringify({
              results: [
                {
                  planId: 'copilot-pro',
                  monthlyPriceUsd: copilotPro.monthlyPriceUsd,
                  annualMonthlyPriceUsd: null,
                  quotaSummary: copilotPro.quotaSummary,
                  overagePolicy: copilotPro.overagePolicy,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: 'GitHub Copilot Pro $10 per month with AI Credits',
                },
              ],
            });
          }
          if (url === 'https://chatgpt.com/pricing') {
            return JSON.stringify({
              results: [
                {
                  planId: 'chatgpt-pro-100',
                  monthlyPriceUsd: 100,
                  annualMonthlyPriceUsd: null,
                  quotaSummary: null,
                  overagePolicy: null,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: 'ChatGPT Pro 100 costs $100 per month',
                },
              ],
            });
          }
          if (url === 'https://help.openai.com/en/articles/9793128-about-chatgpt-pro-tiers') {
            return JSON.stringify({
              results: [
                {
                  planId: 'chatgpt-pro-100',
                  monthlyPriceUsd: 120,
                  annualMonthlyPriceUsd: null,
                  quotaSummary: null,
                  overagePolicy: null,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: 'ChatGPT Pro 100 tier is $120 monthly',
                },
              ],
            });
          }
          if (url === 'https://grok.com/pricing') {
            return JSON.stringify({
              results: [
                {
                  planId: 'grok-plus',
                  monthlyPriceUsd: grokPlus.monthlyPriceUsd,
                  annualMonthlyPriceUsd: null,
                  quotaSummary: null,
                  overagePolicy: null,
                  isDeprecatedOrRetired: true,
                  evidenceQuote: `Grok Plus ($${grokPlus.monthlyPriceUsd}/mo) has been retired and replaced`,
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { report, plans: outPlans } = await runAudit({
        fix: true,
        now: fixedNow,
        rootDir: tempDir,
        models: [],
        plans: subsetPlans,
        geminiClient: mockGemini,
        fetchFn: async (url) => {
          const pages: Record<string, string> = {
            'https://www.anthropic.com/pricing':
              '<html><body>Claude Pro $20 per month or $17 billed annually</body></html>',
            'https://github.com/features/copilot/plans':
              '<html><body>GitHub Copilot Pro $10 per month with AI Credits</body></html>',
            'https://chatgpt.com/pricing':
              '<html><body>ChatGPT Pro 100 costs $100 per month</body></html>',
            'https://help.openai.com/en/articles/9793128-about-chatgpt-pro-tiers':
              '<html><body>ChatGPT Pro 100 tier is $120 monthly</body></html>',
            'https://grok.com/pricing':
              `<html><body>Grok Plus ($${grokPlus.monthlyPriceUsd}/mo) has been retired and replaced</body></html>`,
          };
          return new Response(pages[url] ?? '<html><body>empty</body></html>', { status: 200 });
        },
      });

      // Vendor scoping: Anthropic prompt only lists claude-pro
      const anthropicPrompt = planPromptsByUrl.get('https://www.anthropic.com/pricing')!;
      assert.ok(anthropicPrompt.includes('planId=claude-pro'));
      assert.ok(!anthropicPrompt.includes('planId=copilot-pro'));
      assert.ok(!anthropicPrompt.includes('planId=chatgpt-pro-100'));

      // Summary counts
      assert.equal(report.planSummary.total, 4);
      assert.equal(report.planSummary.ok, 1);
      assert.equal(report.planSummary.mismatch, 2);
      assert.equal(report.planSummary.conflict, 1);
      assert.equal(report.fixApplied, true);

      // Claude Pro fixed + lastVerifiedAt updated
      const outClaude = outPlans.find((p) => p.id === 'claude-pro')!;
      assert.equal(outClaude.monthlyPriceUsd, 20);
      assert.equal(outClaude.annualMonthlyPriceUsd, 17);
      assert.equal(outClaude.lastVerifiedAt, '2026-12-20T00:00:00Z');

      // Copilot Pro matched (ok) + lastVerifiedAt updated
      const outCopilot = outPlans.find((p) => p.id === 'copilot-pro')!;
      assert.equal(outCopilot.lastVerifiedAt, '2026-12-20T00:00:00Z');

      // ChatGPT Pro 100 conflicted -> price and lastVerifiedAt unchanged
      const outChatgpt = outPlans.find((p) => p.id === 'chatgpt-pro-100')!;
      assert.equal(outChatgpt.monthlyPriceUsd, 100);
      assert.equal(outChatgpt.lastVerifiedAt, oldTs);
      const chatgptResult = report.planResults.find((r) => r.planId === 'chatgpt-pro-100')!;
      assert.equal(chatgptResult.verdict, 'conflict');
      assert.equal(chatgptResult.conflicts[0].field, 'monthlyPriceUsd');

      // Grok Plus retired + cautionReason populated + lastVerifiedAt updated
      const outGrok = outPlans.find((p) => p.id === 'grok-plus')!;
      assert.equal(outGrok.status, 'retired');
      assert.ok(outGrok.cautionReason);
      assert.equal(outGrok.lastVerifiedAt, '2026-12-20T00:00:00Z');

      // Persisted data/plans.json is valid against PlansDatasetSchema
      const persistedPlans = PlansDatasetSchema.parse(
        JSON.parse(readFileSync(join(tempDir, 'data/plans.json'), 'utf-8'))
      );
      assert.equal(persistedPlans.find((p) => p.id === 'claude-pro')!.monthlyPriceUsd, 20);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('marks plan extraction unverified and leaves plans.json unchanged when changed prices are absent from evidenceQuote', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-plan-quote-binding-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const claudePro = JSON.parse(
        JSON.stringify(plans.find((p) => p.id === 'claude-pro')!)
      ) as Plan;
      claudePro.monthlyPriceUsd = 20;
      claudePro.annualMonthlyPriceUsd = 17;

      const copilotPro = JSON.parse(
        JSON.stringify(plans.find((p) => p.id === 'copilot-pro')!)
      ) as Plan;
      copilotPro.monthlyPriceUsd = 10;
      copilotPro.annualMonthlyPriceUsd = null;

      const subsetPlans = [claudePro, copilotPro];
      const initialPlansJson = JSON.stringify(subsetPlans, null, 2);
      writeFileSync(join(tempDir, 'data/plans.json'), initialPlansJson);

      const anthropicPageHtml =
        '<html><body><p>Anthropic Claude Pro official pricing overview updated weekly for subscribers.</p></body></html>';
      const copilotPageHtml =
        '<html><body><p>GitHub Copilot Pro official subscription overview for individual developers.</p></body></html>';

      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('Document URL: https://www.anthropic.com/pricing')) {
            return JSON.stringify({
              results: [
                {
                  planId: 'claude-pro',
                  monthlyPriceUsd: 999,
                  annualMonthlyPriceUsd: 888,
                  quotaSummary: null,
                  overagePolicy: null,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: 'Anthropic Claude Pro official pricing overview updated weekly',
                },
              ],
            });
          }
          if (prompt.includes('Document URL: https://github.com/features/copilot/plans')) {
            // annualMonthlyPriceUsd transitions from null -> 8 without 8 appearing in evidenceQuote
            return JSON.stringify({
              results: [
                {
                  planId: 'copilot-pro',
                  monthlyPriceUsd: 10,
                  annualMonthlyPriceUsd: 8,
                  quotaSummary: null,
                  overagePolicy: null,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: 'GitHub Copilot Pro official subscription overview for individual',
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { report, plans: outPlans } = await runAudit({
        fix: true,
        now: new Date('2026-12-20T00:00:00Z'),
        rootDir: tempDir,
        models: [],
        plans: subsetPlans,
        geminiClient: mockGemini,
        fetchFn: async (url) => {
          if (url === 'https://www.anthropic.com/pricing') {
            return new Response(anthropicPageHtml, { status: 200 });
          }
          if (url === 'https://github.com/features/copilot/plans') {
            return new Response(copilotPageHtml, { status: 200 });
          }
          return new Response('<html><body>empty</body></html>', { status: 200 });
        },
      });

      const anthropicCoverage = report.planDocCoverage.find(
        (d) => d.url === 'https://www.anthropic.com/pricing'
      )!;
      const claudeChecked = anthropicCoverage.checked.find((c) => c.planId === 'claude-pro')!;
      assert.equal(claudeChecked.verdict, 'unverified');

      const copilotCoverage = report.planDocCoverage.find(
        (d) => d.url === 'https://github.com/features/copilot/plans'
      )!;
      const copilotChecked = copilotCoverage.checked.find((c) => c.planId === 'copilot-pro')!;
      assert.equal(copilotChecked.verdict, 'unverified');

      assert.equal(report.fixApplied, false);

      const outClaude = outPlans.find((p) => p.id === 'claude-pro')!;
      assert.equal(outClaude.monthlyPriceUsd, 20);
      assert.equal(outClaude.annualMonthlyPriceUsd, 17);

      const outCopilot = outPlans.find((p) => p.id === 'copilot-pro')!;
      assert.equal(outCopilot.monthlyPriceUsd, 10);
      assert.equal(outCopilot.annualMonthlyPriceUsd, null);

      const persistedRaw = readFileSync(join(tempDir, 'data/plans.json'), 'utf-8');
      assert.equal(persistedRaw, initialPlansJson);
      const persistedPlans = PlansDatasetSchema.parse(JSON.parse(persistedRaw));
      assert.equal(persistedPlans.find((p) => p.id === 'claude-pro')!.monthlyPriceUsd, 20);
      assert.equal(persistedPlans.find((p) => p.id === 'claude-pro')!.annualMonthlyPriceUsd, 17);
      assert.equal(persistedPlans.find((p) => p.id === 'copilot-pro')!.annualMonthlyPriceUsd, null);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('allows unchanged plan price confirmations with a verbatim quote that does not repeat prices', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-plan-unchanged-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const grokPlus = JSON.parse(
        JSON.stringify(plans.find((p) => p.id === 'grok-plus')!)
      ) as Plan;
      grokPlus.monthlyPriceUsd = 30;
      grokPlus.annualMonthlyPriceUsd = 25;
      grokPlus.lastVerifiedAt = '2026-01-01T00:00:00Z';

      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify([grokPlus], null, 2));

      const grokPageHtml =
        '<html><body><p>Grok Plus official subscription overview confirmed active for subscribers. $30 per month or $25 billed annually.</p></body></html>';

      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('Document URL: https://grok.com/pricing')) {
            return JSON.stringify({
              results: [
                {
                  planId: 'grok-plus',
                  monthlyPriceUsd: 30,
                  annualMonthlyPriceUsd: 25,
                  quotaSummary: null,
                  overagePolicy: null,
                  isDeprecatedOrRetired: false,
                  evidenceQuote:
                    'Grok Plus official subscription overview confirmed active for subscribers. $30 per month or $25 billed annually.',
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { report, plans: outPlans } = await runAudit({
        fix: true,
        now: new Date('2026-12-20T00:00:00Z'),
        rootDir: tempDir,
        models: [],
        plans: [grokPlus],
        geminiClient: mockGemini,
        fetchFn: async (url) => {
          if (url === 'https://grok.com/pricing') {
            return new Response(grokPageHtml, { status: 200 });
          }
          return new Response('<html><body>empty</body></html>', { status: 200 });
        },
      });

      const grokCoverage = report.planDocCoverage.find(
        (d) => d.url === 'https://grok.com/pricing'
      )!;
      const grokChecked = grokCoverage.checked.find((c) => c.planId === 'grok-plus')!;
      assert.equal(grokChecked.verdict, 'ok');
      assert.equal(report.fixApplied, true);
      assert.equal(outPlans[0].lastVerifiedAt, '2026-12-20T00:00:00Z');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('prevents priceTier=free plans from receiving non-zero annualMonthlyPriceUsd during --fix', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-free-annual-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const claudeFree = JSON.parse(
        JSON.stringify(plans.find((p) => p.id === 'claude-free')!)
      ) as Plan;
      assert.equal(claudeFree.priceTier, 'free');
      claudeFree.monthlyPriceUsd = 0;
      claudeFree.annualMonthlyPriceUsd = null;
      claudeFree.lastVerifiedAt = '2026-01-01T00:00:00Z';

      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify([claudeFree], null, 2));

      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('Document URL: https://www.anthropic.com/pricing')) {
            return JSON.stringify({
              results: [
                {
                  planId: 'claude-free',
                  monthlyPriceUsd: 20,
                  annualMonthlyPriceUsd: 17,
                  quotaSummary: null,
                  overagePolicy: null,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: 'Claude plans start at $20 per month or $17 billed annually',
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { report, plans: outPlans } = await runAudit({
        fix: true,
        now: new Date('2026-12-20T00:00:00Z'),
        rootDir: tempDir,
        models: [],
        plans: [claudeFree],
        geminiClient: mockGemini,
        fetchFn: async (url) => {
          if (url === 'https://www.anthropic.com/pricing') {
            return new Response(
              '<html><body>Claude plans start at $20 per month or $17 billed annually</body></html>',
              { status: 200 }
            );
          }
          return new Response('<html><body>empty</body></html>', { status: 200 });
        },
      });

      assert.equal(report.fixApplied, false);
      assert.equal(outPlans[0].monthlyPriceUsd, 0);
      assert.equal(outPlans[0].annualMonthlyPriceUsd, null);

      const persistedPlans = PlansDatasetSchema.parse(
        JSON.parse(readFileSync(join(tempDir, 'data/plans.json'), 'utf-8'))
      );
      assert.equal(persistedPlans[0].monthlyPriceUsd, 0);
      assert.equal(persistedPlans[0].annualMonthlyPriceUsd, null);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('refreshes lastVerifiedAt for ok verdicts with --fix and writes valid JSON', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-ok-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const target = JSON.parse(JSON.stringify(models.find((m) => m.id === 'qwen3.8-flash')!)) as Model;
      target.lastVerifiedAt = '2026-12-01T00:00:00Z';
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify([target], null, 2));

      const okQuote = [
        'Qwen3.8 Flash',
        `input $${target.officialPricing.inputPer1M}`,
        target.officialPricing.cachedInputPer1M !== null
          ? `cached $${target.officialPricing.cachedInputPer1M}`
          : null,
        `output $${target.officialPricing.outputPer1M} per 1M tokens`,
      ]
        .filter(Boolean)
        .join(' ');

      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('Document URL: https://www.alibabacloud.com/help/en/model-studio/models')) {
            return JSON.stringify({
              results: [
                {
                  modelId: 'qwen3.8-flash',
                  inputPer1M: target.officialPricing.inputPer1M,
                  outputPer1M: target.officialPricing.outputPer1M,
                  cachedInputPer1M: target.officialPricing.cachedInputPer1M,
                  evidenceQuote: okQuote,
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const auditNow = new Date('2026-12-20T12:00:00Z');
      const { report, models: outModels } = await runAudit({
        fix: true,
        rootDir: tempDir,
        models: [target],
        geminiClient: mockGemini,
        now: auditNow,
        fetchFn: async (url) => {
          if (url === 'https://www.alibabacloud.com/help/en/model-studio/models') {
            return new Response(
              `<html><body>Qwen3.8 Flash input $${target.officialPricing.inputPer1M} ${target.officialPricing.cachedInputPer1M !== null ? `cached $${target.officialPricing.cachedInputPer1M} ` : ''}output $${target.officialPricing.outputPer1M} per 1M tokens</body></html>`,
              { status: 200 }
            );
          }
          return new Response('<html><body>no pricing here</body></html>', { status: 200 });
        },
      });

      assert.equal(report.fixApplied, true);
      assert.equal(report.summary.ok, 1);
      assert.equal(report.summary.mismatch, 0);
      assert.equal(report.results[0].verdict, 'ok');
      assert.equal(outModels[0].lastVerifiedAt, '2026-12-20T12:00:00Z');

      const saved = ModelsDatasetSchema.parse(
        JSON.parse(readFileSync(join(tempDir, 'data/models.json'), 'utf-8'))
      );
      assert.equal(saved[0].lastVerifiedAt, '2026-12-20T12:00:00Z');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('keeps offline audit mode read-only without mutating lastVerifiedAt or disk files', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-offline-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const target = JSON.parse(JSON.stringify(models.find((m) => m.id === 'qwen3.8-flash')!)) as Model;
      target.lastVerifiedAt = '2026-12-01T00:00:00Z';
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify([target], null, 2));

      const { report, models: outModels } = await runAudit({
        fix: true,
        offline: true,
        rootDir: tempDir,
        models: [target],
        now: new Date('2026-12-20T12:00:00Z'),
      });

      assert.equal(report.fixApplied, false);
      assert.equal(outModels[0].lastVerifiedAt, '2026-12-01T00:00:00Z');
      const saved = ModelsDatasetSchema.parse(
        JSON.parse(readFileSync(join(tempDir, 'data/models.json'), 'utf-8'))
      );
      assert.equal(saved[0].lastVerifiedAt, '2026-12-01T00:00:00Z');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('extracts and verifies native unit pricing for non-text models alongside text models', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-native-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const textTarget = JSON.parse(JSON.stringify(models.find((m) => m.id === 'qwen3.8-flash')!)) as Model;
      const audioTarget = JSON.parse(JSON.stringify(models.find((m) => m.id === 'cohere-transcribe-2.0')!)) as Model;
      audioTarget.officialPricing.nativePricing = {
        unit: 'per_audio_minute',
        rateUsd: 0.01,
        tierQualifier: '표준 STT 전사 (분당)',
        sourceUrl: 'https://cohere.com/pricing',
      };
      const originalAudioUnitNote = audioTarget.officialPricing.unitNote;
      const textQuote = [
        'Qwen3.8 Flash standard token pricing',
        `input $${textTarget.officialPricing.inputPer1M}`,
        textTarget.officialPricing.cachedInputPer1M !== null
          ? `cached $${textTarget.officialPricing.cachedInputPer1M}`
          : null,
        `output $${textTarget.officialPricing.outputPer1M} per 1M tokens`,
      ]
        .filter(Boolean)
        .join(' ');
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify([textTarget, audioTarget], null, 2));

      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('Document URL: https://cohere.com/pricing')) {
            return JSON.stringify({
              results: [
                {
                  modelId: 'cohere-transcribe-2.0',
                  inputPer1M: null,
                  outputPer1M: null,
                  cachedInputPer1M: null,
                  nativePricingUnit: 'per_audio_minute',
                  nativePricingRateUsd: 0.006,
                  nativePricingTierQualifier: 'Standard STT per minute',
                  evidenceQuote: 'Cohere Transcribe 2.0 is billed at $0.006 per audio minute',
                },
              ],
            });
          }
          if (prompt.includes('Document URL: https://www.alibabacloud.com/help/en/model-studio/models')) {
            return JSON.stringify({
              results: [
                {
                  modelId: 'qwen3.8-flash',
                  inputPer1M: textTarget.officialPricing.inputPer1M,
                  outputPer1M: textTarget.officialPricing.outputPer1M,
                  cachedInputPer1M: textTarget.officialPricing.cachedInputPer1M,
                  nativePricingUnit: null,
                  nativePricingRateUsd: null,
                  nativePricingTierQualifier: null,
                  evidenceQuote: textQuote,
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { report, models: outModels } = await runAudit({
        fix: true,
        rootDir: tempDir,
        models: [textTarget, audioTarget],
        geminiClient: mockGemini,
        fetchFn: async (url) => {
          if (url === 'https://cohere.com/pricing') {
            return new Response(
              '<html><body>Cohere Transcribe 2.0 is billed at $0.006 per audio minute</body></html>',
              { status: 200 }
            );
          }
          if (url === 'https://www.alibabacloud.com/help/en/model-studio/models') {
            return new Response(
              `<html><body>${textQuote}</body></html>`,
              { status: 200 }
            );
          }
          return new Response('<html><body>no pricing here</body></html>', { status: 200 });
        },
      });

      assert.equal(report.fixApplied, true);
      const textResult = report.results.find((r) => r.modelId === 'qwen3.8-flash')!;
      const audioResult = report.results.find((r) => r.modelId === 'cohere-transcribe-2.0')!;
      assert.equal(textResult.verdict, 'ok');
      assert.equal(audioResult.verdict, 'mismatch');
      assert.equal(audioResult.mismatches[0].field, 'nativePricing');

      const updatedAudio = outModels.find((m) => m.id === 'cohere-transcribe-2.0')!;
      assert.equal(updatedAudio.officialPricing.nativePricing?.unit, 'per_audio_minute');
      assert.equal(updatedAudio.officialPricing.nativePricing?.rateUsd, 0.006);
      assert.equal(updatedAudio.officialPricing.nativePricing?.sourceUrl, 'https://cohere.com/pricing');
      assert.equal(updatedAudio.officialPricing.unitNote, originalAudioUnitNote);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects numberless quotes on unchanged text models, unchanged non-text models, and subscription plans', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-numberless-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const textTarget = JSON.parse(JSON.stringify(models.find((m) => m.id === 'qwen3.8-flash')!)) as Model;
      textTarget.pricingProvenance = {
        tier: 'static-seed',
        sources: ['static-seed'],
        pricingSourceUrl: null,
        verifiedAt: '2026-12-01T00:00:00Z',
      };
      const audioTarget = JSON.parse(JSON.stringify(models.find((m) => m.id === 'cohere-transcribe-2.0')!)) as Model;
      audioTarget.pricingProvenance = {
        tier: 'static-seed',
        sources: ['static-seed'],
        pricingSourceUrl: null,
        verifiedAt: '2026-12-01T00:00:00Z',
      };
      const planTarget = JSON.parse(JSON.stringify(plans.find((p) => p.id === 'claude-pro')!)) as Plan;
      planTarget.monthlyPriceUsd = 20;
      planTarget.annualMonthlyPriceUsd = 17;
      planTarget.lastVerifiedAt = '2026-12-01T00:00:00Z';

      let capturedPlanPrompt = '';
      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('Document URL: https://www.alibabacloud.com/help/en/model-studio/models')) {
            return JSON.stringify({
              results: [
                {
                  modelId: textTarget.id,
                  inputPer1M: textTarget.officialPricing.inputPer1M,
                  outputPer1M: textTarget.officialPricing.outputPer1M,
                  cachedInputPer1M: textTarget.officialPricing.cachedInputPer1M,
                  evidenceQuote: 'Qwen official model pricing overview banner',
                },
              ],
            });
          }
          if (prompt.includes('Document URL: https://cohere.com/pricing')) {
            return JSON.stringify({
              results: [
                {
                  modelId: audioTarget.id,
                  inputPer1M: null,
                  outputPer1M: null,
                  cachedInputPer1M: null,
                  nativePricingUnit: 'per_audio_minute',
                  nativePricingRateUsd: audioTarget.officialPricing.nativePricing!.rateUsd,
                  nativePricingTierQualifier: 'Standard STT per minute',
                  evidenceQuote: 'Cohere Transcribe official audio pricing overview',
                },
              ],
            });
          }
          if (prompt.includes('Document URL: https://www.anthropic.com/pricing')) {
            capturedPlanPrompt = prompt;
            return JSON.stringify({
              results: [
                {
                  planId: 'claude-pro',
                  monthlyPriceUsd: 25,
                  annualMonthlyPriceUsd: 20,
                  quotaSummary: null,
                  overagePolicy: null,
                  monthlyCreditAllowanceUsd: null,
                  overageCreditMultiplier: null,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: 'Anthropic Terms of Service and Privacy Policy footer',
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { report, models: outModels, plans: outPlans } = await runAudit({
        fix: true,
        rootDir: tempDir,
        models: [textTarget, audioTarget],
        plans: [planTarget],
        geminiClient: mockGemini,
        fetchFn: async (url) => {
          if (url === 'https://www.alibabacloud.com/help/en/model-studio/models') {
            return new Response('<html><body>Qwen official model pricing overview banner</body></html>', { status: 200 });
          }
          if (url === 'https://cohere.com/pricing') {
            return new Response('<html><body>Cohere Transcribe official audio pricing overview</body></html>', { status: 200 });
          }
          if (url === 'https://www.anthropic.com/pricing') {
            return new Response('<html><body>Anthropic Terms of Service and Privacy Policy footer</body></html>', { status: 200 });
          }
          return new Response('<html><body>empty</body></html>', { status: 200 });
        },
      });

      // Plan prompt must request credit allowance and overage multiplier fields
      assert.ok(capturedPlanPrompt.includes('monthlyCreditAllowanceUsd'));
      assert.ok(capturedPlanPrompt.includes('overageCreditMultiplier'));

      // All three numberless quotes must be rejected as unverified
      const qwenCov = report.docCoverage.find((d) => d.url === 'https://www.alibabacloud.com/help/en/model-studio/models')!;
      assert.equal(qwenCov.checked[0].verdict, 'unverified');
      const cohereCov = report.docCoverage.find((d) => d.url === 'https://cohere.com/pricing')!;
      assert.equal(cohereCov.checked[0].verdict, 'unverified');
      const anthropicPlanCov = report.planDocCoverage.find((d) => d.url === 'https://www.anthropic.com/pricing')!;
      assert.equal(anthropicPlanCov.checked[0].verdict, 'unverified');

      // Provenance must NOT promote to first-party-doc and plan price must NOT change
      assert.equal(outModels.find((m) => m.id === textTarget.id)!.pricingProvenance.tier, 'static-seed');
      assert.equal(outModels.find((m) => m.id === audioTarget.id)!.pricingProvenance.tier, 'static-seed');
      assert.equal(outPlans.find((p) => p.id === 'claude-pro')!.monthlyPriceUsd, 20);
      assert.equal(report.fixApplied, false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('detects non-text nativePricing multi-URL conflicts and blocks first-party-doc promotion', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-native-conflict-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const audioTarget = JSON.parse(JSON.stringify(models.find((m) => m.id === 'cohere-transcribe-2.0')!)) as Model;
      audioTarget.officialPricing.nativePricing = {
        unit: 'per_audio_minute',
        rateUsd: 0.006,
        tierQualifier: '표준 STT 전사 (분당)',
        sourceUrl: 'https://cohere.com/pricing',
      };
      audioTarget.pricingProvenance = {
        tier: 'static-seed',
        sources: ['static-seed'],
        pricingSourceUrl: null,
        verifiedAt: '2026-12-01T00:00:00Z',
      };
      const originalUnitNote = audioTarget.officialPricing.unitNote;

      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('Document URL: https://cohere.com/pricing')) {
            return JSON.stringify({
              results: [
                {
                  modelId: 'cohere-transcribe-2.0',
                  inputPer1M: null,
                  outputPer1M: null,
                  cachedInputPer1M: null,
                  nativePricingUnit: 'per_audio_minute',
                  nativePricingRateUsd: 0.006,
                  nativePricingTierQualifier: 'Standard STT per minute',
                  evidenceQuote: 'Cohere Transcribe 2.0 pricing is $0.006 per audio minute',
                },
              ],
            });
          }
          if (prompt.includes('Document URL: https://docs.cohere.com')) {
            return JSON.stringify({
              results: [
                {
                  modelId: 'cohere-transcribe-2.0',
                  inputPer1M: null,
                  outputPer1M: null,
                  cachedInputPer1M: null,
                  nativePricingUnit: 'per_audio_minute',
                  nativePricingRateUsd: 0.012,
                  nativePricingTierQualifier: 'Docs STT per minute',
                  evidenceQuote: 'Cohere Transcribe 2.0 docs list $0.012 per audio minute',
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { report, models: outModels } = await runAudit({
        fix: true,
        rootDir: tempDir,
        models: [audioTarget],
        plans: [],
        geminiClient: mockGemini,
        fetchFn: async (url) => {
          if (url === 'https://cohere.com/pricing') {
            return new Response(
              '<html><body>Cohere Transcribe 2.0 pricing is $0.006 per audio minute</body></html>',
              { status: 200 }
            );
          }
          if (url === 'https://docs.cohere.com') {
            return new Response(
              '<html><body>Cohere Transcribe 2.0 docs list $0.012 per audio minute</body></html>',
              { status: 200 }
            );
          }
          return new Response('<html><body>empty</body></html>', { status: 200 });
        },
      });

      assert.equal(report.summary.conflict, 1);
      const audioResult = report.results.find((r) => r.modelId === 'cohere-transcribe-2.0')!;
      assert.equal(audioResult.verdict, 'conflict');
      assert.equal(audioResult.conflicts[0].field, 'nativePricing');

      const outAudio = outModels.find((m) => m.id === 'cohere-transcribe-2.0')!;
      assert.equal(outAudio.officialPricing.nativePricing?.rateUsd, 0.006);
      assert.equal(outAudio.pricingProvenance.tier, 'static-seed');
      assert.equal(outAudio.officialPricing.unitNote, originalUnitNote);
      assert.equal(report.fixApplied, false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('preserves descriptive unitNote on non-text models and applies fallback only when unitNote is absent', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-unitnote-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const withNote = JSON.parse(JSON.stringify(models.find((m) => m.id === 'cohere-transcribe-2.0')!)) as Model;
      const withoutNote = JSON.parse(JSON.stringify(models.find((m) => m.id === 'cohere-transcribe-nano')!)) as Model;
      const descriptiveNote = '표준 STT 전사 분당 공식 단가';
      withNote.officialPricing.unitNote = descriptiveNote;
      withoutNote.officialPricing.unitNote = null;

      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('Document URL: https://cohere.com/pricing')) {
            return JSON.stringify({
              results: [
                {
                  modelId: 'cohere-transcribe-2.0',
                  inputPer1M: null,
                  outputPer1M: null,
                  cachedInputPer1M: null,
                  nativePricingUnit: 'per_audio_minute',
                  nativePricingRateUsd: 0.006,
                  nativePricingTierQualifier: 'Standard STT',
                  evidenceQuote: 'Cohere Transcribe 2.0 is $0.006 per audio minute',
                },
                {
                  modelId: 'cohere-transcribe-nano',
                  inputPer1M: null,
                  outputPer1M: null,
                  cachedInputPer1M: null,
                  nativePricingUnit: 'per_audio_minute',
                  nativePricingRateUsd: 0.002,
                  nativePricingTierQualifier: 'Nano STT',
                  evidenceQuote: 'Cohere Transcribe Nano is $0.002 per audio minute',
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { models: outModels } = await runAudit({
        fix: true,
        rootDir: tempDir,
        models: [withNote, withoutNote],
        plans: [],
        geminiClient: mockGemini,
        fetchFn: async (url) => {
          if (url === 'https://cohere.com/pricing') {
            return new Response(
              '<html><body>Cohere Transcribe 2.0 is $0.006 per audio minute. Cohere Transcribe Nano is $0.002 per audio minute.</body></html>',
              { status: 200 }
            );
          }
          return new Response('<html><body>empty</body></html>', { status: 200 });
        },
      });

      const outWithNote = outModels.find((m) => m.id === 'cohere-transcribe-2.0')!;
      const outWithoutNote = outModels.find((m) => m.id === 'cohere-transcribe-nano')!;
      assert.equal(outWithNote.pricingProvenance.tier, 'first-party-doc');
      assert.equal(outWithNote.officialPricing.unitNote, descriptiveNote);
      assert.equal(outWithoutNote.pricingProvenance.tier, 'first-party-doc');
      assert.equal(outWithoutNote.officialPricing.unitNote, '주간 공식 문서 감사 인용 검증 단가');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('preserves curated quotaSummary on phrasing-only differences in audit --fix and rejects unverified credit numbers', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-quota-guard-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const grokPlus = JSON.parse(JSON.stringify(plans.find((p) => p.id === 'grok-plus')!)) as Plan;
      const grokPremium = JSON.parse(JSON.stringify(plans.find((p) => p.id === 'grok-premium')!)) as Plan;
      const originalPlusSummary = grokPlus.quotaSummary;
      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify([grokPlus, grokPremium], null, 2));

      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('Document URL: https://grok.com/pricing')) {
            return JSON.stringify({
              results: [
                {
                  planId: 'grok-plus',
                  monthlyPriceUsd: 8,
                  annualMonthlyPriceUsd: null,
                  quotaSummary: 'Shared AI usage pool',
                  overagePolicy: 'unknown',
                  monthlyCreditAllowanceUsd: null,
                  overageCreditMultiplier: null,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: 'Grok Plus $8 per month with Shared AI usage pool',
                },
                {
                  planId: 'grok-premium',
                  monthlyPriceUsd: 30,
                  annualMonthlyPriceUsd: null,
                  quotaSummary: '4x usage with $45 credits',
                  overagePolicy: 'topup-credits',
                  monthlyCreditAllowanceUsd: 45,
                  overageCreditMultiplier: 1.5,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: 'Grok Premium $30 per month with 4x more usage compared to Plus',
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { report, plans: outPlans } = await runAudit({
        fix: true,
        now: new Date('2026-12-21T10:00:00Z'),
        rootDir: tempDir,
        models: [],
        plans: [grokPlus, grokPremium],
        geminiClient: mockGemini,
        fetchFn: async (url) => {
          if (url === 'https://grok.com/pricing') {
            return new Response(
              '<html><body>Grok Plus $8 per month with Shared AI usage pool. Grok Premium $30 per month with 4x more usage compared to Plus.</body></html>',
              { status: 200 }
            );
          }
          return new Response('<html><body>empty</body></html>', { status: 200 });
        },
      });

      // grok-plus: phrasing-only difference preserves curated quotaSummary, verdict stays ok, note recorded
      const outPlus = outPlans.find((p) => p.id === 'grok-plus')!;
      assert.equal(outPlus.quotaSummary, originalPlusSummary);
      const plusResult = report.planResults.find((r) => r.planId === 'grok-plus')!;
      assert.equal(plusResult.verdict, 'ok');
      assert.equal(plusResult.mismatches.length, 0);
      assert.ok(plusResult.notes?.some((n) => n.includes('quotaSummary 문구 차이 보존')));

      // grok-premium: unverified credit allowance (45) and multiplier (1.5) rejected as unverified
      const outPremium = outPlans.find((p) => p.id === 'grok-premium')!;
      assert.equal(outPremium.monthlyCreditAllowanceUsd, null);
      assert.equal(outPremium.overageCreditMultiplier, null);
      assert.equal(outPremium.overagePolicy, 'unknown');
      const grokDoc = report.planDocCoverage.find((d) => d.url === 'https://grok.com/pricing')!;
      const premiumCheck = grokDoc.checked.find((c) => c.planId === 'grok-premium')!;
      assert.equal(premiumCheck.verdict, 'unverified');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('shared URL caching and error handling in runAudit', () => {
  it('fetches https://www.anthropic.com/pricing once when auditing both Anthropic models and plans', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-cache-'));
    try {
      const anthropicModel = JSON.parse(
        JSON.stringify(models.find((m) => m.id === 'anthropic-claude-sonnet-5-5')!)
      ) as Model;
      const claudePro = JSON.parse(
        JSON.stringify(plans.find((p) => p.id === 'claude-pro')!)
      ) as Plan;

      const fetchCounts = new Map<string, number>();
      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('Target models for this document')) {
            return JSON.stringify({
              results: [
                {
                  modelId: anthropicModel.id,
                  inputPer1M: anthropicModel.officialPricing.inputPer1M,
                  outputPer1M: anthropicModel.officialPricing.outputPer1M,
                  cachedInputPer1M: anthropicModel.officialPricing.cachedInputPer1M,
                  evidenceQuote: `Claude Sonnet 5.5 input $${anthropicModel.officialPricing.inputPer1M} cached $${anthropicModel.officialPricing.cachedInputPer1M} output $${anthropicModel.officialPricing.outputPer1M}`,
                },
              ],
            });
          }
          if (prompt.includes('Target plans:')) {
            return JSON.stringify({
              results: [
                {
                  planId: claudePro.id,
                  monthlyPriceUsd: claudePro.monthlyPriceUsd,
                  annualMonthlyPriceUsd: claudePro.annualMonthlyPriceUsd,
                  quotaSummary: claudePro.quotaSummary,
                  overagePolicy: claudePro.overagePolicy,
                  isDeprecatedOrRetired: false,
                  evidenceQuote: `Claude Pro $${claudePro.monthlyPriceUsd} per month or $${claudePro.annualMonthlyPriceUsd} billed annually`,
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { report } = await runAudit({
        fix: false,
        rootDir: tempDir,
        models: [anthropicModel],
        plans: [claudePro],
        geminiClient: mockGemini,
        fetchFn: async (url) => {
          fetchCounts.set(url, (fetchCounts.get(url) ?? 0) + 1);
          await new Promise((r) => setTimeout(r, 20));
          return new Response(
            `<html><body>Claude Sonnet 5.5 input $${anthropicModel.officialPricing.inputPer1M} cached $${anthropicModel.officialPricing.cachedInputPer1M} output $${anthropicModel.officialPricing.outputPer1M}. Claude Pro $${claudePro.monthlyPriceUsd} per month or $${claudePro.annualMonthlyPriceUsd} billed annually.</body></html>`,
            { status: 200 }
          );
        },
      });

      assert.equal(fetchCounts.get('https://www.anthropic.com/pricing'), 1);
      assert.equal(report.results[0].verdict, 'ok');
      assert.equal(report.planResults[0].verdict, 'ok');
      assert.deepEqual(
        report.sources.map((s) => s.url),
        ['https://www.anthropic.com/pricing', 'https://www.anthropic.com/pricing']
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('records independent errors in both stages without unhandled rejection when a cached shared fetch rejects', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-cache-err-'));
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      const anthropicModel = JSON.parse(
        JSON.stringify(models.find((m) => m.id === 'anthropic-claude-sonnet-5-5')!)
      ) as Model;
      const claudePro = JSON.parse(
        JSON.stringify(plans.find((p) => p.id === 'claude-pro')!)
      ) as Plan;

      let fetchCount = 0;
      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async () => JSON.stringify({ results: [] }),
      });

      const { report } = await runAudit({
        fix: false,
        rootDir: tempDir,
        models: [anthropicModel],
        plans: [claudePro],
        geminiClient: mockGemini,
        fetchFn: async () => {
          fetchCount++;
          await new Promise((r) => setTimeout(r, 15));
          throw new Error('simulated shared network failure');
        },
      });

      // Flush microtasks/timers to surface any stray unhandledRejection
      await new Promise((r) => setTimeout(r, 20));

      assert.equal(fetchCount, 1);
      assert.equal(unhandled.length, 0, `Unexpected unhandledRejection: ${String(unhandled[0])}`);
      assert.equal(report.docCoverage.length, 1);
      assert.equal(report.docCoverage[0].ok, false);
      assert.match(report.docCoverage[0].error ?? '', /simulated shared network failure/);
      assert.equal(report.planDocCoverage.length, 1);
      assert.equal(report.planDocCoverage[0].ok, false);
      assert.match(report.planDocCoverage[0].error ?? '', /simulated shared network failure/);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('performs zero network fetches in offline mode for both models and plans', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-offline-zero-'));
    try {
      const anthropicModel = JSON.parse(
        JSON.stringify(models.find((m) => m.id === 'anthropic-claude-sonnet-5-5')!)
      ) as Model;
      const claudePro = JSON.parse(
        JSON.stringify(plans.find((p) => p.id === 'claude-pro')!)
      ) as Plan;

      let fetchCalls = 0;
      const { report } = await runAudit({
        fix: false,
        offline: true,
        rootDir: tempDir,
        models: [anthropicModel],
        plans: [claudePro],
        fetchFn: async () => {
          fetchCalls++;
          return new Response('<html></html>', { status: 200 });
        },
      });

      assert.equal(fetchCalls, 0);
      assert.equal(report.docCoverage[0].ok, false);
      assert.equal(report.docCoverage[0].error, 'offline mode');
      assert.equal(report.planDocCoverage[0].ok, false);
      assert.equal(report.planDocCoverage[0].error, 'offline mode');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('refreshes pricingProvenance.verifiedAt on unchanged ok verdict with --fix when tier and pricingSourceUrl already match', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-ok-refresh-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const oldIso = '2026-12-10T00:00:00Z';
      const targetIso = '2026-12-22T12:00:00Z';
      const docUrl = 'https://www.alibabacloud.com/help/en/model-studio/models';

      const target = JSON.parse(JSON.stringify(models.find((m) => m.id === 'qwen3.8-flash')!)) as Model;
      target.lastVerifiedAt = oldIso;
      target.pricingProvenance = {
        tier: 'first-party-doc',
        sources: ['first-party-doc'],
        pricingSourceUrl: docUrl,
        verifiedAt: oldIso,
      };
      const curIn = target.officialPricing.inputPer1M!;
      const curOut = target.officialPricing.outputPer1M!;
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify([target], null, 2));

      const quote = `Qwen3.8 Flash input $${curIn} output $${curOut} per 1M tokens`;
      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes(`Document URL: ${docUrl}`)) {
            return JSON.stringify({
              results: [
                {
                  modelId: 'qwen3.8-flash',
                  inputPer1M: curIn,
                  outputPer1M: curOut,
                  cachedInputPer1M: null,
                  evidenceQuote: quote,
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { report, models: outModels } = await runAudit({
        fix: true,
        rootDir: tempDir,
        models: [target],
        geminiClient: mockGemini,
        now: new Date(targetIso),
        fetchFn: async (url) => {
          if (url === docUrl) {
            return new Response(`<html><body>${quote}</body></html>`, { status: 200 });
          }
          return new Response('<html><body>no pricing here</body></html>', { status: 200 });
        },
      });

      assert.equal(report.fixApplied, true);
      assert.equal(report.results[0].verdict, 'ok');
      assert.equal(outModels[0].lastVerifiedAt, targetIso);
      assert.equal(outModels[0].pricingProvenance.tier, 'first-party-doc');
      assert.equal(outModels[0].pricingProvenance.pricingSourceUrl, docUrl);
      assert.equal(outModels[0].pricingProvenance.verifiedAt, targetIso);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('non-numeric evidence verification in runAudit --fix', () => {
  it('blocks unverified tierQualifier, overagePolicy, quotaSummary, and retirement mutations on benign pages', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-non-numeric-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const audioModel = JSON.parse(
        JSON.stringify(models.find((m) => m.id === 'cohere-transcribe-2.0')!)
      ) as Model;
      audioModel.officialPricing.nativePricing = {
        unit: 'per_audio_minute',
        rateUsd: 0.008,
        tierQualifier: 'Original Qualifier',
        sourceUrl: 'https://cohere.com/pricing',
      };
      const targetPlan = JSON.parse(
        JSON.stringify(plans.find((p) => p.id === 'grok-plus')!)
      ) as Plan;
      const origOveragePolicy = targetPlan.overagePolicy;
      const origQuotaSummary = targetPlan.quotaSummary;

      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify([audioModel], null, 2));
      writeFileSync(join(tempDir, 'data/plans.json'), JSON.stringify([targetPlan], null, 2));

      const benignPage =
        'Official pricing page overview for standard plans. Standard rate is $0.006 per unit.';

      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('Document URL: https://cohere.com/pricing')) {
            return JSON.stringify({
              results: [
                {
                  modelId: audioModel.id,
                  inputPer1M: null,
                  outputPer1M: null,
                  cachedInputPer1M: null,
                  nativePricingUnit: 'per_audio_minute',
                  nativePricingRateUsd: 0.006,
                  nativePricingTierQualifier: 'UNVERIFIED_QUALIFIER_MARKER',
                  isDeprecatedOrRetired: false,
                  evidenceQuote: 'Standard rate is $0.006 per unit.',
                },
              ],
            });
          }
          if (prompt.includes('Document URL: https://grok.com/pricing')) {
            return JSON.stringify({
              results: [
                {
                  planId: targetPlan.id,
                  monthlyPriceUsd: null,
                  annualMonthlyPriceUsd: null,
                  quotaSummary: 'UNVERIFIED_QUOTA_MARKER',
                  overagePolicy: 'hard-cap',
                  monthlyCreditAllowanceUsd: null,
                  overageCreditMultiplier: null,
                  isDeprecatedOrRetired: true,
                  evidenceQuote: 'Official pricing page overview for standard plans.',
                },
              ],
            });
          }
          return JSON.stringify({ results: [] });
        },
      });

      const { models: outModels, plans: outPlans } = await runAudit({
        fix: true,
        now: new Date('2026-12-22T00:00:00Z'),
        rootDir: tempDir,
        models: [audioModel],
        plans: [targetPlan],
        geminiClient: mockGemini,
        fetchFn: async () => new Response(`<html><body>${benignPage}</body></html>`, { status: 200 }),
      });

      const outAudio = outModels.find((m) => m.id === audioModel.id)!;
      const outPlan = outPlans.find((p) => p.id === targetPlan.id)!;

      // Numeric rate update is verified, but ungrounded tierQualifier must NOT overwrite Original Qualifier
      assert.equal(outAudio.officialPricing.nativePricing?.rateUsd, 0.006);
      assert.equal(outAudio.officialPricing.nativePricing?.tierQualifier, 'Original Qualifier');
      // Unverified plan retirement, overagePolicy, and quotaSummary must all be blocked
      assert.notEqual(outPlan.status, 'retired');
      assert.equal(outPlan.overagePolicy, origOveragePolicy);
      assert.equal(outPlan.quotaSummary, origQuotaSummary);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('writes audit-report.json with geminiUsage even when --fix has no findings', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-report-'));
    try {
      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async () => JSON.stringify({ results: [] }),
      });
      await runAudit({
        fix: true,
        offline: true,
        rootDir: tempDir,
        models: [],
        plans: [],
        geminiClient: mockGemini,
      });

      const written = JSON.parse(
        readFileSync(join(tempDir, 'reports/audit-report.json'), 'utf-8')
      ) as {
        summary: { total: number };
        geminiUsage?: {
          errorCounts: { quota: number; nonRetryable: number; transient: number };
          errorsOmitted: number;
          fatalError: string | null;
          fatalSkippedCalls: number;
        };
      };
      assert.equal(written.summary.total, 0);
      assert.ok(written.geminiUsage);
      assert.deepEqual(written.geminiUsage.errorCounts, {
        quota: 0,
        nonRetryable: 0,
        transient: 0,
      });
      assert.equal(written.geminiUsage.errorsOmitted, 0);
      assert.equal(written.geminiUsage.fatalError, null);
      assert.equal(written.geminiUsage.fatalSkippedCalls, 0);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
