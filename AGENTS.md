Last updated: 2026-12-26 | Base commit: 36a130c

# ValueRate AI — Agent Project Map

## 1. Project Overview
ValueRate AI는 Artificial Analysis 지능 인덱스 × OpenRouter 표준 라우팅 최저 실효 단가(1억 토큰 입력 · 캐시 97% · 입력:출력 100:1, 엔드포인트 할인 반영 · flex/priority 제외) 기준으로 AI 모델과 26개 벤더 구독 요금제를 비교·탐색하는 정적 웹 디렉토리입니다. 구독 요금제·스펙은 벤더 1차 공식 출처로 검증하고, 모델 API 단가는 OpenRouter 표준 라우팅 최저 실효 단가와 4단계 출처 등급(first-party-doc·multi-catalog·single-catalog·static-seed)으로 추적합니다. 신규 모델 편입, 가격 갱신, 단종, 요금제 변동을 자동 수집·검증하고 브리핑·리뷰 PR로 격리합니다.

핵심 스택: Astro 7(정적 사이트) + React Islands + Tailwind CSS 4, TypeScript + Zod 4, Node.js 스크립트, GitHub Actions, Cloudflare Pages. Zero-dependency 워크스페이스 `packages/sdk`가 CLI/SDK를 제공합니다.

## 2. Directory Map
- `.github/workflows/` — Actions: `daily-sync.yml`(매시간), `sync-pricing.yml`(일일 라우터/카탈로그), `deploy-cloudflare.yml`(main push), `pr-check.yml`(PR), `weekly-audit.yml`(월요일).
- `apps/web/` — 통합 Astro 7 정적 사이트 + React Islands (`src/`, `public/`, `astro.config.mjs`, 빌드 출력은 루트 `dist/`).
- `data/` — 검증된 JSON 데이터셋: `models.json`, `plans.json`, `briefings.json`, `task-presets.json`, `aliases.json`, `fx.json`, `changelog.json`, `source-fingerprints.json`, `unverified-quote-retries.json`.
- `evals/` — 에이전트 실패 사례 eval 데이터셋(`agent-failures.jsonl`, `scripts/eval-agent-failures.ts`·`tests/agent-eval-dataset.test.ts`로 검증).
- `packages/pricing-core/` — 순수 TypeScript 통합 계산 엔진 (`cost.ts`, `router.ts`, `pareto.ts`, `plans.ts`, `breakeven.ts`, `urlState.ts`).
- `packages/core/` — 공유 도메인 엔진 진입점 (`@value-rate/core`, `pricing-core` re-export).
- `packages/sdk/` — `@value-rate/sdk` 워크스페이스: zero-dependency SDK/CLI, 빌드 후 `dist/` 사용.
- `packages/mcp/` — `@value-rate/mcp` 워크스페이스: zero-dependency MCP 서버.
- `scripts/` — Node 빌드/동기화/감사/검증 스크립트(`sync.ts`, `sync-openrouter.ts`, `sync-catalogs.ts`, `validate-and-diff.ts`, `build-feeds.ts`, `audit.ts`, `validate-data.ts`, `check-tokens.ts`, `check-data-regressions.ts`, `gemini-client.ts`, `pretendard-subset.ts`).
- `shared/` — 앱/스크립트/SDK 공유 모듈: `schema.ts`, `types.ts`, `pricing.ts`, `optimizer.ts`, `calculator.ts`, `safe-fetch.ts`, `providers.ts`, `router-export.ts`.
- `tests/` — Node 테스트 스위트 + `helpers/astro-test-server.ts`(Playwright/Astro dev).

## 3. Core Entry Points
- Astro 정적 라우트: `src/pages/index.astro`, `plans.astro`, `models.astro`, `calculator.astro`, `compare.astro`, `briefings.astro`, `llms.txt.ts`, `rss.xml.ts`.
- Machine-readable API: `src/pages/api/v1/{models,plans,presets,briefings,rankings,router-policy,changes,openapi}.json.ts`.
- 빌드 통합: `astro.config.mjs`가 `scripts/pretendard-subset.ts`의 `pretendardSubsetIntegration()`을 등록.
- 데이터 파이프라인: `scripts/sync.ts`, `scripts/audit.ts`, `scripts/gemini-client.ts`.
- 검증 스크립트: `scripts/validate-data.ts`, `scripts/check-tokens.ts`, `scripts/check-data-regressions.ts`.
- SDK/CLI: `packages/sdk/src/index.ts`, `packages/sdk/src/cli.ts`, `packages/sdk/src/snapshot.ts`.

## 4. Commands
Root `package.json` scripts(전부 `npm run <script>`):
- 설치: `npm install`
- 개발/빌드/미리보기: `dev`, `build`, `preview`
- 타입체크: `check`(`tsc --noEmit`)
- 토큰 검사: `check:tokens`
- 데이터 검증: `validate:data`
- 에이전트 eval 데이터셋 실행: `eval`
- 동기화: `sync`, `sync:dry-run`
- 감사: `audit`, `audit:fix`
- 테스트: `test`(`astro sync && tsx --test tests/*.test.ts`)
- SDK 빌드: `build:sdk`(`npm --workspace @value-rate/sdk run build`)
워크스페이스 `packages/sdk` 자체 빌드는 `npm --workspace @value-rate/sdk run build`이며 `clean`+`tsc`+`scripts/postbuild.mjs` 순서입니다.

## 5. Do Not Scan / Do Not Edit
- 대용량/자동 생성: `node_modules/`, `.git/`, `dist/`, `.astro/`, `.wrangler/`, `packages/sdk/dist/`, `reports/sync-report.json`, `.sync-state/`, `artifacts/`.
- lockfile 등 자동 생성: `package-lock.json`은 임의 편집 금지(의존성 설치 후 동기화 커밋만 허용).
- 민감/환경: `.env`, `.env.*`, `.dev.vars`는 절대 읽거나 커밋하지 마세요.
- OS/IDE: `.vscode/`, `.idea/`, `.DS_Store`, `Thumbs.db`.

## 6. Key Conventions & Gotchas
- 데이터 레코드는 1차 공식 출처만 허용하며 `sourceUrls[]`와 `lastVerifiedAt`을 필수로 유지하고, 문서 미확인 수치는 `null`/`미공개`로 처리합니다.
- 통화 표기는 정수부와 `$`를 함께 표기해야 하며(`shared/schema.ts` `validateCurrencyProse`), 잘린 소수 표기는 검증 실패입니다.
- Off-Peak 단가가 적용될 때 `batchDiscountPercent`를 중복 적용하지 않습니다.
- `npm test`는 `dist/`가 없으면 일부 산출물 검사를 skip하므로, 테스트 전 `npm run build`를 먼저 실행하는 것이 안전합니다.
- Astro dev 테스트는 `tests/helpers/astro-test-server.ts` Lock으로 직렬화되며, Windows에서 Lock 대기는 300s/EPERM 재시도로 처리합니다.
- Windows에서는 npm/cmd 래퍼와 openssl 경로를 테스트 헬퍼가 자동 분기합니다.
- Git 작업 규칙: 원격 fetch 후 작업, task 파일만 Stage, Conventional Commits(한글)로 논리 단위 Commit, Push는 확인 없이 진행, Secrets/Ignored 파일 커밋 금지, `--force` Push 금지. 터미널은 Agent 내장 터미널만 사용하고 외부 콘솔 창을 생성하지 마세요.
