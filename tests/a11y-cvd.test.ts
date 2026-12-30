import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const cssPath = resolve(process.cwd(), 'apps/web/src/styles/global.css');

function hexToRgb(hex: string): [number, number, number] | null {
  const raw = hex.replace('#', '');
  if (raw.length !== 6) return null;
  return [
    Number.parseInt(raw.slice(0, 2), 16),
    Number.parseInt(raw.slice(2, 4), 16),
    Number.parseInt(raw.slice(4, 6), 16),
  ];
}

function srgbToLinear(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance(rgb: [number, number, number]): number {
  return 0.2126 * srgbToLinear(rgb[0]) + 0.7152 * srgbToLinear(rgb[1]) + 0.0722 * srgbToLinear(rgb[2]);
}

// Protanopia simulation matrix (LMS -> reduced dichromacy approximation)
function simulateCvd(rgb: [number, number, number], type: 'protanopia' | 'deuteranopia'): [number, number, number] {
  const [r, g, b] = rgb.map((c) => c / 255);
  let out: [number, number, number];
  if (type === 'protanopia') {
    out = [0.567 * r + 0.433 * g, 0.558 * r + 0.442 * g, b];
  } else {
    out = [0.625 * r + 0.375 * g, 0.7 * r + 0.3 * g, b];
  }
  return [
    Math.min(255, Math.max(0, Math.round(out[0] * 255))),
    Math.min(255, Math.max(0, Math.round(out[1] * 255))),
    Math.min(255, Math.max(0, Math.round(out[2] * 255))),
  ];
}

function contrast(a: [number, number, number], b: [number, number, number]): number {
  const lighter = Math.max(luminance(a), luminance(b));
  const darker = Math.min(luminance(a), luminance(b));
  return (lighter + 0.05) / (darker + 0.05);
}

describe('color-vision-deficiency CI', () => {
  it('keeps primary/accent distinguishable under protanopia and deuteranopia simulations', () => {
    const css = readFileSync(cssPath, 'utf-8');
    const themeMatch = css.match(/@theme\s*\{([\s\S]*?)\n\}/);
    assert.ok(themeMatch);
    const colors: Record<string, string> = {};
    for (const line of themeMatch[1].split('\n')) {
      const m = line.match(/--color-(primary|accent|signal|caution-ink):\s*(#[0-9a-fA-F]{3,8})\s*;?/);
      if (m) colors[m[1]] = m[2];
    }
    const primary = hexToRgb(colors.primary);
    const accent = hexToRgb(colors.accent);
    assert.ok(primary && accent, 'missing primary/accent tokens');
    for (const type of ['protanopia', 'deuteranopia'] as const) {
      const simulatedPrimary = simulateCvd(primary, type);
      const simulatedAccent = simulateCvd(accent, type);
      const delta = Math.abs(luminance(simulatedPrimary) - luminance(simulatedAccent));
      assert.ok(
        delta > 0.02,
        `${type} simulation leaves primary/accent nearly indistinguishable (luminance delta ${delta.toFixed(4)})`
      );
      const ratio = contrast(simulatedPrimary, simulatedAccent);
      assert.ok(ratio > 1.2, `${type} simulated primary/accent contrast ${ratio.toFixed(2)} too low`);
    }
  });
});
