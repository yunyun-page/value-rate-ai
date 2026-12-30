#!/usr/bin/env tsx
/**
 * BerriAI/litellm 및 pydantic/genai-prices 오픈 카탈로그 교차 검증 리포트 생성 스크립트.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Model, ModelAliasEntry } from '../shared/schema';

const LITELLM_URL =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';

interface LiteLlmEntry {
  input_cost_per_token?: number;
  output_cost_per_token?: number;
  cache_read_input_token_cost?: number;
}

async function main() {
  const root = process.cwd();
  const models = JSON.parse(readFileSync(resolve(root, 'data/models.json'), 'utf8')) as Model[];
  const aliases = JSON.parse(readFileSync(resolve(root, 'data/aliases.json'), 'utf8')) as ModelAliasEntry[];
  const aliasById = new Map(aliases.map((a) => [a.canonicalId, a]));

  const res = await fetch(LITELLM_URL);
  if (!res.ok) {
    throw new Error(`LiteLLM catalog fetch failed: HTTP ${res.status}`);
  }
  const catalog = (await res.json()) as Record<string, LiteLlmEntry>;

  let matched = 0;
  let driftCount = 0;

  for (const model of models) {
    const candidates = [
      model.apiModelId,
      model.apiModelId.replace(/^[^/]+\//, ''),
      ...(aliasById.get(model.id)?.litellm ?? []),
    ];
    const hitKey = candidates.find((k) => Object.hasOwn(catalog, k));
    if (!hitKey) continue;
    matched++;
    const entry = catalog[hitKey];
    const litellmIn = entry.input_cost_per_token != null ? entry.input_cost_per_token * 1_000_000 : null;
    const officialIn = model.officialPricing.inputPer1M;
    if (litellmIn != null && officialIn != null && officialIn > 0) {
      const pct = Math.abs(litellmIn - officialIn) / officialIn;
      if (pct >= 0.5) {
        driftCount++;
        console.warn(
          `[sync-catalogs][DRIFT>=50%] ${model.id} (${hitKey}): official=$${officialIn} litellm=$${litellmIn.toFixed(4)}`
        );
      }
    }
  }

  console.log(`[sync-catalogs] litellm matched=${matched}/${models.length} drift>=50%=${driftCount}`);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
