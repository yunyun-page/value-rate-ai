import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BriefingsDatasetSchema,
  CorrectionsDatasetSchema,
  ModelsDatasetSchema,
  PlansDatasetSchema,
  TaskPresetsDatasetSchema,
  findMalformedCurrencyTokens,
  type Model,
} from '../shared/schema';
import { assertAuditRegistryCoverage } from '../shared/audit-registry';
import {
  formatProvenanceSummaryLine,
  summarizePricingProvenance,
} from '../shared/provenance';
import { STALE_THRESHOLD_DAYS } from '../apps/web/src/lib/format';

const FREE_PRICING_AFTER_RE = /\$\s*0(?:\.0+)?\s*\/\s*\$\s*0(?:\.0+)?|무료|\bfree\b/i;
const PER_1M_PRICING_RE = /(?:per\s*1m|\/\s*1m\b|1m\s*(?:토큰|tokens?))/i;
const MAX_PROVENANCE_DRIFT_DAYS = 7;
// data/fx.json은 외부 API 자동 연동 없이 수동으로 관리하는 참고 스냅샷이므로
// 이 기간이 지나면 검증 CLI가 비차단 경고만 출력한다.
const FX_SNAPSHOT_STALE_WARN_DAYS = 30;

function claimsFreePricing(afterText: string): boolean {
  return FREE_PRICING_AFTER_RE.test(afterText);
}

function claimsPer1MPricing(text: string): boolean {
  return PER_1M_PRICING_RE.test(text);
}

function hasNonZeroOfficialPricing(model: Model): boolean {
  const { inputPer1M, outputPer1M, cachedInputPer1M, cacheWriteInputPer1M } = model.officialPricing;
  return (
    (inputPer1M !== null && inputPer1M > 0) ||
    (outputPer1M !== null && outputPer1M > 0) ||
    (cachedInputPer1M !== null && cachedInputPer1M > 0) ||
    (cacheWriteInputPer1M !== null && cacheWriteInputPer1M > 0)
  );
}

function usesNonTokenNativePricing(model: Model): boolean {
  const np = model.officialPricing.nativePricing;
  return np != null && np.unit !== 'per_1m_tokens';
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

function checkCurrencyProseField(
  kind: string,
  recordId: string,
  field: string,
  value: unknown
): void {
  if (typeof value !== 'string') return;
  const tokens = findMalformedCurrencyTokens(value);
  if (tokens.length > 0) {
    throw new Error(
      `${kind} "${recordId}"의 ${field} 필드에 잘린 통화 표기(${tokens.join(', ')})가 포함되어 있습니다: "${value}"`
    );
  }
}

/**
 * 셸 변수 확장 등으로 달러 기호와 정수부가 잘린 통화 표기(.75, .98 등)가
 * 데이터셋 문자열 필드에 포함되지 않았는지 검증하고 레코드 ID·필드명·토큰을 보고한다.
 */
export function assertNoMalformedCurrencyText(
  modelsRaw: unknown,
  briefingsRaw: unknown,
  plansRaw?: unknown
): void {
  if (Array.isArray(modelsRaw)) {
    for (const item of modelsRaw) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id : '<unknown>';
      const pricing =
        rec.officialPricing && typeof rec.officialPricing === 'object'
          ? (rec.officialPricing as Record<string, unknown>)
          : null;
      if (pricing) {
        checkCurrencyProseField('모델', id, 'officialPricing.unitNote', pricing.unitNote);
      }
      checkCurrencyProseField('모델', id, 'summary', rec.summary);
      checkCurrencyProseField('모델', id, 'cautionReason', rec.cautionReason);
      if (Array.isArray(rec.highlights)) {
        rec.highlights.forEach((highlight, idx) => {
          checkCurrencyProseField('모델', id, `highlights[${idx}]`, highlight);
        });
      }
    }
  }

  if (Array.isArray(briefingsRaw)) {
    for (const item of briefingsRaw) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id : '<unknown>';
      checkCurrencyProseField('브리핑', id, 'title', rec.title);
      checkCurrencyProseField('브리핑', id, 'summary', rec.summary);
      const delta =
        rec.metricsDelta && typeof rec.metricsDelta === 'object'
          ? (rec.metricsDelta as Record<string, unknown>)
          : null;
      if (delta) {
        checkCurrencyProseField('브리핑', id, 'metricsDelta.label', delta.label);
        checkCurrencyProseField('브리핑', id, 'metricsDelta.before', delta.before);
        checkCurrencyProseField('브리핑', id, 'metricsDelta.after', delta.after);
      }
    }
  }

  if (Array.isArray(plansRaw)) {
    for (const item of plansRaw) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id : '<unknown>';
      checkCurrencyProseField('플랜', id, 'quotaSummary', rec.quotaSummary);
      checkCurrencyProseField('플랜', id, 'cautionReason', rec.cautionReason);
    }
  }
}

export interface ValidateDatasetsOptions {
  /**
   * referenceNowMs 기준 STALE_THRESHOLD_DAYS 경과 여부를 오류로 처리할지 여부.
   * sync는 미변경 레코드나 static-seed의 verifiedAt을 갱신하지 않으므로,
   * 일반 CLI 검증 기본값은 false로 두고 시각 경과가 pre-sync/PR/배포를 막지 않게 한다.
   */
  enforceFreshness?: boolean;
}

export function loadAndValidateDatasets(
  rootDir = process.cwd(),
  referenceNowMs = Date.now(),
  options: ValidateDatasetsOptions = {}
) {
  const enforceFreshness = options.enforceFreshness ?? true;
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
  const correctionsPath = resolve(rootDir, 'data/corrections.json');
  const correctionsRaw = existsSync(correctionsPath)
    ? JSON.parse(readFileSync(correctionsPath, 'utf-8'))
    : [];

  assertNoMalformedCurrencyText(modelsRaw, briefingsRaw, plansRaw);

  const plans = PlansDatasetSchema.parse(plansRaw);
  const models = ModelsDatasetSchema.parse(modelsRaw);
  const briefings = BriefingsDatasetSchema.parse(briefingsRaw);
  const presets = TaskPresetsDatasetSchema.parse(presetsRaw);
  const corrections = CorrectionsDatasetSchema.parse(correctionsRaw);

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
  const nowMs = referenceNowMs;
  const oneDayMs = 24 * 60 * 60 * 1000;
  const staleThresholdMs = STALE_THRESHOLD_DAYS * oneDayMs;
  const maxDriftMs = MAX_PROVENANCE_DRIFT_DAYS * oneDayMs;
  for (const record of [...plans, ...models]) {
    const lastVerifiedMs = new Date(record.lastVerifiedAt).getTime();
    if (lastVerifiedMs > nowMs + oneDayMs) {
      throw new Error(`레코드 "${record.id}"의 lastVerifiedAt이 미래입니다: ${record.lastVerifiedAt}`);
    }
    if (enforceFreshness && nowMs - lastVerifiedMs > staleThresholdMs) {
      throw new Error(
        `레코드 "${record.id}"의 lastVerifiedAt이 ${STALE_THRESHOLD_DAYS}일 기준을 초과해 만료(stale)되었습니다: ${record.lastVerifiedAt}`
      );
    }
  }
  for (const model of models) {
    const lastVerifiedMs = new Date(model.lastVerifiedAt).getTime();
    const provVerifiedMs = new Date(model.pricingProvenance.verifiedAt).getTime();
    if (provVerifiedMs > nowMs + oneDayMs) {
      throw new Error(
        `모델 "${model.id}"의 pricingProvenance.verifiedAt이 미래입니다: ${model.pricingProvenance.verifiedAt}`
      );
    }
    if (enforceFreshness && nowMs - provVerifiedMs > staleThresholdMs) {
      throw new Error(
        `모델 "${model.id}"의 pricingProvenance.verifiedAt이 ${STALE_THRESHOLD_DAYS}일 기준을 초과해 만료(stale)되었습니다: ${model.pricingProvenance.verifiedAt}`
      );
    }
    if (Math.abs(lastVerifiedMs - provVerifiedMs) > maxDriftMs) {
      throw new Error(
        `모델 "${model.id}"의 pricingProvenance.verifiedAt(${model.pricingProvenance.verifiedAt})과 lastVerifiedAt(${model.lastVerifiedAt})의 차이가 ${MAX_PROVENANCE_DRIFT_DAYS}일을 초과합니다.`
      );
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

  const correctionIds = corrections.map((c) => c.id);
  if (new Set(correctionIds).size !== correctionIds.length) {
    throw new Error('data/corrections.json 내 중복된 correction id가 존재합니다.');
  }
  for (const correction of corrections) {
    if (correction.targetType === 'model' && !modelIds.has(correction.targetId)) {
      throw new Error(
        `정정 "${correction.id}"의 targetId "${correction.targetId}"가 models.json에 없습니다.`
      );
    }
    if (correction.targetType === 'plan' && !planIds.has(correction.targetId)) {
      throw new Error(
        `정정 "${correction.id}"의 targetId "${correction.targetId}"가 plans.json에 없습니다.`
      );
    }
    if (new Date(correction.detectedAt).getTime() > nowMs + oneDayMs) {
      throw new Error(`정정 "${correction.id}"의 detectedAt이 미래입니다.`);
    }
  }

  // 무료 단가($0/$0·무료) 브리핑이 유료 단가 모델과 모순되는지,
  // 또는 per 1M 토큰 단가 브리핑이 비토큰 nativePricing 모델과 모순되는지 교차 검증
  for (const brief of briefings) {
    if (!brief.metricsDelta) continue;
    const briefMs = new Date(brief.detectedAt).getTime();

    if (claimsFreePricing(brief.metricsDelta.after)) {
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

    if (
      claimsPer1MPricing(brief.metricsDelta.after) ||
      claimsPer1MPricing(brief.metricsDelta.label)
    ) {
      for (const mId of brief.relatedModelIds) {
        const model = modelsById.get(mId);
        if (!model || !usesNonTokenNativePricing(model)) continue;
        const supersededByNativeUnitBriefing = briefings.some(
          (other) =>
            other.id !== brief.id &&
            other.relatedModelIds.includes(mId) &&
            new Date(other.detectedAt).getTime() > briefMs &&
            other.metricsDelta !== null &&
            !claimsPer1MPricing(other.metricsDelta.after) &&
            !claimsPer1MPricing(other.metricsDelta.label)
        );
        if (!supersededByNativeUnitBriefing) {
          throw new Error(
            `브리핑 "${brief.id}"의 metricsDelta("${brief.metricsDelta.after}")가 1M 토큰 단가를 표기하지만 참조 모델 "${mId}"은 비토큰 네이티브 단위(${model.officialPricing.nativePricing!.unit})로 과금됩니다.`
          );
        }
      }
    }
  }

  assertPricingProvenanceHygiene(models);
  for (const model of models) {
    const offPeak = model.officialPricing.offPeakPricing;
    if (!offPeak) continue;
    if (!offPeak.scheduleUtc || offPeak.scheduleUtc.length === 0) {
      throw new Error(
        `모델 "${model.id}"에 offPeakPricing이 설정되어 있지만 구조화된 scheduleUtc가 누락되었습니다.`
      );
    }
    for (const [idx, win] of offPeak.scheduleUtc.entries()) {
      if (win.startMinuteUtc < 0 || win.startMinuteUtc > 1439 || win.endMinuteUtc < 1 || win.endMinuteUtc > 1440 || win.startMinuteUtc === win.endMinuteUtc) {
        throw new Error(
          `모델 "${model.id}"의 offPeakPricing.scheduleUtc[${idx}] 시간 범위가 올바르지 않습니다 (${win.startMinuteUtc}..${win.endMinuteUtc}).`
        );
      }
    }
  }
  assertAuditRegistryCoverage(models, plans);

  return { plans, models, briefings, presets, corrections };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const enforceFreshness = process.argv.includes('--enforce-freshness');
  const { plans, models, briefings, presets, corrections } = loadAndValidateDatasets(
    process.cwd(),
    Date.now(),
    { enforceFreshness }
  );
  const provenanceSummary = formatProvenanceSummaryLine(summarizePricingProvenance(models));
  console.log(
    `[OK] Zod 스키마 & 참조 무결성 검증 통과: Plans=${plans.length}, Models=${models.length}, Briefings=${briefings.length}, Presets=${presets.length}, Corrections=${corrections.length}`
  );
  console.log(`[OK] ${provenanceSummary}`);

  // FX 참고 스냅샷(data/fx.json)은 수동 관리이므로 형식·신선도를 비차단 경고로만 점검한다.
  try {
    const fxPath = resolve(process.cwd(), 'data/fx.json');
    if (existsSync(fxPath)) {
      const fx = JSON.parse(readFileSync(fxPath, 'utf8')) as {
        updatedAt?: unknown;
        rates?: unknown;
      };
      const krw = (fx.rates as Record<string, unknown> | undefined)?.KRW;
      if (typeof krw !== 'number' || !Number.isFinite(krw) || krw <= 0) {
        console.warn('[WARN] data/fx.json에 유효한 rates.KRW 숫자 환율이 없습니다.');
      } else if (typeof fx.updatedAt === 'string') {
        const ageDays = (Date.now() - Date.parse(fx.updatedAt)) / 86_400_000;
        if (Number.isFinite(ageDays) && ageDays > FX_SNAPSHOT_STALE_WARN_DAYS) {
          console.warn(
            `[WARN] data/fx.json 환율 스냅샷이 ${Math.floor(ageDays)}일 경과했습니다. 수동 갱신을 검토하세요.`
          );
        }
      }
    }
  } catch (error) {
    console.warn(`[WARN] data/fx.json 점검을 건너뜁니다: ${(error as Error).message}`);
  }
}
