# Phase 3a. 직접 경쟁 상용 서비스 1:1 심층 해부

- 비교 기준: ValueRate AI (Phase 1 `01-as-is-baseline.md`)
- 각 대상은 6개 축(① 기능 완성도·엣지 케이스, ② UX/UI·인터랙션, ③ 아키텍처·코드베이스, ④ 성능·최적화, ⑤ 안정성·보안·운영성, ⑥ 실제 사용자 피드백·이탈 트리거)으로 대조한다.
- 1차 소스에서 확인하지 못한 항목은 `미확인`으로 표기한다.

---

## A. Artificial Analysis (https://artificialanalysis.ai/models)

### A.0 확인된 1차 사실

- `/models` 페이지 구성 섹션: Intelligence(Artificial Analysis Intelligence Index v5.1.1 — 9개 평가: AA-Briefcase v1.1, AutomationBench-AA v1.5, Terminal-Bench 4.1, FrontierCode-AA 2.0, AA-Omniscience v1.1, GDP.pdf v1.1, HLE-Diamond, FrontierPhysics, Terminal-Bench-Science 0.1), Capability Indexes(Finance & Accounting, Strategy & Ops, Legal, Healthcare & Medical, Engineering, Economics), Benchmarks(52개 평가 중 25개 표시: AA-Briefcase, AA-Omniscience Accuracy/Non-Hallucination Rate, AutomationBench-AA, Terminal-Bench-Science, FrontierCode-AA, FrontierPhysics, HLE-Diamond, GDP.pdf, Terminal-Bench 4.1, AA-AnalystAgent, Harvey LAB-AA, VIALS-AA, MKA, ATLAS-Finance-AA, GDPval-AA, AA-3D, Code2Video-AA, CritPt v2, MLCR-AA, MMMU-Pro, AA-PersonalityBench 5개 축 등), Openness Index, Cost, Performance, Token Use, Context Window, Model Size.
- 페이지 표기 범위: "30 of 828 models"(모델 선택 기준), FAQ에는 "100 total evaluated", "315 models"(성능 측정) 등 지표별 범위가 다르게 표기됨.
- **Cost per Intelligence Index Task** 정의(페이지 원문): "Weighted average cost per Intelligence Index task. Each evaluation's cost is calculated from input, cache hit, cache write, reasoning, and answer token prices, divided by task count, and weighted by its Intelligence Index weight." → **실제 벤치마크 실행에서 소비된 토큰(입력/캐시 히트/캐시 쓰기/추론/응답)을 측정해 단가를 곱하는 방식**.
- Cost to Run Intelligence Index(전체 평가 실행 총비용), Cache Hit/Input/Output Pricing, Blended Price, Intelligence Index vs Price(선형/로그 역축) 차트.
- Performance: Time per Intelligence Index Task(Output tokens ÷ end-to-end output speed, 가중평균), Output Speed(응답 토큰 ÷ 요청 전체 시간, 추론 토큰 포함), Time to First Answer Token(추론 모델 사고 시간 포함). "벤치마크는 6시간마다 실행, deprecated 모델 엔드포인트는 18시간마다; 속도·지연은 최근 5일 평균, 에러율 풀링."
- Token Use: Output Tokens per Intelligence Index Task(Answer/Reasoning 분해).
- Context Window, Open Weights/Proprietary, Reasoning/Non-Reasoning, Text/Multimodal 필터, 제공자·모델 선택기, "Most attractive quadrant", "Pareto line", 릴리스별 차트(`/models/releases`, 570개 릴리스).
- 페이지 내 다수 차트에 "No publicly available API" 라벨 표기(지능/시간/작업당 비용 차트 등). 다만 ValueRate `scripts/sync.ts`는 `https://artificialanalysis.ai/api/v2/language/models`를 `ARTIFICIAL_ANALYSIS_API_KEY`로 호출해 벤치마크를 수집하므로, 키 기반/유료 Data Platform API는 별도 존재한다(가격·쿼터·엔드포인트 계약 세부는 `미확인`). 페이지 하단에 Data Platform Terms PDF 링크 존재.
- FAQ: 가장 지능 높은 모델 Claude Opus 5.6(Max) 65점, 가장 빠른 모델 GPT-6 Luna(Low) 0.5분/작업, 최저가 Command A+ $0.00/1M, 최저 지연 Tiny Aya Global 0.19s 등.

### A.1 기능 완성도 및 엣지 케이스

| 항목 | Artificial Analysis | ValueRate AI | 격차 |
|---|---|---|---|
| 작업당 비용 산출 | **실측 기반**: 벤치마크 태스크별 실제 입력/캐시/추론/응답 토큰 × 공개 단가, 지수 가중치 가중평균 | **가정 기반**: `task-presets.json`의 7개 프리셋 토큰 가정 × 단가 (`shared/pricing.ts`) | ValueRate의 최대 격차. ValueRate의 "작업당 비용"은 실제 벤치마크 실행 토큰 측정이 아닌 사용자 가정치다. 반대로 ValueRate는 사용자가 토큰 비율을 직접 바꿀 수 있어 "내 워크로드" 추정에는 유리 |
| 품질 지표 | 자체 9개 평가 지수 + 52개 평가 + 6개 도메인 Capability Index + Openness Index | coding/reasoning/general 3개 점수(Epoch AI/AA/SWE-bench/LiveBench/Arena/1st-party-card 출처, `ModelBenchmarksSchema`) | ValueRate는 3축·출처 다양성은 있으나 깊이·최신성 열세 |
| 속도·지연 | Time per Task, Output Speed, TTFT, 에러율 풀링 | 없음 | ValueRate에 속도/지연 축 전무 |
| 출력 토큰 효율 | Output Tokens per Task(Answer/Reasoning 분해) | 없음(고정 `reasoningTokenMultiplier` 가정만) | ValueRate가 "같은 작업에 토큰을 얼마나 쓰는가"를 반영 못함 |
| 모델 커버리지 | 828개 모델, 570개 릴리스 | 54개 모델 | 15.3× |
| 구독 요금제·손익분기 | 다루지 않음(API 단가 중심) | 19개 플랜 원장, 손익분기 계산기, 크레딧 초과 과금 | **ValueRate 우위 영역** (AI 구독 vs API 의사결정) |
| 오프피크/배치/장문/캐시 쓰기 | 캐시 히트/쓰기 단가 반영(캐시 쓰기·스토리지는 제공자별 별도 과금이라 명시), 배치·오프피크 변형 차트 여부 `미확인` | Off-Peak 스케줄(UTC, 자정 wrap), 배치 할인(오프피크와 비중첩), 장문 할증, 캐시 쓰기 미공개 플래그, 멀티턴/추론 배수 | ValueRate 우위(특히 DeepSeek류 Off-Peak와 캐시 쓰기 미공개 처리) |
| 토큰 한계 검증 | 컨텍스트/최대 출력 표시 | `checkModelTokenLimits`로 컨텍스트/최대 출력 초과 시 비용 계산은 하되 `isFeasible=false`로 표시 | 유사 |
| 엣지 케이스 | 미공개 단가·에러율 표기 | 미공개 단가는 `null`/`미공개`, `static-seed`만 허용, `:free` 유료 단가 금지, 할인율 ±1%p 검증 | ValueRate가 스키마 불변조건이 더 강함 |

### A.2 UX/UI 및 인터랙션 디자인

- 정보 구조: 한 페이지에서 Intelligence → Capability Indexes → Benchmarks → Openness → Cost → Performance → Token Use → Context → Model Size 순의 긴 스크롤 대시보드. 각 섹션은 차트 + 모델 선택기(30개 선택) + 제공자 색상 범례 + 섹션별 앵커 내비게이션.
- 상호작용: 차트 위 모델 클릭 → 모델 상세; 모델 선택기에서 제공자별 모델 추가; "Most attractive quadrant"/"Pareto line" 오버레이; Intelligence vs Cost per Task, Intelligence vs Time per Task, Intelligence vs Output Tokens per Task 전환; 릴리스별 보기(`/models/releases`).
- 시각화: 비용-성능 파레토 산점도가 핵심. ValueRate는 표(`ledger-table`) 중심이며 파레토는 배지로만 표시(차트 없음).
- 약점(HN 사용자 발화 기반, 03c 참조): "Artificial Analysis에서는 내가 분석하고 알아내야 한다"는 복잡성 불만이 있고, 반대로 "presentation이 훨씬 낫다"는 반대 의견도 존재. 한국어 미지원.
- 접근성/키보드/모바일 상세 동작: `미확인`(차트 캔버스 대체 텍스트, 키보드 탐색 등 1차 문서 미확인).

### A.3 아키텍처 및 코드베이스 설계

- 비공개 상용 서비스(코드 비공개) → 아키텍처 상세 `미확인`.
- 공개적으로 확인 가능한 설계: (1) 자체 평가 하네스(9개 평가, 6시간 주기 실행, deprecated 18시간) → 원시 토큰 사용량/비용/속도 측정 → 지수 가중 Task Cost 산출, (2) 벤치마크·가격·속도 데이터를 한 모델 ID 축으로 정규화, (3) Data API v2 + Data Platform 제공, (4) 도메인별 Capability Index(Finance/Legal/Healthcare/Engineering/Economics)로 평가 묶음을 재사용.
- ValueRate 대비 시사점: ValueRate `scripts/sync.ts`는 Epoch AI·SWE-bench·LiveBench·Arena·AA 등 외부 벤치마크 점수만 가져오며, **실행 토큰 프로파일(태스크별 입력/캐시/추론/응답 토큰 수)** 은 저장하지 않는다. `task-presets.json`의 고정 가정치가 유일한 토큰 모델이다.

### A.4 성능 및 최적화

- 828개 모델 × 52개 평가 데이터를 한 페이지에서 차트 다수로 렌더링(클라이언트 차트 렌더링). 구체 번들 크기·LCP 수치 `미확인`.
- 벤치마크 수집 주기(6시간/18시간)와 5일 이동평균으로 데이터 신선도·노이즈 완충.
- 교훈: 차트 중심 대시보드는 정보량은 많지만 첫 화면 인지 부하가 크다(03c HN 피드백). ValueRate는 "1위 스포트라이트 + 상위 8행 표"로 요약을 먼저 보여주는 구조가 이미 더 가볍다.

### A.5 안정성, 보안 및 운영성

- 인증/과금이 있는 유료 Data Platform(계약·약관 PDF). API 키 기반 접근.
- 라이선스: 상용 서비스, 데이터 재사용 조건은 Data Platform Terms에 따름(`미확인` 상세).
- 운영: 6시간 주기 자동 벤치마크 실행, deprecated 모델 18시간 주기, 에러율 풀링.
- ValueRate는 `ARTIFICIAL_ANALYSIS_API_KEY` 미설정 시 경고 후 Epoch/공개 폴백으로 대체(`daily-sync.yml:58-64`) — 외부 의존 실패 격리는 양호.

### A.6 실제 사용자 피드백 및 이탈 트리거

- 칭찬: "Artificial Analysis' own cost per task is a more fair estimation of cost" (HN 49830866), "Artificial Analysis does a good job of this" (동일 스레드, cost per task 지지 다수), "You're better off going directly to artificial analysis" (동일).
- 불만: (1) 화면이 복잡해 "내가 분석하고 알아내야 한다"(동일 스레드 반대 의견), (2) 비싼/느린 모델의 변형(max/xhigh/low 등)이 많아 비교 피로, (3) 구독 요금제·토크 패키지(OpenCode Go 등)를 다루지 않음 → 사용자가 "월정액에서 모델별 토큰/비용을 계산해주는 사이트"를 별도로 요구(동일 스레드 `Tepix` 댓글).
- 이탈 트리거: 무료로 구독 vs API 판단을 하고 싶은 사용자는 AA만으로 답을 못 얻어 ValueRate·codingplan·계산기 사이트로 이동할 여지가 큼. 반대로 "실측 cost per task"를 요구하는 파워유저는 ValueRate의 가정치 기반 비용을 신뢰하지 않을 수 있음.
- Top 불만 5개는 단일 HN 스레드 기반이므로 03c에서 종합한다.

---

## B. PromptSpend (https://promptspend.com/ · https://github.com/AndrewAvery7/promptspend, MIT)

### B.0 확인된 1차 사실

- 221개 모델·24개 제공자, 가격 최종 변경 2026-12-01, 소스 확인 2026-12-26.
- 출처 비율: 198개(90%) 벤더 자체 페이지에서 직접 읽음, 23개(10%) 공개 가격 피드. 불일치 플래그 0건, 계정/광고 없음(사이트 문구) — 단, README에 Google Analytics 4·Meta Pixel·LinkedIn Insight Tag·Microsoft Clarity·Ahrefs/Cloudflare Web Analytics가 2026-10~11월 도입되었다고 명시(사이트 문구 "no ads"와 별개로 추적 스크립트 존재).
- 가격 출처 우선순위(`/about/`): ① 벤더 공식 페이지에서 손 검증한 요율(최우선) → ② LiteLLM 커뮤니티 가격 목록(피드 출처로 라벨) → ③ OpenRouter는 교차 확인 전용(플래그만 올리고 숫자는 바꾸지 않음 — 리셀러 가격이 벤더 정가와 다를 수 있으므로).
- 검증 파이프라인: 매일 아침 GitHub Action이 소스를 재조회; 소스 누락 또는 카탈로그가 갑자기 축소되면 **아무것도 게시하지 않고 크게 실패(fail loudly)**; 별도 일일 체크가 벤더 가격 페이지를 재확인; 두 소스 불일치 시 조용히 결정하지 않고 `disputed` 표시.
- 가격 파이프라인이 제품의 중심("The pricing pipeline is the product"): 캡처 패턴은 패밀리 단위라 새 모델 버전이 코드 수정 없이 자동 포착. 결과를 커밋하거나 사람 리뷰 PR 생성.
- 데이터 공개: `https://promptspend.com/data/pricing.json` (`schemaVersion:2`, `generatedAt`, providers, models: input/output/cachedInput/cacheWrite/batchDiscount/longContext{thresholdTokens,input,output}, tokenizer{kind,encoding}, provenance{source: vendor|litellm|openrouter, lastVerified, lastChanged?, verifiedUrl}, aliasOf, stale, needsReview/reviewNote). 가격 이력 CSV(CC BY 4.0, 2026-08-02 이후).
- 기능 표면: Estimate(프롬프트 붙여넣기 또는 슬라이더, 최대 4개 모델 비교, 월/연/사용자당/마진), Compare(가격-역량 value map + 정렬 가능한 카탈로그, 행별 출처·확인일), Learn(7개 인터랙티브 레슨), Free tiers(제공자 페이지 원문 인용 + 링크 + 날짜, 매일 재확인), Receipt(대화에 붙여넣는 비용 감사 객체), Data & Alerts(파이프라인 상태, 전체 프로비넌스, 플래그, Atom 피드/PR/브라우저 푸시/이메일 다이제스트), MCP 서버(`@promptspend/mcp`, npm 다운로드 4,775), VS Code/Open VSX 확장(8,766), 키 없는 CORS 오픈 API/CSV, iOS/Android 앱, GitHub Action, 토큰 카운터, Claude 토큰 비용 계산기.
- 계산 엔진 차이(README "Things it does that most calculators get wrong"): 출력 별도 가격(평균내지 않음), 채팅 이력 복리 증가(턴 수 제곱 규모), 패밀리별 토크나이저(OpenAI계는 브라우저에서 js-tiktoken 정확 계산, 그 외는 보정 비율임을 라벨), 캐시 쓰기 비용(OpenAI/Anthropic 입력의 1.25배) 과금·캐싱 기본 OFF, 장문 컨텍스트(272K 초과 시 OpenAI 요청 전체 2배 입력·1.5배 출력, 요청 단위 적용), 추론 토큰 배수, 프로모션 가격 만료일, 모든 비공개 가정치 결과 하단 공개, 컨텍스트/출력 한계 초과 시 "불가능 시나리오"로 표시.
- 규모·품질: 516개 크롤링 가능 정적 페이지(모델별·제공자별·큐레이션 비교), 2,864 테스트, Playwright 4 뷰포트+axe, `tokens.css` 대비 4.5:1 테스트, 색각 이상(protanopia/deuteranopia) 팔레트 CI 테스트, 터치 44×44·포인터 24×24·12px 미만 텍스트 금지·320px부터 가로 스크롤 없음, 대화상자 닫힘 시 포커스 반환, JS/CSS 모두 `prefers-reduced-motion`, Ctrl/Cmd+K 커맨드 팔레트, `npm run check:csp`, 번들 예산 CI(초기 ~100KB gzip, 105KB 초과 시 실패; README 배지에는 119KB gzip 표기), 무브러시 토크나이저 ~3MB 청크는 붙여넣기 시 지연 로드.
- GitHub: 918 commits, MIT, 1★(공개 스타 수는 낮지만 사이트·npm·VS Code 다운로드 지표는 별도).

### B.1 기능 완성도 및 엣지 케이스

| 항목 | PromptSpend | ValueRate AI | 격차/차용 |
|---|---|---|---|
| 작업당 비용 | 3개 표준 워크로드(지원 챗봇, 문서 요약기, 코딩 에이전트) + 프롬프트 붙여넣기·슬라이더 기반 커스텀 추정 + 토크나이저 정확/보정 | 7개 프리셋(`task-presets.json`), 멀티턴/컨텍스트 증가/추론 배수/캐시 쓰기/장문/Off-Peak/배치 | ValueRate는 프리셋·단가 모델이 더 정교(Off-Peak/배치 비중첩, 모달리티 네이티브). PromptSpend는 **사용자 실제 프롬프트/대화 이력** 입력과 토크나이저가 강점 |
| 캐시 쓰기 처리 | 쓰기 비용(1.25×) 과금, 캐싱 기본 OFF, 쓰기 단가 미공개 시 입력가로 과금 | `cacheWriteInputPer1M` 없으면 입력가 하한 + `cacheWriteRatesUndisclosed=true`, 캐시 쓰기 토큰 프리셋 지원 | 유사. ValueRate는 플래그로 불확실성 노출 |
| 장문 컨텍스트 | 272K 초과 시 요청 전체에 2× input/1.5× output(OpenAI), 요청 단위 전환 | 모델별 `longContextThreshold` 초과 시 `longContext*` 단가(미공개 시 기본 단가+플래그) | ValueRate가 모델별 단가 구조 일반화, PromptSpend가 실제 프로모션/요청 단위 동작 반영 |
| 구독 요금제 | 없음(무료 티어 페이지는 있으나 구독 vs API 손익분기 없음) | 19개 플랜 원장·크레딧·초과 과금·손익분기·포트폴리오 | **ValueRate 우위** |
| 가격 이력/알림 | `lastChanged`, 가격 변경 페이지·Atom 피드·브라우저 푸시·이메일·GitHub PR·CSV 이력 | `briefings.json` 12건 + `/api/v1/changes.json`(구조화 이벤트) | PromptSpend 우위(전달 채널·이력 공개) |
| 정정·불일치 | 공개 `/corrections/`, `flagged for review`, `needsReview`+양쪽 숫자 | 리뷰 PR 격리, 이슈 알림. 공개 정정 페이지 없음 | PromptSpend 우위(공개 투명성) |
| 다국어/통화 | 영어, USD | 한국어, USD | 동일(둘 다 단일 언어) |
| MCP/IDE/앱 | MCP, VS Code, iOS, Android, GitHub Action | 없음(로컬 CLI SDK만) | **PromptSpend 우위** |
| 무료 티어 | 제공자 원문 인용·날짜·매일 재확인 | 없음(`:free` 모델 단가 0 처리만) | PromptSpend 우위 |

### B.2 UX/UI 및 인터랙션 디자인

- 4개 뷰(Estimate/Compare/Learn/Free tiers) + Receipt + Data & Alerts. 상단 "prices last changed / sources checked" 날짜 상시 노출, "221 models · 24 providers", "198 read against the vendor's own page (90%)", "0 prices flagged for review today" 등 신선도·신뢰 지표를 히어로에 배치.
- Ctrl/Cmd+K 커맨드 팔레트, 4개 모델 나란히 비교, 가치 지도(value map, 모든 점이 실제 버튼), 테마(accent/background)·`localStorage`에는 인터페이스 선택만 저장.
- 접근성: 대비 4.5:1·색각 이상 팔레트·터치 타깃·최소 폰트 12px·포커스 반환을 CI로 강제. ValueRate도 토큰 검사·a11y 테스트가 있으나 "색각 이상 시뮬레이션"·"대비 자동 테스트"·"커맨드 팔레트"·"폰트 최소 크기 테스트"는 없음(`tests/` 39개 파일 목록 기준).
- ValueRate 대비 약점 없음(정보 밀도는 ValueRate 원장 표가 더 높음). 단 PromptSpend는 추적 스크립트(GA4/Meta/LinkedIn/Clarity)를 동의 스위치 없이 넣어 프라이버시 관점에서 일관성 논란 소지(README에 자백).

### B.3 아키텍처 및 코드베이스 설계

- 모노레포: `src/lib/engine/`(순수 함수 비용 엔진, React 없음, 테스트 집중), `src/lib/tokenize/`(정확 토크나이저 지연 로드 + 보정 비율), `src/lib/pricing/`(카탈로그 스키마·검증·조회), `src/components/`(4개 뷰), `src/lib/seo/`(슬러그·페이지 모델·HTML 렌더러 — 516페이지 생성), `scripts/`(일일 동기화, `scripts/lib` 단위 테스트), `data/`(캡처 패턴·수동 검증 override), `public/data/`(게시 카탈로그), `worker/`(알림 Cloudflare Worker), `api/`(공개 가격 API 별도 패키지), `mcp/`, `vscode/`, `apps/mobile/`, `tests/`(Playwright 4 뷰포트+axe).
- 단일 진실 원천: MCP와 VS Code 확장이 **같은 비용 엔진을 import**해 웹과 계산이 어긋나지 않게 함.
- 카탈로그 스키마 버저닝(`schemaVersion:2`) + 프로비넌스 필드 내장(`source`, `lastVerified`, `lastChanged`, `verifiedUrl`, `stale`, `needsReview`, `reviewNote`, `aliasOf`).
- `verify` 스크립트가 타입체크·린트·포맷·인코딩·테스트(커버리지 임계치)·게시 테스트 수·페이지 수·프로덕션 빌드·카탈로그 스키마·번들 예산·CSP·SEO 검사를 한 번에 수행하고, 배포 워크플로가 CI와 같은 재사용 워크플로를 호출해 통과한 아티팩트만 배포.
- ValueRate 대비 도입 가능 패턴: (1) 순수 엔진 레이어 분리(현재 `shared/*`가 사실상 이 역할이나 UI 컴포넌트 내부 계산이 일부 섞임), (2) 프로비넌스 필드의 게시 카탈로그 스키마 편입, (3) MCP/CLI가 같은 엔진 import, (4) 동기화 실패 시 게시 보류(fail closed), (5) 정적 SEO 페이지 생성기.

### B.4 성능 및 최적화

- 초기 페이지 ~100KB gzip(CI 상한 105KB, README 배지 119KB gzip 표기 — 배지와 본문 수치가 불일치하나 README 원문 그대로 기록), 정확 토크나이저는 ~3MB 청크로 붙여넣기 시에만 지연 로드.
- 516개 정적 페이지를 같은 카탈로그·엔진으로 빌드, Cloudflare 정적 호스팅 + 알림 Worker만 동적.
- Vite 빌드(추정 근거: `vite.config.ts` 존재) — ValueRate의 Astro 7 + React Island와 유사한 정적 접근. 성능 예산 CI가 ValueRate에 없는 핵심 차이.
- ValueRate 실측: `/calculator` HTML 144.9KB, `/models` 116.1KB, React client 청크 203.5KB, CSS 62.7KB → 초기 전송량이 PromptSpend 예산(105KB gzip) 대비 클 가능성이 높다(ValueRate gzip 수치 미측정 — `미확인`).

### B.5 안정성, 보안 및 운영성

- 실패 시 게시 보류, 소스 불일치 플래그, 공개 정정 페이지, "잘못된 가격은 이 프로젝트의 가장 심각한 버그 클래스"로 보안 정책에 포함.
- CSP: `npm run check:csp`가 설정값에서 생성한 허용 origin 외의 출처를 차단; `connect-src`를 설정값에서 생성해 의존성 탈취 시 프롬프트 유출 방지.
- 프라이버시: 붙여넣은 텍스트는 브라우저 밖으로 나가지 않음, 알림 가입 시 이메일·모델·가입일만 저장, 이중 옵트인·원클릭 해지. 단 추적 픽셀은 동의 스위치 없이 강제(약점).
- 테스트 2,864개, 커버리지 임계치, Playwright+axe, 대비/CVD CI, CSP 체크, 번들 예산.
- 라이선스: MIT(코드 차용 가능), 데이터 이력 CSV는 CC BY 4.0. 폰트는 SIL OFL 1.1.
- ValueRate 대비: ValueRate는 서버 리소스 없는 정적 사이트로 공격면이 더 작고, 1차 도메인 화이트리스트·safe-fetch·격리 PR 등 수집 보안이 강점. 반면 ValueRate는 정적/런타임 테스트 39파일·커버리지 수치 없음·CSP 자동 체크 스크립트 없음·번들 예산 없음·공개 정정 페이지 없음.

### B.6 실제 사용자 피드백 및 이탈 트리거

- 직접 사용자 리뷰(앱스토어/레딧)는 본 조사에서 확인하지 못함(`미확인`). 확인 가능한 신호: npm `@promptspend/mcp` 4,775 다운로드, VS Code 8,766 다운로드(레지스트리 누적, 자동 설치 포함), Hacker News/제품 헌터 등록 다수 배지.
- 제품이 공개한 자체 정정·불일치 데이터: 2026-12-26 기준 불일치 플래그 0건, 90% 벤더 페이지 직접 확인.
- 이탈 트리거(추론): 벤더 페이지 직접 읽기 비율이 낮아지거나, 프로모션 만료/가격 개편을 놓치면 신뢰가 급락. PromptSpend는 이를 "파이프라인 실패 시 게시 중단"으로 방어. 추적 스크립트 강제 도입은 프라이버시 민감 사용자 이탈 요인이 될 수 있음.
- ValueRate에 대한 시사: PromptSpend의 "한눈에 보이는 검증 비율·확인일·불일치 0건·정정 로그"는 ValueRate의 `first-party-doc 22/54`를 더 정직하게 전면에 노출하고, 공개 정정/디프 피드를 갖춰야 할 근거가 된다.

---

## C. LLM Pricing (https://llmpricing.dev/en/)

### C.0 확인된 1차 사실

- About: "models.dev(MIT) 가격·capability 데이터 + Artificial Analysis 품질·속도 벤치마크 + OpenRouter 실사용 인기"를 병합, 동일 모델을 호스트별로 병합해 blended price 계산·capability 정규화. "독립적, 모델 제공자와 제휴·후원 없음", 가격은 참고용이며 공식 페이지 확인 권장.
- API(`/en/api/`): 정적 JSON, 키 없음, CDN 제공, 빌드마다 갱신.
  - `GET https://llmpricing.dev/api/models.json`: `official/blendedOfficial`(랩 자체 API 가격, 없으면 null), `reference/cheapest`(공식/최저 유료 채널, input/output/cache-read per 1M), `outputModalities/generationPrices`(텍스트 토큰 비교에 미포함), `blendedRef/blendedMin/blendedTrusted`(input×0.75 + output×0.25, 신뢰 채널은 게이트웨이 제외), `context`, `outputLimit`, `capabilities`(tri-state), `aa`(idx, coding, agentic, indices, speed, taskCost, evals — AA 미게시 시 null), `usage`(OpenRouter 30일 순위·토큰·점유율), `hostCount`, `spread`, `status`, `openWeights`, `releaseDate`, `lastUpdated`, `url`.
  - `GET /api/providers.json`(제공자 tier: first-party/cloud/gateway, 모델 수, SDK, API base, docs), `GET /llms.txt`.
  - 라이선스·출처: 데이터 재사용 CC BY 4.0, LLM Pricing 및 업스트림 출처 표기.
- 안내 문구: "사이트에 per-client 쿼터는 없지만 호스트 트래픽 제한이 있으니 캐시해서 쓰라"고 명시.
- 페이지 UI 상세(차트/필터/키보드): 본문이 JS 렌더링되어 `webfetch`로는 내비게이션만 수집됨 — 세부 `미확인`.

### C.1 기능 완성도 및 엣지 케이스

| 항목 | LLM Pricing | ValueRate AI | 격차 |
|---|---|---|---|
| 모델 범위 | models.dev 전체(호스트별 라우트, 10,000+ 엔트리 기반으로 추정 — 정확한 자사 표시 수 `미확인`) | 54개 모델(랩 공식 단가 중심) | 커버리지·호스트별 최저가 비교는 LLM Pricing 우위 |
| 멀티 호스트/리셀러 가격 | `cheapest`, `hostCount`, `spread`, `blendedTrusted`(게이트웨이 제외) | 1차 공식 출처만 허용(리셀러·게이트웨이 제외) | **철학적 대립**. ValueRate는 신뢰(1차) 우선, LLM Pricing은 최저가·호스트 비교 우선. ValueRate도 "공식 랩 가격 vs 게이트웨이"를 별도 티어로 분리하면 두 요구를 모두 충족 가능(현재 미구현) |
| 작업당 비용 | `aa.taskCost` 필드로 Artificial Analysis 값 전달 | 자체 프리셋 기반 계산 | ValueRate는 워크로드 커스터마이즈·오프피크/배치/장문/구독 원장이 강점 |
| 품질 지표 | AA 지능/코딩/에이전틱/도메인 인덱스/속도/taskCost 전달 | coding/reasoning/general 3축 | LLM Pricing 우위(데이터 깊이) |
| 구독 요금제 | 없음 | 19개 플랜 원장 + 손익분기 | ValueRate 우위 |
| 사용량 신호 | OpenRouter 30일 사용량 순위·점유율 | 없음 | LLM Pricing 우위(실사용 인기 지표) |
| 정적 API | `models.json`, `providers.json`, `llms.txt`, CORS·키 없음, CC BY 4.0 | `/api/v1/{models,plans,presets,briefings,rankings,router-policy,changes,openapi}.json`, CORS, 봉투 스키마, OpenAPI 3.1, SDK | ValueRate가 API 설계·문서·스키마 버저닝 우위. LLM Pricing은 호스트·최저가·AA 지표 필드가 풍부 |
| 데이터 신선도 표기 | `lastUpdated`, `reference.official` 플래그 | `lastVerifiedAt`, 출처 티어, 푸터 7일+ 경과 배지 | 유사 |

### C.2 UX/UI 및 인터랙션 디자인

- 내비게이션: Models / Leaderboards / Tools / Providers / Releases / Articles, 통화(USD)·언어(English) 선택, About/Contact/Privacy/RSS.
- 세부 UI·상호작용은 JS 렌더링으로 1차 확인 제한(`미확인`).
- 차용 포인트: `blendedTrusted`(게이트웨이 제외 최저가)처럼 "신뢰 등급별 최저가"를 분리 노출하는 개념은 ValueRate의 출처 티어 철학과 정렬된다.

### C.3 아키텍처 및 코드베이스 설계

- 정적 사이트 + 빌드 시 생성되는 정적 JSON/`llms.txt` + CDN. 업스트림 3개(models.dev, Artificial Analysis, OpenRouter)를 빌드 타임에 병합.
- ValueRate와 유사한 "정적 사이트 + 정적 API" 아키텍처이나, LLM Pricing은 **업스트림 병합 결과를 그대로 재배포**(1차 검증 계층 없음), ValueRate는 자체 Zod 스키마·1차 도메인 화이트리스트·수집/감사 파이프라인을 거친다.
- 라이선스: 데이터 CC BY 4.0(출처 표기 시 차용 가능), 사이트 코드 라이선스 `미확인`.

### C.4 성능 및 최적화

- CDN 정적 JSON, 빌드마다 갱신, 클라이언트 쿼터 없음. 번들·응답 크기 실측 `미확인`.
- ValueRate 시사점: `models.json` 같은 카탈로그 JSON을 호스트별·필드 선택·gzip 예산으로 나누는 샤딩/필드 축소 아이디어(현재 ValueRate `/api/v1/models.json` 69.4KB, `rankings.json` 147KB, `router-policy.json` 210.8KB).

### C.5 안정성, 보안 및 운영성

- 독립성 선언·출처 표기·CC BY 4.0. 업스트림(models.dev 등) 장애/오류가 그대로 전파될 수 있음(자체 교차 검증 계층 없음).
- ValueRate는 수집 단계에서 1차 도메인 화이트리스트·인용 검증·이상치 격리를 수행하므로 데이터 신뢰성 통제는 더 강하지만, 커버리지 확장을 위해 models.dev/OpenRouter 같은 카탈로그를 **티어 분리된 보조 소스**로 더 활용할 여지가 있다(현재 `pricingProvenance`에 multi-catalog/single-catalog 티어가 이미 존재).

### C.6 실제 사용자 피드백 및 이탈 트리거

- 공개 사용자 리뷰/이슈 저장소 확인 불가(`미확인` — 저장소 비공개 또는 미확인).
- 추론되는 강점·약점: "호스트별 최저가+AA 지표+정적 API"는 개발자·에이전트에게 매력적. 반대로 1차 공식 문서 검증과 구독 요금제가 없어 "공식 가격 신뢰"와 "구독 vs API" 의사결정에는 부족.
- 이탈 트리거: 업스트림 데이터 오류(모델 단가·컨텍스트)가 정정 없이 노출될 경우, 또는 사용자가 공식 랩 가격을 원할 경우.

---

## D. Price Per Token (https://pricepertoken.com/)

### D.0 확인된 1차 사실

- 808+ 모델(FAQ 표기), "56 models available at no cost", 입력 $0~$75/1M 범위.
- "Our pricing data is updated daily from official provider APIs and OpenRouter." 가격 이력 페이지(`/pricing-history`), 트렌드(`/trends`).
- 메인 표: Provider/Model/Context/Input/Output/Cached Input/Coding/MMLU/GPQA/Actions(Try, Vote), "Showing lowest price across all providers", 일부 모델은 프롬프트 길이 구간별 가격(200K 미만 표시).
- 필터: Tool Use 372, Vision 222, Reasoning 108, Web Search 115, PDF Input 103, Caching 215, Audio In 31, Open Source 284.
- 도구·디렉토리: Pricing Calculator, Model Comparisons, Token Counter, LLM Playground, AI Coding Tracker, MCP Server, Subscription Calculator, AI Coding Assistants/AI Agent Frameworks/LLM Observability/Local LLM Runners/MCP Servers/AI Jobs 디렉토리, Embedding/Image/Fine-Tuning/GPU Pricing, AI Subscriptions, Price History, Endpoints(Together, Bedrock, Groq, Fireworks, Cerebras, OpenRouter, Azure, Google AI Studio, Nebius, Cloudflare Workers AI, DeepInfra, SambaNova, Novita, SiliconFlow, Parasail, GMICloud, BaseTen, Gonka, FlexAI, Verda, OpenUncensored, Koi Compute — 20+), Free AI APIs, 벤치마크 리더보드(Coding/Math/Writing/RAG/Local/Hermes/Cursor/Windsurf/Cline/Aider/GitHub Copilot/Bolt/Continue.dev 등).
- 수익화: `/sponsor` 광고, 뉴스레터, "Built by @aellman", 2026 68 Ventures, LLC.
- HN 44682465(2025-07-25, 339점, 130댓글)에서 출시 당시 데이터 오류 지적(Google Gemini 2.5 Flash-Lite $0.10 vs 사이트 $0.40 표기 → 제작자 정정), "OpenRouter 종사자"가 "정답 렌즈는 모델별이 아니라 엔드포인트별 가격"이라고 지적.

### D.1 기능 완성도 및 엣지 케이스

| 항목 | Price Per Token | ValueRate AI | 격차 |
|---|---|---|---|
| 모델/엔드포인트 범위 | 808+ 모델, 20+ 엔드포인트, 최저가 표시, 무료 56개 | 54개 모델(공식 랩 API), 멀티모달 4종(오디오/이미지/비디오 네이티브 단가) | Price Per Token 압도적 커버리지. ValueRate는 네이티브 멀티모달·Off-Peak/배치/장문 세밀 모델링 |
| 가격 이력 | `/pricing-history`, `/trends` | 브리핑 12건 + `changes.json`(탐색 UI 없음) | Price Per Token 우위 |
| 구독 계산기/구독 디렉토리 | `/subscription-calculator`, `/subscriptions` | 19개 플랜 원장·초과 과금·손익분기·포트폴리오 | ValueRate가 원장 깊이 우위, Price Per Token은 커버리지·노출 우위 |
| 벤치마크 | Coding/MMLU/GPQA + 리더보드 다수(AA/HuggingFace 표기) | coding/reasoning/general + Pareto + 가성비 점수 | 유사, ValueRate가 "가성비 종합 점수"라는 의사결정 지표 제공 |
| 사용자 참여 | Playground Try, Vote, Discussion, 뉴스레터 | 없음 | Price Per Token 우위(체류·피드백 루프) |
| 접근성/키보드 | `미확인` | a11y 테스트·토큰 검사 존재 | ValueRate 우위(검증 가능) |

### D.2 UX/UI 및 인터랙션 디자인

- 한 화면에 대형 정렬 표 + 상단 캡 필터 칩 + 컬럼 선택 + 모델별 상세 페이지 + 비교 + 플레이그라운드. 많은 디렉토리·툴로 내부 링크 네트워크(SEO 강점).
- ValueRate 시사점: (1) 정렬·컬럼 선택·필터 칩 UX는 ValueRate 리더보드·카탈로그와 유사하며, (2) 모델 상세 페이지·비교 페이지·토큰 카운터·구독 계산기의 명확한 분리 네비게이션은 ValueRate의 통합 허브(홈+6페이지)보다 발견성이 높다.
- 광고·스폰서로 인한 시각적 밀도·신뢰도 트레이드오프 존재(광고 표기 `/sponsor`).

### D.3 아키텍처 및 코드베이스 설계

- 코드 비공개 → 내부 아키텍처 `미확인`. 공개 근거로는 "official provider APIs + OpenRouter에서 일일 수집", 모델별 정적 페이지 다수, MCP 서버 운영.
- ValueRate의 정적 Astro+React Islands+정적 API+SDK 구조가 오픈소스/감사 가능성 측면에서 우위.

### D.4 성능 및 최적화

- 다수 정적 페이지·대형 표·20+ 엔드포인트 페이지·이미지. 성능 실측 `미확인`.
- 808개 모델 표를 한 페이지에 렌더링(가상화 여부 `미확인`). ValueRate는 52개 활성 모델 기준 페이지네이션(20/12)+클라이언트 지연 로드.

### D.5 안정성, 보안 및 운영성

- 데이터 정확성: 출시 당시 오류 정정 이력(HN), "daily update from official provider APIs and OpenRouter" 주장. 소스 우선순위·불일치 처리 정책은 공개 문서에서 `미확인`.
- 광고 수익 모델 → 중립성은 "정렬 기준이 가격"이라는 전제에 의존.
- 보안/프라이버시 정책 페이지 존재(`/privacy-policy`, `/terms-of-service`), 상세 `미확인`.

### D.6 실제 사용자 피드백 및 이탈 트리거

HN 44682465에서 확인된 사용자 반응(원문 인용):
- 기대: "I face the same problem, constantly trying to hunt down the latest pricing... putting it on my toolbar" (jacob019), "Love it!".
- 불만·이탈 트리거:
  1. **데이터 오류**: "But the data is... wrong? Google Gemini 2.5 Flash-Lite costs $0.10/mtok input but is shown here as $0.40/mtok?" → 제작자가 인정·수정. 잘못된 가격 1건이 신뢰 전체를 흔든다.
  2. **엔드포인트·변형 미구분**: "the right lens is price per token by endpoint, not by model; fast/slow, thinking/non-thinking..." (OpenRouter 종사자).
  3. **프로바이더·양자화·배치 차이**: "same model can still be different quantizations; some providers offer batch pricing...".
  4. **토큰 비등가성**: "token are not equivalent across provider/models... what is really needed is to know how much a given query/answer will cost you".
  5. **누락 모델**: "It doesn't even list the price for GPT-4.1 (full model). This means it's not thorough" (OutOfHere).
  6. 요청: "please timestamp the benchmarks, and rerun them periodically, so vendors can't quietly cost optimize the model" (esafak).

---

## E. codingplan.fyi (wmpeng/codingplan, MIT)

### E.0 확인된 1차 사실

- 2026-12-23 갱신 기준 **43개 플랫폼, 150개 판매 중 구독 요금제, 3개 종량제 API, 220개 모델, 3,104개 요금제-모델 관계**.
- 공개 JSON: `platforms.json`(플랫폼 소개·구매 상태·평점), `plans.json`(요금제 가격·모델 할당량·API 단가), `models.json`(모델 능력·평가 점수·공식 API 가격), `announcements.json`(공지·기간 한정 할인), `changes.json`(가격·한도·모델 입출점 변경 예고).
- 섹션: 플랫폼 소개(43개), 모델별 "인기 모델 가격과 할당량 비교"(5시간/주간/월간/종합 단가, 예: Claude Fable 5.2 Claude Max 5h 108.53M·주 408.81M·월 1,635.22M·¥0.2079/M), 플랫폼 비교(상태·평점·소개), 요금제 개요(플랫폼별 판매 요금제 수·가격대·대표 모델), 진행 중 활동/변경 예고(예: "腾讯Hy3计划下线 2026-12-30", "TRAE 국내판 Kimi K3.2 Flash 신규 한정 무료 종료 2026-12-26"), 아티클, FAQ, 공개 JSON 안내, GitHub Discussions 피드백.
- "종합 단가" 계산 FAQ: 구독 종합 단가 = 해당 모델에 분담된 비용 ÷ 참고 월 토큰 할당량(할당량 전부 소진 가정), 기본은 첫 달 가격·외화는 위안 환산, 모델이 공유 할당량의 최대 절반만 쓸 수 있으면 비용 절반 배분, 종량 API는 입력/캐시 읽기/출력 비율로 환산, 일부 할당량은 실측/추정이며 컨텍스트 길이·캐시 적중률·출력 비중에 따라 실제 소비가 달라진다고 명시.
- 공유 할당량 풀 설명: 다중 모델 구독은 공유 풀을 쓰며, 모델별 할당량은 각각의 참고 상한이고 **합산할 수 없으며**, 5시간/주간/월간 창이 동시에 적용.
- "알 수 없음"과 "독립 제한 없음"을 구분(불확실성을 0으로 보지 않음).
- 수익화: 모든 외부 링크가 `https://api.dreamfree.space/c/s/...` 제휴 리다이렉트 형태.
- GitHub: 1,440★, MIT, 51 open issues / 73 total issues, push 2026-12-24. 이슈 예: #5 联通云 추가 요청(댓글 7), #25 火山 plan 최신 모델, #18 "Minimax 只是价格上看起来最便宜", #33 "火山引擎消耗快本质是TokenPlan, 假的使用次数"(공유 할당량·가짜 사용량 의심), #55 "讯飞的coding plan避坑, 一直反馈503".

### E.1 기능 완성도 및 엣지 케이스

| 항목 | codingplan.fyi | ValueRate AI | 격차 |
|---|---|---|---|
| 구독 요금제 수 | 150개(43개 플랫폼) | 19개(활성) | 7.9× 커버리지 |
| 요금제 한도 모델 | 5시간/주간/월간 토큰 창, 공유 풀, "독립 제한 없음" vs "알 수 없음" 구분 | `quotaType`(rolling-window/credits/fast-slow-pool/unlimited/undisclosed) + `quotaSummary` 자유 텍스트, `monthlyCreditAllowanceUsd` 5/19개 | **ValueRate 최대 구조적 격차**: 창별 구조화 수치가 없어 `min(5h×35.2, 주×4.4, 월)` 같은 용량 계산·한도 병목(rate limit bottleneck) 분석 불가 |
| 초과 과금 | FAQ·요금제 상세 | `overagePolicy`(hard-cap/slow-queue/payg-api/topup-credits/unknown), `overageCreditMultiplier` | ValueRate가 구조화 모델링 우위 |
| 모델별 요금제 환산 단가 | 종합 단가(¥/M) — 구독료 ÷ 참고 월 토큰 할당량 | `valueRateScore`(성능 65% × 비용 효율 35%) + `breakevenForPlan`(크레딧/초과 포함 실질 월비용) | ValueRate는 초과 과금 반영, codingplan은 요금제 간 단가 비교에 직관적 |
| 변경 예고·공지 | `announcements.json`·`changes.json` + 만료일 캘린더 | `briefings.json` 12건 + `changes.json`(예고 기능 없음) | codingplan 우위 |
| 모델 벤치마크 | AA/DeepSWE/LiveBench/Arena + 아티클 | Epoch/AA/SWE-bench/LiveBench/Arena | 유사 |
| 가격 정확도 표기 | "일부 할당량은 실측/추정" 명시, Discussions로 수정 요청 | 인용 검증·1차 화이트리스트·출처 티어·리뷰 PR | ValueRate 우위(프로비넌스 강제) |
| 수익·중립성 | 제휴 링크 다수 | 없음(광고·제휴 없음) | ValueRate 우위 |

### E.2 UX/UI 및 인터랙션 디자인

- "在线选购与需求筛选"(예산·모델·국내 사용 가능·서드파티 CLI 필터), "在线价格与额度"(모델별 플랫폼 단가·5h/주/월 할당량), "在线套餐对比"(150개 요금제 주기 할인·요청 수·권익), "在线平台中心"(성가비·모델 커버리지·안정성 평가·상태 필터), "예고와 업데이트", "아티클 센터"로 분리된 다중 페이지 허브.
- README 자체가 `scripts/codingplan/render-readme.js`로 생성되며, 대형 비교표(모델별 상위 8개 옵션)를 GitHub에서 바로 보여줌.
- ValueRate 시사점: 요금제를 "5시간/주간/월간 창 × 모델별 할당량"으로 구조화하고, "만료·변경 예고"를 별도 표면으로 노출하는 UX가 강력하다. ValueRate 현재 `Plan` 스키마는 `quotaSummary` 문자열에 의존해 이런 비교표를 생성할 수 없다.

### E.3 아키텍처 및 코드베이스 설계

- 공개 GitHub(HTML/JS, MIT) + 공개 JSON 5종을 데이터 진실 원천으로 사용. README와 사이트가 같은 JSON에서 렌더링(README 상단에 "본 파일은 render-readme.js로 생성됨" 명시).
- GitHub Discussions로 데이터 수정·출처 제보를 받는 커뮤니티 운영.
- ValueRate와 유사한 "JSON 원장 → 정적 사이트/README" 패턴. 차이: codingplan은 데이터 필드가 요금제 한도·공지에 특화, ValueRate는 가격 단가·출처·검증 게이트에 특화.

### E.4 성능 및 최적화

- 정적 사이트 + 대형 README/표. 사이트 성능 실측 `미확인`.
- README에 모델 15개 이상 × 8개 옵션 표, 플랫폼 43개 표, 요금제 40+행 표가 모두 포함된 방대한 문서(응답 크기 큼). ValueRate README는 68줄로 간결.

### E.5 안정성, 보안 및 운영성

- MIT 코드. 데이터 수정은 PR/Discussions 기반, 자동 수집·검증 파이프라인 공개 여부는 `미확인`.
- 제휴 링크가 모든 외부 링크에 붙어 중립성·신뢰 리스크. 사용자 이슈에서 "假的使用次数"(가짜 사용 횟수)·"503" 같은 실제 서비스 불만이 제기됨 → 데이터가 실제 사용 경험과 괴리될 수 있음.
- ValueRate는 제휴 없음·1차 검증·격리 PR로 신뢰 통제가 강하지만, 사용자 제보 채널(공개 이슈·Discussions·정정 로그)이 없다.

### E.6 실제 사용자 피드백 및 이탈 트리거

- GitHub 이슈 73건에서 반복되는 요구: (1) 신규 플랫폼/모델 추가 요청(#5 联通云, #7 讯飞, #6 阶跃星辰, #28 DeepSeek V4), (2) 요금제 쿼터 신뢰 문제(#33 "假的使用次数"), (3) 서비스 안정성·과금 함정(#55 讯飞 503, #18 MiniMax "只看起来最便宜"), (4) 우대/대리구매 방법(#47 质谱 coding plan 代抢).
- 시사점: 구독 요금제 비교의 핵심 이탈 트리거는 **"표기된 한도·가격이 실제 청구/사용과 다르다"는 불신**이다. ValueRate의 `quotaCaveat`, `quotaWarningType`, `overagePolicy`는 이 문제를 구조화한 강점이며, 여기에 "사용자 실측 제보/정정 로그"를 붙이면 차별화 가능.

---

## F. 구독 vs API 손익분기 계산기 클러스터

### F.0 대상 및 확인된 1차 사실

1. **ToolColumn** (https://www.toolcolumn.com/calculators/llm-api-vs-subscription)
   - 12개 도구 라이브 체크, 최신 확인 2026-12-24.
   - 프리셋 4종(라이트 채팅·글쓰기 15턴/일·2K in/0.8K out·0% 캐시; 데일리 AI 코딩(IDE) 40턴/일·35K in/1.5K out·75% 캐시; 헤비 에이전틱 코딩 100턴/일·60K in/2.5K out·90% 캐시; 플래그십 추론 30턴/일·40K in/4K out·75% 캐시).
   - 입력: 턴/일(5~150+), 활성일/월(22), 입력 K tok/턴, 출력+추론 K tok/턴, 캐시 적중률(0/50/75/90%), 결제(연간 월환산/월간), API 모델 티어.
   - 산출: 30.8M 입력(75% 캐시)+1.32M 출력/월 시 최저 직접 API 청구액(예: DeepSeek V4.1 Flash API peak $4.03/월), 4개 프론티어 스위트(ChatGPT/Claude/Gemini/Grok)의 원시 API vs 연간 구독, **손익분기 턴/일**(ChatGPT Plus 약 26턴/일, Claude Pro 약 22, Grok Plus 약 8, Google AI Pro 약 14), 5시간/주간 롤링 캡 확인 권고.
   - 원문: "ChatGPT, Claude, Gemini, Grok 앱 구독은 고정 토큰 쿼터가 아니라 롤링 5시간/주간 컴퓨트 풀을 강제하므로 ToolColumn은 구독 토큰 상한을 지어내지 않고 정확한 API 지출과 실시간 구독 가격을 비교해 손익분기 턴/일을 보여준다."
   - 가정: 스테디스테이트 캐시 읽기 추정(Anthropic/OpenAI 캐시 쓰기 할증 제외), Grok 200K+ 자동 장문 할증, DeepSeek 피크 UTC 가격 및 50% 오프피크 반영.
2. **measuredlab** (https://measuredlab.com/tools/subscription-vs-api/)
   - 미국 가격 2026-12-25 기준 표기. 팀 좌석 10명, 활성률 60%, 활성 인원당 일 20태스크, 월 22 근무일, 활성 인원당 시간당 피크 6태스크, 한도 창 5시간, "태스크/창" 가정 편집.
   - 제공자 원문 인용을 그대로 제시("Pro gives you at least 5x more usage per 5-hour session than Free" 등) + 소스·읽은 날짜.
   - 결과: 구독 명목 비용($200) / "with the limit wall" 필요 구독 수 / 동일 작업 API 비용($1,010.59) / 손익분기 약 4.0 태스크/활성 인원/일. "API task cost visible output; hidden reasoning and cache discounts are not included".
   - 작업 프리셋 L1 마이크로 태스크, L2 50K 문서 심층 분석, L3 에이전틱 코딩 루프 15단계.
3. **capitalandcompute** (https://capitalandcompute.net/ai-subscription-vs-api-calculator/)
   - 2026년 6월 기준. 모델·태스크·빈도 선택 → 손익분기·구독 vs API 판정·절감액, 플랜별 비교표(GitHub Copilot Pro $10 12/월, Zhipu GLM Coding Lite $18 22/월, Kimi Code $19 23/월, Claude Pro $20 24/월, Cursor Pro $20 24/월, Windsurf Pro $20 24/월, ChatGPT Plus $20 24/월, Qwen Code Pro $50 60/월).
   - 원문: "Modeled from published per-token API rates and verified plan prices, not a benchmark", "Most plans cap usage and bill the overage at API rates, which flattens the savings at the very high end", "Treat the number as a range, not a point".
4. (비교) **peterwwillis/calculate-ai-cost**는 오픈소스이므로 03b에서 상세 분석.

### F.1 기능 완성도 및 엣지 케이스

| 항목 | 계산기 클러스터 | ValueRate AI | 격차 |
|---|---|---|---|
| 구독 vs API 판정 | 명확한 "손익분기 태스크/턴 per day" + 절감액 + 한도 벽 | `breakevenForPlan`(월 실행 횟수 기준), `costVerdict`, `bestDiff`, `capExhaustionRunsPerMonth`, `quotaWarningType` 9종, 연간 결제·크레딧 초과 과금(`topup-credits`×배수, `payg-api`) | ValueRate가 과금 정책 구조화 우위. 계산기들은 "하루/턴 단위" 직관 표현·프리셋 워크로드 편의성 우위 |
| 워크로드 입력 | 턴/일·입출력 토큰·캐시 적중률 슬라이더(실시간 재계산) | 프리셋 선택 + 일 실행 횟수 + (최적화기에서) 토큰 비율·품질·예산·제공자·출처 티어 제약 | 계산기 클러스터는 계산기 내 프리셋 4종·슬라이더가 풍부, ValueRate는 `SubscriptionBreakeven`이 프리셋+횟수만 받고 커스텀 토큰 비율은 최적화기(`WorkloadOptimizer`)로 분리되어 있음 |
| 구독 롤링 캡(5시간/주간) | ToolColumn·measuredlab: 창별 캡을 명시하되 토큰 상한을 지어내지 않음, measuredlab은 peak tasks/hour × window로 필요 구독 수 계산 | `quotaType='rolling-window'`, `quotaSummary` 문자열, `hasQuotaLimit`, `quotaCaveat` 경고만 있고 창별 수치 계산 없음 | **ValueRate 격차**: 요금제 스키마에 5h/주간/월간 구조화 필드가 없음 |
| 팀/좌석 시나리오 | measuredlab: 좌석·활성률·피크 시간대→구독 수 | ValueRate: `comparePortfolioAgainstPlans`(워크로드 포트폴리오)는 있으나 팀 좌석·피크 동시성 모델은 없음 | measuredlab 우위(팀 시나리오) |
| 불확실성 고지 | ToolColumn/measuredlab/capitalandcompute 모두 가정·제외 항목·가격 읽은 날짜 명시. capitalandcompute: "range, not a point" | ValueRate: `quotaCaveat`, `quotaWarningType`, `annualPriceUndisclosed`, `COST_PARITY_TOLERANCE_USD=0.005`, `disclosed` 판정 | 유사(ValueRate는 코드 수준 불확실성, 계산기들은 카피 수준 고지) |
| 프로모션/기간 한정 | Reddit r/LLMDevs 사례: "프로모션 가격은 만료일이 있어 자동 전환" | `plan.monthlyPriceUsd` 단일 현재가, 프로모션 만료일 구조 없음 | ValueRate 격차 |

### F.2 UX/UI 및 인터랙션 디자인

- 공통: 한 화면 계산기, 슬라이더/입력 즉시 결과 갱신, 결과 표에서 최저 API 모델·플랜별 손익분기·판정을 색/문장으로 제시, "왜 이 답인지" 문장 설명(capitalandcompute·measuredlab), 가격 읽은 날짜 상시 표기.
- ValueRate `SubscriptionBreakeven`: 일 실행 횟수·프리셋·결제 주기 입력 → 플랜별 손익분기 표 + `quotaWarningType` 경고. 기능은 더 구조적이나, "내 하루 작업 수→손익분기까지 몇 일/턴"의 문장형 설명·슬라이더 인터랙션·"한도 벽" 시각화는 계산기 클러스터가 더 직관적.
- 차용: (1) 턴/일·캐시 적중률·입출력 토큰을 직접 조절하는 슬라이더(최적화기와 통합), (2) "구독이 이기는 이유/지는 이유" 1문장 판정 + 다음 액션 링크, (3) 가격 읽은 날짜·출처 인라인 표시.

### F.3 아키텍처 및 코드베이스 설계

- ToolColumn/measuredlab/capitalandcompute: 비공개 웹 계산기, 내부 구조 `미확인`. 공개된 방법론이 상세(특히 ToolColumn의 "토큰 상한을 지어내지 않음", measuredlab의 원문 인용+한도 벽 계산).
- ValueRate: `shared/calculator.ts`(821줄)의 순수 함수로 계산 로직이 패키지화되어 SDK/API에서도 재사용 가능(계산기 클러스터는 웹 전용으로 추정). 라이선스 MIT(`@value-rate/sdk`).

### F.4 성능 및 최적화

- ValueRate 계산기: `SubscriptionBreakeven`은 `client:visible`, `WorkloadOptimizer`는 `client:load`, `/calculator` HTML 144.9KB(카탈로그 JSON 인라인 포함). 계산기 클러스터 성능 실측 `미확인`.
- ValueRate는 카탈로그 전체를 HTML에 인라인하고 최적화기·손익분기기가 같은 데이터를 공유(`src/lib/calculator-catalog.ts`)하도록 최근 최적화됨(커밋 `2388001`). 추가로 초기 JS 예산 측정 필요.

### F.5 안정성, 보안 및 운영성

- 계산기 클러스터는 가정·출처·날짜를 카피로 고지하나 검증 자동화·테스트 공개 여부 `미확인`.
- ValueRate는 계산 로직 단위 테스트(`calculator.test.ts`, `optimizer.test.ts`), API 스키마 검증, 정적 사이트라 서버 공격면 없음. 다만 계산 가정 변경 시 회귀를 잡는 골든 테스트(예: 특정 플랜 손익분기 스냅샷) 유무 `미확인`.

### F.6 실제 사용자 피드백 및 이탈 트리거

- Reddit r/LLMDevs(1y38snw): "Some prices are promotional and change on fixed dates, so the tool switches automatically when they expire" — 프로모션 자동 만료 처리에 대한 사용자 관심.
- HN 49830866 댓글: "most of us use token packages like OpenCode Go etc. It would be handy to have a site like this one that takes into account the various deals and attempts to calculate the number of tokens per monthly fee for a chosen model" — **구독/토큰 패키지의 월정액 대비 토큰 환산 요구**가 직접적으로 확인됨. ValueRate의 구독 원장+손익분기 포지션이 정확히 이 수요에 해당하나, 현재 19개 플랜·팀 시나리오·5h/주간 캡 부재로는 미충족.
- 이탈 트리거: 가격이 오래되어 신뢰 불가, 구독 캡을 무시한 낙관적 절감액, 팀/좌석 시나리오 미지원.

---

## G. 03a 종합: ValueRate AI가 차용할 것과 경계할 것

### 차용 우선순위
1. **PromptSpend**: 출처 우선순위·불일치 플래그·게시 보류(fail closed)·공개 정정/가격 변경 피드·MCP/IDE/API 동일 엔진·번들/대비/CVD/CSP CI 게이트·정적 SEO 페이지 생성·프로비넌스 스키마 내장.
2. **Artificial Analysis**: 실측 Cost per Task 방법론(실행 토큰 프로파일 저장), 속도/지연/출력 토큰 효율 축, 파레토·가치 지도 차트.
3. **codingplan.fyi**: 5시간/주간/월간 창·공유 풀·"알 수 없음 vs 독립 제한 없음" 구분, 변경 공지/만료 예고, 모델별 요금제 환산 단가.
4. **계산기 클러스터**: 턴/일·캐시 적중률 슬라이더, 한도 벽(peak×window) 계산, "range, not a point" 고지, 프로모션 만료 처리.
5. **LLM Pricing**: 호스트별 최저가·`blendedTrusted`(게이트웨이 제외)·호스트 수/가격 스프레드 필드, 정적 `llms.txt`/경량 JSON.
6. **Price Per Token**: 모델/엔드포인트 상세 페이지, 가격 이력/트렌드 탐색, 컬럼 선택·캡 필터, 피드백 루프(Vote/Discussion).

### 경계할 것
- PromptSpend의 동의 없는 추적 픽셀(프라이버시 일관성 훼손).
- codingplan.fyi의 제휴 링크 편향·추정 할당량의 불투명성.
- Price Per Token의 출시 초기 데이터 오류처럼 검증 없이 대량 모델을 노출하는 것.
- Artificial Analysis식 과밀 대시보드(첫 화면 인지 부하).
- 계산기들의 "구독 토큰 상한을 지어내기" 식 낙관적 가정(ToolColumn·measuredlab은 이를 명시적으로 거부).
