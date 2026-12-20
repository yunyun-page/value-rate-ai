# [value-rate-ai] Step 3 검수 리포트: 핵심 사용자 여정·기능·외부연동

- **최종 판정:** Conditional Go
- **실행 환경:** 로컬 `main` / `ef94d76` + Node.js + `tsx --test` + Playwright (`http://127.0.0.1:4321`) + 네트워크 `dry-run` 동기화
- **저장 파일:** `reports/value-rate-ai_step3_report.md`
- **요약:** (Blocker 0건, Major 2건, Minor 2건, Unverified 2건 — `validate:data`, 단위 테스트 40/40, 프로덕션 빌드, `sync:dry-run` 모두 종료 코드 0으로 통과했고 내부 링크 404 0건 및 핵심 사용자 여정 대부분이 정상 동작했다. 다만 `scripts/sync.ts`가 `--dry-run` 없이 호출 시 기본적으로 파일을 쓰는 점과 UI에 데이터 정체(stale) 경고 표시가 없는 점이 보완 대상이다.)

## 1. 실행 명령 및 결과 로그

| 명령어 | 종료 코드 | 요약 (Pass / Fail / Skip) | 비고 |
| :--- | :--- | :--- | :--- |
| `npm run check` (`tsc --noEmit`) | 0 | Pass | 타입 오류 0건 |
| `npm run validate:data` | 0 | Pass | `Plans=19, Models=51, Briefings=3, Presets=5` (Zod + 교차 참조 무결성 통과) |
| `npm test` (`tsx --test tests/*.test.ts`) | 0 | Pass (40 pass / 0 fail / 0 skip) | 12 suites, `duration_ms 473.417` |
| `npm run build` (`astro build`) | 0 | Pass | 6개 정적 페이지 빌드 완료 (`3.75s`) |
| `npm run sync:dry-run` | 0 | Pass | `changedCount: 0`, `failuresTotal: 0`, `requiresReview: false`, `priceConflictsCount: 4` |
| Playwright 내부 링크 검사 (전 6페이지) | 0 | Pass | `localBrokenLinks: []` (404 0건) |
| Playwright 여정: `/` 프리셋 탭 전환 | 0 | Pass | `homePresetSwitch.changed: true` |
| Playwright 여정: `/plans` 드로어 → `/compare` 딥링크 | 0 | Pass | `/compare?type=plans&ids=chatgpt-free` 이동 후 `선택됨 1 / 4` 확인 |
| Playwright 여정: `/calculator` 슬라이더 갱신 | 0 | Pass | `calculatorUpdate.changed: true` (일일 150회 변경 시 요약 배너 갱신) |
| Playwright 여정: `/models` 검색 0건 | 0 | Fail (부분) | `showsZeroCount: true`, `hasDedicatedEmptyMessage: false` (`S2-02`) |
| Playwright 여정: 모바일 내비(`375px`) | 0 | Pass | 열림·`Escape` 닫기·`<summary>` 포커스 복귀 모두 Pass |

> **참고 (`compareMaxFourCap`):** Playwright 자동화에서 `.vr-pill` 광범위 셀렉터가 선택됨(`선택됨:` 영역) 칩까지 매칭해 토글 해제가 발생했으며, 실제 상한 로직은 `src/components/CompareView.tsx:82-89` (`prev.length >= 4 ? prev : [...prev, id]`)에서 4개 상한을 강제한다. 전용 자동화 테스트 추가가 권고된다.

## 2. 발견된 기능·연동 결함

| ID | 심각도 | 여정/모듈 (라우팅·공유URL·알림·배치 등) | 위치 (파일:라인 또는 API 엔드포인트) | 재현 절차 및 근거 인용 | 권고 조치 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| S3-01 | Major | 배치 동기화 / stale 감지 | `src/layouts/BaseLayout.astro:191-193`, `src/components/PlansDirectory.tsx:201-206` | 마지막 검증 시각(`2026-12-19 00:00 UTC`)만 표시하며, 임계 시간(예: 48시간/7일) 초과 시 데이터 정체(stale) 경고 배지·fallback 안내 로직이 UI에 없음 | 빌드/런타임 기준 검증 시각 경과일을 비교해 임계치 초과 시 `caution` 배지 및 안내 문구 노출 |
| S3-02 | Major | 배치 안전 가드레일 | `scripts/sync.ts:2682-2684` | `scripts/audit.ts:355`는 기본 report-only(`--fix` 명시 opt-in)로 안전한 반면, `scripts/sync.ts`는 `--dry-run` 플래그 없이 실행하면 기본적으로 `data/*.json`을 직접 덮어씀. CI는 정상 분기하나 로컬 실수 실행 위험 존재 | `README.md` 및 CLI 안내에 쓰기 기본값 경고 명시, 또는 장기적으로 `--write` opt-in 검토 |
| S3-03 | Minor | 외부 연동 / 단가 충돌 | `npm run sync:dry-run` 출력 `priceConflicts` (`4건`) | `qwen3.8-flash`, `deepseek-deepseek-v4-pro`, `google-gemini-3.8-flash`, `deepseek-deepseek-v4-flash`에서 `models.dev`와 `litellm` 간 15%+ 단가 충돌 감지됨 | 주간 감사(`audit.ts`) 또는 수동 확인으로 1차 공식 단가 대조 후 정정 여부 판단 |
| S3-04 | Minor | 공유URL / 테스트 커버리지 | `src/components/CompareView.tsx:54-71`, `src/components/PlansDirectory.tsx:75-91` | `/plans?open=<id>`, `/compare?type=plans&ids=...`, 선택 변경 시 URL 쿼리 동기화(`history.replaceState`)가 없어 새로고침/공유 시 사용자가 방금 선택한 비교 조합이 유지되지 않음. 또한 프론트엔드 E2E 자동화 테스트(`tests/`에 UI 테스트 부재) | 비교 선택 시 URL 쿼리 반영 검토 및 Playwright E2E 스모크 테스트를 `npm test:e2e`로 정식 편입 |

## 3. 테스트 커버리지 공백·Unverified 및 Step 4 인계 사항

- **Unverified-1 (`npm run audit` 실실행 제외):** `reports/audit-report.json`이 `.gitignore` 대상이 아니므로 읽기 전용 검수 경계 유지를 위해 실행하지 않고, `scripts/audit.ts` 코드 및 `tests/audit.test.ts` 통과(Pass)로 갈음함.
- **Unverified-2 (Gemini API 실호출 키 미설정 환경):** 로컬 환경에는 `GEMINI_API_KEY`가 없어 `sync:dry-run`에서 LLM 추출/요약/최종 검수는 생략됨. 단, 직전 CI 실행(`50614946652`, `50615927071`)에서 실호출 동작이 확인됨.
- **Unverified-3 (인증/RBAC):** 본 서비스는 사용자 로그인·결제·관리자 API가 없는 100% 정적 사이트(`output: 'static'`)로 RBAC 해당 없음.
- **Step 4 인계 사항:**
  - 의존성 보안 취약점(`npm audit`), 정적 보안 스캔, 운영 보안 헤더/CSP 실측
  - `dist/` 번들 크기 및 운영 CWV(LCP/CLS/전송량), SEO(`robots.txt`, `sitemap.xml`, `canonical`, OG, soft-404) 점검
  - 외부 CDN(`fonts.googleapis.com`, `cdn.jsdelivr.net`, `yunyun.page`) 및 Cloudflare 프록시 자동 주입 스크립트 영향도 평가
