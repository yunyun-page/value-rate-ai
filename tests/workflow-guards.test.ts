import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');

function readWorkflow(name: string): string {
  return readFileSync(resolve(ROOT, '.github/workflows', name), 'utf8');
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
