import { runbooksFor, type AnomalySeverity, type AnomalyType } from '../../../../shared/ops';
import { addDays, localDateString, zonedToUtc } from '../../lib/time';
import {
  COMMIT_WATCH_MISS_STREAK,
  EARLY_START_TOLERANCE_MINUTES,
  isScheduledDay,
  type ScheduleConfig,
} from '../monitoring/schedule';
import { isAbandonedHeartbeat, LONG_RUNNING_HOURS } from '../monitoring/classifier';
import {
  DURATION_CRITICAL_RATIO,
  DURATION_SPIKE_RATIO,
  MIN_DURATION_DELTA_SECONDS,
  MIN_DURATION_SAMPLES,
  comparableDurations,
  durationSpike,
} from '../../../../shared/anomaly-rules';
import { median, round1 } from './stats';

/**
 * 이상 징후 사전 감지(순수 함수, 규칙 기반).
 * 기존 상태 판정(classifier)이 “지금 실패했는가/예정 실행이 빠졌는가”를 본다면,
 * 이 모듈은 D1에 쌓인 실행 이력의 **패턴**(평소보다 느려짐·실패가 잦아짐·지연이 반복됨)을 본다.
 *
 * 오탐 방지 원칙
 * - 표본이 최소 개수에 못 미치면 판정하지 않는다(새 프로젝트는 ‘기준 데이터 부족’).
 * - 비정기(irregular)·N시간 주기 프로젝트에는 예약 지연·누락 판정을 하지 않는다.
 * - GitHub 동기화가 늦거나 실패한 경우(수집 지연)는 ‘실행 없음’으로 보지 않는다.
 * - 수집 오류는 실행 기록이 아니므로 실패율 계산에 들어가지 않는다.
 * - 같은 원인은 fingerprint 하나로 묶고, 새 발생(signalKey 변경)일 때만 발생 횟수를 늘린다.
 */

export interface DetectorRun {
  id: number;
  status: string;
  startedAt: string | null;
  completedAt: string | null;
  durationSeconds: number | null;
  workflowName: string | null;
  sourceType: string;
  /**
   * 실제로 일한 시간(초). 로컬 기기 Heartbeat는 실행 중 잠자기에 들어가면 벽시계 소요에 잠든 시간이 섞이므로,
   * 에이전트가 `metrics.activeSeconds`를 보내면 이 값으로 소요를 비교한다.
   */
  activeSeconds?: number | null;
  /** 실행이 스스로 남긴 결과(RUN_SUMMARY_JSON). 요약이 없는 실행은 null */
  summary?: { status: string; errorCode: string | null } | null;
}

export interface DetectorPublication {
  id: number;
  status: string;
  platform: string;
  title: string | null;
  generatedAt: string | null;
  publishedAt: string | null;
  platformUrl: string | null;
  createdAt: string;
  updatedAt: string;
  /** 플랫폼에 예약한 시각(4.0) */
  scheduledAt?: string | null;
  /** 아직 확인되지 않은 이유(4.0, shared/publications.ts) */
  verifyCode?: string | null;
  verifyAttempts?: number;
}

export interface DetectorInput {
  project: {
    id: number;
    createdAt: string;
    schedule: ScheduleConfig;
    usesGithub: boolean;
    hasHeartbeatSource: boolean;
    lastSyncedAt: string | null;
    lastSyncErrorCode: string | null;
    /** 커밋 감시(변경이 있을 때만 커밋) — 하루 공백은 미실행 근거가 아니다 */
    commitWatch?: boolean;
    /** high면 최근 회차 연속 누락을 표본이 모이기 전에도 심각(즉시 알림)으로 올린다 */
    priority?: string;
  };
  /** 최신순, 최근 30일 */
  runs: DetectorRun[];
  /** 최신순, 최근 14일 */
  publications: DetectorPublication[];
  now: Date;
}

export interface DetectedAnomaly {
  type: AnomalyType;
  /** 같은 유형을 워크플로 등으로 나눌 때 */
  scope: string | null;
  severity: AnomalySeverity;
  title: string;
  baseline: number | null;
  current: number | null;
  unit: string;
  evidence: Record<string, unknown>;
  recommendedAction: string;
  /** 새 발생 구분 키. 바뀌면 발생 횟수 +1 */
  signalKey: string;
}

export interface BaselineStatus {
  sufficient: boolean;
  completedRuns: number;
  scheduleSamples: number | null;
  dataStale: boolean;
  reasons: string[];
}

export const MIN_COMPLETED_RUNS = 5;
export const MIN_SCHEDULE_SAMPLES = 5;
// 실행 시간 급증 기준은 대시보드 왓이프 시뮬레이터와 공유한다(shared/anomaly-rules)
export { MIN_DURATION_SAMPLES, DURATION_SPIKE_RATIO, DURATION_CRITICAL_RATIO, MIN_DURATION_DELTA_SECONDS };
/**
 * 심각(장애 등록·즉시 알림)은 절대 증가량도 커야 한다. 백업 cron이 ‘이미 보냄’으로 몇십 초 만에 끝나는 프로젝트는
 * 중앙값이 0분대라 3분짜리 정상 실행도 4배를 넘는다(2026-12-03 청약·고정비 오탐)
 */
export const DURATION_CRITICAL_DELTA_SECONDS = 600;
/** 최근 5회 중앙값이 이전 중앙값의 이 배수 이상이면 실행 시간 증가 추세 */
export const DURATION_TREND_RATIO = 1.5;
/**
 * 최근 5회 중 이만큼은 실제로 느려야 ‘계속 늘고 있다’고 본다. ‘할 일 없음’(50초)과 실제 작업(3분)이 섞인 워크플로는
 * 최근 5회에 작업 실행이 3번만 들어가도 중앙값이 통째로 바뀐다(2026-12-28~29 IssueFlow: [184, 53, 48, 170, 280]초가 ‘55초 → 3분’으로 두 번 올라옴).
 */
export const DURATION_TREND_MIN_SLOW_RUNS = 4;
/** 반복 실패 뒤 최신 완료 실행이 이만큼 연달아 성공하면 복구로 보고 반복 실패를 올리지 않는다 */
export const FAILURE_RECOVERY_SUCCESSES = 2;
/** 반복 누락은 ‘지금’의 문제일 때만 알린다. 마지막 누락이 이보다 오래됐으면(이후 계속 정상) 올리지 않는다 */
export const MISS_RECENCY_DAYS = 7;
/**
 * 누락 뒤 가장 최근 예정 회차가 이만큼 연달아 제시간에 시작했으면 복구로 보고 반복 누락을 올리지 않는다.
 * 2026-12-14 MorningBrief: GitHub cron 지연(8~12시간)으로 3회 누락 → morning-dispatch Worker로 해결해 2회 연속 정시 실행했는데,
 * 표본이 5회가 되는 순간 ‘5회 중 3회 누락(심각)’이 새로 열렸다(실패 반복의 FAILURE_RECOVERY_SUCCESSES와 같은 기준).
 */
export const MISS_RECOVERY_ON_TIME = 2;
/**
 * 중요도 높음 프로젝트는 가장 최근 예정 회차가 이만큼 연속 누락되면 표본 수와 상관없이 심각(장애 등록·카톡 즉시 알림)으로 올린다.
 * 2026-12-10~12 MorningBrief: 아침 카톡 허브가 3일 연속 누락됐는데 표본(5회)이 모일 때까지 알림이 없었고,
 * 08:00 보고서는 유예 시간 안이라 ‘정상’으로 나갔다.
 */
export const HIGH_PRIORITY_MISS_STREAK = 2;
/** 기준(이전 회차)이 없을 때 예약 지연은 유예 시간의 이 비율을 넘어야 이상으로 본다(유예 안의 지연은 설계상 허용) */
export const DELAY_NO_BASELINE_GRACE_RATIO = 0.5;
/** 동기화가 이보다 오래되면 ‘수집 지연’으로 보고 부재 기반 판정을 하지 않는다 */
export const SYNC_STALE_MINUTES = 120;
/** 실행은 ‘성공’인데 같은 원인으로 이만큼 며칠 연달아 일부만 됐으면 알린다 */
export const PARTIAL_STREAK_DAYS = 2;
export const PUBLICATION_STUCK_HOURS = 6;
export const PUBLICATION_STUCK_CRITICAL_HOURS = 24;
export const PUBLICATION_GAP_HOURS = 3;
/** 예약 게시의 결과는 다음 날 실행에서야 확인되는 프로젝트가 있어 하루를 기다린다 */
export const PUBLICATION_OVERDUE_HOURS = 24;
/** 업로드 직후 잠깐 안 보이는 것과 구분하려고 여러 번 확인한 뒤에만 알린다 */
export const PUBLICATION_NOT_FOUND_CHECKS = 3;

const DAY = 86_400_000;
const HOUR = 3_600_000;
const COMPLETED = new Set(['success', 'failure']);

export function fingerprintForAnomaly(projectId: number, type: AnomalyType, scope: string | null): string {
  return `anomaly:${projectId}:${type}${scope ? `:${scope}` : ''}`;
}

function actionFor(type: AnomalyType, fallback: string): string {
  const rb = runbooksFor({ anomalyType: type })[0];
  return rb ? `${rb.name}${rb.executable ? '' : '(권장 조치)'} — ${fallback}` : fallback;
}

const t = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() : NaN);
const mins = (ms: number) => Math.round(ms / 60_000);
/** 1분 미만은 초로 쓴다(‘중앙값 0분’ 방지) */
const durText = (seconds: number) => (seconds < 60 ? `${Math.round(seconds)}초` : `${mins(seconds * 1000)}분`);

// ---------------- 실행 시간 ----------------
/** 비교에 쓸 소요(초): 보고된 실제 작업 시간이 있으면 그것, 없으면 벽시계 소요 */
const effectiveDuration = (r: DetectorRun) =>
  typeof r.activeSeconds === 'number' && r.activeSeconds >= 0 ? r.activeSeconds : r.durationSeconds;

function durationAnomalies(input: DetectorInput, out: DetectedAnomaly[]) {
  const now = input.now.getTime();
  const groups = new Map<string, (DetectorRun & { dur: number })[]>();
  for (const r of input.runs) {
    const dur = effectiveDuration(r);
    // 커밋 감시는 소요 시간이 없다(0초). 진행 중·취소는 제외
    if (r.sourceType === 'github_commits' || !COMPLETED.has(r.status) || dur === null || dur === undefined || !r.startedAt)
      continue;
    const key = r.workflowName ?? r.sourceType;
    const list = groups.get(key) ?? [];
    list.push({ ...r, dur });
    groups.set(key, list);
  }
  for (const [workflow, list] of groups) {
    const latest = list[0]!;
    if (now - t(latest.startedAt) > 2 * DAY) continue; // 최근 실행이 아니면 ‘지금’ 이상이 아니다
    const prior = list.slice(1).map((r) => r.dur);
    const cur = latest.dur;
    const judged = durationSpike(prior, cur);
    if (!judged) continue;
    const { median: med, p95, ratio } = judged;
    const scope = workflow.slice(0, 60);
    // 로컬 기기 Heartbeat의 벽시계 소요에는 실행 중 잠자기 시간이 섞일 수 있다 → 심각(장애 등록)으로 올리지 않는다
    const wallClockOnly = latest.sourceType === 'heartbeat' && typeof latest.activeSeconds !== 'number';
    if (judged.hit) {
      out.push({
        type: 'DURATION_SPIKE',
        scope,
        severity:
          ratio >= DURATION_CRITICAL_RATIO && cur - med >= DURATION_CRITICAL_DELTA_SECONDS && !wallClockOnly
            ? 'CRITICAL'
            : 'WARNING',
        title: `${workflow} 실행 시간이 평소의 ${round1(ratio)}배(${durText(cur)}, 중앙값 ${durText(med)})${
          wallClockOnly ? ' · 기기 잠자기 시간 포함 가능' : ''
        }`,
        baseline: med,
        current: cur,
        unit: 'seconds',
        evidence: {
          workflow,
          runId: latest.id,
          samples: judged.samples,
          median: med,
          p95,
          ratio: round1(ratio),
          window: '최근 30일',
          ...(wallClockOnly ? { wallClockOnly: true } : {}),
        },
        recommendedAction: actionFor(
          'DURATION_SPIKE',
          wallClockOnly
            ? '로컬 기기 Heartbeat는 실행 중 잠자기 시간이 소요에 포함됩니다. 기기가 잠들었는지 먼저 확인하고, 에이전트가 metrics.activeSeconds(실제 작업 시간)를 보내면 정확히 비교합니다.'
            : '느려진 단계(외부 API 응답·대기열·데이터 양)를 실행 로그에서 확인하세요.',
        ),
        signalKey: String(latest.id),
      });
      continue;
    }
    // 추세: 최근 5회 중앙값 vs 그 이전 중앙값
    const series = comparableDurations(list.map((r) => r.dur));
    if (series.length >= MIN_DURATION_SAMPLES * 2) {
      const recent = series.slice(0, MIN_DURATION_SAMPLES);
      const older = series.slice(MIN_DURATION_SAMPLES);
      const rm = median(recent)!;
      const om = median(older)!;
      const tr = om > 0 ? rm / om : 0;
      const slow = recent.filter((d) => d >= om * DURATION_TREND_RATIO).length;
      if (om > 0 && tr >= DURATION_TREND_RATIO && rm - om >= 60 && slow >= DURATION_TREND_MIN_SLOW_RUNS) {
        out.push({
          type: 'DURATION_TREND',
          scope,
          severity: tr >= 2 ? 'WARNING' : 'INFO',
          title: `${workflow} 최근 5회 실행 시간이 계속 늘고 있습니다(중앙값 ${durText(om)} → ${durText(rm)})`,
          baseline: om,
          current: rm,
          unit: 'seconds',
          evidence: {
            workflow,
            recentSamples: recent.length,
            baselineSamples: older.length,
            recentMedian: rm,
            slowRuns: slow,
            baselineMedian: om,
            ratio: round1(tr),
          },
          recommendedAction: actionFor(
            'DURATION_TREND',
            '데이터 양 증가·의존성 업데이트·캐시 미사용 여부를 확인하세요.',
          ),
          signalKey: String(latest.id),
        });
      }
    }
  }
}

// ---------------- 실패율 ----------------
function failureAnomalies(input: DetectorInput, out: DetectedAnomaly[]): number {
  const now = input.now.getTime();
  const completed = input.runs.filter((r) => COMPLETED.has(r.status) && r.startedAt);
  if (completed.length < MIN_COMPLETED_RUNS) return completed.length;
  const latest = completed[0]!;
  if (now - t(latest.startedAt) <= 7 * DAY) {
    const last5 = completed.slice(0, 5);
    const fails = last5.filter((r) => r.status === 'failure').length;
    let streak = 0;
    for (const r of completed) {
      if (r.status === 'failure') streak++;
      else break;
    }
    // 실패 뒤 최신 실행이 연달아 성공했으면 복구된 것이다(2026-12-05 IssueFlow: 복구 후에도 ‘5회 중 3회 실패’가 남음)
    const recovered = completed
      .slice(0, FAILURE_RECOVERY_SUCCESSES)
      .every((r) => r.status === 'success');
    if (!recovered && (fails >= 3 || streak >= 3)) {
      const lastFail = completed.find((r) => r.status === 'failure')!;
      out.push({
        type: 'FAILURE_BURST',
        scope: null,
        severity: streak >= 3 ? 'CRITICAL' : 'WARNING',
        title: streak >= 3 ? `연속 ${streak}회 실패` : `최근 5회 중 ${fails}회 실패`,
        baseline: null,
        current: streak >= 3 ? streak : fails,
        unit: streak >= 3 ? 'consecutive_failures' : 'failures_in_5',
        evidence: {
          last5: last5.map((r) => ({ id: r.id, status: r.status, startedAt: r.startedAt })),
          consecutive: streak,
        },
        recommendedAction: actionFor(
          'FAILURE_BURST',
          '같은 원인일 가능성이 높아 재실행 전에 실패 로그를 먼저 확인하세요.',
        ),
        signalKey: String(lastFail.id),
      });
      return completed.length;
    }
  }
  // 7일 실패율 vs 8~30일 기준 실패율
  const recent = completed.filter((r) => now - t(r.startedAt) <= 7 * DAY);
  const base = completed.filter((r) => now - t(r.startedAt) > 7 * DAY);
  if (recent.length >= 5 && base.length >= 5) {
    const rr = recent.filter((r) => r.status === 'failure').length / recent.length;
    const br = base.filter((r) => r.status === 'failure').length / base.length;
    if (rr >= 0.3 && rr >= br * 2 + 0.1) {
      out.push({
        type: 'FAILURE_RATE_SPIKE',
        scope: null,
        severity: rr >= 0.6 ? 'CRITICAL' : 'WARNING',
        title: `최근 7일 실패율 ${Math.round(rr * 100)}%(평소 ${Math.round(br * 100)}%)`,
        baseline: round1(br * 100),
        current: round1(rr * 100),
        unit: 'percent',
        evidence: { recentRuns: recent.length, baselineRuns: base.length },
        recommendedAction: actionFor('FAILURE_RATE_SPIKE', '최근 변경(커밋)·외부 API 상태를 확인하세요.'),
        signalKey: String(recent.find((r) => r.status === 'failure')?.id ?? ''),
      });
    }
  }
  return completed.length;
}

// ---------------- 성공으로 끝났지만 일부만 된 실행 ----------------
/**
 * GitHub Actions는 ‘성공’인데 실행이 스스로 ‘일부만 됨’이라고 남긴 날이 같은 원인으로 이어지는 경우.
 * 2026-12-20~29 고정비 레이더: Gmail 로그인이 끊긴 채 10일 동안 초록불이라 아무 데도 뜨지 않았다.
 * 하루에 여러 번 돌면 그날의 가장 최근 요약을 쓰고, 요약이 없는 실행은 건너뛴다.
 */
function partialAnomalies(input: DetectorInput, out: DetectedAnomaly[]) {
  const tz = input.project.schedule.timezone;
  const byDay = new Map<string, DetectorRun>();
  for (const r of input.runs) {
    if (!r.summary || !r.startedAt) continue;
    const day = localDateString(new Date(r.startedAt), tz);
    if (!byDay.has(day)) byDay.set(day, r);
  }
  const days = [...byDay.entries()];
  const latest = days[0];
  if (!latest || input.now.getTime() - t(latest[1].startedAt) > 2 * DAY) return;
  const code = latest[1].summary!.errorCode;
  if (!code) return; // 원인을 모르면 ‘같은 원인’인지 말할 수 없다
  const bad = (r: DetectorRun) => ['PARTIAL', 'BLOCKED'].includes(r.summary!.status) && r.summary!.errorCode === code;
  let streak = 0;
  for (const [, r] of days) {
    if (!bad(r)) break;
    streak++;
  }
  if (streak < PARTIAL_STREAK_DAYS) return;
  out.push({
    type: 'PARTIAL_STREAK',
    scope: null,
    severity: 'WARNING',
    title: `실행은 성공했지만 ${streak}일째 일부만 됐습니다(원인 ${code})`,
    baseline: null,
    current: streak,
    unit: 'days',
    evidence: { errorCode: code, days: days.slice(0, streak).map(([d]) => d), runId: latest[1].id },
    recommendedAction: actionFor(
      'PARTIAL_STREAK',
      '원인 코드를 확인하세요. *_login_required는 비밀번호나 토큰을 새로 등록해야 풀립니다.',
    ),
    signalKey: latest[0],
  });
}

// ---------------- 예약 일정 ----------------
export interface Occurrence {
  dueAt: string;
  startedAt: string | null;
  delayMinutes: number | null;
  missed: boolean;
}

/** 최근 days일 동안 판정 가능한 예정 회차와 실제 시작 시각. 비정기·N시간 주기는 빈 배열. */
export function scheduleOccurrences(input: DetectorInput, days = 14): Occurrence[] {
  const cfg = input.project.schedule;
  if (!['daily', 'weekdays', 'weekly'].includes(cfg.cadence) || !cfg.expectedTimeLocal) return [];
  const now = input.now.getTime();
  const graceMs = cfg.gracePeriodMinutes * 60_000;
  const baselineEnd = t(input.project.createdAt) + DAY;
  // GitHub 소스는 마지막 동기화 이후 회차를 판정하지 않는다(수집 지연 ≠ 미실행)
  const collectedUntil = input.project.usesGithub
    ? input.project.lastSyncedAt && !input.project.lastSyncErrorCode
      ? t(input.project.lastSyncedAt)
      : 0
    : now;
  const [hh, mm] = cfg.expectedTimeLocal.split(':').map(Number) as [number, number];
  const today = localDateString(input.now, cfg.timezone);
  const starts = input.runs
    .map((r) => t(r.startedAt))
    .filter((v) => Number.isFinite(v))
    .sort((a, b) => a - b);
  const out: Occurrence[] = [];
  for (let back = days; back >= 0; back--) {
    const date = addDays(today, -back);
    if (!isScheduledDay(cfg, date)) continue;
    const [y, m, d] = date.split('-').map(Number) as [number, number, number];
    const due = zonedToUtc(y, m, d, hh, mm, cfg.timezone).getTime();
    if (due + graceMs > now || due < baselineEnd || due + graceMs > collectedUntil) continue;
    const start = starts.find((s) => s >= due - EARLY_START_TOLERANCE_MINUTES * 60_000 && s <= due + graceMs);
    out.push({
      dueAt: new Date(due).toISOString(),
      startedAt: start ? new Date(start).toISOString() : null,
      delayMinutes: start ? Math.max(0, mins(start - due)) : null,
      missed: !start,
    });
  }
  return out;
}

function scheduleAnomalies(input: DetectorInput, out: DetectedAnomaly[]): number | null {
  const cfg = input.project.schedule;
  if (!['daily', 'weekdays', 'weekly'].includes(cfg.cadence)) return null;
  const occ = scheduleOccurrences(input);
  // 가장 최근 회차부터 이어진 연속 누락(커밋 감시는 공백이 정상일 수 있어 제외)
  let streak = 0;
  if (!input.project.commitWatch) for (let i = occ.length - 1; i >= 0 && occ[i]!.missed; i--) streak++;
  const urgentStreak = input.project.priority === 'high' && streak >= HIGH_PRIORITY_MISS_STREAK;
  if (occ.length < MIN_SCHEDULE_SAMPLES && !urgentStreak) return occ.length;
  let misses = occ.filter((o) => o.missed);
  // 커밋 감시: 변경이 없는 날은 커밋이 없다 → N번 연속 공백만 누락으로 센다
  if (input.project.commitWatch) {
    const streaked = new Set<Occurrence>();
    let run: Occurrence[] = [];
    for (const o of [...occ, null]) {
      if (o?.missed) {
        run.push(o);
        continue;
      }
      if (run.length >= COMMIT_WATCH_MISS_STREAK) run.forEach((x) => streaked.add(x));
      run = [];
    }
    misses = misses.filter((m) => streaked.has(m));
  }
  const lastMiss = misses[misses.length - 1];
  const missIsRecent = lastMiss && input.now.getTime() - t(lastMiss.dueAt) <= MISS_RECENCY_DAYS * DAY;
  const recovered = occ.slice(-MISS_RECOVERY_ON_TIME).every((o) => !o.missed);
  if (misses.length >= 2 && missIsRecent && !recovered) {
    out.push({
      type: 'REPEATED_MISS',
      scope: null,
      // 커밋 감시는 ‘커밋 없음’만 근거라(정상 종료와 구분 불가) 심각까지 올리지 않는다
      severity: !input.project.commitWatch && (misses.length >= 3 || urgentStreak) ? 'CRITICAL' : 'WARNING',
      title: urgentStreak
        ? `최근 ${streak}회 연속 유예 시간(${cfg.gracePeriodMinutes}분) 안에 시작하지 않음 · 예정 ${cfg.expectedTimeLocal}`
        : `최근 ${occ.length}회 예정 중 ${misses.length}회 유예 시간(${cfg.gracePeriodMinutes}분) 안에 시작하지 않음 · 예정 ${cfg.expectedTimeLocal}`,
      baseline: occ.length,
      current: misses.length,
      unit: 'missed_occurrences',
      evidence: {
        expectedTime: cfg.expectedTimeLocal,
        graceMinutes: cfg.gracePeriodMinutes,
        missedDueAt: misses.map((m) => m.dueAt),
        evaluated: occ.length,
        consecutiveMisses: streak,
      },
      recommendedAction: actionFor(
        'REPEATED_MISS',
        '워크플로 비활성(60일 무활동)·cron 표현식·예약 실행 지연을 확인하세요.',
      ),
      signalKey: misses[misses.length - 1]!.dueAt,
    });
  }
  // 지연: 최근 5회 중 3회 이상이 기준(30분 또는 유예의 30%)보다 늦고, 평소(그 이전 회차)보다 늦어졌을 때
  const started = occ.filter((o) => !o.missed);
  const recent = started.slice(-5);
  const older = started.slice(0, -5);
  const threshold = Math.max(30, Math.round(cfg.gracePeriodMinutes * 0.3));
  const late = recent.filter((o) => (o.delayMinutes ?? 0) >= threshold);
  if (recent.length >= 5 && late.length >= 3) {
    const rm = median(recent.map((o) => o.delayMinutes ?? 0))!;
    const om = older.length >= 3 ? median(older.map((o) => o.delayMinutes ?? 0)) : null;
    // 기준이 없으면 ‘늦어졌다’고 말할 수 없다 → 유예 시간의 절반을 넘는 지연만 이상으로 본다
    const worse = om === null ? rm >= cfg.gracePeriodMinutes * DELAY_NO_BASELINE_GRACE_RATIO : rm >= om * 1.5 + 10;
    if (worse) {
      out.push({
        type: 'SCHEDULE_DELAY',
        scope: null,
        severity: 'WARNING',
        title: `예약 실행이 반복해서 늦게 시작됩니다(최근 5회 중 ${late.length}회 ${threshold}분 이상 지연, 중앙값 ${rm}분)`,
        baseline: om,
        current: rm,
        unit: 'minutes',
        evidence: {
          threshold,
          recent: recent.map((o) => ({ dueAt: o.dueAt, delayMinutes: o.delayMinutes })),
          baselineMedian: om,
        },
        recommendedAction: actionFor('SCHEDULE_DELAY', 'GitHub 예약 실행 지연이면 백업 cron·외부 트리거를 검토하세요.'),
        signalKey: recent[recent.length - 1]!.dueAt,
      });
    }
  }
  return occ.length;
}

// ---------------- 게시 결과 ----------------
const NON_FINAL = new Set(['planned', 'generating', 'generated', 'uploading', 'verification_pending']);

function publicationAnomalies(input: DetectorInput, out: DetectedAnomaly[]) {
  const pubs = input.publications;
  if (pubs.length === 0) return;
  const now = input.now.getTime();
  const stuck = pubs.filter((p) => NON_FINAL.has(p.status) && now - t(p.updatedAt) > PUBLICATION_STUCK_HOURS * HOUR);
  if (stuck.length) {
    const oldestH = Math.max(...stuck.map((p) => (now - t(p.updatedAt)) / HOUR));
    out.push({
      type: 'PUBLICATION_STUCK',
      scope: null,
      severity: oldestH >= PUBLICATION_STUCK_CRITICAL_HOURS ? 'CRITICAL' : 'WARNING',
      title: `게시 ${stuck.length}건이 ${Math.floor(oldestH)}시간 넘게 미확정 상태입니다`,
      baseline: PUBLICATION_STUCK_HOURS,
      current: round1(oldestH),
      unit: 'hours',
      evidence: {
        items: stuck
          .slice(0, 5)
          .map((p) => ({ id: p.id, platform: p.platform, status: p.status, title: p.title, updatedAt: p.updatedAt })),
      },
      recommendedAction: actionFor('PUBLICATION_STUCK', '플랫폼에서 실제 게시 여부를 먼저 확인하세요(중복 게시 위험).'),
      signalKey: stuck.map((p) => p.id).join(','),
    });
  }
  // 예약 시각이 하루 넘게 지났는데 결과가 없다. 확인할 방법이 없거나 사용자가 직접 올리는 글은 보지 않는다
  const overdue = pubs.filter(
    (p) =>
      p.status === 'scheduled' &&
      !!p.scheduledAt &&
      p.verifyCode !== 'NO_CHECK_METHOD' &&
      p.verifyCode !== 'WAITING_USER' &&
      now - t(p.scheduledAt) > PUBLICATION_OVERDUE_HOURS * HOUR,
  );
  if (overdue.length) {
    const oldestH = Math.max(...overdue.map((p) => (now - t(p.scheduledAt)) / HOUR));
    out.push({
      type: 'PUBLICATION_OVERDUE',
      scope: null,
      severity: 'WARNING',
      title: `예약한 게시 ${overdue.length}건의 결과가 ${Math.floor(oldestH)}시간째 확인되지 않습니다`,
      baseline: PUBLICATION_OVERDUE_HOURS,
      current: round1(oldestH),
      unit: 'hours',
      evidence: {
        items: overdue.slice(0, 5).map((p) => ({ id: p.id, platform: p.platform, title: p.title, scheduledAt: p.scheduledAt })),
      },
      recommendedAction: actionFor('PUBLICATION_OVERDUE', '플랫폼에서 실제로 올라갔는지 먼저 확인하세요. 확인 전에 다시 올리면 중복 게시가 됩니다.'),
      signalKey: overdue.map((p) => p.id).join(','),
    });
  }
  // 게시됐다고 보고됐는데 플랫폼에서 보이지 않는다
  const missing = pubs.filter(
    (p) =>
      p.status === 'published' &&
      (p.verifyCode === 'NOT_FOUND' || p.verifyCode === 'NOT_PUBLIC') &&
      (p.verifyAttempts ?? 0) >= PUBLICATION_NOT_FOUND_CHECKS &&
      now - t(p.publishedAt ?? p.updatedAt) <= 7 * DAY,
  );
  if (missing.length)
    out.push({
      type: 'PUBLICATION_NOT_FOUND',
      scope: null,
      severity: 'WARNING',
      title: `게시됐다고 보고된 ${missing.length}건이 플랫폼에서 보이지 않습니다`,
      baseline: null,
      current: missing.length,
      unit: '',
      evidence: {
        items: missing.slice(0, 5).map((p) => ({ id: p.id, platform: p.platform, title: p.title, url: p.platformUrl, code: p.verifyCode })),
      },
      recommendedAction: actionFor('PUBLICATION_NOT_FOUND', '게시물 링크를 열어 삭제·비공개 여부를 확인하세요.'),
      signalKey: missing.map((p) => p.id).join(','),
    });
  const published = pubs.filter((p) => p.status === 'published');
  // URL: 이 프로젝트가 평소 URL을 보고하는데 최근 게시에 URL이 없을 때만
  if (published.length >= 2 && published.slice(1).some((p) => p.platformUrl) && !published[0]!.platformUrl) {
    out.push({
      type: 'PUBLICATION_NO_URL',
      scope: null,
      severity: 'INFO',
      title: `최근 게시(${published[0]!.title ?? published[0]!.platform})의 게시 URL이 보고되지 않았습니다`,
      baseline: null,
      current: null,
      unit: '',
      evidence: { publicationId: published[0]!.id },
      recommendedAction: actionFor('PUBLICATION_NO_URL', '게시 파이프라인이 URL을 보고하는지 확인하세요.'),
      signalKey: String(published[0]!.id),
    });
  }
  // 생성 → 게시 소요
  const lat = published
    .filter((p) => p.generatedAt && p.publishedAt)
    .map((p) => ({ id: p.id, minutes: (t(p.publishedAt) - t(p.generatedAt)) / 60_000 }))
    .filter((x) => x.minutes >= 0);
  if (lat.length >= MIN_DURATION_SAMPLES + 1) {
    const cur = lat[0]!;
    const med = median(lat.slice(1).map((x) => x.minutes))!;
    if (med > 0 && cur.minutes >= med * 2 && cur.minutes - med >= 30) {
      out.push({
        type: 'PUBLICATION_LATENCY',
        scope: null,
        severity: 'WARNING',
        title: `생성 후 게시까지 ${Math.round(cur.minutes)}분(평소 ${Math.round(med)}분)`,
        baseline: round1(med),
        current: round1(cur.minutes),
        unit: 'minutes',
        evidence: { publicationId: cur.id, samples: lat.length - 1 },
        recommendedAction: actionFor('PUBLICATION_LATENCY', '업로드 단계 재시도·플랫폼 처리 지연을 확인하세요.'),
        signalKey: String(cur.id),
      });
    }
  }
  // 실행은 성공했는데 게시 기록이 없다(게시 추적을 쓰는 프로젝트만)
  if (published.length >= 3) {
    const lastOk = input.runs.find((r) => r.status === 'success' && r.sourceType !== 'github_commits' && r.completedAt);
    if (lastOk) {
      const age = now - t(lastOk.completedAt);
      // 같은 날 앞선 실행이 이미 올렸으면 뒤이은 예비 실행은 할 일이 없는 것이 정상이다
      const tz = input.project.schedule.timezone;
      const runDay = localDateString(new Date((lastOk.startedAt ?? lastOk.completedAt)!), tz);
      const after = pubs.some(
        (p) =>
          t(p.updatedAt) >= t(lastOk.startedAt ?? lastOk.completedAt) - HOUR ||
          localDateString(new Date(p.publishedAt ?? p.updatedAt), tz) === runDay,
      );
      if (age >= PUBLICATION_GAP_HOURS * HOUR && age <= DAY && !after) {
        out.push({
          type: 'PUBLICATION_GAP',
          scope: null,
          severity: 'WARNING',
          title: `실행은 성공했지만 ${Math.floor(age / HOUR)}시간째 게시 보고가 없습니다`,
          baseline: PUBLICATION_GAP_HOURS,
          current: round1(age / HOUR),
          unit: 'hours',
          evidence: { runId: lastOk.id, runCompletedAt: lastOk.completedAt },
          recommendedAction: actionFor(
            'PUBLICATION_GAP',
            'Actions 성공 ≠ 게시 성공입니다. 플랫폼에서 게시 여부를 확인하세요.',
          ),
          signalKey: String(lastOk.id),
        });
      }
    }
  }
}

// ---------------- Heartbeat ----------------
function heartbeatAnomalies(input: DetectorInput, out: DetectedAnomaly[]) {
  if (!input.project.hasHeartbeatSource) return;
  const now = input.now.getTime();
  const hb = input.runs.filter((r) => r.sourceType === 'heartbeat' && r.startedAt);
  if (hb.length === 0) return;
  // 시작 후 완료 미수신: 평소 소요의 3배(최소 30분)를 넘고, 기존 장시간 실행 판정(3시간) 전까지
  const running = hb.find((r) => r.status === 'running' && !isAbandonedHeartbeat(r, hb));
  const durations = hb
    .filter((r) => COMPLETED.has(r.status) && r.durationSeconds !== null)
    .map((r) => r.durationSeconds!);
  if (running && durations.length >= 3) {
    const limit = Math.max(3 * median(durations)! * 1000, 30 * 60_000);
    const age = now - t(running.startedAt);
    if (age > limit && age < LONG_RUNNING_HOURS * HOUR) {
      out.push({
        type: 'HEARTBEAT_STUCK',
        scope: null,
        severity: 'WARNING',
        title: `시작 보고 후 ${mins(age)}분째 완료 보고가 없습니다(평소 ${mins(median(durations)! * 1000)}분)`,
        baseline: median(durations),
        current: Math.round(age / 1000),
        unit: 'seconds',
        evidence: { runId: running.id, startedAt: running.startedAt, samples: durations.length },
        recommendedAction: actionFor(
          'HEARTBEAT_STUCK',
          '자동화 프로그램이 멈췄거나 완료 보고 전송이 실패했는지 확인하세요.',
        ),
        signalKey: String(running.id),
      });
    }
  }
  // 수신 지연: 예약 일정이 없는(비정기) 프로젝트만. 일정이 있으면 기존 미실행 판정이 담당한다
  if (input.project.schedule.cadence !== 'irregular') return;
  const starts = hb.map((r) => t(r.startedAt)).sort((a, b) => a - b);
  if (starts.length < 6) return;
  const gaps = starts.slice(1).map((s, i) => s - starts[i]!);
  const med = median(gaps)!;
  const since = now - starts[starts.length - 1]!;
  const limit = Math.max(2 * med, med + 6 * HOUR);
  if (since > limit) {
    out.push({
      type: 'HEARTBEAT_LATE',
      scope: null,
      severity: since > 4 * med ? 'CRITICAL' : 'WARNING',
      title: `Heartbeat가 ${Math.round(since / HOUR)}시간째 오지 않습니다(평소 간격 ${round1(med / HOUR)}시간)`,
      baseline: round1(med / HOUR),
      current: round1(since / HOUR),
      unit: 'hours',
      evidence: { lastStartedAt: new Date(starts[starts.length - 1]!).toISOString(), samples: gaps.length },
      recommendedAction: actionFor('HEARTBEAT_LATE', '자동화 프로그램 실행 여부와 HQ 주소·키 설정을 확인하세요.'),
      signalKey: new Date(starts[starts.length - 1]!).toISOString(),
    });
  }
}

export function detectAnomalies(input: DetectorInput): { anomalies: DetectedAnomaly[]; baseline: BaselineStatus } {
  const out: DetectedAnomaly[] = [];
  const reasons: string[] = [];
  const now = input.now.getTime();
  const stale =
    input.project.usesGithub &&
    (Boolean(input.project.lastSyncErrorCode) ||
      !input.project.lastSyncedAt ||
      now - t(input.project.lastSyncedAt) > SYNC_STALE_MINUTES * 60_000);
  if (now - t(input.project.createdAt) < 3 * DAY)
    reasons.push('등록 후 3일이 지나지 않아 기준 데이터를 모으는 중입니다.');
  if (stale) reasons.push('GitHub 동기화가 늦거나 실패해 예약 지연·누락 판정을 건너뛰었습니다(수집 지연 ≠ 미실행).');

  durationAnomalies(input, out);
  const completed = failureAnomalies(input, out);
  if (completed < MIN_COMPLETED_RUNS) reasons.push(`완료된 실행 표본 부족(${completed}/${MIN_COMPLETED_RUNS})`);
  let scheduleSamples: number | null = null;
  if (!stale) {
    scheduleSamples = scheduleAnomalies(input, out);
    if (scheduleSamples !== null && scheduleSamples < MIN_SCHEDULE_SAMPLES)
      reasons.push(`예약 회차 표본 부족(${scheduleSamples}/${MIN_SCHEDULE_SAMPLES})`);
  }
  if (input.project.schedule.cadence === 'irregular' || input.project.schedule.cadence === 'interval') {
    reasons.push('비정기/N시간 주기 프로젝트라 예약 지연·누락 판정을 적용하지 않습니다.');
  }
  publicationAnomalies(input, out);
  heartbeatAnomalies(input, out);
  partialAnomalies(input, out);
  return {
    anomalies: out,
    baseline: {
      sufficient: completed >= MIN_COMPLETED_RUNS,
      completedRuns: completed,
      scheduleSamples,
      dataStale: stale,
      reasons,
    },
  };
}

/** 문서·화면용: 유형별 기준 설명 */
export const DETECTION_RULES: Record<AnomalyType, string> = {
  DURATION_SPIKE: `최근 실행 시간 ≥ 이전 표본(최소 ${MIN_DURATION_SAMPLES}회, 30일) 중앙값의 ${DURATION_SPIKE_RATIO}배이면서 P95 초과·${MIN_DURATION_DELTA_SECONDS / 60}분 이상 차이. ${DURATION_CRITICAL_RATIO}배 이상이면 심각(로컬 Heartbeat가 실제 작업 시간 metrics.activeSeconds를 보내지 않으면 잠자기 시간이 섞일 수 있어 주의까지만)`,
  DURATION_TREND: `최근 5회 중앙값 ≥ 그 이전 중앙값의 ${DURATION_TREND_RATIO}배(1분 이상 차이)이고 5회 중 ${DURATION_TREND_MIN_SLOW_RUNS}회 이상이 그만큼 느림. 2배 이상이면 주의`,
  FAILURE_BURST: `완료 실행 ${MIN_COMPLETED_RUNS}회 이상에서 최근 5회 중 3회 이상 실패(주의), 연속 3회 이상 실패(심각)`,
  FAILURE_RATE_SPIKE: '최근 7일 실패율 ≥ 30%이고 8~30일 기준 실패율의 2배+10%p 이상(각 5회 이상)',
  SCHEDULE_DELAY: `예약 회차 ${MIN_SCHEDULE_SAMPLES}회 이상에서 최근 5회 중 3회 이상 30분(또는 유예의 30%) 넘게 늦게 시작하고, 이전 회차보다 늦어짐(이전 회차가 없으면 지연 중앙값이 유예의 ${DELAY_NO_BASELINE_GRACE_RATIO * 100}% 이상)`,
  REPEATED_MISS: `최근 14일 판정 가능한 예약 회차 중 유예 시간 안에 시작하지 않은 회차가 2회(주의)·3회(심각) 이상이고 마지막 누락이 ${MISS_RECENCY_DAYS}일 이내(그 뒤 최근 ${MISS_RECOVERY_ON_TIME}회가 연달아 제시간에 시작했으면 복구로 봄). 중요도 높음은 최근 ${HIGH_PRIORITY_MISS_STREAK}회 연속 누락이면 표본이 적어도 심각. 커밋 감시는 ${COMMIT_WATCH_MISS_STREAK}회 연속 공백만 누락으로 셈`,
  PUBLICATION_GAP: `게시 추적 중인 프로젝트에서 실행 성공 후 ${PUBLICATION_GAP_HOURS}시간 넘게 게시 보고 없음(같은 날 이미 게시했으면 제외)`,
  PUBLICATION_OVERDUE: `예약한 게시 시각이 ${PUBLICATION_OVERDUE_HOURS}시간 넘게 지났는데 결과 보고 없음(자동으로 확인할 방법이 없는 플랫폼은 제외). 주의까지만`,
  PUBLICATION_NOT_FOUND: `게시됐다고 보고된 글을 HQ가 ${PUBLICATION_NOT_FOUND_CHECKS}번 이상 조회해도 플랫폼에서 보이지 않음(지금은 YouTube만). 주의까지만`,
  PUBLICATION_STUCK: `게시 단계가 ${PUBLICATION_STUCK_HOURS}시간(심각: ${PUBLICATION_STUCK_CRITICAL_HOURS}시간) 넘게 미확정`,
  PUBLICATION_NO_URL: '평소 URL을 보고하던 프로젝트의 최근 게시에 URL 없음',
  PUBLICATION_LATENCY: '생성→게시 소요가 이전 중앙값의 2배 이상이면서 30분 이상 차이',
  HEARTBEAT_LATE: '비정기 Heartbeat 프로젝트에서 마지막 수신 후 평소 간격의 2배(최소 +6시간) 경과. 4배 이상이면 심각',
  HEARTBEAT_STUCK:
    '시작 보고 후 평소 소요의 3배(최소 30분)가 지나도 완료 보고 없음(3시간 이후는 기존 장시간 실행 장애)',
  PARTIAL_STREAK: `실행이 남긴 요약이 같은 원인 코드로 ${PARTIAL_STREAK_DAYS}일 이상 연달아 ‘일부만 됨’·‘확인 필요’(GitHub 결과는 성공)`,
};
