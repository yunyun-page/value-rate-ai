import { writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  BriefingsDatasetSchema,
  ModelsDatasetSchema,
  PlansDatasetSchema,
  type Briefing,
  type Model,
  type Plan,
} from '../../shared/schema';
import { reconcileOffPeakPricing } from '../../shared/doc-extraction';
import { type ProvenanceCounts } from '../../shared/provenance';
import { type GeminiUsageSummary } from '../gemini-client';
import { type SourceFailure, type SourceFingerprintMap, type UnverifiedQuoteRetryTracker } from './sources';
import { type PriceJump, type PlanPriceJump } from './gates';
import { type PriceConflict } from './tier1';
import { QUARANTINE_OVERLAY_REL_PATH, type QuarantineOverlay } from './quarantine';
export interface UnscoredActiveModel {
  modelId: string;
  apiModelId: string;
  name: string;
  provider: string;
  performanceTier: Model['performanceTier'];
  newlyAdded: boolean;
}


export interface SyncSourceFetchMetric {
  source: string;
  status: number | null;
  durationMs: number;
  downloadedBytes: number;
  notModified: boolean;
  fromCache: boolean;
}

export interface SyncMetrics {
  durationMs: number;
  stages: Record<string, { durationMs: number }>;
  prefetches: {
    catalogs: SyncSourceFetchMetric[];
    epochZip: SyncSourceFetchMetric | null;
  };
  totals: {
    prefetchDownloadedBytes: number;
    notModifiedCount: number;
    cacheHitCount: number;
  };
  llm: {
    enabled: boolean;
    flCalls: number;
    midCalls: number;
    totalCalls: number;
  };
}


export interface SyncReport {
  dryRun: boolean;
  ranAt: string;
  failures: SourceFailure[];
  warnings: string[];
  unscoredActiveModels: UnscoredActiveModel[];
  priceJumps: PriceJump[];
  planPriceJumps: PlanPriceJump[];
  quotaChanges: string[];
  retiredTransitions: string[];
  changedCount: number;
  totalCount: number;
  requiresReview: boolean;
  reviewReasons: string[];
  globalBlocked?: boolean;
  quarantinedModelIds?: string[];
  quarantinedPlanIds?: string[];
  cleanChangedCount?: number;
  addedModelIds: string[];
  updatedModelIds: string[];
  updatedPlanIds: string[];
  tier2Notes: string[];
  provenanceCounts?: ProvenanceCounts;
  priceConflictsCount?: number;
  priceConflicts?: PriceConflict[];
  informationalPriceConflictsCount?: number;
  informationalPriceConflicts?: PriceConflict[];
  geminiUsage?: GeminiUsageSummary;
  metrics?: SyncMetrics;
}



export function finalizeSyncOutputs(
  rootDir: string,
  dryRun: boolean,
  tier2Notes: string[],
  outputs: {
    outputPlans: Plan[];
    outputModels: Model[];
    outputBriefings: Briefing[];
    outputFingerprints: SourceFingerprintMap;
    outputFingerprintChanged: boolean;
    unverifiedRetryTracker: UnverifiedQuoteRetryTracker;
    quarantineOverlay: QuarantineOverlay | null;
    outputUpdatedPlanIds: string[];
    outputVerifiedPlanIds: string[];
    outputAddedModelIds: string[];
    outputUpdatedModelIds: string[];
    outputEnrichedSummaryModelIds: string[];
    outputVerifiedModelIds: string[];
    outputNewBriefings: Briefing[];
  }
): void {
  const {
    outputPlans,
    outputModels,
    outputBriefings,
    outputFingerprints,
    outputFingerprintChanged,
    unverifiedRetryTracker,
    quarantineOverlay,
    outputUpdatedPlanIds,
    outputVerifiedPlanIds,
    outputAddedModelIds,
    outputUpdatedModelIds,
    outputEnrichedSummaryModelIds,
    outputVerifiedModelIds,
    outputNewBriefings,
  } = outputs;
  for (const model of outputModels) {
    const offPeakRec = reconcileOffPeakPricing(model);
    if (offPeakRec.warning) {
      tier2Notes.push(offPeakRec.warning);
    }
  }
  PlansDatasetSchema.parse(outputPlans);
  ModelsDatasetSchema.parse(outputModels);
  BriefingsDatasetSchema.parse(outputBriefings);
  if (!dryRun) {
    mkdirSync(resolve(rootDir, 'data'), { recursive: true });
    if (outputUpdatedPlanIds.length > 0 || outputVerifiedPlanIds.length > 0) {
      writeFileSync(resolve(rootDir, 'data/plans.json'), `${JSON.stringify(outputPlans, null, 2)}\n`, 'utf-8');
    }
    if (
      outputAddedModelIds.length > 0 ||
      outputUpdatedModelIds.length > 0 ||
      outputEnrichedSummaryModelIds.length > 0 ||
      outputVerifiedModelIds.length > 0
    ) {
      writeFileSync(resolve(rootDir, 'data/models.json'), `${JSON.stringify(outputModels, null, 2)}\n`, 'utf-8');
    }
    if (outputNewBriefings.length > 0) {
      writeFileSync(
        resolve(rootDir, 'data/briefings.json'),
        `${JSON.stringify(outputBriefings, null, 2)}\n`,
        'utf-8'
      );
    }
    if (outputFingerprintChanged) {
      writeFileSync(
        resolve(rootDir, 'data/source-fingerprints.json'),
        `${JSON.stringify(outputFingerprints, null, 2)}\n`,
        'utf-8'
      );
    }
    if (unverifiedRetryTracker.changed) {
      writeFileSync(
        resolve(rootDir, 'data/unverified-quote-retries.json'),
        `${JSON.stringify(unverifiedRetryTracker.state, null, 2)}\n`,
        'utf-8'
      );
    }
    const overlayPath = resolve(rootDir, QUARANTINE_OVERLAY_REL_PATH);
    if (quarantineOverlay) {
      mkdirSync(resolve(rootDir, '.sync-state'), { recursive: true });
      writeFileSync(overlayPath, `${JSON.stringify(quarantineOverlay, null, 2)}\n`, 'utf-8');
    } else if (existsSync(overlayPath)) {
      rmSync(overlayPath, { force: true });
    }
  }

}
