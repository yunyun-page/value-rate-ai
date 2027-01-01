# ValueRate AI
Last updated: 2026-12-31

AI 모델의 **지능 대비 공급 단가(가성비)**와 **구독 요금제**를 1차 공식 출처 기준으로 비교·탐색하는 정적 웹 디렉토리입니다.
Artificial Analysis Intelligence Index와 OpenRouter 표준 라우팅 최저 실효 단가(1억 토큰 입력 · 캐시 97% · 입력:출력 100:1 기준, 엔드포인트 할인 반영 · flex/priority 제외)를 기본 축으로, 작업 유형별 모델 리더보드·구독 요금제 원장·손익분기 계산기·라우팅 최적화를 제공합니다.
모든 단가는 4단계 출처 등급(`first-party-doc`·`multi-catalog`·`single-catalog`·`static-seed`)으로 추적되고, 모델 편입·가격 갱신·단종·요금제 변동은 자동 수집·검증·격리 PR로 운영됩니다.

핵심 기능:

- **작업별 모델 가성비 리더보드** — 작업 프리셋 7종, AA Intelligence Index·실측 작업당 비용·소요시간 기반 가성비 산식(`Score³/(√Cost·Time⁰·²⁵)` ↔ `Score²/√Cost` 전환), 파레토 최적 표시
- **구독 요금제 원장** — 월간/연간 환산액, 쿼터 유형·쿼터 창·초과 정책·포함 모델 비교와 상세 드로어
- **구독 vs API 손익분기 계산기·라우팅 최적화** — 작업 부하별 최적 모델·플랜 조합과 라우팅 정책(OpenRouter·LiteLLM 등 게이트웨이 export)
- **모델 카탈로그·상세 페이지** — 입력/캐시/출력 단가, Off-Peak 단가, 컨텍스트·벤치마크·출처 등급·가격 이력
- **신뢰성 피드** — 공개 정정 로그(`/corrections`), 변경 이력, 브리핑(`/briefings`), machine-readable `/api/v1/*.json`·CSV·`/llms.txt`·OpenAPI
- **자동 운영** — 매시간 동기화, 일일 가격 동기화, 주간 감사, PR 검증·자동 머지, Cloudflare Pages 배포
- **패키지** — zero-dependency `@value-rate/sdk`(CLI `value-rate`), `@value-rate/mcp`(MCP 서버), `@value-rate/pricing-core`·`@value-rate/core` 계산 엔진

## 기술 스택

| 영역 | 구성 |
|---|---|
| 프론트엔드 | Astro 7 정적 사이트 + React Islands + Tailwind CSS 4 (`apps/web`) |
| 언어·검증 | TypeScript + Zod 4 (`shared/schema.ts`) |
| 계산 엔진 | 순수 TS 워크스페이스 (`packages/pricing-core`, `packages/core`) |
| 수집·검증 | Node.js 내장 fetch + `@google/genai` Structured Output(선택) + Playwright(선택) |
| 패키지 | `@value-rate/sdk`·`@value-rate/mcp` (zero-dependency) |
| 자동 운영·배포 | GitHub Actions + Dependabot + Cloudflare Pages |

## 준비 및 설치

- Node.js 22 (GitHub Actions 기준), npm
- `npm install`
- 선택 환경 변수(실제 값 없음): `GEMINI_API_KEY`, `GEMINI_MODELS_MID`, `GEMINI_MODELS_FL`, `ARTIFICIAL_ANALYSIS_API_KEY`
  - 벤치마크 보조 소스: `ARENA_LEADERBOARD_URL`, `LIVEBENCH_TABLE_URL`, `SWEBENCH_LEADERBOARD_URL`
- Cloudflare Pages 배포용 GitHub Secret/Var: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`
- npm 패키지 배포(선택): `NPM_TOKEN`

`GEMINI_API_KEY` 없이 변경 데이터가 있으면 동기화가 fail-closed로 리뷰 PR 전환되므로 dry-run으로 먼저 확인하세요.

## 명령어

```bash
# 설치·개발·빌드
npm install
npm run dev                 # 개발 서버 (astro dev --root apps/web)
npm run build               # 정적 빌드 (루트 dist/)
npm run preview             # 빌드 미리보기

# 검증
npm run validate:data       # Zod 스키마 + 참조 무결성 검증
npm run validate:diff       # 데이터 회귀 diff 검증
npm run check               # tsc --noEmit
npm run check:tokens        # 디자인 토큰 검사
npm run check:perf          # 성능 예산 검사
npm test                    # 단위 테스트 (astro sync + tsx --test)
npm run test:core           # pricing-core 테스트
npm run test:coverage       # 커버리지 포함 테스트
npm run eval                # 에이전트 실패 eval 데이터셋 실행

# 동기화·감사
npm run sync                # 전체 1차 출처 동기화
npm run sync:dry-run        # 네트워크 수집 dry-run
npm run sync:openrouter     # OpenRouter 표준 라우팅 최저 실효 단가 동기화
npm run sync:aa             # Artificial Analysis 지능·작업 비용 동기화
npm run sync:plans          # 구독 요금제 수집
npm run sync:catalogs       # 카탈로그 수집
npm run audit               # 주간 감사
npm run audit:fix           # 감사 정정 적용

# 문서·패키지
npm run docs:render         # README 데이터 현황 블록 재생성
npm run build:feeds         # 공개 피드 산출물 생성
npm run build:pricing-core  # @value-rate/pricing-core 빌드
npm run build:core          # @value-rate/core 빌드
npm run build:sdk           # @value-rate/sdk 빌드
npm run build:mcp           # @value-rate/mcp 빌드
```

`npm test`는 `astro sync --root apps/web && tsx --test tests/*.test.ts packages/pricing-core/tests/*.test.ts`이며, `dist/`가 없으면 일부 산출물 검사를 skip합니다.

## 프로젝트 구조

- `apps/web/` — 통합 Astro 7 정적 사이트 + React Islands (`src/`, `public/`, `astro.config.mjs`; 빌드 출력은 루트 `dist/`)
  - `src/pages/` — `/`, `/plans`, `/plans/[id]`, `/models`, `/models/[id]`, `/calculator`, `/compare`, `/compare/[pair]`, `/briefings`, `/corrections`, `/trust`, `/en`, `/api/v1/*.json`·CSV, `/llms.txt`, `/rss.xml`
  - `src/components/`, `src/views/`, `src/engine/`, `src/hooks/`, `src/lib/` — Islands·리더보드·플랜·계산기·최적화·URL 상태·machine-readable
- `data/` — 검증된 JSON 데이터셋: `models.json`, `plans.json`, `briefings.json`, `task-presets.json`, `aliases.json`, `fx.json`, `changelog.json`, `corrections.json`, `source-fingerprints.json`, `unverified-quote-retries.json`
- `shared/` — 공유 스키마·타입·단가(`pricing.ts`)·최적화(`optimizer.ts`)·계산기·안전 fetch·증거 검증·provenance
- `scripts/` — 동기화(`sync.ts`, `sync/` 스테이지 모듈, `sync-openrouter.ts`, `sync-artificial-analysis.ts`, `sync-plans.ts`, `sync-catalogs.ts`), 감사(`audit.ts`), 검증·빌드 통합(`validate-data.ts`, `render-docs.ts`, `build-feeds.ts`, `check-tokens.ts`, `check-perf-budget.ts`, `eval-agent-failures.ts`)
- `packages/pricing-core/` — 순수 TS 계산 엔진 (`cost`, `router`, `pareto`, `plans`, `breakeven`, `urlState`)
- `packages/core/` — 공유 도메인 엔진 진입점 (`@value-rate/core`, `pricing-core` re-export)
- `packages/sdk/` — zero-dependency SDK/CLI (`@value-rate/sdk`, `value-rate` 명령)
- `packages/mcp/` — zero-dependency MCP 서버 (`@value-rate/mcp`, `value-rate-mcp`)
- `tests/` — Node 테스트 스위트 + Astro/Playwright·접근성·레이아웃·API·보안 회귀 테스트
- `evals/` — 에이전트 실패 사례 eval 데이터셋(`agent-failures.jsonl`)
- `docs/` — `PLANNING.md`(기획 의도), `benchmark-report/`(벤치마킹 리포트)
- `design-system/valuerate-ai/MASTER.md` — 디자인 토큰·컴포넌트·접근성 요약(SoT는 `apps/web/src/styles/global.css`)
- `.github/workflows/` — CI/CD·자동 머지·동기화·감사·패키지 배포

## 데이터 현황

<!-- BEGIN GENERATED: DATASET_STATS -->
| 데이터 | 수 | 비고 |
|---|---:|---|
| 모델 | 58 | 활성 56 · 주의 2 · 단종 0 |
| 구독 플랜 | 88 | 무료 18 · 구조화 쿼터 창 보유 6 |
| 작업 프리셋 | 7 | coding, summarize, reasoning, chat, audio-transcription, image-generation, video-generation |
| 브리핑 | 17 | 최신 2026-12-31 |
| 공개 정정 | 0 | 미해결 0 |
| 단가 출처 | 1차 문서 4 · 복수 카탈로그 1 · 단일 카탈로그 47 · 정적 시드 6 | 전체 58 |
| 신모델 반영 리드타임 중앙값 | 253.2시간 | firstSeenAt 기록 모델 기준 |
<!-- END GENERATED: DATASET_STATS -->

> 이 블록은 `npm run docs:render`로 자동 갱신됩니다. 수동 편집하지 마세요.

## 가성비 계산 기준

- **작업당 비용**: 작업 프리셋별 토큰 가정 × 모델 단가(입력·캐시·출력). 기본 비교 워크로드는 `1억 토큰 입력 · 캐시 97% · 입력:출력 100:1`.
- **입력:출력 100:1 근거**: AA Coding Agents 데이터(128개 설정)의 입력:출력 비율 중앙값 약 110:1을 비교용 표준으로 반올림.
- **지능 점수**: Artificial Analysis Intelligence Index(모델별 Effort 수준별 실측 작업당 비용·소요시간 포함).
- **가성비 지수**: 기본 `Score³ / (√Cost · Time^0.25)`, 토글로 `Score² / √Cost`. 지능·단가가 `null`인 모델은 기본 순위에서 제외하고 토글로 노출.
- **단가 출처 등급**: `first-party-doc`(1차 공식 문서) · `multi-catalog`(복수 카탈로그 일치) · `single-catalog`(단일 카탈로그) · `static-seed`(정적 시드). 출처가 없거나 문서에서 확인되지 않은 값은 `null`/`미공개`.
- Off-Peak 단가 적용 시 배치 할인(`batchDiscountPercent`)을 중복 적용하지 않습니다.

자세한 산식 변천과 의사결정 이력은 [`docs/PLANNING.md`](docs/PLANNING.md)를 참조하세요.

## 자동화 및 운영

- `.github/workflows/daily-sync.yml` — 매시간(`0 * * * *`) 1차 출처 동기화. 이상치 감지 시 `[ANOMALY]` 리뷰 PR 생성, 정상 변경은 임시 브랜치 PR → 자동 머지.
- `.github/workflows/sync-pricing.yml` — 일일 OpenRouter 공급 단가·카탈로그 동기화.
- `.github/workflows/weekly-audit.yml` — 주간 공식 문서 감사·정정.
- `.github/workflows/pr-check.yml` — PR 검증(데이터·타입·테스트 4샤드·빌드·성능 예산).
- `.github/workflows/auto-merge.yml` — 검증 통과한 non-draft PR을 squash merge(auto-merge).
- `.github/workflows/deploy-cloudflare.yml` — `main` push·수동 실행 시 검증 후 배포.
- `.github/workflows/publish-packages.yml` — `v*` 태그·수동 실행 시 npm 패키지 배포(`NPM_TOKEN` 없으면 skip).

## 배포

`main` push 시 `.github/workflows/deploy-cloudflare.yml`이 검증·테스트·빌드 후 Cloudflare Pages 프로젝트 `valuerate-ai`(`main`)에 배포합니다. 일일 동기화 봇 커밋은 `workflow_dispatch`로 이 배포를 명시 트리거합니다.

- 배포 URL: https://valuerate-ai.yunyun.page
- 레거시 경로 `/hubs`, `/hubs/*`는 `apps/web/public/_redirects`에서 `/plans` 301 리다이렉트합니다.
- 새 배포 감지 시 `/version.json` 비교로 클라이언트가 자동 강제 리로드합니다(`HTML` 재검증 캐시 정책과 함께 동작).
