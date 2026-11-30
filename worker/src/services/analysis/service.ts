import {
  ANALYSIS_REPLY_TIMEOUT_HOURS,
  ANOMALY_INCIDENT_PREFIX,
  DEFAULT_RUNBOOK_SETTINGS,
  RUNBOOK_BY_KEY,
  type AnalysisStatus,
  type RoutineAnalysis,
  type RunbookSettings,
} from '../../../../shared/ops';
import type { AppDeps, Env } from '../../env';
import { all, first, parseJson, run, type Db } from '../../lib/db';
import { AppError, conflict, notFound } from '../../lib/http';
import { audit, getSetting } from '../../repositories/common';
import { getIntegration, listIntegrations } from '../../repositories/integrations';
import { getProject } from '../../repositories/projects';
import { redact } from '../../security/redact';
import { getGithubClient } from '../github/service';
import { expiryInfo } from '../integrations/health';
import { startMaintenance } from '../maintenance/service';
import { executeRunbook } from '../runbooks/service';
import {
  buildRoutineAnalysisInstructions,
  buildRuleAnalysis,
  sanitizeRoutineAnalysis,
  type AnalysisContext,
  type AnalysisResult,
  type DataAccess,
} from './rules';

interface AnalysisRow {
  id: number;
  incident_id: number;
  project_id: number | null;
  provider: 'rule_based' | 'claude_routine';
  status: AnalysisStatus;
  maintenance_job_id: number | null;
  summary: string;
  facts_json: string;
  hypotheses_json: string;
  unknowns_json: string;
  recommendations_json: string;
  related_runs_json: string;
  similar_incidents_json: string;
  recommended_runbooks_json: string;
  data_access_json: string;
  ai_result_json: string | null;
  error_message: string | null;
  requested_at: string;
  completed_at: string | null;
  actor: string;
}

export function toAnalysisDto(a: AnalysisRow, job?: { routine_session_url: string | null; status: string } | null) {
  return {
    id: a.id,
    incidentId: a.incident_id,
    projectId: a.project_id,
    provider: a.provider,
    status: a.status,
    maintenanceJobId: a.maintenance_job_id,
    routineSessionUrl: job?.routine_session_url ?? null,
    summary: a.summary,
    // 규칙 기반 결과(HQ가 수집한 사실 기준)
    rule: {
      facts: parseJson<string[]>(a.facts_json, []),
      hypotheses: parseJson<AnalysisResult['hypotheses']>(a.hypotheses_json, []),
      unknowns: parseJson<string[]>(a.unknowns_json, []),
      recommendations: parseJson<string[]>(a.recommendations_json, []),
    },
    // AI(Claude Routine)가 실제로 회신한 결과. 회신이 없으면 null — 절대 규칙 결과로 채우지 않는다
    ai: a.ai_result_json ? parseJson<AnalysisResult | null>(a.ai_result_json, null) : null,
    relatedRuns: parseJson<AnalysisContext['recentRuns']>(a.related_runs_json, []),
    similarIncidents: parseJson<AnalysisContext['similarIncidents']>(a.similar_incidents_json, []),
    recommendedRunbooks: parseJson<string[]>(a.recommended_runbooks_json, []),
    dataAccess: parseJson<DataAccess[]>(a.data_access_json, []),
    errorMessage: a.error_message,
    requestedAt: a.requested_at,
    completedAt: a.completed_at,
    actor: a.actor,
  };
}
export type AnalysisDto = ReturnType<typeof toAnalysisDto>;

/** 장애 하나에 대한 운영 데이터 수집. 외부 호출은 GitHub job 목록·커밋 2건뿐이며 실패해도 분석은 계속한다. */
export async function collectContext(env: Env, db: Db, deps: AppDeps, incidentId: number): Promise<AnalysisContext> {
  const inc = await first<{
    id: number;
    project_id: number | null;
    fingerprint: string;
    category: string;
    severity: string;
    title: string;
    description: string;
    status: string;
    first_seen_at: string;
    last_seen_at: string;
    occurrence_count: number;
    related_run_id: number | null;
  }>(db, `SELECT * FROM incidents WHERE id=?`, incidentId);
  if (!inc) throw notFound('장애가 없습니다.');
  const now = deps.now();
  const access: DataAccess[] = [];
  const p = inc.project_id ? await getProject(db, inc.project_id) : null;
  const since90 = new Date(now.getTime() - 90 * 86_400_000).toISOString();

  const [runs, similar, pubs, anomalies, maint, execs, github, kakao] = await Promise.all([
    p
      ? all<{
          id: number;
          status: string;
          workflow_name: string | null;
          started_at: string | null;
          duration_seconds: number | null;
          error_code: string | null;
          safe_error_message: string | null;
          trigger_type: string | null;
          commit_sha: string | null;
        }>(
          db,
          `SELECT id, status, workflow_name, started_at, duration_seconds, error_code, safe_error_message, trigger_type, commit_sha FROM runs WHERE project_id=? ORDER BY COALESCE(started_at, created_at) DESC LIMIT 20`,
          p.id,
        )
      : Promise.resolve([]),
    all<{
      id: number;
      title: string;
      status: string;
      first_seen_at: string;
      resolved_at: string | null;
      project_id: number | null;
      project_name: string | null;
    }>(
      db,
      `SELECT i.id, i.title, i.status, i.first_seen_at, i.resolved_at, i.project_id, p.name AS project_name FROM incidents i LEFT JOIN projects p ON p.id = i.project_id
       WHERE i.id != ? AND i.category = ? AND i.first_seen_at >= ? ORDER BY (i.project_id IS ?) DESC, i.id DESC LIMIT 6`,
      inc.id,
      inc.category,
      since90,
      inc.project_id,
    ),
    p
      ? all<{
          status: string;
          platform: string;
          title: string | null;
          error_code: string | null;
          updated_at: string;
          platform_url: string | null;
        }>(
          db,
          `SELECT status, platform, title, error_code, updated_at, platform_url FROM publications WHERE project_id=? ORDER BY updated_at DESC LIMIT 5`,
          p.id,
        )
      : Promise.resolve([]),
    p
      ? all<{ anomaly_type: string; severity: string; title: string; status: string }>(
          db,
          `SELECT anomaly_type, severity, title, status FROM anomalies WHERE project_id=? ORDER BY id DESC LIMIT 5`,
          p.id,
        )
      : Promise.resolve([]),
    p
      ? all<{ mode: string; status: string; summary: string | null; created_at: string }>(
          db,
          `SELECT mode, status, summary, created_at FROM maintenance_jobs WHERE project_id=? ORDER BY id DESC LIMIT 5`,
          p.id,
        )
      : Promise.resolve([]),
    all<{ runbook_key: string; status: string; verification_status: string; created_at: string }>(
      db,
      `SELECT runbook_key, status, verification_status, created_at FROM runbook_executions WHERE incident_id=? ORDER BY id DESC LIMIT 5`,
      inc.id,
    ),
    getIntegration(db, 'github'),
    getIntegration(db, 'kakao'),
  ]);
  access.push({
    source: 'HQ 실행 이력(D1)',
    status: runs.length ? 'ok' : p ? 'empty' : 'unavailable',
    detail: p ? `최근 ${runs.length}건` : '프로젝트에 속하지 않은 전역 장애',
  });

  // 비슷한 장애의 이전 분석 요약
  const simIds = similar.map((s) => s.id);
  const simSummaries = simIds.length
    ? await all<{ incident_id: number; summary: string }>(
        db,
        `SELECT incident_id, summary FROM ai_analyses WHERE incident_id IN (${simIds.map(() => '?').join(',')}) AND status IN ('rule_done','ai_completed') ORDER BY id DESC`,
        ...simIds,
      )
    : [];

  const relatedId = inc.related_run_id ?? runs.find((r) => r.status === 'failure')?.id ?? null;
  const related = relatedId
    ? await first<{
        id: number;
        status: string;
        workflow_name: string | null;
        started_at: string | null;
        error_code: string | null;
        safe_error_message: string | null;
        source_type: string;
        run_attempt: number;
        commit_sha: string | null;
        external_run_id: string;
      }>(
        db,
        `SELECT id, status, workflow_name, started_at, error_code, safe_error_message, source_type, run_attempt, commit_sha, external_run_id FROM runs WHERE id=?`,
        relatedId,
      )
    : null;
  const events = related
    ? await all<{ event_type: string; status: string | null; message: string | null; created_at: string }>(
        db,
        `SELECT event_type, status, message, created_at FROM run_events WHERE run_id=? ORDER BY id DESC LIMIT 10`,
        related.id,
      )
    : [];
  access.push({
    source: '실행 이벤트(Heartbeat·재실행)',
    status: events.length ? 'ok' : 'empty',
    detail: `${events.length}건`,
  });

  // GitHub(읽기 전용): 실패 job/step, 최근 커밋
  const failedSteps: AnalysisContext['failedSteps'] = [];
  const commits: AnalysisContext['commits'] = [];
  const gh = await getGithubClient(env, db, deps).catch(() => null);
  if (!gh) {
    access.push({
      source: 'GitHub job·step',
      status: 'unavailable',
      detail: env.APP_MODE === 'demo' ? '샘플 모드: 외부 호출 안 함' : 'GitHub 미연결',
    });
    access.push({
      source: 'GitHub 최근 커밋',
      status: 'unavailable',
      detail: env.APP_MODE === 'demo' ? '샘플 모드: 외부 호출 안 함' : 'GitHub 미연결',
    });
  } else if (p?.repo_owner && p.repo_name) {
    if (related?.source_type === 'github_actions') {
      try {
        const jobs = await gh.client.listJobs(p.repo_owner, p.repo_name, related.external_run_id);
        for (const j of jobs.filter((x) => x.conclusion && x.conclusion !== 'success' && x.conclusion !== 'skipped')) {
          const steps = (j.steps ?? []).filter(
            (s) => s.conclusion === 'failure' || s.conclusion === 'timed_out' || s.conclusion === 'cancelled',
          );
          if (steps.length)
            for (const s of steps)
              failedSteps.push({ job: redact(j.name, 100), step: redact(s.name, 120), conclusion: s.conclusion });
          else failedSteps.push({ job: redact(j.name, 100), step: null, conclusion: j.conclusion });
        }
        access.push({ source: 'GitHub job·step', status: 'ok', detail: `job ${jobs.length}개 확인(로그 원문 제외)` });
      } catch (e) {
        access.push({ source: 'GitHub job·step', status: 'error', detail: redact((e as Error).message, 150) });
      }
    } else {
      access.push({
        source: 'GitHub job·step',
        status: 'unavailable',
        detail: '관련 실행이 GitHub Actions 실행이 아님',
      });
    }
    try {
      const list = await gh.client.listCommits(p.repo_owner, p.repo_name, { branch: p.default_branch, perPage: 8 });
      for (const c of list)
        commits.push({
          sha: c.sha,
          message: redact(c.commit.message.split('\n')[0]!, 120),
          at: c.commit.committer?.date ?? c.commit.author?.date ?? null,
        });
      access.push({ source: 'GitHub 최근 커밋', status: 'ok', detail: `${list.length}건` });
    } catch (e) {
      access.push({ source: 'GitHub 최근 커밋', status: 'error', detail: redact((e as Error).message, 150) });
    }
  } else {
    access.push({ source: 'GitHub', status: 'unavailable', detail: '저장소가 연결되지 않은 프로젝트' });
  }
  access.push({
    source: '게시 기록',
    status: pubs.length ? 'ok' : 'empty',
    detail: pubs.length ? `${pubs.length}건` : '게시 추적 데이터 없음',
  });

  const ghMeta = parseJson<{ tokenExpiresAt?: string }>(github?.metadata_json, {});
  return {
    incident: {
      id: inc.id,
      fingerprint: inc.fingerprint,
      category: inc.category,
      severity: inc.severity,
      title: redact(inc.title, 200),
      description: redact(inc.description, 1000),
      status: inc.status,
      firstSeenAt: inc.first_seen_at,
      lastSeenAt: inc.last_seen_at,
      occurrenceCount: inc.occurrence_count,
      relatedRunId: inc.related_run_id,
    },
    project: p
      ? {
          id: p.id,
          name: p.name,
          repo: p.repo_owner ? `${p.repo_owner}/${p.repo_name}` : null,
          cadence: p.expected_cadence,
          expectedTimeLocal: p.expected_time_local,
          graceMinutes: p.grace_period_minutes,
          lastSyncedAt: p.last_synced_at,
          lastSyncErrorCode: p.last_sync_error_code,
          status: p.last_status,
        }
      : null,
    recentRuns: runs.map((r) => ({
      id: r.id,
      status: r.status,
      workflow: r.workflow_name,
      startedAt: r.started_at,
      durationSeconds: r.duration_seconds,
      errorCode: r.error_code,
      error: r.safe_error_message ? redact(r.safe_error_message, 200) : null,
      trigger: r.trigger_type,
      commitSha: r.commit_sha,
    })),
    relatedRun: related
      ? {
          id: related.id,
          status: related.status,
          workflow: related.workflow_name,
          startedAt: related.started_at,
          errorCode: related.error_code,
          error: related.safe_error_message ? redact(related.safe_error_message, 200) : null,
          sourceType: related.source_type,
          runAttempt: related.run_attempt,
          commitSha: related.commit_sha,
        }
      : null,
    runEvents: events.map((e) => ({
      type: e.event_type,
      status: e.status,
      message: e.message ? redact(e.message, 200) : null,
      at: e.created_at,
    })),
    failedSteps,
    commits,
    similarIncidents: similar.map((s) => ({
      id: s.id,
      title: redact(s.title, 200),
      status: s.status,
      firstSeenAt: s.first_seen_at,
      resolvedAt: s.resolved_at,
      projectName: s.project_name,
      sameProject: s.project_id === inc.project_id,
      analysisSummary: simSummaries.find((x) => x.incident_id === s.id)?.summary ?? null,
    })),
    publications: pubs.map((x) => ({
      status: x.status,
      platform: x.platform,
      title: x.title,
      errorCode: x.error_code,
      updatedAt: x.updated_at,
      platformUrl: x.platform_url,
    })),
    anomalies: anomalies.map((a) => ({ type: a.anomaly_type, severity: a.severity, title: a.title, status: a.status })),
    maintenance: maint.map((m) => ({
      mode: m.mode,
      status: m.status,
      summary: m.summary ? redact(m.summary, 200) : null,
      createdAt: m.created_at,
    })),
    executions: execs.map((e) => ({
      runbookKey: e.runbook_key,
      status: e.status,
      verification: e.verification_status,
      createdAt: e.created_at,
    })),
    integration: {
      github: github?.status ?? null,
      githubExpiresInDays: expiryInfo(ghMeta.tokenExpiresAt ?? null, 'github_header', now).daysLeft,
      kakao: kakao?.status ?? null,
    },
    dataAccess: access,
  };
}

function routineAvailable(
  env: Env,
  routines: { status: string; encrypted_credentials: string | null; metadata_json: string }[],
) {
  if (env.APP_MODE === 'demo') return false;
  return routines.some(
    (r) =>
      r.status === 'connected' &&
      r.encrypted_credentials &&
      ['audit', 'incident'].includes(parseJson<{ purpose?: string }>(r.metadata_json, {}).purpose ?? ''),
  );
}

/**
 * AI 장애 분석 시작.
 * 1) HQ 데이터 수집 + 규칙 기반 분석(항상, Routine 없이도 동작) → 2) Routine이 연결돼 있으면 같은 데이터로 상세 분석 요청.
 * Routine은 비동기라 ‘요청됨’까지만 기록하고, 결과 회신이 도착해야 ‘AI 분석 완료’가 된다.
 */
export async function startAnalysis(
  env: Env,
  db: Db,
  deps: AppDeps,
  incidentId: number,
  input: { useRoutine: boolean; instructions?: string },
  actor: string,
): Promise<{
  analysisId: number;
  status: AnalysisStatus;
  message: string;
  sessionUrl: string | null;
  autoRunbook: unknown;
}> {
  const now = deps.now();
  const iso = now.toISOString();
  const inc = await first<{ id: number; project_id: number | null; status: string; category: string }>(
    db,
    `SELECT id, project_id, status, category FROM incidents WHERE id=?`,
    incidentId,
  );
  if (!inc) throw notFound('장애가 없습니다.');
  let analysisId: number;
  try {
    const res = await run(
      db,
      `INSERT INTO ai_analyses (incident_id, project_id, provider, status, requested_at, actor, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`,
      incidentId,
      inc.project_id,
      'rule_based',
      'collecting',
      iso,
      actor,
      iso,
      iso,
    );
    analysisId = res.meta.last_row_id;
  } catch (e) {
    if (/UNIQUE/i.test(String((e as Error)?.message))) {
      const cur = await first<{ id: number; status: string }>(
        db,
        `SELECT id, status FROM ai_analyses WHERE incident_id=? AND status IN ('collecting','ai_requested') ORDER BY id DESC LIMIT 1`,
        incidentId,
      );
      throw conflict('이 장애에 진행 중인 분석이 있습니다. 결과를 기다리거나 시간 초과 후 다시 요청하세요.', {
        analysisId: cur?.id,
        status: cur?.status,
      });
    }
    throw e;
  }

  let ctx: AnalysisContext;
  let rule: AnalysisResult;
  try {
    ctx = await collectContext(env, db, deps, incidentId);
    rule = buildRuleAnalysis(ctx);
  } catch (e) {
    const msg = e instanceof AppError ? e.message : '데이터 수집 중 오류가 발생했습니다.';
    await run(
      db,
      `UPDATE ai_analyses SET status='failed', error_message=?, completed_at=?, updated_at=? WHERE id=?`,
      redact(msg, 300),
      iso,
      iso,
      analysisId,
    );
    await audit(db, now, actor, 'analysis.failed', 'incident', incidentId, { analysisId, reason: msg });
    return { analysisId, status: 'failed', message: msg, sessionUrl: null, autoRunbook: null };
  }

  await run(
    db,
    `UPDATE ai_analyses SET summary=?, facts_json=?, hypotheses_json=?, unknowns_json=?, recommendations_json=?, related_runs_json=?,
       similar_incidents_json=?, recommended_runbooks_json=?, data_access_json=?, updated_at=? WHERE id=?`,
    rule.summary,
    JSON.stringify(rule.facts),
    JSON.stringify(rule.hypotheses),
    JSON.stringify(rule.unknowns),
    JSON.stringify(rule.recommendations),
    JSON.stringify(ctx.recentRuns.slice(0, 10)),
    JSON.stringify(ctx.similarIncidents),
    JSON.stringify(rule.runbooks),
    JSON.stringify(ctx.dataAccess),
    iso,
    analysisId,
  );

  let status: AnalysisStatus = 'rule_done';
  let message = '규칙 기반 분석을 완료했습니다(AI 분석 아님).';
  let sessionUrl: string | null = null;
  const routines = input.useRoutine ? await listIntegrations(db, 'claude_routine') : [];
  if (input.useRoutine && inc.project_id && routineAvailable(env, routines)) {
    try {
      const r = await startMaintenance(
        env,
        db,
        deps,
        inc.project_id,
        {
          mode: 'AUDIT',
          incidentId,
          instructions: buildRoutineAnalysisInstructions(ctx, rule, analysisId, input.instructions),
        },
        actor,
      );
      if (r.status === 'started') {
        status = 'ai_requested';
        sessionUrl = r.sessionUrl ?? null;
        message =
          'Claude Routine 세션이 시작되었습니다. 결과 회신이 도착하면 AI 분석 완료로 바뀝니다(지금은 완료 아님).';
        await run(
          db,
          `UPDATE ai_analyses SET provider='claude_routine', status='ai_requested', maintenance_job_id=?, updated_at=? WHERE id=?`,
          r.jobId,
          iso,
          analysisId,
        );
      } else {
        status = r.status === 'failed' ? 'ai_failed' : 'rule_done';
        message = `${r.message ?? 'Routine 호출 실패'} — 규칙 기반 분석 결과만 있습니다.`;
        await run(
          db,
          `UPDATE ai_analyses SET provider=?, status=?, maintenance_job_id=?, error_message=?, completed_at=?, updated_at=? WHERE id=?`,
          r.status === 'failed' ? 'claude_routine' : 'rule_based',
          status,
          r.jobId,
          redact(r.message ?? '', 300),
          iso,
          iso,
          analysisId,
        );
      }
    } catch (e) {
      status = 'ai_failed';
      message = `${e instanceof AppError ? e.message : 'Routine 호출 중 오류'} — 규칙 기반 분석 결과만 있습니다.`;
      await run(
        db,
        `UPDATE ai_analyses SET provider='claude_routine', status='ai_failed', error_message=?, completed_at=?, updated_at=? WHERE id=?`,
        redact(message, 300),
        iso,
        iso,
        analysisId,
      );
    }
  } else {
    if (input.useRoutine)
      message =
        env.APP_MODE === 'demo'
          ? '샘플 모드: Claude Routine을 호출하지 않았습니다. 규칙 기반 분석 결과입니다.'
          : 'Claude Routine(audit/incident 용도)이 연결되지 않아 규칙 기반 분석만 했습니다.';
    await run(
      db,
      `UPDATE ai_analyses SET status='rule_done', completed_at=?, updated_at=? WHERE id=?`,
      iso,
      iso,
      analysisId,
    );
  }
  await audit(db, now, actor, 'analysis.start', 'incident', incidentId, {
    analysisId,
    status,
    useRoutine: input.useRoutine,
  });

  // LOW 위험 점검 Runbook 자동 실행(정책이 켜져 있을 때만, 1건)
  let autoRunbook: unknown = null;
  const settings = await getSetting<RunbookSettings>(db, 'runbooks', DEFAULT_RUNBOOK_SETTINGS);
  if (settings.autoExecuteLowRisk && inc.project_id) {
    const key = rule.runbooks.find((k) => RUNBOOK_BY_KEY.get(k)?.autoEligible && RUNBOOK_BY_KEY.get(k)?.executable);
    if (key) {
      autoRunbook = await executeRunbook(
        env,
        db,
        deps,
        key,
        { projectId: inc.project_id, incidentId, analysisId, idempotencyKey: `auto-${analysisId}-${key}` },
        'auto-policy',
        'auto',
      ).catch((e) => ({
        error: e instanceof AppError ? e.message : 'auto runbook failed',
      }));
    }
  }
  return { analysisId, status, message, sessionUrl, autoRunbook };
}

export async function listAnalyses(db: Db, incidentId: number) {
  const rows = await all<AnalysisRow & { routine_session_url: string | null; job_status: string | null }>(
    db,
    `SELECT a.*, j.routine_session_url, j.status AS job_status FROM ai_analyses a LEFT JOIN maintenance_jobs j ON j.id = a.maintenance_job_id
     WHERE a.incident_id=? ORDER BY a.id DESC LIMIT 30`,
    incidentId,
  );
  return rows.map((r) => toAnalysisDto(r, { routine_session_url: r.routine_session_url, status: r.job_status ?? '' }));
}

export async function getAnalysis(db: Db, id: number) {
  const r = await first<AnalysisRow & { routine_session_url: string | null; job_status: string | null }>(
    db,
    `SELECT a.*, j.routine_session_url, j.status AS job_status FROM ai_analyses a LEFT JOIN maintenance_jobs j ON j.id = a.maintenance_job_id WHERE a.id=?`,
    id,
  );
  if (!r) throw notFound('분석 기록이 없습니다.');
  return toAnalysisDto(r, { routine_session_url: r.routine_session_url, status: r.job_status ?? '' });
}

/** Routine 결과 회신(maintenance callback)이 분석과 연결된 작업이면 분석 결과를 채운다. */
export async function applyRoutineCallback(
  db: Db,
  now: Date,
  jobId: number,
  verdict: { status: string },
  body: {
    summary?: string;
    findings?: { title: string; severity: string; detail?: string }[];
    analysis?: RoutineAnalysis;
  },
): Promise<{ analysisId: number; incidentId: number; status: AnalysisStatus } | null> {
  const a = await first<{ id: number; incident_id: number; status: string }>(
    db,
    `SELECT id, incident_id, status FROM ai_analyses WHERE maintenance_job_id=? ORDER BY id DESC LIMIT 1`,
    jobId,
  );
  if (!a || !['ai_requested', 'ai_no_reply'].includes(a.status)) return null;
  const iso = now.toISOString();
  if (verdict.status === 'running') return null;
  if (verdict.status === 'failed') {
    await run(
      db,
      `UPDATE ai_analyses SET status='ai_failed', error_message=?, completed_at=?, updated_at=? WHERE id=?`,
      redact(body.summary ?? 'Routine이 실패를 회신했습니다.', 300),
      iso,
      iso,
      a.id,
    );
    return { analysisId: a.id, incidentId: a.incident_id, status: 'ai_failed' };
  }
  const result = sanitizeRoutineAnalysis(body.analysis, body);
  await run(
    db,
    `UPDATE ai_analyses SET status='ai_completed', ai_result_json=?, summary=CASE WHEN ? != '' THEN ? ELSE summary END,
       recommended_runbooks_json = CASE WHEN ? != '[]' THEN ? ELSE recommended_runbooks_json END, completed_at=?, updated_at=? WHERE id=?`,
    JSON.stringify(result),
    result.summary,
    result.summary,
    JSON.stringify(result.runbooks),
    JSON.stringify(result.runbooks),
    iso,
    iso,
    a.id,
  );
  return { analysisId: a.id, incidentId: a.incident_id, status: 'ai_completed' };
}

/** 회신 시간 초과·수집 중 중단된 분석 정리(스케줄러). 진행 중 잠금이 풀려 재요청할 수 있게 된다. */
export async function expireAnalyses(db: Db, now: Date): Promise<number> {
  const iso = now.toISOString();
  const a = await run(
    db,
    `UPDATE ai_analyses SET status='ai_no_reply', error_message=?, updated_at=? WHERE status='ai_requested' AND requested_at < ?`,
    `${ANALYSIS_REPLY_TIMEOUT_HOURS}시간 안에 Routine 결과 회신이 없었습니다(세션은 claude.ai에서 확인).`,
    iso,
    new Date(now.getTime() - ANALYSIS_REPLY_TIMEOUT_HOURS * 3_600_000).toISOString(),
  );
  const b = await run(
    db,
    `UPDATE ai_analyses SET status='failed', error_message='수집이 중단되었습니다. 다시 시도하세요.', updated_at=? WHERE status='collecting' AND requested_at < ?`,
    iso,
    new Date(now.getTime() - 10 * 60_000).toISOString(),
  );
  return a.meta.changes + b.meta.changes;
}

/** 이상 징후에서 만든 장애인지 */
export const isAnomalyIncident = (category: string) => category.startsWith(ANOMALY_INCIDENT_PREFIX);
