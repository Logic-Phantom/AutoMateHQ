import { HEALTH_DROP_ALERT_POINTS, type HealthGrade } from '../../../../shared/ops';
import { all, first, parseJson, stmt, type Db } from '../../lib/db';
import { addDays, localDateString } from '../../lib/time';
import { getIntegration } from '../../repositories/integrations';
import { loadDatasets } from '../ops/dataset';
import { computeHealth, type HealthResult } from './score';

export interface ProjectHealth extends HealthResult {
  projectId: number;
  name: string;
  previousScore: number | null;
  previousDate: string | null;
  change: number | null;
}

/** 모든 활성 프로젝트의 건강 점수(고정 쿼리 수). 이전 스냅샷과 변화량을 붙인다. */
export async function computeAllHealth(
  db: Db,
  now: Date,
  periodDays = 14,
  tz = 'Asia/Seoul',
  projectId?: number,
): Promise<ProjectHealth[]> {
  const [datasets, github, keys, prev] = await Promise.all([
    loadDatasets(db, now, { days: Math.max(periodDays, 14), projectId }),
    getIntegration(db, 'github'),
    all<{ project_id: number }>(
      db,
      `SELECT DISTINCT project_id FROM project_secrets WHERE kind='heartbeat' AND revoked_at IS NULL`,
    ),
    // 오늘 이전 가장 최근 스냅샷(어제 등)
    all<{ project_id: number; score: number | null; snapshot_date: string }>(
      db,
      `SELECT s.project_id, s.score, s.snapshot_date FROM project_health_snapshots s
       WHERE s.period_days = ? AND s.snapshot_date < ? AND s.snapshot_date >= ?
       ORDER BY s.snapshot_date DESC`,
      periodDays,
      localDateString(now, tz),
      addDays(localDateString(now, tz), -8),
    ),
  ]);
  const keySet = new Set(keys.map((k) => k.project_id));
  const prevBy = new Map<number, { score: number | null; snapshot_date: string }>();
  for (const p of prev) if (!prevBy.has(p.project_id)) prevBy.set(p.project_id, p);
  return datasets.map((ds) => {
    const h = computeHealth({
      periodDays,
      now,
      project: {
        createdAt: ds.project.created_at,
        schedule: ds.schedule,
        usesGithub: ds.usesGithub,
        hasHeartbeatSource: ds.hasHeartbeatSource,
        monitoringMode: ds.project.monitoring_mode,
        lastSyncedAt: ds.project.last_synced_at,
        lastSyncErrorCode: ds.project.last_sync_error_code,
      },
      githubConnected: github?.status === 'connected',
      heartbeatKeyActive: keySet.has(ds.project.id),
      runs: ds.runs,
      publications: ds.publications,
      incidents: ds.incidents,
    });
    const p = prevBy.get(ds.project.id);
    return {
      ...h,
      projectId: ds.project.id,
      name: ds.project.name,
      previousScore: p?.score ?? null,
      previousDate: p?.snapshot_date ?? null,
      change: p?.score != null && h.score != null ? h.score - p.score : null,
    };
  });
}

/** 하루 1행 스냅샷(같은 날은 마지막 계산으로 갱신). 스케줄러가 한 시간에 한 번 호출한다. */
export async function snapshotHealth(
  db: Db,
  now: Date,
  tz = 'Asia/Seoul',
): Promise<{ snapshots: number; drops: ProjectHealth[] }> {
  const list = await computeAllHealth(db, now, 14, tz);
  const date = localDateString(now, tz);
  const writes = list.map((h) =>
    stmt(
      db,
      `INSERT INTO project_health_snapshots (project_id, snapshot_date, period_days, score, grade, evaluable_weight, components_json, computed_at)
       VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT(project_id, period_days, snapshot_date) DO UPDATE SET score=excluded.score, grade=excluded.grade,
         evaluable_weight=excluded.evaluable_weight, components_json=excluded.components_json, computed_at=excluded.computed_at`,
      h.projectId,
      date,
      14,
      h.score,
      h.grade,
      h.evaluableWeight,
      JSON.stringify(h.components.map((c) => ({ key: c.key, points: c.points, weight: c.weight }))),
      h.computedAt,
    ),
  );
  for (let i = 0; i < writes.length; i += 80) await db.batch(writes.slice(i, i + 80));
  return {
    snapshots: writes.length,
    drops: list.filter((h) => h.change !== null && h.change <= -HEALTH_DROP_ALERT_POINTS),
  };
}

export async function healthHistory(db: Db, projectId: number, days = 30) {
  const rows = await all<{
    snapshot_date: string;
    score: number | null;
    grade: HealthGrade | null;
    evaluable_weight: number;
    components_json: string;
  }>(
    db,
    `SELECT snapshot_date, score, grade, evaluable_weight, components_json FROM project_health_snapshots
     WHERE project_id=? AND period_days=14 ORDER BY snapshot_date DESC LIMIT ?`,
    projectId,
    days,
  );
  return rows.reverse().map((r) => ({
    date: r.snapshot_date,
    score: r.score,
    grade: r.grade,
    evaluableWeight: r.evaluable_weight,
    components: parseJson<{ key: string; points: number | null; weight: number }[]>(r.components_json, []),
  }));
}

/** 대시보드 요약: 평균·등급 분포·하락·안정·주의 */
export function summarizeHealth(list: ProjectHealth[]) {
  const scored = list.filter((h) => h.score !== null);
  const avg = scored.length ? Math.round(scored.reduce((s, h) => s + h.score!, 0) / scored.length) : null;
  const dist: Record<string, number> = { EXCELLENT: 0, GOOD: 0, NORMAL: 0, WARNING: 0, CRITICAL: 0, INSUFFICIENT: 0 };
  for (const h of list) dist[h.grade ?? 'INSUFFICIENT']! += 1;
  const brief = (h: ProjectHealth) => ({
    projectId: h.projectId,
    name: h.name,
    score: h.score,
    grade: h.grade,
    change: h.change,
  });
  return {
    average: avg,
    scoredProjects: scored.length,
    totalProjects: list.length,
    distribution: dist,
    dropping: list
      .filter((h) => (h.change ?? 0) < 0)
      .sort((a, b) => a.change! - b.change!)
      .slice(0, 5)
      .map(brief),
    mostStable: [...scored]
      .sort((a, b) => b.score! - a.score!)
      .slice(0, 3)
      .map(brief),
    needsAttention: scored
      .filter((h) => h.grade === 'WARNING' || h.grade === 'CRITICAL')
      .sort((a, b) => a.score! - b.score!)
      .slice(0, 5)
      .map(brief),
  };
}

export async function latestSnapshotDate(db: Db): Promise<string | null> {
  return (
    (await first<{ d: string | null }>(db, `SELECT MAX(snapshot_date) AS d FROM project_health_snapshots`))?.d ?? null
  );
}
