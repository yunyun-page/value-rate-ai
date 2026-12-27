# @value-rate/mcp

Zero-dependency Model Context Protocol (stdio) server for ValueRate AI.

## Tools

Every parameter has a self-contained `description` (and `default` where the handler applies one) in `tools/list`. Key contracts:

- `search_models` — search non-retired models (active + caution) by `query` (substring over id/apiModelId/name/provider/summary), `provider` (case-insensitive **exact** full display name, e.g. `"Google DeepMind"`, not `"google"`), `modality` (`text`/`audio`/`image`/`video`), `limit` (default 10, max 50). `count` is items returned after `limit`.
- `get_task_cost` — cost per task + ValueRate breakdown. `modelId` is the internal catalog `id` from `search_models` (not `apiModelId`), required. `presetId` defaults to `coding`. `monthlyRuns` has no default: omit it and `monthlyApiUsd` is `null` (`costPerTaskUsd` is unaffected). `executionMode: batch` applies published batch discount only (not stacked on `pricingWindow: off-peak`).
- `compare_plans` — active paid plans vs API pay-as-you-go. No required arguments (`presetId` default `coding`, `monthlyRuns` default `300`, `billingPeriod` default `monthly`). `bestDiffUsd = plan price − cheapest API cost` (> 0 → API cheaper, < 0 → subscription cheaper, `null` → no comparable priced model).
- `breakeven` — breakeven runs/month for one plan across `includedModelIds`. Only `planId` is required (`presetId` default `coding`, `monthlyRuns` default `300`).
- `solve_workload` — constrained model selection on active models at standard API rates. No required arguments (`presetId` default `coding`, `monthlyRuns` default `300`, `objective` default `composite`). `minScore`/`maxMonthlyBudgetUsd` are hard filters regardless of `objective` (non-text presets ignore `minScore` and rank by `monthlyApiUsd`). `feasibleTop` is capped at 5 items.
- `get_changes` — recent briefings sorted by `detectedAt` descending (newest detected first, not `date`), `limit` default 10, max 50, no pagination cursor. `count` is items returned.

Unknown `presetId` values fall back to the first preset in `task-presets.json`; always check the `presetId` echoed in the response.

## Run

```bash
npm --workspace @value-rate/mcp run build
node packages/mcp/dist/packages/mcp/src/index.js
```

The server uses the same `shared/pricing`, `shared/calculator`, and `shared/optimizer` engine as the web app.
