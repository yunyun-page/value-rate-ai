# Phase 3c. 실패·정체 사례 및 실제 사용자 피드백 심층 분석

- 비교 기준: ValueRate AI (`01-as-is-baseline.md`)
- 주요 1차 소스: GitHub 저장소 메타/이슈, Hacker News 스레드(검색 스니펫으로 원문 댓글 확인), Reddit, Indie Hackers, 각 서비스 공개 페이지·README
- Hacker News/Reddit의 댓글 인용은 검색 결과에 노출된 원문 발췌를 근거로 하며, 스레드 전체를 모두 열람하지 못한 부분은 `미확인`으로 표기한다.

---

## 1. 실패·정체 사례

### 1.1 arc53/llm-price-compass — 자동화·프로비넌스 부재로 2년 정체

**1차 사실**
- GitHub 메타(2026-12-26 조회): 223★, 9 forks, MIT, TypeScript, 생성 2024-08-12, **최근 push 2024-12-16**, open issues 3, 저장소 421KB.
- README: "GPU 벤치마크를 클라우드/제공자별로 수집해 고정 토큰 비용과 비교", "LLM Provider 비교 CSV(`LLM-Provider-comparison.csv`)", "자체 호스팅 GPU 벤치마크 CSV(`gpu-benchmarks.csv`)", 대시보드 `compass.arc53.com`, Discord/Twitter, 기여 안내(CONTRIBUTING.md).
- 대시보드 `https://compass.arc53.com/`는 2026-12-26 HTTP 200(511바이트 SPA 셸: `<div id="root">`, `/assets/index-DyBhBZwT.js`, `/assets/index-BeEC5pj8.css`) — 셸은 살아 있으나 데이터·코드 갱신은 2024-12 이후 멈춤.

**실패 원인 분석(근거 기반)**
1. **수동 CSV 원장**: 모델 가격·GPU 벤치마크가 저장소 CSV로 관리되고 자동 동기화 파이프라인·이상치 게이트·검증일이 README에 없음. 가격 변동 속도(2026년 월 단위 신모델·가격 개편)를 따라가려면 자동 수집·리뷰가 필수인데, 2024년 이후 신모델(GPT-6/Astra, Claude Opus 5.x/5.6, Gemini 4, DeepSeek V4, Kimi K3 등)이 대거 등장했다(Phase 2/3의 2026-12 경쟁 사이트 데이터 기준).
2. **프로비넌스 부재**: 가격·벤치마크의 1차 출처 링크·검증 날짜·출처 티어가 데이터 모델에 없음. HN 44682465에서 지적된 "Incorrect price 1건으로 신뢰 붕괴" 리스크를 방어할 장치가 없음.
3. **가치 제안 혼재**: "GPU 벤치마크 vs 토큰 비용"은 일반 사용자가 매일 쓰는 의사결정(구독 vs API vs 모델 선택)과 거리가 있어 반복 방문 동기가 약함. 2026년 시장은 "에이전틱 코딩 구독 vs API 손익분기"(ToolColumn/measuredlab/capitalandcompute/codingplan)로 이동.
4. **커뮤니티 기여 의존**: 기여 가이드는 있으나 이슈 3개·포크 9개로 기여 생태계가 형성되지 않았고, 대시보드가 정적 셸로만 남아 데이터 갱신 신호가 없음(마지막 push 기준).

**ValueRate 시사**
- ValueRate는 `daily-sync.yml` 매시간 실행 + 이상치 격리 PR + 1차 도메인 화이트리스트 + 인용 검증으로 1~3번 원인을 정면으로 방어한다.
- 반면 3번(가치 제안 집중)과 4번(커뮤니티·사용자 피드백 루프)은 미해결: ValueRate는 구독 vs API·작업당 가성비에 집중되어 좋지만, 공개 수정 제안·정정 로그·사용자 투표 같은 참여 루프가 없다.

### 1.2 modelindex.io — "가격이 낡으면 비용 도구는 무용지물"

**1차 사실**
- Indie Hackers 게시글(2026-06-29, "I rebuilt my LLM cost simulator with current pricing — trying to find out if anyone actually needs it"):
  - "A while back I built modelindex, a simulator that estimates what an LLM feature will actually cost in production ... Problem: **the prices went stale. New models, new pricing, and the numbers were just wrong — which for a cost tool means it's worse than useless.** So I spent the last week refreshing it: every price verified against current provider pricing, consolidated into one source so it can't drift again"
  - 추가한 비용 레버: 출력이 입력의 ~5배, 프롬프트 캐싱, 재시도, 컨텍스트 낭비.
  - "I instrumented real usage so I can tell the difference between 'people clicked' and 'people used it'." → **사용자 계측 부재**로 실제 수요를 판단하지 못했던 경험.

**원인 분석**
1. **스냅샷 하드코딩**: 가격을 한 번 입력하고 끝내는 구조 → 신모델·가격 인하/인상으로 숫자가 틀려짐. "비용 도구에서 틀린 숫자는 쓸모없음보다 나쁘다."
2. **단일 진실 원천 부재**: 가격이 여러 곳에 분산되어 드리프트.
3. **수요 검증 부재**: 계측 없이 "사람들이 쓸까?"를 추측.

**ValueRate 시사**
- ValueRate는 이미 시간당 자동 동기화·단일 JSON 원장·검증일을 갖췄지만, **사용자 계측이 전무**(`src/`에서 analytics/telemetry 매치 0건). Phase 1에서 지적한 "관측성 부재"가 정확히 이 사례의 마지막 문제와 일치한다.
- "출력이 입력의 ~5배, 캐싱, 재시도, 컨텍스트 낭비"는 ValueRate 프리셋에 재시도·실패율·프롬프트 캐시 TTL이 없다는 점(Phase 1·03b)과 연결된다.

### 1.3 bestmodelforyourbudget / llm-list.com — 출시 직후 낡은 데이터·나이브 지수 비판

**1차 사실 (HN 49830866, 2026-09-24, 184점, 113댓글)**
- "Best LLM for every budget, updated daily" 제목에도 불구하고:
  - `ford`: "You're better off going directly to artificial analysis, this is a feature-poor/misleading/outdated repackaging. Ex. this type of price estimation is quite naive - some models can require 2-3x the number of tokens to achieve the same level of intelligence. Artificial Analysis' own cost per task is a more fair estimation of cost."
  - `qwerty2020`: "Cost per token is an extremely naive way to index cost, renders this chart essentially meaningless." / "You want cost per task, not cost per 1m tokens."
  - `arshxyz`: "a cheaper model can waste a lot of tokens to accomplish the same task. Also this does not consider cost for cached tokens."
  - `real0mar`: "Updated daily and yet the frontier for math is listed as gpt-5.2"
  - `jeremysalwen`: "It's missing Opus 5.5 which was released over a day ago (and also is clearly on the pareto frontier)."
  - `noumenon1111`: "It was expert timing ... Opus 5.5 still doesn't show under coding though."
  - `Tepix`: "In real life, most of us use token packages like OpenCode Go etc. It would be handy to have a site like this one that takes into account the various deals and attempts to calculate the number of tokens per monthly fee for a chosen model."
  - `Tepix`: "I found https://llm-list.com/ yesterday and when I had a detailed look, I quickly found outdated entries, for example looking at GLM 5.3 flash it listed several providers as 'free' that weren't free any longer."
  - `rdsubhas`: "There are only 6 categories ... but a category entirely created out of thin air for Qwen3.8-Flash-Next? '$0.23 to under $0.24' means EXACTLY $0.23."
- 긍정 의견도 존재: `mpalczewski`: "the way the information is presented by terrydjony is so much better. I'm able to get the exact actionable info I want. Whereas on Artificial Analysis I'm analyzing and figuring it out."

**원인 분석**
1. **갱신 불일치**: "daily updated" 주장과 달리 탭(코딩/수학)별로 신모델 반영 시점이 달라 신뢰 훼손. 모델 출시 후 1일 내 반영이 경쟁 기준이 됨.
2. **토큰 단가 나이브 지수**: 출력 토큰 소비·캐시·추론 토큰을 반영하지 않은 "per 1M blended" 지수는 실사용 비용과 괴리 → "cost per task" 요구가 반복적으로 확인됨. 이는 ValueRate의 핵심 가정(작업 프리셋 기반 작업당 비용)을 시장이 지지한다는 증거다.
3. **프로모션/무료 만료 미반영**: llm-list.com이 무료였던 제공자를 계속 무료로 표시 → 만료일·프로모션 구조 데이터 필요.
4. **의미 없는 구간 표기**("$0.23 to under $0.24") 같은 표시 논리 오류가 신뢰를 깎음.

**ValueRate 시사**
- 강점: "작업당 비용 + 가성비 점수 + 구독 플랜"은 시장이 원하는 방향과 정확히 일치.
- 위험: (a) 데이터 신선도 — ValueRate는 매시간 sync지만 모델 편입이 자동 매칭 실패(미들급 최종 검수 보류, 수동 검증)로 지연될 수 있음. 신모델 등장 후 반영 시간(lead time)을 측정·공개할 필요. (b) 무료/프로모션 — ValueRate `:free` 규칙은 세밀하지만 프로모션 만료일이 없음. (c) 표시 논리·문구의 정밀도(잘린 통화 표기 검증은 이미 강점).

### 1.4 Tokencost (AgentOps) — 토크나이저 추정 오차로 신뢰 논쟁

**1차 사실 (HN 40710154, 2024-06-17, 268점, 76댓글)**
- 제목 "Show HN: Token price calculator for 400+ LLMs". 제작자: "simple cost dictionary and some utility functions ... accounts for different tokenizers and float precision errors."
- `simonw`: Claude 토크나이저가 공개되지 않았는데 Claude 3 모델을 지원한다고 표기하는 이유를 질문. 제작자: Anthropic repo의 구 토크나이저를 사용, 기본은 OpenAI 토크나이저.
- `simonw` 인용: Anthropic 토크나이저 저장소 문서 "As of the Claude 3 models, this algorithm is no longer accurate".
- `refulgentis`: 실측 비교에서 같은 프롬프트에 대해 OpenAI CL100K 기준 토큰 수와 실제 토큰 수 차이 — Gemini 1.5 55 vs 19(65% 오차), Claude 3 25 vs 19(24%), Llama 3 28 vs 19(32%), Mistral 13 vs 10(46%) — "tokenizers are not mostly the same, within 10% error" 주장.
- 다수 댓글이 "토크나이저를 모르는 모델에 추정 토크나이저를 적용해 정확한 비용을 주장"하는 것을 비판.

**원인 분석**
1. **추정을 사실처럼 표기**: 토크나이저 미공개 모델에 대체 토크나이저를 쓰고도 "400+ LLM 비용 계산"을 표방 → 정확도 기대치와 실제의 괴리.
2. **금전 계산에서의 오차 민감성**: 토큰 수 오차가 곧 비용 오차.

**ValueRate 시사**
- ValueRate는 토큰 수를 **사용자 프리셋 가정**으로 명시(`task-presets.json`)하고 실제 토크나이저 추정을 하지 않는다는 점에서 이 함정을 피함. 다만 프리셋을 "작업당 비용"이라는 사실처럼 제시할 때 "가정 기반 추정"임을 UI/API에서 더 명시할 필요가 있음(현재 `formatPresetScenario` 등 일부 표기, PromptSpend처럼 "assumptions are visible" 원칙 강화).
- PromptSpend는 토크나이저 정확 계산(OpenAI계)과 보정 비율(그 외)을 **라벨링**해 이 문제를 정면으로 다룸.

### 1.5 codingplan.fyi 제휴 모델·OpenPrice 커스텀 라이선스 — 수익화·라이선스 함정

- codingplan.fyi: 모든 외부 링크가 `api.dreamfree.space/c/s/...` 제휴 리다이렉트. 데이터의 정확성·중립성이 제휴 수익과 충돌할 수 있음. 사용자 이슈 #33("火山引擎消耗快本质是TokenPlan, 假的使用次数")·#18("Minimax 只是价格上看起来最便宜")·#55("讯飞的coding plan避坑, 一直反馈503")처럼 실제 서비스 품질·쿼터 신뢰 문제가 제기됨.
- OpenPrice: README 라이선스가 "未经书面授权，不允许直接运营或商业化 ... 竞品化 ... 使用名称/截图/线上抓取数据快照" — 오픈소스처럼 공개되어 있으나 경쟁 서비스 코드 차용 금지 → ValueRate는 아이디어 참고 외 코드·데이터 차용 불가.

**ValueRate 시사**: ValueRate는 제휴·광고가 없어 중립성 서사가 강점. 이를 명시적으로 표기("무광고·무제휴, 1차 출처만")하고, 사용자 제보·정정을 공개적으로 수용하는 채널을 만들면 차별화가 강화된다.

---

## 2. GitHub Issues에서 반복되는 실제 사용자 불만·요구

### 2.1 models.dev (open issues 567개 중 확인된 사례)

- #3025 "mistral-medium-latest pricing appears outdated vs Mistral's published prices"(2026-07-04): 제보자가 FactQuire(1차 소스 원문 인용 기반 LLM API 사실 피드)를 만들며 교차 감사 중 발견. models.dev `cost.input 0.4 / output 2` vs Mistral 공식 `Mistral Medium 3.5 $1.5 / $7.5`. PR #3026으로 수정·병합.
- 시사: (1) 대형 카탈로그도 1차 공식 페이지 대비 불일치가 발생하며, (2) **원문 인용(verbatim quote)+검증일**을 갖춘 경쟁 제품(FactQuire)이 등장해 "출처 검증" 자체가 차별화 축이 되고 있음. ValueRate의 `evidence.ts`·`pricingProvenance`와 같은 방향.

### 2.2 BerriAI/litellm (pricing 관련 이슈 97건 검색, 상위 댓글 기준)

확인된 대표 이슈(모두 closed, 댓글 수는 2026-12-26 조회 기준):
- #11364 "[Bug]: Wrong cost for Anthropic models, cached tokens cost not being correctly considered."(댓글 14, 반응 2)
- #15353 "[Bug]: AWS Bedrock Claude Sonnet 4.5 cost tracking is inaccurate"(댓글 10)
- #13810 "[Bug]: incorrect pricing when using OpenAI flex service tier"(댓글 9)
- #41782 "[Bug]: Wrong calculation of cost for Nebius provider"(댓글 8, 2026-12-17 갱신)
- #30081 custom pricing(`input_cost_per_token: 0`)이 model-cost-map reload 후 무시되고 per-request pricing이 canonical model_cost를 덮어쓰는 버그(댓글 7, 2026-12-23 갱신)
- #6133 "[Bug]: Gemini cost not being calculated correctly."(댓글 7)
- #8514 "[Bug]: Invalid token/cost calculation"(댓글 13)
- #8573 "[Bug]: Model hub not showing customized costs"(댓글 15)

**반복 패턴**:
1. **캐시 토큰 과금 오류**(Anthropic cached tokens, cache write/read 구분) — ValueRate도 캐시 쓰기 TTL·읽기 단가 구분을 더 정교화해야 함(03b llm-prices 차용).
2. **서비스 티어/변형 가격 오류**(OpenAI flex tier, 장문 구간, 리셀러 Nebius) — 단가 변형이 많은 현실에서 가격 스키마가 이를 수용해야 함. ValueRate는 배치/Off-Peak/장문은 있으나 **flex/priority/service tier** 필드가 없음.
3. **커스텀 가격 override 무시** — 기업 사용자 요구. ValueRate는 개인/팀 오버레이 가격(`data/override`) 미지원(URL 상태로 계산 입력만 가능).

### 2.3 wmpeng/codingplan (issues 73건, open 51건)

확인된 대표 이슈:
- #5 "联通云CodingPlan可以加上吗"(open, 댓글 7) — 미커버 플랫폼 추가 요구
- #25 "火山codingplan上了国产三小只的最新模型..."(open, 댓글 6) — 최신 모델 반영 요구
- #18 "Minimax 只是价格上看起来最便宜"(closed, 댓글 4) — 표기 단가와 실사용/한도 괴리 지적
- #33 "火山引擎消耗快本质是TokenPlan, 假的使用次数"(open, 댓글 4) — 쿼터 표기의 신뢰성 문제
- #55 "讯飞的coding plan避坑, 根本无法正常使用, 一直反馈503(服务器繁忙)"(open, 댓글 4) — 서비스 안정성·과금 함정
- #47 "质谱的 coding plan 还能代抢吗？或者有脚本吗"(open, 댓글 4) — 판매 제한/구매 난이도
- #7 讯飞 CodingPlan 추가, #19 阿里 codeplan Qwen 3.6 업데이트, #6 阶跃星辰 추가, #28 DeepSeek V4 보충, #10 Xiaomi MIMO token plan, #15 별표 부분에 Kimi 추가 요청

**반복 패턴**:
1. **커버리지 요구**(신규 플랫폼·신모델 추가)가 가장 빈번.
2. **쿼터·사용량 표기 불신**("假的使用次数", "只看起来最便宜") — 구독 비교에서 가격·한도 데이터 신뢰가 핵심 이탈 트리거.
3. **서비스 품질·안정성**(503) 정보가 가격표에 없음 → 가격 외 품질/가용성 신호 요구.

### 2.4 simonw/llm-prices (issues 35건)

- #8 "Make prices available as JSON"(closed, 댓글 10) → JSON API 도입
- #10 "Show pricing for cached input tokens"(closed, 댓글 8)
- #11 "Cached input token prices for X.ai"(closed, 댓글 2)
- #58 "Would you accept reseller entries (e.g. providers that list the same model at a different price)?"(open, 댓글 3, 2026-12-18)
- #33 "Add historic prices for the GPT-3 models"(open, 댓글 2)
- #15 "Ability to compare models"(closed), #12 "A search filter box at the top of the table"(closed), #5 "Preserve state in fragment URL"(closed), #1/#2/#4/#13(리다이렉트·404·파비콘·파일명) — 초기부터 API·캐시 단가·필터·URL 상태·이력이 요구됨.

**반복 패턴**: 머신 리더블 JSON, 캐시 단가, 모델 비교, URL 상태 보존, 가격 이력은 사용자 요구가 검증된 기능 세트다.

### 2.5 vantage-sh/ec2instances.info

- #586 "Slow table and filter rendering on Firefox"(closed, 반응 6, 2026-04-08) — 대형 표·필터 성능이 사용자 불만.
- #188 "add CPU speed to table"(closed, 댓글 9) — 비교 표 컬럼 요구.

**반복 패턴**: 대형 가격 표에서 성능(렌더링 지연)과 비교 가능한 컬럼(스펙)이 핵심 불만·요구.

---

## 3. Hacker News / Reddit / Indie Hackers 종합

### 3.1 확인된 스레드 목록

| 스레드 | 점수/댓글 | 핵심 내용 |
|---|---|---|
| HN 49830866 (2026-09-24) "Best LLM for every budget, updated daily" | 184점 / 113댓글 | 토큰 단가 나이브 비판, "cost per task" 지지, 탭별 갱신 불일치, llm-list.com 무료 만료 미반영, 구독 토큰 패키지 계산 요구, AA 대비 UI 단순성 칭찬 |
| HN 44682465 (2025-07-25) "Show HN: Price Per Token" | 339점 / 130댓글 | 출시 직후 가격 오류 지적·정정, 엔드포인트별 가격 렌즈, 양자화·배치 차이, 토큰 비등가성, 누락 모델 불만, 벤치마크 타임스탬프·주기 재측정 요구 |
| HN 40710154 (2024-06-17) "Show HN: Tokencost" | 268점 / 76댓글 | 토크나이저 오차(24~65%) 논쟁, 추정 토크나이저로 정확 비용 주장 비판 |
| HN 49586810 (2026-12) "I track LLM API prices daily..." (costpertoken.dev) | 1점 | "pricing comparison posts that were already stale" → OpenRouter 425개 모델·58개 제공자 일일 스냅샷·diff, Cloudflare Worker 정적, 동일 모델 호출 형태별 33.6×/33.3×/33.3× 비용 차이 |
| HN 49140340 (2026-08-02) "Show HN: CostPerPrompt" | `미확인` | 캐시 적중률 조정 가능(기본 ~70%) 이유 — 실제 캐시 적중률은 세션 간격·TTL에 따라 달라짐 |
| HN 47794057 (2026-04-16) Showcase "LLM model API costs when coding" | 4점 / 2댓글 | "static calculator with no API integration; prices become stale without automatic updates" 약점 지적, Vercel/Anthropic 공식·비용 추적 대시보드 등 유사 도구 존재 |
| HN 50823593 (2026-12) "LLM API cost calculator with a dated price history for 452 models" | 1점 | 가격 이력(날짜 명시)을 강조하는 신규 진입자 |
| Indie Hackers 2026-06-29 modelindex | — | 가격 stale → "worse than useless", 재구축·사용 계측 |
| Reddit r/LLMDevs 1y38snw | — | 무료 LLM API 비용 계산기, "Some prices are promotional and change on fixed dates, so the tool switches automatically when they expire" |

### 3.2 반복되는 핵심 칭찬 포인트 (경쟁·유사 서비스 기준)

1. **"한눈에 행동 가능한 정보"**: Artificial Analysis의 데이터 깊이에도 불구하고 "presentation이 훨씬 낫다, 정확히 원하는 정보를 바로 얻는다"(HN 49830866 `mpalczewski`)는 단순한 표/카드 UX 칭찬.
2. **작업당 비용(Cost per Task) 프레임**: "You want cost per task, not cost per 1m tokens", "AA의 cost per task가 더 공정한 추정"(HN 49830866 다수).
3. **매일 갱신·출처·날짜 표기**: PromptSpend의 "prices last changed / sources checked", Price Per Token의 "Last updated: December 25, 2026 at 08:38 AM", LLM Pricing/Price Per Token의 출처 링크.
4. **가격 이력·타임스탬프**: HN 44682465 `esafak` "timestamp the benchmarks and rerun them periodically"; HN 50823593 "dated price history" 신규 진입자; llm-prices 이슈 #8/#33.
5. **머신 리더블 접근**: llm-prices 이슈 #8(JSON, 댓글 10), LLM Pricing/PromptSpend/Price Per Token의 무키 또는 CORS API·MCP·`llms.txt`.

### 3.3 최악의 불만 Top 5 (여러 1차 소스에서 반복 확인)

1. **가격이 낡았거나 틀리다 (Stale/Wrong prices)**
   - 근거: HN 44682465(출시 당일 Gemini 2.5 Flash-Lite $0.10 vs $0.40 표기 → 수정), HN 49830866(llm-list.com 무료 만료 미반영, "Updated daily and yet the math frontier is GPT-5.2", Opus 5.5 누락), Indie Hackers modelindex("prices went stale ... worse than useless"), models.dev #3025(Mistral 가격 4배 차이), HN 49586810("pricing comparison posts that were already stale").
   - 구조적 원인: 정적 스냅샷·수동 편집·프로모션 만료 미관리·탭/페이지별 비동기 갱신.
2. **토큰 단가(per 1M)만 비교하는 나이브한 지수**
   - 근거: HN 49830866 다수("Cost per token is an extremely naive way to index cost", "cheaper model can waste a lot of tokens", "consider cached tokens"), HN 44682465("tokens are not equivalent", "what is really needed is to know how much a given query/answer will cost"), HN 40710154(토크나이저 오차).
   - 구조적 원인: 출력/입력 비대칭, 캐시·추론 토큰, 멀티턴 누적, 모델별 토큰 효율 차이 미반영.
3. **구독 요금제·프로모션·토큰 패키지 미반영**
   - 근거: HN 49830866 `Tepix`("most of us use token packages like OpenCode Go... calculate the number of tokens per monthly fee"), codingplan 이슈 #18/#33(쿼터·실사용 괴리), Reddit r/LLMDevs(프로모션 만료 자동 전환), ToolColumn/measuredlab/capitalandcompute(손익분기 계산기 수요)·CodingPlan 43개 플랫폼.
   - 구조적 원인: 5시간/주간 롤링 캡·공유 풀·크레딧·프로모션의 복잡성, 공개되지 않은 쿼터.
4. **데이터 누락·커버리지 부족**
   - 근거: HN 44682465("doesn't even list GPT-4.1 full model ... immediate disappointment"), HN 49830866(Opus 5.5 누락), codingplan 이슈 #5/#6/#7/#10/#19/#25/#28(신규 플랫폼·모델 추가 요구 다수), models.dev open issues 567.
   - 구조적 원인: 신모델 출시 주기(주 단위) > 수동 편집·검증 주기.
5. **복잡하거나 불투명한 UI/가정**
   - 근거: HN 49830866("Whereas on Artificial Analysis I'm analyzing and figuring it out"), HN 44682465(양자화·배치·사고 모드 변형 구분 부족), HN 40710154(토크나이저 추정을 숨긴 정확성 주장), HN 47794057(정적 계산기는 업데이트 없으면 낡음).
   - 구조적 원인: 가정·제외 항목·한계·데이터 출처를 계산 결과 옆에 보여주지 않음.

### 3.4 사용자가 대안으로 갈아타는 결정적 계기 (Switching Triggers)

1. **가격 오류·낡은 데이터를 발견한 순간**: "wrong data should just be called out, especially if that's your main selling point"(HN 44682465 `arccy`). 정정 속도·정정 로그 유무가 재방문을 좌우.
2. **내 워크로드(구독/토큰 패키지)와 무관한 "토큰 단가 순위"만 보여줄 때**: 구독·팀·5시간 캡·프로모션을 반영한 손익분기 답을 주는 계산기/사이트로 이동.
3. **신모델·신요금제가 며칠째 빠져 있을 때**: "Opus 5.5 released over a day ago" 누락 지적처럼 신선도 기대치가 1일 단위.
4. **비용 추정 가정이 숨겨져 있을 때**: 토크나이저 오차·캐시 가정·장문 할증을 밝히지 않으면 신뢰 상실.
5. **공식 출처로 직접 확인하고 싶을 때**: 출처 링크·확인일이 없으면 다른 사이트로 이동해 검증.

---

## 4. ValueRate AI 관점의 리스크 매핑

| 이탈 트리거 | ValueRate 현재 상태(Phase 1 근거) | 노출도 | 대응 방향 |
|---|---|---|---|
| 가격 오류·낡은 데이터 | 매시간 sync + 이상치 격리 + 인용 검증 + `pricingProvenance` | 낮음(구조적 방어) | 정정 로그 공개, `lastVerified`·검증률 전면 노출, 신모델 반영 리드타임 측정·공개 |
| 토큰 단가 나이브 지수 | 이미 작업 프리셋 기반 작업당 비용 + 65/35 종합 점수 | 낮음 | 프리셋이 "가정 기반"임을 명시, 실측 토큰 프로파일(AA/벤치마크) 도입, 캐시 적중률 시나리오 |
| 구독·프로모션·토큰 패키지 미반영 | 19개 플랜·크레딧·초과 과금·손익분기 있음. **5h/주간 창·프로모션 만료·팀 좌석 없음** | 중간~높음 | `quotaWindows[]`, `promotion`, 팀/좌석 시나리오, 5h/주간 병목 계산 |
| 데이터 누락·커버리지 | 모델 54·플랜 19, 1차 검증 40.7% | 높음 | models.dev/OpenRouter를 티어 분리 소스로 확장, 호스트별 가격 비교, 신모델 자동 매칭 개선 |
| 복잡·불투명 UI | 원장 표·툴팁·가정 표시(`formatPresetScenario`) 있으나 가정/제외 항목 전면 공개 없음, 추적 스크립트 없음 | 중간 | 결과 옆 가정·제외 항목·마지막 확인일 표시, "왜 이 순위인가" 문장, 모델/플랜 상세 정적 페이지 |
| 사용자 계측·피드백 루프 부재 | analytics/telemetry 0건, 사용자 제보·정정·투표 없음 | 높음 | 프라이버시 친화 계측(또는 Cloudflare Web Analytics), 공개 정정/제안 채널 |
| 표 성능(대규모화 시) | `client:load` 5개, 가상화 없음, HTML 96~145KB | 중간(현재 54개) | 성능 예산 CI, 가상화/지연 하이드레이션, 샤드 API |
| 출처 검증 경쟁 심화 | `evidence.ts`·1차 화이트리스트·감사 | 낮음~중간 | FactQuire/PromptSpend식 원문 인용 공개·정정 페이지·검증 비율 전면화 |
