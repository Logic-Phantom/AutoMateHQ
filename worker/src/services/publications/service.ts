import type { PublicationEvent } from '../../../../shared/schemas';
import type { VerificationSource } from '../../../../shared/constants';
import { all, first, parseJson, stmt, type Db, type DbStatement } from '../../lib/db';
import { mergePublication, normalizeInput, RECORD_COLUMNS, type PublicationInput, type PublicationRecord } from './state';

/**
 * 콘텐츠 게시 단계 추적.
 * GitHub Actions 성공 ≠ 게시 성공. 게시 확인 출처(heartbeat 보고 / 공식 API 검증)를 반드시 구분한다.
 * 조회수·도달 등은 보고된 값만 저장하고 추정하지 않는다.
 * 상태 전이 규칙은 state.ts, 저장소 기록 수집은 collector.ts, 플랫폼 확인은 verify.ts.
 */
export type StoredPublication = PublicationRecord & { id: number; platform: string; content_key: string };
export const STORED_COLUMNS = ['id', 'platform', 'content_key', ...RECORD_COLUMNS].join(', ');

/**
 * 새 기록이면 INSERT, 있으면 읽었을 때와 같은 상태일 때만 UPDATE 한다.
 * 그 사이 다른 요청이 먼저 바꿨으면 0행이 되고, 부르는 쪽이 다시 읽어 합친다.
 */
export function writePublicationStmt(
  db: Db,
  projectId: number,
  key: { platform: string; contentKey: string },
  cur: StoredPublication | null,
  next: PublicationRecord,
  now: Date,
): DbStatement {
  const values = RECORD_COLUMNS.map((c) => next[c]);
  if (!cur)
    return stmt(
      db,
      `INSERT INTO publications (project_id, platform, content_key, created_at, ${RECORD_COLUMNS.join(', ')})
       VALUES (?,?,?,?,${RECORD_COLUMNS.map(() => '?').join(',')}) ON CONFLICT(project_id, platform, content_key) DO NOTHING`,
      projectId,
      key.platform,
      key.contentKey,
      now.toISOString(),
      ...values,
    );
  return stmt(
    db,
    `UPDATE publications SET ${RECORD_COLUMNS.map((c) => `${c}=?`).join(', ')}
     WHERE id=? AND status=? AND verification_status=? AND updated_at=?`,
    ...values,
    cur.id,
    cur.status,
    cur.verification_status,
    cur.updated_at,
  );
}

/** Heartbeat로 들어온 게시 사건 1건을 기록하고 게시 기록 ID를 돌려준다. */
export async function recordPublicationEvent(
  db: Db,
  projectId: number,
  ev: PublicationEvent,
  now: Date,
  verification: VerificationSource,
  runRef?: string,
): Promise<number> {
  const { platform, contentKey, ...rest } = ev;
  const input: PublicationInput = normalizeInput(
    { ...rest, at: now.toISOString(), verification, source: 'heartbeat', runRef },
    now,
  );
  for (let attempt = 0; ; attempt++) {
    const cur = await first<StoredPublication>(
      db,
      `SELECT ${STORED_COLUMNS} FROM publications WHERE project_id=? AND platform=? AND content_key=?`,
      projectId,
      platform,
      contentKey,
    );
    const next = mergePublication(cur, input);
    if (cur && !next) return cur.id;
    const s = writePublicationStmt(db, projectId, { platform, contentKey }, cur, next!, now);
    const res = await s.run();
    if (res.meta.changes > 0) return cur?.id ?? res.meta.last_row_id;
    if (attempt >= 2) throw new Error('게시 기록이 동시에 바뀌어 저장하지 못했습니다.');
  }
}

interface PublicationRow extends StoredPublication {
  project_id: number;
  project_name?: string;
  verified_at: string | null;
  verify_checked_at: string | null;
  verify_account: string | null;
}

export async function listPublications(db: Db, filter: { platform?: string; projectId?: number; limit?: number }) {
  // 게시 시각(예약이면 예약 시각) 순
  const rows = await all<PublicationRow>(
    db,
    `SELECT pub.*, p.name AS project_name FROM publications pub JOIN projects p ON p.id = pub.project_id
     WHERE (? IS NULL OR pub.platform = ?) AND (? IS NULL OR pub.project_id = ?)
     ORDER BY COALESCE(pub.published_at, pub.scheduled_at, pub.updated_at) DESC, pub.id DESC LIMIT ?`,
    filter.platform ?? null,
    filter.platform ?? null,
    filter.projectId ?? null,
    filter.projectId ?? null,
    filter.limit ?? 100,
  );
  return rows.map((r) => ({
    id: r.id,
    projectId: r.project_id,
    projectName: r.project_name,
    platform: r.platform,
    contentKey: r.content_key,
    title: r.title,
    status: r.status,
    generatedAt: r.generated_at,
    uploadStartedAt: r.upload_started_at,
    scheduledAt: r.scheduled_at,
    publishedAt: r.published_at,
    platformPostId: r.platform_post_id,
    platformUrl: r.platform_url,
    verificationStatus: r.verification_status,
    verifiedAt: r.verified_at,
    verifyCheckedAt: r.verify_checked_at,
    verifyCode: r.verify_code,
    verifyAccount: r.verify_account,
    source: r.source,
    failedStage: r.failed_stage,
    errorCode: r.error_code,
    safeErrorMessage: r.safe_error_message,
    retried: r.retried === 1,
    metrics: parseJson<Record<string, number>>(r.metrics_json, {}),
    updatedAt: r.updated_at,
  }));
}
export type PublicationDto = Awaited<ReturnType<typeof listPublications>>[number];
