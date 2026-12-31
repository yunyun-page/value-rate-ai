import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  Download,
  GitBranch,
  Layers,
  Share2,
  ShieldCheck,
  Sliders,
} from 'lucide-react';
import {
  allowedModalitiesForPreset,
  costPerTaskFromPreset,
  costPerTaskUsd,
  DEFAULT_PERFORMANCE_WEIGHT,
  type PresetCostInput,
} from '../../../../shared/pricing';
import { ErrorBoundary } from './ErrorBoundary';
import { CANONICAL_MODEL_PROVIDERS } from '../../../../shared/providers';
import {
  buildRealtimeRoutingPolicy,
  buildRoutingPolicy,
  checkModelTokenLimits,
  createDefaultOptimizerQuery,
  evaluateModelGovernance,
  evaluateTwoTierRouting,
  parseOptimizerStateFromQuery,
  selectReferencePlanComparison,
  serializeOptimizerStateToQuery,
  solveWorkload,
  type ExclusionReason,
  type OptimizationObjective,
  type OptimizerModelInput,
  type OptimizerPlanInput,
  type OptimizerPresetInput,
  type OptimizerQuery,
  type PortfolioWorkloadInput,
  type PricingProvenanceTier,
} from '../../../../shared/optimizer';

const PortfolioOptimizerPanel = lazy(() => import('./PortfolioOptimizerPanel'));
import {
  ROUTER_EXPORT_FORMATS,
  type RouterExportFormat,
} from '../../../../shared/router-export-formats';
import type { serializeRoutingPolicy as SerializeRoutingPolicyFn } from '../../../../shared/router-export';
import {
  formatMonthlyUsd,
  formatProvenanceSources,
  formatUsdRate,
  formatUtcDate,
  PERFORMANCE_TIER_LABELS,
  PROVENANCE_TIER_BADGE_CLASS,
  PROVENANCE_TIER_DESCRIPTIONS,
  PROVENANCE_TIER_SHORT_LABELS,
} from '../lib/format';
import { ModelLogo } from './ModelLogo';
import { SrOnlyContext } from './a11y';
import { InfoTooltip } from './InfoTooltip';
import { TooltipButton } from './TooltipButton';
import { LiveStatus } from './LiveStatus';
import { readCalculatorCatalog } from '../lib/calculator-catalog';
import { OBJECTIVE_OPTIONS, PROVENANCE_FILTER_OPTIONS } from '../lib/optimizer-options';

interface WorkloadOptimizerProps {
  models?: OptimizerModelInput[];
  plans?: OptimizerPlanInput[];
  presets?: OptimizerPresetInput[];
}

const METRIC_LABELS: Record<'coding' | 'reasoning' | 'general', string> = {
  coding: '코딩',
  reasoning: '추론',
  general: '종합',
};

const EXCLUSION_LABELS: Record<ExclusionReason, string> = {
  'missing-pricing': '단가 미공개',
  'missing-benchmark': '벤치마크 미집계',
  'general-fallback': '종합 대체 제외',
  'below-quality-floor': '품질 하한 미달',
  'above-budget-cap': '예산 상한 초과',
  'exceeds-context-window': '컨텍스트 한도 초과',
  'exceeds-max-output': '출력 한도 초과',
  'provider-not-allowed': '허용 제공사 외',
  'provider-blocked': '차단 제공사',
  'below-provenance-tier': '단가 신뢰도 미달',
  'reasoning-model-excluded': '추론 모델 제외',
};

function createDefaultPortfolioWorkloads(
  presets: OptimizerPresetInput[]
): PortfolioWorkloadInput[] {
  const textPresets = presets.filter((p) => p.modality === 'text');
  const preferredIds = ['coding', 'chat', 'summary', 'writing', 'reasoning'];
  const picked: OptimizerPresetInput[] = [];
  for (const id of preferredIds) {
    const found = textPresets.find((p) => p.id === id);
    if (found && picked.length < 3) picked.push(found);
  }
  for (const p of textPresets) {
    if (picked.length >= 3) break;
    if (!picked.some((x) => x.id === p.id)) picked.push(p);
  }
  const source = picked.length > 0 ? picked : presets.slice(0, 2);
  return source.map((preset, idx) => ({
    id: `wl-${idx + 1}-${preset.id}`,
    label: preset.label,
    presetId: preset.id,
    inputTokens: preset.inputTokens,
    cachedInputTokens: preset.cachedInputTokens,
    outputTokens: preset.outputTokens,
    audioMinutes: preset.audioMinutes ?? null,
    imageCount: preset.imageCount ?? null,
    videoSeconds: preset.videoSeconds ?? null,
    monthlyRuns: preset.runsPerMonthHeavy,
    useBatchDiscount: false,
    minScore: preset.modality === 'text' ? 40 : null,
    directBenchmarkOnly: preset.modality === 'text',
    weight: 1,
  }));
}

const TIER_BADGE_CLASS: Record<string, string> = {
  frontier: 'vr-badge bg-stone-high text-carbon font-semibold',
  balanced: 'vr-badge vr-badge--signal',
  economy: 'vr-badge vr-badge--accent',
};

function fixedTaskCost(value: number | null): string {
  if (value === null) return '미공개';
  if (value === 0) return '$0.0000';
  return `$${value.toFixed(4)}`;
}

function defaultRoutingPair(
  models: OptimizerModelInput[],
  preset: OptimizerPresetInput
): {
  primaryId: string;
  fallbackId: string;
} {
  const allowed = allowedModalitiesForPreset(preset);
  const priced = models.filter((m) => {
    if (m.status !== 'active' || !allowed.includes(m.modality)) return false;
    if (costPerTaskFromPreset(m, preset) === null) return false;
    const limits = checkModelTokenLimits(
      m,
      {
        inputTokens: preset.inputTokens,
        cachedInputTokens: preset.cachedInputTokens,
        outputTokens: preset.outputTokens,
      },
      preset
    );
    return !limits.exceedsContextWindow && !limits.exceedsMaxOutput;
  });

  const hasDefaultHaiku = priced.some((m) => m.id === 'anthropic-claude-haiku-5-5');
  const hasDefaultFable = priced.some((m) => m.id === 'anthropic-claude-fable-5-2');
  if (preset.id === 'coding' && hasDefaultHaiku && hasDefaultFable) {
    return {
      primaryId: 'anthropic-claude-haiku-5-5',
      fallbackId: 'anthropic-claude-fable-5-2',
    };
  }

  const byCost = [...priced].sort(
    (a, b) =>
      (costPerTaskFromPreset(a, preset) ?? Number.POSITIVE_INFINITY) -
      (costPerTaskFromPreset(b, preset) ?? Number.POSITIVE_INFINITY)
  );
  if (preset.modality !== 'text') {
    return {
      primaryId: byCost[0]?.id ?? '',
      fallbackId: byCost[byCost.length - 1]?.id ?? byCost[0]?.id ?? '',
    };
  }
  const byScore = [...priced].sort((a, b) => {
    const sa =
      preset.id === 'coding'
        ? (a.benchmarks.coding ?? a.benchmarks.general ?? -1)
        : preset.id === 'reasoning'
          ? (a.benchmarks.reasoning ?? a.benchmarks.general ?? -1)
          : (a.benchmarks.general ?? -1);
    const sb =
      preset.id === 'coding'
        ? (b.benchmarks.coding ?? b.benchmarks.general ?? -1)
        : preset.id === 'reasoning'
          ? (b.benchmarks.reasoning ?? b.benchmarks.general ?? -1)
          : (b.benchmarks.general ?? -1);
    return sb - sa;
  });

  return {
    primaryId: byCost[0]?.id ?? '',
    fallbackId: byScore[0]?.id ?? byCost[byCost.length - 1]?.id ?? '',
  };
}

const DEFAULT_VISIBLE_ROWS = 8;

type RouterExportModule = typeof import('../../../../shared/router-export');
let routerExportModulePromise: Promise<RouterExportModule> | null = null;

function loadRouterExportModule(): Promise<RouterExportModule> {
  if (!routerExportModulePromise) {
    routerExportModulePromise = import('../../../../shared/router-export').catch((error) => {
      routerExportModulePromise = null;
      throw error;
    });
  }
  return routerExportModulePromise;
}

export function WorkloadOptimizer({
  models: modelsProp,
  plans: plansProp,
  presets: presetsProp,
}: WorkloadOptimizerProps) {
  const catalog =
    modelsProp === undefined || plansProp === undefined || presetsProp === undefined
      ? readCalculatorCatalog()
      : null;
  const models = modelsProp ?? catalog!.models;
  const plans = plansProp ?? catalog!.plans;
  const presets = presetsProp ?? catalog!.presets;

  const initialPreset = presets[0];
  const initialPair = useMemo(
    () => defaultRoutingPair(models, initialPreset),
    [models, initialPreset]
  );

  const [optimizerMode, setOptimizerMode] = useState<'single' | 'portfolio'>('single');
  const [query, setQuery] = useState<OptimizerQuery>(() =>
    createDefaultOptimizerQuery(initialPreset)
  );
  const [portfolioWorkloads, setPortfolioWorkloads] = useState<PortfolioWorkloadInput[]>(() =>
    createDefaultPortfolioWorkloads(presets)
  );
  const [sharedMonthlyBudgetUsd, setSharedMonthlyBudgetUsd] = useState<number | null>(60);
  const [routingEnabled, setRoutingEnabled] = useState<boolean>(true);
  const [primaryModelId, setPrimaryModelId] = useState<string>(initialPair.primaryId);
  const [fallbackModelId, setFallbackModelId] = useState<string>(initialPair.fallbackId);
  const [primaryTrafficRatio, setPrimaryTrafficRatio] = useState<number>(0.8);
  const [showExcluded, setShowExcluded] = useState<boolean>(false);
  const [showAllFeasible, setShowAllFeasible] = useState<boolean>(false);
  const [showPolicyPreview, setShowPolicyPreview] = useState<boolean>(false);
  const [exportFormat, setExportFormat] = useState<RouterExportFormat>('valuerate');
  const [policyTimestamp, setPolicyTimestamp] = useState<string | null>(null);
  const [serializePolicyFn, setSerializePolicyFn] = useState<
    typeof SerializeRoutingPolicyFn | null
  >(null);
  const [copiedKey, setCopiedKey] = useState<'policy' | 'url' | null>(null);
  const [copyAnnouncementKey, setCopyAnnouncementKey] = useState(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setShowAllFeasible(false);
  }, [query.presetId, query.objective]);

  // Hydrate state from URL query params on mount (browser-only)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.location.search) return;
    const params = new URLSearchParams(window.location.search);
    const hasOptimizerParam = [
      'preset',
      'in',
      'cache',
      'out',
      'turns',
      'cw',
      'growth',
      'rm',
      'audioMin',
      'imgCnt',
      'vidSec',
      'runs',
      'batch',
      'obj',
      'minScore',
      'budget',
      'direct',
      'pw',
      'rt',
      'primary',
      'fallback',
      'split',
      'allow',
      'block',
      'prov',
      'noReason',
      'diffProv',
    ].some((k) => params.has(k));
    if (!hasOptimizerParam) return;

    const parsed = parseOptimizerStateFromQuery(
      window.location.search,
      presets,
      initialPair.primaryId,
      initialPair.fallbackId
    );
    setQuery(parsed.query);
    if (params.has('rt')) {
      setRoutingEnabled(parsed.routingEnabled);
    }
    if (parsed.primaryModelId) setPrimaryModelId(parsed.primaryModelId);
    if (parsed.fallbackModelId) setFallbackModelId(parsed.fallbackModelId);
    setPrimaryTrafficRatio(parsed.primaryTrafficRatio);
  }, [presets, initialPair.primaryId, initialPair.fallbackId]);

  const activePreset = useMemo(
    () => presets.find((p) => p.id === query.presetId) ?? presets[0],
    [presets, query.presetId]
  );

  const activePresetCostInput = useMemo<PresetCostInput>(
    () => ({
      modality: activePreset.modality,
      inputTokens: query.inputTokens,
      cachedInputTokens: query.cachedInputTokens,
      outputTokens: query.outputTokens,
      cacheWriteTokens: query.cacheWriteTokens ?? 0,
      turnsPerRun: query.turnsPerRun ?? 1,
      contextGrowthPerTurn: query.contextGrowthPerTurn ?? 0,
      reasoningTokenMultiplier: query.reasoningTokenMultiplier ?? 1,
      audioMinutes: query.audioMinutes ?? activePreset.audioMinutes ?? null,
      imageCount: query.imageCount ?? activePreset.imageCount ?? null,
      videoSeconds: query.videoSeconds ?? activePreset.videoSeconds ?? null,
    }),
    [
      activePreset,
      query.inputTokens,
      query.cachedInputTokens,
      query.outputTokens,
      query.cacheWriteTokens,
      query.turnsPerRun,
      query.contextGrowthPerTurn,
      query.reasoningTokenMultiplier,
      query.audioMinutes,
      query.imageCount,
      query.videoSeconds,
    ]
  );

  const pricedModalityModels = useMemo(() => {
    const allowed = allowedModalitiesForPreset(activePreset);
    const task = {
      inputTokens: query.inputTokens,
      cachedInputTokens: query.cachedInputTokens,
      outputTokens: query.outputTokens,
      cacheWriteTokens: query.cacheWriteTokens ?? 0,
      turnsPerRun: query.turnsPerRun ?? 1,
      contextGrowthPerTurn: query.contextGrowthPerTurn ?? 0,
      reasoningTokenMultiplier: query.reasoningTokenMultiplier ?? 1,
    };
    return models
      .filter((m) => {
        if (m.status !== 'active' || !allowed.includes(m.modality)) return false;
        if (activePreset.modality !== 'text') {
          return costPerTaskFromPreset(m, activePresetCostInput) !== null;
        }
        if (costPerTaskUsd(m, task) === null) return false;
        const limits = checkModelTokenLimits(m, task, activePreset);
        return !limits.exceedsContextWindow && !limits.exceedsMaxOutput;
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [models, activePreset, activePresetCostInput]);

  const canUseTwoTier = pricedModalityModels.length >= 2;

  // 프리셋/토큰 한도 변화로 후보가 줄면 선택된 라우팅 모델을 유효한 후보로 보정한다
  useEffect(() => {
    if (pricedModalityModels.length === 0) return;
    const ids = pricedModalityModels.map((m) => m.id);
    if (!ids.includes(primaryModelId)) setPrimaryModelId(ids[0]);
    if (!ids.includes(fallbackModelId)) setFallbackModelId(ids[1] ?? ids[0]);
  }, [pricedModalityModels, primaryModelId, fallbackModelId]);

  const result = useMemo(
    () => solveWorkload(models, plans, presets, query),
    [models, plans, presets, query]
  );

  const hasMoreFeasible = result.feasible.length > DEFAULT_VISIBLE_ROWS;
  const isFeasibleExpanded = showAllFeasible && hasMoreFeasible;
  const displayedFeasible = isFeasibleExpanded
    ? result.feasible
    : result.feasible.slice(0, DEFAULT_VISIBLE_ROWS);

  const routingResult = useMemo(() => {
    if (!canUseTwoTier || !primaryModelId || !fallbackModelId) return null;
    return evaluateTwoTierRouting(models, plans, presets, {
      workload: query,
      primaryModelId,
      fallbackModelId,
      primaryTrafficRatio,
      constraints: {
        allowedProviders: query.allowedProviders,
        blockedProviders: query.blockedProviders,
        minProvenanceTier: query.minProvenanceTier,
        excludeReasoningModels: query.excludeReasoningModels,
        requireDistinctFallbackProvider: query.requireDistinctFallbackProvider,
      },
    });
  }, [canUseTwoTier, models, plans, presets, query, primaryModelId, fallbackModelId, primaryTrafficRatio]);

  const primarySelectedModel = useMemo(
    () => pricedModalityModels.find((m) => m.id === primaryModelId) ?? null,
    [pricedModalityModels, primaryModelId]
  );

  const compliantFallbackCandidates = useMemo(() => {
    return pricedModalityModels.filter((m) => {
      if (evaluateModelGovernance(m, query).length > 0) return false;
      if (
        query.requireDistinctFallbackProvider &&
        primarySelectedModel &&
        m.provider === primarySelectedModel.provider
      ) {
        return false;
      }
      return true;
    });
  }, [pricedModalityModels, query, primarySelectedModel]);

  const fallbackSelectOptions = useMemo(() => {
    if (!query.requireDistinctFallbackProvider || !primarySelectedModel) {
      return pricedModalityModels;
    }
    const distinct = pricedModalityModels.filter(
      (m) => m.provider !== primarySelectedModel.provider
    );
    const current = pricedModalityModels.find((m) => m.id === fallbackModelId);
    if (current && !distinct.some((m) => m.id === current.id)) {
      return [current, ...distinct];
    }
    return distinct.length > 0 ? distinct : pricedModalityModels;
  }, [pricedModalityModels, query.requireDistinctFallbackProvider, primarySelectedModel, fallbackModelId]);

  const exportMode: 'single' | 'two-tier' =
    canUseTwoTier && routingEnabled ? 'two-tier' : 'single';

  useEffect(() => {
    if (!showPolicyPreview) return;
    setPolicyTimestamp(new Date().toISOString());
  }, [
    showPolicyPreview,
    query,
    exportMode,
    primaryModelId,
    fallbackModelId,
    primaryTrafficRatio,
    portfolioWorkloads,
    sharedMonthlyBudgetUsd,
  ]);

  useEffect(() => {
    if (!showPolicyPreview || serializePolicyFn) return;
    let cancelled = false;
    loadRouterExportModule()
      .then((mod) => {
        if (!cancelled) {
          setSerializePolicyFn(() => mod.serializeRoutingPolicy);
        }
      })
      .catch(() => {
        // Ignore transient chunk load failures so preview remains safe
      });
    return () => {
      cancelled = true;
    };
  }, [showPolicyPreview, serializePolicyFn]);

  const canExportPolicy =
    exportMode === 'two-tier'
      ? Boolean(
          routingResult &&
            !routingResult.hasLimitViolation &&
            !routingResult.hasPolicyViolation &&
            routingResult.primaryCostPerTaskUsd !== null &&
            routingResult.fallbackCostPerTaskUsd !== null &&
            routingResult.primaryMonthlyUsd !== null &&
            routingResult.fallbackMonthlyUsd !== null &&
            routingResult.blendedCostPerTaskUsd !== null &&
            routingResult.blendedMonthlyUsd !== null
        )
      : Boolean(result.recommended);

  const selectedFormatMeta = useMemo(
    () =>
      ROUTER_EXPORT_FORMATS.find((fmt) => fmt.id === exportFormat) ?? ROUTER_EXPORT_FORMATS[0],
    [exportFormat]
  );

  const isSynchronousGateway = exportFormat !== 'valuerate';

  const buildPolicyForFormat = (
    format: RouterExportFormat,
    generatedAt?: string
  ) =>
    format === 'valuerate'
      ? buildRoutingPolicy({
          query,
          mode: exportMode,
          singleCandidate: result.recommended,
          twoTierResult: routingResult,
          generatedAt,
        })
      : buildRealtimeRoutingPolicy({
          models,
          plans,
          presets,
          query,
          mode: exportMode,
          singleCandidate: result.recommended,
          twoTierResult: routingResult,
          generatedAt,
        });

  const exportArtifact = useMemo(() => {
    if (!showPolicyPreview || !canExportPolicy || !policyTimestamp || !serializePolicyFn) {
      return null;
    }
    const policy = buildPolicyForFormat(exportFormat, policyTimestamp);
    return policy
      ? serializePolicyFn(policy, exportFormat, {
          batchDiscountRequested: query.useBatchDiscount,
        })
      : null;
  }, [
    showPolicyPreview,
    canExportPolicy,
    models,
    plans,
    presets,
    query,
    exportMode,
    result.recommended,
    routingResult,
    policyTimestamp,
    exportFormat,
    serializePolicyFn,
  ]);

  function handleSelectPreset(preset: OptimizerPresetInput) {
    const nextPair = defaultRoutingPair(models, preset);
    const isText = preset.modality === 'text';
    setQuery((prev) => ({
      ...prev,
      presetId: preset.id,
      inputTokens: preset.inputTokens,
      cachedInputTokens: preset.cachedInputTokens,
      outputTokens: preset.outputTokens,
      cacheWriteTokens: preset.cacheWriteTokens ?? 0,
      turnsPerRun: preset.turnsPerRun ?? 1,
      contextGrowthPerTurn: preset.contextGrowthPerTurn ?? 0,
      reasoningTokenMultiplier: preset.reasoningTokenMultiplier ?? 1,
      audioMinutes: preset.audioMinutes ?? null,
      imageCount: preset.imageCount ?? null,
      videoSeconds: preset.videoSeconds ?? null,
      monthlyRuns: preset.runsPerMonthHeavy,
      minScore: isText
        ? prev.minScore ?? (prev.objective === 'min-cost' ? 40 : null)
        : null,
      directBenchmarkOnly: isText ? prev.directBenchmarkOnly : false,
    }));
    setPrimaryModelId(nextPair.primaryId);
    setFallbackModelId(nextPair.fallbackId);
    setShowAllFeasible(false);
  }

  function handleObjectiveChange(nextObjective: OptimizationObjective) {
    setQuery((prev) => {
      if (nextObjective === 'max-quality') {
        return {
          ...prev,
          objective: nextObjective,
          maxMonthlyBudgetUsd: prev.maxMonthlyBudgetUsd ?? 5,
          minScore: null,
        };
      }
      if (nextObjective === 'min-cost') {
        return {
          ...prev,
          objective: nextObjective,
          minScore: prev.minScore ?? 40,
          maxMonthlyBudgetUsd: null,
        };
      }
      return {
        ...prev,
        objective: nextObjective,
      };
    });
  }

  function handleRelaxConstraints() {
    setQuery((prev) => ({
      ...prev,
      minScore: null,
      maxMonthlyBudgetUsd: null,
      directBenchmarkOnly: false,
      allowedProviders: [],
      blockedProviders: [],
      minProvenanceTier: null,
      excludeReasoningModels: false,
    }));
  }

  function handleToggleAllowedProvider(provider: string) {
    setQuery((prev) => {
      const current = prev.allowedProviders ?? [];
      const exists = current.includes(provider);
      const nextAllowed = exists
        ? current.filter((p) => p !== provider)
        : [...current, provider];
      const nextBlocked = (prev.blockedProviders ?? []).filter((p) => p !== provider);
      return {
        ...prev,
        allowedProviders: nextAllowed,
        blockedProviders: exists ? prev.blockedProviders : nextBlocked,
      };
    });
  }

  function handleToggleBlockedProvider(provider: string) {
    setQuery((prev) => {
      const current = prev.blockedProviders ?? [];
      const exists = current.includes(provider);
      const nextBlocked = exists
        ? current.filter((p) => p !== provider)
        : [...current, provider];
      const nextAllowed = (prev.allowedProviders ?? []).filter((p) => p !== provider);
      return {
        ...prev,
        blockedProviders: nextBlocked,
        allowedProviders: exists ? prev.allowedProviders : nextAllowed,
      };
    });
  }

  function handleClearGovernanceFilters() {
    setQuery((prev) => ({
      ...prev,
      allowedProviders: [],
      blockedProviders: [],
      minProvenanceTier: null,
      excludeReasoningModels: false,
      requireDistinctFallbackProvider: false,
    }));
  }

  function handleAutoRemediateFallback() {
    if (compliantFallbackCandidates.length === 0) return;
    const best = [...compliantFallbackCandidates].sort((a, b) => {
      const sa =
        activePreset.id === 'coding'
          ? (a.benchmarks.coding ?? a.benchmarks.general ?? -1)
          : activePreset.id === 'reasoning'
            ? (a.benchmarks.reasoning ?? a.benchmarks.general ?? -1)
            : (a.benchmarks.general ?? -1);
      const sb =
        activePreset.id === 'coding'
          ? (b.benchmarks.coding ?? b.benchmarks.general ?? -1)
          : activePreset.id === 'reasoning'
            ? (b.benchmarks.reasoning ?? b.benchmarks.general ?? -1)
            : (b.benchmarks.general ?? -1);
      return sb - sa || a.name.localeCompare(b.name);
    })[0];
    if (best) setFallbackModelId(best.id);
  }

  async function handleCopyPolicy() {
    if (!canExportPolicy) return;
    const freshPolicy = buildPolicyForFormat(exportFormat);
    if (!freshPolicy) return;
    let serialize = serializePolicyFn;
    if (!serialize) {
      try {
        const mod = await loadRouterExportModule();
        serialize = mod.serializeRoutingPolicy;
        if (isMountedRef.current) {
          setSerializePolicyFn(() => mod.serializeRoutingPolicy);
        }
      } catch {
        return;
      }
    }
    const artifact = serialize(freshPolicy, exportFormat, {
      batchDiscountRequested: query.useBatchDiscount,
    });
    try {
      await navigator.clipboard.writeText(artifact.content);
      if (isMountedRef.current) {
        setCopiedKey('policy');
        setCopyAnnouncementKey((k) => k + 1);
        window.setTimeout(() => {
          if (isMountedRef.current) setCopiedKey(null);
        }, 2000);
      }
    } catch {
      if (isMountedRef.current) {
        setShowPolicyPreview(true);
      }
    }
  }

  async function handleDownloadPolicy() {
    if (!canExportPolicy) return;
    const freshPolicy = buildPolicyForFormat(exportFormat);
    if (!freshPolicy) return;
    let serialize = serializePolicyFn;
    if (!serialize) {
      try {
        const mod = await loadRouterExportModule();
        serialize = mod.serializeRoutingPolicy;
        if (isMountedRef.current) {
          setSerializePolicyFn(() => mod.serializeRoutingPolicy);
        }
      } catch {
        return;
      }
    }
    const artifact = serialize(freshPolicy, exportFormat, {
      batchDiscountRequested: query.useBatchDiscount,
    });
    const blob = new Blob([artifact.content], { type: artifact.mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = artifact.filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  async function handleCopyShareUrl() {
    if (typeof window === 'undefined') return;
    const qs = serializeOptimizerStateToQuery({
      query,
      routingEnabled,
      primaryModelId,
      fallbackModelId,
      primaryTrafficRatio,
    });
    const shareUrl = `${window.location.origin}${window.location.pathname}?${qs}#optimizer`;
    try {
      window.history.replaceState(null, '', `?${qs}#optimizer`);
      await navigator.clipboard.writeText(shareUrl);
      setCopiedKey('url');
      setCopyAnnouncementKey((k) => k + 1);
      window.setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      // Fallback if clipboard API is unavailable
    }
  }

  const perfWeightPct = Math.round(
    (query.performanceWeight ?? DEFAULT_PERFORMANCE_WEIGHT) * 100
  );
  const costWeightPct = 100 - perfWeightPct;
  const primarySplitPct = Math.round(primaryTrafficRatio * 100);
  const fallbackSplitPct = 100 - primarySplitPct;

  const standardPlanRef = selectReferencePlanComparison(result.planComparisons);

  const textPresets = presets.filter((p) => p.modality === 'text');
  const nonTextPresets = presets.filter((p) => p.modality !== 'text');
  const isCostOnlyMode = result.isCostOnlyMode;

  const agenticSummaryParts: string[] = [];
  if (activePreset.modality === 'text') {
    const turns = Math.max(1, Math.floor(query.turnsPerRun ?? 1));
    const cw = Math.max(0, Math.floor(query.cacheWriteTokens ?? 0));
    const growth = Math.max(0, Math.floor(query.contextGrowthPerTurn ?? 0));
    const rm = query.reasoningTokenMultiplier ?? 1;
    if (turns > 1) agenticSummaryParts.push(`${turns}턴`);
    if (cw > 0) agenticSummaryParts.push(`CW ${cw.toLocaleString()}`);
    if (growth > 0) agenticSummaryParts.push(`+${growth.toLocaleString()}/턴`);
    if (rm > 1) agenticSummaryParts.push(`추론 ${rm}x`);
  }
  const hasActiveGovernanceFilters =
    (query.allowedProviders?.length ?? 0) > 0 ||
    (query.blockedProviders?.length ?? 0) > 0 ||
    Boolean(query.minProvenanceTier) ||
    Boolean(query.excludeReasoningModels) ||
    Boolean(query.requireDistinctFallbackProvider);

  const activeWorkloadSummary =
    activePreset.modality === 'audio'
      ? `${activePreset.label} · ${query.audioMinutes ?? activePreset.audioMinutes ?? 10}분/회`
      : activePreset.modality === 'image'
        ? `${activePreset.label} · ${query.imageCount ?? activePreset.imageCount ?? 4}장/회`
        : activePreset.modality === 'video'
          ? `${activePreset.label} · ${query.videoSeconds ?? activePreset.videoSeconds ?? 10}초/회`
          : `${activePreset.label} · ${query.inputTokens.toLocaleString()}/${query.cachedInputTokens.toLocaleString()}/${query.outputTokens.toLocaleString()} tok${
              agenticSummaryParts.length > 0 ? ` · ${agenticSummaryParts.join(' · ')}` : ''
            }`;

  return (
    <ErrorBoundary label="워크로드 제약 최적화">
    <div className="space-y-6">
      {/* Mode Switcher: Single Workload vs Multi-Workload Portfolio */}
      <div
        role="group"
        aria-label="최적화 모드 선택"
        className="flex flex-wrap items-center justify-between gap-3"
      >
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-pressed={optimizerMode === 'single'}
            onClick={() => setOptimizerMode('single')}
            className={`vr-preset-tab inline-flex items-center gap-1.5 ${
              optimizerMode === 'single' ? 'vr-preset-tab--active' : ''
            }`}
          >
            <Sliders className="h-3.5 w-3.5" aria-hidden="true" />
            <span>단일 워크로드 최적화</span>
          </button>
          <button
            type="button"
            aria-pressed={optimizerMode === 'portfolio'}
            onClick={() => setOptimizerMode('portfolio')}
            className={`vr-preset-tab inline-flex items-center gap-1.5 ${
              optimizerMode === 'portfolio' ? 'vr-preset-tab--active' : ''
            }`}
          >
            <Layers className="h-3.5 w-3.5" aria-hidden="true" />
            <span>멀티 워크로드 포트폴리오 ({portfolioWorkloads.length})</span>
          </button>
        </div>
        {hasActiveGovernanceFilters && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="vr-badge vr-badge--signal inline-flex items-center gap-1">
              <ShieldCheck className="h-3 w-3" aria-hidden="true" />
              <span>운영 거버넌스 정책 활성</span>
            </span>
          </div>
        )}
      </div>

      {optimizerMode === 'portfolio' ? (
        <Suspense
          fallback={
            <div
              role="status"
              aria-live="polite"
              className="surface-frame p-6 text-sm text-ink-variant"
            >
              포트폴리오 솔버를 불러오는 중...
            </div>
          }
        >
          <PortfolioOptimizerPanel
            models={models}
            plans={plans}
            presets={presets}
            query={query}
            setQuery={setQuery}
            portfolioWorkloads={portfolioWorkloads}
            setPortfolioWorkloads={setPortfolioWorkloads}
            sharedMonthlyBudgetUsd={sharedMonthlyBudgetUsd}
            setSharedMonthlyBudgetUsd={setSharedMonthlyBudgetUsd}
            hasActiveGovernanceFilters={hasActiveGovernanceFilters}
            onToggleAllowedProvider={handleToggleAllowedProvider}
            onToggleBlockedProvider={handleToggleBlockedProvider}
            onClearGovernanceFilters={handleClearGovernanceFilters}
            policyTimestamp={policyTimestamp}
          />
        </Suspense>
      ) : (
        <>
      {/* 1. Control Deck */}
      <section
        aria-label="워크로드 제약 조건 및 가중치 설정"
        className="surface-frame p-5 sm:p-6 space-y-5"
      >
        {/* Row 1: Preset Templates */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <Sliders className="h-4 w-4 text-primary" aria-hidden="true" />
              <span className="ledger-label">1. 프리셋 템플릿 (시작점)</span>
            </div>
            <div
              className="flex flex-wrap items-start gap-2"
              role="group"
              aria-label="최적화 프리셋 템플릿"
            >
              {textPresets.map((p) => {
                const active = query.presetId === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleSelectPreset(p)}
                    className={`vr-preset-tab ${active ? 'vr-preset-tab--active' : ''}`}
                  >
                    {p.label}
                  </button>
                );
              })}
              {nonTextPresets.length > 0 && (
                <div className="inline-flex flex-col">
                  <div className="flex flex-wrap items-center gap-2">
                    {nonTextPresets.map((p) => {
                      const active = query.presetId === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => handleSelectPreset(p)}
                          className={`vr-preset-tab ${active ? 'vr-preset-tab--active' : ''}`}
                        >
                          {p.label}
                        </button>
                      );
                    })}
                  </div>
                  <p className="mt-1.5 text-xs text-ink-variant">
                    비텍스트 프리셋은 네이티브 단가 기준 비용 최적화 모드로 동작합니다
                  </p>
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <TooltipButton
              tooltipDescription={
                isCostOnlyMode
                  ? '비텍스트 프리셋은 벤치마크 없이 네이티브 단가 기준 비용 최적화 모드로 동작합니다'
                  : '전용 벤치마크가 없어 종합(general) 점수로 대체된 모델을 제외합니다'
              }
              disabled={isCostOnlyMode}
              ariaPressed={!isCostOnlyMode && query.directBenchmarkOnly}
              onClick={() =>
                setQuery((prev) => ({ ...prev, directBenchmarkOnly: !prev.directBenchmarkOnly }))
              }
              className={`vr-pill vr-pill--sm ${
                !isCostOnlyMode && query.directBenchmarkOnly
                  ? 'vr-pill--selected'
                  : 'vr-pill--outline'
              } ${isCostOnlyMode ? 'opacity-50 cursor-not-allowed' : ''}`}
            >
              전용 벤치마크만 {!isCostOnlyMode && query.directBenchmarkOnly ? 'ON' : 'OFF'}
            </TooltipButton>
            <TooltipButton
              tooltipDescription="공식 Batch API 할인이 공개된 모델에 할인율을 적용합니다"
              ariaPressed={query.useBatchDiscount}
              onClick={() =>
                setQuery((prev) => ({ ...prev, useBatchDiscount: !prev.useBatchDiscount }))
              }
              className={`vr-pill vr-pill--sm ${
                query.useBatchDiscount ? 'vr-pill--active' : 'vr-pill--outline'
              }`}
            >
              Batch API 할인 {query.useBatchDiscount ? '적용' : '미적용'}
            </TooltipButton>
            <TooltipButton
              tooltipDescription={
                isCostOnlyMode
                  ? '비텍스트 프리셋에는 오프피크 토큰 단가가 적용되지 않습니다'
                  : '공식 Off-Peak UTC 할인 단가가 공개된 모델에 오프피크 요금을 적용합니다 (Batch 할인과 중첩 불가)'
              }
              disabled={isCostOnlyMode}
              ariaPressed={!isCostOnlyMode && Boolean(query.useOffPeakPricing)}
              onClick={() =>
                setQuery((prev) => ({ ...prev, useOffPeakPricing: !prev.useOffPeakPricing }))
              }
              className={`vr-pill vr-pill--sm ${
                !isCostOnlyMode && query.useOffPeakPricing
                  ? 'vr-pill--selected'
                  : 'vr-pill--outline'
              } ${isCostOnlyMode ? 'opacity-50 cursor-not-allowed' : ''}`}
            >
              Off-Peak 할인 {!isCostOnlyMode && query.useOffPeakPricing ? '적용' : '미적용'}
            </TooltipButton>
          </div>
        </div>

        {/* Row 2: Custom Token Mix (Text) OR Native Unit Input (Non-Text) & Monthly Volume */}
        {activePreset.modality === 'text' ? (
          <div className="space-y-4 pt-4 border-t border-hairline">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="space-y-1.5">
                <label htmlFor="opt-input-tokens" className="ledger-label block">
                  입력 토큰 (Input)
                </label>
                <input
                  id="opt-input-tokens"
                  type="number"
                  min={0}
                  step={500}
                  value={query.inputTokens}
                  onChange={(e) =>
                    setQuery((prev) => ({
                      ...prev,
                      inputTokens: Math.max(0, Number(e.target.value) || 0),
                    }))
                  }
                  className="vr-input w-full rounded-btn px-3 py-2 tnum text-sm focus:border-primary"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="opt-cached-tokens" className="ledger-label block">
                  캐시 입력 (Cached)
                </label>
                <input
                  id="opt-cached-tokens"
                  type="number"
                  min={0}
                  step={500}
                  value={query.cachedInputTokens}
                  onChange={(e) =>
                    setQuery((prev) => ({
                      ...prev,
                      cachedInputTokens: Math.max(0, Number(e.target.value) || 0),
                    }))
                  }
                  className="vr-input w-full rounded-btn px-3 py-2 tnum text-sm focus:border-primary"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="opt-output-tokens" className="ledger-label block">
                  출력 토큰 (Output)
                </label>
                <input
                  id="opt-output-tokens"
                  type="number"
                  min={0}
                  step={200}
                  value={query.outputTokens}
                  onChange={(e) =>
                    setQuery((prev) => ({
                      ...prev,
                      outputTokens: Math.max(0, Number(e.target.value) || 0),
                    }))
                  }
                  className="vr-input w-full rounded-btn px-3 py-2 tnum text-sm focus:border-primary"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="opt-monthly-runs" className="ledger-label block">
                  월간 실행 횟수
                </label>
                <input
                  id="opt-monthly-runs"
                  type="number"
                  min={1}
                  step={100}
                  value={query.monthlyRuns}
                  onChange={(e) =>
                    setQuery((prev) => ({
                      ...prev,
                      monthlyRuns: Math.max(1, Number(e.target.value) || 1),
                    }))
                  }
                  className="vr-input w-full rounded-btn px-3 py-2 tnum text-sm focus:border-primary"
                />
              </div>
            </div>

            {/* Agentic Multi-Turn & Reasoning Loop Controls */}
            <div
              role="group"
              aria-label="에이전트 멀티턴 및 추론 루프 설정"
              className="rounded-btn border border-hairline bg-stone-low/60 p-3.5 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="ledger-label">에이전트 루프 · 캐시 쓰기 · 추론 토큰 시뮬레이션</span>
                <span className="text-xs text-ink-variant">
                  추론 배수는 추론(Reasoning) 모델에만 적용 · 캐시 쓰기 단가 미공개 시 기본 입력 단가로 하한 표기
                </span>
              </div>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="space-y-1.5">
                  <label htmlFor="opt-turns-per-run" className="ledger-label block">
                    실행당 턴 수 (Turns)
                  </label>
                  <input
                    id="opt-turns-per-run"
                    type="number"
                    min={1}
                    step={1}
                    value={query.turnsPerRun ?? 1}
                    onChange={(e) =>
                      setQuery((prev) => ({
                        ...prev,
                        turnsPerRun: Math.max(1, Math.floor(Number(e.target.value) || 1)),
                      }))
                    }
                    className="vr-input w-full rounded-btn px-3 py-2 tnum text-sm focus:border-primary"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="opt-cache-write-tokens" className="ledger-label block">
                    캐시 쓰기 (Cache Write)
                  </label>
                  <input
                    id="opt-cache-write-tokens"
                    type="number"
                    min={0}
                    step={500}
                    value={query.cacheWriteTokens ?? 0}
                    onChange={(e) =>
                      setQuery((prev) => ({
                        ...prev,
                        cacheWriteTokens: Math.max(0, Math.floor(Number(e.target.value) || 0)),
                      }))
                    }
                    className="vr-input w-full rounded-btn px-3 py-2 tnum text-sm focus:border-primary"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="opt-context-growth" className="ledger-label block">
                    턴당 컨텍스트 증가 (tok)
                  </label>
                  <input
                    id="opt-context-growth"
                    type="number"
                    min={0}
                    step={1000}
                    value={query.contextGrowthPerTurn ?? 0}
                    onChange={(e) =>
                      setQuery((prev) => ({
                        ...prev,
                        contextGrowthPerTurn: Math.max(0, Math.floor(Number(e.target.value) || 0)),
                      }))
                    }
                    className="vr-input w-full rounded-btn px-3 py-2 tnum text-sm focus:border-primary"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="opt-reasoning-multiplier" className="ledger-label block">
                    추론 토큰 배수 (x)
                  </label>
                  <input
                    id="opt-reasoning-multiplier"
                    type="number"
                    min={1}
                    step={0.5}
                    value={query.reasoningTokenMultiplier ?? 1}
                    onChange={(e) => {
                      const n = Number(e.target.value);
                      setQuery((prev) => ({
                        ...prev,
                        reasoningTokenMultiplier:
                          Number.isFinite(n) && n >= 1 ? Math.round(n * 100) / 100 : 1,
                      }));
                    }}
                    className="vr-input w-full rounded-btn px-3 py-2 tnum text-sm focus:border-primary"
                  />
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-4 border-t border-hairline">
            {activePreset.modality === 'audio' && (
              <div className="space-y-1.5">
                <label htmlFor="opt-audio-minutes" className="ledger-label block">
                  오디오 길이 (분 / 회)
                </label>
                <input
                  id="opt-audio-minutes"
                  type="number"
                  min={1}
                  step={1}
                  value={query.audioMinutes ?? activePreset.audioMinutes ?? 10}
                  onChange={(e) =>
                    setQuery((prev) => ({
                      ...prev,
                      audioMinutes: Math.max(1, Number(e.target.value) || 1),
                    }))
                  }
                  className="vr-input w-full rounded-btn px-3 py-2 tnum text-sm focus:border-primary"
                />
              </div>
            )}
            {activePreset.modality === 'image' && (
              <div className="space-y-1.5">
                <label htmlFor="opt-image-count" className="ledger-label block">
                  이미지 수량 (장 / 회)
                </label>
                <input
                  id="opt-image-count"
                  type="number"
                  min={1}
                  step={1}
                  value={query.imageCount ?? activePreset.imageCount ?? 4}
                  onChange={(e) =>
                    setQuery((prev) => ({
                      ...prev,
                      imageCount: Math.max(1, Math.floor(Number(e.target.value) || 1)),
                    }))
                  }
                  className="vr-input w-full rounded-btn px-3 py-2 tnum text-sm focus:border-primary"
                />
              </div>
            )}
            {activePreset.modality === 'video' && (
              <div className="space-y-1.5">
                <label htmlFor="opt-video-seconds" className="ledger-label block">
                  비디오 길이 (초 / 회)
                </label>
                <input
                  id="opt-video-seconds"
                  type="number"
                  min={1}
                  step={1}
                  value={query.videoSeconds ?? activePreset.videoSeconds ?? 10}
                  onChange={(e) =>
                    setQuery((prev) => ({
                      ...prev,
                      videoSeconds: Math.max(1, Number(e.target.value) || 1),
                    }))
                  }
                  className="vr-input w-full rounded-btn px-3 py-2 tnum text-sm focus:border-primary"
                />
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="opt-monthly-runs" className="ledger-label block">
                월간 실행 횟수
              </label>
              <input
                id="opt-monthly-runs"
                type="number"
                min={1}
                step={50}
                value={query.monthlyRuns}
                onChange={(e) =>
                  setQuery((prev) => ({
                    ...prev,
                    monthlyRuns: Math.max(1, Number(e.target.value) || 1),
                  }))
                }
                className="vr-input w-full rounded-btn px-3 py-2 tnum text-sm focus:border-primary"
              />
            </div>

            <div className="sm:col-span-2 flex items-end">
              <div className="w-full rounded-btn border border-hairline bg-stone-low px-3.5 py-2 text-xs text-ink-variant leading-relaxed">
                <strong className="font-semibold text-carbon">비용 최적화 모드:</strong>{' '}
                비텍스트 모달리티는 텍스트 벤치마크 없이 공식 네이티브 단가(분당·장당·초당) 기준으로 최저 월간 API 비용을 산출합니다.
              </div>
            </div>
          </div>
        )}

        {/* Row 3: Objective, Quality Floor, Budget Cap, Composite Weights */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 pt-4 border-t border-hairline items-end">
          <div className="lg:col-span-5 space-y-2">
            <span className="ledger-label block">2. 최적화 목표</span>
            {isCostOnlyMode ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="vr-tier-chip vr-tier-chip--active cursor-default">
                  최저 비용 (네이티브 단가 기준)
                </span>
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="최적화 목표 선택">
                {OBJECTIVE_OPTIONS.map((opt) => {
                  const active = query.objective === opt.id;
                  return (
                    <TooltipButton
                      key={opt.id}
                      tooltipDescription={opt.hint}
                      ariaPressed={active}
                      onClick={() => handleObjectiveChange(opt.id)}
                      className={`vr-tier-chip ${active ? 'vr-tier-chip--active' : ''}`}
                    >
                      {opt.label}
                    </TooltipButton>
                  );
                })}
              </div>
            )}
          </div>

          <div className="lg:col-span-2 space-y-1.5">
            <label htmlFor="opt-min-score" className="ledger-label block">
              품질 하한 (0–100)
            </label>
            <input
              id="opt-min-score"
              type="number"
              min={0}
              max={100}
              step={1}
              disabled={isCostOnlyMode}
              placeholder={isCostOnlyMode ? '비용 전용' : '제한 없음'}
              value={isCostOnlyMode ? '' : (query.minScore ?? '')}
              onChange={(e) => {
                const raw = e.target.value.trim();
                setQuery((prev) => ({
                  ...prev,
                  minScore: raw === '' ? null : Math.max(0, Math.min(100, Number(raw))),
                }));
              }}
              className={`vr-input w-full rounded-btn px-3 py-2 tnum text-sm focus:border-primary ${
                isCostOnlyMode ? 'opacity-50 cursor-not-allowed' : ''
              }`}
            />
          </div>

          <div className="lg:col-span-2 space-y-1.5">
            <label htmlFor="opt-max-budget" className="ledger-label block">
              월 예산 상한 ($/월)
            </label>
            <input
              id="opt-max-budget"
              type="number"
              min={0}
              step={1}
              placeholder="제한 없음"
              value={query.maxMonthlyBudgetUsd ?? ''}
              onChange={(e) => {
                const raw = e.target.value.trim();
                setQuery((prev) => ({
                  ...prev,
                  maxMonthlyBudgetUsd: raw === '' ? null : Math.max(0, Number(raw)),
                }));
              }}
              className="vr-input w-full rounded-btn px-3 py-2 tnum text-sm focus:border-primary"
            />
          </div>

          <div className="lg:col-span-3 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="opt-perf-weight" className="ledger-label">
                성능 / 비용 가중치
              </label>
              <span className="tnum text-xs font-semibold text-primary">
                {isCostOnlyMode ? '비용 100%' : `${perfWeightPct}% / ${costWeightPct}%`}
              </span>
            </div>
            <input
              id="opt-perf-weight"
              type="range"
              min={0}
              max={100}
              step={5}
              disabled={isCostOnlyMode}
              value={perfWeightPct}
              onChange={(e) =>
                setQuery((prev) => ({
                  ...prev,
                  performanceWeight: Number(e.target.value) / 100,
                }))
              }
              className="ramp-slider"
            />
          </div>
        </div>

        {/* Row 4: Operational Governance Filters */}
        <div className="pt-4 border-t border-hairline space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
              <span className="ledger-label">3. 운영 거버넌스 정책 (제공사 · 단가 신뢰도 · 추론 모드)</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <TooltipButton
                tooltipDescription="isReasoning=true 추론 모델을 제외하여 저지연 대화형 후보만 남깁니다"
                ariaPressed={Boolean(query.excludeReasoningModels)}
                onClick={() =>
                  setQuery((prev) => ({
                    ...prev,
                    excludeReasoningModels: !prev.excludeReasoningModels,
                  }))
                }
                className={`vr-pill vr-pill--sm ${
                  query.excludeReasoningModels ? 'vr-pill--selected' : 'vr-pill--outline'
                }`}
              >
                추론 모델 제외 (저지연 대화용) {query.excludeReasoningModels ? 'ON' : 'OFF'}
              </TooltipButton>
              {hasActiveGovernanceFilters && (
                <button
                  type="button"
                  onClick={handleClearGovernanceFilters}
                  className="text-xs font-medium text-primary hover:underline cursor-pointer"
                >
                  거버넌스 초기화
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            <div className="lg:col-span-3 space-y-1.5">
              <label htmlFor="opt-min-provenance" className="text-xs font-medium text-ink-variant block">
                최소 단가 신뢰도 등급
              </label>
              <select
                id="opt-min-provenance"
                value={query.minProvenanceTier ?? ''}
                onChange={(e) =>
                  setQuery((prev) => ({
                    ...prev,
                    minProvenanceTier: (e.target.value || null) as PricingProvenanceTier | null,
                  }))
                }
                className="vr-select w-full rounded-btn px-3 py-2 text-sm focus:border-primary"
              >
                {PROVENANCE_FILTER_OPTIONS.map((opt) => (
                  <option key={opt.value || 'none'} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="lg:col-span-5 space-y-1.5">
              <span className="text-xs font-medium text-ink-variant block">
                허용 제공사 (Allowlist · 미선택 시 전체 허용)
              </span>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="허용 제공사 선택">
                {CANONICAL_MODEL_PROVIDERS.map((provider) => {
                  const active = (query.allowedProviders ?? []).includes(provider);
                  return (
                    <button
                      key={provider}
                      type="button"
                      aria-pressed={active}
                      onClick={() => handleToggleAllowedProvider(provider)}
                      className={`vr-pill vr-pill--sm ${
                        active ? 'vr-pill--selected' : 'vr-pill--outline'
                      }`}
                    >
                      {provider}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="lg:col-span-4 space-y-1.5">
              <span className="text-xs font-medium text-ink-variant block">
                차단 제공사 (Blocklist)
              </span>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="차단 제공사 선택">
                {CANONICAL_MODEL_PROVIDERS.map((provider) => {
                  const active = (query.blockedProviders ?? []).includes(provider);
                  return (
                    <button
                      key={provider}
                      type="button"
                      aria-pressed={active}
                      onClick={() => handleToggleBlockedProvider(provider)}
                      className={`vr-pill vr-pill--sm ${
                        active ? 'vr-pill--active' : 'vr-pill--outline'
                      }`}
                    >
                      {provider}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Instant Verdict OR Infeasibility Empty-State Banner */}
      {result.recommended ? (
        <section
          aria-label="최적화 추천 결과"
          className="rounded-card border border-accent/30 bg-accent-tint p-5 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-5 items-center"
        >
          <div className="lg:col-span-7 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-accent-ink" aria-hidden="true" />
              <span className="tnum text-xs font-medium uppercase tracking-wider text-accent-ink">
                OPTIMAL CANDIDATE · {result.feasible.length}개 통과 / 전체 {result.totalEvaluatedCount}개
              </span>
              {result.recommended.isPareto && (
                <span className="vr-badge vr-badge--accent-solid text-xs py-0 px-1.5">
                  PARETO
                </span>
              )}
              {isCostOnlyMode && (
                <span className="vr-badge vr-badge--soft text-xs py-0 px-1.5">
                  비용 최적화
                </span>
              )}
              {result.recommended.model.pricingProvenance && (
                <InfoTooltip
                  content={`${
                    PROVENANCE_TIER_DESCRIPTIONS[result.recommended.model.pricingProvenance.tier]
                  } · 출처: ${formatProvenanceSources(
                    result.recommended.model.pricingProvenance
                  )} · 확인일: ${formatUtcDate(
                    result.recommended.model.pricingProvenance.verifiedAt
                  )}`}
                  ariaLabel={`${PROVENANCE_TIER_SHORT_LABELS[result.recommended.model.pricingProvenance.tier]} — ${result.recommended.model.name} 단가 출처 설명`}
                  className={`${
                    PROVENANCE_TIER_BADGE_CLASS[result.recommended.model.pricingProvenance.tier]
                  } vr-badge-btn vr-badge--interactive text-xs px-1.5`}
                >
                  {PROVENANCE_TIER_SHORT_LABELS[result.recommended.model.pricingProvenance.tier]}
                </InfoTooltip>
              )}
              {result.recommended.appliedOffPeak && (
                <InfoTooltip
                  content={
                    result.recommended.model.officialPricing.offPeakPricing?.windowUtc ??
                    'Off-Peak UTC 할인 적용'
                  }
                  ariaLabel={`${result.recommended.model.name} Off-Peak UTC 할인 시간대 안내`}
                  className="vr-badge vr-badge--accent vr-badge-btn vr-badge--interactive text-xs px-1.5"
                >
                  Off-Peak
                  {result.recommended.model.officialPricing.offPeakPricing?.windowUtc
                    ? ` ${result.recommended.model.officialPricing.offPeakPricing.windowUtc.split(' (')[0]}`
                    : ''}
                  {result.recommended.offPeakDiscountAppliedPercent > 0
                    ? ` -${result.recommended.offPeakDiscountAppliedPercent}%`
                    : ''}
                </InfoTooltip>
              )}
              {result.recommended.appliedLongContext && (
                <InfoTooltip
                  content="프롬프트 토큰이 장문 컨텍스트 할증 기준을 초과해 할증 단가가 적용되었습니다"
                  ariaLabel={`장문 할증 — ${result.recommended.model.name} 장문 컨텍스트 할증 적용 안내`}
                  className="vr-badge vr-badge--signal vr-badge-btn vr-badge--interactive text-xs px-1.5"
                >
                  장문 할증
                </InfoTooltip>
              )}
              {result.recommended.longContextRatesUndisclosed && (
                <InfoTooltip
                  content="장문 컨텍스트 기준 초과 구간이나 공식 할증 단가가 미공개여서 기본 단가로 산출했습니다"
                  ariaLabel={`장문 할증 미공개 — ${result.recommended.model.name} 장문 할증 단가 미공개 안내`}
                  className="vr-badge vr-badge--caution vr-badge-btn vr-badge--interactive text-xs px-1.5"
                >
                  장문 할증 미공개
                </InfoTooltip>
              )}
              {result.recommended.cacheWriteRatesUndisclosed && (
                <InfoTooltip
                  content="공식 캐시 쓰기(Cache Write) 단가가 미공개여서 기본 입력 단가로 하한 추정했습니다"
                  ariaLabel={`${result.recommended.model.name} 캐시 쓰기 단가 미공개 안내`}
                  className="vr-badge vr-badge--caution vr-badge-btn vr-badge--interactive text-xs px-1.5"
                >
                  캐시 쓰기 단가 미공개
                </InfoTooltip>
              )}
            </div>

            <h2 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-accent-ink">
              <a
                href={`/models/${result.recommended.model.id}`}
                className="inline-block min-h-6 align-middle underline-offset-2 hover:underline"
              >
                {result.recommended.model.name}
              </a>{' '}
              <span className="text-base font-medium text-accent-ink/80">
                ({result.recommended.model.provider})
              </span>
            </h2>

            <p className="text-sm text-accent-ink/90 leading-relaxed">
              {result.recommended.benchmarkScore !== null &&
              result.recommended.benchmarkMetric !== null ? (
                <>
                  {METRIC_LABELS[result.recommended.benchmarkMetric]} 벤치마크{' '}
                  <strong className="tnum font-semibold">
                    {result.recommended.benchmarkScore.toFixed(1)}점
                  </strong>
                  {result.recommended.usedGeneralFallback ? ' (종합 대체)' : ' (전용)'} ·{' '}
                </>
              ) : (
                <>네이티브 단가 기준 · </>
              )}
              월{' '}
              <strong className="tnum font-semibold">
                {formatMonthlyUsd(result.recommended.monthlyApiUsd)}
              </strong>{' '}
              (월 {query.monthlyRuns.toLocaleString()}회 기준)
              {result.recommended.marginBelowBudgetUsd !== null && (
                <>
                  {' '}
                  · 예산 상한 대비{' '}
                  <strong className="tnum font-semibold">
                    {formatMonthlyUsd(result.recommended.marginBelowBudgetUsd)} 여유
                  </strong>
                </>
              )}
              {result.recommended.marginAboveQualityFloor !== null && (
                <>
                  {' '}
                  · 품질 하한 대비{' '}
                  <strong className="tnum font-semibold">
                    +{result.recommended.marginAboveQualityFloor.toFixed(1)}점
                  </strong>
                </>
              )}
            </p>
            {!isCostOnlyMode && (
              <p className="text-xs text-accent-ink">
                {result.recommended.appliedLongContext
                  ? '컨텍스트·출력 한도 검증 완료 · 장문 컨텍스트 할증 단가 반영'
                  : '컨텍스트·출력 한도 및 장문 할증 검증 완료'}
              </p>
            )}
          </div>

          <div className="lg:col-span-5 grid grid-cols-2 gap-3 rounded-btn border border-hairline bg-paper p-4">
            <div className="flex flex-col gap-0.5 min-w-0">
              <span className="tnum text-xs text-ink-variant">추천 API 월 비용</span>
              <span className="tnum text-lg font-semibold text-accent">
                {formatMonthlyUsd(result.recommended.monthlyApiUsd)}
              </span>
              <span className="tnum text-xs text-ink-variant">
                1회 {fixedTaskCost(result.recommended.costPerTaskUsd)}
              </span>
              {query.useOffPeakPricing && !isCostOnlyMode && (
                <InfoTooltip
                  content={
                    result.recommended.model.officialPricing.offPeakPricing?.windowUtc ??
                    'Off-Peak UTC 할인 적용 여부 안내'
                  }
                  ariaLabel={`${result.recommended.model.name} Off-Peak 적용 안내`}
                  className={`text-micro leading-snug text-left ${
                    result.recommended.appliedOffPeak ? 'text-accent-ink font-medium' : 'text-ink-variant'
                  }`}
                >
                  {result.recommended.appliedOffPeak
                    ? `Off-Peak 적용${
                        result.recommended.offPeakDiscountAppliedPercent > 0
                          ? ` (-${result.recommended.offPeakDiscountAppliedPercent}%)`
                          : ''
                      }`
                    : 'Off-Peak 미지원 · 표준 단가'}
                </InfoTooltip>
              )}
            </div>
            <div className="flex flex-col gap-0.5 border-l border-hairline pl-3 min-w-0">
              <span className="tnum text-xs text-ink-variant">구독 플랜 비교</span>
              {standardPlanRef ? (
                <>
                  <span className="tnum text-lg font-semibold text-carbon">
                    {standardPlanRef.subscriptionCheaper
                      ? '구독 유리'
                      : `API ${formatMonthlyUsd(standardPlanRef.apiSavingsVsPlanUsd)} 절감`}
                  </span>
                  <span className="tnum text-xs text-ink-variant truncate">
                    vs {standardPlanRef.plan.name} (
                    {formatMonthlyUsd(standardPlanRef.effectiveMonthlyPlanUsd)}/월)
                  </span>
                  {standardPlanRef.capExhausted && (
                    <span className="tnum text-xs text-primary">
                      크레딧 한도 초과 · 추가 충전 +{formatMonthlyUsd(standardPlanRef.overageCostUsd)} 반영
                    </span>
                  )}
                </>
              ) : (
                <>
                  <span className="text-base font-semibold text-carbon">
                    포함 구독 플랜 없음
                  </span>
                  <span className="text-xs text-ink-variant leading-snug">
                    이 모델을 포함하는 활성 유료 플랜 없음 · 크레딧 한도 반영
                  </span>
                </>
              )}
            </div>
          </div>
        </section>
      ) : (
        <section
          role="status"
          aria-label="제약 조건 충족 모델 없음"
          className="rounded-card border border-caution-border bg-signal-tint p-5 sm:p-6 space-y-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5 max-w-2xl">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-primary" aria-hidden="true" />
                <span className="tnum text-xs font-semibold uppercase tracking-wider text-primary">
                  INFEASIBLE CONSTRAINTS · 충족 모델 없음
                </span>
              </div>
              <h2 className="text-lg sm:text-xl font-semibold tracking-[-0.01em] text-carbon">
                현재 제약 조건을 모두 만족하는 검증 모델이 없습니다
              </h2>
              <p className="text-sm text-carbon/85 leading-relaxed">
                {result.infeasibility?.summary}
              </p>
            </div>
            <button
              type="button"
              onClick={handleRelaxConstraints}
              className="vr-btn-secondary text-xs shrink-0"
            >
              제약 조건 초기화
            </button>
          </div>

          {result.infeasibility?.closestCandidate && (
            <div className="rounded-btn border border-hairline bg-paper p-4 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <span className="ledger-label block">가장 근접했으나 탈락한 후보</span>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-carbon">
                    {result.infeasibility.closestCandidate.model.name}
                  </span>
                  <span className="tnum text-xs text-ink-variant">
                    · {result.infeasibility.closestCandidate.model.provider}
                  </span>
                  {result.infeasibility.closestCandidate.reasons.map((reason) => (
                    <span key={reason} className="vr-badge vr-badge--caution text-xs">
                      {EXCLUSION_LABELS[reason]}
                    </span>
                  ))}
                </div>
              </div>
              <div className="flex items-center gap-4 tnum text-xs">
                <div>
                  <span className="text-ink-variant block">성능 점수</span>
                  <span className="font-semibold text-carbon">
                    {result.infeasibility.closestCandidate.benchmarkScore !== null
                      ? result.infeasibility.closestCandidate.benchmarkScore.toFixed(1)
                      : '미집계'}
                  </span>
                </div>
                <div className="border-l border-hairline pl-4">
                  <span className="text-ink-variant block">월간 비용</span>
                  <span className="font-semibold text-carbon">
                    {formatMonthlyUsd(result.infeasibility.closestCandidate.monthlyApiUsd)}
                  </span>
                </div>
              </div>
            </div>
          )}
        </section>
      )}

      {/* 3. Ranked Feasible Models Table */}
      <section aria-label="제약 충족 모델 순위" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h3 className="text-lg font-semibold tracking-[-0.01em] text-carbon">
              제약 충족 모델 순위 ({result.feasible.length}개)
            </h3>
            <span className="vr-badge vr-badge--soft tnum whitespace-normal break-words">
              {activeWorkloadSummary}
            </span>
          </div>
          <span className="tnum text-xs text-ink-variant">
            제외 {result.excluded.length}개 (단가·벤치마크 미공개 및 제약 미충족 포함)
          </span>
        </div>

        {result.feasible.length > 0 && (
          <div className="surface-frame overflow-hidden">
            <div className="relative">
              <div
                tabIndex={0}
                role="region"
                aria-labelledby="optimizer-table-caption"
                className={`ledger-table-region ledger-table-region--embedded ${
                  isFeasibleExpanded ? '' : 'ledger-table-region--unbounded'
                }`}
              >
                <table
                  className="ledger-table ledger-table-stacked ledger-table-stacked--span-pairs"
                  style={
                    {
                      '--label-1': '"성능 점수"',
                      '--label-2': '"1회당 비용"',
                      '--label-3': '"월간 API 비용"',
                      '--label-4': '"제약 여유"',
                      '--label-5': '"가중 종합"',
                      '--label-6': '"라우팅 지정"',
                    } as React.CSSProperties
                  }
                >
                  <caption id="optimizer-table-caption" className="sr-only">
                    사용자 워크로드 및 제약 조건을 충족하는 AI 모델 순위표
                  </caption>
                  <thead>
                    <tr className="border-b border-hairline text-left">
                      <th scope="col" className="px-4 py-3 ledger-label min-w-[230px]">순위 · 모델 · 제공사</th>
                      <th scope="col" className="px-4 py-3 ledger-label text-right whitespace-nowrap">성능 점수</th>
                      <th scope="col" className="px-4 py-3 ledger-label text-right whitespace-nowrap">1회당 비용</th>
                      <th scope="col" className="px-4 py-3 ledger-label text-right whitespace-nowrap">월간 API 비용</th>
                      <th scope="col" className="px-4 py-3 ledger-label text-right whitespace-nowrap">제약 여유</th>
                      <th scope="col" className="px-4 py-3 ledger-label text-right whitespace-nowrap">
                        가중 종합 ({perfWeightPct}/{costWeightPct})
                      </th>
                      <th scope="col" className="px-4 py-3 ledger-label text-right whitespace-nowrap">2-티어 지정</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-hairline">
                    {displayedFeasible.map((row, idx) => {
                  const m = row.model;
                  const rank = idx + 1;
                  const tierBadge = TIER_BADGE_CLASS[m.performanceTier] ?? 'vr-badge vr-badge--soft';
                  const isPrimary = primaryModelId === m.id;
                  const isFallback = fallbackModelId === m.id;

                  return (
                    <tr
                      key={m.id}
                      className={rank === 1 ? 'ledger-row-highlight vr-row' : 'vr-row'}
                    >
                      <th scope="row" className="px-4 py-3 text-left font-medium text-carbon vr-th-model">
                        <div className="flex items-center gap-3">
                          <span
                            className={`tnum text-xs font-semibold w-5 shrink-0 text-center ${
                              rank === 1 ? 'text-primary' : 'text-carbon'
                            }`}
                          >
                            {String(rank).padStart(2, '0')}
                          </span>
                          <ModelLogo model={m} size="sm" boxed />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <a
                                href={`/models/${m.id}`}
                                className="vr-model-row-link"
                              >
                                <span className="font-semibold text-carbon truncate">{m.name}</span>
                              </a>
                              <span className={`${tierBadge} text-xs py-0 px-1.5`}>
                                {PERFORMANCE_TIER_LABELS[m.performanceTier]}
                              </span>
                              {row.isPareto && (
                                <InfoTooltip
                                  content="동일 이하 비용 대비 최고 성능(파레토 최적)"
                                  ariaLabel={`${m.name} PARETO 최적 배지 설명`}
                                  className="vr-badge vr-badge--accent-solid vr-badge--interactive shrink-0 text-xs px-1.5 hover:bg-accent-hover transition-colors"
                                >
                                  PARETO
                                </InfoTooltip>
                              )}
                              {m.pricingProvenance && (
                                <InfoTooltip
                                  content={`${
                                    PROVENANCE_TIER_DESCRIPTIONS[m.pricingProvenance.tier]
                                  } · 출처: ${formatProvenanceSources(
                                    m.pricingProvenance
                                  )} · 확인일: ${formatUtcDate(m.pricingProvenance.verifiedAt)}`}
                                  ariaLabel={`${PROVENANCE_TIER_SHORT_LABELS[m.pricingProvenance.tier]} — ${m.name} 단가 출처 설명`}
                                  className={`${
                                    PROVENANCE_TIER_BADGE_CLASS[m.pricingProvenance.tier]
                                  } vr-badge-btn vr-badge--interactive shrink-0 text-xs px-1.5`}
                                >
                                  {PROVENANCE_TIER_SHORT_LABELS[m.pricingProvenance.tier]}
                                </InfoTooltip>
                              )}
                              {row.batchDiscountAppliedPercent > 0 && (
                                <span className="vr-badge vr-badge--signal text-xs py-0 px-1.5">
                                  BATCH -{row.batchDiscountAppliedPercent}%
                                </span>
                              )}
                              {row.appliedOffPeak && (
                                <InfoTooltip
                                  content={
                                    m.officialPricing.offPeakPricing?.windowUtc ??
                                    'Off-Peak UTC 할인 적용'
                                  }
                                  ariaLabel={`${m.name} Off-Peak UTC 할인 시간대 안내`}
                                  className="vr-badge vr-badge--accent vr-badge-btn vr-badge--interactive text-xs px-1.5"
                                >
                                  OFF-PEAK
                                  {row.offPeakDiscountAppliedPercent > 0
                                    ? ` -${row.offPeakDiscountAppliedPercent}%`
                                    : ''}
                                </InfoTooltip>
                              )}
                              {row.appliedLongContext && (
                                <InfoTooltip
                                  content="장문 컨텍스트 할증 단가가 적용되었습니다"
                                  ariaLabel={`장문 할증 — ${m.name} 장문 컨텍스트 할증 적용 안내`}
                                  className="vr-badge vr-badge--signal vr-badge-btn vr-badge--interactive shrink-0 text-xs px-1.5"
                                >
                                  장문 할증
                                </InfoTooltip>
                              )}
                              {row.longContextRatesUndisclosed && (
                                <InfoTooltip
                                  content="장문 컨텍스트 임계치를 초과했으나 초과 단가가 미공개여서 기본 단가로 계산되었습니다"
                                  ariaLabel={`장문 할증 미공개 — ${m.name} 장문 할증 단가 미공개 안내`}
                                  className="vr-badge vr-badge--caution vr-badge-btn vr-badge--interactive shrink-0 text-xs px-1.5"
                                >
                                  장문 할증 미공개
                                </InfoTooltip>
                              )}
                              {row.cacheWriteRatesUndisclosed && (
                                <InfoTooltip
                                  content="공식 캐시 쓰기(Cache Write) 단가가 미공개여서 기본 입력 단가로 하한 추정했습니다"
                                  ariaLabel={`${m.name} 캐시 쓰기 단가 미공개 안내`}
                                  className="vr-badge vr-badge--caution vr-badge-btn vr-badge--interactive text-xs px-1.5"
                                >
                                  캐시 쓰기 미공개
                                </InfoTooltip>
                              )}
                            </div>
                            <div className="tnum text-xs font-normal text-ink-variant truncate">
                              {m.provider} · {m.id}
                            </div>
                          </div>
                        </div>
                      </th>

                      <td data-col="1" className="px-4 py-3 text-right tnum text-xs whitespace-nowrap">
                        {row.benchmarkScore !== null && row.benchmarkMetric !== null ? (
                          <div className="inline-flex flex-col items-end">
                            <span className="font-semibold text-carbon text-sm">
                              {row.benchmarkScore.toFixed(1)}
                            </span>
                            <span className="text-xs text-ink-variant">
                              {row.usedGeneralFallback
                                ? '종합 대체'
                                : METRIC_LABELS[row.benchmarkMetric]}
                            </span>
                          </div>
                        ) : (
                          <div className="inline-flex flex-col items-end">
                            <span className="text-ink-variant">—</span>
                            <span className="text-xs text-ink-variant">비용 전용</span>
                          </div>
                        )}
                      </td>

                      <td data-col="2" className="px-4 py-3 text-right tnum text-xs text-carbon whitespace-nowrap">
                        {fixedTaskCost(row.costPerTaskUsd)}
                      </td>

                      <td data-col="3" className="px-4 py-3 text-right tnum text-sm font-semibold text-carbon whitespace-nowrap">
                        {formatMonthlyUsd(row.monthlyApiUsd)}
                      </td>

                      <td data-col="4" className="px-4 py-3 text-right tnum text-xs whitespace-nowrap">
                        {row.marginBelowBudgetUsd !== null ? (
                          <span className="text-accent font-medium">
                            -{formatMonthlyUsd(row.marginBelowBudgetUsd)} 여유
                          </span>
                        ) : row.marginAboveQualityFloor !== null ? (
                          <span className="text-accent font-medium">
                            +{row.marginAboveQualityFloor.toFixed(1)}점
                          </span>
                        ) : (
                          <span className="text-ink-variant">—</span>
                        )}
                      </td>

                      <td data-col="5" className="px-4 py-3 text-right tnum text-sm font-semibold text-carbon whitespace-nowrap">
                        {row.compositeScore !== null ? (
                          <>
                            {row.compositeScore.toFixed(1)}
                            <span className="text-xs font-normal text-ink-variant">/100</span>
                          </>
                        ) : (
                          <span className="text-xs font-normal text-ink-variant">—</span>
                        )}
                      </td>

                      <td data-col="6" className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            aria-pressed={isPrimary}
                            onClick={() => {
                              setPrimaryModelId(m.id);
                              setRoutingEnabled(true);
                            }}
                            className={`vr-route-btn ${
                              isPrimary ? 'vr-route-btn--primary' : 'vr-route-btn--outline'
                            }`}
                          >
                            1차
                            <SrOnlyContext>{m.name}</SrOnlyContext>
                          </button>
                          <button
                            type="button"
                            aria-pressed={isFallback}
                            onClick={() => {
                              setFallbackModelId(m.id);
                              setRoutingEnabled(true);
                            }}
                            className={`vr-route-btn ${
                              isFallback ? 'vr-route-btn--fallback' : 'vr-route-btn--outline'
                            }`}
                          >
                            폴백
                            <SrOnlyContext>{m.name}</SrOnlyContext>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                  </tbody>
                </table>
              </div>
              {isFeasibleExpanded && <div aria-hidden="true" className="ledger-table-scroll-fade" />}
            </div>

            {hasMoreFeasible && (
              <div className="bg-stone-low/60 border-t border-hairline px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-ink-variant">
                <span className="tnum">
                  제약 충족 {result.feasible.length}개 중 {displayedFeasible.length}개 표시
                </span>
                <button
                  type="button"
                  aria-expanded={isFeasibleExpanded}
                  data-testid="optimizer-expand-toggle"
                  onClick={() => setShowAllFeasible((v) => !v)}
                  className="inline-flex min-h-11 sm:min-h-0 items-center justify-center rounded-btn border border-outline-strong bg-paper px-4 py-1.5 text-xs font-semibold text-carbon hover:border-carbon hover:bg-stone transition-colors cursor-pointer"
                >
                  {isFeasibleExpanded
                    ? `상위 ${DEFAULT_VISIBLE_ROWS}개만 보기`
                    : `전체 ${result.feasible.length}개 보기`}
                </button>
                <span className="hidden sm:inline tnum">
                  가중치 성능 {perfWeightPct}% · 비용 {costWeightPct}%
                </span>
              </div>
            )}
          </div>
        )}

        {/* Transparent Excluded Models Disclosure */}
        {result.excluded.length > 0 && (
          <div className="surface-frame p-3.5">
            <button
              type="button"
              onClick={() => setShowExcluded((v) => !v)}
              aria-expanded={showExcluded}
              className="vr-touch-link w-full flex items-center justify-between gap-2 text-left text-ink-variant hover:text-carbon"
            >
              <span>
                제외된 모델 {result.excluded.length}개 사유 투명 공개 (미공개·미집계 수치 추측 없음)
              </span>
              {showExcluded ? (
                <ChevronUp className="h-4 w-4 shrink-0" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
              )}
            </button>
            {showExcluded && (
              <div className="mt-3 pt-3 border-t border-hairline grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {result.excluded.map((ex) => (
                  <div
                    key={ex.model.id}
                    className="rounded-btn border border-hairline bg-paper px-3 py-2 flex flex-col gap-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-carbon truncate">
                        {ex.model.name}
                      </span>
                      <span className="tnum text-xs text-ink-variant shrink-0">
                        {ex.monthlyApiUsd !== null ? formatMonthlyUsd(ex.monthlyApiUsd) : '단가 미공개'}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {ex.reasons.map((r) => (
                        <span key={r} className="vr-badge vr-badge--soft text-xs py-0 px-1.5">
                          {EXCLUSION_LABELS[r]}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* 4. Two-Tier Routing Planner */}
      <section aria-label="2-티어 라우팅 비용 절감 플래너" className="surface-frame p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <GitBranch className="h-4 w-4 text-primary" aria-hidden="true" />
              <span className="ledger-label">3. TWO-TIER ROUTING PLANNER · 2-티어 트래픽 분할</span>
            </div>
            <h3 className="text-lg font-semibold tracking-[-0.01em] text-carbon">
              일상 트래픽은 경량 모델로, 고난도 요청만 프론티어 폴백으로 라우팅
            </h3>
          </div>
          {canUseTwoTier && (
            <div className="flex flex-wrap items-center gap-2">
              <TooltipButton
                tooltipDescription="Primary와 Fallback 모델이 서로 다른 제공사를 사용하도록 강제합니다"
                ariaPressed={Boolean(query.requireDistinctFallbackProvider)}
                onClick={() =>
                  setQuery((prev) => ({
                    ...prev,
                    requireDistinctFallbackProvider: !prev.requireDistinctFallbackProvider,
                  }))
                }
                className={`vr-pill vr-pill--sm ${
                  query.requireDistinctFallbackProvider
                    ? 'vr-pill--selected'
                    : 'vr-pill--outline'
                }`}
              >
                교차 제공사 폴백 강제 {query.requireDistinctFallbackProvider ? 'ON' : 'OFF'}
              </TooltipButton>
              <button
                type="button"
                aria-pressed={routingEnabled}
                onClick={() => setRoutingEnabled((v) => !v)}
                className={`vr-pill vr-pill--sm ${
                  routingEnabled ? 'vr-pill--selected' : 'vr-pill--outline'
                }`}
              >
                2-티어 정책 내보내기 {routingEnabled ? 'ON' : 'OFF'}
              </button>
            </div>
          )}
        </div>

        {canUseTwoTier ? (
          <>
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-end">
              <div className="lg:col-span-4 space-y-1.5">
                <label htmlFor="rt-primary-model" className="ledger-label block">
                  1차 Primary 모델 ({primarySplitPct}%)
                </label>
                <select
                  id="rt-primary-model"
                  value={primaryModelId}
                  onChange={(e) => setPrimaryModelId(e.target.value)}
                  className="vr-select w-full rounded-btn px-3 py-2 text-sm focus:border-primary"
                >
                  {pricedModalityModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.provider})
                    </option>
                  ))}
                </select>
              </div>

              <div className="lg:col-span-4 space-y-1.5">
                <label htmlFor="rt-fallback-model" className="ledger-label block">
                  2차 Fallback 프론티어 모델 ({fallbackSplitPct}%)
                </label>
                <select
                  id="rt-fallback-model"
                  value={fallbackModelId}
                  onChange={(e) => setFallbackModelId(e.target.value)}
                  className="vr-select w-full rounded-btn px-3 py-2 text-sm focus:border-primary"
                >
                  {fallbackSelectOptions.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.provider})
                    </option>
                  ))}
                </select>
              </div>

              <div className="lg:col-span-4 space-y-1.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="rt-split-slider" className="ledger-label">
                    트래픽 분할 비율
                  </label>
                  <span className="tnum text-xs font-semibold text-primary">
                    {primarySplitPct}% / {fallbackSplitPct}%
                  </span>
                </div>
                <input
                  id="rt-split-slider"
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={primarySplitPct}
                  onChange={(e) => setPrimaryTrafficRatio(Number(e.target.value) / 100)}
                  className="ramp-slider"
                />
              </div>
            </div>

            {routingResult?.hasLimitViolation && (
              <div
                role="status"
                className="rounded-btn border border-caution-border bg-signal-tint px-4 py-3 text-xs text-carbon flex flex-wrap items-center gap-2"
              >
                <AlertTriangle className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
                <span>
                  선택된 라우팅 모델 중 토큰 한도를 초과한 엔드포인트가 있어 혼합 비용과 2-티어 정책 출력을 보류했습니다:
                  {routingResult.primaryExceedsContextWindow &&
                    ` Primary(${routingResult.primary.name}) 컨텍스트 한도 초과`}
                  {routingResult.primaryExceedsMaxOutput &&
                    ` Primary(${routingResult.primary.name}) 출력 한도 초과`}
                  {routingResult.fallbackExceedsContextWindow &&
                    ` Fallback(${routingResult.fallback.name}) 컨텍스트 한도 초과`}
                  {routingResult.fallbackExceedsMaxOutput &&
                    ` Fallback(${routingResult.fallback.name}) 출력 한도 초과`}
                </span>
              </div>
            )}

            {routingResult?.hasPolicyViolation && (
              <div
                role="status"
                data-testid="two-tier-policy-violation"
                className="rounded-btn border border-caution-border bg-signal-tint px-4 py-3 text-xs text-carbon flex flex-wrap items-center justify-between gap-3"
              >
                <div className="flex items-start gap-2 min-w-0">
                  <AlertTriangle className="h-4 w-4 text-primary shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="space-y-1">
                    <div className="font-semibold text-carbon">
                      운영 거버넌스 정책 위반으로 2-티어 정책 내보내기가 차단되었습니다:
                    </div>
                    <ul className="list-disc pl-4 space-y-0.5 text-carbon/90">
                      {routingResult.sameProviderFallbackViolation && (
                        <li>
                          Primary({routingResult.primary.provider})와 Fallback({routingResult.fallback.provider})이 동일한 제공사를 사용합니다. 다른 제공사의 폴백 모델을 선택해 주세요.
                        </li>
                      )}
                      {routingResult.primaryPolicyViolations.length > 0 && (
                        <li>
                          Primary({routingResult.primary.name}):{' '}
                          {routingResult.primaryPolicyViolations
                            .map((r) => EXCLUSION_LABELS[r])
                            .join(', ')}
                        </li>
                      )}
                      {routingResult.fallbackPolicyViolations.length > 0 && (
                        <li>
                          Fallback({routingResult.fallback.name}):{' '}
                          {routingResult.fallbackPolicyViolations
                            .map((r) => EXCLUSION_LABELS[r])
                            .join(', ')}
                        </li>
                      )}
                    </ul>
                  </div>
                </div>
                {routingResult.sameProviderFallbackViolation &&
                  compliantFallbackCandidates.length > 0 && (
                    <button
                      type="button"
                      onClick={handleAutoRemediateFallback}
                      className="vr-btn-secondary text-xs px-3 py-1.5 shrink-0"
                    >
                      다른 제공사 폴백 자동 선택
                    </button>
                  )}
              </div>
            )}

            {routingResult && !routingResult.hasLimitViolation && routingResult.blendedMonthlyUsd !== null && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-4 border-t border-hairline">
                <div className="rounded-card border border-hairline bg-stone-low p-4 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="ledger-label">혼합 월간 API 비용</span>
                    {(routingResult.primaryAppliedLongContext ||
                      routingResult.fallbackAppliedLongContext) && (
                      <span className="vr-badge vr-badge--signal text-xs py-0 px-1.5">
                        장문 할증
                      </span>
                    )}
                    {(routingResult.primaryLongContextRatesUndisclosed ||
                      routingResult.fallbackLongContextRatesUndisclosed) && (
                      <span className="vr-badge vr-badge--caution text-xs py-0 px-1.5">
                        장문 할증 미공개
                      </span>
                    )}
                    {(routingResult.primaryCacheWriteRatesUndisclosed ||
                      routingResult.fallbackCacheWriteRatesUndisclosed) && (
                      <InfoTooltip
                        content="라우팅 대상 모델 중 공식 캐시 쓰기 단가가 미공개여서 기본 입력 단가로 하한 추정했습니다"
                        ariaLabel="2-티어 라우팅 캐시 쓰기 단가 미공개 안내"
                        className="vr-badge vr-badge--caution vr-badge-btn vr-badge--interactive text-xs px-1.5"
                      >
                        캐시 쓰기 미공개
                      </InfoTooltip>
                    )}
                  </div>
                  <div className="tnum text-2xl font-semibold text-carbon">
                    {formatMonthlyUsd(routingResult.blendedMonthlyUsd)}
                    <span className="text-xs font-normal text-ink-variant">/월</span>
                  </div>
                  <div className="tnum text-xs text-ink-variant">
                    1회 {formatUsdRate(routingResult.blendedCostPerTaskUsd)}
                    {routingResult.blendedScore !== null
                      ? ` · 혼합 점수 ${routingResult.blendedScore.toFixed(1)}`
                      : ''}
                  </div>
                </div>

                <div className="rounded-card border border-accent/30 bg-accent-tint p-4 space-y-1">
                  <span className="ledger-label block text-accent-ink">프론티어 단일 대비 절감</span>
                  <div className="tnum text-2xl font-semibold text-accent-ink">
                    {routingResult.savingsPercent !== null
                      ? `${routingResult.savingsPercent.toFixed(1)}%`
                      : '—'}
                  </div>
                  <div className="tnum text-xs text-accent-ink">
                    {routingResult.savingsUsd !== null
                      ? `월 ${formatMonthlyUsd(routingResult.savingsUsd)} 절감 (단일 ${formatMonthlyUsd(routingResult.fallbackMonthlyUsd)})`
                      : '—'}
                  </div>
                </div>

                <div className="rounded-card border border-hairline bg-paper p-4 space-y-1">
                  <span className="ledger-label block">활성 구독 플랜 비교</span>
                  {(() => {
                    const refPlan = selectReferencePlanComparison(routingResult.planComparisons);
                    if (!refPlan) {
                      return (
                        <>
                          <div className="text-base font-semibold text-carbon">포함 구독 플랜 없음</div>
                          <div className="text-xs text-ink-variant">
                            폴백 모델을 포함하는 활성 유료 플랜 없음 · 크레딧 한도 반영
                          </div>
                        </>
                      );
                    }
                    return (
                      <>
                        <div className="tnum text-lg font-semibold text-carbon">
                          {refPlan.subscriptionCheaper
                            ? `${refPlan.plan.name} 구독이 ${formatMonthlyUsd(Math.abs(refPlan.apiSavingsVsPlanUsd))} 저렴`
                            : `2-티어 API가 ${formatMonthlyUsd(refPlan.apiSavingsVsPlanUsd)} 저렴`}
                        </div>
                        <div className="tnum text-xs text-ink-variant">
                          {refPlan.plan.vendor} {refPlan.plan.name} ({formatMonthlyUsd(refPlan.planMonthlyUsd)}/월) 기준
                        </div>
                        {refPlan.capExhausted && (
                          <div className="tnum text-xs text-caution-ink">
                            크레딧 한도 초과: 기본 {formatMonthlyUsd(refPlan.baseMonthlyPriceUsd)} + 초과분{' '}
                            {formatMonthlyUsd(refPlan.overageCostUsd)} 포함
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>
              </div>
            )}
          </>
        ) : (
          <p className="text-xs text-ink-variant rounded-btn border border-hairline bg-stone-low px-4 py-3">
            현재 프리셋에서 한도 내 공식 단가가 공개된 활성 모델이 2개 미만이어서 2-티어 트래픽 분할을 생략합니다. 아래에서 단일 모델 정책을 내보낼 수 있습니다.
          </p>
        )}

        {/* 5. Export Policy (Gateway Templates) & Share URL Bar */}
        <div className="pt-4 border-t border-hairline space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="vr-badge vr-badge--soft tnum">
                정책 모드: {exportMode === 'two-tier' ? '2-티어 라우팅 (v1.0.0)' : '단일 모델 (v1.0.0)'}
              </span>
              <div
                role="group"
                aria-label="게이트웨이 내보내기 포맷"
                className="flex flex-wrap items-center gap-1.5"
              >
                {ROUTER_EXPORT_FORMATS.map((fmt) => {
                  const active = exportFormat === fmt.id;
                  return (
                    <button
                      key={fmt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setExportFormat(fmt.id);
                        setCopiedKey(null);
                      }}
                      className={`vr-pill vr-pill--sm ${
                        active ? 'vr-pill--active' : 'vr-pill--outline'
                      }`}
                    >
                      <span>{fmt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!canExportPolicy}
                aria-expanded={showPolicyPreview}
                aria-controls={
                  showPolicyPreview && exportArtifact ? 'optimizer-policy-json-preview' : undefined
                }
                onClick={() => setShowPolicyPreview((v) => !v)}
                className="vr-pill vr-pill--sm vr-pill--outline"
              >
                <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {showPolicyPreview
                    ? `${selectedFormatMeta.extension.toUpperCase()} 닫기`
                    : `${selectedFormatMeta.extension.toUpperCase()} 미리보기`}
                </span>
              </button>

              <button
                type="button"
                disabled={!canExportPolicy}
                onClick={handleCopyPolicy}
                className="vr-btn-secondary text-xs px-3 py-2"
              >
                {copiedKey === 'policy' ? (
                  <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>
                  {copiedKey === 'policy'
                    ? `${selectedFormatMeta.label} 복사됨`
                    : `${selectedFormatMeta.extension.toUpperCase()} 복사`}
                </span>
              </button>

              <button
                type="button"
                disabled={!canExportPolicy}
                onClick={handleDownloadPolicy}
                className="vr-btn-secondary text-xs px-3 py-2"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>.{selectedFormatMeta.extension} 다운로드</span>
              </button>

              <button
                type="button"
                onClick={handleCopyShareUrl}
                className="vr-btn-primary text-xs px-3.5 py-2"
              >
                {copiedKey === 'url' ? (
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{copiedKey === 'url' ? '공유 URL 복사됨' : '공유 URL 복사'}</span>
              </button>
            </div>
          </div>

          {query.useBatchDiscount && isSynchronousGateway && (
            <div
              role="status"
              data-testid="export-batch-realtime-notice"
              className="rounded-btn border border-caution-border bg-signal-tint px-4 py-3 text-xs text-carbon flex items-start gap-2"
            >
              <AlertTriangle className="h-4 w-4 text-primary shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                <strong>실시간 API 단가 적용:</strong> {selectedFormatMeta.label}은(는) 동기식 게이트웨이이므로 비동기 Batch API 할인이 적용되지 않습니다. 내보낸 설정에는 표준 실시간 단가가 재계산되어 기록됩니다. 배치 할인 시뮬레이션을 유지하려면 ValueRate JSON을 사용하세요.
              </span>
            </div>
          )}

          {exportMode === 'two-tier' && exportFormat === 'openrouter' && (
            <div
              role="status"
              data-testid="export-openrouter-failover-notice"
              className="rounded-btn border border-caution-border bg-signal-tint px-4 py-3 text-xs text-carbon flex items-start gap-2"
            >
              <AlertTriangle className="h-4 w-4 text-primary shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                <strong>장애 복구(Failover) 전용 안내:</strong> OpenRouter는 가중 트래픽 분할(예: 80/20)을 기본 지원하지 않으며 오류 발생 시 폴백 전환(<code>route: &quot;fallback&quot;</code>)만 수행합니다. 메타데이터에는 <code>routingBehavior: &quot;failover-only&quot;</code>와 개별 실시간 단가가 기록됩니다. 가중 트래픽 분할은 LiteLLM 또는 Portkey 포맷을 사용하세요.
              </span>
            </div>
          )}

          {showPolicyPreview && exportArtifact && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs text-ink-variant tnum">
                <span>{exportArtifact.label}</span>
                <span>{exportArtifact.filename}</span>
              </div>
              <pre
                id="optimizer-policy-json-preview"
                tabIndex={0}
                role="region"
                aria-label="라우팅 정책 미리보기"
                className="rounded-btn border border-hairline bg-stone-low p-4 overflow-x-auto tnum text-xs leading-relaxed text-carbon"
              >
                <code>{exportArtifact.content}</code>
              </pre>
            </div>
          )}
        </div>
      </section>
        </>
      )}
      <LiveStatus
        message={
          copiedKey === 'policy'
            ? `${selectedFormatMeta.label} 정책이 클립보드에 복사되었습니다.`
            : copiedKey === 'url'
              ? '공유 URL이 클립보드에 복사되었습니다.'
              : ''
        }
        announcementKey={copyAnnouncementKey}
        visuallyHidden
        announceOnMount={false}
      />
    </div>
    </ErrorBoundary>
  );
}
