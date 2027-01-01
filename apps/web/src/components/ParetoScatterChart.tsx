import { useMemo, useState } from 'react';
import { computeParetoFrontier } from '../../../../packages/pricing-core/src/index';
import { formatMoney, type CurrencyCode } from '../lib/currency';
import {
  formatTaskTimeMin,
  formatValueIndex,
  type CostBasisMode,
} from '../engine/leaderboard';

export interface ParetoScatterDatum {
  id: string;
  modelId?: string;
  name: string;
  provider: string;
  cost: number | null;
  costPerIntelligence?: number | null;
  valueIndex?: number | null;
  timePerTaskMin?: number | null;
  score: number | null;
  contextWindow?: number | null;
  tps?: number | null;
  tier: string;
}

interface ParetoScatterChartProps {
  data: ParetoScatterDatum[];
  cutlineRatio?: number;
  currency?: CurrencyCode;
  presetLabel: string;
  costMode?: CostBasisMode;
}

const WIDTH = 680;
const HEIGHT = 260;
const PAD_L = 46;
const PAD_R = 20;
const PAD_T = 20;
const PAD_B = 34;

export function ParetoScatterChart({
  data,
  cutlineRatio = 0.9,
  currency = 'USD',
  presetLabel,
  costMode = 'aa-task',
}: ParetoScatterChartProps) {
  const costLabel = costMode === 'aa-task' ? '작업당 비용 (최신 API)' : '공급 단가 (1억)';
  const [sizeMetric, setSizeMetric] = useState<'context' | 'tps'>('context');
  const [activeId, setActiveId] = useState<string | null>(null);

  const valid = useMemo(
    () =>
      data.filter(
        (d): d is ParetoScatterDatum & { cost: number; score: number } =>
          d.cost !== null && d.cost > 0 && d.score !== null
      ),
    [data]
  );

  const frontier = useMemo(() => computeParetoFrontier(valid), [valid]);
  const frontierIds = useMemo(() => new Set(frontier.map((p) => p.id)), [frontier]);

  if (valid.length < 2) return null;

  const minLog = Math.log10(Math.min(...valid.map((d) => d.cost)));
  const maxLog = Math.log10(Math.max(...valid.map((d) => d.cost)));
  const spanLog = Math.max(0.25, maxLog - minLog);
  const minScore = Math.max(0, Math.floor(Math.min(...valid.map((d) => d.score)) - 4));
  const maxScore = Math.min(100, Math.ceil(Math.max(...valid.map((d) => d.score)) + 2));
  const spanScore = Math.max(5, maxScore - minScore);

  const xOf = (cost: number) =>
    PAD_L + ((Math.log10(cost) - minLog) / spanLog) * (WIDTH - PAD_L - PAD_R);
  const yOf = (score: number) =>
    PAD_T + ((maxScore - score) / spanScore) * (HEIGHT - PAD_T - PAD_B);

  const cutlineScore = Math.max(...valid.map((d) => d.score)) * cutlineRatio;
  const cutlineY = yOf(cutlineScore);

  const frontierPath = frontier
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${xOf(p.cost).toFixed(1)},${yOf(p.score).toFixed(1)}`)
    .join(' ');

  const radiusOf = (d: ParetoScatterDatum) => {
    if (sizeMetric === 'tps' && d.tps != null && d.tps > 0) {
      return Math.min(11, Math.max(4, 3 + d.tps / 45));
    }
    if (d.contextWindow != null && d.contextWindow > 0) {
      return d.contextWindow >= 1_000_000 ? 9 : d.contextWindow >= 256_000 ? 7 : 5;
    }
    return 5.5;
  };

  const activePoint = valid.find((d) => d.id === activeId) ?? frontier[0] ?? valid[0];
  const xTicks = [0, 0.33, 0.66, 1].map((t) => Math.pow(10, minLog + t * spanLog));
  const yTicks = [0, 0.5, 1].map((t) => Math.round(minScore + t * spanScore));

  return (
    <section
      aria-label={`${presetLabel} 2D 파레토 프론티어 스캐터 차트`}
      className="surface-frame p-3.5 sm:p-4 space-y-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h2 className="text-sm font-bold text-carbon">
            2D 파레토 프론티어 ({presetLabel})
          </h2>
          <p className="text-2xs text-ink-variant">
            {costMode === 'aa-task'
              ? 'AA 작업당 비용(최신 OpenRouter 재산정, 로그)'
              : '공급 단가(1억 입력·캐시 97%·입력:출력 100:1, 로그)'}{' '}
            vs AA 지능 · 점선: 컷라인({Math.round(cutlineRatio * 100)}%, {cutlineScore.toFixed(1)}점)
          </p>
        </div>
        <div className="inline-flex items-center rounded-btn bg-stone-low p-0.5 gap-0.5 text-2xs">
          <button
            type="button"
            aria-pressed={sizeMetric === 'context'}
            onClick={() => setSizeMetric('context')}
            className={`vr-sort-seg ${sizeMetric === 'context' ? 'vr-sort-seg--active' : ''}`}
          >
            버블: 컨텍스트
          </button>
          <button
            type="button"
            aria-pressed={sizeMetric === 'tps'}
            onClick={() => setSizeMetric('tps')}
            className={`vr-sort-seg ${sizeMetric === 'tps' ? 'vr-sort-seg--active' : ''}`}
          >
            버블: 속도(tok/s)
          </button>
        </div>
      </div>

      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          role="img"
          aria-label={`${costLabel} 대비 AA 지능 인덱스 파레토 차트`}
          className="w-full h-auto block"
        >
          {/* Grid */}
          {yTicks.map((val) => {
            const y = yOf(val);
            return (
              <g key={`y-${val}`}>
                <line
                  x1={PAD_L}
                  y1={y}
                  x2={WIDTH - PAD_R}
                  y2={y}
                  stroke="var(--color-hairline)"
                  strokeWidth="1"
                />
                <text
                  x={PAD_L - 8}
                  y={y + 4}
                  textAnchor="end"
                  fill="var(--color-ink-variant)"
                  fontSize="10"
                >
                  {val}
                </text>
              </g>
            );
          })}

          {xTicks.map((cost, idx) => {
            const x = xOf(cost);
            return (
              <g key={`x-${idx}`}>
                <line
                  x1={x}
                  y1={PAD_T}
                  x2={x}
                  y2={HEIGHT - PAD_B}
                  stroke="var(--color-hairline)"
                  strokeWidth="1"
                  strokeDasharray="2 3"
                />
                <text
                  x={x}
                  y={HEIGHT - 10}
                  textAnchor="middle"
                  fill="var(--color-ink-variant)"
                  fontSize="10"
                >
                  {formatMoney(cost, currency, {
                    decimals: cost >= 10 ? 0 : cost >= 1 ? 1 : cost >= 0.01 ? 2 : 4,
                  })}
                </text>
              </g>
            );
          })}

          {/* Cutline */}
          {cutlineY >= PAD_T && cutlineY <= HEIGHT - PAD_B && (
            <g>
              <line
                x1={PAD_L}
                y1={cutlineY}
                x2={WIDTH - PAD_R}
                y2={cutlineY}
                stroke="var(--color-caution-border)"
                strokeWidth="1.5"
                strokeDasharray="4 4"
              />
              <text
                x={WIDTH - PAD_R - 2}
                y={Math.max(PAD_T + 10, cutlineY - 4)}
                textAnchor="end"
                fill="var(--color-caution-ink)"
                fontSize="9"
                fontWeight="600"
              >
                {`CUTLINE ${Math.round(cutlineRatio * 100)}%`}
              </text>
            </g>
          )}

          {/* Pareto Frontier Line */}
          {frontier.length >= 2 && (
            <path
              d={frontierPath}
              fill="none"
              stroke="var(--color-primary)"
              strokeWidth="2"
            />
          )}

          {/* Points (dual ring for Pareto-optimal to avoid color-only encoding) */}
          {valid.map((d) => {
            const isPareto = frontierIds.has(d.id);
            const isActive = activePoint?.id === d.id;
            const r = isActive ? radiusOf(d) + 2 : radiusOf(d);
            return (
              <g key={d.id} aria-hidden="true">
                {isPareto && (
                  <circle
                    cx={xOf(d.cost)}
                    cy={yOf(d.score)}
                    r={r + 3.5}
                    fill="none"
                    stroke="var(--color-primary)"
                    strokeOpacity="0.45"
                    strokeWidth="1.5"
                  />
                )}
                <circle
                  cx={xOf(d.cost)}
                  cy={yOf(d.score)}
                  r={r}
                  fill={isPareto ? 'var(--color-primary)' : 'var(--color-accent)'}
                  fillOpacity={isPareto ? 0.95 : 0.45}
                  stroke={isActive ? 'var(--color-carbon)' : 'var(--color-paper)'}
                  strokeWidth={isActive ? 2 : 1}
                  onMouseEnter={() => setActiveId(d.id)}
                  onClick={() => setActiveId(d.id)}
                  className="cursor-pointer"
                />
              </g>
            );
          })}
        </svg>
      </div>

      {activePoint && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-btn border border-hairline bg-stone-low px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <a
              href={`/models/${activePoint.modelId ?? activePoint.id}`}
              className="inline-flex min-h-6 items-center font-bold text-carbon hover:text-primary underline-offset-2 hover:underline truncate"
            >
              {activePoint.name}
            </a>
            <span className="text-ink-variant">{activePoint.provider}</span>
            {frontierIds.has(activePoint.id) && (
              <span className="vr-badge vr-badge--signal">PARETO</span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3 tnum text-carbon">
            {activePoint.valueIndex != null && (
              <span>
                가성비 <strong>{formatValueIndex(activePoint.valueIndex)}</strong>
              </span>
            )}
            <span>AA 지능 <strong>{activePoint.score.toFixed(1)}</strong></span>
            {activePoint.timePerTaskMin != null && (
              <span>소요 <strong>{formatTaskTimeMin(activePoint.timePerTaskMin)}</strong></span>
            )}
            <span>
              {costLabel}{' '}
              <strong>
                {formatMoney(activePoint.cost, currency, {
                  decimals: activePoint.cost >= 1 ? 2 : 4,
                })}
              </strong>
            </span>
          </div>
        </div>
      )}
    </section>
  );
}
export default ParetoScatterChart;
