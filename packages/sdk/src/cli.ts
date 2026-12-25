#!/usr/bin/env node
/**
 * value-rate CLI — Zero-dependency command-line interface for ValueRate AI.
 *
 * Subcommands:
 *   optimize   Solve custom workload constraints and rank feasible models
 *   breakeven  Compare subscription plan vs API pay-as-you-go breakeven
 *   route      Generate deterministic single or two-tier routing policies
 *   drift      Evaluate structured pricing drift feeds against policy thresholds
 */

import { readFileSync } from 'node:fs';
import process from 'node:process';
import {
  breakevenForPlan,
  buildRoutingPolicy,
  createDefaultOptimizerQuery,
  estimateModelApi,
  evaluateDriftPolicy,
  evaluateTwoTierRouting,
  loadChangesFeed,
  loadSnapshot,
  serializeRoutingPolicy,
  solveWorkload,
  summarizePlanBreakeven,
  type BillingCycle,
  type DriftPolicyThresholds,
  type OptimizationObjective,
  type OptimizerPresetInput,
  type OptimizerQuery,
  type RouterExportFormat,
  type SnapshotLoaderOptions,
  type TaskPreset,
} from './index.js';

export const CLI_VERSION = '1.0.0';

export const EXIT_OK = 0;
export const EXIT_USAGE_ERROR = 1;
export const EXIT_THRESHOLD_VIOLATION = 2;

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  readStdin?: () => Promise<string>;
}

interface ParsedArgs {
  positionals: string[];
  flags: Map<string, string[]>;
}

function parseArgv(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string[]>();

  const pushFlag = (key: string, value: string) => {
    const existing = flags.get(key);
    if (existing) {
      existing.push(value);
    } else {
      flags.set(key, [value]);
    }
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        pushFlag(token.slice(2, eqIdx), token.slice(eqIdx + 1));
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          pushFlag(key, next);
          i++;
        } else {
          pushFlag(key, 'true');
        }
      }
    } else if (token === '-h') {
      pushFlag('help', 'true');
    } else if (token === '-v') {
      pushFlag('version', 'true');
    } else {
      positionals.push(token);
    }
  }

  return { positionals, flags };
}

function getStringFlag(flags: Map<string, string[]>, key: string): string | undefined {
  const vals = flags.get(key);
  return vals && vals.length > 0 ? vals[vals.length - 1] : undefined;
}

function getListFlag(flags: Map<string, string[]>, key: string): string[] {
  const vals = flags.get(key) ?? [];
  return vals
    .flatMap((v) => v.split(','))
    .map((s) => s.trim())
    .filter(Boolean);
}

function getBoolFlag(flags: Map<string, string[]>, key: string): boolean {
  const val = getStringFlag(flags, key);
  if (val === undefined) return false;
  return val !== 'false' && val !== '0';
}

function getNumberFlag(flags: Map<string, string[]>, key: string): number | undefined {
  const raw = getStringFlag(flags, key);
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid numeric value for --${key}: "${raw}"`);
  }
  return parsed;
}

async function defaultReadStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString('utf-8');
}

async function readJsonInput(
  flags: Map<string, string[]>,
  readStdin: () => Promise<string>
): Promise<Record<string, unknown>> {
  const filePath = getStringFlag(flags, 'workload') ?? getStringFlag(flags, 'file');
  if (filePath) {
    return JSON.parse(readFileSync(filePath, 'utf-8')) as Record<string, unknown>;
  }
  const inline = getStringFlag(flags, 'input') ?? getStringFlag(flags, 'json');
  if (inline) {
    return JSON.parse(inline) as Record<string, unknown>;
  }
  const stdinText = (await readStdin()).trim();
  if (stdinText.length > 0) {
    return JSON.parse(stdinText) as Record<string, unknown>;
  }
  return {};
}

function buildSnapshotOptions(flags: Map<string, string[]>): SnapshotLoaderOptions {
  return {
    baseUrl: getStringFlag(flags, 'base-url'),
    snapshotDir: getStringFlag(flags, 'snapshot-dir'),
    modelsPath: getStringFlag(flags, 'models'),
    plansPath: getStringFlag(flags, 'plans'),
    presetsPath: getStringFlag(flags, 'presets'),
    cacheDir: getStringFlag(flags, 'cache-dir'),
    bypassCache: getBoolFlag(flags, 'no-cache'),
  };
}

function buildOptimizerQueryFromInput(
  raw: Record<string, unknown>,
  flags: Map<string, string[]>,
  presets: ReadonlyArray<TaskPreset & OptimizerPresetInput>
): OptimizerQuery {
  const presetId =
    getStringFlag(flags, 'preset') ??
    (typeof raw.presetId === 'string' ? raw.presetId : presets[0]?.id ?? 'coding');
  const preset = presets.find((p) => p.id === presetId) ?? presets[0];
  if (!preset) {
    throw new Error(`No task presets available (requested presetId="${presetId}")`);
  }

  const defaults = createDefaultOptimizerQuery(preset);

  const num = (flagKey: string, jsonKey: string, fallback: number): number => {
    const f = getNumberFlag(flags, flagKey);
    if (f !== undefined) return f;
    const j = raw[jsonKey];
    if (typeof j === 'number' && Number.isFinite(j)) return j;
    return fallback;
  };

  const nullableNum = (flagKey: string, jsonKey: string, fallback: number | null): number | null => {
    const f = getNumberFlag(flags, flagKey);
    if (f !== undefined) return f;
    const j = raw[jsonKey];
    if (j === null) return null;
    if (typeof j === 'number' && Number.isFinite(j)) return j;
    return fallback;
  };

  const objectiveRaw =
    getStringFlag(flags, 'objective') ??
    (typeof raw.objective === 'string' ? raw.objective : defaults.objective);
  if (objectiveRaw !== 'min-cost' && objectiveRaw !== 'max-quality' && objectiveRaw !== 'composite') {
    throw new Error(`Invalid objective "${objectiveRaw}" (expected min-cost | max-quality | composite)`);
  }

  return {
    presetId: preset.id,
    inputTokens: num('input-tokens', 'inputTokens', defaults.inputTokens),
    cachedInputTokens: num('cached-input-tokens', 'cachedInputTokens', defaults.cachedInputTokens),
    outputTokens: num('output-tokens', 'outputTokens', defaults.outputTokens),
    audioMinutes: nullableNum('audio-minutes', 'audioMinutes', defaults.audioMinutes ?? null),
    imageCount: nullableNum('image-count', 'imageCount', defaults.imageCount ?? null),
    videoSeconds: nullableNum('video-seconds', 'videoSeconds', defaults.videoSeconds ?? null),
    monthlyRuns: num('monthly-runs', 'monthlyRuns', defaults.monthlyRuns),
    useBatchDiscount:
      flags.has('batch')
        ? getBoolFlag(flags, 'batch')
        : typeof raw.useBatchDiscount === 'boolean'
          ? raw.useBatchDiscount
          : defaults.useBatchDiscount,
    objective: objectiveRaw as OptimizationObjective,
    minScore: nullableNum('min-score', 'minScore', defaults.minScore),
    maxMonthlyBudgetUsd: nullableNum(
      'max-budget',
      'maxMonthlyBudgetUsd',
      defaults.maxMonthlyBudgetUsd
    ),
    directBenchmarkOnly:
      flags.has('direct-benchmark-only')
        ? getBoolFlag(flags, 'direct-benchmark-only')
        : typeof raw.directBenchmarkOnly === 'boolean'
          ? raw.directBenchmarkOnly
          : defaults.directBenchmarkOnly,
    performanceWeight:
      getNumberFlag(flags, 'perf-weight') ??
      (typeof raw.performanceWeight === 'number' ? raw.performanceWeight : undefined),
    costWeight:
      getNumberFlag(flags, 'cost-weight') ??
      (typeof raw.costWeight === 'number' ? raw.costWeight : undefined),
  };
}

function formatHelp(): string {
  return [
    `value-rate v${CLI_VERSION} — Zero-dependency AI cost optimization & drift governance CLI`,
    '',
    'Usage:',
    '  value-rate <command> [options]',
    '',
    'Commands:',
    '  optimize   Solve workload constraints and rank feasible models',
    '  breakeven  Compare subscription plan vs API pay-as-you-go breakeven',
    '  route      Generate single or two-tier routing policy JSON/YAML',
    '  drift      Evaluate structured pricing drift feeds against thresholds',
    '',
    'Common snapshot options:',
    '  --snapshot-dir <dir>   Read local models.json, plans.json, presets.json offline',
    '  --base-url <url>       Remote ValueRate static API base URL',
    '  --cache-dir <dir>      Optional disk cache directory',
    '  --no-cache             Bypass memory and disk cache',
    '',
    'Exit codes:',
    '  0  Success (constraints / policy thresholds satisfied)',
    '  1  Invalid arguments or runtime error',
    '  2  Threshold or constraint violation (infeasible workload, budget exceeded, or drift alert)',
    '',
  ].join('\n');
}

export async function runCli(
  argv: string[],
  io: CliIo = {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    readStdin: defaultReadStdin,
  }
): Promise<number> {
  const { positionals, flags } = parseArgv(argv);
  const command = positionals[0];
  const readStdin = io.readStdin ?? defaultReadStdin;

  if (getBoolFlag(flags, 'version')) {
    io.stdout(`${CLI_VERSION}\n`);
    return EXIT_OK;
  }

  if (!command || command === 'help' || getBoolFlag(flags, 'help')) {
    io.stdout(formatHelp());
    return EXIT_OK;
  }

  try {
    if (command === 'optimize') {
      const raw = await readJsonInput(flags, readStdin);
      const snapshot = await loadSnapshot(buildSnapshotOptions(flags));
      const query = buildOptimizerQueryFromInput(raw, flags, snapshot.presets);
      const result = solveWorkload(snapshot.models, snapshot.plans, snapshot.presets, query);
      const topLimit = getNumberFlag(flags, 'top');
      const feasible = topLimit && topLimit > 0 ? result.feasible.slice(0, topLimit) : result.feasible;
      const routingPolicy = result.recommended
        ? buildRoutingPolicy({
            query,
            mode: 'single',
            singleCandidate: result.recommended,
          })
        : null;
      const paretoFrontier = result.feasible.filter((m) => m.isPareto);

      const output = {
        ok: result.recommended !== null,
        query,
        recommended: result.recommended,
        feasibleCount: result.feasible.length,
        feasible,
        paretoFrontier,
        excludedCount: result.excluded.length,
        planComparisons: result.planComparisons,
        infeasibility: result.infeasibility,
        routingPolicy,
        snapshot: snapshot.metadata,
      };
      io.stdout(`${JSON.stringify(output, null, 2)}\n`);
      return result.recommended === null ? EXIT_THRESHOLD_VIOLATION : EXIT_OK;
    }

    if (command === 'breakeven') {
      const raw = await readJsonInput(flags, readStdin);
      const snapshot = await loadSnapshot(buildSnapshotOptions(flags));
      const presetId =
        getStringFlag(flags, 'preset') ??
        (typeof raw.presetId === 'string' ? raw.presetId : snapshot.presets[0]?.id ?? 'coding');
      const preset = snapshot.presets.find((p) => p.id === presetId);
      if (!preset) {
        throw new Error(`Unknown preset "${presetId}"`);
      }

      const monthlyRuns =
        getNumberFlag(flags, 'monthly-runs') ??
        (typeof raw.monthlyRuns === 'number' ? raw.monthlyRuns : preset.runsPerMonthHeavy);
      const billingCycleRaw =
        getStringFlag(flags, 'billing-cycle') ??
        (typeof raw.billingCycle === 'string' ? raw.billingCycle : 'monthly');
      if (billingCycleRaw !== 'monthly' && billingCycleRaw !== 'annual') {
        throw new Error(`Invalid --billing-cycle "${billingCycleRaw}" (expected monthly | annual)`);
      }
      const billingCycle: BillingCycle = billingCycleRaw;
      const useBatch =
        flags.has('batch')
          ? getBoolFlag(flags, 'batch')
          : typeof raw.useBatchDiscount === 'boolean'
            ? raw.useBatchDiscount
            : false;

      const planId =
        getStringFlag(flags, 'plan') ?? (typeof raw.planId === 'string' ? raw.planId : undefined);
      const maxMonthlyUsd =
        getNumberFlag(flags, 'max-monthly-usd') ??
        (typeof raw.maxMonthlyUsd === 'number' ? raw.maxMonthlyUsd : undefined);

      const customPreset =
        getNumberFlag(flags, 'input-tokens') !== undefined ||
        getNumberFlag(flags, 'output-tokens') !== undefined ||
        getNumberFlag(flags, 'cached-input-tokens') !== undefined
          ? {
              ...preset,
              inputTokens: getNumberFlag(flags, 'input-tokens') ?? preset.inputTokens,
              cachedInputTokens:
                getNumberFlag(flags, 'cached-input-tokens') ?? preset.cachedInputTokens,
              outputTokens: getNumberFlag(flags, 'output-tokens') ?? preset.outputTokens,
            }
          : preset;

      const breakevenInput = {
        preset: customPreset,
        monthlyRuns,
        executionMode: (useBatch ? 'batch' : 'standard') as 'standard' | 'batch',
        billingCycle,
      };

      if (planId) {
        const plan = snapshot.plans.find((p) => p.id === planId);
        if (!plan) {
          throw new Error(`Unknown plan "${planId}"`);
        }
        const modelId =
          getStringFlag(flags, 'model') ??
          (typeof raw.modelId === 'string' ? raw.modelId : undefined);
        const summary = summarizePlanBreakeven(snapshot.models, plan, breakevenInput);
        const targetModel = modelId
          ? snapshot.models.find((m) => m.id === modelId)
          : summary.cheapest
            ? snapshot.models.find((m) => m.id === summary.cheapest!.modelId)
            : undefined;
        const breakeven = targetModel
          ? breakevenForPlan(targetModel, plan, breakevenInput)
          : null;
        const effectiveCost = Math.min(
          summary.effectiveMonthlyPriceUsd,
          summary.cheapest?.monthlyApiUsd ?? summary.effectiveMonthlyPriceUsd
        );
        const violated = maxMonthlyUsd !== undefined && effectiveCost > maxMonthlyUsd;

        io.stdout(
          `${JSON.stringify(
            {
              ok: !violated,
              planId: plan.id,
              presetId: preset.id,
              monthlyRuns,
              billingCycle,
              breakeven,
              summary,
            },
            null,
            2
          )}\n`
        );
        return violated ? EXIT_THRESHOLD_VIOLATION : EXIT_OK;
      }

      const estimates = estimateModelApi(snapshot.models, breakevenInput);
      const cheapest = estimates.find((e) => e.monthlyApiUsd !== null) ?? null;
      const violated =
        maxMonthlyUsd !== undefined &&
        (cheapest === null || (cheapest.monthlyApiUsd ?? Infinity) > maxMonthlyUsd);

      io.stdout(
        `${JSON.stringify(
          {
            ok: !violated,
            presetId: preset.id,
            monthlyRuns,
            billingCycle,
            cheapestModel: cheapest,
            estimates,
          },
          null,
          2
        )}\n`
      );
      return violated ? EXIT_THRESHOLD_VIOLATION : EXIT_OK;
    }

    if (command === 'route') {
      const raw = await readJsonInput(flags, readStdin);
      const snapshot = await loadSnapshot(buildSnapshotOptions(flags));
      const query = buildOptimizerQueryFromInput(raw, flags, snapshot.presets);
      const result = solveWorkload(snapshot.models, snapshot.plans, snapshot.presets, query);

      const mode =
        getStringFlag(flags, 'mode') ?? (typeof raw.mode === 'string' ? raw.mode : 'single');
      const format = (getStringFlag(flags, 'format') ??
        (typeof raw.format === 'string' ? raw.format : 'valuerate')) as RouterExportFormat;

      if (!result.recommended) {
        io.stdout(
          `${JSON.stringify(
            {
              ok: false,
              mode,
              policy: null,
              infeasibility: result.infeasibility,
            },
            null,
            2
          )}\n`
        );
        return EXIT_THRESHOLD_VIOLATION;
      }

      let primary = result.recommended;
      let fallback = null;
      let twoTier = null;

      if (mode === 'two-tier') {
        const primaryId =
          getStringFlag(flags, 'primary') ??
          (typeof raw.primaryModelId === 'string' ? raw.primaryModelId : undefined);
        const fallbackId =
          getStringFlag(flags, 'fallback') ??
          (typeof raw.fallbackModelId === 'string' ? raw.fallbackModelId : undefined);
        const primaryRatio =
          getNumberFlag(flags, 'primary-ratio') ??
          (typeof raw.primaryTrafficRatio === 'number' ? raw.primaryTrafficRatio : 0.8);

        const resolvedPrimary =
          (primaryId ? result.feasible.find((m) => m.model.id === primaryId) : undefined) ??
          result.feasible.find((m) => m.model.performanceTier === 'economy') ??
          result.recommended;
        const resolvedFallback =
          (fallbackId ? result.feasible.find((m) => m.model.id === fallbackId) : undefined) ??
          result.feasible.find(
            (m) => m.model.id !== resolvedPrimary.model.id && m.model.performanceTier === 'frontier'
          ) ??
          result.feasible.find((m) => m.model.id !== resolvedPrimary.model.id) ??
          null;

        if (!resolvedFallback) {
          io.stdout(
            `${JSON.stringify(
              {
                ok: false,
                mode,
                error: 'No distinct fallback model available for two-tier routing.',
                policy: null,
              },
              null,
              2
            )}\n`
          );
          return EXIT_THRESHOLD_VIOLATION;
        }

        primary = resolvedPrimary;
        fallback = resolvedFallback;
        twoTier = evaluateTwoTierRouting(snapshot.models, snapshot.plans, snapshot.presets, {
          workload: query,
          primaryModelId: primary.model.id,
          fallbackModelId: fallback.model.id,
          primaryTrafficRatio: primaryRatio,
        });
      }

      const policy =
        mode === 'two-tier'
          ? buildRoutingPolicy({
              query,
              mode: 'two-tier',
              twoTierResult: twoTier,
            })
          : buildRoutingPolicy({
              query,
              mode: 'single',
              singleCandidate: primary,
            });

      if (!policy) {
        io.stdout(
          `${JSON.stringify(
            {
              ok: false,
              mode,
              error: 'Unable to construct routing policy from evaluated candidates.',
              policy: null,
            },
            null,
            2
          )}\n`
        );
        return EXIT_THRESHOLD_VIOLATION;
      }

      const budgetExceeded =
        query.maxMonthlyBudgetUsd !== null &&
        policy.summary.blendedMonthlyUsd > query.maxMonthlyBudgetUsd;

      if (format !== 'valuerate') {
        const artifact = serializeRoutingPolicy(policy, format);
        io.stdout(
          `${JSON.stringify(
            {
              ok: !budgetExceeded,
              format: artifact.format,
              filename: artifact.filename,
              mimeType: artifact.mimeType,
              content: artifact.content,
              policy,
            },
            null,
            2
          )}\n`
        );
      } else {
        io.stdout(
          `${JSON.stringify(
            {
              ok: !budgetExceeded,
              format: 'valuerate',
              policy,
            },
            null,
            2
          )}\n`
        );
      }

      return budgetExceeded ? EXIT_THRESHOLD_VIOLATION : EXIT_OK;
    }

    if (command === 'drift') {
      const raw = await readJsonInput(flags, readStdin);
      const feed = await loadChangesFeed({
        baseUrl: getStringFlag(flags, 'base-url'),
        changesPath:
          getStringFlag(flags, 'changes') ??
          (typeof raw.changesPath === 'string' ? raw.changesPath : undefined),
        briefingsPath:
          getStringFlag(flags, 'briefings') ??
          (typeof raw.briefingsPath === 'string' ? raw.briefingsPath : undefined),
        cacheDir: getStringFlag(flags, 'cache-dir'),
        bypassCache: getBoolFlag(flags, 'no-cache'),
      });

      const modelIds = getListFlag(flags, 'model');
      const presetIds = getListFlag(flags, 'preset');
      const policy: DriftPolicyThresholds = {
        maxPriceIncreasePercent:
          getNumberFlag(flags, 'max-price-increase-pct') ??
          (typeof raw.maxPriceIncreasePercent === 'number'
            ? raw.maxPriceIncreasePercent
            : undefined),
        maxCostDeltaPercent:
          getNumberFlag(flags, 'max-cost-delta-pct') ??
          (typeof raw.maxCostDeltaPercent === 'number' ? raw.maxCostDeltaPercent : undefined),
        failOnLeaderChange:
          flags.has('fail-on-leader-change')
            ? getBoolFlag(flags, 'fail-on-leader-change')
            : typeof raw.failOnLeaderChange === 'boolean'
              ? raw.failOnLeaderChange
              : false,
        modelIds:
          modelIds.length > 0
            ? modelIds
            : Array.isArray(raw.modelIds)
              ? (raw.modelIds as string[])
              : undefined,
        presetIds:
          presetIds.length > 0
            ? presetIds
            : Array.isArray(raw.presetIds)
              ? (raw.presetIds as string[])
              : undefined,
        since:
          getStringFlag(flags, 'since') ??
          (typeof raw.since === 'string' ? raw.since : undefined),
      };

      const evaluation = evaluateDriftPolicy(feed.changes, policy);
      io.stdout(
        `${JSON.stringify(
          {
            ok: evaluation.ok,
            latestVerifiedAt: feed.latestVerifiedAt,
            checkedCount: evaluation.checkedCount,
            violationCount: evaluation.violationCount,
            violations: evaluation.violations,
            changes: evaluation.matchedChanges,
          },
          null,
          2
        )}\n`
      );
      return evaluation.ok ? EXIT_OK : EXIT_THRESHOLD_VIOLATION;
    }

    io.stderr(`Unknown command: "${command}"\n\n${formatHelp()}`);
    return EXIT_USAGE_ERROR;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    io.stderr(`${JSON.stringify({ ok: false, error: message })}\n`);
    return EXIT_USAGE_ERROR;
  }
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  typeof process.argv[1] === 'string' &&
  (process.argv[1].endsWith('/cli.js') ||
    process.argv[1].endsWith('\\cli.js') ||
    process.argv[1].endsWith('/cli.ts') ||
    process.argv[1].endsWith('\\cli.ts') ||
    process.argv[1].endsWith('/value-rate') ||
    process.argv[1].endsWith('\\value-rate'));

if (isDirectExecution) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
