import { useMemo, useState } from 'react';
import { CheckCircle2, Layers, Sparkles } from 'lucide-react';
import {
  buildPlanStacks,
  type PlanMetricResult,
} from '../../../../packages/pricing-core/src/index';
import { formatMoney, type CurrencyCode } from '../lib/currency';

interface PlanDecisionToolsProps {
  metrics: PlanMetricResult[];
  currency: CurrencyCode;
}

const CHECKLIST_ITEMS = [
  { id: 'core', label: '핵심 업무(코딩·문서·추론)의 80% 이상을 이 플랜 하나로 해결한다' },
  { id: 'extras', label: '포함된 부가 기능(스토리지, API 크레딧, 이미지/음성 도구 등)을 실제 사용한다' },
  { id: 'lockin', label: '저장된 프로젝트, 메모리, 자동화 워크플로우 의존도가 높다' },
  { id: 'alt', label: '더 저렴한 단일 플랜 또는 라우터 API 대안을 직접 테스트해 통과하지 못했다' },
] as const;

export function PlanDecisionTools({ metrics, currency }: PlanDecisionToolsProps) {
  const [budgetUsd, setBudgetUsd] = useState<number>(40);
  const [reviewPlanId, setReviewPlanId] = useState<string>(metrics[0]?.plan.id ?? '');
  const [checks, setChecks] = useState<Record<string, boolean>>({});

  const stacks = useMemo(
    () => buildPlanStacks(metrics, Math.max(0, budgetUsd), 2),
    [metrics, budgetUsd]
  );

  const quickPick = stacks[0] ?? null;
  const checkedCount = Object.values(checks).filter(Boolean).length;
  const verdict =
    checkedCount >= 3
      ? { label: '유지 추천', tone: 'vr-badge--accent', desc: '실효 가치와 업무 의존도가 모두 높습니다.' }
      : checkedCount === 2
        ? { label: '다운그레이드 검토', tone: 'vr-badge--caution', desc: '하위 티어 또는 교차 조합 플랜을 비교해 보세요.' }
        : { label: '해지 / API 전환 검토', tone: 'vr-badge--signal', desc: '동급 라우터 API 종량제 호출이 더 유리할 수 있습니다.' };

  return (
    <section aria-label="멀티-플랜 스택 및 의사결정 도구" className="space-y-3">
      <details className="surface-frame p-4 sm:p-5 group" open>
        <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden flex items-center justify-between gap-2 text-sm font-bold text-carbon">
          <span className="inline-flex items-center gap-2">
            <Layers className="h-4 w-4 text-primary" aria-hidden="true" />
            멀티-플랜 스택 빌더 · Quick Pick (브라우저 로컬 전용)
          </span>
          <span className="tnum text-xs font-medium text-ink-variant">예산별 조합 비교</span>
        </summary>

        <div className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <label htmlFor="stack-budget" className="text-xs font-semibold text-carbon">
              월 예산 (USD)
            </label>
            <input
              id="stack-budget"
              type="number"
              min={8}
              max={600}
              step={1}
              value={budgetUsd}
              onChange={(e) => setBudgetUsd(Math.max(0, Number(e.target.value) || 0))}
              className="vr-input w-28 rounded-btn px-2.5 py-1.5 tnum text-sm"
            />
            {[20, 40, 100, 200].map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setBudgetUsd(preset)}
                className={`vr-pill vr-pill--sm ${budgetUsd === preset ? 'vr-pill--active' : 'vr-pill--outline'}`}
              >
                ${preset}
              </button>
            ))}
          </div>

          {quickPick && (
            <div className="rounded-card border border-control-border bg-signal-tint/50 p-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5 min-w-0">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold text-primary">
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  Quick Pick 추천 ({quickPick.diversityBonusLabel})
                </span>
                <p className="text-sm font-bold text-carbon">
                  {quickPick.planNames.join(' + ')}
                </p>
              </div>
              <div className="flex items-center gap-4 tnum text-xs text-carbon">
                <span>월 {formatMoney(quickPick.totalMonthlyUsd, currency)}</span>
                <span className="font-bold">예상 {quickPick.totalMonthlyTasks.toLocaleString()}회/월</span>
                {quickPick.bestScore !== null && (
                  <span>최고 {quickPick.bestScore.toFixed(1)}점</span>
                )}
              </div>
            </div>
          )}

          {stacks.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {stacks.map((s) => (
                <article
                  key={s.planIds.join('+')}
                  className="rounded-card border border-hairline bg-paper p-3.5 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className={`vr-badge ${s.isMultiPlan ? 'vr-badge--accent' : 'vr-badge--soft'}`}>
                      {s.isMultiPlan ? '교차 조합' : '단일'}
                    </span>
                    <span className="tnum text-xs font-bold text-carbon">
                      {formatMoney(s.totalMonthlyUsd, currency)}/월
                    </span>
                  </div>
                  <p className="text-sm font-semibold text-carbon leading-snug">
                    {s.planNames.join(' + ')}
                  </p>
                  <dl className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-hairline tnum text-xs text-ink-variant">
                    <div>
                      <dt className="inline">월 작업량 </dt>
                      <dd className="inline font-semibold text-carbon">
                        {s.totalMonthlyTasks.toLocaleString()}회
                      </dd>
                    </div>
                    <div>
                      <dt className="inline">최고 </dt>
                      <dd className="inline font-semibold text-carbon">
                        {s.bestScore !== null ? `${s.bestScore.toFixed(1)}점` : '—'}
                      </dd>
                    </div>
                  </dl>
                </article>
              ))}
            </div>
          ) : (
            <p className="text-xs text-ink-variant">
              입력한 예산 내에서 선택 가능한 유료 플랜 조합이 없습니다.
            </p>
          )}
        </div>
      </details>

      <details className="surface-frame p-4 sm:p-5">
        <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden flex items-center justify-between gap-2 text-sm font-bold text-carbon">
          <span className="inline-flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-accent" aria-hidden="true" />
            구독 유지 · 다운그레이드 · 해지 체크리스트
          </span>
          <span className={`vr-badge ${verdict.tone}`}>{verdict.label}</span>
        </summary>

        <div className="mt-4 space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <label htmlFor="review-plan-select" className="text-xs font-semibold text-carbon">
              검토할 플랜
            </label>
            <select
              id="review-plan-select"
              value={reviewPlanId}
              onChange={(e) => setReviewPlanId(e.target.value)}
              className="vr-select rounded-btn px-2.5 py-1.5 text-xs"
            >
              {metrics.map((m) => (
                <option key={m.plan.id} value={m.plan.id}>
                  {m.plan.name} ({formatMoney(m.effectivePlanPriceUsd, currency)}/월)
                </option>
              ))}
            </select>
            <span className="text-xs text-ink-variant">{verdict.desc}</span>
          </div>

          <ul className="space-y-2">
            {CHECKLIST_ITEMS.map((item) => {
              const checked = Boolean(checks[item.id]);
              return (
                <li key={item.id}>
                  <label className="flex min-h-11 items-center gap-2.5 rounded-btn border border-hairline bg-paper px-3 py-2 text-xs text-carbon cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setChecks((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                      }
                      className="h-6 w-6 shrink-0 accent-primary"
                    />
                    <span>{item.label}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        </div>
      </details>
    </section>
  );
}
export default PlanDecisionTools;
