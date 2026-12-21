import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Check, Minus, Scale, Search, X } from 'lucide-react';
import type { Model, Plan } from '../../shared/schema';
import { computeValueRateScore, costPerTaskUsd, intelligenceForPreset } from '../../shared/pricing';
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
import { LiveStatus } from './LiveStatus';

interface CompareViewProps {
  plans: Plan[];
  models: Model[];
}

type CompareType = 'plans' | 'models';

function parseIds(raw: string | null): string[] {
  if (!raw) return [];
  return [...new Set(raw.split(',').map((s) => s.trim()).filter(Boolean))].slice(0, 4);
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

export function CompareView({ plans, models }: CompareViewProps) {
  const [type, setType] = useState<CompareType>('plans');
  const [planIds, setPlanIds] = useState<string[]>([]);
  const [modelIds, setModelIds] = useState<string[]>([]);
  const [pickerQuery, setPickerQuery] = useState<string>('');
  const [selectionNotice, setSelectionNotice] = useState<string>('');
  const [selectionNoticeKey, setSelectionNoticeKey] = useState<number>(0);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const t = params.get('type');
    const ids = parseIds(params.get('ids'));
    const validPlanIds = ids.filter((id) => plans.some((p) => p.id === id));
    const validModelIds = ids.filter((id) => models.some((m) => m.id === id));
    if (t === 'models') {
      setType('models');
      setModelIds(validModelIds);
    } else {
      setType('plans');
      setPlanIds(validPlanIds.length ? validPlanIds : planIds);
    }
    const modelIdsParam = parseIds(params.get('modelIds')).filter((id) =>
      models.some((m) => m.id === id)
    );
    if (modelIdsParam.length) setModelIds(modelIdsParam);
  }, [plans, models]);

  const selectedPlans = useMemo(
    () => planIds.map((id) => plans.find((p) => p.id === id)).filter(Boolean) as Plan[],
    [planIds, plans]
  );
  const selectedModels = useMemo(
    () => modelIds.map((id) => models.find((m) => m.id === id)).filter(Boolean) as Model[],
    [modelIds, models]
  );

  const togglePlan = (id: string) => {
    const name = plans.find((p) => p.id === id)?.name ?? '플랜';
    if (planIds.includes(id)) {
      const next = planIds.filter((x) => x !== id);
      setPlanIds(next);
      setSelectionNotice(`${name} 비교에서 제거됨. 현재 ${next.length} / 4개 선택됨.`);
      setSelectionNoticeKey((k) => k + 1);
      return;
    }
    if (planIds.length >= 4) {
      setSelectionNotice(
        '최대 4개 항목까지 비교할 수 있습니다. 기존 항목을 제거한 뒤 다시 시도하세요.'
      );
      setSelectionNoticeKey((k) => k + 1);
      return;
    }
    const next = [...planIds, id];
    setPlanIds(next);
    setSelectionNotice(`${name} 비교에 추가됨. 현재 ${next.length} / 4개 선택됨.`);
    setSelectionNoticeKey((k) => k + 1);
  };

  const toggleModel = (id: string) => {
    const name = models.find((m) => m.id === id)?.name ?? '모델';
    if (modelIds.includes(id)) {
      const next = modelIds.filter((x) => x !== id);
      setModelIds(next);
      setSelectionNotice(`${name} 비교에서 제거됨. 현재 ${next.length} / 4개 선택됨.`);
      setSelectionNoticeKey((k) => k + 1);
      return;
    }
    if (modelIds.length >= 4) {
      setSelectionNotice(
        '최대 4개 항목까지 비교할 수 있습니다. 기존 항목을 제거한 뒤 다시 시도하세요.'
      );
      setSelectionNoticeKey((k) => k + 1);
      return;
    }
    const next = [...modelIds, id];
    setModelIds(next);
    setSelectionNotice(`${name} 비교에 추가됨. 현재 ${next.length} / 4개 선택됨.`);
    setSelectionNoticeKey((k) => k + 1);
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

  const CODING_COMPARE_TASK = { inputTokens: 8000, cachedInputTokens: 6000, outputTokens: 1200 };
  const CODING_COMPARE_TOTAL = 15200;
  const codingScoreOf = (m: Model): number | null => {
    if (m.modality !== 'text') return null;
    const perf = intelligenceForPreset(m, 'coding');
    const cost = costPerTaskUsd(m, CODING_COMPARE_TASK);
    return computeValueRateScore(perf, cost, CODING_COMPARE_TOTAL);
  };
  const bestCodingValue = useMemo(() => {
    if (!allSelectedModelsText) return null;
    const vals = selectedModels.map(codingScoreOf).filter((v): v is number => v !== null);
    return vals.length ? Math.max(...vals) : null;
  }, [selectedModels, allSelectedModelsText]);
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
    ...(allSelectedModelsText
      ? [
          {
            label: '에이전트 코딩 가성비 점수 (0–100)',
            render: (m: Model) => {
              const score = codingScoreOf(m);
              if (score === null) return <span className="text-ink-variant">미집계</span>;
              const isBest =
                bestCodingValue !== null && score === bestCodingValue && selectedModels.length > 1;
              return (
                <span className={isBest ? 'font-semibold text-accent-ink' : 'font-semibold text-carbon'}>
                  {score.toFixed(1)} / 100{isBest ? ' · 최고' : ''}
                </span>
              );
            },
          },
        ]
      : []),
    { label: '성능 티어', render: (m) => m.performanceTier },
    { label: '추론 모델', render: (m) => <BoolCell value={m.isReasoning} /> },
    ...(allSelectedModelsText
      ? [
          {
            label: '에이전트 코딩 가성비 점수 (0–100)',
            render: (m: Model) => {
              const score = codingScoreOf(m);
              if (score === null) return <span className="text-ink-variant">미집계</span>;
              const isBest =
                bestCodingValue !== null && score === bestCodingValue && selectedModels.length > 1;
              return (
                <span className={isBest ? 'font-semibold text-accent-ink' : 'font-semibold text-carbon'}>
                  {score.toFixed(1)} / 100{isBest ? ' · 최고' : ''}
                </span>
              );
            },
          },
        ]
      : []),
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

  const pickerStatusMessage =
    filteredPickerItems.length === 0
      ? '검색어와 일치하는 항목이 없습니다.'
      : `전체 ${allItems.length}개 중 ${filteredPickerItems.length}개 표시 중.`;

  return (
    <div className="space-y-6">
      <section aria-label="비교 대상 선택" className="surface-frame p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="pill-scroller" role="group" aria-label="비교 유형 선택">
            <button
              type="button"
              aria-pressed={type === 'plans'}
              onClick={() => {
                setType('plans');
                setPickerQuery('');
                setSelectionNotice(`구독 플랜 비교로 전환됨. 현재 ${planIds.length} / 4개 선택됨.`);
                setSelectionNoticeKey((k) => k + 1);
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
                setSelectionNotice(`AI 모델 비교로 전환됨. 현재 ${modelIds.length} / 4개 선택됨.`);
                setSelectionNoticeKey((k) => k + 1);
              }}
              className={`vr-preset-tab ${type === 'models' ? 'vr-preset-tab--active' : ''}`}
            >
              AI 모델 비교
            </button>
          </div>
          <span className="tnum text-xs text-ink-variant">
            선택됨 <strong className="text-carbon">{activeIds.length}</strong> / 4
          </span>
        </div>

        {activeItems.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-3 border-t border-hairline">
            <span className="ledger-label mr-1">선택됨:</span>
            {activeItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => (type === 'plans' ? togglePlan(item.id) : toggleModel(item.id))}
                className="vr-pill vr-pill--sm vr-pill--selected"
              >
                <span>{item.name.split(' (')[0]}</span>
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            ))}
          </div>
        )}

        {allItems.length > 20 && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-hairline">
            <div className="relative w-full sm:w-72">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-ink-variant" aria-hidden="true" />
              <input
                type="search"
                value={pickerQuery}
                onChange={(e) => setPickerQuery(e.target.value)}
                placeholder="비교할 플랜·모델명 검색..."
                aria-label="비교할 항목 검색"
                className="w-full rounded-[8px] border border-hairline bg-paper pl-9 pr-3 py-1.5 text-sm text-carbon placeholder:text-ink-variant/75 focus:border-primary"
              />
            </div>
            <span className="tnum text-xs text-ink-variant">
              표시 중 <strong className="text-carbon">{filteredPickerItems.length}</strong> / 전체 {allItems.length}
            </span>
          </div>
        )}

        <div
          className={`flex flex-wrap gap-1.5 ${
            allItems.length > 20 ? 'max-h-52 overflow-y-auto pr-1 pt-2' : 'pt-3 border-t border-hairline'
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

      <LiveStatus
        message={selectionNotice}
        announcementKey={selectionNoticeKey}
        visuallyHidden
        announceOnMount={false}
      />
      <LiveStatus
        message={pickerStatusMessage}
        debounceMs={300}
        visuallyHidden
        announceOnMount={false}
      />

      {activeItems.length === 0 ? (
        <div className="surface-frame p-10 text-center space-y-3">
          <Scale className="mx-auto h-6 w-6 text-ink-variant" aria-hidden="true" />
          <p className="text-base font-medium text-carbon">
            {type === 'plans'
              ? '비교할 구독 플랜을 위에서 선택하세요 (최대 4개).'
              : '비교할 모델을 위에서 선택하세요 (최대 4개).'}
          </p>
          <p className="text-sm text-ink-variant">
            디렉토리 카드의 &lsquo;비교&rsquo; 버튼으로 선택하면 이 페이지로 바로 연결됩니다.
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
