# ValueRate AI 기획 의도 (Planning Intent)

> 이 문서는 로컬 에이전트 세션 기록(OpenCode 33세션·pi 서브에이전트 세션·T3 스레드 작업 로그)과 Git 전체 히스토리(363커밋), PR·이슈, 벤치마킹 리포트를 분석해 **개발자와 에이전트 간 대화에서 드러난 기획 의도**를 재구성한 문서입니다.
> 기준 시점: `main` @ `dd52db5` (2026-12-31). README/AGENTS.md가 기능·운영 사실을 다룬다면, 이 문서는 **"왜 이렇게 만들었는가"**를 다룹니다.

---

## 1. 한 줄 기획

> **AI 모델의 '작업 1회당 실제 비용'과 '구독 요금제'를 1차 공식 출처로 검증해, 무료 한도·마케팅 단가가 아니라 실사용 기준 가성비로 비교하게 만드는 자동 운영형 정적 디렉토리.**

처음에는 "저비용 AI 허브(라우터·게이트웨이·코딩 에이전트) + 모델 가격 디렉토리"였지만, 2026-12-19 개발자의 방향 전환("라우터는 굳이? 인거 같다") 이후 **작업 유형별 모델 가성비 리더보드 + 구독 요금제 원장**으로 핵심 축이 바뀌었고, 2026-12-30 `AiPlanPick`(구독 플랜 비교·라우터 최적화 서비스)이 모노레포로 통합되며 **모델 API 실거래가·구독 플랜·작업 부하 라우팅 최적화**까지 하나의 도구로 합쳐졌습니다.

---

## 2. 프로젝트 기원과 연혁

### 2.1 최초 지시서 — 검증된 저비용 AI 허브 (2026-12-09~10)

세션 `ses_da47edca…`의 첫 지시서가 프로젝트의 출발점입니다.

- **목표**: 무료 한도 의존 없이 실무에서 쓸 수 있는 저비용 AI 허브(라우터·게이트웨이·에이전트)와 가성비 모델을 비교·탐색하고, 신규 모델 편입·가격 갱신·단종 정리·신규 사이트 발굴을 자동화.
- **확정 스택**: Astro(정적) + React Islands + Tailwind + TypeScript + Zod 단일 스키마(`shared/schema.ts`) + Node 수집 스크립트 + GitHub Actions + Cloudflare Pages.
- **1차 공식 출처 전용**: 2차 블로그·커뮤니티 배제, 모델 제조사·허브 공식 도메인만 허용. 모든 레코드에 `sourceUrls[]`·`lastVerifiedAt` 필수, 미확인 수치는 추측하지 않고 `null`.
- **자동화**: 일일 동기화(Tier 1 공식 API/GitHub Releases → Tier 2 공식 문서 LLM 구조화 추출), 가격 50% 급변·30% 동시 변경·단종 전환 시 자동 커밋 중단 후 이상치 PR.
- **초기 화면**: `/hubs` 허브 KPI·필터·드로어, `/models` 모델 카탈로그, `/calculator` 월간 비용 계산기, `/compare` 비교, `/briefings` 자동 브리핑.

초기 운영에서 드러난 문제 두 가지가 이후 원칙을 굳혔습니다.

1. **"Meta Muse Ember의 데이터가 틀린거 같은데"** → 공식 카탈로그 대조 정정(`65b75eb`)과 주간 감사 자동화(`63f9b08`), 가격 분리·`:free` 차단·배포 토큰 실패 처리(`897f412`)로 이어짐. "매번 하나하나 체크 할 순 없잖아"라는 발화가 **자동 검증·증거 인용·이상치 격리** 체계의 직접적 동기.
2. **Daily Sync PR 생성 권한 오류**(`ses_d981078…`) → 파생 변형(`:batch` 등) 자동 편입 차단, 공식가 `null` 스텁의 브리핑 도배 억제(`160750b`) 등 자동 편입 정책을 보수적으로 조임.

### 2.2 브랜드·헤더 정비 (2026-12-11~12)

- `yunyun.page` 플로팅 허브 스크립트를 제거하고 헤더 좌측에 **이중 로고(허브 로고 / 서비스 로고·명칭)** 적용(`4f5a90b`).
- 이후 공통 브랜드 락업 규격(로고 28/32px, 수직선 구분자, 드래그·선택 방지)으로 통일(`9ed9995`). 이는 여러 `*.yunyun.page` 서비스가 공유하는 시각 규칙이며, 프로젝트의 소유·출처 표기 철학과 같은 맥락.

### 2.3 방향 전환 — "작업당 가성비"와 "구독 요금제" (2026-12-19)

세션 `ses_d7225ae5…` / `ses_d722009d…`에서 개발자는 명확한 전환을 지시합니다.

> "메인을 작업 당 가성비가 뛰어난 모델을 보여주는 페이지로. 그리고 가성비가 뛰어난 구독 플랜, 요금제를 보여 주는 걸로. 라우터는 굳이? 인거 같다"

지시문의 핵심:

- `HubSchema` 제거, **`PlanSchema`(구독 요금제 원장)** 신설, `/hubs` → `/plans` 301 리다이렉트.
- **`TaskPresetSchema`** 도입: 작업 유형(`coding`·`summarize`·`reasoning`·`chat`·멀티모달)별 토큰 가정으로 **작업 1회당 비용(Cost per Task)** 계산.
- `/calculator`를 구독 vs API **손익분기 계산기**로 재설계.
- `/models`에서 허브 경유가를 걷어내고 제조사 공식 단가 중심으로 단순화.
- 기존 원칙(1st-Party Only, null 미공개, Zod 검증, 기존 디자인 토큰·접근성)은 그대로 유지.

이후 같은 날/다음 날 대화에서:

- "코딩 리팩토링을 에이전트 코딩이라 명시 하는게 좋지 않나?" → `coding` 프리셋 라벨을 **"에이전트 코딩"**으로 명시(`06131c5`).
- **ValueRate Score**(지능×비용) 도입: 작업별 벤치마크 점수와 작업당 비용을 결합한 가성비 지수, 파레토 최적 판정, 미공개 모델 토글, 버그 5건 수정(`01debec`). "현재 랭킹 도출 순위가 적절한가 검토" → Artificial Analysis·Epoch AI 등 외부 벤치마크 동기화와 가성비 가중 모델 고도화로 이어짐.

### 2.4 디자인·접근성·성능 고도화 (2026-12-19~21)

- 디자인 레퍼런스 이미지를 기준으로 레이아웃 폭 1160~1200px, 히어로 축소·첫 화면 테이블 5행 노출, 필터 3계층 분리(작업 유형 언더라인 탭 / 티어 아웃라인 칩 / 정렬 세그먼트), 숫자 `tabular-nums` 정렬, WCAG 2.1 AA 대비 보장 지시.
- 테마 진화: **Ramp-Inspired Institutional Ledger**(라이트 크림 + 시트러스) → 시트러스 사인 팔레트(`c6a7ebc`) → **Stitch 디자인 시스템 전면 리디자인**(`8233776`) → **Halftone Tide / Option D**(`b5f466f`).
- 12-20~21 Stitch 자동화 PR 다수가 일괄 유입: 접근성(`a11y`), 모바일 터치 타깃 24px·12px 타입 하한, 다크/라이트 토큰, 성능(폰트 self-host·아일랜드 props 축소·지연 하이드레이션), 정적 API/OpenAPI/RSS/llms.txt, 제약 조건 최적화·라우팅 플래너, 오프피크 가격 엔진, MCP·SDK 등이 차례로 통합됨.

### 2.5 PR 통합·데이터 무결성 마라톤 (2026-12-22~23)

세션 `ses_d646edb6…`, `ses_d621fabf…`에서 개발자는 열린 PR 수십 건을 **그룹별 읽기 전용 검토 → 통합 순서표 확정 → `integration/2026-12-22` 단일 브랜치에서만 병합·검증**하는 방식으로 정리했습니다.

- `main` 직접 병합 금지, 공통 검증(`validate:data && check && test && build`) 통과를 Phase 진입 조건으로 강제.
- 증거 인용(evidence quote) 바인딩, 출처 소유권 검증, SSRF 방지 `safeFetch`, CSP(해시 기반), quotaSummary 보존, `:free`/무료 티어 가격 위생, Gemini 429 완화, 벤치마크 다중 소스 수집 등을 통합.
- 이슈 #112·#113: 공식 301 리다이렉트 도메인(`claude.com`, `developer.meta.com`) 화이트리스트 보완 + Gemini의 RPM/TPM 일시 제한과 RPD 일일 소진 분리.
- 이슈 #106: `offPeakPricing` 스키마 도입으로 모델별 피크/오프피크 단가 정책 확정(`708695b`) — "Off-Peak 단가가 적용될 때 배치 할인을 중복 적용하지 않는다"는 원칙.

**기획적 의미**: 이 프로젝트의 품질 기준은 UI가 아니라 **"공식 문서에서 증거를 인용하지 못한 숫자는 데이터에 넣지 않는다"**는 fail-closed 규율입니다. 대부분의 PR은 기능 추가가 아니라 이 규율을 코드·테스트·워크플로로 강제하는 작업이었습니다.

### 2.6 벤치마킹 리포트와 Track A/B/C 구현 (2026-12-26)

세션 `ses_d4e8ec3c…`에서 "유사 서비스·오픈소스 무제한 완전 자율 벤치마킹" 지시 → `docs/benchmark-report/` 7개 문서(As-Is 진단, 후보 선정, 직접 경쟁·오픈소스·실패 사례 심층 분석, 최종 검토) 작성. 이어 "전부 다 끝까지 구현 해봐" 지시로 Track A/B/C를 구현:

- 구독 쿼터 창(`quotaWindows`), 가격 이력·공개 정정 로그(`corrections`), 호스트 단가, MCP 서버, 모델·플랜 상세 페이지, 다크 모드, 성능 예산(`check:perf`), SDK/CLI 등.
- 같은 세션에서 `AGENTS.md`·`README.md`를 최신 코드 기준으로 작성하는 지시가 있었고, 이때 작성된 README가 12-30 모노레포 리팩토링 이후 갱신되지 않은 상태였다(현재 이번 작업에서 정리).

### 2.7 테스트·운영 위생 (2026-12-27~29)

- 테스트 4샤드 병렬화(#171), flaky·no-op 테스트 재작성(#169), 구조화 카탈로그·Epoch ZIP 조건부 캐싱(#170), 미검증 인용 negative caching(#172), MCP 도구 스키마 명시(#173), 에이전트 실패 사례 eval 데이터셋(#174), `shared/types`↔schema 타입 정합성(#175).
- 12-28 T3 스레드 기반 UI/UX Pro Max 디자인 감사(pi 서브에이전트 구현·검토 worker 5개 세션) → #177 디자인 검수·모바일·접근성 개선.

### 2.8 ValueRate AI × AiPlanPick 통합 모노레포 (2026-12-30)

커밋 `482bce9`(#187)로 `value-rate-ai`와 `ai-plan-pick`이 하나의 모노레포로 통합됩니다.

- **구조**: `apps/web`(Astro 사이트), `packages/pricing-core`(순수 계산 엔진), `packages/core`(도메인 진입점), `packages/sdk`(`@value-rate/sdk`·`value-rate` CLI), `packages/mcp`(MCP 서버).
- **기준 전환**: 점수는 **Artificial Analysis Intelligence Index**, 가격은 **OpenRouter 공급 단가(실거래가)**. 비교 기준은 `1억 토큰 입력 · 캐시 98% · 입출력 1:100`.
- 라우터 실거래가 엔진, 구독 플랜 69종 확장, 기계판독 피드(CSV·llms.txt·OpenAPI·index), 플랜 CSR 크롤러 보강.
- **디자인 원점 재설계**: `ui-ux-pro-max` 기반 OLED 다크 우선·스위스 퀀트 터미널 스타일(`design-system/valuerate-ai/MASTER.md`, "Precision Slate & Emerald Terminal").
- "사이트 중복 문구·UI·레거시 흔적 전수 제거" 및 CI 샤드·접근성·모바일·최적화 임계치 정비.

### 2.9 가성비 산식 고도화와 최종 감사 (2026-12-30~31)

- #188: AA 실측 작업당 비용 최신 API 재산정, DeepSeek 1214·Tencent Hy4.1 편입.
- #192: 가성비 지수 공식을 **`Score² / √Cost`**로 전환.
- #196: AA 추론 수준(Effort)별 작업당 비용 수집.
- #197: **`Score³ / (√Cost · Time^0.25)`** 고도화(AA 작업 소요시간 반영).
- #198: 공식 AA Intelligence Index 단일 기준 통일 + OpenRouter 최신 단가 동기화.
- #199: 리더보드에서 두 산식(`종합 가성비 Score³/(√Cost·Time^0.25)` ↔ `순수 가성비 Score²/√Cost`) 전환 토글.
- #200~#203: 리더보드 상단·중단 가격·지수 선택 툴바 단일 통합, 버튼 명칭·호버 설명, 툴팁 호버 전환 버그 수정.
- #201: 새 배포 감지 시 자동 강제 리로드(`version.json` 캐시 정책).
- #207~#208: 디자인 감사 P0·잔여 항목 전체 적용(프로덕션 폰트 로드, 라이트 대비, 툴팁 접근성, compare 첫 화면, 모바일 헤더 parity, 네이티브 `title` 제거, `design-system` 문서 갱신).
- #209~#210: CI 자동화 복구·문서 정합화·운영 위생, 배포 워크플로 `deployments: write` 권한.

---

## 3. 개발자 대화 세션 분석 — 시기별 핵심 의도

| 시기 | 주요 세션 | 핵심 발화·의도 | 결과 |
| --- | --- | --- | --- |
| 12-09~10 | `ses_da47edca` | "검증된 저비용 AI 허브 & 가성비 AI 모델 디렉토리 (자동 운영형)" / "Meta Muse Ember 데이터 틀린 거 같은데" / "서비스 로직에 허점 찾아내" | 최초 MVP, 1차 출처 전용, 이상치 PR, 주간 감사 |
| 12-11~12 | `ses_d9ac8254`, `ses_d9560914`, `ses_d9810787` | 이중 로고·브랜드 락업 규격 / "파생 변형 필터링·스텁 브리핑 제한" | 브랜드 통일, 자동 편입 정책 보수화 |
| 12-19 | `ses_d7225ae5`, `ses_d722009d` | "라우터는 굳이? 인거 같다" / "작업 당 가성비 … 구독 플랜, 요금제" / "에이전트 코딩이라 명시" | `/hubs`→`/plans`, `PlanSchema`, `TaskPreset`, Cost per Task |
| 12-19~22 | `ses_d70fdffa`, `ses_d70f0eb0` | 로고·랭킹 적절성 검토 / 디자인 레퍼런스·레이아웃·WCAG 지시 | ValueRate Score, AA 수집, 테마·레이아웃 리디자인 |
| 12-22~23 | `ses_d646edb6`, `ses_d621fabf` | "열려있는 리퀘스트들 검토" / 통합 순서표·`integration` 브랜치·검증 게이트 | 수십 PR 통합, 증거 인용·보안·동기화 강화 |
| 12-26 | `ses_d4f06124`, `ses_d4e8ec3c` | "열려있는 PR·이슈 알아서 추천 값으로 처리해 묻지말고" / 벤치마킹 자율주행 / "전부 다 끝까지 구현 해봐" | `docs/benchmark-report/`, Track A/B/C 구현 |
| 12-27~29 | eval/테스트 PR, pi 서브에이전트 | 전수 감사·테스트 신뢰성·UI/UX Pro Max 감사 | #166~#177 |
| 12-30 | `482bce9`(#187) | ValueRate × AiPlanPick 통합, AA 점수·OpenRouter 실거래가, OLED 다크 터미널 | 모노레포, `pricing-core`·`sdk`·`mcp`, 라우터 엔진 |
| 12-31 | `ses_d35bf191`, `ses_d342ebb9` | "이 개판 난 버튼들 정리 해라"(명칭·호버 설명) / "uipro cli 불러서 디자인 전수 조사 시켜" / "끝까지 다 적용 해" / "프로젝트 전수 조사 해봐" / "남은 항목 다 정리 해" | 산식 토글·툴바, 자동 리로드, 디자인 감사 적용, CI·문서 정리 |

### 3.1 반복되는 개발자 작업 스타일

- **묻지 말고 끝까지**: "다 구현하고 깃 후 커밋", "알아서 추천 값으로 처리해 묻지말고", "끝까지 다 적용 해" — 모호한 분기는 최선의 기본값으로 결정하고 근거를 남기는 것을 선호.
- **자율 조사 → 문서화 → 구현**: 벤치마킹 리포트·전수 조사·디자인 감사를 먼저 문서로 남기게 하고, 이어서 전 항목을 구현. 조사 단계는 읽기 전용·원문 파일 분할 저장을 강제.
- **워크플로 게이트 중심**: PR 통합은 그룹 검토 → 순서표 → 통합 브랜치 → 공통 검증 4종 → auto-merge. "컴퓨터 종료해" 같은 일상 명령을 제외하면 거의 모든 작업이 PR/커밋 단위로 격리됨.
- **디자인 기준의 반복 교정**: 초기 미니멀 라이트 허브 → 금융 원장(Ramp) → Stitch → Halftone → OLED 다크 퀀트 터미널. "디자인적 개선 방안", "이 개판 난 버튼들", "uipro 전수 조사"처럼 시각 품질을 코드 품질과 동급으로 취급.
- **한국어 커밋·PR**: Conventional Commits 본문은 한국어. 커밋 메시지에 이슈 번호·PR 번호를 남겨 추적.

---

## 4. 가성비 산식의 변천 (기획 의도의 핵심)

| 시기 | 산식·기준 | 도입 커밋 | 의도 |
| --- | --- | --- | --- |
| 12-19 | 1M 토큰 단가 기반 Cost per Task → `ValueRate Score = intelligence^1.8 / log10(costPerTask·10000 + 10)` | `54a5cb7`~`01debec` | "단순 토큰 단가가 아니라 작업 1회당 가성비" |
| 12-20 | Epoch AI·카탈로그 동기화 연동, 비용·성능 종합 점수 | `0cfc33d` | 외부 벤치마크 기반 신뢰도 확보 |
| 12-30 | AA Intelligence Index 점수 × OpenRouter 공급 단가(1억 입력·캐시 98%·1:100), 추론 Effort별 비용 | `482bce9`, `e7bd1ca`, `a40cf0e` | 시장 실거래가·공식 지능 지수로 기준 통일 |
| 12-31 | `Score² / √Cost` → **`Score³ / (√Cost · Time^0.25)`** (기본), 토글로 두 산식 전환 | `0f5eb3e`, `0ba8dbe`, `5c3ab2e`, `9444d06` | "지능이 높을수록 가중" + "작업 시간이 짧을수록 가중". 두 관점을 사용자가 선택 |
| 12-31 | AA Intelligence Index 단일 기준, 작업당 비용은 AA 실측·소요시간 반영 | `5c3ab2e` | 벤치마크 출처 혼선 제거 |

부가 기준:

- `1억 토큰 입력 · 캐시 97% · 입력:출력 100:1`을 기준 워크로드로 고정해 모델 간 비교 가능성을 확보.
- 오프피크(Off-Peak) 단가가 적용될 때 배치 할인을 **중복 적용하지 않음**.
- 지능 점수·단가가 `null`인 모델은 기본 순위에서 숨기고, "미공개 모델 포함" 토글로만 노출.
- 파레토 최적 판정으로 "더 싸고 더 똑똑한 모델이 없는" 후보를 표시.

---

## 5. 디자인 기획 의도

| 시기 | 테마/문서 | 특징 |
| --- | --- | --- |
| 12-10 | 라이트 미니멀 서비스 허브 (Attio·Linear·folk·Contra 스타일) | `#F7F8FA`, 2열 카드 그리드, 필 필터 |
| 12-19~20 | Ramp-Inspired Institutional Ledger | `#FDFDFC`·`#F3F1EE`·`#1A1919`·`#E4F222`, Plus Jakarta Sans + JetBrains Mono `tnum`, `<dialog>` 드로어 |
| 12-20~21 | 시트러스 사인 → Stitch 리디자인 → Halftone Tide | Stitch 디자인 시스템 기반 전면 재구성, 토큰화 |
| 12-30~31 | **Precision Slate & Emerald Terminal** (`design-system/valuerate-ai/MASTER.md`) | OLED 다크 우선(`#020617`) + 스위스 라이트, 에메랄드/스카이 시맨틱 토큰, self-host WOFF2, 해시 CSP |

불변 원칙:

- 데이터 테이블 중심, 상태·액션에만 제한적 accent.
- WCAG 2.2 AA 4.5:1 대비, 터치 타깃 최소 24px(모바일 44px), 12px 타입 하한, reduced-motion, 키보드 포커스.
- 인라인 스크립트/네이티브 `title` 지양, 접근 가능한 툴팁·라이브 리전 사용.
- 외부 CDN 폰트·아이콘 금지(폰트 self-host), Cloudflare 엣지 주입 스크립트만 CSP 플랫폼 예외로 문서화.

---

## 6. 데이터 기획 의도

1. **1차 공식 출처 전용**(`FIRST_PARTY_DOMAINS`, `BLOCKED_SECOND_PARTY_DOMAINS`): 2차 블로그·커뮤니티·카탈로그 인용은 배제, 제조사·공식 문서·공식 API만 허용.
2. **모든 레코드에 `sourceUrls[]`·`lastVerifiedAt` 필수**, 문서에서 확인되지 않은 수치는 `null` → UI `미공개`.
3. **4단계 단가 출처 등급**: `first-party-doc` · `multi-catalog` · `single-catalog` · `static-seed`. 현재 58개 모델 중 대부분(47개)이 `single-catalog`이며, 1차 문서·복수 카탈로그로 승격하는 작업이 지속 과제.
4. **증거 인용 바인딩**: LLM이 추출한 가격·수치는 원문 인용문과 함께 검증되어야 하며, 불일치 시 fail-closed. 재시도 상한(`unverified-quote-retries.json`)과 negative caching으로 무한 재시도 방지.
5. **이상치 격리**: 가격 50% 급변, 전체 30% 동시 변경, 단종 전환 등은 자동 커밋 대신 `[ANOMALY]` PR로 격리하고 사람이 검토.
6. **공개 정정 로그**(`data/corrections.json`, `/corrections`)와 **가격 이력**(`history.json`)으로 변경 투명성 제공.
7. **구독 요금제 원장**: 월간/연간 환산액, 쿼터 유형(`rolling-window`·`credits`·`fast-slow-pool`…), 초과 정책, 쿼터 창(`quotaWindows`), 무료 티어 연간가 가드.
8. **작업 프리셋 7종**: `coding`(에이전트 코딩)·`summarize`·`reasoning`·`chat`·`audio-transcription`·`image-generation`·`video-generation`. 텍스트 프리셋은 텍스트 모달리티만 노출.

---

## 7. 자동화·운영 기획 의도

- **매시간 동기화**(`daily-sync.yml`, `0 * * * *`): Tier 1 공식 API/문서 → Tier 2 LLM 구조화 추출 → 게이트·격리 → 리뷰 PR 또는 자동 커밋.
- **일일 가격 동기화**(`sync-pricing.yml`): OpenRouter 공급 단가·카탈로그 갱신.
- **주간 감사**(`weekly-audit.yml`): 공식 문서 대조 감사, 증거 기반 수정.
- **PR 검증**(`pr-check.yml`): `validate:data`·`check`·테스트(4샤드)·`build`·성능 예산. 데이터 회귀 가드(가격 필드 `null` 초기화, 큐레이션 요약 덮어쓰기, `-batch` 중복 행 등) 포함.
- **자동 머지**(`auto-merge.yml`): 검증 통과한 non-draft PR을 squash merge. 일일 동기화봇도 직접 push 대신 임시 브랜치 PR → 자동 머지(#185).
- **배포**(`deploy-cloudflare.yml`): `main` push·수동 실행 시 검증 후 Cloudflare Pages `valuerate-ai` 배포, `deployments: write`.
- **패키지 배포**(`publish-packages.yml`): `v*` 태그·수동 실행 시 `@value-rate/core`·`sdk`·`mcp` npm 배포(토큰 없으면 skip).
- **CI 원칙**: 시크릿은 GitHub Secrets/Variables, Cloudflare·GitHub Actions 기본(전역 `deploy-defaults.md`), 외부 콘솔 창 금지, Windows 테스트는 lock·EPERM 재시도·`--test-concurrency=1` 가이드.

---

## 8. 모노레포·패키지 의도

| 패키지 | 역할 | 의도 |
| --- | --- | --- |
| `apps/web` | Astro 7 정적 사이트 + React Islands | 사람이 보는 리더보드·플랜·계산기·비교·브리핑·API 피드 |
| `packages/pricing-core` | 순수 TS 계산 엔진(`cost`·`router`·`pareto`·`plans`·`breakeven`·`urlState`) | 웹·SDK·MCP·테스트가 **같은 계산식**을 공유해 드리프트 방지 |
| `packages/core` | 도메인 엔진 진입점 | `pricing-core` re-export |
| `packages/sdk` | zero-dependency SDK·CLI(`value-rate`) | 외부 개발자가 스냅샷·브레이크이븐·드리프트를 스크립트로 사용 |
| `packages/mcp` | zero-dependency MCP 서버(`value-rate-mcp`) | LLM 에이전트가 실시간 가격·요금제를 도구로 조회 |
| `shared/` | Zod 스키마·타입·단가·최적화·안전 fetch·증거 검증 등 | 앱/스크립트/SDK 공통 단일 진실 공급원 |

패키지 분리와 "계산식 단일화"는 12-22 통합 검토에서 반복된 **중복 구현·드리프트 제거** 의도(`pricing-core` vs 웹 계산기, `shared/types`↔schema 정합성 #175)의 연장입니다.

---

## 9. 미완료 의도 / 잔여 과제

대화·커밋·전수 조사(12-31)에서 확인된 열린 항목:

1. **이상치 PR #195 보류**: 가격 검증·테스트 갱신 판단이 필요해 사용자 선택 대기(전부 반려 / `deepseek-v4.1-flash` 인하 1건만 반영 / 유지).
2. **단가 출처 등급 편중**: 58개 모델 중 47개가 `single-catalog` — 1차 문서·복수 카탈로그 승격 여지.
3. **README·AGENTS 문서 드리프트**: 12-26 문서가 12-30 모노레포 경로 변경(`src/` → `apps/web/src/`)과 신규 패키지·명령을 반영하지 못함. (README는 이번 작업에서 정리, AGENTS.md는 기준 커밋 `36a130c`로 남아 있음)
4. **Cloudflare 엣지 CSP 예외**: 요청별 주입 스크립트(`window.__CF$cv$params`)는 정적 해시 불가 — 플랫폼 예외로 문서화만 된 상태.
5. **가격 정책 확장 여지**: 시점별 가격(`effectiveFrom`, 예: Gemini 3.8 Flash 2027-01-01 인상), 피크/오프피크 이중 요금제 표현은 `offPeakPricing`으로 일부 해결됐으나 지속 관리 필요.
6. **`reports/` 로컬 산출물**: 감사·크롤 리포트가 저장소에 남아 있으나 자동 생성물 관리 정책은 정리 여지.

---

## 10. 문서 체계 의도

| 문서 | 역할 |
| --- | --- |
| `README.md` | 외부·신규 기여자용 진입점: 기능·스택·설치·명령·구조·데이터 현황·배포 |
| `AGENTS.md` | 에이전트용 프로젝트 지도: 디렉터리·진입점·명령·금지 구역·규칙 |
| `docs/PLANNING.md` | **(본 문서)** 기획 의도·의사결정·산식 변천 |
| `docs/benchmark-report/` | 12-26 벤치마킹 조사 원문(As-Is, 후보, 심층 분석, 최종 검토) |
| `design-system/valuerate-ai/MASTER.md` | 디자인 토큰·타이포·컴포넌트·접근성·CSP 요약(SoT는 `global.css`) |
| `reports/value-rate-ai_step*_report.md` | 12-20 감사 단계별 리포트 |
| `data/changelog.json` | 공개 변경 이력 |

---

*분석 범위: 로컬 OpenCode 세션 DB의 `value-rate-ai` 25세션(사용자 메시지 103건) + `ai-plan-pick` 8세션, pi 서브에이전트 세션 6개, T3 Code 스레드 작업 로그, Git 363커밋(`c174a27`~`dd52db5`), 벤치마킹 리포트 7건, 현재 코드·데이터 실사.*
