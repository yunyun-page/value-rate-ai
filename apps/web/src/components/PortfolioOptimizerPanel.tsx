import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Download,
  Layers,
  Plus,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { CANONICAL_MODEL_PROVIDERS } from '../../../../shared/providers';
import {
  buildRoutingPolicy,
  solvePortfolio,
  type OptimizerModelInput,
  type OptimizerPlanInput,
  type OptimizerPresetInput,
  type OptimizerQuery,
  type PortfolioWorkloadInput,
  type PricingProvenanceTier,
} from '../../../../shared/optimizer';
import { serializeRoutingPolicy } from '../../../../shared/router-export';
import {
  formatMonthlyUsd,
  PROVENANCE_TIER_BADGE_CLASS,
  PROVENANCE_TIER_SHORT_LABELS,
} from '../lib/format';
import { OBJECTIVE_OPTIONS, PROVENANCE_FILTER_OPTIONS } from '../lib/optimizer-options';
import { LiveStatus } from './LiveStatus';

export interface PortfolioOptimizerPanelProps {
  models: OptimizerModelInput[];
  plans: OptimizerPlanInput[];
  presets: OptimizerPresetInput[];
  query: OptimizerQuery;
  setQuery: React.Dispatch<React.SetStateAction<OptimizerQuery>>;
  portfolioWorkloads: PortfolioWorkloadInput[];
  setPortfolioWorkloads: React.Dispatch<React.SetStateAction<PortfolioWorkloadInput[]>>;
  sharedMonthlyBudgetUsd: number | null;
  setSharedMonthlyBudgetUsd: React.Dispatch<React.SetStateAction<number | null>>;
  hasActiveGovernanceFilters: boolean;
  onToggleAllowedProvider: (provider: string) => void;
  onToggleBlockedProvider: (provider: string) => void;
  onClearGovernanceFilters: () => void;
  policyTimestamp: string | null;
}

export default function PortfolioOptimizerPanel({
  models,
  plans,
  presets,
  query,
  setQuery,
  portfolioWorkloads,
  setPortfolioWorkloads,
  sharedMonthlyBudgetUsd,
  setSharedMonthlyBudgetUsd,
  hasActiveGovernanceFilters,
  onToggleAllowedProvider,
  onToggleBlockedProvider,
  onClearGovernanceFilters,
  policyTimestamp,
}: PortfolioOptimizerPanelProps) {
  const [showPortfolioPolicyPreview, setShowPortfolioPolicyPreview] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedAnnouncementKey, setCopiedAnnouncementKey] = useState(0);

  const portfolioResult = useMemo(
    () =>
      solvePortfolio(models, plans, presets, {
        workloads: portfolioWorkloads,
        objective: query.objective,
        sharedMonthlyBudgetUsd,
        allowedProviders: query.allowedProviders,
        blockedProviders: query.blockedProviders,
        minProvenanceTier: query.minProvenanceTier,
        excludeReasoningModels: query.excludeReasoningModels,
        performanceWeight: query.performanceWeight,
      }),
    [
      models,
      plans,
      presets,
      portfolioWorkloads,
      query.objective,
      sharedMonthlyBudgetUsd,
      query.allowedProviders,
      query.blockedProviders,
      query.minProvenanceTier,
      query.excludeReasoningModels,
      query.performanceWeight,
    ]
  );

  const portfolioPolicyArtifact = useMemo(() => {
    if (!showPortfolioPolicyPreview || !portfolioResult.feasible || !policyTimestamp) return null;
    const policy = buildRoutingPolicy({
      query,
      mode: 'portfolio',
      portfolioResult,
      generatedAt: policyTimestamp,
    });
    return policy ? serializeRoutingPolicy(policy, 'valuerate') : null;
  }, [showPortfolioPolicyPreview, portfolioResult, query, policyTimestamp]);

  function handleAddWorkload() {
    const usedIds = new Set(portfolioWorkloads.map((w) => w.presetId));
    const nextPreset = presets.find((p) => !usedIds.has(p.id)) ?? presets[0];
    const nextIndex = portfolioWorkloads.length + 1;
    setPortfolioWorkloads((prev) => [
      ...prev,
      {
        id: `wl-${nextIndex}-${nextPreset.id}-${Date.now()}`,
        label: nextPreset.label,
        presetId: nextPreset.id,
        inputTokens: nextPreset.inputTokens,
        cachedInputTokens: nextPreset.cachedInputTokens,
        outputTokens: nextPreset.outputTokens,
        audioMinutes: nextPreset.audioMinutes ?? null,
        imageCount: nextPreset.imageCount ?? null,
        videoSeconds: nextPreset.videoSeconds ?? null,
        monthlyRuns: nextPreset.runsPerMonthHeavy,
        useBatchDiscount: false,
        minScore: nextPreset.modality === 'text' ? 75 : null,
        directBenchmarkOnly: nextPreset.modality === 'text',
        weight: 1,
      },
    ]);
  }

  function handleUpdateWorkload(id: string, patch: Partial<PortfolioWorkloadInput>) {
    setPortfolioWorkloads((prev) =>
      prev.map((w) => {
        if (w.id !== id) return w;
        if (patch.presetId && patch.presetId !== w.presetId) {
          const preset = presets.find((p) => p.id === patch.presetId) ?? presets[0];
          return {
            ...w,
            ...patch,
            label: preset.label,
            presetId: preset.id,
            inputTokens: preset.inputTokens,
            cachedInputTokens: preset.cachedInputTokens,
            outputTokens: preset.outputTokens,
            audioMinutes: preset.audioMinutes ?? null,
            imageCount: preset.imageCount ?? null,
            videoSeconds: preset.videoSeconds ?? null,
            minScore: preset.modality === 'text' ? (w.minScore ?? 75) : null,
            directBenchmarkOnly: preset.modality === 'text',
          };
        }
        return { ...w, ...patch };
      })
    );
  }

  function handleRemoveWorkload(id: string) {
    setPortfolioWorkloads((prev) => (prev.length > 1 ? prev.filter((w) => w.id !== id) : prev));
  }

  async function handleCopyPortfolioPolicy() {
    if (!portfolioResult.feasible) return;
    const freshPolicy = buildRoutingPolicy({
      query,
      mode: 'portfolio',
      portfolioResult,
    });
    if (!freshPolicy) return;
    const artifact = serializeRoutingPolicy(freshPolicy, 'valuerate');
    try {
      await navigator.clipboard.writeText(artifact.content);
      setCopied(true);
      setCopiedAnnouncementKey((k) => k + 1);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setShowPortfolioPolicyPreview(true);
    }
  }

  function handleDownloadPortfolioPolicy() {
    if (!portfolioResult.feasible) return;
    const freshPolicy = buildRoutingPolicy({
      query,
      mode: 'portfolio',
      portfolioResult,
    });
    if (!freshPolicy) return;
    const artifact = serializeRoutingPolicy(freshPolicy, 'valuerate');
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

  return (
    <div className="space-y-6">
      {/* Portfolio Control Deck */}
      <section
        aria-label="멀티 워크로드 포트폴리오 설정"
        className="surface-frame p-5 sm:p-6 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-primary" aria-hidden="true" />
              <span className="ledger-label">PORTFOLIO SOLVER · 공유 예산 멀티 워크로드 배분</span>
            </div>
            <p className="text-xs text-ink-variant">
              코딩·대화·요약 등 여러 워크로드를 하나의 월 예산 상한 안에서 동시 최적화하고, 공유 크레딧 한도가 있는 구독 플랜과 비교합니다.
            </p>
          </div>
          <button
            type="button"
            onClick={handleAddWorkload}
            className="vr-btn-secondary text-xs px-3 py-1.5 inline-flex items-center gap-1.5"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>워크로드 추가</span>
          </button>
        </div>

        {/* Portfolio Objective & Shared Budget Cap */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 pt-4 border-t border-hairline items-end">
          <div className="lg:col-span-6 space-y-2">
            <span className="ledger-label block">포트폴리오 최적화 목표</span>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="포트폴리오 최적화 목표 선택">
              {OBJECTIVE_OPTIONS.map((opt) => {
                const active = query.objective === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setQuery((prev) => ({ ...prev, objective: opt.id }))}
                    className={`vr-tier-chip ${active ? 'vr-tier-chip--active' : ''}`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="lg:col-span-3 space-y-1.5">
            <label htmlFor="opt-portfolio-budget" className="ledger-label block">
              공유 월 예산 상한 ($/월)
            </label>
            <input
              id="opt-portfolio-budget"
              type="number"
              min={0}
              step={5}
              placeholder="제한 없음"
              value={sharedMonthlyBudgetUsd ?? ''}
              onChange={(e) => {
                const raw = e.target.value.trim();
                setSharedMonthlyBudgetUsd(raw === '' ? null : Math.max(0, Number(raw)));
              }}
              className="vr-input w-full rounded-btn px-3 py-2 tnum text-sm focus:border-primary"
            />
          </div>

          <div className="lg:col-span-3 space-y-1.5">
            <label htmlFor="opt-portfolio-provenance" className="ledger-label block">
              최소 단가 신뢰도
            </label>
            <select
              id="opt-portfolio-provenance"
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
        </div>

        {/* Shared Governance Filter Strip for Portfolio */}
        <div className="pt-4 border-t border-hairline space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
              <span className="ledger-label">공유 거버넌스 정책 (포트폴리오 전체 적용)</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-pressed={Boolean(query.excludeReasoningModels)}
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
                추론 모델 제외 {query.excludeReasoningModels ? 'ON' : 'OFF'}
              </button>
              {hasActiveGovernanceFilters && (
                <button
                  type="button"
                  onClick={onClearGovernanceFilters}
                  className="text-xs font-medium text-primary hover:underline cursor-pointer"
                >
                  거버넌스 초기화
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <span className="text-xs font-medium text-ink-variant block">
                허용 제공사 (미선택 시 전체 허용)
              </span>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="포트폴리오 허용 제공사">
                {CANONICAL_MODEL_PROVIDERS.map((provider) => {
                  const active = (query.allowedProviders ?? []).includes(provider);
                  return (
                    <button
                      key={provider}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onToggleAllowedProvider(provider)}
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

            <div className="space-y-1.5">
              <span className="text-xs font-medium text-ink-variant block">
                차단 제공사 (제외 대상)
              </span>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="포트폴리오 차단 제공사">
                {CANONICAL_MODEL_PROVIDERS.map((provider) => {
                  const active = (query.blockedProviders ?? []).includes(provider);
                  return (
                    <button
                      key={provider}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onToggleBlockedProvider(provider)}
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

        {/* Editable Workload Rows */}
        <div className="pt-4 border-t border-hairline space-y-3">
          <span className="ledger-label block">포트폴리오 워크로드 구성 ({portfolioWorkloads.length}개)</span>
          <div className="space-y-2.5">
            {portfolioWorkloads.map((wl, idx) => {
              const preset = presets.find((p) => p.id === wl.presetId) ?? presets[0];
              const isText = preset.modality === 'text';
              return (
                <div
                  key={wl.id}
                  className="rounded-btn border border-hairline bg-stone-low p-3 grid grid-cols-1 sm:grid-cols-12 gap-3 items-end"
                >
                  <div className="sm:col-span-3 space-y-1">
                    <label htmlFor={`pw-preset-${wl.id}`} className="text-xs text-ink-variant block">
                      워크로드 #{idx + 1} 프리셋
                    </label>
                    <select
                      id={`pw-preset-${wl.id}`}
                      value={wl.presetId}
                      onChange={(e) => handleUpdateWorkload(wl.id, { presetId: e.target.value })}
                      className="vr-select w-full rounded-btn px-2.5 py-1.5 text-sm"
                    >
                      {presets.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="sm:col-span-3 space-y-1">
                    <label htmlFor={`pw-runs-${wl.id}`} className="text-xs text-ink-variant block">
                      월간 실행 횟수
                    </label>
                    <input
                      id={`pw-runs-${wl.id}`}
                      type="number"
                      min={1}
                      step={100}
                      value={wl.monthlyRuns}
                      onChange={(e) =>
                        handleUpdateWorkload(wl.id, {
                          monthlyRuns: Math.max(1, Number(e.target.value) || 1),
                        })
                      }
                      className="vr-input w-full rounded-btn px-2.5 py-1.5 tnum text-sm"
                    />
                  </div>

                  <div className="sm:col-span-2 space-y-1">
                    <label htmlFor={`pw-score-${wl.id}`} className="text-xs text-ink-variant block">
                      품질 하한
                    </label>
                    <input
                      id={`pw-score-${wl.id}`}
                      type="number"
                      min={0}
                      max={100}
                      step={1}
                      disabled={!isText}
                      placeholder={isText ? '제한 없음' : '비용 전용'}
                      value={isText ? (wl.minScore ?? '') : ''}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        handleUpdateWorkload(wl.id, {
                          minScore: raw === '' ? null : Math.max(0, Math.min(100, Number(raw))),
                        });
                      }}
                      className="vr-input w-full rounded-btn px-2.5 py-1.5 tnum text-sm"
                    />
                  </div>

                  <div className="sm:col-span-2 flex items-center gap-1.5">
                    <button
                      type="button"
                      aria-pressed={wl.useBatchDiscount}
                      onClick={() =>
                        handleUpdateWorkload(wl.id, { useBatchDiscount: !wl.useBatchDiscount })
                      }
                      className={`vr-pill vr-pill--sm w-full justify-center ${
                        wl.useBatchDiscount ? 'vr-pill--active' : 'vr-pill--outline'
                      }`}
                    >
                      Batch {wl.useBatchDiscount ? 'ON' : 'OFF'}
                    </button>
                  </div>

                  <div className="sm:col-span-2 flex justify-end">
                    <button
                      type="button"
                      disabled={portfolioWorkloads.length <= 1}
                      onClick={() => handleRemoveWorkload(wl.id)}
                      aria-label={`${wl.label ?? preset.label} 워크로드 삭제`}
                      className={`vr-pill vr-pill--sm vr-pill--outline inline-flex items-center gap-1 ${
                        portfolioWorkloads.length <= 1 ? 'opacity-40 cursor-not-allowed' : ''
                      }`}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>삭제</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Portfolio Verdict or Infeasibility Banner */}
      {portfolioResult.feasible && portfolioResult.totalMonthlyApiUsd !== null ? (
        <section
          aria-label="포트폴리오 최적화 결과 요약"
          className="rounded-card border border-accent/30 bg-accent-tint p-5 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-5 items-center"
        >
          <div className="lg:col-span-7 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-accent-ink" aria-hidden="true" />
              <span className="tnum text-xs font-medium uppercase tracking-wider text-accent-ink">
                PORTFOLIO ALLOCATED · {portfolioResult.allocations.length}개 워크로드 배분 완료
              </span>
            </div>
            <h2 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-accent-ink">
              합산 월간 API 비용 {formatMonthlyUsd(portfolioResult.totalMonthlyApiUsd)}
            </h2>
            <p className="text-sm text-accent-ink/90 leading-relaxed">
              {portfolioResult.weightedAverageScore !== null && (
                <>
                  가중 평균 벤치마크{' '}
                  <strong className="tnum font-semibold">
                    {portfolioResult.weightedAverageScore.toFixed(1)}점
                  </strong>{' '}
                  ·{' '}
                </>
              )}
              {portfolioResult.marginBelowBudgetUsd !== null ? (
                <>
                  공유 예산 상한({formatMonthlyUsd(portfolioResult.sharedMonthlyBudgetUsd)}) 대비{' '}
                  <strong className="tnum font-semibold">
                    {formatMonthlyUsd(portfolioResult.marginBelowBudgetUsd)} 여유
                  </strong>
                </>
              ) : (
                <>공유 예산 상한 없음 (무제한)</>
              )}
            </p>
          </div>

          <div className="lg:col-span-5 grid grid-cols-2 gap-3 rounded-btn border border-hairline bg-paper p-4">
            <div className="flex flex-col gap-0.5 min-w-0">
              <span className="tnum text-xs text-ink-variant">포트폴리오 월 API 합계</span>
              <span className="tnum text-lg font-semibold text-accent">
                {formatMonthlyUsd(portfolioResult.totalMonthlyApiUsd)}
              </span>
              <span className="tnum text-xs text-ink-variant">
                최저 가능 합계 {formatMonthlyUsd(portfolioResult.minPossibleTotalMonthlyUsd)}
              </span>
            </div>
            <div className="flex flex-col gap-0.5 border-l border-hairline pl-3 min-w-0">
              <span className="tnum text-xs text-ink-variant">최적 구독 플랜 비교</span>
              {(() => {
                const bestPlan = portfolioResult.planComparisons.find(
                  (c) => c.coveredWorkloadCount > 0
                );
                if (!bestPlan) {
                  return <span className="text-sm font-semibold text-carbon">포함 플랜 없음</span>;
                }
                return (
                  <>
                    <span className="tnum text-base font-semibold text-carbon">
                      {bestPlan.subscriptionCheaper
                        ? `${bestPlan.plan.name} 유리`
                        : `API ${formatMonthlyUsd(bestPlan.apiSavingsVsPlanUsd)} 절감`}
                    </span>
                    <span className="tnum text-xs text-ink-variant truncate">
                      {bestPlan.plan.vendor} {bestPlan.plan.name} (
                      {formatMonthlyUsd(bestPlan.effectiveTotalMonthlyUsd)}/월)
                    </span>
                  </>
                );
              })()}
            </div>
          </div>
        </section>
      ) : (
        <section
          role="status"
          aria-label="포트폴리오 제약 조건 충족 불가"
          className="rounded-card border border-caution-border bg-signal-tint p-5 sm:p-6 space-y-3"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-primary" aria-hidden="true" />
            <span className="tnum text-xs font-semibold uppercase tracking-wider text-primary">
              PORTFOLIO INFEASIBLE
            </span>
          </div>
          <h2 className="text-lg font-semibold text-carbon">
            공유 예산 또는 워크로드 제약 조건을 충족할 수 없습니다
          </h2>
          <p className="text-sm text-carbon/85 leading-relaxed">
            {portfolioResult.infeasibilitySummary}
          </p>
        </section>
      )}

      {/* Per-Workload Allocation Table */}
      {portfolioResult.allocations.length > 0 && (
        <section aria-label="워크로드별 최적 모델 배분표" className="space-y-3">
          <h3 className="text-lg font-semibold tracking-[-0.01em] text-carbon">
            워크로드별 배분 모델 ({portfolioResult.allocations.length}개)
          </h3>
          <div className="surface-frame overflow-hidden">
            <div
              tabIndex={0}
              role="region"
              aria-label="워크로드별 최적 모델 배분표"
              className="overflow-x-auto focus-safe-scroller"
            >
              <table className="ledger-table w-full">
                <caption className="sr-only">워크로드별 최적 모델 배분과 월간 API 비용</caption>
                <thead>
                  <tr className="border-b border-hairline text-left">
                    <th scope="col" className="px-4 py-3 ledger-label">워크로드</th>
                    <th scope="col" className="px-4 py-3 ledger-label">배분 모델 · 제공사</th>
                    <th scope="col" className="px-4 py-3 ledger-label text-right">월 실행</th>
                    <th scope="col" className="px-4 py-3 ledger-label text-right">벤치마크</th>
                    <th scope="col" className="px-4 py-3 ledger-label text-right">월간 API 비용</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {portfolioResult.allocations.map((alloc) => (
                    <tr key={alloc.workload.id} className="vr-row">
                      <th scope="row" className="px-4 py-3 text-left text-sm font-semibold text-carbon">
                        {alloc.label}
                        {alloc.workload.minScore !== null && (
                          <span className="ml-2 tnum text-xs font-normal text-ink-variant">
                            하한 {alloc.workload.minScore}점
                          </span>
                        )}
                      </th>
                      <td className="px-4 py-3 text-sm text-carbon">
                        {alloc.selected ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <a
                              href={`/models/${alloc.selected.model.id}`}
                              className="inline-flex min-h-6 items-center font-semibold text-carbon underline-offset-2 hover:text-primary hover:underline"
                            >
                              {alloc.selected.model.name}
                            </a>
                            <span className="text-xs text-ink-variant">
                              ({alloc.selected.model.provider})
                            </span>
                            {alloc.selected.model.pricingProvenance && (
                              <span
                                className={`${
                                  PROVENANCE_TIER_BADGE_CLASS[
                                    alloc.selected.model.pricingProvenance.tier
                                  ]
                                } text-xs py-0 px-1.5`}
                              >
                                {
                                  PROVENANCE_TIER_SHORT_LABELS[
                                    alloc.selected.model.pricingProvenance.tier
                                  ]
                                }
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-primary">충족 모델 없음</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right tnum text-xs text-carbon">
                        {alloc.workload.monthlyRuns.toLocaleString()}회
                      </td>
                      <td className="px-4 py-3 text-right tnum text-xs text-carbon">
                        {alloc.selected?.benchmarkScore !== null &&
                        alloc.selected?.benchmarkScore !== undefined
                          ? `${alloc.selected.benchmarkScore.toFixed(1)}점`
                          : '—'}
                      </td>
                      <td className="px-4 py-3 text-right tnum text-sm font-semibold text-carbon">
                        {alloc.selected ? formatMonthlyUsd(alloc.selected.monthlyApiUsd) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* Shared Subscription Plan Comparison Table */}
      {portfolioResult.planComparisons.length > 0 && (
        <section aria-label="포트폴리오 대비 구독 플랜 비교" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-lg font-semibold tracking-[-0.01em] text-carbon">
              구독 플랜 공유 크레딧 한도 비교 (활성 유료 플랜 {portfolioResult.planComparisons.length}개)
            </h3>
            <span className="tnum text-xs text-ink-variant">
              미포함 워크로드 API 비용 + 크레딧 초과 추가 충전 포함
            </span>
          </div>
          <div className="surface-frame overflow-hidden">
            <div
              tabIndex={0}
              role="region"
              aria-label="포트폴리오 대비 구독 플랜 비교표"
              className="overflow-x-auto focus-safe-scroller"
            >
              <table className="ledger-table w-full">
                <caption className="sr-only">포트폴리오 워크로드 대비 구독 플랜 공유 크레딧 한도 비교</caption>
                <thead>
                  <tr className="border-b border-hairline text-left">
                    <th scope="col" className="px-4 py-3 ledger-label">플랜</th>
                    <th scope="col" className="px-4 py-3 ledger-label text-right">커버 워크로드</th>
                    <th scope="col" className="px-4 py-3 ledger-label text-right">크레딧 한도 · 초과분</th>
                    <th scope="col" className="px-4 py-3 ledger-label text-right">미포함 API</th>
                    <th scope="col" className="px-4 py-3 ledger-label text-right">실질 월 총비용</th>
                    <th scope="col" className="px-4 py-3 ledger-label text-right">순수 API 대비</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {portfolioResult.planComparisons.slice(0, 10).map((cmp) => (
                    <tr key={cmp.plan.id} className="vr-row">
                      <th scope="row" className="px-4 py-3 text-left text-sm text-carbon">
                        <a
                          href={`/plans/${cmp.plan.id}`}
                          className="inline-flex min-h-6 items-center font-semibold text-carbon underline-offset-2 hover:text-primary hover:underline"
                        >
                          {cmp.plan.name}
                        </a>
                        <div className="text-xs text-ink-variant">
                          {cmp.plan.vendor} · 기본 {formatMonthlyUsd(cmp.baseMonthlyPriceUsd)}/월
                        </div>
                      </th>
                      <td className="px-4 py-3 text-right tnum text-xs text-carbon">
                        {cmp.coveredWorkloadCount}/{cmp.totalWorkloadCount}개
                      </td>
                      <td className="px-4 py-3 text-right tnum text-xs">
                        {cmp.monthlyCreditAllowanceUsd !== null ? (
                          <div className="inline-flex flex-col items-end">
                            <span className="text-carbon">
                              한도 {formatMonthlyUsd(cmp.monthlyCreditAllowanceUsd)}
                              {cmp.creditUtilizationPercent !== null
                                ? ` (${cmp.creditUtilizationPercent}%)`
                                : ''}
                            </span>
                            {cmp.capExhausted && (
                              <span className="text-primary font-semibold">
                                초과 +{formatMonthlyUsd(cmp.overageCostUsd)}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-ink-variant">별도 크레딧 캡 없음</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right tnum text-xs text-carbon">
                        {formatMonthlyUsd(cmp.uncoveredApiMonthlyUsd)}
                      </td>
                      <td className="px-4 py-3 text-right tnum text-sm font-semibold text-carbon">
                        {formatMonthlyUsd(cmp.effectiveTotalMonthlyUsd)}
                      </td>
                      <td className="px-4 py-3 text-right tnum text-xs font-semibold">
                        {cmp.subscriptionCheaper ? (
                          <span className="text-accent">
                            구독 {formatMonthlyUsd(Math.abs(cmp.apiSavingsVsPlanUsd))} 절감
                          </span>
                        ) : (
                          <span className="text-ink-variant">
                            API {formatMonthlyUsd(cmp.apiSavingsVsPlanUsd)} 저렴
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* Portfolio Policy Export Bar */}
      <section className="surface-frame p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="vr-badge vr-badge--soft tnum">
            정책 모드: 멀티 워크로드 포트폴리오 (v1.0.0)
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!portfolioResult.feasible}
              onClick={() => setShowPortfolioPolicyPreview((v) => !v)}
              className="vr-pill vr-pill--sm vr-pill--outline"
            >
              <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{showPortfolioPolicyPreview ? 'JSON 닫기' : 'JSON 미리보기'}</span>
            </button>
            <button
              type="button"
              disabled={!portfolioResult.feasible}
              onClick={handleCopyPortfolioPolicy}
              className="vr-btn-secondary text-xs px-3 py-2"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{copied ? '포트폴리오 JSON 복사됨' : 'JSON 복사'}</span>
            </button>
            <button
              type="button"
              disabled={!portfolioResult.feasible}
              onClick={handleDownloadPortfolioPolicy}
              className="vr-btn-primary text-xs px-3.5 py-2"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>.json 다운로드</span>
            </button>
          </div>
        </div>
        {showPortfolioPolicyPreview && portfolioPolicyArtifact && (
          <pre
            tabIndex={0}
            role="region"
            aria-label="포트폴리오 라우팅 정책 JSON 미리보기"
            className="rounded-btn border border-hairline bg-stone-low p-4 overflow-x-auto tnum text-xs leading-relaxed text-carbon"
          >
            <code>{portfolioPolicyArtifact.content}</code>
          </pre>
        )}
      </section>
      <LiveStatus
        message={copied ? '포트폴리오 JSON이 클립보드에 복사되었습니다.' : ''}
        announcementKey={copiedAnnouncementKey}
        visuallyHidden
        announceOnMount={false}
      />
    </div>
  );
}
