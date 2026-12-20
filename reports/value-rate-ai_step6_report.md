# [value-rate-ai] Step 6 검수 리포트: 오픈 직후 운영(Production) 스모크·보안·스케줄 검증

> **프롬프트 보충 안내:** 원본 `step6_post_launch_verify_prompt_v2.md.docx`가 `역할 (Role)` 3문단 이후 누락되어 있어, 해당 역할 정의(DNS, SSL, CDN, Cloudflare 프록시 자동 주입 스크립트, 환경 변수, 시크릿, 예약 동기화, 오픈 직후 장애 탐지 및 롤백 필요 여부 판정)와 v2 공통 판정·근거 형식에 맞춰 표준 점검 항목을 보충 적용해 검수했습니다.

- **최종 판정:** Conditional Go (롤백 불필요 — 핵심 서비스 정상 가동, 비기능·SEO·헤더 보완 권고)
- **검수 대상:** 운영 `https://valuerate-ai.yunyun.page` (기준 커밋 `main` / `ef94d76`, 배포 Run `50618337823`)
- **검수 시각:** `2026-12-20T11:30Z`
- **저장 파일:** `reports/value-rate-ai_step6_report.md`
- **요약:** (Blocker 0건, Major 3건, Minor 2건, Unverified 1건 — 전 6개 운영 라우트가 에러 없이 렌더링되고(콘솔 에러 0, 페이지 에러 0, 4xx/5xx 요청 0), HTTP→HTTPS 301·레거시 `/hubs` 301·외부 브랜드 로고 200·운영 푸터 검증 시각(`2026-12-19 00:00 UTC`)이 `main` 데이터와 정확히 일치한다. 다만 soft-404(`/robots.txt`, `/sitemap.xml`, 없는 경로가 200 HTML 응답), `/compare`·`/models` CLS, Cloudflare 자동 주입 스크립트 및 보안 헤더 미설정은 후속 보완이 필요하다.)

## 1. 운영 HTTP·보안·성능·동기화 스모크 결과

| 경로 / 항목 | HTTP 상태 | 핵심 헤더 / 실측 수치 | 판정 |
| :--- | :--- | :--- | :--- |
| `http://valuerate-ai.yunyun.page/` | `301` | `Location: https://valuerate-ai.yunyun.page/`, `server: cloudflare` | Pass |
| `/` | `200` | `text/html; charset=utf-8`, HSTS, `nosniff`, `referrer-policy`, `cf-ray` / LCP `1072ms`, CLS `0.0507`, TTFB `201ms`, `164 KB` | Pass |
| `/plans` (→ `/plans/`) | `308` | `Location: /plans/` / 최종 로드 LCP `928ms`, CLS `0.0134`, TTFB `232ms`, `135 KB` | Pass (주의: 308 홉) |
| `/models` (→ `/models/`) | `308` | `Location: /models/` / 최종 로드 LCP `1120ms`, **CLS `0.1943`**, TTFB `393ms`, `156 KB` | Conditional Pass |
| `/calculator` (→ `/calculator/`) | `308` | `Location: /calculator/` / 최종 로드 LCP `1176ms`, CLS `0.0045`, TTFB `478ms`, `143 KB` | Pass |
| `/compare` (→ `/compare/`) | `308` | `Location: /compare/` / 최종 로드 LCP `1076ms`, **CLS `0.6194`**, TTFB `359ms`, `141 KB` | Conditional Pass |
| `/briefings` (→ `/briefings/`) | `308` | `Location: /briefings/` / 최종 로드 LCP `976ms`, CLS `0.0011`, TTFB `255ms`, `48 KB` | Pass |
| `/hubs`, `/hubs/test` | `301` | `Location: /plans` | Pass |
| `/robots.txt`, `/sitemap.xml`, `/nonexistent-audit-404` | **`200`** | 모두 `content-type: text/html; charset=utf-8` (soft-404) | Fail (`S6-01`) |
| `https://yunyun.page/logo-mark.svg?v=sky` | `200` | `image/svg+xml`, `cache-control: public, max-age=604800, stale-while-revalidate=2592000` | Pass |
| 콘솔/페이지 에러 & 실패 요청 | — | 전 6개 라우트: `consoleErrors: []`, `pageErrors: []`, `failedRequests: []` | Pass |
| 운영 데이터 동기화 일치 | — | 운영 푸터 `마지막 검증: 2026-12-19 00:00 UTC` === `data/plans.json` 최신 `lastVerifiedAt` (`2026-12-19T00:00:00Z`) | Pass |
| 최근 예약 동기화 실행 | — | `Hourly Sync` 최근 `schedule` Run `50579900395` (`success`), `workflow_dispatch` Run `50615927071` (`success`) | Pass |

## 2. 발견된 운영 리스크 및 롤백 판단

| ID | 심각도 | 영역 (DNS/SSL/CF프록시/헤더/SEO/성능/스케줄) | 위치 / 근거 인용 | 롤백 필요 여부 | 권고 조치 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| S6-01 | Major | SEO / 라우팅 | 운영 `/robots.txt`, `/sitemap.xml`, `/nonexistent-audit-404` 모두 HTTP `200` HTML 응답 | 불필요 | `public/robots.txt`, `sitemap.xml`, `src/pages/404.astro` 추가 후 재배포 |
| S6-02 | Major | 보안 / 헤더 | 운영 응답에 `content-security-policy`, `x-frame-options`, `permissions-policy` 부재 (`strict-transport-security`, `x-content-type-options`, `referrer-policy`만 기본 제공) | 불필요 | `public/_headers` 추가 후 Cloudflare Pages 재배포 |
| S6-03 | Major | 성능 / UX | 운영 `/compare` **CLS `0.6194`**, `/models` **CLS `0.1943`** | 불필요 | 클라이언트 마운트·웹폰트 전환 시 높이 예약으로 CLS 0.1 이하 개선 |
| S6-04 | Minor | CF 프록시 자동 주입 스크립트 | 전 6개 라우트에서 `cdn-cgi/challenge-platform/scripts/precursor/main.js` 및 `static.cloudflareinsights.com/beacon.min.js` 자동 주입 관측(현재 콘솔 에러·차단 없음) | 불필요 | 추후 CSP 적용 시 해당 오리진 허용 및 푸터 개인정보/분석 도구 안내 반영 |
| S6-05 | Minor | 라우팅 / 308 홉 | `/plans`, `/models`, `/calculator`, `/compare`, `/briefings` 무슬래시 요청이 `308`로 슬래시 경로 리다이렉트 | 불필요 | 내부 링크와 `trailingSlash` 정책 일치 검토 |

- **롤백 판정:** **롤백 불필요 (No Rollback Required).** 핵심 기능 장애, SSL/DNS 오류, HTTP 5xx, 콘솔/네트워크 에러, 데이터 불일치 모두 0건이다.

## 3. 확인 불가 항목 (Unverified) 및 후속 모니터링 인계

- **Unverified-1 (신규 매시간 cron 첫 자동 실행):** `daily-sync.yml`이 `2026-12-20T10:35Z`에 매시간(`0 * * * *`)으로 변경되었으나, 직전 `schedule` 실행(`50579900395`, `04:16Z`)은 변경 전 일일 스케줄 기준이다. 다음 정각 이후 `gh run list --workflow daily-sync.yml`로 신규 매시간 `schedule` 첫 자동 실행 정상 완료 여부를 확인할 것.
- **후속 우선순위 백로그(통합):**
  1. `S4-02`/`S6-01`: `robots.txt`, `sitemap.xml`, `404.astro`, `canonical`/OG 메타 추가
  2. `S4-04`/`S6-02`: `public/_headers` 보안 헤더 및 CSP 추가
  3. `S4-03`/`S6-03`: `/compare`, `/models` CLS 개선
  4. `S2-01`: 24×24 CSS px 미만 터치 타겟 보완
  5. `S2-02`/`S1-04`: `/models` 검색 0건 빈 상태 UI 추가
  6. `S4-01`: `npm audit` 취약점 업그레이드 검토(Dependabot PR #19~#22)
  7. `S5-01`: `daily-sync.yml`, `weekly-audit.yml` 비정각 cron 오프셋 적용
  8. `S1-01`: UI·README·워크플로우 내 "일일" 문구를 실제 매시간 주기와 통일
