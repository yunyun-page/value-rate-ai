# [value-rate-ai] Step 5 검수 리포트: 배포 전 최종 점검 (Pre-Flight)

- **최종 배포 판정:** Conditional Go
- **대상 릴리즈:** `yunyun-page/value-rate-ai` `main` / `ef94d76`
- **저장 파일:** `reports/value-rate-ai_step5_report.md`
- **요약:** (Blocker 0건, Major 4건, Minor 3건, Unverified 2건 — 클린 타입체크·데이터 검증·단위 테스트 40/40·정적 빌드·최근 배포/동기화 CI 20건 모두 성공(`success`)이며, 시크릿 키(`CLOUDFLARE_API_TOKEN`, `GEMINI_API_KEY`)와 `wrangler.toml` 프로젝트명(`valuerate-ai`)이 일치하고 모든 job에 명시적 `timeout-minutes`가 설정되어 있다. 다만 정각 cron 집중(`0 * * * *`, `0 2 * * 1`), `.env.example` 부재, 열린 알림 이슈 #23/주간 감사 PR #18 미정리, 데이터 정체 감지·롤백 런북 미비가 보완 대상이다.)

## 1. 빌드·CI 실행 이력 및 시크릿 키 점검 결과

| 항목 | 실행 명령 / Run ID | 결과 | 비고 (annotation·키 존재 여부만 기재, 값 금지) |
| :--- | :--- | :--- | :--- |
| Lint / Typecheck / Build | `npm run check`, `npm run validate:data`, `npm test`, `npm run build` | Pass | 전 항목 종료 코드 0 (`40/40 pass`, 6페이지 빌드 완료, 별도 lint 스크립트는 `package.json`에 없음) |
| 최근 Scheduled / Deploy CI | `50618337823`(Deploy push), `50617012020`(Deploy push), `50615927071`(Hourly Sync dispatch), `50614946652`(Hourly Sync dispatch), `50579900395`(Hourly Sync schedule), `49340353608`(Weekly Audit schedule) | Pass | 최근 20개 run 중 실패 0건, 모두 `conclusion: "success"` |
| 시크릿 키 / 변수 / Pages 바인딩 | `gh secret list`, `gh variable list`, `wrangler.toml` | Pass | Secrets: `CLOUDFLARE_API_TOKEN`, `GEMINI_API_KEY` 존재 확인(평문 미출력). Vars: `CLOUDFLARE_ACCOUNT_ID` 존재. `wrangler.toml` `name = "valuerate-ai"`와 `deploy-cloudflare.yml:64` `--project-name=valuerate-ai` 일치. 선택 키 `ARTIFICIAL_ANALYSIS_API_KEY`, `GROQ_API_KEY`, `CEREBRAS_API_KEY`는 미설정(아래 `S5-06` 참조) |

## 2. 발견된 배포·CI·인프라 리스크

| ID | 심각도 | 영역 (org이전/시크릿/KV/cron/DB/롤백/모니터링) | 위치 (파일:라인 또는 Run ID) | 근거 인용 | 배포 전 필수 조치 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| S5-01 | Major | cron | `.github/workflows/daily-sync.yml:6`, `.github/workflows/weekly-audit.yml:10` | `cron: '0 * * * *'` 및 `cron: '0 2 * * 1'` — 정각(00분) 집중으로 GitHub Actions 플랫폼 부하 시 15분+ 지연 가능 | 비정각 오프셋 분(예: `17 * * * *`, `23 2 * * 1`)으로 분산 |
| S5-02 | Major | 모니터링 / stale 감지 | `.github/workflows/daily-sync.yml:124-136`, GitHub Issue #23 | 실패 시 이슈 생성 로직은 있으나, 성공 후 장기간(예: 48h+) 데이터 미갱신·60일 비활성 자동 비활성화를 감지하는 별도 헬스체크/stale 감시 없음. 과거 실패 이슈 #23(`[Sync Alert] 일일 동기화 실패 2026-12-15`)이 열린 상태로 잔존 | stale 감지(타임스탬프 체크) 및 이슈 #23 확인·종료 |
| S5-03 | Major | 롤백 / 런북 | `README.md` | Cloudflare Pages 롤백 절차, 직전 안정 커밋 복구 런북, 헬스체크 엔드포인트(`/health` 또는 정적 `/status.json`) 안내 부재 | `README.md` 또는 `docs/operations.md`에 롤백 명령/절차 문서화 |
| S5-04 | Major | 환경 변수 | 저장소 루트 `.env.example` (미존재) | `Test-Path .env.example` → `False`. `scripts/`가 참조하는 환경변수(`GEMINI_API_KEY`, `GEMINI_MODELS_MID`, `GEMINI_MODELS_FL`, `ARTIFICIAL_ANALYSIS_API_KEY`) 목록은 `README.md:100-107`에만 존재 | `.env.example` 템플릿 파일 추가 |
| S5-05 | Minor | PR / 거버넌스 | GitHub open PRs (`#18`, `#7`, `#19`~`#22`) | 봇 PR #18(`bot/weekly-audit-fixes`, 2026-12-14)과 Dependabot PR 5건(2026-12-09~15)이 장기 미병합 상태 | #18 충돌/유효성 확인 후 정리, 보안 패치 관련 Dependabot PR 우선 검토 |
| S5-06 | Minor | 시크릿 / 워크플로우 | `.github/workflows/weekly-audit.yml:32-33` | `GROQ_API_KEY`, `CEREBRAS_API_KEY`가 `env:`에 선언되어 있으나 `scripts/` 내 어디에서도 참조되지 않는 레거시 변수 | 미사용 env 라인 제거 |
| S5-07 | Minor | CI / cron 네이밍 | `.github/workflows/daily-sync.yml:1,11,21,51-52,81,133-134` | 파일명·concurrency group·이슈 제목에 `daily-sync` / "일일 동기화" 표기가 혼재. 실제 워크플로우명은 `Hourly Sync` | 향후 정비 시 네이밍 통일 |

> **참고 (Cloudflare KV & org 이전):** 본 프로젝트는 Workers KV·D1·DB 마이그레이션을 사용하지 않는 순수 정적 Cloudflare Pages 프로젝트이므로 KV 쓰기 한도 초과 및 파괴적 DB 마이그레이션 위험은 해당 없음(`N/A`). 저장소·코드 전반에 구 org/repo 하드코딩 잔존 참조는 발견되지 않음. `timeout-minutes`는 3개 워크플로우 모두 명시 설정됨(`daily-sync`: 20분, `deploy-cloudflare`: 15분, `weekly-audit`: 15분). 최소 권한(`deploy-cloudflare`: `contents: read`) 적용 확인.

## 3. 운영자 수동 확인 항목 (Human-in-the-Loop) 및 Step 6 인계 사항

- **운영자 수동 확인 항목:**
  - Cloudflare 대시보드에서 `CLOUDFLARE_API_TOKEN`의 만료일 및 최소 권한(`Account · Cloudflare Pages · Edit`) 확인
  - GitHub Repository Settings → Actions의 `workflow_dispatch` 및 봇 PR 생성 허용 정책 유지 확인
  - 열린 `[Sync Alert]` 이슈 #23과 PR #18(`bot/weekly-audit-fixes`) 수동 종료/병합 판단
- **Step 6 인계 사항:**
  - 운영 URL(`https://valuerate-ai.yunyun.page`) 전 라우트 HTTP 응답, HTTPS 강제, 레거시 301, Cloudflare 주입 스크립트, 콘솔 에러 및 동기화 타임스탬프 실측 검증
