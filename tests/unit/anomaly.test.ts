import { describe, expect, it } from 'vitest';
import {
  detectAnomalies,
  fingerprintForAnomaly,
  scheduleOccurrences,
  type DetectorInput,
  type DetectorRun,
} from '../../worker/src/services/anomaly/detector';
import { mad, median, percentile } from '../../worker/src/services/anomaly/stats';

const NOW = new Date('2026-11-30T03:00:00Z'); // 12:00 KST
const DAY = 86_400_000;
let seq = 1;
const runAt = (
  daysAgo: number,
  status: string,
  durationSeconds: number | null = 300,
  extra: Partial<DetectorRun> = {},
): DetectorRun => {
  const start = new Date(NOW.getTime() - daysAgo * DAY);
  return {
    id: seq++,
    status,
    startedAt: start.toISOString(),
    completedAt: durationSeconds === null ? null : new Date(start.getTime() + durationSeconds * 1000).toISOString(),
    durationSeconds,
    workflowName: 'daily',
    sourceType: 'github_actions',
    ...extra,
  };
};

function input(
  runs: DetectorRun[],
  over: Partial<DetectorInput['project']> = {},
  pubs: DetectorInput['publications'] = [],
): DetectorInput {
  return {
    project: {
      id: 7,
      createdAt: new Date(NOW.getTime() - 60 * DAY).toISOString(),
      schedule: {
        cadence: 'irregular',
        expectedDays: [],
        intervalHours: null,
        expectedTimeLocal: null,
        timezone: 'Asia/Seoul',
        gracePeriodMinutes: 120,
      },
      usesGithub: true,
      hasHeartbeatSource: false,
      lastSyncedAt: new Date(NOW.getTime() - 10 * 60_000).toISOString(),
      lastSyncErrorCode: null,
      ...over,
    },
    runs: [...runs].sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? '')),
    publications: pubs,
    now: NOW,
  };
}

describe('통계 함수', () => {
  it('중앙값·분위수·MAD', () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(percentile([1, 2, 3, 4, 100], 0.95)).toBe(100);
    expect(mad([1, 1, 2, 2, 4, 6, 9])).toBe(1);
    expect(median([])).toBeNull();
  });
});

describe('이상 징후 판정', () => {
  it('표본이 부족하면 판정하지 않고 기준 데이터 부족으로 표시한다', () => {
    const r = detectAnomalies(input([runAt(0.1, 'success', 3000), runAt(1, 'success'), runAt(2, 'failure')]));
    expect(r.anomalies).toHaveLength(0);
    expect(r.baseline.sufficient).toBe(false);
    expect(r.baseline.reasons.join(' ')).toContain('표본 부족');
  });

  it('새 프로젝트는 등록 직후 기준 데이터 수집 중으로 표시한다', () => {
    const r = detectAnomalies(
      input([runAt(0.1, 'success')], { createdAt: new Date(NOW.getTime() - DAY).toISOString() }),
    );
    expect(r.baseline.reasons.join(' ')).toContain('기준 데이터');
  });

  it('최근 실행 시간이 중앙값의 2배 이상·P95 초과면 실행 시간 급증(4배 이상은 심각)', () => {
    const base = Array.from({ length: 8 }, (_, i) => runAt(i + 1, 'success', 300 + i * 5));
    const warn = detectAnomalies(input([runAt(0.1, 'success', 800), ...base])).anomalies.find(
      (a) => a.type === 'DURATION_SPIKE',
    );
    expect(warn?.severity).toBe('WARNING');
    expect(warn?.baseline).toBeGreaterThan(0);
    const crit = detectAnomalies(input([runAt(0.1, 'success', 1500), ...base])).anomalies.find(
      (a) => a.type === 'DURATION_SPIKE',
    );
    expect(crit?.severity).toBe('CRITICAL');
  });

  it('짧은 작업의 몇십 초 차이는 이상으로 보지 않는다', () => {
    const base = Array.from({ length: 8 }, (_, i) => runAt(i + 1, 'success', 20));
    const r = detectAnomalies(input([runAt(0.1, 'success', 70), ...base]));
    expect(r.anomalies.some((a) => a.type === 'DURATION_SPIKE')).toBe(false);
  });

  it('최근 5회 중 3회 실패는 주의, 연속 3회 실패는 심각', () => {
    const ok = Array.from({ length: 5 }, (_, i) => runAt(i + 5, 'success'));
    const mixed = detectAnomalies(
      input([
        runAt(0.1, 'failure'),
        runAt(1, 'success'),
        runAt(2, 'failure'),
        runAt(3, 'failure'),
        runAt(4, 'success'),
        ...ok,
      ]),
    );
    expect(mixed.anomalies.find((a) => a.type === 'FAILURE_BURST')?.severity).toBe('WARNING');
    const streak = detectAnomalies(input([runAt(0.1, 'failure'), runAt(1, 'failure'), runAt(2, 'failure'), ...ok]));
    const a = streak.anomalies.find((x) => x.type === 'FAILURE_BURST')!;
    expect(a.severity).toBe('CRITICAL');
    expect(a.title).toContain('연속 3회');
  });

  it('취소·건너뜀·진행 중은 실패율에 넣지 않는다(수집 오류도 run이 아니므로 제외)', () => {
    const runs = [
      runAt(0.1, 'cancelled'),
      runAt(0.5, 'skipped'),
      runAt(0.8, 'running', null),
      ...Array.from({ length: 6 }, (_, i) => runAt(i + 1, 'success')),
    ];
    expect(
      detectAnomalies(input(runs, { lastSyncErrorCode: 'NETWORK_ERROR' })).anomalies.some((a) =>
        a.type.startsWith('FAILURE'),
      ),
    ).toBe(false);
  });

  it('예약 누락 반복: 유예 안에 시작하지 않은 회차가 2회 이상이면 주의, 3회 이상이면 심각', () => {
    const schedule = {
      cadence: 'daily',
      expectedDays: [],
      intervalHours: null,
      expectedTimeLocal: '07:00',
      timezone: 'Asia/Seoul',
      gracePeriodMinutes: 120,
    };
    // 07:00 KST = 전날 22:00Z. NOW(03:00Z) 기준 오늘 회차는 0.208일 전
    const at = (d: number) => runAt(d + 5 / 24, 'success', 300);
    const runs = Array.from({ length: 15 }, (_, d) => d)
      .filter((d) => d !== 2 && d !== 3)
      .map(at); // 14일 중 2·3일 전 누락
    const r = detectAnomalies(input(runs, { schedule }));
    const miss = r.anomalies.find((a) => a.type === 'REPEATED_MISS');
    expect(miss?.severity).toBe('WARNING');
    expect(miss?.current).toBe(2);
    const three = Array.from({ length: 15 }, (_, d) => d)
      .filter((d) => ![2, 3, 5].includes(d))
      .map(at);
    expect(
      detectAnomalies(input(three, { schedule })).anomalies.find((a) => a.type === 'REPEATED_MISS')?.severity,
    ).toBe('CRITICAL');
  });

  it('GitHub 동기화가 늦으면(수집 지연) 예약 누락으로 판정하지 않는다', () => {
    const schedule = {
      cadence: 'daily',
      expectedDays: [],
      intervalHours: null,
      expectedTimeLocal: '07:00',
      timezone: 'Asia/Seoul',
      gracePeriodMinutes: 120,
    };
    const runs = [runAt(8, 'success'), runAt(9, 'success')];
    const r = detectAnomalies(
      input(runs, { schedule, lastSyncedAt: new Date(NOW.getTime() - 5 * 3_600_000).toISOString() }),
    );
    expect(r.baseline.dataStale).toBe(true);
    expect(r.anomalies.some((a) => a.type === 'REPEATED_MISS' || a.type === 'SCHEDULE_DELAY')).toBe(false);
  });

  it('비정기 프로젝트에는 예약 지연·누락 판정을 적용하지 않는다', () => {
    expect(scheduleOccurrences(input([runAt(1, 'success')]))).toEqual([]);
    const r = detectAnomalies(input(Array.from({ length: 6 }, (_, i) => runAt(i * 3 + 1, 'success'))));
    expect(r.baseline.reasons.join(' ')).toContain('비정기');
  });

  it('게시 단계가 6시간 넘게 미확정이면 주의, 24시간 넘으면 심각', () => {
    const pub = (hoursAgo: number) => ({
      id: hoursAgo,
      status: 'uploading',
      platform: 'youtube',
      title: 't',
      generatedAt: null,
      publishedAt: null,
      platformUrl: null,
      createdAt: new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString(),
      updatedAt: new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString(),
    });
    expect(detectAnomalies(input([], {}, [pub(2)])).anomalies.some((a) => a.type === 'PUBLICATION_STUCK')).toBe(false);
    expect(
      detectAnomalies(input([], {}, [pub(8)])).anomalies.find((a) => a.type === 'PUBLICATION_STUCK')?.severity,
    ).toBe('WARNING');
    expect(
      detectAnomalies(input([], {}, [pub(30)])).anomalies.find((a) => a.type === 'PUBLICATION_STUCK')?.severity,
    ).toBe('CRITICAL');
  });

  it('비정기 Heartbeat가 평소 간격보다 오래 오지 않으면 수신 지연', () => {
    const hb = Array.from({ length: 7 }, (_, i) => runAt(3 + i, 'success', 60, { sourceType: 'heartbeat' }));
    const r = detectAnomalies(input(hb, { usesGithub: false, hasHeartbeatSource: true }));
    expect(r.anomalies.find((a) => a.type === 'HEARTBEAT_LATE')?.severity).toBe('WARNING');
  });

  it('fingerprint는 프로젝트·유형·범위로 정해져 반복 감지돼도 같은 값이다', () => {
    expect(fingerprintForAnomaly(3, 'DURATION_SPIKE', 'daily')).toBe('anomaly:3:DURATION_SPIKE:daily');
    expect(fingerprintForAnomaly(3, 'FAILURE_BURST', null)).toBe('anomaly:3:FAILURE_BURST');
  });
});
