-- AI Automation HQ 3.0-A — Personal Agent Execution Layer
-- 기존 테이블·데이터는 바꾸지 않는다(새 테이블 4개 + 인덱스만). 모든 시각은 UTC ISO-8601.
-- Skill 정의·위험 등급은 코드(worker/src/services/agent/skills)에만 있다: DB 값을 바꿔도 실행 가능한 기능이 늘지 않게 하기 위해서다.

-- 사용자 명령 1건 = Task 1건. 계획(plan_json)은 생성 시점에 서버가 만든 것으로 고정되고, 실행 결과가 계획을 바꾸지 못한다.
CREATE TABLE agent_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  command TEXT NOT NULL,                           -- 사용자 원본 명령(최대 500자)
  normalized_command TEXT NOT NULL,
  intent TEXT NOT NULL,
  confidence REAL NOT NULL,
  provider TEXT NOT NULL DEFAULT 'deterministic',
  plan_json TEXT NOT NULL DEFAULT '{}',
  plan_hash TEXT NOT NULL,
  project_ids_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK (status IN ('DRAFT','PLANNED','WAITING_APPROVAL','QUEUED','RUNNING','VERIFYING',
                                         'SUCCEEDED','PARTIAL','FAILED','CANCELLED','EXPIRED')),
  risk_level TEXT NOT NULL CHECK (risk_level IN ('A0','A1','A2','A3','A4')),
  summary TEXT NOT NULL DEFAULT '',
  result_json TEXT NOT NULL DEFAULT '{}',
  error_code TEXT,
  error_message TEXT,
  dedupe_key TEXT NOT NULL,                        -- 정규화 명령 + 대상 + 한국 날짜의 해시
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  lease_holder TEXT,                               -- 실행 중인 Worker 호출(중단 감지용)
  lease_until TEXT,
  approval_expires_at TEXT,
  actor TEXT NOT NULL DEFAULT 'admin',
  started_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- 같은 명령의 진행 중 Task는 하나만(DB 제약으로도 중복 차단)
CREATE UNIQUE INDEX idx_agent_tasks_active_dedupe ON agent_tasks (dedupe_key)
  WHERE status IN ('PLANNED','WAITING_APPROVAL','QUEUED','RUNNING','VERIFYING');
CREATE INDEX idx_agent_tasks_status ON agent_tasks (status, updated_at);
CREATE INDEX idx_agent_tasks_created ON agent_tasks (created_at DESC);

-- Task의 실행 단계. 실제로 실행되지 않은 단계는 SUCCEEDED가 될 수 없다(started_at·completed_at 기록).
CREATE TABLE agent_task_steps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES agent_tasks(id),
  step_order INTEGER NOT NULL,
  skill_id TEXT NOT NULL,
  project_id INTEGER REFERENCES projects(id),
  title TEXT NOT NULL,
  input_json TEXT NOT NULL DEFAULT '{}',
  input_hash TEXT NOT NULL,                        -- skill_id + 입력의 SHA-256(승인 대상 고정)
  risk_level TEXT NOT NULL CHECK (risk_level IN ('A0','A1','A2','A3','A4')),
  approval_policy TEXT NOT NULL CHECK (approval_policy IN ('none','required','blocked')),
  status TEXT NOT NULL CHECK (status IN ('PENDING','WAITING_APPROVAL','APPROVED','RUNNING','SUCCEEDED','FAILED','SKIPPED','CANCELLED')),
  verification_status TEXT NOT NULL DEFAULT 'NOT_RUN'
    CHECK (verification_status IN ('NOT_RUN','REQUEST_ACCEPTED','STARTED','REPORTED_COMPLETED','VERIFIED_COMPLETED','PARTIAL','FAILED','UNCONFIRMED')),
  verification_note TEXT,
  output_json TEXT NOT NULL DEFAULT '{}',
  error_code TEXT,
  error_message TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 1,
  effect_key TEXT,                                 -- 외부 변경 Step의 중복 방지 키(같은 날 같은 대상·같은 조치)
  linked_type TEXT,                                -- maintenance_job / runbook_execution / ai_analysis
  linked_id INTEGER,
  verify_deadline_at TEXT,
  started_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (task_id, step_order)
);
CREATE INDEX idx_agent_steps_task ON agent_task_steps (task_id, step_order);
CREATE INDEX idx_agent_steps_project ON agent_task_steps (project_id, created_at DESC);
-- 같은 외부 변경은 Task가 달라도 한 번만(승인·실행·성공 상태)
CREATE UNIQUE INDEX idx_agent_steps_effect ON agent_task_steps (effect_key)
  WHERE effect_key IS NOT NULL AND status IN ('APPROVED','RUNNING','SUCCEEDED');

-- 승인·거절 이력. 실행 직전에 파라미터 해시·만료를 다시 검증한다.
CREATE TABLE agent_approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES agent_tasks(id),
  step_id INTEGER NOT NULL REFERENCES agent_task_steps(id),
  decision TEXT NOT NULL CHECK (decision IN ('approved','rejected')),
  approver TEXT NOT NULL,
  params_hash TEXT NOT NULL,
  note TEXT,
  decided_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,                                -- 실행에 사용됨
  invalidated_at TEXT,                             -- 파라미터 변경·만료로 무효
  invalid_reason TEXT
);
CREATE INDEX idx_agent_approvals_task ON agent_approvals (task_id, step_id);
CREATE INDEX idx_agent_approvals_status ON agent_approvals (decision, expires_at);

-- 장기 기억. 채팅 로그가 아니라 사용자 선호·프로젝트 규칙·검증된 운영 정보·근거 있는 개선 정보만 둔다.
-- 비밀 값·개인정보는 저장하지 않는다(서비스에서 패턴 검사 후 거부). 삭제는 soft delete.
CREATE TABLE agent_memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category TEXT NOT NULL CHECK (category IN ('USER_PREFERENCE','PROJECT_RULE','OPERATIONAL_FACT','LEARNED_INSIGHT')),
  project_id INTEGER REFERENCES projects(id),
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('user','agent','system')),
  source_ref TEXT,                                 -- 예: task:12
  confidence TEXT NOT NULL CHECK (confidence IN ('confirmed','suggested')),
  evidence_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  dedupe_key TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX idx_agent_memories_category ON agent_memories (category, project_id);
CREATE INDEX idx_agent_memories_updated ON agent_memories (updated_at DESC);
CREATE UNIQUE INDEX idx_agent_memories_dedupe ON agent_memories (dedupe_key)
  WHERE dedupe_key IS NOT NULL AND deleted_at IS NULL;
