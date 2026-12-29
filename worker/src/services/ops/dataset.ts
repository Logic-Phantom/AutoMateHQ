import { all, bool, type Db } from '../../lib/db';
import { listProjects, listSources, type ProjectRow, type SourceRow } from '../../repositories/projects';
import type { ScheduleConfig } from '../monitoring/schedule';
import type { DetectorPublication, DetectorRun } from '../anomaly/detector';

/**
 * 이상 징후·건강 점수가 함께 쓰는 운영 데이터 묶음.
 * 프로젝트 수와 상관없이 고정 개수의 쿼리로 읽는다(D1 무료 플랜 호출당 쿼리 수 제한 고려).
 */
export interface ProjectDataset {
  project: ProjectRow;
  sources: SourceRow[];
  schedule: ScheduleConfig;
  usesGithub: boolean;
  hasHeartbeatSource: boolean;
  runs: DetectorRun[];
  publications: DetectorPublication[];
  incidents: {
    id: number;
    category: string;
    severity: string;
    status: string;
    occurrence_count: number;
    first_seen_at: string;
    last_seen_at: string;
  }[];
}

export function scheduleOf(p: ProjectRow): ScheduleConfig {
  return {
    cadence: p.expected_cadence,
    expectedDays: p.expected_days ? p.expected_days.split(',').map(Number) : [],
    intervalHours: p.interval_hours,
    expectedTimeLocal: p.expected_time_local,
    timezone: p.timezone,
    gracePeriodMinutes: p.grace_period_minutes,
  };
}

/** 실행이 남긴 요약(runs.metrics_json.runSummary.data)에서 판정에 쓰는 두 값만 꺼낸다 */
function summaryOf(raw: string | null): DetectorRun['summary'] {
  if (!raw) return null;
  const data = JSON.parse(raw) as { status?: unknown; error_code?: unknown };
  if (typeof data.status !== 'string') return null;
  return { status: data.status, errorCode: typeof data.error_code === 'string' ? data.error_code : null };
}

export async function loadDatasets(
  db: Db,
  now: Date,
  opts: { days?: number; projectId?: number } = {},
): Promise<ProjectDataset[]> {
  const days = opts.days ?? 30;
  const since = new Date(now.getTime() - (days + 1) * 86_400_000).toISOString();
  const pid = opts.projectId ?? null;
  const [projects, sources, runs, pubs, incidents] = await Promise.all([
    listProjects(db, false),
    listSources(db),
    all<{
      id: number;
      project_id: number;
      status: string;
      started_at: string | null;
      completed_at: string | null;
      duration_seconds: number | null;
      workflow_name: string | null;
      source_type: string;
      active_seconds: number | null;
      run_summary: string | null;
    }>(
      db,
      `SELECT id, project_id, status, started_at, completed_at, duration_seconds, workflow_name, source_type,
              json_extract(metrics_json, '$.activeSeconds') AS active_seconds,
              CASE WHEN json_extract(metrics_json, '$.runSummary.state') = 'ok' THEN json_extract(metrics_json, '$.runSummary.data') END AS run_summary
       FROM runs
       WHERE COALESCE(started_at, created_at) >= ? AND (? IS NULL OR project_id = ?)
       ORDER BY COALESCE(started_at, created_at) DESC LIMIT 6000`,
      since,
      pid,
      pid,
    ),
    all<{
      id: number;
      project_id: number;
      status: string;
      platform: string;
      title: string | null;
      generated_at: string | null;
      published_at: string | null;
      platform_url: string | null;
      created_at: string;
      updated_at: string;
      scheduled_at: string | null;
      verify_code: string | null;
      verify_attempts: number;
    }>(
      db,
      `SELECT id, project_id, status, platform, title, generated_at, published_at, platform_url, created_at, updated_at,
              scheduled_at, verify_code, verify_attempts FROM publications
       WHERE updated_at >= ? AND (? IS NULL OR project_id = ?) ORDER BY COALESCE(published_at, updated_at) DESC LIMIT 2000`,
      since,
      pid,
      pid,
    ),
    all<{
      id: number;
      project_id: number;
      category: string;
      severity: string;
      status: string;
      occurrence_count: number;
      first_seen_at: string;
      last_seen_at: string;
    }>(
      db,
      `SELECT id, project_id, category, severity, status, occurrence_count, first_seen_at, last_seen_at FROM incidents
       WHERE project_id IS NOT NULL AND last_seen_at >= ? AND (? IS NULL OR project_id = ?)`,
      since,
      pid,
      pid,
    ),
  ]);
  const group = <T extends { project_id: number }>(rows: T[]) => {
    const m = new Map<number, T[]>();
    for (const r of rows) m.set(r.project_id, [...(m.get(r.project_id) ?? []), r]);
    return m;
  };
  const runsBy = group(runs);
  const pubsBy = group(pubs);
  const incBy = group(incidents);
  const srcBy = group(sources);
  return projects
    .filter((p) => pid === null || p.id === pid)
    .map((p) => {
      const srcs = (srcBy.get(p.id) ?? []).filter((s) => bool(s.is_enabled));
      return {
        project: p,
        sources: srcs,
        schedule: scheduleOf(p),
        usesGithub: srcs.some((s) => s.source_type === 'github_actions' || s.source_type === 'github_commits'),
        hasHeartbeatSource: srcs.some((s) => s.source_type === 'heartbeat'),
        runs: (runsBy.get(p.id) ?? []).map((r) => ({
          id: r.id,
          status: r.status,
          startedAt: r.started_at,
          completedAt: r.completed_at,
          durationSeconds: r.duration_seconds,
          workflowName: r.workflow_name,
          sourceType: r.source_type,
          activeSeconds: typeof r.active_seconds === 'number' ? r.active_seconds : null,
          summary: summaryOf(r.run_summary),
        })),
        publications: (pubsBy.get(p.id) ?? []).map((x) => ({
          id: x.id,
          status: x.status,
          platform: x.platform,
          title: x.title,
          generatedAt: x.generated_at,
          publishedAt: x.published_at,
          platformUrl: x.platform_url,
          createdAt: x.created_at,
          updatedAt: x.updated_at,
          scheduledAt: x.scheduled_at,
          verifyCode: x.verify_code,
          verifyAttempts: x.verify_attempts,
        })),
        incidents: incBy.get(p.id) ?? [],
      };
    });
}
