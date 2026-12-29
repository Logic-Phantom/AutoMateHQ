# 운영 Runbook

이 문서는 두 부분이다: (1) 사람이 하는 운영 절차, (2) HQ의 **복구 Runbook 시스템**(장애 유형별로 미리 정의한 복구 조치·위험 등급·승인·검증).

## 매일 확인

1. 08:00~08:10 카카오 보고서 수신(스케줄러가 늦으면 22:00 전까지 따라잡음)
2. 미수신 시 대시보드 → ‘오늘 08:00 카카오 보고서’ 상태 확인

| 상태 | 원인 | 조치 |
|---|---|---|
| 카카오 발송 실패 + 재연결 필요 | refresh token 만료·동의 철회 | 알림 → 카카오 다시 연결 → 테스트 메시지 → “오늘 보고서 지금 보내기” |
| 카카오 발송 실패(HTTP 5xx/네트워크) | 카카오 일시 오류 | 10분 뒤 자동 재시도(최대 3회). 이후 수동 발송 |
| 보고서 없음 | Cron 미실행·잠금 | `npx wrangler tail`로 `scheduler_tick` 로그 확인 |

## 장애 유형별 조치

| 장애 | 조치 |
|---|---|
| GitHub 토큰 인증 실패(401) | 새 PAT 발급 → 연동 설정에 저장. 재연결 전 재실행 보류 |
| 권한 부족(403) | PAT 권한(Actions read/write)·저장소 범위 확인 |
| 호출 제한 | 자동 대기. 반복되면 감시 프로젝트 수·webhook 사용 검토 |
| 수집 실패 | 프로젝트 자체 실패가 아님. 연결 테스트로 원인 확인 |
| 예정 실행 기록 없음 | GitHub에서 워크플로 비활성(60일 무활동 자동 비활성 포함) 여부 확인 → 연결 테스트 경고 참고 |
| 게시 실패 | **재실행 전 플랫폼에서 실제 게시 여부 확인**(중복 게시 위험) |
| Heartbeat 서명 불일치 | secret 재발급 후 자동화 쪽 값 교체 |

## 로그

```bash
npx wrangler tail automatehq
```

로그에는 토큰이 남지 않게 마스킹된다. 오류 본문 원문을 찾지 말고 오류 코드로 판단한다.

## 백업

- 연동 설정 → 설정 내보내기(JSON, 비밀 값 제외)
- D1 Time Travel(무료 7일):

```bash
npx wrangler d1 time-travel info automatehq
```

## 비용 확인

Cloudflare 대시보드 Workers & Pages → automatehq → Metrics에서 요청·CPU를 확인하고, 필요하면 HQ 비용·사용량 화면에 수동 기록(MANUAL)한다.

---

# 복구 Runbook 시스템(2.0)

기존 승인 기반 재실행을 확장해, 장애 유형에 맞는 복구 조치를 제안하고 같은 안전 절차로 실행한다. 핵심은 **AI가 임의로 명령을 실행하지 않고, 미리 정의된 조치 중에서만 고르게 하는 것**이다. 정의: `shared/ops.ts`(`RUNBOOKS`), 실행기: `worker/src/services/runbooks/service.ts`.

Runbook 정의를 DB가 아니라 코드에 둔 이유: 실행 가능한 Action Type을 코드 리뷰·테스트를 거친 것으로만 제한하기 위해서다(DB 값 변경으로 새 조치가 생기지 않는다). 실행 기록만 D1 `runbook_executions`에 남긴다.

## 등록된 Runbook

| 장애 유형 | Runbook | 위험 | 실행 |
|---|---|---|---|
| GitHub Actions 실패 | 실패 Job 재실행 `rerun-failed-jobs` | MEDIUM | 가능(기존 재실행 절차) |
| Workflow 실패 | Workflow 전체 재실행 `rerun-workflow` | MEDIUM | 가능 |
| 예약 작업 미실행 | Workflow 수동 실행 `dispatch-workflow` | MEDIUM | **권장 조치만**(workflow_dispatch 호출기 미구현) |
| GitHub 동기화 오류 | 연결 테스트 및 동기화 `github-sync-check` | LOW | 가능 |
| Heartbeat 미수신 | 연결 상태 확인 `heartbeat-check` | LOW | 가능(조회 전용) |
| 카카오 연결 오류 | OAuth·토큰 만료 확인 `kakao-check` | LOW | 가능(메시지 미발송) |
| Routine 미회신 | 실행·회신 상태 확인 `routine-check` | LOW | 가능(Routine 미호출) |
| 게시 결과 미확인 | 게시 상태 점검(HQ 기록 기준) `publication-review` | LOW | 가능. HQ가 직접 확인하는 플랫폼은 YouTube뿐이고, 나머지는 확인하지 못하는 이유와 함께 직접 확인하라고 안내 |
| 반복 실행 시간 증가 | 최근 실행 시간 분석 `duration-review` | LOW | 가능 |
| 외부 API 오류 | 실행 로그·응답 상태 확인 `error-review` | LOW | 가능(로그 원문 제외) |
| 토큰 인증 실패 | GitHub 토큰 재발급·교체 `github-token-rotation` | HIGH | **계획만**(사용자가 직접) |

## 위험 등급·승인 정책

| 등급 | 의미 | 승인 |
|---|---|---|
| LOW | 조회·점검(데이터 변경 없음) | 확인 없이 실행. 정책(복구 Runbook 화면의 ‘LOW 점검 자동 실행’)이 켜져 있으면 장애 분석 때 1건 자동 실행 |
| MEDIUM | 외부 실행에 영향(재실행 등) | 승인 모달에서 ‘승인하고 실행’ → 확인 문구 `EXECUTE` 전송 필수 |
| HIGH | 외부 시스템·설정 변경 | 실행기 없음. 조치 계획만 보여 주고 사용자가 직접 |

기존 재실행(확인 문구 `RERUN`·idempotency key·직전 GitHub 상태 재확인·5분 중복 차단)과 같거나 더 강한 수준이다. 재실행 Runbook은 내부적으로 기존 `rerunWorkflow`를 그대로 호출한다.

## 실행 전 검증

프로젝트 존재 → 장애가 아직 유효(해결된 장애에는 MEDIUM 실행 안 함) → 대상 run이 HQ 기록상 여전히 실패(상태가 바뀌었으면 거부) → GitHub 연결 유효 → 같은 대상 진행 중 실행 없음(DB 부분 unique index) → 같은 idempotency key면 이전 결과 반환 → 승인 확인. 거부도 `rejected` 행과 감사 로그로 남긴다.

## 실행 단계와 복구 검증

`요청 접수(requested) → 실행 중(running) → 실행 완료(succeeded) / 실행 실패(failed) / 사전 검증 거부(rejected)`

외부 실행이 끝나면 `verification_status`를 따로 둔다: `결과 확인 중(pending) → 복구 성공(recovered) / 복구 실패(not_recovered) / 복구 미확인(unverified)`.

- **GitHub가 요청을 수락(201)했다는 이유만으로 복구 성공으로 표시하지 않는다.** 스케줄러가 매 tick 다음 동기화 결과를 본다: 같은 run의 새 시도(run_attempt 증가)가 성공 → 복구 성공, 실패 → 복구 실패, 6시간 안에 결과 없음 → 복구 미확인.
- 연결 테스트·동기화는 1시간 안에 관련 장애가 해결되고 수집 오류가 없어지면 복구 성공.
- 점검(LOW 조회)은 ‘점검(복구 판정 없음)’으로 결과만 남긴다.
- 복구 실패·미확인은 카카오 즉시 알림(심각), 복구 성공은 대시보드·보고서.

## 감사 로그

`runbook.executed` · `runbook.rejected` · `runbook.failed` · `runbook.verified` 에 실행 요청자, 시각, 프로젝트, 장애, Runbook ID, Action Type, 위험 등급, 트리거(수동/자동), idempotency key, 대상 run, 실패 사유, 검증 결과를 남긴다. 승인 정보·실행 전 상태·결과는 `runbook_executions`의 `approval_json`·`pre_state_json`·`result_json`에 있다.

## 화면·API

- 복구 Runbook(`/runbooks`): 목록·장애 유형·적용 프로젝트·실행 조건·위험·자동 실행 여부·최근 실행·성공/실패 횟수
- 장애 상세: 관련 Runbook(분석 권장 우선)을 바로 실행
- `GET /api/runbooks` · `GET /api/runbooks/executions` · `POST /api/runbooks/:key/execute` · `PATCH /api/runbooks/settings`
