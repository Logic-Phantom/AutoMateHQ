-- AI Automation HQ 2.0 — AI Operations(이상 징후·AI 장애 분석·복구 Runbook·건강 점수) + 기기 로그인 유지
-- 기존 테이블·데이터는 바꾸지 않는다(추가 테이블과 기본값 있는 컬럼만). 모든 시각은 UTC ISO-8601.
-- Runbook 정의는 코드(shared/ops.ts)에 둔다: 실행 가능한 조치를 사전에 정의된 내부 Action Type으로만 제한하기 위해서다.
-- 연동 만료 정보는 기존 integrations.metadata_json(자동 확인 값)과 settings(사용자 입력 값)를 재사용한다.

-- 관리자 세션: "이 기기에서 로그인 유지"(장기 세션) 여부. 기존 세션은 0(12시간)으로 그대로 동작한다.
ALTER TABLE admin_sessions ADD COLUMN persistent INTEGER NOT NULL DEFAULT 0;

-- 이상 징후. 장애(incidents)와 구분되는 도메인이다. 확인/무시/해결은 상태만 바꾸고 행을 지우지 않는다.
CREATE TABLE anomalies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  fingerprint TEXT NOT NULL,                       -- anomaly:{projectId}:{type}[:{scope}]
  anomaly_type TEXT NOT NULL,                      -- DURATION_SPIKE / FAILURE_BURST / …
  severity TEXT NOT NULL CHECK (severity IN ('INFO','WARNING','CRITICAL')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','ignored','resolved')),
  title TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '{}',        -- 감지 근거(표본 수·통계·관련 run id)
  baseline_value REAL,
  current_value REAL,
  unit TEXT NOT NULL DEFAULT '',
  recommended_action TEXT NOT NULL DEFAULT '',
  signal_key TEXT NOT NULL DEFAULT '',             -- 같은 원인의 새 발생을 구분(예: 최신 run id). 바뀔 때만 발생 횟수 증가
  first_detected_at TEXT NOT NULL,
  last_detected_at TEXT NOT NULL,
  occurrence_count INTEGER NOT NULL DEFAULT 1,
  incident_id INTEGER REFERENCES incidents(id),
  last_notified_at TEXT,
  status_note TEXT,
  status_changed_at TEXT,
  resolved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- 같은 fingerprint의 미해결(열림·확인·무시) 이상 징후는 하나만 존재한다 → 반복 감지돼도 무한 생성되지 않는다
CREATE UNIQUE INDEX idx_anomalies_active_fp ON anomalies (fingerprint) WHERE status IN ('open','acknowledged','ignored');
CREATE INDEX idx_anomalies_status ON anomalies (status, last_detected_at DESC);
CREATE INDEX idx_anomalies_project ON anomalies (project_id, last_detected_at DESC);

-- 탐지 이력: 새 발생(signal_key 변경)일 때만 한 줄 남긴다(10분마다 쌓이지 않음)
CREATE TABLE anomaly_observations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  anomaly_id INTEGER NOT NULL REFERENCES anomalies(id),
  severity TEXT NOT NULL,
  baseline_value REAL,
  current_value REAL,
  signal_key TEXT NOT NULL DEFAULT '',
  detected_at TEXT NOT NULL
);
CREATE INDEX idx_anomaly_obs ON anomaly_observations (anomaly_id, detected_at DESC);

-- AI 장애 분석. 같은 장애의 분석 이력을 덮어쓰지 않고 한 건씩 남긴다.
CREATE TABLE ai_analyses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id INTEGER NOT NULL REFERENCES incidents(id),
  project_id INTEGER REFERENCES projects(id),
  provider TEXT NOT NULL CHECK (provider IN ('rule_based','claude_routine')),
  -- rule_done: 규칙 기반 분석만 완료(AI 아님) · ai_requested: Routine 세션 생성됨(완료 아님)
  -- ai_completed: Routine 결과 회신 도착 · ai_failed: 호출/회신 실패 · ai_no_reply: 제한 시간 안에 회신 없음
  status TEXT NOT NULL CHECK (status IN ('collecting','rule_done','ai_requested','ai_completed','ai_failed','ai_no_reply','failed')),
  maintenance_job_id INTEGER REFERENCES maintenance_jobs(id),
  summary TEXT NOT NULL DEFAULT '',
  facts_json TEXT NOT NULL DEFAULT '[]',
  hypotheses_json TEXT NOT NULL DEFAULT '[]',
  unknowns_json TEXT NOT NULL DEFAULT '[]',
  recommendations_json TEXT NOT NULL DEFAULT '[]',
  related_runs_json TEXT NOT NULL DEFAULT '[]',
  similar_incidents_json TEXT NOT NULL DEFAULT '[]',
  recommended_runbooks_json TEXT NOT NULL DEFAULT '[]',
  data_access_json TEXT NOT NULL DEFAULT '[]',     -- 수집 출처별 접근 가능/불가
  ai_result_json TEXT,                             -- Routine이 회신한 구조화 결과(검증·마스킹 후)
  error_message TEXT,
  requested_at TEXT NOT NULL,
  completed_at TEXT,
  actor TEXT NOT NULL DEFAULT 'admin',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_ai_analyses_incident ON ai_analyses (incident_id, id DESC);
CREATE INDEX idx_ai_analyses_job ON ai_analyses (maintenance_job_id);
-- 같은 장애에 진행 중 분석은 하나만(중복 요청 방지)
CREATE UNIQUE INDEX idx_ai_analyses_inflight ON ai_analyses (incident_id) WHERE status IN ('collecting','ai_requested');

-- 복구 Runbook 실행 기록. 승인·실행 전 상태·결과·검증을 모두 남긴다.
CREATE TABLE runbook_executions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  runbook_key TEXT NOT NULL,
  action_type TEXT NOT NULL,
  risk_level TEXT NOT NULL CHECK (risk_level IN ('LOW','MEDIUM','HIGH')),
  project_id INTEGER REFERENCES projects(id),
  incident_id INTEGER REFERENCES incidents(id),
  anomaly_id INTEGER REFERENCES anomalies(id),
  analysis_id INTEGER REFERENCES ai_analyses(id),
  target_run_id INTEGER REFERENCES runs(id),
  trigger_source TEXT NOT NULL DEFAULT 'manual' CHECK (trigger_source IN ('manual','auto')),
  -- requested → running → (succeeded | failed | rejected) ; 외부 실행은 succeeded 뒤 verification으로 복구 여부를 따로 확인
  status TEXT NOT NULL CHECK (status IN ('requested','running','succeeded','failed','rejected')),
  verification_status TEXT NOT NULL DEFAULT 'not_applicable'
    CHECK (verification_status IN ('not_applicable','pending','recovered','not_recovered','unverified')),
  idempotency_key TEXT NOT NULL UNIQUE,
  dedupe_key TEXT NOT NULL,
  approval_json TEXT NOT NULL DEFAULT '{}',
  pre_state_json TEXT NOT NULL DEFAULT '{}',
  result_json TEXT NOT NULL DEFAULT '{}',
  failure_reason TEXT,
  verify_deadline_at TEXT,
  verified_at TEXT,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- 같은 대상에 대해 진행 중(요청·실행·검증 대기) 실행은 하나만
CREATE UNIQUE INDEX idx_runbook_exec_inflight ON runbook_executions (dedupe_key)
  WHERE status IN ('requested','running') OR verification_status = 'pending';
CREATE INDEX idx_runbook_exec_created ON runbook_executions (created_at DESC);
CREATE INDEX idx_runbook_exec_incident ON runbook_executions (incident_id, id DESC);

-- 프로젝트 건강 점수 스냅샷(하루 1행, 마지막 계산으로 갱신). 추이·하락 감지에 쓴다.
CREATE TABLE project_health_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  snapshot_date TEXT NOT NULL,                     -- Asia/Seoul YYYY-MM-DD
  period_days INTEGER NOT NULL,
  score INTEGER,                                   -- NULL = 평가 데이터 부족
  grade TEXT,
  evaluable_weight INTEGER NOT NULL,
  components_json TEXT NOT NULL DEFAULT '[]',
  computed_at TEXT NOT NULL,
  UNIQUE (project_id, period_days, snapshot_date)
);
CREATE INDEX idx_health_project ON project_health_snapshots (project_id, snapshot_date DESC);
