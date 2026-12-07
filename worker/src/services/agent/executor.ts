// Skill 실행기. 한 번의 Worker 호출에서 처리하는 Step 수·D1 쿼리 수에 상한을 두고, 남은 일은 D1에 남겨 다음 호출이 이어서 한다.
// 실행 순서(Step마다): 등록 확인 → 활성 확인 → 입력 Zod 검증 → 위험·승인 정책 → 중복(effect key) → 승인 유효성(해시·만료)
//   → 실행 직전 상태 재확인 → 실행(시간 제한) → 출력 Zod 검증 → 결과 검증 → 저장·감사 로그
import {
  AGENT_LIMITS,
  type TaskStatus,
  type UnsupportedItemDto,
  type VerificationStatus,
} from '../../../../shared/agent';
import type { AppDeps, Env } from '../../env';
import { all, first, parseJson, run, type Db } from '../../lib/db';
import { AppError } from '../../lib/http';
import { audit } from '../../repositories/common';
import { randomToken } from '../../security/crypto';
import { redact } from '../../security/redact';
import { paramsHash, QueryBudget } from './budget';
import { suggestInsights } from './memory';
import { getAgentSettings } from './policy';
import { getSkill, validateSkillInput, validateSkillOutput } from './skills/registry';
import { buildReport } from './summarize';
import { cancelOpenSteps, getTaskRow, loadSteps, toStepDto, transitionTask, type StepRow, type TaskRow } from './tasks';
import type { AnySkill, SkillContext, Verification } from './types';

export interface AdvanceOptions {
  maxSteps: number;
  budget: QueryBudget;
  actor?: string;
}

class TimeoutError extends Error {}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new TimeoutError(`시간 제한(${Math.round(ms / 1000)}초)을 넘었습니다.`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** 다시 시도해도 되는 오류인가: 입력·정책·사전 검증(4xx) 오류와 외부 변경 Skill은 자동 재시도하지 않는다 */
export function isRetriable(skill: Pick<AnySkill, 'readOnly'>, err: unknown): boolean {
  if (!skill.readOnly) return false;
  if (err instanceof AppError) return err.status >= 500;
  return true;
}

const PENDING_VERIFICATION: VerificationStatus[] = ['REQUEST_ACCEPTED', 'STARTED'];

function ctxFor(env: Env, db: Db, deps: AppDeps, task: TaskRow, step: StepRow, actor: string): SkillContext {
  return {
    env,
    db,
    deps,
    now: deps.now(),
    tz: env.APP_TIMEZONE || 'Asia/Seoul',
    actor,
    taskId: task.id,
    stepId: step.id,
    effectKey: step.effect_key,
    demo: env.APP_MODE === 'demo',
  };
}

async function saveStep(
  db: Db,
  stepId: number,
  fields: {
    status: StepRow['status'];
    verification?: VerificationStatus;
    note?: string | null;
    output?: unknown;
    errorCode?: string | null;
    errorMessage?: string | null;
    linked?: { type: string; id: number } | null;
    deadline?: string | null;
    done?: boolean;
  },
  now: Date,
) {
  const iso = now.toISOString();
  await run(
    db,
    `UPDATE agent_task_steps SET status=?, verification_status=COALESCE(?, verification_status), verification_note=COALESCE(?, verification_note),
       output_json=COALESCE(?, output_json), error_code=?, error_message=?, linked_type=COALESCE(?, linked_type), linked_id=COALESCE(?, linked_id),
       verify_deadline_at=COALESCE(?, verify_deadline_at), completed_at=CASE WHEN ? THEN ? ELSE completed_at END, updated_at=? WHERE id=?`,
    fields.status,
    fields.verification ?? null,
    fields.note ?? null,
    fields.output === undefined ? null : JSON.stringify(fields.output),
    fields.errorCode ?? null,
    fields.errorMessage ?? null,
    fields.linked?.type ?? null,
    fields.linked?.id ?? null,
    fields.deadline ?? null,
    fields.done ? 1 : 0,
    iso,
    iso,
    stepId,
  );
}

/** 승인 기록이 지금도 유효한가(파라미터 해시·만료·미사용) */
async function validApproval(db: Db, step: StepRow, now: Date): Promise<{ id: number } | { invalid: string }> {
  const a = await first<{ id: number; params_hash: string; expires_at: string }>(
    db,
    `SELECT id, params_hash, expires_at FROM agent_approvals WHERE step_id=? AND decision='approved' AND consumed_at IS NULL AND invalidated_at IS NULL ORDER BY id DESC LIMIT 1`,
    step.id,
  );
  if (!a) return { invalid: '유효한 승인 기록이 없습니다.' };
  const current = await paramsHash(step.skill_id, parseJson(step.input_json, {}));
  const reason =
    a.params_hash !== step.input_hash || current !== step.input_hash
      ? '승인 후 실행 파라미터가 바뀌어 승인을 무효 처리했습니다.'
      : a.expires_at < now.toISOString()
        ? '승인 유효 시간이 지났습니다.'
        : null;
  if (reason) {
    await run(
      db,
      `UPDATE agent_approvals SET invalidated_at=?, invalid_reason=? WHERE id=?`,
      now.toISOString(),
      reason,
      a.id,
    );
    return { invalid: reason };
  }
  return { id: a.id };
}

/** Step 1개 실행. 반환값: 예산·결과에 따라 계속할지 */
async function runStep(env: Env, db: Db, deps: AppDeps, task: TaskRow, step: StepRow, actor: string): Promise<void> {
  const now = deps.now();
  const skill = getSkill(step.skill_id);
  const fail = (code: string, message: string, verification: VerificationStatus = 'FAILED') =>
    saveStep(
      db,
      step.id,
      {
        status: 'FAILED',
        verification,
        note: message,
        errorCode: code,
        errorMessage: redact(message, 300),
        done: true,
      },
      deps.now(),
    );

  if (!skill) return fail('SKILL_UNKNOWN', '등록되지 않은 Skill입니다.');
  if (!skill.enabled) return fail('SKILL_NOT_CONNECTED', skill.disabledReason ?? '연결되지 않은 Skill입니다.');
  let input: Record<string, unknown>;
  try {
    input = validateSkillInput(skill.id, parseJson(step.input_json, {}));
  } catch (e) {
    return fail('SKILL_INPUT_INVALID', (e as Error).message);
  }
  if (step.approval_policy === 'blocked') return fail('BLOCKED', 'A4 작업은 실행하지 않습니다.');

  let approvalId: number | null = null;
  if (step.approval_policy === 'required') {
    const a = await validApproval(db, step, now);
    if ('invalid' in a) {
      // 승인이 무효면 다시 승인을 받는다(실행하지 않음)
      await run(
        db,
        `UPDATE agent_task_steps SET status='WAITING_APPROVAL', verification_note=?, updated_at=? WHERE id=?`,
        a.invalid,
        now.toISOString(),
        step.id,
      );
      return;
    }
    approvalId = a.id;
  }

  const ctx = ctxFor(env, db, deps, task, step, actor);
  if (skill.precheck) {
    const why = await skill.precheck(ctx, input).catch((e: Error) => `사전 확인 실패: ${e.message}`);
    if (why)
      return saveStep(
        db,
        step.id,
        {
          status: 'SKIPPED',
          verification: 'NOT_RUN',
          note: why,
          errorCode: 'PRECHECK_FAILED',
          errorMessage: why,
          done: true,
        },
        deps.now(),
      );
  }

  // RUNNING 표시(외부 변경 Step은 effect key 부분 unique 인덱스가 같은 날 같은 조치의 동시 실행을 막는다)
  try {
    await run(
      db,
      `UPDATE agent_task_steps SET status='RUNNING', attempts=attempts+1, started_at=COALESCE(started_at, ?), updated_at=? WHERE id=?`,
      now.toISOString(),
      now.toISOString(),
      step.id,
    );
  } catch (e) {
    if (/UNIQUE/i.test(String((e as Error)?.message)))
      return fail(
        'DUPLICATE_EFFECT',
        '같은 조치(같은 대상·같은 날)가 다른 작업에서 이미 실행되었습니다. 중복 실행하지 않습니다.',
        'UNCONFIRMED',
      );
    throw e;
  }
  if (approvalId) await run(db, `UPDATE agent_approvals SET consumed_at=? WHERE id=?`, now.toISOString(), approvalId);

  try {
    const result = await withTimeout(skill.execute(ctx, input), skill.timeoutMs);
    const output = validateSkillOutput(skill.id, result.output);
    const v: Verification = await skill.verify(ctx, input, { ...result, output });
    await saveStep(
      db,
      step.id,
      {
        status: 'SUCCEEDED',
        verification: v.status,
        note: v.note,
        output,
        linked: result.linked ?? null,
        deadline: v.pending
          ? new Date(deps.now().getTime() + AGENT_LIMITS.verifyDeadlineHours * 3_600_000).toISOString()
          : null,
        done: true,
      },
      deps.now(),
    );
    if (!skill.readOnly)
      await audit(db, deps.now(), actor, 'agent.step.execute', 'agent_step', step.id, {
        taskId: task.id,
        skill: skill.id,
        risk: step.risk_level,
        verification: v.status,
        linkedType: result.linked?.type ?? null,
        linkedId: result.linked?.id ?? null,
      });
  } catch (e) {
    const err = e as Error;
    const message =
      err instanceof AppError || err instanceof TimeoutError ? err.message : '실행 중 오류가 발생했습니다.';
    const code = err instanceof AppError ? err.code : err instanceof TimeoutError ? 'TIMEOUT' : 'EXECUTION_ERROR';
    if (!(err instanceof AppError)) console.error('agent_step_failed', skill.id, redact(err?.message ?? String(err)));
    const attempts = step.attempts + 1;
    if (isRetriable(skill, err) && attempts < skill.maxAttempts) {
      // 읽기 Skill만: 다음 처리 때 다시 시도
      await run(
        db,
        `UPDATE agent_task_steps SET status='PENDING', error_code=?, error_message=?, updated_at=? WHERE id=?`,
        code,
        redact(message),
        deps.now().toISOString(),
        step.id,
      );
      return;
    }
    // 외부 변경 Skill의 시간 초과는 결과를 모른다 → 실패가 아니라 ‘확인 불가’, 자동 재실행 없음
    await fail(code, message, !skill.readOnly && err instanceof TimeoutError ? 'UNCONFIRMED' : 'FAILED');
  }
}

/** 이전 호출이 중간에 끊겨 RUNNING으로 남은 Step 정리 */
async function recoverInterruptedSteps(db: Db, steps: StepRow[], now: Date) {
  for (const s of steps.filter((x) => x.status === 'RUNNING')) {
    const skill = getSkill(s.skill_id);
    if (skill && (skill.readOnly || skill.idempotentByKey) && s.attempts < Math.max(skill.maxAttempts, 2)) {
      // 읽기 또는 같은 idempotency key로 다시 불러도 안전한 Skill → 다시 실행
      await run(
        db,
        `UPDATE agent_task_steps SET status=?, updated_at=? WHERE id=?`,
        s.approval_policy === 'required' ? 'APPROVED' : 'PENDING',
        now.toISOString(),
        s.id,
      );
      s.status = s.approval_policy === 'required' ? 'APPROVED' : 'PENDING';
    } else {
      const note =
        '실행 중 Worker가 중단되었습니다. 외부 결과를 알 수 없어 다시 실행하지 않았습니다(관련 화면에서 확인).';
      await saveStep(
        db,
        s.id,
        {
          status: 'FAILED',
          verification: 'UNCONFIRMED',
          note,
          errorCode: 'INTERRUPTED',
          errorMessage: note,
          done: true,
        },
        now,
      );
      s.status = 'FAILED';
    }
  }
}

/** 모든 Step이 끝난 Task의 최종 상태를 정하고 보고를 남긴다 */
export async function finalizeTask(db: Db, deps: AppDeps, task: TaskRow, from: TaskStatus): Promise<TaskStatus> {
  const now = deps.now();
  const steps = await loadSteps(db, task.id);
  const plan = parseJson<{ unsupported?: UnsupportedItemDto[] }>(task.plan_json, {});
  const unsupported = plan.unsupported ?? [];
  const report = buildReport(
    task.intent,
    steps.map((s) => ({
      skillId: s.skill_id,
      title: s.title,
      status: s.status,
      verification: s.verification_status,
      verificationNote: s.verification_note,
      errorMessage: s.error_message,
      output: parseJson(s.output_json, {}),
    })),
    unsupported,
  );
  const good = (s: StepRow) =>
    s.status === 'SUCCEEDED' &&
    (s.verification_status === 'VERIFIED_COMPLETED' || s.verification_status === 'REPORTED_COMPLETED');
  const succeeded = steps.filter(good).length;
  const anyRan = steps.some((s) => s.status === 'SUCCEEDED');
  const to: TaskStatus = !anyRan
    ? 'FAILED'
    : succeeded === steps.length && unsupported.length === 0
      ? 'SUCCEEDED'
      : 'PARTIAL';
  const ok = await transitionTask(db, task.id, from, to, now, {
    summary: report.summary,
    resultJson: JSON.stringify({ highlights: report.highlights, sections: report.sections }),
    errorCode: to === 'FAILED' ? 'NO_STEP_SUCCEEDED' : null,
    errorMessage: to === 'FAILED' ? '성공한 단계가 없습니다.' : null,
  });
  if (ok && report.insights.length) await suggestInsights(db, now, task.id, report.insights).catch(() => 0);
  return to;
}

/**
 * Task를 이어서 처리한다(요청 경로·스케줄러 공용). lease로 동시 처리를 막고, 예산이 모자라면 QUEUED로 돌려 다음 호출에 넘긴다.
 * 반환: 처리 후 상태
 */
export async function advanceTask(
  env: Env,
  rawDb: Db,
  deps: AppDeps,
  taskId: number,
  opts: AdvanceOptions,
): Promise<TaskStatus> {
  const db = opts.budget.wrap(rawDb);
  const actor = opts.actor ?? 'agent';
  const holder = randomToken(8);
  let now = deps.now();
  const leaseUntil = new Date(now.getTime() + AGENT_LIMITS.leaseSeconds * 1000).toISOString();
  const claimed = await run(
    db,
    `UPDATE agent_tasks SET status='RUNNING', lease_holder=?, lease_until=?, started_at=COALESCE(started_at, ?), updated_at=?
     WHERE id=? AND (status='QUEUED' OR (status='RUNNING' AND (lease_until IS NULL OR lease_until < ?)))`,
    holder,
    leaseUntil,
    now.toISOString(),
    now.toISOString(),
    taskId,
    now.toISOString(),
  );
  const task = await getTaskRow(db, taskId);
  if (claimed.meta.changes === 0) return task.status;

  const settings = await getAgentSettings(db);
  const steps = await loadSteps(db, taskId);
  await recoverInterruptedSteps(db, steps, now);

  const cancelIfRequested = async () => {
    const t = await first<{ cancel_requested: number }>(
      db,
      `SELECT cancel_requested FROM agent_tasks WHERE id=?`,
      taskId,
    );
    if (t?.cancel_requested === 1 || !settings.enabled) {
      const why = t?.cancel_requested === 1 ? '사용자가 취소했습니다.' : 'Agent 기능이 꺼져 중단했습니다.';
      await cancelOpenSteps(db, taskId, deps.now(), why);
      await transitionTask(db, taskId, 'RUNNING', 'CANCELLED', deps.now(), {
        errorCode: 'CANCELLED',
        errorMessage: why,
      });
      return true;
    }
    return false;
  };
  if (await cancelIfRequested()) return 'CANCELLED';

  let processed = 0;
  const yieldTask = async () => {
    await transitionTask(db, taskId, 'RUNNING', 'QUEUED', deps.now());
    return 'QUEUED' as const;
  };
  for (const step of steps) {
    if (!['PENDING', 'APPROVED'].includes(step.status)) continue;
    // 승인이 필요한 Step은 실행하지 않고 승인 대기로 바꾼 뒤 다음 Step으로(서로 독립된 Step이라 읽기 단계는 먼저 끝낸다)
    if (step.status === 'PENDING' && step.approval_policy === 'required') {
      await run(
        db,
        `UPDATE agent_task_steps SET status='WAITING_APPROVAL', updated_at=? WHERE id=? AND status='PENDING'`,
        deps.now().toISOString(),
        step.id,
      );
      step.status = 'WAITING_APPROVAL';
      continue;
    }
    const skill = getSkill(step.skill_id);
    const cost = (skill?.queryCost ?? 5) + 4;
    // 남은 예산 = 이 Step 비용 + 마무리(상태 확인·최종 보고) 몫. 첫 Step은 진행을 위해 최소 예산만 확인한다
    if (
      processed >= opts.maxSteps ||
      (processed > 0 && opts.budget.remaining() < cost + 6) ||
      opts.budget.remaining() < 10
    )
      return yieldTask();
    if (processed > 0 && (await cancelIfRequested())) return 'CANCELLED';
    await runStep(env, db, deps, task, step, actor);
    processed++;
  }

  now = deps.now();
  const after = await all<{ status: string; verification_status: string }>(
    db,
    `SELECT status, verification_status FROM agent_task_steps WHERE task_id=?`,
    taskId,
  );
  if (after.some((s) => s.status === 'PENDING' || s.status === 'APPROVED')) return yieldTask();
  if (after.some((s) => s.status === 'WAITING_APPROVAL')) {
    // 이미 승인 대기였던 Task(일부 승인 후 재개)는 처음 기한을 유지한다 — 승인할 때마다 기한이 늘지 않게
    const kept =
      task.approval_expires_at && task.approval_expires_at > now.toISOString() ? task.approval_expires_at : null;
    const expires = kept ?? new Date(now.getTime() + AGENT_LIMITS.approvalTtlHours * 3_600_000).toISOString();
    await transitionTask(db, taskId, 'RUNNING', 'WAITING_APPROVAL', now, {
      approvalExpiresAt: expires,
      summary: `승인 대기 ${after.filter((s) => s.status === 'WAITING_APPROVAL').length}단계 — 승인 전에는 실행하지 않습니다.`,
    });
    return 'WAITING_APPROVAL';
  }
  if (
    after.some(
      (s) => s.status === 'SUCCEEDED' && PENDING_VERIFICATION.includes(s.verification_status as VerificationStatus),
    )
  ) {
    await transitionTask(db, taskId, 'RUNNING', 'VERIFYING', now, {
      summary: '외부 작업 결과를 기다리는 중입니다(요청 수락 ≠ 완료).',
    });
    return 'VERIFYING';
  }
  return finalizeTask(db, deps, await getTaskRow(db, taskId), 'RUNNING');
}

/** VERIFYING Task: 연결된 기록을 다시 읽어 확인한다(외부 재실행 없음). 기한이 지나면 UNCONFIRMED */
export async function reverifyTask(
  env: Env,
  rawDb: Db,
  deps: AppDeps,
  taskId: number,
  budget: QueryBudget,
): Promise<TaskStatus> {
  const db = budget.wrap(rawDb);
  const task = await getTaskRow(db, taskId);
  if (task.status !== 'VERIFYING') return task.status;
  const steps = await loadSteps(db, taskId);
  const now = deps.now();
  for (const s of steps) {
    if (s.status !== 'SUCCEEDED' || !PENDING_VERIFICATION.includes(s.verification_status)) continue;
    if (budget.remaining() < 6) return 'VERIFYING';
    const skill = getSkill(s.skill_id);
    let v: Verification | null = null;
    if (skill?.reverify && s.linked_type && s.linked_id) {
      v = await skill
        .reverify(ctxFor(env, db, deps, task, s, 'agent'), { type: s.linked_type, id: s.linked_id })
        .catch(() => null);
    }
    if ((!v || v.pending) && s.verify_deadline_at && s.verify_deadline_at < now.toISOString())
      v = {
        status: 'UNCONFIRMED',
        note: `${AGENT_LIMITS.verifyDeadlineHours}시간 안에 외부 결과를 확인하지 못했습니다.`,
      };
    if (v && v.status !== s.verification_status) {
      await run(
        db,
        `UPDATE agent_task_steps SET verification_status=?, verification_note=?, updated_at=? WHERE id=?`,
        v.status,
        v.note,
        now.toISOString(),
        s.id,
      );
      s.verification_status = v.status;
    }
  }
  if (steps.some((s) => s.status === 'SUCCEEDED' && PENDING_VERIFICATION.includes(s.verification_status))) {
    // 확인 시각을 남겨 다음 tick이 다른 VERIFYING Task를 먼저 보게 한다
    await run(db, `UPDATE agent_tasks SET updated_at=? WHERE id=? AND status='VERIFYING'`, now.toISOString(), taskId);
    return 'VERIFYING';
  }
  return finalizeTask(db, deps, task, 'VERIFYING');
}

/** 승인 대기 기한이 지난 Task → EXPIRED(대기 Step은 건너뜀) */
export async function expireApprovals(rawDb: Db, deps: AppDeps, budget: QueryBudget): Promise<number> {
  const db = budget.wrap(rawDb);
  const now = deps.now();
  const rows = await all<{ id: number }>(
    db,
    `SELECT id FROM agent_tasks WHERE status='WAITING_APPROVAL' AND approval_expires_at IS NOT NULL AND approval_expires_at < ? LIMIT 5`,
    now.toISOString(),
  );
  let n = 0;
  for (const r of rows) {
    if (budget.remaining() < 4) break;
    const iso = now.toISOString();
    await run(
      db,
      `UPDATE agent_task_steps SET status='SKIPPED', error_code='APPROVAL_EXPIRED', error_message='승인 기한이 지나 실행하지 않았습니다.', completed_at=?, updated_at=?
       WHERE task_id=? AND status IN ('WAITING_APPROVAL','PENDING','APPROVED')`,
      iso,
      iso,
      r.id,
    );
    if (
      await transitionTask(db, r.id, 'WAITING_APPROVAL', 'EXPIRED', now, {
        errorCode: 'APPROVAL_EXPIRED',
        errorMessage: `${AGENT_LIMITS.approvalTtlHours}시간 안에 승인되지 않아 만료되었습니다.`,
      })
    )
      n++;
  }
  return n;
}

/**
 * 스케줄러용: 기존 단계가 끝난 뒤 독립 단계로 호출된다. 대상이 없으면 쿼리 2~3개로 끝난다.
 * 실패해도 기존 작업(판정·보고서·알림)에 영향을 주지 않도록 호출 측에서 예외를 삼킨다.
 */
export async function processAgentQueue(env: Env, deps: AppDeps, opts: { maxSteps: number; queryBudget: number }) {
  const budget = new QueryBudget(opts.queryBudget);
  const db = budget.wrap(env.DB);
  const settings = await getAgentSettings(db);
  if (!settings.enabled) return { skipped: 'disabled' };
  const expired = await expireApprovals(env.DB, deps, budget);
  const now = deps.now().toISOString();
  const next = await first<{ id: number; status: string }>(
    db,
    `SELECT id, status FROM agent_tasks WHERE status='QUEUED' OR (status='RUNNING' AND (lease_until IS NULL OR lease_until < ?)) OR status='VERIFYING'
     ORDER BY CASE status WHEN 'VERIFYING' THEN 1 ELSE 0 END, updated_at LIMIT 1`,
    now,
  );
  if (!next) return { expired, processed: null };
  const status =
    next.status === 'VERIFYING'
      ? await reverifyTask(env, env.DB, deps, next.id, budget)
      : await advanceTask(env, env.DB, deps, next.id, { maxSteps: opts.maxSteps, budget, actor: 'scheduler' });
  return { expired, processed: next.id, status, queries: budget.used };
}

export { toStepDto };
