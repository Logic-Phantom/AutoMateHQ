import {
  AGENT_RISK_LABEL,
  SKILL_STATE_LABEL,
  STEP_STATUS_LABEL,
  TASK_STATUS_LABEL,
  VERIFICATION_LABEL,
  type AgentRisk,
  type SkillState,
  type StepStatus,
  type TaskStatus,
  type VerificationStatus,
} from '@shared/agent';
import { Badge, type Tone } from '@/components/ui';

const TASK_TONE: Record<TaskStatus, Tone> = {
  DRAFT: 'neutral',
  PLANNED: 'neutral',
  WAITING_APPROVAL: 'warn',
  QUEUED: 'brand',
  RUNNING: 'brand',
  VERIFYING: 'brand',
  SUCCEEDED: 'ok',
  PARTIAL: 'warn',
  FAILED: 'fail',
  CANCELLED: 'neutral',
  EXPIRED: 'neutral',
};
export const TaskStatusBadge = ({ status }: { status: TaskStatus }) => (
  <Badge tone={TASK_TONE[status]}>{TASK_STATUS_LABEL[status]}</Badge>
);

const STEP_TONE: Record<StepStatus, Tone> = {
  PENDING: 'neutral',
  WAITING_APPROVAL: 'warn',
  APPROVED: 'brand',
  RUNNING: 'brand',
  SUCCEEDED: 'ok',
  FAILED: 'fail',
  SKIPPED: 'neutral',
  CANCELLED: 'neutral',
};
export const StepStatusBadge = ({ status }: { status: StepStatus }) => (
  <Badge tone={STEP_TONE[status]}>{STEP_STATUS_LABEL[status]}</Badge>
);

const VERIFY_TONE: Record<VerificationStatus, Tone> = {
  NOT_RUN: 'neutral',
  REQUEST_ACCEPTED: 'brand',
  STARTED: 'brand',
  REPORTED_COMPLETED: 'ok',
  VERIFIED_COMPLETED: 'ok',
  PARTIAL: 'warn',
  FAILED: 'fail',
  UNCONFIRMED: 'warn',
};
/** 요청 수락·시작·보고·검증 완료를 서로 다른 표시로 구분한다(‘요청 수락 = 성공’으로 보이지 않게) */
export const VerificationBadge = ({ status }: { status: VerificationStatus }) => (
  <Badge tone={VERIFY_TONE[status]} title="검증 상태">
    {VERIFICATION_LABEL[status]}
  </Badge>
);

const RISK_TONE: Record<AgentRisk, Tone> = { A0: 'ok', A1: 'brand', A2: 'warn', A3: 'fail', A4: 'fail' };
export const AgentRiskBadge = ({ risk, short }: { risk: AgentRisk; short?: boolean }) => (
  <Badge tone={RISK_TONE[risk]} title={AGENT_RISK_LABEL[risk]}>
    {short ? risk : AGENT_RISK_LABEL[risk]}
  </Badge>
);

const SKILL_TONE: Record<SkillState, Tone> = {
  enabled: 'ok',
  approval_required: 'warn',
  not_connected: 'neutral',
  disabled: 'neutral',
  blocked: 'fail',
};
export const SkillStateBadge = ({ state }: { state: SkillState }) => (
  <Badge tone={SKILL_TONE[state]}>{SKILL_STATE_LABEL[state]}</Badge>
);

/** 3.1: 에이전트 보조 메뉴는 전역 헤더의 섹션 탭(SubNav)이 맡는다. 기존 호출부 호환용. */
export function AgentTabs() {
  return null;
}

export function ProgressBar({ done, total }: { done: number; total: number }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="flex items-center gap-2" aria-label={`진행 ${done}/${total}`}>
      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-sunken">
        <div className="h-full bg-brand" style={{ width: `${pct}%` }} />
      </div>
      <span className="text-xs text-ink-mute tabular-nums">
        {done}/{total}
      </span>
    </div>
  );
}
