# AI 장애 분석 Copilot

장애가 생기면 HQ가 운영 데이터를 모아 **원인 후보와 해결 방법**을 정리한다. 새 유료 AI API는 쓰지 않는다. 항상 규칙 기반 분석을 먼저 하고, Claude Routine이 연결돼 있으면 같은 데이터로 상세 분석을 요청한다.

## 흐름

```text
장애(incidents) ─▶ 데이터 수집 ─▶ 규칙 기반 분석(항상) ─┬─▶ rule_done (Routine 미연결·사용 안 함)
                                                       └─▶ Routine fire ─▶ ai_requested ─▶ 결과 회신 ─▶ ai_completed
                                                                              │                 └─ 실패 회신 ─▶ ai_failed
                                                                              └─ 6시간 무회신 ─▶ ai_no_reply
```

- **실제 Routine 결과 회신이 도착해야만 ‘AI 분석 완료(ai_completed)’** 로 표시한다. fire API는 세션 생성까지만 알려 주므로 그 시점은 ‘요청됨’이다.
- Routine 호출 실패·미연결이어도 규칙 기반 분석과 관련 실행 기록 조회는 그대로 동작한다.
- 같은 장애에 진행 중(수집 중·요청됨) 분석은 하나만 허용한다(DB 부분 unique index). 분석은 덮어쓰지 않고 이력으로 쌓인다.
- 화면: 장애 상세(`/incidents/:id`) → 분석 시작·진행 상태·결과·이력·이전 분석과 비교·근거 데이터·권장 Runbook.

## 수집 데이터

| 데이터                                                 | 출처                                       | 비고                                                |
| ------------------------------------------------------ | ------------------------------------------ | --------------------------------------------------- |
| 장애 ID·fingerprint·발생/최근 시각·반복 횟수           | D1 `incidents`                             |                                                     |
| 최근 실행 20건(성공·실패·오류 코드·커밋)               | D1 `runs`                                  |                                                     |
| 관련 실행 + 이벤트(Heartbeat·재실행)                   | D1 `runs`·`run_events`                     |                                                     |
| 실패한 job·step 이름                                   | GitHub `GET /actions/runs/{id}/jobs`       | **로그 원문은 받지 않는다**(용량·비밀 값 노출 위험) |
| 최근 커밋 8건                                          | GitHub `GET /commits`                      | 마지막 성공 이후 커밋을 원인 후보 근거로 사용       |
| 이전 유사 장애(같은 category, 90일)와 그때의 분석 요약 | D1                                         |                                                     |
| 게시 상태                                              | D1 `publications`                          |                                                     |
| 실행 일정·유예·동기화 상태                             | D1 `projects`                              |                                                     |
| 유지보수·복구 실행 이력                                | D1 `maintenance_jobs`·`runbook_executions` |                                                     |
| 연동 상태·토큰 만료                                    | D1 `integrations`                          |                                                     |

접근할 수 없는 출처(GitHub 미연결·샘플 모드·권한 부족)는 **추측하지 않고** `dataAccess`에 ‘접근 불가’로 남기고 UNKNOWN에 적는다. 모든 문자열은 저장 전에 `redact()`로 토큰·비밀 값 패턴을 가린다.

## 결과 구조(`ai_analyses`)

| 구분       | 필드                                                                                              |
| ---------- | ------------------------------------------------------------------------------------------------- |
| 기본 정보  | 분석 ID, 장애 ID, 프로젝트, 요청·완료 시각, 제공 방식(`rule_based`/`claude_routine`), 상태        |
| FACT       | `facts_json` — 수집한 데이터로 확인된 사실만                                                      |
| HYPOTHESIS | `hypotheses_json` — `{ title, confidence: high/medium/low, evidence[] }`                          |
| UNKNOWN    | `unknowns_json` — 지금 데이터로 판단할 수 없는 것·접근 불가 출처                                  |
| 권장 조치  | `recommendations_json`, `recommended_runbooks_json`(등록된 Runbook key만)                         |
| 근거       | `related_runs_json`, `similar_incidents_json`, `data_access_json`                                 |
| AI 결과    | `ai_result_json` — Routine 회신(검증·마스킹 후). 회신이 없으면 NULL이며 규칙 결과로 채우지 않는다 |

신뢰도는 보수적으로 매긴다: 근거가 없으면 `low`, `high`는 직접 근거(예: GitHub가 401을 돌려줌)가 있을 때 한 건만.

## Claude Routine 연동(기존 계약 재사용)

- 호출: 기존 `startMaintenance`(AUDIT 모드, `incidentId` 포함)를 그대로 쓴다 → 같은 Routine 선택 규칙(`incident` → `audit` 용도), 시간당 10회 제한, 1시간 중복 차단, 작업별 1회용 회신 토큰.
- 프롬프트: 기존 유지보수 프롬프트의 ‘사용자 추가 지시’ 칸에 수집 사실·규칙 후보·최근 실행과 FACT/HYPOTHESIS/UNKNOWN 회신 형식을 넣는다(최대 1,800자, 마스킹).
- 회신: 기존 `POST /api/v1/maintenance/callback`에 **선택 필드 `analysis`** 를 추가했다(기존 회신 형식도 그대로 받음).

```json
{
  "jobId": 12,
  "status": "completed",
  "summary": "…",
  "analysis": {
    "summary": "…",
    "facts": ["…"],
    "hypotheses": [{ "title": "…", "confidence": "medium", "evidence": ["로그 23행 401"] }],
    "unknowns": ["…"],
    "recommendations": ["…"],
    "runbooks": ["rerun-failed-jobs"]
  }
}
```

- 근거 없는 가설은 `low`로 낮추고, 등록되지 않은 Runbook key는 버린다. AI가 준 명령·URL은 어떤 경우에도 실행하지 않는다.
- `analysis` 필드가 없으면 기존 `summary`·`findings`를 가설(신뢰도 낮음)로 옮겨 저장한다.

### 확인되지 않아 하지 않은 것

- Routine API에는 세션 상태 조회가 없다(공식 문서) → 결과는 회신으로만 받는다.
- 기존 claude.ai 루틴 프롬프트는 수정하지 않았다. 루틴이 `analysis` 필드를 보내지 않으면 HQ는 요약·발견 사항만 저장한다.

## API

| 메서드 | 경로                             | 설명                                                                                      |
| ------ | -------------------------------- | ----------------------------------------------------------------------------------------- |
| POST   | `/api/incidents/:id/ai-analysis` | `{ useRoutine, instructions? }` 분석 시작(202). 진행 중이면 409. 시간당 20회              |
| GET    | `/api/incidents/:id/ai-analyses` | 분석 이력                                                                                 |
| GET    | `/api/ai-analyses/:id`           | 분석 1건                                                                                  |
| GET    | `/api/incidents/:id`             | 기존 필드(`incident`, `maintenanceJobs`) + `analyses`·`runbooks`·`executions`·`anomalies` |

기존 `POST /api/incidents/:id/analyze`(유지보수 AUDIT 요청)는 그대로 둔다.

## 자동 실행 범위

- 스케줄러는 심각 이상 징후로 새 장애가 생기면 **규칙 기반 분석만** 자동으로 만든다(tick당 최대 1건, 외부 AI 호출 없음).
- Routine 상세 분석은 사용자가 장애 상세에서 요청할 때만 호출한다(사용량·비용 보호).
