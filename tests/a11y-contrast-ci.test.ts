import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const cssPath = resolve(process.cwd(), 'apps/web/src/styles/global.css');

function hexToRgb(hex: string): [number, number, number] | null {
  const raw = hex.replace('#', '');
  if (raw.length === 3) {
    const expanded = raw
      .split('')
      .map((c) => c + c)
      .join('');
    return [
      Number.parseInt(expanded.slice(0, 2), 16),
      Number.parseInt(expanded.slice(2, 4), 16),
      Number.parseInt(expanded.slice(4, 6), 16),
    ];
  }
  if (raw.length !== 6) return null;
  return [
    Number.parseInt(raw.slice(0, 2), 16),
    Number.parseInt(raw.slice(2, 4), 16),
    Number.parseInt(raw.slice(4, 6), 16),
  ];
}

function luminance(rgb: [number, number, number]): number {
  const channel = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

function contrastRatio(foreground: [number, number, number], background: [number, number, number]): number {
  const lighter = Math.max(luminance(foreground), luminance(background));
  const darker = Math.min(luminance(foreground), luminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

function extractThemeColors(css: string): Record<string, string> {
  const colors: Record<string, string> = {};
  const themeMatch = css.match(/@theme\s*\{([\s\S]*?)\n\}/);
  const block = themeMatch ? themeMatch[1] : '';
  for (const line of block.split('\n')) {
    const m = line.match(/--color-([a-z-]+):\s*(#[0-9a-fA-F]{3,8})\s*;?/);
    if (m) colors[m[1]] = m[2];
  }
  return colors;
}

describe('UI color contrast CI (WCAG 2.2 AA)', () => {
  it('keeps core text pairs above 4.5:1 using theme tokens', () => {
    const css = readFileSync(cssPath, 'utf-8');
    const colors = extractThemeColors(css);
    const resolvePair = (bg: string, fg: string): [number, number, number][] => {
      const bgRgb = hexToRgb(colors[bg]);
      const fgRgb = hexToRgb(colors[fg]);
      assert.ok(bgRgb && fgRgb, `missing token ${bg}/${fg}`);
      return [bgRgb, fgRgb];
    };
    const pairs: Array<[string, string, number]> = [
      ['paper', 'carbon', 4.5],
      ['paper', 'ink-variant', 4.5],
      ['paper', 'primary', 4.5],
      ['paper', 'accent-ink', 4.5],
      ['stone-low', 'carbon', 4.5],
      ['stone-low', 'ink-variant', 4.5],
      ['caution-bg', 'caution-ink', 4.5],
      ['signal', 'carbon', 4.5],
      ['carbon', 'paper', 4.5],
      ['accent-tint', 'accent-ink', 4.5],
    ];
    for (const [bg, fg, minRatio] of pairs) {
      const [bgRgb, fgRgb] = resolvePair(bg, fg);
      const ratio = contrastRatio(fgRgb, bgRgb);
      assert.ok(
        ratio >= minRatio,
        `Light theme ${fg} on ${bg} contrast ${ratio.toFixed(2)}:1 below ${minRatio}:1`
      );
    }
  });

  it('keeps alpha-modified light-theme text utilities at or above 4.5:1 on their tinted surfaces', () => {
    const css = readFileSync(cssPath, 'utf-8');
    const colors = extractThemeColors(css);
    const pairs: Array<{ token: string; surface: string; opacity: number }> = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        const stat = statSync(full);
        if (stat.isDirectory()) {
          walk(full);
          continue;
        }
        if (!/\.(astro|tsx)$/.test(entry)) continue;
        const source = readFileSync(full, 'utf-8');
        for (const line of source.split(/\r?\n/)) {
          if (line.includes('aria-hidden')) continue;
          for (const match of line.matchAll(/text-(ink-variant|accent-ink)\/(\d+)/g)) {
            const token = match[1];
            const opacity = Number(match[2]) / 100;
            const surface = token === 'ink-variant' ? 'stone-low' : 'accent-tint';
            pairs.push({ token, surface, opacity });
          }
        }
      }
    };
    walk(resolve(process.cwd(), 'apps/web/src'));

    for (const { token, surface, opacity } of pairs) {
      const bg = hexToRgb(colors[surface]);
      const fg = hexToRgb(colors[token]);
      assert.ok(bg && fg, `missing token ${surface}/${token}`);
      const blended: [number, number, number] = [
        Math.round(fg[0] * opacity + bg[0] * (1 - opacity)),
        Math.round(fg[1] * opacity + bg[1] * (1 - opacity)),
        Math.round(fg[2] * opacity + bg[2] * (1 - opacity)),
      ];
      const ratio = contrastRatio(blended, bg);
      assert.ok(
        ratio >= 4.5,
        `text-${token}/${Math.round(opacity * 100)} on ${surface} contrast ${ratio.toFixed(2)}:1 below 4.5:1`
      );
    }
  });

  it('keeps dark theme pairs above 4.5:1 using --dark-* source values', () => {
    const css = readFileSync(cssPath, 'utf-8');
    const rootMatch = css.match(/:root\s*\{([\s\S]*?)\n\}/);
    assert.ok(rootMatch, ':root block missing');
    const dark: Record<string, string> = {};
    for (const line of rootMatch[1].split('\n')) {
      const m = line.match(/--dark-([a-z-]+):\s*(#[0-9a-fA-F]{3,8})\s*;?/);
      if (m) dark[m[1]] = m[2];
    }
    const resolveDark = (key: string): [number, number, number] => {
      const hex = dark[key];
      assert.ok(hex, `missing --dark-${key}`);
      const rgb = hexToRgb(hex);
      assert.ok(rgb);
      return rgb;
    };
    const pairs: Array<[string, string, number]> = [
      ['paper', 'carbon', 4.5],
      ['paper', 'ink-variant', 4.5],
      ['paper', 'primary', 4.5],
      ['paper', 'accent-ink', 4.5],
      ['stone-low', 'carbon', 4.5],
      ['caution-bg', 'caution-ink', 4.5],
      ['signal', 'carbon', 4.5],
      ['carbon', 'paper', 4.5],
      ['accent-tint', 'accent-ink', 4.5],
    ];
    for (const [bgKey, fgKey, minRatio] of pairs) {
      const bgRgb = resolveDark(bgKey);
      const fgRgb = resolveDark(fgKey);
      const ratio = contrastRatio(fgRgb, bgRgb);
      assert.ok(
        ratio >= minRatio,
        `Dark theme ${fgKey} on ${bgKey} contrast ${ratio.toFixed(2)}:1 below ${minRatio}:1`
      );
    }
  });
});
