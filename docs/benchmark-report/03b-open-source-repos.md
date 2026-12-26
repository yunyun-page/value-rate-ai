# Phase 3b. 오픈소스 저장소 및 인접 도메인 1:1 심층 해부

- 비교 기준: ValueRate AI (`01-as-is-baseline.md`)
- 대상: models.dev, simonw/llm-prices, peterwwillis/calculate-ai-cost, supercli-site/awesome-coding-plan, vantage-sh/ec2instances.info
- 각 대상은 6개 축으로 대조하며, 1차 소스(GitHub README·원문 파일·이슈·사이트)에서 확인한 사실만 기술한다. 확인 불가 항목은 `미확인`.

---

## A. models.dev (anomalyco/models.dev)

### A.0 확인된 1차 사실

- GitHub: 8,112★, 2,491 forks, MIT, TypeScript, 생성 2025-06-04, 최근 push 2026-12-26, open issues 567, 저장소 크기 57,861KB.
- README: "AI 모델 명세·가격·capability의 포괄적 오픈소스 데이터베이스. 모든 모델 정보를 담은 단일 DB가 없어 커뮤니티 기여 프로젝트로 시작, 내부적으로 opencode에서도 사용". SST 유지보수진이 제작.
- 데이터 구조(파일 원장):
  - **랩/모델 단위 사실**은 `models/<lab>/<model>.toml` (예: `models/openai/gpt-5.toml`): `schema = 2`, `name`, `description`, `family`, `open_weights`, `knowledge`, `release_date`, `last_updated`(선택), `[modalities]`(MIME 타입 input/output), `[capabilities]`(tools/reasoning/structured_output/temperature 등), `[limit]`(context/input/output), `[[benchmarks]]`(name/score/metric/source URL), `[[weights]]`.
  - **호스트별 제공 사실**은 `providers/<provider>/models/<model>.toml` (예: `providers/openai/models/gpt-5.toml`): `base_model = "openai/gpt-5"`로 랩 파일 상속, **override 전용**(달라지는 필드만 기재). 가격은 `[cost.text.input] price = 1.25`, `cache = { read = 0.125 }`, `[[cost.text.input.overrides]] when = { context = { gt = 272_000 } } price = 2.5`(장문 컨텍스트 단가), `[cost.text.output] price = 10`. `base_model_omit`으로 상속 필드 제거, `status`(alpha/beta/deprecated), `[api.<protocol>]`(reasoning_field 등), `recommended_api`(v2 전용).
  - 신규 제공자는 `provider.toml`(name/npm/env/doc, OpenAI 호환 시 `api` URL) + `logo.svg`(currentColor 사용) 필수.
  - 모델 ID는 파일명(확장자 제외)이며 `id` 필드는 금지.
- 검증: `bun validate`(schema·필수 필드·TOML 문법, v2가 아닌 모델 파일 거부), `bun run v1:check`(공개 v1 API 출력 변경 감지). GitHub Action이 PR마다 실행.
- API:
  - v1: `GET https://models.dev/api.json` + `?type=decision|all` 필터. `models.json`(제공자 무관 모델 메타), `catalog.json`(둘 결합), `model-schema.json`, `logos/{provider}.svg`.
  - 실험 v2(`/experimental/v2.0/`): `api.json`(모든 모델 타입 기본 포함; `include=openai-codex,openai-chatgpt,google-ai-plan`으로 OAuth 기반 옵트인 제공자 명시 포함), `index.json`(provider별 `id,name,doc,env,hash`(정확 UTF-8 바이트의 16자 소문자 SHA-256 prefix), `bytes`, `model_count`, `types`), `providers/{id}.json`(해당 제공자 전체 객체), 쿼리 무시, 미존재 시 404 `{"error":"Provider not found"}`, `HEAD`/조건부 요청(`If-None-Match`/304) 지원.
  - v1 API 필드: `cost.input/output/reasoning/cache_read/cache_write/input_audio/output_audio`, `limit.context/input/output`, `modalities`, `status`, `attachment`, `reasoning`, `tool_call`, `structured_output`, `temperature`, `interleaved`, `open_weights`, `canonical_model_id`(제공자 모델 ID를 랩 모델 ID에 귀속).
- 규모 외부 인용: DEV(2026-12-18)가 "10,273 entries across 330 providers"로 counts를 보고(READM에 수치 미기재).
- 이슈 예: #3025 "mistral-medium-latest pricing appears outdated vs Mistral's published prices" — 2026-07-04 제보: models.dev `cost.input: 0.4, cost.output: 2` vs Mistral 공식 페이지 Mistral Medium 3.5 `$1.5 / $7.5` → PR #3026으로 수정·병합. open issues 567개.

### A.1 기능 완성도 및 엣지 케이스

| 항목 | models.dev | ValueRate AI | 격차/차용 |
|---|---|---|---|
| 데이터 모델 | 랩(모델 고유 사실)과 호스트(제공 방식·가격) **2계층 분리 + `base_model` 상속·override** | 모델 1계층(`ModelSchema`에 provider 단일, `officialPricing` 1벌) | ValueRate는 동일 모델을 여러 호스트가 다른 가격에 제공하는 현실(OpenRouter/게이트웨이/클라우드)을 표현할 스키마가 없음. 반면 ValueRate는 Off-Peak 스케줄·장문 캐시/출력·배치 할인·네이티브 모달리티 단가·단가 출처 티어 등 가격 모델이 더 정교 |
| 장문 컨텍스트 가격 | `[[cost.text.input.overrides]] when={context.gt=272000}` | `longContextThreshold` + input/cached/cacheWrite/output 장문 단가 + 미공개 플래그 | 유사. models.dev는 입력 단가 override만, ValueRate는 출력·캐시·캐시쓰기까지 분리 |
| 멀티모달 | `modalities.input` MIME 타입, `cost.input_audio/output_audio` | `nativePricing`(per_audio_minute/per_image/per_video_second), `TaskPreset` 모달리티별 프리셋 | ValueRate가 비텍스트 단가 모델링 더 구체적 |
| 제공자·모델 카탈로그 규모 | 수백 제공자·수천~만 엔트리 | 54개 모델·12개 제공자, 1차 화이트리스트만 | ValueRate 커버리지 확장의 핵심 참고 모델 |
| 변경 이력 | 가격 이력 없음(현재값만), `last_updated`·`release_date` | 브리핑 + `changes.json` | ValueRate 우위(변경 이벤트 구조화) |
| 구독 요금제 | 실험 v2에 ChatGPT/Codex·Google AI Ultra 플랜(opt-in) 힌트만 존재, 본질은 API 단가 DB | 19개 플랜 원장·손익분기 | ValueRate 우위 |
| 구독/API 계약 | v1/v2 출력 호환성 게이트(`v1:check`) | API `schemaVersion:'1.0.0'` 봉투만 있고 이전 버전 출력 회귀 게이트는 없음 | **차용: API 하위 호환성 게이트** |
| 정적 시드 | 없음(모두 TOML 원장) | `static-seed` 8종(15%) | ValueRate는 provenance 티어로 허용하되 비율 공개 |

### A.2 UX/UI 및 인터랙션 디자인

- 웹 프론트엔드(`packages/web`, Next.js/Svelte? README에는 `cd packages/web && bun run dev`, 포트 3000, `bun run build`, `opencode --models-path dist._api.json`로 수동 테스트 — 프론트엔드 프레임워크 세부는 `미확인`).
- 사이트는 모델/제공자 탐색·검색·API 문서·기여 가이드 중심이며, 가격 비교보다 "모델 스펙 디렉토리" 성격.
- ValueRate 시사점: API 문서와 스키마를 사이트에서 명확히 안내하는 UX, 제공자 로고를 `logos/{provider}.svg` 단일 규칙으로 제공하는 자산 파이프라인.

### A.3 아키텍처 및 코드베이스 설계

- TOML 파일 = 단일 진실 원천, 빌드 스크립트가 `api.json` 생성, `packages/core/src/schema-v2.ts`가 스키마, `AGENTS.md`에 기여 규칙, `packages/web`이 프론트엔드.
- 상속·병합 규칙이 명시적: plain table은 deep merge, array/primitive는 replace, `base_model_omit`로 상속 필드 제거. override 외 중복 기재 금지 규칙으로 중복 원장을 방지.
- v2 샤드 API 아키텍처: `index.json`이 provider별 hash/bytes/model_count를 제공하고 클라이언트가 필요한 샤드만 조건부 GET(`If-None-Match`)으로 갱신. 전체 `api.json` 재다운로드 없이 변경 감지 가능.
- ValueRate 시사점:
  1. `data/models.json` 단일 파일(86.3KB)을 모델별·제공자별 원장 + 상속/override 구조로 재설계할 기반.
  2. `api/v1/index.json` manifest + 모델/제공자 샤드 + 해시 기반 304 조건부 캐싱 도입.
  3. `base_model` 개념으로 동일 모델의 호스트별 단가(예: OpenRouter/게이트웨이)를 티어 분리해 수용 가능.
  4. `bun validate`·`v1:check`에 대응하는 ValueRate `validate:data`는 있으나 API 출력 하위 호환 체크가 없다.

### A.4 성능 및 최적화

- v2 샤드 API + `HEAD` + `If-None-Match`/304 + provider별 hash → 대역폭·폴링 비용 최소화.
- 랩 파일과 호스트 파일 분리 + override 전용으로 저장소 크기 절감(중복 필드 금지).
- ValueRate 현재 API: `/api/v1/models.json` 69.4KB, `rankings.json` 147KB, `router-policy.json` 210.8KB 단일 파일, manifest/샤드/조건부 요청 없음. `public/_headers`는 `s-maxage=3600` + SWR 24h만 제공.

### A.5 안정성, 보안 및 운영성

- `bun validate` + `bun run v1:check` + GitHub Action PR 검증.
- MIT 라이선스(차용 가능). 대규모 커뮤니티 기여(2,491 forks) → 데이터 오류 제보·수정 속도. 반면 open issues 567개로 데이터 오류 검토 백로그가 큼.
- 이슈 #3025처럼 1차 공식 페이지와 불일치가 제보되면 PR로 수정되는 프로세스가 실제로 작동.
- ValueRate는 1차 도메인 화이트리스트·인용 검증·자동 감사(`audit.ts`)·격리 PR로 품질 통제가 더 강하지만, 기여자 커뮤니티 유입·이슈 대응 프로세스는 없음.

### A.6 실제 사용자 피드백 및 이탈 트리거

- 확인된 1차 피드백: #3025 이슈 본문 "Thank you for maintaining a public model metadata dataset — it's valuable infrastructure for routing, cost estimation, and developer tooling" → 개발자 생태계에서 인프라로 인정. 동시에 "cross-auditing against primary provider sources"에서 가격 불일치 발견 → **1차 출처 대조 감사가 지속적으로 필요**함을 보여줌.
- 이탈 트리거: 가격·컨텍스트 부정확(공식 문서 대비 불일치), 오래된 deprecated 모델 잔존, PR 리뷰 지연(567 open issues).
- ValueRate 시사: ValueRate의 자동 감사(`scripts/audit.ts`)와 인용 검증(`shared/evidence.ts`)은 models.dev보다 데이터 신뢰 통제가 강하다. 이것을 "1차 문서 검증 N/M" 지표와 정정 로그로 외부에 보여주는 것이 차별화 포인트.

---

## B. simonw/llm-prices (https://www.llm-prices.com/ · https://github.com/simonw/llm-prices)

### B.0 확인된 1차 사실

- GitHub: 204★, 68 forks, 라이선스 메타데이터 없음(null), HTML/Python, 생성 2025-04-24, push 2026-12-21, open issues 37.
- 배경 글: simonwillison.net 2025-05-07 "llm-prices".
- 배포: Cloudflare Pages.
- 데이터 원장: `data/` 아래 벤더별 JSON 1파일(예: `data/anthropic.json`, `data/openai.json`): `{ vendor, models: [{ id, name, price_history: [{ input, output, input_cached, cache_write?: { "5m": n, "30m": n, "1h": n, "12h": n }, cache_storage_per_hour?, from_date, to_date }] }] }`.
- 날짜 의미: `from_date` 포함(inclusive) 시작, `to_date` 배타(exclusive) 종료, `null`은 "처음부터"/"무기한". 가격 변경 시 이전 항목 `to_date` 설정 + 새 항목 `from_date` 추가.
- 빌드: `python scripts/build.py` → `current-v1.json`(오늘 유효 가격, `updated_at` + `prices[]`) 및 `historical-v1.json`(모든 이력 `from_date`/`to_date` 포함).
- JSON 예시: `amazon-nova-micro`(input 0.035, output 0.14, input_cached null), `gpt-6.3-astra`(input 8, output 40, input_cached 0.4, `cache_write: { "30m": 10, "12h": 20 }`), `updated_at: 2026-12-11`.
- 기능: 한 페이지 단일 가격 표 + 계산기 + JSON API. Hacker News 배경 글 인용: "one table, a calculator, and a JSON file anyone can fetch", 200개 가격(2026-12-11 갱신, DEV 2026-12-18 기준).
- 이슈: #8 "Make prices available as JSON"(2025-10-17, 댓글 10, closed — JSON API 도입 배경), #10 "Show pricing for cached input tokens"(댓글 8, closed), #13 "Use filenames current-v1.json and historical-v1.json"(closed), #58 "Would you accept reseller entries (e.g. providers that list the same model at a different price)?"(2026-12-18, open, 댓글 3), #33 "Add historic prices for the GPT-3 models"(open).

### B.1 기능 완성도 및 엣지 케이스

| 항목 | llm-prices | ValueRate AI | 격차/차용 |
|---|---|---|---|
| 가격 이력 모델 | 벤더별 `price_history` 배열, 반열린 구간 `[from_date, to_date)`, `cache_write` 기간별(5m/30m/1h/12h), `cache_storage_per_hour` | 현재값만(`models.json`), 변경은 `briefings.json` 텍스트 + `changes.json` 이벤트 | **차용: 모델별 가격 이력 원장(반열린 구간·캐시 쓰기 TTL별 단가·캐시 보관 시간 단가)** |
| 캐시 쓰기 TTL | TTL별(30m/12h 등) 단가 명시 | 단일 `cacheWriteInputPer1M` | ValueRate에 TTL 구분 필요(예: Anthropic 5m/1h 캐시) |
| 캐시 스토리지 | `cache_storage_per_hour` 지원 | 없음 | 차용 후보 |
| 구독 요금제 | 없음 | 19개 플랜 + 손익분기 | ValueRate 우위 |
| 작업당 비용 | 사이트 계산기(구체 프리셋 수 `미확인`) | 7개 프리셋 + 멀티턴/장문/Off-Peak/배치 | ValueRate 우위 |
| 리셀러/호스트 | 현재 미수용(이슈 #58 논의 중) | 1차 공식만 | 동일한 고민 |
| 데이터 커버리지 | 200개 가격(DEV 기준) | 54개 모델 | llm-prices 우위(모델 수) |
| API 접근성 | `current-v1.json`, `historical-v1.json` 2개 정적 JSON | 8개 정적 JSON + OpenAPI 3.1 + SDK | ValueRate 우위(문서·SDK) |

### B.2 UX/UI 및 인터랙션 디자인

- 단순함이 무기: "한 장의 표 + 계산기 + 누구나 fetch할 수 있는 JSON". 사이트 성능 실측 `미확인`이나 정적 페이지·소형 JSON.
- ValueRate 시사: 정보 구조를 `가격 이력`(모델별 타임라인)과 `현재 비교`로 분리하면 탐색 부담을 낮출 수 있음. ValueRate의 원장 표·프리셋·점수는 이미 복합적이므로, "이 모델 가격은 언제 어떻게 바뀌었나"를 별도 경량 페이지로 제공할 가치.

### B.3 아키텍처 및 코드베이스 설계

- `data/<vendor>.json` 원장 → `scripts/build.py` → `current-v1.json`/`historical-v1.json` → Cloudflare Pages 정적 배포. 빌드 결과 파일명에 버전(`-v1`)을 포함해 스키마 변경 시 새 파일명으로 병행 가능.
- ValueRate `shared/schema.ts`는 모델/플랜을 한 스키마로 강하게 검증하지만 이력 필드가 없다. llm-prices의 반열린 구간 이력 모델을 ValueRate `ModelSchema`/`PlanSchema`에 `priceHistory[]`로 도입하면 `/api/v1/changes.json`·브리핑과 정합.

### B.4 성능 및 최적화

- 주 경로: 정적 JSON + Cloudflare Pages. 데이터 크기 소형(이력 포함 `historical-v1.json` 크기 `미확인`, DEV 기준 200개 가격).
- ValueRate 시사: 이력 JSON을 모델별 샤드/단일 파일로 분리해 초기 로드에서 제외(현재 `models.json` 86.3KB + API 69.4KB, `rankings.json` 147KB).

### B.5 안정성, 보안 및 운영성

- **라이선스 리스크**: 저장소 메타데이터에 라이선스가 없음(null). 코드/데이터 재사용 시 라이선스 불명확 → 방법론만 참고하고 코드는 차용하지 않는 것이 안전.
- 데이터 수정은 수동 PR/커밋 + `scripts/build.py`. 자동 검증 파이프라인·테스트 공개 여부 `미확인`.
- ValueRate 대비 데이터 신선도·검증 강도는 ValueRate가 우위. 이력 모델·JSON 버저닝은 llm-prices가 우위.

### B.6 실제 사용자 피드백 및 이탈 트리거

- 이슈에서 확인되는 사용자 요구: (1) JSON으로 가격을 받고 싶다(#8, 댓글 10 — 이후 `current-v1.json`/`historical-v1.json` 도입), (2) 캐시 입력 단가 표시(#10, 댓글 8), (3) 리셀러 가격도 받아달라(#58), (4) GPT-3 등 과거 가격 이력(#33).
- 이탈 트리거: 수동 갱신 지연(2026-12-11 갱신 후 12-18 기준 200개), 리셀러 미포함, 계산기 기능 빈약.
- ValueRate 시사: JSON API·이력·캐시 단가는 이미 사용자 요구가 검증된 기능이다.

---

## C. peterwwillis/calculate-ai-cost (https://peterwwillis.github.io/calculate-ai-cost/)

### C.0 확인된 1차 사실

- GitHub: 1★(신규), MIT, Python, 생성 2026-12-19, push 2026-12-25, open issues 0.
- README: `scripts/calculate.py`가 캐시된 OpenRouter 모델 카탈로그(`openrouter_cache.json`)와 `data/*.json`을 읽어 CSV 생성. 정적 `wizard/index.html`이 `window.WIZARD_DATA`(fetch 없이 `file://`에서 동작)로 구독 플랜을 실시간 재정렬. `make`가 계산·보고서·위저드 페이로드·문서를 모두 재생성해 페이지와 CSV가 어긋날 수 없게 함.
- 비교 3구분: (1) 공개 요청 쿼터·직접 API 행은 요청당 비용 직접 비교, (2) 벤치마크 추정치는 공개 크레딧/토큰 허용량을 명시적 모델·워크로드 가정으로 변환(`Estimate=yes`), (3) 비교 불가 플랜은 지어낸 쿼터 없이 문서화만.
- 용량 가정: 월 22 근무일, 일 8시간, 월 176시간, **5시간 블록/월 35.2**, **근무 주/월 4.4**, 벤치마크 요청 61,000토큰(60,000 입력 85% 캐시 + 1,000 출력).
- 공식: `5시간 용량 = 5시간 한도 × 35.2`, `주간 용량 = 주간 한도 × 4.4`, `월간 용량 = 월간 한도`, `effective_capacity = min(모든 창 용량)`, `published_cost_per_request = 월 비용 / effective_capacity`. Alibaba/BytePlus처럼 월간 쿼터가 5시간 쿼터보다 빡빡한 경우를 잡아냄.
- 벤치마크 비용: GPT-6.1 Terra 단가($2.00/M 입력, $0.20/M 캐시, $12.00/M 출력)로 `(60,000×0.15×$0.000002)+(60,000×0.85×$0.0000002)+(1,000×$0.000012) ≈ $0.0402`/요청. 50% 캐시 최악 케이스 $0.0780.
- 증거 등급 A(멀티보드 인덱스)/B(단일 보드)/C(계보 추정)/D(데이터 없음) (`data/models.json`), `data/plans.json`의 모델 라인업, `data/assumptions.json`(request_profile, working month, benchmark model, tier floors, flash threshold, budget cap, tie window).
- 보고서 12종: `coding_subscription_picks`, `model_coding_leaderboard`, `coding_plan_value`, `budget_tiers`, `subscription_value_ranking`, `subscription_worst_case_ranking`, `model_value_ranking`, `subscription_vs_api_break_even`, `best_case_ranking`, `rate_limit_bottlenecks`, `data_gaps`, `data_freshness` + 연구 문서 `coding-model-benchmarks.md`, `benchmark-categories.md`.
- 판정 규칙: "Tracked but Not Ranked"(요청 비용으로 정직하게 순위 매길 수 없는 플랜은 이유와 함께 별도 나열), 인접 플랜 가치 차이가 월 $0.50 미만이면 동률 처리(`waste = cheaper_cost × (1 − cheaper_value / better_value)`), `VALUE_TIE_WASTE_USD`.
- 한계 명시: 요청은 제공자마다 단위가 다름(모델 호출/토큰/크레딧/가중 태스크), 5시간/일/주 창은 롤링 또는 캘린더, 통화 환산은 세금 미포함, 낮은 요청 비용은 품질·지연·프라이버시를 말해주지 않음.
- 데이터: `data/assumptions.json`, `providers.json`, `models.json`, `plans.json`(ADR 0001: 구독 플랜만, 선불/PAYG API 전용 제공자는 플랜 아님), 모든 참조는 ID로 연결(이름 매칭 없음).
- 예시 데이터: BytePlus Lite $10(1,900/5h; 12,000/주; 24,000/월), BytePlus Pro $50(9,500/5h; 60,000/주; 120,000/월), Alibaba Cloud Studio Pro $50(6,000/5h; 45,000/주; 90,000/월), OpenRouter Free 50/일(누적 $10 미만 크레딧 시 1,000/일), Charm Hyper Shred Diet $10(100/5h; 180/주 크레딧; 동시 2), Z.ai Lite/Pro/Max 크레딧 멀티플라이어(`credits = (input×6.9 + cached×1.7 + output×24)/10,000`), Kimi/Regolo/Neuralwatt(kWh)/Standard Compute 등.
- `wizard/index.html` 기능: 벤치마크 카테고리(코딩/추론/수학/지식/에이전틱/없음) 선택, 월 예산, 모델 패밀리, 제외할 개별 모델, 최소 티어, 강한 플래시 모델 요구, 최소 월 용량; 정렬 기준(결합 가치·강도·달러당 토큰·용량·모델 강도·가격); 카드가 "Best of 8 · 3,780 requests per $1 — ahead of BytePlus Lite ...", "왜 이 순위인가"(바로 위/아래 행과 비교 문장), 커버리지 경고("allowance comes from GLM-4.7-Flash, which has no coding score") 표시; "not ranked" 목록 분리.

### C.1 기능 완성도 및 엣지 케이스

| 항목 | calculate-ai-cost | ValueRate AI | 격차/차용 |
|---|---|---|---|
| 구독 요금제 쿼터 모델 | 5h/주/월/일 창, 최소값 바인딩, `Estimate=yes` 분리, 비교 불가 플랜 분리 | `quotaSummary` 문자열, `quotaType` enum, 크레딧 한도 5/19개 | **최우선 차용: 창별 구조화 쿼터 + effective_capacity 최소값 + estimate/non-comparable 분리** |
| 손익분기 | `subscription_vs_api_break_even.csv`(동일 모델 API 대비 월 사용량 손익분기), `rate_limit_bottlenecks.csv`(어느 창이 병목인지) | `breakevenRunsPerMonth`, `quotaWarningType` | ValueRate는 과금 정책(초과 충전 배수·payg-api·hard-cap) 반영, calculate-ai-cost는 창 병목·용량·크레딧 환산·증거 등급이 강점 |
| 요금제 가격 계산 | 직접 비교 가능(공개 요청 쿼터) vs 벤치마크 추정 vs 비교 불가 3분류 | 비용 미공개(`undisclosed`)·크레딧 미공개 경고만 존재 | 3분류 엄격성 차용 |
| 크레딧/에너지/kWh 환산 | Z.ai 크레딧 공식, Neuralwatt kWh, Copilot $15 크레딧 등 명시적 변환 + 출처 | 크레딧 `monthlyCreditAllowanceUsd`·배수만 지원, kWh·요청 수 환산 없음 | 차용 후보 |
| 증거 등급 | A~D 등급 + `data_gaps.csv` + `data_freshness.csv` | `pricingProvenance.tier` 4단계 + `lastVerifiedAt` + 7일 경과 배지 | ValueRate도 출처 티어가 있으나 "증거 강도 등급(A~D)"·"데이터 공백/신선도 보고서"는 없음 |
| 동률/노이즈 처리 | $0.50/월 미만 차이는 동률 처리, 정렬 이유를 문장으로 설명 | 없음(동점 시 이름 정렬) | 차용: "왜 이 순위인가" 설명·무의미한 미세 차이 병합 |
| 최악 케이스 | 50% 캐시 시나리오, 모델별 최악 케이스(가격 미존재 시 미계산) | `quotaCaveat`·미공개 플래그만 | 차용: 캐시 적중률 시나리오(typical/worst) |
| 테스트/재현성 | `make test` ID 참조·중복 검증, `make`로 전체 산출물 재생성 | 39개 테스트, 별도 빌드 명령 | 유사. ValueRate는 Playwright/a11y 테스트가 더 많음 |

### C.2 UX/UI 및 인터랙션 디자인

- 정적 위저드(`wizard/index.html`)가 서버 없이 `file://`에서 동작, 필터 변경 시 목록 재정렬 + 각 카드에 현재 정렬 기준 수치·인접 행 대비 문장·커버리지/불일치 경고·"not ranked" 분리.
- ValueRate 계산기와의 대비: ValueRate는 표 중심이고 정렬 이유 설명이 없다. calculate-ai-cost는 "왜 이 플랜이 1위인가"를 카드에 문장으로 박아 넣는다.
- 차용: (1) 정렬·필터 변경 시 "이전 대비 왜 바뀌었는지" 문장, (2) 데이터 결측 시 "not ranked + 이유" 섹션, (3) 프리셋 선택형 위저드(카테고리/예산/패밀리/최소 강도) 흐름.

### C.3 아키텍처 및 코드베이스 설계

- `data/*.json`(assumptions/providers/models/plans) 단일 진실 원천 + `scripts/catalog.py`(모든 스크립트가 이 모듈로만 읽음) + `scripts/calculate.py`/`make_reports.py`/`make_wizard.py` → CSV·보고서·`wizard/data.js`·README 표를 생성.
- 참조 무결성: 이름 매칭 금지, ID 참조만, `make test`가 모든 참조 해소·ID 유일성 검사. `wizard/data.js`는 `window.WIZARD_DATA` 평문 스크립트 할당(fetch 없음).
- ValueRate 대비: ValueRate는 Zod 스키마로 타입·참조를 더 강하게 검증하지만, 파생 산출물(README/문서)을 데이터에서 자동 생성하는 체계는 없음. calculate-ai-cost는 README 표·리포트 12종·위저드 페이로드를 모두 `make`로 재생성해 문서-데이터 불일치를 원천 차단.

### C.4 성능 및 최적화

- 정적 HTML + 평문 JS 데이터(`file://` 동작), 서버·API 호출 없음. 페이지 크기 실측 `미확인`(구독 데이터 수십~수백 행 규모).
- ValueRate 시사: 계산기 카탈로그를 HTML 인라인 JSON(144.9KB)으로 넣는 대신, 정적 `data.js` 또는 경량 JSON으로 분리하고 `client:visible`·지연 하이드레이션을 확대할 근거.

### C.5 안정성, 보안 및 운영성

- MIT 라이선스. 공개 테스트·재현 가능한 빌드(`make`). 정적 사이트로 공격면 최소.
- 데이터 출처·읽은 날짜·한계·가정을 문서화. 다만 개발자 1인 신규 저장소(2026-12-19 생성)로 장기 유지보수성 `미확인`.
- ValueRate 시사: "가정(assumptions.json)"을 별도 파일로 분리하고 보고서(`data_gaps`, `data_freshness`, `rate_limit_bottlenecks`)를 생성하는 것은 ValueRate 자동화에 바로 이식 가능.

### C.6 실제 사용자 피드백 및 이탈 트리거

- 스타 1개·이슈 0개로 외부 사용자 피드백 `미확인`. 방법론 자체가 "사용자/분석가가 불신할 포인트를 미리 문서화"하는 방식(한계 섹션, 증거 등급, tracked-but-not-ranked)으로, ValueRate의 `quotaCaveat` 철학과 일맥상통.
- 이탈 트리거 예측: 공개 쿼터가 없는 플랜이 많은데, 이를 억지로 환산하면 신뢰를 잃는다는 것을 저자가 명시적으로 경계.

---

## D. supercli-site/awesome-coding-plan (TokenPlan, CC-BY-4.0)

### D.0 확인된 1차 사실

- GitHub: 149★, 14 forks, CC-BY-4.0, TypeScript, 생성 2026-11-03, push 2026-12-26, open issues 1, 저장소 크기 614KB.
- 사이트 `https://plan.supercli.site`, 데이터 `data/`, 구매 가이드 팩트체크 `docs/BUYING-GUIDE-FACTCHECK.md`, 기여 가이드 `CONTRIBUTING.md`.
- 문제 정의: AI 코딩 청구서는 (1) 套餐制(월정액 쿼터, 초과 시 정지/속도 제한)와 (2) 按量制(API 토큰 과금) 두 형태로 나뉘며 섞어 보면 잘못 고른다 → 국내 套餐, 해외 套餐, API 단가, 실측 평가 데이터 기반 가성비 랭킹 4개 표.
- 원칙: "모든 공개 가격에 **공식 출처 링크**와 **검증 날짜** 표기. 아직 검증 안 된 판매 중 견적은 로컬 연구 기록에만 두고 확인 후 공개 비교에 진입. **추측 금지·지어내기 금지(不猜、不编)**."
- 데이터 갱신 표: 套餐 가격·API 단가 = 벤더 공식 가격 페이지, **수동 검증 + 검증 날짜**; 모델 랭킹 = ModelGo 공개 랭킹, `pnpm sync` 자동 동기화. 원문: "**가격류 데이터는 자동 수집이 너무 취약(페이지 개편·프로모션 잦음)해서 모델 랭킹만 자동 동기화하고 가격은 사람이 확인한다**."
- 워크플로: `pnpm install` → `pnpm sync`(ModelGo 랭킹 스냅샷) → `pnpm check`(데이터 게이트) → 데이터 수정 후 `node scripts/render-readme.mjs`로 README 표 갱신. PR 시 `data/plans.json` 또는 `data/api-prices.json` 수정 + `verifiedAt` 동기 갱신.
- 규모(2026-12-26): 랭킹 스냅샷 137개 모델 티어, 套餐 118건, API 가격 59건, 마지막 검증 2026-12-25.
- 데이터 표 항목: 套餐(가격·쿼터·멀티모달·구매 링크·공식 출처), API 단가(입력/출력/캐시 히트/컨텍스트/출처).
- 쿼터 표기 원칙: "**套餐 쿼터 ≠ 토큰 수. 공식 대부분이 '5시간당 X회 요청' 같은 기준만 쓰므로 본 저장소는 원문 그대로 전사하고 임의로 토큰 수를 환산하지 않는다**."
- 랭킹 섹션: Agentic Index(AA), 단일 태스크 비용, 출력 TPS, 가중치, API 단가. 출처 ModelGo(AA 데이터 인용) 스냅샷 날짜 명시. "Agentic Index ≥ 40 모델 중 점수 ÷ 단일 태스크 비용"으로 정렬.
- 라이선스: 데이터·문서 CC BY 4.0(출처 표기), 랭킹 데이터 저작권은 ModelGo·Artificial Analysis.

### D.1 기능 완성도 및 엣지 케이스

| 항목 | awesome-coding-plan | ValueRate AI | 격차/차용 |
|---|---|---|---|
| 가격 검증 철학 | 수동 검증+`verifiedAt`+공식 출처 링크, 자동 수집은 랭킹만 | 1차 자동 수집(Tier1 API+Tier2 LLM 문서 추출+인용 검증)+감사 | ValueRate가 자동화·프로비넌스 강도 우위. awesome-coding-plan의 "가격 자동 수집 취약성" 교훈은 ValueRate 이상치 게이트·리뷰 PR로 이미 대응 |
| 쿼터 정직성 | 원문 그대로 전사, 임의 토큰 환산 금지 | `quotaSummary` 원문 + `quotaCaveat` | 유사한 정직성. ValueRate는 토큰 환산을 하지 않는 대신 창별 구조도 없음 |
| 가성비 랭킹 | 점수 ÷ 단일 태스크 비용(AA/ModelGo), API 단가 병기, 가중치 공개 | 성능 65% × 비용 효율 35% 기하평균, 파레토 | 상호 보완적 |
| 커버리지 | 套餐 118·API 59·랭킹 137 티어 | 플랜 19·모델 54 | awesome-coding-plan 우위(특히 중국·해외 coding plan) |
| 프로모션/첫 달 가격 | 가격 셀에 "首月/首期" 할인 병기(예: ¥200/월 <sub>首期 ¥39.90</sub>) | 없음 | 차용: 프로모션 가격 구조 필드 |
| README 자동 생성 | `render-readme.mjs`로 JSON→README 표 | README 수동 | 차용 가능(문서 드리프트 방지) |
| 데이터 게이트 | `pnpm check` + PR 시 `verifiedAt` 갱신 강제 | `validate:data` + `check-data-regressions` + 테스트 | ValueRate 우위(범위·강도) |

### D.2 UX/UI 및 인터랙션 디자인

- GitHub README 자체가 완전한 비교 문서(국내/해외 套餐 표, API 단가 표, 랭킹 표, 읽는 법, 데이터 갱신 표, 기여 방법)로 제공되고 웹사이트 `plan.supercli.site`가 같은 데이터로比价站을 제공.
- "怎么读这些数字" 섹션: 지수·단일 태스크 비용을 함께 봐야 한다, 같은 모델의 Max/High/Medium/Low 변형을 직접 비교하지 말 것, 套餐 쿼터 ≠ 토큰 수, 캐시 히트 가격 차이가 크다 → 사용자 오해 방지 카피.
- ValueRate 시사: 데이터 신뢰·오해 방지 카피(예: "단가는 표준 티어 기준, 프로모션·세금·지역 미포함")를 페이지 내 명시적 안내 섹션으로 강화.

### D.3 아키텍처 및 코드베이스 설계

- TypeScript 정적 사이트 + `data/*.json`(plans/api-prices) + README 렌더 스크립트 + `pnpm check`. 데이터·문서 CC BY 4.0.
- ValueRate의 `data/*.json` + Zod + `scripts/` 구조와 유사하나, awesome-coding-plan은 "데이터→문서 생성"과 "PR 검증일 갱신 규칙"이 명시적.

### D.4 성능 및 최적화

- 614KB 저장소, 정적 사이트. 성능 실측 `미확인`.
- ValueRate 시사: README/문서를 데이터에서 생성해 수동 편집 실수를 줄이고, 가격 표를 JSON에서 렌더링하는 단일 경로 유지.

### D.5 안정성, 보안 및 운영성

- CC BY 4.0(출처 표기 시 차용 가능). 랭킹 데이터는 ModelGo/AA 저작권으로 별도 귀속 명시.
- "가격 자동 수집은 취약"하다는 명시적 판단 → ValueRate의 자동 동기화가 왜 리뷰 PR·격리·인용 검증을 필요로 하는지 뒷받침.
- 1개 open issue, 최근 생성(2026-11-03)으로 장기 운영 이력 `미확인`.

### D.6 실제 사용자 피드백 및 이탈 트리거

- 공개 이슈 1건으로 사용자 피드백 축적 `미확인`. HN/커뮤니티 언급 `미확인`.
- 이탈 트리거(추론): 수동 검증 지연 시 가격 신선도 저하, 중국 시장 중심(한국·미국 플랜 커버리지 제한), README 중심 UX의 모바일 피로.

---

## E. vantage-sh/ec2instances.info (인접 도메인: 대규모 가격 비교 정적 사이트)

### E.0 확인된 1차 사실

- GitHub: 5,789★, 622 forks, MIT, TypeScript(+Go 스크래퍼), 생성 2011-11-07(15년 운영), push 2026-12-02, open issues 18, 저장소 크기 69,920KB.
- README: Garret Heaton이 Amazon 사이트에서 EC2 인스턴스 지표·가격을 비교하기 어려워 만들어 시작 → 현재 Vantage가 호스팅·적극 유지보수, 커뮤니티 기여. Slack 커뮤니티 `#instances-vantage.sh`.
- 아키텍처: Go 스크래퍼가 AWS·Azure·GCP API에서 데이터 수집(`fetch_data.sh`, AWS IAM 권한 예시 포함: ec2:DescribeInstanceTypes, DescribeSpotPriceHistory, DescribeInstanceTypeOfferings, elasticache:DescribeEngineDefaultParameters, rds:DescribeDBEngineVersions, DescribeOrderableDBInstanceOptions 등). Next.js 앱(`next/`), Node 버전 `.nvmrc`. 개발 시 Docker 불필요하지만 전체 릴리스 빌드는 Docker 필요, `make all` 소요 **약 30분**. CI 아티팩트 `www_pre_build.tar.gz`를 개발 시 다운로드해 스크래퍼 없이 빌드 가능.
- 배포: Cloudflare(R2 업로드 스크립트 + Worker 라우팅 로직, `deployment/index.ts`, `worker.js`). `/index.html`·`/index`→`/` 리다이렉트, `.html` 제거, 404 처리.
- 데이터 인리치먼트: 인스턴스 출시일(`date_introduced`)을 공개 `instancetyp.es/timeline.json`에서 보강.
- 옵션: Sentry DSN, Google Tag Manager, `instanceskv` URL, Slack 웹훅 경고, `NEXT_PUBLIC_REMOVE_ADVERTS=1`로 광고 제거 가능, `DENY_ROBOTS_TXT=1`.
- 이슈 #586 "Slow table and filter rendering on Firefox"(closed, 반응 6, 2026-04-08 갱신) — 대형 표·필터 렌더링 성능 이슈가 실제로 보고됨.
- 관련 프로젝트: Vantage, cur.vantage.sh, Cloud Cost Handbook, AWS Cost Leaderboard.

### E.1 기능 완성도 및 엣지 케이스

| 항목 | ec2instances.info | ValueRate AI | 격차/차용 |
|---|---|---|---|
| 데이터 수집 | 3개 클라우드 공식 API 직접 스크래핑(자격증명 필요) + 공개 타임라인 보강 | 10+ 공개 소스(공식 API/데이터/문서) + LLM 문서 추출·인용 검증 | ValueRate가 수집·검증 오케스트레이션이 더 복잡·정교. ec2instances.info는 공식 API 직접 수집으로 원천 신뢰 |
| 규모 | EC2/Azure/GCP 인스턴스 전량(수천~만 행 추정, 정확 수 `미확인`), 15년 축적 | 모델 54·플랜 19 | ec2instances.info가 대규모 비교 사이트 운영 참고 |
| 비교 UX | 인스턴스 지표·가격 다차원 표·필터·정렬(전통적 대형 표) | 원장 표·프리셋·티어 필터·비교 4개 제한 | 유사 계열. ec2instances.info는 표 성능 이슈(#586)를 겪음 → ValueRate의 페이지네이션·가상화 검토 근거 |
| 배포/운영 | Go 스크래퍼+Next.js 정적 빌드(~30분)+Cloudflare R2/Worker+CI 아티팩트 재사용+Sentry/GTM 옵션 | Astro 정적 빌드+Cloudflare Pages+GitHub Actions(매시간 sync, build는 pages deploy 시) | ValueRate는 빌드가 수 분 내(작업 기준), 관측성(Sentry 등) 부재 |
| 라이선스 | MIT(단, 기본 OG 이미지 비-MIT 명시) | MIT(SDK), 저장소 라이선스 파일 별도 확인 필요(`미확인`) | 라이선스 표기 명확화 차용 |

### E.2 UX/UI 및 인터랙션 디자인

- 대형 데이터 표 + 필터/정렬이 핵심. "Amazon 사이트에서 비교하기 싫어서 만들었다"는 동기가 보여주듯 공식 사이트 대비 비교 UX 개선이 가치.
- 성능 이슈(#586, Firefox에서 느린 표·필터)는 클라이언트 대형 표 렌더링의 전형적 함정.
- ValueRate 시사: 모델 수가 수백~수천으로 늘면 현재 `TaskCostLeaderboard`(최대 30행)·`ModelsCatalog`(페이지네이션 20/12)·`CompareView` 표가 병목이 될 수 있음. 가상화/서버사이드 정렬/행 가상화를 Track C에서 검토해야 함.

### E.3 아키텍처 및 코드베이스 설계

- Go 스크래퍼(수집) / Next.js(렌더) / `deployment/`(R2+Worker) 레이어 분리, CI 아티팩트로 빌드 산출물 공유(수집과 렌더 분리).
- ValueRate는 `scripts/sync.ts`(수집+게이트+브리핑)와 Astro 빌드가 분리되어 있고, GitHub Actions 아티팩트(`sync-report`)를 업로드하지만 **데이터 스냅샷 아티팩트를 빌드에 재사용하지는 않음**(매시간 커밋으로 전달).
- 차용: 수집 스크래퍼를 별도 패키지/프로세스로 분리하고(현재 6,504줄 모놀리스), 데이터 스냅샷 아티팩트를 배포 빌드가 소비하도록 하면 수집·렌더 장애 격리가 쉬워짐.

### E.4 성능 및 최적화

- 전체 빌드 ~30분, 개발 시 CI 아티팩트로 우회. 정적 R2+Worker 배포.
- 대형 표 성능 이슈 이력(#586). 구체 수치(TTI, 번들 크기) `미확인`.
- ValueRate 시사: 초기 JS 203.5KB(client 청크)+`client:load` 5개 Island, HTML 96~145KB. 성능 예산 CI(PromptSpend 105KB gzip 상한 참고)와 표 가상화·지연 하이드레이션 도입.

### E.5 안정성, 보안 및 운영성

- 15년 운영, Vantage 직원+커뮤니티 유지보수, CI 아티팩트·자격증명 환경변수 분리(.env gitignore), Sentry/GTM/Slack 옵션.
- MIT 라이선스(OG 이미지 예외 명시).
- ValueRate 시사: 옵션형 에러 모니터링(Sentry류)과 데이터 수집 실패 Slack/이슈 알림은 ValueRate(현재 GitHub 이슈만)보다 운영 관측성이 높음.

### E.6 실제 사용자 피드백 및 이탈 트리거

- 이슈 #586(반응 6)에서 표·필터 렌더링 속도 불만이 확인됨 → 대형 비교 사이트의 이탈 트리거는 **느린 표/필터**.
- 기타 이슈 목록은 최신순 일부만 확인(`미확인` 전체).
- 15년간 5,789★은 공식 사이트 대비 비교 UX 개선의 지속 수요를 보여줌.

---

## F. 03b 종합: 오픈소스·인접 도메인에서 차용할 패턴

| 우선순위 | 출처 | 차용 패턴 | ValueRate 적용 지점 |
|---:|---|---|---|
| 1 | models.dev | 랩/호스트 2계층 원장 + `base_model` 상속/override | `data/models.json`을 `models/<lab>/<model>.json` + `providers/<host>/models/<model>.json`으로 분리, 호스트별 단가는 `pricingProvenance.tier`로 구분 |
| 2 | models.dev | v2 샤드 API + hash manifest + `If-None-Match` 304 | `/api/v1/index.json` + `/api/v1/providers/{id}.json` + `/api/v1/models/{id}.json` 샤드, `catalog-loader.ts`/`compare-loader.ts`를 manifest 기반으로 전환 |
| 3 | models.dev | `bun validate` + `v1:check` 출력 호환 게이트 | `validate:data`에 더해 `/api/v1/*.json` 스냅샷 회귀 테스트 추가 |
| 4 | calculate-ai-cost | 창별 쿼터(5h/주/월/일)·`effective_capacity=min(창)`·`Estimate=yes`/`Tracked but Not Ranked` 분리 | `PlanSchema`에 `quotaWindows[]`(5h/weekly/monthly/daily, unit: requests|tokens|credits|usd), `capacityBasis`, `estimateFlag` 추가. `shared/calculator.ts`에 `effectiveCapacity`·`rateLimitBottleneck` 계산 추가 |
| 5 | calculate-ai-cost | 증거 등급 A~D, `data_gaps`/`data_freshness`/`rate_limit_bottlenecks` 보고서, `make` 재생성, "왜 이 순위인가" 문장, $0.50 동률 규칙 | `data/assumptions.json` 분리, `scripts/report-*.ts` 생성, 계산기·리더보드에 정렬 이유/커버리지 경고 추가 |
| 6 | llm-prices | `price_history` 반열린 구간 + `cache_write` TTL별 단가 + `cache_storage_per_hour` + JSON 파일 버저닝(`-v1`) | `ModelSchema`에 `priceHistory[]`, `cacheWriteByTtl`, `cacheStoragePerHour` 추가, 이력 JSON API/타임라인 페이지 |
| 7 | awesome-coding-plan | "가격 자동 수집은 취약" → 수동 검증 날짜 강제 + README 자동 생성 + 프로모션 가격 필드 + 오해 방지 카피 | 동기화 리뷰 PR에 검증일 갱신 강제, `scripts/render-docs.ts`, `promotionPriceUsd`/`promotionEndsAt`, FAQ 카피 |
| 8 | ec2instances.info | 수집/렌더 분리, CI 데이터 아티팩트 재사용, Sentry류 관측성 옵션, 대형 표 성능 함정 대응 | `sync.ts` 분할, 데이터 스냅샷 아티팩트, 에러 모니터링, 표 가상화 |

### 라이선스 메모
- MIT: models.dev, calculate-ai-cost, ec2instances.info, PromptSpend → 코드/설계 차용 가능(출처 표기).
- CC-BY-4.0: awesome-coding-plan 데이터·문서, LLM Pricing 데이터 → 출처 표기 조건으로 데이터/방법론 참고 가능.
- 라이선스 불명확: simonw/llm-prices(메타데이터 null) → 방법론·개념만 참고, 코드 복사 금지.
- 커스텀 제한: OpenPrice(경쟁 서비스 이용 금지) → 참고 아이디어만.
