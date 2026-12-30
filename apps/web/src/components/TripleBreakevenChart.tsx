import { useMemo, useState } from 'react';
import {
  calcTripleBreakEven,
  type TripleBreakEvenResult,
} from '../../../../packages/pricing-core/src/index';
import type { BreakevenModel, BreakevenPlan, ProjectedTaskPreset } from '../lib/island-props';
import { formatMoney, type CurrencyCode } from '../lib/currency';

interface TripleBreakevenChartProps {
  plans: BreakevenPlan[];
  models: BreakevenModel[];
  presets: ProjectedTaskPreset[];
  currency?: CurrencyCode;
}

const W = 680;
const H = 250;
const PL = 52;
const PR = 20;
const PT = 18;
const PB = 34;

export function TripleBreakevenChart({
  plans,
  models,
  presets,
  currency = 'USD',
}: TripleBreakevenChartProps) {
  const paidPlans = useMemo(
    () => plans.filter((p) => p.status === 'active' && p.monthlyPriceUsd > 0),
    [plans]
  );
  const textModels = useMemo(
    () => models.filter((m) => m.status === 'active' && m.modality === 'text' && m.officialPricing.inputPer1M !== null),
    [models]
  );
  const [planId, setPlanId] = useState<string>(
    paidPlans.find((p) => p.monthlyPriceUsd === 20)?.id ?? paidPlans[0]?.id ?? ''
  );
  const [modelId, setModelId] = useState<string>(textModels[0]?.id ?? '');
  const [presetId, setPresetId] = useState<string>(presets[0]?.id ?? 'coding');
  const [maxTasks, setMaxTasks] = useState<number>(1500);
  const [includeFee, setIncludeFee] = useState<boolean>(true);
  const [useVerified, setUseVerified] = useState<boolean>(false);

  const selectedPlan = paidPlans.find((p) => p.id === planId) ?? paidPlans[0];
  const selectedModel = textModels.find((m) => m.id === modelId) ?? textModels[0];
  const selectedPreset = presets.find((p) => p.id === presetId) ?? presets[0];

  // Cutline proxy: cheapest active text model with disclosed pricing
  const cutlineModel = useMemo(() => {
    return [...textModels].sort(
      (a, b) =>
        (a.officialPricing.inputPer1M ?? Number.POSITIVE_INFINITY) -
        (b.officialPricing.inputPer1M ?? Number.POSITIVE_INFINITY)
    )[0] ?? null;
  }, [textModels]);

  const result: TripleBreakEvenResult | null = useMemo(() => {
    if (!selectedPlan || !selectedModel || !selectedPreset) return null;
    return calcTripleBreakEven(
      selectedPlan,
      {
        id: selectedModel.id,
        provider: selectedModel.provider,
        officialPricing: {
          ...selectedModel.officialPricing,
          unitNote: null,
        },
        isReasoning: selectedModel.isReasoning,
      },
      cutlineModel
        ? {
            id: cutlineModel.id,
            name: cutlineModel.name,
            provider: cutlineModel.provider,
            officialPricing: {
              ...cutlineModel.officialPricing,
              unitNote: null,
            },
            isReasoning: cutlineModel.isReasoning,
          }
        : null,
      {
        workload: {
          inputTokens: selectedPreset.inputTokens,
          cachedInputTokens: selectedPreset.cachedInputTokens,
          outputTokens: selectedPreset.outputTokens,
        },
        maxTasks,
        steps: 20,
        includePlatformFee: includeFee,
        useVerifiedRouter: useVerified,
      }
    );
  }, [selectedPlan, selectedModel, cutlineModel, selectedPreset, maxTasks, includeFee, useVerified]);

  if (!result || !selectedPlan || !selectedModel) return null;

  const maxY = Math.max(
    selectedPlan.monthlyPriceUsd * 1.4,
    ...result.points.map((p) =>
      Math.max(
        p.planCostUsd,
        p.officialApiCostUsd ?? 0,
        p.streetApiCostUsd ?? 0,
        p.cutlineApiCostUsd ?? 0
      )
    )
  );
  const xOf = (tasks: number) => PL + (tasks / maxTasks) * (W - PL - PR);
  const yOf = (usd: number) => PT + (1 - usd / Math.max(1, maxY)) * (H - PT - PB);

  const pathFor = (accessor: (p: TripleBreakEvenResult['points'][number]) => number | null) =>
    result.points
      .filter((p) => accessor(p) !== null)
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${xOf(p.tasks).toFixed(1)},${yOf(accessor(p) as number).toFixed(1)}`)
      .join(' ');

  return (
    <section aria-label="구독 vs API 3중 손익분기 차트" className="surface-frame p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-0.5">
          <h3 className="text-base font-bold text-carbon">3중 손익분기 곡선 (공식 API · 실거래가 · 동급 대체가)</h3>
          <p className="text-xs text-ink-variant">
            월 작업 수 대비 구독 플랜 수평선과 3가지 API 비용 곡선의 교차점을 비교합니다.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="inline-flex min-h-9 items-center gap-1.5 rounded-btn border border-control-border bg-paper px-2.5 cursor-pointer">
            <input type="checkbox" checked={includeFee} onChange={(e) => setIncludeFee(e.target.checked)} className="accent-primary" />
            <span>수수료 5.5%</span>
          </label>
          <label className="inline-flex min-h-9 items-center gap-1.5 rounded-btn border border-control-border bg-paper px-2.5 cursor-pointer">
            <input type="checkbox" checked={useVerified} onChange={(e) => setUseVerified(e.target.checked)} className="accent-primary" />
            <span>ZDR만</span>
          </label>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 text-xs">
        <label className="space-y-1">
          <span className="font-semibold text-carbon">구독 플랜</span>
          <select value={planId} onChange={(e) => setPlanId(e.target.value)} className="vr-select w-full rounded-btn px-2 py-1.5">
            {paidPlans.map((p) => (
              <option key={p.id} value={p.id}>{p.name} (${p.monthlyPriceUsd}/월)</option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className="font-semibold text-carbon">비교 모델</span>
          <select value={modelId} onChange={(e) => setModelId(e.target.value)} className="vr-select w-full rounded-btn px-2 py-1.5">
            {textModels.map((m) => (
              <option key={m.id} value={m.id}>{m.name}</option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className="font-semibold text-carbon">작업 프리셋</span>
          <select value={presetId} onChange={(e) => setPresetId(e.target.value)} className="vr-select w-full rounded-btn px-2 py-1.5">
            {presets.filter((p) => p.modality === 'text').map((p) => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className="font-semibold text-carbon">최대 월 작업 수</span>
          <input
            type="number"
            min={100}
            max={20000}
            step={100}
            value={maxTasks}
            onChange={(e) => setMaxTasks(Math.max(100, Number(e.target.value) || 1000))}
            className="vr-input w-full rounded-btn px-2 py-1.5 tnum"
          />
        </label>
      </div>

      <div className="w-full overflow-x-auto">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="3중 손익분기 곡선 차트" className="w-full h-auto block">
          {[0, 0.5, 1].map((t) => {
            const val = maxY * t;
            const y = yOf(val);
            return (
              <g key={t}>
                <line x1={PL} y1={y} x2={W - PR} y2={y} stroke="var(--color-hairline)" strokeWidth="1" />
                <text x={PL - 6} y={y + 4} textAnchor="end" fill="var(--color-ink-variant)" fontSize="10">
                  {formatMoney(val, currency, { decimals: 0 })}
                </text>
              </g>
            );
          })}
          {[0, 0.5, 1].map((t) => {
            const tasks = Math.round(maxTasks * t);
            return (
              <text key={t} x={xOf(tasks)} y={H - 10} textAnchor="middle" fill="var(--color-ink-variant)" fontSize="10">
                {tasks.toLocaleString()}회
              </text>
            );
          })}
          <path d={pathFor((p) => p.planCostUsd)} fill="none" stroke="var(--color-carbon)" strokeWidth="2.2" />
          <path d={pathFor((p) => p.officialApiCostUsd)} fill="none" stroke="var(--color-primary)" strokeWidth="2" />
          <path d={pathFor((p) => p.streetApiCostUsd)} fill="none" stroke="var(--color-accent)" strokeWidth="2" strokeDasharray="5 3" />
          <path d={pathFor((p) => p.cutlineApiCostUsd)} fill="none" stroke="var(--color-caution-border)" strokeWidth="1.8" strokeDasharray="2 3" />
        </svg>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs tnum">
        <div className="rounded-tag border border-hairline bg-paper p-2.5">
          <span className="font-semibold text-primary">① 공식 API 손익분기</span>
          <p className="font-bold text-carbon mt-0.5">
            {result.breakevenOfficialTasks !== null ? `${result.breakevenOfficialTasks.toLocaleString()}회/월` : '미공개'}
          </p>
        </div>
        <div className="rounded-tag border border-hairline bg-paper p-2.5">
          <span className="font-semibold text-accent">② 라우터 실거래 손익분기</span>
          <p className="font-bold text-carbon mt-0.5">
            {result.breakevenStreetTasks !== null ? `${result.breakevenStreetTasks.toLocaleString()}회/월` : '미공개'}
          </p>
        </div>
        <div className="rounded-tag border border-hairline bg-paper p-2.5">
          <span className="font-semibold text-caution-ink">③ 동급 대체 모델({cutlineModel?.name ?? '—'})</span>
          <p className="font-bold text-carbon mt-0.5">
            {result.breakevenCutlineTasks !== null ? `${result.breakevenCutlineTasks.toLocaleString()}회/월` : '미공개'}
          </p>
        </div>
      </div>
    </section>
  );
}
export default TripleBreakevenChart;
