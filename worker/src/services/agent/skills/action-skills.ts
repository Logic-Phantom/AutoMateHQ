// 분석·복구·유지보수 Skill. 새 로직을 만들지 않고 기존 서비스(startAnalysis·executeRunbook·startMaintenance)를
// 그대로 호출한다. 기존 서비스의 정책(유지보수 허용 범위·Runbook 사전 검증·Routine 호출 제한·idempotency)이 그대로 적용된다.
import { z } from 'zod';
import type { AgentRisk } from '../../../../../shared/agent';
import { RUNBOOK_BY_KEY, type RiskLevel } from '../../../../../shared/ops';
import type { MaintenanceMode } from '../../../../../shared/constants';
import { first } from '../../../lib/db';
import { startAnalysis } from '../../analysis/service';
import { startMaintenance } from '../../maintenance/service';
import { executeRunbook } from '../../runbooks/service';
import type { SkillContext, SkillDefinition, Verification } from '../types';

// ---------------- AI 장애 분석 ----------------
const analyzeInput = z.object({ incidentId: z.number().int().positive(), useRoutine: z.boolean().default(false) });
const analyzeOutput = z.object({
  analysisId: z.number(),
  status: z.string(),
  message: z.string(),
  sessionUrl: z.string().nullable(),
});

async function analysisVerification(ctx: SkillContext, id: number): Promise<Verification> {
  const a = await first<{ status: string; error_message: string | null }>(
    ctx.db,
    `SELECT status, error_message FROM ai_analyses WHERE id=?`,
    id,
  );
  switch (a?.status) {
    case 'rule_done':
      return { status: 'VERIFIED_COMPLETED', note: '규칙 기반 분석이 저장되었습니다(AI 분석 아님).' };
    case 'ai_completed':
      return {
        status: 'REPORTED_COMPLETED',
        note: 'Claude Routine이 분석 결과를 회신했습니다(내용은 장애 상세에서 확인).',
      };
    case 'ai_requested':
    case 'collecting':
      return {
        status: 'REQUEST_ACCEPTED',
        note: 'Routine 세션이 만들어졌고 결과 회신을 기다리는 중입니다.',
        pending: true,
      };
    case 'ai_no_reply':
      return { status: 'UNCONFIRMED', note: '제한 시간 안에 Routine 회신이 없었습니다.' };
    default:
      return { status: 'FAILED', note: a?.error_message ?? '분석이 실패했습니다.' };
  }
}

export const incidentAnalyze: SkillDefinition<z.infer<typeof analyzeInput>, z.infer<typeof analyzeOutput>> = {
  id: 'incident.analyze',
  name: '장애 분석',
  description:
    '기존 AI 장애 분석(startAnalysis)을 호출합니다. 규칙 기반 분석은 항상, Routine 상세 분석은 승인 후에만 요청합니다.',
  group: 'incident',
  risk: 'A1',
  external: (i) => i.useRoutine === true,
  readOnly: false,
  enabled: true,
  projectScoped: false,
  inputSchema: analyzeInput,
  outputSchema: analyzeOutput,
  timeoutMs: 25_000,
  maxAttempts: 1,
  queryCost: 18,
  effectKey: (i, d) => (i.useRoutine ? `analysis:routine:${i.incidentId}:${d}` : null),
  async precheck(ctx, input) {
    const inc = await first<{ status: string }>(ctx.db, `SELECT status FROM incidents WHERE id=?`, input.incidentId);
    if (!inc) return '장애가 없습니다.';
    return null;
  },
  async execute(ctx, input) {
    const r = await startAnalysis(
      ctx.env,
      ctx.db,
      ctx.deps,
      input.incidentId,
      { useRoutine: input.useRoutine },
      ctx.actor,
    );
    return {
      output: { analysisId: r.analysisId, status: r.status, message: r.message, sessionUrl: r.sessionUrl },
      linked: { type: 'ai_analysis', id: r.analysisId },
    };
  },
  verify: (ctx, _i, r) => analysisVerification(ctx, r.output.analysisId),
  reverify: (ctx, linked) => analysisVerification(ctx, linked.id),
};

// ---------------- Runbook 실행 ----------------
const RUNBOOK_RISK: Record<RiskLevel, AgentRisk> = { LOW: 'A1', MEDIUM: 'A2', HIGH: 'A4' };
const runbookInput = z.object({
  runbookKey: z.string().refine((k) => RUNBOOK_BY_KEY.has(k), '등록되지 않은 Runbook입니다.'),
  incidentId: z.number().int().positive(),
  projectId: z.number().int().positive().optional(),
});
const runbookOutput = z.object({
  executionId: z.number().nullable(),
  duplicate: z.boolean(),
  status: z.string(),
  verificationStatus: z.string(),
  failureReason: z.string().nullable(),
});

async function runbookVerification(ctx: SkillContext, id: number): Promise<Verification> {
  const e = await first<{ status: string; verification_status: string; failure_reason: string | null }>(
    ctx.db,
    `SELECT status, verification_status, failure_reason FROM runbook_executions WHERE id=?`,
    id,
  );
  if (!e) return { status: 'UNCONFIRMED', note: 'Runbook 실행 기록을 찾을 수 없습니다.' };
  if (e.status === 'rejected') return { status: 'FAILED', note: e.failure_reason ?? '사전 검증에서 거부되었습니다.' };
  if (e.status === 'failed') return { status: 'FAILED', note: e.failure_reason ?? 'Runbook 실행이 실패했습니다.' };
  if (e.status === 'requested' || e.status === 'running')
    return { status: 'STARTED', note: 'Runbook 실행이 진행 중입니다.', pending: true };
  switch (e.verification_status) {
    case 'pending':
      return {
        status: 'REQUEST_ACCEPTED',
        note: '외부 실행 요청이 수락되었습니다. 다음 동기화에서 복구 여부를 확인합니다.',
        pending: true,
      };
    case 'recovered':
      return { status: 'VERIFIED_COMPLETED', note: '다음 동기화 데이터로 복구가 확인되었습니다.' };
    case 'not_recovered':
      return { status: 'FAILED', note: '실행 후에도 복구되지 않았습니다.' };
    case 'unverified':
      return { status: 'UNCONFIRMED', note: '검증 기한 안에 복구 여부를 확인하지 못했습니다.' };
    default:
      return { status: 'VERIFIED_COMPLETED', note: '점검 Runbook이 실행되었고 결과가 기록되었습니다.' };
  }
}

export const runbookExecute: SkillDefinition<z.infer<typeof runbookInput>, z.infer<typeof runbookOutput>> = {
  id: 'runbook.execute',
  name: 'Runbook 실행',
  description:
    '기존 승인형 Runbook 실행 경로(executeRunbook)를 그대로 씁니다. 사전 검증·idempotency·복구 검증은 기존 서비스가 합니다.',
  group: 'recovery',
  risk: (i) => RUNBOOK_RISK[RUNBOOK_BY_KEY.get(i.runbookKey)?.risk ?? 'HIGH'],
  displayRisk: 'A2',
  external: (i) => RUNBOOK_BY_KEY.get(i.runbookKey)?.risk !== 'LOW',
  readOnly: false,
  enabled: true,
  projectScoped: false,
  inputSchema: runbookInput,
  outputSchema: runbookOutput,
  timeoutMs: 25_000,
  maxAttempts: 1,
  idempotentByKey: true,
  queryCost: 14,
  availability: (a) =>
    a.githubConnected || a.demo
      ? { ok: true }
      : { ok: true, reason: 'GitHub 연동이 없으면 GitHub 관련 Runbook은 사전 검증에서 거부됩니다.' },
  // 외부에 영향을 주는 Runbook(MEDIUM 이상)만 하루 1회로 막는다. LOW 점검은 HQ 안 조회라 다시 돌려도 안전하다
  effectKey: (i, d) =>
    RUNBOOK_BY_KEY.get(i.runbookKey)?.risk === 'LOW' ? null : `runbook:${i.runbookKey}:${i.incidentId}:${d}`,
  allowKey: (i) => `runbook.execute:${i.runbookKey}`,
  async precheck(ctx, input) {
    const def = RUNBOOK_BY_KEY.get(input.runbookKey);
    if (!def?.executable) return def?.notImplementedReason ?? '실행기가 없는 Runbook입니다.';
    const inc = await first<{ status: string }>(ctx.db, `SELECT status FROM incidents WHERE id=?`, input.incidentId);
    if (!inc) return '장애가 없습니다.';
    if (inc.status === 'resolved' && def.risk !== 'LOW') return '장애가 이미 해결되어 복구 조치를 실행하지 않습니다.';
    return null;
  },
  async execute(ctx, input) {
    const r = await executeRunbook(
      ctx.env,
      ctx.db,
      ctx.deps,
      input.runbookKey,
      {
        incidentId: input.incidentId,
        projectId: input.projectId,
        // 같은 Step은 항상 같은 키 → 재호출해도 기존 서비스가 이전 결과를 돌려준다
        idempotencyKey: ctx.effectKey ?? `agent:${ctx.taskId}:${ctx.stepId}`,
        confirm: 'EXECUTE',
      },
      ctx.actor,
      'manual',
    );
    return {
      output: {
        executionId: r.execution.id,
        duplicate: r.duplicate === true,
        status: r.execution.status,
        verificationStatus: r.execution.verificationStatus,
        failureReason: r.execution.failureReason,
      },
      linked: { type: 'runbook_execution', id: r.execution.id },
    };
  },
  verify: (ctx, _i, r) =>
    r.output.executionId
      ? runbookVerification(ctx, r.output.executionId)
      : { status: 'UNCONFIRMED', note: '실행 기록이 없습니다.' },
  reverify: (ctx, linked) => runbookVerification(ctx, linked.id),
};

// ---------------- Claude Routine 유지보수 ----------------
const routineInput = z.object({ projectId: z.number().int().positive() });
const routineOutput = z.object({
  jobId: z.number(),
  status: z.string(),
  message: z.string().nullable(),
  sessionUrl: z.string().nullable(),
});

async function maintenanceVerification(ctx: SkillContext, id: number): Promise<Verification> {
  const j = await first<{ status: string; summary: string | null; analysis_kind: string }>(
    ctx.db,
    `SELECT status, summary, analysis_kind FROM maintenance_jobs WHERE id=?`,
    id,
  );
  switch (j?.status) {
    case 'started':
    case 'running':
      return {
        status: 'REQUEST_ACCEPTED',
        note: 'Routine 세션이 시작되었습니다. 결과 회신을 기다립니다(완료 아님).',
        pending: true,
      };
    case 'completed':
      return { status: 'REPORTED_COMPLETED', note: 'Routine이 결과를 회신했습니다(AI 유지보수 화면에서 검토).' };
    case 'needs_review':
      return { status: 'REPORTED_COMPLETED', note: 'Routine이 회신했지만 검토가 필요합니다(테스트 미통과 등).' };
    case 'rule_based_done':
      return { status: 'PARTIAL', note: 'Routine이 연결되지 않아 규칙 기반 점검만 기록했습니다.' };
    case 'not_configured':
      return { status: 'FAILED', note: '이 용도의 Claude Routine이 등록되지 않았습니다.' };
    case 'blocked':
      return { status: 'FAILED', note: j.summary ?? '프로젝트 유지보수 정책에서 막혔습니다.' };
    case 'cancelled':
      return { status: 'UNCONFIRMED', note: j.summary ?? '회신 없이 종료되었습니다.' };
    default:
      return { status: 'FAILED', note: j?.summary ?? 'Routine 호출이 실패했습니다.' };
  }
}

function routineSkill(
  mode: MaintenanceMode,
  id: string,
  name: string,
  risk: AgentRisk,
  description: string,
): SkillDefinition<z.infer<typeof routineInput>, z.infer<typeof routineOutput>> {
  return {
    id,
    name,
    description,
    group: 'maintenance',
    risk,
    external: true,
    readOnly: false,
    enabled: true,
    projectScoped: true,
    inputSchema: routineInput,
    outputSchema: routineOutput,
    timeoutMs: 25_000,
    maxAttempts: 1,
    queryCost: 10,
    availability: (a) => {
      if (a.demo) return { ok: true, reason: '샘플 모드: Routine을 호출하지 않고 규칙 기반 결과만 남깁니다.' };
      const purpose = mode === 'DRAFT_PR' ? 'draft_pr' : 'audit';
      if (a.routinePurposes.includes(purpose) || (mode !== 'DRAFT_PR' && a.routinePurposes.includes('incident')))
        return { ok: true };
      return mode === 'AUDIT'
        ? { ok: true, reason: 'Routine 미연결: 규칙 기반 점검만 수행됩니다.' }
        : { ok: false, state: 'not_connected', reason: `용도 ${purpose}의 Claude Routine이 연동 설정에 없습니다.` };
    },
    effectKey: (i, d) => `routine:${mode}:${i.projectId}:${d}`,
    async execute(ctx, input) {
      const r = await startMaintenance(ctx.env, ctx.db, ctx.deps, input.projectId, { mode }, ctx.actor);
      return {
        output: {
          jobId: r.jobId,
          status: r.status,
          message: (r as { message?: string | null }).message ?? null,
          sessionUrl: (r as { sessionUrl?: string | null }).sessionUrl ?? null,
        },
        linked: { type: 'maintenance_job', id: r.jobId },
      };
    },
    verify: (ctx, _i, r) => maintenanceVerification(ctx, r.output.jobId),
    reverify: (ctx, linked) => maintenanceVerification(ctx, linked.id),
  };
}

export const routineAudit = routineSkill(
  'AUDIT',
  'routine.audit',
  'Routine 읽기 전용 점검',
  'A1',
  '기존 AUDIT 유지보수(startMaintenance)를 호출합니다. Routine 실행 한도를 쓰므로 승인 후 실행합니다.',
);
export const routinePropose = routineSkill(
  'PROPOSE',
  'routine.propose',
  'Routine 개선안 제안',
  'A1',
  '기존 PROPOSE 유지보수를 호출합니다. 프로젝트의 유지보수 허용 범위가 PROPOSE 이상이어야 합니다.',
);
export const routineDraftPr = routineSkill(
  'DRAFT_PR',
  'routine.draft_pr',
  'Routine Draft PR',
  'A3',
  '기존 DRAFT_PR 유지보수를 호출합니다. 코드 변경(PR 생성)이므로 매번 승인이 필요하고, 병합은 하지 않습니다.',
);
