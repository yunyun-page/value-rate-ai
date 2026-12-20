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
      assert.equal(outModels[0].pricingProvenance.tier, 'first-party-doc');
      assert.equal(outModels[0].pricingProvenance.pricingSourceUrl, 'https://qwen.ai');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('upgrades provenance tier to first-party-doc on --fix even when verified doc price matches existing catalog price', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-match-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const target = JSON.parse(JSON.stringify(models.find((m) => m.id === 'qwen3.8-flash')!)) as Model;
      const curIn = target.officialPricing.inputPer1M!;
      const curOut = target.officialPricing.outputPer1M!;
      assert.notEqual(target.pricingProvenance.tier, 'first-party-doc');
      writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify([target], null, 2));

      const quote = `Qwen3.8 Flash input $${curIn} output $${curOut} per 1M tokens`;
      const mockGemini = new GeminiClient({
        apiKey: 'test',
        sleepFn: async () => {},
        invokeFn: async (_model, prompt) => {
          if (prompt.includes('Document URL: https://qwen.ai')) {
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
          if (url === 'https://qwen.ai') {
            return new Response(`<html><body>${quote}</body></html>`, { status: 200 });
          }
          return new Response('<html><body>no pricing here</body></html>', { status: 200 });
        },
      });

      assert.equal(report.fixApplied, true);
      assert.equal(report.results[0].verdict, 'ok');
      assert.equal(outModels[0].pricingProvenance.tier, 'first-party-doc');
      assert.equal(outModels[0].pricingProvenance.pricingSourceUrl, 'https://qwen.ai');
      assert.equal(outModels[0].pricingProvenance.verifiedAt, '2026-12-20T06:00:00Z');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
