/**
 * ValueRate AI — 일일 동기화 파이프라인 CLI 진입점
 *
 * 실제 스테이지 구현은 scripts/sync/ 모듈 디렉터리(sources/tier1/tier2-docs/benchmarks/
 * gates/briefings/quarantine/report/index)에 있으며, 본 파일은 CLI 진입점 겸
 * 기존 내보내기 이름을 그대로 유지하는 퍼블릭 배럴(re-export) 역할을 합니다.
 *
 * Tier 1: 제조사 공식 모델 단가·컨텍스트·단종 여부 (공식 모델 카탈로그/문서)
 * Tier 2: 화이트리스트 공식 /pricing 및 한도 안내 페이지 → LLM Structured Output으로
 *         구독 요금제(PlanSchema) 검증·갱신
 *
 * 안전장치:
 * - 개별 소스 실패(403/429/타임아웃)는 기존 데이터를 유지하고 실패 로그만 기록한다 (실패 격리).
 * - 가격 50% 이상 급변 / 전체 항목 30% 이상 동시 변경 / retired 전환 / 구독료·한도 급변 시
 *   자동 커밋을 중단하고(requiresReview) Diff 요약을 리포트 파일로 남긴다.
 * - 문서에서 확인되지 않은 수치는 추측하지 않고 null을 유지한다.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { applyQuarantineOverlay } from './sync/quarantine';
import { runSync } from './sync/index';

export {
  createEvidenceQuoteVerifier,
  normalizeEvidenceText,
  verifyEvidenceQuote,
} from '../shared/evidence';

export {
  DEFAULT_TIER1_UNCHANGED_RETRY_CAP,
  DEFAULT_UNVERIFIED_QUOTE_RETRY_CAP,
  DEFAULT_UNVERIFIED_QUOTE_BASE_BACKOFF_MS,
  DEFAULT_UNVERIFIED_QUOTE_MAX_BACKOFF_MS,
  DEFAULT_UNVERIFIED_QUOTE_CAP_COOLDOWN_MS,
  MAX_CATALOG_JSON_BYTES,
  MAX_ZIP_DOWNLOAD_BYTES,
  MAX_ZIP_ENTRY_BYTES,
  MAX_ZIP_TOTAL_BYTES,
  extractZipFiles,
  hashNormalizedContent,
  readResponseBufferWithLimit,
} from './sync/sources';
export type {
  ExtractZipOptions,
  FetchFn,
  SourceFailure,
  SourceFingerprint,
  SourceFingerprintMap,
  UnverifiedQuoteRetryPolicy,
  UnverifiedQuoteRetryRecord,
  UnverifiedQuoteRetryState,
  UnverifiedQuoteRetryStatus,
} from './sync/sources';

export {
  detectOveragePolicyChanges,
  detectPlanPriceJumps,
  detectPriceJumps,
  detectRetiredTransitions,
  detectTierQualifierChanges,
  evaluateReviewGate,
} from './sync/gates';
export type {
  PlanPriceJump,
  PriceJump,
  ReviewGateResult,
} from './sync/gates';

export {
  isDerivativeModelSlug,
  isOwnFamilyModelSlug,
  meetsDynamicAutoAddCriteria,
} from './sync/tier1';
export type { CatalogPricingEntry, PriceConflict } from './sync/tier1';

export {
  applyBenchmarkScoresWithPrecedence,
  calibrateArenaElo,
  calibratePercentageScore,
  getBenchmarkSourcePriority,
  hasActiveTextModelMissingBenchmarks,
  inferBenchmarkSourceFromUrl,
  lookupBenchmarkEntry,
  lookupFallbackBenchmarkEntry,
  normalizeBenchmarkKey,
  parseArenaLeaderboardData,
  parseCsvLine,
  parseEpochBenchmarkData,
  parseFirstPartyModelCardBenchmarks,
  parseLiveBenchData,
  parseSweBenchData,
} from './sync/benchmarks';
export type { EpochBenchmarkEntry, FallbackBenchmarkEntry } from './sync/benchmarks';

export { generateModelBriefings, validateSummaryEnrichmentEntry } from './sync/briefings';

export {
  QUARANTINE_OVERLAY_REL_PATH,
  partitionSyncDatasets,
} from './sync/quarantine';
export { applyQuarantineOverlay };
export type { QuarantineOverlay } from './sync/quarantine';

export type { SyncMetrics, SyncReport, SyncSourceFetchMetric, UnscoredActiveModel } from './sync/report';

export { runSync };
export type { RunSyncOptions } from './sync/index';


const isMain =
  import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` ||
  process.argv[1]?.endsWith('sync.ts') ||
  process.argv[1]?.endsWith('sync.js');

if (isMain) {
  const args = process.argv.slice(2);
  if (args.includes('--apply-quarantine')) {
    const overlay = applyQuarantineOverlay(process.cwd());
    console.log(
      `[OK] Applied quarantine overlay (models=${overlay.models.length}, plans=${overlay.plans.length}, briefings=${overlay.briefings.length})`
    );
  } else {
    const dryRun = args.includes('--dry-run');
    const offline = args.includes('--offline');
    const { report, quarantine } = await runSync({
      dryRun,
      offline,
      alignOpenRouter: !dryRun && !offline,
    });
    const summary = {
      ...report,
      failures: report.failures.slice(0, 20),
      failuresTotal: report.failures.length,
    };
    console.log(JSON.stringify(summary, null, 2));

    mkdirSync(resolve(process.cwd(), 'reports'), { recursive: true });
    writeFileSync(
      resolve(process.cwd(), 'reports/sync-report.json'),
      `${JSON.stringify(summary, null, 2)}\n`,
      'utf-8'
    );
    if (report.warnings.length > 0) {
      for (const warning of report.warnings) {
        if (process.env.GITHUB_ACTIONS === 'true') {
          console.warn(`::warning::${warning}`);
        } else {
          console.warn(`[WARN] ${warning}`);
        }
      }
    }
    if (process.env.GITHUB_OUTPUT) {
      const reasonsLine = report.reviewReasons.join(' | ').replace(/[\r\n]+/g, ' ').slice(0, 600);
      const qModelsLine = (report.quarantinedModelIds ?? []).join(',').slice(0, 300);
      const qPlansLine = (report.quarantinedPlanIds ?? []).join(',').slice(0, 300);
      writeFileSync(
        process.env.GITHUB_OUTPUT,
        [
          `requires_review=${report.requiresReview}`,
          `global_blocked=${Boolean(report.globalBlocked)}`,
          `has_quarantine=${Boolean(quarantine)}`,
          `quarantined_models=${qModelsLine}`,
          `quarantined_plans=${qPlansLine}`,
          `clean_changed_count=${report.cleanChangedCount ?? report.changedCount}`,
          `changed_count=${report.changedCount}`,
          `failures=${report.failures.length}`,
          `warnings_count=${report.warnings.length}`,
          `unscored_active_models=${report.unscoredActiveModels.length}`,
          `review_reasons=${reasonsLine}`,
          '',
        ].join('\n'),
        { encoding: 'utf-8', flag: 'a' }
      );
    }
    if (report.requiresReview && !dryRun) {
      if (report.globalBlocked) {
        console.error(
          '[REVIEW REQUIRED — GLOBAL GATE] 전역 이상치 가드로 전체 자동 커밋을 중단합니다. reports/sync-report.json 확인 후 PR로 처리하세요.'
        );
      } else {
        console.error(
          '[REVIEW REQUIRED — QUARANTINED] 개별 이상치 엔티티만 격리했습니다. 정상 업데이트는 main에 반영되고 격리 항목은 PR로 처리됩니다.'
        );
      }
      process.exitCode = 2;
    }
  }
}