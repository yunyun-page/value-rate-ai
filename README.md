# ValueRate AI

AI 모델의 **작업 1회당 가성비(Cost per Task)**와 **구독 요금제**를
**1차 공식 출처(1st-Party)만**으로 비교·탐색하고, 신규 모델 편입·가격 갱신·단종 정리·요금제 변동까지
자동화하는 정적 웹 디렉토리입니다.

- 2차 블로그·리뷰·커뮤니티 글은 수집 대상에서 완전히 배제합니다.
- 모든 플랜·모델 레코드는 `sourceUrls[]`(비어 있지 않은 1차 공식 URL)와 `lastVerifiedAt`을 필수로 가집니다.
- 문서에서 확인되지 않은 수치는 추측하지 않고 `null`로 처리하며 UI에는 `미공개`로 표기합니다.

## 기술 스택

| 영역 | 구성 |
|---|---|
| 프론트엔드 | Astro 5 (정적 사이트) + React Islands + Tailwind CSS 4 |
| 공유 스키마·검증 | TypeScript + Zod (`shared/schema.ts` 단일 스키마) |
| 수집·검증 | Node.js + 내장 `fetch` (Epoch AI·`models.dev`·OpenRouter·공식 문서) + `@google/genai` Structured Output (선택적 Tier 2) |
| 자동 운영·배포 | GitHub Actions (일일 동기화 + 주간 감사) + Dependabot + Cloudflare Pages |

## 화면

| 경로 | 내용 |
|---|---|
| `/` | 작업별 모델 — 작업 프리셋 필 + 작업당 가성비 모델 리더보드, 티어별 대표 플랜, 계산기 미리보기, 최근 브리핑 |
| `/plans` | 구독 요금제 원장 — KPI 바, 필 필터 탭, 가격대 필터, 상세 드로어(요금 원장·한도·초과 정책·포함 모델·출처) |
| `/models` | AI 모델 카탈로그 — 제조사 공식 단가(입력·캐시·출력) + 작업 프리셋 기준 작업당 비용 + 제공 플랜 배지 |
| `/calculator` | 구독 vs API 손익분기 계산기 — 프리셋·하루 작업 횟수 기준 월간 API 예상액 vs 플랜 월정액, 손익분기점 |
| `/compare` | 나란히 비교 — 최대 4개 구독 플랜·모델 비교표 |
| `/briefings` | 자동 브리핑 로그 — 가격 인하·신규 모델·구독료 변동·한도 변경·종료 공지 |

## 로컬 실행

```bash
npm install
npm run dev            # 개발 서버
npm run validate:data  # Zod 스키마 + 참조 무결성 검증
npm test               # 단위 테스트
npm run build          # 정적 빌드 (dist/)
```

## 자동 운영 파이프라인

### 정기 동기화 — `.github/workflows/daily-sync.yml` (매시간 정각)

`scripts/sync.ts` 실행 순서:

1. **Tier 1 (5중 구조화 카탈로그 + Epoch AI + Artificial Analysis)** — `models.dev` · `OpenRouter` · `LiteLLM` · `Vercel AI Gateway` · `pydantic/genai-prices` 교차 수집으로 신규 1차 모델 자동 편입, 1차 단가 갱신, `batchDiscountPercent`·`longContextThreshold` 보강, 출처 간 단가 충돌 감지
2. **해시 기반 변경 감지 (`data/source-fingerprints.json`)** — 공식 가격 문서 및 구독 요금제 페이지의 `ETag`·`Last-Modified`·본문 SHA-256 해시를 비교해 **변경 없는 페이지는 AI 호출 0회**로 스킵
3. **Gemini FL급 / 미들급 역할 분담 (`scripts/gemini-client.ts`)**
   - **FL급** (`gemini-3.5-flash-lite`, 15 RPM / 500 RPD / 250k TPM): 변경된 공식 문서 1차 추출, 신규/템플릿 모델 한국어 요약·특징 보강
   - **미들급 폴백 체인** (`gemini-4-hydrogen` → `gemini-helium` → `gemini-3.8-flash` → `gemini-3.6-flash`, 각 5 RPM / 20 RPD / 250k TPM): 한도 초과 시 즉시 다음 모델 폴백, FL 추출 실패 재시도, 변경분 **최종 검수**(`approved=false` 시 리뷰 PR 전환)
   - 한도 이외 오류는 10초 간격 최대 3회 재시도
4. **브리핑 자동 발행 · 실패 격리 · 이상치 가드** — 신규 모델/단가 변동 브리핑 자동 발행, 변경 없으면 커밋·배포 생략, 급변·검수 보류 시 PR 생성

로컬 확인:

```bash
npm run sync:dry-run       # 실제 네트워크로 수집하되 데이터는 쓰지 않음
npx tsx scripts/sync.ts --dry-run --offline   # 네트워크 없이 게이트 로직만 검증
```

### 주간 실측 감사 — `.github/workflows/weekly-audit.yml` (매주 월요일 02:00 UTC)

`scripts/audit.ts`가 전 모델의 가격·컨텍스트·최대출력을 제조사 공식 가격 문서와 일괄 대조해
실측과 다른 값만 자동 정정하고 PR로 올립니다(1클릭 병합 = 승인). 문서에서 찾지 못한 모델은
자동 수정하지 않고 `reports/audit-report.json`에만 남습니다. 인용 검증 없이는 값을 인정하지 않습니다.

```bash
npm run audit        # 리포트만
npm run audit:fix    # 실측 정정까지 적용
```

## 데이터

| 파일 | 스키마 |
|---|---|
| `data/plans.json` | `PlansDatasetSchema` |
| `data/models.json` | `ModelsDatasetSchema` |
| `data/briefings.json` | `BriefingsDatasetSchema` |
| `data/task-presets.json` | `TaskPresetsDatasetSchema` (5종 기본 프리셋) |

초기 시드: OpenAI ChatGPT(Free/Go/Plus/Pro 100/200/500), Anthropic Claude(Free/Pro/Max/Ultra),
GitHub Copilot(Free/Pro/Pro+/Max), xAI Grok(Free/Plus/Premium/Super/Ultra) 요금제 원장과
제조사 공식 단가 기준 모델 카탈로그.

## 배포 (GitHub Actions → Cloudflare Pages)

`main`에 push하면 `.github/workflows/deploy-cloudflare.yml`이
검증(`validate:data`)·테스트·빌드 후 Cloudflare Pages 프로젝트 `valuerate-ai`에 배포합니다.
일일 동기화 봇 커밋도 `workflow_dispatch`로 이 배포를 명시 트리거합니다.

```bash
npm run build
npx wrangler pages deploy dist --project-name=valuerate-ai --branch=main
```

- 배포 URL: https://valuerate-ai.yunyun.page
- 레거시 경로 `/hubs`, `/hubs/*`는 `public/_redirects`에서 `/plans` 301 리다이렉트합니다.

## 환경변수 (선택)

| 변수 | 용도 |
|---|---|
| `ARTIFICIAL_ANALYSIS_API_KEY` | Artificial Analysis 공식 Data API 동기화 활성화 |
| `GEMINI_API_KEY` (또는 `GOOGLE_GENERATIVE_AI_API_KEY`) | FL/미들급 Gemini 추출·요약·최종 검수 및 주간 감사 활성화 |
| `GEMINI_MODELS_MID` | 미들급 폴백 체인 오버라이드 (기본 `gemini-4-hydrogen,gemini-helium,gemini-3.8-flash,gemini-3.6-flash`) |
| `GEMINI_MODELS_FL` | FL급 모델 오버라이드 (기본 `gemini-3.5-flash-lite`) |
