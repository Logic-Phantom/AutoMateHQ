import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { getSetting } from '../../worker/src/repositories/common';
import { upsertSingletonIntegration } from '../../worker/src/repositories/integrations';
import { runScheduledTick } from '../../worker/src/scheduler';
import { QueryBudget } from '../../worker/src/services/agent/budget';
import { syncGithubProjects } from '../../worker/src/services/github/service';
import { signHeartbeat } from '../../worker/src/services/heartbeat/service';
import { collectCursorKey, type CollectCursor } from '../../worker/src/services/publications/collector';
import { verifyPublications, VERIFY_MAX_ATTEMPTS } from '../../worker/src/services/publications/verify';
import { opsReportSection } from '../../worker/src/services/ops/summary';
import { publicationLine } from '../../worker/src/services/reporting/report';
import { body, createHarness, json, mockFetch, type MockCall } from '../helpers/harness';

const NOW = new Date('2026-12-29T03:00:00Z'); // 12:00 KST
const BLOB = 'https://logs.blob.example.test/job';
const VIDEO = 'https://youtube.com/shorts/F5R2PGLdcpU';
const job = (over: object = {}) => ({
  id: '20261228-03',
  date: '2026-12-28',
  status: 'SENT_TO_TIKTOK',
  delivery: 'buffer',
  post_at: '12월 29일 07:30',
  metadata: { video_title: '데뷔 준비' },
  created_at: '2026-12-28T17:24:46+09:00',
  updated_at: '2026-12-28T17:45:02+09:00',
  ...over,
});
const opsLog = (url = VIDEO, at = '2026-12-29T07:02:49+09:00') =>
  `2026-12-28T22:02:49.1Z OPS_SUMMARY_JSON=${JSON.stringify({ schema: 1, generated_at_kst: at, job: { id: '20261229-063149', status: 'success', mode: 'production', upload_enabled: true }, upload: { url, privacy_status: 'public', publish_at: null } })}\n`;

interface World {
  file: { status: number; body: string; etag: string | null };
  log: string;
  runId: number;
  oembed: () => Response;
}
async function setup(repo: string, over: Partial<World> = {}, opts: { env?: object; connect?: boolean } = {}) {
  const w: World = {
    file: { status: 200, body: JSON.stringify([job()]), etag: '"v1"' },
    log: '',
    runId: 501,
    oembed: () => json({ type: 'video', title: '바다의 문', author_name: '기묘한기록' }),
    ...over,
  };
  const mock = mockFetch((call: MockCall) => {
    if (call.url.includes('/contents/')) {
      if (w.file.etag && call.headers['if-none-match'] === w.file.etag) return new Response(null, { status: 304 });
      return new Response(w.file.status === 200 ? w.file.body : '{"message":"no"}', { status: w.file.status, headers: w.file.etag ? { ETag: w.file.etag } : {} });
    }
    if (call.url.startsWith(BLOB)) return new Response(w.log);
    if (call.url.endsWith('/logs')) return new Response(null, { status: 302, headers: { Location: BLOB } });
    if (call.url.includes('/jobs?')) return json({ jobs: [{ id: 77, name: 'run' }] });
    if (call.url.includes('/runs?'))
      return json({
        workflow_runs: [
          { id: w.runId, name: 'daily', event: 'schedule', status: 'completed', conclusion: 'success', head_branch: 'main', head_sha: 'a', html_url: 'https://github.com/x', run_attempt: 1, run_started_at: '2026-12-28T22:00:00Z', created_at: '2026-12-28T22:00:00Z', updated_at: '2026-12-28T22:03:00Z', workflow_id: 1 },
        ],
      });
    if (call.url.startsWith('https://www.youtube.com/oembed?')) return w.oembed();
    throw new Error(`예상하지 못한 호출 ${call.url}`);
  });
  const h = await createHarness({ now: NOW, fetch: mock.fn, env: opts.env });
  await h.login();
  const res = await h.request('POST', '/api/projects', { projectKey: 'content', name: '콘텐츠', category: 'tiktok', repoOwner: 'Logic-Phantom', repoName: repo, workflowFile: 'daily.yml' });
  const id = (await body(res)).data.id as number;
  if (opts.connect !== false)
    await upsertSingletonIntegration(h.env, h.env.DB, 'github', { displayName: 'GitHub', status: 'connected', credentials: { token: 'github_pat_test' } }, NOW);
  const sync = () => syncGithubProjects(h.env, h.env.DB, h.deps, { maxProjects: 3 });
  const rows = () => h.db.raw.prepare(`SELECT * FROM publications ORDER BY id`).all() as Record<string, unknown>[];
  const cursor = () => getSetting<CollectCursor>(h.env.DB, collectCursorKey(id), { etag: null, day: null, code: null });
  const later = (hours: number) => (h.clock.now = new Date(h.clock.now.getTime() + hours * 3600_000));
  const verify = () => verifyPublications(h.env, h.env.DB, h.deps);
  return { h, w, mock, id, sync, rows, cursor, later, verify };
}

describe('저장소 파일에서 게시 기록 수집', () => {
  it('예약으로 읽고, 바뀌지 않으면 다시 받거나 쓰지 않는다', async () => {
    const t = await setup('ImJR');
    expect(await t.sync()).toMatchObject({ synced: 1, errors: 0 });
    expect(t.rows()).toMatchObject([
      { platform: 'tiktok', content_key: '20261228-03', title: '데뷔 준비', status: 'scheduled', scheduled_at: '2026-12-28T22:30:00.000Z', published_at: null, verification_status: 'unverified', source: 'repo_state', updated_at: '2026-12-28T08:45:02.000Z' },
    ]);
    expect(await t.cursor()).toEqual({ etag: '"v1"', day: '2026-12-29', code: null });

    const setting = () => t.h.db.get<{ updated_at: string }>(`SELECT updated_at FROM settings WHERE key=?`, collectCursorKey(t.id)).updated_at;
    const before = setting();
    t.later(1);
    await t.sync();
    const call = t.mock.calls.filter((c) => c.url.includes('/contents/')).at(-1)!;
    expect(call.headers['if-none-match']).toBe('"v1"');
    expect(call.url).toBe('https://api.github.com/repos/Logic-Phantom/ImJR/contents/animal_video_jobs.json?ref=state');
    expect(setting()).toBe(before);
  });

  it('파일이 바뀌어도 내용이 같은 글은 쓰지 않고, 게시되면 게시로 바꾼다', async () => {
    const t = await setup('ImJR');
    await t.sync();
    const same = JSON.stringify(t.rows());
    t.w.file = { status: 200, body: JSON.stringify([job({ prompt_ko: '바뀐 본문' })]), etag: '"v2"' };
    await t.sync();
    expect(JSON.stringify(t.rows())).toBe(same);
    t.w.file = { status: 200, body: JSON.stringify([job({ status: 'POSTED', updated_at: '2026-12-29T11:30:00+09:00', post_url: 'https://www.tiktok.com/@a/video/1' })]), etag: '"v3"' };
    await t.sync();
    expect(t.rows()).toMatchObject([{ status: 'published', published_at: '2026-12-28T22:30:00.000Z', verification_status: 'heartbeat_reported', platform_url: 'https://www.tiktok.com/@a/video/1' }]);
  });

  it('날짜가 바뀌면 바뀌지 않은 파일도 다시 읽어 새로 들어온 예약을 보여 준다', async () => {
    const post = (date: string) => ({ date, status: 'SCHEDULED', title: date, marked_at: '2026-12-20T00:00:00+09:00' });
    const t = await setup('haru-discovery', { file: { status: 200, body: JSON.stringify([post('2027-01-05'), post('2027-01-06')]), etag: '"h"' } });
    await t.sync();
    expect(t.rows().map((r) => r.content_key)).toEqual(['2027-01-05']);
    t.later(24);
    await t.sync();
    expect(t.rows().map((r) => r.content_key)).toEqual(['2027-01-05', '2027-01-06']);
  });

  it('읽지 못해도 동기화·연동 상태와 기존 기록은 그대로이고, 이유만 남는다', async () => {
    const t = await setup('ImJR');
    await t.sync();
    for (const [file, code] of [
      [{ status: 404, body: '', etag: null }, 'NOT_FOUND'],
      [{ status: 403, body: '', etag: null }, 'PERMISSION_DENIED'],
      [{ status: 502, body: '', etag: null }, 'UPSTREAM_ERROR'],
      [{ status: 200, body: '{"jobs":[]}', etag: '"bad"' }, 'INVALID_FORMAT'],
      [{ status: 200, body: `[${' '.repeat(1_500_001)}]`, etag: '"big"' }, 'VALIDATION_FAILED'],
    ] as const) {
      t.w.file = file;
      expect(await t.sync(), code).toMatchObject({ synced: 1, errors: 0 });
      expect((await t.cursor()).code).toBe(code);
    }
    expect(t.rows()).toHaveLength(1);
    expect(t.h.db.get<{ s: string }>(`SELECT status AS s FROM integrations WHERE provider='github'`).s).toBe('connected');
    expect(t.h.db.get<{ e: string | null }>(`SELECT last_sync_error_code AS e FROM projects WHERE id=?`, t.id).e).toBeNull();
    const detail = (await body(await t.h.request('GET', `/api/projects/${t.id}`))).data;
    expect(detail.publicationTracking).toEqual({ platform: 'tiktok', origin: 'repo_state', checkedDay: '2026-12-29', errorCode: 'VALIDATION_FAILED' });
    expect(detail.publications).toHaveLength(1);
    t.w.file = { status: 200, body: JSON.stringify([job()]), etag: '"ok"' };
    await t.sync();
    expect((await t.cursor()).code).toBeNull();
  });

  it('추적 대상이 아닌 저장소와 샘플 모드에서는 파일을 읽지 않는다', async () => {
    const other = await setup('TechLog');
    await other.sync();
    expect(other.mock.calls.some((c) => c.url.includes('/contents/'))).toBe(false);
    expect((await body(await other.h.request('GET', `/api/projects/${other.id}`))).data.publicationTracking).toBeNull();
    const demo = await setup('ImJR', {}, { env: { APP_MODE: 'demo' } });
    await demo.sync();
    expect(await demo.verify()).toEqual({ checked: 0, verified: 0 });
    expect(demo.mock.calls).toHaveLength(0);
  });
});

describe('실행 로그에서 게시 결과 수집', () => {
  it('요약을 읽으려고 받은 로그를 함께 쓰므로 호출이 늘지 않고, 예비 실행이 같은 글을 다시 적어도 한 건이다', async () => {
    const t = await setup('StrangeRecords', { log: opsLog() });
    await t.sync();
    expect(t.mock.calls.map((c) => c.url.replace(/^https:\/\/[^/]+/, '').split('?')[0]!.split('/').at(-1))).toEqual(['runs', 'jobs', 'logs', 'job']);
    expect(t.rows()).toMatchObject([{ platform: 'youtube', content_key: '20261229-063149', status: 'published', published_at: '2026-12-28T22:02:49.000Z', source: 'run_log', run_ref: '501:1', platform_url: VIDEO }]);
    const first = JSON.stringify(t.rows());
    t.w.runId = 502;
    t.w.log = opsLog(VIDEO, '2026-12-29T11:53:59+09:00');
    await t.sync();
    expect(JSON.stringify(t.rows())).toBe(first);
  });

  it('게시 기록을 저장하지 못해도 실행 요약은 기록한다', async () => {
    const t = await setup('StrangeRecords', { log: opsLog() });
    t.h.db.raw.exec('ALTER TABLE publications RENAME TO publications_gone');
    expect(await t.sync()).toMatchObject({ synced: 1, errors: 0 });
    expect(t.h.db.get<{ m: string }>(`SELECT json_extract(metrics_json,'$.runSummary.state') AS m FROM runs`).m).toBe('missing');
  });
});

describe('YouTube 실제 게시 확인', () => {
  it('영상이 보이면 확인으로 바꾸고 다시 조회하지 않는다', async () => {
    const t = await setup('StrangeRecords', { log: opsLog() });
    await t.sync();
    expect(await t.verify()).toEqual({ checked: 1, verified: 1 });
    expect(t.rows()).toMatchObject([
      { status: 'published', verification_status: 'official_api_verified', verified_at: NOW.toISOString(), verify_account: '기묘한기록', title: '바다의 문', verify_code: null, updated_at: '2026-12-28T22:02:49.000Z' },
    ]);
    const call = t.mock.calls.at(-1)!;
    expect(call.url).toBe('https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DF5R2PGLdcpU');
    expect(call.headers.authorization).toBeUndefined();
    t.later(10);
    expect(await t.verify()).toEqual({ checked: 0, verified: 0 });
  });

  it('안 보이거나 조회에 실패하면 이유만 남기고, 게시 실패로 바꾸거나 다시 올리지 않는다', async () => {
    const cases: [() => Response, string][] = [
      [() => new Response('Not Found', { status: 404 }), 'NOT_FOUND'],
      [() => new Response('', { status: 401 }), 'NOT_PUBLIC'],
      [() => new Response('', { status: 429 }), 'CHECK_FAILED'],
      [() => new Response('', { status: 500 }), 'CHECK_FAILED'],
      [() => new Response('<html>동의</html>', { status: 200 }), 'CHECK_FAILED'],
      [() => json({ ok: true }), 'CHECK_FAILED'],
      [() => { throw new Error('network'); }, 'CHECK_FAILED'],
    ];
    for (const [oembed, code] of cases) {
      const t = await setup('StrangeRecords', { log: opsLog(), oembed });
      await t.sync();
      expect(await t.verify()).toEqual({ checked: 1, verified: 0 });
      expect(t.rows()[0], code).toMatchObject({ status: 'published', verification_status: 'heartbeat_reported', verify_code: code, verify_attempts: 1, error_code: null });
      expect(t.h.db.count('incidents')).toBe(0);
      expect(t.mock.calls.every((c) => c.method === 'GET')).toBe(true);
    }
  });

  it('간격을 두고 정해진 횟수까지만 다시 본다', async () => {
    const t = await setup('StrangeRecords', { log: opsLog(), oembed: () => new Response('', { status: 404 }) });
    await t.sync();
    let checked = 0;
    for (let i = 0; i < 72; i++) {
      checked += (await t.verify()).checked;
      t.later(1);
    }
    expect(checked).toBe(VERIFY_MAX_ATTEMPTS);
  });
});

describe('기존 기능과 함께', () => {
  async function heartbeat() {
    const h = await createHarness({ now: NOW });
    await h.login();
    const id = (await body(await h.request('POST', '/api/projects', { projectKey: 'ext', name: '외부', monitoringMode: 'heartbeat' }))).data.id as number;
    const secret = (await body(await h.request('POST', `/api/projects/${id}/heartbeat-secret/rotate`, {}))).data.secret as string;
    const send = async (publication: object, runId = 'r1') => {
      h.clock.now = new Date(h.clock.now.getTime() + 1000);
      const raw = JSON.stringify({ projectKey: 'ext', runId, status: 'running', publication: { platform: 'threads', contentKey: 'k', ...publication } });
      const ts = Math.floor(h.clock.now.getTime() / 1000);
      const res = await h.app.request('https://hq.example.test/api/publications/events', { method: 'POST', body: raw, headers: { 'Content-Type': 'application/json', 'X-HQ-Project': 'ext', 'X-HQ-Timestamp': String(ts), 'X-HQ-Signature': await signHeartbeat(secret, ts, raw) } }, h.env);
      expect(res.status).toBeLessThan(300);
    };
    const row = () => h.db.get(`SELECT * FROM publications`);
    return { h, send, row };
  }

  it('Heartbeat로 온 예약·게시·늦은 보고를 순서대로 처리한다', async () => {
    const t = await heartbeat();
    await t.send({ status: 'scheduled', scheduledAt: '2026-12-29T12:30:00+09:00' });
    expect(t.row()).toMatchObject({ status: 'scheduled', scheduled_at: '2026-12-29T03:30:00.000Z', published_at: null, source: 'heartbeat', run_ref: 'r1' });
    await t.send({ status: 'published', platformUrl: 'https://www.threads.com/x' });
    await t.send({ status: 'uploading' });
    await t.send({ status: 'failed', errorCode: 'LATE' });
    expect(t.row()).toMatchObject({ status: 'published', verification_status: 'heartbeat_reported', error_code: null });
    expect(t.h.db.count('publications')).toBe(1);
  });

  it('게시를 미리 알려도 완료로 치지 않는다', async () => {
    const t = await heartbeat();
    await t.send({ status: 'published', publishedAt: '2026-12-30T07:00:00+09:00' });
    expect(t.row()).toMatchObject({ status: 'scheduled', published_at: null });
  });

  it('개요·랭·아침 보고서가 같은 기준으로 센다', async () => {
    const t = await setup('ImJR', {}, { env: { RANG_LINK_SECRET: 'link-secret' } });
    await t.sync();
    const card = async () => (await body(await t.h.request('GET', '/api/ops/summary'))).data.automations[0];
    expect((await card()).publications).toMatchObject([{ state: 'awaiting', title: '데뷔 준비', at: '2026-12-28T22:30:00.000Z' }]);
    const rang = async () => (await body(await t.h.request('GET', '/api/v1/rang/snapshot', undefined, { 'x-rang-link': 'link-secret' }))).data;
    const before = await rang();
    expect(Object.keys(before).sort()).toEqual(['expiringTokens', 'generatedAt', 'openIncidents', 'projects', 'publications', 'recentPublications']);
    expect(before.recentPublications).toEqual([]); // 예약은 최근 게시가 아니다
    expect(before.publications).toMatchObject({ last24h: { published: 0, unconfirmed: 1 }, failed7d: 0, needsCheck: [{ project: '콘텐츠', state: '게시 확인 대기' }] });
    expect((await opsReportSection(t.h.env, t.h.env.DB, t.h.clock.now)).publications).toMatchObject({ published: 0, unconfirmed: 1 });

    t.w.file = { status: 200, body: JSON.stringify([job({ status: 'POSTED', updated_at: '2026-12-29T11:30:00+09:00' })]), etag: '"v2"' };
    await t.sync();
    expect((await card()).publications).toMatchObject([{ state: 'reported' }]);
    const after = await rang();
    expect(after.recentPublications).toMatchObject([{ channel: 'tiktok', title: '데뷔 준비', status: 'published', at: '2026-12-28T22:30:00.000Z' }]);
    expect(after.publications).toMatchObject({ last24h: { published: 1, verified: 0, unconfirmed: 0 }, needsCheck: [] });
  });

  it('확인할 방법이 없는 글은 확인 전과 따로 세고 랭의 확인 목록에 넣지 않는다', async () => {
    const past = [{ date: '2026-12-29', status: 'SCHEDULED', title: '지난 글', marked_at: '2026-12-26T13:40:00+09:00' }];
    const t = await setup('haru-discovery', { file: { status: 200, body: JSON.stringify(past), etag: '"h"' } }, { env: { RANG_LINK_SECRET: 'link-secret' } });
    await t.sync();
    expect((await body(await t.h.request('GET', '/api/ops/summary'))).data.automations[0].publications).toMatchObject([{ state: 'unknown', title: '지난 글' }]);
    const rang = (await body(await t.h.request('GET', '/api/v1/rang/snapshot', undefined, { 'x-rang-link': 'link-secret' }))).data;
    expect(rang.publications).toMatchObject({ last24h: { published: 0, unconfirmed: 0, uncheckable: 1 }, needsCheck: [] });
    const ops = await opsReportSection(t.h.env, t.h.env.DB, t.h.clock.now);
    expect(ops.publications).toMatchObject({ unconfirmed: 0, uncheckable: 1, attention: [{ title: '지난 글', state: 'unknown' }] });
    expect(publicationLine(ops)).toBeNull(); // 카톡에는 살펴볼 것이 있을 때만 줄을 만든다
  });

  it('게시를 추적하지 않는 자동화에는 게시 칸을 만들지 않는다', async () => {
    const t = await setup('FixedCost');
    expect((await body(await t.h.request('GET', '/api/ops/summary'))).data.automations[0].publications).toBeNull();
  });

  it('보류한 글이 앞선 게시 실패를 가리지 않고, 다시 예약되면 풀린다', async () => {
    const failed = job({ id: 'a', status: 'READY', tiktok_sent: 'FAILED', error_code: 'post_failed', updated_at: '2026-12-29T09:00:00+09:00' });
    const held = job({ id: 'b', status: 'REJECTED', error_code: 'quality_hold', updated_at: '2026-12-29T10:00:00+09:00' });
    const t = await setup('ImJR', { file: { status: 200, body: JSON.stringify([failed, held]), etag: '"1"' } });
    const status = async () => {
      await runScheduledTick(t.h.env, t.h.deps, t.h.clock.now.getTime());
      return t.h.db.get<{ s: string }>(`SELECT last_status AS s FROM projects`).s;
    };
    expect(await status()).toBe('FAILED');
    t.w.file = { status: 200, body: JSON.stringify([job({ id: 'a', post_at: '12월 30일 07:30', updated_at: '2026-12-29T11:00:00+09:00' }), held]), etag: '"2"' };
    t.later(1);
    expect(await status()).not.toBe('FAILED');
  });

  it('수집·확인을 더해도 예약 처리 한 번이 D1 쿼리 50개 안에 든다', async () => {
    const t = await setup('ImJR');
    // 운영과 같은 15개 규모. 게시를 추적하는 저장소가 한 회차에 몰리도록 앞에 붙여 둔다
    const repos = ['haru-discovery', 'FactBokAI', 'IssueFlow-', 'StrangeRecords', ...Array.from({ length: 10 }, (_, i) => `Repo${i}`)];
    for (const [i, repo] of repos.entries())
      await t.h.request('POST', '/api/projects', { projectKey: `p${i}`, name: repo, repoOwner: 'Logic-Phantom', repoName: repo, workflowFile: 'daily.yml' });
    t.w.log = opsLog();
    const tick = async (at: Date) => {
      t.h.clock.now = at;
      const tag = at.toISOString();
      // 매번 새 실행이 있고 파일도 바뀐, 가장 바쁜 경우
      t.w.runId++;
      t.w.file = { status: 200, body: JSON.stringify([job({ updated_at: tag, error_code: tag })]), etag: `"${tag}"` };
      const budget = new QueryBudget(Number.POSITIVE_INFINITY);
      const from = t.mock.calls.length;
      const out = await runScheduledTick({ ...t.h.env, DB: budget.wrap(t.h.env.DB) }, t.h.deps, at.getTime());
      expect(JSON.stringify(out)).not.toContain('"error"');
      const calls = t.mock.calls.slice(from);
      return { queries: budget.used, calls: calls.length, files: calls.filter((c) => c.url.includes('/contents/')).length };
    };
    // 그날의 보고서 생성이 겹치는 첫 회차는 따로 본다(아래). 이상 징후(:20·:50)와 건강 점수(:30)가 도는 회차까지 두 바퀴 잰다
    await tick(new Date('2026-12-29T03:50:00Z'));
    let files = 0;
    for (let i = 0; i < 12; i++) {
      const at = new Date(Date.UTC(2026, 11, 29, 4, i * 10));
      const r = await tick(at);
      files += r.files;
      expect(r.queries, `${at.toISOString()} 쿼리`).toBeLessThanOrEqual(50);
      expect(r.calls, `${at.toISOString()} 외부 호출`).toBeLessThanOrEqual(50);
    }
    expect(files).toBeGreaterThan(0);
    // 쿼리가 원래 많은 아침 보고서 회차에는 게시 기록을 읽지 않는다
    expect((await tick(new Date('2026-12-29T23:00:00Z'))).files).toBe(0);
  });
});

describe('migration 0004', () => {
  it('이전 버전의 기록을 그대로 두고 열만 더한다', () => {
    const dir = join(process.cwd(), 'worker', 'migrations');
    const db = new DatabaseSync(':memory:');
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    const at = files.findIndex((f) => f.startsWith('0004_'));
    for (const f of files.slice(0, at)) db.exec(readFileSync(join(dir, f), 'utf8'));
    db.exec(`INSERT INTO projects (project_key, name, created_at, updated_at) VALUES ('p','p','2026-12-01','2026-12-01')`);
    db.exec(`INSERT INTO publications (project_id, platform, content_key, title, status, created_at, updated_at) VALUES (1,'youtube','k','제목','published','2026-12-01','2026-12-01')`);
    const before = db.prepare(`SELECT * FROM publications`).get() as object;
    db.exec(readFileSync(join(dir, files[at]!), 'utf8'));
    const after = db.prepare(`SELECT * FROM publications`).get() as object;
    expect(after).toMatchObject(before);
    expect(after).toMatchObject({ scheduled_at: null, verified_at: null, verify_attempts: 0, source: 'heartbeat', run_ref: null });
    // 배포 전 Worker가 쓰던 INSERT도 그대로 된다
    db.exec(`INSERT INTO publications (project_id, platform, content_key, status, created_at, updated_at) VALUES (1,'other','k2','planned','2026-12-01','2026-12-01')`);
  });
});
