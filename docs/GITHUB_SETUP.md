# GitHub 연결

## 1. Fine-grained Personal Access Token

GitHub → Settings → Developer settings → Fine-grained tokens → Generate new token

- Resource owner: `Logic-Phantom`
- Repository access: **Only select repositories** → 감시할 저장소만
- 만료: 90일 권장(만료 전 재발급)

| 기능 | 권한(Repository permissions) |
|---|---|
| 조회(필수) | Metadata: Read · Actions: Read |
| 코드 분석(선택) | Contents: Read · Pull requests: Read |
| 실패 워크플로 재실행 | **Actions: Read and write** |
| (HQ 자체는 PR을 만들지 않음) | Draft PR은 Claude Code Routine이 Claude GitHub App 권한으로 만든다 |

사용 엔드포인트: `GET /repos/{o}/{r}`, `GET …/actions/workflows`, `GET …/actions/workflows/{file}/runs`, `GET …/actions/runs/{id}`, `POST …/actions/runs/{id}/rerun-failed-jobs`, `GET /rate_limit`, `GET /user`.

대시보드 **연동 설정 > GitHub**에 토큰을 저장하면 `/user`·`/rate_limit`으로 검증한 뒤 암호화 저장한다. 오류는 401(인증)·403(권한)·rate limit·404·5xx로 나눠 표시한다.

## 2. 프로젝트 등록

**프로젝트 > 기존 저장소에서 추가**에 기존 자동화 저장소(StrangeRecords, FactBokAI, CHIPLY, SubscriptionRadar, FixedCost, TechLog, JARVIS, MorningBrief, CloudRepo, IssueFlow, haru-discovery, ImJR 등)의 워크플로·cron을 참고한 등록 제안이 있다. 선택 후 확인해야 저장된다. 등록 후 상세 화면의 **연결 테스트**로 저장소 접근·워크플로 활성 상태·최근 실행 수집을 확인한다.

기존 브리핑 4개(JARVIS·CHIPLY·SubscriptionRadar·FixedCost)는 Cloudflare Worker(jarvis-/chiply-/cheongyak-/fixedcost-dispatch)가 06:54~07:05 KST에 `workflow_dispatch`로 시작하고, GitHub cron(07:07 등)은 백업이다. 그래서 이벤트는 **전체(`any`)**, 기대 시각은 Worker 시작 시각, 유예는 120~150분으로 잡았다.

2026-12-08부터 이 4개는 repo 변수 `DELIVERY_MODE=digest`로 **카톡을 보내지 않고** `state` 브랜치에 대시보드용 요약 `digest/latest.json`(FixedCost는 암호화된 `.enc`)만 기록한다. 카톡은 **아침 브리핑 허브(MorningBrief)** 가 07:12 KST에 4개 digest를 모아 하루 1건(200자 이내) 보내고, 07:20/07:40/08:10 백업 실행은 대시보드만 다시 게시한다. HQ는 Actions 실행 결과로 판정하므로 판정 방식은 그대로이고, 허브는 프리셋 `morningbrief`(07:12, 유예 150분, 우선순위 높음)로 따로 감시한다. HQ는 각 서비스의 `state` 브랜치·digest를 읽지 않는다.

### 정시 dispatch + schedule 백업 (예: IssueFlow / Threads)

IssueFlow(`Logic-Phantom/IssueFlow-`, 저장소 이름 끝에 하이픈)는 `daily.yml`이 하루 1개 콘텐츠를 만들어 Threads에 게시한다. 07:00 정시 실행은 **Claude Cloud 예약 작업이 `workflow_dispatch`로** 깨우고, GitHub `schedule`(07:00·12:40·19:40 KST)은 백업이다.

- 프리셋 `issueflow`: 워크플로 `daily.yml`, 이벤트 **전체(`any`)** — `schedule`만 보면 정시 dispatch 실행을 놓친다. 기대 시각 07:00, 유예 180분, 우선순위 높음.
- 같은 날 두 번째 이후 실행은 IssueFlow가 SKIP 후 성공(종료 코드 0)으로 끝나므로 실패로 잡히지 않는다.
- 검수 보류(`REVIEW_REQUIRED`)는 종료 코드 3 → Actions 실패 → HQ ‘실패’로 보인다. 사람이 콘텐츠를 확인하라는 신호다(게시는 안 됨). 게시 실패는 종료 코드 2.
- 수동 `test-post`·`publish-now` 실행도 이벤트 `any`라 실행으로 집계된다.
- `insights.yml`(09:10 KST 성과 수집)은 감시 대상이 아니다. 필요하면 워크플로 `insights.yml`로 프로젝트를 하나 더 등록한다.

### 늦게 도는 예약 + 다음 날 게시 (ImJR / TikTok)

ImJR(`Logic-Phantom/ImJR`)은 `daily.yml`이 낮에 강아지 AI 영상을 만들어 Buffer에 예약하고, Buffer가 **다음 날 07:30**에 TikTok에 올린다. GitHub `schedule`(09:10·10:20·11:40 KST)만 쓰므로 실제로는 14~19시쯤 돈다.

- 프리셋 `imjr`: 워크플로 `daily.yml`, 이벤트 전체(`any`), 기대 시각 09:10, 유예 720분(21:10까지), 우선순위 높음. 21:10에 알려도 다음 날 게시 전에 `workflow_dispatch`로 직접 만들 수 있다.
- 영상이 검수에서 보류되면 실행은 성공이고 실행 요약이 `BLOCKED`다. 개요의 ‘오늘 자동화 요약’에 ‘확인 필요’로 보인다.
- 연결 점검(`mode=doctor`) 실행도 같은 워크플로라 실행으로 집계된다. 점검이 실패하면 ‘실패’로 보인다.
- HQ는 Buffer나 TikTok을 조회하지 않는다. 예약·게시 여부는 ImJR이 `state` 브랜치의 `animal_video_jobs.json`에 남긴 기록을 읽는다(아래 ‘게시 기록 읽기’). ImJR은 다음 실행(저녁)에서야 게시를 확인하므로 07:30 글은 그때까지 ‘게시 확인 대기’로 보인다.

### 게시 기록 읽기 (다른 저장소는 고치지 않는다)

HQ는 GitHub 읽기 권한으로 각 저장소가 이미 남기는 기록을 읽어 게시 상태를 만든다. 정의는 `worker/src/services/publications/sources.ts`에 있다.

| 저장소 | 플랫폼 | 읽는 곳 | 알 수 있는 것 | 실제 게시 확인 |
|---|---|---|---|---|
| ImJR | TikTok | `state` 브랜치 `animal_video_jobs.json` | 예약·게시·보류·실패 | 불가(보고만) |
| haru-discovery | Facebook | `state` 브랜치 `history.json` | 예약(7일 뒤까지)·게시 표시 | 불가(보고만) |
| FactBokAI | Instagram | 실행 로그의 `PUBLISHED:`·`BLOCKED:`·`PUBLISH_FAILED:` 줄 | 게시·실패 | 불가(보고만) |
| IssueFlow- | Threads | 실행 로그의 `9~10. 게시 결과:` 줄 | 게시·실패·보류 | 불가(보고만) |
| StrangeRecords | YouTube | 실행 로그의 `OPS_SUMMARY_JSON` 줄 | 게시·예약·비공개·실패 | **가능**(공개 oEmbed 주소, 키 불필요) |

- 파일은 ETag로 조회해 바뀌지 않았으면 본문을 받지 않는다. 로그는 실행 요약을 읽으려고 이미 받는 것을 함께 쓴다. 제목·상태·시각·주소·오류 코드만 저장하고 본문은 저장하지 않는다.
- 파일로 읽는 두 저장소는 공개라 토큰 권한이 더 필요 없다. 비공개 저장소의 파일은 토큰에 `Contents: Read`가 있어야 하므로 FactBokAI·StrangeRecords는 이미 읽는 실행 로그만 쓴다.
- 로그로 읽는 세 저장소는 새 실행부터 쌓인다. 지난 실행은 거슬러 읽지 않는다.
- 파일을 못 읽거나 형식이 달라지면 프로젝트 상세의 ‘게시 기록’에 이유가 나온다. 동기화·연동 상태·프로젝트 판정은 바뀌지 않는다.
- 각 저장소가 기록 형식을 바꾸면 `sources.ts`의 해당 함수도 고쳐야 한다.

### Actions가 없는 자동화: 저장소 커밋 감시

claude.ai 루틴처럼 GitHub Actions 없이 **저장소에 커밋을 남기는** 자동화는 모니터링 방식을 **저장소 커밋 감시**(`github_commits`)로 둔다.

- 기본 브랜치에서 **실행으로 인정할 커밋 문구**(예: `[자동 갱신]`)가 들어간 커밋 1건 = 성공 실행 1회. 비우면 모든 커밋.
- 실패는 커밋으로 드러나지 않으므로 **예정 시각 + 유예 시간 안에 커밋이 없으면 ‘미실행’**으로 잡는다.
- 자동화 쪽 수정·Heartbeat secret이 필요 없다. 같은 GitHub 토큰으로 `GET /repos/{owner}/{repo}/commits`만 호출한다(최근 14일, 최대 50건).
- 예: DevVibe(매일 09:00 루틴, 유예 120분) — 루틴 클라우드 세션은 외부 API 호출이 막혀 Heartbeat를 보낼 수 없어 이 방식을 쓴다.
- 주의: 변경할 내용이 없어 루틴이 커밋을 남기지 않는 날은 ‘미실행’으로 보인다. 그런 날이 잦으면 루틴이 빈 커밋이라도 남기게 하거나 주기를 `비정기`로 바꾼다.

### 로컬 PC 자동화: Heartbeat (예: CloudRepo / RepoVault)

GitHub에 흔적이 남지 않는 로컬 작업은 **Heartbeat**로 둔다. CloudRepo(RepoVault)는 Mac LaunchAgent가 매일 03:00에 GitHub 저장소를 Google Drive로 백업하고, 백업 에이전트가 시작·결과를 HQ에 보고한다.

1. **프로젝트 > 기존 저장소에서 추가** → `RepoVault Git 백업 (CloudRepo)` 등록(또는 `seed-presets.mjs`)
2. 상세 화면 → **Heartbeat 키 발급**(1회만 표시)
3. Mac에서 키를 RepoVault Keychain에 저장(키를 명령 인자로 넘기지 않는다):
   ```bash
   zsh ~/Desktop/eclipse/CloudRepo/scripts/hq-connect.sh   # 키 입력(화면·기록에 안 남음) → 저장 → hq test
   ```
   `hq test`는 '건너뜀' 실행 1건(연결 테스트)을 남긴다. 앱 내장 브라우저에서 복사한 값은 Mac 클립보드에 안 들어올 수 있으니 직접 입력하거나 일반 브라우저에서 발급한다.
- 판정: 모두 백업/변경 없음 → 성공. 실패·업로드 대기가 1개라도 있으면 실패(`BACKUP_PARTIAL`/`UPLOAD_PENDING`), Drive 재인증 필요 시 `DRIVE_REAUTH`. 원격에서 지운 저장소는 실패로 보지 않는다(Drive 백업 유지).
- 기대 시각 03:00 + 유예 480분: Mac이 잠자기였으면 깨어날 때 실행되므로 11:00까지 결과가 없을 때만 ‘미실행’.
- 이미 오늘 백업한 뒤의 보충 실행·중복 실행은 보고하지 않는다. HQ 전송 실패는 백업 결과에 영향을 주지 않는다.

## 3. Webhook(선택, 즉시 반영)

없어도 10분 polling으로 동작한다. 저장소마다:

Settings → Webhooks → Add webhook

- Payload URL: `{PUBLIC_BASE_URL}/api/webhooks/github`
- Content type: `application/json`
- Secret: `GITHUB_WEBHOOK_SECRET`과 같은 값
- Events: **Let me select individual events → Workflow runs**

저장하면 GitHub가 ping을 보낸다. 연동 설정 화면의 “Webhook 최근 수신”에서 `processed`를 확인한다. 서명이 틀리면 `rejected`로 기록되고 처리하지 않는다.

## 4. 토큰 회전

새 토큰 발급 → HQ에 저장 → GitHub에서 이전 토큰 삭제. 토큰이 만료되면 HQ가 `재연결 필요`와 전역 incident를 띄운다.
