import {
  parseRunSummaryLog,
  RUN_SUMMARY_REPOS,
  runSummaryFlags,
  type AutomationSummaryDto,
  type StoredRunSummary,
} from '../../../../shared/run-summary';
import { all, first, run, type Db } from '../../lib/db';
import { localDateString, localParts, zonedToUtc } from '../../lib/time';
import type { ProjectRow } from '../../repositories/projects';
import { collectFromLog } from '../publications/collector';
import { publicationSource } from '../publications/sources';
import { publicationsBetween } from '../publications/summary';
import { GithubApiError, type GithubClient } from './client';

/** 새 실행만 읽는다. 오래된 실행까지 거슬러 읽지 않는다. */
const LOOKBACK_HOURS = 48;

export const hasRunSummary = (repo: string | null) => (RUN_SUMMARY_REPOS as readonly (string | null)[]).includes(repo);

/**
 * 끝난 실행 1건의 로그에서 요약을 읽어 runs.metrics_json.runSummary에 둔다(호출 한도 때문에 동기화 1회에 1건).
 * 로그 원문은 저장하지 않는다. 일시적인 오류면 기록하지 않고 다음 동기화에서 다시 읽는다.
 */
export async function readNextRunSummary(db: Db, gh: GithubClient, p: ProjectRow, now: Date): Promise<string | null> {
  if (!p.repo_owner || !hasRunSummary(p.repo_name)) return null;
  const row = await first<{ id: number; external_run_id: string; run_attempt: number }>(
    db,
    `SELECT id, external_run_id, run_attempt FROM runs
     WHERE project_id=? AND started_at >= ? AND source_type='github_actions' AND status IN ('success','failure')
       AND COALESCE(json_extract(metrics_json,'$.runSummary.attempt'),0) < run_attempt
     ORDER BY started_at DESC LIMIT 1`,
    p.id,
    new Date(now.getTime() - LOOKBACK_HOURS * 3600_000).toISOString(),
  );
  if (!row) return null;
  let result: Omit<StoredRunSummary, 'attempt'>;
  try {
    const job = (await gh.listJobs(p.repo_owner, p.repo_name!, row.external_run_id)).at(-1);
    const log = job ? await gh.getJobLogTail(p.repo_owner, p.repo_name!, job.id) : '';
    result = parseRunSummaryLog(log, p.repo_name!);
    // 같은 로그에 게시 결과도 남기는 저장소가 있다. 여기서 실패해도 실행 요약은 그대로 기록한다
    if (log)
      await collectFromLog(db, p, log, `${row.external_run_id}:${row.run_attempt}`, now).catch(() =>
        console.warn('publication_log_failed', p.project_key),
      );
  } catch (err) {
    // 로그가 지워졌거나(404·410) 권한이 없으면 다시 읽어도 같다
    if (!(err instanceof GithubApiError) || ![403, 404, 410].includes(err.httpStatus ?? 0) || err.code === 'RATE_LIMITED')
      throw err;
    result = { state: 'unavailable' };
  }
  const stored: StoredRunSummary = { attempt: row.run_attempt, ...result };
  await run(
    db,
    `UPDATE runs SET metrics_json=json_set(metrics_json,'$.runSummary',json(?)) WHERE id=?`,
    JSON.stringify(stored),
    row.id,
  );
  return result.state;
}

/** 대시보드용: 저장소별 오늘(현지 날짜) 실행 요약. 하루에 여러 번 돌면 표시는 하루치를 모으고, 상태는 가장 최근 것을 쓴다. */
export async function automationSummaries(db: Db, now: Date, tz: string): Promise<AutomationSummaryDto[]> {
  const today = localDateString(now, tz);
  const lp = localParts(now, tz);
  const dayStart = zonedToUtc(lp.year, lp.month, lp.day, 0, 0, tz);
  const published = await publicationsBetween(db, now, dayStart, new Date(dayStart.getTime() + 86_400_000));
  const rows = await all<{
    project_id: number;
    name: string;
    repo_name: string;
    run_id: number | null;
    started_at: string | null;
    run_attempt: number | null;
    summary: string | null;
  }>(
    db,
    `SELECT p.id AS project_id, p.name, p.repo_name, r.id AS run_id, r.started_at, r.run_attempt,
            json_extract(r.metrics_json,'$.runSummary') AS summary
     FROM projects p LEFT JOIN runs r ON r.project_id=p.id AND r.started_at >= ? AND r.source_type='github_actions'
       AND r.status IN ('success','failure')
     WHERE p.deleted_at IS NULL AND p.is_active=1 AND p.repo_name IN (${RUN_SUMMARY_REPOS.map(() => '?').join(',')})
     ORDER BY p.id, r.started_at DESC`,
    new Date(now.getTime() - 24 * 3600_000).toISOString(),
    ...RUN_SUMMARY_REPOS,
  );
  const out = new Map<number, AutomationSummaryDto>();
  for (const r of rows) {
    const x =
      out.get(r.project_id) ??
      ({ projectId: r.project_id, name: r.name, repo: r.repo_name, state: 'no_run', runsToday: 0, latest: null, flags: [],
        publications: publicationSource(r.repo_name)
          ? published
              .filter((x) => x.projectId === r.project_id)
              .slice(0, 3)
              .map(({ id, title, state, reason, at, url }) => ({ id, title, state, reason, at, url }))
          : null,
      } as AutomationSummaryDto);
    out.set(r.project_id, x);
    if (r.run_id === null || !r.started_at || localDateString(new Date(r.started_at), tz) !== today) continue;
    x.runsToday++;
    const parsed = r.summary ? (JSON.parse(r.summary) as StoredRunSummary) : null;
    const stored = parsed && parsed.attempt >= (r.run_attempt ?? 1) ? parsed : null; // 재실행했으면 새 요약을 기다린다
    if (x.runsToday === 1) x.state = stored?.state ?? 'pending';
    if (stored?.state !== 'ok' || !stored.data) continue;
    x.latest ??= { ...stored.data, runId: r.run_id };
    for (const f of runSummaryFlags(stored.data))
      if (!x.flags.some((y) => y.flag === f.flag && y.detail === f.detail)) x.flags.push({ ...f, runId: r.run_id });
  }
  return [...out.values()];
}
