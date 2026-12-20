import React, { useEffect, useRef } from 'react';
import {
  ExternalLink,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { Plan } from '../../shared/schema';
import {
  formatMonthlyUsd,
  formatUtcTimestamp,
  PLAN_CATEGORY_LABELS,
  PRICE_TIER_LABELS,
  QUOTA_TYPE_LABELS,
  OVERAGE_POLICY_LABELS,
  STATUS_LABELS,
} from '../lib/format';
import { buildCalculatorUrl, buildModelsUrl } from '../lib/url-state';

interface PlanDetailDrawerProps {
  plan: Plan | null;
  onClose: () => void;
}

export function PlanDetailDrawer({ plan, onClose }: PlanDetailDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (plan) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [plan]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || typeof HTMLDialogElement === 'undefined') return;
    if ('closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        e.clientX < rect.left ||
        e.clientX > rect.right ||
        e.clientY < rect.top ||
        e.clientY > rect.bottom
      );
    };

    let pressedOutside = false;
    const handlePointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const handlePointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        dialog.close();
      }
    };

    dialog.addEventListener('pointerdown', handlePointerDown);
    dialog.addEventListener('pointerup', handlePointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', handlePointerDown);
      dialog.removeEventListener('pointerup', handlePointerUp);
    };
  }, [plan]);

  const handleDialogClose = () => {
    if (dialogRef.current) {
      dialogRef.current.returnValue = '';
    }
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      className="plan-drawer"
      aria-labelledby="plan-drawer-title"
      onClose={handleDialogClose}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      {plan && (
        <div className="flex h-full flex-col">
          <div className="border-b border-hairline bg-stone-low px-6 py-4">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="tnum text-xs font-medium text-accent-ink">
                    요금 원장 · 1ST-PARTY VERIFIED
                  </span>
                  <span
                    className={`vr-badge ${
                      plan.status === 'active' ? 'vr-badge--accent' : 'vr-badge--caution'
                    }`}
                  >
                    {STATUS_LABELS[plan.status]}
                  </span>
                </div>
                <h2
                  id="plan-drawer-title"
                  className="text-xl font-semibold tracking-[-0.02em] text-carbon"
                >
                  {plan.vendor} {plan.name}
                </h2>
                <p className="tnum text-xs text-ink-variant">
                  {PLAN_CATEGORY_LABELS[plan.category]} · {PRICE_TIER_LABELS[plan.priceTier]} · {plan.id}
                </p>
              </div>

              <form method="dialog">
                <button
                  value="cancel"
                  autoFocus
                  aria-label="상세 드로어 닫기"
                  className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-[8px] border border-hairline bg-paper text-carbon hover:bg-stone-hover transition-colors"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </form>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-6 py-6 space-y-6">
            {plan.cautionReason && (
              <div className="rounded-[12px] border border-caution-border bg-caution-bg p-4 flex items-start gap-3">
                <ShieldAlert className="h-5 w-5 text-caution-ink shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="text-xs font-semibold uppercase tracking-wider text-caution-ink tnum">
                    주의 · 운영 상태 경고
                  </p>
                  <p className="text-sm text-caution-ink">{plan.cautionReason}</p>
                </div>
              </div>
            )}

            {/* Fee Ledger */}
            <section aria-label="요금 원장" className="space-y-3 border-b border-hairline pb-5">
              <div className="flex items-center justify-between">
                <span className="ledger-label">요금 원장 (FEE LEDGER)</span>
                <span className="tnum text-xs text-ink-variant">USD / MONTH</span>
              </div>

              <div className="flex items-baseline justify-between">
                <span className="text-sm text-carbon">월간 정기 결제</span>
                <span className="tnum text-[28px] leading-tight font-semibold text-carbon">
                  {formatMonthlyUsd(plan.monthlyPriceUsd)}
                  <span className="text-xs font-normal font-sans text-ink-variant">/월</span>
                </span>
              </div>

              <div className="flex items-center justify-between text-sm">
                <span className="text-ink-variant">연간 결제 월 환산</span>
                {plan.annualMonthlyPriceUsd === null ? (
                  <span className="vr-badge vr-badge--caution">미공개</span>
                ) : (
                  <span className="tnum font-semibold text-accent-ink">
                    {formatMonthlyUsd(plan.annualMonthlyPriceUsd)}/월
                  </span>
                )}
              </div>
            </section>

            {/* Quota & Overage Summary */}
            <section aria-label="사용량 한도 및 초과 정책" className="space-y-3 border-b border-hairline pb-5">
              <span className="ledger-label block">사용량 한도 및 초과 정책</span>
              <div className="space-y-2.5 text-sm">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-ink-variant shrink-0">한도 유형</span>
                  <span className="tnum font-medium text-carbon text-right">
                    {QUOTA_TYPE_LABELS[plan.quotaType]}
                  </span>
                </div>
                <div className="flex items-start justify-between gap-4">
                  <span className="text-ink-variant shrink-0">공식 한도 요약</span>
                  <span className="text-carbon text-right leading-snug">
                    {plan.quotaSummary ?? '미공개'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <span className="text-ink-variant shrink-0">초과 과금 정책</span>
                  <span className="font-medium text-carbon text-right">
                    {OVERAGE_POLICY_LABELS[plan.overagePolicy]}
                  </span>
                </div>
                <div className="flex items-start justify-between gap-4">
                  <span className="text-ink-variant shrink-0">적합 작업</span>
                  <span className="text-carbon text-right">
                    {plan.bestForTasks.join(' · ')}
                  </span>
                </div>
              </div>
            </section>

            {/* Included Models */}
            <section aria-label="포함 모델 목록" className="space-y-2.5 border-b border-hairline pb-5">
              <span className="ledger-label flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                포함 모델 ({plan.includedModelIds.length})
              </span>
              <div className="flex flex-wrap gap-1.5">
                {plan.includedModelIds.map((id) => (
                  <a
                    key={id}
                    href={buildModelsUrl({ model: id })}
                    className="rounded-[4px] border border-hairline bg-stone-low px-2.5 py-1 tnum text-xs text-carbon hover:border-primary transition-colors"
                  >
                    {id}
                  </a>
                ))}
              </div>
            </section>

            {/* 1st-Party Sources */}
            <section aria-label="1차 공식 출처" className="space-y-2.5">
              <span className="ledger-label flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                1차 공식 출처 ({plan.sourceUrls.length})
              </span>
              <ul className="space-y-1.5">
                {plan.sourceUrls.map((url) => (
                  <li key={url}>
                    <a
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-between gap-2 rounded-[8px] border border-hairline bg-stone-low px-3.5 py-2.5 tnum text-xs text-primary hover:bg-stone-hover transition-colors"
                    >
                      <span className="truncate">{url}</span>
                      <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    </a>
                  </li>
                ))}
              </ul>
              <p className="tnum text-xs text-ink-variant">
                검증 일시: {formatUtcTimestamp(plan.lastVerifiedAt)}
              </p>
            </section>
          </div>

          <div className="border-t border-hairline bg-stone-low px-6 py-4 flex flex-wrap items-center justify-between gap-3">
            <a
              href={buildCalculatorUrl({ plan: plan.id })}
              className="vr-btn-primary text-xs px-4 py-2 flex-1 sm:flex-none"
            >
              손익분기 계산하기
            </a>
            <a
              href={`/compare?type=plans&ids=${encodeURIComponent(plan.id)}`}
              className="vr-btn-secondary text-xs px-4 py-2 flex-1 sm:flex-none"
            >
              비교표에서 나란히 보기
            </a>
          </div>
        </div>
      )}
    </dialog>
  );
}
