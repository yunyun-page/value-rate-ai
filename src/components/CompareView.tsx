import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, Copy, Minus, Scale, Search, X } from 'lucide-react';
import type { Model, Plan, TaskPreset } from '../../shared/schema';
import { valueRateBreakdownForPreset } from '../../shared/pricing';
import {
  formatContextTokens,
  formatMonthlyUsd,
  formatNativePricing,
  formatProvenanceSources,
  formatUsdRate,
  formatUtcDate,
  MODEL_MODALITY_LABELS,
  OVERAGE_POLICY_LABELS,
  PLAN_CATEGORY_LABELS,
  PRICE_TIER_LABELS,
  PROVENANCE_TIER_BADGE_CLASS,
  PROVENANCE_TIER_DESCRIPTIONS,
  PROVENANCE_TIER_LABELS,
  QUOTA_TYPE_LABELS,
  STATUS_LABELS,
} from '../lib/format';
import {
  buildCompareSearchParams,
  getDefaultCompareModelIds,
  getDefaultComparePlanIds,
  MAX_COMPARE_ITEMS,
  parseCompareSearch,
  replaceUrlSearch,
  type CompareType,
} from '../lib/url-state';

interface CompareViewProps {
  plans: Plan[];
  models: Model[];
  presets: TaskPreset[];
}

function BoolCell({ value }: { value: boolean | null }) {
  if (value === null) {
    return (
      <span title="공식 문서 미확인 (데이터 기준 null)" className="tnum text-xs text-caution-ink">
        미공개
      </span>
    );
  }
  return value ? (
    <span className="inline-flex items-center gap-1 text-xs font-semibold text-accent-ink">
      <Check className="h-3.5 w-3.5" aria-hidden="true" /> 지원
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 text-xs text-ink-variant">
      <Minus className="h-3.5 w-3.5" aria-hidden="true" /> 미지원
    </span>
  );
}

export function CompareView({ plans, models, presets }: CompareViewProps) {
  const defaultPreset = presets[0];
  const [type, setType] = useState<CompareType>('plans');
  const [presetId, setPresetId] = useState<string>(defaultPreset?.id ?? 'coding');
  const [planIds, setPlanIds] = useState<string[]>(() => getDefaultComparePlanIds(plans, 3));
  const [modelIds, setModelIds] = useState<string[]>(() =>
    getDefaultCompareModelIds(models, defaultPreset, 3)
  );
  const [pickerQuery, setPickerQuery] = useState<string>('');
  const [hydrated, setHydrated] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const initial = parseCompareSearch(window.location.search, plans, models, presets);
    setType(initial.type);
    setPresetId(initial.presetId);
    setPlanIds(initial.planIds);
    setModelIds(initial.modelIds);
    setHydrated(true);
  }, [plans, models, presets]);

  useEffect(() => {
    if (!hydrated) return;
    const params = buildCompareSearchParams({
      type,
      ids: type === 'plans' ? planIds : modelIds,
      presetId: type === 'models' ? presetId : undefined,
    });
    replaceUrlSearch(params);
  }, [hydrated, type, planIds, modelIds, presetId]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const activePreset = useMemo(
    () => presets.find((p) => p.id === presetId) ?? presets[0],
    [presets, presetId]
  );

  const selectedPlans = useMemo(
    () => planIds.map((id) => plans.find((p) => p.id === id)).filter(Boolean) as Plan[],
    [planIds, plans]
  );
  const selectedModels = useMemo(
    () => modelIds.map((id) => models.find((m) => m.id === id)).filter(Boolean) as Model[],
    [modelIds, models]
  );

  const togglePlan = (id: string) =>
    setPlanIds((prev) =>
      prev.includes(id)
        ? prev.filter((x) => x !== id)
        : prev.length >= MAX_COMPARE_ITEMS
          ? prev
          : [...prev, id]
    );
  const toggleModel = (id: string) =>
    setModelIds((prev) =>
      prev.includes(id)
        ? prev.filter((x) => x !== id)
        : prev.length >= MAX_COMPARE_ITEMS
          ? prev
          : [...prev, id]
    );

  const handleCopyLink = async () => {
    if (typeof window === 'undefined') return;
    const params = buildCompareSearchParams({
      type,
      ids: type === 'plans' ? planIds : modelIds,
      presetId: type === 'models' ? presetId : undefined,
    });
    const shareUrl = `${window.location.origin}${window.location.pathname}?${params.toString()}`;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = shareUrl;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const cheapestPlanMonthly = useMemo(() => {
    const vals = selectedPlans.map((p) => p.monthlyPriceUsd);
    return vals.length ? Math.min(...vals) : null;
  }, [selectedPlans]);

  const allSelectedModelsText = useMemo(
    () => selectedModels.length > 0 && selectedModels.every((m) => m.modality === 'text'),
    [selectedModels]
  );

  const cheapestModelInput = useMemo(() => {
    if (!allSelectedModelsText) return null;
    const vals = selectedModels
      .map((m) => m.officialPricing.inputPer1M)
      .filter((v): v is number => v !== null);
    return vals.length ? Math.min(...vals) : null;
  }, [selectedModels, allSelectedModelsText]);

  const presetScoreOf = (m: Model): number | null => {
    if (!activePreset) return null;
    return valueRateBreakdownForPreset(m, activePreset).valueScore;
  };

  const bestPresetValue = useMemo(() => {
    if (!activePreset) return null;
    const vals = selectedModels
      .map((m) => valueRateBreakdownForPreset(m, activePreset).valueScore)
      .filter((v): v is number => v !== null);
    return vals.length ? Math.max(...vals) : null;
  }, [selectedModels, activePreset]);
  const bestGeneral = useMemo(() => {
    const vals = selectedModels.map((m) => m.benchmarks.general).filter((v): v is number => v !== null);
    return vals.length ? Math.max(...vals) : null;
  }, [selectedModels]);
  const bestCoding = useMemo(() => {
    const vals = selectedModels.map((m) => m.benchmarks.coding).filter((v): v is number => v !== null);
    return vals.length ? Math.max(...vals) : null;
  }, [selectedModels]);
  const bestReasoning = useMemo(() => {
    const vals = selectedModels.map((m) => m.benchmarks.reasoning).filter((v): v is number => v !== null);
    return vals.length ? Math.max(...vals) : null;
  }, [selectedModels]);

  const planRows: { label: string; render: (p: Plan) => React.ReactNode }[] = [
    { label: '상태', render: (p) => STATUS_LABELS[p.status] },
    { label: '벤더', render: (p) => p.vendor },
    { label: '카테고리', render: (p) => PLAN_CATEGORY_LABELS[p.category] },
    { label: '가격대 티어', render: (p) => PRICE_TIER_LABELS[p.priceTier] },
    {
      label: '월 요금',
      render: (p) => (
        <span
          className={
            p.monthlyPriceUsd === cheapestPlanMonthly && selectedPlans.length > 1
              ? 'font-semibold text-accent-ink'
              : ''
          }
        >
          {formatMonthlyUsd(p.monthlyPriceUsd)}
          {p.monthlyPriceUsd === cheapestPlanMonthly && selectedPlans.length > 1 ? ' · 최저' : ''}
        </span>
      ),
    },
    {
      label: '연간 월 환산액',
      render: (p) =>
        p.annualMonthlyPriceUsd === null ? (
          <span className="text-caution-ink">미공개</span>
        ) : (
          formatMonthlyUsd(p.annualMonthlyPriceUsd)
        ),
    },
    { label: '한도 유형', render: (p) => QUOTA_TYPE_LABELS[p.quotaType] },
    { label: '공식 한도 요약', render: (p) => p.quotaSummary ?? '미공개' },
    { label: '초과 과금 정책', render: (p) => OVERAGE_POLICY_LABELS[p.overagePolicy] },
    {
      label: '포함 모델 수',
      render: (p) => `${p.includedModelIds.length}개`,
    },
    { label: '적합 작업', render: (p) => p.bestForTasks.join(' · ') },
    { label: '공식 출처 수', render: (p) => `${p.sourceUrls.length}개` },
  ];

  const modelRows: { label: string; render: (m: Model) => React.ReactNode }[] = [
    { label: '제조사', render: (m) => m.provider },
    { label: '모달리티', render: (m) => MODEL_MODALITY_LABELS[m.modality] },
    { label: '상태', render: (m) => STATUS_LABELS[m.status] },
    { label: '컨텍스트', render: (m) => formatContextTokens(m.contextWindow) },
    {
      label: '최대 출력',
      render: (m) => (m.maxOutputTokens ? `${Math.round(m.maxOutputTokens / 1024)}K tok` : '미공개'),
    },
    {
      label: allSelectedModelsText ? 'API 단가 (입력 / 캐시 / 출력 1M)' : 'API 단가',
      render: (m) => {
        if (m.modality !== 'text') {
          const nativeLabel = formatNativePricing(m.officialPricing);
          if (!nativeLabel) return <span className="text-caution-ink">미공개</span>;
          return (
            <div>
              <span className="font-semibold text-carbon">{nativeLabel}</span>
              {m.officialPricing.nativePricing?.tierQualifier && (
                <div className="text-[11px] text-ink-variant">
                  {m.officialPricing.nativePricing.tierQualifier}
                </div>
              )}
            </div>
          );
        }
        const isCheapest =
          allSelectedModelsText &&
          selectedModels.length > 1 &&
          m.officialPricing.inputPer1M !== null &&
          m.officialPricing.inputPer1M === cheapestModelInput;
        return (
          <span className={isCheapest ? 'font-semibold text-accent-ink' : ''}>
            {formatUsdRate(m.officialPricing.inputPer1M)} / {formatUsdRate(m.officialPricing.cachedInputPer1M)} / {formatUsdRate(m.officialPricing.outputPer1M)}
            {isCheapest ? ' · 최저 입력' : ''}
          </span>
        );
      },
    },
    {
      label: '단가 출처 티어',
      render: (m) => (
        <div className="space-y-1">
          <span
            className={PROVENANCE_TIER_BADGE_CLASS[m.pricingProvenance.tier]}
            title={PROVENANCE_TIER_DESCRIPTIONS[m.pricingProvenance.tier]}
          >
            {PROVENANCE_TIER_LABELS[m.pricingProvenance.tier]}
          </span>
          <div className="text-[11px] text-ink-variant">
            {formatProvenanceSources(m.pricingProvenance)} · {formatUtcDate(m.pricingProvenance.verifiedAt)}
          </div>
        </div>
      ),
    },
    {
      label: '단가 출처 / 제조사 참고',
      render: (m) => (
        <div className="flex flex-wrap items-center gap-1.5">
          {m.pricingProvenance.pricingSourceUrl && (
            <a
              href={m.pricingProvenance.pricingSourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-[4px] border border-hairline bg-paper px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-stone-low"
            >
              {m.pricingProvenance.tier === 'first-party-doc' ? '1차 가격 문서 ↗' : '단가 출처 ↗'}
            </a>
          )}
          {m.sourceUrls[0] !== m.pricingProvenance.pricingSourceUrl && (
            <a
              href={m.sourceUrls[0]}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-[4px] border border-hairline bg-stone-low px-1.5 py-0.5 text-[11px] text-ink-variant hover:text-carbon"
            >
              제조사 참고 ↗
            </a>
          )}
        </div>
      ),
    },
    { label: '성능 티어', render: (m) => m.performanceTier },
    { label: '추론 모델', render: (m) => <BoolCell value={m.isReasoning} /> },
    {
      label: `${activePreset?.label ?? '에이전트 코딩'} 가성비 점수 (0–100)`,
      render: (m) => {
        const score = presetScoreOf(m);
        if (score === null) return <span className="text-ink-variant">미집계</span>;
        const isBest =
          bestPresetValue !== null && score === bestPresetValue && selectedModels.length > 1;
        return (
          <span className={isBest ? 'font-semibold text-accent-ink' : 'font-semibold text-carbon'}>
            {score.toFixed(1)} / 100{isBest ? ' · 최고' : ''}
          </span>
        );
      },
    },
    {
      label: '종합 성능 (Epoch ECI)',
      render: (m) => {
        const v = m.benchmarks.general;
        if (v === null) return <span className="text-ink-variant">미집계</span>;
        const isBest = bestGeneral !== null && v === bestGeneral && selectedModels.length > 1;
        return <span className={isBest ? 'font-semibold text-accent-ink' : ''}>{v.toFixed(1)}{isBest ? ' · 최고' : ''}</span>;
      },
    },
    {
      label: '코딩 성능',
      render: (m) => {
        const v = m.benchmarks.coding;
        if (v === null) return <span className="text-ink-variant">미집계</span>;
        const isBest = bestCoding !== null && v === bestCoding && selectedModels.length > 1;
        return <span className={isBest ? 'font-semibold text-accent-ink' : ''}>{v.toFixed(1)}{isBest ? ' · 최고' : ''}</span>;
      },
    },
    {
      label: '추론 성능',
      render: (m) => {
        const v = m.benchmarks.reasoning;
        if (v === null) return <span className="text-ink-variant">미집계</span>;
        const isBest = bestReasoning !== null && v === bestReasoning && selectedModels.length > 1;
        return <span className={isBest ? 'font-semibold text-accent-ink' : ''}>{v.toFixed(1)}{isBest ? ' · 최고' : ''}</span>;
      },
    },
  ];

  const activeIds = type === 'plans' ? planIds : modelIds;
  const activeItems = (type === 'plans' ? selectedPlans : selectedModels) as {
    id: string;
    name: string;
  }[];
  const allItems = type === 'plans' ? plans : models;
  const filteredPickerItems = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    if (!q) return allItems;
    return allItems.filter((item) => {
      const vendor = 'vendor' in item ? item.vendor : '';
      const provider = 'provider' in item ? item.provider : '';
      return `${item.name} ${item.id} ${vendor} ${provider}`.toLowerCase().includes(q);
    });
  }, [allItems, pickerQuery]);

  return (
    <div className="space-y-6">
      <section aria-label="비교 대상 선택" className="surface-frame p-4 sm:p-5 space-y-4">
        {/* Top Row: Mode Switcher + Selection Count & Copy Link */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="pill-scroller" role="group" aria-label="비교 유형 선택">
            <button
              type="button"
              aria-pressed={type === 'plans'}
              onClick={() => {
                setType('plans');
                setPickerQuery('');
              }}
              className={`vr-preset-tab ${type === 'plans' ? 'vr-preset-tab--active' : ''}`}
            >
              구독 플랜 비교
            </button>
            <button
              type="button"
              aria-pressed={type === 'models'}
              onClick={() => {
                setType('models');
                setPickerQuery('');
              }}
              className={`vr-preset-tab ${type === 'models' ? 'vr-preset-tab--active' : ''}`}
            >
              AI 모델 비교
            </button>
          </div>
          <div className="flex items-center gap-3">
            <span className="tnum text-xs text-ink-variant">
              선택됨 <strong className="text-carbon">{activeIds.length}</strong> / {MAX_COMPARE_ITEMS}
            </span>
            <button
              type="button"
              onClick={handleCopyLink}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] border border-hairline bg-paper px-3 py-1.5 text-xs font-medium text-carbon hover:bg-stone-low hover:border-outline-strong transition-colors"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-accent-ink" aria-hidden="true" />
                  <span className="text-accent-ink font-semibold">복사됨</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5 text-ink-variant" aria-hidden="true" />
                  <span>링크 복사</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Task Preset Switcher (Model Mode) */}
        {type === 'models' && presets.length > 0 && (
          <div
            role="group"
            aria-label="작업 프리셋 선택"
            className="flex flex-wrap items-center gap-2 pt-3 border-t border-hairline"
          >
            <span className="ledger-label mr-1">작업 프리셋</span>
            {presets.map((p) => {
              const active = p.id === activePreset?.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setPresetId(p.id)}
                  className={`vr-pill vr-pill--sm ${
                    active
                      ? 'border-primary bg-signal-tint/70 text-primary'
                      : 'vr-pill--outline'
                  }`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
        )}

        {/* Always-Visible Search Input & Active Removable Selection Pills */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pt-3 border-t border-hairline">
          <div className="flex items-center gap-3 w-full md:w-auto">
            <div className="relative w-full sm:w-72">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-ink-variant"
                aria-hidden="true"
              />
              <input
                type="search"
                value={pickerQuery}
                onChange={(e) => setPickerQuery(e.target.value)}
                placeholder="비교할 플랜·모델명 검색..."
                aria-label="비교할 플랜·모델명 검색"
                className="w-full rounded-[8px] border border-hairline bg-stone/50 pl-9 pr-3 py-1.5 text-sm text-carbon placeholder:text-ink-variant/75 focus:border-primary focus:bg-paper"
              />
            </div>
            <span className="tnum text-xs text-ink-variant whitespace-nowrap shrink-0">
              <strong className="text-carbon">{filteredPickerItems.length}</strong> / {allItems.length}
            </span>
          </div>

          {activeItems.length > 0 && (
            <div aria-label="선택된 항목" className="flex flex-wrap items-center gap-1.5">
              {activeItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-label={`${item.name} 제거`}
                  onClick={() => (type === 'plans' ? togglePlan(item.id) : toggleModel(item.id))}
                  className="vr-pill vr-pill--sm border-primary/40 bg-signal-tint/70 text-primary hover:bg-signal-tint"
                >
                  <span>{item.name.split(' (')[0]}</span>
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Compact Picker Chips */}
        <div
          className={`flex flex-wrap gap-1.5 ${
            allItems.length > 20 ? 'max-h-52 overflow-y-auto pr-1 pt-1' : 'pt-1'
          }`}
        >
          {filteredPickerItems.map((item) => {
            const selected = activeIds.includes(item.id);
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={selected}
                onClick={() => (type === 'plans' ? togglePlan(item.id) : toggleModel(item.id))}
                className={`vr-pill vr-pill--sm ${
                  selected ? 'vr-pill--active' : 'vr-pill--outline'
                }`}
              >
                {selected ? (
                  <Check className="h-3 w-3" aria-hidden="true" />
                ) : (
                  <Scale className="h-3 w-3" aria-hidden="true" />
                )}
                <span>{item.name.split(' (')[0]}</span>
              </button>
            );
          })}
          {filteredPickerItems.length === 0 && (
            <p className="py-4 text-xs text-ink-variant">검색어와 일치하는 항목이 없습니다.</p>
          )}
        </div>
      </section>

      {activeItems.length === 0 ? (
        <div className="surface-frame p-10 text-center space-y-3">
          <Scale className="mx-auto h-6 w-6 text-ink-variant" aria-hidden="true" />
          <p className="text-base font-medium text-carbon">
            {type === 'plans'
              ? '비교할 구독 플랜을 위에서 선택하세요 (최대 4개).'
              : '비교할 모델을 위에서 선택하세요 (최대 4개).'}
          </p>
          <p className="text-sm text-ink-variant">
            디렉토리 카드의 &lsquo;비교 담기&rsquo; 버튼으로 선택하면 이 페이지로 바로 연결됩니다.
          </p>
          <a href={type === 'plans' ? '/plans' : '/models'} className="vr-btn-primary text-xs px-4 py-2">
            <span>{type === 'plans' ? '플랜 원장으로 이동' : '모델 카탈로그로 이동'}</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
      ) : (
        <div tabIndex={0} role="region" aria-label="나란히 비교표" className="ledger-table-region">
          <table className="ledger-table">
            <thead>
              <tr className="border-b border-hairline text-left">
                <th className="px-4 py-3 ledger-label min-w-[150px]">비교 항목</th>
                {activeItems.map((item) => (
                  <th key={item.id} className="px-4 py-3 min-w-[180px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold normal-case tracking-normal text-carbon">
                        {item.name}
                      </span>
                      <button
                        type="button"
                        aria-label={`${item.name} 비교에서 제거`}
                        onClick={() => (type === 'plans' ? togglePlan(item.id) : toggleModel(item.id))}
                        className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-[6px] border border-hairline bg-paper text-ink-variant hover:text-carbon hover:bg-stone-low"
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline">
              {(type === 'plans' ? planRows : modelRows).map((row) => (
                <tr key={row.label} className="vr-row">
                  <th className="px-4 py-3 text-left text-xs font-medium text-ink-variant">
                    {row.label}
                  </th>
                  {(type === 'plans' ? selectedPlans : selectedModels).map((item) => (
                    <td key={item.id} className="px-4 py-3 tnum text-xs text-carbon">
                      {row.render(item as never)}
                    </td>
                  ))}
                </tr>
              ))}
              {type === 'plans' && (
                <tr className="vr-row">
                  <th className="px-4 py-3 text-left text-xs font-medium text-ink-variant">
                    요금 원장 열기
                  </th>
                  {selectedPlans.map((p) => (
                    <td key={p.id} className="px-4 py-3">
                      <a
                        href={`/plans?open=${encodeURIComponent(p.id)}`}
                        className="inline-flex items-center gap-1 rounded-[8px] border border-hairline bg-paper px-2.5 py-1.5 text-xs font-semibold text-primary hover:bg-stone-low transition-colors"
                      >
                        원장 · 출처 <ArrowRight className="h-3 w-3" aria-hidden="true" />
                      </a>
                    </td>
                  ))}
                </tr>
              )}
              {type === 'models' && (
                <tr className="vr-row">
                  <th className="px-4 py-3 text-left text-xs font-medium text-ink-variant">
                    제공 구독 플랜
                  </th>
                  {selectedModels.map((m) => {
                    const holder = plans.filter((p) => p.includedModelIds.includes(m.id));
                    return (
                      <td key={m.id} className="px-4 py-3">
                        <div className="flex flex-wrap gap-1">
                          {holder.slice(0, 4).map((p) => (
                            <a
                              key={p.id}
                              href={`/plans?open=${encodeURIComponent(p.id)}`}
                              className="rounded-[4px] border border-hairline bg-stone-low px-1.5 py-0.5 tnum text-xs text-carbon hover:border-primary"
                            >
                              {p.name}
                            </a>
                          ))}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <p className="tnum text-xs text-ink-variant px-0.5">
        미확인 수치는 추측 없이 &lsquo;미공개&rsquo;로 표기합니다 (데이터 기준 null 처리). 각 모델은 실제 단가 출처 티어(1차 문서 검증 · 복수 카탈로그 교차 · 단일 카탈로그 · 정적 시드), 출처 링크, 확인 시각을 함께 제공합니다.
      </p>
    </div>
  );
}
