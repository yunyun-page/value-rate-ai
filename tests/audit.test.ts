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
          if (prompt.includes('Document URL: https://qwen.ai')) {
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
                  evidenceQuote: 'Qwen3.8 Flash standard token pricing verified',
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
          if (url === 'https://qwen.ai') {
            return new Response(
              '<html><body>Qwen3.8 Flash standard token pricing verified</body></html>',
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
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
