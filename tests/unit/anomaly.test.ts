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

  it('반복 실패 뒤 최신 실행이 2회 연속 성공하면 복구로 보고 반복 실패를 올리지 않는다', () => {
    const ok = Array.from({ length: 5 }, (_, i) => runAt(i + 5, 'success'));
    const r = detectAnomalies(
      input([
        runAt(0.1, 'success'),
        runAt(0.5, 'success'),
        runAt(1, 'failure'),
        runAt(2, 'failure'),
        runAt(3, 'failure'),
        ...ok,
      ]),
    );
    expect(r.anomalies.some((a) => a.type === 'FAILURE_BURST')).toBe(false);
    // 한 번만 성공했으면 아직 복구로 보지 않는다(5회 중 3회 실패 → 주의)
    const once = detectAnomalies(
      input([runAt(0.1, 'success'), runAt(1, 'failure'), runAt(2, 'failure'), runAt(3, 'failure'), ...ok]),
    );
    expect(once.anomalies.find((a) => a.type === 'FAILURE_BURST')?.severity).toBe('WARNING');
  });

  it('중앙값이 0분대인 짧은 작업은 4배를 넘어도 증가량이 10분 미만이면 심각으로 올리지 않는다', () => {
    // 백업 cron이 ‘이미 보냄’으로 20초 만에 끝나는 프로젝트의 실행이 7분으로 늘어난 경우(5분 미만 증가는 이상으로 보지 않는다)
    const base = Array.from({ length: 8 }, (_, i) => runAt(i + 1, 'success', 20 + i));
    const a = detectAnomalies(input([runAt(0.1, 'success', 420), ...base])).anomalies.find(
      (x) => x.type === 'DURATION_SPIKE',
    );
    expect(a?.severity).toBe('WARNING');
  });

  it('대부분 건너뛰는 워크플로는 실제 작업한 실행끼리 비교한다(TechLog 2026-12-22 오탐)', () => {
    // 하루 4회 중 3회는 ‘오늘 글 있음’으로 15초 만에 끝나고 1회만 실제로 작성(2~14분)
    const work = [132, 444, 152, 481, 321, 242, 488, 209, 394, 573, 453, 702, 822, 675];
    const prior = work.flatMap((sec, i) => [
      runAt(i + 1, 'success', sec),
      ...[0.2, 0.4, 0.6].map((d) => runAt(i + 1 + d, 'success', 15)),
    ]);
    const find = (runs: DetectorRun[], type: string) => detectAnomalies(input(runs)).anomalies.find((a) => a.type === type);
    expect(find([runAt(0.1, 'success', 850), ...prior], 'DURATION_SPIKE')).toBeUndefined();
    // 실제 작업 실행끼리 비교해도 훨씬 길면 심각
    const real = find([runAt(0.1, 'success', 7200), ...prior], 'DURATION_SPIKE');
    expect(real?.severity).toBe('CRITICAL');
    expect(real?.baseline).toBeGreaterThan(300);
    // 긴 실행이 드물면(기준 미달) 전체 표본으로 판정하고, 1분 미만 중앙값은 초로 쓴다
    const rare = find([runAt(0.1, 'success', 900), ...prior.filter((r) => r.durationSeconds === 15)], 'DURATION_SPIKE');
    expect(rare?.severity).toBe('CRITICAL');
    expect(rare?.title).toContain('중앙값 15초');
  });

  it('짧은 점검 실행과 실제 작업이 섞인 것만으로는 증가 추세로 보지 않는다(IssueFlow 2026-12-29 오탐)', () => {
    const trend = (recent: number[]) => {
      const older = Array.from({ length: 24 }, (_, i) => runAt(3 + i, 'success', i % 3 === 0 ? 180 : 50 + (i % 5)));
      const runs = [...recent.map((sec, i) => runAt(0.1 + i * 0.4, 'success', sec)), ...older];
      return detectAnomalies(input(runs)).anomalies.find((a) => a.type === 'DURATION_TREND');
    };
    expect(trend([184, 53, 48, 170, 280])).toBeUndefined();
    // 최근 실행이 대부분 느려졌으면 그대로 잡는다(한 번 빨리 끝난 실행이 섞여도)
    expect(trend([184, 170, 53, 190, 280])?.severity).toBe('WARNING');
    expect(trend([184, 170, 175, 190, 280])?.evidence.slowRuns).toBe(5);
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
      .filter((d) => d !== 1 && d !== 3)
      .map(at); // 14일 중 1·3일 전 누락(최근 2회가 연달아 정시는 아니므로 아직 복구 아님)
    const r = detectAnomalies(input(runs, { schedule }));
    const miss = r.anomalies.find((a) => a.type === 'REPEATED_MISS');
    expect(miss?.severity).toBe('WARNING');
    expect(miss?.current).toBe(2);
    const three = Array.from({ length: 15 }, (_, d) => d)
      .filter((d) => ![1, 3, 5].includes(d))
      .map(at);
    expect(
      detectAnomalies(input(three, { schedule })).anomalies.find((a) => a.type === 'REPEATED_MISS')?.severity,
    ).toBe('CRITICAL');
  });

  it('예약 누락 반복: 마지막 누락이 7일보다 오래됐고 이후 계속 정상이면 올리지 않는다', () => {
    const schedule = {
      cadence: 'daily',
      expectedDays: [],
      intervalHours: null,
      expectedTimeLocal: '07:00',
      timezone: 'Asia/Seoul',
      gracePeriodMinutes: 120,
    };
    const at = (d: number) => runAt(d + 5 / 24, 'success', 300);
    // 12·13일 전 누락(예: FactBokAI cron 지연 → 이후 dispatch로 해결), 최근 11일 정상
    const runs = Array.from({ length: 15 }, (_, d) => d)
      .filter((d) => d !== 12 && d !== 13)
      .map(at);
    expect(detectAnomalies(input(runs, { schedule })).anomalies.some((a) => a.type === 'REPEATED_MISS')).toBe(false);
  });

  it('예약 누락 반복: 누락 뒤 최근 2회가 연달아 제시간에 시작하면 복구로 보고 올리지 않는다', () => {
    // 2026-12-14 MorningBrief 실제 패턴: 07:12 예정·유예 150분, 등록 6일째.
    // GitHub cron이 8~12시간 늦어 2·3·4일 전 누락 → dispatch Worker(07:02) 도입 후 0·1일 전 정시 실행
    const schedule = {
      cadence: 'daily',
      expectedDays: [],
      intervalHours: null,
      expectedTimeLocal: '07:12',
      timezone: 'Asia/Seoul',
      gracePeriodMinutes: 150,
    };
    const due = (d: number) => NOW.getTime() - d * DAY - (3 * 60 - 12) * 60_000; // 07:12 KST = 22:12Z 전날
    const run = (ms: number) => ({ ...runAt(0, 'success', 50), startedAt: new Date(ms).toISOString() });
    const runs = [
      run(due(0) - 10 * 60_000), // 07:02 dispatch
      run(due(1) - 10 * 60_000),
      run(due(2) + 9 * 3600_000), // GitHub cron 16:12 — 유예 밖
      run(due(3) + 12 * 3600_000),
      run(due(4) + 10 * 3600_000),
    ];
    const over = { schedule, createdAt: new Date(NOW.getTime() - 6 * DAY).toISOString() };
    const occ = scheduleOccurrences(input(runs, over));
    expect(occ.map((o) => o.missed)).toEqual([true, true, true, false, false]);
    expect(detectAnomalies(input(runs, over)).anomalies.some((a) => a.type === 'REPEATED_MISS')).toBe(false);
    // 정시 실행이 한 번뿐이면 아직 복구로 보지 않는다
    const once = detectAnomalies(input(runs.slice(1), over)); // 오늘 회차 누락
    expect(once.anomalies.some((a) => a.type === 'REPEATED_MISS')).toBe(true);
  });

  it('중요도 높음은 최근 2회 연속 누락이면 표본이 5회 미만이어도 심각으로 올린다', () => {
    // 2026-12-10~12 MorningBrief: 등록 직후 dispatch 토큰 누락으로 연속 누락 → 표본 부족으로 3일간 알림 없음
    const schedule = {
      cadence: 'daily',
      expectedDays: [],
      intervalHours: null,
      expectedTimeLocal: '07:12',
      timezone: 'Asia/Seoul',
      gracePeriodMinutes: 150,
    };
    const due = (d: number) => NOW.getTime() - d * DAY - (3 * 60 - 12) * 60_000;
    const run = (ms: number) => ({ ...runAt(0, 'success', 50), startedAt: new Date(ms).toISOString() });
    // 판정 회차 3개(2일 전 정시, 1일 전·오늘 누락 — 늦은 cron은 유예 밖)
    const runs = [run(due(1) + 10 * 3600_000), run(due(2) - 10 * 60_000)];
    const over = { schedule, createdAt: new Date(NOW.getTime() - 4 * DAY).toISOString() };
    expect(scheduleOccurrences(input(runs, over)).map((o) => o.missed)).toEqual([false, true, true]);
    const high = detectAnomalies(input(runs, { ...over, priority: 'high' })).anomalies.find(
      (a) => a.type === 'REPEATED_MISS',
    );
    expect(high?.severity).toBe('CRITICAL');
    expect(high?.title).toContain('2회 연속');
    // 보통 중요도는 기존대로 표본(5회)이 모일 때까지 판정하지 않는다
    expect(detectAnomalies(input(runs, over)).anomalies.some((a) => a.type === 'REPEATED_MISS')).toBe(false);
    // 높음이라도 최근 1회만 누락이면 올리지 않는다(하루 늦은 cron 등)
    const one = [run(due(1) - 10 * 60_000), ...runs]; // 1일 전 정시로 바꿈
    expect(
      detectAnomalies(input(one, { ...over, priority: 'high' })).anomalies.some((a) => a.type === 'REPEATED_MISS'),
    ).toBe(false);
  });

  it('커밋 감시: 변경 없는 날의 공백(사흘 연속 포함)은 누락이 아니고, 7회 연속 공백만 주의로 센다', () => {
    const schedule = {
      cadence: 'daily',
      expectedDays: [],
      intervalHours: null,
      expectedTimeLocal: '09:00',
      timezone: 'Asia/Seoul',
      gracePeriodMinutes: 120,
    };
    // 09:00 KST = 전날 00:00Z. NOW(03:00Z) 기준 오늘 회차는 0.125일 전
    const commit = (d: number) => runAt(d + 3 / 24 - 7 / 1440, 'success', 0, { sourceType: 'github_commits' });
    // DevVibe 실제 패턴: 1일 전 공백, 1~2일 전 연속 공백, 8일 전 공백
    const devvibe = Array.from({ length: 15 }, (_, d) => d)
      .filter((d) => ![1, 2, 8].includes(d))
      .map(commit);
    const watch = { schedule, commitWatch: true };
    expect(detectAnomalies(input(devvibe, watch)).anomalies.some((a) => a.type === 'REPEATED_MISS')).toBe(false);
    // 같은 데이터라도 Actions 감시였다면 누락으로 본다(기존 동작 유지)
    expect(detectAnomalies(input(devvibe, { schedule })).anomalies.some((a) => a.type === 'REPEATED_MISS')).toBe(true);
    // DevVibe 2026-12-13~15: 1~3일 전 사흘 연속 ‘변경 없음’ → 누락 아님
    const quiet = Array.from({ length: 15 }, (_, d) => d)
      .filter((d) => d === 0 || d > 3)
      .map(commit);
    expect(detectAnomalies(input(quiet, watch)).anomalies.some((a) => a.type === 'REPEATED_MISS')).toBe(false);
    // 루틴이 멈춤: 1~8일 전 연속 공백 → 8회 누락, 커밋 없음만 근거라 주의까지
    const dead = Array.from({ length: 15 }, (_, d) => d)
      .filter((d) => d === 0 || d > 8)
      .map(commit);
    const miss = detectAnomalies(input(dead, watch)).anomalies.find((a) => a.type === 'REPEATED_MISS');
    expect(miss?.current).toBe(8);
    expect(miss?.severity).toBe('WARNING');
  });

  it('예약 지연: 이전 회차 기준이 없으면 유예 안의 지연(유예 50% 미만)은 이상으로 보지 않는다', () => {
    // CloudRepo: 03:00 예정, 유예 780분. 기기가 잠들어 있어 깨어날 때(5~8시간 뒤) 실행되는 것은 설계상 정상
    const schedule = {
      cadence: 'daily',
      expectedDays: [],
      intervalHours: null,
      expectedTimeLocal: '03:00',
      timezone: 'Asia/Seoul',
      gracePeriodMinutes: 780,
    };
    const created = new Date(NOW.getTime() - 7 * DAY).toISOString();
    // 03:00 KST = 전날 18:00Z = NOW 기준 (d + 9/24)일 전
    const late = (d: number, delayMin: number) =>
      runAt(d + 9 / 24 - delayMin / 1440, 'success', 600, { sourceType: 'heartbeat', workflowName: 'repovault' });
    const runs = [late(1, 467), late(2, 360), late(3, 283), late(4, 480), late(5, 9)];
    const base = { schedule, createdAt: created, usesGithub: false, hasHeartbeatSource: true };
    expect(detectAnomalies(input(runs, base)).anomalies.some((a) => a.type === 'SCHEDULE_DELAY')).toBe(false);
    // 유예의 절반을 넘게 계속 늦으면 기준이 없어도 알린다
    const worse = [late(1, 600), late(2, 560), late(3, 500), late(4, 480), late(5, 9)];
    expect(detectAnomalies(input(worse, base)).anomalies.some((a) => a.type === 'SCHEDULE_DELAY')).toBe(true);
  });

  it('로컬 Heartbeat: 벽시계 소요만 있으면 실행 시간 급증을 심각으로 올리지 않고, activeSeconds가 있으면 그 값으로 비교한다', () => {
    const hb = (d: number, sec: number, extra: Partial<DetectorRun> = {}) =>
      runAt(d, 'success', sec, { sourceType: 'heartbeat', workflowName: 'repovault', ...extra });
    const prior = [hb(1, 575), hb(2, 472), hb(3, 890), hb(4, 487), hb(5, 7355), hb(6, 672), hb(7, 571), hb(8, 538)];
    const base = { usesGithub: false, hasHeartbeatSource: true };
    // CloudRepo 실제: 03:02 시작 → 기기 잠자기 → 10:33 완료(452분)
    const spike = detectAnomalies(input([hb(0.1, 27090), ...prior], base)).anomalies.find(
      (a) => a.type === 'DURATION_SPIKE',
    );
    expect(spike?.severity).toBe('WARNING');
    expect(spike?.title).toContain('잠자기');
    // 에이전트가 실제 작업 시간을 보내면 잠든 시간은 빠진다 → 이상 아님
    const active = detectAnomalies(input([hb(0.1, 27090, { activeSeconds: 640 }), ...prior], base)).anomalies;
    expect(active.some((a) => a.type === 'DURATION_SPIKE')).toBe(false);
    // 실제 작업 시간이 정말 길면 심각
    const real = detectAnomalies(input([hb(0.1, 27090, { activeSeconds: 27000 }), ...prior], base)).anomalies.find(
      (a) => a.type === 'DURATION_SPIKE',
    );
    expect(real?.severity).toBe('CRITICAL');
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

  describe('성공했지만 일부 실패 반복', () => {
    const partial = (daysAgo: number, status = 'PARTIAL', errorCode: string | null = 'gmail_login_required') =>
      runAt(daysAgo, 'success', 60, { summary: { status, errorCode } });
    const find = (runs: DetectorRun[]) => detectAnomalies(input(runs)).anomalies.find((a) => a.type === 'PARTIAL_STREAK');

    it('같은 원인이 이틀 이상 이어지면 주의로 올리고 며칠째인지 적는다', () => {
      expect(find([partial(0)])).toBeUndefined();
      expect(find([partial(0), partial(1), partial(2), partial(3, 'PASS', null)])).toMatchObject({ severity: 'WARNING', current: 3 });
    });

    it('요약이 없는 실행은 건너뛰고, 하루에 여러 번 돌면 하루로 센다', () => {
      expect(find([runAt(0, 'success', 60), partial(0.05), partial(0.1), partial(1)])).toMatchObject({ current: 2 });
    });

    it('다시 정상이 됐거나 원인이 다르거나 모르면 올리지 않는다', () => {
      expect(find([partial(0, 'PASS', null), partial(1), partial(2)])).toBeUndefined();
      expect(find([partial(0), partial(1, 'PARTIAL', 'other')])).toBeUndefined();
      expect(find([partial(0, 'PARTIAL', null), partial(1, 'PARTIAL', null)])).toBeUndefined();
      expect(find([partial(5), partial(6)])).toBeUndefined(); // 지금 일이 아니다
    });
  });

  it('fingerprint는 프로젝트·유형·범위로 정해져 반복 감지돼도 같은 값이다', () => {
    expect(fingerprintForAnomaly(3, 'DURATION_SPIKE', 'daily')).toBe('anomaly:3:DURATION_SPIKE:daily');
    expect(fingerprintForAnomaly(3, 'FAILURE_BURST', null)).toBe('anomaly:3:FAILURE_BURST');
  });
});
