import type { VerifyCode } from '../../../../shared/publications';
import type { AppDeps, Env, FetchFn } from '../../env';
import { all, stmt, type Db } from '../../lib/db';
import { youtubeId } from './sources';

/**
 * 게시물이 플랫폼에 실제로 올라와 있는지 HQ가 직접 확인한다. 지금은 YouTube만 가능하다.
 *  - YouTube oEmbed: 키가 필요 없고, 공개 영상이면 200, 없는 영상이면 404를 준다(2026-12-29 실제·가짜 ID로 확인).
 *  - TikTok oEmbed는 없는 영상 번호에도 200을 줘서 쓰지 않는다. Instagram·Threads·Facebook은 권한·수단이 없다(shared/publications.ts).
 * 읽기만 한다. 확인하지 못했다고 다시 게시하거나 실패로 바꾸지 않는다.
 */
export const VERIFY_BATCH = 2;
/** 확인하지 못했을 때 다시 볼 때까지의 간격과 횟수(하루 안에 끝난다) */
export const VERIFY_RETRY_HOURS = 3;
export const VERIFY_MAX_ATTEMPTS = 8;
const LOOKBACK_DAYS = 7;

export type VerifyOutcome = { ok: true; title: string | null; account: string | null } | { ok: false; code: VerifyCode };

export async function checkYoutube(fetchFn: FetchFn, videoId: string): Promise<VerifyOutcome> {
  const watch = encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`);
  let res: Response;
  try {
    res = await fetchFn(`https://www.youtube.com/oembed?format=json&url=${watch}`, {
      headers: { 'User-Agent': 'AI-Automation-HQ' },
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { ok: false, code: 'CHECK_FAILED' };
  }
  if (res.status === 200) {
    // 안내·로그인 화면을 200으로 주는 경우를 게시 확인으로 착각하지 않게 영상 정보가 있는지 본다
    const data = (await res.json().catch(() => null)) as { type?: unknown; title?: unknown; author_name?: unknown } | null;
    if (data?.type !== 'video' || typeof data.author_name !== 'string') return { ok: false, code: 'CHECK_FAILED' };
    return {
      ok: true,
      title: typeof data.title === 'string' ? data.title.slice(0, 200) : null,
      account: data.author_name.slice(0, 100),
    };
  }
  await res.body?.cancel();
  if (res.status === 404 || res.status === 400) return { ok: false, code: 'NOT_FOUND' };
  if (res.status === 401 || res.status === 403) return { ok: false, code: 'NOT_PUBLIC' };
  return { ok: false, code: 'CHECK_FAILED' };
}

/**
 * 게시됐다고 보고됐거나 예약 시각이 지난 YouTube 영상을 한 번에 몇 건만 확인한다.
 * 대상이 없으면 쿼리 1개로 끝난다. 게시 사건 시각(updated_at)은 바꾸지 않는다.
 */
export async function verifyPublications(env: Env, db: Db, deps: AppDeps): Promise<{ checked: number; verified: number }> {
  if (env.APP_MODE === 'demo') return { checked: 0, verified: 0 }; // 샘플 모드에서는 외부 호출을 하지 않는다
  const now = deps.now();
  const iso = now.toISOString();
  const rows = await all<{ id: number; status: string; platform_url: string }>(
    db,
    `SELECT id, status, platform_url FROM publications
     WHERE platform='youtube' AND platform_url IS NOT NULL AND verification_status != 'official_api_verified'
       AND (status='published' OR (status='scheduled' AND scheduled_at <= ?))
       AND COALESCE(published_at, scheduled_at) >= ? AND verify_attempts < ?
       AND (verify_checked_at IS NULL OR verify_checked_at <= ?)
     ORDER BY verify_attempts, id DESC LIMIT ?`,
    iso,
    new Date(now.getTime() - LOOKBACK_DAYS * 86_400_000).toISOString(),
    VERIFY_MAX_ATTEMPTS,
    new Date(now.getTime() - VERIFY_RETRY_HOURS * 3600_000).toISOString(),
    VERIFY_BATCH,
  );
  if (!rows.length) return { checked: 0, verified: 0 };
  let verified = 0;
  const writes = [];
  for (const r of rows) {
    const id = youtubeId(r.platform_url);
    const out: VerifyOutcome = id ? await checkYoutube(deps.fetch, id) : { ok: false, code: 'NOT_FOUND' };
    if (out.ok) {
      verified++;
      writes.push(
        stmt(
          db,
          `UPDATE publications SET status='published', published_at=COALESCE(published_at, scheduled_at), title=COALESCE(title, ?),
             verification_status='official_api_verified', verified_at=?, verify_checked_at=?, verify_attempts=verify_attempts+1,
             verify_code=NULL, verify_account=? WHERE id=? AND status=?`,
          out.title,
          iso,
          iso,
          out.account,
          r.id,
          r.status,
        ),
      );
    } else
      writes.push(
        stmt(
          db,
          `UPDATE publications SET verify_checked_at=?, verify_attempts=verify_attempts+1, verify_code=? WHERE id=?`,
          iso,
          out.code,
          r.id,
        ),
      );
  }
  await db.batch(writes);
  return { checked: rows.length, verified };
}
