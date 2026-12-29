import { RUNBOOK_BY_KEY, runbooksFor } from '../../../../shared/ops';
import type { Env } from '../../env';
import { all, first, parseJson, type Db } from '../../lib/db';
import { addDays, localDateString } from '../../lib/time';
import { automationSummaries } from '../github/run-summary';
import { computeAllHealth, summarizeHealth } from '../health/service';
import { integrationOverview } from '../integrations/health';
import { countPublications, publicationsBetween, type PublicationCounts } from '../publications/summary';

/**
 * 대시보드 AI Operations 영역과 일일 보고서 요약에 쓰는 집계.
 * 복구 조치 대기 = 열린 장애 중 실행 가능한 MEDIUM Runbook이 권장됐는데 아직 실행하지 않은 것.
 */
export async function pendingRecoveries(db: Db) {
  const open = await all<{
    id: number;
    title: string;
    category: string;
    severity: string;
    project_id: number | null;
    project_name: string | null;
    related_run_id: number | null;
    last_seen_at: string;
  }>(
    db,
    `SELECT i.id, i.title, i.category, i.severity, i.project_id, p.name AS project_name, i.related_run_id, i.last_seen_at FROM incidents i
     LEFT JOIN projects p ON p.id = i.project_id WHERE i.status IN ('open','acknowledged') ORDER BY i.last_seen_at DESC LIMIT 50`,
  );
  if (!open.length) return [];
  const ids = open.map((o) => o.id);
  const ph = ids.map(() => '?').join(',');
  const [execs, analyses] = await Promise.all([
    all<{ incident_id: number; runbook_key: string; status: string; verification_status: string }>(
      db,
      `SELECT incident_id, runbook_key, status, verification_status FROM runbook_executions WHERE incident_id IN (${ph}) AND status != 'rejected'`,
      ...ids,
    ),
    all<{ incident_id: number; recommended_runbooks_json: string }>(
      db,
      `SELECT incident_id, recommended_runbooks_json FROM ai_analyses WHERE incident_id IN (${ph}) ORDER BY id DESC`,
      ...ids,
    ),
  ]);
  return open
    .map((i) => {
      const recommended = parseJson<string[]>(
        analyses.find((a) => a.incident_id === i.id)?.recommended_runbooks_json,
        runbooksFor({ incidentCategory: i.category }).map((r) => r.key),
      );
      const candidates = recommended
        .map((k) => RUNBOOK_BY_KEY.get(k))
        .filter((r) => r && r.executable && r.risk === 'MEDIUM');
      const done = execs.filter((e) => e.incident_id === i.id);
      const awaitingVerification = done.some((e) => e.verification_status === 'pending');
      const next = candidates.find((c) => !done.some((e) => e.runbook_key === c!.key));
      return next || awaitingVerification
        ? {
            incidentId: i.id,
            title: i.title,
            severity: i.severity,
            projectId: i.project_id,
            projectName: i.project_name,
            runbookKey: next?.key ?? null,
            runbookName: next?.name ?? null,
            state: awaitingVerification ? 'verifying' : 'awaiting_approval',
            lastSeenAt: i.last_seen_at,
          }
        : null;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
}

export async function opsSummary(env: Env, db: Db, now: Date) {
  const tz = env.APP_TIMEZONE || 'Asia/Seoul';
  const today = localDateString(now, tz);
  const dates = Array.from({ length: 14 }, (_, i) => addDays(today, i - 13));
  const since14 = new Date(now.getTime() - 15 * 86_400_000).toISOString();
  const dayAgo = new Date(now.getTime() - 86_400_000).toISOString();
  const since30 = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const [health, anomalyRows, openAnoms, openIncidents, analyses, recovery, integrations, pending, automations] = await Promise.all([
    computeAllHealth(db, now, 14, tz),
    all<{ first_detected_at: string; severity: string }>(
      db,
      `SELECT first_detected_at, severity FROM anomalies WHERE first_detected_at >= ?`,
      since14,
    ),
    all<{
      id: number;
      project_id: number;
      project_name: string;
      severity: string;
      title: string;
      anomaly_type: string;
      last_detected_at: string;
      status: string;
    }>(
      db,
      `SELECT a.id, a.project_id, p.name AS project_name, a.severity, a.title, a.anomaly_type, a.last_detected_at, a.status FROM anomalies a JOIN projects p ON p.id=a.project_id
       WHERE a.status IN ('open','acknowledged') ORDER BY CASE a.severity WHEN 'CRITICAL' THEN 0 WHEN 'WARNING' THEN 1 ELSE 2 END, a.last_detected_at DESC LIMIT 50`,
    ),
    first<{ n: number }>(db, `SELECT COUNT(*) AS n FROM incidents WHERE status IN ('open','acknowledged')`),
    all<{
      id: number;
      incident_id: number;
      status: string;
      provider: string;
      summary: string;
      requested_at: string;
      completed_at: string | null;
      title: string | null;
    }>(
      db,
      `SELECT a.id, a.incident_id, a.status, a.provider, a.summary, a.requested_at, a.completed_at, i.title FROM ai_analyses a LEFT JOIN incidents i ON i.id=a.incident_id
       ORDER BY a.id DESC LIMIT 8`,
    ),
    all<{ verification_status: string; n: number }>(
      db,
      `SELECT verification_status, COUNT(*) AS n FROM runbook_executions WHERE created_at >= ? AND verification_status IN ('recovered','not_recovered','unverified','pending') GROUP BY verification_status`,
      since30,
    ),
    integrationOverview(env, db, now),
    pendingRecoveries(db),
    automationSummaries(db, now, tz),
  ]);
  const inflight = await first<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM ai_analyses WHERE status IN ('collecting','ai_requested')`,
  );
  const trend = dates.map((d) => ({ date: d, INFO: 0, WARNING: 0, CRITICAL: 0 }));
  for (const r of anomalyRows) {
    const d = localDateString(new Date(r.first_detected_at), tz);
    const b = trend.find((x) => x.date === d);
    if (b) b[r.severity as 'INFO' | 'WARNING' | 'CRITICAL'] += 1;
  }
  const rec = (k: string) => recovery.find((r) => r.verification_status === k)?.n ?? 0;
  const decided = rec('recovered') + rec('not_recovered') + rec('unverified');
  const riskBy = new Map<number, { projectId: number; name: string; critical: number; warning: number }>();
  for (const a of openAnoms) {
    const x = riskBy.get(a.project_id) ?? { projectId: a.project_id, name: a.project_name, critical: 0, warning: 0 };
    if (a.severity === 'CRITICAL') x.critical++;
    else if (a.severity === 'WARNING') x.warning++;
    riskBy.set(a.project_id, x);
  }
  const states = [integrations.github, integrations.kakao, integrations.routine, integrations.webhook].map((x) => ({
    provider: x.provider,
    name: x.name,
    state: x.state,
  }));
  return {
    generatedAt: now.toISOString(),
    kpi: {
      healthAverage: summarizeHealth(health).average,
      newAnomalies24h: anomalyRows.filter((r) => r.first_detected_at >= dayAgo).length,
      openAnomalies: openAnoms.length,
      criticalAnomalies: openAnoms.filter((a) => a.severity === 'CRITICAL').length,
      openIncidents: openIncidents?.n ?? 0,
      analysesInFlight: inflight?.n ?? 0,
      recoveryAwaiting: pending.filter((p) => p.state === 'awaiting_approval').length,
      recoveryVerifying: rec('pending'),
      recoverySuccessRate: decided ? Math.round((rec('recovered') / decided) * 100) : null,
      recoveryDecided: decided,
      expiringIntegrations: integrations.expiring.length,
    },
    anomalyTrend: trend,
    anomalies: openAnoms.slice(0, 8).map((a) => ({
      id: a.id,
      projectId: a.project_id,
      projectName: a.project_name,
      severity: a.severity,
      title: a.title,
      type: a.anomaly_type,
      lastDetectedAt: a.last_detected_at,
      status: a.status,
    })),
    riskyProjects: [...riskBy.values()].sort((a, b) => b.critical - a.critical || b.warning - a.warning).slice(0, 5),
    analyses: analyses.map((a) => ({
      id: a.id,
      incidentId: a.incident_id,
      incidentTitle: a.title,
      status: a.status,
      provider: a.provider,
      summary: a.summary,
      requestedAt: a.requested_at,
      completedAt: a.completed_at,
    })),
    recovery: pending.slice(0, 8),
    health: {
      summary: summarizeHealth(health),
      projects: health.map((h) => ({
        projectId: h.projectId,
        name: h.name,
        score: h.score,
        grade: h.grade,
        change: h.change,
        insufficientReason: h.insufficientReason,
      })),
    },
    integrations: { states, expiring: integrations.expiring },
    automations,
  };
}

/** 08:00 정기 보고서용 운영 요약(카카오 본문에는 한 줄만, 상세는 HQ 보고서 페이지) */
export interface OpsReportSection {
  yesterdayIncidents: { count: number; titles: string[] };
  newAnomalies: { count: number; critical: number; titles: string[] };
  pendingRecoveries: number;
  healthDrops: { name: string; change: number; score: number | null }[];
  expiring: { name: string; daysLeft: number | null }[];
  /** 최근 24시간 게시 결과(4.0). 예전 보고서 JSON에는 없다 */
  publications?: PublicationCounts & { attention: { name: string; title: string | null; state: string; reason: string | null }[] };
}

export async function opsReportSection(env: Env, db: Db, now: Date): Promise<OpsReportSection> {
  const tz = env.APP_TIMEZONE || 'Asia/Seoul';
  const today = localDateString(now, tz);
  const yesterday = addDays(today, -1);
  const dayAgo = new Date(now.getTime() - 86_400_000).toISOString();
  const [incs, anoms, pending, health, integrations, pubs] = await Promise.all([
    all<{ title: string; first_seen_at: string; severity: string }>(
      db,
      `SELECT title, first_seen_at, severity FROM incidents WHERE first_seen_at >= ? AND severity IN ('high','critical') ORDER BY first_seen_at DESC LIMIT 50`,
      new Date(now.getTime() - 2 * 86_400_000).toISOString(),
    ),
    all<{ title: string; severity: string }>(
      db,
      `SELECT title, severity FROM anomalies WHERE first_detected_at >= ? AND severity != 'INFO' ORDER BY id DESC LIMIT 20`,
      dayAgo,
    ),
    pendingRecoveries(db),
    computeAllHealth(db, now, 14, tz),
    integrationOverview(env, db, now),
    publicationsBetween(db, now, new Date(dayAgo), now),
  ]);
  const y = incs.filter((i) => localDateString(new Date(i.first_seen_at), tz) === yesterday);
  return {
    yesterdayIncidents: { count: y.length, titles: y.slice(0, 3).map((i) => i.title) },
    newAnomalies: {
      count: anoms.length,
      critical: anoms.filter((a) => a.severity === 'CRITICAL').length,
      titles: anoms.slice(0, 3).map((a) => a.title),
    },
    pendingRecoveries: pending.length,
    healthDrops: health
      .filter((h) => h.change !== null && h.change <= -10)
      .map((h) => ({ name: h.name, change: h.change!, score: h.score })),
    expiring: integrations.expiring.map((e) => ({ name: e.name, daysLeft: e.daysLeft })),
    ...(pubs.length
      ? {
          publications: {
            ...countPublications(pubs),
            attention: pubs
              .filter((p) => ['failed', 'missing', 'awaiting', 'unknown', 'unconfirmed'].includes(p.state))
              .slice(0, 5)
              .map((p) => ({ name: p.projectName, title: p.title, state: p.state, reason: p.reason })),
          },
        }
      : {}),
  };
}
