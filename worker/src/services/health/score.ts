import {
  gradeOf,
  HEALTH_COMPONENT_LABEL,
  HEALTH_MIN_EVALUABLE_WEIGHT,
  HEALTH_WEIGHTS,
  type HealthComponentKey,
  type HealthGrade,
} from '../../../../shared/ops';
import { scheduleOccurrences, type DetectorPublication, type DetectorRun } from '../anomaly/detector';
import type { ScheduleConfig } from '../monitoring/schedule';

/**
 * 프로젝트 건강 점수(순수 함수, 100점 기준).
 * - 기존 상태 판정(NORMAL/FAILED/ATTENTION/UNKNOWN)을 대체하지 않는 참고 지표다.
 * - 데이터가 없는 항목은 0점이 아니라 ‘평가 불가’로 빼고, 평가 가능한 가중치만으로 정규화한다.
 * - 평가 가능한 가중치가 HEALTH_MIN_EVALUABLE_WEIGHT 미만이거나 완료 실행이 부족하면 숫자 대신 ‘평가 데이터 부족’.
 */
export interface HealthInput {
  periodDays: number;
  now: Date;
  project: {
    createdAt: string;
    schedule: ScheduleConfig;
    usesGithub: boolean;
    hasHeartbeatSource: boolean;
    monitoringMode: string;
    lastSyncedAt: string | null;
    lastSyncErrorCode: string | null;
  };
  githubConnected: boolean;
  heartbeatKeyActive: boolean;
  runs: DetectorRun[];
  publications: DetectorPublication[];
  incidents: {
    category: string;
    severity: string;
    occurrence_count: number;
    first_seen_at: string;
    last_seen_at: string;
  }[];
}

export interface HealthComponent {
  key: HealthComponentKey;
  label: string;
  weight: number;
  /** null = 평가 불가 */
  points: number | null;
  /** 0~1 */
  ratio: number | null;
  basis: string;
  deductions: string[];
}

export interface HealthResult {
  periodDays: number;
  computedAt: string;
  score: number | null;
  grade: HealthGrade | null;
  evaluableWeight: number;
  dataSufficient: boolean;
  insufficientReason: string | null;
  components: HealthComponent[];
  recommendations: string[];
}

const DAY = 86_400_000;
const t = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() : NaN);
export const MIN_HEALTH_RUNS = 3;

export function computeHealth(input: HealthInput): HealthResult {
  const now = input.now.getTime();
  const from = now - input.periodDays * DAY;
  const runs = input.runs.filter((r) => t(r.startedAt) >= from);
  const pubs = input.publications.filter((p) => t(p.updatedAt) >= from);
  const comps: HealthComponent[] = [];
  const recs: string[] = [];
  const comp = (
    key: HealthComponentKey,
    ratio: number | null,
    basis: string,
    deductions: string[] = [],
  ): HealthComponent => {
    const weight = HEALTH_WEIGHTS[key];
    return {
      key,
      label: HEALTH_COMPONENT_LABEL[key],
      weight,
      ratio,
      points: ratio === null ? null : Math.round(ratio * weight * 10) / 10,
      basis,
      deductions,
    };
  };

  // 1) 실행 성공률 — 완료(성공·실패) 실행만. 취소·건너뜀은 분모에서 뺀다
  const completed = runs.filter((r) => r.status === 'success' || r.status === 'failure');
  const failures = completed.filter((r) => r.status === 'failure').length;
  if (completed.length >= MIN_HEALTH_RUNS) {
    const ratio = (completed.length - failures) / completed.length;
    comps.push(
      comp(
        'success_rate',
        ratio,
        `완료 ${completed.length}회 중 성공 ${completed.length - failures}회`,
        failures ? [`실패 ${failures}회`] : [],
      ),
    );
    if (ratio < 0.9) recs.push('실패가 잦습니다. 장애 상세에서 AI 분석으로 공통 원인을 확인하세요.');
  } else {
    comps.push(
      comp('success_rate', null, `완료 실행 ${completed.length}회(최소 ${MIN_HEALTH_RUNS}회 필요) — 평가 불가`),
    );
  }

  // 2) 예약 시간 준수율 — 정기 일정만. 수집 지연 구간은 제외(detector와 같은 규칙)
  const cfg = input.project.schedule;
  if (['daily', 'weekdays', 'weekly'].includes(cfg.cadence)) {
    const occ = scheduleOccurrences(
      {
        project: {
          id: 0,
          createdAt: input.project.createdAt,
          schedule: cfg,
          usesGithub: input.project.usesGithub,
          hasHeartbeatSource: input.project.hasHeartbeatSource,
          lastSyncedAt: input.project.lastSyncedAt,
          lastSyncErrorCode: input.project.lastSyncErrorCode,
        },
        runs: input.runs,
        publications: [],
        now: input.now,
      },
      input.periodDays,
    );
    if (occ.length >= MIN_HEALTH_RUNS) {
      const missed = occ.filter((o) => o.missed).length;
      // 유예 안에 시작했지만 30분 넘게 늦으면 반만 인정
      const late = occ.filter((o) => !o.missed && (o.delayMinutes ?? 0) > 30).length;
      const ratio = (occ.length - missed - late * 0.5) / occ.length;
      const ded = [
        ...(missed ? [`유예 시간 내 미시작 ${missed}회`] : []),
        ...(late ? [`30분 넘게 지연 ${late}회(절반 감점)`] : []),
      ];
      comps.push(comp('schedule_adherence', Math.max(0, ratio), `판정 가능한 예정 회차 ${occ.length}회`, ded));
      if (missed) recs.push('예약 실행 누락이 있습니다. 워크플로 활성 상태와 cron을 확인하세요.');
    } else {
      comps.push(
        comp(
          'schedule_adherence',
          null,
          `판정 가능한 예정 회차 ${occ.length}회(최소 ${MIN_HEALTH_RUNS}회) — 평가 불가`,
        ),
      );
    }
  } else {
    comps.push(comp('schedule_adherence', null, '비정기/N시간 주기 프로젝트 — 평가 대상 아님'));
  }

  // 3) 실제 결과물 완료율 — 게시 추적 데이터가 있을 때만. 없으면 0점이 아니라 평가 불가
  // 예약(아직 올라갈 때가 아니거나 결과를 기다리는 글)과 보류·취소는 결과가 아니므로 세지 않는다
  const decided = pubs.filter(
    (p) =>
      p.status === 'published' ||
      p.status === 'failed' ||
      (p.status !== 'scheduled' && p.status !== 'blocked' && now - t(p.updatedAt) > 6 * 3_600_000),
  );
  if (decided.length >= 1) {
    const ok = decided.filter((p) => p.status === 'published').length;
    const stuck = decided.filter((p) => p.status !== 'published' && p.status !== 'failed').length;
    const failed = decided.length - ok - stuck;
    comps.push(
      comp('deliverable_completion', ok / decided.length, `게시 결과 ${decided.length}건 중 게시 완료 보고 ${ok}건`, [
        ...(failed ? [`게시 실패 ${failed}건`] : []),
        ...(stuck ? [`6시간 넘게 미확정 ${stuck}건`] : []),
      ]),
    );
    if (ok < decided.length)
      recs.push('게시가 완료되지 않은 결과물이 있습니다. 실제 게시 여부를 플랫폼에서 확인하세요.');
  } else {
    comps.push(comp('deliverable_completion', null, '게시·결과물 추적 데이터 없음 — 평가 불가(0점 처리하지 않음)'));
  }

  // 4) 반복 장애 빈도 — 기간 안에 열린 장애. 1건당 2점, 반복(3회 초과)당 추가 1점 감점
  const ageDays = (now - t(input.project.createdAt)) / DAY;
  if (ageDays >= 1) {
    const inPeriod = input.incidents.filter((i) => t(i.last_seen_at) >= from);
    let penalty = 0;
    const ded: string[] = [];
    for (const i of inPeriod) {
      penalty += 2 + (i.occurrence_count > 3 ? 1 : 0);
    }
    if (inPeriod.length)
      ded.push(`장애 ${inPeriod.length}건(반복 많은 장애 ${inPeriod.filter((i) => i.occurrence_count > 3).length}건)`);
    const weight = HEALTH_WEIGHTS.incident_frequency;
    comps.push(
      comp('incident_frequency', Math.max(0, weight - penalty) / weight, `기간 내 장애 ${inPeriod.length}건`, ded),
    );
    if (inPeriod.length >= 3) recs.push('같은 유형 장애가 반복됩니다. Runbook으로 원인 점검을 실행하세요.');
  } else {
    comps.push(comp('incident_frequency', null, '등록 후 하루가 지나지 않음 — 평가 불가'));
  }

  // 5) 연동 상태·데이터 신선도
  if (input.project.usesGithub) {
    const fresh =
      input.project.lastSyncedAt &&
      !input.project.lastSyncErrorCode &&
      now - t(input.project.lastSyncedAt) <= 2 * 3_600_000;
    const ratio = (input.githubConnected ? 0.5 : 0) + (fresh ? 0.5 : 0);
    comps.push(
      comp('integration_freshness', ratio, 'GitHub 연결 + 최근 2시간 내 동기화', [
        ...(input.githubConnected ? [] : ['GitHub 연결 문제']),
        ...(fresh
          ? []
          : [
              input.project.lastSyncErrorCode
                ? `수집 실패(${input.project.lastSyncErrorCode})`
                : '동기화 2시간 이상 지연',
            ]),
      ]),
    );
    if (ratio < 1) recs.push('GitHub 연결·동기화를 확인하세요(연동 관리 화면).');
  } else if (input.project.hasHeartbeatSource) {
    const lastHb = input.runs.find((r) => r.sourceType === 'heartbeat')?.startedAt ?? null;
    const recentHb = lastHb !== null && now - t(lastHb) <= 3 * DAY;
    const ratio = (input.heartbeatKeyActive ? 0.5 : 0) + (recentHb ? 0.5 : 0);
    comps.push(
      comp('integration_freshness', ratio, 'Heartbeat 키 활성 + 최근 3일 내 수신', [
        ...(input.heartbeatKeyActive ? [] : ['활성 Heartbeat 키 없음']),
        ...(recentHb ? [] : ['최근 3일 수신 없음']),
      ]),
    );
  } else {
    comps.push(comp('integration_freshness', null, '자동 수집 연동 없음(수동) — 평가 불가'));
  }

  const evaluable = comps.filter((c) => c.points !== null);
  const evaluableWeight = evaluable.reduce((s, c) => s + c.weight, 0);
  const sufficient = evaluableWeight >= HEALTH_MIN_EVALUABLE_WEIGHT && completed.length >= MIN_HEALTH_RUNS;
  const raw = evaluable.reduce((s, c) => s + (c.points ?? 0), 0);
  const score = sufficient ? Math.round((raw / evaluableWeight) * 100) : null;
  return {
    periodDays: input.periodDays,
    computedAt: input.now.toISOString(),
    score,
    grade: score === null ? null : gradeOf(score),
    evaluableWeight,
    dataSufficient: sufficient,
    insufficientReason: sufficient
      ? null
      : completed.length < MIN_HEALTH_RUNS
        ? `완료 실행이 ${completed.length}회뿐입니다(최소 ${MIN_HEALTH_RUNS}회).`
        : `평가 가능한 항목 비중이 ${evaluableWeight}점입니다(최소 ${HEALTH_MIN_EVALUABLE_WEIGHT}점).`,
    components: comps,
    recommendations: [...new Set(recs)],
  };
}
