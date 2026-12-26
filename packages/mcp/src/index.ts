#!/usr/bin/env node
/**
 * @value-rate/mcp — Zero-dependency Model Context Protocol (stdio) server.
 * Imports the same shared pricing/calculator/optimizer engine as the web app.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import type { Briefing, Model, Plan, TaskPreset } from '../../../shared/types.js';
import {
  breakevenForPlan,
  costPerTaskFromPreset,
  solveWorkload,
  summarizePlanBreakeven,
  valueRateBreakdownForPreset,
  type BreakevenInput,
  type OptimizerModelInput,
  type OptimizerPlanInput,
  type OptimizerQuery,
} from '../../../packages/core/src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

function resolveDataDir(): string {
  const candidates = [
    resolve(__dirname, '../../../../data'),
    resolve(__dirname, '../../data'),
    resolve(__dirname, '../../../data'),
    resolve(process.cwd(), 'data'),
  ];
  for (const candidate of candidates) {
    if (existsSync(resolve(candidate, 'models.json'))) return candidate;
  }
  throw new Error('Could not locate ValueRate AI data directory (models.json)');
}

interface Datasets {
  models: Model[];
  plans: Plan[];
  presets: TaskPreset[];
  briefings: Briefing[];
}

let cachedData: Datasets | null = null;

function loadData(): Datasets {
  if (cachedData) return cachedData;
  const dataDir = resolveDataDir();
  const read = <T>(name: string): T =>
    JSON.parse(readFileSync(resolve(dataDir, name), 'utf-8')) as T;
  cachedData = {
    models: read<Model[]>('models.json'),
    plans: read<Plan[]>('plans.json'),
    presets: read<TaskPreset[]>('task-presets.json'),
    briefings: read<Briefing[]>('briefings.json'),
  };
  return cachedData;
}

const TOOLS = [
  {
    name: 'search_models',
    description: 'Search verified AI models by name, provider, or modality.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        provider: { type: 'string' },
        modality: { type: 'string', enum: ['text', 'audio', 'image', 'video'] },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
    },
  },
  {
    name: 'get_task_cost',
    description: 'Compute cost per task and ValueRate breakdown for one model & task preset.',
    inputSchema: {
      type: 'object',
      properties: {
        modelId: { type: 'string' },
        presetId: { type: 'string' },
        monthlyRuns: { type: 'integer', minimum: 1 },
        executionMode: { type: 'string', enum: ['standard', 'batch'] },
        pricingWindow: { type: 'string', enum: ['standard', 'peak', 'off-peak'] },
      },
      required: ['modelId'],
    },
  },
  {
    name: 'compare_plans',
    description: 'Compare active paid subscription plans against API pay-as-you-go for a preset.',
    inputSchema: {
      type: 'object',
      properties: {
        presetId: { type: 'string' },
        monthlyRuns: { type: 'integer', minimum: 1 },
        billingPeriod: { type: 'string', enum: ['monthly', 'annual'] },
      },
      required: ['presetId', 'monthlyRuns'],
    },
  },
  {
    name: 'breakeven',
    description: 'Return breakeven runs/month and verdict for one plan, preset, and monthly usage.',
    inputSchema: {
      type: 'object',
      properties: {
        planId: { type: 'string' },
        presetId: { type: 'string' },
        monthlyRuns: { type: 'integer', minimum: 1 },
        billingPeriod: { type: 'string', enum: ['monthly', 'annual'] },
      },
      required: ['planId', 'presetId', 'monthlyRuns'],
    },
  },
  {
    name: 'solve_workload',
    description: 'Solve constrained model selection for a workload (cost/quality/composite).',
    inputSchema: {
      type: 'object',
      properties: {
        presetId: { type: 'string' },
        monthlyRuns: { type: 'integer', minimum: 1 },
        objective: { type: 'string', enum: ['min-cost', 'max-quality', 'composite'] },
        maxMonthlyBudgetUsd: { type: 'number', minimum: 0 },
        minScore: { type: 'number', minimum: 0, maximum: 100 },
        directBenchmarkOnly: { type: 'boolean' },
      },
      required: ['presetId', 'monthlyRuns'],
    },
  },
  {
    name: 'get_changes',
    description: 'Return recent pricing/catalog change briefings.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'integer', minimum: 1, maximum: 50 } },
    },
  },
] as const;

type ToolArgs = Record<string, unknown>;

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function callTool(name: string, args: ToolArgs): unknown {
  const data = loadData();
  const findPreset = (id: string): TaskPreset =>
    data.presets.find((p) => p.id === id) ?? data.presets[0];

  if (name === 'search_models') {
    const query = asString(args.query).trim().toLowerCase();
    const provider = asString(args.provider).trim().toLowerCase();
    const modality = asString(args.modality);
    const limit = Math.min(50, Math.max(1, Math.round(asNumber(args.limit) ?? 10)));
    const items = data.models
      .filter((m) => (m.status as string) !== 'retired')
      .filter((m) => !provider || m.provider.toLowerCase() === provider)
      .filter((m) => !modality || m.modality === modality)
      .filter(
        (m) =>
          !query ||
          [m.id, m.apiModelId, m.name, m.provider, m.summary].join(' ').toLowerCase().includes(query)
      )
      .slice(0, limit)
      .map((m) => ({
        id: m.id,
        name: m.name,
        provider: m.provider,
        modality: m.modality,
        status: m.status,
        inputPer1M: m.officialPricing.inputPer1M,
        outputPer1M: m.officialPricing.outputPer1M,
        provenanceTier: m.pricingProvenance.tier,
        verifiedAt: m.pricingProvenance.verifiedAt,
      }));
    return { count: items.length, items };
  }

  if (name === 'get_task_cost') {
    const modelId = asString(args.modelId);
    const model = data.models.find((m) => m.id === modelId);
    if (!model) return { error: `Model not found: ${modelId}` };
    const preset = findPreset(asString(args.presetId, 'coding'));
    const monthlyRuns = asNumber(args.monthlyRuns);
    const options = {
      executionMode: (asString(args.executionMode, 'standard') === 'batch' ? 'batch' : 'standard') as 'standard' | 'batch',
      pricingWindow: (asString(args.pricingWindow, 'standard') as 'standard' | 'peak' | 'off-peak'),
    };
    const breakdown =
      preset.modality === 'text' && model.modality === 'text'
        ? valueRateBreakdownForPreset(model, preset, undefined, options)
        : null;
    const cost = breakdown
      ? breakdown.costPerTask
      : costPerTaskFromPreset(model, preset, options);
    return {
      modelId: model.id,
      name: model.name,
      presetId: preset.id,
      costPerTaskUsd: cost,
      valueScore: breakdown?.valueScore ?? null,
      performanceScore: breakdown?.performanceScore ?? null,
      costScore: breakdown?.costScore ?? null,
      monthlyApiUsd: cost !== null && monthlyRuns !== null ? cost * monthlyRuns : null,
      pricingProvenance: model.pricingProvenance,
      assumptions: {
        inputTokens: preset.inputTokens,
        cachedInputTokens: preset.cachedInputTokens,
        outputTokens: preset.outputTokens,
        turnsPerRun: preset.turnsPerRun ?? 1,
      },
    };
  }

  if (name === 'compare_plans') {
    const preset = findPreset(asString(args.presetId, 'coding'));
    const monthlyRuns = Math.max(1, Math.round(asNumber(args.monthlyRuns) ?? 300));
    const billingPeriod = asString(args.billingPeriod, 'monthly') === 'annual' ? 'annual' : 'monthly';
    const input: BreakevenInput = { preset, monthlyRuns, billingPeriod };
    const activeModels = data.models.filter((m) => m.status === 'active');
    const rows = data.plans
      .filter((p) => p.status === 'active' && p.monthlyPriceUsd > 0)
      .map((plan) => {
        const summary = summarizePlanBreakeven(activeModels, plan, input);
        return {
          planId: plan.id,
          name: plan.name,
          vendor: plan.vendor,
          monthlyPriceUsd: plan.monthlyPriceUsd,
          effectiveMonthlyPriceUsd: summary.effectiveMonthlyPriceUsd,
          cheapestIncludedModel: summary.cheapest?.modelName ?? null,
          cheapestMonthlyApiUsd: summary.cheapest?.monthlyApiUsd ?? null,
          bestDiffUsd: summary.bestDiff,
          apiCheaperCount: summary.apiCheaperCount,
          subCheaperCount: summary.subCheaperCount,
          quotaType: plan.quotaType,
        };
      });
    return { presetId: preset.id, monthlyRuns, rows };
  }

  if (name === 'breakeven') {
    const planId = asString(args.planId);
    const plan = data.plans.find((p) => p.id === planId);
    if (!plan) return { error: `Plan not found: ${planId}` };
    const preset = findPreset(asString(args.presetId, 'coding'));
    const monthlyRuns = Math.max(1, Math.round(asNumber(args.monthlyRuns) ?? 300));
    const billingPeriod = asString(args.billingPeriod, 'monthly') === 'annual' ? 'annual' : 'monthly';
    const input: BreakevenInput = { preset, monthlyRuns, billingPeriod };
    const models = data.models.filter((m) => plan.includedModelIds.includes(m.id));
    const results = models.map((m) => breakevenForPlan(m, plan, input));
    return {
      planId: plan.id,
      name: plan.name,
      presetId: preset.id,
      monthlyRuns,
      includedModels: results.map((r) => ({
        planId: r.planId,
        effectiveMonthlyPlanUsd: r.effectiveMonthlyPlanUsd,
        breakevenRunsPerMonth: r.breakevenRunsPerMonth,
        costVerdict: r.costVerdict,
        quotaWarningType: r.quotaWarningType,
        effectiveMonthlyCapacity: r.effectiveMonthlyCapacity,
        bindingWindow: r.bindingWindow,
        rankability: r.rankability,
      })),
    };
  }

  if (name === 'solve_workload') {
    const preset = findPreset(asString(args.presetId, 'coding'));
    const monthlyRuns = Math.max(1, Math.round(asNumber(args.monthlyRuns) ?? 300));
    const objective = asString(args.objective, 'composite');
    const query: OptimizerQuery = {
      presetId: preset.id,
      inputTokens: preset.inputTokens,
      cachedInputTokens: preset.cachedInputTokens,
      outputTokens: preset.outputTokens,
      cacheWriteTokens: preset.cacheWriteTokens,
      turnsPerRun: preset.turnsPerRun,
      contextGrowthPerTurn: preset.contextGrowthPerTurn,
      reasoningTokenMultiplier: preset.reasoningTokenMultiplier,
      audioMinutes: preset.audioMinutes,
      imageCount: preset.imageCount,
      videoSeconds: preset.videoSeconds,
      monthlyRuns,
      useBatchDiscount: false,
      useOffPeakPricing: false,
      objective: (objective === 'min-cost' || objective === 'max-quality' ? objective : 'composite') as 'min-cost' | 'max-quality' | 'composite',
      minScore: asNumber(args.minScore),
      maxMonthlyBudgetUsd: asNumber(args.maxMonthlyBudgetUsd),
      directBenchmarkOnly: args.directBenchmarkOnly === true,
      performanceWeight: 0.65,
      costWeight: 0.35,
    };
    const activeModels = data.models.filter((m) => m.status === 'active') as unknown as OptimizerModelInput[];
    const activePlans = data.plans.filter((p) => p.status === 'active' && p.monthlyPriceUsd > 0) as unknown as OptimizerPlanInput[];
    const result = solveWorkload(activeModels, activePlans, [preset] as never, query);
    return {
      presetId: preset.id,
      objective: query.objective,
      feasibleCount: result.feasible.length,
      excludedCount: result.excluded.length,
      recommended: result.recommended
        ? {
            modelId: result.recommended.model.id,
            name: result.recommended.model.name,
            provider: result.recommended.model.provider,
            costPerTaskUsd: result.recommended.costPerTaskUsd,
            monthlyApiUsd: result.recommended.monthlyApiUsd,
            benchmarkScore: result.recommended.benchmarkScore,
          }
        : null,
      feasibleTop: result.feasible.slice(0, 5).map((f) => ({
        modelId: f.model.id,
        name: f.model.name,
        monthlyApiUsd: f.monthlyApiUsd,
      })),
    };
  }

  if (name === 'get_changes') {
    const limit = Math.min(50, Math.max(1, Math.round(asNumber(args.limit) ?? 10)));
    return {
      count: Math.min(limit, data.briefings.length),
      changes: [...data.briefings]
        .sort((a, b) => b.detectedAt.localeCompare(a.detectedAt))
        .slice(0, limit)
        .map((b) => ({
          id: b.id,
          date: b.date,
          type: b.type,
          severity: b.severity,
          title: b.title,
          summary: b.summary,
          relatedModelIds: b.relatedModelIds,
          relatedPlanIds: b.relatedPlanIds,
          sourceUrls: b.sourceUrls,
        })),
    };
  }

  return { error: `Unknown tool: ${name}` };
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: { name?: string; arguments?: ToolArgs };
}

function send(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function handleRequest(req: JsonRpcRequest): void {
  const id = req.id ?? null;
  const method = req.method ?? '';
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'value-rate-ai', version: '1.0.0' },
      },
    });
    return;
  }
  if (method.startsWith('notifications/')) {
    return;
  }
  if (method === 'ping') {
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    return;
  }
  if (method === 'tools/call') {
    const name = req.params?.name ?? '';
    const args = req.params?.arguments ?? {};
    try {
      const payload = callTool(name, args);
      send({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
        },
      });
    } catch (error) {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
        },
      });
    }
    return;
  }
  if (id !== null) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

function startServer(): void {
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed) as JsonRpcRequest;
      handleRequest(parsed);
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    }
  });
}

export { TOOLS, callTool, handleRequest, startServer };

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  startServer();
}
