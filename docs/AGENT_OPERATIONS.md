# Agent 운영 가이드

## 운영 반영(사용자가 직접 실행)

Agent는 새 D1 테이블이 필요합니다. 원격 Migration과 배포는 자동으로 실행하지 않았습니다.

1. 원격 D1 복구 지점 확인(기존 절차와 같음)
2. Migration 적용: `npx wrangler d1 migrations apply automatehq --remote` (0003_agent.sql: 새 테이블 4개·인덱스만 추가, 기존 데이터 변경 없음)
3. 빌드·배포: `npm run deploy`
4. 확인: `/api/health` 200, 로그인 후 `AI Agent` 메뉴 → “오늘 전체 프로젝트 상태를 확인해 줘” 실행

Secret·환경 변수 추가는 없습니다.

## 끄기(kill switch)

`AI Agent → Skill·설정 → Agent 실행 켜기`를 끄면 새 실행·스케줄러 처리가 멈추고, 진행 중 Task는 다음 처리 때 `CANCELLED`가 됩니다. 계획 미리보기는 계속 볼 수 있습니다. 설정은 `settings` 테이블의 `agent` 키입니다.

## 확인 쿼리

```bash
npx wrangler d1 execute automatehq --remote --command "SELECT id, status, intent, risk_level, created_at, updated_at FROM agent_tasks ORDER BY id DESC LIMIT 10"
```

```bash
npx wrangler d1 execute automatehq --remote --command "SELECT task_id, step_order, skill_id, status, verification_status, error_code FROM agent_task_steps WHERE task_id=(SELECT MAX(id) FROM agent_tasks)"
```

## 자주 보는 상태

| 화면 표시 | 뜻 | 할 일 |
|---|---|---|
| 승인 대기 | A2·A3 Step이 승인을 기다림 | 작업 화면에서 파라미터 확인 후 승인/거절. 24시간 지나면 만료 |
| 결과 확인 중 | 외부 요청만 수락됨 | 기존 기록이 갱신되면 자동으로 완료. 24시간 지나면 ‘확인 불가’ |
| 부분 성공 | 미연결 Skill·거절·일부 실패가 섞임 | 결과 보고의 ‘미연결’ 섹션 확인 |
| `PLAN_CHANGED` | 계획을 본 뒤 데이터가 바뀜 | 화면이 새 계획을 다시 보여 줌. 확인 후 실행 |
| `DUPLICATE_TASK` | 같은 명령이 진행 중 | 진행 중인 작업으로 이동 |
| `DUPLICATE_EFFECT` | 같은 외부 조치를 오늘 이미 실행 | 기존 실행 결과 확인 |
| `INTERRUPTED` | 외부 변경 중 Worker가 끊김 | 다시 실행하지 않음. 기존 Runbook/유지보수 화면에서 실제 결과 확인 |

## 무료 한도

- 요청당 Agent 쿼리 40개, tick당 남은 몫(최대 24개) — 호출당 D1 쿼리 50개 한도 안.
- 처리는 `:10`·`:40` tick과 화면 요청에서만. 할 일이 없으면 tick당 쿼리 3개 안팎.
- 결과(output_json)는 Step당 요약만 저장합니다. 오래된 Task 정리는 필요해지면 `housekeeping`에 추가합니다(현재 하루 수 건 수준).

## 기억(Memory)

- 사용자 등록 기억은 `confirmed`, Agent가 반복 실패에서 만든 기억은 `suggested`(근거 포함)로 들어오며 사용자가 ‘확인’해야 확정됩니다.
- 토큰·API 키·JWT·개인키·`key=value` 비밀·주민번호·카드·전화·이메일·긴 난수 문자열은 저장을 거부합니다(422).
- 삭제는 soft delete입니다.
