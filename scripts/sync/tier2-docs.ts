import { getUnverifiedQuoteRetryStatus, recordUnverifiedQuoteAttempt, clearUnverifiedQuoteRetry, DEFAULT_UNVERIFIED_QUOTE_RETRY_CAP, type DocFetchCache, type SourceFailure, type SourceFingerprint, type SourceFingerprintMap, type UnverifiedQuoteRetryTracker } from './sources';
import { PlanDocExtractionSchema } from '../../shared/schema';
import { z } from 'zod';
import { isFirstPartyUrl, type Plan } from '../../shared/schema';
import {
  PlanDocExtractionBatchSchema,
  buildPlanExtractionPrompt,
  collectPlanEvidenceRequirements,
  verifyExtractedQuoteDetailed,
} from '../../shared/doc-extraction';
import {
  createDetailedEvidenceQuoteVerifier,
  formatEvidenceFailureList,
  formatEvidenceQuoteFailure,
  summarizeEvidenceSource,
  type DetailedEvidenceQuoteVerifier,
  type EvidenceQuoteCheckResult,
} from '../../shared/evidence';
import { DEFAULT_HTTP_CONCURRENCY, mapWithConcurrency } from '../concurrency';
import { GeminiClient } from '../gemini-client';
export type PlanExtractionWithId = z.infer<typeof PlanDocExtractionSchema> & {
  url: string;
  planId: string;
};


export async function runTier2Plans(
  plans: Plan[],
  docCache: DocFetchCache,
  failures: SourceFailure[],
  notes: string[],
  nowIso: string,
  verifiedPlanIds: string[],
  fingerprints: SourceFingerprintMap,
  geminiClient: GeminiClient | null,
  concurrency = DEFAULT_HTTP_CONCURRENCY,
  retryTracker: UnverifiedQuoteRetryTracker = { state: {}, changed: false },
  maxUnverifiedQuoteRetries = DEFAULT_UNVERIFIED_QUOTE_RETRY_CAP
): Promise<{
  extractions: Map<string, PlanExtractionWithId[]>;
  fingerprintChanged: boolean;
  updatedFingerprints: SourceFingerprintMap;
}> {
  const extractions = new Map<string, PlanExtractionWithId[]>();
  const docUrls = [...new Set(plans.flatMap((p) => p.sourceUrls))].filter(isFirstPartyUrl);
  let fingerprintChanged = false;
  let skippedUnchanged = 0;
  const updatedFingerprints: SourceFingerprintMap = {};

  const fetchResults = await mapWithConcurrency(docUrls, concurrency, async (url) => ({
    url,
    res: await docCache.fetchForSource('tier2-doc', url),
  }));

  const changedPages: Array<{ url: string; text: string; pendingFingerprint: SourceFingerprint }> = [];
  for (const { url, res } of fetchResults) {
    if (!res.ok) {
      failures.push(res.failure);
      continue;
    }
    if (!res.changed || !res.text || !res.pendingFingerprint) {
      if (res.unchangedFingerprint) {
        fingerprints[url] = res.unchangedFingerprint;
        updatedFingerprints[url] = res.unchangedFingerprint;
        fingerprintChanged = true;
      }
      if (!res.changed) {
        for (const plan of plans) {
          if (plan.status === 'active' && plan.sourceUrls.includes(url)) {
            plan.lastVerifiedAt = nowIso;
            if (!verifiedPlanIds.includes(plan.id)) verifiedPlanIds.push(plan.id);
          }
        }
      }
      skippedUnchanged++;
      continue;
    }
    if (!geminiClient) {
      // LLM 미설정 시 해시를 저장하지 않아 키 설정 후 다음 실행에서 자동 추출되도록 한다
      notes.push(`Tier2 문서 수집 OK (LLM 미설정 — 추출 및 해시 저장 생략): ${url}`);
      continue;
    }
    changedPages.push({ url, text: res.text, pendingFingerprint: res.pendingFingerprint });
  }
  if (skippedUnchanged > 0) {
    notes.push(`Tier2 변경 없음 스킵 (${skippedUnchanged}개 URL — AI 호출 0회)`);
  }
  if (!geminiClient || changedPages.length === 0) {
    return { extractions, fingerprintChanged, updatedFingerprints };
  }

  const extractionPages: Array<{
    url: string;
    text: string;
    pendingFingerprint: SourceFingerprint;
  }> = [];
  for (const page of changedPages) {
    const retryStatus = getUnverifiedQuoteRetryStatus(
      retryTracker,
      page.url,
      page.pendingFingerprint.contentHash,
      maxUnverifiedQuoteRetries,
      nowIso
    );
    if (retryStatus.capped) {
      notes.push(
        `Tier2 근거 인용 미검증 재시도 상한 도달 — 추출 생략: ${page.url} (${retryStatus.attempts}/${maxUnverifiedQuoteRetries})`
      );
      continue;
    }
    if (retryStatus.backoffSkipped) {
      const minutes = Math.max(1, Math.ceil(retryStatus.retryAfterMs / 60_000));
      notes.push(
        `Tier2 근거 인용 미검증 백오프 대기 — 추출 생략: ${page.url} (실패 ${retryStatus.attempts}회, 재시도까지 약 ${minutes}분)`
      );
      continue;
    }
    extractionPages.push(page);
  }
  if (extractionPages.length === 0) {
    return { extractions, fingerprintChanged, updatedFingerprints };
  }

  const plansByUrl = new Map<string, Plan[]>();
  for (const p of extractionPages) {
    plansByUrl.set(
      p.url,
      plans.filter((pl) => pl.sourceUrls.includes(p.url))
    );
  }
  type PageEvaluation = {
    entries: PlanExtractionWithId[];
    verifiedCount: number;
    valid: boolean;
    failures: string[];
  };

  const evaluatePageResults = (
    results: z.infer<typeof PlanDocExtractionBatchSchema>['results'],
    pageUrl: string,
    targetPlans: Plan[],
    verifyQuote: DetailedEvidenceQuoteVerifier
  ): PageEvaluation => {
    const entries: PlanExtractionWithId[] = [];
    const failures: string[] = [];
    let seen = false;
    let hasInvalid = false;
    let verifiedCount = 0;

    for (const item of results) {
      if (item.url !== pageUrl) continue;
      const targetPlan = targetPlans.find((pl) => pl.id === item.planId);
      if (!targetPlan) continue;
      seen = true;
      const trimmedQuota =
        item.quotaSummary !== null && item.quotaSummary.trim().length > 0
          ? item.quotaSummary.trim()
          : null;
      const hasAnyValue =
        item.monthlyPriceUsd !== null ||
        item.annualMonthlyPriceUsd !== null ||
        trimmedQuota !== null ||
        (item.overagePolicy !== null && item.overagePolicy !== 'unknown') ||
        item.monthlyCreditAllowanceUsd !== null ||
        item.overageCreditMultiplier !== null ||
        item.isDeprecatedOrRetired;
      const expectedRequirements = collectPlanEvidenceRequirements(item, targetPlan);
      const quoteCheck: EvidenceQuoteCheckResult = hasAnyValue
        ? verifyExtractedQuoteDetailed(verifyQuote, item.evidenceQuote, expectedRequirements)
        : verifyQuote(item.evidenceQuote);
      const quoteVerified = quoteCheck.ok;
      if (quoteVerified) verifiedCount++;
      if (!quoteVerified) {
        failures.push(`${item.planId}=${formatEvidenceQuoteFailure(quoteCheck)}`);
      }
      if (hasAnyValue && !quoteVerified) {
        hasInvalid = true;
      } else {
        entries.push({
          url: item.url,
          planId: item.planId,
          monthlyPriceUsd: item.monthlyPriceUsd,
          annualMonthlyPriceUsd: item.annualMonthlyPriceUsd,
          quotaSummary: item.quotaSummary,
          overagePolicy: item.overagePolicy,
          monthlyCreditAllowanceUsd: item.monthlyCreditAllowanceUsd,
          overageCreditMultiplier: item.overageCreditMultiplier,
          isDeprecatedOrRetired: item.isDeprecatedOrRetired,
          evidenceQuote: item.evidenceQuote,
        });
      }
    }
    return {
      entries,
      verifiedCount,
      valid: seen && !hasInvalid,
      failures,
    };
  };

  type Tier2PageOutcome = {
    page: { url: string; text: string; pendingFingerprint: SourceFingerprint };
    flError?: string;
    flExhaustedSkippedMid?: boolean;
    flEval?: PageEvaluation;
    midError?: string;
    midEval?: PageEvaluation;
  };

  const pageOutcomes = await mapWithConcurrency<
    { url: string; text: string; pendingFingerprint: SourceFingerprint },
    Tier2PageOutcome
  >(extractionPages, concurrency, async (page) => {
    const targetPlans = plansByUrl.get(page.url) ?? [];
    const prompt = buildPlanExtractionPrompt({
      url: page.url,
      plans: targetPlans,
      documentText: page.text,
      includeUrlField: true,
      maxTextChars: 14000,
    });
    const verifyQuote = createDetailedEvidenceQuoteVerifier(page.text);
    const flRes = await geminiClient.generateJson('fl', prompt, PlanDocExtractionBatchSchema);
    let flError: string | undefined;
    let flExhaustedSkippedMid = false;
    let flEval: PageEvaluation | undefined;
    let needsMidRetry = false;

    if (!flRes.ok) {
      flError = flRes.error;
      if (flRes.exhausted) {
        // FL 일일 한도 소진 시 mid 폴백을 생략해 mid RPD 연쇄 소진을 방지
        flExhaustedSkippedMid = true;
      } else {
        needsMidRetry = true;
      }
    } else {
      flEval = evaluatePageResults(flRes.data.results, page.url, targetPlans, verifyQuote);
      needsMidRetry = !flEval.valid;
    }

    if (!needsMidRetry) {
      return { page, flError, flExhaustedSkippedMid, flEval };
    }

    const midRes = await geminiClient.generateJson('mid', prompt, PlanDocExtractionBatchSchema);
    if (!midRes.ok) {
      return { page, flError, flExhaustedSkippedMid, flEval, midError: midRes.error };
    }
    const midEval = evaluatePageResults(midRes.data.results, page.url, targetPlans, verifyQuote);
    return { page, flError, flExhaustedSkippedMid, flEval, midEval };
  });

  const applyPageEvaluation = (
    page: { url: string; pendingFingerprint: SourceFingerprint },
    evaluation: PageEvaluation
  ): boolean => {
    if (!evaluation.valid) {
      return false;
    }
    for (const entry of evaluation.entries) {
      const list = extractions.get(entry.planId) ?? [];
      list.push(entry);
      extractions.set(entry.planId, list);
    }
    if (evaluation.verifiedCount > 0) {
      fingerprints[page.url] = page.pendingFingerprint;
      updatedFingerprints[page.url] = page.pendingFingerprint;
      fingerprintChanged = true;
      clearUnverifiedQuoteRetry(retryTracker, page.url);
    }
    return true;
  };

  const recordUnverifiedPageAttempt = (
    page: { url: string; pendingFingerprint: SourceFingerprint },
    failures: string[] = []
  ): void => {
    const attempts = recordUnverifiedQuoteAttempt(
      retryTracker,
      page.url,
      page.pendingFingerprint.contentHash,
      nowIso
    );
    const retrySuffix =
      maxUnverifiedQuoteRetries > 0
        ? ` (재시도 ${attempts}/${maxUnverifiedQuoteRetries})`
        : '';
    const failureSuffix = failures.length > 0 ? ` [${formatEvidenceFailureList(failures)}]` : '';
    notes.push(`Tier2 검증된 근거 인용 없음 — 해시 저장 보류: ${page.url}${retrySuffix}${failureSuffix}`);
  };

  for (const outcome of pageOutcomes) {
    const { page, flError, flExhaustedSkippedMid, flEval, midError, midEval } = outcome;
    if (flExhaustedSkippedMid) {
      notes.push(`Tier2 FL 일일 한도 소진 — 미들급 폴백 생략: ${page.url} (${flError})`);
      failures.push({
        source: 'tier2-llm',
        url: page.url,
        error: flError ?? 'FL quota exhausted',
      });
      continue;
    }
    if (flError !== undefined) {
      notes.push(`Tier2 FL 추출 실패 — 미들급 폴백 재시도: ${page.url} (${flError})`);
    } else if (flEval?.valid) {
      applyPageEvaluation(page, flEval);
      if (flEval.verifiedCount === 0) {
        recordUnverifiedPageAttempt(page, flEval.failures);
      }
      continue;
    }

    if (midError !== undefined) {
      // LLM 추출 실패 시 해시를 저장하지 않아 다음 실행에서 재시도하도록 한다
      failures.push({
        source: 'tier2-llm',
        url: page.url,
        error: midError,
      });
    } else if (midEval) {
      if (!applyPageEvaluation(page, midEval)) {
        const stageDetails = [
          ...(flEval ? [`fl=${formatEvidenceFailureList(flEval.failures)}`] : []),
          `mid=${formatEvidenceFailureList(midEval.failures)}`,
        ];
        notes.push(
          `Tier2 근거 인용 미검증으로 폐기: ${page.url} [${stageDetails.join(' | ')}] (${summarizeEvidenceSource(page.text)})`
        );
        recordUnverifiedPageAttempt(page, midEval.failures);
      } else if (midEval.verifiedCount === 0) {
        recordUnverifiedPageAttempt(page, midEval.failures);
      }
    }
  }
  return { extractions, fingerprintChanged, updatedFingerprints };
}

