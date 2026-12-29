-- AutoMateHQ 4.0 — 게시 추적: 예약 시각과 실제 게시 확인을 분리해서 기록한다.
-- 열 추가만 한다(기존 표·데이터·제약은 그대로). 이전 버전 Worker도 이 상태에서 그대로 동작하므로 배포보다 먼저 적용한다.
-- 모든 시각은 UTC ISO-8601.

ALTER TABLE publications ADD COLUMN scheduled_at TEXT;                         -- 플랫폼에 예약한 게시 시각(게시 완료 시각이 아님)
ALTER TABLE publications ADD COLUMN verified_at TEXT;                          -- HQ가 플랫폼에서 게시물을 직접 확인한 시각
ALTER TABLE publications ADD COLUMN verify_checked_at TEXT;                    -- 마지막으로 플랫폼을 조회한 시각
ALTER TABLE publications ADD COLUMN verify_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE publications ADD COLUMN verify_code TEXT;                          -- 아직 확인되지 않은 이유(shared/publications.ts의 VERIFY_CODES)
ALTER TABLE publications ADD COLUMN verify_account TEXT;                       -- 확인할 때 플랫폼이 알려 준 채널 이름
ALTER TABLE publications ADD COLUMN source TEXT NOT NULL DEFAULT 'heartbeat';  -- heartbeat / repo_state / run_log
ALTER TABLE publications ADD COLUMN run_ref TEXT;                              -- 이 상태를 남긴 실행의 외부 ID(재시도 구분용)
