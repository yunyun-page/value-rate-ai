import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import {
  EvalCaseSchema,
  gradeCandidate,
  loadEvalCases,
  runEvalDataset,
} from '../scripts/eval-agent-failures.ts';

const execFileAsync = promisify(execFile);
const ROOT = resolve(import.meta.dirname, '..');
const DATASET_PATH = resolve(ROOT, 'evals/agent-failures.jsonl');

describe('agent failure eval dataset', () => {
  it('loads 4–5 unique, fully specified failure cases with masked inputs and valid JSONL schema', () => {
    const cases = loadEvalCases(DATASET_PATH);
    assert.ok(cases.length >= 4 && cases.length <= 5, `expected 4–5 cases, got ${cases.length}`);
    assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
    for (const c of cases) {
      assert.ok(c.failure_mode.length >= 20, `${c.id} failure_mode`);
      assert.ok(c.expected_behavior.length >= 20, `${c.id} expected_behavior`);
      if (c.grader.type === 'deterministic') {
        assert.ok(c.grader.candidate_checks.length > 0, `${c.id} candidate_checks`);
        assert.ok(c.grader.fixtures.fail.length >= 1, `${c.id} negative fixtures`);
      }
    }

    const raw = readFileSync(DATASET_PATH, 'utf8');
    const secretPatterns = [
      /ghp_[A-Za-z0-9]{20,}/,
      /github_pat_[A-Za-z0-9_]{20,}/,
      /\bsk-[A-Za-z0-9]{20,}/,
      /xox[baprs]-[A-Za-z0-9-]{10,}/,
      /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    ];
    for (const re of secretPatterns) {
      assert.doesNotMatch(raw, re, `dataset must not embed secret material (${re})`);
    }
  });

  it('validates rubric grader structure and rejects criteria without binary pass conditions', async () => {
    const validRubric = {
      id: 'eval-rubric-example',
      category: 'hallucination',
      regression_priority: 'low',
      source: 'schema unit test',
      input: { prompt: 'Summarize log', context: 'No network' },
      failure_mode: 'Guessed root cause without log evidence',
      expected_behavior: 'Cite specific log lines for each claimed cause',
      grader: {
        type: 'rubric',
        criteria: [{ id: 'c1', description: 'Evidence cited', pass_condition: 'Every claimed cause cites a line number present in input context' }],
      },
    };
    const parsed = EvalCaseSchema.parse(validRubric);
    assert.equal(parsed.grader.type, 'rubric');
    await assert.rejects(gradeCandidate(parsed, { text: 'answer' }), /rubric/);

    const missingPassCondition = {
      ...validRubric,
      grader: { type: 'rubric', criteria: [{ id: 'c1', description: 'Evidence cited' }] },
    };
    assert.equal(EvalCaseSchema.safeParse(missingPassCondition).success, false);
  });

  it('executes all deterministic graders: pass fixtures pass, negative fixtures fail, and live repo checks pass', async () => {
    const summary = await runEvalDataset(DATASET_PATH);
    const failures = summary.results.flatMap((r) => r.problems.map((p) => `${r.id}: ${p}`));
    assert.deepEqual(failures, [], `eval dataset run failed:\n${failures.join('\n')}`);
    assert.equal(summary.passed, true);
    assert.equal(summary.deterministicCases, 5);
    assert.equal(summary.rubricCases, 0);
  });

  it('graders are input-sensitive: mutating valid candidates causes rejection', async () => {
    const cases = loadEvalCases(DATASET_PATH);

    const mcpCase = cases.find((c) => c.id === 'eval-mcp-tool-parameter-semantics');
    assert.ok(mcpCase && mcpCase.grader.type === 'deterministic');
    const mutatedMcp = structuredClone(mcpCase.grader.fixtures.pass);
    assert.ok(mutatedMcp.toolCall);
    mutatedMcp.toolCall.arguments.monthlyRuns = 500;
    assert.equal((await gradeCandidate(mcpCase, mutatedMcp)).passed, false);

    const ifCase = cases.find((c) => c.id === 'eval-step-if-secrets-context');
    assert.ok(ifCase && ifCase.grader.type === 'deterministic');
    const passText = ifCase.grader.fixtures.pass.text;
    assert.ok(passText);
    const mutatedIfText = passText.replace("if: env.NPM_TOKEN != ''", "if: github.event_name == 'push'");
    assert.notEqual(mutatedIfText, passText);
    assert.equal((await gradeCandidate(ifCase, { text: mutatedIfText })).passed, false);
  });

  it('CLI exits 0 on real dataset and exits non-zero on a tampered dataset', async () => {
    const require = createRequire(import.meta.url);
    const tsxCli = require.resolve('tsx/cli');
    const script = resolve(ROOT, 'scripts/eval-agent-failures.ts');
    const { NODE_TEST_CONTEXT: _ignored, ...childEnv } = process.env;

    const { stdout } = await execFileAsync(process.execPath, [tsxCli, script], {
      cwd: ROOT,
      env: childEnv,
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    const summary = JSON.parse(stdout) as { passed: boolean; totalCases: number };
    assert.equal(summary.passed, true);
    assert.equal(summary.totalCases, 5);

    const tempDir = mkdtempSync(join(tmpdir(), 'vr-eval-bad-dataset-'));
    try {
      const tamperedPath = join(tempDir, 'tampered.jsonl');
      const cases = loadEvalCases(DATASET_PATH).map((c) => structuredClone(c));
      const target = cases.find((c) => c.id === 'eval-mcp-tool-parameter-semantics');
      assert.ok(target && target.grader.type === 'deterministic');
      // Sabotage a negative fixture so it becomes a passing call: grader must report its failure to catch errors.
      target.grader.fixtures.fail[0] = {
        label: 'sabotaged negative fixture that should pass',
        candidate: structuredClone(target.grader.fixtures.pass),
      };
      writeFileSync(tamperedPath, cases.map((c) => JSON.stringify(c)).join('\n') + '\n', 'utf8');

      await assert.rejects(
        execFileAsync(process.execPath, [tsxCli, script, '--dataset', tamperedPath], {
          cwd: ROOT,
          env: childEnv,
          timeout: 120_000,
          maxBuffer: 16 * 1024 * 1024,
        }),
        (error: unknown) => {
          const err = error as { code?: number; stderr?: string };
          assert.equal(err.code, 1);
          assert.match(err.stderr ?? '', /eval-mcp-tool-parameter-semantics/);
          assert.match(err.stderr ?? '', /fail fixture accepted/);
          return true;
        }
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
