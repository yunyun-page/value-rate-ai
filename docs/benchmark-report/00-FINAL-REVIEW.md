# Phase 4. 최종 종합 검토물 — ValueRate AI 벤치마킹 & 고도화 청사진

- 작성 기준일: 2026-12-26 (UTC)
- 기준 커밋: `ef216f9` (`main` = `origin/main`, clean)
- 근거 문서: [`01-as-is-baseline.md`](./01-as-is-baseline.md), [`02-discovery-and-selection.md`](./02-discovery-and-selection.md), [`03-deep-dive-analysis.md`](./03-deep-dive-analysis.md), [`03a-direct-competitors.md`](./03a-direct-competitors.md), [`03b-open-source-repos.md`](./03b-open-source-repos.md), [`03c-failures-and-user-feedback.md`](./03c-failures-and-user-feedback.md)
- 표기 규칙: 확인되지 않은 사항은 `미확인`. 코드 경로는 저장소 루트 기준.

---

## 1. Executive Summary & 자동 결정 내역

### 1.1 현재 프로젝트의 객관적 위치

ValueRate AI는 "AI 모델·구독 요금제 1차 출처 원장 + 작업당 가성비 + 머신 리더블 API + 자동 수집/격리 운영"이라는 조합에서 **조사 대상 중 도메인 모델링·검증·운영 자동화의 깊이가 가장 높은 축**에 속한다.

- **강점(1차 소스 확인)**:
  - 1차 공식 도메인 화이트리스트(`shared/schema.ts` `FIRST_PARTY_DOMAINS`)와 2차 도메인 차단, HTTPS 강제, 인용문 토큰 겹침 검증(`shared/evidence.ts`), SSRF 방지(`shared/safe-fetch.ts`), 이상치 격리 PR·전역 게이트·3회 실패 이슈(`.github/workflows/daily-sync.yml`).
  - 가격 모델의 정밀도: Off-Peak UTC 스케줄, 배치 할인 비중첩, 장문 컨텍스트/캐시 쓰기 미공개 플래그, `:free` 유료 단가 금지, 할인율 ±1%p 불변조건(`shared/schema.ts`, `shared/pricing.ts`).
  - 구독 원장·손익분기·포트폴리오 비교·제약 최적화·2-티어 라우팅·라우터 정책 내보내기(LiteLLM/OpenRouter/Portkey/ValueRate) + zero-dependency SDK/CLI(`shared/calculator.ts`, `shared/optimizer.ts`, `shared/router-export.ts`, `packages/sdk`).
  - 정적 API 8종 + OpenAPI 3.1 + `llms.txt` + RSS + JSON-LD, 접근성/레이아웃/보안 테스트 39개.
- **약점(1차 소스 확인)**:
  - 데이터 규모: 모델 54종(활성 52), 플랜 19종, 브리핑 12건. `first-party-doc`는 22/54(40.7%), `static-seed` 8종(14.8%).
  - 발견성·확장 채널: 모델/플랜 정적 상세 라우트·가격 이력 탐색 UI·다국어·다크모드·MCP/IDE 확장/모바일/알림·사용자 계측/정정 채널 부재.
  - 성능·유지보수: `client:load` 5개 Island, `client.BqAL8Wt4.js` 203.5KB, `/calculator` HTML 144.9KB, `/models` 116.1KB, 폰트 `.woff`+`.woff2` 중복; `scripts/sync.ts` 6,504줄, `WorkloadOptimizer.tsx` 2,508줄, `island-props.ts` 수동 프로젝션 584줄.
  - 구독 쿼터의 구조화 부재: `quotaType`/`quotaSummary` 문자열 중심이라 5시간/주간/월간 창·용량 병목·팀/좌석 계산 불가.

시장(사용자 피드백 1차 소스)은 정확히 ValueRate의 방향을 지지한다: "당신이 원하는 것은 cost per task", "토큰 단가 지수는 나이브하다", "월정액 토큰 패키지에서 모델별 토큰/비용을 계산해달라"(HN 49830866), "프로모션 가격은 만료일이 있어 자동 전환되어야"(Reddit), "가격 이력·타임스탬프를 달라"(HN 44682465). 동시에 가장 큰 이탈 트리거는 **낡거나 틀린 가격**과 **커버리지 누락**이다.

### 1.2 가장 치명적인 격차 5가지

| 순위 | 격차 | 근거(1차 소스) | 영향 |
|---:|---|---|---|
| 1 | **구조화된 구독 쿼터 창 부재(5h/주/월/일·공유 풀·Estimate 분리)** | `data/plans.json` 19건 중 `monthlyCreditAllowanceUsd` 5건, 나머지는 `quotaSummary` 문자열. vs calculate-ai-cost `effective_capacity=min(5h×35.2, 주×4.4, 월)`, codingplan 5h/주/월 토큰 창·"알 수 없음 vs 독립 제한 없음", measuredlab 한도 벽(peak×window) | "내 구독이 언제 이득인가"의 핵심 계산을 플랜 대부분에서 못 함. 사용자 요구(토큰 패키지 손익분기) 미충족 |
| 2 | **커버리지·신선도 격차(모델 54·플랜 19 vs 808~10,273 모델·118~150 플랜)** | models.dev 8,112★/수천~만 엔트리, Price Per Token 808+ 모델, codingplan 43 플랫폼·150 플랜, awesome-coding-plan 118/59 | 신모델·신요금제 누락이 최대 이탈 트리거(HN 49830866 Opus 5.5 1일 누락 비판, codingplan 이슈 추가 요청 다수) |
| 3 | **발견성·배포 표면 부재(정적 상세 페이지·가격 이력 UI·MCP/IDE/알림·다국어)** | `src/pages/`에 동적 상세 라우트 없음; `changes.json`만 있고 이력 페이지 없음; MCP/VS Code/앱/알림 없음; PromptSpend 516 정적 페이지·MCP(4,775 다운로드)·VS Code(8,766), Price Per Token 20+ 엔드포인트·MCP | SEO·공유·에이전트 소비·재방문(알림)에서 열위. 사용자가 "가격 변경을 알려주는" 채널로 이탈 |
| 4 | **성능·하이드레이션 비용(전면 `client:load`, 203.5KB client 청크, HTML 96~145KB, 폰트 중복)** | `dist/` 실측; PromptSpend 초기 ~100KB gzip/CI 105KB 상한·3MB 토크나이저 지연 로드; ec2instances.info #586 표 렌더링 성능 이슈 | 모바일 체감 속도·Core Web Vitals 열위, 모델 수 증가 시 악화. 성능 회귀를 막는 예산 CI 없음 |
| 5 | **관측성·피드백 루프 부재(사용자 계측 0, 공개 정정/불일치 플래그/제보 채널 없음)** | `src/` analytics/telemetry 매치 0건; PromptSpend 공개 정정 페이지·불일치 플래그·가격 변경 피드, models.dev #3025(1차 페이지 불일치 제보), IndieHackers modelindex("계측 없이 수요 판단 못 함") | 낡은 가격·사용성 문제를 조기에 못 잡고, 신뢰(투명성) 서사에서 PromptSpend/FactQuire류에 밀림 |

### 1.3 가장 강력한 벤치마크 톱 3

1. **PromptSpend** (https://promptspend.com/, MIT, https://github.com/AndrewAvery7/promptspend)
   - 이유: "가격 파이프라인이 제품"이라는 원칙 아래 (a) 출처 우선순위(벤더 페이지 > LiteLLM > OpenRouter 교차확인 전용), (b) 불일치 플래그·게시 보류(fail closed), (c) 공개 정정/가격 변경 피드, (d) 프로비넌스 내장 카탈로그 스키마 v2, (e) 단일 비용 엔진을 웹/MCP/VS Code가 공유, (f) 2,864 테스트·Playwright 4뷰포트+axe·대비/CVD/CSP/번들 예산 CI, (g) 516 정적 SEO 페이지. ValueRate가 즉시 차용할 수 있는 범위가 가장 넓고 라이선스가 MIT.
2. **models.dev** (https://models.dev, MIT, https://github.com/anomalyco/models.dev, 8,112★)
   - 이유: 랩/호스트 2계층 TOML 원장 + `base_model` 상속/override + `bun validate`/`v1:check` 호환 게이트 + v2 샤드 API(hash manifest, `If-None-Match`/304) + 대규모 생태계 검증(opencode/AI SDK). ValueRate의 커버리지 확장과 API 성능·호환성 문제를 동시에 해결하는 설계 청사진.
3. **Artificial Analysis** (https://artificialanalysis.ai/models)
   - 이유: "Cost per Intelligence Index Task"라는 실측 기반 작업당 비용 정의(입력/캐시 히트/캐시 쓰기/추론/응답 토큰), 9개 평가 지수·52개 평가·도메인 인덱스·속도/TTFT/출력 토큰 효율·828 모델. ValueRate의 "가정 기반 작업당 비용"을 실측 프로파일과 병행시켜 신뢰·정확도를 끌어올리는 방법론 벤치마크.

(보조 핵심: 구독 원장·손익분기는 **calculate-ai-cost**·**codingplan.fyi**·**ToolColumn/measuredlab**이 최고 참고, 대규모 가격 비교 운영은 **ec2instances.info**, 가격 이력은 **llm-prices**, 수동 검증+문서 생성은 **awesome-coding-plan**.)

### 1.4 조사 중 에이전트가 자율 결정한 항목 및 근거 (자동 결정 내역)

| # | 결정 항목 | 선택한 추천 값 | 근거 |
|---:|---|---|---|
| 1 | 조사 기준 시각 | 2026-12-26 UTC | 시스템 제공 날짜 및 1차 소스 최신 갱신일(2026-12-24~26)과 정렬 |
| 2 | 코드 수정 범위 | `docs/benchmark-report/` 신규 파일만 작성 | 임무 규칙(기존 코드 읽기 전용) 준수 |
| 3 | Git 동기화 | `git fetch` 후 `main`이 `origin/main`과 동기화·clean 확인, `pull` 미실행 | AGENTS.md 규칙(clean & behind일 때만 pull) |
| 4 | 후보 발굴 범위 | 4개 카테고리 전수 스캔, GitHub 검색 쿼리 5종+저장소 확인 15+개, 웹 검색 6회, 1차 페이지 15+개 | "무제한 완전 자율" 요구와 1차 소스 검증 가능성의 균형 |
| 5 | 선정 스코어링 | 직접 관련성 40% / 설계 품질·1차 검증 가능성 25% / 유지보수 15% / 사용자 신호 10% / 라이선스 10% | 공개 근거만으로 비교 가능한 정량 기준 |
| 6 | 핵심 벤치마크 톱 3 | PromptSpend, models.dev, Artificial Analysis | 각각 신뢰 파이프라인·데이터 인프라·실측 방법론의 최고 레퍼런스 |
| 7 | 구독 계산기 클러스터 처리 | ToolColumn 대표 + measuredlab·capitalandcompute 보조 비교 | 2026-12월 갱신·공개 방법론·직접 경쟁도 기준 |
| 8 | 라이선스 정책 | 코드 차용은 MIT/Apache/CC-BY만, 불명확(llm-prices)·커스텀 제한(OpenPrice)은 방법론만 참고 | 법적 리스크 회피 |
| 9 | 실패 사례 선정 | llm-price-compass(정체), modelindex(낡은 가격), bestmodelforyourbudget/llm-list(갱신 불일치·무료 만료), Tokencost(토크나이저 오차) | "실패·정체 사례" 축과 사용자 피드백을 1차 소스로 충족 |
| 10 | 미확인 처리 | 1차 소스에서 확인 못 한 항목은 추측하지 않고 `미확인` 표기 | 임무 규칙 5 |
| 11 | 비교 매트릭스 범위 | 직접 경쟁 8개(클러스터 포함)·오픈소스/인접 5개·실패/정체 4개 서비스 + 현재 프로젝트 | 선정 기준 통과 대상 전량 1:1 대조 |
| 12 | To-Be 우선순위 | Track A(즉시·고임팩트) 8개, Track B(차별화) 10개, Track C(구조 리팩토링) 7개 | 치명 격차 5개와 차용 우선순위에 정렬 |
| 13 | Breaking Change 판정 | 스키마 필드 추가는 optional/backward-compatible로 설계, 라우팅·API 봉투 변경은 버전 병행(`/api/v1` 유지+`v2` 신설) | 기존 소비자(클라이언트·SDK·API 사용자) 보호 |
| 14 | 인용 깊이 | HN/Reddit/Indie Hackers는 확인된 원문 발췌만 인용, 비공개 서비스 내부 구조는 `미확인` | 과장·추측 금지 |
| 15 | 보고서 분할 | `01`, `02`, `03`+`03a/b/c`, `00-FINAL-REVIEW` 7개 파일 | 채팅 토큰 한계와 무관하게 원문 보존 |

---

## 2. 종합 비교 매트릭스

### 2.1 직접 경쟁 상용 서비스

| 항목 | **현재 프로젝트 (ValueRate AI)** | Artificial Analysis | PromptSpend | LLM Pricing | Price Per Token | codingplan.fyi | ToolColumn(손익분기) | measuredlab | capitalandcompute |
|---|---|---|---|---|---|---|---|---|---|
| **기능** | 작업 프리셋 7종 작업당 비용·가성비 점수(65/35)·파레토, 구독 원장 19·손익분기·크레딧 초과 과금·포트폴리오, 제약 최적화·2-티어 라우팅·라우터 내보내기 4형식, 멀티모달 네이티브, Off-Peak/배치/장문/캐시쓰기 플래그, 브리핑, API 8종·OpenAPI·SDK/CLI | 실측 Cost/Intelligence Task, 9평가 지수·52평가·6도메인·속도/TTFT/출력토큰, 828 모델. 구독 없음 | 221 모델·24 제공자, 프롬프트·토크나이저·캐시쓰기·장문·추론·프로모션 만료·무료 티어·Receipt·알림·MCP/VS Code/앱/API. 구독 없음 | 호스트별 가격·최저가·스프레드·blendedTrusted·AA 지표·taskCost·OpenRouter 사용량·정적 JSON/llms.txt. 구독 없음 | 808+ 모델·20+ 엔드포인트·무료 56·가격 이력/트렌드·구독 계산기/디렉토리·MCP·플레이그라운드·투표 | 43 플랫폼·150 플랜·220 모델·3,104 관계, 5h/주/월 창·공유 풀·종합 단가·공지/변경 예고·공개 JSON 5종 | 12도구·프리셋 4종·턴/일·캐시 적중률·손익분기 턴/일·롤링 캡 고지 | 팀 좌석·활성률·피크/시간·한도 창·한도 벽·손익분기·가격 읽은 날짜·원문 인용 | 모델·작업·빈도·플랜별 손익분기 표·"range not a point"·한도 초과 평탄화 고지 |
| **UX/디자인** | 원장 표·1위 스포트라이트·툴팁·키보드 Escape·a11y/토큰 테스트·URL 상태·모바일 스택·라이트 단일·한국어 | 파레토/가치지도 차트·모델/제공자 선택·긴 대시보드·과밀·영어 | 4뷰+Receipt, 출처/확인일 히어로, Cmd+K, value map, Learn, 대비/CVD/터치/폰트 CI, 강제 추적 픽셀 | 다국어/통화 내비·정적 JSON. 세부 UI `미확인` | 대형 표·캡 필터·컬럼 선택·상세/비교/플레이그라운드·디렉토리 허브·광고 | 다중 페이지 허브+자동 생성 README 대형 표·선택 위저드·오늘의 업데이트 | 한 화면 즉시 계산·문장형 판정·프리셋·슬라이더 | 팀/한도 벽 시각화·원문 인용·소스 날짜 | 선택형 계산기·플랜 표·명확한 고지·모바일 `미확인` |
| **아키텍처** | Astro 7 static+React 19 Islands+Zod 4+Node scripts, `shared/*` 도메인 엔진, 정적 API+SDK, GitHub Actions 매시간 sync+격리 PR, Cloudflare Pages | 비공개. 자체 평가 하네스 6h/18h, Data API v2 | 순수 엔진+프로비넌스 스키마+단일 원천을 MCP/VS Code가 import, 516 정적 페이지, 모노레포, 파이프라인=제품 | 정적 사이트+빌드 타임 업스트림 병합(models.dev/AA/OpenRouter) | 비공개. 공식 API+OpenRouter 일일 수집 | 공개 JSON 단일 원천+README/사이트 렌더, MIT | 비공개 웹 계산기 | 비공개 웹 계산기 | 비공개 웹 계산기 |
| **성능 전략** | 페이지네이션 20/12·지연 카탈로그 fetch·`client:visible` 1개·SWR 캐시. ○ `client:load` 5개·client 청크 203.5KB·HTML 96~145KB·폰트 중복·예산 CI 없음 | 차트 다수·성능 실측 `미확인` | 초기 ~100KB gzip·CI 105KB 상한·3MB 토크나이저 지연 로드·정적 CDN | CDN 정적 JSON·쿼터 없음 | 대형 표·성능 실측 `미확인` | 정적 사이트 | `미확인` | `미확인` | `미확인` |
| **라이선스/가격** | 무료·무광고, 저장소 코드 MIT(SDK), 데이터 자체 제작 | 상용, Data Platform 약관·API 키, 데이터 재사용 조건 `미확인` | MIT(코드), 이력 CSV CC BY 4.0, 무료·계정 없음(추적 픽셀 존재) | 데이터 CC BY 4.0, 무료·무키 API | 무료+광고/스폰서·뉴스레터 | MIT 코드, 무료(제휴 링크 수익) | 무료 웹 도구 | 무료 웹 도구 | 무료 웹 도구 |
| **핵심 강점** | 도메인 모델링·1차 검증·자동 격리·최적화/라우팅·SDK | 실측 작업당 비용·독립 벤치마크 깊이 | 신뢰 파이프라인·프로비넌스·다중 표면·접근성/성능 CI | 호스트별 최저가·정적 JSON·AA 지표 | 커버리지·가격 이력·툴 생태계·SEO | 구독 커버리지·쿼터 창·변경 예고 | 직관적 손익분기·롤링 캡 정직성 | 팀 시나리오·한도 벽·원문 인용 | 단순 명료한 손익분기·한계 고지 |
| **핵심 약점** | 커버리지 54/19, 상세 페이지·가격 이력 UI·MCP/알림·다크모드/영어 없음, 성능 예산·계측 부재, sync 6,504줄 | 구독 없음·과밀 UI·한국어 없음 | 구독 없음·공개 스타 1·프라이버시 추적 픽셀 | 1차 검증 계층 없음·구독 없음 | 나이브 단가 지수·출시 당시 오류·광고 밀도 | 제휴 편향·할당량 추정·중국 중심 | 구독 원장·과금 정책 깊이 낮음 | 범위 제한(팀 계산기) | 범위 제한·모델 수 적음 |

### 2.2 오픈소스·인접 도메인·실패 사례

| 항목 | **현재 프로젝트 (ValueRate AI)** | models.dev | simonw/llm-prices | calculate-ai-cost | awesome-coding-plan | ec2instances.info | llm-price-compass(실패) | modelindex.io(정체) | bestmodelforyourbudget / llm-list | Tokencost(실패·논쟁) |
|---|---|---|---|---|---|---|---|---|---|---|
| **기능** | (위 동일) | 랩/호스트 원장, `base_model` 상속, v1/v2 API·샤드·`decision`·`canonical_model_id`. 가격 이력·구독 없음 | `price_history` 반열린 구간·`cache_write` TTL별·`cache_storage_per_hour`·JSON 2종·~200 가격. 구독·작업당 비용 없음 | 5h/주/월 창 용량·min 창·Estimate/non-comparable 3분류·증거 등급 A~D·kWh·최악 케이스·동률 $0.50·보고서 12종·`file://` 위저드 | 套餐 118·API 59·랭킹 137, 검증일·공식 출처, 쿼터 원문 전사, 프로모션 병기, README 자동 생성 | EC2/Azure/GCP 대규모 인스턴스 가격/스펙 비교·필터·정렬, Go 스크래퍼, 15년 | GPU 벤치마크 vs 토큰 단가, CSV 원장, 대시보드 SPA 셸 | 프로덕션 LLM 비용 시뮬레이터(시나리오·토큰 가정·월 비용). 가격 stale 후 재구축 | 일일 갱신 예산별 모델 추천·토큰 단가 지수. 탭별 갱신 불일치 | 400+ LLM 토큰 가격 계산 라이브러리. 토크나이저 폴백 추정 |
| **UX/디자인** | (위 동일) | 디렉토리·API 문서·기여 가이드 (`미확인` 세부) | 한 장의 표+계산기+JSON, 단순·경량 | 정적 위저드·카드별 "왜 이 순위" 문장·커버리지 경고·not ranked | README 자동 대형 표+사이트·"숫자 읽는 법" 카피 | 대형 표·필터·정렬, Firefox 성능 이슈 이력 | SPA 셸만 응답(511바이트), 데이터 정체 | "추측 없이" 재구축, 계측 강조 | presentation 칭찬(HN)·복잡도 낮음·갱신 신뢰 훼손 | 라이브러리 API·툴 중심 |
| **아키텍처** | (위 동일) | TOML 원장+스키마 v2+`validate`/`v1:check`+샤드 API+`packages/core`/`web` | 벤더 JSON→`build.py`→`current-v1`/`historical-v1`→Cloudflare Pages | `data/*.json`+`catalog.py` 단일 로더+`make` 전체 재생성+`make test`+CSV/리포트/위저드 생성 | TS+`data/*.json`+`render-readme.mjs`+`pnpm check`+PR 검증일 | Go 스크래퍼/Next.js/R2+Worker/CI 아티팩트/Sentry·GTM 옵션 | CSV 수동·자동 파이프라인·프로비넌스 부재 | 단일 소스·자동화·계측 부재(자체 고백) | 추출·갱신 파이프라인 신뢰 문제 | 비용 딕셔너리+토크나이저 유틸 |
| **성능 전략** | (위 동일) | provider 샤드·hash manifest·HEAD/304·override 전용 저장 | 정적 JSON·Cloudflare Pages·소형 | 평문 `window.WIZARD_DATA`·서버 호출 없음 | 정적 614KB·README 대형 | 정적 R2+Worker·빌드 ~30분·표 성능 이슈 #586 | 정적 SPA | `미확인` | `미확인` | 라이브러리(번들 소형) |
| **라이선스/가격** | (위 동일) | MIT, 무료·공개 | **라이선스 없음(null)**·무료·공개 | MIT, 무료·공개 | CC-BY-4.0(데이터·문서), 무료·공개 | MIT(OG 이미지 예외), 무료·광고 제거 옵션 | MIT, 무료 | 비공개 서비스 | 비공개 서비스 | 오픈소스(패키지), 무료 |
| **핵심 강점** | (위 동일) | 2계층 원장·상속·샤드 API·호환 게이트·생태계 | 가격 이력·캐시 TTL·JSON 버저닝·단순함 | 손익분기 방법론 최고·증거 등급·재현성 | 정직한 수동 검증+문서 자동화+오해 방지 | 15년 대규모 가격 비교 운영·수집/렌더 분리 | 초기 콘셉트(GPU vs 토큰) | 계측·재구축 교훈 | 단순한 "예산별 최적" UX | 토큰 카운팅 유틸 인지도 |
| **핵심 약점** | (위 동일) | 가격 이력·구독 없음·1차 불일치·open issues 567 | 라이선스 불명확·수동 갱신·구독/작업당 비용 없음 | 모델/플랜 수 적음·신규(1인) | 자동 수집 가격 부재·중국 중심·피드백 적음 | 표 성능·관측성 옵션 의존·빌드 시간 | 2년 정체·수동 CSV·프로비넌스 부재 | 스냅샷 가격 stale | 갱신 불일치·무료 만료 미반영·나이브 지수 | 토크나이저 오차 24~65%·정확성 주장 논쟁 |

---

## 3. 차용할 베스트 프랙티스 vs 절대 피해야 할 안티패턴

### 3.1 데이터·신뢰 영역

**차용(Best Practices)**
1. **출처 우선순위 명문화 + 불일치 플래그**: PromptSpend "손 검증 벤더 페이지 > LiteLLM(피드 라벨) > OpenRouter(교차확인 전용, 숫자 변경 금지)", 불일치 시 `needsReview`+양쪽 숫자 노출. → ValueRate `pricingProvenance.tier`에 "불일치 플래그(`conflict`)"와 `verificationSource`를 추가.
2. **파이프라인 실패 시 게시 보류(fail closed)**: PromptSpend "소스 누락·카탈로그 급감 시 아무것도 게시하지 않고 실패". models.dev `bun validate`/`v1:check`. → ValueRate는 이미 sync fail-closed·리뷰 PR이 있으나, **빌드/배포 단계에서도 API 출력 회귀 게이트**를 추가.
3. **가격 이력의 반열린 구간 + TTL별 캐시 쓰기 + 캐시 스토리지**: llm-prices `from_date`(포함)/`to_date`(배타), `cache_write{5m,30m,1h,12h}`, `cache_storage_per_hour`. → ValueRate `ModelSchema`에 `priceHistory[]`, `cacheWriteByTtl`, `cacheStoragePerHour` 추가.
4. **1차 공식 문서 원문 인용·감사**: models.dev #3025가 보여주듯 대형 카탈로그도 1차 페이지와 불일치가 난다. ValueRate `shared/evidence.ts`의 인용 검증을 **공개 정정 로그·검증 비율 대시보드**로 승격.
5. **쿼터를 지어내지 않기**: calculate-ai-cost "Tracked but Not Ranked", ToolColumn/measuredlab "롤링 캡의 토큰 상한을 지어내지 않음", awesome-coding-plan "요청 수를 토큰으로 임의 환산하지 않음". → ValueRate `quotaWindows`는 `unit`과 `published`/`estimated`/`unranked` 구분 필수.
6. **가격 급변 보류·신선도 보류**: TokenStat "50% 이상 급변은 검증까지 보류", AILookup "7일 초과 스냅샷 보류". → ValueRate 이상치 게이트에 이미 유사 기능, "신선도 보류" 규칙을 UI/API에 명시.
7. **프로모션 만료·1차 가격 병기**: awesome-coding-plan "首月/首期" 병기, Reddit "만료일 자동 전환". → ValueRate `PlanSchema`/`ModelSchema`에 `promotionPriceUsd`, `promotionEndsAt`, `listPriceUsd`.

**안티패턴(Avoid)**
1. **스냅샷 하드코딩·수동 CSV**(llm-price-compass, modelindex 초기): 몇 달 내 무효화 → "비용 도구에서 틀린 숫자는 쓸모없음보다 나쁘다."
2. **갱신 불일치**(bestmodelforyourbudget 탭별 누락, llm-list 무료 만료 미반영): "daily updated" 주장과 실제 반영 시점이 다르면 즉시 신뢰 붕괴.
3. **추정을 사실처럼 표기**(Tokencost 토크나이저 폴백 24~65% 오차, 나이브 blended 단가 지수): 가정·오차·제외 항목을 결과 옆에 명시하지 않는 것.
4. **조용한 불일치 해결**: 두 소스가 다를 때 하나를 임의 선택. PromptSpend·Tokencost 사례가 경고.
5. **수익화가 데이터 중립성을 오염**(codingplan.fyi 제휴 링크, Price Per Token 광고/스폰서): 정렬·노출이 수익과 얽히면 신뢰 리스크. ValueRate는 무광고·무제휴를 명시적 브랜드 약속으로 유지.
6. **추적 픽셀 강제**(PromptSpend GA4/Meta/LinkedIn/Clarity 무동의): 프라이버시 서사와 충돌. ValueRate는 최소·프라이버시 친화 계측만.

### 3.2 UX/UI 영역

**차용**
1. **결과 옆 "가정·제외 항목·마지막 확인일" 전면 표시**(PromptSpend, ToolColumn, measuredlab, capitalandcompute) 및 **"왜 이 순위/답인지" 문장**(calculate-ai-cost).
2. **정적 상세/비교 페이지 대량 생성**(PromptSpend 516페이지, Price Per Token 모델/엔드포인트 페이지, codingplan 모델/플랫폼/요금제 페이지) → SEO·공유·딥링크.
3. **주의 집중 요약 → 상세**: ValueRate의 "1위 스포트라이트+상위 8행"은 HN에서 칭찬받은 단순 제시 방향과 일치. 여기에 "왜 1위인가" 문장과 커버리지 경고를 추가.
4. **접근성·시각 회귀 CI**: PromptSpend 대비 4.5:1 테스트(`tokens.css` 직접 읽기), 색각 이상(protanopia/deuteranopia) 시뮬레이션, 터치 44×44·포인터 24×24·12px 미만 금지·320px 가로 스크롤 없음, 포커스 반환, JS/CSS 모두 reduced-motion, Cmd/Ctrl+K.
5. **알림·피드**: PromptSpend Atom/PR/브라우저 푸시/이메일, codingplan 변경 예고 캘린더, Price Per Token 가격 이력/트렌드.
6. **팀/한도 벽 시각화**(measuredlab)와 **프리셋/슬라이더 즉시 계산**(ToolColumn/계산기 클러스터).
7. **다국어·통화 선택**(LLM Pricing), **커맨드 팔레트**(PromptSpend), **다크모드**(PromptSpend 테마).

**안티패턴**
1. 과밀 대시보드(Artificial Analysis에 대한 HN "내가 분석하고 알아내야 한다") — 차트·지표를 첫 화면에 다 쏟지 말 것.
2. 광고·배너로 표 가독성 훼손(Price Per Token).
3. 권한/알림 폼이 동작하지 않는데 렌더링(PromptSpend README 원칙 "No enabled control that does nothing" — 반대로 지켜야 할 원칙).
4. 한국어 단일·라이트 단일로 장기 사용 피로(현재 ValueRate 한계).

### 3.3 아키텍처·코드베이스 영역

**차용**
1. **랩/호스트 2계층 원장 + 상속/override**(models.dev): 모델 고유 사실과 호스트별 제공·가격 분리.
2. **순수 도메인 엔진 + UI 분리**(PromptSpend `src/lib/engine/`, calculate-ai-cost `scripts/catalog.py`): 모든 표면(웹/API/SDK/MCP)이 같은 엔진 import.
3. **단일 로더·단일 진실 원천·`make` 재생성**(calculate-ai-cost): README/보고서/위저드/API가 데이터 변경 시 자동 재생성.
4. **파이프라인 스테이지 분리 + 수집 아티팩트**(ec2instances.info Go 스크래퍼/Next.js/CI 아티팩트): `sync.ts` 6,504줄을 수집/매칭/벤치마크/게이트/브리핑 스테이지로 분리.
5. **API 버저닝·하위 호환 게이트**(models.dev `v1:check`, llm-prices `current-v1.json`), **샤드 manifest+hash+304**(models.dev v2).
6. **카탈로그 스키마에 프로비넌스 내장**(PromptSpend `provenance{source,lastVerified,lastChanged,verifiedUrl}`, `aliasOf`, `stale`, `needsReview`).
7. **데이터 게이트 + 문서 생성**(awesome-coding-plan `pnpm check`+`render-readme.mjs`).

**안티패턴**
1. 단일 파일 모놀리스(`sync.ts` 6,504줄)와 대형 컴포넌트(2,508줄 등) — 테스트·리뷰·확장 비용 증가.
2. 수동 프로젝션 타입 다중 정의(`island-props.ts` 584줄 + 중복 Zod 필드) — 스키마 변경 누락 위험.
3. 라이선스 불명확 코드(llm-prices)·경쟁 금지 커스텀 라이선스(OpenPrice) 차용.
4. 업스트림 병합 결과를 검증 없이 재배포(LLM Pricing) — 오류 전파.

### 3.4 성능 영역

**차용**
1. **번들 예산 CI**(PromptSpend 초기 ~100KB gzip, 105KB 초과 시 실패 — README 배지 119KB 표기는 불일치로 기록) + 대용량 토크나이저 지연 로드 패턴.
2. **샤드 API + 조건부 캐싱**(models.dev v2 hash/`If-None-Match`)으로 69.4KB/147KB/210.8KB 단일 JSON 축소.
3. **정적 사이트에서 경량 데이터(`window.WIZARD_DATA`)**·`file://` 동작(calculate-ai-cost) — 서버 호출·거대 인라인 JSON 회피.
4. **표 성능 함정 대비**(ec2instances.info #586): 가상화·지연 렌더·검색 디바운스·페이지네이션 유지.
5. **폰트 최적화**: `.woff2` 단일화(현재 `.woff`+`.woff2` 약 146KB 중복), 폰트 preload 최소화, 한글 서브셋 유지.

**안티패턴**
1. 전면 `client:load` 하이드레이션 + 인라인 대형 JSON(현재 계산기 144.9KB HTML).
2. 성능 회귀를 측정하지 않는 것(현재 예산·실측 gzip 수치 없음).
3. 대형 표 무가상화로 수천 행 렌더(ec2instances.info가 겪은 문제).

### 3.5 안정성·보안·운영 영역

**차용**
1. **공개 정정/불일치 로그 + 가격 변경 피드**(PromptSpend `/corrections/`, `/changes/`, Atom) + "잘못된 가격=최고 심각 버그" 정책.
2. **CSP 자동 생성·검증 스크립트**(PromptSpend `npm run check:csp`), **색각/대비 CI**, **Playwright 4뷰포트+axe**, **2,864 테스트·커버리지 임계치**.
3. **에러 모니터링 옵션**(ec2instances Sentry, Slack 경고), **프라이버시 친화 계측**(Cloudflare Web Analytics 등) + 계측 이벤트 설계(modelindex 교훈).
4. **수집 실패 격리·재시도·동시성 제한**(ValueRate 이미 강점) + **API 출력 호환 게이트**·**계약 테스트**.

**안티패턴**
1. 관측성 0으로 사용자 문제를 모른 채 운영.
2. 검증되지 않은 자동 대량 반영(Price Per Token 출시 오류, models.dev #3025).
3. 추적 픽셀 무동의 강제(PromptSpend 약점).

---

## 4. 현재 코드베이스 적용 고도화 청사진 (To-Be Upgrade Plan)

각 항목은 **[벤치마크 출처 / 현재 프로젝트 문제점 및 실제 파일·모듈 경로 / 구체적 구현·리팩토링 방안 / 기대 효과 / 도입 리스크 및 기존 기능 영향(Breaking Change) 여부]** 를 명시한다.

### Track A — 즉시 투입·고임팩트 (기존 구조 유지)

#### A1. 성능 예산 CI 및 초기 전송량 절감
- **벤치마크 출처**: PromptSpend(번들 예산 CI 105KB gzip, ~3MB 토크나이저 지연 로드), ec2instances.info #586(표 렌더링 성능), models.dev v2(샤드).
- **현재 문제점(파일·모듈)**: `dist/` 실측 — `_astro/client.BqAL8Wt4.js` 203.5KB, `WorkloadOptimizer` 62.7KB+`optimizer` 32.8KB, `BaseLayout` CSS 62.7KB, `/calculator/index.html` 144.9KB, `/models/index.html` 116.1KB, `/index.html` 96.5KB. 폰트 `.woff`+`.woff2` 중복(~146KB). `index.astro`·`models.astro`·`plans.astro`·`compare.astro`·`calculator.astro`의 `client:load` 5개(`WorkloadOptimizer`, `TaskCostLeaderboard`, `ModelsCatalog`, `PlansDirectory`, `CompareView`). 성능 예산 테스트 없음.
- **구현·리팩토링 방안**:
  1. `scripts/check-perf-budget.ts` 신규: `astro build` 후 `dist/**/*.js|css|html`의 gzip·brotli 크기 집계, 라우트별 초기 JS/HTML 예산(예: 초기 JS gzip 120KB, HTML 80KB) 초과 시 exit 1 → `.github/workflows/pr-check.yml`·`deploy-cloudflare.yml`에 연결.
  2. `astro.config.mjs` 빌드 설정에서 `.woff` 출력 제거(`@fontsource` CSS를 `woff2` 전용으로 전환) 또는 사용 폰트 weight 축소. `BaseLayout.astro` `<link rel="preload">`는 실제 초기 렌더에 필요한 폰트만 유지.
  3. `models.astro`·`plans.astro`·`compare.astro`의 Island를 `client:idle`/`client:visible`로 하향(검색·필터가 첫 화면 핵심이면 `client:idle`), `index.astro` 리더보드는 `client:idle` 또는 서버 렌더 표 + 점진 하이드레이션. `calculator.astro`의 `WorkloadOptimizer`도 첫 화면 계산기 상호작용을 해치지 않으면 `client:idle` 검토(사용성 A/B 필요).
  4. `calculator-catalog` 인라인 JSON을 경량 `data.js` 또는 API 샤드 fetch로 전환(`src/lib/calculator-catalog.ts`, `WorkloadOptimizer.tsx`, `SubscriptionBreakeven.tsx`).
- **기대 효과**: 초기 JS/HTML 전송량 30~50% 절감(추정), 모바일 TTI/LCP 개선, 모델 수 증가 시 회귀 방지 게이트 확보.
- **리스크·Breaking Change**: 사용자 동작 변화는 없음(하이드레이션 지연으로 첫 입력 직후 100~300ms 반응 지연 가능 → `client:idle` vs `client:load` 측정 후 결정). API·데이터 스키마 변경 없음 → **Breaking Change 없음**.

#### A2. 가정·한계·마지막 확인일 전면 공개 + "왜 이 결과인가" 문장
- **벤치마크 출처**: PromptSpend(가정 목록·출처/확인일·불일치), calculate-ai-cost("왜 이 순위인가" 문장), ToolColumn/measuredlab("range, not a point", 가격 읽은 날짜), Price Per Token(가격 업데이트 시각).
- **현재 문제점**: `TaskCostLeaderboard.tsx`의 점수 툴팁에 산식은 있으나 가정·제외 항목·가격 확인일이 표 하단/헤더에 요약되지 않음. `SubscriptionBreakeven.tsx`는 판정(`costVerdict`)을 보여주지만 "왜 구독/API가 유리한가" 문장과 가격 출처 링크가 빈약. `formatPresetScenario`가 일부 시나리오만 표시.
- **구현 방안**:
  1. `src/components/AssumptionsDisclosure.tsx` 신규(공통): 프리셋 토큰 가정(입력/캐시/출력/멀티턴/장문/오프피크/배치), 제외 항목(세금·지역·협상·툴 수수료), 데이터 기준 시각(`latestVerifiedAt`), 적용 모델 수·미공개 수, 판정 기준(`COST_PARITY_TOLERANCE_USD=0.005`)을 접을 수 있는 패널로 노출.
  2. `SubscriptionBreakeven.tsx`·`TaskCostLeaderboard.tsx`·`ModelsCatalog.tsx` 결과 상단/하단에 `<AssumptionsDisclosure>` 삽입, 각 판정 행에 "구독 $X < API $Y → 구독이 $Z/월 유리(한도 주의)" 문장 생성 함수(`src/lib/format.ts`에 `formatVerdictSentence()`).
  3. `src/lib/format.ts`에 `formatLastVerified()`·미공개 사유 문구 표준화.
- **기대 효과**: HN 44682465/49830866에서 반복된 "불투명 가정" 불만 해소, 신뢰·체류·전환율 개선.
- **리스크·Breaking Change**: UI 텍스트 추가만, 계산 결과 불변 → **Breaking Change 없음**.

#### A3. 공개 정정/불일치 로그 + 가격 변경 타임라인(최소 구현)
- **벤치마크 출처**: PromptSpend 공개 `/corrections/`·`/changes/`·불일치 플래그, models.dev #3025(제보→PR 수정), codingplan `changes.json`(변경 예고), llm-prices 이력.
- **현재 문제점**: `data/briefings.json` 12건뿐이고 정정/불일치 상태가 스키마에 없음. `shared/schema.ts` `PricingProvenanceSchema`에 `tier/sources/pricingSourceUrl/verifiedAt`만 존재. `briefings.astro`는 카드 목록만, 가격 변경 타임라인·정정 페이지 없음.
- **구현 방안**:
  1. `shared/schema.ts` `PricingProvenanceSchema`에 optional `conflicts?: { field, publishedValue, officialValue, sourceUrl, detectedAt, status: 'open'|'resolved' }[]`와 `lastChangedAt?: string` 추가(optional → 기존 데이터 호환). `PlanSchema`에는 `priceHistory?: { from: string, to: string|null, monthlyPriceUsd, sourceUrl }[]` optional 필드 추가.
  2. `scripts/sync.ts` 이상치 게이트에서 불일치를 `reports/conflicts.json` 또는 `data/corrections.json`으로 산출, `data/briefings.json`에 변경 이벤트 누적.
  3. `/corrections` 정적 페이지(`src/pages/corrections.astro`)와 `/api/v1/corrections.json` 신규. `briefings.astro`에 연도/유형 필터·모델/플랜별 앵커를 추가, `/api/v1/changes.json`을 이력 조회용으로 확장.
- **기대 효과**: "잘못된 가격 1건으로 신뢰 붕괴"를 정정 투명성으로 전환. 보도·인용·재방문 근거.
- **리스크·Breaking Change**: 스키마 optional 필드 추가 → v1 API 봉투에 새 필드가 추가되며 기존 소비자는 무시 가능(하위 호환). `corrections.json`은 신규 경로 → **Breaking Change 없음**.

#### A4. API 하위 호환 게이트 + 카탈로그 manifest/조건부 캐싱
- **벤치마크 출처**: models.dev `bun run v1:check`(공개 v1 API 출력 변경 감지), v2 `index.json` hash+bytes+`If-None-Match`/304.
- **현재 문제점**: `src/pages/api/v1/*.ts`(8개)와 `src/lib/machine-readable.ts`(1,642줄)가 `schemaVersion:'1.0.0'` 봉투만 제공하고, 출력 변경을 감지하는 회귀 테스트 없음. `public/_headers`는 `/api/v1/*`에 `Cache-Control: public, max-age=300, s-maxage=3600, stale-while-revalidate=86400`만 설정. `catalog-loader.ts`/`compare-loader.ts`는 매번 전체 JSON fetch(캐시는 메모리 변수).
- **구현 방안**:
  1. `tests/api-contract-snapshot.test.ts` 신규: `machine-readable.ts`의 각 엔드포인트 출력 스키마·필드 목록·정렬 순서를 스냅샷(`tests/__snapshots__/api-v1.json`)과 비교. 변경 시 PR 리뷰 라벨/명시적 스냅샷 갱신 요구.
  2. `/api/v1/index.json` 신규 라우트: 데이터셋별 `hash`(정확 바이트 SHA-256 16자), `bytes`, `generatedAt`, `recordCount`, `schemaVersion` 제공. 상세 API에 `ETag`(정적 빌드 시 생성) + `If-None-Match` 304 처리(Cloudflare Pages Functions 없이 정적 헤더만으로는 요청별 304 불가 → Pages Functions/Worker 최소 라우트 또는 Cloudflare `_headers`의 ETag 자동 처리 활용 가능 여부 검증 필요). 최소안으로 `index.json` manifest + 클라이언트 hash 비교로 재다운로드를 회피한다.
  3. `catalog-loader.ts`/`compare-loader.ts`가 manifest hash를 `sessionStorage`/`localStorage`에 저장하고 동일하면 메모리/캐시 재사용.
- **기대 효과**: API 소비자(에이전트·SDK) 계약 안정성 확보, 재방문/재요청 시 대역폭 절감, 147~210KB 단일 JSON의 변경 감지 비용 제거.
- **리스크·Breaking Change**: 기존 `/api/v1/*.json` 응답 구조는 유지하고 `index.json`만 추가 → **Breaking Change 없음**. 304 처리 도입 시 Cloudflare 라우팅 설정 변경 필요(가능성 검증 필요).

#### A5. 접근성·시각 회귀 CI 강화
- **벤치마크 출처**: PromptSpend(대비 4.5:1 테스트 `tokens.css` 직접 읽기, 색각 이상 시뮬레이션 CI, 터치 44×44·포인터 24×24·12px 미만 금지·320px 가로 스크롤 없음, 포커스 반환, JS/CSS reduced-motion, Cmd+CK).
- **현재 문제점**: `tests/a11y-*.test.ts` 5개·`design-tokens.test.ts`·`stacked-ledger-mobile-layout.test.ts` 등은 존재하나 색각 이상 시뮬레이션·`tokens.css` 기반 대비 자동 계산·최소 폰트 크기·320px 가로 스크롤 테스트·커맨드 팔레트 없음(`src/`에서 관련 구현 매치 없음).
- **구현 방안**:
  1. `tests/a11y-contrast-ci.test.ts`: `src/styles/global.css`의 `@theme` 토큰에서 색상 쌍(본문/배경, accent/배경, caution/배경 등)을 파싱해 WCAG 대비 4.5:1(대형 텍스트 3:1) 계산, 실패 시 exit 1.
  2. `tests/a11y-cvd.test.ts`: 핵심 배지/차트 색상 쌍에 protanopia/deuteranopia 변환(행렬) 후 명도차 검증(또는 색상 단독 의존 금지 검증).
  3. `tests/a11y-viewport-320.test.ts`(Playwright): 320px 뷰포트에서 `document.documentElement.scrollWidth <= clientWidth`, 최소 폰트 12px, 터치 타깃 44×44 검증.
  4. `src/components/CommandPalette.tsx`(Cmd/Ctrl+K): 프리셋/모델/플랜/페이지 점프. `BaseLayout.astro`에 등록.
- **기대 효과**: 접근성 회귀 방지, 키보드 파워유저 UX·평가 점수 향상.
- **리스크·Breaking Change**: UI 추가만, 기존 기능 영향 없음 → **Breaking Change 없음**.

#### A6. 에러 복구·관측성 최소 도입
- **벤치마크 출처**: ec2instances.info(Sentry/GTM 옵션, Slack 경고), modelindex(사용자 계측으로 클릭 vs 사용 구분), PromptSpend/CompareView 상태 패턴.
- **현재 문제점**: `ModelsCatalog.tsx`·`CompareView.tsx`는 fetch 실패 시 텍스트 상태만, 재시도 버튼 없음(코드 문맥상), React ErrorBoundary 없음. `src/` analytics/telemetry 0건. `.github/workflows/daily-sync.yml`은 실패 시 GitHub 이슈만 생성.
- **구현 방안**:
  1. `src/components/ErrorBoundary.tsx` 신규(각 Island 루트에 래핑) + `ModelsCatalog.tsx`/`CompareView.tsx` 에러 상태에 "다시 시도" 버튼(캐시 초기화 후 재fetch, `resetFullCatalogModelsCache()`/`compare-loader` 캐시 리셋).
  2. 스켈레톤 컴포넌트(`CatalogTableSkeleton`) 추가로 로딩 중 레이아웃 시프트 완화.
  3. 프라이버시 친화 계측(Cloudflare Web Analytics beacon 또는 자체 1st-party 카운터) 옵션 + `public/_headers` CSP `connect-src` 정책에 맞춘 최소 이벤트(페이지뷰·계산기 실행·정렬 변경·외부 링크 클릭)만 수집. 쿠키·개인정보 없음 명시.
  4. `.github/workflows/daily-sync.yml` 실패 시 Slack/Discord 웹훅 옵션(시크릿 미설정 시 비활성) 추가.
- **기대 효과**: 런타임 에러로 인한 백지 화면 방지, 실제 사용률/이탈 지점 파악(modelindex 교훈).
- **리스크·Breaking Change**: 계측 스크립트 추가 시 CSP·`_headers` 수정 필요, 프라이버시 정책 문구 추가. 기존 기능 영향 없음 → **Breaking Change 없음**.

#### A7. README·문서 데이터 자동 생성 + 프로모션/무료 만료 구조
- **벤치마크 출처**: awesome-coding-plan(`render-readme.mjs`로 README 자동 생성, "首月/首期" 병기), calculate-ai-cost(`make`로 README/보고서/위저드 재생성), Reddit(프로모션 만료 자동 전환).
- **현재 문제점**: `README.md` 수동(68줄, 데이터 수치 `Plans=19, Models=54, Briefings=12` 수기). `shared/schema.ts` `PlanSchema`에 프로모션 가격/만료일 필드 없음. `scripts/sync.ts`의 브리핑 타입(`price-drop` 등)은 있으나 만료 예고 타입 없음.
- **구현 방안**:
  1. `scripts/render-docs.ts`: `data/*.json` + 검증 결과에서 README 데이터 현황·출처 분포·최신 검증일 표를 생성하는 마커 블록(`<!-- BEGIN GENERATED -->`) 갱신. `npm run validate:data` 또는 별도 `npm run docs:render`.
  2. `PlanSchema`/`ModelSchema`에 optional `promotionPriceUsd`, `promotionEndsAt`, `listPriceUsd` 추가. `briefings` 타입에 `promotion-start`/`promotion-end` 추가(optional enum 확장 → 기존 데이터 검증 통과).
  3. UI(`PlansDirectory.tsx`, `PlanDetailDrawer.tsx`)에 "첫 달/프로모션 종료일" 배지, `shared/calculator.ts` 손익분기 계산에서 프로모션가 사용 여부 옵션(`billingPeriod`와 별도 `usePromotionPrice`).
- **기대 효과**: 문서 드리프트 제거, 프로모션 왜곡 방지, "가격 읽은 날짜·조건" 신뢰도 향상.
- **리스크·Breaking Change**: 새 필드는 optional, enum 확장은 기존 레코드 무영향(단 `BriefingTypeSchema` 소비 코드가 exhaustive switch면 컴파일 오류 가능 → `src/lib/format.ts` `BRIEFING_TYPE_LABELS` 갱신 필요) → **하위 호환, 소스 내 exhaustive 처리 확인 필요**.

#### A8. 신모델 반영 리드타임 계측·공개
- **벤치마크 출처**: HN 49830866(Opus 5.5 출시 1일 후 누락 비판), models.dev #3025(1차 페이지 대비 불일치 제보), codingplan 이슈 #19/#25/#28(최신 모델 추가 요구).
- **현재 문제점**: `data/models.json` 54종, 최신 `lastVerifiedAt` 2026-12-23. `scripts/sync.ts`에 신모델 자동 편입·미들급 최종 검수 보류 로직이 있으나 신모델 출시→원장 반영까지 걸린 시간을 기록·표시하지 않음.
- **구현 방안**:
  1. `sync.ts`가 신규 모델 발견 시각(`firstSeenAt`)과 원장 반영 시각(`lastVerifiedAt`)의 차이를 `reports/sync-report.json`·`data/briefings.json`에 기록.
  2. `data/source-fingerprints.json` 또는 별도 `data/lead-time.json`에 모델별 리드타임 집계.
  3. `/api/v1/models.json` 또는 `/api/v1/index.json`에 `medianLeadTimeHours` 노출, 푸터/브리핑 페이지에 "최근 신모델 반영 중앙값 N시간" 표기.
- **기대 효과**: 신선도 서사를 수치로 증명(SLA), 누락 리스크 조기 감지.
- **리스크·Breaking Change**: 내부 기록·표시 추가 → **Breaking Change 없음**.

---

### Track B — 핵심 기능·UX 고도화 및 차별화

#### B1. 구조화 구독 쿼터(5h/주/월/일·공유 풀) + 용량 병목·팀 시나리오
- **벤치마크 출처**: peterwwillis/calculate-ai-cost(`effective_capacity=min(5h×35.2, 주×4.4, 월)`, `Estimate=yes`/`Tracked but Not Ranked`, 증거 등급 A~D, `rate_limit_bottlenecks`), codingplan.fyi(5h/주/월 창·공유 풀·"알 수 없음 vs 독립 제한 없음"), measuredlab(한도 벽=peak tasks/hour×window, 필요 구독 수 반올림, 팀 좌석), ToolColumn("토큰 상한을 지어내지 않음").
- **현재 문제점(파일·모듈)**: `shared/schema.ts` `PlanSchema`는 `quotaType`(rolling-window/credits/fast-slow-pool/unlimited/undisclosed), `quotaSummary` 문자열, `monthlyCreditAllowanceUsd`(5/19건)만 가짐. `shared/calculator.ts`는 크레딧 초과만 계산하고 창별 용량·병목·공유 풀·좌석 시나리오 없음. `src/lib/island-props.ts` `BreakevenPlan` 프로젝션, `SubscriptionBreakeven.tsx`(1,137줄), `shared/schema.ts` `RoutingPolicy`/`plan` 관련 스키마, `data/plans.json`.
- **구현 방안**:
  1. `PlanSchema`에 optional `quotaWindows: { window: '5h'|'daily'|'weekly'|'monthly', limit: number, unit: 'requests'|'tokens'|'credits'|'usd'|'energy_kwh', basis: 'published'|'estimated', sourceUrl, note }[]`, `sharedQuota: boolean`, `promotionPriceUsd/promotionEndsAt`(A7과 공유) 추가. 기존 레코드는 `quotaWindows: []`로 통과.
  2. `shared/calculator.ts`에 `computeEffectiveCapacity(plan)`(창별 월환산 계수 35.2/4.4/1, 최소 양수), `identifyRateLimitBottleneck(plan, preset, runsPerMonth)`, `computeLimitWallSubscriptions(team, tasksPerHour, window)` 추가. `PlanBreakeven`에 `bindingWindow`, `effectiveMonthlyRequestCapacity`, `publishedCostPerRequest`, `estimateFlag`, `rankability: 'comparable'|'benchmark-only'|'unranked'` 필드 추가.
  3. `SubscriptionBreakeven.tsx`에 팀 시나리오 섹션(좌석·활성률·피크 태스크/시·태스크/창 가정)과 "한도 벽" 결과 추가, 결과 카드에 "창 병목: 주간 한도(월 환산 X요청 < 5시간 환산 Y요청)" 문장.
  4. `machine-readable.ts`/`island-props.ts`에 신규 필드 투영, `data/plans.json`에 공개 수치가 확인된 플랜부터 점진 입력(미확인은 `estimated`/빈 배열).
  5. `tests/calculator.test.ts`에 min-window·bottleneck·estimate 분리 골든 케이스 추가.
- **기대 효과**: 대부분 플랜에서 "언제 구독이 이득인가"를 정직하게 계산, 팀 사용자 세그먼트 확보, 사용자 최대 요구(토큰 패키지 손익분기) 직접 충족.
- **리스크·Breaking Change**: `PlanSchema` optional 필드 추가 → 기존 데이터 통과. `PlanBreakeven` 반환 타입에 필드 추가 → 내부 API·SDK 소비자에게 additive(하위 호환). `Briefing`/`Plan` Zod 스키마 엄격성으로 인해 데이터 입력 시 `unit`/`basis` 검증 필요. **Breaking Change 없음(단 SDK 타입 확장으로 TypeScript 소비자 재컴파일 필요)**.

#### B2. 모델·플랜·비교 정적 상세 페이지 대량 생성(SEO·딥링크)
- **벤치마크 출처**: PromptSpend(516개 모델/제공자/비교 정적 페이지, IndexNow), Price Per Token(모델/엔드포인트/리더보드 페이지), codingplan.fyi(플랫폼/모델/요금제/업데이트 페이지), llm-prices(모델 가격 페이지).
- **현재 문제점**: `src/pages/`에 `models.astro`, `plans.astro`, `compare.astro`, `briefings.astro`만 있고 `/models/[id]`, `/plans/[id]`, `/compare/...` 정적 라우트 없음. 모델 상세는 카탈로그 내부·쿼리스트링(`/models?model=`) 의존. `BaseLayout.astro` JSON-LD는 `buildDatasetJsonLd()` 하나뿐.
- **구현 방안**:
  1. Astro `getStaticPaths()`로 `src/pages/models/[id].astro`(모델별 단가·작업당 비용·출처·벤치마크·가격 이력·비교 링크), `src/pages/plans/[id].astro`(요금제 상세·손익분기·한도 창·포함 모델), `src/pages/compare/[a]-vs-[b].astro`는 큐레이션된 상위 비교쌍으로 제한 생성(예: 프리셋별 상위 5모델 쌍).
  2. `src/pages/sitemap.xml.ts`(또는 `@astrojs/sitemap`) 추가, `llms.txt.ts`에 상세 URL 목록 추가, `src/lib/machine-readable.ts`에 개별 상세 JSON-LD(`Product`/`Dataset` 또는 `FAQPage`) 생성.
  3. 내부 링크 전환: `ModelsCatalog.tsx` 모델명/행, `TaskCostLeaderboard.tsx` 모델명, `PlansDirectory.tsx` 플랜 카드를 상세 URL로 연결(기존 쿼리 URL은 리다이렉트/유지).
- **기대 효과**: 검색 유입·공유·딥링크 확보, 모델/플랜당 랜딩 페이지로 전환율 개선. 정적 페이지 수십~수백 개로 확장 가능(54모델+19플랜 기준 73+ 페이지).
- **리스크·Breaking Change**: 기존 쿼리 기반 링크(`/models?model=`, `/compare?type=...`)를 쓰는 외부 링크는 계속 동작하도록 유지(리다이렉트/동일 화면). 신규 라우트 추가 → **Breaking Change 없음**.

#### B3. 가격 이력 타임라인·프로모션·알림/피드
- **벤치마크 출처**: simonw/llm-prices(`price_history` 반열린 구간·`cache_write` TTL별·`historical-v1.json`), PromptSpend(가격 변경 페이지·Atom 피드·브라우저 푸시·이메일·GitHub PR·CSV 이력), codingplan.fyi(`changes.json` 변경 예고·만료 캘린더), Price Per Token(`/pricing-history`, `/trends`).
- **현재 문제점**: `data/models.json`/`plans.json`은 현재값만. `briefings.json` 12건은 변경 이벤트 일부를 담지만 모델/플랜별 시계열이 없음. `rss.xml.ts`는 브리핑 RSS만. `shared/schema.ts` `BriefingDeltaSchema`에 `priceChanges`/`presetImpacts` optional 필드는 이미 존재.
- **구현 방안**:
  1. `shared/schema.ts` `ModelSchema.officialPricing`에 `priceHistory?: { from: string, to: string|null, inputPer1M, outputPer1M, cachedInputPer1M, cacheWriteInputPer1M, note? }[]` 및 `cacheWriteByTtl?: { ttl: string, pricePer1M: number }[]`, `cacheStoragePerHourUsd?: number|null` optional 추가. `PlanSchema.priceHistory`도 동일.
  2. `scripts/sync.ts`가 가격 변경 시 이전 구간 `to` 설정·신규 구간 추가(초기 이력은 현재값 1건으로 시작). `scripts/audit.ts`/`validate-data.ts`에 반열린 구간 검증(겹침·역전 금지).
  3. 신규 API `/api/v1/history.json`(모델/플랜별 이력) + `/api/v1/feed.xml`(Atom, 브리핑+가격 변경) + `src/pages/models/[id].astro` 가격 타임라인(경량 SVG/HTML 표). 알림: Web Push/이메일은 서버 컴포넌트·개인정보 저장이 필요하므로 1차 범위에서 **Atom/RSS + GitHub Actions 기반 정적 피드**만, Push/이메일은 후속(Pages Functions 도입 검토).
  4. `briefings` 타입에 `promotion-start`/`promotion-end` 추가(A7과 연계).
- **기대 효과**: "가격 이력·타임스탬프" 요구 직접 충족, 변동 추적·재방문·인용 가치, 프로모션 왜곡 방지.
- **리스크·Breaking Change**: 스키마 optional 필드·신규 API만 추가 → **Breaking Change 없음**. 알림(푸시/이메일)은 인프라·프라이버시 검토 후 별도 트랙.

#### B4. 실측 토큰 프로파일·속도/지연·출력 토큰 효율 축 도입
- **벤치마크 출처**: Artificial Analysis(Cost per Intelligence Index Task=실제 입력/캐시 히트/캐시 쓰기/추론/응답 토큰×단가 가중평균, Time per Task, Output Speed, TTFT, Output Tokens per Task), HN 49830866("cost per task" 지지·"cheaper model can waste tokens").
- **현재 문제점**: `data/task-presets.json` 7개 프리셋은 고정 가정(입력/캐시/출력 토큰, 멀티턴 등)이며 실제 모델별 토큰 소비량(같은 작업에 모델이 얼마나 쓰는지)이 아니다. `shared/schema.ts` `ModelBenchmarksSchema`는 general/coding/reasoning 3점수만 있고 속도·지연·출력 토큰·토큰 효율 필드 없음. `scripts/sync.ts`는 AA API·Epoch에서 점수만 수집.
- **구현 방안**:
  1. `ModelSchema`에 optional `empiricalProfile?: { source: 'artificial-analysis'|'preset-measured', taskCostUsd: number|null, outputTokensPerTask: number|null, outputSpeedTps: number|null, timeToFirstAnswerTokenSec: number|null, measuredAt: string, sourceUrl: string }` 추가.
  2. `scripts/sync.ts` AA API/공개 데이터에서 `taskCost`·속도·출력 토큰을 수집(현재 API 응답 필드 확인 필요 — `미확인` 부분은 스키마 대기). 수집 불가 시 `null`.
  3. `shared/pricing.ts`에 `costPerTaskUsd`와 `empiricalProfile.taskCostUsd`를 병행 비교하는 `compareEmpiricalVsModeled()` 추가. `TaskCostLeaderboard.tsx`·`ModelsCatalog.tsx`에 "실측 작업당 비용(AA)" 컬럼/배지와 툴팁.
  4. `data/task-presets.json`에 프리셋별 근거 문서·가정 출처 주석 추가.
- **기대 효과**: "가정 기반 비용"과 "실측 작업당 비용"을 함께 보여줘 신뢰·정확도 대폭 상승, Artificial Analysis와의 격차 축소.
- **리스크·Breaking Change**: optional 필드·신규 UI 컬럼 → **Breaking Change 없음**. AA API 유료/키 의존(미설정 시 `null` 표시) — `daily-sync.yml` 경고 로직 재사용.

#### B5. 계산기 UX 고도화(슬라이더·최악 케이스·정렬 이유·not ranked)
- **벤치마크 출처**: ToolColumn(프리셋 4종·턴/일·캐시 적중률 0/50/75/90%·손익분기 턴/일), measuredlab(팀·한도 벽), calculate-ai-cost(최악 50% 캐시·"왜 이 순위"·`Tracked but Not Ranked`·$0.50 동률), capitalandcompute("range, not a point").
- **현재 문제점**: `SubscriptionBreakeven.tsx`(1,137줄)는 프리셋 선택+일 실행 횟수+결제 주기만 입력. 캐시 적중률·입출력 토큰 비율·턴 수·최악 케이스·팀 시나리오 없음(토큰 커스텀은 `WorkloadOptimizer.tsx`로 분리되어 있어 손익분기와 연결 단절). 정렬·동률 규칙·"왜 이 플랜인가" 문장 없음.
- **구현 방안**:
  1. `SubscriptionBreakeven.tsx`에 "고급 입력" 패널: 입력/캐시/출력 토큰 비율(프리셋 기본값에서 파생), 턴/일, 활성일, 캐시 적중률(0/50/75/90%), 팀 좌석·활성률(간단 3필드). 상태는 `src/lib/url-state.ts`에 직렬화.
  2. `shared/calculator.ts`에 캐시 적중률·토큰 비율·팀 좌석 스케일링 함수 추가(기존 `taskInputForBreakeven` 확장) + typical/worst-case(50% 캐시) 두 시나리오 반환.
  3. 결과 카드에 "왜 이 플랜이 1위인가"(바로 아래 플랜 대비 절감액·가격 차이) 문장, 커버리지 부족 플랜은 "not ranked + 사유"로 분리.
  4. 동률 규칙(월 $0.50 이하 차이는 동률 처리) 상수·테스트 추가.
- **기대 효과**: 계산기 체류·신뢰·의사결정 품질 향상, "내 상황" 입력으로 차별화.
- **리스크·Breaking Change**: 계산 로직 기본값은 기존과 동일(입력 미변경 시 동일 결과) → **Breaking Change 없음**. UI 복잡도 증가는 접기(collapsible)로 완화.

#### B6. 커버리지 확장: 랩/호스트 2계층 모델 원장 + 호스트별 최저가(신뢰 티어 분리)
- **벤치마크 출처**: models.dev(`models/<lab>/<model>.toml` + `providers/<p>/models/<m>.toml` `base_model` 상속, `canonical_model_id`), LLM Pricing(`cheapest`, `hostCount`, `spread`, `blendedTrusted`=게이트웨이 제외, `reference.official` 플래그), Price Per Token(엔드포인트 20+), llm-prices 이슈 #58(리셀러 수용 논의).
- **현재 문제점**: `data/models.json` 54종은 랩 1계층(`provider` 단일, `apiModelId` 단일). 호스트별(OpenRouter/게이트웨이/클라우드) 가격 차이를 표현 못 함. `scripts/sync.ts`는 models.dev/OpenRouter/Vercel/LiteLLM/genai-prices 카탈로그를 이미 읽지만, 이들은 `pricingProvenance.tier`(multi-catalog/single-catalog) 보조 검증에만 쓰이고 호스트별 상품으로 노출되지 않음.
- **구현 방안**:
  1. 데이터 모델 이원화(또는 `ModelSchema`에 `hosts?: ModelHostPricing[]` optional 추가): `hostId`(openrouter, vercel-ai-gateway, cloud-provider 등), `hostType: 'first-party'|'cloud'|'gateway'|'reseller'`, `pricing`(input/output/cachedInput/longContext...), `provenanceTier`, `sourceUrl`, `lastVerifiedAt`, `available`.
  2. `shared/schema.ts` `PricingProvenanceTierSchema`에 `host-catalog`(게이트웨이/리셀러) 추가 또는 `hostType` 별도 축으로 분리. `shared/pricing.ts` `resolvePresetTaskCost`가 호스트 단가로도 계산 가능하도록 `PricedModel` 확장.
  3. UI: `ModelsCatalog.tsx`·모델 상세(상세 B2)에 "공식 랩 가격 vs 호스트별 최저가(신뢰 등급 필터: 1차/클라우드/게이트웨이 제외)" 섹션. 기본 정렬은 공식 랩 단가, 사용자가 "최저가 포함" 토글 시 호스트 가격 반영(명시적 표시).
  4. `scripts/sync.ts`에서 OpenRouter/models.dev/Vercel/LiteLLM 데이터를 호스트 엔트리로 정규화(`source-fingerprints.json`·`check-data-regressions.ts` 범위 확장). `llm-prices #58`처럼 리셀러는 별도 필터로 격리.
- **기대 효과**: 모델 커버리지 수십 배 확장(수천 호스트 엔트리), "최저가 vs 공식가" 비교라는 경쟁사 핵심 기능 확보, 동시에 1차 출처 원칙 유지(티어 분리).
- **리스크·Breaking Change**: `ModelSchema` optional `hosts` 필드로 추가 시 기존 레코드·API 하위 호환. 다만 `/api/v1/models.json` 응답이 커질 수 있어 A4 manifest/샤드와 함께 배포 필요. `criteria`/UI 정렬 기본값 변경은 사용자 체감 변화 → **데이터/API Breaking Change 없음(추가형), UI 기본 동작 변경은 릴리스 노트 필요**.

#### B7. 배포 표면 확장: MCP 서버·CLI/npm 배포·API/CSV·가격 알림
- **벤치마크 출처**: PromptSpend(MCP 4,775 다운로드·VS Code 8,766·키 없는 CORS API/CSV·GitHub Action·iOS/Android), Price Per Token(MCP), LLM Pricing(`llms.txt`·정적 JSON), Grandet/EasiAPI(MCP 생태계).
- **현재 문제점**: `packages/sdk`에 CLI(`packages/sdk/src/cli.ts`)·스냅샷 로더가 있으나 MCP 서버 패키지 없음, npm 공개 배포 확인 필요(`미확인`), 브라우저 확장 없음. `/api/v1/*.json`은 CORS 오픈이지만 CSV 없음, `llms.txt`는 있으나 MCP 도구 정의 없음.
- **구현 방안**:
  1. `packages/mcp` 신규 워크스페이스: `shared/types|pricing|calculator|optimizer`를 import(단일 엔진 원칙)하고 도구 5~6종(`search_models`, `get_task_cost`, `compare_plans`, `breakeven`, `solve_workload`, `get_changes`) 제공. `value-rate` CLI와 MCP 모두 `/api/v1/*.json` 또는 번들 스냅샷(`packages/sdk/src/snapshot.ts` 재사용) 로드.
  2. npm 배포(`@value-rate/sdk`, `@value-rate/mcp`) + GitHub Actions release 워크플로. `packages/sdk/package.json`의 `files`/`exports` 정리.
  3. CSV 엔드포인트(`/api/v1/models.csv` 정적 빌드 산출) + `openapi.json`·`llms.txt`에 MCP/CSV 언급.
  4. VS Code 확장은 후속(선택): `llms.txt`/API로도 IDE 통합 가능.
- **기대 효과**: 에이전트·개발자 유입(경쟁사가 확보한 채널), SDK/API 재사용 증가, "ValueRate를 코드/에이전트에서 호출"하는 차별화.
- **리스크·Breaking Change**: 신규 패키지·신규 엔드포인트 → **Breaking Change 없음**. npm 공개 배포 시 패키지명·라이선스·버전 정책 확정 필요.

#### B8. 다국어(영어)·다크모드·커맨드 팔레트
- **벤치마크 출처**: PromptSpend(Cmd/Ctrl+K, 테마, reduced-motion), LLM Pricing(영어/통화 선택), Price Per Token(디렉토리·플레이그라운드), HN 글로벌 사용자 유입(영어권 노출 필요).
- **현재 문제점**: `BaseLayout.astro` `lang="ko"`, UI 문자열 하드코딩. `global.css` 라이트 테마 단일(다크 매치 0). 커맨드 팔레트 없음.
- **구현 방안**:
  1. Astro i18n 라우팅(`/en/...`) 도입 또는 최소한 영어 랜딩/주요 페이지 정적 번역(`src/lib/i18n.ts` + `ko`/`en` 사전, `BaseLayout.astro`의 `lang`·`hreflang`·`sitemap` 연동). 데이터 필드(`label`, `summary`)는 한국어 중심이므로 영어 설명 필드는 optional(`summaryEn?`)로 점진 지원.
  2. CSS 토큰에 `[data-theme="dark"]` 세트 추가(색상 변수 재정의), `BaseLayout.astro`에 테마 토글(초기값 시스템 `prefers-color-scheme`), `localStorage` 저장. `scripts/check-tokens.ts`에 다크 토큰 대비 검사 추가.
  3. `CommandPalette.tsx`(A5와 공유)에 다국어 라벨.
- **기대 효과**: 글로벌 검색 유입·접근성·장시간 사용 편의. "한국어 전용" 약점 해소.
- **리스크·Breaking Change**: 신규 `/en` 라우트·테마 토글 → **Breaking Change 없음**(기존 한국어 URL 유지). 번역·토큰 검수 비용 발생.

#### B9. 가격 변형 확장: flex/priority 서비스 티어·캐시 쓰기 TTL/스토리지
- **벤치마크 출처**: BerriAI/litellm 이슈 #13810(OpenAI flex tier 가격 오류), #11364(Anthropic 캐시 토큰 비용), llm-prices(`cache_write` TTL별·`cache_storage_per_hour`), PromptSpend(캐시 쓰기 1.25×·프로모션 만료).
- **현재 문제점**: `shared/schema.ts` `OfficialPricingSchema`는 input/output/cachedInput/cacheWrite/longContext/batch/offPeak/nativePricing만 지원. flex/priority/fast 서비스 티어, 캐시 쓰기 TTL(5m/1h), 캐시 스토리지 시간 단가 없음.
- **구현 방안**:
  1. `OfficialPricingSchema`에 optional `serviceTiers?: { tier: 'flex'|'priority'|'fast'|string, inputPer1M, outputPer1M, cachedInputPer1M, note? }[]`, `cacheWriteByTtl?: { ttl: string, pricePer1M }[]`, `cacheStoragePerHourUsd?: number|null` 추가.
  2. `shared/pricing.ts` `resolveTaskCost`에 `serviceTier` 옵션 추가(기본 standard → 기존 결과 불변). `TaskPreset`에 `cacheTtl` optional.
  3. `shared/schema.ts` 검증: TTL별 단가 ≥ 0, 서비스 티어 이름 중복 금지. `data/models.json`에 공개 모델부터 입력.
- **기대 효과**: Anthropic 캐시 쓰기·OpenAI flex 등 실제 청구 변형 반영, litellm류 오류 재발 방지.
- **리스크·Breaking Change**: optional 필드·옵션 인자 추가 → **Breaking Change 없음**(기본값 standard 유지).

---

### Track C — 구조적 리팩토링·성능 스케일링

#### C1. `scripts/sync.ts`(6,504줄) 모듈 분해 + 수집 아티팩트 분리
- **벤치마크 출처**: ec2instances.info(Go 스크래퍼/Next.js 분리, CI 빌드 아티팩트 재사용), PromptSpend(`scripts/`+`scripts/lib` 단위 테스트, 파이프라인 스테이지), calculate-ai-cost(`catalog.py` 단일 로더).
- **현재 문제점**: `scripts/sync.ts` 6,504줄이 소스 정의·fetch·파싱·매칭·벤치마크 병합·가격 충돌·이상치 게이트·브리핑 생성·격리 오버레이 적용까지 담당. `scripts/audit.ts` 1,193줄·`gemini-client.ts` 982줄·`doc-extraction.ts` 797줄과 결합.
- **구현 방안**:
  1. `scripts/sync/` 디렉터리로 분할: `sources.ts`(URL/호스트 정책), `tier1.ts`(API 수집), `tier2-docs.ts`(문서 추출), `benchmarks.ts`(AA/Epoch/SWE/LiveBench/Arena 병합), `pricing-resolve.ts`, `gates.ts`(PRICE_JUMP/CONFLICT/QUOTA/MASS/RETIRED/미들급 검수), `briefings.ts`, `quarantine.ts`, `report.ts`, `index.ts`(오케스트레이터). `scripts/sync.ts`는 CLI 진입점으로 축소.
  2. 수집 산출물(원시 스냅샷)을 `artifacts/sync/<run>/sources/*.json`로 저장(현재 `.gitignore` 대상), GitHub Actions `upload-artifact`로 공유하고 배포/리뷰 빌드가 소비 가능하도록.
  3. 스테이지별 단위·계약 테스트 분리(`tests/sync-*.test.ts`), 기존 `tests/sync.test.ts`는 통합 시나리오로 유지.
- **기대 효과**: 변경 영향 범위 축소, 리뷰·테스트 속도 향상, 수집 실패 격리·재현성 확보.
- **리스크·Breaking Change**: 외부 동작·데이터 스키마 불변 → **Breaking Change 없음**. 대규모 이동이므로 단계적 PR(기능 동등성 테스트 선행) 필요.

#### C2. 데이터 원장 재설계(랩/호스트 2계층 + 이력 + 쿼터 창 + 프로비넌스)와 스키마 버저닝
- **벤치마크 출처**: models.dev(원장 2계층·`base_model`·`validate`/`v1:check`), llm-prices(이력 반열린 구간·TTL 캐시), calculate-ai-cost(assumptions 분리·증거 등급), awesome-coding-plan(문서 자동 생성·검증일).
- **현재 문제점**: `data/models.json` 86.3KB 단일 배열, `data/plans.json` 16.4KB, `shared/schema.ts` 913줄 단일 스키마에 이력·호스트·쿼터 창 부재. `tests/island-props.test.ts`는 프로젝션 타입 일부만 방어.
- **구현 방안**:
  1. 스키마 버전 도입: `shared/schema.ts`를 `shared/schema/v2.ts`로 분리하고 `schemaVersion` 필드(파일 또는 레코드) 추가. 마이그레이션 스크립트(`scripts/migrate-data.ts`)로 기존 JSON 변환, `data/models.json`은 호환 로더가 읽음.
  2. 원장 구조(선택): `data/models/<lab>/<model>.json` + `data/hosts/<host>/models/<model>.json`(모델 파일은 고유 사실, 호스트 파일은 override) + `data/plans/*.json`(플랜별 파일) + `data/assumptions.json`(프리셋/계산 상수) — 빌드 스크립트가 단일 번들 JSON·API를 생성. 또는 기존 단일 JSON 유지 + `hosts`/`priceHistory`/`quotaWindows` optional 필드 확장(점진적).
  3. `shared/types.ts`·`shared/schema.ts`·`machine-readable.ts`·`island-props.ts`의 중복 Zod/타입을 **스키마 단일 정의에서 파생**하도록 정리(`z.infer` 재사용, 프로젝션은 제네릭 `Pick`/`PickBySchema` 헬퍼).
  4. `validate-data.ts`에 `v1:check` 상당의 번들 출력 스냅샷·스키마 불변조건(반열린 이력·쿼터 창 단위·호스트 소유권) 추가.
- **기대 효과**: 확장성(호스트·이력·쿼터)·타입 안전성·중복 제거, Track B 기능들의 기반 확보.
- **리스크·Breaking Change**: 파일 구조 변경은 빌드/스크립트 내부에 격리하면 외부 API는 v1 유지 가능. 스키마 `v2` API를 병행(`/api/v1` 유지 + `/api/v2`)하고 데이터 파일 경로를 바꾸면 외부 기여자·스크립트에 영향 → **내부 마이그레이션은 Breaking Change 없음, API v2 도입 시 버전 병행 필수**.

#### C3. UI·도메인 엔진 분리 및 컴포넌트 분할
- **벤치마크 출처**: PromptSpend(`src/lib/engine/` 순수 함수·React 없음·MCP/VS Code가 import, `src/lib/seo/` 렌더러), calculate-ai-cost(`catalog.py` 단일 로더), models.dev(`packages/core`+`packages/web`).
- **현재 문제점**: `WorkloadOptimizer.tsx` 2,508줄, `CompareView.tsx` 1,227줄, `SubscriptionBreakeven.tsx` 1,137줄, `ModelsCatalog.tsx` 1,073줄, `PortfolioOptimizerPanel.tsx` 802줄, `TaskCostLeaderboard.tsx` 675줄. 계산·상태·뷰가 한 컴포넌트에 혼재. `shared/optimizer.ts` 2,139줄은 클라이언트 번들에 포함.
- **구현 방안**:
  1. 컴포넌트를 `views/`(프레젠테이션) + `hooks/`(상태·URL 동기화) + `engine/`(순수 계산)으로 분할. 예: `WorkloadOptimizer` → `OptimizerHeader`, `OptimizerConstraintsForm`, `OptimizerResultCard`, `TwoTierRoutingPanel`, `RouterExportPanel`, `PortfolioOptimizerPanel` + `useOptimizerState`.
  2. `shared/pricing.ts`·`calculator.ts`·`optimizer.ts` 위에 `packages/core` 래퍼를 두어 웹/MCP/CLI/SDK가 동일 API로 호출(현재는 경로 직접 import).
  3. 폼·표 공통 컴포넌트(`NumberField`, `SegmentedControl`, `DataTable`)로 중복 JSX 축소. `src/components/a11y/*` 활용 확대.
- **기대 효과**: 가독성·테스트 용이성·번들 트리 분리(계산기 뷰별 코드 스플리팅), 신규 표면(MCP/IDE)과 계산 일치.
- **리스크·Breaking Change**: 리팩터링 중 UI 회귀 위험 → 기존 Playwright/단위 테스트 선행·확대. 외부 동작 불변 → **Breaking Change 없음**.

#### C4. 성능 스케일링: 정적 API 샤딩·경량 카탈로그·가상화·지연 하이드레이션
- **벤치마크 출처**: models.dev v2 샤드/manifest/304, PromptSpend 번들 예산·대형 토크나이저 지연 로드, ec2instances.info #586(표 성능), calculate-ai-cost(`window.WIZARD_DATA` 경량 데이터).
- **현재 문제점**: `api/v1/*.json` 단일 파일(router-policy 210.8KB, rankings 147KB, models 69.4KB), `/models`·`/calculator` HTML에 인라인 JSON(116.1KB/144.9KB), `client:load` 5개, 가상화 없음, 폰트 포맷 중복.
- **구현 방안**:
  1. `src/pages/api/v1/`에 `index.json`(manifest: 데이터셋별 hash/bytes/recordCount) + 샤드(`models/<id>.json`, `plans/<id>.json`, `rankings/<preset>.json`) 생성 스크립트(`scripts/build-api-shards.ts`) 추가. `router-policy.json`은 요청 파라미터별 산출이 아니라 정적 기본 정책이므로 샤딩보다 필드 축소(요약+상세 분리) 검토.
  2. `ModelsCatalog.tsx`·`TaskCostLeaderboard.tsx`·`CompareView.tsx`에 행 가상화(`@tanstack/react-virtual` 등 경량 도입 또는 윈도잉 훅) 및 정렬/필터는 `useDeferredValue`/`startTransition`으로 입력 반응성 확보. 모델 수백~수천 확장 대비.
  3. 계산기 카탈로그를 HTML 인라인 대신 A4 manifest/샤드 fetch 또는 경량 `data.js`로 전환하고 `WorkloadOptimizer`/최적화 엔진 청크 분리(Vite dynamic import로 `optimizer` 지연 로드).
  4. 폰트 `.woff2` 단일화·unicodes 서브셋 재점검(Pretendard 한글 core 40.7KB는 유지, 라틴 폰트 weight 축소).
- **기대 효과**: 초기 전송량 대폭 절감, 대규모 모델 카탈로그에서도 60fps 필터/스크롤 유지, API 재요청 최소화.
- **리스크·Breaking Change**: 기존 API 경로 응답은 유지하고 샤드/필드 축소만 추가 → **Breaking Change 없음**. 가상화 도입 시 접근성(표 시맨틱·스크린리더) 테스트 필수.

#### C5. 테스트·계약·관측성·CI 강화
- **벤치마크 출처**: PromptSpend(2,864 테스트·커버리지 임계치·Playwright 4뷰포트+axe·대비/CVD/CSP/번들 CI), models.dev(`bun validate`/`v1:check`), ec2instances.info(Sentry/Slack 경고).
- **현재 문제점**: `tests/` 39개 파일로 범위는 넓으나 커버리지 측정·임계치 없음(미확인), API 계약 스냅샷 없음, E2E 전체 여정/성능 회귀/CSP 자동 검사 없음, 수집 소스 응답 스키마 변경 계약 테스트는 목 기반.
- **구현 방안**:
  1. `vitest`/`c8` 등(또는 Node `--experimental-test-coverage`)으로 `npm test` 커버리지 리포트 + 핵심 모듈(`shared/pricing.ts`, `calculator.ts`, `optimizer.ts`, `schema.ts`, `safe-fetch.ts`) 최소 커버리지 임계치 CI.
  2. `tests/api-contract-snapshot.test.ts`(A4), `tests/calc-golden.test.ts`(고정 플랜/프리셋 손익분기·비용 스냅샷), `tests/e2e-user-journey.test.ts`(홈→필터→모델 상세→비교→계산기→내보내기), `tests/perf-budget`(A1 스크립트 호출), `tests/csp-check.test.ts`(빌드 산출 HTML·`_headers` CSP 일관성).
  3. 수집 소스 계약 테스트: 각 소스 응답의 필수 필드 존재 여부를 dry-run 아티팩트에 대해 검증, 실패 시 리뷰 PR에 실패 소스 명시.
  4. 관측성: Cloudflare Web Analytics/Sentry(옵션, DSN 미설정 시 비활성), GitHub Actions 실패 알림 웹훅 옵션.
- **기대 효과**: 회귀 조기 차단, 리팩터링·커버리지 확장의 안전망, 운영 장애 대응 속도 향상.
- **리스크·Breaking Change**: 테스트/CI/관측성 추가만 → **Breaking Change 없음**. 커버리지 임계치 설정은 초기 낮게 시작해 점진 상향.

#### C6. 정적 SEO·배포 채널 파이프라인(상세 페이지·sitemap·llms.txt·MCP/IDE)
- **벤치마크 출처**: PromptSpend(516 정적 페이지·IndexNow·SEO 프로그램 문서), Price Per Token(디렉토리·엔드포인트 페이지·MCP), codingplan.fyi(플랫폼·모델·요금제·업데이트 페이지), llm-prices 이슈 #8(JSON API 수요).
- **현재 문제점**: 상세 라우트·sitemap 없음, `llms.txt.ts`·`rss.xml.ts`는 단일 파일 수준, `machine-readable.ts` JSON-LD는 데이터셋 1종.
- **구현 방안**:
  1. B2의 정적 상세/비교 라우트를 데이터 변경 시 자동 생성되는 파이프라인으로 정착(`scripts/build-pages` 필요 없음—Astro `getStaticPaths`가 데이터에서 생성). `sitemap.xml.ts`·`robots.txt` 추가, `llms.txt.ts`에 전체 상세 URL·MCP 도구 설명 포함.
  2. `src/pages/api/v1/feed.xml.ts`(Atom), `changes.json`에 페이지 링크 추가. `BaseLayout.astro`에 canonical/OG 이미지(정적 생성 또는 경량 SVG) 메타 추가.
  3. MCP 패키지(B7)와 `llms.txt`/OpenAPI를 단일 문서 생성원으로 묶어 배포.
- **기대 효과**: 검색·에이전트·공유 유입 채널 확보, 콘텐츠 자산 축적.
- **리스크·Breaking Change**: 신규 라우트/메타 추가 → **Breaking Change 없음**. 페이지 수 증가 시 빌드 시간·A1 예산 모니터링 필요.

#### C7. 신뢰 네트워크: 공개 정정·제보·검증 대시보드 + 최소 계측
- **벤치마크 출처**: PromptSpend(공개 정정·불일치 플래그·파이프라인 상태 페이지·가격 변경 피드), models.dev #3025(제보→PR 수정)·FactQuire(원문 인용 피드), modelindex(계측), codingplan GitHub Discussions(커뮤니티 제보), awesome-coding-plan(검증일 PR 규칙).
- **현재 문제점**: ValueRate는 GitHub 저장소 이슈 외에 공개 제보·정정·검증 현황 페이지 없음, 1차 검증 비율(22/54)이 푸터/헤더에 개수로만 표시되고 비율·추세·모델별 불일치 이력이 없음, 사용자 계측 없음.
- **구현 방안**:
  1. `/trust`(또는 `/provenance`) 정적 페이지: 출처 티어 분포·검증 비율·최근 감사 결과(`scripts/audit.ts` 리포트 요약)·미해결 불일치·신모델 리드타임(A8)·마지막 sync 상태를 시각화.
  2. 정정/제보 템플릿(GitHub Issue 템플릿) + `data/corrections.json` 공개(A3). PR 시 `verifiedAt` 갱신을 체크리스트/스크립트로 강제.
  3. 프라이버시 친화 계측(A6)으로 "검증 페이지 방문→모델 상세→계산기→외부 공식 페이지 클릭" 퍼널 측정, 분기별 데이터 공백/신선도 리포트 생성(calculate-ai-cost `data_gaps`/`data_freshness` 개념).
- **기대 효과**: "1차 출처만·무광고·투명 검증"을 제품 차별화로 고착, 사용자 제보로 커버리지·정확도 개선 루프 형성.
- **리스크·Breaking Change**: 신규 페이지·데이터·계측 → **Breaking Change 없음**. 계측은 프라이버시 정책·CSP(`_headers`) 갱신 필요.

---

## 5. 검증된 1차 출처 목록 (실제 확인한 URL·파일)

### 5.1 현재 프로젝트(로컬 저장소 파일, 커밋 `ef216f9`)
- `README.md`, `AGENTS.md`, `package.json`, `astro.config.mjs`, `wrangler.toml`, `public/_headers`, `public/_redirects`
- `src/pages/{index,models,plans,calculator,compare,briefings}.astro`, `src/pages/llms.txt.ts`, `src/pages/rss.xml.ts`, `src/pages/api/v1/*.ts`
- `src/layouts/BaseLayout.astro`, `src/components/{TaskCostLeaderboard,ModelsCatalog,PlansDirectory,CompareView,SubscriptionBreakeven,WorkloadOptimizer,PortfolioOptimizerPanel,InfoTooltip,LiveStatus}.tsx`, `src/lib/{data,island-props,format,url-state,machine-readable,catalog-loader,compare-loader,pagination,calculator-catalog}.ts`
- `shared/{schema,pricing,calculator,optimizer,router-export,drift,evidence,provenance,ownership,audit-registry,doc-extraction,safe-fetch}.ts`
- `scripts/{sync,audit,validate-data,check-data-regressions,check-tokens,gemini-client,concurrency,pretendard-subset}.ts`
- `packages/sdk/{package.json,src/index.ts,src/cli.ts,src/snapshot.ts}`
- `data/{models,plans,briefings,task-presets,source-fingerprints,unverified-quote-retries}.json`
- `.github/workflows/{daily-sync,deploy-cloudflare,pr-check,weekly-audit}.yml`(weekly-audit/pr-check는 일부만 확인)
- `tests/*.test.ts`(39개 파일 목록 확인), `dist/` 산출물 크기 실측

### 5.2 직접 경쟁·계산기·사용자 피드백
- Artificial Analysis: https://artificialanalysis.ai/models (2026-12-26 열람), Terms/Data Platform PDF 링크(페이지 내)
- PromptSpend: https://promptspend.com/, https://promptspend.com/about/, https://github.com/AndrewAvery7/promptspend (MIT, README, 918 commits, 2,864 tests 표기)
- LLM Pricing: https://llmpricing.dev/en/, https://llmpricing.dev/en/about/, https://llmpricing.dev/en/api/
- Price Per Token: https://pricepertoken.com/
- codingplan.fyi: https://codingplan.fyi/, https://github.com/wmpeng/codingplan (README), https://github.com/wmpeng/codingplan/issues/5, /6, /7, /10, /15, /18, /19, /25, /28, /33, /47, /55
- OpenPrice: https://www.openprice.cc/, https://github.com/bytedoger/awesome-OpenPrice (README, 커스텀 라이선스)
- ToolColumn: https://www.toolcolumn.com/calculators/llm-api-vs-subscription
- measuredlab: https://measuredlab.com/tools/subscription-vs-api/
- capitalandcompute: https://capitalandcompute.net/ai-subscription-vs-api-calculator/
- Nilyx: https://nilyx.com/tools/ai-api-vs-subscription-calculator
- apicostcalc: https://apicostcalc.com/ai-subscription-vs-api-calculator.html
- modelpricer: https://modelpricer.com/calculators/subscription-vs-api/
- IacuWise: https://www.iacuwise.com/ai-pricing
- TokenStat: https://tokenstat.ai/models, https://tokenstat.ai/about
- EasiAPI: https://easiapiai.com/
- AI Stats Live: https://aistatslive.com/pricing
- AILookup: https://ailookup.dev/llm-pricing
- DEV 기사(2026-12-18, 7개 가격 소스 비교·PromptSpend 자체 소개): https://dev.to/andrewavery7/seven-places-to-look-up-llm-api-prices-and-where-each-one-gets-its-numbers-5c02

### 5.3 오픈소스 저장소·인접 도메인
- models.dev: https://github.com/anomalyco/models.dev (README 원문 https://raw.githubusercontent.com/anomalyco/models.dev/HEAD/README.md), 이슈 https://github.com/anomalyco/models.dev/issues/3025, PR https://github.com/anomalyco/models.dev/pull/3026, 사이트 https://models.dev, API https://models.dev/api.json
- BerriAI/litellm: https://github.com/BerriAI/litellm, 이슈 https://github.com/BerriAI/litellm/issues/11364, /13810, /15353, /41782, /30081, /6133, /8514, /8573, 가격 JSON https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json
- pydantic/genai-prices: https://github.com/pydantic/genai-prices, https://raw.githubusercontent.com/pydantic/genai-prices/main/prices/data.json
- simonw/llm-prices: https://github.com/simonw/llm-prices (README), https://www.llm-prices.com/, https://www.llm-prices.com/current-v1.json, https://www.llm-prices.com/historical-v1.json, 배경 글 https://simonwillison.net/2025/May/7/llm-prices/, 이슈 https://github.com/simonw/llm-prices/issues/8, /10, /11, /12, /13, /15, /33, /58
- peterwwillis/calculate-ai-cost: https://github.com/peterwwillis/calculate-ai-cost (README), https://peterwwillis.github.io/calculate-ai-cost/
- supercli-site/awesome-coding-plan: https://github.com/supercli-site/awesome-coding-plan (README, CC-BY-4.0), https://plan.supercli.site
- vantage-sh/ec2instances.info: https://github.com/vantage-sh/ec2instances.info (README), https://instances.vantage.sh, 이슈 https://github.com/vantage-sh/ec2instances.info/issues/586, /188
- Portkey-AI/models: https://github.com/Portkey-AI/models
- Grandet: https://github.com/hanzohanzhe/Grandet, https://grandet.ai
- ferro-labs/model-catalog: https://github.com/ferro-labs/model-catalog
- OpenRouter: https://openrouter.ai/models, https://openrouter.ai/api/v1/models

### 5.4 실패·정체 사례 및 커뮤니티 피드백
- arc53/llm-price-compass: https://github.com/arc53/llm-price-compass (README), https://compass.arc53.com/ (HTTP 200, 511바이트 SPA 셸 확인)
- Indie Hackers modelindex(2026-06-29): https://www.indiehackers.com/post/i-rebuilt-my-llm-cost-simulator-with-current-pricing-trying-to-find-out-if-anyone-actually-needs-it-60d371b4b9
- Hacker News 49830866(2026-09-24, 184점/113댓글): https://news.ycombinator.com/item?id=49830866
- Hacker News 44682465(2025-07-25, 339점/130댓글): https://news.ycombinator.com/item?id=44682465
- Hacker News 40710154(2024-06-17, 268점/76댓글): https://news.ycombinator.com/item?id=40710154
- Hacker News 49586810(costpertoken.dev): https://news.ycombinator.com/item?id=49586810
- Hacker News 49140340(CostPerPrompt): https://news.ycombinator.com/item?id=49140340
- Hacker News 47794057(Showcase LLM API costs): https://news.ycombinator.com/item?id=47794057
- Hacker News 50823593(dated price history 452 models): https://news.ycombinator.com/item?id=50823593
- Reddit r/LLMDevs: https://www.reddit.com/r/LLMDevs/comments/1y38snw/i_made_a_free_calculator_that_compares_monthly/

### 5.5 보조로 확인한 사이트(직접 인용 범위 제한)
- https://www.toolcolumn.com/calculators/llm-api-vs-subscription, https://measuredlab.com/tools/subscription-vs-api/, https://capitalandcompute.net/ai-subscription-vs-api-calculator/, https://nilyx.com/tools/ai-api-vs-subscription-calculator, https://apicostcalc.com/ai-subscription-vs-api-calculator.html, https://www.iacuwise.com/ai-pricing, https://modelpricer.com/calculators/subscription-vs-api/, https://tokenstat.ai/models, https://tokenstat.ai/about, https://easiapiai.com/, https://aistatslive.com/pricing, https://ailookup.dev/llm-pricing, https://llmpricing.dev/en/api/, https://www.llm-prices.com/, https://pricepertoken.com/, https://promptspend.com/about/, https://artificialanalysis.ai/models, https://compass.arc53.com/, https://www.openprice.cc/

(끝)
