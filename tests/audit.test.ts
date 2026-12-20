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

  it('refreshes lastVerifiedAt for ok verdicts with --fix and writes valid JSON', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-audit-ok-'));
    try {
      mkdirSync(join(tempDir, 'data'), { recursive: true });
      const target = JSON.parse(JSON.stringify(models.find((m) => m.id === 'qwen3.8-flash')!)) as Model;
      target.lastVerifiedAt = '2026-12-01T00:00:00Z';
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
                  inputPer1M: target.officialPricing.inputPer1M,
                  outputPer1M: target.officialPricing.outputPer1M,
                  cachedInputPer1M: target.officialPricing.cachedInputPer1M,
                  evidenceQuote: `Qwen3.8 Flash input $${target.officialPricing.inputPer1M} output $${target.officialPricing.outputPer1M} per 1M tokens`,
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
          if (url === 'https://qwen.ai') {
            return new Response(
              `<html><body>Qwen3.8 Flash input $${target.officialPricing.inputPer1M} output $${target.officialPricing.outputPer1M} per 1M tokens</body></html>`,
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
});
