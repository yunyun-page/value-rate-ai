import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { evaluatePerfBudget } from '../scripts/check-perf-budget';

describe('performance budget gate', () => {
  it('passes budgets when dist/ is present and reports violations otherwise', (t) => {
    const distDir = resolve(process.cwd(), 'dist');
    if (!existsSync(distDir)) {
      t.skip('dist/ has not been built yet (runs after npm run build)');
      return;
    }
    const report = evaluatePerfBudget(distDir);
    assert.deepEqual(report.violations, [], `Performance budget violations: ${report.violations.join('; ')}`);
  });
});
