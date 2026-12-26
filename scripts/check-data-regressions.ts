/**
 * ValueRate AI — PR 데이터 회귀 가드 (main 대비)
 *
 * PR 브랜치의 data/*.json을 origin/main 기준으로 비교해 아래 회귀를 탐지하고 exit 1로 실패시킨다.
 *  1. longContext* 필드 유실: main에서 값이 있던 longContext{Input,Cached,Output}Per1M가 null로 바뀌는 경우
 *  2. 큐레이션 요약·하이라이트 덮어쓰기: 일반 템플릿 문구로 치환되거나 세그먼트/길이가 비정상 축소되는 경우
 *  3. -batch 파생 행 중복: batchDiscountPercent가 이미 있는 모델의 "-batch" 파생 모델이 새로 추가되는 경우
 *
 * 사용법: npx tsx scripts/check-data-regressions.ts [baselineRef]
 *   baselineRef 기본값: origin/main (CI에서는 명시적으로 fetch 후 실행한다)
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ModelsDatasetSchema,
  PlansDatasetSchema,
  type Model,
  type Plan,
} from '../shared/schema';

const LONG_CONTEXT_FIELDS = [
  'longContextInputPer1M',
  'longContextCachedInputPer1M',
  'longContextOutputPer1M',
] as const;

// sync.ts의 신규 편입 템플릿 문구 — 기존 모델의 큐레이션 요약을 덮어쓰면 안 된다
const BOILERPLATE_SUMMARY_PATTERNS = [
  /자동 편입된 모델입니다/,
  /공식 모델 카탈로그에 등재된 모델입니다/,
  /공개 API 카탈로그에 신규 등재되어/,
  /Artificial Analysis Data API에서 동기화되었습니다/,
];

const BOILERPLATE_HIGHLIGHTS = new Set([
  '공식 카탈로그 등재',
  'API 카탈로그 등재',
  '공개 API 카탈로그 등재',
  '신규 모델 등재',
  'Data API 동기화',
  '종합 성능 검증',
  '카탈로그 단가 확인',
]);

const BATCH_DERIVATIVE_RE = /-batch$/i;

function gitShow(ref: string, file: string): string {
  // baseline 로드는 저장소 루트(스크립트 위치 기준)에서 실행한다 —cwd가 워킹 트리가 아닐 수 있으므로
  const rootDir = resolve(import.meta.dirname, '..');
  return execFileSync('git', ['show', `${ref}:${file}`], {
    cwd: rootDir,
    maxBuffer: 64 * 1024 * 1024,
  }).toString('utf8');
}

function gitExists(ref: string, file: string): boolean {
  const rootDir = resolve(import.meta.dirname, '..');
  try {
    execFileSync('git', ['cat-file', '-e', `${ref}:${file}`], { cwd: rootDir, stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

function loadModels(ref: string): Model[] {
  const raw = JSON.parse(gitShow(ref, 'data/models.json'));
  const parsed = ModelsDatasetSchema.safeParse(raw);
  return parsed.success ? parsed.data : (raw as Model[]);
}

function loadPlans(ref: string): Plan[] {
  const raw = JSON.parse(gitShow(ref, 'data/plans.json'));
  const parsed = PlansDatasetSchema.safeParse(raw);
  return parsed.success ? parsed.data : (raw as Plan[]);
}

function infoLength(s: string | null): number {
  return s === null ? 0 : s.trim().length;
}

function main(): void {
  const rootDir = process.cwd();
  const baselineRef = process.argv[2] ?? 'origin/main';

  let baselineModels: Model[];
  let baselinePlans: Plan[];
  try {
    baselineModels = loadModels(baselineRef);
    baselinePlans = loadPlans(baselineRef);
  } catch (err) {
    console.error(
      `[FAIL] baseline(${baselineRef}) 로드 실패 — origin/main fetch가 필요할 수 있습니다: ${err instanceof Error ? err.message : String(err)}`
    );
    process.exit(1);
  }

  const currentModels = ModelsDatasetSchema.parse(
    JSON.parse(readFileSync(resolve(rootDir, 'data/models.json'), 'utf-8'))
  );
  const currentPlans = PlansDatasetSchema.parse(
    JSON.parse(readFileSync(resolve(rootDir, 'data/plans.json'), 'utf-8'))
  );

  const baseModelById = new Map(baselineModels.map((m) => [m.id, m]));
  const basePlanById = new Map(baselinePlans.map((p) => [p.id, p]));

  const failures: string[] = [];

  // 가드 1: longContext* 유실 및 offPeakPricing 유실
  for (const model of currentModels) {
    const base = baseModelById.get(model.id);
    if (!base) continue;
    for (const field of LONG_CONTEXT_FIELDS) {
      const before = base.officialPricing[field];
      const after = model.officialPricing[field];
      if (before !== null && after === null) {
        failures.push(
          `[longContext 유실] ${model.id}.${field}: ${before} → null (baseline ${baselineRef})`
        );
      }
    }
    if (base.officialPricing.offPeakPricing != null && model.officialPricing.offPeakPricing == null) {
      failures.push(
        `[offPeakPricing 유실] ${model.id}.offPeakPricing: ${base.officialPricing.offPeakPricing.inputPer1M}/${base.officialPricing.offPeakPricing.outputPer1M} → null (baseline ${baselineRef})`
      );
    }
  }

  // 가드 2: 큐레이션 요약·하이라이트 덮어쓰기 / 비정상 축소
  for (const model of currentModels) {
    const base = baseModelById.get(model.id);
    if (!base) continue;

    const summaryWasBoilerplate = BOILERPLATE_SUMMARY_PATTERNS.some((re) => re.test(base.summary));
    const summaryNowBoilerplate = BOILERPLATE_SUMMARY_PATTERNS.some((re) => re.test(model.summary));
    if (!summaryWasBoilerplate && summaryNowBoilerplate) {
      failures.push(
        `[요약 템플릿 문구 덮어쓰기] ${model.id}: 큐레이션 요약이 일반 템플릿 문구로 치환됨 ("${model.summary.slice(0, 60)}...")`
      );
    } else if (!summaryWasBoilerplate && model.summary.length < base.summary.length * 0.5) {
      failures.push(
        `[요약 비정상 축소] ${model.id}: ${base.summary.length}자 → ${model.summary.length}자 (baseline 대비 50% 미만)`
      );
    }

    const baseHighlights = base.highlights;
    const nowHighlights = model.highlights;
    const boilerplateCount = nowHighlights.filter((h) => BOILERPLATE_HIGHLIGHTS.has(h)).length;
    const baseBoilerplateCount = baseHighlights.filter((h) => BOILERPLATE_HIGHLIGHTS.has(h)).length;
    if (boilerplateCount > baseBoilerplateCount) {
      failures.push(
        `[하이라이트 템플릿 문주 추가] ${model.id}: 일반 템플릿 해시태그 ${baseBoilerplateCount}개 → ${boilerplateCount}개`
      );
    }
    if (nowHighlights.length < baseHighlights.length) {
      failures.push(
        `[하이라이트 축소] ${model.id}: ${baseHighlights.length}개 → ${nowHighlights.length}개`
      );
    }
  }

  // 가드 3: -batch 파생 행 중복 추가
  for (const model of currentModels) {
    if (!BATCH_DERIVATIVE_RE.test(model.id) && !BATCH_DERIVATIVE_RE.test(model.apiModelId)) continue;
    if (baseModelById.has(model.id)) continue; // baseline에 이미 있었으면 기존 데이터
    // 파생 행이면.base에 같은 패밀리(base id)가 batchDiscountPercent를 갖고 있어야 '중복'으로 본다
    const baseIdGuess = model.id.replace(BATCH_DERIVATIVE_RE, '');
    const baseSibling = baseModelById.get(baseIdGuess);
    const hasBatchDiscount =
      baseSibling?.officialPricing.batchDiscountPercent != null ||
      baselineModels.some(
        (m) =>
          m.id !== model.id &&
          m.apiModelId.replace(/[^a-z0-9.]+/g, '-') === baseIdGuess &&
          m.officialPricing.batchDiscountPercent != null
      );
    if (hasBatchDiscount) {
      failures.push(
        `[-batch 파생 중복] ${model.id} (apiModelId=${model.apiModelId}): base "${baseIdGuess}"가 이미 batchDiscountPercent=${baseSibling?.officialPricing.batchDiscountPercent ?? '??'}를 갖고 있어 파생 행은 중복으로 보입니다.`
      );
    } else {
      failures.push(
        `[-batch 파생 행 추가] ${model.id} (apiModelId=${model.apiModelId}): baseline에 없던 -batch 파생 행이 추가됨 — 별도 승인 필요`
      );
    }
  }

  // 플랜 quotaSummary 정보 손실 (baseline 대비 90% 미만으로 shorten — ';' 등 다른 구분자로 상세해진 경우는 허용)
  for (const plan of currentPlans) {
    const base = basePlanById.get(plan.id);
    if (!base) continue;
    if (
      plan.quotaSummary !== null &&
      base.quotaSummary !== null &&
      infoLength(plan.quotaSummary) < infoLength(base.quotaSummary) * 0.9
    ) {
      failures.push(
        `[quotaSummary 정보 손실] ${plan.id}: ${infoLength(base.quotaSummary)}자 → ${infoLength(plan.quotaSummary)}자`
      );
    }
  }

  if (failures.length > 0) {
    console.error(`[FAIL] 데이터 회귀 ${failures.length}건 감지 (baseline: ${baselineRef})\n`);
    for (const f of failures) console.error('  - ' + f);
    process.exit(1);
  }

  console.log(
    `[OK] 데이터 회귀 가드 통과 (baseline: ${baselineRef}, models=${currentModels.length}, plans=${currentPlans.length})`
  );
}

main();