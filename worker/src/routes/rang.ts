import { Hono } from 'hono';
import type { Env } from '../env';
import { all } from '../lib/db';
import { timingSafeEqual } from '../security/crypto';

/**
 * 랭(Rang) 개인 비서 전용 읽기 스냅샷. 랭 Worker가 Service Binding 으로만 부른다.
 * 헤더 x-rang-link 를 공유 비밀 RANG_LINK_SECRET 과 상수 시간 비교하고, 틀리거나 비밀이 없으면 404로 존재를 드러내지 않는다.
 * 읽기 전용: 쓰기·재실행 경로는 없다. 비밀 값·오류 원문·토큰은 응답에 넣지 않는다.
 */
export function rangRoutes() {
  const app = new Hono<{ Bindings: Env }>();

  app.get('/api/v1/rang/snapshot', async (c) => {
    const secret = c.env.RANG_LINK_SECRET;
    const given = c.req.header('x-rang-link') ?? '';
    if (!secret || !given || !timingSafeEqual(secret, given)) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: '없는 API 경로입니다.' } }, 404);
    }

    const projects = await all<{ id: number; name: string; status: string | null }>(
      c.env.DB,
      `SELECT id, name, COALESCE(last_status, 'UNKNOWN') AS status FROM projects WHERE is_active = 1 AND deleted_at IS NULL ORDER BY id`,
    );
    const openIncidents = await all<{ id: number; title: string; severity: string; since: string; projectId: number | null; projectName: string | null }>(
      c.env.DB,
      `SELECT i.id, i.title, i.severity, i.first_seen_at AS since, i.project_id AS projectId, p.name AS projectName
         FROM incidents i LEFT JOIN projects p ON p.id = i.project_id
        WHERE i.status IN ('open','acknowledged') ORDER BY i.last_seen_at DESC LIMIT 10`,
    );
    const recentPublications = await all<{ id: number; channel: string; title: string; status: string; at: string; href: string | null }>(
      c.env.DB,
      `SELECT id, platform AS channel, COALESCE(title, '') AS title, status,
              COALESCE(published_at, updated_at) AS at, platform_url AS href
         FROM publications ORDER BY updated_at DESC LIMIT 10`,
    );

    return c.json({
      ok: true,
      data: {
        generatedAt: new Date().toISOString(),
        projects: projects.map((p) => ({ ...p, href: `/projects/${p.id}` })),
        openIncidents,
        recentPublications,
        expiringTokens: [] as { name: string; expiresAt: string }[],
      },
    });
  });

  return app;
}
