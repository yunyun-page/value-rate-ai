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
