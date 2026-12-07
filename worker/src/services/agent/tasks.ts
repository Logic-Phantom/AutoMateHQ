// Task·Step·승인 기록 관리. 상태 전이는 shared/agent.ts의 TASK_TRANSITIONS만 허용하고,
// SQL에서도 현재 상태를 조건으로 걸어(경쟁 상태에서) 잘못된 전이를 막는다.
import {
  ACTIVE_TASK_STATUSES,
  AGENT_LIMITS,
  canTransition,
  type ApprovalDto,
  type PlanDto,
  type StepDto,
  type TaskDetailDto,
  type TaskDto,
  type TaskStatus,
} from '../../../../shared/agent';
import type { AppDeps, Env } from '../../env';
import { all, first, parseJson, run, stmt, type Db } from '../../lib/db';
import { AppError, conflict, notFound } from '../../lib/http';
import { localDateString } from '../../lib/time';
import { audit } from '../../repositories/common';
import { sha256Hex } from '../../security/crypto';
import { canonicalJson, paramsHash } from './budget';
import type { CatalogProject } from './planner/command-parser';
import { INTENT_LABEL, type IntentId } from './planner/intents';
import { buildPlan, loadPlanContext } from './planner/plan-builder';
import { defaultProvider } from './planner/provider';
import { getAgentSettings } from './policy';
import { getSkill } from './skills/registry';

export interface TaskRow {
  id: number;
  command: string;
  normalized_command: string;
  intent: string;
  confidence: number;
  provider: string;
  plan_json: string;
  plan_hash: string;
  project_ids_json: string;
  status: TaskStatus;
  risk_level: TaskDto['risk'];
  summary: string;
  result_json: string;
  error_code: string | null;
  error_message: string | null;
  dedupe_key: string;
  cancel_requested: number;
  lease_holder: string | null;
  lease_until: string | null;
  approval_expires_at: string | null;
  actor: string;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface StepRow {
  id: number;
  task_id: number;
  step_order: number;
  skill_id: string;
  project_id: number | null;
  title: string;
  input_json: string;
  input_hash: string;
  risk_level: StepDto['risk'];
  approval_policy: StepDto['approval'];
  status: StepDto['status'];
  verification_status: StepDto['verification'];
  verification_note: string | null;
  output_json: string;
  error_code: string | null;
  error_message: string | null;
  attempts: number;
  max_attempts: number;
  effect_key: string | null;
  linked_type: string | null;
  linked_id: number | null;
  verify_deadline_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
  project_name?: string | null;
}

interface ApprovalRow {
  id: number;
  task_id: number;
  step_id: number;
  decision: 'approved' | 'rejected';
  approver: string;
  params_hash: string;
  note: string | null;
  decided_at: string;
  expires_at: string;
  consumed_at: string | null;
  invalidated_at: string | null;
  invalid_reason: string | null;
}

// ---------------- DTO ----------------
export function toStepDto(s: StepRow): StepDto {
  return {
    id: s.id,
    order: s.step_order,
    skillId: s.skill_id,
    title: s.title,
    projectId: s.project_id,
    projectName: s.project_name ?? null,
    input: parseJson<Record<string, unknown>>(s.input_json, {}),
    paramsHash: s.input_hash,
    risk: s.risk_level,
    approval: s.approval_policy,
    status: s.status,
    verification: s.verification_status,
    verificationNote: s.verification_note,
    output: parseJson<Record<string, unknown>>(s.output_json, {}),
    errorCode: s.error_code,
    errorMessage: s.error_message,
    attempts: s.attempts,
    maxAttempts: s.max_attempts,
    linked: s.linked_type && s.linked_id ? { type: s.linked_type, id: s.linked_id } : null,
    startedAt: s.started_at,
    completedAt: s.completed_at,
  };
}

function toApprovalDto(a: ApprovalRow): ApprovalDto {
  return {
    id: a.id,
    stepId: a.step_id,
    decision: a.decision,
    approver: a.approver,
    paramsHash: a.params_hash,
    note: a.note,
    decidedAt: a.decided_at,
    expiresAt: a.expires_at,
    consumedAt: a.consumed_at,
    invalidatedAt: a.invalidated_at,
    invalidReason: a.invalid_reason,
  };
}

export function toTaskDto(t: TaskRow, progress: TaskDto['progress']): TaskDto {
  return {
    id: t.id,
    command: t.command,
    normalized: t.normalized_command,
    intent: t.intent,
    intentLabel: INTENT_LABEL[t.intent as IntentId] ?? t.intent,
    confidence: t.confidence,
    status: t.status,
    risk: t.risk_level,
    summary: t.summary,
    projectIds: parseJson<number[]>(t.project_ids_json, []),
    errorCode: t.error_code,
    errorMessage: t.error_message,
    cancelRequested: t.cancel_requested === 1,
    approvalExpiresAt: t.approval_expires_at,
    startedAt: t.started_at,
    completedAt: t.completed_at,
    createdAt: t.created_at,
    updatedAt: t.updated_at,
    progress,
  };
}

const DONE_STEP = new Set(['SUCCEEDED', 'FAILED', 'SKIPPED', 'CANCELLED']);
export function progressOf(steps: Pick<StepRow, 'status'>[]): TaskDto['progress'] {
  return {
    total: steps.length,
    done: steps.filter((s) => DONE_STEP.has(s.status)).length,
    waitingApproval: steps.filter((s) => s.status === 'WAITING_APPROVAL').length,
    failed: steps.filter((s) => s.status === 'FAILED').length,
  };
}

// ---------------- 상태 전이 ----------------
/** 허용된 전이만 한다. 현재 상태가 from이 아니면(다른 요청이 먼저 바꿨으면) false */
export async function transitionTask(
  db: Db,
  taskId: number,
  from: TaskStatus,
  to: TaskStatus,
  now: Date,
  extra: {
    summary?: string;
    resultJson?: string;
    errorCode?: string | null;
    errorMessage?: string | null;
    approvalExpiresAt?: string | null;
  } = {},
): Promise<boolean> {
  if (!canTransition(from, to))
    throw new AppError(409, 'INVALID_TRANSITION', `Task 상태를 ${from}에서 ${to}(으)로 바꿀 수 없습니다.`);
  const iso = now.toISOString();
  const terminal = ['SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED', 'EXPIRED'].includes(to);
  const res = await run(
    db,
    `UPDATE agent_tasks SET status=?, updated_at=?,
       summary=COALESCE(?, summary), result_json=COALESCE(?, result_json),
       error_code=CASE WHEN ? THEN ? ELSE error_code END, error_message=CASE WHEN ? THEN ? ELSE error_message END,
       approval_expires_at=CASE WHEN ? THEN ? ELSE approval_expires_at END,
       started_at=CASE WHEN ?='RUNNING' THEN COALESCE(started_at, ?) ELSE started_at END,
       completed_at=CASE WHEN ? THEN ? ELSE completed_at END,
       lease_holder=CASE WHEN ? THEN NULL ELSE lease_holder END, lease_until=CASE WHEN ? THEN NULL ELSE lease_until END
     WHERE id=? AND status=?`,
    to,
    iso,
    extra.summary ?? null,
    extra.resultJson ?? null,
    extra.errorCode !== undefined ? 1 : 0,
    extra.errorCode ?? null,
    extra.errorMessage !== undefined ? 1 : 0,
    extra.errorMessage ?? null,
    extra.approvalExpiresAt !== undefined ? 1 : 0,
    extra.approvalExpiresAt ?? null,
    to,
    iso,
    terminal ? 1 : 0,
    iso,
    to !== 'RUNNING' ? 1 : 0,
    to !== 'RUNNING' ? 1 : 0,
    taskId,
    from,
  );
  return res.meta.changes > 0;
}

// ---------------- 계획 ----------------
async function catalogFrom(ctx: Awaited<ReturnType<typeof loadPlanContext>>): Promise<CatalogProject[]> {
  return ctx.projects.map((p) => ({
    id: p.id,
    name: p.name,
    projectKey: p.projectKey,
    repoName: p.repoName,
    category: p.category,
  }));
}

export async function dedupeKeyFor(plan: PlanDto, now: Date, tz: string): Promise<string> {
  return sha256Hex(`${plan.intent}|${plan.planHash}|${localDateString(now, tz)}`);
}

/** 명령 → 계획(저장 안 함). 같은 계획의 진행 중 Task가 있으면 알려 준다 */
export async function planCommand(
  env: Env,
  db: Db,
  deps: AppDeps,
  input: { command: string; projectIds?: number[] },
): Promise<PlanDto> {
  const settings = await getAgentSettings(db);
  const ctx = await loadPlanContext(db, env.APP_MODE === 'demo', settings);
  const parsed = await defaultProvider.parse(input.command, await catalogFrom(ctx));
  const draft = await buildPlan(parsed, ctx, { projectIds: input.projectIds, provider: defaultProvider.id });
  const dup = await first<{ id: number }>(
    db,
    `SELECT id FROM agent_tasks WHERE dedupe_key=? AND status IN (${ACTIVE_TASK_STATUSES.map(() => '?').join(',')}) LIMIT 1`,
    await dedupeKeyFor(draft, deps.now(), env.APP_TIMEZONE || 'Asia/Seoul'),
    ...ACTIVE_TASK_STATUSES,
  );
  return { ...draft, duplicateTaskId: dup?.id ?? null };
}

/**
 * Task 생성. 계획은 서버가 다시 만들고, 사용자가 화면에서 본 계획(planHash)과 같을 때만 저장한다.
 * (클라이언트가 보낸 Step 목록은 받지 않는다 — Skill ID·파라미터를 임의로 조합해 실행할 수 없다)
 */
export async function createTask(
  env: Env,
  db: Db,
  deps: AppDeps,
  input: { command: string; projectIds?: number[]; planHash: string },
  actor: string,
): Promise<{ taskId: number; plan: PlanDto }> {
  const now = deps.now();
  const iso = now.toISOString();
  const plan = await planCommand(env, db, deps, input);
  if (plan.planHash !== input.planHash)
    throw new AppError(
      409,
      'PLAN_CHANGED',
      'HQ 상태가 바뀌어 계획이 달라졌습니다. 새 계획을 확인한 뒤 다시 실행하세요.',
      { plan },
    );
  if (!plan.executable)
    throw new AppError(422, 'PLAN_NOT_EXECUTABLE', plan.blockedReason ?? '실행할 수 없는 계획입니다.', { plan });
  if (plan.duplicateTaskId)
    throw new AppError(409, 'DUPLICATE_TASK', '같은 작업이 이미 진행 중입니다.', { taskId: plan.duplicateTaskId });

  const dedupeKey = await dedupeKeyFor(plan, now, env.APP_TIMEZONE || 'Asia/Seoul');
  let taskId: number;
  try {
    const res = await run(
      db,
      `INSERT INTO agent_tasks (command, normalized_command, intent, confidence, provider, plan_json, plan_hash, project_ids_json, status, risk_level,
         summary, dedupe_key, actor, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,'PLANNED',?,?,?,?,?,?)`,
      plan.command,
      plan.normalized,
      plan.intent,
      plan.confidence,
      plan.provider,
      JSON.stringify(plan),
      plan.planHash,
      JSON.stringify(plan.projects.map((p) => p.id)),
      plan.risk,
      plan.summary,
      dedupeKey,
      actor,
      iso,
      iso,
    );
    taskId = res.meta.last_row_id;
  } catch (e) {
    if (/UNIQUE/i.test(String((e as Error)?.message))) {
      const cur = await first<{ id: number }>(
        db,
        `SELECT id FROM agent_tasks WHERE dedupe_key=? ORDER BY id DESC LIMIT 1`,
        dedupeKey,
      );
      throw new AppError(409, 'DUPLICATE_TASK', '같은 작업이 이미 진행 중입니다.', { taskId: cur?.id });
    }
    throw e;
  }

  const localDate = localDateString(now, env.APP_TIMEZONE || 'Asia/Seoul');
  const inserts = plan.steps.map((s) => {
    const skill = getSkill(s.skillId)!;
    return stmt(
      db,
      `INSERT INTO agent_task_steps (task_id, step_order, skill_id, project_id, title, input_json, input_hash, risk_level, approval_policy,
         status, max_attempts, effect_key, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,'PENDING',?,?,?,?)`,
      taskId,
      s.order,
      s.skillId,
      s.projectId,
      s.title,
      canonicalJson(s.input),
      s.paramsHash,
      s.risk,
      s.approval,
      skill.maxAttempts,
      skill.effectKey?.(s.input, localDate) ?? null,
      iso,
      iso,
    );
  });
  if (inserts.length) await db.batch(inserts);
  await audit(db, now, actor, 'agent.task.create', 'agent_task', taskId, {
    intent: plan.intent,
    risk: plan.risk,
    steps: plan.steps.length,
    approvalSteps: plan.approvalSteps,
    unsupported: plan.unsupported.length,
  });
  await transitionTask(db, taskId, 'PLANNED', 'QUEUED', now);
  return { taskId, plan };
}

// ---------------- 조회 ----------------
export async function listTasks(db: Db, q: { status?: string; limit?: number }) {
  const rows = await all<TaskRow>(
    db,
    `SELECT * FROM agent_tasks WHERE (? IS NULL OR status = ?) ORDER BY id DESC LIMIT ?`,
    q.status ?? null,
    q.status ?? null,
    Math.min(Math.max(q.limit ?? 30, 1), 100),
  );
  if (!rows.length) return [];
  const steps = await all<{ task_id: number; status: StepRow['status'] }>(
    db,
    `SELECT task_id, status FROM agent_task_steps WHERE task_id IN (${rows.map(() => '?').join(',')})`,
    ...rows.map((r) => r.id),
  );
  return rows.map((r) => toTaskDto(r, progressOf(steps.filter((s) => s.task_id === r.id))));
}

export async function loadSteps(db: Db, taskId: number): Promise<StepRow[]> {
  return all<StepRow>(
    db,
    `SELECT s.*, p.name AS project_name FROM agent_task_steps s LEFT JOIN projects p ON p.id = s.project_id WHERE s.task_id=? ORDER BY s.step_order`,
    taskId,
  );
}

export async function getTaskRow(db: Db, id: number): Promise<TaskRow> {
  const t = await first<TaskRow>(db, `SELECT * FROM agent_tasks WHERE id=?`, id);
  if (!t) throw notFound('Agent 작업이 없습니다.');
  return t;
}

export async function getTaskDetail(db: Db, id: number): Promise<TaskDetailDto> {
  const t = await getTaskRow(db, id);
  const [steps, approvals] = await Promise.all([
    loadSteps(db, id),
    all<ApprovalRow>(db, `SELECT * FROM agent_approvals WHERE task_id=? ORDER BY id`, id),
  ]);
  return {
    ...toTaskDto(t, progressOf(steps)),
    plan: parseJson<PlanDto>(t.plan_json, {} as PlanDto),
    result: parseJson(t.result_json, {}),
    steps: steps.map(toStepDto),
    approvals: approvals.map(toApprovalDto),
  };
}

// ---------------- 승인·거절·취소 ----------------
const APPROVABLE_TASK: string[] = ['WAITING_APPROVAL', 'QUEUED', 'RUNNING'];

export async function approveStep(
  db: Db,
  deps: AppDeps,
  taskId: number,
  input: { stepId: number; paramsHash: string; note?: string },
  actor: string,
): Promise<void> {
  const now = deps.now();
  const task = await getTaskRow(db, taskId);
  // 읽기 단계를 처리하는 동안(QUEUED·RUNNING)에도 이미 승인 대기로 바뀐 Step은 결정할 수 있다
  if (!APPROVABLE_TASK.includes(task.status))
    throw conflict('승인 대기 중인 작업이 아닙니다.', { status: task.status });
  const step = await first<StepRow>(
    db,
    `SELECT * FROM agent_task_steps WHERE id=? AND task_id=?`,
    input.stepId,
    taskId,
  );
  if (!step) throw notFound('Step이 없습니다.');
  if (step.status !== 'WAITING_APPROVAL') throw conflict('승인 대기 중인 Step이 아닙니다.', { status: step.status });
  if (step.approval_policy === 'blocked') throw new AppError(403, 'BLOCKED', 'A4 작업은 승인할 수 없습니다.');
  // 사용자가 본 파라미터 = 저장된 파라미터 = 지금 다시 계산한 해시 — 셋이 같아야 승인한다
  const recomputed = await paramsHash(step.skill_id, parseJson(step.input_json, {}));
  if (input.paramsHash !== step.input_hash || recomputed !== step.input_hash)
    throw new AppError(409, 'PARAMS_CHANGED', '승인하려는 내용과 실행 파라미터가 다릅니다. 화면을 새로고침하세요.');
  const expires = new Date(now.getTime() + AGENT_LIMITS.approvalTtlHours * 3_600_000).toISOString();
  try {
    await db.batch([
      stmt(
        db,
        `INSERT INTO agent_approvals (task_id, step_id, decision, approver, params_hash, note, decided_at, expires_at) VALUES (?,?,'approved',?,?,?,?,?)`,
        taskId,
        step.id,
        actor,
        step.input_hash,
        input.note ?? null,
        now.toISOString(),
        expires,
      ),
      stmt(
        db,
        `UPDATE agent_task_steps SET status='APPROVED', updated_at=? WHERE id=? AND status='WAITING_APPROVAL'`,
        now.toISOString(),
        step.id,
      ),
    ]);
  } catch (e) {
    if (/UNIQUE/i.test(String((e as Error)?.message)))
      throw conflict('같은 조치(같은 대상·같은 날)가 이미 승인·실행되었습니다. 중복 실행하지 않습니다.');
    throw e;
  }
  await audit(db, now, actor, 'agent.step.approve', 'agent_step', step.id, {
    taskId,
    skill: step.skill_id,
    risk: step.risk_level,
  });
  // 승인한 Step은 다른 승인 대기 Step을 기다리지 않고 바로 실행한다(승인 기한은 그대로 유지)
  await resumeAfterApproval(db, taskId, now);
}

export async function rejectStep(
  db: Db,
  deps: AppDeps,
  taskId: number,
  input: { stepId: number; note?: string },
  actor: string,
) {
  const now = deps.now();
  const iso = now.toISOString();
  const task = await getTaskRow(db, taskId);
  // 읽기 단계를 처리하는 동안(QUEUED·RUNNING)에도 이미 승인 대기로 바뀐 Step은 결정할 수 있다
  if (!APPROVABLE_TASK.includes(task.status))
    throw conflict('승인 대기 중인 작업이 아닙니다.', { status: task.status });
  const step = await first<StepRow>(
    db,
    `SELECT * FROM agent_task_steps WHERE id=? AND task_id=?`,
    input.stepId,
    taskId,
  );
  if (!step) throw notFound('Step이 없습니다.');
  if (step.status !== 'WAITING_APPROVAL') throw conflict('승인 대기 중인 Step이 아닙니다.');
  await db.batch([
    stmt(
      db,
      `INSERT INTO agent_approvals (task_id, step_id, decision, approver, params_hash, note, decided_at, expires_at) VALUES (?,?,'rejected',?,?,?,?,?)`,
      taskId,
      step.id,
      actor,
      step.input_hash,
      input.note ?? null,
      iso,
      iso,
    ),
    stmt(
      db,
      `UPDATE agent_task_steps SET status='SKIPPED', error_code='REJECTED', error_message=?, completed_at=?, updated_at=? WHERE id=? AND status='WAITING_APPROVAL'`,
      `사용자가 거절했습니다${input.note ? `: ${input.note.slice(0, 100)}` : ''}.`,
      iso,
      iso,
      step.id,
    ),
  ]);
  await audit(db, now, actor, 'agent.step.reject', 'agent_step', step.id, { taskId, skill: step.skill_id });
  await resumeIfNoWaiting(db, taskId, now);
}

async function resumeAfterApproval(db: Db, taskId: number, now: Date) {
  const w = await first<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM agent_task_steps WHERE task_id=? AND status='WAITING_APPROVAL'`,
    taskId,
  );
  await transitionTask(
    db,
    taskId,
    'WAITING_APPROVAL',
    'QUEUED',
    now,
    (w?.n ?? 0) === 0 ? { approvalExpiresAt: null } : {},
  );
}

/** 승인 대기 Step이 더 없으면 Task를 다시 실행 대기로 */
async function resumeIfNoWaiting(db: Db, taskId: number, now: Date) {
  const w = await first<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM agent_task_steps WHERE task_id=? AND status='WAITING_APPROVAL'`,
    taskId,
  );
  if ((w?.n ?? 0) === 0)
    await transitionTask(db, taskId, 'WAITING_APPROVAL', 'QUEUED', now, { approvalExpiresAt: null });
}

export async function cancelTask(
  db: Db,
  deps: AppDeps,
  taskId: number,
  actor: string,
): Promise<{ status: TaskStatus }> {
  const now = deps.now();
  const iso = now.toISOString();
  const task = await getTaskRow(db, taskId);
  if (!ACTIVE_TASK_STATUSES.includes(task.status)) throw conflict('이미 끝난 작업입니다.', { status: task.status });
  if (task.status === 'RUNNING') {
    // 실행 중인 Step은 중간에 끊지 않는다(외부 요청이 반쯤 나간 상태를 만들지 않기 위해). 다음 Step 경계에서 멈춘다.
    await run(db, `UPDATE agent_tasks SET cancel_requested=1, updated_at=? WHERE id=?`, iso, taskId);
    await audit(db, now, actor, 'agent.task.cancel_requested', 'agent_task', taskId, {});
    return { status: 'RUNNING' };
  }
  const ok = await transitionTask(db, taskId, task.status, 'CANCELLED', now, {
    errorCode: 'CANCELLED',
    errorMessage: '사용자가 취소했습니다.',
  });
  if (!ok) throw conflict('작업 상태가 바뀌었습니다. 다시 시도하세요.');
  await cancelOpenSteps(db, taskId, now, '사용자가 취소했습니다.');
  await audit(db, now, actor, 'agent.task.cancel', 'agent_task', taskId, { from: task.status });
  return { status: 'CANCELLED' };
}

export async function cancelOpenSteps(db: Db, taskId: number, now: Date, reason: string) {
  const iso = now.toISOString();
  await run(
    db,
    `UPDATE agent_task_steps SET status='CANCELLED', error_code='CANCELLED', error_message=?, completed_at=?, updated_at=?
     WHERE task_id=? AND status IN ('PENDING','WAITING_APPROVAL','APPROVED')`,
    reason,
    iso,
    iso,
    taskId,
  );
}
