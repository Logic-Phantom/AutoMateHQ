import { describe, expect, it } from 'vitest';
import { createHarness } from '../helpers/harness';
import { upsertRunStmt, type RunUpsert } from '../../worker/src/services/runs';
import { DEFAULT_DURATION_SPIKE_RULE, durationSpike } from '../../shared/anomaly-rules';

describe('실행 기록 쓰기량', () => {
  it('바뀐 것이 없으면 다시 쓰지 않고, 상태가 바뀌면 쓴다', async () => {
    const h = await createHarness();
    await h.login();
    const res = await h.request('POST', '/api/projects', { projectKey: 'demo-runs', name: '실행 기록', monitoringMode: 'manual' });
    const projectId = ((await res.json()) as { data: { id: number } }).data.id;
    const base: RunUpsert = { projectId, sourceId: null, sourceType: 'github_actions', externalRunId: '1', workflowName: 'daily', status: 'running', startedAt: '2026-12-22T22:05:00Z', completedAt: null, commitSha: 'a' };
    const db = h.env.DB as unknown as Parameters<typeof upsertRunStmt>[0];
    const changes = async (r: RunUpsert, at: string) => ((await upsertRunStmt(db, r, new Date(at)).run()) as { meta: { changes: number } }).meta.changes;
    expect(await changes(base, '2026-12-22T22:06:00Z')).toBe(1);
    expect(await changes(base, '2026-12-22T22:16:00Z')).toBe(0);
    const done = { ...base, status: 'success', completedAt: '2026-12-22T22:07:00Z' };
    expect(await changes(done, '2026-12-22T22:26:00Z')).toBe(1);
    expect(await changes(done, '2026-12-22T22:36:00Z')).toBe(0);
    expect(h.db.raw.prepare(`SELECT status, duration_seconds AS d FROM runs`).get()).toMatchObject({ status: 'success', d: 120 });
  });
});

describe('짧은 작업의 실행 시간', () => {
  it('3분짜리 정상 작업은 급증이 아니고, 5분 넘게 늘면 급증이다(2026-12-23 IssueFlow)', () => {
    const prior = [46, 47, 65, 56, 38, 74, 42, 39, 63, 50];
    expect(DEFAULT_DURATION_SPIKE_RULE.minDeltaSeconds).toBe(300);
    expect(durationSpike(prior, 197)!.hit).toBe(false);
    expect(durationSpike(prior, 400)!.hit).toBe(true);
  });
});
