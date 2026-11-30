# 통합 연동 상태·만료 관리

연동이 지금 정상인지와 앞으로 끊길 가능성(토큰 만료)을 함께 본다. 화면: **연동 관리**(`/integrations`). 토큰 등록·재연결은 기존 **연동 설정**(`/settings`)·**알림**(`/notifications`) 화면에서 한다. 서버: `worker/src/services/integrations/health.ts`.

새 테이블을 만들지 않았다. 자동으로 확인한 값은 기존 `integrations.metadata_json`, 사용자가 입력한 값은 `settings`(`integration_manual`)에 둔다.

## 서비스별 정보

| 서비스         | 표시 항목                                                                                               | 근거                                                                                                                                                                 |
| -------------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub         | PAT 상태, 만료 예정일, 접근 저장소(프로젝트별 수집 결과), API 호출 한도·초기화 시각, 최근 정상 통신     | 만료일: 응답 헤더 `github-authentication-token-expiration`(연결·연결 테스트·동기화 때 갱신). 없으면 사용자 입력. 권한은 API로 조회되지 않아 401/403 오류 코드로 판단 |
| 카카오         | OAuth 상태, Access Token 만료(자동 갱신 대상), Refresh Token 만료 예정일, 마지막 갱신·발송, 재연결 필요 | 기존 D1 토큰 응답·갱신 결과 재사용(토큰 값은 꺼내지 않고 만료 시각만)                                                                                                |
| Claude Routine | 연결 여부, 최근 호출, 최근 결과 회신, 회신 대기·6시간 초과                                              | `maintenance_jobs`                                                                                                                                                   |
| Heartbeat      | 프로젝트별 키 활성·힌트, 마지막 수신, 평균 수신 간격, 14일 실패·서명 불일치                             | `runs`·`project_secrets`·`incidents`                                                                                                                                 |
| Webhook        | Secret 설정, 마지막 수신, 7일 서명 성공·실패·중복·처리 실패                                             | `webhook_deliveries`                                                                                                                                                 |

## 상태 판정

| 상태         | 조건                           |
| ------------ | ------------------------------ |
| CONNECTED    | 연결됨 + 확인 기록 있음        |
| EXPIRING     | 확인된 만료일까지 30일 이내    |
| EXPIRED      | 확인된 만료일이 지남           |
| DISCONNECTED | 미연결                         |
| ERROR        | 오류·재연결 필요·서명 실패     |
| UNKNOWN      | 연결은 됐지만 확인 기록이 없음 |

- 만료일을 실제로 확인할 수 없으면 날짜를 지어내지 않는다(‘정보 없음’).
- 마지막 응답이 오래됐다는 이유만으로 만료로 판단하지 않는다(7일 이상 미확인은 별도 안내만).
- 카카오 Access Token 만료는 다음 발송 때 refresh token으로 자동 갱신되므로 ‘만료’ 상태로 보지 않는다.

## 만료 알림

- 단계: 30·14·7·3·1일 전, 만료.
- 30일 이내: 대시보드 Integration Health + 08:00 보고서 요약(‘만료임박 N’).
- 3일 이내·만료: 카카오 즉시 알림(단계당 한 번, dedupe key `expiry:{provider}:{stage}`).

## 비밀 값

응답에는 토큰 앞자리 힌트(`github_pat_…`, `sk-ant-oat01-…`)와 존재 여부만 담는다. 테스트에서 연동 관리 응답에 토큰 원문이 없음을 확인한다.

## API

`GET /api/integrations/overview` · `PUT /api/integrations/github/expiry` `{ expiresAt: "YYYY-MM-DD" | null }` · (기존) `POST /api/integrations/github/test`
