import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface TokenViolation {
  rule:
    | 'arbitrary-radius'
    | 'arbitrary-font-size'
    | 'raw-ui-hex'
    | 'raw-css-color'
    | 'dead-css-primitive'
    | 'inline-scrollbar-hack'
    | 'inline-overlay-shadow'
    | 'hairline-interactive-control'
    | 'raw-performance-tier'
    | 'duplicate-empty-state';
  file: string;
  line: number;
  match: string;
  message: string;
}

export interface TokenAuditResult {
  filesScanned: number;
  violations: TokenViolation[];
}

function walkFiles(dir: string, exts: Set<string>, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, exts, out);
    } else if (exts.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

function lineNumberAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

type InteractiveControlTag = 'input' | 'select' | 'button' | 'summary' | 'a';

/**
 * Scans JSX / Astro markup for interactive control opening tags
 * (`<input>`, `<select>`, `<button>`, `<summary>`, and bordered `<a>`),
 * tracking `{...}` expression depth and quoted strings so multi-line attributes
 * and arrow functions (`=>`) inside handlers do not prematurely terminate a tag.
 */
function findHairlineInteractiveControls(
  content: string
): Array<{ tag: InteractiveControlTag; index: number; match: string }> {
  const results: Array<{ tag: InteractiveControlTag; index: number; match: string }> = [];
  const tagStartRe = /<(input|select|button|summary|a)(?=[\s/>])/g;
  let match: RegExpExecArray | null;

  while ((match = tagStartRe.exec(content)) !== null) {
    const tag = match[1] as InteractiveControlTag;
    const startIdx = match.index;
    let i = startIdx + match[0].length;
    let braceDepth = 0;
    let quote: '"' | "'" | '`' | null = null;

    while (i < content.length) {
      const ch = content[i];
      const next = content[i + 1];

      if (quote) {
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === quote) {
          quote = null;
        }
        i += 1;
        continue;
      }

      // Skip line / block comments inside JSX expression blocks
      if (braceDepth > 0 && ch === '/' && next === '/') {
        i += 2;
        while (i < content.length && content[i] !== '\n') i += 1;
        continue;
      }
      if (braceDepth > 0 && ch === '/' && next === '*') {
        i += 2;
        while (i + 1 < content.length && !(content[i] === '*' && content[i + 1] === '/')) {
          i += 1;
        }
        i += 2;
        continue;
      }

      if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
        i += 1;
        continue;
      }

      if (ch === '{') {
        braceDepth += 1;
        i += 1;
        continue;
      }

      if (ch === '}' && braceDepth > 0) {
        braceDepth -= 1;
        i += 1;
        continue;
      }

      if (braceDepth === 0 && ch === '>') {
        const tagSlice = content.slice(startIdx, i + 1);
        const hairlineMatch = /\bborder-hairline\b/.exec(tagSlice);
        if (hairlineMatch) {
          results.push({
            tag,
            index: startIdx + hairlineMatch.index,
            match: `<${tag} ... border-hairline>`,
          });
        }
        break;
      }

      i += 1;
    }
  }

  return results;
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

/**
 * Replaces the interior of `@theme { ... }` and `:root { ... }` blocks with
 * whitespace (preserving newlines) so raw color checks only inspect rules
 * outside token definition blocks.
 */
function maskTokenBlocks(css: string): string {
  const chars = css.split('');
  const blockStartRe = /(@theme|:root)\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = blockStartRe.exec(css)) !== null) {
    let i = match.index + match[0].length;
    let depth = 1;
    while (i < chars.length && depth > 0) {
      if (chars[i] === '{') depth += 1;
      else if (chars[i] === '}') depth -= 1;
      if (depth > 0 && chars[i] !== '\n') {
        chars[i] = ' ';
      }
      i += 1;
    }
  }
  return chars.join('');
}

const INTERACTIVE_VR_CLASS_RE =
  /\.(vr-(?:preset-tab|tier-chip|sort-seg|btn(?:-[a-z0-9-]+)?|touch-link|card-title-btn|pill(?:--[a-z0-9-]+)?|badge-btn|badge--interactive|plan-chip|input|select|icon-btn|control-outline|chip-link))\b/;

/**
 * Scans CSS rules outside `@theme` / `:root` (descending into `@layer`,
 * `@media`, `@supports`, and `@container` blocks) and flags interactive
 * `.vr-*` control primitives that reference `--color-hairline`.
 */
function findHairlineInteractiveCssPrimitives(
  css: string
): Array<{ selector: string; index: number }> {
  const results: Array<{ selector: string; index: number }> = [];
  let preludeStart = 0;
  let i = 0;

  while (i < css.length) {
    const ch = css[i];

    if (ch === ';') {
      preludeStart = i + 1;
      i += 1;
      continue;
    }

    if (ch === '}') {
      preludeStart = i + 1;
      i += 1;
      continue;
    }

    if (ch === '{') {
      const prelude = css.slice(preludeStart, i).trim();

      if (prelude.startsWith('@')) {
        if (/^@(?:keyframes|property)\b/i.test(prelude)) {
          let depth = 1;
          i += 1;
          while (i < css.length && depth > 0) {
            if (css[i] === '{') depth += 1;
            else if (css[i] === '}') depth -= 1;
            i += 1;
          }
          preludeStart = i;
          continue;
        }
        // Container at-rule (@layer, @media, @supports, @container): descend inside
        preludeStart = i + 1;
        i += 1;
        continue;
      }

      // Style rule block: find matching '}'
      const bodyStart = i + 1;
      let depth = 1;
      let j = bodyStart;
      while (j < css.length && depth > 0) {
        if (css[j] === '{') depth += 1;
        else if (css[j] === '}') depth -= 1;
        j += 1;
      }
      const bodyEnd = j - 1;
      const body = css.slice(bodyStart, bodyEnd);

      const interactiveClassMatch = INTERACTIVE_VR_CLASS_RE.exec(prelude);
      const anyVrClassMatch = !interactiveClassMatch ? /\.(vr-[a-z0-9-]+)\b/.exec(prelude) : null;
      const isInteractivePrimitive =
        Boolean(interactiveClassMatch) ||
        (Boolean(anyVrClassMatch) && /\bcursor\s*:\s*pointer\b/.test(body));

      if (isInteractivePrimitive) {
        const selectorName = `.${(interactiveClassMatch ?? anyVrClassMatch)![1]}`;
        const hairlineRe = /--color-hairline\b/g;
        for (const m of body.matchAll(hairlineRe)) {
          results.push({
            selector: selectorName,
            index: bodyStart + (m.index ?? 0),
          });
        }
      }

      i = j;
      preludeStart = i;
      continue;
    }

    i += 1;
  }

  return results;
}

export function auditDesignTokens(rootDir: string): TokenAuditResult {
  const monorepoSrcDir = path.join(rootDir, 'apps', 'web', 'src');
  const srcDir = fs.existsSync(monorepoSrcDir) ? monorepoSrcDir : path.join(rootDir, 'src');
  const uiFiles = walkFiles(srcDir, new Set(['.astro', '.tsx', '.ts']));
  const cssPath = path.join(srcDir, 'styles', 'global.css');
  const violations: TokenViolation[] = [];

  const allUiSourceParts: string[] = [];

  for (const absPath of uiFiles) {
    const relPath = path.relative(rootDir, absPath);
    const content = fs.readFileSync(absPath, 'utf8');
    allUiSourceParts.push(content);

    // 1. Arbitrary rounded-[...]
    const radiusRe = /\b(?:[a-z0-9_-]+:)*rounded-\[[^\]]+\]/g;
    for (const m of content.matchAll(radiusRe)) {
      violations.push({
        rule: 'arbitrary-radius',
        file: relPath,
        line: lineNumberAt(content, m.index ?? 0),
        match: m[0],
        message: 'Use Citrus Ledger radius tokens (rounded-tag, rounded-btn, rounded-card, rounded-full).',
      });
    }

    // 2. Arbitrary text-[...] font sizes (px, rem, em, clamp, etc.)
    const fontSizeRe = /\b(?:[a-z0-9_-]+:)*text-\[\s*(?:[0-9.]+(?:px|rem|em|%)|clamp\([^)]+\))\s*\]/g;
    for (const m of content.matchAll(fontSizeRe)) {
      violations.push({
        rule: 'arbitrary-font-size',
        file: relPath,
        line: lineNumberAt(content, m.index ?? 0),
        match: m[0],
        message: 'Use standard Tailwind text scale, @theme typography tokens, or semantic classes (e.g. .kpi-value).',
      });
    }

    // 3. Raw hex colors in UI markup (.astro, .tsx)
    if (absPath.endsWith('.astro') || absPath.endsWith('.tsx')) {
      const hexRe = /#[0-9a-fA-F]{3,8}\b/g;
      for (const m of content.matchAll(hexRe)) {
        violations.push({
          rule: 'raw-ui-hex',
          file: relPath,
          line: lineNumberAt(content, m.index ?? 0),
          match: m[0],
          message: 'Use Citrus Ledger @theme color utilities or CSS variables instead of raw hex literals.',
        });
      }

      // 6. Inline scrollbar-hiding hacks
      const scrollbarRe = /\[scrollbar-width:none\]|\[&::-webkit-scrollbar\]:hidden/g;
      for (const m of content.matchAll(scrollbarRe)) {
        violations.push({
          rule: 'inline-scrollbar-hack',
          file: relPath,
          line: lineNumberAt(content, m.index ?? 0),
          match: m[0],
          message: 'Use the shared .pill-scroller primitive instead of inline scrollbar hacks.',
        });
      }

      // 7. Inline --shadow-overlay style attributes
      const overlayShadowRe = /box-?shadow\s*:\s*['"]?var\(--shadow-overlay\)/gi;
      for (const m of content.matchAll(overlayShadowRe)) {
        violations.push({
          rule: 'inline-overlay-shadow',
          file: relPath,
          line: lineNumberAt(content, m.index ?? 0),
          match: m[0],
          message: 'Use the Tailwind shadow-overlay utility instead of inline box-shadow styles.',
        });
      }

      // 8. Interactive controls (<input>, <select>, <button>, <summary>, bordered <a>) using low-contrast border-hairline
      for (const hit of findHairlineInteractiveControls(content)) {
        const suggestion =
          hit.tag === 'input' || hit.tag === 'select'
            ? `Use the shared .vr-${hit.tag} primitive (border-control-border) instead of border-hairline on <${hit.tag}> controls.`
            : `Use a shared interactive control primitive (.vr-control-outline, .vr-plan-chip, .vr-icon-btn) with --color-control-border instead of border-hairline on <${hit.tag}> controls.`;
        violations.push({
          rule: 'hairline-interactive-control',
          file: relPath,
          line: lineNumberAt(content, hit.index),
          match: hit.match,
          message: suggestion,
        });
      }

      // 9. Raw {*.performanceTier} interpolation in JSX / Astro markup instead of PERFORMANCE_TIER_LABELS
      const rawTierRe =
        /\{\s*[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*\??\.performanceTier\s*\}/g;
      for (const m of content.matchAll(rawTierRe)) {
        violations.push({
          rule: 'raw-performance-tier',
          file: relPath,
          line: lineNumberAt(content, m.index ?? 0),
          match: m[0],
          message:
            'Map performanceTier through PERFORMANCE_TIER_LABELS from src/lib/format.ts instead of interpolating raw enum keys.',
        });
      }

      // 10. Duplicated surface-frame empty-state containers outside src/components/EmptyState.tsx
      const normalizedRelPath = relPath.split(path.sep).join('/');
      if (
        normalizedRelPath !== 'src/components/EmptyState.tsx' &&
        normalizedRelPath !== 'apps/web/src/components/EmptyState.tsx'
      ) {
        const classAttrRe = /\bclass(?:Name)?\s*=\s*(?:"([^"]*)"|'([^']*)'|`([^`]*)`)/g;
        for (const m of content.matchAll(classAttrRe)) {
          const cls = m[1] ?? m[2] ?? m[3] ?? '';
          if (/\bsurface-frame\b/.test(cls) && /\btext-center\b/.test(cls) && /\bp-10\b/.test(cls)) {
            violations.push({
              rule: 'duplicate-empty-state',
              file: relPath,
              line: lineNumberAt(content, m.index ?? 0),
              match: m[0],
              message:
                'Use the shared <EmptyState> component from src/components/EmptyState.tsx instead of duplicating surface-frame empty-state markup.',
            });
          }
        }
      }
    }
  }

  // 4 & 5. Inspect src/styles/global.css
  if (fs.existsSync(cssPath)) {
    const relCssPath = path.relative(rootDir, cssPath);
    const rawCss = fs.readFileSync(cssPath, 'utf8');
    const cleanCss = stripCssComments(rawCss);
    const outsideTokens = maskTokenBlocks(cleanCss);

    // 4. Raw hex / rgb / rgba colors outside @theme and :root
    const cssColorRe = /#[0-9a-fA-F]{3,8}\b|rgba?\(\s*\d+/g;
    for (const m of outsideTokens.matchAll(cssColorRe)) {
      violations.push({
        rule: 'raw-css-color',
        file: relCssPath,
        line: lineNumberAt(outsideTokens, m.index ?? 0),
        match: m[0],
        message: 'Define raw color values in @theme or :root and reference them via var(...).',
      });
    }

    // 5. Interactive .vr-* CSS primitives using low-contrast --color-hairline
    for (const hit of findHairlineInteractiveCssPrimitives(outsideTokens)) {
      violations.push({
        rule: 'hairline-interactive-control',
        file: relCssPath,
        line: lineNumberAt(outsideTokens, hit.index),
        match: `${hit.selector} (--color-hairline)`,
        message: `Interactive CSS primitive ${hit.selector} must use var(--color-control-border) instead of var(--color-hairline).`,
      });
    }

    // 6. Dead custom CSS primitives in global.css
    const allUiSource = allUiSourceParts.join('\n');
    const primitiveRe =
      /(?:^|[\s,{])\.((?:vr|surface|ledger|two-tone)-[a-z0-9-]+|pill-scroller|kpi-value|display-h1|subpage-header|tnum|brand-lockup|ramp-slider)\b/gm;
    const seenClasses = new Map<string, number>();
    for (const m of cleanCss.matchAll(primitiveRe)) {
      const cls = m[1];
      if (!seenClasses.has(cls)) {
        seenClasses.set(cls, lineNumberAt(cleanCss, m.index ?? 0));
      }
    }
    for (const [cls, line] of seenClasses) {
      const usageRe = new RegExp(`(?<![a-zA-Z0-9_-])${cls.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}(?![a-zA-Z0-9_-])`);
      if (!usageRe.test(allUiSource)) {
        violations.push({
          rule: 'dead-css-primitive',
          file: relCssPath,
          line,
          match: `.${cls}`,
          message: `CSS primitive .${cls} is defined in global.css but never referenced in src/.`,
        });
      }
    }
  }

  return {
    filesScanned: uiFiles.length + (fs.existsSync(cssPath) ? 1 : 0),
    violations,
  };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const result = auditDesignTokens(rootDir);

  if (result.violations.length === 0) {
    console.log(
      `[check:tokens] OK — ${result.filesScanned} files scanned, 0 design-token violations.`
    );
    process.exit(0);
  }

  console.error(
    `[check:tokens] FAILED — found ${result.violations.length} violation(s) across ${result.filesScanned} files:`
  );
  for (const v of result.violations) {
    console.error(`  - [${v.rule}] ${v.file}:${v.line} (${v.match}): ${v.message}`);
  }
  process.exit(1);
}
