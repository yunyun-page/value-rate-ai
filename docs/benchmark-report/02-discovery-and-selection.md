# Phase 2. 유사 서비스·오픈소스 저장소 발굴 및 선정

- 조사 기준 시각: 2026-12-26 (UTC)
- 발굴 수단: GitHub 저장소/이슈 검색(GitHub MCP `search_repositories`, `search_issues`), 웹 검색, 공식 사이트 `webfetch`, GitHub 원본 README/이슈 `webfetch`/`issue_read`, Hacker News/Reddit/Indie Hackers 검색 스니펫
- 모든 수치·설명은 실제 1차 소스(GitHub API 응답, 저장소 원문, 사이트 페이지)에서 확인한 값이며, 확인하지 못한 값은 `미확인`으로 표기한다.

---

## 1. 발굴 기준 (Phase 1 기준점에서 도출한 본질적 문제)

Phase 1에서 확인한 ValueRate AI의 본질은 다음 4가지로 요약된다.

1. **작업당 비용(Cost per Task) 계산·비교**: 토큰 단가 × 작업 프리셋(입력/캐시/출력/멀티턴/장문/오프피크/배치) + 품질 벤치마크 결합.
2. **구독 요금제 원장 & 구독 vs API 손익분기**: 월/연 요금, 한도 유형(5시간/주간/월간/크레딧/무제한/미공개), 초과 과금, 포함 모델.
3. **1차 공식 출처 검증·프로비넌스·자동 동기화/격리**: 1차 도메인 화이트리스트, 인용 검증, 이상치 게이트, 출처 티어.
4. **정적 디렉토리 + 머신 리더블 API + SDK/CLI**: `client:load` Island 기반 정적 Astro, `/api/v1/*.json`, `@value-rate/sdk`.

따라서 벤치마킹 후보는 (a) Cost per Task/토큰 가격 비교, (b) 구독 vs API 손익분기·요금제 원장, (c) 프로비넌스·자동 수집 신뢰성, (d) 대규모 가격 비교 디렉토리의 성능·배포·확장 채널을 기준으로 발굴했다.

---

## 2. 카테고리별 후보 발굴 결과

### 2.1 직접 경쟁 상용 서비스 (동일 문제: AI 가격·가성비·구독 비교)

| 후보 | URL | 확인된 규모/기능(1차 소스 기준) | 판정 |
|---|---|---|---|
| **Artificial Analysis** | https://artificialanalysis.ai/models | Intelligence Index v5.1.1(9개 평가: AA-Briefcase v1.1, AutomationBench-AA v1.5, Terminal-Bench 4.1, FrontierCode-AA 2.0, AA-Omniscience v1.1, GDP.pdf v1.1, HLE-Diamond, FrontierPhysics, Terminal-Bench-Science 0.1), 828개 모델(문서 표기 "30 of 828 models"), **Cost per Intelligence Index Task**(입력·캐시 히트·캐시 쓰기·추론·응답 토큰 가격 ÷ 태스크 수, 지수 가중치 가중평균), Time per Task, Time to First Answer Token, Intelligence Index vs Cost per Task 파레토 차트, OpenAI? API는 "No publicly available API" 표기(상단 메트릭), Data Platform/API v2 제공(프로젝트 `scripts/sync.ts`가 `https://artificialanalysis.ai/api/v2/language/models`를 키 기반으로 사용) | **선정(핵심 벤치마크)** |
| **PromptSpend** | https://promptspend.com/ · https://github.com/AndrewAvery7/promptspend (MIT) | 221개 모델·24개 제공자, 매일 아침 GitHub Action 재검증, 90%(198/221) 벤더 공식 페이지 직접 읽음·10%(23/221) 공개 피드, 불일치 시 `flagged for review` 공개(2026-12-26 기준 0건), 가격 출처·확인일·`lastChanged` 프로비넌스, 가격 변경 Atom 피드/PR/브라우저 푸시/이메일 다이제스트, MCP 서버(npm `@promptspend/mcp` 다운로드 4,775), VS Code 확장(8,766 다운로드), 키 없이 쓰는 CORS 오픈 API/CSV, iOS/Android 앱, 516개 정적 SEO 페이지, 2,864개 테스트, 초기 페이지 ~100KB gzip(CI 상한 105KB), 공개 정정 페이지(`/corrections/`), README에 "The pricing pipeline is the product" 명시 | **선정(핵심 벤치마크)** |
| **LLM Pricing** | https://llmpricing.dev/en/ · https://llmpricing.dev/en/about/ · https://llmpricing.dev/en/api/ | models.dev(MIT) + Artificial Analysis 벤치마크 + OpenRouter 사용량을 병합, 동일 모델의 호스트별 가격 비교·최저 채널·blended price·capabilities, 정적 JSON API(`/api/models.json`, `/api/providers.json`, `/llms.txt`, 키 없음, CC BY 4.0 재사용 허용), AILookup 문서 기준 617 of 10,682 API 라우트 표시, `aa.taskCost` 필드 포함 | **선정** |
| **Price Per Token** | https://pricepertoken.com/ | 808+ 모델(자사 표기), "updated daily from official provider APIs and OpenRouter", 가격 이력 페이지, MCP 서버, 구독 계산기(`/subscription-calculator`), AI 구독 디렉토리(`/subscriptions`), 엔드포인트별 비교(OpenRouter/Bedrock/Groq 등 20+), 벤치마크 리더보드, 광고/스폰서(`/sponsor`) | **선정** |
| **TokenStat** | https://tokenstat.ai/models · https://tokenstat.ai/about | 3,192개 모델 병합 카탈로그(LiteLLM·OpenRouter·models.dev + 수동 확인 랩 단가, 매시간 재빌드), "피드가 갑자기 가격을 50% 이상 움직이면 검증될 때까지 보류(A feed that suddenly moves a price by more than half is held back until it holds up)" 명시, 모든 행에 출처 링크(`report link`), 네이티브 앱+CLI+API+MCP, 사용량 추적기 | **부분 선정(모델 카탈로그 신뢰성 패턴은 Phase 3에서 보조 인용)** |
| **codingplan.fyi (wmpeng/codingplan)** | https://codingplan.fyi/ · https://github.com/wmpeng/codingplan (MIT, 1,440★) | 43개 플랫폼, 150개 판매 중 구독 요금제, 220개 모델, 3,104개 요금제-모델 관계, 공개 JSON(`platforms.json`, `plans.json`, `models.json`, `announcements.json`, `changes.json`), 5시간/주간/월간 창, "종합 단가 = 구독료 ÷ 기준 월 토큰 할당량", 5개 데이터 파일, 변경 공지·예고(MiniMax M4 출시, Claude 휴일 2배 사용량 등), 제휴 링크(`api.dreamfree.space/c/s/...`) 포함, GitHub Issues 73건(예: "联通云CodingPlan可以加上吗" #5, "火山引擎消耗快本质是TokenPlan, 假的使用次数" #33, "讯飞的coding plan避坑, 一直503" #55) | **선정** |
| **awesome-coding-plan (TokenPlan)** | https://plan.supercli.site · https://github.com/supercli-site/awesome-coding-plan (CC-BY-4.0, 149★) | 套餐 118건·API 가격 59건·모델 랭킹 137개 티어(2026-12-26 스냅샷), "가격류 데이터는 자동 수집이 너무 취약(페이지 개편·프로모션)해서 랭킹만 자동 동기화, 가격은 사람이 검증, `verifiedAt` 갱신", `pnpm check` 데이터 게이트, `scripts/render-readme.mjs`로 README 자동 생성, 공식 출처 링크+검증일, 쿼터를 토큰으로 임의 환산하지 않음("원문 그대로 전사") | **선정** |
| **OpenPrice (awesome-OpenPrice)** | https://www.openprice.cc/ · https://github.com/bytedoger/awesome-OpenPrice (커스텀 라이선스, 1,371★) | AI 구독 채널(代充/成品号/家庭组) 가격比价 + App Store 49개국 공식 구독低价 + API 중계소 실측(유효 배율·프롬프트 캐시 적중률·24h TTFT), Next.js 16 + Cloudflare Workers(OpenNext) + R2 + PostgreSQL/PostgREST, Python 수집·프로브. 라이선스: 비상업/경쟁 서비스 이용 금지 조항(직접 차용 불가) | **제외(직접 차용 라이선스 부적합, 패턴 참고만)** |
| **EasiAPI AI** | https://easiapiai.com/ | 529개 모델·109개 판매자, 가격은 55개 공개 소스에서 6시간마다 갱신, Artificial Analysis Intelligence Index + OpenRouter 사용량 사용, 셀러 리뷰 시스템, MCP 서버, "코드는 GitHub에" 표기(저장소 세부는 미확인) | **제외(1차 코드 소스 미확인 + ValueRate의 1차 출처 원칙과 결이 다름)** |
| **AI Stats Live** | https://aistatslive.com/pricing | 519개 가격 중 188개 2차 출처 확인, 32개 제조사 자체 가격 우선, 26개 소스 불일치, 273개 단일 출처; OpenRouter vs models.dev vs LiteLLM vs 제조사 페이지 교차, 원가 계산기(사용자 1,000명×월 300회 등), API 가격 추적기 | **제외(패턴은 유사, 프로비넌스 교차 아이디어만 보조 참고)** |
| **AILookup** | https://ailookup.dev/llm-pricing | models.dev/OpenRouter 시간별 fetch, "Saved snapshots older than seven days are withheld"(7일 초과 스냅샷 보류), 캐시·추론 토큰·OpenRouter 요청 수수료 포함 견적, 617 of 10,682 API 라우트 | **제외(보조 패턴: 스냅샷 신선도 보류)** |
| **LLM Prices (llm-prices.com)** | https://www.llm-prices.com/ · https://github.com/simonw/llm-prices | Simon Willison 제작. 단일 표 + 계산기 + JSON(`current-v1.json`, `historical-v1.json`), 벤더별 `price_history`에 `from_date`(포함)/`to_date`(배타), `cache_write` 기간별(5m/30m/1h/12h) 단가, `cache_storage_per_hour`, Cloudflare Pages. 저장소 204★, 라이선스 메타데이터 없음(null), 2026-12-21 push, 이슈 35건(JSON API 요청 #8, 캐시 입력 단가 #10, 리셀러 항목 수용 여부 #58) | **선정(오픈소스)** |
| **Grandet** | https://grandet.ai · https://github.com/hanzohanzhe/Grandet | 1,800+ 공식/추론/중계 제공자 최저가 API 검색, Skill + 익명 MCP 서버, 2,132★, 2026-10-05 생성·2026-11-07 push, 49 open issues | **제외(중계/최저가 탐색 중심, 1차 출처·구독 원장과 결이 다름)** |
| **modelpricer.com** | https://modelpricer.com/calculators/subscription-vs-api/ | 구독 좌석 비용 vs API 손익분기 임계치 표(2026-12-05 갱신), 예: ChatGPT Plus $20 vs GPT-6.2 Sol "$2.00 / $10.00 / $0.10" | **보조 참고(단일 페이지, 1차 소스 검증 제한)** |
| **IacuWise AI Pricing** | https://www.iacuwise.com/ai-pricing | "Last verified: October 17, 2026 — against each provider's official pricing page. We re-check monthly", 1,000회 요청당 비용, 재시도(3회) 포함 태스크 비용 계산기 | **보조 참고** |

### 2.2 구독 vs API 손익분기 계산기 클러스터 (직접 경쟁 — ValueRate `SubscriptionBreakeven` 대응)

| 후보 | URL | 확인된 특징 | 판정 |
|---|---|---|---|
| **ToolColumn 손익분기 계산기** | https://www.toolcolumn.com/calculators/llm-api-vs-subscription | 12개 도구 라이브 체크(2026-12-24), 턴/일·활성일·입력/출력 토큰·캐시 적중률 슬라이더, 연간/월간, API 티어, "ChatGPT/Claude/Gemini/Grok는 롤링 5시간·주간 컴퓨트 풀이라 토큰 상한을 지어내지 않음" 명시, 플랜별 손익분기 턴/일 표시 | **선정(계산기 클러스터 대표)** |
| **measuredlab 구독 vs API** | https://measuredlab.com/tools/subscription-vs-api/ | 팀 시트·활성률·태스크/일·피크 태스크/시·한도 창(5시간/주간/월간)·"tasks per window" 가정 편집, API 태스크 비용($0.348/태스크 등), 한도 벽 계산(peak tasks/hour × window) 후 필요 구독 수 반올림, 출처·읽은 날짜(2026-12-25) 표기 | **선정(계산기 클러스터 보조)** |
| **capitalandcompute** | https://capitalandcompute.net/ai-subscription-vs-api-calculator/ | 모델·태스크·빈도 선택 → 손익분기 태스크/월·플랜별 비교표, "published per-token API rates + dated plan prices, not a benchmark", 한도 초과 시 API 요율 과금으로 절감 평탄화 고지 | **선정(계산기 클러스터 보조)** |
| **peterwwillis/calculate-ai-cost** | https://peterwwillis.github.io/calculate-ai-cost/ · https://github.com/peterwwillis/calculate-ai-cost (MIT, 1★, 2026-12-19 생성·2026-12-25 push) | Python 계산 + 정적 `wizard/index.html`(`window.WIZARD_DATA`, `file://`에서 동작, fetch 없음), 용량 공식(5h×35.2, 주×4.4, 월), `effective_capacity = min(모든 창)`, 61,000토큰 벤치마크 요청(60k 입력 85% 캐시 + 1k 출력), 최악 케이스(50% 캐시), 증거 등급 A~D(multi-board/single board/lineage/no data), "Tracked but Not Ranked"(지어낸 쿼터 금지), 인접 플랜 $0.50/월 미만 차이는 동률 처리(`VALUE_TIE_WASTE_USD`), 보고서 12종(data_gaps, data_freshness, rate_limit_bottlenecks 등) | **선정(오픈소스 계산기 정밀 벤치마크)** |
| Nilyx 계산기 | https://nilyx.com/tools/ai-api-vs-subscription-calculator | 표준 요금 2026-12-03 기준, 캐시·배치·오프피크·장문 할증·툴/검색 수수료·세금 무시 명시 | 제외(단순 계산기) |
| apicostcalc | https://apicostcalc.com/ai-subscription-vs-api-calculator.html | 토큰 수학만, 번들 기능·소프트 캡 무시 고지 | 제외(단순) |
| costpertoken.dev | https://costpertoken.dev (HN 49586810) | OpenRouter 425개 모델·58개 제공자 매일 스냅샷·diff, Cloudflare Worker 정적, 동일 모델도 호출 형태에 따라 33.6×/33.3×/33.3× 비용 차이 분석 | 보조 참고(단일 개발자, HN 1포인트) |

### 2.3 최상위 오픈소스 저장소 (아키텍처 완성도·유지보수 활성도·실전 검증 중심)

| 후보 | GitHub 메타(2026-12-26 조회) | 확인된 설계·기능 | 판정 |
|---|---|---|---|
| **models.dev (anomalyco/models.dev)** | 8,112★, 2,491 forks, MIT, TypeScript, 생성 2025-06-04, push 2026-12-26, open issues 567 | 제공자·모델별 TOML 파일(`schema=2`), `base_model` 상속·override 전용 병합, `bun validate`(스키마/필수 필드/TOML 검증), `bun run v1:check`(공개 v1 API 출력 변경 감지), v2 실험 API: `/index.json`(provider별 hash=16자 SHA-256 prefix, bytes, model_count, types) + `/providers/{id}.json` 샤드 + `HEAD`/조건부 요청(`If-None-Match`/304), `include` 옵트인(OAuth 기반 Codex/ChatGPT/Google AI Ultra), 모델 단위 `models/<lab>/<model>.toml` vs 호스트 단위 `providers/<p>/models/<m>.toml`, `canonical_model_id`, opencode/AI SDK에서 사용. README 기준 "10,273 entries across 330 providers"(DEV 2026-12-18 글 인용 수치, models.dev 원문 README에는 미표기), 모델 타입 `decision` 지원 | **선정(핵심 벤치마크)** |
| **BerriAI/litellm** | 66,123★, 14,433 forks, license NOASSERTION, Python(+Rust 코어), push 2026-12-26, open issues 6,486 | `model_prices_and_context_window.json`(7,626 엔트리, 4,780 chat 모델 — DEV 2026-12-18 기준), 비용 추적·가드레일·로드밸런싱·게이트웨이. ValueRate `sync.ts`가 가격 JSON을 카탈로그 소스로 이미 사용. 이슈: 캐시 토큰 비용 계산 오류 #11364(댓글 14), flex tier 가격 오류 #13810, Gemini 비용 #6133, Bedrock Sonnet 4.5 #15353, Nebius #41782, custom pricing override #30081 | **부분 채택(가격 데이터 소스·프라이싱 버그 유형 벤치마크. 대규모 아키텍처 차용 대상에서는 제외)** |
| **pydantic/genai-prices** | 444★, 184 forks, MIT, Python, 생성 2025-06-21, push 2026-12-26, open issues 121 | LLM 추론 API 가격 계산 라이브러리. ValueRate `sync.ts`가 `prices/data.json`을 카탈로그 소스로 사용 | 보조 참고(이미 소스로 사용 중) |
| **vantage-sh/ec2instances.info** | 5,789★, 622 forks, MIT, TypeScript(+Go 스크래퍼), 생성 2011-11-07, push 2026-12-02, open issues 18 | 15년 운영된 대규모 가격 비교 사이트. Go 스크래퍼가 AWS/Azure/GCP API에서 데이터 수집, Next.js 정적 사이트, Cloudflare(R2+Worker 배포 로직), Docker 빌드 ~30분, CI 아티팩트(`www_pre_build.tar.gz`) 재사용, 데이터 인리치먼트(instancetyp.es timeline), Sentry/GTM 옵션, 이슈 #586 "Slow table and filter rendering on Firefox"(closed, 반응 6) | **선정(인접 도메인 베스트 프랙티스)** |
| **Portkey-AI/models** | 149★, 73 forks, MIT, JavaScript, 생성 2025-12-26, push 2026-12-24, open issues 118 | "200+ 엔터프라이즈, 일 400B+ 토큰" 비용 귀속을 구동하는 LLM 가격·설정 데이터 저장소 | 보조 참고(데이터 저장소 패턴) |
| **wmpeng/codingplan** | 1,440★, 39 forks, MIT, HTML, push 2026-12-24, open issues 51 | 2.1에서 선정. 요금제 원장·공개 JSON·변경 예고까지 포함해 오픈소스이므로 03a/03b에서 교차 분석 | 선정(이미 2.1) |
| **supercli-site/awesome-coding-plan** | 149★, 14 forks, CC-BY-4.0, TypeScript, 생성 2026-11-03, push 2026-12-26, open issues 1 | 2.1에서 선정. `data/` 단일 진실 원천, `pnpm check` 게이트, README 자동 생성 | 선정(이미 2.1) |
| **AndrewAvery7/promptspend** | 공개 GitHub 1★, MIT, 918 commits, `packages/core` 엔진·`scripts/` 일일 동기화·`api/`·`mcp/`·`vscode/`·`worker/`·`apps/mobile` 모노레포, 2,864 tests | 2.1에서 선정. 엔진을 MCP·VS Code가 직접 import해 계산 불일치 방지, Playwright 4 뷰포트+axe, 대비 테스트(`tokens.css` 4.5:1), 색각 이상 시뮬레이션 CI, CSP 체크 스크립트, 공개 정정/가격 변경 피드 | 선정(이미 2.1) |
| **simonw/llm-prices** | 204★, 68 forks, 라이선스 메타데이터 없음, HTML/Python, push 2026-12-21, open issues 37 | 2.1에서 선정. `price_history` 모델, JSON API, Cloudflare Pages | 선정(이미 2.1) |
| **arc53/llm-price-compass** | 223★, 9 forks, MIT, TypeScript, 생성 2024-08-12, **push 2024-12-16**, open issues 3 | GPU 벤치마크와 고정 토큰 단가 비교, CSV(`LLM-Provider-comparison.csv`, `gpu-benchmarks.csv`), 대시보드 `compass.arc53.com`(2026-12-26 HTTP 200, 511바이트 SPA 셸). 약 2년간 코드 업데이트 없음 | **선정(실패·정체 사례)** |
| **hanzohanzhe/Grandet** | 2,132★, 159 forks, license NOASSERTION, JavaScript, 생성 2026-10-05, push 2026-11-07, open issues 49 | 최저가 API 검색 Skill+MCP | 제외(1차 출처·구독 원장 무관) |

보조로 확인한 저장소(2차 검색에서 발견했으나 핵심 선정 제외):
- `ferro-labs/model-catalog`(4★, Apache-2.0, Go, 2026-12-22 push): 감사 가능한 모델 카탈로그(가격·생명주기·제공자 메타) — 데이터 커버리지 작음.
- `Prajwalsrinvas/token-tariff`: LLM API 비용 계산기·모델 비교.
- `apimart*/api-gateway-pricing-comparison*`(60~67★ 다국어 중복 저장소): API 게이트웨이 홍보성 저장소로 판정.
- `supercli-site/awesome-coding-plan` 외 `scenario-labs/skills`(6,110★), `Anil-matcha/*`: 도메인 상이.

### 2.4 인접 도메인 베스트 프랙티스 (UX·데이터 동기화·성능·확장 구조)

| 후보 | 영역 | 차용할 패턴 | 판정 |
|---|---|---|---|
| **ec2instances.info** (2.3 중복) | 대규모 가격 비교 정적 사이트 | 공식 API 스크래핑→정적 빌드, CI 아티팩트 재사용, 15년 운영, 표/필터 성능 이슈 #586 교훈 | **선정** |
| **models.dev v2 샤드 API** | 대용량 카탈로그 API | `index.json` hash/bytes 기반 manifest + provider별 샤드 + `If-None-Match` 304 | **선정(03b에서 상세)** |
| **PromptSpend 다중 표면 배포** | 제품 확장 | 같은 코어 엔진을 웹/MCP/VS Code/API/앱이 import, CSP 자동 검증, 대비/CVD CI 테스트 | **선정(03a에서 상세)** |
| **TokenStat·AILookup 피드 보류 정책** | 데이터 신뢰성 | 50% 이상 급변 가격 보류, 7일 초과 스냅샷 보류 | 보조 참고(03a) |
| **peterwwillis/calculate-ai-cost** | 계산기 방법론·정적 배포 | 창별 용량 최소값, 증거 등급, non-comparable 분리, tie 임계치, `file://` 동작 정적 위저드 | **선정(03b에서 상세)** |
| **OpenPrice** | 커스텀 라이선스/수집 파이프라인 | 라이선스 자체가 차용 불가 사례(경쟁화 금지 조항) | 제외(패턴 참고만) |
| **Vantage Cloud Cost Handbook / cur.vantage.sh** | 인접 비용 투명성 | 별도 문서/정의 사이트 — 본 조사 범위 외(`미확인`, 링크만 확인) | 제외 |

### 2.5 실패·정체 사례

| 사례 | 근거(1차 소스) | 실패/정체 원인 요약 | 판정 |
|---|---|---|---|
| **arc53/llm-price-compass** | GitHub 메타(push 2024-12-16, 223★), README(CSV 기반 GPU/토큰 비교), 사이트 SPA 셸 | 자동 동기화 파이프라인·프로비넌스 부재, CSV 수동 편집, 벤치마크/GPU 벤더 다변화 대응 지연, 약 2년 정체 | **선정** |
| **modelindex.io** | Indie Hackers 2026-06-29 "I rebuilt my LLM cost simulator with current pricing" — "the prices went stale... which for a cost tool means it's worse than useless"; 재구축 후 사용량 계측 | 정적 하드코딩 가격이 몇 달 내 무효화 → 가격 도구의 신뢰 붕괴. "수집 파이프라인이 제품"이라는 교훈 | **선정** |
| **bestmodelforyourbudget** | HN 49830866(2026-09-24, 184점, 113댓글): "feature-poor/misleading/outdated repackaging", "Opus 5.5 missing in Coding/Math tabs", "Math frontier GPT-5.2", "cost per token is naive; you want cost per task" | 출시 직후 모델 누락·탭별 갱신 불일치, 토큰 단가 나이브 지수 → 비판. 동시에 "presentation is so much better than Artificial Analysis"라는 칭찬도 존재 | **선정** |
| **llm-list.com** | HN 49830866 댓글: "found outdated entries, GLM 5.3 flash listed several providers as 'free' that weren't free any longer" | 무료/프로모션 만료 미반영 | **선정(동일 사례군)** |
| **Tokencost (AgentOps)** | HN 40710154(2024-06-17, 268점, 76댓글): 비OpenAI 모델 토크나이저 폴백(cl100k)으로 토큰 수 오차 24~65% 지적(예: Gemini 1.5 65%, Mistral 46%) | 토크나이저 미공개 모델에 추정 토크나이저를 적용해 정확 비용 주장 → 신뢰도 논쟁 | **선정(추정·환산 리스크 사례)** |
| **codingplan.fyi 제휴 모델** | README 링크가 `api.dreamfree.space/c/s/...` 제휴 링크, Chat/dreamfree 운영 | 수익화(제휴)와 중립성 긴장. 사용자 이슈(#33 "假的使用次数")에서 쿼터 신뢰 문제 제기 | 보조(안티패턴 후보) |
| **OpenPrice 커스텀 라이선스** | README "未经书面授权，不允许 직접 운영/상업화/竞品화" | 오픈소스 표방과 달리 경쟁 서비스 코드 차용 금지 → 라이선스 리스크 | 보조(안티패턴) |

---

## 3. 선정 기준 및 가중치 (자동 결정)

확인 가능한 1차 소스가 존재하는 후보를 대상으로 아래 가중 점수(1~5)를 적용해 선정했다. 점수는 조사자가 공개 근거를 바탕으로 부여한 상대 평가이며, 각 항목의 근거는 2장 표에 기록했다.

| 기준 | 가중치 | 설명 |
|---|---:|---|
| 직접 관련성 | 40% | ValueRate의 4대 축(Cost per Task, 구독 원장/손익분기, 프로비넌스/자동 검증, 정적 디렉토리+API/SDK)에 대한 직접 대응도 |
| 설계·구현 품질 및 1차 소스 검증 가능성 | 25% | 코드/문서/데이터 스키마를 직접 열람해 차용 패턴을 추출할 수 있는가 |
| 유지보수 활성도 | 15% | 최근 push/릴리스/이슈 대응, 자동화 파이프라인 유무 |
| 사용자 신호·규모 | 10% | 스타, 다운로드, HN/이슈 반응, 데이터 규모 |
| 라이선스·차용 적합성 | 10% | MIT/Apache/CC-BY 등 차용 가능성, 경쟁 제한 조항 유무 |

### 3.1 최종 선정 결과

**A. 핵심 벤치마크 톱 3 (Phase 3·4에서 최우선 대조)**
1. **PromptSpend** — 프로비넌스 신뢰 순서, 일일 재검증, 불일치 플래그, 정정/가격 변경 피드, 다중 표면(MCP/VS Code/API/앱), 접근성·CSP·성능 예산 CI, 2,864 테스트, MIT.
2. **models.dev** — TOML 원장 구조(`base_model` override 상속), `bun validate`/`v1:check` 호환성 게이트, v2 샤드 API(hash+304), 거대한 생태계 채택(8,112★, opencode/AI SDK).
3. **Artificial Analysis** — 독립 측정 기반 **Cost per Intelligence Index Task** 방법론, 828개 모델, Intelligence vs Cost per Task 파레토 시각화, 유료 API/Data Platform.

**B. 직접 경쟁 상용 서비스 (03a에서 1:1 대조)**
- LLM Pricing (llmpricing.dev)
- Price Per Token (pricepertoken.com)
- codingplan.fyi (wmpeng/codingplan)
- 구독 vs API 손익분기 계산기 클러스터: ToolColumn, measuredlab, capitalandcompute

**C. 오픈소스·인접 도메인 (03b에서 1:1 대조)**
- simonw/llm-prices (가격 이력 JSON 원장)
- peterwwillis/calculate-ai-cost (손익분기 방법론·증거 등급)
- supercli-site/awesome-coding-plan (수동 검증+자동 랭킹 하이브리드, CC-BY-4.0)
- vantage-sh/ec2instances.info (대규모 가격 비교 정적 사이트 운영)

**D. 실패·정체·사용자 피드백 (03c에서 1:1 대조)**
- arc53/llm-price-compass
- modelindex.io
- bestmodelforyourbudget / llm-list.com
- Tokencost
- GitHub Issues(models.dev #3025, litellm #11364 등, codingplan #33/#55, llm-prices #8/#10/#58, ec2instances #586), Hacker News 5개 스레드, Reddit r/LLMDevs 1건, Indie Hackers 1건

### 3.2 제외 사유 요약

- **OpenPrice**: 커스텀 라이선스가 경쟁 서비스 운영·코드 차용을 금지 → 차용 불가, 애그리게이터 수익 모델·수집 아키텍처만 참고.
- **EasiAPI / Grandet / AI Stats Live / AILookup / TokenStat / Portkey-AI/models / GenAI Prices / LiteLLM**: 1차 출처 검증 원칙과 결이 다르거나(중계·최저가), 이미 ValueRate가 데이터 소스로 사용 중이거나, 코드/방법론 1차 소스 접근이 제한적. 핵심 차용 패턴(교차 검증, 피드 보류, 샤드)은 보조 인용.
- **Nilyx / apicostcalc / modelpricer / IacuWise / costpertoken.dev**: 단일 페이지 계산기 또는 초기 단계로 설계 깊이·검증 가능성이 낮음.
- **llm-price-compass 이외 정체 저장소**(다수 stars < 20): 유지보수 신호 부족으로 제외.

---

## 4. Phase 2 자동 결정 내역

| 결정 항목 | 선택한 추천 값 | 근거 |
|---|---|---|
| 조사 기준 시각 | 2026-12-26 UTC | 시스템 제공 날짜 및 GitHub/사이트 최신 데이터(2026-12-24~26)와 정렬 |
| 후보 선정 방식 | 가중 점수(직접 관련성 40%, 설계 품질 25%, 유지보수 15%, 사용자 신호 10%, 라이선스 10%) | 확인 가능한 1차 소스만으로 비교 가능하도록 정량 기준화 |
| 핵심 벤치마크 수 | 톱 3(PromptSpend, models.dev, Artificial Analysis) + 카테고리별 4~5개 | "무제한 깊이" 요구와 1차 소스 검증 한계의 균형 |
| 계산기 클러스터 처리 | ToolColumn을 대표로 선정하고 measuredlab/capitalandcompute를 보조 비교 | 셋 모두 2026-12월 갱신·공개 방법론 보유, 직접 경쟁도 높음 |
| 라이선스 차용 가능성 기준 | 코드 차용은 MIT/Apache/CC-BY만 허용, 방법론·아이디어는 출처 표기 후 참고 | 법적 리스크 회피. OpenPrice 등 커스텀 제한 라이선스 제외 |
| 제외 저장소 처리 | 제외 사유를 3.2에 명시하고, 패턴이 유용한 경우 "보조 참고"로 Phase 3에 인용 | 발굴 전수성과 선별 근거 동시 확보 |
| 실패 사례 포함 | 4개 저장소/서비스 + HN·이슈·Indie Hackers 사용자 피드백 | "실패·정체 사례" 및 "실제 사용자 피드백" 축을 1차 소스로 충족 |
