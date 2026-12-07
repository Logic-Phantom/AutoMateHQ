// A0 읽기 전용 Skill. 모두 기존 서비스(판정·건강 점수·이상 징후·장애·Runbook 정의)를 호출하고 HQ D1만 읽는다.
import { z } from 'zod';
import { runbooksFor } from '../../../../../shared/ops';
import { all, first } from '../../../lib/db';
import { notFound } from '../../../lib/http';
import { listProjects, getProject } from '../../../repositories/projects';
import { listAnalyses } from '../../analysis/service';
import { getAnomaly, listAnomalies } from '../../anomaly/service';
import { computeAllHealth } from '../../health/service';
import { toIncidentDto, type IncidentRow } from '../../incidents/engine';
import { primaryReason, summarize } from '../../monitoring/classifier';
import { evaluateAll } from '../../monitoring/evaluate';
import { listExecutions } from '../../runbooks/service';
import type { SkillDefinition } from '../types';
import { inScope, item, items, periodDays, projectScope, readVerification } from './common';

/** 동기화가 이 시간보다 오래된 GitHub 감시 프로젝트는 ‘데이터가 최신이 아닐 수 있음’으로 표시한다 */
export const STALE_SYNC_MINUTES = 60;

const hqStatusInput = z.object({ ...projectScope });
const hqStatusOutput = z.object({
  generatedAt: z.string(),
  counts: z.object({
    total: z.number(),
    NORMAL: z.number(),
    FAILED: z.number(),
    ATTENTION: z.number(),
    UNKNOWN: z.number(),
  }),
  projects: items,
  staleProjects: items,
});

export const hqStatus: SkillDefinition<z.infer<typeof hqStatusInput>, z.infer<typeof hqStatusOutput>> = {
  id: 'hq.status',
  name: 'HQ 전체 상태',
  description: '기존 상태 판정(evaluateAll)을 저장 없이 다시 계산해 프로젝트별 상태·사유·최근 실행을 모읍니다.',
  group: 'hq',
  risk: 'A0',
  external: false,
  readOnly: true,
  enabled: true,
  projectScoped: false,
  inputSchema: hqStatusInput,
  outputSchema: hqStatusOutput,
  timeoutMs: 15_000,
  maxAttempts: 2,
  queryCost: 7,
  async execute(ctx, input) {
    // persist:false — 판정·장애 기록은 기존 스케줄러만 한다(Agent는 읽기만)
    const { evaluations } = await evaluateAll(ctx.db, ctx.now, { persist: false });
    const scoped = evaluations.filter((e) => e.project.is_active === 1 && inScope(e.project, input));
    const counts = summarize(scoped.map((e) => ({ isActive: true, status: e.classification.status })));
    const staleBefore = ctx.now.getTime() - STALE_SYNC_MINUTES * 60_000;
    const projects = scoped.map((e) => ({
      id: e.project.id,
      name: e.project.name,
      category: e.project.category,
      status: e.classification.status,
      reason: primaryReason(e.classification)?.message ?? null,
      lastRunAt: e.classification.lastRun?.startedAt ?? null,
      lastRunStatus: e.classification.lastRun?.status ?? null,
      lastSuccessAt: e.classification.lastSuccessAt,
      lastSyncedAt: e.project.last_synced_at,
    }));
    const staleProjects = ctx.demo
      ? []
      : scoped
          .filter(
            (e) =>
              e.project.repo_owner &&
              (!e.project.last_synced_at || new Date(e.project.last_synced_at).getTime() < staleBefore),
          )
          .map((e) => ({ id: e.project.id, name: e.project.name, lastSyncedAt: e.project.last_synced_at }));
    return {
      output: {
        generatedAt: ctx.now.toISOString(),
        counts: {
          total: counts.total,
          NORMAL: counts.NORMAL,
          FAILED: counts.FAILED,
          ATTENTION: counts.ATTENTION,
          UNKNOWN: counts.UNKNOWN,
        },
        projects,
        staleProjects,
      },
    };
  },
  verify(_ctx, _input, { output }) {
    if (output.counts.total === 0) return { status: 'VERIFIED_COMPLETED', note: '활성 프로젝트가 없습니다.' };
    if (output.staleProjects.length > 0)
      return {
        status: 'PARTIAL',
        note: `${output.staleProjects.length}개 프로젝트는 GitHub 동기화가 ${STALE_SYNC_MINUTES}분 넘게 지나 최신 상태가 아닐 수 있습니다.`,
      };
    return { status: 'VERIFIED_COMPLETED', note: `활성 프로젝트 ${output.counts.total}개의 판정을 다시 계산했습니다.` };
  },
};

const projectListInput = z.object({ ...projectScope, includeInactive: z.boolean().optional() });
export const projectList: SkillDefinition<z.infer<typeof projectListInput>, { projects: Record<string, unknown>[] }> = {
  id: 'project.list',
  name: '등록 프로젝트 목록',
  description: 'D1에 등록된 프로젝트(삭제 제외)와 감시 방식·유지보수 허용 범위를 조회합니다.',
  group: 'project',
  risk: 'A0',
  external: false,
  readOnly: true,
  enabled: true,
  projectScoped: false,
  inputSchema: projectListInput,
  outputSchema: z.object({ projects: items }),
  timeoutMs: 10_000,
  maxAttempts: 2,
  queryCost: 1,
  async execute(ctx, input) {
    const rows = await listProjects(ctx.db, input.includeInactive ?? false);
    return {
      output: {
        projects: rows
          .filter((p) => inScope(p, input))
          .map((p) => ({
            id: p.id,
            key: p.project_key,
            name: p.name,
            category: p.category,
            monitoringMode: p.monitoring_mode,
            repo: p.repo_owner ? `${p.repo_owner}/${p.repo_name}` : null,
            isActive: p.is_active === 1,
            maintenanceEnabled: p.maintenance_enabled === 1,
            maintenanceMode: p.maintenance_mode,
            lastStatus: p.last_status,
          })),
      },
    };
  },
  verify: (_c, _i, { output }) => readVerification(output.projects.length, '프로젝트'),
};

const projectIdInput = z.object({ projectId: z.number().int().positive() });
export const projectInspect: SkillDefinition<z.infer<typeof projectIdInput>, Record<string, unknown>> = {
  id: 'project.inspect',
  name: '프로젝트 상세',
  description: '한 프로젝트의 저장된 판정·최근 실행 5건·미해결 장애·이상 징후를 조회합니다.',
  group: 'project',
  risk: 'A0',
  external: false,
  readOnly: true,
  enabled: true,
  projectScoped: true,
  inputSchema: projectIdInput,
  outputSchema: z.looseObject({ project: z.looseObject({ id: z.number(), name: z.string() }), recentRuns: items }),
  timeoutMs: 10_000,
  maxAttempts: 2,
  queryCost: 4,
  async execute(ctx, { projectId }) {
    const p = await getProject(ctx.db, projectId);
    if (!p) throw notFound('프로젝트가 없거나 삭제되었습니다.');
    const [runs, incidents, anomalies] = await Promise.all([
      all<Record<string, unknown>>(
        ctx.db,
        `SELECT id, status, workflow_name AS workflowName, started_at AS startedAt, duration_seconds AS durationSeconds, error_code AS errorCode
         FROM runs WHERE project_id=? ORDER BY COALESCE(started_at, created_at) DESC LIMIT 5`,
        projectId,
      ),
      all<{ id: number; title: string; severity: string; category: string; occurrence_count: number }>(
        ctx.db,
        `SELECT id, title, severity, category, occurrence_count FROM incidents WHERE project_id=? AND status IN ('open','acknowledged') ORDER BY last_seen_at DESC LIMIT 10`,
        projectId,
      ),
      all<{ id: number; title: string; severity: string }>(
        ctx.db,
        `SELECT id, title, severity FROM anomalies WHERE project_id=? AND status IN ('open','acknowledged') ORDER BY last_detected_at DESC LIMIT 10`,
        projectId,
      ),
    ]);
    return {
      output: {
        project: {
          id: p.id,
          name: p.name,
          category: p.category,
          monitoringMode: p.monitoring_mode,
          repo: p.repo_owner ? `${p.repo_owner}/${p.repo_name}` : null,
          isActive: p.is_active === 1,
          status: p.last_status,
          reason: p.last_status_reason,
          evaluatedAt: p.last_evaluated_at,
          lastSyncedAt: p.last_synced_at,
          maintenanceEnabled: p.maintenance_enabled === 1,
          maintenanceMode: p.maintenance_mode,
        },
        recentRuns: runs,
        openIncidents: incidents.map((i) => ({
          id: i.id,
          title: i.title,
          severity: i.severity,
          category: i.category,
          occurrences: i.occurrence_count,
        })),
        openAnomalies: anomalies,
      },
    };
  },
  verify: (_c, _i, { output }) => ({
    status: 'VERIFIED_COMPLETED',
    note: `저장된 판정과 최근 실행 ${(output.recentRuns as unknown[]).length}건을 조회했습니다.`,
  }),
};

const healthInput = z.object({ ...projectScope, days: periodDays.default(14) });
export const projectHealth: SkillDefinition<
  z.infer<typeof healthInput>,
  { days: number; projects: Record<string, unknown>[] }
> = {
  id: 'project.health',
  name: 'Project Health 조회',
  description:
    '기존 건강 점수(성공률·예약 준수·결과물·반복 장애·연동 신선도)를 계산합니다. 데이터가 부족한 프로젝트는 평가 불가로 둡니다.',
  group: 'project',
  risk: 'A0',
  external: false,
  readOnly: true,
  enabled: true,
  projectScoped: false,
  inputSchema: healthInput,
  outputSchema: z.object({ days: z.number(), projects: items }),
  timeoutMs: 15_000,
  maxAttempts: 2,
  queryCost: 9,
  async execute(ctx, input) {
    const days = input.days === 1 ? 7 : input.days;
    const list = await computeAllHealth(ctx.db, ctx.now, days, ctx.tz);
    const pick = list.filter((h) => !input.projectIds?.length || input.projectIds.includes(h.projectId));
    return {
      output: {
        days,
        projects: pick.map((h) => ({
          projectId: h.projectId,
          name: h.name,
          score: h.score,
          grade: h.grade,
          dataSufficient: h.dataSufficient,
          insufficientReason: h.insufficientReason,
          change: h.change,
          weakest: h.components
            .filter((c) => c.ratio !== null)
            .sort((a, b) => (a.ratio ?? 1) - (b.ratio ?? 1))
            .slice(0, 2)
            .map((c) => `${c.label} ${Math.round((c.ratio ?? 0) * 100)}%`),
        })),
      },
    };
  },
  verify: (_c, _i, { output }) => readVerification(output.projects.length, '건강 점수'),
};

const execInput = z.object({ ...projectScope, days: periodDays.default(7) });
export const projectExecutions: SkillDefinition<
  z.infer<typeof execInput>,
  { days: number; projects: Record<string, unknown>[]; recentFailures: Record<string, unknown>[] }
> = {
  id: 'project.executions',
  name: '최근 실행 내역',
  description: '기간 내 수집된 실행(GitHub Actions·Heartbeat·커밋 감시)을 프로젝트별로 집계하고 최근 실패를 모읍니다.',
  group: 'project',
  risk: 'A0',
  external: false,
  readOnly: true,
  enabled: true,
  projectScoped: false,
  inputSchema: execInput,
  outputSchema: z.object({ days: z.number(), projects: items, recentFailures: items }),
  timeoutMs: 10_000,
  maxAttempts: 2,
  queryCost: 2,
  async execute(ctx, input) {
    const since = new Date(ctx.now.getTime() - input.days * 86_400_000).toISOString();
    const [agg, failures] = await Promise.all([
      all<{
        id: number;
        name: string;
        category: string;
        total: number;
        success: number;
        failure: number;
        active: number;
        last_failure_at: string | null;
      }>(
        ctx.db,
        `SELECT p.id, p.name, p.category, COUNT(r.id) AS total,
           COALESCE(SUM(CASE WHEN r.status='success' THEN 1 ELSE 0 END),0) AS success,
           COALESCE(SUM(CASE WHEN r.status='failure' THEN 1 ELSE 0 END),0) AS failure,
           COALESCE(SUM(CASE WHEN r.status IN ('queued','running') THEN 1 ELSE 0 END),0) AS active,
           MAX(CASE WHEN r.status='failure' THEN r.started_at END) AS last_failure_at
         FROM projects p LEFT JOIN runs r ON r.project_id = p.id AND COALESCE(r.started_at, r.created_at) >= ?
         WHERE p.deleted_at IS NULL AND p.is_active = 1 GROUP BY p.id ORDER BY p.name`,
        since,
      ),
      all<{
        id: number;
        project_id: number;
        name: string;
        workflow_name: string | null;
        started_at: string | null;
        error_code: string | null;
        safe_error_message: string | null;
      }>(
        ctx.db,
        `SELECT r.id, r.project_id, p.name, r.workflow_name, r.started_at, r.error_code, r.safe_error_message FROM runs r JOIN projects p ON p.id = r.project_id
         WHERE p.deleted_at IS NULL AND r.status='failure' AND COALESCE(r.started_at, r.created_at) >= ? ORDER BY r.started_at DESC LIMIT 30`,
        since,
      ),
    ]);
    const scoped = agg.filter((p) => inScope(p, input));
    const ids = new Set(scoped.map((p) => p.id));
    return {
      output: {
        days: input.days,
        projects: scoped.map((p) => ({
          projectId: p.id,
          name: p.name,
          category: p.category,
          total: p.total,
          success: p.success,
          failure: p.failure,
          active: p.active,
          lastFailureAt: p.last_failure_at,
        })),
        recentFailures: failures
          .filter((f) => ids.has(f.project_id))
          .slice(0, 15)
          .map((f) => ({
            runId: f.id,
            projectId: f.project_id,
            projectName: f.name,
            workflow: f.workflow_name,
            startedAt: f.started_at,
            errorCode: f.error_code,
            error: f.safe_error_message,
          })),
      },
    };
  },
  verify: (_c, _i, { output }) =>
    readVerification(
      output.projects.reduce((a, p) => a + Number(p.total ?? 0), 0),
      '실행',
    ),
};

const anomalyListInput = z.object({ ...projectScope, severity: z.enum(['INFO', 'WARNING', 'CRITICAL']).optional() });
export const anomalyList: SkillDefinition<
  z.infer<typeof anomalyListInput>,
  { anomalies: Record<string, unknown>[] }
> = {
  id: 'anomaly.list',
  name: '이상 징후 조회',
  description: '기존 규칙 기반 감지가 기록한 미해결 이상 징후(새로 감지·확인함)를 조회합니다.',
  group: 'incident',
  risk: 'A0',
  external: false,
  readOnly: true,
  enabled: true,
  projectScoped: false,
  inputSchema: anomalyListInput,
  outputSchema: z.object({ anomalies: items }),
  timeoutMs: 10_000,
  maxAttempts: 2,
  queryCost: 1,
  async execute(ctx, input) {
    const rows = await listAnomalies(ctx.db, { severity: input.severity });
    const cats = input.categories?.length ? await projectCategories(ctx.db) : null;
    return {
      output: {
        anomalies: rows
          .filter((a) => !input.projectIds?.length || input.projectIds.includes(a.projectId))
          .filter((a) => !cats || (input.categories as string[]).includes(cats.get(a.projectId) ?? ''))
          .slice(0, 50)
          .map((a) => ({
            id: a.id,
            projectId: a.projectId,
            projectName: a.projectName,
            type: a.type,
            severity: a.severity,
            status: a.status,
            title: a.title,
            occurrences: a.occurrenceCount,
            lastDetectedAt: a.lastDetectedAt,
            incidentId: a.incidentId,
          })),
      },
    };
  },
  verify: (_c, _i, { output }) => readVerification(output.anomalies.length, '이상 징후'),
};

async function projectCategories(db: Parameters<typeof listProjects>[0]) {
  const rows = await all<{ id: number; category: string }>(
    db,
    `SELECT id, category FROM projects WHERE deleted_at IS NULL`,
  );
  return new Map(rows.map((r) => [r.id, r.category]));
}

const anomalyIdInput = z.object({ anomalyId: z.number().int().positive() });
export const anomalyInspect: SkillDefinition<z.infer<typeof anomalyIdInput>, Record<string, unknown>> = {
  id: 'anomaly.inspect',
  name: '이상 징후 상세',
  description: '감지 근거·관측 이력·연결된 장애를 조회합니다.',
  group: 'incident',
  risk: 'A0',
  external: false,
  readOnly: true,
  enabled: true,
  projectScoped: false,
  inputSchema: anomalyIdInput,
  outputSchema: z.looseObject({ anomaly: item }),
  timeoutMs: 10_000,
  maxAttempts: 2,
  queryCost: 4,
  async execute(ctx, { anomalyId }) {
    const d = await getAnomaly(ctx.db, anomalyId);
    return {
      output: {
        anomaly: d.anomaly,
        observations: d.observations.length,
        incident: d.incident,
        runbooks: runbooksFor({ anomalyType: d.anomaly.type }).map((r) => ({
          key: r.key,
          name: r.name,
          risk: r.risk,
          executable: r.executable,
        })),
      },
    };
  },
  verify: () => ({ status: 'VERIFIED_COMPLETED', note: '이상 징후 기록을 조회했습니다.' }),
};

const incidentListInput = z.object({ ...projectScope });
export const incidentList: SkillDefinition<
  z.infer<typeof incidentListInput>,
  { incidents: Record<string, unknown>[] }
> = {
  id: 'incident.list',
  name: '미해결 장애 조회',
  description: '열림·확인 상태의 장애(기존 fingerprint 묶음)를 조회합니다.',
  group: 'incident',
  risk: 'A0',
  external: false,
  readOnly: true,
  enabled: true,
  projectScoped: false,
  inputSchema: incidentListInput,
  outputSchema: z.object({ incidents: items }),
  timeoutMs: 10_000,
  maxAttempts: 2,
  queryCost: 1,
  async execute(ctx, input) {
    const rows = await all<IncidentRow & { project_name: string | null; project_category: string | null }>(
      ctx.db,
      `SELECT i.*, p.name AS project_name, p.category AS project_category FROM incidents i LEFT JOIN projects p ON p.id = i.project_id
       WHERE i.status IN ('open','acknowledged') ORDER BY i.last_seen_at DESC LIMIT 100`,
    );
    return {
      output: {
        incidents: rows
          .filter(
            (r) =>
              (!input.projectIds?.length && !input.categories?.length) ||
              (r.project_id !== null && inScope({ id: r.project_id, category: r.project_category ?? '' }, input)),
          )
          .map((r) => {
            const d = toIncidentDto(r);
            return {
              id: d.id,
              projectId: d.projectId,
              projectName: r.project_name,
              severity: d.severity,
              category: d.category,
              title: d.title,
              status: d.status,
              occurrences: d.occurrenceCount,
              firstSeenAt: d.firstSeenAt,
              lastSeenAt: d.lastSeenAt,
            };
          }),
      },
    };
  },
  verify: (_c, _i, { output }) => readVerification(output.incidents.length, '미해결 장애'),
};

const incidentIdInput = z.object({ incidentId: z.number().int().positive() });
export const incidentInspect: SkillDefinition<z.infer<typeof incidentIdInput>, Record<string, unknown>> = {
  id: 'incident.inspect',
  name: '장애 상세',
  description: '장애 기록·AI 분석 이력·Runbook 실행 이력·적용 가능한 Runbook을 조회합니다.',
  group: 'incident',
  risk: 'A0',
  external: false,
  readOnly: true,
  enabled: true,
  projectScoped: false,
  inputSchema: incidentIdInput,
  outputSchema: z.looseObject({ incident: item }),
  timeoutMs: 10_000,
  maxAttempts: 2,
  queryCost: 4,
  async execute(ctx, { incidentId }) {
    const row = await first<IncidentRow & { project_name: string | null }>(
      ctx.db,
      `SELECT i.*, p.name AS project_name FROM incidents i LEFT JOIN projects p ON p.id = i.project_id WHERE i.id=?`,
      incidentId,
    );
    if (!row) throw notFound('장애가 없습니다.');
    const [analyses, executions] = await Promise.all([
      listAnalyses(ctx.db, incidentId),
      listExecutions(ctx.db, { incidentId, limit: 10 }),
    ]);
    return {
      output: {
        incident: { ...toIncidentDto(row), projectName: row.project_name },
        analyses: analyses
          .slice(0, 5)
          .map((a) => ({ id: a.id, status: a.status, summary: a.summary, requestedAt: a.requestedAt })),
        executions: executions.map((e) => ({
          id: e.id,
          runbook: e.runbookName,
          status: e.status,
          verification: e.verificationStatus,
          createdAt: e.createdAt,
        })),
        runbooks: runbooksFor({ incidentCategory: row.category }).map((r) => ({
          key: r.key,
          name: r.name,
          risk: r.risk,
          executable: r.executable,
        })),
      },
    };
  },
  verify: () => ({ status: 'VERIFIED_COMPLETED', note: '장애 기록과 이력을 조회했습니다.' }),
};

const recommendInput = z.object({
  ...projectScope,
  incidentIds: z.array(z.number().int().positive()).max(30).optional(),
});
export const runbookRecommend: SkillDefinition<
  z.infer<typeof recommendInput>,
  { incidents: Record<string, unknown>[] }
> = {
  id: 'runbook.recommend',
  name: 'Runbook 권장 조치',
  description:
    '미해결 장애마다 코드에 정의된 Runbook(shared/ops.ts) 중 적용 가능한 조치를 위험도 순으로 찾습니다. 실행하지 않습니다.',
  group: 'recovery',
  risk: 'A0',
  external: false,
  readOnly: true,
  enabled: true,
  projectScoped: false,
  inputSchema: recommendInput,
  outputSchema: z.object({ incidents: items }),
  timeoutMs: 10_000,
  maxAttempts: 2,
  queryCost: 1,
  async execute(ctx, input) {
    const rows = await all<{
      id: number;
      project_id: number | null;
      title: string;
      category: string;
      severity: string;
      project_name: string | null;
      project_category: string | null;
    }>(
      ctx.db,
      `SELECT i.id, i.project_id, i.title, i.category, i.severity, p.name AS project_name, p.category AS project_category
       FROM incidents i LEFT JOIN projects p ON p.id = i.project_id WHERE i.status IN ('open','acknowledged') ORDER BY i.last_seen_at DESC LIMIT 50`,
    );
    return {
      output: {
        incidents: rows
          .filter((r) => !input.incidentIds?.length || input.incidentIds.includes(r.id))
          .filter(
            (r) =>
              (!input.projectIds?.length && !input.categories?.length) ||
              (r.project_id !== null && inScope({ id: r.project_id, category: r.project_category ?? '' }, input)),
          )
          .map((r) => ({
            incidentId: r.id,
            projectId: r.project_id,
            projectName: r.project_name,
            title: r.title,
            category: r.category,
            severity: r.severity,
            runbooks: runbooksFor({ incidentCategory: r.category }).map((d) => ({
              key: d.key,
              name: d.name,
              risk: d.risk,
              executable: d.executable,
              reason: d.executable ? null : (d.notImplementedReason ?? '권장 조치로만 제공'),
            })),
          })),
      },
    };
  },
  verify: (_c, _i, { output }) => readVerification(output.incidents.length, '미해결 장애'),
};
