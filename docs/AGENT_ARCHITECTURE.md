# Personal Agent(3.0-A) 아키텍처

2.0 HQ 위에 얹은 **실행 계층**입니다. 자연어 명령을 코드에 등록된 Skill 실행 계획으로 바꾸고, 위험도에 따라 바로 실행하거나 승인을 받은 뒤 실행하고, 결과를 기존 기록으로 검증합니다. 기존 서비스·테이블을 재사용하고 새 외부 서비스·유료 API는 쓰지 않습니다.

```
명령(자연어) ──▶ 해석(규칙 기반, 무료) ──▶ 계획(서버가 생성, planHash)
                                             │
             화면: 계획 미리보기 ◀───────────┘
                    │ 실행(planHash 일치해야 함)
                    ▼
   Task(D1) ──▶ Step 실행기(요청·tick마다 쿼리 예산 안에서) ──▶ Skill(코드 등록) ──▶ 기존 서비스
                    │                                                         (evaluateAll·executeRunbook·startMaintenance…)
                    ├─ A0/A1: 바로 실행
                    ├─ A2/A3: 승인 대기 → 사용자 승인(파라미터 해시·24h) → 실행 직전 재검증
                    └─ A4: 계획에 넣지 않음
                    ▼
               검증: 기존 기록(runbook_executions·maintenance_jobs·ai_analyses) 상태를 읽어 판정
```

## 구성 요소

| 영역 | 위치 | 역할 |
|---|---|---|
| 공용 정의 | `shared/agent.ts` | 위험 등급·상태·전이표·검증 상태·한도(`AGENT_LIMITS`)·Zod 입력·DTO |
| D1 | `worker/migrations/0003_agent.sql` | `agent_tasks`·`agent_task_steps`·`agent_approvals`·`agent_memories` (새 테이블만 추가) |
| 해석 | `services/agent/planner/command-parser.ts`·`intents.ts` | 의도·프로젝트·기간·카테고리·미지원 요청 추출(순수 함수) |
| 해석기 교체점 | `planner/provider.ts` | `AgentProvider` 인터페이스. 기본은 `DeterministicProvider`(무료). 유료 LLM은 연결하지 않음 |
| 계획 | `planner/plan-builder.ts` | 의도 → Step 목록, 미지원 항목, 위험·승인 정책, 중복 Task, 참고 기억, `planHash` |
| Skill | `services/agent/skills/*` | 코드 등록 Skill만. 입력·출력 Zod 검증, 제한 시간, 재시도, effect key, 검증 함수 |
| 정책 | `policy.ts` | 위험 등급별 승인 정책, 사전 허용 목록(A2만), kill switch(`settings.agent`) |
| Task | `tasks.ts` | 생성(계획 재생성·해시 비교·중복 차단)·승인·거절·취소·조회 |
| 실행기 | `executor.ts` | lease·쿼리 예산·Step 실행·재시도·중단 복구·검증·종료 판정 |
| 요약 | `summarize.ts` | 결과 보고(섹션·하이라이트), 반복 실패 → ‘제안’ 기억 |
| 기억 | `memory.ts` | 선호·규칙·운영 사실·학습 인사이트. 비밀 값 차단, soft delete |
| API | `worker/src/routes/agent.ts` | `/api/agent/*`(관리자 세션 + CSRF) |
| 스케줄러 | `services/agent/scheduler.ts` | 기존 tick의 마지막 독립 단계 |
| 화면 | `src/pages/Agent*.tsx` | 명령·계획·작업 상세·승인·기억·Skill |

## 상태 전이

Task: `PLANNED → QUEUED ⇄ RUNNING → (WAITING_APPROVAL | VERIFYING | SUCCEEDED | PARTIAL | FAILED | CANCELLED)`, `WAITING_APPROVAL → QUEUED | EXPIRED | CANCELLED`, `VERIFYING → SUCCEEDED | PARTIAL | FAILED`. 전이는 `TASK_TRANSITIONS` 표와 `WHERE status=<이전 상태>` 조건으로만 일어납니다(동시 요청에도 한 번만).

Step: `PENDING → (WAITING_APPROVAL → APPROVED) → RUNNING → SUCCEEDED | FAILED`, 그 밖에 `SKIPPED`(거절)·`CANCELLED`.

검증 상태(Step): `REQUEST_ACCEPTED`·`STARTED`(외부 요청만 수락) → `REPORTED_COMPLETED`(파이프라인/회신 보고) · `VERIFIED_COMPLETED`(데이터·공식 API로 확인) · `PARTIAL` · `FAILED` · `UNCONFIRMED`(24시간 안에 결과 없음). **요청 수락은 완료가 아닙니다.**

Task 종료 판정: 모든 Step이 `VERIFIED/REPORTED`이고 미지원 항목이 없으면 `SUCCEEDED`, 일부만 되면 `PARTIAL`, 실행된 것이 없으면 `FAILED`.

## Workers Free 한도 대응

- D1 무료 플랜: **Worker 호출당 쿼리 50개**(`batch`는 1개로 계산), 하루 읽기 500만 행·쓰기 10만 행.
- 요청 경로: 호출당 Agent 예산 40쿼리, Step 4개. 남은 일은 Task에 남겨 두고 화면이 `/run`을 다시 호출하거나 스케줄러가 이어받습니다.
- 스케줄러: 기존 tick이 이미 쓴 쿼리를 세고(`QueryBudget` 카운터, 동작 변화 없음) `50 − 6 − 사용량` 안에서만 처리, 최대 24쿼리·Step 2개. 16쿼리보다 적게 남으면 건너뜁니다. 시각대는 기존 단계가 가벼운 `:10`·`:40` tick만.
  - 측정값(테스트 하네스): 기존 단계만 `:10/:40` ≈ 16, `:20/:50` ≈ 20, `:30` ≈ 32, 하루 첫 무거운 tick(일일 리포트·동기화) ≈ 50+.
- Queues·Vectorize·Browser Run·Containers·유료 API 미사용.

## 안전 장치

- 클라이언트는 Step을 보낼 수 없습니다. 서버가 계획을 다시 만들고 화면에서 본 `planHash`와 다르면 409 `PLAN_CHANGED`.
- 승인은 Step·파라미터 해시 단위, 24시간 만료, 실행 직전 해시·만료·무효 여부 재확인. 파라미터가 바뀌면 승인을 무효 처리하고 다시 승인 대기.
- 같은 외부 조치는 `effect_key`(예: `runbook:<key>:<incident>:<날짜>`) 부분 UNIQUE 인덱스로 하루 한 번(Task가 달라도).
- 외부 변경 Step이 실행 중 끊기면 다시 실행하지 않고 `UNCONFIRMED`. 읽기·멱등 Step만 재실행.
- 명령·AI 문자열을 SQL·Shell·코드로 실행하지 않습니다. 외부 데이터는 결과 표시용 데이터로만 다룹니다.
- 기억은 계획에 ‘참고’로만 보이며 권한·승인 정책을 바꾸지 않습니다.
