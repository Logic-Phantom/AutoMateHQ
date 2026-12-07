// AI Agent(3.0-A) 공용 정의. 값 문자열은 DB에 그대로 저장되므로 바꾸지 않는다. 화면과 Worker가 같은 정의를 쓴다.
import { z } from 'zod';

// ---------------- 위험 등급 ----------------
export const AGENT_RISK_LEVELS = ['A0', 'A1', 'A2', 'A3', 'A4'] as const;
export type AgentRisk = (typeof AGENT_RISK_LEVELS)[number];
export const AGENT_RISK_RANK: Record<AgentRisk, number> = { A0: 0, A1: 1, A2: 2, A3: 3, A4: 4 };
export const AGENT_RISK_LABEL: Record<AgentRisk, string> = {
  A0: 'A0 읽기 전용',
  A1: 'A1 분석·초안',
  A2: 'A2 등록된 자동화 실행',
  A3: 'A3 외부 변경',
  A4: 'A4 되돌리기 어려움(차단)',
};

export const APPROVAL_POLICIES = ['none', 'required', 'blocked'] as const;
export type ApprovalPolicy = (typeof APPROVAL_POLICIES)[number];

// ---------------- Task ----------------
export const TASK_STATUSES = [
  'DRAFT',
  'PLANNED',
  'WAITING_APPROVAL',
  'QUEUED',
  'RUNNING',
  'VERIFYING',
  'SUCCEEDED',
  'PARTIAL',
  'FAILED',
  'CANCELLED',
  'EXPIRED',
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  DRAFT: '초안',
  PLANNED: '계획됨',
  WAITING_APPROVAL: '승인 대기',
  QUEUED: '실행 대기',
  RUNNING: '실행 중',
  VERIFYING: '결과 확인 중',
  SUCCEEDED: '성공',
  PARTIAL: '부분 성공',
  FAILED: '실패',
  CANCELLED: '취소됨',
  EXPIRED: '만료됨',
};
export const ACTIVE_TASK_STATUSES: TaskStatus[] = ['PLANNED', 'WAITING_APPROVAL', 'QUEUED', 'RUNNING', 'VERIFYING'];
export const TERMINAL_TASK_STATUSES: TaskStatus[] = ['SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED', 'EXPIRED'];

/** 허용되는 상태 전이. 여기에 없는 전이는 서비스가 거부한다. */
export const TASK_TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
  DRAFT: ['PLANNED', 'CANCELLED'],
  PLANNED: ['QUEUED', 'WAITING_APPROVAL', 'CANCELLED'],
  WAITING_APPROVAL: ['QUEUED', 'CANCELLED', 'EXPIRED'],
  QUEUED: ['RUNNING', 'CANCELLED'],
  RUNNING: ['QUEUED', 'WAITING_APPROVAL', 'VERIFYING', 'SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED'],
  VERIFYING: ['SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED'],
  SUCCEEDED: [],
  PARTIAL: [],
  FAILED: [],
  CANCELLED: [],
  EXPIRED: [],
};
export function canTransition(from: TaskStatus, to: TaskStatus): boolean {
  return TASK_TRANSITIONS[from].includes(to);
}

export const STEP_STATUSES = [
  'PENDING',
  'WAITING_APPROVAL',
  'APPROVED',
  'RUNNING',
  'SUCCEEDED',
  'FAILED',
  'SKIPPED',
  'CANCELLED',
] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];
export const STEP_STATUS_LABEL: Record<StepStatus, string> = {
  PENDING: '대기',
  WAITING_APPROVAL: '승인 대기',
  APPROVED: '승인됨',
  RUNNING: '실행 중',
  SUCCEEDED: '완료',
  FAILED: '실패',
  SKIPPED: '건너뜀',
  CANCELLED: '취소됨',
};

// ---------------- 결과 검증 ----------------
/** 요청 성공과 작업 성공을 구분한다. 기존 Publication Tracking의 확인 출처와 맞춘다. */
export const VERIFICATION_STATUSES = [
  'NOT_RUN',
  'REQUEST_ACCEPTED',
  'STARTED',
  'REPORTED_COMPLETED',
  'VERIFIED_COMPLETED',
  'PARTIAL',
  'FAILED',
  'UNCONFIRMED',
] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];
export const VERIFICATION_LABEL: Record<VerificationStatus, string> = {
  NOT_RUN: '실행 전',
  REQUEST_ACCEPTED: '요청 수락됨(완료 아님)',
  STARTED: '시작됨(완료 아님)',
  REPORTED_COMPLETED: '완료 보고됨(미검증)',
  VERIFIED_COMPLETED: '데이터로 확인됨',
  PARTIAL: '일부만 확인됨',
  FAILED: '실패 확인',
  UNCONFIRMED: '확인 불가',
};

// ---------------- 기억 ----------------
export const MEMORY_CATEGORIES = ['USER_PREFERENCE', 'PROJECT_RULE', 'OPERATIONAL_FACT', 'LEARNED_INSIGHT'] as const;
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];
export const MEMORY_CATEGORY_LABEL: Record<MemoryCategory, string> = {
  USER_PREFERENCE: '사용자 선호',
  PROJECT_RULE: '프로젝트 규칙',
  OPERATIONAL_FACT: '운영 정보',
  LEARNED_INSIGHT: '개선 정보',
};
export const MEMORY_SOURCE_LABEL = { user: '사용자 입력', agent: 'Agent 제안', system: '시스템 기록' } as const;
export type MemorySource = keyof typeof MEMORY_SOURCE_LABEL;

// ---------------- Skill 상태(화면 표시) ----------------
export const SKILL_STATES = ['enabled', 'approval_required', 'not_connected', 'disabled', 'blocked'] as const;
export type SkillState = (typeof SKILL_STATES)[number];
export const SKILL_STATE_LABEL: Record<SkillState, string> = {
  enabled: '활성화',
  approval_required: '승인 필요',
  not_connected: '미연결',
  disabled: '비활성화',
  blocked: '실행 불가',
};

// ---------------- 한도 ----------------
export const AGENT_LIMITS = {
  commandMaxLength: 500,
  maxStepsPerTask: 30,
  /** 요청 한 번(=Worker 호출 1회)에서 처리하는 Step 수. D1 무료 플랜 호출당 쿼리 50개 한도를 넘지 않게 한다. */
  stepsPerRequest: 4,
  /** 스케줄러 tick 한 번에 처리하는 Step 수(기존 단계 뒤라 더 작게) */
  stepsPerTick: 2,
  /** 한 호출에서 Agent API가 쓸 수 있는 D1 쿼리 예산(세션 확인 몫 제외). 남은 예산이 부족하면 다음 호출로 넘긴다 */
  queryBudgetPerRequest: 40,
  queryBudgetPerTick: 24,
  /** 승인 유효 시간 */
  approvalTtlHours: 24,
  /** 외부 작업(Routine·Runbook) 결과를 기다리는 최대 시간. 지나면 UNCONFIRMED */
  verifyDeadlineHours: 24,
  /** Task 실행 lease. 이 시간 안에 끝나지 않은 RUNNING Task는 중단된 것으로 보고 이어서 처리한다 */
  leaseSeconds: 120,
  /** 계획 신뢰도 하한. 미만이면 실행하지 않는다 */
  minConfidence: 0.6,
} as const;

// ---------------- API 입력 ----------------
export const agentCommandSchema = z.object({
  command: z.string().trim().min(2, '명령을 입력하세요.').max(AGENT_LIMITS.commandMaxLength),
  projectIds: z.array(z.number().int().positive()).max(30).optional(),
});
export const agentTaskCreateSchema = agentCommandSchema.extend({
  /** 사용자가 화면에서 본 계획의 해시. 서버가 다시 만든 계획과 다르면 실행하지 않는다 */
  planHash: z.string().regex(/^[a-f0-9]{64}$/),
});
export const agentApprovalSchema = z.object({
  stepId: z.number().int().positive(),
  paramsHash: z.string().regex(/^[a-f0-9]{64}$/),
  note: z.string().max(300).optional(),
});
export const agentRejectSchema = z.object({
  stepId: z.number().int().positive(),
  note: z.string().max(300).optional(),
});
export const agentSettingsSchema = z.object({
  enabled: z.boolean().optional(),
  /** 사전에 허용한 A2 Skill(승인 없이 실행). A3·A4는 여기에 넣어도 무시한다 */
  autoAllowedSkills: z.array(z.string().max(60)).max(20).optional(),
});

export const memoryInputSchema = z.object({
  category: z.enum(MEMORY_CATEGORIES),
  projectId: z.number().int().positive().nullable().optional(),
  title: z.string().trim().min(1).max(120),
  content: z.string().trim().min(1).max(2000),
  evidence: z.array(z.string().max(300)).max(10).optional(),
});
export const memoryPatchSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    content: z.string().trim().min(1).max(2000).optional(),
    status: z.enum(['active', 'inactive']).optional(),
    /** Agent가 제안한 기억을 사용자가 확인하면 confirmed로 바꾼다 */
    confidence: z.enum(['confirmed', 'suggested']).optional(),
    projectId: z.number().int().positive().nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, '바꿀 값이 없습니다.');

// ---------------- DTO ----------------
export interface PlanStepDto {
  order: number;
  skillId: string;
  skillName: string;
  title: string;
  description: string;
  projectId: number | null;
  projectName: string | null;
  input: Record<string, unknown>;
  paramsHash: string;
  risk: AgentRisk;
  readOnly: boolean;
  approval: ApprovalPolicy;
}
export interface UnsupportedItemDto {
  capability: string;
  label: string;
  projectId: number | null;
  projectName: string | null;
  reason: string;
}
export interface PlanDto {
  command: string;
  normalized: string;
  intent: string;
  intentLabel: string;
  confidence: number;
  provider: string;
  summary: string;
  executable: boolean;
  blockedReason: string | null;
  projects: { id: number; name: string }[];
  steps: PlanStepDto[];
  unsupported: UnsupportedItemDto[];
  risk: AgentRisk;
  readOnly: boolean;
  approvalSteps: number;
  duplicateTaskId: number | null;
  memories: { id: number; category: MemoryCategory; title: string; projectId: number | null }[];
  suggestions: string[];
  planHash: string;
}

export interface StepDto {
  id: number;
  order: number;
  skillId: string;
  title: string;
  projectId: number | null;
  projectName: string | null;
  input: Record<string, unknown>;
  paramsHash: string;
  risk: AgentRisk;
  approval: ApprovalPolicy;
  status: StepStatus;
  verification: VerificationStatus;
  verificationNote: string | null;
  output: Record<string, unknown>;
  errorCode: string | null;
  errorMessage: string | null;
  attempts: number;
  maxAttempts: number;
  linked: { type: string; id: number } | null;
  startedAt: string | null;
  completedAt: string | null;
}
export interface ApprovalDto {
  id: number;
  stepId: number;
  decision: 'approved' | 'rejected';
  approver: string;
  paramsHash: string;
  note: string | null;
  decidedAt: string;
  expiresAt: string;
  consumedAt: string | null;
  invalidatedAt: string | null;
  invalidReason: string | null;
}
export interface TaskDto {
  id: number;
  command: string;
  normalized: string;
  intent: string;
  intentLabel: string;
  confidence: number;
  status: TaskStatus;
  risk: AgentRisk;
  summary: string;
  projectIds: number[];
  errorCode: string | null;
  errorMessage: string | null;
  cancelRequested: boolean;
  approvalExpiresAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  progress: { total: number; done: number; waitingApproval: number; failed: number };
}
export interface TaskDetailDto extends TaskDto {
  plan: PlanDto;
  result: { highlights?: string[]; sections?: { title: string; lines: string[] }[] };
  steps: StepDto[];
  approvals: ApprovalDto[];
}
export interface SkillDto {
  id: string;
  name: string;
  description: string;
  group: string;
  risk: AgentRisk;
  approval: ApprovalPolicy;
  external: boolean;
  readOnly: boolean;
  timeoutMs: number;
  maxAttempts: number;
  state: SkillState;
  reason: string | null;
  inputFields: string[];
}
export interface MemoryDto {
  id: number;
  category: MemoryCategory;
  projectId: number | null;
  projectName: string | null;
  title: string;
  content: string;
  source: MemorySource;
  sourceRef: string | null;
  confidence: 'confirmed' | 'suggested';
  evidence: string[];
  status: 'active' | 'inactive';
  createdAt: string;
  updatedAt: string;
}
export interface AgentSettingsDto {
  enabled: boolean;
  autoAllowedSkills: string[];
}
