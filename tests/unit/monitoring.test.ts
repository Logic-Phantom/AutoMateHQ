import { describe, expect, it } from 'vitest';
import { PROJECT_PRESETS } from '../../shared/presets';
import { projectInputSchema } from '../../shared/schemas';
import { classify, summarize, type SignalInput } from '../../worker/src/services/monitoring/classifier';
import { ruleBasedAnalysis } from '../../worker/src/services/reporting/report';
import { isScheduledDay, lastDueOccurrence, nextOccurrence } from '../../worker/src/services/monitoring/schedule';

// 2026-11-16(월) 09:00 KST = 2026-11-16T00:00Z
const NOW = new Date('2026-11-16T00:00:00Z');

function input(over: Partial<SignalInput> & { schedule?: Partial<SignalInput['project']['schedule']> } = {}): SignalInput {
  const { schedule, project, ...rest } = over;
  return {
    project: {
      id: 1,
      isActive: true,
      monitoringMode: 'github_actions',
      hasGithubSource: true,
      hasHeartbeatSource: false,
      createdAt: '2026-10-01T00:00:00Z',
      schedule: {
        cadence: 'daily',
        expectedDays: [],
        intervalHours: null,
        expectedTimeLocal: '07:00',
        timezone: 'Asia/Seoul',
        gracePeriodMinutes: 60,
        ...schedule,
      },
      ...(project ?? {}),
    },
    runs: [],
    publications: [],
    githubIntegrationStatus: 'connected',
    lastSyncErrorCode: null,
    externalIncidents: [],
    now: NOW,
    ...rest,
  } as SignalInput;
}

const run = (id: number, status: string, startedAt: string) => ({ id, status, startedAt, completedAt: startedAt });

describe('상태 판정', () => {
  it('정상 완료 run은 NORMAL', () => {
    const c = classify(input({ runs: [run(1, 'success', '2026-11-15T22:05:00Z')] }));
    expect(c.status).toBe('NORMAL');
  });

  it('실패 run은 FAILED', () => {
    const c = classify(input({ runs: [run(2, 'failure', '2026-11-15T22:05:00Z'), run(1, 'success', '2026-11-14T22:05:00Z')] }));
    expect(c.status).toBe('FAILED');
    expect(c.reasons.some((r) => r.code === 'RUN_FAILED' && r.relatedRunId === 2)).toBe(true);
  });

  it('실패 후 성공하면 다시 NORMAL', () => {
    const c = classify(input({ runs: [run(3, 'success', '2026-11-15T23:00:00Z'), run(2, 'failure', '2026-11-15T22:05:00Z')] }));
    expect(c.status).toBe('NORMAL');
  });

  it('완료 보고 없이 끊긴 heartbeat 실행은 이후 실행이 끝나면 장시간 실행으로 보지 않는다', () => {
    const hb = (id: number, status: string, startedAt: string) => ({ ...run(id, status, startedAt), sourceType: 'heartbeat' });
    const orphan = hb(1, 'running', '2026-11-14T23:58:00Z');
    const codes = (runs: SignalInput['runs']) => classify(input({ runs })).reasons.map((r) => r.code);
    expect(codes([hb(2, 'success', '2026-11-15T22:05:00Z'), orphan])).not.toContain('LONG_RUNNING');
    // 이후에 끝난 실행이 없거나, 끊긴 실행보다 먼저 시작한 성공뿐이면 계속 알린다
    expect(codes([orphan])).toContain('LONG_RUNNING');
    expect(codes([orphan, hb(0, 'success', '2026-11-14T21:36:00Z')])).toContain('LONG_RUNNING');
    // 이후 실행이 새로 멈추면 그 실행으로 알린다
    const stuck = classify(input({ runs: [hb(3, 'running', '2026-11-15T20:00:00Z'), hb(2, 'success', '2026-11-15T10:00:00Z'), orphan] }));
    expect(stuck.reasons.find((r) => r.code === 'LONG_RUNNING')?.relatedRunId).toBe(3);
    // GitHub 실행은 상태를 GitHub가 확정하므로 그대로 판정한다
    expect(codes([run(2, 'success', '2026-11-15T22:05:00Z'), run(1, 'running', '2026-11-14T23:58:00Z')])).toContain('LONG_RUNNING');
  });

  it('예정 시각+유예 시간이 지나도록 실행이 없으면 ATTENTION(MISSED_RUN)', () => {
    // 오늘 07:00 KST 예정, 유예 60분 → 08:00 이후 미실행. 마지막 실행은 어제.
    const c = classify(input({ runs: [run(1, 'success', '2026-11-14T22:05:00Z')] }));
    expect(c.status).toBe('ATTENTION');
    expect(c.reasons.map((r) => r.code)).toContain('MISSED_RUN');
  });

  it('GitHub 기록을 아직 가져오지 못한 회차는 미실행으로 보지 않고, 가져온 뒤에도 없으면 알린다', () => {
    // 2026-12-23: 07시에 정상 실행됐는데 HQ 가 멈췄다 09:00에 깨어나 수집 전에 판정 → 가짜 장애 4건
    const runs = [run(1, 'success', '2026-11-14T22:05:00Z')];
    const codes = (over: Partial<SignalInput>) => classify(input({ runs, ...over })).reasons.map((r) => r.code);
    expect(codes({ lastSyncedAt: '2026-11-15T19:00:00Z' })).not.toContain('MISSED_RUN');
    expect(codes({ lastSyncedAt: null })).not.toContain('MISSED_RUN');
    expect(codes({ lastSyncedAt: '2026-11-15T22:59:00Z' })).not.toContain('MISSED_RUN'); // 유예(08:00) 전 수집
    expect(codes({ lastSyncedAt: '2026-11-15T23:10:00Z' })).toContain('MISSED_RUN');
    // 어제 회차의 누락은 오늘 수집을 기다리는 동안에도 유지된다(닫혔다 다시 열리지 않게)
    expect(codes({ lastSyncedAt: '2026-11-15T19:00:00Z', runs: [run(1, 'success', '2026-11-13T22:05:00Z')] })).toContain('MISSED_RUN');
    // 수집 자체가 실패하면 수집 오류로만 알린다
    const failed = codes({ lastSyncedAt: '2026-11-15T23:50:00Z', lastSyncErrorCode: 'NETWORK_ERROR' });
    expect(failed).toContain('COLLECTION_ERROR');
    expect(failed).not.toContain('MISSED_RUN');
  });

  it('유예 시간 안이면 아직 미실행으로 보지 않는다', () => {
    const c = classify(input({ now: new Date('2026-11-15T22:30:00Z'), runs: [run(1, 'success', '2026-11-14T22:05:00Z')] }));
    expect(c.reasons.map((r) => r.code)).not.toContain('MISSED_RUN');
    expect(c.status).toBe('NORMAL');
  });

  it('실행 예정일이 아닌 날은 미실행으로 판정하지 않는다(평일 일정, 일요일)', () => {
    // 2026-11-15(일) 12:00 KST. 마지막 실행 금요일 07:05 KST.
    const c = classify(
      input({
        now: new Date('2026-11-15T03:00:00Z'),
        schedule: { cadence: 'weekdays' },
        runs: [run(1, 'success', '2026-11-12T22:05:00Z')],
      }),
    );
    expect(c.reasons.map((r) => r.code)).not.toContain('MISSED_RUN');
    expect(c.status).toBe('NORMAL');
  });

  it('커밋 감시는 변경 없는 날 커밋이 없어도 미실행으로 보지 않고, 7회 연속 공백이면 MISSED_RUN', () => {
    // NOW = 11-16 09:00 KST, 예정 07:00·유예 60분
    const commitWatch = { project: { monitoringMode: 'github_commits' } as never };
    const oneGap = classify(input({ ...commitWatch, runs: [run(1, 'success', '2026-11-14T22:05:00Z')] }));
    expect(oneGap.reasons.map((r) => r.code)).not.toContain('MISSED_RUN');
    // DevVibe 2026-12-13~15: 사흘 연속 ‘변경 없음’ 정상 종료 → 누락 아님
    const threeGaps = classify(input({ ...commitWatch, runs: [run(1, 'success', '2026-11-12T22:05:00Z')] }));
    expect(threeGaps.reasons.map((r) => r.code)).not.toContain('MISSED_RUN');
    const sixGaps = classify(input({ ...commitWatch, runs: [run(1, 'success', '2026-11-09T22:05:00Z')] }));
    expect(sixGaps.reasons.map((r) => r.code)).not.toContain('MISSED_RUN');
    const sevenGaps = classify(input({ ...commitWatch, runs: [run(1, 'success', '2026-11-08T22:05:00Z')] }));
    expect(sevenGaps.status).toBe('ATTENTION');
    expect(sevenGaps.reasons.find((r) => r.code === 'MISSED_RUN')?.message).toContain('7번 연속');
  });

  it('데이터가 없거나 연동이 안 되면 UNKNOWN(정상으로 간주하지 않음)', () => {
    expect(classify(input({ runs: [] , project: { hasGithubSource: true } as never })).status).not.toBe('NORMAL');
    const noToken = classify(input({ githubIntegrationStatus: 'not_connected', runs: [] }));
    expect(noToken.status).toBe('UNKNOWN');
    const noSource = classify(
      input({ project: { id: 1, isActive: true, monitoringMode: 'heartbeat', hasGithubSource: false, hasHeartbeatSource: false, createdAt: '2026-10-01T00:00:00Z' } as never }),
    );
    expect(noSource.status).toBe('UNKNOWN');
  });

  it('최근 등록 프로젝트는 기준선 기간 동안 MISSED_RUN을 만들지 않는다', () => {
    const c = classify(input({ project: { createdAt: '2026-11-15T20:00:00Z' } as never, runs: [] }));
    expect(c.reasons.map((r) => r.code)).not.toContain('MISSED_RUN');
    expect(c.status).toBe('UNKNOWN');
  });

  it('수집 실패는 프로젝트 실패(FAILED)와 구별해 ATTENTION으로 둔다', () => {
    const c = classify(input({ lastSyncErrorCode: 'NETWORK_ERROR', runs: [run(1, 'success', '2026-11-15T22:05:00Z')] }));
    expect(c.status).toBe('ATTENTION');
    expect(c.reasons.map((r) => r.code)).toContain('COLLECTION_ERROR');
  });

  it('파이프라인 성공이어도 게시 실패면 FAILED', () => {
    const c = classify(
      input({
        runs: [run(1, 'success', '2026-11-15T22:05:00Z')],
        publications: [{ status: 'failed', platform: 'instagram', title: '카드', updatedAt: '2026-11-15T22:10:00Z', errorCode: '401' }],
      }),
    );
    expect(c.status).toBe('FAILED');
  });

  it('집계 숫자는 활성 프로젝트 수와 일치하고 비활성은 제외한다', () => {
    const s = summarize([
      { isActive: true, status: 'NORMAL' },
      { isActive: true, status: 'FAILED' },
      { isActive: true, status: 'ATTENTION' },
      { isActive: true, status: 'UNKNOWN' },
      { isActive: false, status: 'NORMAL' },
    ]);
    expect(s.total).toBe(4);
    expect(s.NORMAL + s.FAILED + s.ATTENTION + s.UNKNOWN).toBe(s.total);
  });
});

describe('일정 계산', () => {
  const cfg = { cadence: 'weekly', expectedDays: [1, 3], intervalHours: null, expectedTimeLocal: '07:00', timezone: 'Asia/Seoul', gracePeriodMinutes: 30 };
  it('주간 일정 요일 판정', () => {
    expect(isScheduledDay(cfg, '2026-11-16')).toBe(true); // 월
    expect(isScheduledDay(cfg, '2026-11-17')).toBe(false); // 화
  });
  it('KST 07:00은 UTC 전날 22:00', () => {
    const due = lastDueOccurrence(cfg, NOW, null);
    expect(due?.toISOString()).toBe('2026-11-15T22:00:00.000Z');
    expect(nextOccurrence(cfg, NOW, null)?.toISOString()).toBe('2026-11-17T22:00:00.000Z'); // 수 07:00 KST
  });
  it('interval 주기는 마지막 실행 기준', () => {
    const icfg = { ...cfg, cadence: 'interval', intervalHours: 8, expectedTimeLocal: null };
    expect(lastDueOccurrence(icfg, NOW, new Date('2026-11-15T10:00:00Z'))?.toISOString()).toBe('2026-11-15T18:00:00.000Z');
    expect(lastDueOccurrence(icfg, NOW, new Date('2026-11-15T20:00:00Z'))).toBeNull();
  });
});

describe('규칙 기반 점검 요약', () => {
  it('확인 필요 프로젝트가 있으면 모두 정상이라고 쓰지 않는다', () => {
    const item = { projectId: 12, name: 'CloudRepo', status: 'ATTENTION' as const, reason: '3시간 넘게 실행 중입니다.', lastRunAt: null, lastRunUrl: null };
    const text = ruleBasedAnalysis({
      failed: [],
      attention: [item],
      unknown: [],
      globalIssues: [],
      counts: { total: 14, NORMAL: 13, FAILED: 0, ATTENTION: 1, UNKNOWN: 0 },
    });
    expect(text).toContain('확인 필요 1건');
    expect(text).not.toContain('정상');
  });
});

describe('조랭이(ImJR) 프리셋: 몇 시간씩 늦게 도는 예약', () => {
  const preset = PROJECT_PRESETS.find((p) => p.presetId === 'imjr')!.input;
  const schedule = { expectedTimeLocal: preset.expectedTimeLocal!, gracePeriodMinutes: preset.gracePeriodMinutes! };
  const yesterday = run(1, 'success', '2026-12-28T06:00:00Z'); // 12-28 15:00 KST
  const at = (iso: string, runs = [yesterday]) => classify(input({ schedule, runs, now: new Date(iso), lastSyncedAt: iso }));
  const codes = (iso: string, runs?: (typeof yesterday)[]) => at(iso, runs).reasons.map((r) => r.code);

  it('등록 형식에 맞는다', () => {
    expect(projectInputSchema.safeParse(preset).success).toBe(true);
  });
  it('저녁까지 기다리고, 21:10이 지나도 실행이 없으면 다음 날 게시 전에 알린다', () => {
    expect(codes('2026-12-29T11:00:00Z')).not.toContain('MISSED_RUN'); // 20:00 KST
    expect(codes('2026-12-29T12:20:00Z')).toContain('MISSED_RUN'); // 21:20 KST
  });
  it('8시간 늦게 돌아도 오늘 실행으로 센다', () => {
    const late = run(2, 'success', '2026-12-29T10:40:00Z'); // 19:40 KST
    expect(at('2026-12-29T12:20:00Z', [late, yesterday]).status).toBe('NORMAL');
  });
});
