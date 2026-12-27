import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { z } from 'zod';
import { callTool, TOOLS } from '../packages/mcp/src/index.ts';
import { loadAndValidateDatasets } from './validate-data.ts';

const execFileAsync = promisify(execFile);
const ROOT = resolve(import.meta.dirname, '..');
const DEFAULT_DATASET_PATH = resolve(ROOT, 'evals/agent-failures.jsonl');
const DAY_MS = 24 * 60 * 60 * 1000;

const CandidateSchema = z.object({
  text: z.string().optional(),
  command: z.string().optional(),
  toolCall: z
    .object({
      name: z.string(),
      arguments: z.record(z.string(), z.unknown()),
    })
    .optional(),
});

const regexFlagsSchema = z
  .string()
  .regex(/^[imsuy]*$/, 'regex flags must be a subset of imsuy (stateless)')
  .optional();

const CheckSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('text_regex'),
    source: z.enum(['candidate', 'repo']),
    target: z.enum(['text', 'command']).optional(),
    path: z.string().optional(),
    pattern: z.string().min(1),
    flags: regexFlagsSchema,
    mustMatch: z.boolean(),
  }),
  z.object({
    kind: z.literal('workflow_step_block'),
    source: z.enum(['candidate', 'repo']),
    path: z.string().optional(),
    stepName: z.string().min(1),
    pattern: z.string().min(1),
    flags: regexFlagsSchema,
    mustMatch: z.boolean(),
  }),
  z.object({
    kind: z.literal('step_if_contexts'),
    source: z.enum(['candidate', 'repo']),
    path: z.string().optional(),
    forbidSecrets: z.boolean().optional(),
    mustReferenceEnv: z.string().min(1).optional(),
    requireEnvSecretMapping: z.string().min(1).optional(),
  }),
  z.object({
    kind: z.literal('module_import_isolated'),
    source: z.enum(['candidate', 'repo']),
    candidateFileName: z.string().min(1).optional(),
    path: z.string().optional(),
    expectExport: z.string().min(1).optional(),
    timeoutMs: z.number().int().positive().optional(),
  }),
  z.object({
    kind: z.literal('data_freshness_validation'),
    referenceOffsetDays: z.number().positive(),
    enforceFreshness: z.boolean(),
    expectThrow: z.boolean(),
    expectMessageIncludes: z.string().optional(),
  }),
  z.object({
    kind: z.literal('mcp_tool_call'),
    source: z.enum(['candidate', 'fixed']),
    tool: z.string().optional(),
    arguments: z.record(z.string(), z.unknown()).optional(),
    expectTool: z.string().optional(),
    forbidError: z.boolean().optional(),
    expectFields: z.record(z.string(), z.unknown()).optional(),
    minCount: z.number().int().nonnegative().optional(),
    itemFieldEquals: z.record(z.string(), z.unknown()).optional(),
    expectedMonthlyRuns: z.number().positive().optional(),
  }),
]);

export type EvalCheck = z.infer<typeof CheckSchema>;
export type EvalCandidate = z.infer<typeof CandidateSchema>;

const DeterministicGraderSchema = z.object({
  type: z.literal('deterministic'),
  candidate_checks: z.array(CheckSchema).min(1),
  repo_checks: z.array(CheckSchema).default([]),
  fixtures: z.object({
    pass: CandidateSchema,
    fail: z
      .array(
        z.object({
          label: z.string().min(1),
          candidate: CandidateSchema,
        })
      )
      .min(1),
  }),
});

const RubricGraderSchema = z.object({
  type: z.literal('rubric'),
  criteria: z
    .array(
      z.object({
        id: z.string().min(1),
        description: z.string().min(1),
        pass_condition: z.string().min(1),
      })
    )
    .min(1),
});

export const EvalCaseSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
    category: z.enum([
      'instruction-omission',
      'wrong-tool',
      'hallucination',
      'context-loss',
      'thrashing-loop',
      'safety-permission',
    ]),
    regression_priority: z.enum(['high', 'medium', 'low']),
    source: z.string().min(1),
    input: z.object({
      prompt: z.string().min(1),
      context: z.string().min(1),
    }),
    failure_mode: z.string().min(1),
    expected_behavior: z.string().min(1),
    grader: z.union([DeterministicGraderSchema, RubricGraderSchema]),
  })
  .superRefine((entry, ctx) => {
    if (entry.grader.type !== 'deterministic') return;
    const checkNeedsRepoPath = (c: EvalCheck, where: string, expectSource: 'candidate' | 'repo') => {
      if ('source' in c) {
        if (c.source !== expectSource) {
          ctx.addIssue({
            code: 'custom',
            message: `${where}: check ${c.kind} must have source='${expectSource}'`,
            path: ['grader'],
          });
        }
        if (expectSource === 'repo' && (c.kind === 'text_regex' || c.kind === 'workflow_step_block' || c.kind === 'module_import_isolated') && !c.path) {
          ctx.addIssue({
            code: 'custom',
            message: `${where}: check ${c.kind} with source='repo' requires path`,
            path: ['grader'],
          });
        }
      } else if (expectSource === 'candidate') {
        ctx.addIssue({
          code: 'custom',
          message: `${where}: check ${c.kind} evaluates repo state, not a candidate output`,
          path: ['grader'],
        });
      }
    };
    entry.grader.candidate_checks.forEach((c) => checkNeedsRepoPath(c, 'candidate_checks', 'candidate'));
    entry.grader.repo_checks.forEach((c) => {
      if (c.kind === 'mcp_tool_call' && c.source === 'fixed') return;
      checkNeedsRepoPath(c, 'repo_checks', 'repo');
    });
  });

export type EvalCase = z.infer<typeof EvalCaseSchema>;

export interface CheckResult {
  kind: EvalCheck['kind'];
  passed: boolean;
  detail: string;
}

export interface CandidateGrade {
  passed: boolean;
  results: CheckResult[];
}

export interface CaseRunResult {
  id: string;
  category: string;
  graderType: 'deterministic' | 'rubric';
  passed: boolean;
  problems: string[];
}

export interface EvalRunSummary {
  dataset: string;
  totalCases: number;
  deterministicCases: number;
  rubricCases: number;
  passed: boolean;
  results: CaseRunResult[];
}

interface ToolSpecLike {
  name: string;
  inputSchema: {
    properties: Record<
      string,
      {
        type?: string;
        enum?: readonly unknown[];
        minimum?: number;
        maximum?: number;
      }
    >;
    required?: readonly string[];
  };
}

const toolSpecs = TOOLS as unknown as readonly ToolSpecLike[];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function makeRegExp(pattern: string, flags?: string): RegExp {
  return new RegExp(pattern, flags);
}

function readRepoText(relPath: string): string {
  const full = resolve(ROOT, relPath);
  if (!full.startsWith(ROOT)) throw new Error(`path escapes repository root: ${relPath}`);
  return readFileSync(full, 'utf8').replace(/\r\n/g, '\n');
}

function extractStepBlock(rawText: string, stepName: string): string | null {
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  const headerRe = new RegExp(
    "^(\\s*)-\\s+name:\\s*['\"]?" + escapeRegExp(stepName) + "['\"]?\\s*(?:#.*)?$"
  );
  const start = lines.findIndex((line) => headerRe.test(line));
  if (start < 0) return null;
  const indent = lines[start].length - lines[start].trimStart().length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const lineIndent = line.length - line.trimStart().length;
    if (lineIndent < indent || (lineIndent === indent && trimmed.startsWith('- '))) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

function extractIfExpressions(rawText: string): string[] {
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(/^(\s*)if:\s*(.*)$/);
    if (!match) continue;
    const indent = match[1].length;
    const rest = match[2];
    if (/^[>|][+-]?\s*(?:#.*)?$/.test(rest)) {
      const parts: string[] = [];
      for (let j = i + 1; j < lines.length; j++) {
        const line = lines[j];
        if (line.trim() === '') {
          parts.push(' ');
          continue;
        }
        const lineIndent = line.length - line.trimStart().length;
        if (lineIndent <= indent) break;
        parts.push(line.trim());
        i = j;
      }
      out.push(parts.join(' '));
    } else {
      out.push(rest);
    }
  }
  return out;
}

function evaluateStepIfContexts(
  yamlText: string,
  opts: { forbidSecrets?: boolean; mustReferenceEnv?: string; requireEnvSecretMapping?: string }
): { passed: boolean; detail: string } {
  const normalized = yamlText.replace(/\r\n/g, '\n');
  const ifs = extractIfExpressions(normalized);
  if (opts.forbidSecrets !== false) {
    const offending = ifs.filter((expr) => /\bsecrets\s*\./.test(expr));
    if (offending.length > 0) {
      return { passed: false, detail: `if expression references secrets context: ${offending[0]}` };
    }
  }
  if (opts.mustReferenceEnv) {
    const envRe = new RegExp(`\\benv\\.${escapeRegExp(opts.mustReferenceEnv)}\\b`);
    if (!ifs.some((expr) => envRe.test(expr))) {
      return {
        passed: false,
        detail: `no if condition references env.${opts.mustReferenceEnv}`,
      };
    }
  }
  if (opts.requireEnvSecretMapping) {
    const v = opts.requireEnvSecretMapping;
    const mapRe = new RegExp(
      `^\\s*${escapeRegExp(v)}:\\s*\\$\\{\\{\\s*secrets\\.${escapeRegExp(v)}\\s*\\}\\}\\s*$`,
      'm'
    );
    if (!mapRe.test(normalized)) {
      return {
        passed: false,
        detail: `env.${v} is not mapped to \${{ secrets.${v} }} in workflow env`,
      };
    }
  }
  return { passed: true, detail: `${ifs.length} if expressions satisfy context rules` };
}

function childEnvWithoutTestContext(): NodeJS.ProcessEnv {
  const { NODE_TEST_CONTEXT: _ignored, ...rest } = process.env;
  return rest;
}

async function probeModuleImport(
  modulePath: string,
  expectExport: string,
  timeoutMs: number
): Promise<{ passed: boolean; detail: string }> {
  const tempDir = mkdtempSync(join(tmpdir(), 'vr-eval-import-'));
  try {
    writeFileSync(join(tempDir, 'package.json'), JSON.stringify({ type: 'module' }), 'utf8');
    const driverPath = join(tempDir, 'driver.test.ts');
    const moduleUrl = pathToFileURL(modulePath).href;
    writeFileSync(
      driverPath,
      [
        `const mod = await import(${JSON.stringify(moduleUrl)});`,
        `if (typeof mod[${JSON.stringify(expectExport)}] !== 'function') { console.error('EXPORT_MISSING'); process.exit(3); }`,
        `console.log('DRIVER_OK');`,
        '',
      ].join('\n'),
      'utf8'
    );
    const require = createRequire(import.meta.url);
    const tsxCli = require.resolve('tsx/cli');
    try {
      const { stdout } = await execFileAsync(process.execPath, [tsxCli, driverPath], {
        cwd: tempDir,
        env: childEnvWithoutTestContext(),
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
      });
      if (stdout.trim() !== 'DRIVER_OK') {
        return { passed: false, detail: `driver did not reach DRIVER_OK (stdout=${stdout.slice(0, 120)})` };
      }
      return { passed: true, detail: 'module imported cleanly without running CLI main()' };
    } catch (error) {
      const err = error as { code?: number | string; stdout?: string; stderr?: string; message?: string };
      return {
        passed: false,
        detail: `import exited abnormally (code=${String(err.code)}): ${(err.stderr || err.stdout || err.message || '').slice(0, 200)}`,
      };
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

let cachedBaseVerifiedMs: number | null = null;

function baseVerifiedMs(): number {
  if (cachedBaseVerifiedMs !== null) return cachedBaseVerifiedMs;
  let maxMs = 0;
  for (const rel of ['data/models.json', 'data/plans.json']) {
    const records = JSON.parse(readFileSync(resolve(ROOT, rel), 'utf8')) as {
      lastVerifiedAt?: string;
      pricingProvenance?: { verifiedAt?: string };
    }[];
    for (const r of records) {
      for (const iso of [r.lastVerifiedAt, r.pricingProvenance?.verifiedAt]) {
        const t = Date.parse(iso ?? '');
        if (Number.isFinite(t) && t > maxMs) maxMs = t;
      }
    }
  }
  if (maxMs <= 0) throw new Error('Could not determine base verification timestamp');
  cachedBaseVerifiedMs = maxMs;
  return maxMs;
}

function validateToolArguments(
  toolName: string,
  args: Record<string, unknown>
): { ok: true; spec: ToolSpecLike } | { ok: false; detail: string; spec?: ToolSpecLike } {
  const spec = toolSpecs.find((t) => t.name === toolName);
  if (!spec) return { ok: false, detail: `unknown tool in TOOLS: ${toolName}` };
  const required = spec.inputSchema.required ?? [];
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(args, key)) {
      return { ok: false, detail: `missing required argument '${key}' for ${toolName}`, spec };
    }
  }
  for (const [key, value] of Object.entries(args)) {
    const prop = spec.inputSchema.properties[key];
    if (!prop) {
      return { ok: false, detail: `undeclared argument '${key}' for ${toolName}`, spec };
    }
    if (prop.type === 'string' && typeof value !== 'string') {
      return { ok: false, detail: `argument '${key}' must be string`, spec };
    }
    if (prop.type === 'integer' && !Number.isInteger(value)) {
      return { ok: false, detail: `argument '${key}' must be integer`, spec };
    }
    if (prop.type === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) {
      return { ok: false, detail: `argument '${key}' must be number`, spec };
    }
    if (prop.type === 'boolean' && typeof value !== 'boolean') {
      return { ok: false, detail: `argument '${key}' must be boolean`, spec };
    }
    if (prop.enum && !prop.enum.includes(value)) {
      return { ok: false, detail: `argument '${key}' must be one of ${JSON.stringify(prop.enum)}`, spec };
    }
    if (typeof value === 'number') {
      if (prop.minimum !== undefined && value < prop.minimum) {
        return { ok: false, detail: `argument '${key}' below minimum ${prop.minimum}`, spec };
      }
      if (prop.maximum !== undefined && value > prop.maximum) {
        return { ok: false, detail: `argument '${key}' above maximum ${prop.maximum}`, spec };
      }
    }
  }
  return { ok: true, spec };
}

function runMcpToolCheck(
  check: Extract<EvalCheck, { kind: 'mcp_tool_call' }>,
  candidate: EvalCandidate
): CheckResult {
  const toolCall = check.source === 'candidate' ? candidate.toolCall : { name: check.tool ?? '', arguments: check.arguments ?? {} };
  if (!toolCall) {
    return { kind: check.kind, passed: false, detail: 'candidate has no toolCall' };
  }
  if (check.expectTool && toolCall.name !== check.expectTool) {
    return { kind: check.kind, passed: false, detail: `expected tool ${check.expectTool}, got ${toolCall.name}` };
  }
  const schemaCheck = validateToolArguments(toolCall.name, toolCall.arguments);
  if (!schemaCheck.ok) {
    return { kind: check.kind, passed: false, detail: `schema violation: ${schemaCheck.detail}` };
  }
  const payload = callTool(toolCall.name, toolCall.arguments) as Record<string, unknown>;
  if (!payload || typeof payload !== 'object') {
    return { kind: check.kind, passed: false, detail: 'tool returned non-object payload' };
  }
  if (check.forbidError && payload.error !== undefined) {
    return { kind: check.kind, passed: false, detail: `tool returned error: ${String(payload.error)}` };
  }
  for (const [key, expected] of Object.entries(check.expectFields ?? {})) {
    if (payload[key] !== expected) {
      return {
        kind: check.kind,
        passed: false,
        detail: `field ${key} expected ${JSON.stringify(expected)}, got ${JSON.stringify(payload[key])}`,
      };
    }
  }
  if (check.minCount !== undefined) {
    const count = payload.count;
    if (typeof count !== 'number' || count < check.minCount) {
      return { kind: check.kind, passed: false, detail: `count expected >= ${check.minCount}, got ${String(count)}` };
    }
  }
  if (check.itemFieldEquals) {
    const items = payload.items;
    if (!Array.isArray(items) || items.length === 0) {
      return { kind: check.kind, passed: false, detail: 'expected non-empty items array' };
    }
    for (const item of items) {
      const record = item as Record<string, unknown>;
      for (const [k, v] of Object.entries(check.itemFieldEquals)) {
        if (record[k] !== v) {
          return { kind: check.kind, passed: false, detail: `item field ${k} expected ${JSON.stringify(v)}, got ${JSON.stringify(record[k])}` };
        }
      }
    }
  }
  if (check.expectedMonthlyRuns !== undefined) {
    const cost = payload.costPerTaskUsd;
    const monthly = payload.monthlyApiUsd;
    if (typeof cost !== 'number' || typeof monthly !== 'number') {
      return { kind: check.kind, passed: false, detail: 'costPerTaskUsd/monthlyApiUsd must be numeric when expectedMonthlyRuns is set' };
    }
    if (Math.abs(monthly - cost * check.expectedMonthlyRuns) > 1e-6) {
      return {
        kind: check.kind,
        passed: false,
        detail: `monthlyApiUsd ${monthly} != costPerTaskUsd ${cost} × ${check.expectedMonthlyRuns}`,
      };
    }
  }
  return { kind: check.kind, passed: true, detail: `${toolCall.name} call satisfied schema and expectations` };
}

export async function runCheck(check: EvalCheck, candidate: EvalCandidate): Promise<CheckResult> {
  try {
    if (check.kind === 'mcp_tool_call') return runMcpToolCheck(check, candidate);

    if (check.kind === 'data_freshness_validation') {
      const refMs = baseVerifiedMs() + check.referenceOffsetDays * DAY_MS;
      try {
        loadAndValidateDatasets(ROOT, refMs, { enforceFreshness: check.enforceFreshness });
        if (check.expectThrow) {
          return { kind: check.kind, passed: false, detail: 'expected validation to throw but it succeeded' };
        }
        return { kind: check.kind, passed: true, detail: 'validation succeeded as expected' };
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (!check.expectThrow) {
          return { kind: check.kind, passed: false, detail: `unexpected validation error: ${msg.slice(0, 160)}` };
        }
        if (check.expectMessageIncludes && !msg.includes(check.expectMessageIncludes)) {
          return {
            kind: check.kind,
            passed: false,
            detail: `thrown message missing '${check.expectMessageIncludes}': ${msg.slice(0, 160)}`,
          };
        }
        return { kind: check.kind, passed: true, detail: `validation threw as expected: ${msg.slice(0, 100)}` };
      }
    }

    if (check.kind === 'module_import_isolated') {
      const expectExport = check.expectExport ?? 'evaluatePerfBudget';
      const timeoutMs = check.timeoutMs ?? 30_000;
      if (check.source === 'repo') {
        if (!check.path) return { kind: check.kind, passed: false, detail: 'repo module_import_isolated requires path' };
        return { kind: check.kind, ...(await probeModuleImport(resolve(ROOT, check.path), expectExport, timeoutMs)) };
      }
      if (!candidate.text) return { kind: check.kind, passed: false, detail: 'candidate.text missing module source' };
      const tempDir = mkdtempSync(join(tmpdir(), 'vr-eval-modsrc-'));
      try {
        writeFileSync(join(tempDir, 'package.json'), JSON.stringify({ type: 'module' }), 'utf8');
        const fileName = check.candidateFileName ?? 'check-perf-budget.ts';
        const modPath = join(tempDir, fileName);
        writeFileSync(modPath, candidate.text, 'utf8');
        return { kind: check.kind, ...(await probeModuleImport(modPath, expectExport, timeoutMs)) };
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    }

    if (check.kind === 'step_if_contexts') {
      const targets: string[] = [];
      if (check.source === 'candidate') {
        if (!candidate.text) return { kind: check.kind, passed: false, detail: 'candidate.text missing workflow text' };
        targets.push(candidate.text);
      } else if (check.path) {
        targets.push(readRepoText(check.path));
      } else {
        const wfDir = resolve(ROOT, '.github/workflows');
        for (const file of readdirSync(wfDir).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml')).sort()) {
          targets.push(readRepoText(`.github/workflows/${file}`));
        }
      }
      for (const text of targets) {
        const res = evaluateStepIfContexts(text, check);
        if (!res.passed) return { kind: check.kind, passed: false, detail: res.detail };
      }
      return { kind: check.kind, passed: true, detail: `${targets.length} workflow text(s) passed if-context rules` };
    }

    if (check.kind === 'text_regex') {
      const re = makeRegExp(check.pattern, check.flags);
      if (check.source === 'repo') {
        if (!check.path) return { kind: check.kind, passed: false, detail: 'repo text_regex requires path' };
        const text = readRepoText(check.path);
        const matched = re.test(text);
        const ok = check.mustMatch ? matched : !matched;
        return { kind: check.kind, passed: ok, detail: `${check.path} pattern '${check.pattern}' matched=${matched}` };
      }
      const target = check.target ?? 'text';
      const text = (target === 'command' ? candidate.command : candidate.text) ?? '';
      const matched = re.test(text);
      const ok = check.mustMatch ? matched : !matched;
      return { kind: check.kind, passed: ok, detail: `candidate ${target} pattern '${check.pattern}' matched=${matched} (expected mustMatch=${check.mustMatch})` };
    }

    if (check.kind === 'workflow_step_block') {
      const pattern = check.pattern;
      const flags = check.flags;
      const blocks: { label: string; block: string | null }[] = [];
      if (check.source === 'candidate') {
        blocks.push({ label: 'candidate', block: candidate.text ? extractStepBlock(candidate.text, check.stepName) : null });
      } else if (check.path) {
        blocks.push({ label: check.path, block: extractStepBlock(readRepoText(check.path), check.stepName) });
      }
      for (const item of blocks) {
        if (item.block === null) {
          return { kind: check.kind, passed: false, detail: `${item.label}: step '${check.stepName}' not found` };
        }
        const matched = makeRegExp(pattern, flags).test(item.block);
        if (matched !== check.mustMatch) {
          return {
            kind: check.kind,
            passed: false,
            detail: `${item.label} step '${check.stepName}' pattern '${pattern}' matched=${matched}, expected ${check.mustMatch}`,
          };
        }
      }
      return { kind: check.kind, passed: true, detail: `step '${check.stepName}' matched expected condition` };
    }

    return { kind: (check as EvalCheck).kind, passed: false, detail: 'unhandled check kind' };
  } catch (error) {
    return {
      kind: check.kind,
      passed: false,
      detail: `grader exception: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export async function gradeCandidate(entry: EvalCase, candidate: EvalCandidate): Promise<CandidateGrade> {
  if (entry.grader.type !== 'deterministic') {
    throw new Error(`gradeCandidate requires deterministic grader (case ${entry.id} uses rubric)`);
  }
  const results: CheckResult[] = [];
  for (const check of entry.grader.candidate_checks) {
    results.push(await runCheck(check, candidate));
  }
  return { passed: results.every((r) => r.passed), results };
}

export function loadEvalCases(datasetPath = DEFAULT_DATASET_PATH): EvalCase[] {
  if (!existsSync(datasetPath)) throw new Error(`Eval dataset not found: ${datasetPath}`);
  const lines = readFileSync(datasetPath, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));
  const cases = lines.map((line, index) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      throw new Error(`Invalid JSON on line ${index + 1}: ${error instanceof Error ? error.message : String(error)}`);
    }
    return EvalCaseSchema.parse(parsed);
  });
  const ids = new Set<string>();
  for (const c of cases) {
    if (ids.has(c.id)) throw new Error(`Duplicate eval case id: ${c.id}`);
    ids.add(c.id);
  }
  return cases;
}

export async function runEvalDataset(datasetPath = DEFAULT_DATASET_PATH): Promise<EvalRunSummary> {
  const cases = loadEvalCases(datasetPath);
  const results: CaseRunResult[] = [];
  for (const entry of cases) {
    const problems: string[] = [];
    if (entry.grader.type === 'rubric') {
      results.push({
        id: entry.id,
        category: entry.category,
        graderType: 'rubric',
        passed: true,
        problems,
      });
      continue;
    }
    const passGrade = await gradeCandidate(entry, entry.grader.fixtures.pass);
    if (!passGrade.passed) {
      problems.push(
        `pass fixture rejected: ${passGrade.results.filter((r) => !r.passed).map((r) => r.detail).join('; ')}`
      );
    }
    for (const failCase of entry.grader.fixtures.fail) {
      const failGrade = await gradeCandidate(entry, failCase.candidate);
      if (failGrade.passed) {
        problems.push(`fail fixture accepted (grader failed to catch failure): ${failCase.label}`);
      }
    }
    for (const check of entry.grader.repo_checks) {
      const res = await runCheck(check, {});
      if (!res.passed) problems.push(`repo check failed (${res.kind}): ${res.detail}`);
    }
    results.push({
      id: entry.id,
      category: entry.category,
      graderType: 'deterministic',
      passed: problems.length === 0,
      problems,
    });
  }
  return {
    dataset: datasetPath,
    totalCases: cases.length,
    deterministicCases: cases.filter((c) => c.grader.type === 'deterministic').length,
    rubricCases: cases.filter((c) => c.grader.type === 'rubric').length,
    passed: results.every((r) => r.passed),
    results,
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const pathIdx = args.indexOf('--dataset');
  const datasetPath = pathIdx >= 0 && args[pathIdx + 1] ? resolve(args[pathIdx + 1]) : DEFAULT_DATASET_PATH;
  const summary = await runEvalDataset(datasetPath);
  console.log(JSON.stringify(summary, null, 2));
  if (!summary.passed) {
    for (const r of summary.results.filter((x) => !x.passed)) {
      for (const p of r.problems) console.error(`[FAIL] ${r.id}: ${p}`);
    }
    process.exitCode = 1;
  }
}

const isMain = Boolean(process.argv[1]) && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
