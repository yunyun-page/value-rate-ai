# Phase 3. 현재 프로젝트 vs 외부 레퍼런스 6대 축 심층 해부 — 인덱스 및 종합

Phase 3의 상세 원문은 대상군별 하위 파일로 분할 저장했다. 본 문서는 인덱스, 6대 축 통합 비교 요약, 교차 결론을 담는다.

## 하위 문서

| 파일 | 대상 | 6대 축 상세 |
|---|---|---|
| [`03a-direct-competitors.md`](./03a-direct-competitors.md) | Artificial Analysis, PromptSpend, LLM Pricing, Price Per Token, codingplan.fyi, 구독 vs API 손익분기 계산기 클러스터(ToolColumn, measuredlab, capitalandcompute) | 각 대상별 ①기능 완성도·엣지 케이스 ②UX/UI·인터랙션 ③아키텍처·코드베이스 ④성능·최적화 ⑤안정성·보안·운영성 ⑥실제 사용자 피드백·이탈 트리거 |
| [`03b-open-source-repos.md`](./03b-open-source-repos.md) | models.dev, simonw/llm-prices, peterwwillis/calculate-ai-cost, supercli-site/awesome-coding-plan, vantage-sh/ec2instances.info | 동일 6개 축 |
| [`03c-failures-and-user-feedback.md`](./03c-failures-and-user-feedback.md) | llm-price-compass, modelindex.io, bestmodelforyourbudget, llm-list.com, Tokencost, codingplan/OpenPrice 수익화·라이선스 함정 + GitHub Issues/HN/Reddit/Indie Hackers 사용자 피드백 | 실패·정체 원인, 불만 Top 5, 칭찬 포인트, 이탈 트리거(Switching Triggers), ValueRate 리스크 매핑 |

---

## 1. 6대 축 통합 비교 요약 (ValueRate AI vs 선정 레퍼런스 전량)

범례: ● 우수 / ◐ 보통 / ○ 약함·미보유 / `미확인`은 1차 소스로 확인 불가

| 대상 | ① 기능·엣지 케이스 | ② UX/UI·인터랙션 | ③ 아키텍처·코드베이스 | ④ 성능·최적화 | ⑤ 안정성·보안·운영 | ⑥ 사용자 피드백·이탈 트리거(핵심) |
|---|---|---|---|---|---|---|
| **ValueRate AI (현재)** | ◐ 작업당 비용·손익분기·최적화·라우팅·멀티모달·Off-Peak/배치/장문/캐시쓰기·SDK는 깊음. ○ 모델 54·플랜 19·가격 이력 UI·실측 토큰 프로파일·속도/지연·5h/주간 구조화 쿼터·프로모션·MCP/앱/알림 없음 | ◐ 원장 표·툴팁·출처 공개·a11y/토큰 테스트·URL 상태·비교 4개·정적 6페이지. ○ 정적 상세 페이지/커맨드 팔레트/다크모드/i18n/차트 없음, 전면 `client:load` | ◐ Zod·1차 화이트리스트·인용 검증·safe-fetch·격리 PR·zero-dep SDK·정적 API 8종·OpenAPI. ○ `sync.ts` 6,504줄·UI 컴포넌트 대형화·수동 프로젝션 타입·API 출력 호환 게이트 없음 | ○ 초기 JS 203.5KB client 청크 + HTML 96~145KB + 폰트 포맷 중복, `client:load` 5개, 가상화/워커/성능 예산 CI 없음. ◐ 페이지네이션·지연 fetch·SWR 캐시 | ● 매시간 sync·격리 PR·3회 실패 이슈·CSP/보안 헤더·39개 테스트(a11y 포함)·1차 도메인 제한·정적 사이트 최소 공격면. ○ 관측성/에러 모니터링/공개 정정 로그/커버리지 수치 없음 | 낮은 노출: 데이터 낡음·토큰 단가 나이브·구독 미반영은 구조적으로 방어. 높은 노출: 커버리지 부족(54 vs 808+), 무료/프로모션·팀 시나리오·계측/피드백 루프 부재 |
| **Artificial Analysis** (직접 경쟁·핵심) | ● 실측 Cost per Intelligence Index Task(입력/캐시히트/캐시쓰기/추론/응답), 9개 평가 지수, 52개 평가, 6개 도메인 인덱스, 속도/TTFT/출력 토큰, 828 모델. ○ 구독 요금제 없음 | ◐ 파레토·가치 지도 차트, 제공자/모델 선택기, 릴리스별 차트. ○ 정보 과밀·복잡(사용자 불만), 한국어 없음 | `미확인`(비공개). 확인: 자체 평가 하네스 6h/18h 주기, Data API v2/Data Platform, 도메인 지수 재사용 | `미확인`(번들/성능 실측). 828 모델×다수 차트 | ● 유료 Data Platform 약관·키 기반 API·자동 벤치마크. 데이터 재사용 조건 `미확인` | 칭찬: "cost per task가 더 공정", "AA로 가라". 불만: 복잡해 "내가 분석해야" / 구독·토큰 패키지 미지원 → 계산기 사이트로 이탈 |
| **PromptSpend** (직접 경쟁·핵심) | ◐ 221 모델·24 제공자, 프롬프트/슬라이더/토크나이저·캐시쓰기·장문·추론·프로모션 만료·무료 티어·Receipt·알림. ○ 구독 원장·손익분기·Off-Peak·배치 없음 | ● 4뷰+Receipt+알림, 출처/확인일/불일치 히어로, Ctrl/Cmd+K, value map, Learn 7레슨, 대비/CVD CI, 터치/폰트/가로스크롤 CI | ● 순수 엔진 레이어+단일 진실 원천(MCP/VS Code/웹 동일 엔진), 카탈로그 스키마 v2+프로비넌스 내장, 516 정적 SEO 페이지, 파이프라인=제품 | ● 초기 ~100KB gzip(CI 105KB 상한; 배지 119KB 표기), 토크나이저 ~3MB 지연 로드, 번들/CSP/SEO CI | ● 실패 시 게시 보류, 불일치 플래그, 공개 정정, 2,864 테스트·커버리지 임계치, CSP 자동 생성·검사, 보안 정책에 "잘못된 가격=최고 심각". △ 동의 없는 추적 픽셀 | 낮은 노출: 90% 벤더 페이지 직접 검증·불일치 0건·공개 정정. △ 프라이버시 추적 픽셀·공개 GitHub 스타 1(신규) |
| **LLM Pricing** (직접 경쟁) | ◐ 호스트별 가격/최저가/스프레드/blended(게이트웨이 제외)/capabilities tri-state/AA 지표·taskCost/OpenRouter 사용량. ○ 1차 검증 계층 없음·구독 없음 | `미확인`(JS 렌더). 확인: Models/Leaderboards/Tools/Providers/Releases/Articles, 언어·통화 선택 | ◐ 정적 사이트+빌드타임 병합 models.dev/AA/OpenRouter, 정적 JSON+`llms.txt`, CC BY 4.0. ○ 업스트림 오류 전파 | ◐ CDN 정적 JSON, 쿼터 없음. 번들 실측 `미확인` | ○ 업스트림 교차 검증 없음, 독립성 선언·출처 표기 | 공개 리뷰 `미확인`. 강점: 호스트별 최저가+정적 API. 약점: 1차 공식 검증·구독 의사결정 부재 |
| **Price Per Token** (직접 경쟁) | ● 808+ 모델·20+ 엔드포인트·무료 56·벤치마크·가격 이력/트렌드·구독 계산기·구독 디렉토리·MCP·플레이그라운드·투표. ○ 멀티모달 고급 가격모델·구독 원장 깊이 낮음 | ◐ 대형 정렬 표+캡 필터+컬럼 선택+상세/비교/플레이그라운드+디렉토리 허브. 광고/스폰서로 밀도↑. 접근성 `미확인` | `미확인`(비공개). 공개: 공식 API+OpenRouter 일일 수집, 정적 페이지 다수, MCP | `미확인`. 808 모델 대형 표 렌더링 | ◐ 일일 수집 주장, 출시 당시 오류 정정 이력. 소스 우선순위·불일치 정책 `미확인`. 광고 모델 | HN: 오류 1건이 신뢰 타격, 엔드포인트/양자화/배치/토큰 비등가성 지적, 누락 모델 불만, 벤치마크 타임스탬프 요구 |
| **codingplan.fyi** (직접 경쟁) | ● 43 플랫폼·150 요금제·220 모델·3,104 관계, 5h/주/월 창·공유 풀·"알 수 없음 vs 독립 제한 없음"·공지/변경 예고·모델별 환산 단가. ○ 할당량 일부 추정·중국 중심·제휴 링크 | ◐ 다중 페이지 허브(선택 위저드·가격/할당량·요금제 비교·플랫폼·업데이트·아티클), README 자동 생성 대형 비교표 | ◐ 공개 JSON 5종 단일 원천, MIT, GitHub Discussions 수정. 자동 검증 파이프라인 `미확인` | `미확인`(정적 사이트). README/표 대형 | ◐ MIT·커뮤니티 수정. △ 제휴 링크 편향·사용자 이슈에서 쿼터 신뢰·503 제기 | 이슈: 신규 플랫폼/모델 추가 요구 빈번, "假的使用次数"·"只看起来最便宜"·503 → 쿼터/서비스 품질 신뢰가 핵심 |
| **손익분기 계산기 클러스터** (ToolColumn/measuredlab/capitalandcompute) | ◐ 프리셋·슬라이더·턴/일·캐시 적중률·롤링 5h/주 캡 고지·한도 벽(measuredlab)·팀 좌석·"range, not a point". ○ 구독 원장·과금 정책 구조화 없음 | ● 한 화면 즉시 계산, 문장형 판정·왜 이 답인지·가격 읽은 날짜·프리셋 | `미확인`(비공개 웹 계산기). 공개 방법론 상세 | `미확인` | ◐ 가정·제외 항목 고지. 검증 자동화·테스트 공개 `미확인` | Reddit: 프로모션 자동 만료 관심. HN: 토큰 패키지 월정액 대비 토큰 환산 요구 → ValueRate 포지션과 직결 |
| **models.dev** (오픈소스·핵심) | ◐ 랩/호스트 2계층·`base_model` 상속/override·장문 override·멀티모달 MIME·수천~만 엔트리·v1/v2 API·`decision` 타입. ○ 가격 이력·구독 없음 | `미확인`(웹 세부). 디렉토리·API 문서·기여 가이드 중심 | ● TOML 원장+스키마 v2+`bun validate`+`v1:check` 호환 게이트+v2 샤드 API(hash/304)+`canonical_model_id` | ● provider 샤드·hash manifest·HEAD/If-None-Match·override 전용 저장 | ● MIT·8,112★·2,491 forks·PR 검증. △ open issues 567·데이터 불일치 제보(#3025) | 칭찬: "valuable infrastructure for routing, cost estimation, developer tooling". 이탈: 1차 공식 대비 불일치·리뷰 지연 |
| **simonw/llm-prices** (오픈소스) | ◐ `price_history` 반열린 구간·`cache_write` TTL별·`cache_storage_per_hour`·JSON 2종·~200 가격. ○ 구독·작업당 비용·멀티턴 없음 | ● 한 장의 표+계산기+JSON, 단순·경량 | ◐ 벤더별 JSON→`build.py`→`current-v1.json`/`historical-v1.json`→Cloudflare Pages. 버전 파일명 | ◐ 정적 JSON·소형 | △ 라이선스 메타데이터 없음(null)·수동 갱신·자동 검증 `미확인` | 이슈: JSON(#8, 댓글 10)·캐시 단가(#10)·리셀러(#58)·이력(#33) — 요구 검증됨 |
| **calculate-ai-cost** (오픈소스) | ● 5h/주/월 창 용량 공식·min 창·Estimate/non-comparable 3분류·증거 등급 A~D·크레딧/kWh 환산·최악 케이스·동률 $0.50 규칙·보고서 12종. ○ 모델/플랜 수 적음·신규 | ● 정적 위저드(`file://` 동작)·카드별 "왜 이 순위" 문장·커버리지 경고·not ranked 분리 | ● `data/*.json`(assumptions/providers/models/plans)+`catalog.py` 단일 로더+`make` 전체 재생성·ID 참조만·`make test` | ◐ 평문 `window.WIZARD_DATA`, 서버 호출 없음 | ● MIT·가정/한계/증거 등급 문서화·재현 빌드. △ 개발자 1인 신규(2026-12-19) | 외부 피드백 `미확인`. 방법론 자체가 불신 포인트 선제 문서화 |
| **awesome-coding-plan** (오픈소스) | ◐ 套餐 118·API 59·랭킹 137 티어·검증일·공식 출처·수동 검증 원칙·쿼터 원문 전사·프로모션 병기. ○ 자동 수집은 랭킹만 | ◐ README 자동 생성 완전 비교 문서+사이트, "숫자 읽는 법" 오해 방지 카피 | ◐ TypeScript+`data/*.json`+`render-readme.mjs`+`pnpm check`+PR 검증일 규칙. CC-BY-4.0 | `미확인`(614KB 정적) | ◐ CC BY 4.0·"가격 자동 수집 취약" 정직한 한계. 1 open issue·신규(2026-11-03) | 공개 피드백 `미확인`. 시사: 수동 검증·문서 자동 생성·프로모션 필드 |
| **ec2instances.info** (인접) | ◐ 15년 운영·3대 클라우드 공식 API 스크래퍼·대규모 인스턴스 표·인리치먼트·광고 제거 옵션 | ◐ 대형 표·필터·정렬(공식 사이트 대비 비교 UX) | ● Go 스크래퍼/Next.js/deployment(R2+Worker) 분리·CI 데이터 아티팩트·Sentry/GTM 옵션 | ◐ 정적 R2+Worker. 표 렌더링 성능 이슈 #586(Firefox) | ● MIT·15년·Vantage+커뮤니티·18 open issues·Sentry/Slack 옵션 | 이슈 #586(느린 표·필터, 반응 6)·#188(스펙 컬럼 요구) → 성능·컬럼이 불만 |
| **llm-price-compass** (실패) | ○ GPU 벤치마크 vs 토큰 단가, CSV 원장, 2024-12 이후 정체 | ◐ SPA 셸만 존재(2026-12-26 511바이트) | ○ 자동 파이프라인·프로비넌스 부재, CSV 수동 | `미확인` | ○ 2년 무갱신·MFA·추적 없음 | 이탈: 낡은 데이터·약한 반복 방문 동기 |
| **modelindex.io / bestmodelforyourbudget / llm-list / Tokencost** (실패·정체) | ◐ 스냅샷 가격·나이브 토큰 지수·추정 토크나이저·탭별 갱신 불일치 | ◐/○ 단순 표·차트, 일부는 "presentation 칭찬" | `미확인`/○ 단일 소스·자동화·계측 부재 | `미확인` | ○ 가격 stale("worse than useless"), 토크나이저 오차 24~65% | HN: cost per task 요구, stale·누락·무료 만료·나이브 지수 비판 → **ValueRate가 이미 해결한 문제** |

---

## 2. 교차 결론 (6대 축별 핵심)

### 2.1 기능 완성도 및 엣지 케이스
- ValueRate의 도메인 모델링(Off-Peak 스케줄, 배치 비중첩, 장문/캐시쓰기 미공개 플래그, 크레딧 초과 과금, 포트폴리오/2-티어 라우팅, 라우터 정책 내보내기)은 조사 대상 전체에서 가장 정교하다.
- 최대 격차는 **커버리지(모델 54 vs 808~10,273, 플랜 19 vs 118~150)** 와 **구조화된 구독 쿼터 창(5h/주/월)·프로모션 만료·팀/좌석·가격 이력·실측 토큰 프로파일·속도/지연·호스트별 최저가·알림/MCP/IDE/모바일**이다.
- 계산기 클러스터와 calculate-ai-cost의 "지어낸 쿼터 금지·Estimate 분리·not ranked"는 ValueRate의 "미공개=null" 철학과 일관되며, ValueRate에는 `quotaWindows` 구조 자체가 빠져 있다.

### 2.2 UX/UI 및 인터랙션
- ValueRate는 원장 표·출처 툴팁·키보드 Escape·a11y/토큰 테스트·URL 상태·모바일 스택 레이아웃을 갖춘 견고한 "원장 UX"다.
- 반면 PromptSpend/계산기 클러스터/Price Per Token은 (a) 결과 옆 가정·제외 항목·확인일, (b) "왜 이 순위/답인지" 문장, (c) 커맨드 팔레트·슬라이더·value map, (d) 정적 상세/비교/역할별 페이지(SEO·공유), (e) 대비/CVD/폰트 최소 크기 CI를 제공한다.
- HN 피드백은 "Artificial Analysis는 복잡해서 내가 분석해야 한다"와 "단순한 표/카드가 행동 가능한 정보를 준다"를 동시에 보여준다 → ValueRate는 이미 요약(1위 스포트라이트)을 상단에 둔 방향이 맞으며, 여기에 "이유 문장·가정 공개·상세 딥링크"를 더해야 한다.

### 2.3 아키텍처 및 코드베이스 설계
- 최고의 차용 대상: models.dev(2계층 원장+상속+샤드 API+호환 게이트), PromptSpend(순수 엔진+프로비넌스 내장 카탈로그+단일 엔진 공유+정적 SEO 생성기), calculate-ai-cost(assumptions 분리+단일 로더+`make` 재생성+보고서).
- ValueRate의 취약점: `sync.ts` 6,504줄 모놀리스, UI 컴포넌트 대형화(2,508/1,227/1,137/1,073줄), 수동 프로젝션 타입(`island-props.ts` 584줄), API 출력 하위 호환 체크 부재, 문서(README) 수동 관리.

### 2.4 성능 및 최적화
- ValueRate 실측: `dist` 83파일 1.90MB, 최대 JS `client.BqAL8Wt4.js` 203.5KB, `WorkloadOptimizer` 62.7KB+`optimizer` 32.8KB, CSS 62.7KB, HTML `/calculator` 144.9KB·`/models` 116.1KB·`/` 96.5KB, 폰트 `.woff`+`.woff2` 중복(~146KB).
- PromptSpend는 번들 예산 CI(105KB gzip)와 지연 로드를 강제, models.dev는 샤드+304로 API 대역폭을 절감, ec2instances.info는 대형 표 성능 이슈(#586)를 겪었다.
- ValueRate는 가상화·워커·성능 예산·압축 크기 측정이 모두 없고, 주요 Island 5개가 `client:load`다.

### 2.5 안정성, 보안 및 운영성
- ValueRate의 1차 도메인 화이트리스트·safe-fetch·인용 검증·이상치 격리 PR·3회 실패 이슈·CSP/보안 헤더·39개 테스트는 경쟁사 대비 최상위권.
- 다만 PromptSpend의 "파이프라인 실패 시 게시 보류", "공개 정정 페이지", "불일치 플래그", "CSP 자동 검증 스크립트", "색각/대비 CI", "2,864 테스트"와 models.dev의 "API 출력 호환 게이트"는 ValueRate에 없는 구체적 운영 안전장치다.
- 관측성(에러 모니터링·사용자 계측)은 ValueRate·다수 오픈소스 모두 약하지만 PromptSpend/ec2instances.info는 추적·Sentry 옵션을 갖는다. ValueRate는 "무추적"을 장점으로 내세울 수 있으나, 제품 개선을 위한 최소 계측(프라이버시 친화)은 필요하다(modelindex 사례).

### 2.6 실제 사용자 피드백 및 이탈 트리거
- 반복 확인된 5대 불만: ① 낡거나 틀린 가격, ② 토큰 단가 나이브 지수, ③ 구독·프로모션·토큰 패키지 미반영, ④ 데이터 누락·커버리지, ⑤ 복잡·불투명 UI/가정.
- ValueRate는 ①②에 구조적으로 강하고, ③④⑤와 "계측/피드백 루프 부재"에 취약하다.
- 시장 수요 신호: "cost per task" 지지, "월정액에서 모델별 토큰/비용 계산" 요구, "프로모션 만료 자동 처리" 요구, "가격 이력·타임스탬프" 요구, "JSON API" 요구 → ValueRate의 로드맵과 정확히 겹치되, 현재 구현 범위 밖인 항목이 많다.
