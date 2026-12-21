import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { ModelsDatasetSchema, type Model } from '../shared/schema.ts';
import { runAudit } from '../scripts/audit.ts';
import { GeminiClient } from '../scripts/gemini-client.ts';

const models = ModelsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/models.json'), 'utf-8'))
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
          if (prompt.includes('Document URL: https://qwen.ai')) {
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
          if (url === 'https://qwen.ai') {
            return new Response('<html><body>Qwen3.8 Flash input $0.113 output $0.382 per 1M tokens</body></html>', { status: 200 });
          }
          return new Response('<html><body>no pricing here</body></html>', { status: 200 });
        },
      });

      assert.equal(report.fixApplied, true);
      assert.equal(report.summary.mismatch, 1);
      assert.equal(report.results[0].verdict, 'mismatch');
      assert.equal(report.results[0].mismatches.length, 2);
      assert.deepEqual(report.results[0].foundIn, ['https://qwen.ai']);
      assert.equal(outModels[0].officialPricing.inputPer1M, 0.113);
      assert.equal(outModels[0].officialPricing.outputPer1M, 0.382);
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
          if (prompt.includes('Document URL: https://docs.z.ai')) {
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
          if (url === 'https://docs.z.ai') {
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
      const zaiCoverage = report.docCoverage.find((d) => d.url === 'https://docs.z.ai');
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
            if (prompt.includes('Document URL: https://qwen.ai')) {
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
            if (url === 'https://qwen.ai') {
              return new Response(
                '<html><body>Qwen3.8 Flash input $0.113 output $0.382 per 1M tokens</body></html>',
                { status: 200 }
              );
            }
            return new Response('<html><body>no pricing here</body></html>', { status: 200 });
          },
        });

        const qwenDoc = report.docCoverage.find((d) => d.url === 'https://qwen.ai')!;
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
