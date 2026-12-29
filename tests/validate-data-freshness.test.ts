import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { loadAndValidateDatasets } from '../scripts/validate-data.ts';
import type { Model } from '../shared/schema.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

function makeTempDataDir(mutateModels?: (models: Model[]) => void): string {
  const tempDir = mkdtempSync(join(tmpdir(), 'valuerate-freshness-opt-'));
  mkdirSync(join(tempDir, 'data'), { recursive: true });
  for (const file of ['plans.json', 'briefings.json', 'task-presets.json']) {
    const raw = readFileSync(resolve(process.cwd(), 'data', file), 'utf-8');
    writeFileSync(join(tempDir, 'data', file), raw);
  }
  const models = JSON.parse(
    readFileSync(resolve(process.cwd(), 'data/models.json'), 'utf-8')
  ) as Model[];
  if (mutateModels) mutateModels(models);
  writeFileSync(join(tempDir, 'data/models.json'), JSON.stringify(models));
  return tempDir;
}

describe('validate-data freshness option', () => {
  it('default enforces 7-day staleness while enforceFreshness:false skips age-only failures', () => {
    const referenceNowMs = Math.max(
      ...(
        JSON.parse(
          readFileSync(resolve(process.cwd(), 'data/models.json'), 'utf-8')
        ) as Model[]
      ).map((m) => Date.parse(m.lastVerifiedAt))
    );
    const staleIso = new Date(referenceNowMs - 8 * DAY_MS).toISOString();
    const tempDir = makeTempDataDir((models) => {
      models[0].lastVerifiedAt = staleIso;
      models[0].pricingProvenance.verifiedAt = staleIso;
    });
    try {
      assert.throws(
        () => loadAndValidateDatasets(tempDir, referenceNowMs),
        /lastVerifiedAt이 7일 기준을 초과해 만료/
      );
      assert.throws(
        () => loadAndValidateDatasets(tempDir, referenceNowMs, { enforceFreshness: true }),
        /lastVerifiedAt이 7일 기준을 초과해 만료/
      );
      assert.doesNotThrow(() =>
        loadAndValidateDatasets(tempDir, referenceNowMs, { enforceFreshness: false })
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('enforceFreshness:false still rejects future timestamps and >7d provenance drift', () => {
    const modelsRaw = JSON.parse(readFileSync(resolve(process.cwd(), 'data/models.json'), 'utf-8'));
    const plansRaw = JSON.parse(readFileSync(resolve(process.cwd(), 'data/plans.json'), 'utf-8'));
    const referenceNowMs = Math.max(
      ...modelsRaw.map((m: { lastVerifiedAt: string }) => Date.parse(m.lastVerifiedAt)),
      ...plansRaw.map((p: { lastVerifiedAt: string }) => Date.parse(p.lastVerifiedAt))
    );
    const futureDir = makeTempDataDir((models) => {
      models[0].lastVerifiedAt = new Date(referenceNowMs + 2 * DAY_MS).toISOString();
      models[0].pricingProvenance.verifiedAt = new Date(referenceNowMs + 2 * DAY_MS).toISOString();
    });
    try {
      assert.throws(
        () => loadAndValidateDatasets(futureDir, referenceNowMs, { enforceFreshness: false }),
        /lastVerifiedAt이 미래입니다/
      );
    } finally {
      rmSync(futureDir, { recursive: true, force: true });
    }

    const driftDir = makeTempDataDir((models) => {
      models[0].lastVerifiedAt = new Date(referenceNowMs).toISOString();
      models[0].pricingProvenance.verifiedAt = new Date(referenceNowMs - 10 * DAY_MS).toISOString();
    });
    try {
      assert.throws(
        () => loadAndValidateDatasets(driftDir, referenceNowMs, { enforceFreshness: false }),
        /차이가 7일을 초과합니다/
      );
    } finally {
      rmSync(driftDir, { recursive: true, force: true });
    }
  });

  it('production datasets pass CLI default validation without wall-clock expiry', () => {
    assert.doesNotThrow(() =>
      loadAndValidateDatasets(process.cwd(), Date.now(), { enforceFreshness: false })
    );
  });
});
