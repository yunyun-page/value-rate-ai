import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { ModelsDatasetSchema, type Model } from '../shared/schema.ts';
import { DOC_AUDIT_URLS, filterModelsForAuditUrl, runAudit, runDocAudit } from '../scripts/audit.ts';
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
});

describe('runDocAudit URL-scoped model filtering', () => {
  it('only includes matching provider models in each prompt and skips zero-match URLs', async () => {
    const qwenModel = models.find((m) => m.id === 'qwen3.8-flash')!;
    const deepseekModel = models.find((m) => m.provider.toLowerCase() === 'deepseek')!;
    const metaModel = models.find((m) => m.provider.toLowerCase() === 'meta')!;
    const subset = [qwenModel, deepseekModel, metaModel];

    const fetchedUrls: string[] = [];
    const promptsByUrl = new Map<string, string>();

    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async (_model, prompt) => {
        const match = prompt.match(/Document URL: (\S+)/);
        if (match) promptsByUrl.set(match[1], prompt);
        return JSON.stringify({ results: [] });
      },
    });

    const { docCoverage } = await runDocAudit(
      subset,
      async (url) => {
        fetchedUrls.push(url);
        return new Response('<html><body>pricing doc</body></html>', { status: 200 });
      },
      5000,
      false,
      mockGemini
    );

    assert.deepEqual(fetchedUrls, [
      'https://api-docs.deepseek.com/quick_start/pricing',
      'https://qwen.ai',
    ]);
    assert.deepEqual(
      docCoverage.map((d) => d.url),
      ['https://api-docs.deepseek.com/quick_start/pricing', 'https://qwen.ai']
    );

    const deepseekPrompt = promptsByUrl.get('https://api-docs.deepseek.com/quick_start/pricing')!;
    assert.ok(deepseekPrompt.includes(`modelId=${deepseekModel.id} `));
    assert.ok(!deepseekPrompt.includes(`modelId=${qwenModel.id} `));
    assert.ok(!deepseekPrompt.includes(`modelId=${metaModel.id} `));

    const qwenPrompt = promptsByUrl.get('https://qwen.ai')!;
    assert.ok(qwenPrompt.includes(`modelId=${qwenModel.id} `));
    assert.ok(!qwenPrompt.includes(`modelId=${deepseekModel.id} `));
    assert.ok(!qwenPrompt.includes(`modelId=${metaModel.id} `));

    assert.deepEqual(
      docCoverage[0].checked.map((c) => c.modelId),
      [deepseekModel.id]
    );
    assert.deepEqual(
      docCoverage[1].checked.map((c) => c.modelId),
      [qwenModel.id]
    );
  });

  it('covers OpenAI, Anthropic, and provider casing/alias variants via host fallback', () => {
    const openaiModels = filterModelsForAuditUrl(models, 'https://platform.openai.com/docs/pricing');
    const expectedOpenai = models.filter((m) => m.provider === 'openai');
    assert.equal(openaiModels.length, expectedOpenai.length);
    assert.ok(openaiModels.length >= 12);
    assert.ok(openaiModels.some((m) => m.sourceUrls.includes('https://platform.openai.com/docs/models')));

    const anthropicModels = filterModelsForAuditUrl(models, 'https://www.anthropic.com/pricing');
    const expectedAnthropic = models.filter((m) => m.provider === 'anthropic');
    assert.equal(anthropicModels.length, expectedAnthropic.length);
    assert.ok(anthropicModels.length >= 6);
    assert.ok(anthropicModels.some((m) => m.sourceUrls.some((u) => u.includes('anthropic.com/claude/'))));

    const googleModels = filterModelsForAuditUrl(models, 'https://ai.google.dev/gemini-api/docs/pricing');
    assert.ok(googleModels.some((m) => m.provider === 'Google DeepMind'));
    assert.ok(googleModels.some((m) => m.provider === 'google'));

    const zaiModels = filterModelsForAuditUrl(models, 'https://docs.z.ai');
    assert.ok(zaiModels.some((m) => m.provider === 'Z.ai'));
    assert.ok(zaiModels.some((m) => m.provider === 'z-ai'));

    const deepseekModels = filterModelsForAuditUrl(models, 'https://api-docs.deepseek.com/quick_start/pricing');
    assert.ok(deepseekModels.some((m) => m.provider === 'DeepSeek'));
    assert.ok(deepseekModels.some((m) => m.provider === 'deepseek'));

    const qwenModels = filterModelsForAuditUrl(models, 'https://qwen.ai');
    assert.ok(qwenModels.some((m) => m.provider === 'Qwen'));
    assert.ok(qwenModels.some((m) => m.provider === 'qwen'));

    const mistralModels = filterModelsForAuditUrl(models, 'https://mistral.ai/pricing');
    assert.ok(mistralModels.some((m) => m.provider === 'mistralai'));
  });

  it('reduces serialized prompt characters and model checks across all DOC_AUDIT_URLS on data/models.json', async () => {
    const formatModelList = (list: Model[]) =>
      list
        .map(
          (m) =>
            `- modelId=${m.id} apiModelId=${m.apiModelId} name=${m.name} ours=${m.officialPricing.inputPer1M}/${m.officialPricing.cachedInputPer1M}/${m.officialPricing.outputPer1M} per 1M tokens`
        )
        .join('\n');

    const unfilteredChecks = DOC_AUDIT_URLS.length * models.length;
    const unfilteredChars = DOC_AUDIT_URLS.length * formatModelList(models).length;

    let filteredChecks = 0;
    let filteredChars = 0;
    for (const url of DOC_AUDIT_URLS) {
      const urlModels = filterModelsForAuditUrl(models, url);
      filteredChecks += urlModels.length;
      filteredChars += formatModelList(urlModels).length;
    }

    assert.ok(filteredChecks > 0, 'expected at least one model to match DOC_AUDIT_URLS');
    assert.ok(filteredChars > 0, 'expected non-empty filtered prompt character count');
    assert.ok(
      filteredChecks < unfilteredChecks / 5,
      `expected filteredChecks (${filteredChecks}) to be < unfilteredChecks / 5 (${unfilteredChecks / 5})`
    );
    assert.ok(
      filteredChars < unfilteredChars / 5,
      `expected filteredChars (${filteredChars}) to be < unfilteredChars / 5 (${unfilteredChars / 5})`
    );

    // Also confirm runDocAudit produces the exact same total checked count end-to-end
    const mockGemini = new GeminiClient({
      apiKey: 'test',
      sleepFn: async () => {},
      invokeFn: async () => JSON.stringify({ results: [] }),
    });
    const { docCoverage } = await runDocAudit(
      models,
      async () => new Response('<html><body>pricing</body></html>', { status: 200 }),
      5000,
      false,
      mockGemini
    );
    const totalChecked = docCoverage.reduce((sum, entry) => sum + entry.checked.length, 0);
    assert.equal(totalChecked, filteredChecks);
  });
});
