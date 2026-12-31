import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getVerifiedModels, getVerifiedPlans, getVerifiedBriefings, getVerifiedCorrections, getTaskPresets, getMedianLeadTimeHours } from '../apps/web/src/lib/data';
import { summarizePricingProvenance } from '../shared/provenance';

const BEGIN_MARKER = '<!-- BEGIN GENERATED: DATASET_STATS -->';
const END_MARKER = '<!-- END GENERATED: DATASET_STATS -->';

export function renderDatasetStatsBlock(): string {
  const models = getVerifiedModels();
  const plans = getVerifiedPlans();
  const briefings = getVerifiedBriefings();
  const corrections = getVerifiedCorrections();
  const presets = getTaskPresets();
  const provenance = summarizePricingProvenance(models);
  const leadTime = getMedianLeadTimeHours(models);
  const staleFree = plans.filter((p) => p.monthlyPriceUsd === 0).length;
  const withWindows = plans.filter((p) => (p.quotaWindows?.length ?? 0) > 0).length;
  const lines = [
    BEGIN_MARKER,
    '| 데이터 | 수 | 비고 |',
    '|---|---:|---|',
    `| 모델 | ${models.length} | 활성 ${models.filter((m) => m.status === 'active').length} · 주의 ${models.filter((m) => m.status === 'caution').length} · 단종 ${models.filter((m) => m.status === 'retired').length} |`,
    `| 구독 플랜 | ${plans.length} | 무료 ${staleFree} · 구조화 쿼터 창 보유 ${withWindows} |`,
    `| 작업 프리셋 | ${presets.length} | ${presets.map((p) => p.id).join(', ')} |`,
    `| 브리핑 | ${briefings.length} | 최신 ${briefings[0]?.date ?? '미확인'} |`,
    `| 공개 정정 | ${corrections.length} | 미해결 ${corrections.filter((c) => c.status === 'open').length} |`,
    `| 단가 출처 | 1차 문서 ${provenance['first-party-doc']} · 복수 카탈로그 ${provenance['multi-catalog']} · 단일 카탈로그 ${provenance['single-catalog']} · 정적 시드 ${provenance['static-seed']} | 전체 ${provenance.total} |`,
    `| 신모델 반영 리드타임 중앙값 | ${leadTime === null ? '미확인' : `${leadTime}시간`} | firstSeenAt 기록 모델 기준 |`,
    END_MARKER,
  ];
  return lines.join('\n');
}

export function renderReadme(rootDir = process.cwd()): string {
  const readmePath = resolve(rootDir, 'README.md');
  const original = readFileSync(readmePath, 'utf-8');
  const block = renderDatasetStatsBlock();
  const beginIdx = original.indexOf(BEGIN_MARKER);
  const endIdx = original.indexOf(END_MARKER);
  let next: string;
  if (beginIdx !== -1 && endIdx !== -1 && endIdx > beginIdx) {
    next = original.slice(0, beginIdx) + block + original.slice(endIdx + END_MARKER.length);
  } else {
    next = `${original.trimEnd()}\n\n## 데이터 현황 (자동 생성)\n\n${block}\n`;
  }
  writeFileSync(readmePath, next, 'utf-8');
  return next;
}

// 다른 모듈이 import할 때가 아니라 CLI로 직접 실행한 경우에만 README를 쓴다.
// (과거 endsWith('render-docs.ts') 가드는 import.meta.url도 파일명으로 끝나
//  모듈 import만으로 README가 재생성되는 부작용이 있었다.)
if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  renderReadme();
  console.log('[OK] README.md generated dataset stats block updated.');
}
