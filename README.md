# ValueRate AI
Last updated: 2026-12-26

AI 모델의 **작업 1회당 가성비(Cost per Task)**와 **구독 요금제**를
**1차 공식 출처(1st-Party)만**으로 비교·탐색하고, 신규 모델 편입·가격 갱신·단종·요금제 변동까지
자동화하는 정적 웹 디렉토리입니다.

핵심 기능:

- 작업 프리셋별 AI 모델 작업당 가성비·리더보드와 최대 4개 모델·플랜 나란히 비교
- 구독 요금제 원장과 구독 vs API 손익분기 계산기
- 제조사 공식 단가 중심 모델 카탈로그 및 Off-Peak·배치 할인 표기
- 1차 공식 출처만 수집하고 문서 미확인 수치는 `null`/`미공개`로 처리
- 매시간 동기화·주간 감사·자동 브리핑과 이상치 격리 PR, machine-readable `/api/v1/*.json` 피드 및 zero-dependency `@value-rate/sdk` CLI

## 기술 스택

| 영역 | 구성 |
|---|---|
| 프론트엔드 | Astro 7 정적 사이트 + React Islands + Tailwind CSS 4 |
| 언어·검증 | TypeScript + Zod 4 (`shared/schema.ts`) |
| 수집·검증 | Node.js 내장 fetch + `@google/genai` Structured Output(선택) |
| 자동 운영·배포 | GitHub Actions + Dependabot + Cloudflare Pages |

## 준비 및 설치

- Node.js 22(GitHub Actions 기준), npm
- `npm install`
- 선택 환경 변수(실제 값 없음): `GEMINI_API_KEY`, `GEMINI_MODELS_MID`, `GEMINI_MODELS_FL`, `ARTIFICIAL_ANALYSIS_API_KEY`
- Cloudflare Pages 배포용 GitHub Secret/Var: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`

`GEMINI_API_KEY` 없이 변경 데이터가 있으면 동기화가 fail-closed로 리뷰 전환되므로 dry-run으로 먼저 확인하세요.

## 명령어

```bash
npm install
npm run dev              # 개발 서버
npm run validate:data    # Zod 스키마 + 참조 무결성 검증
npm run check            # tsc --noEmit
npm run check:tokens     # 디자인 토큰 검사
npm test                 # 단위 테스트
npm run build            # 정적 빌드(dist/)
npm run sync:dry-run     # 네트워크 수집 dry-run
npm run audit            # 주간 감사 리포트
npm run audit:fix        # 실측 정정 적용
npm run build:sdk        # @value-rate/sdk 빌드
```

`npm test`는 `astro sync && tsx --test tests/*.test.ts`이며, `dist/`가 없으면 일부 산출물 검사를 skip합니다.

## 프로젝트 구조

- `data/` — `models.json`, `plans.json`, `briefings.json`, `task-presets.json` 등 JSON 데이터셋
- `shared/` — 스키마·단가·최적화·안전 fetch 등 공유 모듈
- `src/` — Astro 페이지·Islands·API(`/api/v1/*.json`)
- `scripts/` — 동기화·감사·검증·빌드 통합 스크립트
- `packages/sdk` — zero-dependency SDK/CLI 워크스페이스
- `packages/core` — 공유 도메인 엔진 진입점 (`@value-rate/core`)
- `packages/mcp` — zero-dependency MCP 서버 (`@value-rate/mcp`)
- `.github/workflows/` — CI/CD 워크플로우

데이터 현황(검증 기준):

<!-- BEGIN GENERATED: DATASET_STATS -->
| 데이터 | 수 | 비고 |
|---|---:|---|
| 모델 | 54 | 활성 52 · 주의 2 · 단종 0 |
| 구독 플랜 | 19 | 무료 4 · 구조화 쿼터 창 보유 4 |
| 작업 프리셋 | 7 | coding, summarize, reasoning, chat, audio-transcription, image-generation, video-generation |
| 브리핑 | 12 | 최신 2026-12-23 |
| 공개 정정 | 0 | 미해결 0 |
| 단가 출처 | 1차 문서 22 · 복수 카탈로그 15 · 단일 카탈로그 9 · 정적 시드 8 | 전체 54 |
| 신모델 반영 리드타임 중앙값 | 155.2시간 | firstSeenAt 기록 모델 기준 |
<!-- END GENERATED: DATASET_STATS -->

## 배포

`main` push 시 `.github/workflows/deploy-cloudflare.yml`이 검증·테스트·빌드 후 Cloudflare Pages 프로젝트 `valuerate-ai`(`main`)에 배포합니다. 일일 동기화 봇 커밋은 `workflow_dispatch`로 이 배포를 명시 트리거합니다.

- 배포 URL: https://valuerate-ai.yunyun.page
- 레거시 경로 `/hubs`, `/hubs/*`는 `public/_redirects`에서 `/plans` 301 리다이렉트합니다.
