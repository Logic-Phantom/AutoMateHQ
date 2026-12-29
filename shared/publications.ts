/**
 * 게시 추적 공용 정의. 화면·Worker·보고서가 같은 기준으로 "예약 / 보고됨 / 실제 확인"을 구분한다.
 *  - 게시 예약은 게시 완료가 아니다.
 *  - 프로젝트가 남긴 기록(Heartbeat·저장소 기록·실행 로그)은 '보고'이고, HQ가 플랫폼을 직접 조회한 것만 '확인'이다.
 */
import type { Platform, PublicationStage } from './constants';

/** 기록을 어디서 얻었는가 */
export const PUBLICATION_ORIGINS = ['heartbeat', 'repo_state', 'run_log'] as const;
export type PublicationOrigin = (typeof PUBLICATION_ORIGINS)[number];
export const PUBLICATION_ORIGIN_LABEL: Record<PublicationOrigin, string> = {
  heartbeat: '프로그램이 직접 보고',
  repo_state: '저장소에 남긴 기록',
  run_log: '실행 로그',
};

/** 아직 확인되지 않은 이유 */
export const VERIFY_CODES = ['NO_CHECK_METHOD', 'WAITING_USER', 'NOT_FOUND', 'NOT_PUBLIC', 'CHECK_FAILED'] as const;
export type VerifyCode = (typeof VERIFY_CODES)[number];
export const VERIFY_CODE_LABEL: Record<VerifyCode, string> = {
  NO_CHECK_METHOD: '올라갔는지 자동으로 확인할 방법이 없습니다. 직접 확인해 주세요.',
  WAITING_USER: '앱에 초안으로 보냈습니다. 직접 게시해야 올라갑니다.',
  NOT_FOUND: '플랫폼에서 게시물을 찾을 수 없습니다. 지워졌거나 비공개일 수 있습니다.',
  NOT_PUBLIC: '비공개이거나 플랫폼이 조회를 거절했습니다.',
  CHECK_FAILED: '플랫폼 조회에 실패했습니다. 나중에 다시 확인합니다.',
};

/** 플랫폼별로 HQ가 직접 확인할 수 있는가. 못 하면 이유를 화면에 그대로 보여 준다. */
export const PLATFORM_CHECK: Record<Platform, { direct: boolean; note: string }> = {
  youtube: { direct: true, note: 'HQ가 YouTube 공개 조회로 영상이 실제로 올라와 있는지 확인합니다.' },
  instagram: { direct: false, note: 'Instagram 조회 권한이 HQ에 없어 프로젝트가 보고한 결과까지만 알 수 있습니다.' },
  threads: { direct: false, note: 'Threads 조회 권한이 HQ에 없어 프로젝트가 보고한 결과까지만 알 수 있습니다.' },
  tiktok: {
    direct: false,
    note: 'TikTok 공개 조회는 없는 영상에도 정상으로 답해 확인에 쓸 수 없습니다. 프로젝트가 보고한 결과까지만 알 수 있습니다.',
  },
  facebook: { direct: false, note: 'Facebook 개인 프로필 글은 조회할 공식 방법이 없습니다.' },
  other: { direct: false, note: '이 플랫폼은 HQ가 직접 확인하는 방법이 없습니다.' },
};

/**
 * 사람이 읽는 게시 상태. 저장된 단계(status)와 확인 결과, 현재 시각으로 계산한다(DB에는 저장하지 않는다).
 * awaiting: 예약 시각이 지났는데 결과 보고가 아직 없음 / unknown: 예약 시각이 지났고 자동으로 확인할 방법이 없음
 */
export const PUBLICATION_STATES = [
  'verified',
  'reported',
  'unconfirmed',
  'missing',
  'scheduled',
  'awaiting',
  'unknown',
  'progress',
  'failed',
  'blocked',
] as const;
export type PublicationState = (typeof PUBLICATION_STATES)[number];
export const PUBLICATION_STATE_LABEL: Record<PublicationState, string> = {
  verified: '실제 게시 확인',
  reported: '게시 완료 보고됨',
  unconfirmed: '게시 확인 안 됨',
  missing: '게시물 안 보임',
  scheduled: '예약됨',
  awaiting: '게시 확인 대기',
  unknown: '예약 시각 지남 · 확인 불가',
  progress: '진행 중',
  failed: '게시 실패',
  blocked: '보류·취소',
};

export interface PublicationLike {
  status: string;
  verificationStatus: string;
  scheduledAt: string | null;
  verifyCode: string | null;
}

export function publicationState(p: PublicationLike, now: Date | number): PublicationState {
  switch (p.status as PublicationStage) {
    case 'published':
      if (p.verificationStatus === 'official_api_verified') return 'verified';
      if (p.verifyCode === 'NOT_FOUND' || p.verifyCode === 'NOT_PUBLIC') return 'missing';
      return p.verificationStatus === 'heartbeat_reported' ? 'reported' : 'unconfirmed';
    case 'failed':
      return 'failed';
    case 'blocked':
      return 'blocked';
    case 'verification_pending':
      return 'awaiting';
    case 'scheduled': {
      const due = p.scheduledAt !== null && Date.parse(p.scheduledAt) <= Number(now);
      if (!due) return 'scheduled';
      return p.verifyCode === 'NO_CHECK_METHOD' ? 'unknown' : 'awaiting';
    }
    default:
      return 'progress';
  }
}

/** 확인되지 않은 이유. 실제로 확인됐거나 설명할 것이 없으면 null */
export function publicationReason(p: PublicationLike & { platform: string }, now: Date | number): string | null {
  const code = p.verifyCode && p.verifyCode in VERIFY_CODE_LABEL ? VERIFY_CODE_LABEL[p.verifyCode as VerifyCode] : null;
  switch (publicationState(p, now)) {
    case 'verified':
    case 'failed':
    case 'blocked':
    case 'progress':
      return null;
    case 'scheduled':
      return p.verifyCode === 'WAITING_USER' ? code : '아직 올라가지 않았습니다. 예약 시각에 플랫폼이 게시합니다.';
    case 'awaiting':
      return '예약 시각이 지났거나 결과가 불확실합니다. 다음 실행 보고를 기다립니다.';
    case 'reported': {
      const check = PLATFORM_CHECK[p.platform as Platform] ?? PLATFORM_CHECK.other;
      return code ?? (check.direct ? 'HQ가 아직 확인하지 않았습니다. 곧 플랫폼에서 확인합니다.' : check.note);
    }
    default:
      return code;
  }
}

/** 목록 정렬·날짜 묶음에 쓰는 시각: 게시 > 예약 > 마지막 변경 */
export const publicationTime = (p: { publishedAt: string | null; scheduledAt: string | null; updatedAt: string }) =>
  p.publishedAt ?? p.scheduledAt ?? p.updatedAt;
