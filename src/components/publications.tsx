import { PLATFORM_LABEL, type Platform } from '@shared/constants';
import {
  PUBLICATION_STATE_LABEL,
  publicationReason,
  publicationState,
  publicationTime,
  type PublicationState,
} from '@shared/publications';
import { fmtDateTime } from '@/lib/format';
import type { PublicationDto } from '@/types/api';
import { Badge, ExternalLink, type Tone } from './ui';

export const STATE_TONE: Record<PublicationState, Tone> = {
  verified: 'ok',
  reported: 'brand',
  unconfirmed: 'neutral',
  missing: 'warn',
  scheduled: 'neutral',
  awaiting: 'warn',
  unknown: 'neutral',
  progress: 'brand',
  failed: 'fail',
  blocked: 'neutral',
};

export const platformLabel = (p: string) => PLATFORM_LABEL[p as Platform] ?? p;

export function PublicationStateBadge({ state }: { state: PublicationState }) {
  return <Badge tone={STATE_TONE[state]}>{PUBLICATION_STATE_LABEL[state]}</Badge>;
}

/** 게시 1건 한 줄: 상태 · 시각 · 제목. 확인되지 않았으면 이유를 함께 적는다. */
export function PublicationLine({ p }: { p: { title: string | null; state: PublicationState; reason: string | null; at: string; url: string | null } }) {
  return (
    <>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <PublicationStateBadge state={p.state} />
        <span className="tabular text-xs text-ink-mute">{fmtDateTime(p.at)}</span>
        <span className="min-w-0 break-words">{p.title ?? '제목 없음'}</span>
        {p.url && <ExternalLink href={p.url}>게시물</ExternalLink>}
      </p>
      {p.reason && <p className="mt-0.5 text-xs text-ink-mute">{p.reason}</p>}
    </>
  );
}

/** API의 게시 기록 → 화면용 한 줄 */
export function toLine(p: PublicationDto, now = Date.now()) {
  return {
    id: p.id,
    title: p.title ?? p.contentKey,
    state: publicationState(p, now),
    reason: publicationReason(p, now) ?? (p.status === 'failed' || p.status === 'blocked' ? (p.safeErrorMessage ?? p.errorCode) : null),
    at: publicationTime(p),
    url: p.platformUrl,
  };
}
