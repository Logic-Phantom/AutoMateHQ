import { describe, expect, it } from 'vitest';
import { body, createHarness } from '../helpers/harness';

const SECRET = 'rang-link-test-secret';
const NOW = '2026-11-16T00:00:00.000Z';

async function seed(h: Awaited<ReturnType<typeof createHarness>>) {
  await h.login();
  const res = await h.request('POST', '/api/projects', { projectKey: 'reels', name: '릴스 자동 게시', monitoringMode: 'manual' });
  expect(res.status).toBe(201);
  const id = (await body(res)).data.id as number;
  h.db.raw
    .prepare(`INSERT INTO incidents (project_id, fingerprint, severity, category, title, status, first_seen_at, last_seen_at) VALUES (?, 'f1', 'warning', 'RUN_FAILED', '업로드 재시도 중', 'open', ?, ?)`)
    .run(id, NOW, NOW);
  h.db.raw
    .prepare(`INSERT INTO publications (project_id, platform, content_key, title, status, verification_status, platform_url, created_at, updated_at) VALUES (?, 'instagram', 'c1', '어제 릴스', 'published', 'unverified', 'https://example.test/p/1', ?, ?)`)
    .run(id, NOW, NOW);
  h.db.raw.prepare(`INSERT INTO project_secrets (project_id, secret_encrypted, secret_hint, created_at) VALUES (?, 'ENCRYPTED-VALUE', 'abcd', ?)`).run(id, NOW);
  return id;
}

describe('랭 읽기 스냅샷', () => {
  it('비밀이 설정되지 않았으면 404', async () => {
    const h = await createHarness();
    expect((await h.request('GET', '/api/v1/rang/snapshot', undefined, { 'x-rang-link': SECRET })).status).toBe(404);
  });

  it('헤더가 없거나 틀리면 404(로그인 세션이 있어도)', async () => {
    const h = await createHarness({ env: { RANG_LINK_SECRET: SECRET } });
    await h.login();
    expect((await h.request('GET', '/api/v1/rang/snapshot')).status).toBe(404);
    expect((await h.request('GET', '/api/v1/rang/snapshot', undefined, { 'x-rang-link': SECRET + 'x' })).status).toBe(404);
  });

  it('맞는 비밀이면 프로젝트·장애·게시를 돌려주고 비밀 값은 넣지 않는다', async () => {
    const h = await createHarness({ env: { RANG_LINK_SECRET: SECRET } });
    const id = await seed(h);
    const res = await h.request('GET', '/api/v1/rang/snapshot', undefined, { 'x-rang-link': SECRET });
    expect(res.status).toBe(200);
    const text = await res.clone().text();
    const { data } = await body(res);
    expect(data.projects).toEqual([{ id, name: '릴스 자동 게시', status: 'UNKNOWN', href: `/projects/${id}` }]);
    expect(data.openIncidents).toEqual([{ id: expect.any(Number), title: '업로드 재시도 중', severity: 'warning', since: NOW, projectId: id, projectName: '릴스 자동 게시' }]);
    expect(data.recentPublications[0]).toMatchObject({ channel: 'instagram', title: '어제 릴스', status: 'published', href: 'https://example.test/p/1' });
    expect(text).not.toContain('ENCRYPTED-VALUE');
    expect(text).not.toContain(SECRET);
  });

  it('읽기 전용: 다른 메서드는 열려 있지 않다', async () => {
    const h = await createHarness({ env: { RANG_LINK_SECRET: SECRET } });
    expect((await h.request('POST', '/api/v1/rang/snapshot', {}, { 'x-rang-link': SECRET })).status).not.toBe(200);
  });
});
