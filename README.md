# AI Automation HQ

<img src="docs/assets/icon.webp" width="96" alt="AI Automation HQ 아이콘" />

**여러 GitHub 저장소와 자동화 작업을 한곳에서 감시·운영하고, 매일 오전 8시(한국 시간) 카카오톡 ‘나와의 채팅’으로 운영 보고서를 보내는 개인용 관제 시스템.**

유튜브 쇼츠(StrangeRecords), 인스타그램 카드(FactBokAI), 반도체·청약·고정비·날씨 브리핑(CHIPLY·SubscriptionRadar·FixedCost·JARVIS)과 이를 카톡 1건으로 묶는 아침 브리핑 허브(MorningBrief), 블로그(TechLog·GitHub Pages), GitHub 프로필, 포트폴리오(DevVibe), Git 백업(CloudRepo), Threads 이슈 콘텐츠(IssueFlow), 강아지 AI 영상 TikTok 게시(ImJR) 등 기존 프로젝트를 **수정하지 않고** GitHub API·Webhook·Heartbeat 계약으로 연결한다.

> 현재 상태(2026-12-29): **운영 중** — https://automatehq.dlacoaud96.workers.dev
> 프로젝트 15개를 감시하고 모두 정상, 열린 장애 없음(12-29 오전). 정기 보고서는 매일 **08:00 KST**.
> 다음 작업은 바로 아래 **“다음 세션에서 이어서 하기”** 부터.
>
> **2.0(2026-11-30) — AI Operations 추가**: 이상 징후 사전 감지 · AI 장애 분석 Copilot · 복구 Runbook · 프로젝트 건강 점수 · 통합 연동/만료 관리 · 다크 테마 · 이 기기에서 로그인 유지. **운영 배포 완료(2026-11-30 12:52 KST, 버전 `3f8b4062`, 원격 D1 migration 0002 적용)** → 아래 ‘2.0 운영 반영’의 3·4번(로그인 유지로 1회 로그인, GitHub 연결 테스트)만 남음.

> **3.2(2026-12-07) — 전체 UI/UX 개편**: 레퍼런스 대시보드 스타일(라벤더·블루 빛번짐 바탕, 둥근 흰 카드, 알약형 메뉴·칩)로 모든 화면을 다시 그렸고, 화면 문구를 한국어로 정리했다. 상단 메뉴 + 섹션 하위 탭, `Ctrl+K` 커맨드 팔레트, 상세를 옆에서 보는 Inspector, 기간·필터 URL 유지, 라우트 지연 로딩(첫 화면 JS 1.1MB → 224KB). Worker API·D1·스케줄러·인증 정책은 바꾸지 않았다.

## 다음 세션에서 이어서 하기

### 0. 작업 환경: 집 macOS + 외부 Windows 병행(2026-11-16~)

코드·스크립트는 OS 공통(`scripts/*.mjs`는 `win32`일 때만 `npx.cmd` 사용, `.gitattributes`로 LF 고정). 맥에서 `npm install` 후 typecheck·lint·테스트 71개 통과 확인. 코드는 Git(push/pull)으로만 주고받는다.

운영 비밀 값(GitHub PAT·카카오 토큰·Routine 토큰 등)은 **Cloudflare Secret과 D1(암호화)에 있어서 PC 간에 옮길 필요가 없다.** 기기마다 따로 하는 것:

| 항목 | 기기마다? | 방법 |
|---|---|---|
| Wrangler 로그인 | 각자 1회 | `npx wrangler login`(브라우저 OAuth). D1 조회·배포·secret 등록에 필요 |
| GitHub CLI(선택) | 각자 1회 | `gh auth login`. Actions 수동 실행·로그·PR용 |
| `.dev.vars.demo` | 자동 생성 | `npm run dev:demo` 첫 실행 시 생성 |
| `.dev.vars`(운영 모드 로컬 실행 시만) | 각자 | `.dev.vars.example` 참고. 평소엔 필요 없음 |
| 관리자 비밀번호 | 공유(파일 X) | 암호 관리자에 보관. 대시보드 로그인용 |
| Webhook secret(선택 작업 때만) | 공유(파일 X) | 암호 관리자에 보관하거나 Webhook 등록 시 새로 생성해 재등록 |

- `.secrets/` 파일 자체를 복사할 필요는 없다. 값은 암호 관리자로 관리하고 메신저·클라우드 공유 폴더에 두지 않는다.
- secret 등록은 `npx wrangler secret put NAME` 실행 후 프롬프트에 직접 붙여 넣는다. 셸 파이프는 끝에 개행이 붙을 수 있다.
- (선택) Playwright E2E — `npx playwright install chromium`.

### 0-1. 2.0 운영 반영(1·2번 완료 2026-11-30)

1. 원격 D1에 새 migration 적용(기존 테이블·데이터 변경 없음: 새 테이블 5개 + `admin_sessions.persistent` 컬럼 추가)

```bash
npx wrangler d1 migrations apply automatehq --remote
```

2. Worker 배포(`npm run deploy`는 빌드 → migration → 배포를 한 번에 한다)

```bash
npm run deploy
```

3. 대시보드에서 로그인 화면의 **‘이 기기에서 로그인 유지’**(기본 켬)로 한 번만 로그인 → 이후 90일, 쓸 때마다 연장되어 비밀번호를 다시 묻지 않는다. 비밀번호는 어디에도 저장하지 않는다.
4. 연동 관리 화면에서 GitHub ‘연결 테스트’를 한 번 눌러 토큰 만료일(응답 헤더)을 채운다. 안 나오면 만료일(2027-02-13)을 직접 입력.
5. 새 Secret·환경 변수는 없다. 기존 연동(GitHub·카카오·Routine) 설정도 바꿀 필요 없다.

### 1. 먼저 확인할 것(순서대로)

1. **스케줄러 알람 동작** — 2026-11-19부터 주 스케줄러는 Durable Object 알람(`SchedulerAlarm`, 10분 경계)이다. GitHub Actions 예약 실행은 4~9시간씩 밀려 백업으로만 둔다. 프로젝트의 `last_synced_at`이 10~40분 안쪽이면 정상이다(아래 첫 번째 조회).
2. **08:00 정기 보고서 수신** — 카카오톡 ‘나와의 채팅’ + 아래 DB 조회로 `daily_reports`의 `sent_at`이 **2026-11-19T23:00Z(11-20 08:00 KST) 직후**인지 확인한다. 2026-11-20이 알람 기준 첫 정시 발송일이다.
3. **동기화 최신 여부** — 스케줄러가 한 번 깨어날 때 동기화 전용 호출 4회 + 전체 tick 1회를 보내 최대 15개 프로젝트를 갱신한다(2026-12-22 GitHub 감시 13개에 맞춰 3회 → 4회). 모든 프로젝트의 `last_synced_at`이 같은 시각대인지 확인. 급하면 프로젝트 상세의 **연결 테스트** 버튼이 즉시 동기화한다.

```bash
npx wrangler d1 execute automatehq --remote --command "SELECT project_key, last_status, last_status_reason, last_synced_at FROM projects WHERE deleted_at IS NULL"
```

```bash
npx wrangler d1 execute automatehq --remote --command "SELECT report_date_local, status, sent_at, safe_error_message FROM daily_reports ORDER BY report_date_local DESC LIMIT 3"
```

### 2. 남은 작업(우선순위)

| # | 작업 | 메모 |
|---|---|---|
| 3.0 | ~~3.0-A Agent 운영 반영~~ **완료(2026-12-07)** | 원격 D1 migration 0003 적용 확인(`migrations list --remote`: 적용할 것 없음), 3.2 UI와 함께 `npm run deploy`로 배포(버전 `96bb4688`, 배포 전 D1 북마크 `00000ab9-00000000-0000513a-…`). `/api/health` 200·새 번들 응답 확인. **남은 확인: 운영에서 로그인 → AI 에이전트 메뉴 → “오늘 전체 프로젝트 상태를 확인해 줘” 실행(사용자)** |
| 0-1 | ~~아침 브리핑 허브(MorningBrief) 감시 등록~~ **완료(2026-12-08)** | 토큰 저장소 추가(11 → 12개) → Worker 배포(버전 `78de85d7`) → 운영 프로젝트 ID 15(07:12, 유예 150분, 높음) 연결 테스트 정상(비공개·워크플로 active·실행 7건 성공 수집). 기존 4개 기대 시각도 Worker 시작 시각(JARVIS 06:54·청약/고정비 06:55·CHIPLY 06:56)으로 변경. **남은 확인: 2026-12-09 아침 첫 정시 판정(허브 07:12 실행이 ‘정상’으로 잡히는지)** |
| 0 | **JARVIS 예약 실행 확인** | 2026-11-19 확인: 판정은 ‘정상’이지만 06:47·07:07·07:37 예약 실행이 하나도 시작되지 않았고, 10:07 수동 실행만 성공했다. JARVIS에 백업 cron 08:23·10:43이 추가됐으므로(`8145082`) 2026-11-20 아침 `schedule` 실행이 수집되는지 확인. Claude Routine 저장소 추가·첫 AUDIT 완료(비공개 저장소 접근·결과 회신 정상) |
| 0-2 | **아침 브리핑 자동 실행 확인(2026-12-13)** | 12-11·12 아침 카톡 미수신 원인(Worker `morning-dispatch` 토큰 누락)을 고쳤다. 12-13 아침 06:50 4개 서비스·07:02 MorningBrief `workflow_dispatch` 실행이 HQ에 수집되는지, GitHub 토큰 `morning-dispatch`가 ‘Last used’로 바뀌는지 확인. 아래 2026-12-12 작업 내역 참고 |
| 1 | ~~DevVibe Heartbeat 연결~~ → **완료(커밋 감시로 대체)** | 루틴이 매일 `[자동 갱신]` 커밋을 남기므로 HQ가 커밋으로 감시. 루틴 수정·secret 불필요(docs/GITHUB_SETUP.md “저장소 커밋 감시”) |
| 2 | ~~Routine 결과 회신 허용~~ **완료(2026-11-16)** | 루틴이 쓰는 claude.ai 클라우드 환경 `Default`의 네트워크 허용 도메인에 `automatehq.dlacoaud96.workers.dev` 추가(제한됨 모드 유지, 이 도메인 1개만). 다음 AUDIT 호출부터 HQ 콜백이 도착해 대시보드에 결과가 ‘완료’로 표시되는지 확인 필요. `Default` 환경은 다른 루틴(StrangeRecords·DevVibe·FactBokAI)도 쓰므로 이 도메인만 추가했다 |
| 2-1 | **기술 블로그 멈춘 run 취소** | 2026-11-19 확인: run 43744493969가 아직 queued다. 이후 배포 7회 성공·사이트 200이라 서비스 영향은 없고, GitHub Actions 화면에서 취소하면 정리된다. 당시 AUDIT 결과: run 43744493969 deploy 잡이 `actions/deploy-pages` ID 토큰 요청 시간 초과(일시적 외부 오류, 직전 7회 성공). 2026-11-16 12:44 HQ에서 실패 job 재실행 요청 → GitHub 201 수락, **12:55까지 GitHub 대기열(queued)**. 끝나면 HQ가 다음 동기화에서 반영한다. 계속 queued면 GitHub Actions 화면에서 확인·취소 후 다시 실행. 사이트는 이전 버전으로 정상 응답(200) |
| 2-2 | ~~운영 배포 필요~~ 완료 | `runs.ts` 수정(재실행 대기 중 실패 run의 오류 코드 유지) 2026-11-16 배포 완료(버전 50cee018) |
| 3 | StrangeRecords 오케스트레이터 루틴 — **보류(현재 불필요)** | 2026-11-16 확인: 루틴이 07:07에 `daily-shorts.yml`을 `workflow_dispatch`로 실행하고, HQ는 이 실행을 이미 수집·판정한다(이벤트로 거르지 않음). 루틴이 안 돌면 07:00+120분까지 실행이 없어 ‘미실행’으로 잡힌다. Heartbeat가 더해 줄 것은 **게시 결과(YouTube URL·게시 완료)** 정도이고, 루틴 환경이 workers.dev를 막고 있어 2번(허용 도메인)이 먼저다 |
| 4 | (선택) GitHub Webhook | 저장소별 Webhook 등록하면 10분 폴링 대신 즉시 반영. Secret은 `.secrets/github-webhook-secret.txt` |
| 4.0 | **4.0 게시 추적 운영 확인** | 배포 완료(2026-12-29, 버전 `2015a7a1`, migration 0004). ImJR·하루발견 수집 확인. **남은 확인: ① 12-30 아침 팩폭AI·IssueFlow·기묘한 기록이 쌓이는지 ② 기묘한 기록이 ‘실제 게시 확인’으로 바뀌는지(Cloudflare에서 YouTube 조회가 되는지 아직 모름) ③ 12-29 저녁 ImJR이 07:30 글을 게시로 기록하는지** |
| 5 | ~~(선택) 게시 상태 연동~~ **4.0으로 대체** | 각 저장소를 고치지 않고 이미 남기는 기록을 읽는다(docs/GITHUB_SETUP.md ‘게시 기록 읽기’) |

### 3. 운영 정보(값 자체는 저장소에 없음)

| 항목 | 값/위치 |
|---|---|
| 대시보드 | https://automatehq.dlacoaud96.workers.dev (관리자 비밀번호: 로컬 `.secrets/admin-password.txt`, Git 제외) |
| Cloudflare | Worker `automatehq`, D1 `automatehq`(APAC, id `a00e5b07-…`), 계정 Cron 5개 한도 사용 중 |
| Cloudflare Secrets | `ADMIN_PASSWORD_HASH` `HQ_ENCRYPTION_KEY` `GITHUB_WEBHOOK_SECRET` `KAKAO_REST_API_KEY` `KAKAO_CLIENT_SECRET` |
| 스케줄러 | 주: Durable Object 알람 `SchedulerAlarm`(10분 경계, `worker/src/scheduler/alarm.ts`). 백업: `.github/workflows/scheduler.yml`(실제 4~9시간 간격) → `POST /api/v1/scheduler/tick?phase=sync` ×3 + `/tick` ×1, GitHub OIDC 인증. 정기 보고서 08:00~22:00 KST 따라잡기 |
| 카카오 | Kakao Developers 앱 “AI Automation HQ” ID 1651324, 토큰 D1 암호화 저장, refresh 만료 2027-01-14(매일 발송되면 자동 연장) |
| GitHub 토큰 | Fine-grained “AI Automation HQ”, 저장소 12개(2026-11-18 JARVIS, 2026-12-08 MorningBrief 추가), Actions RW + Metadata R, **2027-02-13 만료** |
| Claude Routine | “AI Automation HQ 읽기 전용 점검” `trig_017vutgzRs5qAiUeLkLtTMYu`, API 트리거, 저장소 11개(2026-11-18 JARVIS 추가), HQ 등록명 “데일리”(audit) |
| 프로젝트 등록 | `node scripts/seed-presets.mjs > .wrangler/presets.sql` → `npx wrangler d1 execute automatehq --remote --file .wrangler/presets.sql` (있는 key는 건너뜀) |
| 배포 | `npm run deploy` 또는 `npx vite build` → `npx wrangler deploy` |

### 4. 주의 사항

- **secret 등록은 셸 파이프로 하지 않는다**(Windows PowerShell은 CRLF, macOS `echo`는 LF가 붙어 KOE101 발생 사례). 직접 프롬프트에 붙여 넣거나 Node `spawnSync(..., { input: value.trim() })`.
- 기존 프로젝트 저장소와 기존 claude.ai 루틴은 사용자 확인 없이 수정하지 않는다.
- 토큰·시크릿 값은 채팅·로그·README에 남기지 않는다. 브라우저에서 생성된 토큰은 사용자가 직접 복사해 HQ에 입력한다.

## 주요 기능

| 영역 | 내용 |
|---|---|
| 관제 대시보드 | 상태 분포 막대, 24시간 실행/실패 + 14일 스파크라인, 14일 실행 결과 누적 막대, 프로젝트별 14일 실행 스트립, 미해결 장애, 실행 타임라인, 다음 예정 작업, 오늘 08:00 보고서 상태 |
| 프로젝트 관리 | 등록·수정·비활성·soft delete, 기존 저장소 등록 제안, 기대 일정(매일·평일·요일·N시간·비정기)·유예 시간·중요도, 연결 테스트(워크플로 비활성/삭제 감지), Heartbeat 키 발급·재발급·폐기, 유지보수 허용 범위 |
| GitHub | Fine-grained PAT(암호화 저장), Actions 실행 폴링, `workflow_run` Webhook(HMAC·중복 차단), 401/403/404/rate limit 분류, **승인 기반 실패 job 재실행**(확인 문구·idempotency·직전 상태 재확인) |
| Heartbeat | `start/complete/fail/events` 서명 API(HMAC + timestamp + nonce), Node·Python 예제 |
| 게시 추적(4.0) | 저장소가 남긴 기록(ImJR·하루발견·팩폭AI·IssueFlow·기묘한 기록)과 Heartbeat로 예약→게시→실패·보류를 추적. 파이프라인 성공과 게시를 분리하고 “게시 완료 보고됨” vs “실제 게시 확인”(HQ가 플랫폼에서 직접 찾음, 현재 YouTube만) 구분. 확인하지 못하면 이유 표시 |
| 판정·장애 | NORMAL/FAILED/ATTENTION/UNKNOWN, 예정일·유예·기준선 반영 미실행 탐지, 수집 실패 구분, fingerprint 묶음·자동 복구, 즉시 알림 쿨다운 |
| 카카오톡 | OAuth(state), 토큰 암호화·자동 갱신·회전, 재연결 필요 감지, 테스트 메시지, **08:00 KST 정기 보고서**(날짜별 1회, 22:00까지 지연 복구, 3회 재시도), 장애 즉시 알림 |
| AI 유지보수 | Claude Code Routine fire 어댑터(공식 계약), AUDIT/PROPOSE/DRAFT_PR 정책, 결과 회신(작업별 토큰), 테스트 미통과 PR은 “검토 필요”, 미연결 시 규칙 기반 점검 |
| 비용·사용량 | GitHub Actions 실행 시간 막대 차트, ACTUAL/ESTIMATED/MANUAL/UNAVAILABLE 구분, 수동 기록 |
| 보안 | 관리자 로그인(PBKDF2)·세션 쿠키·CSRF·호출 제한·AES-GCM·마스킹·감사 로그·보안 헤더 |
| **이상 징후(2.0)** | 실행 시간 급증·증가 추세, 반복 실패·실패율 급증, 예약 지연·누락 반복, 게시 미확인·미확정·URL 없음·소요 증가, Heartbeat 지연·완료 미수신, 성공했지만 일부 실패 반복(2026-12-29)을 규칙 기반(중앙값·P95·MAD·표본 하한)으로 30분마다 감지. 기준 데이터 부족·수집 지연 구분, fingerprint로 중복 방지, 심각만 장애로 등록 |
| **AI 장애 분석(2.0)** | 장애별 데이터 수집(실행·실패 job/step·커밋·유사 장애·게시·이력, 마스킹) → 규칙 기반 FACT/HYPOTHESIS/UNKNOWN 분석(항상) → Claude Routine 상세 분석(기존 fire·회신 계약 재사용). 회신 도착 전에는 ‘AI 완료’로 표시하지 않음, 이력 보존·비교 |
| **복구 Runbook(2.0)** | 장애 유형별 11개 조치(LOW 점검·MEDIUM 재실행·HIGH 계획만), 사전 정의 Action Type만 실행, 승인 모달·idempotency·직전 상태 재검증, 실행 후 다음 동기화로 복구 성공/실패/미확인 검증, 감사 로그 |
| **건강 점수(2.0)** | 성공률 30·예약 준수 25·결과물 완료 25·반복 장애 10·연동 신선도 10. 데이터 없는 항목은 평가 불가로 빼고 정규화, 7/14/30일, 하루 스냅샷·변화량 |
| **연동 관리(2.0)** | GitHub(만료일 헤더 자동 확인·직접 입력·호출 한도·저장소 접근)·카카오(토큰 만료·갱신·발송)·Routine(호출·회신 대기)·Heartbeat·Webhook 상태, 30/14/7/3/1일 만료 단계 |
| **AI Agent(3.0-A)** | 자연어 명령 → 규칙 기반 해석(무료) → 코드 등록 Skill 계획 미리보기 → 위험 등급(A0~A4)별 즉시 실행/승인 후 실행 → 기존 기록으로 검증(요청 수락 ≠ 완료). 승인은 Step·파라미터 해시 단위·24시간 만료·실행 직전 재검증, 같은 외부 조치 하루 1회, 미연결 요청(제작·게시·메일·일정·예약·브라우저)은 이유와 함께 표시. 프로젝트 기억(선호·규칙·운영 사실·제안 인사이트, 비밀 값 거부). D1 호출당 쿼리 50개 안에서 나눠 처리(요청·`:10/:40` tick) |
| **디자인(3.0)** | 점 격자 캔버스·모노 라벨·경로 표시, 오늘 상태를 한 문장으로 보여 주는 대시보드 히어로, 헤어라인 지표 띠, 상태 점 칩, 검은 주 버튼, 그룹 사이드바, Agent·실행 이력·장애·게시 화면에 차트(누적 막대·분포 막대·가로 막대·스파크라인) |
| **대시보드(2.0)** | AI Operations KPI 8개 + AI Operations Summary·Anomaly Monitor·Recovery Center·Project Health·Integration Health, 다크 테마(OS 설정), 08:00 보고서에 운영 요약 1줄(200자 안에 들어갈 때만) |

## 기술 스택

React 19 · TypeScript(strict) · Vite 8 · Tailwind CSS 4 · TanStack Query · React Router · Recharts · Pretendard
Cloudflare Workers · Hono · D1(SQLite) · Cron Triggers · Static Assets · Zod
Vitest · React Testing Library · Playwright · ESLint · Prettier · Wrangler

```text
src/            React 대시보드 (pages, components, charts)
worker/src/     Worker API: routes · services(github, heartbeat, kakao, claude, monitoring, incidents, reporting, publications, maintenance, usage, anomaly, analysis, runbooks, health, integrations, ops) · security · scheduler
worker/migrations/  D1 스키마
shared/         공용 상수 · Zod 스키마 · 프로젝트 등록 제안
tests/          unit · integration(실제 migration + Node SQLite) · e2e(Playwright)
docs/           설계·설정·배포·운영 문서
scripts/        로컬 실행 · 샘플 데이터 · 비밀 값 생성 · Heartbeat CLI
```

## 빠른 시작(샘플 모드)

```bash
npm install
```

```bash
npm run dev:demo
```

http://localhost:5173 · 비밀번호 `demo` · 외부 API 호출 없음 · 운영 DB와 분리된 로컬 D1 사용

## 명령어

| 명령 | 설명 |
|---|---|
| `npm run dev:demo` | 샘플 모드(로컬 전용) |
| `npm run dev` | 운영 모드 로컬 실행(.dev.vars 필요) |
| `npm test` | 단위·통합·컴포넌트 테스트 |
| `npm run test:e2e` | Playwright E2E(샘플 데이터가 오래됐으면 먼저 `npm run demo:reset`) |
| `npm run typecheck` / `npm run lint` | 타입·린트 |
| `npm run secret:password` / `npm run secret:keygen` | 관리자 비밀번호 해시 / 암호화 키 생성 |
| `npm run deploy` | 빌드 → D1 migration(원격) → Worker 배포 |

## 문서

- [아키텍처](docs/ARCHITECTURE.md) · [로컬 실행](docs/SETUP.md) · [배포](docs/DEPLOYMENT.md) · [보안](docs/SECURITY.md) · [운영 Runbook](docs/RUNBOOK.md)
- [카카오 설정](docs/KAKAO_SETUP.md) · [GitHub 설정](docs/GITHUB_SETUP.md) · [Claude Routines](docs/CLAUDE_ROUTINES_SETUP.md) · [Heartbeat 연동](docs/HEARTBEAT_INTEGRATION.md)
- [공식 문서 확인 기록](docs/INTEGRATION_REFERENCES.md)
- 3.0-A: [Agent 아키텍처](docs/AGENT_ARCHITECTURE.md) · [Skill·위험 정책](docs/AGENT_SKILLS.md) · [Agent 운영](docs/AGENT_OPERATIONS.md)
- 2.0: [AI 장애 분석](docs/AI_ANALYSIS.md) · [이상 징후 감지](docs/ANOMALY_DETECTION.md) · [복구 Runbook](docs/RUNBOOK.md#복구-runbook-시스템20) · [건강 점수](docs/HEALTH_SCORE.md) · [연동 관리](docs/INTEGRATIONS.md)

## 메뉴(3.2)

상단 주 메뉴(드롭다운) + 섹션 하위 탭. 경로(React Router)는 이전과 같다.

| 섹션 | 화면 |
|---|---|
| 개요 | `/` 대시보드(히어로·핵심 지표 칩·실행 추이·프로젝트 상태·다음 작업·최근 활동·프로젝트·빠른 실행·상세 분석) |
| AI 에이전트 | `/agent` 명령·작업 · `/agent/memory` 프로젝트 기억 · `/agent/skills` 스킬·설정 |
| 프로젝트 | `/projects`(건강 점수 열) · `/projects/:id` |
| 운영 | 실행 이력 · 이상 징후 · 장애 관리(→ 장애 상세: AI 분석·Runbook) · 복구 Runbook · AI 유지보수 · 콘텐츠 게시 · 비용·사용량 · 알림 |
| 연동 | 연동 관리 · 연동 설정 |

단축키: `Ctrl/⌘+K` 검색·이동, `g` + 키 화면 이동, `?` 단축키 안내. 테마: 시스템 설정 / 라이트 / 다크(헤더 메뉴, 이 기기에 저장).

## 3.2 UI/UX 개편에서 바꾼 점(2026-12-07)

| 영역 | 내용 |
|---|---|
| 디자인 | 차가운 라이트 그레이 바탕 + 상단 라벤더·블루 빛번짐, 20px 둥근 흰 카드와 부드러운 그림자, 알약형 버튼·칩·기간 전환, 두 톤 헤드라인. 다크 모드는 딥 네이비. 모션 120~200ms, ‘동작 줄이기’ 설정이면 정지 |
| 개요 | 레퍼런스 레이아웃: 히어로(궤도 그래픽 + 실제 상태 알약) · 핵심 지표 칩 6개 · 실행 추이(24H/7D/14D/30D, URL 유지, 표 보기, 지점 클릭 → 그날 실행 이력) · 상태 도넛 · 다음 작업(반전 카드) · 최근 활동 · 프로젝트(스파크라인, 누르면 Inspector) · 빠른 실행 · 운영 모자이크(드래그로 구간 선택 → 실행 이력). 2026-12-15 차트 조작 4종 추가: 크로스헤어 동기화 · 이전 기간 비교 · 프로젝트 크로스 필터 · 급증 기준 왓이프(아래 작업 내역) |
| 탐색 | 상단 메뉴 + 하위 탭, 커맨드 팔레트(화면·프로젝트·동작·최근 명령), 헤더 동기화 상태(쿼리 캐시 기준, 추가 호출 없음), 알림 메뉴 |
| 운영 화면 | 장애·이상 징후: 검색·프로젝트·정렬 필터 + 미리보기 패널. Runbook·스킬: 목록 + 상세 패널. 유지보수: 단계 표시(요청→실행→결과 회신→검토)·모드 필터. 게시: 단계 필터 + 생성→업로드→게시 보고→플랫폼 검증 타임라인. 비용: 값 출처 구성(실제·추정·수동·확인 불가 분리). 알림: 상태·유형 필터. 연동: 상태 요약 줄 |
| 에이전트 | 명령 입력 추천(최근·예시), `Ctrl+Enter`, 계획 단계 펼치기, 작업 단계 레일, 승인 모달에 승인 대상·위험·만료 표시. 서버 계획·planHash·파라미터 해시 승인 규칙은 그대로 |
| 성능 | 개요·로그인 외 화면 지연 로딩, 차트·React 라이브러리 별도 청크(첫 화면 JS 224KB, 빌드 경고 없음) |
| 바꾸지 않은 것 | Worker API 계약·경로, D1 테이블·데이터, migration, 스케줄러·Durable Object, GitHub·카카오·Routine 연동, 인증·CSRF·세션 |
| (발견) E2E | 같은 계획의 진행 중 작업이 남아 있으면 승인 테스트가 이전 작업으로 들어가 실패 → 남은 작업을 화면에서 취소하고 새 작업으로 시작하도록 수정(샘플 DB 초기화 없이 반복 실행 가능) |

## 기획서(슈퍼프롬프트) 검토 후 바꾼 점

| 기획서 | 문제 | 반영 |
|---|---|---|
| 07:00 보고서를 한 통의 긴 카카오 메시지로 | 기본 텍스트 템플릿 **text 최대 200자**(공식 문서) | 핵심만 담은 1통(≤200자, 제목/건수/문제 프로젝트/한줄 분석을 빈 줄로 구분) + “HQ에서 보기” 버튼 → 전체 보고서 페이지 |
| Cron `0 22 * * *` 단일 실행 | Cron 지연·누락 시 그날 보고서가 사라짐, 무료 계정 Cron 5개 제한 | 표현식 1개 `*/10 * * * *`로 08:00~22:00 KST 사이 미발송분 따라잡기 + 날짜 UNIQUE로 중복 방지(기존 브리핑의 07:07+백업 cron 교훈) |
| 관리자 비밀번호를 Secret에 보관 | 평문 비밀번호가 Secret에 있음 | PBKDF2 해시만 Secret에 보관(`npm run secret:password`) |
| 카카오 연결 해제 | 같은 카카오 앱을 쓰는 기존 브리핑 프로젝트까지 unlink로 끊길 위험 | unlink 미사용. 로컬 삭제 또는 logout(이 토큰만). HQ 전용 앱 권장 |
| refresh token 응답마다 교체 | 공식 문서: 만료 1개월 미만일 때만 새 값 포함 | 응답에 있을 때만 교체, 만료 예정일 표시 |
| Routine 결과 상태 추적 | fire API는 세션 생성까지만 응답, 상태 조회 API 없음 | ‘시작됨’까지만 기록 + 작업별 1회용 토큰으로 결과 회신 API + 수동 승인/반려 |
| Routine 중복 방지 | API에 idempotency key 없음 | HQ에서 같은 작업 1시간 내 중복 차단 + 시간당 10회 제한 |
| 미실행 판정 | 기존 브리핑은 실패 시 수동 재실행(workflow_dispatch)·백업 cron | 예정 시각 60분 전~이후 시작한 모든 실행을 같은 회차로 인정, 유예 120~150분 제안 |
| Mock 모드 | 같은 DB에 섞일 위험 | 별도 D1 DB(`automatehq-demo`) + `[샘플]` 표기 + 외부 호출 차단 + 원격 시드 거부 |
| 게시 상태 | Actions 성공 = 게시 성공으로 오해 | run과 publication 분리, 확인 출처(보고/검증) 표시 |
| Webhook 서명 실패 기록 | 공격자가 delivery ID를 선점해 정상 이벤트를 “중복” 처리시킬 수 있음 | 서명 실패는 별도 provider 키로 기록 |
| 디자인 | – | taste-skill 원칙 중 대시보드에 맞는 것(따뜻한 near-black·단일 파랑 강조·sharp 반경·헤어라인·절제된 모션·보라 금지)과 dataviz 검증 팔레트 적용. 2026-11-16 Impeccable·Hallmark 기준으로 재점검(토큰 외 색 금지·skeleton 로딩·포커스 링·이모지 아이콘 제거·빈 상태 안내) |

## 2.0 슈퍼프롬프트 검토 후 바꾼 점(2026-11-30)

| 기획서 | 문제 | 반영 |
|---|---|---|
| “정돈된 다크 테마, near-black 배경” | 현재 디자인 시스템은 밝은 테마(따뜻한 near-black은 글자색) | 토큰만 덮어쓰는 다크 테마를 OS 설정(`prefers-color-scheme`)으로 추가. 밝은 화면 사용자는 그대로 |
| `runbook_definitions` 테이블 | DB 값만 바꿔도 새 조치가 생길 수 있음 | Runbook 정의는 코드(`shared/ops.ts`)에 두고 실행 기록만 D1에. 실행 가능한 Action Type이 코드 리뷰를 거친 것으로 제한됨 |
| `integration_metadata` 테이블 | 기존 `integrations.metadata_json`과 중복 | 자동 확인 값은 metadata, 사용자 입력은 `settings` 재사용(새 테이블 없음) |
| GitHub PAT 만료일은 사용자 입력 | GitHub가 응답 헤더 `github-authentication-token-expiration`로 알려 줌 | 헤더 자동 확인 + 없을 때만 사용자 입력 |
| 이상 징후 → 장애 생성 | 경고까지 장애로 만들면 장애·알림 과다 | 심각만 자동 장애 등록, 경고는 사용자가 ‘장애로 등록’ |
| 이상 징후 장애가 상태 판정에 섞임 | 기존 판정은 외부 high 장애를 FAILED로 봄 → 기존 판정이 바뀜 | `ANOMALY_*` 장애는 판정 입력에서 제외(기존 판정 그대로) |
| 예약 미실행 → Workflow 수동 실행 | workflow_dispatch 호출기 없음·워크플로마다 입력값 다름 | ‘권장 조치’로만 표시(실행 버튼 없음) |
| 실패 Job 로그 수집 | 로그 zip 다운로드는 용량·비밀 값 위험 | job·step 이름과 결론까지만 수집 |
| 정기 보고서에 운영 요약 | 200자 제한 | 요약 1줄은 기존 정보(문제 프로젝트·분석)가 줄지 않을 때만 넣고 상세는 보고서 페이지 |
| 모든 작업을 매 tick | D1 호출당 쿼리 한도·Cron 한도 | 기존 단계 뒤 독립 단계로: 복구 검증(매 tick)·이상 징후(30분)·건강 점수/만료(1시간). AI(Routine) 자동 호출 없음 |
| 매번 비밀번호 입력(사용자 요청) | 비밀번호를 코드·브라우저에 저장하면 위험 | ‘이 기기에서 로그인 유지’: 90일 HttpOnly 세션(사용 시 연장) + 모든 기기 로그아웃. 비밀번호는 저장하지 않음 |

## 3.0-A 프롬프트 검토 후 바꾼 점(2026-12-07)

| 프롬프트 | 문제 | 반영 |
|---|---|---|
| API `/api/v1/agent/*` | 기존 규칙: `/api/v1`은 서명 기반 외부 계약 전용, 관리자 API는 `/api/*` | `/api/agent/*`(관리자 세션 + CSRF) |
| 요청 한 번에 계획 전체 실행 | D1 무료 플랜 호출당 쿼리 50개. 11단계 복구 계획은 한 번에 못 끝냄 | 쿼리 예산(요청 40, tick은 남은 몫 최대 24)으로 나눠 처리하고 D1에 상태를 남겨 화면 요청·다음 tick이 이어받음. lease로 중복 처리 방지 |
| 스케줄러 tick마다 Agent 처리 | 기존 tick 사용량이 16~50+ 쿼리로 들쭉날쭉(하루 첫 tick은 이미 50 근처) | 기존 tick이 쓴 쿼리를 세어(동작 변화 없음) 남은 몫만 사용, 부족하면 건너뜀. 가벼운 `:10`·`:40` tick만 |
| 클라이언트가 계획(Step)을 보내 실행 | 조작된 Step 실행 위험 | 서버가 계획을 다시 만들고 화면에서 본 `planHash`와 다르면 409. 클라이언트는 Step을 보낼 수 없음 |
| Task 단위 승인 | 승인 후 파라미터가 바뀌어도 실행될 수 있음 | Step·파라미터 해시 단위 승인, 24시간 만료, 실행 직전 재검증, 바뀌면 승인 무효 |
| 승인 대기 Step이 여럿일 때 | 모두 승인해야 실행되면 급한 조치가 늦어짐 | 승인한 Step은 바로 실행, 남은 승인 기한은 늘리지 않음 |
| 중복 실행 방지(Task 안) | 다른 문구로 만든 Task가 같은 재실행을 또 요청 | `effect_key` 부분 UNIQUE(외부 변경 Runbook·Routine 하루 1회). HQ 안 LOW 점검은 제외 |
| A2 자동 실행 허용 | 허용 범위가 넓으면 사실상 무승인 | 사전 허용은 A2 Runbook 키 단위만, A3·A4는 설정으로도 불가 |
| 콘텐츠 제작·게시·메일·일정·예약·브라우저 Skill | 무료 운영·외부 저장소 수정 금지 원칙과 충돌 | ‘미연결’로 등록해 이유를 보여 주고 실행하지 않음(Task는 부분 성공) |
| 실행 결과 = 성공 | Runbook·Routine은 요청 수락만 즉시 알 수 있음 | 검증 상태 분리(요청 수락·시작·보고·검증·확인 불가), 기존 기록을 다시 읽어 판정, 24시간 지나면 확인 불가 |
| Agent가 기억 자동 저장 | 잘못된 학습이 정책처럼 쓰일 위험 | Agent 기억은 근거와 함께 ‘제안’, 사용자가 확인해야 확정. 기억은 참고만, 권한 불변. 비밀 값 정규식 차단 |
| LLM 해석기 | 유료 API 금지 | 규칙 기반 해석기 + `AgentProvider` 교체점만 둠 |
| 위험 프로젝트 ‘순위’ | 데이터 부족 프로젝트가 1위로 오해될 수 있음 | 높음/주의/낮음/평가 불가 묶음으로 표시 |
| (발견) 데모 초기화 | 새 테이블 외래 키로 `demo-reset` 실패 | 초기화 스크립트에 Agent 테이블 추가 |

## 4.0 프롬프트 검토 후 바꾼 점(2026-12-29)

핵심 요구(‘실행 성공’과 ‘실제 게시’를 구분)는 맞지만, 게시 추적 구조는 이미 있었고 **데이터를 보내는 프로젝트가 0개**(운영 `publications` 0건)였다. 화면·통계를 늘리는 대신 데이터가 들어오게 하는 데 집중했다.

| 프롬프트 | 문제 | 반영 |
|---|---|---|
| 각 프로젝트가 11~12단계 진행 이벤트 전송 | 다른 저장소 15개를 고쳐야 하고, 고치기 전까지 화면이 비어 있음 | 저장소가 이미 남기는 기록(state 파일·실행 로그)을 HQ가 읽음. 단계는 예약·게시·실패·보류처럼 실제로 알 수 있는 것만 |
| 플랫폼 5곳 검증 어댑터 | Instagram·Threads는 조회 권한 없음, Facebook 개인 프로필은 공식 수단 없음, TikTok 공개 조회는 **없는 영상에도 200** | YouTube만 직접 확인(공개 oEmbed, 키 불필요). 나머지는 ‘보고됨’까지만 표시하고 이유를 적음 |
| 게시 이벤트 이력 테이블 신설 | 읽는 화면이 없고 D1 하루 쓰기 한도(12-23 초과 사고)만 소모 | 기존 테이블에 열 8개 추가. 달라진 것만 씀 |
| 채널이 다르면 검증 실패 처리 | 채널 이름만 바꿔도 거짓 실패 | 확인된 채널 이름을 보여 주기만 함 |
| 저녁 보고서 추가 | 08:00 보고서·랭·아침 브리핑과 겹침 | 08:00 카톡에 한 줄(`📮 게시 4 · 확인 전 1`)만, 기록이 있고 200자 안에 자리가 있을 때 |
| 조회수·도달 통계 | 수집하는 곳이 없음 | 만들지 않음(보고된 값만 표시하던 기존 방식 유지) |
| 새 Heartbeat 문서 2종·예제 | 기존 `docs/HEARTBEAT_INTEGRATION.md`와 중복 | 기존 문서에 `scheduledAt`·`publishedAt`·상태 규칙 추가 |
| 프로젝트 목록 15개 | CareerCompass·Rang은 HQ에 없고, 등록된 GitHub 프로필·기술 블로그가 빠져 있음 | 실제 등록 목록 기준으로 작업, 등록 정보는 건드리지 않음 |
| (발견) 스케줄러 쿼리 | 매 회차 같은 조회·갱신을 프로젝트마다 반복 | 회차당 약 5개 절감. 게시 수집을 더하고도 평소 회차 50개 이내 |
| (발견) `PUBLICATION_GAP` | 07:00에 올린 뒤 도는 예비 실행을 ‘게시 없음’으로 봄 | 같은 날 이미 올렸으면 알리지 않음 |

## 테스트 결과(2026-12-29 Windows 로컬, 4.0)

- `npm run typecheck`·`npm run lint` 통과, 단위·통합 **273개 통과**(기존 229 + 신규 44), E2E **27개 통과**(기존 26 + 신규 1)
- 기존 테스트 1개 수정: 실행 요약의 ‘다시 동기화하면 호출 1번’ → 게시 기록 파일 조건부 조회가 더해져 2번(주소까지 비교)
- `vite build`·`wrangler deploy --dry-run` 성공, 1024px·375px 화면 확인
- 실제 데이터로 확인: ImJR·하루발견 기록 파일과 팩폭AI·IssueFlow·기묘한 기록의 실제 게시 로그를 파서로 읽음, YouTube 조회는 PC에서 실제 영상 2건·가짜 ID 1건
- 확인 못 함: 운영 환경에서 로그 수집(다음 실행부터)과 YouTube 조회

## 테스트 결과(2026-12-07 Windows 로컬, 3.2 UI)

- `npm run typecheck` 통과 · `npm run lint` 통과
- 단위·통합 **200개 통과**
- E2E **26개 통과**(기존 16 + 신규 10: 전체 메뉴 이동·커맨드 팔레트·기간 전환/표 보기·프로젝트 Inspector·모자이크 드래그·테마 유지·에이전트 추천/Ctrl+Enter·장애 미리보기와 Runbook 목록/상세·연동 요약 이동·모바일 375px 10개 화면 가로 스크롤 없음). 샘플 DB를 초기화하지 않고 연속 2회 실행해도 통과
- `npm run build` 성공(청크 경고 없음) · `wrangler deploy --dry-run` 성공
- 1440px·375px, 라이트·다크 화면 확인

## 테스트 결과(2026-12-07 Windows 로컬, 3.0-A)

- `tsc -b` 통과 · `npm run lint` 통과
- 단위·통합 **200개 통과**(최신 main 기준 기존 144 + 신규 56: 명령 해석·계획·승인 정책·상태 전이·Skill 등록/입출력 검증·재시도·검증 판정·보고서·해시·쿼리 예산·스케줄러 시각대/예산·비밀 값 차단, 통합: 인증/CSRF·migration·읽기 전용 실행·PLAN_CHANGED·복구 승인/거절/만료/취소/파라미터 변경·여러 승인 대기·중복 조치·부분 실패·콘텐츠 검증 구분·Routine 회신·스케줄러 이어받기·중단 복구·기억 CRUD·설정)
- E2E **16개 통과**(기존 9 + 신규 7: Agent 메뉴·읽기 전용 실행·미연결 요청·승인 모달/거절·기억·Skill·모바일 375px)
- `npm run build` 성공 · `wrangler deploy --dry-run` 성공(gzip 269 KiB). Vite 500 kB 청크 경고는 이전부터 있던 것
- 원격 D1·배포·Secret·외부 저장소는 건드리지 않음

## 테스트 결과(2026-11-30 Windows 로컬, 2.0)

- `npm run typecheck` 통과 · `npm run lint` 통과(경고 0)
- `npm test`: **131개 통과**(기존 84 + 신규 47: 이상 징후 판정·표본 부족·실행 시간·반복 실패·예약 누락/수집 지연·건강 점수·평가 불가·만료 단계·연동 상태·Runbook 위험도·중복 실행·fingerprint·알림 정책·보고서 200자, 통합: migration·장애/이상 징후 연결·중복 방지·AI 분석 요청/회신 저장·Runbook 승인/검증·건강 점수·연동 만료·인증/CSRF·스케줄러)
- `npm run test:e2e`: **9개 통과**(기존 3 + 신규 6: 대시보드 AI Ops, 이상 징후→장애→AI 분석→Runbook 실행, 승인 모달, 건강 점수·연동 관리, Runbook 목록, 모바일 375px 가로 스크롤 없음)
- `npm run build` 성공 · `wrangler deploy --dry-run` 성공(gzip 약 231 KiB, 이전 184 KiB)
- 경고 구분: Vite ‘500 kB 넘는 청크’ 경고와 Prettier 경고(Windows 체크아웃 기준 78개 파일)는 **변경 전 커밋에도 있던 것**(원본 빌드로 확인). 이번 신규 파일은 Prettier 통과. 클라이언트 JS는 791 kB → 955 kB(gzip 233 → 278 kB)
- 브라우저 확인: 샘플 모드 데스크톱 1440(다크)·모바일 375에서 대시보드·장애 상세 확인

## 테스트 결과(2026-11-16 맥 로컬)

- `npm run typecheck` 통과 · `npm run lint` 통과
- `npm test`: **79개 통과**(컴포넌트 7 포함)
- `npm run test:e2e`: **3개 통과**(로그인·대시보드 차트, 재실행 확인 모달, 카카오 보고서 미리보기 200자)
- `vite build` 성공(2026-11-16). `wrangler deploy --dry-run` 번들 성공(2026-11-15, gzip 약 184 KiB)

## 진행 체크리스트

- [x] Cloudflare D1 생성·migration·Worker 배포, 비밀 값(암호화 키·관리자 비밀번호 해시·Webhook secret) 등록
- [x] 스케줄러: 계정 Cron 5개 한도가 차 있어 GitHub Actions(`scheduler.yml`, 10분) + OIDC 인증으로 대체, 수동 실행 성공 확인
- [x] Kakao Developers 앱 “AI Automation HQ”(ID 1651324): 카카오 로그인 ON, Redirect URI(운영·로컬), `talk_message` 선택 동의, 웹 도메인 등록
- [x] 카카오 REST API 키·클라이언트 시크릿을 Cloudflare Secret에 등록(`KAKAO_REST_API_KEY`, `KAKAO_CLIENT_SECRET`)
- [x] 카카오 앱 아이콘 등록(`docs/assets/icon-256.png`, 256px PNG)
- [x] 대시보드 로그인 → 카카오 로그인 연결 → 테스트 메시지 발송 성공(2026-11-15 17:49 KST, 카카오 응답 `200 / result_code 0`)
- [x] 첫 정기 보고서 발송(2026-11-16 09:19 KST, 스케줄러 지연으로 2시간 19분 늦음)
- [x] GitHub Fine-grained PAT 발급(“AI Automation HQ”, 저장소 8개, Actions 읽기·쓰기 + Metadata 읽기, 2027-02-13 만료) 후 연동 설정에 저장 — Logic-Phantom으로 연결됨
- [x] 프로젝트 등록(`scripts/seed-presets.mjs` → D1, 대시보드 “기존 저장소에서 추가”와 같은 값): StrangeRecords·FactBokAI·CHIPLY·청약·고정비·TechLog·GitHub 프로필·기술 블로그(Pages)·DevVibe. 점심합의는 감시 제외(이력 보관)
- [x] GitHub 토큰 저장소 범위 갱신(점심합의 제외, Logic-Phantom·Logic-Phantom.github.io·DevVibe 추가 → 10개)
- [x] Claude Code Routine “AI Automation HQ 읽기 전용 점검” 생성(API 트리거, 감시 저장소 10개)
- [x] Routine Fire URL·토큰을 HQ 연동 설정 > Claude Code Routines에 등록(용도 audit, 표시 이름 “데일리”) — `connected`
- [x] GitHub `schedule` 예약 실행 시작 확인(2026-11-16 00:45·05:35·09:19 KST) — 단, 간격이 4~5시간이라 Cloudflare Cron 복구 검토 필요
- [x] 정기 보고서 시각 12:00로 변경, 따라잡기 창 12:00~22:00(2026-11-16)
- [x] 정기 보고서 시각 08:00로 변경, 따라잡기 창 08:00~22:00(2026-11-18)
- [x] 스케줄러를 Durable Object 알람으로 전환(2026-11-19, 버전 `62cea797`)
- [ ] 정기 보고서 08:00 정시 발송 확인(2026-11-20 08:00 KST 첫 확인)
- [x] 맥 환경: `npx wrangler login` 완료(관리자 비밀번호는 암호 관리자로 공유)
- [x] 감시 프로젝트 9개 전체 동기화 완료(2026-11-16 12:39, 스케줄러 회당 전체 동기화로 개선)
- [x] DevVibe: 저장소 커밋 감시(`[자동 갱신]`)로 연결 — 09:06 커밋 수집, 상태 ‘정상’(루틴 수정 없음)
- [x] Claude Routine 첫 AUDIT 호출 — 2026-11-16 첫 호출이 ‘네트워크’ 실패: Workers fetch가 `redirect: 'error'`를 지원하지 않아 호출 전 TypeError. `manual`+3xx 거부로 수정·배포 → 재호출 세션 생성·점검 완료
- [x] Routine 결과 회신 — `Default` 환경 허용 도메인에 `automatehq.dlacoaud96.workers.dev` 추가(2026-11-16). 다음 AUDIT에서 콜백 도착 확인
- [x] 기술 블로그 Pages 실패 job 재실행 요청(2026-11-16 12:44, GitHub 수락)
- [x] JARVIS 운영 등록(토큰 저장소 범위 추가 → 배포 → D1 등록, 2026-11-18)
- [x] JARVIS 연결 테스트 정상·실행 3건 수집(2026-11-18 13:19 KST)
- [ ] JARVIS 첫 예약 실행 수집·판정 확인(2026-11-19 예약 3회 미시작, 2026-11-20 재확인)
- [x] Claude Routine 저장소에 JARVIS 추가(2026-11-18, 10개 → 11개)
- [x] JARVIS 첫 AUDIT 실행으로 Routine의 비공개 저장소 접근·HQ 결과 회신 확인(2026-11-18 13:27 KST)
- [ ] 블로그 멈춘 run 43744493969 취소(2026-11-19에도 queued, 이후 배포는 정상)
- [x] `runs.ts` 오류 코드 유지 수정 운영 배포(2026-11-16, 버전 50cee018)
- [x] CloudRepo(RepoVault Git 백업) 감시 연결(2026-11-22): 대시보드에서 프로젝트 등록(ID 12) → Heartbeat 키 발급 → Mac Keychain 저장(`repovault hq set`) → `hq test` 수신(202) 확인
- [x] CloudRepo 실제 백업 보고 수집(11-25부터 매일 ‘Drive 백업 완료’ 수신). 운영 프리셋 목록 반영은 다음 배포 때
- [x] **집 Mac에서 CloudRepo 업데이트**(2026-12-06 확인: `3a4e34f`까지 반영, CLI 백업 run 113097에 `activeSeconds` 522 수신)(2026-12-01 CloudRepo `1f1a7a3`): CloudRepo 폴더에서 `git pull && npm run build`. 이후 백업 중 잠자기 방지(`caffeinate`)·`metrics.activeSeconds` 보고가 동작한다. 다음 백업 run의 `metrics_json`에 `activeSeconds`가 있는지 확인
- [x] IssueFlow 운영 등록(2026-12-01): Worker 배포(버전 `d85a2b32`) → 원격 D1 등록(ID 13, `seed-presets` SQL 중 issueflow만) → 13:40 첫 동기화 실행 5건 수집·‘정상’
- [ ] IssueFlow 첫 07:00 정시 실행(2026-12-02) 확인 — 12-01은 Claude Cloud dispatch 실행이 없고 GitHub schedule만 08:40 KST에 시작(유예 안이라 정상). 내일도 dispatch가 없으면 IssueFlow 예약 작업 점검
- [x] 하루발견 운영 등록(2026-12-02, ID 14): GitHub Actions `daily-facebook.yml` 감시, 연결 테스트 정상
- [ ] 하루발견 첫 07:00 실행(2026-12-03) 확인
- [x] 하루발견 예약 글 3일 전 알림 운영 배포(2026-12-02, 버전 `6ee20749`), 분류 `Facebook 자동화`로 변경
- [ ] (선택) 저장소 Webhook — Secret은 로컬 `.secrets/github-webhook-secret.txt`
- [x] 게시 상태 연동(2026-12-29, 4.0): 기존 저장소를 고치지 않고 이미 남기는 기록을 읽는 방식으로 구현
- [x] 4.0 운영 반영: 원격 D1 migration 0004 → Worker 배포(2026-12-29, 버전 `8187eba3`)
- [x] 4.0 팩폭AI 로그 수집 수정분 배포(2026-12-29, 버전 `2015a7a1`)
- [ ] 4.0 로그로 읽는 세 저장소의 첫 수집·YouTube 확인(2026-12-30 아침)
- [x] 2.0 AI Operations 구현·테스트(2026-11-30, `main` 반영)
- [x] 2.0 운영 반영: 원격 D1 migration 0002 + Worker 배포(2026-11-30, 버전 `3f8b4062`)
- [ ] 2.0 배포 후 ‘이 기기에서 로그인 유지’로 1회 로그인, GitHub 연결 테스트로 토큰 만료일 확인
- [ ] (선택) Claude Routine 프롬프트에 `analysis` 회신 필드 안내 추가(기존 루틴 수정이라 사용자 확인 필요) — 없어도 요약·발견 사항은 저장됨
- [x] 이상 징후 오탐 3종 수정·운영 배포(2026-12-06, `e68c362`, 버전 `2184ca19`) — 08:20 KST 점검에서 장애 #51 자동 해결 확인
- [x] 청약 장애 #52(12-06 06:55 카카오 발송 실패) 자동 해결 확인 — 백업 실행(07:07·07:37·08:07)이 재발송하면 닫힘. 오전 중 카톡이 없으면 Actions 로그 확인 후 재실행. **2026-12-08부터 청약은 카톡을 직접 보내지 않으므로(digest 모드) 이 유형의 실패는 더 생기지 않는다. 남아 있으면 다음 성공 실행 후 수동 해결** — 2026-12-08 확인: 열린 장애 목록에 없음(해결됨)
- [x] 아침 브리핑 허브(MorningBrief) 운영 등록(2026-12-08): 토큰 저장소 추가 → Worker 배포(`78de85d7`) → 프로젝트 ID 15 연결 테스트 정상
- [ ] MorningBrief 첫 정시 판정(2026-12-09 07:12 실행) 확인

## 작업 내역

### 2026-11-15
- 기획서 검토, 기존 프로젝트(CHIPLY·StrangeRecords·FactBokAI·SubscriptionRadar·FixedCost·TechLog 등) 구조·cron·카카오 발송 방식 조사
- Claude Code Routines·GitHub·Kakao·Cloudflare 공식 문서 확인 → `docs/INTEGRATION_REFERENCES.md`
- Worker API(Hono)·D1 스키마·보안 계층·GitHub/Heartbeat/카카오/Routine 어댑터·판정 엔진·장애 엔진·07:00 보고서·스케줄러 구현
- React 대시보드 10개 화면 + 로그인, 샘플 모드(별도 D1, 14일 샘플 데이터)
- taste-skill·dataviz 기준 디자인 정리, Recharts 차트(14일 누적 막대·스파크라인·상태 분포·실행 스트립·소요 시간 선·실행 시간 막대) 추가
- 테스트 67개 + E2E 3개, CI 워크플로, 문서 10종
- Cloudflare 배포(workers.dev, D1 APAC)·비밀 값 등록. 계정 Cron 한도 초과로 GitHub Actions OIDC 스케줄러(`/api/v1/scheduler/tick`) 추가·실행 검증(테스트 71개)
- 크롬에서 Kakao Developers 전용 앱 생성, 카카오 로그인·Redirect URI·talk_message·웹 도메인 설정, 앱 아이콘 등록
- 카카오 REST API 키·클라이언트 시크릿 Cloudflare Secret 등록
- KOE101 해결: PowerShell 파이프로 등록한 secret 끝의 CRLF 제거(재등록 + 코드에서 trim) → 카카오 연결·테스트 메시지 성공
- 크롬에서 GitHub Fine-grained 토큰 생성(최소 저장소·권한), HQ 연결 확인, 기존 자동화 프로젝트 7개 등록
- 점심합의 감시 제외, GitHub 프로필·기술 블로그·DevVibe 추가(DevVibe는 Anthropic 클라우드 루틴 → Heartbeat 감시), 토큰 저장소 범위 갱신
- claude.ai에 HQ용 읽기 전용 점검 Routine(API 트리거, 저장소 10개) 생성 → 사용자가 HQ에 등록, `connected` 확인
- 마감 시점 상태: 연동 3종 connected, 프로젝트 9개(동기화 완료 3·대기 6), 수집된 실행 45건, 카카오 테스트 메시지 1건 발송. GitHub 예약 실행은 아직 시작 전(수동 2회)

### 2026-11-16
- 맥(집)·윈도우(외부) 병행 환경 구성: 맥에서 `npm install`, typecheck·lint·테스트 71개 통과(코드 변경 없음). Wrangler 로그인은 사용자 작업으로 남김
- 맥에서 Wrangler 로그인 완료
- GitHub `schedule` 실행 확인: 00:45·05:35·09:19 KST(4~5시간 간격) → 첫 정기 보고서 09:19 KST 지연 발송(`sent`). Cloudflare Cron 복구 검토
- 동기화 8개 완료. 기술 블로그(Logic-Phantom.github.io) 2026-11-16 03:02 KST `pages build and deployment` 실패 — build 성공, Deploy to GitHub Pages 단계만 실패(사이트는 200 응답). 일시 오류로 보이며 다음 실행 또는 HQ 재실행으로 확인
- Claude Routine 첫 AUDIT(기술 블로그) 실패 원인 확인: `routine.ts`의 `redirect: 'error'`가 Workers 런타임에서 TypeError(로컬 workerd로 재현). `redirect: 'manual'` + 3xx 거부 + 시간 초과 구분으로 수정, 테스트 1개 추가(72개 통과)
- 수정본 운영 배포(버전 `31fcd183`) → AUDIT 재실행 시 Routine 세션 생성 성공(`시작됨`)
- 정기 보고서 07:00 → **12:00 KST**로 변경(감시 대상 작업이 07~12시에 끝남), 스케줄러 지연 대비 따라잡기 창 12:00~22:00. 화면·문서 문구를 상수(`DAILY_REPORT_TIME_LABEL`)로 통일
- DevVibe 감시: 루틴 클라우드 세션이 외부 API 호출이 막혀 Heartbeat 대신 **저장소 커밋 감시(`github_commits`)** 모드를 새로 추가. 기본 브랜치에서 지정 문구가 들어간 커밋 = 성공 1회, 예정+유예 안에 커밋 없으면 미실행. DevVibe에 `[자동 갱신]` 필터로 적용 → 상태 ‘정상’. `seed-presets.mjs`가 감시 방식별 소스를 만들도록 수정. 테스트 74개 통과, 운영 배포(버전 `3dfb51f3`)
- 동기화 지연 해결: 스케줄러가 4~5시간에 한 번 깨는데 회당 3개만 동기화해 프로젝트별 갱신이 ~15시간 밀림(오늘 StrangeRecords·팩폭AI·고정비 실행 미반영). `?phase=sync`(동기화만, 판정·알림은 전체 tick에서) 추가, `scheduler.yml`이 동기화 2회 + 전체 tick 1회를 호출하도록 변경(호출마다 별도 Worker 실행이라 무료 한도 유지). 테스트 75개 통과, 운영 배포(버전 `205ee01a`). 밀린 6개 프로젝트는 연결 테스트로 즉시 동기화 → 9개 모두 최신
- Routine AUDIT(기술 블로그) 결과 확인: Pages deploy 잡의 ID 토큰 시간 초과(일시 오류) → 실패 job 재실행 권장. 루틴 환경이 workers.dev를 막아 HQ 콜백 실패(프록시 403) — 환경 허용 도메인 추가 필요
- 맥에서 Playwright E2E 3개 통과. 데모 환경 `SCHEDULER_OIDC_REPOSITORY` 빈 값 명시(wrangler 경고 제거)
- StrangeRecords 오케스트레이터 확인: 루틴이 07:07에 `daily-shorts.yml`을 `workflow_dispatch`로 실행하고 HQ가 이미 수집 중 → Heartbeat는 게시 결과(YouTube 링크) 추적용이며 루틴 환경 허용 도메인 설정 후 검토(보류)
- claude.ai 루틴 환경 `Default` 네트워크 허용 도메인에 `automatehq.dlacoaud96.workers.dev` 추가(이전: 허용 도메인 없음). StrangeRecords Heartbeat 검토의 선행 조건 해소
- 기술 블로그 실패 job을 HQ에서 재실행(GitHub 201 수락, 12:55까지 대기열). 재실행 대기(같은 회차 queued) 동기화 때 실패 run의 `error_code`가 지워지던 문제 수정(`runs.ts`, 테스트 76개 통과) — 운영 배포 완료(버전 50cee018)
- **대시보드 디자인 점검(Impeccable·Hallmark 기준)** — 두 오픈소스 디자인 스킬([pbakaus/impeccable](https://github.com/pbakaus/impeccable) Apache-2.0, [Nutlope/hallmark](https://github.com/Nutlope/hallmark) MIT)의 공개 규칙을 읽고 대시보드에 맞는 항목만 적용. 스킬 설치·외부 코드 실행 없음. 화면 구조·라우트·API·컴포넌트 이름은 그대로
  - 색은 토큰만: `charts.tsx`의 차트 색 상수(hex 12개)를 `var(--color-*)` 참조로 바꿔 색을 `index.css` 한 곳에서만 관리. 모달 배경·그림자·차트 hover·카카오 버튼/말풍선 색도 토큰(`--color-scrim` `--shadow-overlay` `--shadow-pop` `--color-hover-wash` `--color-kakao*`)으로 이동. SVG에서 변수 색이 실제 색으로 계산되는 것을 브라우저에서 확인
  - 글자 크기 단계 고정: 임의 값 `text-[13px]`·`[22px]`·`[28px]`·`[10px]`을 `text-label`(13)·`text-title`(22)·`text-metric`(28)·`text-xs`(12) 토큰으로 통일. 카카오 미리보기 글자수 표시 10px → 12px
  - 로딩: 내용 자리 스피너 → skeleton 줄(`Loading` 컴포넌트 1곳 수정으로 17개 화면 적용, 화면 낭독용 라벨 유지, 동작 줄이기 설정 시 애니메이션 없음)
  - 포커스: 입력칸의 `focus:outline-none` 때문에 키보드 포커스 링이 사라지던 문제 수정(2px 파랑 링). 입력칸 비활성·오류(`aria-invalid`) 상태 스타일 추가
  - 이모지 아이콘 제거: 보고서 화면 제목의 🔴🟡⚪🟢🧠🧭를 상태 배지와 같은 선 아이콘·색으로 교체. 보고서 이력의 원문 상태값(`sent` 등)을 한글 라벨로 표시. **카카오 메시지 본문의 이모지는 그대로**(메시지 형식 변경 없음)
  - 빈 상태 안내: 제목만 있던 빈 상태 7곳에 다음 행동 안내 추가(실행 이력·장애·발송 이력·소요 시간·사용량·14일 차트·프로젝트 실행 기록)
  - 숫자: KPI 큰 숫자에 고정폭 숫자(tabular) 적용, 14일 차트의 ‘기타’ 막대만 남아 있던 로드 애니메이션 제거
  - 모바일: 24시간 실행·실패 카드를 두 칸으로 놓아 첫 화면 세로 길이를 줄이고(‘프로젝트별 상태’가 덜 밀림), 좁은 칸에서 라벨이 글자 단위로 줄바꿈되지 않게 세로 배치. `html, body`에 `overflow-x: clip`(sticky 사이드바 유지). 메뉴·로그아웃 hover 색을 내비게이션과 통일
  - 검증: typecheck·lint 통과, `npm test` 79개 통과(skeleton·차트 토큰 테스트 2개 추가), E2E 3개 통과, `vite build` 성공. 샘플 모드에서 데스크톱(1440)·모바일(375) 화면 확인(가로 스크롤 없음). 보고서 화면 확인을 위해 **로컬 데모 DB**에 오늘 보고서 1건 생성(샘플 모드라 미발송)
  - 운영 배포 완료(버전 `c20c8dd4`, 원격 D1 migration 변경 없음). 운영 주소가 새 CSS(`index-DeGNWnV7.css`)를 내보내고 새 토큰(`--color-kakao`·`--text-metric`·`overflow-x: clip`)이 들어 있는 것과 `/api/health` 200 확인. 로그인 후 화면은 운영에서 직접 보지 않음(샘플 모드로 확인)
  - 그대로 둔 것: Prettier 경고 23개 파일은 이번 수정 전부터 있던 것으로 손대지 않음

### 2026-11-18
- 정기 보고서 12:00 → **08:00 KST**로 변경(사용자 요청: 12시는 늦음). `DAILY_REPORT_HOUR` 상수 하나만 바꾸고 따라잡기 끝(22:00)은 유지 → 창 08:00~22:00. 화면 문구는 상수(`DAILY_REPORT_TIME_LABEL`)라 자동 반영, 문서·워크플로 주석 갱신. 테스트(8시 이전·22시 이후 미발송)를 08:00 기준으로 수정, 79개 통과
  - 참고: 08:00에는 09:00·12:00 예정 작업(GitHub 프로필 등)이 아직 실행 전이라 보고서에 ‘예정’으로 잡힐 수 있다. GitHub 예약 실행 지연(4~5시간)이 계속되면 실제 수신은 08시보다 늦을 수 있다
- 운영 배포 완료(버전 `8b44d950`, 원격 D1 migration 변경 없음). `/api/health` 200 확인. 2026-11-19부터 08:00 기준 발송
- **JARVIS 감시 추가 준비**: 등록 제안에 `자비스 (JARVIS)` 추가(`daily.yml`, 매일 06:47 KST, 유예 150분, 백업 07:07·07:37). JARVIS 저장소는 수정하지 않음
  - 스케줄러 동기화 전용 호출 2회 → 3회: 회당 3개라 기존 설정으로는 한 번 깨어날 때 9개까지만 갱신돼 10번째 프로젝트가 밀림
  - 검증: typecheck·lint 통과, `npm test` 79개 통과, 프리셋 스키마 검사 통과, 샘플 모드 API에서 등록 제안 10개 확인
  - 운영 배포 완료(버전 `f4176a89`), `/api/health` 200 확인. 사용자가 GitHub 토큰에 JARVIS 저장소를 추가한 뒤 운영 D1에 `jarvis` 1건만 등록(감시 프로젝트 10개)
  - 첫 연결 테스트 404 원인: 토큰 저장소 목록에 JARVIS 누락. 기존 토큰 “AI Automation HQ”에 JARVIS를 추가(10개 → 11개, 권한·만료일·토큰 값 유지)한 뒤 연결 테스트 정상, `daily-brief` 활성, 실행 3건(모두 성공) 수집, 수집 오류·장애 없음. 상태 판정은 다음 전체 tick에서 반영
  - Claude Routine “AI Automation HQ 읽기 전용 점검”의 저장소에 JARVIS 추가(10개 → 11개). 프롬프트·읽기 전용 규칙·API 토큰·환경은 변경 없음
  - JARVIS 첫 AUDIT 완료(job 3): 비공개 저장소 clone·Actions 로그 조회·HQ 결과 회신 정상. 최근 실행 10건 성공, pytest 77개·ruff 통과. 발견 5건(medium 2·low 2·info 1): 비공개 확인 실패 시 브리핑을 건너뛰고도 실행은 성공으로 표시, 예약 실행 미검증 등
  - 위 첫 항목을 사용자 요청으로 JARVIS에서 수정·푸시(`9e882a0`): 일시 오류는 3번까지 재시도하고, 비공개가 확인되지 않아 브리핑을 건너뛰면 실행을 실패로 끝내 HQ가 감지한다. 테스트 90개·ruff·GitHub CI 통과. 나머지 발견 사항은 미조치

### 2026-11-19
- **08:00 보고서 미수신 원인**: GitHub Actions 예약 실행이 06:41 KST에 돈 뒤 09:57까지 한 번도 돌지 않아 발송 시도 자체가 없었다(`daily_reports`에 당일 행 없음). 06:41은 발송 시간대(08:00~) 전이라 건너뛰었다. 카카오·토큰·보고서 코드 문제는 아니다. 11-16~18 실제 발송도 09:19·17:11·14:10으로 계속 늦었다
- **조치**: Cloudflare Durable Object 알람 `SchedulerAlarm` 추가. 10분 경계마다 Worker가 스스로 tick을 실행하고, 실패해도 다음 알람을 다시 건다. 계정 Cron 5개 한도와 무관하고 무료 플랜에서 동작한다. GitHub Actions 스케줄러는 백업으로 유지
- 검증: typecheck·lint 통과, `npm test` 84개 통과(알람 테스트 5개 추가), `vite build`·`wrangler deploy --dry-run` 성공
- 운영 배포 완료(버전 `62cea797`). 첫 알람이 10:10 KST에 실행되어 오늘 보고서 발송(`sent`, 10:10:08 KST). 08:00 정시 발송은 2026-11-20에 처음 확인 가능
- **오늘 확인 항목 점검(10:41 KST 기준)**: 알람이 10:10·10:20·10:30·10:40에 실행됨. 프로젝트 10개 모두 ‘정상’, 미해결 장애 0건, 연동 3종 `connected`
  - 10:10 보고서의 ‘확인 3건’(기묘한 기록·팩폭AI·고정비 레이더)은 마지막 동기화가 06:41에 멈춰 있어 생긴 오탐이다. 동기화 후 모두 정상으로 복구됨
  - JARVIS 예약 실행 3회(06:47·07:07·07:37)는 시작되지 않았고 10:07 수동 실행만 성공. 예약 실행 검증은 2026-11-20로 넘김
  - 기술 블로그 run 43744493969는 11-16부터 queued 상태로 남아 있음(이후 배포 7회 성공, 사이트 200)
  - Routine 작업 2번(11-16 기술 블로그 AUDIT)은 당시 회신이 막혀 ‘시작됨’으로 남아 있음. 이후 작업 3번은 정상 완료

### 2026-11-22
- 신규 저장소 **CloudRepo(RepoVault)** 감시 추가: Actions 없이 Mac LaunchAgent(매일 03:00)가 Git 저장소를 Google Drive에 백업하는 로컬 앱이라 **Heartbeat** 방식으로 연결. `shared/presets.ts`에 `cloudrepo` 프리셋(매일 03:00, 유예 480분, 우선순위 높음) 추가
- CloudRepo 쪽(별도 저장소): 백업 에이전트가 시작/완료/실패를 HMAC 서명으로 HQ에 보고(`src/core/agent/hq-reporter.ts`), 키는 Keychain에만 저장, `repovault hq set|status|test|clear` 명령 추가. CloudRepo 테스트 46개 통과(보고 테스트 4개 추가)
- 검증: HQ typecheck·테스트 84개 통과(원격 변경 rebase 후), CloudRepo가 만드는 본문이 HQ `heartbeatSchema`를 통과하고 프리셋이 `projectInputSchema`를 통과함을 확인
- 운영 연결: 대시보드 ‘직접 등록’으로 cloudrepo 등록(ID 12, 프리셋과 같은 값) → Heartbeat 키 발급 → Mac Keychain에 저장 → `hq test` 수신(202, ‘건너뜀’ 1건) 확인. Worker는 재배포하지 않음(프리셋 목록 반영은 다음 배포 때)

### 2026-11-30 — 2.0 AI Operations
- 슈퍼프롬프트(AI Automation HQ 2.0) 검토 → 기존 구조 분석 후 중복 없이 확장. 검토 결과 바꾼 점은 위 ‘2.0 슈퍼프롬프트 검토 후 바꾼 점’
- **D1 migration `0002_ai_operations.sql`**: `anomalies`·`anomaly_observations`·`ai_analyses`·`runbook_executions`·`project_health_snapshots` + `admin_sessions.persistent`. 기존 migration·데이터 변경 없음, 진행 중 중복은 부분 unique index로 차단
- **이상 징후**(`services/anomaly`): 12개 유형 규칙 기반 감지, 기준 데이터 부족·수집 지연·비정기 일정 오탐 방지, fingerprint·발생 횟수·탐지 이력, 확인/무시/해결(삭제 없음), 심각 → 장애 등록. 화면 `/anomalies`·`/anomalies/:id`
- **AI 장애 분석**(`services/analysis`): 데이터 수집(실패 job/step·커밋 포함, 마스킹) → FACT/HYPOTHESIS/UNKNOWN 규칙 분석 → Routine 상세 분석(기존 `startMaintenance`·회신 API 재사용, 회신에 선택 필드 `analysis` 추가). 장애 상세 `/incidents/:id`에서 시작·진행·결과·이력·비교
- **복구 Runbook**(`services/runbooks`, 정의 `shared/ops.ts`): 11개 조치, 위험 등급별 승인, 기존 재실행 절차 재사용, 복구 검증(스케줄러), 감사 로그. 화면 `/runbooks` + 장애 상세
- **건강 점수**(`services/health`): 5개 항목·정규화·평가 데이터 부족, 7/14/30일, 시간별 스냅샷. 프로젝트 목록·상세·대시보드
- **연동 관리**(`services/integrations`): 서비스별 상태·만료(30/14/7/3/1일)·GitHub 만료일 헤더 자동 확인/직접 입력. 화면 `/integrations`
- **대시보드**: AI Operations KPI 8개 + 5개 영역, 다크 테마(OS 설정), 기존 레이아웃 유지
- **알림**: 심각 이상 징후·복구 실패/미확인·AI 분석 완료(중요 장애)·만료 3일 이내만 카카오 즉시 알림(기존 쿨다운·dedupe 재사용), 08:00 보고서에 운영 요약 1줄(200자 유지)·보고서 페이지에 상세
- **스케줄러**: 기존 SchedulerAlarm·잠금 유지, 기존 단계 뒤에 독립 단계 추가(복구 검증 매 tick, 이상 징후 :20/:50, 건강 점수·만료 :30)
- **로그인 유지**(사용자 요청: 매번 비밀번호 입력 없이): 로그인 화면 ‘이 기기에서 로그인 유지’(기본 켬) → 90일 세션(사용 시 연장), ‘모든 기기 로그아웃’. 비밀번호는 코드·문서·브라우저에 저장하지 않음
- 샘플 데이터에 이상 징후 사례(실행 시간 급증·반복 실패·게시 미확정) 추가, 로컬 샘플 모드 로그인 제한 완화(E2E 반복용, 운영은 15분 5회 유지)
- 테스트: 단위·통합 131개, E2E 9개 통과. 문서 5종 추가(`AI_ANALYSIS`·`ANOMALY_DETECTION`·`HEALTH_SCORE`·`INTEGRATIONS`, `RUNBOOK`에 복구 Runbook 통합), `ARCHITECTURE`·`SECURITY` 갱신
- 운영 배포(사용자 승인 후): 윈도우 PC `wrangler login` → 원격 D1 time-travel 복구 지점 확인(bookmark `000006a4-…-ae8fb290…`) → migration 0002 적용(18 statements, 기존 데이터 변경 없음) → 빌드·배포(버전 `3f8b4062`). `/api/health`·`/api/health/ready` 200, 신규 API 비로그인 401, 세션 응답에 `persistent` 필드 확인, GitHub CI 통과

### 2026-12-01
- 신규 저장소 **IssueFlow**(`Logic-Phantom/IssueFlow-`) 감시 추가: GitHub Actions `daily.yml`이 매일 사회 이슈 콘텐츠 1개를 만들어 Threads(@lim_loni)에 게시. 07:00 정시는 Claude Cloud 예약 작업의 `workflow_dispatch`, `schedule`(07:00·12:40·19:40)은 백업이라 이벤트 `any`로 감시
- `shared/constants`에 카테고리 `threads`(Threads 자동화) 추가(DB 제약 없음, migration 불필요), `shared/presets.ts`에 `issueflow` 프리셋(매일 07:00, 유예 180분, 우선순위 높음)
- 문서: `docs/GITHUB_SETUP.md`에 정시 dispatch + schedule 백업 감시 방법 추가
- 운영 반영: 75002a5까지 포함해 Worker 재배포(버전 `d85a2b32`, migration 없음, 테스트 137개 통과) → 원격 D1에 issueflow 등록(ID 13, 소스 `daily.yml`·이벤트 any) → 13:40 KST 동기화로 실행 5건(dispatch 4·schedule 1) 수집, 판정 ‘정상’

### 2026-12-01 (오탐 정리)
- 운영 점검에서 ‘조치·검토 필요’ 5건 원인 분석 → 모두 실제 장애가 아닌 판정 규칙 오탐: DevVibe(변경 없으면 커밋 안 함), FactBokAI(11-17·18 해결된 누락이 14일 창에 남음), CloudRepo 지연(유예 780분 안)·실행 시간 급증(Mac 잠자기 포함), 유지보수 작업 #2(11-16 회신 없음)
- HQ 수정(`75002a5`, 버전 `2da05da0` 배포): 커밋 감시 3회 연속 공백만 누락, 반복 누락은 마지막 누락 7일 이내만, 기준 없는 지연은 유예 50% 이상만, Heartbeat `metrics.activeSeconds` 지원(없으면 소요 급증은 주의까지), Routine 작업 24시간 무회신 시 추적 종료
- 13:20 KST 점검에서 이상 징후 3건·장애 #28 자동 해결, 장애 #33(CloudRepo 소요 급증)은 실행 80434 성공 확인 후 수동 해결(감사 로그 남김). 미해결 장애 0건
- CloudRepo `1f1a7a3`: 백업 중 `caffeinate`, 실제 작업 시간 보고 — Mac 반영 필요(위 체크리스트)

### 2026-12-02
- 하루발견(`Logic-Phantom/haru-discovery`) 감시 추가: Actions 실행만 확인(07:00, 유예 180분). Facebook 실제 게시는 확인하지 않음. 카테고리 `facebook`·프리셋 추가
- 예약 글 3일 전 알림: `state` 브랜치 `history.json`을 읽어 내일부터 이어진 예약이 3일 이하면 08:00~22:00에 하루 한 번 카카오톡 발송. 프로젝트 상태는 바꾸지 않음. 정기 보고서를 끄면 같이 꺼짐
- 테스트 141개·타입·lint·빌드 통과. 운영 배포(버전 `6ee20749`, migration 없음), `/api/health` 200

### 2026-12-06 (운영 점검·이상 징후 오탐 수정)
- 이 Mac 작업본이 원격보다 7커밋 뒤처져 있어(2.0 이후 Windows 작업) `git pull` 후 진행. 스케줄러·08:00 보고서는 11-20부터 매일 정시 1회 발송, 13개 프로젝트 동기화 정상
- 미해결 장애 3건 점검
  - #51 IssueFlow `[이상 징후] 연속 3회 실패`: 12-04~05 실패 3회 뒤 최근 2회 성공으로 이미 복구됐는데 ‘최근 5회 중 3회 실패’(주의)로 계속 감지되고, 심각일 때 만든 장애가 주의로 내려와도 닫히지 않음 → **HQ 버그**
  - #52 청약 daily-brief(12-06 06:55 dispatch) 실패: 수집·보고서 생성은 됐고 카카오 발송만 실패(`state` 브랜치 `delivery_status: FAILED`, 0통, 3주 만의 첫 실패, 토큰 파일 변경 없음). 미발송이면 백업 cron이 다시 보내는 구조라 대기. 비공개 저장소·`gh` 없음으로 로그 원문은 미확인
  - #45 CloudRepo 미실행: 12-04·05 03:00 백업이 없었음(Mac 꺼짐 추정). 12-06 08:00 따라잡기·CLI 백업 2건 성공 후 자동 해결
- 이전 오탐 확인: 12-03 청약·고정비 ‘실행 시간 7배(3분, 중앙값 0분)’ 심각 장애 — 백업 cron이 ‘이미 보냄’으로 20초 만에 끝나 중앙값이 0분대가 된 탓
- HQ 수정(`e68c362`): ① 반복 실패 뒤 최신 실행 2회 연속 성공이면 `FAILURE_BURST` 미감지(`FAILURE_RECOVERY_SUCCESSES`) ② 심각→주의로 내려오면 자동 등록한 장애 종료(다시 심각해지면 새로 등록) ③ 실행 시간 급증 ‘심각’은 증가량 10분 이상일 때만(`DURATION_CRITICAL_DELTA_SECONDS`), 미만은 주의
- 검증: typecheck·lint 통과, `npm test` 144개 통과(테스트 3개 추가). 운영 배포(버전 `2184ca19`, migration 없음) → 08:20 KST 점검에서 IssueFlow 이상 징후·장애 #51 자동 해결. 남은 미해결 장애는 #52 1건

### 2026-12-07 — 3.0-A Personal Agent·디자인 개편
- Agent 실행 계층: migration 0003(새 테이블 4개), `/api/agent/*`, Skill 27개(연결 18·미연결 9), 계획·승인·실행·검증·기억, 스케줄러 마지막 단계(남은 쿼리 몫만)
- 화면: AI Agent(명령·계획 미리보기·작업 상세 타임라인·승인 모달·기억·Skill), 전체 디자인 개편(점 격자·모노 라벨·히어로 문장·지표 띠·상태 점 칩·그룹 사이드바·로그인 분할 화면), 실행 이력·장애·게시·Agent에 차트 추가
- 문서 3종(`AGENT_ARCHITECTURE`·`AGENT_SKILLS`·`AGENT_OPERATIONS`). 운영 반영은 사용자 승인 후(남은 작업 3.0)

### 2026-12-07 — 3.2 UI/UX 개편·운영 배포
- 전체 화면 레퍼런스 스타일로 재디자인(바탕 빛번짐·둥근 카드·알약형 메뉴), 문구 한국어화, 개요 레이아웃 재구성, 운영 화면 필터·Inspector·목록/상세, 라우트 지연 로딩
- E2E 10개 추가, 승인 테스트를 반복 실행에 안전하게 수정
- 3.0-A + 3.2를 운영에 배포(PR #2 병합 `28e7b26`, Worker 버전 `96bb4688`, 원격 migration은 이미 적용 상태). `/api/health` 200 확인

### 2026-12-08 — 카톡 알림 통합(아침 브리핑 허브) 반영
- 바뀐 사실: JARVIS·CHIPLY·SubscriptionRadar·FixedCost에 repo 변수 `DELIVERY_MODE=digest`. 각 서비스는 카톡 대신 `state` 브랜치에 `digest/latest.json`(FixedCost는 `.enc`)만 기록하고, MorningBrief 허브가 07:12 KST(GitHub cron)에 카톡 하루 1건(200자 이내, 서비스별 ✅/⚠️/⏳/❌)을 보낸다. 07:20·07:40·08:10 백업은 대시보드만 재게시. 서비스 시작은 기존 Worker(jarvis·cheongyak·fixedcost·chiply-dispatch, 06:54~07:05 KST)
- `shared/presets.ts`: 4개 서비스 설명·힌트의 “카카오 발송/브리핑”을 “digest 기록(카톡은 아침 브리핑 허브가 1건)”으로, 시각을 Worker 시작 시각(JARVIS 06:54·청약/고정비 06:55·CHIPLY 06:56)으로, 이벤트를 `any`(주 실행이 `workflow_dispatch`)로 정정. MorningBrief 허브 프리셋 `morningbrief` 추가(daily.yml, 07:12, 유예 150분, 우선순위 높음)
- 문서: `docs/GITHUB_SETUP.md` 브리핑 cron·통합 설명, `docs/KAKAO_SETUP.md` 앱 공유 예시, README 소개·남은 작업, `package.json` 설명의 HQ 보고서 시각(07:00 → 08:00, 실제 값과 일치)
- 바꾸지 않은 것: HQ 판정 로직(Actions 실행 결과 기준, 이벤트로 거르지 않음)·HQ 자체 08:00 보고서·D1·migration. HQ는 서비스의 `state` 브랜치·run_state·digest를 읽지 않아 새 필드(`mode`·`completed`) 대응은 필요 없다(`state` 브랜치는 하루발견 `history.json`만 읽음)
- 푸시: `795ca0a`·`a750ddb` → origin main, CI(run 47983982024) 성공(타입·lint·vitest 200·빌드·Worker 드라이런)
- 운영 반영(사용자 승인):
  - GitHub 토큰 “AI Automation HQ” 저장소 목록에 MorningBrief 추가(11 → 12개, 권한·만료일·토큰 값 유지, Chrome에서 사용자 sudo 재인증 후)
  - `npm run deploy`: migration 적용할 것 없음, Worker 버전 `78de85d7`, `/api/health` 200. 배포 빌드에는 같은 시각 다른 세션이 커밋한 `2ac5d56`(프로젝트별 아이콘 UI)이 함께 들어감 — 해당 커밋 포함 상태로 lint·타입·vitest 200개 통과 확인
  - 프로젝트 ID 15 `morningbrief`는 이미 등록돼 있어(설정이 프리셋과 같음) 연결 테스트만 실행 → 연결 정상, 실행 7건 성공 수집. 상태 ‘확인 불가’는 다음 스케줄러 판정에서 갱신
  - 대시보드 프로젝트 수정으로 기존 4개 기대 시각·설명 변경: CHIPLY 07:07 → 06:56, 청약 07:07 → 06:55, 고정비 07:07 → 06:55, JARVIS 06:47 → 06:54(설명은 “digest 기록, 카톡은 아침 브리핑 허브”). 이벤트 설정(`schedule`)은 판정에 쓰이지 않아(이벤트로 거르지 않음) 그대로 둠
  - 장애 확인: 열린 장애는 하루발견 미시작 반복 1건뿐. 청약 #52·고정비 실행 시간 이상 징후는 해결됨
- 푸시 전 전수 검사: lint·타입 검사 통과, vitest 200개 통과, Playwright e2e 26개 통과, 앱 빌드·Worker 드라이런 빌드 통과, 로컬 샘플 모드에서 “기존 저장소에서 추가” 목록의 새 문구·MorningBrief 표시 확인
- e2e 안정화: 전체 병렬 실행 시 첫 로그인 직후 개요가 “불러오는 중”에서 5초를 넘겨 파일마다 첫 테스트 3개가 실패하던 문제(이번 변경과 무관, 두 번 재현) → `tests/e2e/nav.ts` 로그인 대기만 20초로 늘림

### 2026-12-12 (아침 브리핑 미수신 조치)
- 증상: 12-11·12-12 아침 ‘아침 브리핑’ 카톡이 오지 않음. HQ의 MorningBrief(`Logic-Phantom/MorningBrief`, ID 15, 07:12·유예 150분)와 칩플리·청약·고정비는 ‘주의(예정 실행 기록 없음)’, 08:00 보고서는 유예 시간 안이라 ‘14개 모두 정상’으로 나감
- 구조(MorningBrief ROLLOUT 3단계 진행 중): 자비스·칩플리·청약·고정비는 Variables `DELIVERY_MODE=digest`라 개별 카톡을 보내지 않고, 허브 MorningBrief가 카톡 1건을 보낸다. 정시 실행은 Cloudflare Worker `morning-dispatch`(06:50 4개 서비스 · 07:02 허브)가 `workflow_dispatch`로 건다
- 원인: 12-10 09:08 KST에 `morning-dispatch`를 배포(이때 `chiply-dispatch` 삭제)했지만 Worker Secret `GITHUB_TOKEN`이 비어 있어 dispatch가 매번 인증 실패. 백업인 GitHub `schedule`(07:12~08:10)은 8~13시간 늦게 시작돼 10시 이후 실행은 카톡을 생략하므로 그날 카톡이 아예 없었다. 자비스는 기존 `jarvis-dispatch`(06:54)로만 돌았다
- 오늘 조치: 칩플리·청약·고정비 `daily.yml` 수동 실행(성공) → MorningBrief 수동 실행. 첫 시도는 카카오 토큰 갱신 `ConnectTimeout`으로 실패, 재실행에서 발송 성공(자비스·고정비·청약 ok, 칩플리 partial, 122자)
- 재발 방지: fine-grained 토큰 `morning-dispatch` 새로 발급(5개 저장소 JARVIS·CHIPLY·SubscriptionRadar·FixedCost·MorningBrief, Actions RW + Metadata R, 만료 없음) → `npx wrangler secret put GITHUB_TOKEN --name morning-dispatch`로 등록, `wrangler secret list`에서 확인. 토큰 값은 사용자가 직접 붙여 넣음
- 남은 확인: 12-13 아침 자동 실행(위 남은 작업 0-1). 이후 ROLLOUT대로 `jarvis-dispatch`·`fixedcost-dispatch`·`cheongyak-dispatch` 정리 검토(12-12 06:55엔 고정비·청약 dispatch도 없었음)
- HQ 개선 여지: 허브가 안 돌아도 08:00 보고서 시점엔 유예 안이라 ‘정상’으로 나가고, 이후 ‘주의’는 카톡 알림이 없다. 브리핑처럼 매일 받는 결과물은 미실행을 더 빨리 알릴 방법이 필요

### 2026-12-13 (IssueFlow 게시 누락 조치)
- 증상: IssueFlow(`Logic-Phantom/IssueFlow-`, ID 13) `daily` 실행 3건(03:53 schedule · 07:02 dispatch · 11:17 schedule)이 모두 실패(종료 코드 3 = REVIEW_REQUIRED). 12-13 Threads 글이 올라가지 않음. HQ는 실패로 정상 감지
- 원인: 03:53 실행(12-12 19:40 schedule이 8시간 늦게 도착)에서 Gemini가 비유만으로 된 제목("다 같이 달리고 있는데, 왜 나만 제자리일까")을 써서 품질 검사 ‘제목-본문 일치’ 실패(2-gram 겹침 0.06 < 0.15, 정책 검사는 통과). IssueFlow는 검수 보류가 하나라도 있으면 그날 다시 만들지 않아 07:02·11:17 실행도 같은 이유로 멈춤. 로그는 Chrome(GitHub 로그인)에서 확인
- 조치(IssueFlow `e5368a7`, 검사 기준은 그대로): ① 작성 프롬프트에 ‘제목 핵심 단어를 본문에 다시 쓰기’ 규칙 ② 품질만 떨어진 Gemini 초안은 실패 사유를 담아 같은 실행에서 최대 2회 재작성 ③ 품질 사유로만 보류된 날은 다음 실행에서 새 콘텐츠를 1회 생성(정책 위반 보류는 계속 사람 확인). 테스트 5개 추가, IssueFlow README 작업 내역 기록
- 수동 실행(run 49063612938)으로 보류 콘텐츠를 새로 만들어 12:53 KST 게시 성공(media `18021631598967612`). 새 재생성 경로 실동작 확인
- HQ 쪽 변경 없음(프리셋·판정 로직 그대로)

### 2026-12-14 (MorningBrief 예약 누락 경고 정리·조기 감지)
- 증상: 10:20 KST MorningBrief(ID 15) ‘최근 5회 예정 중 3회 유예 시간(150분) 안에 시작하지 않음’(심각)·장애 #74 새로 등록. 누락은 12-10~12(dispatch 토큰 누락, 위 12-12 기록)이고 12-13·14는 07:02 dispatch로 정시 실행 중이었다
- 원인: 예약 누락은 판정 회차가 5개 모여야 판정해서, 문제가 이미 해결된 뒤에 과거 누락으로 경고가 처음 열렸다. 실패 반복과 달리 ‘복구’ 규칙이 없었다
- 수정 1(`417f338`, 버전 `1095189a`): 누락 뒤 최근 2회가 연달아 제시간에 시작하면 복구로 보고 반복 누락을 올리지 않음(`MISS_RECOVERY_ON_TIME`). 배포 후 10:50 점검에서 #30·장애 #74 자동 해결 확인
- 수정 2(위 ‘HQ 개선 여지’ 반영): 중요도 높음 프로젝트는 가장 최근 예정 회차가 2회 연속 누락되면 표본이 5회 미만이어도 심각으로 올려 카톡 즉시 알림(`HIGH_PRIORITY_MISS_STREAK`). 보통 중요도·커밋 감시는 기존 기준 그대로

### 2026-12-15 (개요 대시보드 차트 조작 4종)
- 계기: 대시보드 조작 기법 8가지(크로스 필터·드릴다운·기간 선택·범례 토글·구간 확대·크로스헤어·기간 비교·왓이프) 검토. 기간 선택·드릴다운·범례 토글·구간 선택(모자이크 드래그)은 이미 있었고, 없던 4가지를 추가. 구간 확대는 최대 30일이라 효과가 작아 보류
- **크로스헤어 동기화**: 실행 추이(일별)와 이상 징후 추이의 툴팁이 같은 날짜에서 함께 움직임(Recharts `syncId`, 날짜 값 매칭). 모자이크 칸을 가리키면 그 날짜 열이 강조되고 실행 추이에 기준선 표시
- **기간 비교**: `/api/overview/stats`가 바로 앞 같은 길이 기간(`previous`: dates·daily·프로젝트별 cells)도 집계. 실행 추이에 성공률(%p)·실행 수·실패 수 증감과 이전 기간 전체 실행 점선(‘이전 기간’ 버튼으로 끄기), 프로젝트별 막대 툴팁에 이전 기간 실행 수. 실행 수 증감은 좋고 나쁨이 없어 회색, 실패는 늘면 빨강. 24H는 비교 없음
- **크로스 필터**: ‘프로젝트별 실행 현황’ 막대를 누르면 실행 추이·운영 모자이크(다른 행 흐리게)·실행 시간 추이가 그 프로젝트로 좁혀짐. 같은 막대를 다시 누르거나 ‘필터’ 칩의 ✕로 해제, `?project=` URL에 유지. 실행 이력 이동은 선택 줄의 링크로
- **왓이프(기준 시뮬레이션)**: 실행 시간 추이의 ‘기준 시뮬레이션’에서 급증 배수(현재 2배)·최소 증가 시간(현재 2분)을 슬라이더로 바꾸면 최근 실행 중 급증 판정 수와 위치(빨간 점)를 현재 기준과 비교. 최근 100건 안에서 계산한 근사치이며 서버 판정은 바뀌지 않음
- 판정 규칙 공유: 실행 시간 급증 규칙(`durationSpike`)과 기준값을 `shared/anomaly-rules.ts`로 옮겨 서버 판정기(`detector.ts`, 기존 상수는 재수출)와 시뮬레이터가 같은 함수를 씀. 기준값을 바꾸면 양쪽이 함께 바뀜
- 기타: 실행 시간 차트 Y축 숫자 잘림 수정
- 확인: 타입체크·린트·단위/통합 테스트 202개 통과, 샘플 모드 브라우저에서 4가지 동작·콘솔 오류 없음 확인. 커밋 `c3bdabf`, 배포 버전 `e44c2078`(배포 후 새 화면 번들·통계 API 응답 확인)

### 2026-12-15 (랭 읽기 스냅샷 추가 — 브랜치 `feat/rang-snapshot`)
- 계기: 개인 비서 랭(Rang)이 "HQ 괜찮아?", "어제 릴스 올라갔어?"에 답할 수 있게 읽기 전용 스냅샷 하나를 연다
- `GET /api/v1/rang/snapshot`(`worker/src/routes/rang.ts`): 활성 프로젝트 상태, 미해결 장애 10건, 최근 게시 10건. 쓰기·재실행 경로 없음
- 확인 방식: 헤더 `x-rang-link`를 새 비밀 `RANG_LINK_SECRET`과 상수 시간 비교. 비밀이 없거나 틀리면 404(존재를 드러내지 않음). 랭은 Service Binding으로만 부른다
- 기존 라우트·세션 정책은 그대로. `app.ts`에 라우트 등록 한 줄, `env.ts`에 비밀 이름 한 줄
- 확인: `tests/integration/rang.test.ts` 4개 추가(비밀 없음·틀림·세션만 있음 → 404, 응답에 프로젝트 비밀 암호문 없음), 전체 206개·타입체크·린트 통과

### 2026-12-16 (DevVibe 반복 누락 오탐 조치)
- 증상: DevVibe에 MISSED_RUN과 REPEATED_MISS(심각)가 걸림. 실제로는 Claude Code 루틴이 12-13~15에 정상 실행됐고, 바뀐 것이 없어서(`변경 없음`) 커밋하지 않았음
- 원인: 커밋 감시가 예정 회차 3번 연속 공백을 누락으로 봄. 변경 없는 날이 사흘 이어지는 일은 흔함
- 조치(`d0f0a4b`, 버전 `1e48e977` 배포): `COMMIT_WATCH_MISS_STREAK` 3 → 7. 커밋 감시의 반복 누락은 주의(WARNING)까지만 올림(커밋 없음만으로는 정상 종료와 루틴 정지를 구분할 수 없음). 테스트 206개·타입체크·린트 통과

### 2026-12-17 (GitHub 프로필 Snake 실패 재실행)
- 증상: 08:00 보고서 이후 GitHub 프로필(`Logic-Phantom/Logic-Phantom`, ID 8) ‘최근 실행 실패(Generate Contribution Snake)’. 나머지 13개 프로젝트 정상, 12-17 보고서는 08:00:07 발송 완료
- 원인: run 49899743818(12-17 05:40 KST schedule)이 `platane/snk` 이미지를 받다가 Docker Hub 인증 토큰 요청 `429 Too Many Requests`로 3회 재시도 모두 실패. 일시적 외부 오류(직전 3회 성공)이며 워크플로·HQ 문제 아님
- 조치: 실패 job 재실행(`gh run rerun --failed`) → 21초 만에 성공. 09:00 KST 동기화에서 HQ 상태 ‘정상’으로 반영 확인
- HQ·프로필 저장소 코드 변경 없음. 같은 429가 반복되면 Snake 워크플로를 Docker 이미지 대신 `Platane/snk/svg-only@v3`(JS 액션)로 바꾸는 것을 검토

### 2026-12-21 (이상 징후 점검)
- CloudRepo ‘3시간 넘게 실행 중’ 오탐: 백업 중 Mac이 꺼져 완료 보고가 없는 heartbeat 실행 3건(12-18 06:43 · 12-19 09:14 · 12-20 08:58)이 `running`으로 남아, 이후 백업이 성공해도 장애가 다시 열렸다. 12-21 백업은 07:00·19:32 모두 성공. → 더 늦게 시작한 heartbeat 실행이 끝났으면 끊긴 실행은 판정에서 제외(`isAbandonedHeartbeat`, `HEARTBEAT_STUCK`에도 적용)
- 08:00 보고서가 ‘확인 1’인데 요약은 ‘모든 활성 프로젝트가 정상’으로 나가던 문제 수정 → ‘확인 필요 N건’
- TechLog 미실행 오탐(12-17부터 매일 오후): GitHub 예약 지연으로 실행 공백이 11~15시간인데 기준은 10시간. 프리셋 유예 120 → 480분(운영 D1 값도 같은 날 변경)
- 팩폭AI 07:00 미실행(실제 문제): Claude 예약 작업 “FactBokAI 07:00 게시 트리거”에서 자동 모드 안전 검사가 `python3 scripts/dispatch_daily.py`를 차단해 dispatch가 없었다. 백업 schedule이 10:03에 릴스 게시(media `18185742220440305`). 예약 작업 권한은 사용자 결정 필요

### 2026-12-22 (이상 점검)
- TechLog ‘실행 시간 61.8배(19분)’ 심각 오탐(02:50 KST 카톡 발송): 하루 4회 중 3회가 ‘오늘 글 있음’으로 15초 만에 끝나 중앙값이 18초였다. 해당 실행은 Gemini 503 재시도로 길어졌지만 글 작성·배포까지 성공했고 평소 작성 시간(2~30분) 범위. → 실제로 작업한 실행끼리만 비교(`comparableDurations`). 11월 이후 실행 1,655건 재현: 급증 32 → 24건, 심각 11 → 5건(Snake 184분 등 실제 이상은 유지)
- 1분 미만 중앙값이 ‘0분’으로 표시되던 문구를 초 단위로 수정
- 백업 스케줄러 동기화 3회 → 4회: GitHub 감시 13개인데 한 번에 최대 12개만 갱신했다
- 개발 의존성 취약점 11건(cross-spawn 치명 1 포함) `npm audit fix`로 갱신. 운영 의존성은 0건
- E2E 4건 실패 정리: 1건은 개요 개편(12-15)으로 ‘전체 프로젝트’ 문구가 두 곳이 된 선택자 문제(테스트 수정), 3건은 로컬 샘플 데이터가 15일 지나 최근 실행·이상 징후가 비어 생긴 것 → E2E 전에 `npm run demo:reset`으로 샘플을 새로 만든다
- 팩폭AI: 12-21에 막혔던 07:00 실행이 12-22에는 07:07(workflow_dispatch)에 정상 실행
- 검증: 타입체크·린트 통과, 단위/통합 테스트 209개, E2E 26개 통과, CI 통과
- 운영 반영: 커밋 `1b1b88f`, 배포 버전 `8b3be677`(migration 없음). 배포 후 백업 스케줄러를 수동 실행해 5회 호출 모두 200, GitHub 감시 13개 전부 갱신, 활성 프로젝트 14개 모두 정상 확인
- 남은 확인: TechLog가 다음에 실제로 글을 쓰는 실행(보통 01~03시 KST)에서 심각 알림이 다시 나오지 않는지

### 2026-12-23 09시 ‘새 장애’ 4건 오탐 — 두 앱이 새벽에 멈춘 사고

- 증상: 09:00에 기묘한 기록·팩폭AI·청약·고정비가 ‘예정 실행 시간이 지났지만 새 실행 기록이 없습니다’로 열리고 10~30분 뒤 닫힘. 실제로는 네 프로젝트 모두 06:34~07:06에 정상 실행
- 원인: 랭의 알람이 12-22 20:52부터 약 6시간 헛돌아 D1 쓰기를 하루 7.9만 행 썼고, HQ 2.6만 행과 합쳐 계정 하루 한도(10만 행)를 넘음 → 두 앱의 쓰기가 09:00(UTC 0시)까지 실패 → 깨어난 HQ가 GitHub 기록을 가져오기 전에 미실행으로 판정
- 미실행 판정은 **GitHub 기록을 가져온 시점까지만** 한다(`classifier.ts`). 수집이 실패하면 수집 오류로만 알린다
- 바뀌지 않은 실행 기록은 다시 쓰지 않는다(`runs.ts`). 하루 쓰기 2.6만 행 중 2.3만 행이 같은 내용 재기록이었다
- 실행 시간 급증은 5분 이상 늘었을 때만(이전 2분). IssueFlow 3분 17초 정상 작업이 ‘3.8배’로 올라온 오탐
- 랭 스냅샷의 장애에 프로젝트 이름·번호 추가(`projectId`, `projectName`)
- 랭 쪽 수정(알람 헛돌기 차단·지난 장애 자동 닫기)은 Rang 저장소에 있다

### 2026-12-23 개요 화면에 ‘오늘 자동화 요약’ (배포 완료)

- 기묘한 기록·팩폭AI·IssueFlow·하루발견이 실행 로그에 남기는 공통 실행 요약(`RUN_SUMMARY_JSON=`)을 읽어 한 카드에 보여 준다: 결과, 실제로 답한 모델, 대체 모델 사용, 조용한 모델 교체, 성과 수집 이상
- 끝난 실행 1건당 한 번만 읽는다(동기화 때 프로젝트별 1건, 최근 48시간). GitHub 호출은 새 실행마다 2~3회 늘어난다. 재실행하면 다시 읽는다
- 로그 원문은 저장하지 않고 검사를 통과한 10개 항목만 `runs.metrics_json`에 둔다. **DB 변경 없음**. 로그 저장소 주소에는 토큰을 보내지 않는다
- 요약이 없으면 정상으로 보이지 않게 이유를 적는다(오늘 실행 없음·읽는 중·요약 없음·읽을 수 없음·로그 못 읽음). 읽기에 실패해도 동기화·연동 상태·장애 판정·알림은 바뀌지 않는다
- 주요 파일: `shared/run-summary.ts`, `worker/src/services/github/run-summary.ts`, `worker/src/services/github/client.ts`, `src/components/AutomationRuns.tsx`
- 검증: 타입체크·린트·빌드 통과, 단위/통합 테스트 222개(10개 추가), E2E 26개 통과. 실제 하루발견 로그 1건을 같은 코드로 읽어 확인. 360px·1280px 화면 확인
- 배포: 버전 `3a23c63c`(직전 `7465ade7`), 원격 DB 변경 없음. 운영에서 네 저장소의 로그를 모두 읽었고 권한 오류는 없었다
- 프로젝트를 10분마다 3개씩 돌아가며 동기화하므로 실행이 끝난 뒤 카드에 나오기까지 최대 40분쯤 걸린다
- 미확인: 기묘한 기록의 첫 요약(병합 뒤 실행이 아직 없음), Gemini를 실제로 쓴 실행의 요약
- 요약 형식이나 대상 저장소를 바꾸면 `shared/run-summary.ts`도 함께 바꾼다

### 2026-12-29 08시 보고서 ‘이상 2’ 조치

- IssueFlow ‘실행 시간이 계속 늘고 있습니다(55초 → 3분)’: **오탐**. 점검만 하는 50초 실행과 글을 쓰는 3분 실행이 섞여 있는데, 최근 5회(184·53·48·170·280초)에 긴 실행이 3번 들어가 중앙값이 바뀌었다. 280초는 글 작성이 아니라 우분투 미러가 느려 폰트 10MB를 받는 데 213초가 걸린 것
  - 최근 5회 중 4회 이상이 실제로 느릴 때만 증가 추세로 본다(`DURATION_TREND_MIN_SLOW_RUNS`). 11월 이후 실행 1,986건 재현: 새로 열림 13 → 8건, IssueFlow 오탐 2건은 사라지고 5회가 고르게 느려진 추세는 유지
  - IssueFlow·기묘한 기록 워크플로는 받아 둔 폰트를 재사용해 미러에 접속하지 않는다(각 저장소)
- 기묘한 기록 ‘평소의 2.6배(32분)’: **실제 지연**, 업로드는 성공. Gemini 두 모델이 혼잡해 단계마다 최대 120초씩 다시 기다렸다. 한 실행에서 혼잡이 2번 나온 모델은 건너뛰게 고쳤다(StrangeRecords 저장소). HQ 판정은 맞으므로 바꾸지 않았다
- 검증: 타입체크·린트 통과, 단위/통합 테스트 223개(1개 추가)

### 2026-12-29 조랭이(ImJR, TikTok) 감시 추가

- 강아지 AI 영상을 매일 만들어 TikTok에 예약하는 `Logic-Phantom/ImJR`을 감시한다. 분류 `tiktok`(DB 제약 없음, migration 불필요)·프리셋 `imjr`·전용 아이콘 추가, AI 에이전트가 ‘틱톡’을 알아듣게 함
- 기대 시각 09:10, 유예 720분(21:10까지). GitHub 예약이 3~8시간씩 늦어 짧은 유예로는 매일 오탐이 난다. 21:10에 알리면 다음 날 07:30 게시 전에 직접 실행할 수 있다
- ImJR이 공통 실행 요약 v1을 남기므로 ‘오늘 자동화 요약’ 대상에 추가. 영상이 검수에서 보류된 날은 실행이 성공이어도 ‘확인 필요’로 보인다
- HQ는 Actions 실행만 본다. TikTok에 실제로 올라갔는지는 확인하지 않는다
- 검증: 타입체크·린트 통과, 단위/통합 테스트 226개(3개 추가)
- 운영 반영: 배포 버전 `f66f0f23`(migration 없음) → 원격 D1에 `imjr`만 등록(ID 16) → 09:20 KST 첫 동기화에서 실행 4건 수집, 실행 요약 읽기 성공, 판정 ‘정상’. 공개 저장소라 GitHub 토큰 저장소 목록은 바꾸지 않았다(HQ에서 실패 작업을 재실행하려면 토큰에 ImJR을 추가해야 할 수 있음)
- 미확인: 첫 예약 실행(2026-12-29 오후 예상)이 09:10 회차로 잡히는지

### 2026-12-29 ‘성공했지만 일부 실패’가 이어지면 알리기

- 이유: 고정비 레이더의 Gmail 로그인이 12-20부터 매일 거부됐는데 GitHub 실행은 ‘성공’이라 HQ에는 열흘 동안 ‘정상’으로 보였다
- 새 이상 징후 `PARTIAL_STREAK`(13번째 유형): 실행이 남긴 요약이 같은 원인 코드로 2일 이상 연달아 `PARTIAL`·`BLOCKED`면 ‘주의’로 알린다. 하루에 여러 번 돌면 그날의 마지막 요약을 쓰고, 요약이 없는 실행은 건너뛴다. 대시보드와 08:00 보고서에 나오고 즉시 카톡은 보내지 않는다
- 고정비 레이더(FixedCost)를 ‘오늘 자동화 요약’ 대상에 추가. 고정비가 남기는 원인 코드는 `gmail_login_required`처럼 무엇을 해야 하는지 알 수 있는 이름이다
- 주요 파일: `worker/src/services/anomaly/detector.ts`, `worker/src/services/ops/dataset.ts`, `shared/ops.ts`, `shared/run-summary.ts`. DB 변경 없음
- 검증: 타입체크·린트 통과, 단위/통합 테스트 229개(3개 추가)
- 배포: 2026-12-29 운영 배포(버전 `c46760c1`, 이전 `f66f0f23`). 화면과 `/api/health` 200, 프로젝트 15개 정상 확인
- 미확인: 실제 감지. 고정비 요약은 12-30 아침부터 쌓이므로 Gmail을 고치지 않으면 12-31에 처음 뜬다

### 2026-12-29 — 4.0 게시 추적

- 이유: 실행이 ‘성공’이어도 글이 실제로 올라갔는지 HQ에서 볼 수 없었다
- 저장소 5곳의 기존 기록에서 예약·게시·실패·보류를 읽고, 기묘한 기록은 YouTube에서 영상을 직접 찾아 ‘실제 게시 확인’으로 바꾼다. 다른 저장소는 읽기만 했고 고치지 않았다
- 화면: 개요 ‘오늘 자동화 요약’에 게시 줄, ‘콘텐츠 게시’에 예약·확인 필요 구분과 이유, 프로젝트 상세에 ‘게시 기록’, 보고서·08:00 카톡에 게시 요약
- 이상 징후 2종 추가(14·15번째): `PUBLICATION_OVERDUE`(예약 후 24시간 미확인), `PUBLICATION_NOT_FOUND`(영상이 계속 안 보임). 둘 다 ‘주의’까지만
- 랭 스냅샷: 기존 필드 그대로, `publications` 추가. `recentPublications`에는 실제로 올라갔거나 실패한 글만 나온다(예약·보류 제외)
- 달라지는 점: 저장소가 **게시 실패**를 기록하면 기존 판정 기준대로 프로젝트가 ‘실패’가 되고 카톡이 올 수 있다. 지금까지는 기록이 없어 잡히지 않던 실패다
- 주요 파일: `worker/src/services/publications/`, `shared/publications.ts`, `worker/migrations/0004_publication_tracking.sql`(열 추가만)
- 배포: 14:06 KST, 버전 `8187eba3`(이전 `c46760c1`). 되돌릴 때는 Worker만 이전 버전으로 돌리면 된다. 배포 전 D1 북마크 `000019fe-00000000-00005150-c5b2aa842a3048f71661f6419e1fb229`
- 운영 확인: 하루발견 22건(14:10, 모두 예약·확인 불가), ImJR 3건(14:20, 예약 1·보류 2) 수집. 프로젝트 15개 정상, 열린 장애 0건
- 배포 뒤 발견: 팩폭AI는 비공개 저장소라 기록 파일을 읽으려면 토큰에 `Contents: Read`가 필요한데 HQ 토큰에는 없다(위 ‘운영 정보’ 기준, 운영 오류는 아직 직접 보지 않음). 개발 때 PC의 `gh` 로그인으로 확인해 놓쳤다. 권한을 늘리지 않고 이미 읽는 실행 로그의 `PUBLISHED:` 줄을 쓰도록 고쳤다
- 수정분 배포: 14:22 KST, 버전 `2015a7a1`(DB 변경 없음). 14:30 회차에서 팩폭AI 동기화 정상, 프로젝트 15개 정상, 동기화 오류 0건

### 2026-12-29 — ‘확인 필요’와 ‘확인 불가’ 나눠 세기

- 이유: 운영 화면의 ‘확인 필요 16’ 중 15건이 확인할 방법이 없는 하루발견의 지난 Facebook 글이라, 살펴볼 1건이 묻혔다. 08:00 카톡의 ‘확인 전’에도 매일 1건씩 더해질 상태였다
- ‘콘텐츠 게시’의 분포와 필터에 ‘확인 불가’를 따로 두고, 카톡 ‘확인 전’과 랭 `needsCheck`에서는 뺐다. 글 목록과 “직접 확인해 주세요” 안내는 그대로다
- 집계에 `uncheckable`을 추가했다(랭 `last24h`, 보고서 상세). 기존 필드 이름은 그대로고 `unconfirmed`는 확인 불가를 뺀 수가 된다
- 주요 파일: `worker/src/services/publications/summary.ts`, `worker/src/routes/rang.ts`, `src/pages/PublicationsPage.tsx`. DB 변경 없음
- 검증: 타입체크·린트·빌드 통과, 단위·통합 테스트 274개(1개 추가), E2E 27개
- 배포: 15:06 KST, 버전 `c3f704fa`(이전 `2015a7a1`, DB 변경 없음). 되돌릴 때는 Worker만 이전 버전으로 돌리면 된다
- 운영 확인: ‘콘텐츠 게시’가 ‘확인 필요 16’에서 ‘확인 필요 1 · 확인 불가 15’로 바뀜. 15:10 회차 동기화 오류 0건, 프로젝트 15개 정상, 열린 장애 0건, 랭 연동 정상
- 미확인: 08:00 카톡의 실제 문구(12-30 첫 확인), 팩폭AI·IssueFlow·기묘한 기록의 첫 게시 기록 수집(12-30 아침)
