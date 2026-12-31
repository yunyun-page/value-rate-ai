# Design System Master File

> **Source of truth:** `apps/web/src/styles/global.css` (`@theme`, `:root`, `[data-theme="dark"]`).
> This file is a human-readable summary — if values ever drift, update the tokens in CSS first, then sync this document.
> **Project:** ValueRate AI
> **Category:** Financial Data Directory / Developer Tool
> **Design Dials:** Variance 6/10 (Balanced / Modern) | Motion 4/10 (Standard) | Density 7/10 (Standard)
> **Last reviewed:** 2026-12-31

---

## Visual Direction

**Precision Slate & Emerald Terminal** — OLED dark-first with a crisp Swiss light mode. Both themes are first-class; dark is the default when no `valuerate-theme` preference is stored. Green/emerald marks positive value and primary actions; sky/blue marks secondary accent, selection, and interactive links.

- Default theme: dark (`data-theme="dark"` set by the inline pre-hydration script)
- Toggle stored in `localStorage.valuerate-theme` (`dark` | `light`)
- No external font or icon CDNs. All fonts are self-hosted WOFF2; CSP is hash-based per build.

---

## Color Tokens

Light theme values live in `@theme`; dark theme overrides live in `--dark-*` and are applied by `[data-theme="dark"]` (plus `prefers-color-scheme: dark` when no explicit light theme is set).

| Role | CSS Variable | Light | Dark |
|---|---|---|---|
| Page canvas | `--color-stone` | `#F8FAFC` | `#020617` |
| Surface / card | `--color-paper` | `#FFFFFF` | `#0B1120` |
| Subtle surface | `--color-stone-low` | `#F1F5F9` | `#111827` |
| Active surface | `--color-stone-hover` | `#E2E8F0` | `#1E293B` |
| High surface | `--color-stone-high` | `#CBD5E1` | `#273449` |
| Primary text | `--color-carbon` | `#0F172A` | `#F8FAFC` |
| Primary hover | `--color-carbon-hover` | `#1E293B` | `#FFFFFF` |
| Secondary text | `--color-ink-variant` | `#475569` | `#94A3B8` |
| Hairline border | `--color-hairline` | `#E2E8F0` | `#1E293B` |
| Control border | `--color-control-border` | `#64748B` | `#64748B` |
| Emerald primary | `--color-primary` | `#047857` | `#34D399` |
| Emerald hover | `--color-primary-hover` | `#065F46` | `#6EE7B7` |
| Signal / success | `--color-signal` | `#10B981` | `#047D5B` |
| Signal tint | `--color-signal-tint` | `#D1FAE5` | `#064E3B` |
| Selection accent | `--color-accent` | `#1D4ED8` | `#38BDF8` |
| Accent tint | `--color-accent-tint` | `#E0F2FE` | `#082F49` |
| Accent ink | `--color-accent-ink` | `#0C4A6E` | `#BAE6FD` |
| Caution bg / ink / border | `--color-caution-*` | `#FEF3C7` / `#78350F` / `#92400E` | `#2E2107` / `#FDE047` / `#EAB308` |
| Highlight row | `--color-highlight-row` | `#ECFDF5` | `#06281E` |

**Rules**
- Normal text must meet WCAG 2.2 AA 4.5:1 in both themes. Do not add alpha-modifier utilities (`text-ink-variant/80`, `text-accent-ink/75`, etc.) that drop below 4.5:1 on their surface; `tests/a11y-contrast-ci.test.ts` enforces the light-theme alpha check.
- Use semantic tokens (`text-carbon`, `text-ink-variant`, `bg-paper`, `bg-stone-low`, `border-hairline`), never raw hex values in components.

---

## Typography

| Role | Family | Weights | Source |
|---|---|---|---|
| Latin display/body | `Plus Jakarta Sans` | 400, 500, 600, 700 | self-hosted WOFF2 via `@fontsource` + `latin-fonts.css` |
| Korean body | `Pretendard Variable` | 400–700 | curated WOFF2 subsets (`pretendard-kr-core` / `pretendard-kr-ext`) built by `scripts/pretendard-subset.ts` |
| Numerals, labels, code | `JetBrains Mono` | 400, 500, 600 | self-hosted WOFF2 via `@fontsource` + `latin-fonts.css` |

- `--font-sans`: Plus Jakarta Sans → Pretendard Variable → system fallback
- `--font-mono`: JetBrains Mono → IBM Plex Mono → Pretendard → ui-monospace
- Numeric data uses `.tnum` / `.kpi-value` (`font-variant-numeric: tabular-nums`); section eyebrows use `.ledger-label` (mono, uppercase, 12px, 0.05em tracking).
- Display headings use `.display-h1` (600 weight, -0.03em tracking, balanced wrap).
- Font CSS must not contain unresolved `node_modules` URLs; `tests/font-bundle.test.ts` verifies every `@font-face src` resolves to an emitted `/_astro/*.woff2` asset and preloads reference real rules.

---

## Layout, Radius, Spacing & Text Tokens

- **Container:** `max-w-[1240px]`, horizontal padding `px-4` (mobile) / `px-6` (sm+)
- **Radius:** `--radius-tag: 4px`, `--radius-btn: 6px`, `--radius-card: 10px`, `--radius-pill: 9999px`
- **Text sizes:** `--text-2xs: 0.625rem` / `0.875rem` line-height, `--text-micro: 0.6875rem` / `1rem`, `--text-nav: 0.8125rem` / `1.25rem`, `--text-subpage: 2rem` / `1.15`, `--text-hero: 2.5rem` / `1.15`
- **Spacing scale used:** 4px (`--space-xs`) / 8px / 16px / 24px / 32px / 48px / 64px
- **Sticky header:** 64px tall (`h-16`), `scroll-padding-top: calc(5rem + env(safe-area-inset-top))`
- **Mobile touch targets:** primary controls ≥44px; `InfoTooltip` triggers expand to 44px on mobile and return to 24px at `sm+`; dense desktop tables may use 24–32px with spacing safeguards.
- **Breakpoints:** mobile-first; key checks at 320, 390, 768, 1024, 1280, 1440.

---

## Core Component Classes (`@layer components`)

- **Surfaces:** `.surface-frame` (paper + hairline + card radius), `.ledger-card`, `.terminal-hero` (subtle grid + hero glow)
- **Buttons:** `.vr-btn-primary`, `.vr-btn-secondary`, `.vr-btn-sm` (44px mobile / 32px desktop), `.vr-icon-btn`
- **Segmented controls / toggles:** `.vr-preset-tab`, `.vr-tier-chip`, `.vr-sort-seg`, `.vr-seg-btn`, `.vr-toggle-chip`
- **Pills & badges:** `.vr-pill` (`--active`, `--outline`, `--selected`, `--caution`), `.vr-badge` (`--signal`, `--accent`, `--caution`, `--soft`), `.vr-badge--interactive` / `.vr-badge-btn` for clickable tooltips
- **Inputs:** `.vr-input`, `.vr-select`, `input[type="range"].ramp-slider`
- **Links:** `.vr-touch-link` (44px mobile / 32px desktop), `.vr-control-outline`
- **Tables:** `.ledger-table`, `.ledger-table-region`, `.ledger-table-stacked` (card layout on mobile), `.vr-num`
- **Feedback states:** `EmptyState` (icon + title + description + reset CTA), `TableSkeleton`, `SimulatorSkeleton` (pulse skeleton, disabled under reduced motion)
- **Disabled controls:** prefer `disabled` for native controls; `TooltipButton` uses `aria-disabled="true"` so hover/focus/touch can still reveal its explanation while click actions are blocked (CSS guards `:not([aria-disabled="true"])`).

---

## Interaction & Tooltip Rules

- **No native `title` tooltips** on UI controls or badges. Use `TooltipButton` (for buttons that also perform an action) or `InfoTooltip` (for badge/info triggers). Both portal to `document.body`, enforce one open tooltip at a time, close on `Escape` / outside pointerdown, and open on hover, keyboard focus, and touch tap.
- **Touch:** tap toggles the tooltip; tapping another tooltip trigger switches to it; tapping outside closes it.
- **Focus:** global `:focus-visible` outline (`solid 2px`, accent/sky on light, emerald on dark); skip link is first Tab stop and targets `#main-content`.
- **Modals/palettes:** command palette traps Tab, closes on Escape/backdrop, restores focus to opener. Mobile header menu includes currency toggle and command palette entry.
- **Reduced motion:** `@media (prefers-reduced-motion: reduce)` collapses transitions/animations globally; component-level motion must also respect `motion-reduce:`.
- **No horizontal overflow:** verified across routes at 320px and 390px; horizontally scrollable pill strips use `.focus-safe-scroller` with 44px effective cue hit areas.

---

## Theme & Technology Notes

- **Stack:** Astro 7 static output + React islands (`client:load` for core interactive views), Tailwind CSS 4 `@theme`, Zod-validated JSON datasets.
- **Fonts:** `BaseLayout.astro` imports `latin-fonts.css` and preloads 4 Latin weights + the Korean core subset; Pretendard placeholders are rewritten at build completion.
- **CSP:** hash-based `script-src` generated by Astro (`security.csp` in `astro.config.mjs`); inline theme bootstrap is covered by its build hash; Google Fonts/CDN fonts are not used. Cloudflare edge-injected inline scripts (e.g. `window.__CF$cv$params`) cannot be hashed at build time and are a platform-level exception.
- **Performance:** calculator renders its form shell at build time and hydrates heavy break-even/routing panels behind skeletons; lazy chart/decision-pack modules use `Suspense` fallbacks.

---

## Anti-Patterns

- No light-mode-only colors; every token must be legible in both themes.
- No low-contrast alpha text below 4.5:1.
- No emojis as UI icons; use Lucide SVG icons.
- No layout-shifting hover transforms on dense tables.
- No hover-only essential information; no native `title` as the only explanation.
- No inline onload/onclick handlers (CSP hash model); interactivity lives in Astro/React modules.
- No external font CDNs or icon fonts.
