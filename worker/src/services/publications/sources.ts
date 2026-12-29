import type { Platform, PublicationStage } from '../../../../shared/constants';
import type { VerifyCode } from '../../../../shared/publications';
import { addDays, localDateString, zonedToUtc } from '../../lib/time';

/**
 * 저장소가 이미 남기고 있는 게시 기록을 읽는 규칙(순수 함수).
 * 다른 저장소의 코드는 바꾸지 않는다. 형식이 다르면 고쳐 읽지 않고 그 줄·항목만 건너뛴다.
 * 여기서 얻은 값은 모두 '프로젝트의 보고'다. 플랫폼에서 확인한 것으로 취급하지 않는다(확인은 verify.ts).
 * 글 본문·이미지·오류 원문은 가져오지 않는다. 제목, 상태, 시각, 게시물 ID·주소, 오류 코드만 읽는다.
 */
export interface SourceRecord {
  contentKey: string;
  title?: string;
  status: PublicationStage;
  /** 이 상태가 된 시각(ISO). 게시 시각을 따로 모르면 게시 시각으로도 쓴다 */
  at: string;
  scheduledAt?: string;
  publishedAt?: string;
  platformPostId?: string;
  platformUrl?: string;
  errorCode?: string;
  message?: string;
  verifyCode?: VerifyCode;
}
export interface ParseContext {
  now: Date;
  tz: string;
}
export interface FileSource {
  kind: 'file';
  platform: Platform;
  path: string;
  ref: string;
  parse(text: string, ctx: ParseContext): SourceRecord[];
}
export interface LogSource {
  kind: 'log';
  platform: Platform;
  /** 게시와 관련 없는 실행이면 null */
  parse(log: string, ctx: ParseContext): SourceRecord | null;
}

/** 지난 기록을 어디까지 가져올지(일). 처음 연결할 때 오래된 글이 한꺼번에 쏟아지지 않게 한다. */
export const COLLECT_PAST_DAYS = 14;
/** 앞으로 예약된 글은 며칠 뒤까지 보여 줄지 */
export const COLLECT_FUTURE_DAYS = 7;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, max = 200): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;
const iso = (v: unknown): string | undefined => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? undefined : new Date(t).toISOString();
};
const DATE = /^\d{4}-\d\d-\d\d$/;
const code = (v: unknown): string | undefined =>
  typeof v === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(v) ? v : undefined;
/** 정해 둔 플랫폼 주소만 받는다. 로그·파일에 섞인 다른 주소가 화면의 링크가 되지 않게 한다. */
function postUrl(v: unknown, hosts: string[]): string | undefined {
  if (typeof v !== 'string' || v.length > 500) return undefined;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !u.username && hosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))
      ? u.href
      : undefined;
  } catch {
    return undefined;
  }
}
const localTime = (date: string, hour: number, minute: number, tz: string): string => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return zonedToUtc(y, m, d, hour, minute, tz).toISOString();
};
const parseArray = (raw: string): Obj[] => {
  const v: unknown = JSON.parse(raw);
  if (!Array.isArray(v)) throw new SyntaxError('배열이 아님');
  return v.filter(isObj);
};
const windowOf = ({ now, tz }: ParseContext) => {
  const today = localDateString(now, tz);
  return { from: addDays(today, -COLLECT_PAST_DAYS), to: addDays(today, COLLECT_FUTURE_DAYS) };
};

// ---------------- 귀여운 조랭이(ImJR) → TikTok ----------------
/** "12월 29일 07:30"에는 연도가 없다. 작업 날짜의 연도를 쓰고, 12월에 만들어 1월에 올리는 경우만 다음 해로 본다. */
export function imjrPostAt(label: unknown, jobDate: string, tz: string): string | undefined {
  const m = typeof label === 'string' ? /^(\d{1,2})월 (\d{1,2})일 (\d{1,2}):(\d\d)$/.exec(label.trim()) : null;
  if (!m) return undefined;
  const [, month, day, hour, minute] = m.map(Number) as [number, number, number, number, number];
  const year = Number(jobDate.slice(0, 4)) + (month < Number(jobDate.slice(5, 7)) ? 1 : 0);
  return zonedToUtc(year, month, day, hour, minute, tz).toISOString();
}

export function parseImjrJobs(raw: string, ctx: ParseContext): SourceRecord[] {
  const { from } = windowOf(ctx);
  return parseArray(raw).flatMap((j): SourceRecord[] => {
    const id = text(j.id, 40);
    const date = text(j.date, 10);
    const at = iso(j.updated_at) ?? iso(j.created_at);
    if (!id || !date || !DATE.test(date) || date < from || !at) return [];
    const base = { contentKey: id, title: text(isObj(j.metadata) ? j.metadata.video_title : undefined), at };
    const scheduledAt = imjrPostAt(j.post_at, date, ctx.tz);
    switch (j.status) {
      case 'POSTED':
        // 실제 게시 시각은 남지 않는다. 예약 게시면 예약 시각에 올라간 것으로 적고, 아니면 기록 시각을 쓴다
        return [
          {
            ...base,
            status: 'published',
            scheduledAt,
            publishedAt: scheduledAt && scheduledAt <= at ? scheduledAt : at,
            platformUrl: postUrl(j.post_url, ['tiktok.com']),
          },
        ];
      case 'SENT_TO_TIKTOK':
        return j.delivery === 'buffer'
          ? [{ ...base, status: 'scheduled', scheduledAt: scheduledAt ?? at }]
          : [{ ...base, status: 'scheduled', verifyCode: 'WAITING_USER' }];
      case 'HOLD':
      case 'REJECTED':
        return [{ ...base, status: 'blocked', errorCode: code(j.error_code) }];
      case 'FAILED':
        return [{ ...base, status: 'failed', errorCode: code(j.error_code) ?? 'FAILED' }];
      case 'READY':
        // 영상은 됐는데 보내지 못한 경우만 기록한다. 아직 보내지 않은 영상은 게시 기록이 아니다
        if (j.tiktok_sent === 'UNCERTAIN') return [{ ...base, status: 'verification_pending', errorCode: code(j.error_code) }];
        return j.tiktok_sent === 'FAILED'
          ? [{ ...base, status: 'failed', errorCode: code(j.error_code) ?? 'POST_FAILED' }]
          : [];
      default:
        return []; // 아직 만드는 중인 작업
    }
  });
}

// ---------------- 하루발견(haru-discovery) → Facebook 프로필 ----------------
/** 예약 글은 매일 07:00(한국 시간)에 올라간다(저장소 README). 기록에는 날짜만 있다. */
const HARU_HOUR = 7;
export function parseHaruHistory(raw: string, ctx: ParseContext): SourceRecord[] {
  const { from, to } = windowOf(ctx);
  return parseArray(raw).flatMap((r): SourceRecord[] => {
    const date = text(r.date, 10);
    if (!date || !DATE.test(date) || date < from || date > to) return [];
    const planned = localTime(date, HARU_HOUR, 0, ctx.tz);
    const at = iso(r.published_at) ?? iso(r.marked_at) ?? planned;
    const base = { contentKey: date, title: text(r.title), at };
    switch (r.status) {
      case 'PUBLISHED':
        return [
          {
            ...base,
            status: 'published',
            publishedAt: at,
            platformPostId: text(r.facebook_post_id, 100),
            platformUrl: postUrl(r.permalink, ['facebook.com']),
          },
        ];
      case 'SCHEDULED':
        // 개인 프로필 예약이라 올라간 뒤에도 기록이 바뀌지 않는다. 지연으로 오해하지 않게 '확인 방법 없음'을 함께 남긴다
        return [{ ...base, status: 'scheduled', scheduledAt: planned, verifyCode: 'NO_CHECK_METHOD' }];
      case 'UNCERTAIN':
        return [{ ...base, status: 'verification_pending' }];
      case 'FAILED':
        return [{ ...base, status: 'failed', errorCode: 'FAILED' }];
      default:
        return []; // PREPARED: 만들어만 둔 글
    }
  });
}

// ---------------- 팩폭AI(FactBokAI) → Instagram ----------------
/** 하루에 여러 번 돌며 한 줄씩 쌓인다. 뒤쪽만 읽으면 충분하다. */
const FACTBOK_TAIL_LINES = 200;
export function parseFactbokRuns(raw: string, ctx: ParseContext): SourceRecord[] {
  const { from } = windowOf(ctx);
  const out = new Map<string, SourceRecord>();
  for (const line of raw.split('\n').slice(-FACTBOK_TAIL_LINES - 1)) {
    let r: unknown;
    try {
      r = line.trim() ? JSON.parse(line) : null;
    } catch {
      continue; // 쓰다 만 줄
    }
    if (!isObj(r) || r.kind !== 'card') continue;
    const key = text(r.content_id, 100);
    const date = text(r.date, 10);
    const at = iso(r.at);
    if (!key || !date || !DATE.test(date) || date < from || !at) continue;
    if (out.get(key)?.status === 'published') continue; // 먼저 올라간 기록이 진짜 게시 시각이다
    const outcome = /^([A-Z_]{3,40}):/.exec(typeof r.message === 'string' ? r.message : '')?.[1];
    const title = `${key.replace(/^\d{4}-\d\d-\d\d-/, '').replaceAll('_', ' ')}${r.output === 'reels' ? ' · 릴스' : ' · 카드뉴스'}`;
    if (outcome === 'PUBLISHED')
      out.set(key, { contentKey: key, title, status: 'published', at, publishedAt: at, platformPostId: text(r.media_id, 100) });
    else if (outcome && ['BLOCKED', 'ACCOUNT_BLOCKED', 'PUBLISH_FAILED', 'FAILED'].includes(outcome))
      out.set(key, { contentKey: key, title, status: 'failed', at, errorCode: outcome });
    // SKIP(이미 게시됨)은 새 게시가 아니므로 세지 않는다
  }
  return [...out.values()];
}

// ---------------- 로그에서 읽는 저장소 ----------------
/** 줄 앞에는 GitHub가 붙인 시각만 허용한다(스크립트 원문에 적힌 같은 글자와 구분). */
const GH_TIME = String.raw`^\uFEFF?(\d{4}-\d\d-\d\dT[\d:.]+Z) `;
const lastMatch = (log: string, re: RegExp): RegExpExecArray | null => {
  let last: RegExpExecArray | null = null;
  for (const m of log.matchAll(re)) last = m as RegExpExecArray;
  return last;
};

/** 이슈플로우(IssueFlow-) → Threads. "9~10. 게시 결과: PUBLISHED <ID> <주소> — 게시 완료" */
export function parseIssueflowLog(log: string, ctx: ParseContext): SourceRecord | null {
  const m = lastMatch(
    log,
    new RegExp(String.raw`${GH_TIME}(?:\d\d:\d\d:\d\d INFO )?9~10\. 게시 결과: ([A-Z_]+) (\S*) (\S*) — (.*)$`, 'gm'),
  );
  const at = iso(m?.[1]);
  if (!m || !at) return null;
  const [, , status, postId, link, detail] = m as unknown as [string, string, string, string, string, string];
  const title =
    lastMatch(log, new RegExp(String.raw`${GH_TIME}(?:\d\d:\d\d:\d\d INFO )?2~4\. 오늘 콘텐츠 \d+ 이어서 처리 \([A-Z_]+, (.+)\)\s*$`, 'gm'))?.[2] ??
    lastMatch(log, new RegExp(String.raw`${GH_TIME}(?:\d\d:\d\d:\d\d INFO )?2\. 주제: \[[^\]]*\] (.+)$`, 'gm'))?.[2];
  // 하루 1개만 올리는 저장소라 날짜가 콘텐츠를 구분한다. 재시도해도 같은 기록이 된다
  const base = { contentKey: localDateString(new Date(at), ctx.tz), title: text(title), at };
  const errorCode = code(/^([a-z_]+):/.exec(detail)?.[1])?.toUpperCase();
  switch (status) {
    case 'PUBLISHED':
      return {
        ...base,
        status: 'published',
        platformPostId: text(postId, 100),
        platformUrl: postUrl(link, ['threads.com', 'threads.net']),
      };
    case 'FAILED':
      return { ...base, status: 'failed', errorCode: errorCode ?? 'FAILED' };
    case 'UNCERTAIN':
      return { ...base, status: 'verification_pending' };
    case 'BLOCKED':
    case 'REVIEW_REQUIRED':
      return { ...base, status: 'blocked', errorCode: status };
    default:
      return null; // 이미 게시됨·예행연습·처리 중은 새 게시가 아니다
  }
}

/** 기묘한 기록(StrangeRecords) → YouTube. 실행이 남긴 OPS_SUMMARY_JSON 한 줄 */
export function parseStrangeRecordsLog(log: string): SourceRecord | null {
  const m = lastMatch(log, new RegExp(String.raw`${GH_TIME}OPS_SUMMARY_JSON=(\{.*)$`, 'gm'));
  let s: unknown;
  try {
    s = m ? JSON.parse(m[2]!) : null;
  } catch {
    return null;
  }
  if (!isObj(s) || s.schema !== 1 || !isObj(s.job)) return null;
  const key = text(s.job.id, 60);
  const at = iso(s.generated_at_kst);
  // 예행연습·업로드를 끈 실행은 게시 기록이 아니다
  if (!key || !at || s.job.mode !== 'production' || s.job.upload_enabled !== true) return null;
  const title = lastMatch(log, /제작 이력 저장: (.+) \(https:\/\/\S+\)\s*$/gm)?.[1];
  const base = { contentKey: key, title: text(title), at };
  if (isObj(s.upload)) {
    const url = postUrl(s.upload.url, ['youtube.com', 'youtu.be']);
    const publishAt = iso(s.upload.publish_at);
    const post = { platformUrl: url, platformPostId: youtubeId(url) ?? undefined };
    if (s.upload.privacy_status === 'public')
      return { ...base, ...post, status: 'published', scheduledAt: publishAt, publishedAt: publishAt };
    // 예약 시각이 지났어도 공개됐다는 기록이 없으면 게시로 치지 않는다. verify.ts가 플랫폼에서 확인한다
    if (publishAt) return { ...base, ...post, status: 'scheduled', scheduledAt: publishAt };
    return { ...base, ...post, status: 'blocked', errorCode: 'NOT_PUBLIC' }; // 비공개로 올라가 아무도 볼 수 없다
  }
  if (s.job.status === 'review_needed') return { ...base, status: 'blocked', errorCode: 'REVIEW_NEEDED' };
  if (s.job.status === 'failed') return { ...base, status: 'failed', errorCode: code(s.error_class) ?? 'FAILED' };
  return null;
}

/** 유튜브 주소에서 영상 ID(11자)만 꺼낸다. 유튜브 주소가 아니면 null */
export function youtubeId(url: string | null | undefined): string | null {
  const m = /^https:\/\/(?:(?:www\.|m\.)?youtube\.com\/(?:shorts\/|watch\?(?:[^#]*&)?v=)|youtu\.be\/)([A-Za-z0-9_-]{11})(?:[?&#/]|$)/.exec(url ?? '');
  return m?.[1] ?? null;
}

/** 저장소 이름 → 게시 기록을 읽는 방법. 여기에 없는 저장소는 게시 추적 대상이 아니다. */
export const PUBLICATION_SOURCES: Record<string, FileSource | LogSource> = {
  ImJR: { kind: 'file', platform: 'tiktok', path: 'animal_video_jobs.json', ref: 'state', parse: parseImjrJobs },
  'haru-discovery': { kind: 'file', platform: 'facebook', path: 'history.json', ref: 'state', parse: parseHaruHistory },
  FactBokAI: { kind: 'file', platform: 'instagram', path: 'data/runs.jsonl', ref: 'state', parse: parseFactbokRuns },
  'IssueFlow-': { kind: 'log', platform: 'threads', parse: parseIssueflowLog },
  StrangeRecords: { kind: 'log', platform: 'youtube', parse: parseStrangeRecordsLog },
};

export const publicationSource = (repo: string | null): FileSource | LogSource | null =>
  repo && Object.hasOwn(PUBLICATION_SOURCES, repo) ? PUBLICATION_SOURCES[repo]! : null;
