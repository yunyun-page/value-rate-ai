import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  BriefingsDatasetSchema,
  ModelsDatasetSchema,
  PlansDatasetSchema,
  TaskPresetsDatasetSchema,
  type Model,
} from '../shared/schema';
import { assertAuditRegistryCoverage } from '../shared/audit-registry';
import {
  formatProvenanceSummaryLine,
  summarizePricingProvenance,
} from '../shared/provenance';

const FREE_PRICING_AFTER_RE = /\$\s*0(?:\.0+)?\s*\/\s*\$\s*0(?:\.0+)?|무료|\bfree\b/i;

function claimsFreePricing(afterText: string): boolean {
  return FREE_PRICING_AFTER_RE.test(afterText);
}

function hasNonZeroOfficialPricing(model: Model): boolean {
  const { inputPer1M, outputPer1M, cachedInputPer1M } = model.officialPricing;
  return (
    (inputPer1M !== null && inputPer1M > 0) ||
    (outputPer1M !== null && outputPer1M > 0) ||
    (cachedInputPer1M !== null && cachedInputPer1M > 0)
  );
}

/**
 * inputPer1M과 outputPer1M이 모두 null인 모델이 multi-catalog / single-catalog
 * 단가 출처(pricingProvenance)를 잔존시키지 않도록 검증한다.
 */
export function assertPricingProvenanceHygiene(models: ReadonlyArray<Model>): void {
  for (const model of models) {
    const { inputPer1M, outputPer1M } = model.officialPricing;
    if (
      inputPer1M === null &&
      outputPer1M === null &&
      (model.pricingProvenance.tier === 'multi-catalog' ||
        model.pricingProvenance.tier === 'single-catalog')
    ) {
      throw new Error(
        `모델 "${model.id}"의 officialPricing.inputPer1M과 outputPer1M이 모두 null인데 pricingProvenance.tier가 "${model.pricingProvenance.tier}"로 남아 있습니다.`
      );
    }
  }
}

export function loadAndValidateDatasets(rootDir = process.cwd()) {
  const plansRaw = JSON.parse(
    readFileSync(resolve(rootDir, 'data/plans.json'), 'utf-8')
  );
  const modelsRaw = JSON.parse(
    readFileSync(resolve(rootDir, 'data/models.json'), 'utf-8')
  );
  const briefingsRaw = JSON.parse(
    readFileSync(resolve(rootDir, 'data/briefings.json'), 'utf-8')
  );
  const presetsRaw = JSON.parse(
    readFileSync(resolve(rootDir, 'data/task-presets.json'), 'utf-8')
  );

  const plans = PlansDatasetSchema.parse(plansRaw);
  const models = ModelsDatasetSchema.parse(modelsRaw);
  const briefings = BriefingsDatasetSchema.parse(briefingsRaw);
  const presets = TaskPresetsDatasetSchema.parse(presetsRaw);

  // 교차 참조 무결성 검증: 플랜의 includedModelIds, 브리핑의 relatedPlanIds/relatedModelIds 확인
  const planIds = new Set(plans.map((p) => p.id));
  const modelIds = new Set(models.map((m) => m.id));
  const modelsById = new Map(models.map((m) => [m.id, m]));
  const presetIds = new Set(presets.map((p) => p.id));

  if (planIds.size !== plans.length) {
    throw new Error('data/plans.json 내 중복된 plan id가 존재합니다.');
  }
  if (modelIds.size !== models.length) {
    throw new Error('data/models.json 내 중복된 model id가 존재합니다.');
  }

  // apiModelId 중복, 브리핑 ID 중복, 프리셋 id 중복, 미래 검증시각, 브리핑 날짜 불일치 검사
  const apiIds = models.map((m) => m.apiModelId);
  if (new Set(apiIds).size !== apiIds.length) {
    throw new Error('data/models.json 내 중복된 apiModelId가 존재합니다.');
  }
  const briefingIds = briefings.map((b) => b.id);
  if (new Set(briefingIds).size !== briefingIds.length) {
    throw new Error('data/briefings.json 내 중복된 briefing id가 존재합니다.');
  }
  if (presetIds.size !== presets.length) {
    throw new Error('data/task-presets.json 내 중복된 preset id가 존재합니다.');
  }
  const nowMs = Date.now();
  const oneDayMs = 24 * 60 * 60 * 1000;
  for (const record of [...plans, ...models]) {
    if (new Date(record.lastVerifiedAt).getTime() > nowMs + oneDayMs) {
      throw new Error(`레코드 "${record.id}"의 lastVerifiedAt이 미래입니다: ${record.lastVerifiedAt}`);
    }
  }
  for (const brief of briefings) {
    if (brief.date !== brief.detectedAt.slice(0, 10)) {
      throw new Error(
        `브리핑 "${brief.id}"의 date(${brief.date})가 detectedAt(${brief.detectedAt})와 일치하지 않습니다.`
      );
    }
  }

  for (const plan of plans) {
    for (const mId of plan.includedModelIds) {
      if (!modelIds.has(mId)) {
        throw new Error(
          `플랜 "${plan.id}"의 includedModelIds에 존재하지 않는 modelId "${mId}"가 참조되었습니다.`
        );
      }
    }
  }

  for (const brief of briefings) {
    for (const pId of brief.relatedPlanIds) {
      if (!planIds.has(pId)) {
        throw new Error(
          `브리핑 "${brief.id}"에 존재하지 않는 planId "${pId}"가 참조되었습니다.`
        );
      }
    }
    for (const mId of brief.relatedModelIds) {
      if (!modelIds.has(mId)) {
        throw new Error(
          `브리핑 "${brief.id}"에 존재하지 않는 modelId "${mId}"가 참조되었습니다.`
        );
      }
    }
  }

  // 무료 단가($0/$0·무료) 브리핑이 유료 단가 모델과 모순되는지 교차 검증 (후속 유료 전환 브리핑이 있으면 허용)
  for (const brief of briefings) {
    if (!brief.metricsDelta || !claimsFreePricing(brief.metricsDelta.after)) continue;
    const briefMs = new Date(brief.detectedAt).getTime();
    for (const mId of brief.relatedModelIds) {
      const model = modelsById.get(mId);
      if (!model || !hasNonZeroOfficialPricing(model)) continue;
      const supersededByPaidBriefing = briefings.some(
        (other) =>
          other.id !== brief.id &&
          other.relatedModelIds.includes(mId) &&
          new Date(other.detectedAt).getTime() > briefMs &&
          other.metricsDelta !== null &&
          !claimsFreePricing(other.metricsDelta.after)
      );
      if (!supersededByPaidBriefing) {
        throw new Error(
          `브리핑 "${brief.id}"의 metricsDelta.after("${brief.metricsDelta.after}")가 무료 단가를 표기하지만 참조 모델 "${mId}"은 유료 단가를 갖고 있습니다.`
        );
      }
    }
  }

  assertPricingProvenanceHygiene(models);
  assertAuditRegistryCoverage(models, plans);

  return { plans, models, briefings, presets };
}

if (import.meta.url.endsWith('validate-data.ts') || process.argv[1]?.endsWith('validate-data.ts')) {
  const { plans, models, briefings, presets } = loadAndValidateDatasets();
  const provenanceSummary = formatProvenanceSummaryLine(summarizePricingProvenance(models));
  console.log(
    `[OK] Zod 스키마 & 참조 무결성 검증 통과: Plans=${plans.length}, Models=${models.length}, Briefings=${briefings.length}, Presets=${presets.length}`
  );
  console.log(`[OK] ${provenanceSummary}`);
}
