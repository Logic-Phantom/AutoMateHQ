import { DAILY_REPORT_CATCHUP_END_HOUR, DAILY_REPORT_HOUR, DEFAULT_TIMEZONE } from '../../../../shared/constants';
import type { AppDeps, Env } from '../../env';
import { first, type Db } from '../../lib/db';
import { addDays, localDateString, localParts } from '../../lib/time';
import { getNotificationSettings } from '../../repositories/common';
import { getProjectByKey } from '../../repositories/projects';
import { GithubApiError } from '../github/client';
import { getGithubClient } from '../github/service';
import { recordNotification, sendKakaoMessages } from '../kakao/service';

/** 예약 글을 미리 넣어 두는 프로젝트. state 브랜치의 history.json에서 남은 예약을 읽는다. */
export const RESERVATION_PROJECT_KEY = 'haru-discovery';
export const RESERVATION_NOTICE_DAYS = 3;
const MAX_ATTEMPTS = 3;

/** 내일부터 하루도 비지 않고 예약된 일수. 형식이 다르면 VALIDATION_FAILED. */
export function reservedDaysAhead(history: unknown, today: string): number {
  if (!Array.isArray(history)) throw new GithubApiError('VALIDATION_FAILED', 200, '예약 이력 파일의 형식이 다릅니다.');
  const reserved = new Set(
    history
      .filter((r: { status?: unknown } | null) => r?.status === 'SCHEDULED' || r?.status === 'PUBLISHED')
      .map((r: { date?: unknown }) => r.date),
  );
  let days = 0;
  while (reserved.has(addDays(today, days + 1))) days++;
  return days;
}

/**
 * 남은 예약 글이 3일 이하이면 하루 한 번 카카오톡으로 알린다(정기 보고서와 같은 시간대).
 * 프로젝트 상태(정상/확인 필요)는 바꾸지 않는다. 새 글이 예약되면 알림도 멈춘다.
 */
export async function remindReservation(env: Env, db: Db, deps: AppDeps): Promise<Record<string, unknown>> {
  const now = deps.now();
  const tz = env.APP_TIMEZONE || DEFAULT_TIMEZONE;
  const hour = localParts(now, tz).hour;
  if (hour < DAILY_REPORT_HOUR || hour >= DAILY_REPORT_CATCHUP_END_HOUR) return { skipped: '발송 시간대 아님' };
  const project = await getProjectByKey(db, RESERVATION_PROJECT_KEY);
  if (!project || project.is_active !== 1 || !project.repo_owner || !project.repo_name) return { skipped: '대상 프로젝트 없음' };
  if (!(await getNotificationSettings(db)).dailyReportEnabled) return { skipped: '정기 보고서 꺼짐' };

  const today = localDateString(now, tz);
  const dedupeKey = `reservation:${project.id}:${today}`;
  const done = await first<{ sent: number; tries: number }>(
    db,
    `SELECT COALESCE(SUM(status='sent'),0) AS sent, COUNT(*) AS tries FROM notification_deliveries WHERE dedupe_key=?`,
    dedupeKey,
  );
  if (done && (done.sent > 0 || done.tries >= MAX_ATTEMPTS)) return { skipped: '오늘 처리함' };

  const gh = await getGithubClient(env, db, deps);
  if (!gh) return { skipped: 'GitHub 미연결' };
  const days = reservedDaysAhead(await gh.client.getJsonFile(project.repo_owner, project.repo_name, 'history.json', 'state'), today);
  if (days > RESERVATION_NOTICE_DAYS) return { days };

  const last = addDays(today, days);
  const text = [
    `📅 ${project.name}`,
    days > 0 ? `예약 글이 ${days}일치 남았습니다(${last}까지).` : '내일 올릴 예약 글이 없습니다.',
    `${addDays(last, 1)}부터 글이 비어 있으니 새 글을 예약해 주세요.`,
  ].join('\n');
  const result = await sendKakaoMessages(env, db, deps, [text], `${(env.PUBLIC_BASE_URL || 'http://localhost:5173').replace(/\/$/, '')}/projects/${project.id}`);
  await recordNotification(db, deps.now(), { type: 'reservation', dedupeKey, result, summary: text });
  return { days, delivery: result.status };
}
