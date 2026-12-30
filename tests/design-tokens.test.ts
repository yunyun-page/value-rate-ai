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
        path.join(tmpDir, 'src', 'components', 'EmptyState.tsx'),
        [
          'export function EmptyState() {',
          '  return <div className="surface-frame p-10 text-center space-y-3">Empty</div>;',
          '}',
        ].join('\n')
      );

      fs.writeFileSync(
        path.join(tmpDir, 'src', 'components', 'Sample.tsx'),
        [
          'const PERFORMANCE_TIER_LABELS = { frontier: "프론티어" };',
          'export function Sample({ model }: { model: { performanceTier: "frontier" } }) {',
          '  return (',
          '    <div className="rounded-[6px] text-[11px] [scrollbar-width:none] border border-hairline" style={{ boxShadow: \'var(--shadow-overlay)\' }}>',
          '      <svg><path stroke="#944B00" /></svg>',
          '      <span>{model.performanceTier}</span>',
          '      <span>{PERFORMANCE_TIER_LABELS[model.performanceTier]}</span>',
          '      <div className="surface-frame p-10 text-center space-y-3">Duplicate empty</div>',
          '      <input',
          '        type="number"',
          '        onChange={(e) => console.log(e.target.value)}',
          '        className="w-full rounded-btn border border-hairline bg-paper"',
          '      />',
          '      <select',
          '        onChange={(e) => console.log(e.target.value)}',
          '        className="w-full rounded-btn border border-hairline bg-paper"',
          '      />',
          '      <input type="text" className="vr-input w-full rounded-btn" />',
          '    </div>',
          '  );',
          '}',
        ].join('\n')
      );

      fs.writeFileSync(
        path.join(tmpDir, 'src', 'components', 'Sample.astro'),
        '<span>{item.performanceTier}</span>\n'
      );

      fs.writeFileSync(
        path.join(tmpDir, 'src', 'components', 'types.ts'),
        'export const rawAllowedInTs = (m: { performanceTier: string }) => ({ performanceTier: m.performanceTier });\n'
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

      const hairlineControlHits = result.violations.filter(
        (v) => v.rule === 'hairline-interactive-control'
      );
      assert.equal(
        hairlineControlHits.length,
        2,
        `should flag both multi-line <input> and <select> with border-hairline (and ignore <div> and .vr-input), got ${hairlineControlHits.length}`
      );

      const rawTierHits = result.violations.filter((v) => v.rule === 'raw-performance-tier');
      assert.equal(
        rawTierHits.length,
        2,
        `should flag raw {*.performanceTier} in .tsx and .astro (and ignore PERFORMANCE_TIER_LABELS[...] and .ts), got ${rawTierHits.length}`
      );

      const duplicateEmptyHits = result.violations.filter((v) => v.rule === 'duplicate-empty-state');
      assert.equal(
        duplicateEmptyHits.length,
        1,
        `should flag duplicated surface-frame empty-state outside EmptyState.tsx, got ${duplicateEmptyHits.length}`
      );
      assert.ok(
        duplicateEmptyHits[0].file.endsWith('Sample.tsx'),
        `expected duplicate-empty-state hit in Sample.tsx, got ${duplicateEmptyHits[0].file}`
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('flags hairline borders on interactive controls and interactive .vr-* primitives while allowing decorative hairlines', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-interactive-hairline-'));
    try {
      fs.mkdirSync(path.join(tmpDir, 'src', 'components'), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, 'src', 'styles'), { recursive: true });

      fs.writeFileSync(
        path.join(tmpDir, 'src', 'components', 'Controls.tsx'),
        [
          'export function Controls() {',
          '  return (',
          '    <header className="border-b border-hairline">',
          '      <div className="border border-hairline">',
          '        <table><tbody><tr className="border-b border-hairline"><td>Row</td></tr></tbody></table>',
          '      </div>',
          '      {/* Failing interactive controls */}',
          '      <input type="text" className="rounded-btn border border-hairline bg-paper" />',
          '      <select className="rounded-btn border border-hairline bg-paper" />',
          '      <button type="button" onClick={() => {}} className="rounded-btn border border-hairline bg-stone">Toggle</button>',
          '      <details>',
          '        <summary className="rounded-btn border border-hairline bg-stone-low">Menu</summary>',
          '      </details>',
          '      <a href="/compare" className="rounded-btn border border-hairline bg-paper">Compare</a>',
          '      {/* Passing interactive controls and static badges */}',
          '      <a href="/models" className="text-primary underline">Plain link</a>',
          '      <a href="/plans" className="vr-control-outline rounded-btn bg-paper">Outlined link</a>',
          '      <a href="/plans" className="vr-plan-chip">Plan chip</a>',
          '      <button type="button" className="vr-icon-btn rounded-full">Top</button>',
          '      <button type="button" className="vr-custom-trigger">Custom</button>',
          '      <span className="vr-badge--soft vr-badge--outline vr-inline-code ledger-card">Static</span>',
          '    </header>',
          '  );',
          '}',
        ].join('\n')
      );

      fs.writeFileSync(
        path.join(tmpDir, 'src', 'styles', 'global.css'),
        [
          '@theme {',
          '  --color-hairline: #DDD0BA;',
          '  --color-control-border: #7A705F;',
          '}',
          '@layer components {',
          '  .vr-plan-chip { border: 1px solid var(--color-hairline); }',
          '  .vr-control-outline { border: 1px solid var(--color-hairline); }',
          '  .vr-custom-trigger { cursor: pointer; border: 1px solid var(--color-hairline); }',
          '  .vr-icon-btn { border: 1px solid var(--color-control-border); }',
          '  .vr-badge--soft { border-color: var(--color-hairline); }',
          '  .vr-badge--outline { border-color: var(--color-hairline); }',
          '  .vr-inline-code { border: 1px solid var(--color-hairline); }',
          '}',
          '.ledger-card { border: 1px solid var(--color-hairline); }',
        ].join('\n')
      );

      const result = auditDesignTokens(tmpDir);
      const hairlineHits = result.violations.filter(
        (v) => v.rule === 'hairline-interactive-control'
      );
      const matches = hairlineHits.map((v) => v.match).sort();

      assert.deepEqual(matches, [
        '.vr-control-outline (--color-hairline)',
        '.vr-custom-trigger (--color-hairline)',
        '.vr-plan-chip (--color-hairline)',
        '<a ... border-hairline>',
        '<button ... border-hairline>',
        '<input ... border-hairline>',
        '<select ... border-hairline>',
        '<summary ... border-hairline>',
      ]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

function parseThemeHexTokens(cssText: string): Map<string, string> {
  const themeMatch = /@theme\s*\{([\s\S]*?)\}/.exec(cssText);
  assert.ok(themeMatch, 'expected @theme { ... } block in src/styles/global.css');
  const tokens = new Map<string, string>();
  const tokenRe = /(--color-[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g;
  for (const m of themeMatch[1].matchAll(tokenRe)) {
    tokens.set(m[1], m[2].toUpperCase());
  }
  return tokens;
}

function relativeLuminance(hex: string): number {
  const normalized = hex.replace(/^#/, '');
  assert.equal(normalized.length, 6, `expected 6-digit hex color, got ${hex}`);
  const channels = [0, 2, 4].map((offset) => {
    const srgb = parseInt(normalized.slice(offset, offset + 2), 16) / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('WCAG 2.2 SC 1.4.11 non-text contrast tokens', () => {
  const monorepoCssPath = path.join(REPO_ROOT, 'apps', 'web', 'src', 'styles', 'global.css');
  const cssPath = fs.existsSync(monorepoCssPath)
    ? monorepoCssPath
    : path.join(REPO_ROOT, 'src', 'styles', 'global.css');
  const cssText = fs.readFileSync(cssPath, 'utf8');
  const tokens = parseThemeHexTokens(cssText);

  function requireToken(name: string): string {
    const val = tokens.get(name);
    assert.ok(val, `missing @theme token ${name} in src/styles/global.css`);
    return val;
  }

  it('meets >= 3.0:1 contrast for interactive border and accent tokens on light surfaces', () => {
    const foregrounds = [
      '--color-control-border',
      '--color-caution-border',
      '--color-accent',
    ] as const;
    const lightSurfaces = [
      '--color-paper',
      '--color-stone',
      '--color-stone-low',
      '--color-highlight-row',
    ] as const;

    for (const fg of foregrounds) {
      const fgHex = requireToken(fg);
      for (const bg of lightSurfaces) {
        const bgHex = requireToken(bg);
        const ratio = contrastRatio(fgHex, bgHex);
        assert.ok(
          ratio >= 3.0,
          `${fg} (${fgHex}) on ${bg} (${bgHex}) measured ${ratio.toFixed(2)}:1, expected >= 3.00:1`
        );
      }
    }

    // Caution border on caution tint background and control border on dark carbon
    const cautionOnBg = contrastRatio(
      requireToken('--color-caution-border'),
      requireToken('--color-caution-bg')
    );
    assert.ok(
      cautionOnBg >= 3.0,
      `--color-caution-border on --color-caution-bg measured ${cautionOnBg.toFixed(2)}:1, expected >= 3.00:1`
    );

    const controlOnCarbon = contrastRatio(
      requireToken('--color-control-border'),
      requireToken('--color-carbon')
    );
    assert.ok(
      controlOnCarbon >= 3.0,
      `--color-control-border on --color-carbon measured ${controlOnCarbon.toFixed(2)}:1, expected >= 3.00:1`
    );
  });

  it('meets >= 3.0:1 contrast for --color-signal focus ring on dark surfaces', () => {
    const signalHex = requireToken('--color-signal');
    const darkSurfaces = [
      '--color-carbon',
      '--color-carbon-hover',
      '--color-carbon-soft',
    ] as const;

    for (const bg of darkSurfaces) {
      const bgHex = requireToken(bg);
      const ratio = contrastRatio(signalHex, bgHex);
      assert.ok(
        ratio >= 3.0,
        `--color-signal (${signalHex}) on ${bg} (${bgHex}) measured ${ratio.toFixed(2)}:1, expected >= 3.00:1`
      );
    }
  });
});
