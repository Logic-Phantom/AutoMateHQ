import type { ApiErrorCode } from '../../../../shared/constants';
import { all, type Db, type DbRunResult, type DbStatement } from '../../lib/db';
import { localDateString } from '../../lib/time';
import { getSetting, settingStmt } from '../../repositories/common';
import type { ProjectRow } from '../../repositories/projects';
import { GithubApiError, type GithubClient } from '../github/client';
import { publicationSource, type FileSource, type SourceRecord } from './sources';
import { STORED_COLUMNS, writePublicationStmt, type StoredPublication } from './service';
import { mergePublication, normalizeInput, type PublicationInput } from './state';

/**
 * 저장소가 남긴 게시 기록 수집. GitHub 동기화 뒤에 붙는 덤이라 실패해도 동기화·연동 상태·프로젝트 판정을 바꾸지 않는다.
 *  - 파일을 남기는 저장소: state 브랜치 파일을 ETag로 읽는다. 바뀌지 않았으면 D1에 아무것도 쓰지 않는다.
 *  - 로그에만 남기는 저장소: 실행 요약을 읽으려고 이미 받은 로그에서 함께 꺼낸다(추가 호출 없음).
 */
const MAX_FILE_BYTES = 1_500_000;

export interface CollectCursor {
  etag: string | null;
  /** 마지막으로 전체를 읽은 현지 날짜. 날짜가 바뀌면 가져올 기간이 달라지므로 다시 읽는다 */
  day: string | null;
  /** 마지막 시도의 오류. 정상이면 null */
  code: ApiErrorCode | 'INVALID_FORMAT' | null;
}
export const collectCursorKey = (projectId: number) => `publication_collect:${projectId}`;
const EMPTY: CollectCursor = { etag: null, day: null, code: null };
export const getCollectCursor = (db: Db, projectId: number) => getSetting<CollectCursor>(db, collectCursorKey(projectId), EMPTY);

/**
 * 읽은 기록을 저장한다. 달라진 행만 쓰고, 함께 저장할 것(extra)이 있으면 한 batch로 묶는다(호출당 쿼리 한도).
 * 그 사이 다른 요청이 먼저 바꾼 행이 있으면 complete=false.
 */
export async function storeRecords(
  db: Db,
  projectId: number,
  platform: string,
  records: SourceRecord[],
  now: Date,
  origin: Pick<PublicationInput, 'source' | 'runRef' | 'snapshot'>,
  extra: DbStatement[] = [],
): Promise<{ written: number; complete: boolean }> {
  const rows = records.length
    ? await all<StoredPublication>(
        db,
        `SELECT ${STORED_COLUMNS} FROM publications WHERE project_id=? AND platform=? AND content_key IN (SELECT value FROM json_each(?))`,
        projectId,
        platform,
        JSON.stringify(records.map((r) => r.contentKey)),
      )
    : [];
  const byKey = new Map(rows.map((r) => [r.content_key, r]));
  const writes = records.flatMap((r) => {
    const cur = byKey.get(r.contentKey) ?? null;
    const next = mergePublication(cur, normalizeInput({ ...r, ...origin, verification: 'heartbeat_reported' }, now));
    return next ? [writePublicationStmt(db, projectId, { platform, contentKey: r.contentKey }, cur, next, now)] : [];
  });
  if (!writes.length && !extra.length) return { written: 0, complete: true };
  const results = (await db.batch([...writes, ...extra])) as DbRunResult[];
  const written = results.slice(0, writes.length).filter((r) => r.meta.changes > 0).length;
  return { written, complete: written === writes.length };
}

async function collectFile(db: Db, gh: GithubClient, p: ProjectRow, src: FileSource, now: Date): Promise<string> {
  const cursor = await getCollectCursor(db, p.id);
  const day = localDateString(now, p.timezone);
  const key = collectCursorKey(p.id);
  /** 달라졌을 때만 저장한다 */
  const save = (next: CollectCursor) =>
    JSON.stringify(next) === JSON.stringify(cursor) ? [] : [settingStmt(db, key, next, now)];
  let file: Awaited<ReturnType<GithubClient['getTextFile']>>;
  try {
    file = await gh.getTextFile(p.repo_owner!, p.repo_name!, src, {
      etag: cursor.day === day ? cursor.etag : null,
      maxBytes: MAX_FILE_BYTES,
    });
  } catch (err) {
    if (!(err instanceof GithubApiError)) throw err;
    for (const s of save({ ...cursor, code: err.code })) await s.run();
    return err.code;
  }
  if (!file) {
    for (const s of save({ ...cursor, code: null })) await s.run();
    return 'unchanged';
  }
  let records: SourceRecord[];
  try {
    records = src.parse(file.text, { now, tz: p.timezone });
  } catch {
    // 형식이 달라졌다. 같은 파일을 매번 다시 해석하지 않게 etag는 남긴다
    for (const s of save({ etag: file.etag, day, code: 'INVALID_FORMAT' })) await s.run();
    return 'invalid';
  }
  const origin = { source: 'repo_state', snapshot: true } as const;
  const { written, complete } = await storeRecords(db, p.id, src.platform, records, now, origin, save({ etag: file.etag, day, code: null }));
  if (!complete) await settingStmt(db, key, { etag: null, day, code: null }, now).run(); // 다음에 다시 읽어 마저 저장한다
  return `written:${written}`;
}

/** 파일로 기록을 남기는 저장소만 처리한다. 그 밖의 저장소면 아무 일도 하지 않는다. */
export async function collectPublications(db: Db, gh: GithubClient, p: ProjectRow, now: Date): Promise<string | null> {
  const src = publicationSource(p.repo_name);
  return p.repo_owner && src?.kind === 'file' ? collectFile(db, gh, p, src, now) : null;
}

/** 이미 받은 실행 로그에서 게시 결과를 꺼내 저장한다. */
export async function collectFromLog(db: Db, p: ProjectRow, log: string, runRef: string, now: Date): Promise<number> {
  const src = publicationSource(p.repo_name);
  const record = src?.kind === 'log' ? src.parse(log, { now, tz: p.timezone }) : null;
  if (!src || !record) return 0;
  return (await storeRecords(db, p.id, src.platform, [record], now, { source: 'run_log', runRef })).written;
}
