import type { PublicationStage, VerificationSource } from '../../../../shared/constants';
import type { PublicationOrigin, VerifyCode } from '../../../../shared/publications';
import { redact } from '../../security/redact';

/**
 * 게시 기록 1건의 상태 전이(순수 함수).
 *  - 상태는 앞으로만 간다. 늦게 도착한 옛 소식이 '게시됨'을 '업로드 중'으로 되돌리지 못한다.
 *  - 실패·보류에서 벗어나려면 새 시도(다른 실행 또는 retried)이거나 실제로 게시됐다는 보고여야 한다.
 *  - 게시 시각이 미래인 '게시 완료' 보고는 예약으로 기록한다.
 *  - 플랫폼에서 직접 확인한 결과는 프로젝트 보고로 덮지 않는다.
 *  - 달라진 것이 없으면 null을 돌려주고, 부르는 쪽은 아무것도 쓰지 않는다(D1 하루 쓰기 한도).
 */
export interface PublicationRecord {
  title: string | null;
  status: string;
  generated_at: string | null;
  upload_started_at: string | null;
  scheduled_at: string | null;
  published_at: string | null;
  platform_post_id: string | null;
  platform_url: string | null;
  verification_status: string;
  verify_code: string | null;
  failed_stage: string | null;
  error_code: string | null;
  safe_error_message: string | null;
  retried: number;
  metrics_json: string;
  source: string;
  run_ref: string | null;
  updated_at: string;
}
export const RECORD_COLUMNS = [
  'title',
  'status',
  'generated_at',
  'upload_started_at',
  'scheduled_at',
  'published_at',
  'platform_post_id',
  'platform_url',
  'verification_status',
  'verify_code',
  'failed_stage',
  'error_code',
  'safe_error_message',
  'retried',
  'metrics_json',
  'source',
  'run_ref',
  'updated_at',
] as const satisfies readonly (keyof PublicationRecord)[];

export interface PublicationInput {
  status: PublicationStage;
  /** 사건이 일어난 시각(ISO) */
  at: string;
  title?: string;
  scheduledAt?: string;
  publishedAt?: string;
  platformPostId?: string;
  platformUrl?: string;
  errorCode?: string;
  message?: string;
  retried?: boolean;
  metrics?: Record<string, number>;
  verifyCode?: VerifyCode;
  /** 게시 완료일 때의 확인 수준 */
  verification: VerificationSource;
  source: PublicationOrigin;
  runRef?: string;
  /** 저장소에 적힌 '현재 상태'를 읽은 값. 실패에서 다시 예약으로 돌아간 것도 그대로 믿는다 */
  snapshot?: boolean;
}

const RANK: Record<string, number> = {
  planned: 0,
  generating: 1,
  generated: 2,
  uploading: 3,
  scheduled: 4,
  verification_pending: 5,
  published: 6,
};
const STOPPED = new Set(['failed', 'blocked']);
/** 서로 다른 시계의 오차. 이보다 뒤의 게시 시각은 '아직 일어나지 않은 일'로 본다 */
const CLOCK_SKEW_MS = 5 * 60_000;

/** 시각을 UTC로 맞추고, 미래에 올라갈 글을 '게시 완료'로 보고한 경우 예약으로 바꾼다. */
export function normalizeInput(raw: PublicationInput, now: Date): PublicationInput {
  const utc = (v: string | undefined) => (v ? new Date(v).toISOString() : undefined);
  const nowIso = now.toISOString();
  const at = utc(raw.at)!;
  const ev: PublicationInput = {
    ...raw,
    at: at > nowIso ? nowIso : at,
    scheduledAt: utc(raw.scheduledAt),
    publishedAt: utc(raw.publishedAt),
  };
  if (ev.status !== 'published') return { ...ev, publishedAt: undefined };
  const when = ev.publishedAt ?? ev.scheduledAt;
  return when && Date.parse(when) > now.getTime() + CLOCK_SKEW_MS
    ? { ...ev, status: 'scheduled', scheduledAt: when, publishedAt: undefined }
    : ev;
}

export function acceptsTransition(
  cur: Pick<PublicationRecord, 'status' | 'updated_at' | 'run_ref'>,
  ev: PublicationInput,
): boolean {
  if (ev.status === 'published') return true;
  if (cur.status === 'published') return false;
  if (ev.at < cur.updated_at) return false;
  const newAttempt = ev.snapshot || ev.retried || (!!ev.runRef && !!cur.run_ref && ev.runRef !== cur.run_ref);
  if (STOPPED.has(ev.status)) return true;
  if (STOPPED.has(cur.status)) return !!newAttempt;
  return !!newAttempt || (RANK[ev.status] ?? 0) >= (RANK[cur.status] ?? 0);
}

/** 이미 정규화된 사건을 현재 기록에 합친다. 바뀌는 것이 없으면 null */
export function mergePublication(cur: PublicationRecord | null, ev: PublicationInput): PublicationRecord | null {
  const published = ev.status === 'published';
  const stamp = (stage: PublicationStage) => (ev.status === stage ? ev.at : null);
  const metrics = ev.metrics && Object.keys(ev.metrics).length ? JSON.stringify(ev.metrics) : null;
  const message = ev.message ? redact(ev.message, 300) : null;
  if (!cur)
    return {
      title: ev.title ?? null,
      status: ev.status,
      generated_at: stamp('generated'),
      upload_started_at: stamp('uploading'),
      scheduled_at: ev.scheduledAt ?? null,
      published_at: published ? (ev.publishedAt ?? ev.at) : null,
      platform_post_id: ev.platformPostId ?? null,
      platform_url: ev.platformUrl ?? null,
      verification_status: published ? ev.verification : 'unverified',
      verify_code: ev.verifyCode ?? null,
      failed_stage: ev.status === 'failed' ? 'unknown' : null,
      error_code: ev.errorCode ?? null,
      safe_error_message: message,
      retried: ev.retried ? 1 : 0,
      metrics_json: metrics ?? '{}',
      source: ev.source,
      run_ref: ev.runRef ?? null,
      updated_at: ev.at,
    };

  const blanks = {
    title: cur.title ?? ev.title ?? null,
    platform_post_id: cur.platform_post_id ?? ev.platformPostId ?? null,
    platform_url: cur.platform_url ?? ev.platformUrl ?? null,
  };
  let next: PublicationRecord;
  if (!acceptsTransition(cur, ev)) {
    next = { ...cur, ...blanks }; // 단계는 그대로 두고 비어 있던 칸만 채운다
  } else if (published && cur.status === 'published') {
    // 같은 게시를 다시 보고했다. 먼저 올라간 시각과 이미 확인한 결과를 지킨다
    next = {
      ...cur,
      ...blanks,
      title: ev.title ?? cur.title,
      scheduled_at: ev.scheduledAt ?? cur.scheduled_at,
      published_at: ev.publishedAt ?? (cur.published_at && cur.published_at <= ev.at ? cur.published_at : ev.at),
      verification_status: cur.verification_status === 'unverified' ? ev.verification : cur.verification_status,
      metrics_json: metrics ?? cur.metrics_json,
    };
  } else {
    next = {
      title: ev.title ?? cur.title,
      status: ev.status,
      generated_at: cur.generated_at ?? stamp('generated'),
      upload_started_at: cur.upload_started_at ?? stamp('uploading'),
      scheduled_at: ev.scheduledAt ?? cur.scheduled_at,
      published_at: published ? (ev.publishedAt ?? ev.at) : cur.published_at,
      platform_post_id: ev.platformPostId ?? cur.platform_post_id,
      platform_url: ev.platformUrl ?? cur.platform_url,
      verification_status: published ? ev.verification : 'unverified',
      verify_code: ev.verifyCode ?? null,
      failed_stage: ev.status === 'failed' && cur.status !== 'failed' ? cur.status : cur.failed_stage,
      error_code: ev.errorCode ?? null,
      safe_error_message: message,
      retried: Math.max(cur.retried, ev.retried ? 1 : 0),
      metrics_json: metrics ?? cur.metrics_json,
      source: ev.source,
      run_ref: ev.runRef ?? cur.run_ref,
      updated_at: ev.at > cur.updated_at ? ev.at : cur.updated_at,
    };
  }
  return RECORD_COLUMNS.every((k) => next[k] === cur[k]) ? null : next;
}
