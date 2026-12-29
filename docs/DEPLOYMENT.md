# Cloudflare 배포

무료 플랜 기준(2026-11-15 공식 문서 확인): Workers 요청 100,000/일, 호출당 CPU 10ms, subrequest 50, **계정당 Cron Trigger 5개**, D1 DB 500MB·호출당 쿼리 50.
HQ는 Cron 표현식 1개만 쓰고, 동기화는 회당 3개 프로젝트로 나눠 이 한도를 지킨다.

## 1. D1 데이터베이스 만들기

```bash
npx wrangler d1 create automatehq
```

출력된 `database_id`를 `wrangler.jsonc`의 `d1_databases[0].database_id`에 넣는다.

## 2. 공개 주소 설정

`wrangler.jsonc` → `vars.PUBLIC_BASE_URL` 에 배포 주소(예: `https://automatehq.<계정 서브도메인>.workers.dev`)를 넣는다. 카카오 Redirect URI와 보고서 링크가 이 값을 쓴다.

## 3. 비밀 값 등록

각 명령은 값을 묻는다(터미널 기록에 남지 않게 붙여 넣기).

```bash
npx wrangler secret put ADMIN_PASSWORD_HASH
```

```bash
npx wrangler secret put HQ_ENCRYPTION_KEY
```

```bash
npx wrangler secret put GITHUB_WEBHOOK_SECRET
```

```bash
npx wrangler secret put KAKAO_REST_API_KEY
```

```bash
npx wrangler secret put KAKAO_CLIENT_SECRET
```

| 이름 | 만드는 법 | 필수 |
|---|---|---|
| `ADMIN_PASSWORD_HASH` | `npm run secret:password` | 필수 |
| `HQ_ENCRYPTION_KEY` | `npm run secret:keygen` | 필수 |
| `GITHUB_WEBHOOK_SECRET` | 임의의 긴 문자열(GitHub Webhook 설정과 동일) | 선택(없으면 polling만) |
| `KAKAO_REST_API_KEY` | Kakao Developers 앱 키 | 카카오 알림에 필수 |
| `KAKAO_CLIENT_SECRET` | 카카오 로그인 > 보안 | Client Secret 사용 시 |

## 4. 빌드 + migration + 배포

```bash
npm run deploy
```

(= `vite build` → `wrangler d1 migrations apply automatehq --remote` → `wrangler deploy`)

**순서를 바꾸지 않는다.** 새 Worker는 새 열을 읽으므로 migration보다 먼저 배포하면 게시 관련 화면과 수집이 실패한다. `0004_publication_tracking.sql`은 열 추가뿐이라 먼저 적용해도 이전 Worker가 그대로 동작한다(되돌릴 때도 Worker만 이전 버전으로 돌리면 된다).

## 5. 배포 후 확인

```bash
curl -s https://<배포 주소>/api/health
```

```bash
curl -s https://<배포 주소>/api/health/ready
```

`ready`가 200이면 DB·암호화 키·관리자 비밀번호가 준비된 것이다. 이후 대시보드의 **연동 설정 > 온보딩 체크리스트**를 따라간다.

## 스케줄러: Durable Object 알람(주) + GitHub Actions(백업)

이 계정은 무료 플랜 Cron 5개를 다른 Worker가 모두 쓰고 있어 `wrangler deploy` 때 Cron 등록이 실패한다(code 10072). GitHub 예약 실행은 4~9시간씩 밀려 08:00 보고서를 맞추지 못했다. 그래서 2026-11-19부터:

- `SchedulerAlarm` Durable Object(SQLite, 무료 플랜 가능)가 10분 경계마다 `runScheduledTick`을 실행하고 다음 알람을 건다. 배포 후 첫 API 요청(예: `/api/health`)이 알람을 건다.
- 아래 GitHub Actions 구성은 백업으로 유지한다. 중복 실행은 스케줄러 잠금과 보고서 날짜 UNIQUE가 막는다.
- `wrangler.jsonc`의 `triggers.crons`는 비우고 `vars.SCHEDULER_OIDC_REPOSITORY = "Logic-Phantom/AutoMateHQ"`로 외부 트리거를 켠다.
- `.github/workflows/scheduler.yml`이 10분마다 `POST /api/v1/scheduler/tick`을 호출한다.
- 인증은 GitHub OIDC 토큰(RS256, `aud=automatehq-scheduler`, 저장소·`refs/heads/main`·`scheduler.yml`·이벤트 schedule/workflow_dispatch 검증). 공유 비밀 값 없음.
- 한 번 깨어날 때 `POST /api/v1/scheduler/tick?phase=sync`(GitHub 동기화만, 회당 3개)를 4번 보낸 뒤 전체 `/tick`(동기화·판정·보고서·알림)을 보낸다. 호출마다 별도 Worker 실행이라 무료 플랜 호출당 한도를 넘지 않고, 실행이 드물어도 15개 프로젝트까지 모두 갱신된다. 프로젝트가 늘면 `SYNC_ROUNDS`를 올린다.
- 공개 저장소라 Actions 사용 시간은 무료. 예약 실행은 몇 시간씩 지연될 수 있어(2026-11-16 관측: 4~5시간 간격) 보고서는 08:00~22:00 KST 사이에 따라잡아 보낸다.
- Cron 슬롯이 생기면 `triggers.crons`를 `["*/10 * * * *"]`로 바꾸고 `SCHEDULER_OIDC_REPOSITORY`를 비운 뒤 워크플로를 끄면 된다.

## 암호화 키 교체

1. 기존 키를 `HQ_ENCRYPTION_KEY_PREVIOUS`로 등록하고 새 키를 `HQ_ENCRYPTION_KEY`로 등록한다.
2. GitHub 토큰·Routine 토큰을 다시 저장하고 Heartbeat secret을 재발급, 카카오를 다시 연결한다(새 키로 재암호화).
3. `HQ_ENCRYPTION_KEY_PREVIOUS`를 삭제한다.

```bash
npx wrangler secret delete HQ_ENCRYPTION_KEY_PREVIOUS
```
