# [value-rate-ai] Step 1 검수 리포트: 기획·요구사항·범위·거버넌스

- **최종 판정:** Conditional Go
- **검수 기준:** `main` / `ef94d76` (원격 `git@github.com:yunyun-page/value-rate-ai.git`) / 별도 PRD(`docs/prd.md`) 부재 → `README.md`, `shared/schema.ts`, 최근 커밋 범위(`9e8c074..ef94d76`)를 현행 명세 기준으로 사용
- **저장 파일:** `reports/value-rate-ai_step1_report.md`
- **요약:** (Blocker 0건, Major 3건, Minor 3건, Unverified 2건 — 1차 공식 출처 화이트리스트, Zod 교차 필드 불변식, 핵심 6개 페이지 구조는 코드와 정합적으로 구현되어 있다. 다만 별도 PRD 부재, 운영 문서·UI의 동기화 주기 표기 불일치("일일" vs 매시간 cron), 그리고 법무·면책/개인정보 안내 페이지 및 자동 브리핑 최신성 정책 미비가 주요 갭으로 확인되었다.)

## 1. 인수 기준(AC) 및 계약 매핑 결과

| AC ID | 요구사항 / 계약 요약 (URL·법무·쿼터 포함) | 구현 위치 (`파일:라인`) | 테스트 존재 여부 | 판정 |
| :--- | :--- | :--- | :--- | :--- |
| AC-01 | 1차 공식 출처(`FIRST_PARTY_DOMAINS`)만 허용하고 2차 블로그·커뮤니티 도메인 및 `http://` 차단 | `shared/schema.ts:10-113` | Pass (`tests/pricing-and-schema.test.ts`) | Pass |
| AC-02 | 모든 플랜·모델 레코드는 비어 있지 않은 `sourceUrls[]`와 `lastVerifiedAt` 필수, 미확인 수치는 `null` → UI `미공개` 표기 | `shared/schema.ts:160-256`, `src/lib/format.ts:11-26` | Pass (`tests/pricing-and-schema.test.ts`) | Pass |
| AC-03 | 6개 핵심 화면(`/`, `/plans`, `/models`, `/calculator`, `/compare`, `/briefings`) 정적 빌드 제공 | `src/pages/*.astro`, `astro.config.mjs:5-12` | Pass (`npm run build` 6페이지) | Pass |
| AC-04 | 레거시 경로 `/hubs`, `/hubs/*` → `/plans` 301 리다이렉트 | `public/_redirects:1-2` | Pass (운영 실측 HTTP 301) | Pass |
| AC-05 | 공유/딥링크 URL 체계(`/plans?open=<id>`, `/compare?type=plans&ids=...`, `/compare?type=models&ids=...`) | `src/components/PlansDirectory.tsx:75-91`, `src/components/CompareView.tsx:54-71` | Partial (E2E 수동 확인, 전용 자동 테스트 없음) | Pass |
| AC-06 | Canonical URL·OG 메타·`robots.txt`·`sitemap.xml` 계약 | `src/layouts/BaseLayout.astro:38-55` (미구현) | Fail (`public/robots.txt`, `sitemap.xml` 없음) | Fail |
| AC-07 | 정기 동기화(매시간 변경 감지 + Gemini FL/미들급 폴백 + 이상치 PR 게이트) | `.github/workflows/daily-sync.yml:1-136`, `scripts/gemini-client.ts:22-31` | Pass (`tests/sync.test.ts`, `tests/gemini-client.test.ts`) | Pass |
| AC-08 | 주간 실측 감사(기본 리포트 전용, `--fix` 시 인용 검증 통과분만 PR) | `.github/workflows/weekly-audit.yml:1-74`, `scripts/audit.ts:354-355` | Pass (`tests/audit.test.ts`) | Pass |
| AC-09 | 데이터 빈 상태·검색 0건·오류/주의 상태 UI 정의 | `PlansDirectory.tsx:283-303`, `CompareView.tsx:356-371`, `ModelsCatalog.tsx:251-400` | Partial (`/models` 검색 0건 빈 상태 UI 누락) | Fail |
| AC-10 | 법무·개인정보·면책 고지 UI 진입 경로(정적 디렉토리 + Cloudflare Web Analytics 비콘 사용) | `src/layouts/BaseLayout.astro:177-202` (출처 고지만 존재, 개인정보/면책 링크 없음) | Unverified | Unverified |

## 2. 발견된 결함 및 갭(Gap)

| ID | 심각도 | 구분 (누락/불일치/범위이탈/엣지케이스/계약/거버넌스) | 근거 인용 (기획서 vs 코드) | 권고 조치 |
| :--- | :--- | :--- | :--- | :--- |
| S1-01 | Major | 불일치 | `daily-sync.yml:6`은 매시간 정각(`cron: '0 * * * *'`) 실행으로 변경되었으나, `src/pages/index.astro:118`("매일 00:00 UTC 자동 확인"), `src/pages/briefings.astro:26,32,39`("일일 수집기 / DAILY UTC"), `src/layouts/BaseLayout.astro:187,198`("일일 검증 / 일일 브리핑 로그"), `README.md:18,43,90`에는 "일일" 표기가 잔존 | UI 문구·README·워크플로우 파일명/설명을 실제 매시간 변경 감지 정책과 일치시킬 것 |
| S1-02 | Major | 계약 | `astro.config.mjs:6`에 `site: 'https://valuerate-ai.yunyun.page'`가 선언되어 있으나 `src/layouts/BaseLayout.astro:38-55`에 `<link rel="canonical">`, `og:*`, `twitter:*`가 없고, `public/robots.txt`·`public/sitemap.xml`·`404.html`이 없어 운영에서 없는 경로가 HTTP 200으로 응답됨 | Canonical·공유 메타(OG/Twitter)·`robots.txt`·`sitemap.xml`·`404.html` 계약을 명세하고 구현 |
| S1-03 | Major | 거버넌스 | 별도 PRD(`docs/prd.md`)나 릴리즈 노트·무료 쿼터 운영 기준 문서가 저장소에 존재하지 않음. Cloudflare Pages/GitHub Actions/Gemini 무료 한도 초과 시 서비스 저하 및 복구 정책이 `README.md`에 단편적으로만 기재됨 | `docs/spec.md` 또는 `docs/operations.md`에 지원 브라우저 매트릭스, 쿼터 한도, 복구 절차, 브리핑 발행 기준을 명문화 |
| S1-04 | Minor | 엣지케이스 | `src/components/ModelsCatalog.tsx:251-400`에 검색어/필터 결과가 0건일 때의 안내 카드·초기화 버튼이 정의되어 있지 않음(상단 `검증 모델 0종` 카운트만 표시) | `/plans`와 동일하게 빈 상태 UI + 필터 초기화 버튼 추가 |
| S1-05 | Minor | 계약 | `data/briefings.json`의 최신 항목이 `2026-12-09T00:05:12Z`이며, `data/models.json`이 51개로 확장(`9e8c074`)된 이후에도 브리핑이 3건에 머물러 있음 | 수동/로컬 동기화 포함 브리핑 발행 기준 명시 및 백필 여부 검토 |
| S1-06 | Minor | 거버넌스 | `src/layouts/BaseLayout.astro:187`에 출처·`null` 원칙 안내는 있으나, 운영 환경에 자동 주입되는 Cloudflare Web Analytics 비콘(`static.cloudflareinsights.com/beacon.min.js`) 및 외부 폰트/로고 CDN 요청에 대한 개인정보/면책 고지 진입 경로가 없음 | 푸터에 간단한 데이터 면책·개인정보(쿠키/분석 도구 고지) 링크 추가 검토 |

## 3. 확인 불가 항목 (Unverified) 및 Step 2 인계 사항

- **Unverified-1 (기획 원본 부재):** 별도 `docs/prd.md` 또는 외부 티켓/릴리즈 명세 문서가 제공되지 않아 의도된 Out of Scope 항목과 승인된 범위 변경 이력은 `git log` 기반으로만 추정함. 확인 필요: 제품 기획서 및 지원 브라우저 매트릭스 문서.
- **Unverified-2 (외부 법무 요구사항):** Cloudflare Web Analytics 사용 여부 및 서비스 면책 고지 수준이 조직 법무 기준을 충족하는지 확인 불가.
- **Step 2 인계 사항:**
  - `/models` 빈 상태(0건) UI 부재 실측 확인
  - 라이트 단일 테마(`Citrus Ledger`) 기준 반응형 6개 뷰포트·WCAG 2.2 AA 대비·터치 타겟·`PlanDetailDrawer` 키보드 포커스 트랩/복귀 실측
  - 상단 헤더/푸터·히어로의 "일일" 문구 및 출처 고지 가시성 확인
