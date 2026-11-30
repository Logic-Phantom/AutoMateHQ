import { Hono } from 'hono';
import {
  aiAnalysisRequestSchema,
  anomalyActionSchema,
  githubExpirySchema,
  HEALTH_PERIODS,
  opsAlertPolicySchema,
  runbookExecuteSchema,
  runbookSettingsSchema,
  runbooksFor,
  RUNBOOK_BY_KEY,
} from '../../../shared/ops';
import type { AppDeps, Env } from '../env';
import { first } from '../lib/db';
import { badRequest, notFound, tooMany } from '../lib/http';
import { audit, getSetting, putSetting, rateLimit } from '../repositories/common';
import type { AppContext, AppVars } from '../security/session';
import { getAnalysis, listAnalyses, startAnalysis } from '../services/analysis/service';
import { getAnomaly, linkIncident, listAnomalies, scanAnomalies, transitionAnomaly } from '../services/anomaly/service';
import { DETECTION_RULES } from '../services/anomaly/detector';
import { computeAllHealth, healthHistory, summarizeHealth } from '../services/health/service';
import { getManualIntegration, integrationOverview, MANUAL_INTEGRATION_KEY } from '../services/integrations/health';
import { getOpsAlertPolicy } from '../services/ops/alerts';
import { opsSummary } from '../services/ops/summary';
import { executeRunbook, listExecutions, runbookCatalog } from '../services/runbooks/service';
import { idParam, ok, parseJsonBody } from './helpers';

/**
 * AI Operations API. adminRoutes 안에 붙어 관리자 세션·CSRF 미들웨어를 그대로 쓴다.
 * 응답 형식은 기존과 같은 { ok, data } / { ok:false, error }.
 */
export function opsRoutes(deps: AppDeps) {
  const app = new Hono<{ Bindings: Env; Variables: AppVars }>();

  // 샘플 모드에는 스케줄러가 없으므로 조회할 때 이상 징후 점검을 돌린다(10분에 한 번)
  const demoScan = async (env: Env) => {
    if (env.APP_MODE !== 'demo') return;
    const now = deps.now();
    const last = await getSetting<{ at: string | null }>(env.DB, 'anomaly_last_scan', { at: null });
    if (last.at && now.getTime() - new Date(last.at).getTime() < 10 * 60_000) return;
    // 먼저 표시해 동시에 들어온 요청(대시보드·목록)이 같은 점검을 두 번 돌리지 않게 한다
    await putSetting(env.DB, 'anomaly_last_scan', { at: now.toISOString() }, now);
    await scanAnomalies(env.DB, now);
  };

  // ---------------- 대시보드 요약 ----------------
  app.get('/api/ops/summary', async (c) => {
    await demoScan(c.env);
    return ok(c, await opsSummary(c.env, c.env.DB, deps.now()));
  });

  // ---------------- 이상 징후 ----------------
  app.get('/api/anomalies', async (c) => {
    await demoScan(c.env);
    const q = c.req.query();
    const projectId = q.projectId ? Number(q.projectId) : undefined;
    if (q.severity && !['INFO', 'WARNING', 'CRITICAL'].includes(q.severity))
      throw badRequest('severity 값이 올바르지 않습니다.');
    return ok(
      c,
      await listAnomalies(c.env.DB, {
        status: q.status,
        severity: q.severity,
        projectId,
        from: q.from,
        to: q.to,
        type: q.type,
      }),
    );
  });

  app.get('/api/anomalies/rules', (c) => ok(c, DETECTION_RULES));

  app.post('/api/anomalies/scan', async (c) => {
    const now = deps.now();
    if (!(await rateLimit(c.env.DB, 'anomaly-scan', 6, 600, now)))
      throw tooMany('점검은 10분에 6번까지 실행할 수 있습니다.');
    const r = await scanAnomalies(c.env.DB, now);
    await audit(c.env.DB, now, c.get('actor'), 'anomaly.scan', 'anomaly', null, {
      detected: r.detected,
      opened: r.opened,
      resolved: r.resolved,
    });
    return ok(c, {
      projects: r.projects,
      detected: r.detected,
      opened: r.opened,
      resolved: r.resolved,
      incidentsCreated: r.incidentsCreated,
      baselines: r.baselines,
    });
  });

  app.get('/api/anomalies/:id', async (c) => {
    const d = await getAnomaly(c.env.DB, idParam(c));
    const runbooks = runbooksFor({ anomalyType: d.anomaly.type });
    return ok(c, { ...d, runbooks, rule: DETECTION_RULES[d.anomaly.type] ?? null });
  });

  const anomalyTransition = (to: 'acknowledged' | 'ignored' | 'resolved' | 'open') => async (c: AppContext) => {
    const { note } = await parseJsonBody(c, anomalyActionSchema);
    return ok(c, await transitionAnomaly(c.env.DB, deps.now(), idParam(c), to, note, c.get('actor')));
  };
  app.post('/api/anomalies/:id/acknowledge', anomalyTransition('acknowledged'));
  app.post('/api/anomalies/:id/ignore', anomalyTransition('ignored'));
  app.post('/api/anomalies/:id/resolve', anomalyTransition('resolved'));
  app.post('/api/anomalies/:id/reopen', anomalyTransition('open'));

  /** 경고 등급 이상 징후를 사용자가 장애로 승격(→ AI 분석·Runbook 흐름) */
  app.post('/api/anomalies/:id/escalate', async (c) => {
    const id = idParam(c);
    const now = deps.now();
    const a = await first<{ fingerprint: string; status: string }>(
      c.env.DB,
      `SELECT fingerprint, status FROM anomalies WHERE id=?`,
      id,
    );
    if (!a) throw notFound('이상 징후가 없습니다.');
    if (a.status === 'resolved') throw badRequest('해결된 이상 징후는 장애로 등록할 수 없습니다.');
    await linkIncident(c.env.DB, a.fingerprint, now, c.get('actor'));
    const row = await first<{ incident_id: number | null }>(
      c.env.DB,
      `SELECT incident_id FROM anomalies WHERE id=?`,
      id,
    );
    return ok(c, { incidentId: row?.incident_id ?? null });
  });

  // ---------------- AI 장애 분석 ----------------
  app.post('/api/incidents/:id/ai-analysis', async (c) => {
    const id = idParam(c);
    const now = deps.now();
    if (!(await rateLimit(c.env.DB, 'ai-analysis', 20, 3600, now))) throw tooMany('분석 요청은 시간당 20회까지입니다.');
    const input = await parseJsonBody(c, aiAnalysisRequestSchema);
    return ok(c, await startAnalysis(c.env, c.env.DB, deps, id, input, c.get('actor')), 202);
  });
  app.get('/api/incidents/:id/ai-analyses', async (c) => ok(c, await listAnalyses(c.env.DB, idParam(c))));
  app.get('/api/ai-analyses/:id', async (c) => ok(c, await getAnalysis(c.env.DB, idParam(c))));

  // ---------------- 복구 Runbook ----------------
  app.get('/api/runbooks', async (c) => ok(c, await runbookCatalog(c.env.DB, deps.now())));
  app.get('/api/runbooks/executions', async (c) => {
    const q = c.req.query();
    return ok(
      c,
      await listExecutions(c.env.DB, {
        projectId: q.projectId ? Number(q.projectId) : undefined,
        incidentId: q.incidentId ? Number(q.incidentId) : undefined,
        limit: q.limit ? Number(q.limit) : undefined,
      }),
    );
  });
  app.patch('/api/runbooks/settings', async (c) => {
    const now = deps.now();
    const input = await parseJsonBody(c, runbookSettingsSchema);
    await putSetting(c.env.DB, 'runbooks', input, now);
    await audit(c.env.DB, now, c.get('actor'), 'runbook.settings', 'settings', 'runbooks', input);
    return ok(c, input);
  });
  app.post('/api/runbooks/:key/execute', async (c) => {
    const key = c.req.param('key');
    if (!RUNBOOK_BY_KEY.has(key)) throw notFound('등록되지 않은 Runbook입니다.');
    const now = deps.now();
    if (!(await rateLimit(c.env.DB, 'runbook-exec', 30, 3600, now)))
      throw tooMany('Runbook 실행은 시간당 30회까지입니다.');
    const input = await parseJsonBody(c, runbookExecuteSchema);
    const r = await executeRunbook(c.env, c.env.DB, deps, key, input, c.get('actor'), 'manual');
    return ok(c, r, r.duplicate ? 200 : 202);
  });

  // ---------------- 건강 점수 ----------------
  const period = (raw: string | undefined) => {
    const d = Number(raw ?? 14);
    if (!(HEALTH_PERIODS as readonly number[]).includes(d)) throw badRequest('기간은 7·14·30일 중 하나입니다.');
    return d;
  };
  app.get('/api/health-scores', async (c) => {
    const list = await computeAllHealth(
      c.env.DB,
      deps.now(),
      period(c.req.query('days')),
      c.env.APP_TIMEZONE || 'Asia/Seoul',
    );
    return ok(c, { summary: summarizeHealth(list), projects: list });
  });
  app.get('/api/projects/:id/health', async (c) => {
    const id = idParam(c);
    const days = period(c.req.query('days'));
    const [h] = await computeAllHealth(c.env.DB, deps.now(), days, c.env.APP_TIMEZONE || 'Asia/Seoul', id);
    if (!h)
      return ok(c, {
        health: null,
        history: await healthHistory(c.env.DB, id),
        message: '비활성 또는 삭제된 프로젝트는 건강 점수를 계산하지 않습니다.',
      });
    return ok(c, { health: h, history: await healthHistory(c.env.DB, id) });
  });

  // ---------------- 연동 관리 ----------------
  app.get('/api/integrations/overview', async (c) => ok(c, await integrationOverview(c.env, c.env.DB, deps.now())));
  app.put('/api/integrations/github/expiry', async (c) => {
    const now = deps.now();
    const { expiresAt } = await parseJsonBody(c, githubExpirySchema);
    const cur = await getManualIntegration(c.env.DB);
    await putSetting(
      c.env.DB,
      MANUAL_INTEGRATION_KEY,
      { ...cur, githubTokenExpiresAt: expiresAt, updatedAt: now.toISOString() },
      now,
    );
    await audit(c.env.DB, now, c.get('actor'), 'integration.github.expiry_manual', 'integration', 'github', {
      expiresAt,
    });
    return ok(c, { githubTokenExpiresAt: expiresAt });
  });

  // ---------------- 운영 알림 정책 ----------------
  app.get('/api/ops/alert-policy', async (c) => ok(c, await getOpsAlertPolicy(c.env.DB)));
  app.patch('/api/ops/alert-policy', async (c) => {
    const now = deps.now();
    const input = await parseJsonBody(c, opsAlertPolicySchema);
    const next = { ...(await getOpsAlertPolicy(c.env.DB)), ...input };
    await putSetting(c.env.DB, 'ops_alerts', next, now);
    await audit(c.env.DB, now, c.get('actor'), 'ops.alert_policy', 'settings', 'ops_alerts', {
      opsAlertsEnabled: next.opsAlertsEnabled,
      minSeverity: next.minSeverity,
    });
    return ok(c, next);
  });

  return app;
}
