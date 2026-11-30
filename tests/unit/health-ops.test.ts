import { describe, expect, it } from 'vitest';
import { gradeOf, RUNBOOKS, runbooksFor, DEFAULT_OPS_ALERT_POLICY } from '../../shared/ops';
import { computeHealth, type HealthInput } from '../../worker/src/services/health/score';
import { decideIntegrationState, expiryInfo, parseGithubExpiry } from '../../worker/src/services/integrations/health';
import { shouldAlert } from '../../worker/src/services/ops/alerts';
import {
  buildRuleAnalysis,
  sanitizeRoutineAnalysis,
  type AnalysisContext,
} from '../../worker/src/services/analysis/rules';
import { opsLine, renderKakaoMessages, type DailyReport } from '../../worker/src/services/reporting/report';

const NOW = new Date('2026-11-30T03:00:00Z');
const DAY = 86_400_000;
let id = 1;
const run = (daysAgo: number, status: string) => {
  const s = new Date(NOW.getTime() - daysAgo * DAY).toISOString();
  return {
    id: id++,
    status,
    startedAt: s,
    completedAt: s,
    durationSeconds: 60,
    workflowName: 'w',
    sourceType: 'github_actions',
  };
};
const base = (over: Partial<HealthInput> = {}): HealthInput => ({
  periodDays: 14,
  now: NOW,
  project: {
    createdAt: new Date(NOW.getTime() - 60 * DAY).toISOString(),
    schedule: {
      cadence: 'irregular',
      expectedDays: [],
      intervalHours: null,
      expectedTimeLocal: null,
      timezone: 'Asia/Seoul',
      gracePeriodMinutes: 60,
    },
    usesGithub: true,
    hasHeartbeatSource: false,
    monitoringMode: 'github_actions',
    lastSyncedAt: new Date(NOW.getTime() - 600_000).toISOString(),
    lastSyncErrorCode: null,
  },
  githubConnected: true,
  heartbeatKeyActive: false,
  runs: [],
  publications: [],
  incidents: [],
  ...over,
});

describe('건강 점수', () => {
  it('게시 추적 데이터가 없으면 결과물 완료율을 0점이 아니라 평가 불가로 빼고 정규화한다', () => {
    const h = computeHealth(
      base({ runs: [run(1, 'success'), run(2, 'success'), run(3, 'success'), run(4, 'success')] }),
    );
    const deliver = h.components.find((c) => c.key === 'deliverable_completion')!;
    expect(deliver.points).toBeNull();
    expect(h.evaluableWeight).toBe(30 + 10 + 10); // 성공률 + 장애 빈도 + 연동(비정기라 일정 제외)
    expect(h.score).toBe(100);
    expect(h.grade).toBe('EXCELLENT');
  });

  it('실패와 장애가 있으면 감점 근거를 남긴다', () => {
    const h = computeHealth(
      base({
        runs: [run(1, 'failure'), run(2, 'success'), run(3, 'failure'), run(4, 'success')],
        incidents: [
          {
            category: 'RUN_FAILED',
            severity: 'high',
            occurrence_count: 5,
            first_seen_at: NOW.toISOString(),
            last_seen_at: NOW.toISOString(),
          },
        ],
      }),
    );
    const sr = h.components.find((c) => c.key === 'success_rate')!;
    expect(sr.ratio).toBe(0.5);
    expect(sr.deductions[0]).toContain('실패 2회');
    expect(h.components.find((c) => c.key === 'incident_frequency')!.points).toBe(7);
    expect(h.score).toBeLessThan(80);
  });

  it('완료 실행이 부족하면 숫자 대신 평가 데이터 부족', () => {
    const h = computeHealth(base({ runs: [run(1, 'success')] }));
    expect(h.score).toBeNull();
    expect(h.dataSufficient).toBe(false);
    expect(h.insufficientReason).toContain('최소 3회');
  });

  it('실제 게시 완료만 결과물 완료로 센다(파이프라인 성공 ≠ 게시)', () => {
    const pub = (status: string, hoursAgo: number) => ({
      id: id++,
      status,
      platform: 'youtube',
      title: null,
      generatedAt: null,
      publishedAt: null,
      platformUrl: null,
      createdAt: NOW.toISOString(),
      updatedAt: new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString(),
    });
    const h = computeHealth(
      base({
        runs: [run(1, 'success'), run(2, 'success'), run(3, 'success')],
        publications: [pub('published', 30), pub('uploading', 10), pub('failed', 50)],
      }),
    );
    expect(h.components.find((c) => c.key === 'deliverable_completion')!.ratio).toBeCloseTo(1 / 3);
  });

  it('등급 경계', () => {
    expect(gradeOf(90)).toBe('EXCELLENT');
    expect(gradeOf(89)).toBe('GOOD');
    expect(gradeOf(70)).toBe('NORMAL');
    expect(gradeOf(69)).toBe('WARNING');
    expect(gradeOf(49)).toBe('CRITICAL');
  });
});

describe('연동 만료·상태', () => {
  it('만료 단계(30·14·7·3·1일 전, 만료)', () => {
    const at = (days: number) => new Date(NOW.getTime() + days * DAY + 3_600_000).toISOString();
    expect(expiryInfo(at(40), 'manual', NOW).stage).toBeNull();
    expect(expiryInfo(at(20), 'manual', NOW).stage).toBe(30);
    expect(expiryInfo(at(10), 'manual', NOW).stage).toBe(14);
    expect(expiryInfo(at(5), 'manual', NOW).stage).toBe(7);
    expect(expiryInfo(at(2), 'manual', NOW).stage).toBe(3);
    expect(expiryInfo(at(0), 'manual', NOW).stage).toBe(1);
    expect(expiryInfo(new Date(NOW.getTime() - 1000).toISOString(), 'manual', NOW).stage).toBe(0);
    expect(expiryInfo(null, null, NOW)).toEqual({ expiresAt: null, source: null, daysLeft: null, stage: null });
  });

  it('상태 판정: 근거 없이 만료로 보지 않는다', () => {
    const none = expiryInfo(null, null, NOW);
    expect(decideIntegrationState({ status: 'connected', expiry: none, verifiedAt: '2026-01-01T00:00:00Z' })).toBe(
      'CONNECTED',
    );
    expect(decideIntegrationState({ status: 'connected', expiry: none, verifiedAt: null })).toBe('UNKNOWN');
    expect(decideIntegrationState({ status: 'reauth_required', expiry: none, verifiedAt: null })).toBe('ERROR');
    expect(decideIntegrationState({ status: null, expiry: none, verifiedAt: null })).toBe('DISCONNECTED');
    expect(
      decideIntegrationState({
        status: 'connected',
        expiry: expiryInfo(new Date(NOW.getTime() + 5 * DAY).toISOString(), 'manual', NOW),
        verifiedAt: 'x',
      }),
    ).toBe('EXPIRING');
    expect(
      decideIntegrationState({
        status: 'connected',
        expiry: expiryInfo(new Date(NOW.getTime() - DAY).toISOString(), 'manual', NOW),
        verifiedAt: 'x',
      }),
    ).toBe('EXPIRED');
  });

  it('GitHub 토큰 만료 헤더 파싱', () => {
    expect(parseGithubExpiry('2027-02-13 00:00:00 UTC')).toBe('2027-02-13T00:00:00.000Z');
    expect(parseGithubExpiry('2027-02-13 09:00:00 +0900')).toBe('2027-02-13T00:00:00.000Z');
    expect(parseGithubExpiry('garbage')).toBeNull();
    expect(parseGithubExpiry(null)).toBeNull();
  });
});

describe('Runbook·알림 정책', () => {
  it('외부 변경 조치(HIGH)와 미구현 조치는 실행기를 두지 않고, 자동 실행은 LOW만', () => {
    for (const r of RUNBOOKS) {
      if (r.risk === 'HIGH') expect(r.executable).toBe(false);
      if (r.autoEligible) expect(r.risk).toBe('LOW');
      if (!r.executable) expect(r.notImplementedReason).toBeTruthy();
    }
    expect(RUNBOOKS.find((r) => r.actionType === 'github.workflow_dispatch')!.executable).toBe(false);
  });

  it('장애 유형별 Runbook은 실행 가능 → 위험 낮은 순', () => {
    const list = runbooksFor({ incidentCategory: 'RUN_FAILED' });
    expect(list[0]!.risk).toBe('LOW');
    expect(list.map((r) => r.key)).toContain('rerun-failed-jobs');
    expect(runbooksFor({ incidentCategory: 'ANOMALY_DURATION_SPIKE' }).map((r) => r.key)).toContain('duration-review');
  });

  it('즉시 알림은 CRITICAL만, 프로젝트별로 끌 수 있다', () => {
    const p = DEFAULT_OPS_ALERT_POLICY;
    expect(shouldAlert(p, { severity: 'CRITICAL', projectId: 1 })).toBe(true);
    expect(shouldAlert(p, { severity: 'WARNING', projectId: 1 })).toBe(false);
    expect(
      shouldAlert({ ...p, projectOverrides: { '1': { enabled: false } } }, { severity: 'CRITICAL', projectId: 1 }),
    ).toBe(false);
    expect(shouldAlert({ ...p, opsAlertsEnabled: false }, { severity: 'CRITICAL', projectId: null })).toBe(false);
  });
});

describe('AI 분석(규칙 기반)', () => {
  const ctx = (over: Partial<AnalysisContext> = {}): AnalysisContext => ({
    incident: {
      id: 1,
      fingerprint: 'project:1:RUN_FAILED',
      category: 'RUN_FAILED',
      severity: 'high',
      title: '최근 실행 실패',
      description: 'GitHub Actions failure',
      status: 'open',
      firstSeenAt: NOW.toISOString(),
      lastSeenAt: NOW.toISOString(),
      occurrenceCount: 1,
      relatedRunId: 10,
    },
    project: {
      id: 1,
      name: 'P',
      repo: 'a/b',
      cadence: 'daily',
      expectedTimeLocal: '07:00',
      graceMinutes: 120,
      lastSyncedAt: NOW.toISOString(),
      lastSyncErrorCode: null,
      status: 'FAILED',
    },
    recentRuns: [
      {
        id: 10,
        status: 'failure',
        workflow: 'w',
        startedAt: '2026-11-30T00:00:00Z',
        durationSeconds: 60,
        errorCode: 'FAILURE',
        error: 'token=ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456 rejected',
        trigger: 'schedule',
        commitSha: 'abc',
      },
      {
        id: 9,
        status: 'success',
        workflow: 'w',
        startedAt: '2026-11-29T00:00:00Z',
        durationSeconds: 60,
        errorCode: null,
        error: null,
        trigger: 'schedule',
        commitSha: 'abc',
      },
      {
        id: 8,
        status: 'success',
        workflow: 'w',
        startedAt: '2026-11-28T00:00:00Z',
        durationSeconds: 60,
        errorCode: null,
        error: null,
        trigger: 'schedule',
        commitSha: 'abc',
      },
      {
        id: 7,
        status: 'success',
        workflow: 'w',
        startedAt: '2026-11-27T00:00:00Z',
        durationSeconds: 60,
        errorCode: null,
        error: null,
        trigger: 'schedule',
        commitSha: 'abc',
      },
    ],
    relatedRun: {
      id: 10,
      status: 'failure',
      workflow: 'w',
      startedAt: '2026-11-30T00:00:00Z',
      errorCode: 'FAILURE',
      error: 'Bearer abcdefghijklmnopqrstu',
      sourceType: 'github_actions',
      runAttempt: 1,
      commitSha: 'abc',
    },
    runEvents: [],
    failedSteps: [],
    commits: [],
    similarIncidents: [],
    publications: [],
    anomalies: [],
    maintenance: [],
    executions: [],
    integration: { github: 'connected', githubExpiresInDays: null, kakao: 'connected' },
    dataAccess: [{ source: 'GitHub job·step', status: 'unavailable', detail: 'GitHub 미연결' }],
    ...over,
  });

  it('FACT·HYPOTHESIS·UNKNOWN을 나누고, 접근 불가 출처는 추측 대신 UNKNOWN에 적는다', () => {
    const r = buildRuleAnalysis(ctx());
    expect(r.facts.length).toBeGreaterThan(0);
    expect(r.hypotheses.length).toBeGreaterThan(0);
    expect(r.unknowns.join(' ')).toContain('GitHub 미연결');
    expect(r.summary).toContain('AI 판단이 아닙니다');
    expect(r.runbooks).toContain('rerun-failed-jobs');
  });

  it('신뢰도는 보수적: 근거가 직접적이지 않으면 high를 쓰지 않는다', () => {
    const r = buildRuleAnalysis(ctx());
    expect(r.hypotheses.every((h) => h.confidence !== 'high')).toBe(true);
  });

  it('분석 결과에 비밀 값이 남지 않는다', () => {
    const r = buildRuleAnalysis(ctx());
    expect(JSON.stringify(r)).not.toMatch(/ghp_ABCDEF|Bearer abcdef/);
  });

  it('Routine 회신: 근거 없는 가설은 낮음, 등록되지 않은 Runbook key는 버린다', () => {
    const s = sanitizeRoutineAnalysis(
      { hypotheses: [{ title: 'x', confidence: 'high', evidence: [] }], runbooks: ['rerun-failed-jobs', 'rm -rf /'] },
      {},
    );
    expect(s.hypotheses[0]!.confidence).toBe('low');
    expect(s.runbooks).toEqual(['rerun-failed-jobs']);
  });
});

describe('정기 보고서 운영 요약 줄', () => {
  const report = (failed = 0): DailyReport => ({
    reportDate: '2026-11-30',
    generatedAt: NOW.toISOString(),
    timezone: 'Asia/Seoul',
    counts: { total: 10, NORMAL: 10 - failed, FAILED: failed, ATTENTION: 0, UNKNOWN: 0 },
    failed: Array.from({ length: failed }, (_, i) => ({
      projectId: i,
      name: `아주 긴 프로젝트 이름 ${i} 테스트용`,
      status: 'FAILED' as const,
      reason: '최근 실행 실패: GitHub Actions failure 원인 분석 필요',
      lastRunAt: NOW.toISOString(),
      lastRunUrl: null,
    })),
    attention: [],
    unknown: [],
    normal: [],
    globalIssues: [],
    analysisKind: 'rule',
    analysis: '모든 활성 프로젝트가 정상입니다.',
    isSample: false,
    ops: {
      yesterdayIncidents: { count: 1, titles: [] },
      newAnomalies: { count: 2, critical: 1, titles: [] },
      pendingRecoveries: 1,
      healthDrops: [],
      expiring: [{ name: 'GitHub 토큰', daysLeft: 3 }],
    },
  });

  it('요약 줄이 있으면 넣고, 메시지는 200자를 넘지 않는다', () => {
    expect(opsLine(report().ops)).toBe('⚡ 이상 2 · 복구대기 1 · 만료임박 1');
    const [m] = renderKakaoMessages(report(), NOW);
    expect(m).toContain('⚡ 이상 2');
    expect([...m!].length).toBeLessThanOrEqual(200);
  });

  it('자리가 모자라면 기존 정보(문제 프로젝트·분석)를 우선하고 요약 줄을 뺀다', () => {
    for (const n of [3, 4, 6]) {
      const [m] = renderKakaoMessages(report(n), NOW);
      expect([...m!].length).toBeLessThanOrEqual(200);
      const [plain] = renderKakaoMessages({ ...report(n), ops: undefined }, NOW);
      if (!m!.includes('⚡')) expect(m).toBe(plain);
    }
  });
});
