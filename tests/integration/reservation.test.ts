import { describe, expect, it } from 'vitest';
import { PROJECT_PRESETS } from '../../shared/presets';
import { upsertSingletonIntegration } from '../../worker/src/repositories/integrations';
import { remindReservation } from '../../worker/src/services/reporting/reservation';
import { createHarness, json, mockFetch } from '../helpers/harness';

const days = (from: number, to: number, status = 'SCHEDULED') =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ date: `2026-12-${String(from + i).padStart(2, '0')}`, status }));

async function setup(file: { data: unknown; kakaoStatus: number }) {
  const f = mockFetch((call) => {
    if (call.url.endsWith('/user')) return json({ login: 'Logic-Phantom' });
    if (call.url.endsWith('/rate_limit')) return json({ resources: { core: { limit: 5000, remaining: 4999, reset: 0 } } });
    if (call.url.includes('/contents/history.json?ref=state')) return json(file.data);
    if (call.url.includes('/memo/default/send')) return file.kakaoStatus === 200 ? json({ result_code: 0 }) : json({ code: -1 }, file.kakaoStatus);
    return json({}, 404);
  });
  const h = await createHarness({ fetch: f.fn, now: new Date('2026-12-02T00:00:00Z') });
  await h.login();
  await h.request('PUT', '/api/integrations/github', { token: 'github_pat_' + 'A'.repeat(40) });
  const res = await h.request('POST', '/api/projects', PROJECT_PRESETS.find((p) => p.presetId === 'haru-discovery')!.input);
  expect(res.status).toBe(201);
  await upsertSingletonIntegration(
    h.env,
    h.db,
    'kakao',
    {
      displayName: '카카오톡',
      status: 'connected',
      credentials: { accessToken: 'kakao-access', accessExpiresAt: '2027-12-31T00:00:00Z', refreshToken: 'kakao-refresh', refreshExpiresAt: null },
    },
    h.clock.now,
  );
  const at = (iso: string) => {
    h.clock.now = new Date(iso);
    return remindReservation(h.env, h.db, h.deps);
  };
  const sends = () => f.calls.filter((c) => c.url.includes('/memo/default/send'));
  return { at, sends };
}

describe('예약 글 3일 전 알림', () => {
  it('4일 남으면 조용하고, 3일 남은 날부터 하루 한 번 알리며, 새로 예약하면 멈춘다', async () => {
    const file = { data: days(2, 31) as unknown, kakaoStatus: 200 };
    const { at, sends } = await setup(file);
    expect(await at('2026-12-27T00:00:00Z')).toEqual({ days: 4 });
    await at('2026-12-27T22:30:00Z'); // 12-28 07:30 KST: 발송 시간 전
    expect(sends()).toHaveLength(0);
    expect(await at('2026-12-28T00:00:00Z')).toMatchObject({ days: 3, delivery: 'SENT' });
    const text = decodeURIComponent(sends()[0]!.body.replace(/\+/g, ' '));
    expect(text).toContain('3일치 남았습니다(2026-12-31까지)');
    expect(text).toContain('2027-01-01부터');
    expect(text).toContain('/projects/');
    await at('2026-12-28T00:10:00Z');
    expect(sends()).toHaveLength(1);
    await at('2026-12-29T00:00:00Z');
    expect(sends()).toHaveLength(2);
    file.data = [...days(2, 31), ...[1, 2, 3, 4].map((d) => ({ date: `2027-01-0${d}`, status: 'SCHEDULED' }))];
    await at('2026-12-30T00:00:00Z');
    expect(sends()).toHaveLength(2);
  });

  it('만들기만 하고 예약하지 않은 날은 남은 예약으로 세지 않는다', async () => {
    const { at } = await setup({ data: [...days(2, 10), ...days(11, 31, 'PREPARED')], kakaoStatus: 200 });
    expect(await at('2026-12-10T00:00:00Z')).toMatchObject({ days: 0, delivery: 'SENT' });
  });

  it('발송에 실패하면 하루 3번까지만 시도한다', async () => {
    const { at } = await setup({ data: days(2, 31), kakaoStatus: 400 });
    for (const m of ['00', '10', '20']) expect(await at(`2026-12-28T00:${m}:00Z`)).toHaveProperty('delivery');
    expect(await at('2026-12-28T00:30:00Z')).toEqual({ skipped: '오늘 처리함' });
  });

  it('이력 형식이 다르면 잘못된 알림을 보내지 않는다', async () => {
    const { at, sends } = await setup({ data: { oops: true }, kakaoStatus: 200 });
    await expect(at('2026-12-28T00:00:00Z')).rejects.toThrow('형식');
    expect(sends()).toHaveLength(0);
  });
});
