# Agent Skill 목록과 위험 정책

Skill은 코드(`worker/src/services/agent/skills/`)에 등록된 것만 실행됩니다. DB 값이나 명령 문장으로 새 Skill이 생기지 않습니다.

## 위험 등급과 승인

| 등급 | 의미 | 승인 |
|---|---|---|
| A0 | 읽기 전용 | 없음 |
| A1 | 내부 분석·초안 | 없음. 단 외부 할당량을 쓰는 호출(Claude Routine)은 승인 |
| A2 | 등록된 자동화 실행(재실행 등) | 필요. `Skill·설정`에서 사전 허용한 Runbook만 승인 없이 |
| A3 | 외부 변경(PR 초안 등) | 항상 필요 |
| A4 | 되돌리기 어려움 | 실행하지 않음(계획에도 넣지 않음) |

Runbook 위험도 매핑: LOW → A1, MEDIUM → A2, HIGH → A4.

## 연결된 Skill

| Skill | 등급 | 재사용하는 기존 기능 | 검증 |
|---|---|---|---|
| `hq.status` | A0 | `evaluateAll(persist:false)` — 판정만 다시 계산, 저장 안 함 | 데이터로 확인. 동기화 60분 넘게 늦으면 PARTIAL |
| `project.list` · `project.inspect` | A0 | 프로젝트·최근 실행·장애 | 데이터 |
| `project.health` | A0 | `computeAllHealth` | 평가 불가 구분 |
| `project.executions` | A0 | `runs` 집계(기간 1·7·14·30일) | 데이터 |
| `anomaly.list` · `anomaly.inspect` | A0 | `listAnomalies`·`getAnomaly` | 데이터 |
| `incident.list` · `incident.inspect` | A0 | `listOpenIncidents`·`toIncidentDto` | 데이터 |
| `runbook.recommend` | A0 | `runbooksFor` | 데이터 |
| `content.status` | A0 | 오늘 실행 + 오늘 게시·예약 | Workflow 성공·게시 보고·실제 확인을 따로 표시 |
| `publication.list` · `publication.verify` | A0 | `listPublications` | 실제 확인 / 보고 / 미확인 / 실패 구분(새로 조회하지 않고 기록을 읽음) |
| `incident.analyze` | A1 | `startAnalysis`(Routine 사용 시 승인) | 분석 기록 상태 |
| `runbook.execute` | Runbook 위험도 | `executeRunbook(..., confirm:'EXECUTE')` | `runbook_executions.verification_status`(요청 수락 ≠ 복구) |
| `routine.audit` · `routine.propose` | A1(외부 → 승인) | `startMaintenance` AUDIT·PROPOSE | `maintenance_jobs` 회신 |
| `routine.draft_pr` | A3 | `startMaintenance` DRAFT_PR | 회신·PR 상태 |

## 미연결 Skill(무료 운영 원칙상 연결하지 않음)

`content.generate` · `content.publish` · `publication.analytics` · `browser.search` · `browser.execute` · `mail.search` · `mail.draft` · `calendar.manage` · `life.booking`

명령에 이런 요청이 있으면 계획의 ‘실행하지 않는 요청’에 이유와 함께 표시하고, 가능한 조회 Skill만 실행합니다. Task는 `PARTIAL`로 끝납니다.

## Skill 추가 방법

1. `SkillDefinition`(`types.ts`)을 채웁니다: `id`, `risk`, `external`, `readOnly`, `inputSchema`/`outputSchema`(Zod), `timeoutMs`, `maxAttempts`, `queryCost`, `execute`, `verify`(필요하면 `reverify`·`effectKey`·`precheck`).
2. 기존 서비스 함수를 호출만 합니다. 새 외부 API·유료 서비스는 추가하지 않습니다.
3. 외부에 영향을 주면 `external: true`와 `effectKey`(하루 1회 같은 조치)를 반드시 둡니다.
4. `registry.ts`에 등록하고 `tests/unit/agent.test.ts`·`tests/integration/agent.test.ts`에 시나리오를 추가합니다.
