#!/usr/bin/env tsx
/**
 * OpenRouter Public API 기준 가격 동기화 스크립트.
 * - 모든 매칭 모델의 hosts[] OpenRouter 항목을 최신 단가로 갱신한다.
 * - 유료 텍스트 모델(!:free && modality==='text')은 officialPricing을
 *   OpenRouter 표준 서비스 티어 엔드포인트 중 현재 최저 실효 청구가로 동기화한다.
 *   (pricing.discount 적용, flex/priority 등 비표준 티어 제외)
 * - longContext* / batchDiscountPercent / summary / highlights는 보존한다.
 * - offPeakPricing이 새 기본 단가를 초과하면 ModelSchema 불변조건에 맞춰 비율 보정한다.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Model, ModelAliasEntry } from '../shared/schema';
import {
  applyOpenRouterPricing,
  OPENROUTER_MODELS_URL,
  type OpenRouterCatalogPayload,
} from './openrouter-sync';

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const skipEndpoints = process.argv.includes('--skip-endpoints');
  const root = process.cwd();

  const modelsRes = await fetch(OPENROUTER_MODELS_URL, { signal: AbortSignal.timeout(15_000) });
  if (!modelsRes.ok) {
    throw new Error(`OpenRouter fetch failed: HTTP ${modelsRes.status}`);
  }
  const payload = (await modelsRes.json()) as OpenRouterCatalogPayload;

  const modelsPath = resolve(root, 'data/models.json');
  const aliasesPath = resolve(root, 'data/aliases.json');
  const models = JSON.parse(readFileSync(modelsPath, 'utf8')) as Model[];
  const aliases = JSON.parse(readFileSync(aliasesPath, 'utf8')) as ModelAliasEntry[];

  const summary = await applyOpenRouterPricing({
    models,
    aliases,
    catalog: payload,
    nowIso: new Date().toISOString(),
    fetchFn: globalThis.fetch,
    skipEndpoints,
  });

  if (!dryRun) {
    writeFileSync(modelsPath, `${JSON.stringify(models, null, 2)}\n`, 'utf8');
  }
  console.log(
    `[sync-openrouter] matchedHosts=${summary.matchedHosts} updatedBasePrices=${summary.updatedBasePrices} updatedBaseFromEndpoints=${summary.updatedBaseFromEndpoints} endpointModels=${summary.endpointModelsFetched} subHosts=${summary.totalSubHosts} zdrEntries=${summary.zdrEntries} dryRun=${dryRun}`
  );
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
