# [value-rate-ai] Step 4 검수 리포트: 성능·호환성·SEO·보안·쿼터 방어·법무

> **프롬프트 보충 안내:** 원본 `step4_perf_seo_security_audit_prompt_v2.md.docx`가 `역할 (Role)` 3문단 이후 누락되어 있어, 해당 역할 정의(성능·호환성·SEO·보안·쿼터 방어·법무)와 v2 공통 판정·근거 형식에 맞춰 표준 점검 항목을 보충 적용해 검수했습니다.

- **최종 판정:** Conditional Go
- **검수 대상:** `main` / `ef94d76` / 정적 코드·빌드 산출물(`dist/`)·`npm audit`·운영 `https://valuerate-ai.yunyun.page` 헤더 및 Playwright CWV 실측
- **저장 파일:** `reports/value-rate-ai_step4_report.md`
- **요약:** (Blocker 0건, Major 5건, Minor 3건, Unverified 1건 — 정적 보안 스캔(`dangerouslySetInnerHTML`/`eval`/평문 시크릿/`noopener` 누락/`noindex`)과 LCP(928~1176ms)는 양호하다. 다만 `npm audit` 취약점 8건(Critical 1·High 3), `/compare`(CLS 0.6194)·`/models`(CLS 0.1943) 레이아웃 시프트, `robots.txt`/`sitemap.xml`/`404.html` 부재로 인한 soft-404 및 `canonical`/OG 메타 누락, `public/_headers`(CSP/`X-Frame-Options`/`Permissions-Policy`) 미설정이 주요 개선 대상이다.)

## 1. 영역별 점검 결과 요약

| 영역 | 결과 | 핵심 실측 근거 |
| :--- | :--- | :--- |
| 성능 (번들 크기 · CWV) | Fail | `dist/index.html` 328 KB, `dist/models/index.html` 277 KB (`client.C5RI7xnT.js` 215 KB / gzip 67 KB). 운영 LCP 928~1,176ms(Good), TTFB 201~478ms. **`/compare` CLS=0.6194(Poor), `/models` CLS=0.1943(Needs Improvement)** |
| 호환성 (모던 CSS/HTML) | Pass (부분 주의) | `@property`, `animation-timeline: scroll()`에 `@supports not (animation-timeline: scroll())` 폴백 존재(`global.css:600-604`). `<dialog closedby="any">`에도 `pointerdown`/`pointerup` 폴백 존재(`PlanDetailDrawer.tsx:40-71`) |
| SEO · 공유 메타 · 리다이렉트 | Fail | `noindex`/`x-robots-tag` 없음(Pass), `/hubs`→`/plans` 301(Pass). **`canonical`/`og:*`/`twitter:*`/JSON-LD 누락, `/robots.txt`·`/sitemap.xml`·`/nonexistent-audit-404`가 모두 HTTP 200 HTML(soft-404) 응답** |
| 보안 (정적 스캔 · 헤더 · 의존성) | Fail | 정적 스캔(XSS 패턴·`eval`·`target="_blank"` `noopener` 누락·평문 키) 0건. **`npm audit` 8건(Critical 1, High 3, Moderate 3, Low 1)**, `public/_headers` 미존재로 CSP/`X-Frame-Options`/`Permissions-Policy` 미전송 |
| 쿼터 방어 (무료 플랜) | Pass | `GeminiClient` RPM/RPD/TPM 클라이언트 측 제한 + 변경 감지 해시(`data/source-fingerprints.json`)로 무변동 시 AI 호출 0회, `daily-sync.yml`에서 `content_changed == 'true'`일 때만 Cloudflare 배포 트리거 |
| 법무 · 라이선스 · 개인정보 | Conditional Pass | `public/logos/LICENSE.txt`(MIT, LobeHub), `NOTICE.txt` 포함. 자체 쿠키·트래커 없음. 단, 운영에 **Cloudflare Web Analytics 비콘(`static.cloudflareinsights.com/beacon.min.js`)**이 자동 주입되므로 개인정보/분석 도구 고지 및 면책 문구 보완 권고 |

## 2. 발견된 비기능 리스크 목록

| ID | 심각도 | 영역 | 위치 (파일:라인 또는 URL) | 근거 인용 | 권고 조치 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| S4-01 | Major | 보안 | `package.json`, `package-lock.json` (`npm audit --json`) | 총 8건: `astro` (**critical**: `define:vars` XSS / Server island replay), `zod` (**high**: oversized collection DoS), `zod-to-ts` (**high**), `sharp` (**high**: libvips/libheif CVE), `css-select`/`css-what`/`svgo` (**moderate**), `esbuild` (**low**). 단 `output: 'static'` 환경으로 서버/런타임 직접 노출은 낮음 | 호환성 테스트 후 `astro`·`zod` 등 패치/업그레이드 진행(Dependabot PR #19~#22 검토 포함) |
| S4-02 | Major | SEO | `src/layouts/BaseLayout.astro:38-55`, `public/` | 운영 실측: `/robots.txt`, `/sitemap.xml`, `/nonexistent-audit-404` 모두 `status: 200`, `content-type: text/html; charset=utf-8` (soft-404). 전 페이지 `canonical`, `og:title`, `og:image`, `twitter:card`, `jsonLdCount: 0` | `public/robots.txt`, `@astrojs/sitemap`(또는 정적 `sitemap.xml`), `src/pages/404.astro` 추가 및 `BaseLayout.astro`에 canonical·OG·Twitter 메타 추가 |
| S4-03 | Major | 성능 | `https://valuerate-ai.yunyun.page/compare`, `/models` | Playwright 운영 실측: `/compare` **CLS `0.6194`**, `/models` **CLS `0.1943`** (기준 Good ≤ 0.1). 반면 `/`(0.0507), `/plans`(0.0134), `/calculator`(0.0045), `/briefings`(0.0011) | `CompareView` 초기 URL 쿼리 파싱/비교표 마운트 전 컨테이너 최소 높이 확보 및 `ModelsCatalog`·웹폰트 로드 시 레이아웃 시프트 원인 요소(폰트 크기·카드 높이) 고정 |
| S4-04 | Major | 보안 | `public/_headers` (미존재) / 운영 HTTP 응답 헤더 | 운영 응답에 `strict-transport-security`, `x-content-type-options: nosniff`, `referrer-policy: strict-origin-when-cross-origin`은 존재하나 `content-security-policy`, `x-frame-options`, `permissions-policy` 부재 | Cloudflare Pages용 `public/_headers`에 `X-Frame-Options: DENY`, `Permissions-Policy`, 단계적 CSP(Google Fonts, jsDelivr, `yunyun.page`, Cloudflare Insights 허용) 추가 |
| S4-05 | Major | 성능 | `dist/index.html`, `dist/models/index.html` | `index.html` 328,098 B (19개 플랜·51개 모델 props를 `TaskCostLeaderboard`와 `SubscriptionBreakeven` 양쪽에 중복 직렬화), `models/index.html` 277,602 B | 필요 필드만 슬림 직렬화하거나 공용 JSON 엔드포인트/클라이언트 fetch 전환으로 초기 HTML 페이로드 축소 검토 |
| S4-06 | Minor | SEO | 운영 `/plans`, `/models`, `/calculator`, `/compare`, `/briefings` | 모든 비루트 경로가 `308` 리다이렉트(`Location: /plans/` 등)를 거쳐 응답 | `astro.config.mjs` `trailingSlash` 정책과 내부 `<a href>` 링크 규칙을 일치시켜 불필요한 308 홉 제거 |
| S4-07 | Minor | 성능/의존성 | `src/layouts/BaseLayout.astro:68` | 외부 도메인 `https://yunyun.page/logo-mark.svg?v=sky` 실시간 참조(현재 200 OK, 캐시 7일). 외부 장애 시 헤더 로고 깨짐 가능 | 인라인 SVG 또는 `public/` 로컬 복제본 사용 검토 |
| S4-08 | Minor | 법무 | `src/layouts/BaseLayout.astro:177-202` | `cloudflareinsights.com/beacon.min.js` 자동 주입 및 외부 폰트 CDN 호출 관련 개인정보/면책 고지 없음 | 푸터에 간단한 면책·개인정보 안내 링크 추가 |

## 3. 확인 불가 항목 (Unverified) 및 Step 5 인계 사항

- **Unverified-1 (실사용자 CrUX / INP):** 실험실 Playwright 환경에서는 실제 사용자 INP 및 모바일 저사양 기기(Slow 4G) CWV를 측정하지 못함.
- **Step 5 인계 사항:**
  - `npm run check`, `validate:data`, `npm test`, `npm run build` 클린 통과 상태 확인
  - `daily-sync.yml`, `weekly-audit.yml`, `deploy-cloudflare.yml`의 시크릿 키, `permissions`, `timeout-minutes`, 정각 cron 집중, 열린 PR/이슈 정합성 최종 검증
