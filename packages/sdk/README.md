# `@value-rate/sdk`

Zero-dependency TypeScript/ESM SDK and `value-rate` CLI for [ValueRate AI](https://valuerate-ai.yunyun.page):

- Pure pricing, breakeven, constraint optimization, two-tier routing, and router export functions (`shared/pricing.ts`, `shared/calculator.ts`, `shared/optimizer.ts`, `shared/router-export.ts`, `shared/drift.ts`)
- Zero runtime dependencies (runs in Node.js, Bun, Deno, and edge runtimes)
- Built-in snapshot loader (`loadSnapshot`, `loadChangesFeed`) with remote caching and offline local JSON support
- `value-rate` CLI binary with `optimize`, `breakeven`, `route`, and `drift` subcommands

## SDK Usage

```ts
import {
  loadSnapshot,
  solveWorkload,
  buildRoutingPolicy,
  loadChangesFeed,
  evaluateDriftPolicy,
} from '@value-rate/sdk';

const snapshot = await loadSnapshot();
const result = solveWorkload(snapshot.models, snapshot.plans, snapshot.presets, {
  presetId: 'coding',
  inputTokens: 12000,
  cachedInputTokens: 4000,
  outputTokens: 3000,
  monthlyRuns: 500,
  useBatchDiscount: false,
  objective: 'composite',
  minScore: 70,
  maxMonthlyBudgetUsd: 50,
  directBenchmarkOnly: false,
});

if (result.recommended) {
  const policy = buildRoutingPolicy({
    query: result.query,
    primary: result.recommended,
    fallback: null,
    twoTier: null,
  });
  console.log(policy);
}

const { changes } = await loadChangesFeed();
const drift = evaluateDriftPolicy(changes, {
  maxPriceIncreasePercent: 5,
  failOnLeaderChange: true,
});
console.log(drift.ok, drift.violations);
```

## CLI Usage

```bash
# Optimize a custom workload offline using local JSON snapshots
value-rate optimize \
  --snapshot-dir ./data \
  --preset coding \
  --input-tokens 12000 \
  --output-tokens 3000 \
  --monthly-runs 500 \
  --min-score 70 \
  --max-budget 50

# Compare a subscription plan vs API breakeven
value-rate breakeven --snapshot-dir ./data --plan claude-pro --preset coding --monthly-runs 200

# Export a two-tier routing policy in LiteLLM YAML format
value-rate route --snapshot-dir ./data --preset coding --mode two-tier --format litellm

# Fail CI (exit code 2) if any model price increased >5% or Pareto leader shifted
value-rate drift --changes ./dist/api/v1/changes.json --max-price-increase-pct 5 --fail-on-leader-change
```
