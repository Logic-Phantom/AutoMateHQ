import { describe, expect, it } from 'vitest';
import { parseRunSummaryLog, runSummaryFlags, sameModel, type RunSummaryV1 } from '../../shared/run-summary';
import { upsertSingletonIntegration } from '../../worker/src/repositories/integrations';
import { syncGithubProjects } from '../../worker/src/services/github/service';
import { body, createHarness, json, mockFetch } from '../helpers/harness';

const NOW = new Date('2026-12-24T00:00:00Z'); // 09:00 KST
const BLOB = 'https://logs.blob.example.test/job?sig=secret';
const summary = (over: Partial<RunSummaryV1> = {}): RunSummaryV1 => ({
  schema_version: 1,
  repo: 'haru-discovery',
  workflow: 'daily-facebook',
  run_at_kst: '2026-12-24T07:00:36+09:00',
  status: 'PASS',
  model_requested: 'gemini-3.8-flash',
  model_actual: 'gemini-3.8-flash',
  fallback_used: false,
  analytics_status: 'ok',
  error_code: null,
  ...over,
});
const line = (s: unknown) => `2026-12-23T22:00:36.1557620Z RUN_SUMMARY_JSON=${JSON.stringify(s)}\n`;

describe('실행 요약 읽기', () => {
  it('마지막 줄을 쓰고, 스크립트 원문이나 다른 글 속의 표시는 무시한다', () => {
    const log = `\uFEFF2026-12-23T21:59:00.0000000Z start\n${line(summary({ status: 'FAIL' }))}${line(summary())}2026-12-23T22:01:00.0Z   echo RUN_SUMMARY_JSON={"status":"FAIL"}\n끝`;
    expect(parseRunSummaryLog(log, 'haru-discovery')).toEqual({ state: 'ok', data: summary() });
    expect(parseRunSummaryLog('2026-12-23T22:01:00.0Z 끝\n', 'haru-discovery')).toEqual({ state: 'missing' });
    expect(parseRunSummaryLog('', 'haru-discovery')).toEqual({ state: 'missing' });
  });

  it('형식이 다르면 고쳐 읽지 않는다', () => {
    const bad: unknown[] = [
      { ...summary(), schema_version: 2 },
      { ...summary(), views: 1234 },
      { ...summary(), repo: 'other' },
      { ...summary(), status: 'OK' },
      { ...summary(), model_actual: '<script>' },
      { ...summary(), error_code: 'token 123' },
      { ...summary(), run_at_kst: '2026-12-24T07:00:36Z' },
      { ...summary(), fallback_used: 'false' },
      [],
      null,
    ];
    for (const b of bad) expect(parseRunSummaryLog(line(b), 'haru-discovery'), JSON.stringify(b)).toEqual({ state: 'invalid' });
    expect(parseRunSummaryLog('2026-12-23T22:00:36.1Z RUN_SUMMARY_JSON={"a":', 'haru-discovery')).toEqual({ state: 'invalid' });
  });

  it('대체 모델, 조용한 모델 교체, 성과 수집 이상을 구분한다', () => {
    const flags = (o: Partial<RunSummaryV1>) => runSummaryFlags(summary(o)).map((f) => f.flag);
    expect(flags({})).toEqual([]);
    expect(flags({ model_actual: 'gemini-3.8-flash-001' })).toEqual([]);
    expect(flags({ model_actual: 'gemini-3.8-flash-lite' })).toEqual(['model_replaced']);
    expect(flags({ model_actual: 'gemini-3.5-flash-lite', fallback_used: true })).toEqual(['fallback']);
    expect(flags({ model_actual: null, fallback_used: true, analytics_status: 'no_scope' })).toEqual(['fallback', 'analytics']);
    expect(flags({ model_requested: null, model_actual: null, analytics_status: 'api_disabled' })).toEqual(['analytics']);
    expect(flags({ analytics_status: 'none' })).toEqual([]);
    expect(sameModel('gemini-3.8-flash', 'gemini-3.8-flash-preview-09-2026')).toBe(true);
  });
});

type Reply = () => Response;
async function setup(opts: { log?: Reply; blob?: (range?: string) => Response; repo?: string; attempt?: () => number } = {}) {
  const repo = opts.repo ?? 'haru-discovery';
  const mock = mockFetch((call) => {
    if (call.url.startsWith(BLOB)) return opts.blob?.(call.headers.range) ?? new Response(line(summary()));
    if (call.url.endsWith('/logs')) return opts.log?.() ?? new Response(null, { status: 302, headers: { Location: BLOB } });
    if (call.url.includes('/jobs?')) return json({ jobs: [{ id: 77, name: 'run' }] });
    if (call.url.includes('/runs?'))
      return json({
        workflow_runs: [
          { id: 501, name: 'daily', event: 'schedule', status: 'completed', conclusion: 'success', head_branch: 'main', head_sha: 'a', html_url: 'https://github.com/x', run_attempt: opts.attempt?.() ?? 1, run_started_at: '2026-12-23T22:00:00Z', created_at: '2026-12-23T22:00:00Z', updated_at: '2026-12-23T22:01:00Z', workflow_id: 1 },
        ],
      });
    throw new Error(`예상하지 못한 호출 ${call.url}`);
  });
  const h = await createHarness({ now: NOW, fetch: mock.fn });
  await h.login();
  await h.request('POST', '/api/projects', { projectKey: 'haru', name: '하루발견', repoOwner: 'Logic-Phantom', repoName: repo, workflowFile: 'daily.yml' });
  await upsertSingletonIntegration(h.env, h.env.DB, 'github', { displayName: 'GitHub', status: 'connected', credentials: { token: 'github_pat_test' } }, NOW);
  const sync = () => syncGithubProjects(h.env, h.env.DB, h.deps, { maxProjects: 3 });
  const stored = () => JSON.parse(h.db.get<{ m: string }>(`SELECT metrics_json AS m FROM runs WHERE external_run_id='501'`).m).runSummary;
  const card = async () => (await body(await h.request('GET', '/api/ops/summary'))).data.automations[0];
  return { h, mock, sync, stored, card };
}

describe('동기화와 대시보드', () => {
  it('실행마다 한 번만 읽고, 로그 저장소에는 토큰을 보내지 않는다', async () => {
    const t = await setup();
    expect(await t.sync()).toMatchObject({ synced: 1, errors: 0 });
    expect(t.stored()).toEqual({ attempt: 1, state: 'ok', data: summary() });
    const blob = t.mock.calls.find((c) => c.url.startsWith(BLOB))!;
    expect(blob.headers.authorization).toBeUndefined();
    const before = t.mock.calls.length;
    await t.sync();
    // 실행 목록과 게시 기록 파일만. 작업 목록·로그는 다시 받지 않는다
    expect(t.mock.calls.slice(before).map((c) => new URL(c.url).pathname)).toEqual([
      expect.stringMatching(/\/runs$/),
      '/repos/Logic-Phantom/haru-discovery/contents/history.json',
    ]);
    expect(t.stored().state).toBe('ok'); // 같은 실행을 다시 동기화해도 지워지지 않는다
    expect(await t.card()).toMatchObject({ state: 'ok', runsToday: 1, flags: [], latest: { status: 'PASS' } });
  });

  it('재실행하면 새 요약을 읽을 때까지 이전 결과를 보여 주지 않는다', async () => {
    let attempt = 1;
    let fail = false;
    const t = await setup({ attempt: () => attempt, log: () => (fail ? new Response('{}', { status: 502 }) : new Response(null, { status: 302, headers: { Location: BLOB } })) });
    await t.sync();
    attempt = 2;
    fail = true;
    await t.sync();
    expect(await t.card()).toMatchObject({ state: 'pending', latest: null });
    fail = false;
    await t.sync();
    expect(t.stored()).toMatchObject({ attempt: 2, state: 'ok' });
  });

  it('큰 로그는 끝부분만 받는다', async () => {
    const big = 'x'.repeat(400_000) + '\n' + line(summary());
    const t = await setup({
      blob: (range) => (range ? new Response(big.slice(Number(/\d+/.exec(range)![0])), { status: 206 }) : new Response(big, { headers: { 'Content-Length': String(big.length) } })),
    });
    await t.sync();
    expect(t.mock.calls.filter((c) => c.url.startsWith(BLOB)).map((c) => c.headers.range)).toEqual([undefined, `bytes=${big.length - 300_000}-`]);
    expect(t.stored().state).toBe('ok');
  });

  it('권한이 없거나 지워진 로그는 이유를 남기고 동기화와 연동 상태는 그대로 둔다', async () => {
    for (const status of [403, 404, 410]) {
      const t = await setup({ log: () => json({ message: 'no' }, status) });
      expect(await t.sync()).toMatchObject({ synced: 1, errors: 0 });
      expect(t.stored()).toEqual({ attempt: 1, state: 'unavailable' });
      expect(await t.card()).toMatchObject({ state: 'unavailable', latest: null });
      expect(t.h.db.get<{ s: string }>(`SELECT status AS s FROM integrations WHERE provider='github'`).s).toBe('connected');
    }
  });

  it('일시적인 오류는 기록하지 않고 다음에 다시 읽는다', async () => {
    let status = 500;
    const t = await setup({ blob: () => (status === 200 ? new Response(line(summary({ analytics_status: 'no_scope' }))) : new Response('', { status })) });
    expect(await t.sync()).toMatchObject({ synced: 1, errors: 0 });
    expect(t.stored()).toBeUndefined();
    expect(await t.card()).toMatchObject({ state: 'pending' });
    status = 200;
    await t.sync();
    expect((await t.card()).flags).toMatchObject([{ flag: 'analytics' }]);
  });

  it('요약을 남기지 않는 저장소의 로그는 읽지 않는다', async () => {
    const t = await setup({ repo: 'TechLog' });
    await t.sync();
    expect(t.mock.calls).toHaveLength(1);
    expect(await t.card()).toBeUndefined();
  });

  it('어제 실행은 오늘 결과로 세지 않는다', async () => {
    const t = await setup();
    await t.sync();
    t.h.clock.now = new Date('2026-12-24T15:30:00Z'); // 12-25 00:30 KST
    t.h.db.raw.exec(`UPDATE admin_sessions SET expires_at='2027-01-30T00:00:00Z'`);
    expect(await t.card()).toMatchObject({ state: 'no_run', runsToday: 0, latest: null });
  });
});
