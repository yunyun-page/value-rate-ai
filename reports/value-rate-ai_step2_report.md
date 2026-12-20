# [value-rate-ai] Step 2 검수 리포트: UI/UX·반응형·WCAG 2.2 접근성

- **최종 판정:** Conditional Go
- **검수 대상:** 로컬 `http://127.0.0.1:4321` (`astro preview`) / `src/` 전체 6개 페이지(`/`, `/plans`, `/models`, `/calculator`, `/compare`, `/briefings`) × 6개 뷰포트(`375×667`, `667×375`, `768×1024`, `1024×768`, `1280×800`, `1440×900`) / 라이트 단일 테마(`Citrus Ledger`, 다크 모드 미지원) / Playwright Chromium
- **저장 파일:** `reports/value-rate-ai_step2_report.md`
- **요약:** (Blocker 0건, Major 3건, Minor 2건, Unverified 2건 — 전 페이지·전 뷰포트에서 가로 스크롤 0건, 실렌더링 WCAG 2.2 AA 명도 대비 위반 0건, 단일 `<h1>` 및 헤딩 계층 위반 0건, `alt` 누락 0건, `font-display: swap` 및 `prefers-reduced-motion` 준수를 확인했다. 다만 24×24 CSS px 미만 터치 타겟 다수 존재, `/models` 빈 상태 UI 누락, `PlanDetailDrawer` 탭 순환 시 헤드리스 Chromium에서 포커스가 다이얼로그 외부로 이탈한 현상이 확인되었다.)

## 1. 결함 목록

| ID | 심각도 | 영역 (반응형/상태UI/카피/접근성) | 위치 (파일:라인 또는 URL·셀렉터·뷰포트) | 근거 인용 (대비비/DOM/CSS) | 재현 조건 / 개선 제안 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| S2-01 | Major | 접근성 | `/`, `/plans`, `/models`, `/calculator`, `/briefings` 전 뷰포트 (`src/components/PlansDirectory.tsx:416-423`, `src/components/ModelsCatalog.tsx:353-359`, `src/components/TaskCostLeaderboard.tsx:503-509`, `src/pages/briefings.astro:103,110`) | Playwright bounding box 실측: `/plans` `요금 원장` 버튼 `61.6×16px`(19건), `/` 플랜 배지 링크 `h=22px`(모바일 25건)·섹션 링크 `h=20px`, `/models` 플랜 배지 링크 `h=22px`(39건), `/briefings` 모델·출처 링크 `h=16~20px`(8건), `/calculator` range 슬라이더 트랙 `h=6px` | WCAG 2.2 SC 2.5.8(최소 24×24 CSS px) 충족을 위해 인라인 링크/버튼에 최소 높이(`min-h-6` 또는 `py-1.5`)를 부여하고 range 입력은 컨테이너 터치 영역을 `min-h-6` 이상으로 확장 |
| S2-02 | Major | 상태UI | `src/components/ModelsCatalog.tsx:251-400` (`/models`) | 검색어 `xyznonexistentmodel999` 입력 시 Playwright 실측: `showsZeroCount: true`, `hasDedicatedEmptyMessage: false` — 빈 그리드만 남고 안내 문구·초기화 버튼 없음 | `filteredModels.length === 0`일 때 `/plans`(`PlansDirectory.tsx:283-303`)와 동일한 빈 상태 안내 및 필터 초기화 버튼 표시 |
| S2-03 | Major | 접근성 | `src/components/PlanDetailDrawer.tsx:81-125` (`/plans`) | `<dialog class="plan-drawer">` 열고 `Tab` 12회 반복 시 `activeInDialogOnOpen: true`, `initialFocusLabel: "상세 드로어 닫기"`, `dialogClosedOnEsc: true`, `focusReturnedToTrigger: true`였으나 `escapedTrap: true` 관측(Chromium top-layer `<dialog>` 탭 끝에서 `BODY` 또는 브라우저 UI로 포커스 이동 가능성) | 네이티브 `<dialog>`는 원칙적으로 모달 트랩을 제공하나, 수동 스크린리더·키보드 실측으로 마지막 요소에서 첫 요소로의 순환 여부를 검증하고 필요 시 보강 |
| S2-04 | Minor | 접근성 | `src/components/PlansDirectory.tsx:276`, `src/components/ModelsCatalog.tsx:246`, `src/components/SubscriptionBreakeven.tsx:150-198` | 필터 결과 개수 변경·손익분기 판정 배너 업데이트에 `aria-live="polite"` 미적용 | 동적 필터 카운트 및 계산기 판정 요약에 `aria-live="polite"` 부여 권고 |
| S2-05 | Minor | 카피 | `src/pages/index.astro:118`, `src/pages/briefings.astro:32,39`, `src/layouts/BaseLayout.astro:187,198` | "매일 00:00 UTC", "일일 수집기", "DAILY UTC" 문구가 실제 매시간 동기화 스케줄(`0 * * * *`)과 불일치. 더미 텍스트(`Lorem`, `TODO`, `FIXME`, `TBD`)는 0건 | 실제 운영 주기 표기와 동기화 |

## 2. 영역별 통과 현황

| 검수 영역 | 결과 | 비고 |
| :--- | :--- | :--- |
| 반응형 및 가로 스크롤 | Pass | 6개 페이지 × 6개 뷰포트(`375px`~`1440px`) 모두 `overflowX: false` (`scrollWidth === innerWidth`) |
| 상태 UI (로딩/빈/에러/stale) | Fail | 정적 SSG 특성상 로딩 스피너 불필요. `/plans`·`/compare` 빈 상태 존재, **`/models` 빈 상태 누락(`S2-02`)** |
| 콘텐츠·카피·개인정보 접근 경로 | Pass | 더미 텍스트 0건, 비장식 `<img>` `alt` 누락 0건, 출처 고지 명확. 개인정보/면책 링크는 Step 1 `S1-06`에서 보완 권고 |
| 실렌더링 WCAG 2.2 대비 (라이트 단일 테마) | Pass | 6개 페이지 × 6개 뷰포트 `contrastFailCount: 0`. 다크 모드 미지원(`Citrus Ledger` 라이트 전용). 반투명 `::backdrop` 및 그라디언트 버튼은 미사용 |
| 헤딩 계층 (`<noscript>`/sr-only 포함) | Pass | 전 페이지 `h1Count: 1`, `headingSkips: []` |
| 모달 포커스 트랩/복귀 & `prefers-reduced-motion` | Conditional Pass | `global.css:149-153,509-518`에 `prefers-reduced-motion: reduce` 대응. 모바일 내비 `Escape` 닫기·`<summary>` 복귀 Pass. `PlanDetailDrawer`는 열기·`Escape`·트리거 복귀 Pass, `Tab` 순환은 `S2-03` 참조 |
| 터치 타겟 (24×24 CSS px 최소) | Fail | `S2-01`: `/plans` `요금 원장` 버튼(`h=16px`), 모델/플랜/브리핑 인라인 링크(`h=16~22px`) |
| 웹폰트 `font-display: swap` 및 폴백 | Pass | Google Fonts(`JetBrains Mono`, `Plus Jakarta Sans`) 및 `Pretendard` 모두 `font-display: swap` 응답 확인 |

## 3. 확인 불가 항목 (Unverified) 및 Step 3 인계 사항

- **Unverified-1 (실기기 브라우저):** iOS Safari(`safe-area-inset` 및 `closedby="any"` 폴백 포인터 동작), Android Chrome, Firefox, Edge 실기기 렌더링은 본 환경에서 직접 테스트하지 못함.
- **Unverified-2 (스크린리더 호환성):** VoiceOver/NVDA에서 `<dialog>` 포커스 트랩(`S2-03`) 및 `ledger-table-stacked` `@container (width < 640px)` 카드형 변환 시 읽기 순서 실측 필요.
- **Step 3 인계 사항:**
  - `/models` 빈 상태(0건) UX 보완 확인
  - `/compare` 최대 4개 선택 제한 및 딥링크(`?type=plans&ids=...`)·새로고침 상태 유지 E2E 검증
  - `scripts/sync.ts`·`scripts/audit.ts` 기본 실행 안전성 및 stale 데이터 표시 검증
