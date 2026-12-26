import { loadDatasets, loadFingerprints, type SourceFingerprintMap } from './sources';
import { type PriceConflict } from './tier1';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  BriefingsDatasetSchema,
  ModelsDatasetSchema,
  PlansDatasetSchema,
  type Briefing,
  type Model,
  type Plan,
} from '../../shared/schema';
import { filterOwnedModelsForUrl } from '../../shared/ownership';
export interface QuarantineOverlay {
  generatedAt: string;
  globalBlocked: boolean;
  reviewReasons: string[];
  quarantinedModelIds: string[];
  quarantinedPlanIds: string[];
  models: Model[];
  plans: Plan[];
  briefings: Briefing[];
  fingerprints: SourceFingerprintMap;
}


export const QUARANTINE_OVERLAY_REL_PATH = '.sync-state/quarantine-overlay.json';


export function partitionSyncDatasets(params: {
  beforeModels: Model[];
  afterModels: Model[];
  beforePlans: Plan[];
  afterPlans: Plan[];
  beforeBriefings: Briefing[];
  newBriefings: Briefing[];
  addedModelIds: string[];
  updatedModelIds: string[];
  enrichedSummaryModelIds: string[];
  verifiedModelIds: string[];
  updatedPlanIds: string[];
  verifiedPlanIds: string[];
  priceConflicts: PriceConflict[];
  initialFingerprints: SourceFingerprintMap;
  afterFingerprints: SourceFingerprintMap;
  quarantinedModelIds: string[];
  quarantinedPlanIds: string[];
}): {
  cleanModels: Model[];
  cleanPlans: Plan[];
  cleanNewBriefings: Briefing[];
  cleanBriefings: Briefing[];
  quarantinedModels: Model[];
  quarantinedPlans: Plan[];
  quarantinedNewBriefings: Briefing[];
  cleanAddedModelIds: string[];
  cleanUpdatedModelIds: string[];
  cleanEnrichedSummaryModelIds: string[];
  cleanVerifiedModelIds: string[];
  cleanUpdatedPlanIds: string[];
  cleanVerifiedPlanIds: string[];
  cleanPriceConflicts: PriceConflict[];
  cleanFingerprints: SourceFingerprintMap;
  cleanFingerprintChanged: boolean;
  quarantinedFingerprints: SourceFingerprintMap;
} {
  const qModelSet = new Set(params.quarantinedModelIds);
  const qPlanSet = new Set(params.quarantinedPlanIds);
  const beforeModelMap = new Map(params.beforeModels.map((m) => [m.id, m]));
  const beforePlanMap = new Map(params.beforePlans.map((p) => [p.id, p]));

  const cleanModels: Model[] = [];
  const quarantinedModels: Model[] = [];
  for (const model of params.afterModels) {
    if (qModelSet.has(model.id)) {
      quarantinedModels.push(JSON.parse(JSON.stringify(model)));
      const baseline = beforeModelMap.get(model.id);
      if (baseline) {
        cleanModels.push(JSON.parse(JSON.stringify(baseline)));
      }
    } else {
      cleanModels.push(model);
    }
  }

  const cleanPlans: Plan[] = [];
  const quarantinedPlans: Plan[] = [];
  for (const plan of params.afterPlans) {
    if (qPlanSet.has(plan.id)) {
      quarantinedPlans.push(JSON.parse(JSON.stringify(plan)));
      const baseline = beforePlanMap.get(plan.id);
      if (baseline) {
        cleanPlans.push(JSON.parse(JSON.stringify(baseline)));
      }
    } else {
      cleanPlans.push(plan);
    }
  }

  const isBriefingQuarantined = (b: Briefing): boolean =>
    b.relatedModelIds.some((id) => qModelSet.has(id)) ||
    b.relatedPlanIds.some((id) => qPlanSet.has(id));

  const cleanNewBriefings: Briefing[] = [];
  const quarantinedNewBriefings: Briefing[] = [];
  for (const b of params.newBriefings) {
    if (isBriefingQuarantined(b)) {
      quarantinedNewBriefings.push(b);
    } else {
      cleanNewBriefings.push(b);
    }
  }

  const cleanAddedModelIds = params.addedModelIds.filter((id) => !qModelSet.has(id));
  const cleanUpdatedModelIds = params.updatedModelIds.filter((id) => !qModelSet.has(id));
  const cleanEnrichedSummaryModelIds = params.enrichedSummaryModelIds.filter((id) => !qModelSet.has(id));
  const cleanVerifiedModelIds = params.verifiedModelIds.filter((id) => !qModelSet.has(id));
  const cleanUpdatedPlanIds = params.updatedPlanIds.filter((id) => !qPlanSet.has(id));
  const cleanVerifiedPlanIds = params.verifiedPlanIds.filter((id) => !qPlanSet.has(id));
  const cleanPriceConflicts = params.priceConflicts.filter((c) => !qModelSet.has(c.modelId));

  const cleanChangedModelSet = new Set([
    ...cleanAddedModelIds,
    ...cleanUpdatedModelIds,
    ...cleanEnrichedSummaryModelIds,
  ]);
  const cleanChangedPlanSet = new Set(cleanUpdatedPlanIds);

  const cleanFingerprints: SourceFingerprintMap = JSON.parse(JSON.stringify(params.afterFingerprints));
  const quarantinedFingerprints: SourceFingerprintMap = {};

  for (const [url, afterFp] of Object.entries(params.afterFingerprints)) {
    const beforeFp = params.initialFingerprints[url];
    if (JSON.stringify(afterFp) === JSON.stringify(beforeFp)) continue;

    const urlModels = filterOwnedModelsForUrl(params.afterModels, url, 'provider');
    const directModels = params.afterModels.filter((m) => m.sourceUrls.includes(url));
    const associatedModelIds = new Set([...urlModels.map((m) => m.id), ...directModels.map((m) => m.id)]);
    const associatedPlanIds = new Set(
      params.afterPlans.filter((p) => p.sourceUrls.includes(url)).map((p) => p.id)
    );

    const hasQuarantinedEntity =
      [...associatedModelIds].some((id) => qModelSet.has(id)) ||
      [...associatedPlanIds].some((id) => qPlanSet.has(id));
    const hasCleanChangedEntity =
      [...associatedModelIds].some((id) => cleanChangedModelSet.has(id)) ||
      [...associatedPlanIds].some((id) => cleanChangedPlanSet.has(id));

    if (hasQuarantinedEntity && !hasCleanChangedEntity) {
      quarantinedFingerprints[url] = JSON.parse(JSON.stringify(afterFp));
      if (beforeFp) {
        cleanFingerprints[url] = JSON.parse(JSON.stringify(beforeFp));
      } else {
        delete cleanFingerprints[url];
      }
    }
  }

  const cleanFingerprintChanged =
    JSON.stringify(cleanFingerprints) !== JSON.stringify(params.initialFingerprints);

  return {
    cleanModels,
    cleanPlans,
    cleanNewBriefings,
    cleanBriefings: [...cleanNewBriefings, ...params.beforeBriefings],
    quarantinedModels,
    quarantinedPlans,
    quarantinedNewBriefings,
    cleanAddedModelIds,
    cleanUpdatedModelIds,
    cleanEnrichedSummaryModelIds,
    cleanVerifiedModelIds,
    cleanUpdatedPlanIds,
    cleanVerifiedPlanIds,
    cleanPriceConflicts,
    cleanFingerprints,
    cleanFingerprintChanged,
    quarantinedFingerprints,
  };
}


export function applyQuarantineOverlay(
  rootDir: string,
  overlayPath: string = resolve(rootDir, QUARANTINE_OVERLAY_REL_PATH)
): QuarantineOverlay {
  if (!existsSync(overlayPath)) {
    throw new Error(`Quarantine overlay not found: ${overlayPath}`);
  }
  const overlay = JSON.parse(readFileSync(overlayPath, 'utf-8')) as QuarantineOverlay;
  const loaded = loadDatasets(rootDir);
  const models: Model[] = JSON.parse(JSON.stringify(loaded.models));
  const plans: Plan[] = JSON.parse(JSON.stringify(loaded.plans));
  const briefings: Briefing[] = JSON.parse(JSON.stringify(loaded.briefings));

  for (const qm of overlay.models) {
    const idx = models.findIndex((m) => m.id === qm.id);
    if (idx >= 0) {
      models[idx] = qm;
    } else {
      models.push(qm);
    }
  }

  for (const qp of overlay.plans) {
    const idx = plans.findIndex((p) => p.id === qp.id);
    if (idx >= 0) {
      plans[idx] = qp;
    } else {
      plans.push(qp);
    }
  }

  const existingBriefingIds = new Set(briefings.map((b) => b.id));
  const addedBriefings = overlay.briefings.filter((b) => !existingBriefingIds.has(b.id));
  const finalBriefings = [...addedBriefings, ...briefings];

  ModelsDatasetSchema.parse(models);
  PlansDatasetSchema.parse(plans);
  BriefingsDatasetSchema.parse(finalBriefings);

  mkdirSync(resolve(rootDir, 'data'), { recursive: true });
  if (overlay.models.length > 0) {
    writeFileSync(resolve(rootDir, 'data/models.json'), `${JSON.stringify(models, null, 2)}\n`, 'utf-8');
  }
  if (overlay.plans.length > 0) {
    writeFileSync(resolve(rootDir, 'data/plans.json'), `${JSON.stringify(plans, null, 2)}\n`, 'utf-8');
  }
  if (addedBriefings.length > 0) {
    writeFileSync(
      resolve(rootDir, 'data/briefings.json'),
      `${JSON.stringify(finalBriefings, null, 2)}\n`,
      'utf-8'
    );
  }
  if (overlay.fingerprints && Object.keys(overlay.fingerprints).length > 0) {
    const currentFingerprints = loadFingerprints(rootDir);
    const mergedFingerprints: SourceFingerprintMap = {
      ...currentFingerprints,
      ...overlay.fingerprints,
    };
    writeFileSync(
      resolve(rootDir, 'data/source-fingerprints.json'),
      `${JSON.stringify(mergedFingerprints, null, 2)}\n`,
      'utf-8'
    );
  }

  return overlay;
}

