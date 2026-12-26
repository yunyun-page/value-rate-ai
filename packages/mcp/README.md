# @value-rate/mcp

Zero-dependency Model Context Protocol (stdio) server for ValueRate AI.

## Tools

- `search_models` — search verified models by query/provider/modality
- `get_task_cost` — cost per task + ValueRate score for a model and preset
- `compare_plans` — active paid plans vs API pay-as-you-go for a preset
- `breakeven` — plan breakeven runs/month and verdict
- `solve_workload` — constrained model selection (cost/quality/composite)
- `get_changes` — recent pricing/catalog briefings

## Run

```bash
npm --workspace @value-rate/mcp run build
node packages/mcp/dist/packages/mcp/src/index.js
```

The server uses the same `shared/pricing`, `shared/calculator`, and `shared/optimizer` engine as the web app.
