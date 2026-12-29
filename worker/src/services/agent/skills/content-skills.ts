// 콘텐츠 운영 Skill. 기존 Publication Tracking·실행 기록을 읽기만 한다.
// 확인 출처를 섞지 않는다: Workflow 성공 / Heartbeat·게시 완료 보고 / 공식 플랫폼 API 검증은 서로 다른 상태다.
import { z } from 'zod';
import { all } from '../../../lib/db';
import { localDateString, localParts, zonedToUtc } from '../../../lib/time';
import { listPublications } from '../../publications/service';
import type { SkillDefinition } from '../types';
import { CONTENT_CATEGORIES, inScope, items, periodDays, projectScope, readVerification } from './common';

/** 게시 1건의 확인 수준 → Agent 결과 검증 상태 */
export function publicationEvidence(p: { status: string; verificationStatus: string }) {
  if (p.status === 'failed') return 'FAILED' as const;
  if (p.status !== 'published') return 'STARTED' as const;
  if (p.verificationStatus === 'official_api_verified') return 'VERIFIED_COMPLETED' as const;
  if (p.verificationStatus === 'heartbeat_reported') return 'REPORTED_COMPLETED' as const;
  return 'UNCONFIRMED' as const;
}

const contentStatusInput = z.object({ ...projectScope });
export const contentStatus: SkillDefinition<
  z.infer<typeof contentStatusInput>,
  { date: string; projects: Record<string, unknown>[] }
> = {
  id: 'content.status',
  name: '콘텐츠 제작·게시 상태',
  description:
    '콘텐츠 자동화 프로젝트의 오늘 실행(진행 중 포함)과 게시 기록을 출처별로 나눠 보여 줍니다. 새 실행은 하지 않습니다.',
  group: 'content',
  risk: 'A0',
  external: false,
  readOnly: true,
  enabled: true,
  projectScoped: false,
  inputSchema: contentStatusInput,
  outputSchema: z.object({ date: z.string(), projects: items }),
  timeoutMs: 10_000,
  maxAttempts: 2,
  queryCost: 3,
  async execute(ctx, input) {
    const date = localDateString(ctx.now, ctx.tz);
    const lp = localParts(ctx.now, ctx.tz);
    const dayStart = zonedToUtc(lp.year, lp.month, lp.day, 0, 0, ctx.tz).toISOString();
    const [projects, runs, pubs] = await Promise.all([
      all<{ id: number; name: string; category: string; monitoring_mode: string }>(
        ctx.db,
        `SELECT id, name, category, monitoring_mode FROM projects WHERE deleted_at IS NULL AND is_active = 1 ORDER BY name`,
      ),
      all<{
        project_id: number;
        status: string;
        source_type: string;
        started_at: string | null;
        workflow_name: string | null;
      }>(
        ctx.db,
        `SELECT project_id, status, source_type, started_at, workflow_name FROM runs
         WHERE COALESCE(started_at, created_at) >= ? OR status IN ('queued','running') ORDER BY started_at DESC LIMIT 500`,
        dayStart,
      ),
      all<{
        project_id: number;
        platform: string;
        status: string;
        verification_status: string;
        title: string | null;
        platform_url: string | null;
      }>(
        ctx.db,
        // 게시 시각(예약이면 예약 시각)이 오늘인 글만. 어제 글의 기록이 오늘 들어와도 오늘 게시로 세지 않는다
        `SELECT project_id, platform, status, verification_status, title, platform_url FROM publications
         WHERE COALESCE(published_at, scheduled_at, updated_at) >= ? AND COALESCE(published_at, scheduled_at, updated_at) < ? AND status != 'blocked'
         ORDER BY updated_at DESC LIMIT 300`,
        dayStart,
        new Date(Date.parse(dayStart) + 86_400_000).toISOString(),
      ),
    ]);
    const scope =
      input.projectIds?.length || input.categories?.length ? input : { categories: [...CONTENT_CATEGORIES] };
    return {
      output: {
        date,
        projects: projects
          .filter((p) => inScope(p, scope))
          .map((p) => {
            const r = runs.filter((x) => x.project_id === p.id);
            const today = r.filter((x) => x.started_at && x.started_at >= dayStart);
            const pb = pubs.filter((x) => x.project_id === p.id);
            const ev = pb.map((x) =>
              publicationEvidence({ status: x.status, verificationStatus: x.verification_status }),
            );
            const count = (k: string) => ev.filter((e) => e === k).length;
            const running = r.filter((x) => x.status === 'queued' || x.status === 'running').length;
            const workflowSucceeded = today.some((x) => x.status === 'success');
            // 단계는 가장 강한 근거부터: API 검증 > 게시 보고 > Workflow 성공 > 실행 중 > 실패 > 없음
            const stage =
              count('VERIFIED_COMPLETED') > 0
                ? 'API_VERIFIED'
                : count('REPORTED_COMPLETED') > 0
                  ? 'PUBLISH_REPORTED'
                  : running > 0
                    ? 'RUNNING'
                    : workflowSucceeded
                      ? 'WORKFLOW_SUCCEEDED'
                      : today.some((x) => x.status === 'failure') || count('FAILED') > 0
                        ? 'FAILED'
                        : 'NO_RUN_TODAY';
            return {
              projectId: p.id,
              name: p.name,
              category: p.category,
              monitoringMode: p.monitoring_mode,
              stage,
              runningNow: running,
              todayRuns: {
                total: today.length,
                success: today.filter((x) => x.status === 'success').length,
                failure: today.filter((x) => x.status === 'failure').length,
                heartbeat: today.filter((x) => x.source_type === 'heartbeat').length,
              },
              publications: {
                total: pb.length,
                apiVerified: count('VERIFIED_COMPLETED'),
                reported: count('REPORTED_COMPLETED'),
                unconfirmed: count('UNCONFIRMED'),
                inProgress: count('STARTED'),
                failed: count('FAILED'),
              },
              publicationTracking: pb.length > 0,
            };
          }),
      },
    };
  },
  verify: (_c, _i, { output }) => readVerification(output.projects.length, '콘텐츠 프로젝트'),
};

const pubListInput = z.object({
  ...projectScope,
  platform: z.string().max(30).optional(),
  limit: z.number().int().min(1).max(100).default(30),
});
export const publicationList: SkillDefinition<
  z.infer<typeof pubListInput>,
  { publications: Record<string, unknown>[] }
> = {
  id: 'publication.list',
  name: '게시 추적 조회',
  description: '게시 추적 기록(YouTube·Instagram·Threads·TikTok·Facebook)을 조회합니다. 예약은 게시 완료가 아닙니다.',
  group: 'content',
  risk: 'A0',
  external: false,
  readOnly: true,
  enabled: true,
  projectScoped: false,
  inputSchema: pubListInput,
  outputSchema: z.object({ publications: items }),
  timeoutMs: 10_000,
  maxAttempts: 2,
  queryCost: 1,
  async execute(ctx, input) {
    const rows = await listPublications(ctx.db, { platform: input.platform, limit: 200 });
    return {
      output: {
        publications: rows
          .filter((p) => !input.projectIds?.length || input.projectIds.includes(p.projectId))
          .slice(0, input.limit)
          .map((p) => ({
            id: p.id,
            projectId: p.projectId,
            projectName: p.projectName,
            platform: p.platform,
            title: p.title,
            status: p.status,
            verificationStatus: p.verificationStatus,
            evidence: publicationEvidence(p),
            platformUrl: p.platformUrl,
            scheduledAt: p.scheduledAt,
            publishedAt: p.publishedAt,
            updatedAt: p.updatedAt,
          })),
      },
    };
  },
  verify: (_c, _i, { output }) => readVerification(output.publications.length, '게시 기록'),
};

const pubVerifyInput = z.object({ ...projectScope, days: periodDays.default(1) });
export const publicationVerify: SkillDefinition<
  z.infer<typeof pubVerifyInput>,
  { days: number; counts: Record<string, number>; items: Record<string, unknown>[] }
> = {
  id: 'publication.verify',
  name: '게시 확인 수준 점검',
  description:
    '기존 구현이 지원하는 확인만 합니다: 게시 기록을 공식 API 검증·게시 보고·미확인·실패로 나눕니다. 플랫폼 API를 새로 호출하지 않습니다.',
  group: 'content',
  risk: 'A0',
  external: false,
  readOnly: true,
  enabled: true,
  projectScoped: false,
  inputSchema: pubVerifyInput,
  outputSchema: z.object({ days: z.number(), counts: z.record(z.string(), z.number()), items: items }),
  timeoutMs: 10_000,
  maxAttempts: 2,
  queryCost: 2,
  async execute(ctx, input) {
    const since = new Date(ctx.now.getTime() - input.days * 86_400_000).toISOString();
    const rows = await all<{
      id: number;
      project_id: number;
      name: string;
      category: string;
      platform: string;
      title: string | null;
      status: string;
      verification_status: string;
      platform_url: string | null;
      updated_at: string;
    }>(
      ctx.db,
      `SELECT pub.id, pub.project_id, p.name, p.category, pub.platform, pub.title, pub.status, pub.verification_status, pub.platform_url, pub.updated_at
       FROM publications pub JOIN projects p ON p.id = pub.project_id
       WHERE p.deleted_at IS NULL AND pub.status != 'blocked' AND COALESCE(pub.published_at, pub.scheduled_at, pub.updated_at) BETWEEN ? AND ?
       ORDER BY COALESCE(pub.published_at, pub.scheduled_at, pub.updated_at) DESC LIMIT 300`,
      since,
      ctx.now.toISOString(),
    );
    const scoped = rows.filter((r) => inScope({ id: r.project_id, category: r.category }, input));
    const out = scoped.map((r) => ({
      id: r.id,
      projectId: r.project_id,
      projectName: r.name,
      platform: r.platform,
      title: r.title,
      status: r.status,
      evidence: publicationEvidence({ status: r.status, verificationStatus: r.verification_status }),
      hasUrl: Boolean(r.platform_url),
      updatedAt: r.updated_at,
    }));
    const counts: Record<string, number> = {
      VERIFIED_COMPLETED: 0,
      REPORTED_COMPLETED: 0,
      UNCONFIRMED: 0,
      STARTED: 0,
      FAILED: 0,
    };
    for (const o of out) counts[o.evidence] = (counts[o.evidence] ?? 0) + 1;
    return { output: { days: input.days, counts, items: out.slice(0, 50) } };
  },
  verify: (_c, _i, { output }) => readVerification(output.items.length, '게시 기록'),
};
