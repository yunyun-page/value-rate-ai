import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TOOLS, callTool, handleRequest } from '../packages/mcp/src/index.ts';
import modelsData from '../data/models.json' with { type: 'json' };
import plansData from '../data/plans.json' with { type: 'json' };
import briefingsData from '../data/briefings.json' with { type: 'json' };

interface SchemaProp {
  type: string;
  description?: string;
  default?: unknown;
  enum?: readonly string[];
}

interface ToolSpec {
  name: string;
  description: string;
  inputSchema: {
    type: string;
    properties: Record<string, SchemaProp>;
    required?: readonly string[];
  };
}

const specs = TOOLS as unknown as readonly ToolSpec[];

function getSpec(name: string): ToolSpec {
  const spec = specs.find((t) => t.name === name);
  assert.ok(spec, `tool spec ${name} must exist`);
  return spec;
}

function run<T>(name: string, args: Record<string, unknown> = {}): T {
  return callTool(name, args) as T;
}

describe('MCP tool input schemas', () => {
  it('describes every tool and every parameter, and never requires parameters with handler defaults', () => {
    assert.equal(specs.length, 6);
    assert.equal(new Set(specs.map((s) => s.name)).size, specs.length);

    for (const spec of specs) {
      assert.equal(spec.inputSchema.type, 'object');
      assert.ok(spec.description.trim().length >= 30, `${spec.name} tool description`);
      const entries = Object.entries(spec.inputSchema.properties);
      assert.ok(entries.length > 0);
      for (const [key, prop] of entries) {
        assert.ok(
          typeof prop.description === 'string' && prop.description.trim().length >= 20,
          `${spec.name}.${key} must have a substantive description`
        );
      }
      for (const req of spec.inputSchema.required ?? []) {
        assert.ok(req in spec.inputSchema.properties, `${spec.name} required '${req}' must be a declared property`);
        assert.equal(
          'default' in spec.inputSchema.properties[req],
          false,
          `${spec.name}.${req} has a default and must not be required`
        );
      }
    }

    assert.deepEqual(getSpec('get_task_cost').inputSchema.required, ['modelId']);
    assert.deepEqual(getSpec('breakeven').inputSchema.required, ['planId']);
    for (const name of ['search_models', 'compare_plans', 'solve_workload', 'get_changes']) {
      assert.equal(getSpec(name).inputSchema.required, undefined, `${name} must not declare required`);
    }
  });

  it('declares defaults that match the handler defaults', () => {
    const compare = getSpec('compare_plans').inputSchema.properties;
    assert.equal(compare.presetId.default, 'coding');
    assert.equal(compare.monthlyRuns.default, 300);
    assert.equal(compare.billingPeriod.default, 'monthly');

    const cost = getSpec('get_task_cost').inputSchema.properties;
    assert.equal(cost.presetId.default, 'coding');
    assert.equal(cost.executionMode.default, 'standard');
    assert.equal(cost.pricingWindow.default, 'standard');
    assert.equal('default' in cost.monthlyRuns, false, 'get_task_cost monthlyRuns has no default and leaves monthlyApiUsd null');
    assert.equal(getSpec('solve_workload').inputSchema.properties.objective.default, 'composite');

    const changes = getSpec('get_changes').inputSchema.properties;
    assert.equal(changes.limit.default, 10);
    assert.equal(getSpec('search_models').inputSchema.properties.limit.default, 10);
    assert.deepEqual(getSpec('search_models').inputSchema.properties.modality.enum, ['text', 'audio', 'image', 'video']);
  });
});

describe('MCP callTool behavior matches documented schema semantics', () => {
  it('search_models uses exact case-insensitive provider match, ANDed modality, limit clamp, and excludes retired', () => {
    const nonRetired = modelsData.filter((m) => m.status !== 'retired');
    assert.ok(nonRetired.length > 10);

    const def = run<{ count: number; items: { id: string; status: string }[] }>('search_models');
    assert.equal(def.count, 10);
    assert.equal(def.items.length, 10);
    assert.ok(def.items.every((i) => i.status !== 'retired'));

    const exact = run<{ count: number; items: { provider: string }[] }>('search_models', {
      provider: 'google deepmind',
      limit: 50,
    });
    assert.ok(exact.count > 0);
    assert.ok(exact.items.every((i) => i.provider === 'Google DeepMind'));

    const partial = run<{ count: number }>('search_models', { provider: 'google' });
    assert.equal(partial.count, 0, 'provider is exact match, not substring (as documented)');

    const audio = run<{ count: number; items: { modality: string }[] }>('search_models', {
      modality: 'audio',
      limit: 50,
    });
    assert.ok(audio.items.every((i) => i.modality === 'audio'));

    const clamped = run<{ count: number; items: unknown[] }>('search_models', { limit: 500 });
    assert.equal(clamped.count, Math.min(50, nonRetired.length));
    assert.equal(clamped.items.length, clamped.count);
  });

  it('get_task_cost requires catalog id (not apiModelId), defaults presetId to coding, and leaves monthlyApiUsd null without monthlyRuns', () => {
    const distinctApiId = modelsData.find((m) => m.apiModelId !== m.id);
    assert.ok(distinctApiId, 'expected at least one model whose apiModelId differs from catalog id');

    const wrong = run<{ error?: { code: string; message: string } }>('get_task_cost', {
      modelId: distinctApiId.apiModelId,
    });
    assert.equal(wrong.error?.code, 'NOT_FOUND');
    assert.equal(wrong.error?.message, `Model not found: ${distinctApiId.apiModelId}`);

    const bare = run<{
      modelId: string;
      presetId: string;
      costPerTaskUsd: number | null;
      monthlyApiUsd: number | null;
    }>('get_task_cost', { modelId: 'gemini-3.5-flash-lite' });
    assert.equal(bare.modelId, 'gemini-3.5-flash-lite');
    assert.equal(bare.presetId, 'coding');
    assert.equal(bare.monthlyApiUsd, null);
    assert.ok(bare.costPerTaskUsd !== null && bare.costPerTaskUsd > 0);

    const withRuns = run<{ costPerTaskUsd: number; monthlyApiUsd: number }>('get_task_cost', {
      modelId: 'gemini-3.5-flash-lite',
      monthlyRuns: 1000,
    });
    assert.ok(Math.abs(withRuns.monthlyApiUsd - withRuns.costPerTaskUsd * 1000) < 1e-9);

    const batch = run<{ costPerTaskUsd: number }>('get_task_cost', {
      modelId: 'gemini-3.5-flash-lite',
      executionMode: 'batch',
    });
    assert.ok(Math.abs(batch.costPerTaskUsd - bare.costPerTaskUsd * 0.5) < 1e-9, '50% batch discount applied');

    const offPeak = run<{ costPerTaskUsd: number }>('get_task_cost', {
      modelId: 'deepseek-deepseek-v4-flash',
      pricingWindow: 'off-peak',
    });
    assert.ok(offPeak.costPerTaskUsd > 0, 'off-peak pricing published for deepseek-deepseek-v4-flash');
    const offPeakStd = run<{ costPerTaskUsd: number }>('get_task_cost', {
      modelId: 'deepseek-deepseek-v4-flash',
    });
    assert.ok(offPeak.costPerTaskUsd < offPeakStd.costPerTaskUsd);
  });

  it('compare_plans works with empty arguments using defaults and matches documented fallbacks', () => {
    const res = run<{
      presetId: string;
      monthlyRuns: number;
      rows: { planId: string; bestDiffUsd: number | null }[];
    }>('compare_plans');
    assert.equal(res.presetId, 'coding');
    assert.equal(res.monthlyRuns, 300);
    const expectedPlans = plansData.filter((p) => p.status === 'active' && p.monthlyPriceUsd > 0);
    assert.equal(res.rows.length, expectedPlans.length);

    const unknownPreset = run<{ error?: { code: string; message: string } }>('compare_plans', {
      presetId: 'does-not-exist',
    });
    assert.equal(unknownPreset.error?.code, 'UNKNOWN_PRESET', 'unknown preset returns UNKNOWN_PRESET (Wave 1 contract)');
  });

  it('breakeven and solve_workload apply schema defaults and document hard filters', () => {
    const missingPlan = run<{ error?: { code: string; message: string } }>('breakeven', {});
    assert.equal(typeof missingPlan.error, 'object');
    assert.equal(missingPlan.error?.code, 'INVALID_ARGUMENT');

    const planId = plansData.find((p) => p.status === 'active' && p.monthlyPriceUsd > 0)?.id;
    assert.ok(planId);
    const be = run<{ planId: string; presetId: string; monthlyRuns: number; includedModels: unknown[] }>(
      'breakeven',
      { planId }
    );
    assert.equal(be.planId, planId);
    assert.equal(be.presetId, 'coding');
    assert.equal(be.monthlyRuns, 300);

    const solved = run<{
      presetId: string;
      objective: string;
      feasibleCount: number;
      excludedCount: number;
      feasibleTop: { monthlyApiUsd: number }[];
    }>('solve_workload');
    assert.equal(solved.presetId, 'coding');
    assert.equal(solved.objective, 'composite');
    assert.ok(solved.feasibleTop.length > 1);
    assert.ok(solved.feasibleTop.length <= Math.min(5, solved.feasibleCount));

    const minCost = run<{ feasibleTop: { monthlyApiUsd: number }[]; feasibleCount: number }>('solve_workload', {
      objective: 'min-cost',
      monthlyRuns: 500,
    });
    assert.ok(minCost.feasibleTop.length > 1);
    for (let i = 1; i < minCost.feasibleTop.length; i++) {
      assert.ok(minCost.feasibleTop[i - 1].monthlyApiUsd <= minCost.feasibleTop[i].monthlyApiUsd);
    }

    const costWithFloor = run<{ feasibleCount: number }>('solve_workload', {
      objective: 'min-cost',
      minScore: 100,
    });
    const costNoFloor = run<{ feasibleCount: number }>('solve_workload', { objective: 'min-cost' });
    assert.ok(
      costWithFloor.feasibleCount < costNoFloor.feasibleCount,
      'minScore is a hard filter even under min-cost objective'
    );
  });

  it('get_changes sorts by detectedAt descending (not date), clamps limit to 50, and reports returned count', () => {
    const expectedOrder = [...briefingsData]
      .sort((a, b) => b.detectedAt.localeCompare(a.detectedAt))
      .map((b) => b.id);

    const def = run<{ count: number; changes: { id: string }[] }>('get_changes');
    assert.equal(def.count, Math.min(10, briefingsData.length));
    assert.deepEqual(
      def.changes.map((c) => c.id),
      expectedOrder.slice(0, def.count)
    );

    const capped = run<{ count: number; changes: { id: string }[] }>('get_changes', { limit: 999 });
    assert.equal(capped.count, Math.min(50, briefingsData.length));
    assert.equal(capped.changes.length, capped.count);
  });
});

describe('MCP JSON-RPC protocol surface', () => {
  function captureRpc(req: Record<string, unknown>): Record<string, unknown> {
    const chunks: string[] = [];
    const originalWrite = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => {
      chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    }) as typeof process.stdout.write;
    try {
      handleRequest(req);
    } finally {
      process.stdout.write = originalWrite;
    }
    assert.equal(chunks.length, 1);
    return JSON.parse(chunks[0]) as Record<string, unknown>;
  }

  it('serves enriched schemas via tools/list and default compare_plans via tools/call', () => {
    const list = captureRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) as {
      result: { tools: ToolSpec[] };
    };
    assert.equal(list.result.tools.length, 6);
    const compareSpec = list.result.tools.find((t) => t.name === 'compare_plans');
    assert.ok(compareSpec);
    assert.equal(compareSpec.inputSchema.required, undefined);
    assert.equal(compareSpec.inputSchema.properties.monthlyRuns.default, 300);

    const called = captureRpc({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'compare_plans', arguments: {} },
    }) as { result: { content: { type: string; text: string }[] } };
    const payload = JSON.parse(called.result.content[0].text) as { presetId: string; monthlyRuns: number };
    assert.equal(payload.presetId, 'coding');
    assert.equal(payload.monthlyRuns, 300);
  });
});

describe('Wave 1 MCP 인자 오류 계약 경계값', () => {
  type Err = { error?: { code: string; message: string } };

  it('rejects negative, NaN, non-numeric, and out-of-range arguments with INVALID_ARGUMENT codes', () => {
    const neg = run<Err>('get_task_cost', { modelId: 'gemini-3.5-flash-lite', monthlyRuns: -5 });
    assert.equal(neg.error?.code, 'INVALID_ARGUMENT');

    const nan = run<Err>('get_task_cost', { modelId: 'gemini-3.5-flash-lite', monthlyRuns: Number.NaN });
    assert.equal(nan.error?.code, 'INVALID_ARGUMENT');

    const str = run<Err>('get_task_cost', { modelId: 'gemini-3.5-flash-lite', monthlyRuns: 'lots' });
    assert.equal(str.error?.code, 'INVALID_ARGUMENT');

    const missing = run<Err>('get_task_cost', {});
    assert.equal(missing.error?.code, 'INVALID_ARGUMENT');

    const badEnum = run<Err>('get_task_cost', {
      modelId: 'gemini-3.5-flash-lite',
      pricingWindow: 'ultra',
    });
    assert.equal(badEnum.error?.code, 'INVALID_ENUM');

    const unknownPreset = run<Err>('get_task_cost', { modelId: 'gemini-3.5-flash-lite', presetId: 'nope' });
    assert.equal(unknownPreset.error?.code, 'UNKNOWN_PRESET');
  });

  it('rejects out-of-range optional filters and invalid enum/boolean arguments', () => {
    const highScore = run<Err>('solve_workload', { minScore: 150 });
    assert.equal(highScore.error?.code, 'INVALID_ARGUMENT');

    const lowScore = run<Err>('solve_workload', { minScore: -1 });
    assert.equal(lowScore.error?.code, 'INVALID_ARGUMENT');

    const negBudget = run<Err>('solve_workload', { maxMonthlyBudgetUsd: -3 });
    assert.equal(negBudget.error?.code, 'INVALID_ARGUMENT');

    const badObjective = run<Err>('solve_workload', { objective: 'cheapest' });
    assert.equal(badObjective.error?.code, 'INVALID_ENUM');

    const badFlag = run<Err>('solve_workload', { directBenchmarkOnly: 'yes' });
    assert.equal(badFlag.error?.code, 'INVALID_ARGUMENT');

    const badLimit = run<Err>('get_changes', { limit: -2 });
    assert.equal(badLimit.error?.code, 'INVALID_ARGUMENT');

    const fracLimit = run<Err>('get_changes', { limit: 10.5 });
    assert.equal(fracLimit.error?.code, 'INVALID_ARGUMENT');

    const clamped = run<{ count: number }>('get_changes', { limit: 500 });
    assert.ok(clamped.count <= 50, 'documented clamp above maximum 50 stays clamped');

    const badModality = run<Err>('search_models', { modality: 'speech' });
    assert.equal(badModality.error?.code, 'INVALID_ENUM');

    const negSearchLimit = run<Err>('search_models', { limit: 0 });
    assert.equal(negSearchLimit.error?.code, 'INVALID_ARGUMENT');

    const unknownTool = run<Err>('does_not_exist', {});
    assert.equal(unknownTool.error?.code, 'UNKNOWN_TOOL');
  });
});

describe('Wave 1 MCP JSON-RPC error surface', () => {
  it('marks tool errors isError at the result level with unified error payload', () => {
    const chunks: string[] = [];
    const originalWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: unknown) => {
      chunks.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      handleRequest({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'breakeven', arguments: {} },
      });
    } finally {
      process.stdout.write = originalWrite;
    }
    const captured = JSON.parse(chunks.join('')) as {
      result: { isError?: boolean; content: { type: string; text: string }[] };
    };
    assert.equal(captured.result.isError, true);
    const parsed = JSON.parse(captured.result.content[0].text) as {
      error?: { code: string };
    };
    assert.equal(parsed.error?.code, 'INVALID_ARGUMENT');
  });
});
