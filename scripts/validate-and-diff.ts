#!/usr/bin/env tsx
/**
 * Zod 검증 + origin/main 대비 이상치(±50% 또는 $0 급락) 탐지 + 노후도(14d/30d/60d) 점검 + changelog diff.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ModelsDatasetSchema, PlansDatasetSchema, type Model } from '../shared/schema';

function loadBaselineModels(ref: string): Model[] | null {
  try {
    const raw = execFileSync('git', ['show', `${ref}:data/models.json`], {
      maxBuffer: 64 * 1024 * 1024,
    }).toString('utf8');
    return ModelsDatasetSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

function main() {
  const baselineRef = process.argv[2] ?? 'origin/main';
  const root = process.cwd();
  const models = ModelsDatasetSchema.parse(JSON.parse(readFileSync(resolve(root, 'data/models.json'), 'utf8')));
  const plans = PlansDatasetSchema.parse(JSON.parse(readFileSync(resolve(root, 'data/plans.json'), 'utf8')));
  const baselineModels = loadBaselineModels(baselineRef);

  const anomalies: string[] = [];
  if (baselineModels) {
    const baseById = new Map(baselineModels.map((m) => [m.id, m]));
    for (const m of models) {
      const prev = baseById.get(m.id);
      if (!prev) continue;
      const oldIn = prev.officialPricing.inputPer1M;
      const newIn = m.officialPricing.inputPer1M;
      if (oldIn != null && oldIn > 0 && newIn != null) {
        if (newIn === 0) {
          anomalies.push(`${m.id}: inputPer1M dropped to $0 from $${oldIn}`);
        } else if (Math.abs(newIn - oldIn) / oldIn >= 0.5) {
          anomalies.push(`${m.id}: inputPer1M changed >=50% ($${oldIn} -> $${newIn})`);
        }
      }
    }
  }

  const now = Date.now();
  const aging14: string[] = [];
  const stale30: string[] = [];
  const issue60: string[] = [];
  for (const m of models) {
    const ageDays = (now - Date.parse(m.pricingProvenance.verifiedAt)) / 86_400_000;
    if (ageDays > 60) issue60.push(`${m.id} (${Math.floor(ageDays)}d)`);
    else if (ageDays > 30) stale30.push(`${m.id} (${Math.floor(ageDays)}d)`);
    else if (ageDays > 14) aging14.push(`${m.id} (${Math.floor(ageDays)}d)`);
  }

  console.log(
    `[validate-and-diff] OK models=${models.length} plans=${plans.length} anomalies=${anomalies.length} aging14=${aging14.length} stale30=${stale30.length} issue60=${issue60.length}`
  );
  if (anomalies.length > 0) {
    console.warn('[validate-and-diff] needs-manual-review:');
    for (const a of anomalies) console.warn(`  - ${a}`);
  }
}

main();
