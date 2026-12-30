import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import type { BreakevenPlan } from '../lib/island-props';

interface BudgetDecisionPackProps {
  plans: BreakevenPlan[];
  verifiedDate?: string;
}

export function BudgetDecisionPack({ plans, verifiedDate = new Date().toISOString().slice(0, 10) }: BudgetDecisionPackProps) {
  const [teamSize, setTeamSize] = useState<number>(8);
  const [weeklyHours, setWeeklyHours] = useState<number>(20);
  const [policy, setPolicy] = useState<'uniform' | 'mixed'>('mixed');
  const [copied, setCopied] = useState(false);

  const basePlan = plans.find((p) => p.monthlyPriceUsd === 20) ?? plans[0];
  const powerPlan = plans.find((p) => p.monthlyPriceUsd >= 100) ?? basePlan;

  const uniformMonthly = basePlan ? teamSize * basePlan.monthlyPriceUsd : 0;
  const heavySeats = Math.max(1, Math.round(teamSize * 0.25));
  const lightSeats = Math.max(0, teamSize - heavySeats);
  const mixedMonthly =
    (basePlan ? lightSeats * basePlan.monthlyPriceUsd : 0) +
    (powerPlan ? heavySeats * powerPlan.monthlyPriceUsd : 0);

  const activeMonthly = policy === 'uniform' ? uniformMonthly : mixedMonthly;

  const markdownReport = [
    `## AI 예산 품의 요약 (ValueRate AI)`,
    `- 검증 기준일: ${verifiedDate}`,
    `- 팀 규모: ${teamSize}명 · 1인당 주간 사용 ${weeklyHours}시간`,
    `- 좌석 정책: ${policy === 'uniform' ? `전원 ${basePlan?.name ?? '표준'}` : `혼합 (표준 ${lightSeats}석 + 고용량 ${heavySeats}석)`}`,
    `- 예상 월 총지출: $${activeMonthly.toLocaleString()}/월`,
    `- 한도 리스크: ${weeklyHours >= 25 ? '높음 (5h 롤링 한도 분산 권장)' : '보통'}`,
    `- 저렴한 대안: OpenRouter ZDR 경량 라우팅 + API 오버플로우 병행`,
    `- 안전한 대안: ${powerPlan?.name ?? 'Pro'} + 교차 제공사 폴백`,
    `- 출처: https://valuerate-ai.yunyun.page/trust`,
  ].join('\n');

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(markdownReport);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section aria-label="팀 좌석 시뮬레이터 및 예산 품의 팩" className="surface-frame p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-bold text-carbon">팀 좌석(Seat) 시뮬레이터 · Budget Decision Pack</h3>
          <p className="text-xs text-ink-variant">
            역할별 혼합 좌석 비용을 산정하고 Slack/Markdown 품의 리포트를 1클릭으로 복사합니다.
          </p>
        </div>
        <button
          type="button"
          onClick={handleCopy}
          className="vr-btn-primary text-xs px-3.5 py-2"
        >
          {copied ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
          <span>{copied ? '복사 완료' : 'Decision Pack 복사'}</span>
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
        <label className="space-y-1">
          <span className="font-semibold text-carbon">팀 인원수</span>
          <input
            type="number"
            min={1}
            max={500}
            value={teamSize}
            onChange={(e) => setTeamSize(Math.max(1, Number(e.target.value) || 1))}
            className="vr-input w-full rounded-btn px-2.5 py-1.5 tnum"
          />
        </label>
        <label className="space-y-1">
          <span className="font-semibold text-carbon">주간 코딩/에이전트 시간 (인당)</span>
          <input
            type="number"
            min={1}
            max={80}
            value={weeklyHours}
            onChange={(e) => setWeeklyHours(Math.max(1, Number(e.target.value) || 1))}
            className="vr-input w-full rounded-btn px-2.5 py-1.5 tnum"
          />
        </label>
        <label className="space-y-1">
          <span className="font-semibold text-carbon">좌석 정책</span>
          <select
            value={policy}
            onChange={(e) => setPolicy(e.target.value === 'uniform' ? 'uniform' : 'mixed')}
            className="vr-select w-full rounded-btn px-2.5 py-1.5"
          >
            <option value="mixed">역할별 혼합 좌석 (추천)</option>
            <option value="uniform">전원 단일 플랜</option>
          </select>
        </label>
      </div>

      <pre className="rounded-tag border border-hairline bg-stone-low p-3 text-xs font-mono text-carbon overflow-x-auto whitespace-pre-wrap">
        {markdownReport}
      </pre>
    </section>
  );
}
export default BudgetDecisionPack;
