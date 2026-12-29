import { DAILY_REPORT_HOUR, DEFAULT_TIMEZONE } from '../../../shared/constants';
import type { AppDeps, Env } from '../env';
import { localParts } from '../lib/time';
import { acquireLock, housekeeping, releaseLock } from '../repositories/common';
import { randomToken } from '../security/crypto';
import { redact } from '../security/redact';
import { syncGithubProjects } from '../services/github/service';
import { evaluateAll } from '../services/monitoring/evaluate';
import { dispatchInstantAlerts, runDailyReport } from '../services/reporting/daily';
import { remindReservation } from '../services/reporting/reservation';
import { expireAnalyses, startAnalysis } from '../services/analysis/service';
import { expireMaintenanceJobs } from '../services/maintenance/service';
import { scanAnomalies } from '../services/anomaly/service';
import { snapshotHealth } from '../services/health/service';
import { integrationOverview } from '../services/integrations/health';
import { anomalyEvents, dispatchOpsAlerts, expiryEvents, recoveryEvents } from '../services/ops/alerts';
import { verifyRecoveries } from '../services/runbooks/service';
import { verifyPublications } from '../services/publications/verify';
import { runAgentStep } from '../services/agent/scheduler';
import { QueryBudget } from '../services/agent/budget';

/**
 * Cloudflare Cron(10분마다, UTC 기준) 한 번에 수행하는 작업.
 * 각 단계는 독립적으로 실패해도 다음 단계를 계속하고, Worker가 무한 재시도하지 않도록 예외를 삼킨다(로그만 남김).
 * 무료 플랜 한도(호출당 subrequest 50·D1 쿼리 50)를 고려해 GitHub 동기화는 회당 3개 프로젝트만 처리한다.
 * syncOnly: GitHub 동기화만 한다(판정·알림은 전체 tick에서 해야 상태 전이 알림이 빠지지 않는다). GitHub Actions 스케줄러가 몇 시간씩 늦게 돌기 때문에, 한 번 깨어날 때
 * syncOnly 호출을 여러 번(각각 별도 Worker 실행 → 한도 별도) 보낸 뒤 전체 tick을 보내 모든 프로젝트를 최신으로 만든다.
 */
export async function runScheduledTick(
  rawEnv: Env,
  deps: AppDeps,
  scheduledTime: number,
  opts: { syncOnly?: boolean } = {},
): Promise<Record<string, unknown>> {
  // 이번 호출에서 쓴 D1 쿼리 수만 센다(동작은 그대로). 마지막 Agent 단계가 호출당 50개 한도 중 남은 몫만 쓰게 한다
  const counter = new QueryBudget(Number.POSITIVE_INFINITY);
  const env: Env = { ...rawEnv, DB: counter.wrap(rawEnv.DB) as Env['DB'] };
  const db = env.DB;
  const now = deps.now();
  const holder = randomToken(8);
  const summary: Record<string, unknown> = { scheduledTime: new Date(scheduledTime).toISOString(), ...(opts.syncOnly ? { phase: 'sync' } : {}) };
  if (!(await acquireLock(db, 'scheduler-tick', holder, now, 8 * 60))) return { ...summary, skipped: 'previous tick running' };

  const step = async (name: string, fn: () => Promise<unknown>) => {
    try {
      summary[name] = await fn();
    } catch (err) {
      summary[name] = { error: redact((err as Error)?.message ?? String(err)) };
      console.error(`scheduler_step_failed:${name}`, summary[name]);
    }
  };

  try {
    // 건강 점수·아침 보고서를 만드는 회차는 D1 쿼리가 많아 게시 기록 수집·확인을 쉰다.
    // 더 자주 쉬면 안 된다: 프로젝트마다 3시간(PUBLICATION_GAP_HOURS) 안에 한 번은 읽어야 ‘게시 미확인’ 오탐이 없다
    const light = opts.syncOnly || !isHeavyTick(scheduledTime, env.APP_TIMEZONE || DEFAULT_TIMEZONE);
    if (env.APP_MODE !== 'demo') await step('githubSync', () => syncGithubProjects(env, db, deps, { maxProjects: SYNC_PROJECTS_PER_TICK, collectPublications: light }));
    if (opts.syncOnly) return summary;
    let transitions: Awaited<ReturnType<typeof evaluateAll>>['transitions'] = [];
    await step('evaluate', async () => {
      const r = await evaluateAll(db, deps.now());
      transitions = r.transitions;
      return { projects: r.evaluations.length, transitions: r.transitions.length };
    });
    await step('dailyReport', () => runDailyReport(env, db, deps, { trigger: 'cron' }));
    await step('alerts', () => dispatchInstantAlerts(env, db, deps, transitions));
    if (env.APP_MODE !== 'demo') await step('reservation', () => remindReservation(env, db, deps));
    if (new Date(scheduledTime).getUTCMinutes() < 10) await step('housekeeping', () => housekeeping(db, deps.now()));
    // 게시됐다고 보고된 영상이 실제로 올라와 있는지 확인한다(대상이 없으면 쿼리 1개). 결과는 상태 판정·알림을 바꾸지 않는다
    if (light) await step('publicationVerify', () => verifyPublications(env, db, deps));
    // ---- AI Operations(2.0): 기존 단계 뒤에 독립 단계로 붙인다. 실패해도 위 단계에는 영향이 없다 ----
    await runOpsSteps(env, deps, scheduledTime, step);
    // ---- Personal Agent(3.0-A): 가장 마지막 독립 단계. 앞 단계가 쓴 쿼리 수를 보고 남은 몫 안에서만 처리한다 ----
    await step('agent', () => runAgentStep(rawEnv, deps, scheduledTime, counter.used));
  } finally {
    await releaseLock(db, 'scheduler-tick', holder);
  }
  console.info('scheduler_tick', JSON.stringify(summary));
  return summary;
}

/** GitHub 동기화는 한 회차에 오래된 순서로 이만큼만(호출당 subrequest 한도) */
export const SYNC_PROJECTS_PER_TICK = 3;
const isHealthTick = (minute: number) => minute >= 30 && minute < 40;
/** 게시 기록 수집을 쉬는 회차인가 */
export function isHeavyTick(scheduledTime: number, tz: string): boolean {
  const at = new Date(scheduledTime);
  const minute = at.getUTCMinutes();
  return isHealthTick(minute) || (minute < 10 && localParts(at, tz).hour === DAILY_REPORT_HOUR);
}

/**
 * AI Operations 예약 처리. 무거운 작업은 시간대를 나눠 10분 tick마다 몰리지 않게 한다(D1·subrequest 한도).
 * - 매 tick: 복구 결과 검증, 회신 시간 초과 분석·유지보수 작업 정리(대상이 없으면 쿼리 2~3개)
 * - 30분마다(:20, :50): 규칙 기반 이상 징후 점검 → 심각 이상 징후는 장애 등록 + 규칙 기반 분석(AI 호출 없음, 최대 1건)
 * - 1시간마다(:30): 건강 점수 스냅샷, 연동 만료 임박 알림
 * AI(Routine) 분석은 예약 처리에서 자동 호출하지 않는다(사용자가 장애 상세에서 요청).
 */
export async function runOpsSteps(
  env: Env,
  deps: AppDeps,
  scheduledTime: number,
  step: (name: string, fn: () => Promise<unknown>) => Promise<void>,
) {
  const db = env.DB;
  const minute = new Date(scheduledTime).getUTCMinutes();
  await step('opsVerify', async () => {
    const recoveries = await verifyRecoveries(db, deps.now());
    const expired = await expireAnalyses(db, deps.now());
    const expiredJobs = await expireMaintenanceJobs(db, deps.now());
    const alerted = recoveries.length ? await dispatchOpsAlerts(env, db, deps, recoveryEvents(recoveries)) : 0;
    return { verified: recoveries.length, expiredAnalyses: expired, expiredMaintenance: expiredJobs, alerted };
  });
  if ((minute >= 20 && minute < 30) || (minute >= 50 && minute < 60)) {
    await step('anomalies', async () => {
      const r = await scanAnomalies(db, deps.now());
      // D1 호출당 쿼리 한도를 고려해 tick당 1건만(나머지는 장애 상세에서 요청). 이 단계는 기존 단계 뒤에 돌아 기존 작업에 영향이 없다
      for (const incidentId of r.incidentsCreated.slice(0, 1)) {
        await startAnalysis(env, db, deps, incidentId, { useRoutine: false }, 'scheduler').catch(() => null);
      }
      const alerted = await dispatchOpsAlerts(env, db, deps, anomalyEvents(r.transitions));
      return { detected: r.detected, opened: r.opened, resolved: r.resolved, incidents: r.incidentsCreated.length, alerted };
    });
  }
  if (isHealthTick(minute)) {
    await step('health', async () => {
      const h = await snapshotHealth(db, deps.now(), env.APP_TIMEZONE || 'Asia/Seoul');
      const overview = await integrationOverview(env, db, deps.now());
      const alerted = await dispatchOpsAlerts(env, db, deps, expiryEvents(overview.expiring));
      return { snapshots: h.snapshots, drops: h.drops.length, expiring: overview.expiring.length, alerted };
    });
  }
}
