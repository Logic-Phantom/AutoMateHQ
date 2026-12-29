import { publicationReason, publicationState, type PublicationState } from '../../../../shared/publications';
import { all, type Db } from '../../lib/db';

/** 게시 시각(예약이면 예약 시각)이 정해진 기간에 드는 글. 화면·보고서·랭이 같은 기준으로 센다. */
export interface PublicationBrief {
  id: number;
  projectId: number;
  projectName: string;
  platform: string;
  title: string | null;
  state: PublicationState;
  /** 확인되지 않은 이유(사람이 읽는 문장) */
  reason: string | null;
  at: string;
  url: string | null;
}

export async function publicationsBetween(db: Db, now: Date, from: Date, to: Date): Promise<PublicationBrief[]> {
  const rows = await all<{
    id: number;
    project_id: number;
    project_name: string;
    platform: string;
    title: string | null;
    status: string;
    verification_status: string;
    verify_code: string | null;
    scheduled_at: string | null;
    platform_url: string | null;
    at: string;
  }>(
    db,
    `SELECT * FROM (
       SELECT pub.id, pub.project_id, p.name AS project_name, pub.platform, pub.title, pub.status, pub.verification_status, pub.verify_code,
              pub.scheduled_at, pub.platform_url, COALESCE(pub.published_at, pub.scheduled_at, pub.updated_at) AS at
       FROM publications pub JOIN projects p ON p.id = pub.project_id WHERE p.deleted_at IS NULL AND p.is_active = 1)
     WHERE at >= ? AND at < ? ORDER BY at DESC, id DESC LIMIT 200`,
    from.toISOString(),
    to.toISOString(),
  );
  return rows.map((r) => {
    const like = {
      platform: r.platform,
      status: r.status,
      verificationStatus: r.verification_status,
      verifyCode: r.verify_code,
      scheduledAt: r.scheduled_at,
    };
    return {
      id: r.id,
      projectId: r.project_id,
      projectName: r.project_name,
      platform: r.platform,
      title: r.title,
      state: publicationState(like, now),
      reason: publicationReason(like, now),
      at: r.at,
      url: r.platform_url,
    };
  });
}

export interface PublicationCounts {
  /** 게시됨으로 볼 수 있는 글(직접 확인 + 프로젝트 보고) */
  published: number;
  /** 그중 HQ가 플랫폼에서 직접 확인한 글 */
  verified: number;
  /** 올라갔는지 아직 모르고 살펴볼 글(결과 대기·플랫폼에서 안 보임) */
  unconfirmed: number;
  /** 예약 시각은 지났지만 확인할 방법이 없는 글. 기다려도 바뀌지 않으므로 unconfirmed와 따로 센다 */
  uncheckable: number;
  scheduled: number;
  failed: number;
}
export function countPublications(items: Pick<PublicationBrief, 'state'>[]): PublicationCounts {
  const n = (...s: PublicationState[]) => items.filter((x) => s.includes(x.state)).length;
  return {
    published: n('verified', 'reported'),
    verified: n('verified'),
    unconfirmed: n('awaiting', 'missing', 'unconfirmed'),
    uncheckable: n('unknown'),
    scheduled: n('scheduled'),
    failed: n('failed'),
  };
}
