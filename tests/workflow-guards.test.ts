import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';

const execFileAsync = promisify(execFile);

const ROOT = resolve(import.meta.dirname, '..');

function readWorkflow(name: string): string {
  return readFileSync(resolve(ROOT, '.github/workflows', name), 'utf8').replace(/\r\n/g, '\n');
}

test('deploy workflow builds dist before running tests', () => {
  const workflow = readWorkflow('deploy-cloudflare.yml');
  const buildIndex = workflow.indexOf('name: Build static site');
  const testIndex = workflow.indexOf('name: Run tests');
  assert.ok(buildIndex >= 0, 'Build static site step missing');
  assert.ok(testIndex >= 0, 'Run tests step missing');
  assert.ok(buildIndex < testIndex, 'Build static site must run before Run tests');
});

test('daily-sync source-failure alert does not trigger on arbitrary job failure', () => {
  const workflow = readWorkflow('daily-sync.yml');
  const marker = 'Open issue on repeated source failure';
  const start = workflow.indexOf(marker);
  assert.ok(start >= 0, 'source failure issue step missing');
  const usesIndex = workflow.indexOf('uses: actions/github-script', start);
  assert.ok(usesIndex > start, 'issue step uses block not found');
  const ifBlock = workflow.slice(start, usesIndex);
  assert.doesNotMatch(
    ifBlock,
    /\bfailure\(\)/,
    'failure() would create source-failure issues for review snapshot verification failures'
  );
  assert.match(ifBlock, /steps\.sync\.outcome == 'failure'/);
  assert.match(ifBlock, /SYNC_FAILURE_ALERT_THRESHOLD/);
});

test('daily-sync pre-sync validation never blocks on wall-clock staleness', () => {
  const workflow = readWorkflow('daily-sync.yml');
  const preSyncIndex = workflow.indexOf('name: Validate current datasets');
  const syncIndex = workflow.indexOf('name: Run Tier1/Tier2 sync');
  assert.ok(preSyncIndex >= 0 && syncIndex > preSyncIndex, 'pre-sync validation step missing');
  const preSyncBlock = workflow.slice(preSyncIndex, syncIndex);
  assert.match(preSyncBlock, /npm run validate:data/);
  assert.doesNotMatch(preSyncBlock, /--enforce-freshness/);
});

test('weekly-audit uploads the audit report artifact even when --fix has no findings', () => {
  const workflow = readWorkflow('weekly-audit.yml');
  const uploadIdx = workflow.indexOf('name: Upload audit report artifact');
  assert.ok(uploadIdx >= 0, 'audit report artifact upload step missing');
  const validateIdx = workflow.indexOf('name: Validate corrected datasets', uploadIdx);
  assert.ok(validateIdx > uploadIdx, 'upload step must follow bulk audit');
  const step = workflow.slice(uploadIdx, validateIdx);
  assert.match(step, /if: always\(\)/);
  assert.match(step, /actions\/upload-artifact@[0-9a-f]{40} # v7\.0\.2/);
  assert.match(step, /path: reports\/audit-report\.json/);
  assert.match(step, /weekly-audit-report-\$\{\{ github\.run_number \}\}/);
});

test('sync-pricing can dispatch PR check and isolates dispatch failure from PR creation', () => {
  const workflow = readWorkflow('sync-pricing.yml');
  const permissionsStart = workflow.indexOf('\npermissions:\n');
  const jobsStart = workflow.indexOf('\njobs:\n');
  assert.ok(permissionsStart >= 0 && jobsStart > permissionsStart, 'permissions block missing');
  const permissionsBlock = workflow.slice(permissionsStart, jobsStart);
  assert.match(permissionsBlock, /^\s+actions:\s*write$/m);

  const stepStart = workflow.indexOf('name: Dispatch PR check for pricing PR');
  assert.ok(stepStart >= 0, 'dispatch step missing');
  const runStart = workflow.indexOf('gh workflow run pr-check.yml', stepStart);
  assert.ok(runStart > stepStart, 'pr-check dispatch command missing');
  const stepBlock = workflow.slice(stepStart, runStart);
  assert.match(stepBlock, /continue-on-error:\s*true/);
  assert.match(stepBlock, /GH_TOKEN:\s*\$\{\{\s*secrets\.GITHUB_TOKEN\s*\}\}/);
  assert.match(workflow.slice(runStart), /gh workflow run pr-check\.yml --ref bot\/sync-pricing -f ref=bot\/sync-pricing/);
});

test('workflow step-level if conditions do not reference secrets directly', () => {
  for (const name of ['daily-sync.yml', 'deploy-cloudflare.yml', 'pr-check.yml', 'weekly-audit.yml', 'publish-packages.yml']) {
    const workflow = readWorkflow(name);
    for (const line of workflow.split('\n')) {
      if (/^\s*if:/.test(line)) {
        assert.doesNotMatch(line, /secrets\./, `${name}: step-level if references secrets directly`);
      }
    }
  }
});

test('deploy workflow runs 4 parallel test shards on shared dist before deploying', () => {
  const workflow = readWorkflow('deploy-cloudflare.yml');
  const buildJob = workflow.indexOf('\n  build:\n');
  const testJob = workflow.indexOf('\n  test:\n');
  const deployJob = workflow.indexOf('\n  deploy:\n');
  assert.ok(buildJob > 0 && testJob > buildJob && deployJob > testJob, 'build -> test -> deploy job order');

  const buildBlock = workflow.slice(buildJob, testJob);
  const testBlock = workflow.slice(testJob, deployJob);
  const deployBlock = workflow.slice(deployJob);

  assert.match(buildBlock, /name: Build static site/);
  assert.match(buildBlock, /npm run check:perf/);
  assert.match(buildBlock, /name: site-dist/);
  assert.doesNotMatch(buildBlock, /npm test|--test-shard/);

  assert.match(testBlock, /needs: build/);
  assert.match(testBlock, /fail-fast: false/);
  assert.match(testBlock, /shard: \[1, 2, 3, 4\]/);
  const downloadIdx = testBlock.indexOf('name: Download built site dist');
  const runTestsIdx = testBlock.indexOf('name: Run tests');
  assert.ok(downloadIdx >= 0 && runTestsIdx > downloadIdx, 'test shards must download dist before running tests');
  assert.match(testBlock.slice(downloadIdx, runTestsIdx), /name: site-dist/);
  assert.match(testBlock.slice(runTestsIdx), /--test-shard=\$\{\{ matrix\.shard \}\}\/4 tests\/\*\.test\.ts/);

  assert.match(deployBlock, /needs: test/);
  assert.doesNotMatch(deployBlock, /npm run build|npm test|--test-shard/);
  const deployDownloadIdx = deployBlock.indexOf('name: Download built site dist');
  const wranglerIdx = deployBlock.indexOf('cloudflare/wrangler-action');
  assert.ok(deployDownloadIdx >= 0 && wranglerIdx > deployDownloadIdx, 'deploy downloads built dist before wrangler deploy');
});

test('pr-check workflow uses shallow checkout/main fetch and runs sharded tests on verified build', () => {
  const workflow = readWorkflow('pr-check.yml');
  assert.doesNotMatch(workflow, /fetch-depth:\s*0/);
  assert.match(workflow, /fetch-depth:\s*1/);
  assert.match(workflow, /git fetch --no-tags --depth=1 origin \+refs\/heads\/main:refs\/remotes\/origin\/main/);

  const verifyJob = workflow.indexOf('\n  verify:\n');
  const testJob = workflow.indexOf('\n  test:\n');
  assert.ok(verifyJob > 0 && testJob > verifyJob, 'verify job must precede test job');

  const verifyBlock = workflow.slice(verifyJob, testJob);
  const testBlock = workflow.slice(testJob);

  const buildIdx = verifyBlock.indexOf('name: Build\n');
  const uploadIdx = verifyBlock.indexOf('name: Upload built site dist for test shards');
  assert.ok(buildIdx >= 0 && uploadIdx > buildIdx, 'verify uploads dist only after build');
  assert.match(verifyBlock.slice(uploadIdx), /name: pr-check-site-dist/);
  assert.match(verifyBlock, /npx tsx scripts\/check-data-regressions\.ts origin\/main/);

  assert.match(testBlock, /needs: verify/);
  assert.match(testBlock, /shard: \[1, 2, 3, 4\]/);
  const downloadIdx = testBlock.indexOf('name: Download built site dist');
  const runTestsIdx = testBlock.indexOf('name: Run tests');
  assert.ok(downloadIdx >= 0 && runTestsIdx > downloadIdx, 'pr test shards download dist before tests');
  assert.match(testBlock.slice(downloadIdx, runTestsIdx), /name: pr-check-site-dist/);
  assert.match(testBlock.slice(runTestsIdx), /--test-shard=\$\{\{ matrix\.shard \}\}\/4 tests\/\*\.test\.ts/);
});

test('tsx --test --test-shard partitions every test file across 4 shards with no overlap or omission', async () => {
  const testsDir = resolve(ROOT, 'tests');
  const testFiles = readdirSync(testsDir)
    .filter((f) => f.endsWith('.test.ts'))
    .sort();
  assert.ok(testFiles.length >= 4, 'expected multiple test files to shard');

  const tmpDir = mkdtempSync(join(tmpdir(), 'vr-shard-partition-'));
  try {
    const stubPaths = testFiles.map((file) => {
      const name = basename(file, '.test.ts');
      const stubPath = join(tmpDir, file);
      writeFileSync(
        stubPath,
        `import { test } from 'node:test'; test(${JSON.stringify(name)}, () => {});\n`,
        'utf-8'
      );
      return stubPath;
    });

    const require = createRequire(import.meta.url);
    const tsxCli = require.resolve('tsx/cli');
    const shardCount = 4;

    const { NODE_TEST_CONTEXT: _ignoredTestContext, ...childEnv } = process.env;

    const outputs = await Promise.all(
      Array.from({ length: shardCount }, (_, i) =>
        execFileAsync(
          process.execPath,
          [
            tsxCli,
            '--test',
            '--test-reporter=tap',
            `--test-shard=${i + 1}/${shardCount}`,
            ...stubPaths,
          ],
          { cwd: tmpDir, env: childEnv, timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }
        ).then(({ stdout }) => stdout)
      )
    );

    const shardSets = outputs.map((stdout) => {
      const names = stdout
        .split('\n')
        .map((line) => line.trimEnd())
        .filter((line) => /^(?:ok|not ok) \d+ - /.test(line))
        .map((line) => line.replace(/^(?:ok|not ok) \d+ - /, '').replace(/ \([0-9.]+ms\)$/, '').trim());
      return new Set(names);
    });

    const sizes = shardSets.map((s) => s.size);
    assert.ok(sizes.every((n) => n > 0), `every shard non-empty (got sizes ${sizes.join(',')})`);
    assert.ok(
      Math.max(...sizes) - Math.min(...sizes) <= 1,
      `shard file counts balanced (got ${sizes.join(',')})`
    );

    for (let i = 0; i < shardSets.length; i++) {
      for (let j = i + 1; j < shardSets.length; j++) {
        const overlap = [...shardSets[i]].filter((f) => shardSets[j].has(f));
        assert.deepEqual(overlap, [], `shards ${i + 1} and ${j + 1} must not share files`);
      }
    }

    const expectedNames = testFiles.map((f) => basename(f, '.test.ts')).sort();
    const union = new Set(shardSets.flatMap((s) => [...s]));
    assert.deepEqual([...union].sort(), expectedNames, 'shards must cover every test file exactly once');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
