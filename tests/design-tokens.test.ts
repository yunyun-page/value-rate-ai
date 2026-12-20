import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditDesignTokens } from '../scripts/check-tokens';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('design token static audit', () => {
  it('reports zero violations across src/', () => {
    const result = auditDesignTokens(REPO_ROOT);
    assert.ok(result.filesScanned > 0, 'expected UI files to be scanned');
    assert.deepEqual(
      result.violations,
      [],
      `Expected 0 design token violations, got:\n${result.violations
        .map((v) => `  [${v.rule}] ${v.file}:${v.line} (${v.match})`)
        .join('\n')}`
    );
  });

  it('flags arbitrary radii, font sizes, raw hex colors, scrollbar hacks, and dead CSS primitives', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-token-audit-'));
    try {
      fs.mkdirSync(path.join(tmpDir, 'src', 'components'), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, 'src', 'styles'), { recursive: true });

      fs.writeFileSync(
        path.join(tmpDir, 'src', 'components', 'Sample.tsx'),
        [
          'export function Sample() {',
          '  return (',
          '    <div className="rounded-[6px] text-[11px] [scrollbar-width:none]" style={{ boxShadow: \'var(--shadow-overlay)\' }}>',
          '      <svg><path stroke="#944B00" /></svg>',
          '    </div>',
          '  );',
          '}',
        ].join('\n')
      );

      fs.writeFileSync(
        path.join(tmpDir, 'src', 'styles', 'global.css'),
        [
          '@theme {',
          '  --color-paper: #FFFFFF;',
          '}',
          '.vr-unused-widget { color: #123456; }',
        ].join('\n')
      );

      const result = auditDesignTokens(tmpDir);
      const rules = new Set(result.violations.map((v) => v.rule));
      assert.ok(rules.has('arbitrary-radius'), 'should flag rounded-[6px]');
      assert.ok(rules.has('arbitrary-font-size'), 'should flag text-[11px]');
      assert.ok(rules.has('raw-ui-hex'), 'should flag #944B00');
      assert.ok(rules.has('inline-scrollbar-hack'), 'should flag [scrollbar-width:none]');
      assert.ok(rules.has('inline-overlay-shadow'), 'should flag inline --shadow-overlay');
      assert.ok(rules.has('raw-css-color'), 'should flag #123456 outside @theme/:root');
      assert.ok(rules.has('dead-css-primitive'), 'should flag unused .vr-unused-widget');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
