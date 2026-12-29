# 아키텍처

## 구성

```text
사용자(브라우저 / 카카오톡 나와의 채팅)
        │ HTTPS
┌───────▼─────────────────────────────────────────────┐
│ Cloudflare Worker  (automatehq)                      │
│  ├─ Static Assets: React 대시보드(dist/client, SPA)  │
│  ├─ Hono REST API  /api/*                            │
│  │   ├─ 공개(서명 검증): /api/webhooks/github,        │
│  │   │   /api/v1/heartbeat/*, /api/v1/events,        │
│  │   │   /api/v1/maintenance/callback, 카카오 콜백   │
│  │   └─ 관리자(세션+CSRF): 나머지 전부               │
│  └─ scheduled(): Cron "*/10 * * * *" (UTC)           │
│       ├─ GitHub Actions 폴링(회당 3개 프로젝트)       │
│       ├─ 전 프로젝트 판정 + incident 열기/닫기        │
│       ├─ 08:00~22:00 KST 미발송 일일 보고서 발송      │
│       └─ 장애 즉시 알림(쿨다운)·정리 작업             │
└───────┬───────────────┬───────────────┬─────────────┘
        │               │               │
   D1 (SQLite)     GitHub REST     Kakao OAuth/메시지 · Claude Routine fire
```

- **기존 프로젝트는 건드리지 않는다.** HQ는 GitHub API·Webhook·Heartbeat 계약으로만 연결한다.
- 무거운 작업(영상 인코딩, AI 추론)은 HQ Worker에서 하지 않는다.

## 디렉터리

| 경로 | 책임 |
|---|---|
| `src/` | React 대시보드(화면·차트). `@shared` 별칭으로 공용 상수·스키마 사용 |
| `worker/src/routes` | HTTP 경계(입력 검증·인증·응답 형식) |
| `worker/src/services/*` | 도메인 로직: github, heartbeat, kakao, claude, monitoring, incidents, reporting, publications, maintenance, usage, **anomaly, analysis, runbooks, health, integrations, ops**(2.0) |
| `worker/src/repositories` | D1 접근(감사 로그·설정·잠금·호출 제한·연동·프로젝트) |
| `worker/src/security` | AES-GCM·HMAC·PBKDF2·세션/CSRF·마스킹 |
| `worker/src/scheduler` | Cron 한 번에 하는 작업 묶음 |
| `worker/migrations` | D1 스키마 |
| `shared/` | 상수·Zod 스키마·프로젝트 등록 제안(presets) |
| `tests/` | unit / integration(실제 migration을 Node SQLite에 적용) / e2e(Playwright) |

## 상태 판정(monitoring/classifier.ts)

순수 함수. 입력은 프로젝트 일정(주기·시각·시간대·유예), 최근 run, 게시 기록, 연동 상태, 수집 오류, 외부 incident.

| 결과 | 조건(우선순위 순) |
|---|---|
| FAILED | 최근 완료 run 실패 · 최근 게시 실패 · high 이상 외부 incident |
| ATTENTION | 예정+유예 경과 후 실행 없음(MISSED_RUN) · 3시간 넘게 실행 중(완료 보고 없이 끊긴 heartbeat는 이후 실행이 끝나면 제외) · 수집 실패 · 연동 오류 · 게시 확인 대기 |
| UNKNOWN | 소스 미연결 · GitHub 토큰 없음 · 데이터 없음 · 등록 후 24시간 기준선 |
| NORMAL | 위에 해당 없고 최근 성공 기록 있음 |

- 예정일이 아닌 날(평일 일정의 주말 등)은 미실행으로 보지 않는다.
- 예정 시각 60분 전부터 시작한 실행도 그 회차로 인정한다(수동 재실행 포함).
- 집계는 활성 프로젝트만, 프로젝트당 1회만 센다. UNKNOWN은 NORMAL에 넣지 않는다.

## Incident

- fingerprint `project:{id}:{사유}`로 묶고, 미해결 incident는 fingerprint당 하나(부분 unique index).
- 판정 사유가 사라지면 자동 해결(복구). 인증 오류·서명 불일치 같은 이벤트성 incident는 별도 fingerprint(`integration:github:AUTH_INVALID` 등).
- 즉시 알림: 새 high 이상·심각도 상승·복구만, fingerprint별 쿨다운(기본 3시간), 여러 건을 한 메시지로 묶음.

## 08:00 KST 보고서

아침에 받아 보도록 08:00에 보낸다(2026-11-16 07:00 → 12:00, 2026-11-18 12:00 → 08:00 변경). 시각은 `shared/constants`의 `DAILY_REPORT_HOUR`·`DAILY_REPORT_CATCHUP_END_HOUR` 두 값으로만 정한다.

1. Cron(10분 간격, UTC) → Asia/Seoul 시각 계산
2. 08:00 ≤ 현지 시각 < 22:00 이고 `daily_reports.report_date_local`에 sent 없음 → 진행(지연 복구)
3. 잠금(`job_locks`) → 판정 → 보고서 JSON → 카카오 메시지(200자 이하 한 건)
4. 토큰 갱신(필요 시) → 나에게 보내기 → 결과를 `daily_reports`·`notification_deliveries`에 기록
5. 실패 시 다음 Cron에서 재시도(최대 3회). 재인증 필요·미설정은 즉시 종료 상태로 남김.

## AI Operations(2.0)

```text
Monitoring(기존 판정) ─▶ Anomaly Detection(규칙, 30분) ─▶ Incident(심각만) ─▶ AI 분석(규칙 + Routine)
   ─▶ Runbook 권장 ─▶ 사용자 승인 ─▶ 실행 ─▶ 복구 검증(다음 동기화) ─▶ 감사 로그
```

| 단계 | 모듈 | 기록 |
|---|---|---|
| 이상 징후 | `services/anomaly`(detector 순수 함수 + service) | `anomalies`·`anomaly_observations` |
| 장애 연결 | `anomaly/service.linkIncident` → 기존 `raiseIncident`(fingerprint 공유) | `incidents`(category `ANOMALY_*`, 상태 판정에는 미반영) |
| AI 분석 | `services/analysis`(collector·rules) + 기존 `startMaintenance`·결과 회신 | `ai_analyses` |
| 복구 | `services/runbooks`(정의는 `shared/ops.ts`) + 기존 `rerunWorkflow` | `runbook_executions`, 감사 로그 |
| 건강 점수 | `services/health` | `project_health_snapshots` |
| 연동 관리 | `services/integrations/health` | 기존 `integrations.metadata_json`·`settings` |
| 알림·요약 | `services/ops`(alerts·summary) | `notification_deliveries`(type `ops_alert`) |

스케줄러(`scheduler/index.ts`의 `runOpsSteps`)는 기존 단계(동기화·판정·보고서·장애 알림·정리)가 끝난 뒤 독립 단계로 돈다: 매 tick 복구 검증·분석 시간 초과 정리, :20/:50 이상 징후 점검, :30 건강 점수 스냅샷·만료 알림. 각 단계 실패는 다른 단계와 기존 작업에 영향을 주지 않는다. 기존 SchedulerAlarm·잠금 구조는 바꾸지 않았다.

자세히: [AI_ANALYSIS](AI_ANALYSIS.md) · [ANOMALY_DETECTION](ANOMALY_DETECTION.md) · [RUNBOOK](RUNBOOK.md) · [HEALTH_SCORE](HEALTH_SCORE.md) · [INTEGRATIONS](INTEGRATIONS.md)

## 게시 추적(4.0)

```text
저장소 기록(state 파일·실행 로그) ─┐
Heartbeat publication ────────────┼─▶ 상태 전이(services/publications/state.ts) ─▶ publications
                                  │        └ 달라진 것만 쓴다. 게시됨에서 뒤로 가지 않는다
YouTube oEmbed 확인(verify.ts) ───┘
```

- 실행 결과(`runs`)와 게시 결과(`publications`)를 섞지 않는다. 화면 문구는 `shared/publications.ts`의 `publicationState` 하나로 정하고 개요·게시 화면·랭·보고서·Runbook이 같이 쓴다.
- ‘실제 게시 확인’은 HQ가 플랫폼에서 직접 찾은 경우만이다. 조회 실패·404는 이유만 남기고 게시 실패로 바꾸지 않으며, 다시 올리는 기능은 없다.
- YouTube 확인은 한 회차 2건, 3시간 간격, 최대 8회, 최근 7일 글만. 확인된 글은 다시 보지 않는다(나중에 지워져도 모른다).
- 쿼리 한도: 건강 점수(:30)·아침 보고서(08:00) 회차에는 수집·확인을 쉰다. 그래도 프로젝트마다 3시간 안에 한 번은 읽는다(그보다 늦으면 `PUBLICATION_GAP` 오탐). 두 조건 모두 테스트로 고정했다.

## Mock(샘플) 모드 분리

- `wrangler dev --env demo` 는 **별도 D1 데이터베이스(`automatehq-demo`)** 를 쓴다. 운영 DB와 물리적으로 분리.
- 샘플 데이터는 `scripts/demo-reset.mjs`가 로컬 demo DB에만 넣고, 모든 이름에 `[샘플]`을 붙인다. `--remote`는 거부.
- 샘플 모드에서는 GitHub·카카오·Routine 등 외부 호출을 하지 않고, 화면 상단에 “샘플 데이터” 배너가 항상 보인다.
