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

const PRESET_ID_DESCRIPTION =
  'Task preset id: coding, summarize, reasoning, chat, audio-transcription, image-generation, or video-generation. ' +
  'Defaults to "coding" when omitted; an unknown id returns an UNKNOWN_PRESET error (Wave 1 contract, no silent fallback).';
const PRESET_MONTHLY_RUNS_DESCRIPTION =
  'Monthly run count used for subscription vs API comparison. Defaults to 300 when omitted; values below 1 (negative/zero) are rejected with INVALID_ARGUMENT (Wave 1 contract).';
const BILLING_PERIOD_DESCRIPTION =
  'Billing period for subscription effective monthly price: "monthly" (default) or "annual" (annual commitment paid monthly).';

const TOOLS = [
  {
    name: 'search_models',
    description:
      'Search verified non-retired AI models (includes active and caution statuses; excludes retired). ' +
      'Filters combine with AND. Returns { count, items } in catalog order where count is the number of returned items after limit (not total matches).',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            'Case-insensitive substring matched against model id, apiModelId, name, provider, and summary. Omit or pass "" to match all non-retired models.',
        },
        provider: {
          type: 'string',
          description:
            'Case-insensitive EXACT match on full provider display name (whitespace trimmed), not a substring — e.g. "Google DeepMind" (not "google"), "Meta AI" (not "meta"), "OpenAI", "Anthropic", "Z.ai", "xAI". Use query for partial provider names.',
        },
        modality: {
          type: 'string',
          enum: ['text', 'audio', 'image', 'video'],
          description: 'Exact model modality filter: text, audio, image, or video. Omit to include all modalities.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          default: 10,
          description: 'Maximum items to return (clamped to 1–50). Defaults to 10.',
        },
      },
    },
  },
  {
    name: 'get_task_cost',
    description:
      'Compute cost per task (costPerTaskUsd) and ValueRate breakdown for one model and task preset. ' +
      'valueScore/performanceScore/costScore are null for non-text model/preset combinations; costPerTaskUsd is null when required pricing rates are undisclosed.',
    inputSchema: {
      type: 'object',
      properties: {
        modelId: {
          type: 'string',
          description:
            'Case-sensitive exact internal catalog model id from search_models (items[].id, e.g. "gemini-3.5-flash-lite") — NOT apiModelId (upstream API slug). Returns { error } if no model has this id.',
        },
        presetId: {
          type: 'string',
          default: 'coding',
          description: PRESET_ID_DESCRIPTION,
        },
        monthlyRuns: {
          type: 'integer',
          minimum: 1,
          description:
            'Optional monthly run count used ONLY to compute monthlyApiUsd = costPerTaskUsd × monthlyRuns. Unlike compare_plans/breakeven, there is no numeric default: omitting it returns monthlyApiUsd: null and does not affect costPerTaskUsd.',
        },
        executionMode: {
          type: 'string',
          enum: ['standard', 'batch'],
          default: 'standard',
          description:
            '"standard" (default) uses standard token rates. "batch" applies the model\'s published batchDiscountPercent when disclosed (>0); if undisclosed, standard rates are used. Batch discount is not stacked on off-peak pricing.',
        },
        pricingWindow: {
          type: 'string',
          enum: ['standard', 'peak', 'off-peak'],
          default: 'standard',
          description:
            'Pricing window: "standard" (default), "peak", or "off-peak". "off-peak" applies off-peak rates only when published for the model; batch discount is skipped when off-peak applies.',
        },
      },
      required: ['modelId'],
    },
  },
  {
    name: 'compare_plans',
    description:
      'Compare active paid subscription plans (status="active" and monthlyPriceUsd > 0) against API pay-as-you-go using active models. ' +
      'All arguments are optional. Returns { presetId, monthlyRuns, rows }; bestDiffUsd = plan effective monthly price − cheapest included-model monthly API cost, so bestDiffUsd > 0 means API is cheaper, < 0 means subscription is cheaper, and null means no comparable priced model.',
    inputSchema: {
      type: 'object',
      properties: {
        presetId: {
          type: 'string',
          default: 'coding',
          description: PRESET_ID_DESCRIPTION,
        },
        monthlyRuns: {
          type: 'integer',
          minimum: 1,
          default: 300,
          description: PRESET_MONTHLY_RUNS_DESCRIPTION,
        },
        billingPeriod: {
          type: 'string',
          enum: ['monthly', 'annual'],
          default: 'monthly',
          description: BILLING_PERIOD_DESCRIPTION,
        },
      },
    },
  },
  {
    name: 'breakeven',
    description:
      'Return breakeven runs/month and cost verdict for one subscription plan across the models listed in its includedModelIds (may be empty for plans without enumerated included models). ' +
      'Returns { planId, name, presetId, monthlyRuns, includedModels } or { error } when planId is unknown.',
    inputSchema: {
      type: 'object',
      properties: {
        planId: {
          type: 'string',
          description:
            'Case-sensitive exact plan id from compare_plans (rows[].planId, e.g. "chatgpt-plus"). Only required argument.',
        },
        presetId: {
          type: 'string',
          default: 'coding',
          description: PRESET_ID_DESCRIPTION,
        },
        monthlyRuns: {
          type: 'integer',
          minimum: 1,
          default: 300,
          description: PRESET_MONTHLY_RUNS_DESCRIPTION,
        },
        billingPeriod: {
          type: 'string',
          enum: ['monthly', 'annual'],
          default: 'monthly',
          description: BILLING_PERIOD_DESCRIPTION,
        },
      },
      required: ['planId'],
    },
  },
  {
    name: 'solve_workload',
    description:
      'Solve constrained model selection for a workload (min-cost, max-quality, or composite). ' +
      'Considers status="active" models only and standard API pricing (batch/off-peak discounts disabled; composite weights fixed at 0.65 performance / 0.35 cost). ' +
      'Returns { presetId, objective, feasibleCount, excludedCount, recommended, feasibleTop } where feasibleTop holds at most the top 5 feasible candidates, not all of them.',
    inputSchema: {
      type: 'object',
      properties: {
        presetId: {
          type: 'string',
          default: 'coding',
          description: PRESET_ID_DESCRIPTION,
        },
        monthlyRuns: {
          type: 'integer',
          minimum: 1,
          default: 300,
          description: PRESET_MONTHLY_RUNS_DESCRIPTION,
        },
        objective: {
          type: 'string',
          enum: ['min-cost', 'max-quality', 'composite'],
          default: 'composite',
          description:
            'Ranking objective for feasible candidates (does NOT relax minScore/budget filters): "min-cost" ranks by lowest monthlyApiUsd, "max-quality" by highest benchmarkScore, and "composite" (default) by compositeScore. Non-text presets always rank by monthlyApiUsd.',
        },
        maxMonthlyBudgetUsd: {
          type: 'number',
          minimum: 0,
          description: 'Optional hard filter: exclude models whose monthlyApiUsd exceeds this USD budget. Omit to disable the budget cap.',
        },
        minScore: {
          type: 'number',
          minimum: 0,
          maximum: 100,
          description: 'Optional hard filter for text presets: exclude models with benchmarkScore below this floor (0–100). Ignored for non-text presets; omit to disable.',
        },
        directBenchmarkOnly: {
          type: 'boolean',
          default: false,
          description:
            'For text presets, when true exclude models whose benchmark score comes only from general fallback rather than a preset-specific benchmark. Defaults to false.',
        },
      },
    },
  },
  {
    name: 'get_changes',
    description:
      'Return recent pricing/catalog change briefings sorted by detection timestamp (detectedAt) descending — newest detected first (not sorted by the YYYY-MM-DD date field). ' +
      'Returns { count, changes }; count is the number of returned items after limit. No cursor/offset pagination is supported, so briefings older than the newest 50 cannot be fetched.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          default: 10,
          description: 'Maximum number of briefings to return, clamped to 1–50. Defaults to 10.',
        },
      },
    },
  },
] as const;

type ToolArgs = Record<string, unknown>;

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

// Wave 1 MCP 인자 오류 계약: 모든 도구 핸들러는 아래 계약으로 입력을 검증하고
// { error: { code, message } } 구조로 실패를 반환한다(handleRequest가 isError result로 변환).
function toolError(code: string, message: string): { error: { code: string; message: string } } {
  return { error: { code, message } };
}

function requirePreset(args: ToolArgs, fallbackId: string | null): TaskPreset | { error: { code: string; message: string } } {
  const data = loadData();
  const raw = args.presetId;
  if (raw === undefined || raw === null || raw === '') {
    const preset = data.presets.find((p) => p.id === fallbackId) ?? data.presets[0];
    return preset;
  }
  if (typeof raw !== 'string') {
    return toolError('INVALID_ARGUMENT', `presetId must be a string, got ${typeof raw}`);
  }
  const preset = data.presets.find((p) => p.id === raw);
  if (!preset) {
    return toolError('UNKNOWN_PRESET', `Unknown presetId: ${raw}. Valid: ${data.presets.map((p) => p.id).join(', ')}`);
  }
  return preset;
}

function requireEnum(args: ToolArgs, key: string, values: readonly string[], fallback: string): string | { error: { code: string; message: string } } {
  const raw = args[key];
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw !== 'string') {
    return toolError('INVALID_ARGUMENT', `${key} must be a string, got ${typeof raw}`);
  }
  if (!values.includes(raw)) {
    return toolError('INVALID_ENUM', `Unknown ${key}: ${raw}. Valid: ${values.join(', ')}`);
  }
  return raw;
}

function requireMonthlyRuns(args: ToolArgs, fallback: number): number | { error: { code: string; message: string } };
function requireMonthlyRuns(args: ToolArgs, fallback: null): number | null | { error: { code: string; message: string } };
function requireMonthlyRuns(args: ToolArgs, fallback: number | null): number | null | { error: { code: string; message: string } } {
  const raw = args.monthlyRuns;
  if (raw === undefined || raw === null || raw === '') {
    return fallback === null ? null : Math.max(1, Math.round(fallback));
  }
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return toolError('INVALID_ARGUMENT', `monthlyRuns must be a finite number, got ${String(raw)}`);
  }
  if (raw < 1) {
    return toolError('INVALID_ARGUMENT', `monthlyRuns must be >= 1 (minimum 1), got ${raw}`);
  }
  return Math.max(1, Math.round(raw));
}

function requireNonNegNumber(args: ToolArgs, key: string): number | null | { error: { code: string; message: string } } {
  const raw = args[key];
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return toolError('INVALID_ARGUMENT', `${key} must be a finite number, got ${String(raw)}`);
  }
  if (raw < 0) {
    return toolError('INVALID_ARGUMENT', `${key} must be >= 0, got ${raw}`);
  }
  return raw;
}

function requireBoundedNumber(args: ToolArgs, key: string, min: number, max: number | null): number | null | { error: { code: string; message: string } } {
  const raw = args[key];
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return toolError('INVALID_ARGUMENT', `${key} must be a finite number, got ${String(raw)}`);
  }
  if (raw < min) {
    return toolError('INVALID_ARGUMENT', `${key} must be >= ${min}, got ${raw}`);
  }
  if (max !== null && raw > max) {
    return toolError('INVALID_ARGUMENT', `${key} must be <= ${max}, got ${raw}`);
  }
  return raw;
}

function requireClampedLimit(args: ToolArgs, fallback: number): number | { error: { code: string; message: string } } {
  const raw = args.limit;
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return toolError('INVALID_ARGUMENT', `limit must be a finite number, got ${String(raw)}`);
  }
  if (!Number.isInteger(raw)) {
    return toolError('INVALID_ARGUMENT', `limit must be an integer, got ${raw}`);
  }
  if (raw < 1) {
    return toolError('INVALID_ARGUMENT', `limit must be >= 1 (minimum 1), got ${raw}`);
  }
  // 문서화된 예외: maximum 50 초과는 오류 없이 50으로 clamp(도구 설명 "clamped to 1–50" 유지)
  return Math.min(50, raw);
}

function requireBoolean(args: ToolArgs, key: string): boolean | { error: { code: string; message: string } } {
  const raw = args[key];
  if (raw === undefined || raw === null || raw === '') return false;
  if (typeof raw !== 'boolean') {
    return toolError('INVALID_ARGUMENT', `${key} must be a boolean, got ${typeof raw}`);
  }
  return raw;
}

function callTool(name: string, args: ToolArgs): unknown {
  const data = loadData();

  if (name === 'search_models') {
    for (const key of ['query', 'provider'] as const) {
      if (args[key] !== undefined && args[key] !== null && typeof args[key] !== 'string') {
        return toolError('INVALID_ARGUMENT', `${key} must be a string, got ${typeof args[key]}`);
      }
    }
    const modalityRes = requireEnum(args, 'modality', ['text', 'audio', 'image', 'video'], '');
    if (typeof modalityRes === 'object' && 'error' in modalityRes) return modalityRes;
    const query = asString(args.query).trim().toLowerCase();
    const provider = asString(args.provider).trim().toLowerCase();
    const modality = modalityRes as string;
    const limitRes = requireClampedLimit(args, 10);
    if (typeof limitRes === 'object' && 'error' in limitRes) return limitRes;
    const limit = limitRes as number;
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
    if (typeof args.modelId !== 'string' || args.modelId === '') {
      return toolError('INVALID_ARGUMENT', 'modelId is required and must be a non-empty string');
    }
    const model = data.models.find((m) => m.id === modelId);
    if (!model) return toolError('NOT_FOUND', `Model not found: ${modelId}`);
    const presetRes = requirePreset(args, 'coding');
    if ('error' in presetRes) return presetRes;
    const preset = presetRes as TaskPreset;
    const monthlyRunsRes = requireMonthlyRuns(args, null);
    if (monthlyRunsRes && typeof monthlyRunsRes === 'object' && 'error' in monthlyRunsRes) return monthlyRunsRes;
    const monthlyRuns = monthlyRunsRes as number | null;
    const executionModeRes = requireEnum(args, 'executionMode', ['standard', 'batch'], 'standard');
    if (typeof executionModeRes === 'object' && 'error' in executionModeRes) return executionModeRes;
    const pricingWindowRes = requireEnum(args, 'pricingWindow', ['standard', 'peak', 'off-peak'], 'standard');
    if (typeof pricingWindowRes === 'object' && 'error' in pricingWindowRes) return pricingWindowRes;
    const options = {
      executionMode: ((executionModeRes as string) === 'batch' ? 'batch' : 'standard') as 'standard' | 'batch',
      pricingWindow: pricingWindowRes as 'standard' | 'peak' | 'off-peak',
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
    const presetRes = requirePreset(args, 'coding');
    if ('error' in presetRes) return presetRes;
    const preset = presetRes as TaskPreset;
    const monthlyRunsRes = requireMonthlyRuns(args, 300);
    if (typeof monthlyRunsRes === 'object' && 'error' in monthlyRunsRes) return monthlyRunsRes;
    const monthlyRuns = monthlyRunsRes as number;
    const billingRes = requireEnum(args, 'billingPeriod', ['monthly', 'annual'], 'monthly');
    if (typeof billingRes === 'object' && 'error' in billingRes) return billingRes;
    const billingPeriod = (billingRes as string) === 'annual' ? 'annual' : 'monthly';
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
    if (typeof args.planId !== 'string' || args.planId === '') {
      return toolError('INVALID_ARGUMENT', 'planId is required and must be a non-empty string');
    }
    const plan = data.plans.find((p) => p.id === planId);
    if (!plan) return toolError('NOT_FOUND', `Plan not found: ${planId}`);
    const presetRes = requirePreset(args, 'coding');
    if ('error' in presetRes) return presetRes;
    const preset = presetRes as TaskPreset;
    const monthlyRunsRes = requireMonthlyRuns(args, 300);
    if (typeof monthlyRunsRes === 'object' && 'error' in monthlyRunsRes) return monthlyRunsRes;
    const monthlyRuns = monthlyRunsRes as number;
    const billingRes = requireEnum(args, 'billingPeriod', ['monthly', 'annual'], 'monthly');
    if (typeof billingRes === 'object' && 'error' in billingRes) return billingRes;
    const billingPeriod = (billingRes as string) === 'annual' ? 'annual' : 'monthly';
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
    const presetRes = requirePreset(args, 'coding');
    if ('error' in presetRes) return presetRes;
    const preset = presetRes as TaskPreset;
    const monthlyRunsRes = requireMonthlyRuns(args, 300);
    if (typeof monthlyRunsRes === 'object' && 'error' in monthlyRunsRes) return monthlyRunsRes;
    const monthlyRuns = (monthlyRunsRes ?? 300) as number;
    const objectiveRes = requireEnum(args, 'objective', ['min-cost', 'max-quality', 'composite'], 'composite');
    if (typeof objectiveRes === 'object' && 'error' in objectiveRes) return objectiveRes;
    const objective = objectiveRes as string;
    const minScoreRes = requireBoundedNumber(args, 'minScore', 0, 100);
    if (minScoreRes !== null && typeof minScoreRes === 'object' && 'error' in minScoreRes) return minScoreRes;
    const budgetRes = requireNonNegNumber(args, 'maxMonthlyBudgetUsd');
    if (budgetRes !== null && typeof budgetRes === 'object' && 'error' in budgetRes) return budgetRes;
    const directRes = requireBoolean(args, 'directBenchmarkOnly');
    if (typeof directRes === 'object' && 'error' in directRes) return directRes;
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
      minScore: minScoreRes as number | null,
      maxMonthlyBudgetUsd: budgetRes as number | null,
      directBenchmarkOnly: directRes as boolean,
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
    const limitRes = requireClampedLimit(args, 10);
    if (typeof limitRes === 'object' && 'error' in limitRes) return limitRes;
    const limit = limitRes as number;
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

  return toolError('UNKNOWN_TOOL', `Unknown tool: ${name}`);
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
      const isToolError =
        typeof payload === 'object' &&
        payload !== null &&
        !Array.isArray(payload) &&
        typeof (payload as { error?: unknown }).error === 'object' &&
        (payload as { error?: { code?: unknown } }).error !== null;
      send({
        jsonrpc: '2.0',
        id,
        result: {
          ...(isToolError ? { isError: true } : {}),
          content: [{ type: 'text', text: JSON.stringify(payload) }],
        },
      });
    } catch (error) {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                error: {
                  code: 'INTERNAL_ERROR',
                  message: error instanceof Error ? error.message : String(error),
                },
              }),
            },
          ],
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
