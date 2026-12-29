import { describe, expect, it } from 'vitest';
import { heartbeatSchema } from '../../shared/schemas';
import { publicationReason, publicationState, type PublicationLike } from '../../shared/publications';
import { isHeavyTick, SYNC_PROJECTS_PER_TICK } from '../../worker/src/scheduler';
import { detectAnomalies, PUBLICATION_GAP_HOURS, type DetectorInput, type DetectorPublication } from '../../worker/src/services/anomaly/detector';
import { computeHealth } from '../../worker/src/services/health/score';
import {
  imjrPostAt,
  parseFactbokRuns,
  parseHaruHistory,
  parseImjrJobs,
  parseIssueflowLog,
  parseStrangeRecordsLog,
  publicationSource,
  youtubeId,
} from '../../worker/src/services/publications/sources';
import { mergePublication, normalizeInput, type PublicationInput, type PublicationRecord } from '../../worker/src/services/publications/state';
import { buildDailyReport, publicationLine, renderKakaoMessages } from '../../worker/src/services/reporting/report';

const TZ = 'Asia/Seoul';
const NOW = new Date('2026-12-29T03:00:00Z'); // 12:00 KST
const ctx = { now: NOW, tz: TZ };
const H = 3_600_000;
const ago = (h: number) => new Date(NOW.getTime() - h * H).toISOString();

const ev = (status: PublicationInput['status'], over: Partial<PublicationInput> = {}): PublicationInput => ({
  status,
  at: ago(1),
  verification: 'heartbeat_reported',
  source: 'heartbeat',
  runRef: 'r1',
  ...over,
});
/** 사건들을 차례로 적용한다. 바뀐 것이 없으면 이전 기록 그대로 */
const play = (...events: PublicationInput[]) =>
  events.reduce<PublicationRecord | null>((cur, e) => mergePublication(cur, normalizeInput(e, NOW)) ?? cur, null)!;

describe('게시 상태 전이', () => {
  it('정상 순서: 생성 → 업로드 → 예약 → 게시', () => {
    const r = play(
      ev('generated', { at: ago(9) }),
      ev('uploading', { at: ago(8) }),
      ev('scheduled', { at: ago(7), scheduledAt: ago(2) }),
      ev('published', { at: ago(1), publishedAt: ago(2), platformUrl: 'https://x.test/1' }),
    );
    expect(r).toMatchObject({
      status: 'published',
      generated_at: ago(9),
      upload_started_at: ago(8),
      scheduled_at: ago(2),
      published_at: ago(2),
      platform_url: 'https://x.test/1',
      verification_status: 'heartbeat_reported',
    });
  });

  it('늦게 온 앞 단계·실패 소식은 게시됨을 되돌리지 못하고, 비어 있던 주소만 채운다', () => {
    for (const status of ['uploading', 'scheduled', 'verification_pending', 'failed', 'blocked'] as const) {
      const r = play(ev('published', { at: ago(2) }), ev(status, { at: ago(1), runRef: 'r2', platformUrl: 'https://x.test/1', errorCode: 'E' }));
      expect(r, status).toMatchObject({
        status: 'published',
        verification_status: 'heartbeat_reported',
        error_code: null,
        platform_url: 'https://x.test/1',
      });
    }
  });

  it('같은 실행 안에서는 단계가 뒤로 가지 않는다', () => {
    expect(play(ev('uploading', { at: ago(2) }), ev('generating', { at: ago(1) })).status).toBe('uploading');
    expect(play(ev('scheduled', { at: ago(2), scheduledAt: ago(-5) }), ev('uploading', { at: ago(1) })).status).toBe('scheduled');
  });

  it('실패에서 벗어나는 것은 새 시도이거나 실제 게시일 때만', () => {
    const failed = ev('failed', { at: ago(3), errorCode: 'IG_4' });
    expect(play(failed, ev('uploading')).status).toBe('failed'); // 같은 실행의 늦은 보고
    expect(play(failed, ev('uploading', { runRef: 'r2' })).status).toBe('uploading');
    expect(play(failed, ev('uploading', { retried: true }))).toMatchObject({ status: 'uploading', retried: 1 });
    expect(play(failed, ev('published'))).toMatchObject({ status: 'published', error_code: null });
    expect(play(ev('uploading', { at: ago(4) }), failed)).toMatchObject({ status: 'failed', failed_stage: 'uploading' });
  });

  it('로그를 최신순으로 읽어 옛 실행의 실패를 나중에 알게 돼도 무시한다', () => {
    const r = play(ev('verification_pending', { at: ago(1), runRef: 'new' }), ev('failed', { at: ago(5), runRef: 'old' }));
    expect(r.status).toBe('verification_pending');
  });

  it('같은 소식을 다시 받으면 아무것도 쓰지 않는다', () => {
    const once = play(ev('published', { at: ago(3), platformUrl: 'https://x.test/1' }));
    expect(mergePublication(once, normalizeInput(ev('published', { at: ago(1), runRef: 'backup', platformUrl: 'https://x.test/1' }), NOW))).toBeNull();
  });

  it('게시 시각이 미래인 게시 완료 보고는 예약으로 기록한다', () => {
    const r = play(ev('published', { publishedAt: '2026-12-30T07:30:00+09:00' }));
    expect(r).toMatchObject({ status: 'scheduled', scheduled_at: '2026-12-29T22:30:00.000Z', published_at: null, verification_status: 'unverified' });
  });

  it('플랫폼에서 확인한 결과는 프로젝트 보고로 덮지 않는다', () => {
    const verified = { ...play(ev('published', { at: ago(3) })), verification_status: 'official_api_verified' };
    expect(mergePublication(verified, normalizeInput(ev('published'), NOW))).toBeNull();
  });

  it('기존 Heartbeat 본문은 그대로 통과하고 예약 시각은 선택이다', () => {
    const base = { projectKey: 'demo', runId: '1', publication: { platform: 'instagram', contentKey: 'c', status: 'published' } };
    expect(heartbeatSchema.safeParse(base).success).toBe(true);
    const next = (p: object) => heartbeatSchema.safeParse({ ...base, publication: { ...base.publication, ...p } }).success;
    expect(next({ platform: 'threads', status: 'scheduled', scheduledAt: '2026-12-30T07:00:00+09:00' })).toBe(true);
    expect(next({ scheduledAt: '내일' })).toBe(false);
    expect(next({ platform: 'unknown' })).toBe(false);
  });
});

describe('화면에 보여 줄 상태', () => {
  const p = (over: Partial<PublicationLike>): PublicationLike => ({ status: 'published', verificationStatus: 'heartbeat_reported', scheduledAt: null, verifyCode: null, ...over });
  it('예약은 게시가 아니고, 보고와 실제 확인을 구분한다', () => {
    const state = (over: Partial<PublicationLike>) => publicationState(p(over), NOW);
    expect(state({})).toBe('reported');
    expect(state({ verificationStatus: 'official_api_verified' })).toBe('verified');
    expect(state({ verificationStatus: 'unverified' })).toBe('unconfirmed');
    expect(state({ verifyCode: 'NOT_FOUND' })).toBe('missing');
    expect(state({ verifyCode: 'CHECK_FAILED' })).toBe('reported'); // 조회 실패는 게시 실패가 아니다
    expect(state({ status: 'scheduled', scheduledAt: ago(-1) })).toBe('scheduled');
    expect(state({ status: 'scheduled', scheduledAt: ago(1) })).toBe('awaiting');
    expect(state({ status: 'scheduled', scheduledAt: ago(1), verifyCode: 'NO_CHECK_METHOD' })).toBe('unknown');
    expect(state({ status: 'generated' })).toBe('progress');
    expect(state({ status: 'blocked' })).toBe('blocked');
  });
  it('확인하지 못하는 플랫폼은 이유를 말한다', () => {
    const reason = (platform: string, over: Partial<PublicationLike> = {}) => publicationReason({ ...p(over), platform }, NOW);
    expect(reason('instagram')).toContain('Instagram 조회 권한');
    expect(reason('tiktok')).toContain('없는 영상에도');
    expect(reason('youtube')).toContain('곧 플랫폼에서 확인');
    expect(reason('youtube', { verificationStatus: 'official_api_verified' })).toBeNull();
  });
});

// 실제 파일·로그(2026-12-29 확인)의 모양을 그대로 쓰되 값은 지어낸 것이다
describe('저장소 기록 읽기', () => {
  const job = (over: object) => ({
    id: '20261228-03',
    date: '2026-12-28',
    status: 'SENT_TO_TIKTOK',
    delivery: 'buffer',
    post_at: '12월 29일 07:30',
    prompt_ko: '본문 전체',
    error_message: '원문 오류',
    metadata: { video_title: '데뷔 준비' },
    created_at: '2026-12-28T17:24:46+09:00',
    updated_at: '2026-12-28T17:45:02+09:00',
    ...over,
  });
  const imjr = (...jobs: object[]) => parseImjrJobs(JSON.stringify(jobs), ctx);

  it('ImJR: 예약은 예약으로, POSTED만 게시로 읽는다', () => {
    expect(imjr(job({}))).toEqual([
      { contentKey: '20261228-03', title: '데뷔 준비', at: '2026-12-28T08:45:02.000Z', status: 'scheduled', scheduledAt: '2026-12-28T22:30:00.000Z' },
    ]);
    expect(imjr(job({ status: 'POSTED', updated_at: '2026-12-29T18:12:00+09:00', post_url: 'https://www.tiktok.com/@a/video/1' }))[0]).toMatchObject({
      status: 'published',
      publishedAt: '2026-12-28T22:30:00.000Z',
      platformUrl: 'https://www.tiktok.com/@a/video/1',
    });
    expect(imjr(job({ status: 'REJECTED', error_code: 'quality_hold' }))[0]).toMatchObject({ status: 'blocked', errorCode: 'quality_hold' });
    expect(imjr(job({ status: 'READY', tiktok_sent: 'FAILED', error_code: 'post_failed' }))[0]).toMatchObject({ status: 'failed', errorCode: 'post_failed' });
    expect(imjr(job({ status: 'READY', tiktok_sent: 'UNCERTAIN' }))[0]!.status).toBe('verification_pending');
    expect(imjr(job({ delivery: null }))[0]).toMatchObject({ status: 'scheduled', verifyCode: 'WAITING_USER' });
  });
  it('ImJR: 만드는 중·오래된 작업·모르는 상태는 가져오지 않고, 원문과 이상한 주소도 가져오지 않는다', () => {
    expect(imjr(job({ status: 'WAITING_SOURCE' }), job({ status: 'READY' }), job({ status: 'NEW_STATE' }), job({ date: '2026-12-01' }), job({ id: null }))).toEqual([]);
    const [r] = imjr(job({ status: 'POSTED', post_url: 'https://tiktok.com.evil.test/1' }));
    expect(r!.platformUrl).toBeUndefined();
    expect(JSON.stringify(r)).not.toMatch(/본문 전체|원문 오류/);
    expect(() => parseImjrJobs('{"jobs":[]}', ctx)).toThrow();
  });
  it('ImJR: 연도가 없는 예약 시각은 해가 바뀌어도 맞는다', () => {
    expect(imjrPostAt('1월 1일 07:30', '2026-12-31', TZ)).toBe('2026-12-31T22:30:00.000Z');
    expect(imjrPostAt('12월 29일 07:30', '2026-12-28', TZ)).toBe('2026-12-28T22:30:00.000Z');
    expect(imjrPostAt(null, '2026-12-28', TZ)).toBeUndefined();
  });

  it('하루발견: 예약 시각이 지나도 게시로 올리지 않고, 일주일 뒤까지만 가져온다', () => {
    const row = (date: string, status: string, extra: object = {}) => ({ date, status, title: `글 ${date}`, intro: '본문', ...extra });
    const out = parseHaruHistory(
      JSON.stringify([
        row('2026-12-02', 'PUBLISHED', { published_at: '2026-12-02T15:27:00+09:00' }),
        row('2026-12-29', 'SCHEDULED', { marked_at: '2026-12-22T09:00:00+09:00' }),
        row('2026-12-30', 'SCHEDULED', { marked_at: '2026-12-22T09:00:00+09:00' }),
        row('2027-01-05', 'SCHEDULED'),
        row('2027-01-06', 'SCHEDULED'),
        row('2026-12-31', 'PREPARED'),
      ]),
      ctx,
    );
    expect(out.map((r) => [r.contentKey, r.status])).toEqual([
      ['2026-12-29', 'scheduled'],
      ['2026-12-30', 'scheduled'],
      ['2027-01-05', 'scheduled'],
    ]);
    expect(out[0]).toMatchObject({ scheduledAt: '2026-12-28T22:00:00.000Z', at: '2026-12-22T00:00:00.000Z', verifyCode: 'NO_CHECK_METHOD' });
    expect(JSON.stringify(out)).not.toContain('본문');
  });

  it('팩폭AI: 첫 게시 줄이 게시 시각이고, 건너뜀은 세지 않으며, 막혔다가 성공하면 게시로 남는다', () => {
    const line = (at: string, id: string, message: string, over: object = {}) =>
      JSON.stringify({ at, content_id: id, date: id.slice(0, 10), kind: 'card', media_id: '181', message, output: 'reels', ...over });
    const out = parseFactbokRuns(
      [
        line('2026-12-15T22:03:59+00:00', '2026-12-16-small_spend', 'BLOCKED: 2026-12-16: {"error":{"fbtrace_id":"SECRET"}}', { media_id: null }),
        line('2026-12-15T23:49:55+00:00', '2026-12-16-small_spend', 'PUBLISHED: 2026-12-16 small_spend'),
        line('2026-12-16T03:00:00+00:00', '2026-12-16-small_spend', 'SKIP: 이미 게시됨'),
        line('2026-12-28T22:01:28+00:00', '2026-12-29-todo_overload', 'BLOCKED: x', { media_id: null }),
        line('2026-12-28T22:05:28+00:00', '2026-12-29-event', 'PUBLISHED: x', { kind: 'card_event' }),
        '{"at": "2026-12-2',
      ].join('\n') + '\n',
      ctx,
    );
    expect(out).toEqual([
      { contentKey: '2026-12-16-small_spend', title: 'small spend · 릴스', status: 'published', at: '2026-12-15T23:49:55.000Z', publishedAt: '2026-12-15T23:49:55.000Z', platformPostId: '181' },
      { contentKey: '2026-12-29-todo_overload', title: 'todo overload · 릴스', status: 'failed', at: '2026-12-28T22:01:28.000Z', errorCode: 'BLOCKED' },
    ]);
  });

  const T = '2026-12-28T22:01:23.9190446Z ';
  it('이슈플로우 로그: 실제로 올린 줄만 게시로 읽는다', () => {
    const log = (result: string) =>
      `\uFEFF2026-12-28T22:00:46.0880700Z 22:00:46 INFO 2~4. 오늘 콘텐츠 33 이어서 처리 (TEXT, 가사도 덜 해야 할까 (신혼))\r\n${T}22:01:23 INFO 9~10. 게시 결과: ${result}\r\n`;
    expect(parseIssueflowLog(log('PUBLISHED 18106 https://www.threads.com/@a/post/X — 게시 완료'), ctx)).toEqual({
      contentKey: '2026-12-29',
      title: '가사도 덜 해야 할까 (신혼)',
      at: '2026-12-28T22:01:23.919Z',
      status: 'published',
      platformPostId: '18106',
      platformUrl: 'https://www.threads.com/@a/post/X',
    });
    expect(parseIssueflowLog(log('FAILED   — rate_limit: token=abc'), ctx)).toMatchObject({ status: 'failed', errorCode: 'RATE_LIMIT' });
    expect(JSON.stringify(parseIssueflowLog(log('FAILED   — rate_limit: token=abc'), ctx))).not.toContain('abc');
    expect(parseIssueflowLog(log('UNCERTAIN   — 확인 대기'), ctx)?.status).toBe('verification_pending');
    expect(parseIssueflowLog(log('SKIPPED 18106 https://www.threads.com/@a/post/X — 이미 게시됨'), ctx)).toBeNull();
    expect(parseIssueflowLog(log('READY   — dry-run'), ctx)).toBeNull();
    // 스크립트 원문이나 다른 글 속에 적힌 같은 글자는 결과가 아니다
    expect(parseIssueflowLog(`${T}  echo 9~10. 게시 결과: PUBLISHED 1 https://www.threads.com/x — y\n`, ctx)).toBeNull();
    expect(parseIssueflowLog('', ctx)).toBeNull();
  });

  it('기묘한 기록 로그: 공개된 업로드만 게시로 읽는다', () => {
    const sum = (upload: object | null, jobOver: object = {}, over: object = {}) =>
      `${T}제작 이력 저장: 바다의 문 (https://youtube.com/shorts/F5R2PGLdcpU)\n${T}OPS_SUMMARY_JSON=${JSON.stringify({ schema: 1, generated_at_kst: '2026-12-29T07:02:49+09:00', job: { id: '20261229-063149', status: 'success', mode: 'production', upload_enabled: true, ...jobOver }, upload, error_class: '', error: '원문', ...over })}\n`;
    const url = 'https://youtube.com/shorts/F5R2PGLdcpU';
    expect(parseStrangeRecordsLog(sum({ url, privacy_status: 'public', publish_at: null }))).toMatchObject({
      contentKey: '20261229-063149',
      title: '바다의 문',
      status: 'published',
      at: '2026-12-28T22:02:49.000Z',
      platformPostId: 'F5R2PGLdcpU',
      platformUrl: url,
    });
    // 예약 시각이 지났어도 공개됐다는 기록이 없으면 게시가 아니다
    expect(parseStrangeRecordsLog(sum({ url, privacy_status: 'private', publish_at: '2026-12-29T08:00:00+09:00' }))).toMatchObject({ status: 'scheduled', scheduledAt: '2026-12-28T23:00:00.000Z' });
    expect(parseStrangeRecordsLog(sum({ url, privacy_status: 'private', publish_at: null }))).toMatchObject({ status: 'blocked', errorCode: 'NOT_PUBLIC' });
    expect(parseStrangeRecordsLog(sum(null, { status: 'failed' }, { error_class: 'quota' }))).toMatchObject({ status: 'failed', errorCode: 'quota' });
    expect(parseStrangeRecordsLog(sum(null, { status: 'review_needed' }))).toMatchObject({ status: 'blocked' });
    expect(parseStrangeRecordsLog(sum({ url, privacy_status: 'public' }, { mode: 'test' }))).toBeNull();
    expect(parseStrangeRecordsLog(sum({ url, privacy_status: 'public' }, { upload_enabled: false }))).toBeNull();
    expect(parseStrangeRecordsLog(`${T}OPS_SUMMARY_JSON={"schema":1,"job":{\n`)).toBeNull();
  });

  it('유튜브 주소에서만 영상 ID를 꺼낸다', () => {
    expect(youtubeId('https://youtube.com/shorts/F5R2PGLdcpU')).toBe('F5R2PGLdcpU');
    expect(youtubeId('https://www.youtube.com/watch?v=F5R2PGLdcpU&t=1')).toBe('F5R2PGLdcpU');
    expect(youtubeId('https://youtu.be/F5R2PGLdcpU')).toBe('F5R2PGLdcpU');
    for (const bad of ['https://evil.test/shorts/F5R2PGLdcpU', 'https://youtube.com.evil.test/shorts/F5R2PGLdcpU', 'http://youtube.com/shorts/F5R2PGLdcpU', 'https://youtube.com/shorts/short', null])
      expect(youtubeId(bad), String(bad)).toBeNull();
  });
  it('등록하지 않은 저장소는 추적하지 않는다', () => {
    for (const repo of ['TechLog', 'constructor', '__proto__', null]) expect(publicationSource(repo)).toBeNull();
  });
});

const pub = (over: Partial<DetectorPublication>): DetectorPublication => ({
  id: 1, status: 'published', platform: 'tiktok', title: 't', generatedAt: null, publishedAt: null, platformUrl: null, createdAt: ago(48), updatedAt: ago(48), ...over,
});
const detect = (publications: DetectorPublication[], runs: DetectorInput['runs'] = []) =>
  detectAnomalies({
    project: {
      id: 1, createdAt: ago(24 * 60), usesGithub: true, hasHeartbeatSource: false, lastSyncedAt: ago(0.1), lastSyncErrorCode: null,
      schedule: { cadence: 'irregular', expectedDays: [], intervalHours: null, expectedTimeLocal: null, timezone: TZ, gracePeriodMinutes: 60 },
    },
    runs, publications, now: NOW,
  }).anomalies.filter((a) => a.type.startsWith('PUBLICATION_'));

describe('게시 이상 징후', () => {
  it('예약 후 하루가 지나도 결과가 없으면 주의. 확인할 방법이 없거나 직접 올리는 글은 제외', () => {
    const s = (h: number, verifyCode: string | null = null) => detect([pub({ status: 'scheduled', scheduledAt: ago(h), verifyCode })]).map((a) => [a.type, a.severity]);
    expect(s(23)).toEqual([]);
    expect(s(-5)).toEqual([]);
    expect(s(25)).toEqual([['PUBLICATION_OVERDUE', 'WARNING']]);
    expect(s(200)).toEqual([['PUBLICATION_OVERDUE', 'WARNING']]); // 카카오톡 즉시 알림(심각)까지 올리지 않는다
    expect(s(100, 'NO_CHECK_METHOD')).toEqual([]);
    expect(s(100, 'WAITING_USER')).toEqual([]);
  });
  it('여러 번 확인해도 안 보일 때만 알리고, 조회 실패는 알리지 않는다', () => {
    const m = (verifyCode: string, verifyAttempts: number) => detect([pub({ platformUrl: 'https://youtu.be/x', publishedAt: ago(20), verifyCode, verifyAttempts })]).map((a) => a.type);
    expect(m('NOT_FOUND', 2)).toEqual([]);
    expect(m('NOT_FOUND', 3)).toEqual(['PUBLICATION_NOT_FOUND']);
    expect(m('CHECK_FAILED', 8)).toEqual([]);
  });
  it('같은 날 이미 올렸으면 뒤이은 예비 실행을 게시 누락으로 보지 않는다', () => {
    const at = (iso: string) => ({ publishedAt: iso, updatedAt: iso });
    const run = (iso: string) => [{ id: 9, status: 'success', startedAt: iso, completedAt: iso, durationSeconds: 60, workflowName: 'daily', sourceType: 'github_actions' }];
    const old = [pub({ id: 2, ...at('2026-12-27T22:00:00.000Z') }), pub({ id: 3, ...at('2026-12-26T22:00:00.000Z') }), pub({ id: 4, ...at('2026-12-25T22:00:00.000Z') })];
    const backup = run('2026-12-28T23:55:00.000Z'); // 08:55 KST 예비 실행
    expect(detect([pub({ ...at('2026-12-28T22:00:00.000Z') }), ...old], backup)).toEqual([]);
    expect(detect(old, backup).map((a) => a.type)).toEqual(['PUBLICATION_GAP']); // 오늘 올린 것이 없으면 그대로 알린다
  });
});

describe('수집 주기', () => {
  it('어느 프로젝트든 게시 미확인 판정(3시간)보다 자주 기록을 읽는다', () => {
    for (const projects of [10, 12, 13, 14, 15, 16, 18]) {
      const queue = Array.from({ length: projects }, (_, i) => i); // 오래전에 동기화한 순서
      const last = new Map<number, number>();
      let worst = 0;
      for (let at = NOW.getTime(); at < NOW.getTime() + 7 * 24 * H; at += H / 6) {
        const synced = queue.splice(0, SYNC_PROJECTS_PER_TICK);
        queue.push(...synced);
        if (isHeavyTick(at, TZ)) continue;
        for (const p of synced) {
          worst = Math.max(worst, at - (last.get(p) ?? at));
          last.set(p, at);
        }
      }
      expect(worst, `${projects}개`).toBeGreaterThan(0);
      expect(worst, `${projects}개`).toBeLessThan(PUBLICATION_GAP_HOURS * H);
    }
  });
});

describe('건강 점수', () => {
  it('예약과 보류는 결과가 아니므로 감점하지 않는다', () => {
    const score = (publications: DetectorPublication[]) =>
      computeHealth({
        periodDays: 14, now: NOW, githubConnected: true, heartbeatKeyActive: false, runs: [], incidents: [], publications,
        project: {
          createdAt: ago(24 * 60), usesGithub: true, hasHeartbeatSource: false, monitoringMode: 'github_actions', lastSyncedAt: ago(0.1), lastSyncErrorCode: null,
          schedule: { cadence: 'irregular', expectedDays: [], intervalHours: null, expectedTimeLocal: null, timezone: TZ, gracePeriodMinutes: 60 },
        },
      }).components.find((c) => c.key === 'deliverable_completion')!.ratio;
    expect(score([pub({}), pub({ status: 'scheduled', scheduledAt: ago(-24) }), pub({ status: 'scheduled', scheduledAt: ago(30) }), pub({ status: 'blocked' })])).toBe(1);
    expect(score([pub({ status: 'scheduled' })])).toBeNull();
    expect(score([pub({}), pub({ status: 'failed' })])).toBe(0.5);
  });
});

describe('아침 보고서', () => {
  const ops = (publications?: object, over: object = {}) =>
    ({ yesterdayIncidents: { count: 0, titles: [] }, newAnomalies: { count: 0, critical: 0, titles: [] }, pendingRecoveries: 0, healthDrops: [], expiring: [], ...(publications ? { publications } : {}), ...over }) as never;
  const counts = (o: object) => ({ published: 0, verified: 0, unconfirmed: 0, scheduled: 0, failed: 0, attention: [], ...o });
  const render = (o: never) =>
    renderKakaoMessages(buildDailyReport([], { reportDate: '2026-12-29', now: NOW, timezone: TZ, globalIssues: [], isSample: false, ops: o }), NOW)[0]!;

  it('게시 줄은 기록이 있을 때만 나오고 예약은 게시로 세지 않는다', () => {
    expect(publicationLine(undefined)).toBeNull();
    expect(publicationLine(ops())).toBeNull();
    expect(publicationLine(ops(counts({ scheduled: 3 })))).toBeNull();
    expect(publicationLine(ops(counts({ published: 4, verified: 1, unconfirmed: 1, failed: 1 })))).toBe('📮 게시 4 · 확인 전 1 · 실패 1');
    expect(render(ops())).not.toContain('📮');
  });
  it('200자를 넘기지 않고 기존 줄을 밀어내지 않는다', () => {
    const text = render(ops(counts({ published: 4 }), { newAnomalies: { count: 2, critical: 0, titles: [] } }));
    expect(text).toContain('📮 게시 4\n⚡ 이상 2');
    expect([...text].length).toBeLessThanOrEqual(200);
  });
});
