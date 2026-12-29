import {
  DEFAULT_RUNBOOK_SETTINGS,
  RECOVERY_VERIFY_HOURS,
  RUNBOOK_BY_KEY,
  RUNBOOKS,
  type RunbookDefinition,
  type RunbookSettings,
} from '../../../../shared/ops';
import { PUBLICATION_STATE_LABEL, publicationReason, publicationState } from '../../../../shared/publications';
import type { AppDeps, Env } from '../../env';
import { all, first, parseJson, run, type Db } from '../../lib/db';
import { AppError, badRequest, conflict, notFound } from '../../lib/http';
import { audit, getSetting } from '../../repositories/common';
import { getIntegration, listIntegrations } from '../../repositories/integrations';
import { getProject, listSources } from '../../repositories/projects';
import { redact } from '../../security/redact';
import { median, percentile } from '../anomaly/stats';
import { GithubApiError } from '../github/client';
import { checkWorkflowState, getGithubClient, rerunWorkflow, syncGithubProjects } from '../github/service';
import { expiryInfo } from '../integrations/health';
import { kakaoStatus } from '../kakao/service';

/**
 * 복구 Runbook 실행.
 * - 실행 가능한 조치는 shared/ops.ts의 내부 Action Type만. AI가 만든 명령·URL은 실행하지 않는다.
 * - LOW(조회·점검)는 정책에 따라 자동 실행 가능, MEDIUM(외부 실행)은 승인 모달의 확인 문구 필수,
 *   HIGH(설정·외부 변경)는 실행기를 두지 않고 조치 계획만 보여 준다.
 * - 외부 실행 요청이 수락돼도 ‘복구 성공’이 아니다. 다음 동기화 결과로 따로 검증한다.
 */
export interface Finding {
  title: string;
  severity: 'info' | 'low' | 'medium' | 'high';
  detail?: string;
}
export interface ActionResult {
  summary: string;
  findings: Finding[];
  /** 외부 실행이 있어 복구 검증이 필요한가 */
  verify: boolean;
  data?: Record<string, unknown>;
}

interface ExecRow {
  id: number;
  runbook_key: string;
  action_type: string;
  risk_level: string;
  project_id: number | null;
  incident_id: number | null;
  anomaly_id: number | null;
  analysis_id: number | null;
  target_run_id: number | null;
  trigger_source: string;
  status: string;
  verification_status: string;
  idempotency_key: string;
  dedupe_key: string;
  approval_json: string;
  pre_state_json: string;
  result_json: string;
  failure_reason: string | null;
  verify_deadline_at: string | null;
  verified_at: string | null;
  actor: string;
  created_at: string;
  updated_at: string;
  project_name?: string | null;
}

export function toExecutionDto(e: ExecRow) {
  const def = RUNBOOK_BY_KEY.get(e.runbook_key);
  return {
    id: e.id,
    runbookKey: e.runbook_key,
    runbookName: def?.name ?? e.runbook_key,
    actionType: e.action_type,
    risk: e.risk_level,
    projectId: e.project_id,
    projectName: e.project_name ?? null,
    incidentId: e.incident_id,
    anomalyId: e.anomaly_id,
    analysisId: e.analysis_id,
    targetRunId: e.target_run_id,
    trigger: e.trigger_source,
    status: e.status,
    verificationStatus: e.verification_status,
    approval: parseJson<Record<string, unknown>>(e.approval_json, {}),
    preState: parseJson<Record<string, unknown>>(e.pre_state_json, {}),
    result: parseJson<Partial<ActionResult>>(e.result_json, {}),
    failureReason: e.failure_reason,
    verifyDeadlineAt: e.verify_deadline_at,
    verifiedAt: e.verified_at,
    actor: e.actor,
    createdAt: e.created_at,
    updatedAt: e.updated_at,
  };
}
export type ExecutionDto = ReturnType<typeof toExecutionDto>;

export interface ExecuteInput {
  projectId?: number;
  incidentId?: number;
  anomalyId?: number;
  analysisId?: number;
  runId?: number;
  idempotencyKey: string;
  confirm?: 'EXECUTE';
}

export async function executeRunbook(
  env: Env,
  db: Db,
  deps: AppDeps,
  key: string,
  input: ExecuteInput,
  actor: string,
  trigger: 'manual' | 'auto' = 'manual',
) {
  const now = deps.now();
  const iso = now.toISOString();
  const def = RUNBOOK_BY_KEY.get(key);
  if (!def) throw notFound('등록되지 않은 Runbook입니다.');
  if (!def.executable)
    throw new AppError(
      409,
      'NOT_EXECUTABLE',
      def.notImplementedReason ?? '실행기가 구현되지 않은 Runbook입니다(권장 조치로만 제공).',
    );
  if (trigger === 'auto' && !(def.autoEligible && def.risk === 'LOW'))
    throw new AppError(409, 'NOT_AUTO', '자동 실행은 LOW 위험 점검 Runbook만 가능합니다.');
  if (def.risk !== 'LOW' && input.confirm !== 'EXECUTE')
    throw badRequest(`${def.risk} 위험 조치는 승인(확인 문구)이 필요합니다.`);

  // 같은 idempotency key = 같은 요청 → 이전 결과를 돌려준다
  const dup = await first<ExecRow>(
    db,
    `SELECT * FROM runbook_executions WHERE idempotency_key=?`,
    input.idempotencyKey,
  );
  if (dup) return { duplicate: true, execution: toExecutionDto(dup) };

  // ---- 사전 검증 ----
  const reject = async (
    reason: string,
    ctx: { projectId?: number | null; runId?: number | null; pre?: Record<string, unknown> } = {},
  ) => {
    const res = await run(
      db,
      `INSERT INTO runbook_executions (runbook_key, action_type, risk_level, project_id, incident_id, anomaly_id, analysis_id, target_run_id, trigger_source,
         status, verification_status, idempotency_key, dedupe_key, approval_json, pre_state_json, result_json, failure_reason, actor, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,'rejected','not_applicable',?,?,?,?,'{}',?,?,?,?)`,
      def.key,
      def.actionType,
      def.risk,
      ctx.projectId ?? input.projectId ?? null,
      input.incidentId ?? null,
      input.anomalyId ?? null,
      input.analysisId ?? null,
      ctx.runId ?? null,
      trigger,
      input.idempotencyKey,
      `rejected:${input.idempotencyKey}`,
      JSON.stringify(approvalOf(def, input, actor, now, trigger)),
      JSON.stringify(ctx.pre ?? {}),
      reason,
      actor,
      iso,
      iso,
    );
    await audit(db, now, actor, 'runbook.rejected', 'runbook_execution', res.meta.last_row_id, {
      runbook: def.key,
      actionType: def.actionType,
      projectId: ctx.projectId ?? input.projectId ?? null,
      incidentId: input.incidentId ?? null,
      idempotencyKey: input.idempotencyKey,
      reason,
    });
    throw new AppError(409, 'PRECONDITION_FAILED', reason, { executionId: res.meta.last_row_id });
  };

  const incident = input.incidentId
    ? await first<{
        id: number;
        project_id: number | null;
        status: string;
        related_run_id: number | null;
        category: string;
      }>(db, `SELECT id, project_id, status, related_run_id, category FROM incidents WHERE id=?`, input.incidentId)
    : null;
  if (input.incidentId && !incident) throw notFound('장애가 없습니다.');
  if (incident && incident.status === 'resolved' && def.risk !== 'LOW')
    await reject('장애가 이미 해결되어 복구 조치를 실행하지 않습니다.');
  const projectId = input.projectId ?? incident?.project_id ?? null;
  const project = projectId ? await getProject(db, projectId) : null;
  if (def.requires.includes('project') || def.requires.includes('failed_github_run')) {
    if (!project) await reject('관련 프로젝트가 없거나 삭제되었습니다.', { projectId });
  }
  if (project && incident?.project_id && incident.project_id !== project.id)
    await reject('장애와 프로젝트가 일치하지 않습니다.', { projectId });

  let targetRunId: number | null = null;
  const pre: Record<string, unknown> = {
    incidentStatus: incident?.status ?? null,
    projectStatus: project?.last_status ?? null,
  };
  if (def.requires.includes('failed_github_run')) {
    targetRunId = input.runId ?? incident?.related_run_id ?? null;
    if (!targetRunId) await reject('재실행할 실패 run을 찾지 못했습니다.', { projectId });
    const r = await first<{
      id: number;
      project_id: number;
      source_type: string;
      status: string;
      run_attempt: number;
      updated_at: string;
      external_run_id: string;
    }>(
      db,
      `SELECT id, project_id, source_type, status, run_attempt, updated_at, external_run_id FROM runs WHERE id=?`,
      targetRunId,
    );
    if (!r) await reject('대상 실행 기록이 없습니다.', { projectId, runId: targetRunId });
    Object.assign(pre, {
      runStatus: r!.status,
      runAttempt: r!.run_attempt,
      runUpdatedAt: r!.updated_at,
      externalRunId: r!.external_run_id,
    });
    if (r!.project_id !== project!.id)
      await reject('대상 실행이 이 프로젝트의 것이 아닙니다.', { projectId, runId: targetRunId, pre });
    if (r!.source_type !== 'github_actions')
      await reject('GitHub Actions 실행만 재실행할 수 있습니다.', { projectId, runId: targetRunId, pre });
    if (r!.status !== 'failure')
      await reject(`대상 실행 상태가 바뀌었습니다(현재 ${r!.status}). 실패 상태에서만 재실행합니다.`, {
        projectId,
        runId: targetRunId,
        pre,
      });
  }
  if (def.requires.includes('github')) {
    const gh = await getIntegration(db, 'github');
    if (env.APP_MODE === 'demo')
      await reject('샘플 모드에서는 외부 실행을 하지 않습니다.', { projectId, runId: targetRunId, pre });
    if (!gh || gh.status !== 'connected')
      await reject(`GitHub 연결이 유효하지 않습니다(${gh?.status ?? '미연결'}).`, {
        projectId,
        runId: targetRunId,
        pre,
      });
    if (def.actionType === 'github.test_and_sync' && !project?.repo_owner)
      await reject('저장소가 연결되지 않은 프로젝트입니다.', { projectId, pre });
  }

  const dedupeKey = `${def.key}:${project?.id ?? '-'}:${targetRunId ?? incident?.id ?? '-'}`;
  let execId: number;
  try {
    const res = await run(
      db,
      `INSERT INTO runbook_executions (runbook_key, action_type, risk_level, project_id, incident_id, anomaly_id, analysis_id, target_run_id, trigger_source,
         status, verification_status, idempotency_key, dedupe_key, approval_json, pre_state_json, actor, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,'requested','not_applicable',?,?,?,?,?,?,?)`,
      def.key,
      def.actionType,
      def.risk,
      project?.id ?? null,
      incident?.id ?? null,
      input.anomalyId ?? null,
      input.analysisId ?? null,
      targetRunId,
      trigger,
      input.idempotencyKey,
      dedupeKey,
      JSON.stringify(approvalOf(def, input, actor, now, trigger)),
      JSON.stringify(pre),
      actor,
      iso,
      iso,
    );
    execId = res.meta.last_row_id;
  } catch (e) {
    if (/UNIQUE/i.test(String((e as Error)?.message)))
      throw conflict('같은 대상에 대한 같은 조치가 이미 실행 중이거나 결과 확인 중입니다.');
    throw e;
  }
  await run(db, `UPDATE runbook_executions SET status='running', updated_at=? WHERE id=?`, iso, execId);

  let result: ActionResult;
  try {
    result = await performAction(env, db, deps, def, {
      projectId: project?.id ?? null,
      runId: targetRunId,
      incidentId: incident?.id ?? null,
      idempotencyKey: input.idempotencyKey,
      actor,
    });
  } catch (e) {
    const reason = e instanceof AppError || e instanceof GithubApiError ? e.message : '실행 중 오류가 발생했습니다.';
    const done = deps.now().toISOString();
    await run(
      db,
      `UPDATE runbook_executions SET status='failed', failure_reason=?, updated_at=? WHERE id=?`,
      redact(reason, 300),
      done,
      execId,
    );
    await audit(db, deps.now(), actor, 'runbook.failed', 'runbook_execution', execId, {
      runbook: def.key,
      actionType: def.actionType,
      projectId: project?.id ?? null,
      incidentId: incident?.id ?? null,
      idempotencyKey: input.idempotencyKey,
      reason,
    });
    const ex = await first<ExecRow>(db, `SELECT * FROM runbook_executions WHERE id=?`, execId);
    return { duplicate: false, execution: toExecutionDto(ex!) };
  }
  const done = deps.now();
  const verify = result.verify;
  await run(
    db,
    `UPDATE runbook_executions SET status='succeeded', verification_status=?, result_json=?, verify_deadline_at=?, updated_at=? WHERE id=?`,
    verify ? 'pending' : 'not_applicable',
    JSON.stringify({ ...result, summary: redact(result.summary, 500) }).slice(0, 8000),
    verify
      ? new Date(
          done.getTime() + (def.actionType === 'github.test_and_sync' ? 1 : RECOVERY_VERIFY_HOURS) * 3_600_000,
        ).toISOString()
      : null,
    done.toISOString(),
    execId,
  );
  await audit(db, done, actor, 'runbook.executed', 'runbook_execution', execId, {
    runbook: def.key,
    actionType: def.actionType,
    risk: def.risk,
    trigger,
    projectId: project?.id ?? null,
    incidentId: incident?.id ?? null,
    runId: targetRunId,
    idempotencyKey: input.idempotencyKey,
    verify,
  });
  const ex = await first<ExecRow>(db, `SELECT * FROM runbook_executions WHERE id=?`, execId);
  return { duplicate: false, execution: toExecutionDto(ex!) };
}

function approvalOf(def: RunbookDefinition, input: ExecuteInput, actor: string, now: Date, trigger: string) {
  return def.risk === 'LOW'
    ? {
        required: false,
        trigger,
        policy: trigger === 'auto' ? 'autoExecuteLowRisk' : 'manual',
        actor,
        at: now.toISOString(),
      }
    : { required: true, confirm: input.confirm ?? null, approvedBy: actor, approvedAt: now.toISOString(), trigger };
}

async function performAction(
  env: Env,
  db: Db,
  deps: AppDeps,
  def: RunbookDefinition,
  ctx: {
    projectId: number | null;
    runId: number | null;
    incidentId: number | null;
    idempotencyKey: string;
    actor: string;
  },
): Promise<ActionResult> {
  const now = deps.now();
  switch (def.actionType) {
    case 'github.rerun_failed_jobs':
    case 'github.rerun_all': {
      // 기존 승인 기반 재실행을 그대로 쓴다: 직전 GitHub 상태 재확인·5분 중복 차단·감사 로그
      const r = await rerunWorkflow(
        env,
        db,
        deps,
        ctx.runId!,
        { idempotencyKey: `rb:${ctx.idempotencyKey}`, failedJobsOnly: def.actionType === 'github.rerun_failed_jobs' },
        ctx.actor,
      );
      if (r.duplicate) throw conflict('이미 처리된 재실행 요청입니다.');
      return {
        summary: `GitHub가 재실행 요청을 수락했습니다(${def.actionType === 'github.rerun_failed_jobs' ? '실패 job만' : '전체'}). 아직 복구된 것은 아니며 다음 동기화 결과로 확인합니다.`,
        findings: [{ title: '요청 수락(HTTP 201)', severity: 'info', detail: r.url ?? undefined }],
        verify: true,
        data: { githubUrl: r.url },
      };
    }
    case 'github.test_and_sync': {
      const p = (await getProject(db, ctx.projectId!))!;
      const gh = await getGithubClient(env, db, deps);
      if (!gh) throw new AppError(409, 'NOT_CONFIGURED', 'GitHub가 연결되지 않았습니다.');
      const src = (await listSources(db, p.id)).find((s) => s.source_type === 'github_actions' && s.is_enabled === 1);
      const wf = src && src.external_identifier !== '*' ? src.external_identifier : null;
      const state = await checkWorkflowState(gh.client, p, wf);
      const sync = await syncGithubProjects(env, db, deps, { maxProjects: 1, projectId: p.id });
      const findings: Finding[] = [{ title: `저장소 ${state.repo.fullName} 접근 정상`, severity: 'info' }];
      if (state.repo.archived) findings.push({ title: '저장소가 보관(archived) 상태입니다', severity: 'high' });
      if (wf && !state.target)
        findings.push({ title: `워크플로 ${wf}을(를) 찾을 수 없습니다(삭제/이름 변경)`, severity: 'high' });
      if (state.target && state.target.state !== 'active')
        findings.push({
          title: `워크플로 비활성(${state.target.state}) — GitHub Actions에서 다시 활성화 필요`,
          severity: 'high',
        });
      findings.push({
        title: `동기화 ${sync.synced}건${sync.errors ? `, 오류 ${sync.errors}건` : ''}`,
        severity: sync.errors ? 'medium' : 'info',
      });
      return {
        summary: '연결 테스트와 동기화를 실행했습니다(외부 변경 없음).',
        findings,
        verify: Boolean(ctx.incidentId),
        data: { workflow: state.target ?? null },
      };
    }
    case 'heartbeat.status_check': {
      const [key, runs, mism] = await Promise.all([
        first<{ secret_hint: string; created_at: string }>(
          db,
          `SELECT secret_hint, created_at FROM project_secrets WHERE project_id=? AND kind='heartbeat' AND revoked_at IS NULL ORDER BY id DESC LIMIT 1`,
          ctx.projectId,
        ),
        all<{
          status: string;
          started_at: string | null;
          completed_at: string | null;
          safe_error_message: string | null;
        }>(
          db,
          `SELECT status, started_at, completed_at, safe_error_message FROM runs WHERE project_id=? AND source_type='heartbeat' ORDER BY COALESCE(started_at, created_at) DESC LIMIT 30`,
          ctx.projectId,
        ),
        first<{ n: number }>(
          db,
          `SELECT COUNT(*) AS n FROM incidents WHERE project_id=? AND category='SIGNATURE_MISMATCH' AND status IN ('open','acknowledged')`,
          ctx.projectId,
        ),
      ]);
      const findings: Finding[] = [];
      findings.push(
        key
          ? { title: `활성 키 ${key.secret_hint}… (발급 ${key.created_at.slice(0, 10)})`, severity: 'info' }
          : { title: '활성 Heartbeat 키가 없습니다', severity: 'high' },
      );
      if (!runs.length) findings.push({ title: '수신된 Heartbeat가 없습니다', severity: 'medium' });
      else {
        const starts = runs
          .map((r) => r.started_at)
          .filter(Boolean)
          .map((s) => new Date(s!).getTime());
        const gaps = starts.slice(0, -1).map((s, i) => s - starts[i + 1]!);
        const med = median(gaps);
        findings.push({
          title: `마지막 수신 ${runs[0]!.started_at ?? '-'}${med ? ` · 평균 간격 약 ${Math.round(med / 3_600_000)}시간` : ''}`,
          severity: 'info',
        });
        const fails = runs.filter((r) => r.status === 'failure');
        if (fails.length)
          findings.push({
            title: `최근 30건 중 실패 보고 ${fails.length}건`,
            severity: 'medium',
            detail: fails[0]!.safe_error_message ?? undefined,
          });
        const stuck = runs.filter((r) => r.status === 'running');
        if (stuck.length) findings.push({ title: `완료 보고가 없는 시작 ${stuck.length}건`, severity: 'medium' });
      }
      if ((mism?.n ?? 0) > 0)
        findings.push({ title: '서명 불일치 장애가 열려 있습니다 — 키 교체 여부 확인', severity: 'high' });
      return { summary: 'Heartbeat 상태를 점검했습니다(조회 전용).', findings, verify: false };
    }
    case 'kakao.token_status_check': {
      const s = await kakaoStatus(env, db);
      const exp = expiryInfo(s.refreshExpiresAt, 'kakao_token_response', now);
      const findings: Finding[] = [
        { title: `연결 상태: ${s.status}`, severity: s.status === 'connected' ? 'info' : 'high' },
        {
          title: s.refreshExpiresAt
            ? `refresh token 만료 예정 ${s.refreshExpiresAt.slice(0, 10)} (${exp.daysLeft}일 남음)`
            : 'refresh token 만료일 정보 없음',
          severity: exp.stage !== null && exp.stage <= 7 ? 'high' : 'info',
        },
        { title: `마지막 토큰 갱신 ${s.lastRefreshAt ?? '-'}`, severity: 'info' },
      ];
      if (s.lastDelivery)
        findings.push({
          title: `마지막 발송 ${s.lastDelivery.status} (${s.lastDelivery.notification_type})`,
          severity: s.lastDelivery.status === 'failed' ? 'medium' : 'info',
          detail: s.lastDelivery.safe_error_message ?? undefined,
        });
      if (s.status === 'reauth_required')
        findings.push({ title: '재연결 필요 — 알림 화면에서 카카오를 다시 연결하세요', severity: 'high' });
      if (!s.configured) findings.push({ title: '카카오 앱 키(KAKAO_REST_API_KEY) 미설정', severity: 'high' });
      return { summary: '카카오 OAuth·토큰 상태를 점검했습니다(메시지 미발송).', findings, verify: false };
    }
    case 'routine.reply_status_check': {
      const routines = await listIntegrations(db, 'claude_routine');
      const jobs = await all<{
        id: number;
        status: string;
        started_at: string | null;
        completed_at: string | null;
        callback_token_hash: string | null;
        project_name: string;
      }>(
        db,
        `SELECT j.id, j.status, j.started_at, j.completed_at, j.callback_token_hash, p.name AS project_name FROM maintenance_jobs j JOIN projects p ON p.id=j.project_id
         WHERE j.analysis_kind='claude_routine' ORDER BY j.id DESC LIMIT 20`,
      );
      const findings: Finding[] = routines.length
        ? routines.map(
            (r) =>
              ({
                title: `${r.display_name}: ${r.status}`,
                severity: r.status === 'connected' ? 'info' : 'high',
                detail: r.last_error_message_safe ?? undefined,
              }) as Finding,
          )
        : [{ title: 'Claude Routine이 등록되지 않았습니다(규칙 기반 분석만 동작)', severity: 'medium' }];
      const waiting = jobs.filter((j) => ['started', 'running'].includes(j.status));
      const overdue = waiting.filter(
        (j) => j.started_at && now.getTime() - new Date(j.started_at).getTime() > 6 * 3_600_000,
      );
      findings.push({
        title: `결과 회신 대기 ${waiting.length}건(6시간 초과 ${overdue.length}건)`,
        severity: overdue.length ? 'medium' : 'info',
      });
      for (const j of overdue.slice(0, 3))
        findings.push({
          title: `작업 #${j.id} ${j.project_name} — 회신 없음`,
          severity: 'medium',
          detail: 'Routine 환경 허용 도메인·세션 상태를 claude.ai에서 확인',
        });
      const last = jobs.find((j) => j.completed_at && ['completed', 'needs_review'].includes(j.status));
      findings.push({ title: `마지막 결과 회신 ${last?.completed_at ?? '없음'}`, severity: 'info' });
      return { summary: 'Routine 호출·회신 상태를 점검했습니다(Routine 미호출).', findings, verify: false };
    }
    case 'publication.status_review': {
      const pubs = await all<{
        platform: string;
        title: string | null;
        status: string;
        platform_url: string | null;
        verification_status: string;
        error_code: string | null;
        scheduled_at: string | null;
        verify_code: string | null;
      }>(
        db,
        `SELECT platform, title, status, platform_url, verification_status, error_code, scheduled_at, verify_code FROM publications WHERE project_id=?
         ORDER BY COALESCE(published_at, scheduled_at, updated_at) DESC LIMIT 10`,
        ctx.projectId,
      );
      if (!pubs.length)
        return {
          summary: '게시 추적 데이터가 없습니다.',
          findings: [{ title: '게시 이벤트가 연동되지 않은 프로젝트입니다', severity: 'info' }],
          verify: false,
        };
      const findings: Finding[] = pubs.map((p) => {
        const like = { ...p, verificationStatus: p.verification_status, scheduledAt: p.scheduled_at, verifyCode: p.verify_code };
        const state = publicationState(like, now);
        return {
          title: `${p.platform} “${p.title ?? '-'}” ${PUBLICATION_STATE_LABEL[state]}${p.platform_url ? '' : ' · URL 없음'}`,
          severity: state === 'failed' ? 'high' : ['awaiting', 'missing', 'progress'].includes(state) ? 'medium' : 'info',
          detail: p.error_code ?? publicationReason(like, now) ?? undefined,
        };
      });
      findings.push({
        title: 'HQ가 직접 확인하는 플랫폼은 YouTube뿐입니다. 나머지는 플랫폼에서 직접 확인하세요.',
        severity: 'low',
      });
      return { summary: '게시 상태를 HQ 기록 기준으로 점검했습니다.', findings, verify: false };
    }
    case 'analysis.duration_review': {
      const runs = await all<{
        id: number;
        workflow_name: string | null;
        duration_seconds: number;
        started_at: string;
      }>(
        db,
        `SELECT id, workflow_name, duration_seconds, started_at FROM runs WHERE project_id=? AND duration_seconds IS NOT NULL AND status IN ('success','failure')
           AND source_type != 'github_commits' ORDER BY started_at DESC LIMIT 200`,
        ctx.projectId,
      );
      const by = new Map<string, typeof runs>();
      for (const r of runs) by.set(r.workflow_name ?? '-', [...(by.get(r.workflow_name ?? '-') ?? []), r]);
      const findings: Finding[] = [];
      for (const [wf, list] of by) {
        const d = list.map((x) => x.duration_seconds);
        const slow = [...list].sort((a, b) => b.duration_seconds - a.duration_seconds)[0]!;
        findings.push({
          title: `${wf}: 최근 ${list[0]!.duration_seconds}초 · 중앙값 ${median(d)}초 · P90 ${percentile(d, 0.9)}초 (표본 ${d.length})`,
          severity: list[0]!.duration_seconds > 2 * (median(d) ?? Infinity) ? 'medium' : 'info',
          detail: `가장 느린 실행 #${slow.id} ${slow.duration_seconds}초 (${slow.started_at.slice(0, 10)})`,
        });
      }
      if (!findings.length) findings.push({ title: '소요 시간이 기록된 실행이 없습니다', severity: 'info' });
      return { summary: '워크플로별 실행 시간을 분석했습니다.', findings, verify: false };
    }
    case 'analysis.error_review': {
      const fails = await all<{
        id: number;
        workflow_name: string | null;
        error_code: string | null;
        safe_error_message: string | null;
        started_at: string | null;
        source_type: string;
        external_run_id: string;
      }>(
        db,
        `SELECT id, workflow_name, error_code, safe_error_message, started_at, source_type, external_run_id FROM runs WHERE project_id=? AND status='failure' ORDER BY started_at DESC LIMIT 10`,
        ctx.projectId,
      );
      const findings: Finding[] = [];
      const codes = new Map<string, number>();
      for (const f of fails) codes.set(f.error_code ?? 'UNKNOWN', (codes.get(f.error_code ?? 'UNKNOWN') ?? 0) + 1);
      for (const [c, n] of codes) findings.push({ title: `오류 코드 ${c}: ${n}회`, severity: 'info' });
      for (const f of fails.slice(0, 3))
        findings.push({
          title: `#${f.id} ${f.started_at ?? '-'} ${f.workflow_name ?? ''}`,
          severity: 'medium',
          detail: f.safe_error_message ?? undefined,
        });
      const latest = fails.find((f) => f.source_type === 'github_actions');
      const p = ctx.projectId ? await getProject(db, ctx.projectId) : null;
      const gh = await getGithubClient(env, db, deps).catch(() => null);
      if (latest && p?.repo_owner && gh) {
        try {
          const jobs = await gh.client.listJobs(p.repo_owner, p.repo_name!, latest.external_run_id);
          for (const j of jobs.filter((x) => x.conclusion === 'failure' || x.conclusion === 'timed_out')) {
            const st = (j.steps ?? [])
              .filter((s) => s.conclusion === 'failure' || s.conclusion === 'timed_out')
              .map((s) => s.name);
            findings.push({
              title: `실패 job: ${redact(j.name, 100)}${st.length ? ` › ${st.map((s) => redact(s, 80)).join(', ')}` : ''}`,
              severity: 'high',
              detail: j.html_url,
            });
          }
        } catch (e) {
          findings.push({
            title: 'GitHub job 정보를 가져오지 못했습니다',
            severity: 'low',
            detail: redact((e as Error).message, 150),
          });
        }
      } else if (latest) {
        findings.push({
          title: 'GitHub 미연결(또는 샘플 모드)이라 job·step 정보는 확인하지 못했습니다',
          severity: 'low',
        });
      }
      if (!fails.length) findings.push({ title: '최근 실패 실행이 없습니다', severity: 'info' });
      return { summary: '최근 실패 실행의 오류를 모았습니다(로그 원문 제외).', findings, verify: false };
    }
    default:
      throw new AppError(409, 'NOT_EXECUTABLE', '실행기가 없는 조치입니다.');
  }
}

export type RecoveryTransition = {
  executionId: number;
  runbookKey: string;
  projectId: number | null;
  projectName: string | null;
  outcome: 'recovered' | 'not_recovered' | 'unverified';
};

/** 외부 실행 후 복구 여부 검증(스케줄러). 요청 수락만으로는 복구로 보지 않는다. */
export async function verifyRecoveries(db: Db, now: Date): Promise<RecoveryTransition[]> {
  const pending = await all<ExecRow>(
    db,
    `SELECT e.*, p.name AS project_name FROM runbook_executions e LEFT JOIN projects p ON p.id = e.project_id WHERE e.verification_status='pending' ORDER BY e.id LIMIT 30`,
  );
  const out: RecoveryTransition[] = [];
  const iso = now.toISOString();
  for (const e of pending) {
    const pre = parseJson<{ runAttempt?: number }>(e.pre_state_json, {});
    let outcome: RecoveryTransition['outcome'] | null = null;
    let detail = '';
    if (e.action_type.startsWith('github.rerun') && e.target_run_id) {
      const r = await first<{ status: string; run_attempt: number; updated_at: string }>(
        db,
        `SELECT status, run_attempt, updated_at FROM runs WHERE id=?`,
        e.target_run_id,
      );
      const newAttempt = r && r.run_attempt > (pre.runAttempt ?? 1);
      if (r && newAttempt && r.status === 'success') outcome = 'recovered';
      else if (r && newAttempt && r.status === 'failure') outcome = 'not_recovered';
      detail = r ? `run 상태 ${r.status}, 시도 ${r.run_attempt}회차` : 'run 없음';
    } else if (e.action_type === 'github.test_and_sync') {
      const inc = e.incident_id
        ? await first<{ status: string }>(db, `SELECT status FROM incidents WHERE id=?`, e.incident_id)
        : null;
      const p = e.project_id
        ? await first<{ last_sync_error_code: string | null }>(
            db,
            `SELECT last_sync_error_code FROM projects WHERE id=?`,
            e.project_id,
          )
        : null;
      if (inc?.status === 'resolved' && !p?.last_sync_error_code) outcome = 'recovered';
      detail = `장애 ${inc?.status ?? '-'}, 수집 오류 ${p?.last_sync_error_code ?? '없음'}`;
    }
    if (!outcome && e.verify_deadline_at && e.verify_deadline_at < iso) outcome = 'unverified';
    if (!outcome) continue;
    const result = {
      ...parseJson<Record<string, unknown>>(e.result_json, {}),
      verification: { outcome, detail, at: iso },
    };
    await run(
      db,
      `UPDATE runbook_executions SET verification_status=?, verified_at=?, result_json=?, updated_at=? WHERE id=?`,
      outcome,
      iso,
      JSON.stringify(result),
      iso,
      e.id,
    );
    await audit(db, now, 'scheduler', 'runbook.verified', 'runbook_execution', e.id, { outcome, detail });
    out.push({
      executionId: e.id,
      runbookKey: e.runbook_key,
      projectId: e.project_id,
      projectName: e.project_name ?? null,
      outcome,
    });
  }
  return out;
}

export async function listExecutions(db: Db, q: { projectId?: number; incidentId?: number; limit?: number }) {
  const rows = await all<ExecRow>(
    db,
    `SELECT e.*, p.name AS project_name FROM runbook_executions e LEFT JOIN projects p ON p.id = e.project_id
     WHERE (? IS NULL OR e.project_id = ?) AND (? IS NULL OR e.incident_id = ?) ORDER BY e.id DESC LIMIT ?`,
    q.projectId ?? null,
    q.projectId ?? null,
    q.incidentId ?? null,
    q.incidentId ?? null,
    Math.min(q.limit ?? 50, 200),
  );
  return rows.map(toExecutionDto);
}

/** Runbook 목록 + 최근 30일 실행 통계 */
export async function runbookCatalog(db: Db, now: Date) {
  const since = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const stats = await all<{
    runbook_key: string;
    status: string;
    verification_status: string;
    n: number;
    last_at: string;
  }>(
    db,
    `SELECT runbook_key, status, verification_status, COUNT(*) AS n, MAX(created_at) AS last_at FROM runbook_executions WHERE created_at >= ? GROUP BY runbook_key, status, verification_status`,
    since,
  );
  const projects = await all<{ id: number; name: string; repo_owner: string | null; has_hb: number }>(
    db,
    `SELECT p.id, p.name, p.repo_owner, EXISTS(SELECT 1 FROM project_sources s WHERE s.project_id=p.id AND s.source_type='heartbeat' AND s.is_enabled=1) AS has_hb
     FROM projects p WHERE p.deleted_at IS NULL AND p.is_active = 1 ORDER BY p.name`,
  );
  const settings = await getSetting<RunbookSettings>(db, 'runbooks', DEFAULT_RUNBOOK_SETTINGS);
  return {
    settings,
    runbooks: RUNBOOKS.map((r) => {
      const s = stats.filter((x) => x.runbook_key === r.key);
      const sum = (pred: (x: (typeof s)[number]) => boolean) => s.filter(pred).reduce((a, b) => a + b.n, 0);
      const applicable =
        r.requires.includes('github') || r.requires.includes('failed_github_run')
          ? projects.filter((p) => p.repo_owner)
          : r.actionType === 'heartbeat.status_check'
            ? projects.filter((p) => p.has_hb)
            : r.requires.includes('project')
              ? projects
              : [];
      return {
        ...r,
        autoExecution: r.autoEligible && settings.autoExecuteLowRisk,
        applicableProjects: applicable.map((p) => ({ id: p.id, name: p.name })),
        stats: {
          total: sum(() => true),
          succeeded: sum((x) => x.status === 'succeeded'),
          failed: sum((x) => x.status === 'failed'),
          rejected: sum((x) => x.status === 'rejected'),
          recovered: sum((x) => x.verification_status === 'recovered'),
          notRecovered: sum((x) => x.verification_status === 'not_recovered' || x.verification_status === 'unverified'),
          lastAt:
            s
              .map((x) => x.last_at)
              .sort()
              .pop() ?? null,
        },
      };
    }),
  };
}
