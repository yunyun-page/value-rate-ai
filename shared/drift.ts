/**
 * Pure zero-dependency drift computation and threshold evaluation helpers.
 * Shared across sync.ts, machine-readable API endpoints, and @value-rate/sdk.
 */

import type {
  ChangeEvent,
  Model,
  NativePricingUnit,
  PresetImpact,
  StructuredPriceChange,
  StructuredPriceRates,
  TaskPreset,
} from './types.js';
import {
  allowedModalitiesForPreset,
  costPerTaskFromPreset,
  intelligenceForPreset,
  markParetoOptimal,
  valueRateBreakdownForPreset,
} from './pricing.js';

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Signed percent delta from `before` to `after`, rounded to 2 decimal places.
 * Returns null if either side is null or if `before === 0` while `after !== 0`.
 */
export function computeSignedPercentDelta(
  before: number | null,
  after: number | null
): number | null {
  if (before === null || after === null) return null;
  if (before === after) return 0;
  if (before === 0) return null;
  return round2(((after - before) / before) * 100);
}

/**
 * Absolute magnitude percent delta used for severity tiering.
 * Treats transitions from 0 to a positive price as 100%.
 */
export function computeMagnitudePercentDelta(
  before: number | null,
  after: number | null
): number {
  if (before === null || after === null) return 0;
  if (before === after) return 0;
  if (before === 0) return after > 0 ? 100 : 0;
  return Math.abs(((after - before) / before) * 100);
}

export function buildStructuredPriceChange(params: {
  modelId: string;
  before: StructuredPriceRates;
  after: StructuredPriceRates;
  unit?: NativePricingUnit;
}): StructuredPriceChange {
  return {
    modelId: params.modelId,
    currency: 'USD',
    unit: params.unit ?? 'per_1m_tokens',
    before: {
      inputPer1M: params.before.inputPer1M,
      cachedInputPer1M: params.before.cachedInputPer1M,
      outputPer1M: params.before.outputPer1M,
    },
    after: {
      inputPer1M: params.after.inputPer1M,
      cachedInputPer1M: params.after.cachedInputPer1M,
      outputPer1M: params.after.outputPer1M,
    },
    deltaPercent: {
      input: computeSignedPercentDelta(params.before.inputPer1M, params.after.inputPer1M),
      cachedInput: computeSignedPercentDelta(
        params.before.cachedInputPer1M,
        params.after.cachedInputPer1M
      ),
      output: computeSignedPercentDelta(params.before.outputPer1M, params.after.outputPer1M),
    },
  };
}

/**
 * Computes the top Pareto-optimal model ID for a given preset (highest valueScore
 * among active modality-compatible Pareto models, deterministic tie-breakers).
 */
export function computePresetParetoLeader(
  models: ReadonlyArray<Model>,
  preset: TaskPreset
): string | null {
  const allowed = allowedModalitiesForPreset(preset);
  const eligible = models.filter(
    (m) => m.status === 'active' && allowed.includes(m.modality)
  );
  if (eligible.length === 0) return null;

  const paretoMap = markParetoOptimal(
    eligible,
    preset,
    (m) => costPerTaskFromPreset(m, preset),
    (m) => intelligenceForPreset(m, preset.id)
  );

  const paretoScored = eligible
    .filter((m) => paretoMap.get(m.id))
    .map((m) => {
      const breakdown = valueRateBreakdownForPreset(m, preset);
      return {
        modelId: m.id,
        name: m.name,
        valueScore: breakdown.valueScore,
        costPerTask: breakdown.costPerTask,
        performanceScore: breakdown.performanceScore,
      };
    })
    .sort((a, b) => {
      if (a.valueScore !== null && b.valueScore !== null && a.valueScore !== b.valueScore) {
        return b.valueScore - a.valueScore;
      }
      if ((a.valueScore === null) !== (b.valueScore === null)) {
        return a.valueScore === null ? 1 : -1;
      }
      if (a.costPerTask !== null && b.costPerTask !== null && a.costPerTask !== b.costPerTask) {
        return a.costPerTask - b.costPerTask;
      }
      if (
        a.performanceScore !== null &&
        b.performanceScore !== null &&
        a.performanceScore !== b.performanceScore
      ) {
        return b.performanceScore - a.performanceScore;
      }
      return a.name.localeCompare(b.name);
    });

  return paretoScored[0]?.modelId ?? null;
}

/**
 * Computes per-preset cost delta and Pareto leader shifts caused by a model's price change.
 */
export function computePresetImpactsForModelChange(
  beforeModels: ReadonlyArray<Model>,
  afterModels: ReadonlyArray<Model>,
  modelId: string,
  presets: ReadonlyArray<TaskPreset>
): PresetImpact[] {
  const beforeModel = beforeModels.find((m) => m.id === modelId);
  const afterModel = afterModels.find((m) => m.id === modelId);
  if (!beforeModel || !afterModel || presets.length === 0) return [];

  const impacts: PresetImpact[] = [];
  for (const preset of presets) {
    const allowed = allowedModalitiesForPreset(preset);
    if (!allowed.includes(afterModel.modality) && !allowed.includes(beforeModel.modality)) {
      continue;
    }

    const beforeCost = costPerTaskFromPreset(beforeModel, preset);
    const afterCost = costPerTaskFromPreset(afterModel, preset);
    const costDeltaPercent = computeSignedPercentDelta(beforeCost, afterCost);

    const previousParetoLeader = computePresetParetoLeader(beforeModels, preset);
    const newParetoLeader = computePresetParetoLeader(afterModels, preset);
    const paretoLeaderChanged =
      previousParetoLeader !== null &&
      newParetoLeader !== null &&
      previousParetoLeader !== newParetoLeader;

    if (costDeltaPercent !== null && costDeltaPercent !== 0) {
      impacts.push({
        presetId: preset.id,
        costDeltaPercent,
        previousParetoLeader,
        newParetoLeader,
        paretoLeaderChanged,
      });
    } else if (paretoLeaderChanged) {
      impacts.push({
        presetId: preset.id,
        costDeltaPercent,
        previousParetoLeader,
        newParetoLeader,
        paretoLeaderChanged,
      });
    }
  }

  return impacts;
}

export interface DriftPolicyThresholds {
  /** Trigger violation if any input/cached/output rate increases by more than this percent (e.g. 5). */
  maxPriceIncreasePercent?: number | null;
  /** Trigger violation if any preset costDeltaPercent exceeds this percent (e.g. 5). */
  maxCostDeltaPercent?: number | null;
  /** Trigger violation if any preset Pareto leader changed. */
  failOnLeaderChange?: boolean;
  /** Optional filter: only check changes affecting these model IDs. */
  modelIds?: string[];
  /** Optional filter: only check impacts for these preset IDs. */
  presetIds?: string[];
  /** Optional ISO date/datetime filter: only check events with detectedAt >= since. */
  since?: string | null;
}

export interface DriftViolation {
  changeId: string;
  date: string;
  kind: 'price-increase' | 'preset-cost-delta' | 'pareto-leader-change';
  modelId?: string;
  presetId?: string;
  field?: 'input' | 'cachedInput' | 'output';
  actualPercent?: number | null;
  thresholdPercent?: number;
  previousParetoLeader?: string | null;
  newParetoLeader?: string | null;
  message: string;
}

export interface DriftEvaluationResult {
  ok: boolean;
  checkedCount: number;
  violationCount: number;
  violations: DriftViolation[];
  matchedChanges: ChangeEvent[];
}

export function evaluateDriftPolicy(
  changes: ReadonlyArray<ChangeEvent>,
  policy: DriftPolicyThresholds = {}
): DriftEvaluationResult {
  const modelFilter = policy.modelIds?.length ? new Set(policy.modelIds) : null;
  const presetFilter = policy.presetIds?.length ? new Set(policy.presetIds) : null;
  const sinceMs = policy.since ? Date.parse(policy.since) : Number.NaN;

  const matchedChanges = changes.filter((change) => {
    if (!Number.isNaN(sinceMs) && Date.parse(change.detectedAt) < sinceMs) {
      return false;
    }
    if (modelFilter) {
      const touchesModel =
        change.relatedModelIds.some((id) => modelFilter.has(id)) ||
        change.priceChanges.some((pc) => modelFilter.has(pc.modelId));
      if (!touchesModel) return false;
    }
    if (presetFilter) {
      const touchesPreset = change.presetImpacts.some((pi) => presetFilter.has(pi.presetId));
      if (!touchesPreset) return false;
    }
    return true;
  });

  const violations: DriftViolation[] = [];

  for (const change of matchedChanges) {
    if (
      typeof policy.maxPriceIncreasePercent === 'number' &&
      Number.isFinite(policy.maxPriceIncreasePercent)
    ) {
      for (const pc of change.priceChanges) {
        if (modelFilter && !modelFilter.has(pc.modelId)) continue;
        const fields: Array<['input' | 'cachedInput' | 'output', number | null]> = [
          ['input', pc.deltaPercent.input],
          ['cachedInput', pc.deltaPercent.cachedInput],
          ['output', pc.deltaPercent.output],
        ];
        for (const [field, pct] of fields) {
          if (pct !== null && pct > policy.maxPriceIncreasePercent) {
            violations.push({
              changeId: change.id,
              date: change.date,
              kind: 'price-increase',
              modelId: pc.modelId,
              field,
              actualPercent: pct,
              thresholdPercent: policy.maxPriceIncreasePercent,
              message: `${pc.modelId} ${field} price increased by ${pct}% (threshold: ${policy.maxPriceIncreasePercent}%)`,
            });
          }
        }
      }
    }

    for (const impact of change.presetImpacts) {
      if (presetFilter && !presetFilter.has(impact.presetId)) continue;

      if (
        typeof policy.maxCostDeltaPercent === 'number' &&
        Number.isFinite(policy.maxCostDeltaPercent) &&
        impact.costDeltaPercent !== null &&
        impact.costDeltaPercent > policy.maxCostDeltaPercent
      ) {
        violations.push({
          changeId: change.id,
          date: change.date,
          kind: 'preset-cost-delta',
          presetId: impact.presetId,
          actualPercent: impact.costDeltaPercent,
          thresholdPercent: policy.maxCostDeltaPercent,
          message: `Preset ${impact.presetId} cost increased by ${impact.costDeltaPercent}% (threshold: ${policy.maxCostDeltaPercent}%)`,
        });
      }

      if (policy.failOnLeaderChange && impact.paretoLeaderChanged) {
        violations.push({
          changeId: change.id,
          date: change.date,
          kind: 'pareto-leader-change',
          presetId: impact.presetId,
          previousParetoLeader: impact.previousParetoLeader,
          newParetoLeader: impact.newParetoLeader,
          message: `Preset ${impact.presetId} Pareto leader changed: ${impact.previousParetoLeader ?? 'none'} -> ${impact.newParetoLeader ?? 'none'}`,
        });
      }
    }
  }

  return {
    ok: violations.length === 0,
    checkedCount: matchedChanges.length,
    violationCount: violations.length,
    violations,
    matchedChanges,
  };
}
