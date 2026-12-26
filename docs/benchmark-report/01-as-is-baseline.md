# Phase 1. 현재 프로젝트 정밀 진단 (As-Is Baseline)

- 조사 대상: `C:\Users\qqeew\Projects\value-rate-ai`
- 기준 커밋: `ef216f9` (`docs: 루트 AGENTS.md 추가 및 README 최신 코드 기준 갱신`, 2026-12-26)
- 직전 주요 커밋: `36a130c` `perf(compare): inline default items and picker index with lazy catalog fetch`, `3e7857b` `feat(compare): wire active preset scoring and add missing pricing rows`, `b9445fc` `perf(models): inline initial 20 models and lazy-fetch full catalog JSON`, `2388001` `perf(calculator): share one JSON catalog script between calculator islands`
- Git 상태: `main` = `origin/main`(ahead/behind 없음), 작업 트리 클린, `git fetch` 완료
- 기준 시각: 2026-12-26 (UTC)
- 코드 스캔 범위: `src/`, `shared/`, `scripts/`, `packages/sdk/src/`, `data/`, `tests/`, `.github/workflows/`, 루트 설정 파일(`package.json`, `astro.config.mjs`, `wrangler.toml`, `public/_headers`, `public/_redirects`, `README.md`). `node_modules/`, `.git/`, `dist/`는 소스 편집 대상이 아니며, `dist/`는 산출물 크기 측정에만 사용했다.
- 규모: `src/`·`shared/`·`scripts/`·`packages/sdk/src/` 합계 **77개 파일, 34,525줄**(줄 수는 파일당 `\r?\n` 분할 기준).

---

## 1. 제품 정의 및 실제 기능 인벤토리

### 1.1 제품 정의 (README.md:1-15, AGENTS.md 기반)

- AI 모델의 **작업 1회당 가성비(Cost per Task)** 와 **구독 요금제**를 **1차 공식 출처(1st-Party)만**으로 비교·탐색하는 **정적 웹 디렉토리**.
- 데이터 파이프라인이 신규 모델 편입, 가격 갱신, 단종, 요금제 변동을 자동 수집·검증하고, 변동 감지 시 브리핑·리뷰 PR로 격리.
- 배포 URL: `https://valuerate-ai.yunyun.page` (README.md:67, `astro.config.mjs` `site`). Cloudflare Pages 프로젝트 `valuerate-ai` (`wrangler.toml`), GitHub Actions Direct Upload.

### 1.2 라우트 및 페이지 인벤토리

`src/pages/` 기준 실제 정적 라우트:

| 라우트 | 파일 | 렌더링/Island | 실제 기능 |
|---|---|---|---|
| `/` | `src/pages/index.astro` | `TaskCostLeaderboard` (`client:load`) | 작업 프리셋별 가성비 리더보드(상위 8개 표시, 최대 30개 확장), 티어 필터, 정렬(가성비/성능/비용), Off-Peak 토글, "점수 확정" 필터, Pareto 배지, 1위 스포트라이트, 구독 vs API 빠른 판정 카드(월 300회·코딩 프리셋, $20 대표 플랜 기준), 최근 브리핑 2건 |
| `/models` | `src/pages/models.astro` | `ModelsCatalog` (`client:load`) | 모델 카탈로그(초기 20개 인라인 + 전체 카탈로그 `/api/v1/models.json` 지연 로드), 단가 출처 티어 배지(`1차 문서 검증/복수 카탈로그 교차/단일 카탈로그/정적 시드`), 검색·필터·페이지네이션(데스크톱 20/모바일 12), 모델 상세 서랍/확장 |
| `/plans` | `src/pages/plans.astro` | `PlansDirectory` (`client:load`) | 구독 플랜 디렉토리(활성/무료/가격대 KPI, 검색·필터, `PlanDetailDrawer` 상세 서랍) |
| `/calculator` | `src/pages/calculator.astro` | `WorkloadOptimizer` (`client:load`) + `SubscriptionBreakeven` (`client:visible`) | ① 제약 최적화 솔버(토큰 비율·품질 하한·월 예산·제공자 허용/차단·출처 티어 하한·추론 모델 제외), 2-티어 라우팅 절감 시뮬레이션, 라우터 정책 내보내기(LiteLLM/OpenRouter/Portkey/ValueRate JSON), 포트폴리오 최적화 패널 ② 구독 vs API 손익분기 계산기(월간/연간 결제, 크레딧 한도·초과 과금 반영) |
| `/compare` | `src/pages/compare.astro` | `CompareView` (`client:load`) | 최대 4개 플랜/모델 나란히 비교, URL 상태 동기화(`url-state.ts`), 기본 선택 모델·플랜 프리필, 카탈로그 지연 fetch(`compare-loader.ts`), 프리셋별 점수 |
| `/briefings` | `src/pages/briefings.astro` | 정적 Astro (JS 없음) | 브리핑 로그 카드(severity, type, `via tier1-api/tier2-llm-doc/seed-audit`, 전후 지표 델타, 관련 플랜/모델 링크, 1차 출처 URL) |
| `/api/v1/models.json` | `src/pages/api/v1/models.json.ts` | 정적 JSON | 모델 데이터셋 + 산출 비용·점수 (69.4KB) |
| `/api/v1/plans.json` | `src/pages/api/v1/plans.json.ts` | 정적 JSON | 플랜 데이터셋 |
| `/api/v1/presets.json` | `src/pages/api/v1/presets.json.ts` | 정적 JSON | 작업 프리셋 |
| `/api/v1/briefings.json` | `src/pages/api/v1/briefings.json.ts` | 정적 JSON | 브리핑 |
| `/api/v1/rankings.json` | `src/pages/api/v1/rankings.json.ts` | 정적 JSON | 프리셋별 랭킹/파레토 (147.0KB) |
| `/api/v1/router-policy.json` | `src/pages/api/v1/router-policy.json.ts` | 정적 JSON | 라우팅 정책 기본 산출물 (210.8KB) |
| `/api/v1/changes.json` | `src/pages/api/v1/changes.json.ts` | 정적 JSON | 구조화 변경 이벤트 |
| `/api/v1/openapi.json` | `src/pages/api/v1/openapi.json.ts` | 정적 JSON | OpenAPI 3.1 명세 (40.4KB) |
| `/llms.txt` | `src/pages/llms.txt.ts` | 정적 text | AI 크롤러/에이전트용 사이트 요약 |
| `/rss.xml` | `src/pages/rss.xml.ts` | 정적 XML | 브리핑 RSS |

`src/lib/machine-readable.ts`(1,642줄)가 API 응답 Zod 스키마·엔지 산출(비용, 파레토, 최적화, 라우팅 정책)을 담당한다. 모든 API 응답은 `{ schemaVersion, generatedAt, latestVerifiedAt, data }` 봉투(`createApiEnvelopeSchema`, `API_SCHEMA_VERSION='1.0.0'`)로 감싼다.

### 1.3 데이터셋 실제 현황 (2026-12-26 시점 `data/*.json` 파싱 결과)

| 데이터셋 | 파일 크기 | 레코드 수 | 상태/분포 |
|---|---:|---:|---|
| `data/models.json` | 86.3KB | 54 | active 52, caution 2, retired 0 |
| `data/plans.json` | 16.4KB | 19 | active 19, caution 0, retired 0 |
| `data/briefings.json` | 13.7KB | 12 | `new-model` 5, `quota-change` 5, `price-increase` 1, `price-drop` 1 |
| `data/task-presets.json` | 3.1KB | 7 | `coding`, `summarize`, `reasoning`, `chat`, `audio-transcription(10분)`, `image-generation(4장)`, `video-generation(10초)` |
| `data/source-fingerprints.json` | 7.4KB | (해시 지문 저장소) | 동기화 중복/변경 감지용 |
| `data/unverified-quote-retries.json` | 1.2KB | (재시도 큐) | 미검증 인용 재시도 상태 |

세부 분포(모델 54건):

- 단가 출처 티어(`pricingProvenance.tier`): `first-party-doc` 22, `multi-catalog` 15, `single-catalog` 9, `static-seed` 8. 즉 전체의 59.3%(32/54)만 1차 문서 또는 복수 카탈로그 교차 검증, 40.7%(22/54)는 단일 카탈로그/정적 시드.
- 모달리티: text 50, audio 2, image 1, video 1.
- 제공자: OpenAI 13, Google DeepMind 9, Anthropic 8, Meta AI 6, Qwen 4, Z.ai 3, DeepSeek 3, Mistral AI 3, Cohere 2, MiniMax 1, Moonshot AI 1, xAI 1.
- `lastVerifiedAt` 범위: 모델 `2026-12-21T04:28:43Z` ~ `2026-12-23T09:00:00Z`, 플랜 전건 `2026-12-23T05:07:05Z`.
- 플랜 19건: `monthlyCreditAllowanceUsd` 보유 5건, `quotaType` 분포 `rolling-window` 10, `credits` 7, `unlimited` 1, `undisclosed` 1.

### 1.4 핵심 계산·도메인 로직 (실제 구현 근거)

1. **작업당 비용(`shared/pricing.ts`)**
   - `resolveTaskCost()`: 멀티턴(`turnsPerRun`), 턴별 컨텍스트 증가(`contextGrowthPerTurn`), 캐시 쓰기(`cacheWriteTokens`), 추론 토큰 배수(`reasoningTokenMultiplier`), 장문 컨텍스트 할증(`longContextThreshold` 초과 시 `longContext*` 단가), Off-Peak 단가(`pricingWindow='off-peak'`), 배치 할인(`executionMode='batch'`)을 계산.
   - 미공개 단가 원칙: 공식 단가가 하나라도 `null`이면 `costPerTask=null`; 장문/캐시 쓰기 초과 단가가 없으면 임의 추정 대신 기본 단가로 하한 계산 + `longContextRatesUndisclosed`/`cacheWriteRatesUndisclosed=true` 플래그.
   - Off-Peak과 배치 할인은 공식 문서에서 중복 적용이 확인되지 않아 **중첩하지 않음**(`if (!appliedOffPeak && executionMode==='batch')`, pricing.ts:375-382).
   - 비텍스트 모달리티는 `nativePricing.unit`(`per_audio_minute`, `per_image`, `per_video_second`)로만 계산.
   - 자격 제약: `checkModelTokenLimits()`가 컨텍스트 윈도우/최대 출력 초과 여부를 판정(`exceedsContextWindow`, `exceedsMaxOutput`).
2. **종합 가성비 점수(`computeValueRateScore`, pricing.ts:686-701)**
   - 성능 점수(프리셋별 벤치마크: coding → reasoning → general 폴백) 65% × 비용 효율 점수 35%의 **가중 기하평균**.
   - 비용 효율 점수는 `effectiveRatePer1M = costPerTask / totalTokens * 1,000,000`을 로그 스케일 환산($0.05/1M 이하 100점, 10배마다 -30점).
   - 파레토 최적 판정: `markParetoOptimal()`(비용 ≤, 성능 ≥, 하나는 엄격).
3. **손익분기(`shared/calculator.ts`)**
   - `breakevenForPlan()`: 월/연간 결제(`resolvePlanBaseMonthlyPrice`, 연간가 미공개 시 추측 없이 월간가 폴백 + `annualPriceUndisclosed`), 포함 모델 여부, 월 크레딧 한도(`monthlyCreditAllowanceUsd`), 초과 정책(`topup-credits` × `overageCreditMultiplier`, `payg-api`, `hard-cap`, `slow-queue`, `unknown`), 한도 소진 시점(`capExhaustionRunsPerMonth`), 9종 `quotaWarningType`, `costVerdict`(`api-cheaper`/`subscription-cheaper`/`cost-parity` ±$0.005/`undisclosed`).
   - `comparePortfolioAgainstPlans()`: 여러 워크로드 포트폴리오 대비 플랜 커버리지·미커버 API 비용·실질 월비용 비교.
4. **제약 최적화(`shared/optimizer.ts`, 2,139줄)**
   - `solveWorkload()`(단일/2-티어 모드), `evaluateTwoTierRouting()`, `PortfolioWorkloadAllocation`/포트폴리오 솔버, 거버넌스 제약(`minProvenanceTier`, `allowedProviders`, `blockedProviders`, `excludeReasoningModels`, `requireDistinctFallbackProvider`), `ExclusionReason`/`InfeasibilityDiagnostic`로 제외·불가 사유 노출.
5. **라우터 정책 내보내기(`shared/router-export.ts`, 434줄)**
   - `serializeLiteLlmYaml`, `serializeOpenRouterJson`, `serializePortkeyJson`, `serializeValueRateJson`. 컴포넌트에 "OpenRouter는 가중 트래픽 분할 미지원, `fallback`만 지원" 고지(`WorkloadOptimizer.tsx:2482`).
6. **Zod 스키마(`shared/schema.ts`, 913줄)**
   - 1차 공식 도메인 화이트리스트(`FIRST_PARTY_DOMAINS`, 60여 개 호스트) + 2차 도메인 차단(`BLOCKED_SECOND_PARTY_DOMAINS`), HTTPS 강제.
   - 잘린 통화 표기 탐지(`ORPHANED_DECIMAL_CURRENCY_RE`, `validateCurrencyProse`), `:free` 모델 유료 단가 금지, Off-Peak ≤ 기본 단가 및 할인율 ±1%p 일치 검증, 장문 할증 기준-단가 동반 검증, 모달리티-네이티브 단위 일치 검증, 미공개 단가는 `static-seed` 티어만 허용.
7. **증거·감사·동기화 안전장치**
   - `shared/evidence.ts`: 인용문 정규화(NFKC/소문자/공백·콤마) 및 토큰 겹침 기반 근거 검증(`verifyEvidenceQuote`, `createEvidenceQuoteVerifier`).
   - `shared/safe-fetch.ts`: `redirect:'manual'` 수동 리다이렉트 루프, HTTPS 강제, loopback/사설/링크로컬/메타데이터 호스트·IP 차단, 호스트 정책(`createExactOriginPolicy`, `createDomainHostPolicy`).
   - `shared/doc-extraction.ts`: 모델/플랜 문서 추출 스키마·프롬프트·필드 비교(`isPriceEqual` 등), 가격 충돌 필드(`PRICING_CONFLICT_FIELDS`).
   - `shared/drift.ts`: 가격 변동률 계산(`computeSignedPercentDelta`, `computeMagnitudePercentDelta`), 프리셋 파레토 리더 변동(`computePresetParetoLeader`), 임계치 정책 평가(`evaluateDriftPolicy`).
   - `shared/audit-registry.ts`: 제공자/벤더 alias → 감사 URL 레지스트리(`MODEL_AUDIT_REGISTRY`, `PLAN_AUDIT_REGISTRY`) 및 커버리지 검증.
   - `shared/ownership.ts`: 벤더 호스트 소유권 판정(집계 허브 도메인은 소유권 부여 금지).
8. **수집·감사 스크립트**
   - `scripts/sync.ts`(6,504줄): Tier1 공식 API(Artificial Analysis `https://artificialanalysis.ai/api/v2/language/models`, Epoch AI `https://epoch.ai/data/benchmark_data.zip`, SWE-bench, LiveBench, LMArena, models.dev `api.json`, OpenRouter `api/v1/models`, LiteLLM `model_prices_and_context_window.json`, Vercel AI Gateway, pydantic `genai-prices`) + Tier2 제조사 공식 문서 Gemini 구조화 추출. `scripts/concurrency.ts`(HTTP 동시 6, Gemini 동시 3), `scripts/gemini-client.ts`(982줄, 티어별 RPM/RPD/TPM 한도, 폴백 체인, 429 처리).
   - `scripts/audit.ts`(1,193줄): 전 모델·플랜 1차 공식 문서 실측 대조, `--fix` 시 문서에서 못 찾은 레코드/충돌 필드는 건드리지 않음.
   - `scripts/validate-data.ts`(337줄): Zod + 참조 무결성 + 감사 레지스트리 커버리지 + 통화 표기 + 출처 위생 검증.
   - `scripts/check-data-regressions.ts`(216줄): `origin/main` 대비 회귀 차단(longContext 필드 유실, 요약·하이라이트 덮어쓰기, `-batch` 파생 행 중복 등).
   - `scripts/pretendard-subset.ts`(358줄): Pretendard 한글 서브셋 폰트 빌드 통합.
   - `scripts/check-tokens.ts`(467줄): 디자인 토큰 위반 검사(임의 radius/font-size, raw hex/color, 미사용 CSS primitive, inline scrollbar hack).
9. **SDK/CLI(`packages/sdk`, MIT, zero-dependency)**
   - `packages/sdk/src/index.ts`가 `shared/types|pricing|calculator|optimizer|router-export|drift` 및 `snapshot.ts`를 재수출.
   - CLI `value-rate`(`cli.ts` 681줄), 스냅샷 로더(`snapshot.ts` 396줄).

### 1.5 자동 운영 파이프라인 (`.github/workflows/`)

| 워크플로 | 트리거 | 실제 동작 |
|---|---|---|
| `daily-sync.yml` (270줄) | `cron: '0 * * * *'` 매시간 + `workflow_dispatch`(dry_run) | `validate:data` → `sync` → clean 데이터 변경 시 `validate:data`+`check`+`build`+`check-data-regressions.ts origin/main` 후 `data/plans.json,models.json,briefings.json`(+fingerprints/retries)만 커밋 → `deploy-cloudflare.yml` 명시 dispatch. 이상치 게이트 발동 시 격리 오버레이 적용·4종 검증 후 `bot/daily-sync-review` PR 생성(라벨 `sync-anomaly`), 4종 검증 실패 시 워크플로 실패. 소스 실패 3건(env 임계치) 이상 또는 실패 시 이슈 생성(라벨 `sync-alert`). concurrency `daily-sync`, timeout 20분 |
| `deploy-cloudflare.yml` (64줄) | `push: main`, `workflow_dispatch` | `validate:data` → `npm test` → `npm run build` → wrangler-action v4 `pages deploy dist --project-name=valuerate-ai --branch=main` (Pages 프로젝트 직접 업로드) |
| `weekly-audit.yml` | 월요일(AGENTS.md 기준, 세부 파일은 본 조사에서 미열람 — `미확인`) | `audit`/`audit:fix` 운영 |
| `pr-check.yml` | PR | `check-data-regressions.ts origin/main` 포함 검증(세부 전체 스텝 미열람 — `미확인`) |

### 1.6 미완성·임시 처리 영역 및 빠진 핵심 사용자 흐름

1. **개별 모델/플랜 정적 상세 라우트 부재**: `src/pages/`에 동적 상세 라우트(`/models/[id]`, `/plans/[id]`)가 없다. 모델/플랜 상세는 카탈로그 내부 서랍·확장·쿼리스트링(`/models?model=`, `/compare?...`)으로만 도달한다. 경쟁·선도 레퍼런스(Phase 3 참조)는 모델/제공자/비교 페이지를 정적 생성해 SEO·공유·딥링크를 확보한다.
2. **가격 변동 이력의 구조적 탐색 UI 부재**: `briefings.json` 12건과 `/api/v1/changes.json`은 있으나, 모델/플랜별 가격 시계열·변동 이력 페이지·차트는 없다. 브리핑은 현재 12건으로 2026-12-23 전후 단기 구간에 집중.
3. **데이터 커버리지 한계**: 모델 54종·플랜 19종·단가 출처 `first-party-doc` 22/54(40.7%). 경쟁 레퍼런스는 모델 200~10,273 엔트리, 플랜 118~150건 규모(Phase 2·3에서 수치 검증).
4. **다크모드 부재**: `src/` 전체에서 `prefers-color-scheme`/`dark:`/`data-theme` 매치 0건(`global.css`의 `.vr-focus-on-dark`는 다크 배경용 포커스 유틸리티일 뿐 테마 전환 아님). 라이트 테마 하나만 제공.
5. **한국어 단일 언어**: `BaseLayout` `lang="ko"`, UI 문자열 하드코딩. i18n 라우트/리소스 파일 없음.
6. **오프라인/서비스워커 없음**: 정적 사이트이지만 서비스워커·오프라인 캐시 없음.
7. **MCP 서버·IDE 확장·모바일 앱·가격 알림 부재**: `/api/v1/*.json`과 로컬 CLI(`@value-rate/sdk`)만 제공. npm 공개 배포 여부는 `package.json`에 `publishConfig.access: public`만 확인되며 실제 레지스트리 게시 여부는 `미확인`.
8. **분석/관측성 부재**: `src/`에서 `gtag|analytics|plausible|umami|sentry|telemetry` 매치 0건. 사용자 행동·Core Web Vitals·에러 수집 없음. (Vercel/Cloudflare Web Analytics 도입 여부는 저장소 기준 미확인)
9. **검색/필터 UX의 임시 한계**: `TaskCostLeaderboard`는 `visibleRows`를 최대 30개로 하드 슬라이스(`sorted.slice(0, 30)`, TaskCostLeaderboard.tsx:169)하고 기본 8개만 표시(확장 시 최대 30개). `onlyComplete` 필터는 비용·성능·종합점수 3개가 모두 있어야 통과.
10. **React Island 상태 피드백**: `ModelsCatalog`·`CompareView`는 `loading/error` 상태와 `role="status"`/`aria-live="polite"`를 제공하지만, 스켈레톤 UI·재시도 버튼 유무는 컴포넌트 문맥상 텍스트 상태 중심(스켈레톤 컴포넌트 매치 없음). 오프라인·타임아웃 전용 처리 없음.
11. **에러 경계 부재**: React `ErrorBoundary` 미확인(매치 없음). Island 내부 런타임 예외 시 페이지 단위 폴백 없음.
12. **통화/지역**: USD 단일 통화, 세금·지역별 가격·환율 미지원.

---

## 2. 아키텍처 및 기술 스택

### 2.1 스택 (`package.json`)

| 영역 | 실제 의존성/버전 |
|---|---|
| 프레임워크 | `astro ^7.5.2`, `@astrojs/react ^7.1.10`, `react ^19.1.0`, `react-dom ^19.1.0` |
| 스타일 | `tailwindcss ^4.1.0`, `@tailwindcss/vite ^4.1.0` |
| 언어/검증 | `typescript ^7.0.2`, `zod ^4.0.0`, `tsx ^4.23.16` |
| 아이콘/폰트 | `lucide-react ^1.91.0`, `@fontsource/plus-jakarta-sans`, `@fontsource/jetbrains-mono`, `pretendard ^1.3.9`, `subset-font ^2.10.0` |
| 수집/네트워크 | Node 내장 fetch + `undici ^8.14.1`, `@google/genai ^3.12.0` |
| 테스트 | Node `tsx --test tests/*.test.ts`(39개 파일), `playwright ^1.53.0`, `@axe-core/playwright ^4.14.1` |
| 배포 | Cloudflare Pages(`wrangler.toml`, GitHub Actions Direct Upload), `public/_headers`·`_redirects` |

- `astro.config.mjs`: `output:'static'`, `integrations:[react(), pretendardSubsetIntegration()]`, `security.csp`로 `default-src 'self'`, `img-src 'self' https://yunyun.page data:`, `font-src 'self'`, `connect-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, 스타일만 `'unsafe-inline'` 허용. 빌드 시 폰트는 인라인 금지.
- `public/_headers`: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`(카메라/마이크/결제 등 차단), `Content-Security-Policy: frame-ancestors 'none'; ...`; `/api/v1/*`, `/rss.xml`, `/llms.txt`는 `Access-Control-Allow-Origin: *`, `Cache-Control: public, max-age=300, s-maxage=3600, stale-while-revalidate=86400`; `/_astro/*`는 1년 immutable.
- `public/_redirects`: 레거시 `/hubs`, `/hubs/*` → `/plans` 301.

### 2.2 데이터 흐름과 레이어 분리

```
data/*.json (검증된 원장 데이터)
   │  Zod parse (shared/schema.ts) — src/lib/data.ts getVerified*
   ├─► Astro 페이지 (build-time) — islands에 최소 필드만 project (src/lib/island-props.ts, 584줄)
   │       └─► React Islands (client:load / client:visible) — shared/pricing|calculator|optimizer 계산
   ├─► 정적 API 라우트 (src/pages/api/v1/*.ts) — src/lib/machine-readable.ts가 봉투 생성
   │       └─► 클라이언트 지연 fetch: src/lib/catalog-loader.ts(/api/v1/models.json), src/lib/compare-loader.ts
   └─► llms.txt / rss.xml / JSON-LD(buildDatasetJsonLd)

수집 파이프라인 (Node scripts, GitHub Actions)
scripts/sync.ts ─► shared/safe-fetch.ts, shared/doc-extraction.ts, shared/evidence.ts,
                   shared/drift.ts, shared/provenance.ts ─► data/*.json + reports/sync-report.json
scripts/audit.ts ─► shared/audit-registry.ts, shared/ownership.ts ─► 감사 리포트/정정
scripts/validate-data.ts, check-data-regressions.ts, check-tokens.ts ─► CI 게이트
packages/sdk ─► shared/* 재사용 + snapshot/CLI (zero-dependency)
```

### 2.3 모듈 결합도 및 구조적 한계

1. **초대형 단일 스크립트**: `scripts/sync.ts` 6,504줄이 수집·매칭·벤치마크 병합·이상치 게이트·브리핑 생성·격리 로직을 한 파일에 담는다. 테스트(`tests/sync.test.ts`)는 있으나 변경 영향 범위가 넓다.
2. **UI 컴포넌트 대형화**: `WorkloadOptimizer.tsx` 2,508줄, `CompareView.tsx` 1,227줄, `SubscriptionBreakeven.tsx` 1,137줄, `ModelsCatalog.tsx` 1,073줄, `PortfolioOptimizerPanel.tsx` 802줄, `TaskCostLeaderboard.tsx` 675줄. 상태·파생 계산·JSX가 한 함수형 컴포넌트에 집중.
3. **수동 프로젝션 타입의 이중 관리**: `src/lib/island-props.ts`에 `LeaderboardModel`, `BreakevenModel`, `BreakevenPlan`, `OptimizerModel`, `CompareModel`, `ComparePlan`, `CatalogModel` 등 수동 `Pick<>` 타입과 변환 함수가 반복된다. 스키마 필드 추가 시 프로젝션 함수·클라이언트 타입·API 스키마(`machine-readable.ts`의 duplicate Zod fields) 여러 곳을 동시에 수정해야 한다(`tests/island-props.test.ts`가 일부 방어).
4. **계산 로직의 클라이언트 번들 포함**: 최적화(`shared/optimizer.ts` 2,139줄)와 가격 계산이 클라이언트 Island 번들에 포함된다. `dist/_astro/optimizer.CXxdFGfE.js` 32.8KB, `WorkloadOptimizer` 62.7KB 등.
5. **정적 페이지에 카탈로그 JSON 인라인 + API JSON 중복**: 예를 들어 `/models` HTML(116.1KB)에 초기 20개 모델 JSON을 인라인하고, 전체 카탈로그는 `/api/v1/models.json`(69.4KB)으로 재전송한다. `/calculator` HTML은 144.9KB로 카탈로그 JSON 스크립트(`#calculator-catalog`)를 포함.
6. **타입 안전성 경계**: `shared/types.ts`와 `shared/schema.ts`가 타입을 나눠 갖고(스키마 추론 타입 재수출), SDK 빌드는 `tsc`로 `shared/*.ts`를 함께 컴파일(`packages/sdk/package.json` `main: ./dist/packages/sdk/src/index.js`). 모노레포 내부 경로 상대 import(`../../../shared/*.js`)에 의존.
7. **상태 관리**: 전역 상태 라이브러리 없음(React `useState`/`useMemo` + URL 쿼리 동기화 `src/lib/url-state.ts` `window.history.replaceState`). URL 상태 직렬화/복원 함수가 394줄로 분리되어 테스트(`tests/url-state.test.ts`)됨.
8. **보안 경계**: 서버 런타임 없음(정적). 수집 스크립트만 서버 사이드 네트워크를 사용하며 `safeFetch`가 SSRF/리다이렉트/프로토콜을 제한. 클라이언트 `connect-src 'self'` CSP로 외부 전송 차단. 인증·인가·레이트 리미팅은 정적 사이트 특성상 미보유(수집 파이프라인은 GitHub Actions 시크릿/토큰 범위로 제한).
9. **정적 데이터 검증과 런타임 검증 분리**: 빌드 시 `getVerified*`가 Zod parse를 수행하므로 스키마 위반 시 빌드 실패. 클라이언트 지연 fetch 응답은 `catalog-loader.ts`/`compare-loader.ts`가 `Array.isArray(payload.data)`만 확인(전체 Zod 재검증은 없음).

---

## 3. UX/UI 현황

### 3.1 정보 구조(IA) 및 내비게이션 (`src/layouts/BaseLayout.astro`)

- 상단 sticky 헤더: 윤윤 서비스 허브 로고 링크 → `1차 검증 N/M · 카탈로그 N` `<details>` 출처 현황 패널(1차 문서/복수 카탈로그/단일 카탈로그/정적 시드 개수) → 데스크톱 6개 내비게이션(`작업별 모델`, `구독 플랜`, `전체 모델`, `계산기`, `비교`, `브리핑`) → 모바일 `<details>` 메뉴.
- 헤더 출처 공개 패널과 바깥 클릭/Escape 닫기 스크립트(`BaseLayout.astro:330-352`).
- 푸터: 최근 검증 시각, 7일+ 경과/주의·미검증 배지(조건부), 출처 티어 요약, 브리핑 링크, API·Feeds(`OpenAPI 3.1`, `Router Policy`, `llms.txt`, `RSS`).
- 접근성 유틸: `skip-link`, `main#main-content tabindex=-1`, `aria-current="page"`, 스크롤 400px 초과 시 `back-to-top-btn`(prefers-reduced-motion 존중).
- 문서 메타: `<title>`, description, RSS alternate, OpenAPI alternate, `llms.txt` alternate, JSON-LD(`buildDatasetJsonLd`), 폰트 5개 preload.

### 3.2 주요 플로우

1. **홈(작업별 가성비)**: 프리셋 pill 선택 → 티어 필터/Off-Peak/점수 확정/정렬 → 상위 8개 원장 표 → "전체 N개 보기" 확장(최대 30개) → 1위 스포트라이트 카드(종합 점수·작업당 비용·성능) → 비교 버튼으로 `/compare?type=models&ids=...` 이동.
2. **모델 카탈로그**: 초기 20개 인라인 렌더 → 검색/필터/정렬 → 전체 카탈로그 필요 시 `/api/v1/models.json` 지연 fetch(`catalogStatus: idle|loading|loaded|error`, `role="status"`/`aria-live`) → 페이지네이션(데스크톱 20/모바일 12) → 모델 상세.
3. **플랜 디렉토리**: KPI(활성/전체/주의·종료/무료/최근 검증) → 플랜 카드/필터 → `PlanDetailDrawer` 상세(한도·초과 정책·포함 모델·출처).
4. **계산기**: 워크로드 제약 솔버(목적함수 min-cost/max-quality/composite, 성능·비용 가중치 합=1, 품질 하한, 월 예산, 제공자 필터, 출처 티어 하한, 추론 모델 제외, 2-티어 트래픽 비율) → 결과 카드·불가 사유·2-티어 절감액·정책 JSON/YAML 내보내기 → 같은 페이지 하단 `SubscriptionBreakeven`(일 실행 횟수·프리셋·결제 주기 입력 → 플랜별 손익분기/판정/한도 경고).
5. **비교**: 플랜/모델 탭 → 최대 4개 선택(도크 `CompareDock` `aria-live="polite"`) → 항목별 비교표 → 프리셋별 점수 → URL 상태 동기화(공유 가능).
6. **브리핑**: 정적 카드 목록(severity/type/감지 시각/전후 지표/관련 플랜·모델/1차 출처).

### 3.3 디자인 시스템·일관성

- `src/styles/global.css` 1,274줄에 Tailwind v4 `@theme` 토큰과 `.vr-*`/`.ledger-*`/`.surface-frame` 등 커스텀 컴포넌트 클래스 정의. `scripts/check-tokens.ts`가 임의 radius/font-size, raw hex/raw CSS color, 미사용 CSS primitive, inline scrollbar hack을 빌드 전 검사(`tests/design-tokens.test.ts`, `npm run check:tokens`).
- 폰트: Plus Jakarta Sans(라틴 400/500/600/700), JetBrains Mono(라틴 400/500/600), Pretendard 한글 서브셋(`pretendardSubsetIntegration`). 숫자 정렬은 `tnum`/`tabular-nums` 계열 유틸리티 사용.
- 원장 스타일 표(`ledger-table`, `ledger-table-stacked` 모바일 스택 레이아웃), 모바일 필 스트립(`ScrollablePillStrip`), 툴팁(`InfoTooltip`, Escape 닫기·포커스 관리), 상태 라이브 리전(`LiveStatus`).
- 접근성 테스트: `tests/a11y-target-size.test.ts`, `a11y-touch-targets.test.ts`, `a11y-label-in-name.test.ts`, `a11y-calculator-contrast.test.ts`, `a11y-helpers.test.ts`, `stacked-ledger-mobile-layout.test.ts`, `compare-mobile-layout.test.ts`, `calculator-reflow.test.ts` 등 Playwright/axe 기반 검증.
- 다크모드/테마 토글 없음(라이트 단일). 사용자 설정(예: 컬럼 표시, 테마) 저장(`localStorage`) 없음.

### 3.4 상태 피드백·마찰 지점

- 로딩/에러: `ModelsCatalog`(`catalogStatus`, `data-catalog-loading`, `data-catalog-error`, `role="status"`), `CompareView`(`loadingByType`, `errorByType`, `aria-live="polite"`), `LiveStatus`(`aria-live`). **스켈레톤 UI 없음**, 로딩 중 레이아웃 시프트 완화용 placeholder는 텍스트/상태 중심. 낙관적 업데이트는 정적 데이터 편집 기능이 없으므로 해당 없음.
- 키보드: Escape(헤더 `<details>`, 툴팁), `ScrollablePillStrip` 좌우 스크롤 버튼, 포커스 링 토큰. **전역 키보드 단축키/커맨드 팔레트 없음**, 화살표 키 표 탐색·정렬 단축키 미구현.
- 모바일: 원장 표를 카드형 스택으로 재배치(`ledger-table-stacked`), 필 스트립 가로 스크롤 큐. 비교/계산기 모바일 레이아웃 테스트 존재.
- 마찰 지점:
  1. 모든 주요 Island가 `client:load`(홈/모델/플랜/비교/최적화). 계산기 하단 손익분기만 `client:visible`.
  2. 홈 리더보드가 8행 기본·최대 30행 하드 캡 → 전체 52개 활성 모델을 홈에서 탐색 불가, `/models`로 이동 필요.
  3. 모델/플랜 상세 딥링크가 쿼리 파라미터에 의존하고 정적 상세 URL이 없어 공유·검색 유입에 불리.
  4. 단가 미공개/벤치마크 대기 행이 다수(예: provenance static-seed 8종) → 표에서 "미공개/미집계/단가·성능 대기" 텍스트가 늘어나 시각적 노이즈.
  5. 한국어 전용 + USD 전용으로 글로벌 사용자 진입 장벽.
  6. 다크모드 부재로 장시간 모니터링 시 피로.

---

## 4. 성능·안정성 병목 후보 (측정 근거 포함)

### 4.1 빌드 산출물 실측 (`dist/`, 기준 커밋 상태)

- 전체: 83개 파일, 1.90MB (압축 전, `dist/` 기준).
- 상위 산출물:
  - `dist/api/v1/router-policy.json` 210.8KB
  - `dist/_astro/client.BqAL8Wt4.js` 203.5KB (React 클라이언트 런타임 청크)
  - `dist/api/v1/rankings.json` 147.0KB
  - `dist/calculator/index.html` 144.9KB
  - `dist/models/index.html` 116.1KB
  - `dist/index.html` 96.5KB
  - `dist/plans/index.html` 79.8KB
  - `dist/api/v1/models.json` 69.4KB
  - `dist/_astro/WorkloadOptimizer.DwtqjAMe.js` 62.7KB
  - `dist/_astro/BaseLayout.6e4aca42.css` 62.7KB
  - `dist/compare/index.html` 58.7KB
  - `dist/_astro/pretendard-kr-core.f985ea8d.woff2` 40.7KB
  - `dist/api/v1/openapi.json` 40.4KB
  - `dist/briefings/index.html` 38.2KB
  - `dist/_astro/optimizer.CXxdFGfE.js` 32.8KB
  - `dist/_astro/SubscriptionBreakeven.C5ueDjDm.js` 29.1KB
  - `dist/_astro/CompareView.Df0BKsTa.js` 28.0KB
  - `dist/_astro/ModelsCatalog.BSF2tzae.js` 27.3KB
  - `dist/_astro/PortfolioOptimizerPanel.BfdKgct2.js` 20.7KB
- 폰트 자산: JetBrains Mono 400/500/600 각각 `.woff`(약 26.9~27.5KB)와 `.woff2`(약 20.7~21.3KB) **두 포맷이 모두 출력**되어 약 146KB(압축 전)를 차지. `astro.config.mjs`의 `assetsInlineLimit`이 폰트 인라인만 막고 포맷 중복은 막지 않음.

### 4.2 렌더링·번들·네트워크 병목 후보

1. **하이드레이션 범위**: 주요 Island 5개가 `client:load`. 초기 HTML에 Island props JSON이 인라인되고 별도 JS 청크를 즉시 로드·하이드레이션한다. `/calculator`는 HTML 144.9KB + WorkloadOptimizer 62.7KB + optimizer 32.8KB + PortfolioOptimizerPanel 20.7KB + client 203.5KB를 초기 로드.
2. **정렬/필터 계산 비용**: `TaskCostLeaderboard`의 `rows`/`paretoMap`은 `useMemo`지만 52개 모델 × 프리셋별 가격·점수 계산을 메인 스레드에서 수행(현재 규모에서는 경미, 모델 수천 건으로 확장 시 계산량 선형 증가). 가상화(`virtual`), `IntersectionObserver`, Web Worker 사용 매치 0건.
3. **카탈로그 이중 전송**: 모델 페이지는 초기 20개 인라인 + 전체 fetch(69.4KB). `projectInitialCatalogModels`와 `loadFullCatalogModels`가 동일 데이터를 프로젝션하지만 초기 20개와 전체 응답에 중복 전송이 발생.
4. **API 산출물 크기**: `router-policy.json` 210.8KB, `rankings.json` 147.0KB가 단일 JSON이며, 페이지네이션/필드 선택/압축(gzip/brotli는 Cloudflare가 자동 적용하나 저장소에서 크기 예산 검증 없음) 없음. `compare-loader.ts`는 타입별 전체 모델/플랜 배열을 각각 fetch한다.
5. **폰트**: JSON/HTML/폰트 합계가 초기 방문에서 커질 수 있음. `font-bundle.test.ts`가 번들 일부를 검증하나 성능 예산(bundle budget) 테스트는 확인되지 않음(미확인).
6. **캐시**: `/_astro/*` 1년 immutable, `/api/v1/*` 5분/1시간 s-maxage + SWR 24시간. HTML에 대한 명시적 Cache-Control은 `_headers`에 없음(Cloudflare Pages 기본 동작에 맡김). 정적 재생성은 매시간 동기화 커밋 시 트리거.

### 4.3 안정성·에러 복구·테스트 공백

- **동기화 안정성(강점)**:
  - `safe-fetch.ts`: 수동 리다이렉트(최대 10회), HTTPS 강제, 사설/링크로컬/메타데이터 IP·호스트 차단.
  - `daily-sync.yml`: `validate:data` 선행, 실패 격리, 이상치 게이트(가격 급등 `PRICE_JUMP`, 플랜 가격 급등, 가격 충돌, 한도 변경, 질량 변경 30%, 단종 전이, 미들급 최종 검수 보류), 엔티티 격리 vs 전역 게이트 분리, 리뷰 PR에 4종 검증 결과 첨부, 3회 실패 시 이슈 생성, concurrency 직렬화, timeout 20분.
  - `scripts/concurrency.ts`: HTTP 6, Gemini 3 동시성 제한. `gemini-client.ts`: RPM/RPD/TPM, 모델 폴백 체인, 429 quotaMetric 파싱.
  - `check-data-regressions.ts`: main 대비 회귀 차단.
- **테스트 자산**: 39개 테스트 파일 — 단위/스키마(`pricing-and-schema`, `calculator`, `optimizer`, `sync`, `audit`, `safe-fetch`, `drift`/SDK), API(`machine-readable-endpoints`), HTML/보안 헤더(`html`, `security-headers`), 접근성/레이아웃 Playwright(`a11y-*`, `*-layout`, `*-reflow`), 토큰/폰트(`design-tokens`, `font-bundle`), 클라이언트 동작(`url-state`, `compare-lazy-fetch`, `models-catalog-lazy`, `live-status`).
- **테스트 공백 후보**:
  1. 성능/번들 예산 회귀 테스트 없음(예: 초기 JS gzip 105KB 상한 같은 게이트 부재).
  2. E2E 전체 사용자 여정(홈→필터→비교→계산기→내보내기) 단일 시나리오 테스트는 확인되지 않음(미확인).
  3. 클라이언트 런타임 에러 경계·복구(네트워크 실패 후 재시도) 테스트는 `compare-lazy-fetch`/`models-catalog-lazy` 범위로 한정.
  4. 실제 수집 소스 응답 스키마 변경에 대한 계약(contract) 테스트는 `sync.test.ts` 목 기반으로 보이며, 실네트워크 스모크 테스트는 dry-run 워크플로우 수동 실행에 의존.
  5. 데이터 규모 확장(수백~수천 모델) 시 렌더링/정렬 성능 테스트 없음.
  6. 접근성: axe/대비/터치 타깃 테스트는 있으나 스크린리더 라이브 리전 알림 순서·포커스 트랩(서랍/툴팁) 포괄 테스트는 제한적(미확인).

### 4.4 관측성·운영

- 운영 관측성은 GitHub Actions 로그/아티팩트(`reports/sync-report.json`, PR 본문 검증 표, 이슈 알림)에 의존.
- 사이트 런타임 에러/성능 모니터링, 헬스체크, 가동률 알림 없음(정적 Pages 특성상 서버 오류 범위 제한).
- 데이터 신선도 표시: 푸터 `7일+ 경과` 배지, `getFreshnessSummary`(모델은 `pricingProvenance.verifiedAt`, 플랜은 `lastVerifiedAt` 기준, `STALE_THRESHOLD_DAYS` = 7 — `src/lib/format.ts` 사용). 현재 데이터 기준 2026-12-23 검증으로 2026-12-26 시점 7일 미경과.

---

## 5. Phase 1 핵심 발견 요약

1. 도메인 모델링·검증 수준은 동급 오픈소스 대비 매우 정교함: Off-Peak 스케줄, 장문 컨텍스트, 캐시 쓰기 미공개 플래그, `:free` 제약, 할인 중첩 금지, 1차 도메인 화이트리스트, 인용 근거 검증, 격리 PR 게이트, zero-dep SDK.
2. 그러나 **데이터 커버리지·신선도**: 모델 54종/플랜 19종, 1차 문서 검증 22종(40.7%), 브리핑 12건에 머묾. 경쟁 레퍼런스(Phase 2/3)는 모델 200~10,000+ 엔트리, 플랜 118~150건.
3. **발견성·배포 채널 부재**: 정적 상세 페이지, 가격 이력 탐색, MCP/IDE/CLI 배포(저장소 내 CLI는 존재하나 외부 배포 확인 필요), 알림, 다국어/다크모드 부재.
4. **성능 구조**: 전면 `client:load` 하이드레이션 + 인라인 props + 무거운 HTML(계산기 144.9KB, 모델 116.1KB) + 203.5KB React 클라이언트 청크 + 포맷 중복 폰트. 가상화/워커/성능 예산 게이트 없음.
5. **유지보수성**: `sync.ts` 6,504줄, `WorkloadOptimizer.tsx` 2,508줄, 수동 프로젝션 타입 다수, 중복 Zod 필드. 확장 속도 저하 위험.
6. **운영 안정성은 강점**이지만 관측성(사용자 행동/성능/에러)은 부재.

(Phase 2에서 이 기준점을 바탕으로 외부 후보를 발굴·선정한다.)
