import { describe, expect, it } from 'vitest';
import { runScheduledTick } from '../../worker/src/scheduler';
import { verifyRecoveries } from '../../worker/src/services/runbooks/service';
import { body, createHarness, json, mockFetch, type MockCall } from '../helpers/harness';

const NOW = new Date('2026-11-30T03:00:00Z'); // 12:00 KST
const DAY = 86_400_000;
const FIRE_URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_01ABCDEFGHJKLMNOP/fire';
const ROUTINE_TOKEN = 'sk-ant-oat01-' + 'x'.repeat(40);
const GH_TOKEN = 'github_pat_' + 'A'.repeat(40);
type H = Awaited<ReturnType<typeof createHarness>>;

/** GitHub·Routine 응답을 흉내 낸다. 처리하지 않는 URL은 실패시켜 의도치 않은 외부 호출을 막는다. */
function externalMock(extra: (c: MockCall) => Response | null = () => null) {
  return mockFetch((c) => {
    const r = extra(c);
    if (r) return r;
    if (c.url.endsWith('/user'))
      return json({ login: 'Logic-Phantom' }, 200, {
        'github-authentication-token-expiration': '2026-12-05 00:00:00 UTC',
      });
    if (c.url.endsWith('/rate_limit'))
      return json({ resources: { core: { limit: 5000, remaining: 4990, reset: 1890000000 } } });
    if (c.url === FIRE_URL)
      return json({
        type: 'routine_fire',
        claude_code_session_id: 'session_9',
        claude_code_session_url: 'https://claude.ai/code/session_9',
      });
    throw new Error(`예상하지 못한 외부 호출 ${c.method} ${c.url}`);
  });
}

async function setup(h: H, over: Record<string, unknown> = {}) {
  await h.login();
  const res = await h.request('POST', '/api/projects', {
    projectKey: 'chip-brief',
    name: '반도체 브리핑',
    repoOwner: 'Logic-Phantom',
    repoName: 'CHIPLY',
    workflowFile: 'daily.yml',
    expectedCadence: 'irregular',
    expectedTimeLocal: null,
    ...over,
  });
  expect(res.status).toBe(201);
  const id = (await body(res)).data.id as number;
  // 30일 전에 등록된 것으로 둔다(기준선 경과)
  h.db.raw
    .prepare(`UPDATE projects SET created_at=?, last_synced_at=? WHERE id=?`)
    .run(new Date(NOW.getTime() - 30 * DAY).toISOString(), new Date(NOW.getTime() - 5 * 60_000).toISOString(), id);
  return id;
}

let ext = 1000;
function addRun(
  h: H,
  projectId: number,
  daysAgo: number,
  status: string,
  durationSeconds = 300,
  extra: { sourceType?: string; attempt?: number } = {},
) {
  const start = new Date(NOW.getTime() - daysAgo * DAY);
  const end = new Date(start.getTime() + durationSeconds * 1000);
  const r = h.db.raw
    .prepare(
      `INSERT INTO runs (project_id, source_type, external_run_id, workflow_name, run_attempt, status, started_at, completed_at, duration_seconds, error_code, safe_error_message, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      projectId,
      extra.sourceType ?? 'github_actions',
      String(ext++),
      'daily',
      extra.attempt ?? 1,
      status,
      start.toISOString(),
      end.toISOString(),
      durationSeconds,
      status === 'failure' ? 'FAILURE' : null,
      status === 'failure' ? 'GitHub Actions failure' : null,
      start.toISOString(),
      start.toISOString(),
    );
  return Number(r.lastInsertRowid);
}

describe('인증·CSRF', () => {
  it('신규 API도 관리자 세션과 CSRF 토큰이 필요하다', async () => {
    const h = await createHarness({ now: NOW });
    for (const path of ['/api/anomalies', '/api/ops/summary', '/api/runbooks', '/api/health-scores', '/api/integrations/overview']) {
      expect((await h.request('GET', path)).status).toBe(401);
    }
    await h.login();
    h.setCsrf('wrong-token');
    expect((await h.request('POST', '/api/anomalies/scan', {})).status).toBe(403);
    expect((await h.request('POST', '/api/runbooks/heartbeat-check/execute', { idempotencyKey: 'key-csrf-001' })).status).toBe(403);
  });
});

describe('D1 migration 0002', () => {
  it('신규 테이블이 만들어지고 기존 세션은 기본값(유지 안 함)으로 동작한다', async () => {
    const h = await createHarness({ now: NOW });
    for (const t of [
      'anomalies',
      'anomaly_observations',
      'ai_analyses',
      'runbook_executions',
      'project_health_snapshots',
    ])
      expect(h.db.count(t)).toBe(0);
    await h.login();
    expect(h.db.get<{ persistent: number }>(`SELECT persistent FROM admin_sessions`).persistent).toBe(0);
  });
});

describe('기기 로그인 유지', () => {
  it('remember를 켜면 90일 쿠키, 끄면 기존 12시간 쿠키', async () => {
    const h = await createHarness({ now: NOW });
    const short = await h.request('POST', '/api/auth/login', { password: 'correct horse battery staple' });
    expect(short.headers.get('set-cookie')).toContain('Max-Age=43200');
    const long = await h.request('POST', '/api/auth/login', {
      password: 'correct horse battery staple',
      remember: true,
    });
    expect(long.headers.get('set-cookie')).toContain('Max-Age=7776000');
    expect((await body(long)).data.persistent).toBe(true);
    expect(h.db.count('admin_sessions', 'persistent = 1')).toBe(1);
  });

  it('장기 세션은 사용 시 연장되고, 모든 기기 로그아웃으로 끝낼 수 있다', async () => {
    const h = await createHarness({ now: NOW });
    const res = await h.request('POST', '/api/auth/login', {
      password: 'correct horse battery staple',
      remember: true,
    });
    const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0]!;
    const csrf = (await body(res)).data.csrfToken as string;
    h.clock.now = new Date(NOW.getTime() + 10 * DAY);
    const s = await h.request('GET', '/api/auth/session', undefined, { Cookie: cookie });
    expect((await body(s)).data.authenticated).toBe(true);
    expect(s.headers.get('set-cookie')).toContain('Max-Age=7776000');
    const exp = h.db.get<{ expires_at: string }>(`SELECT expires_at FROM admin_sessions`).expires_at;
    expect(new Date(exp).getTime()).toBe(h.clock.now.getTime() + 90 * DAY);
    const out = await h.request('POST', '/api/auth/logout-all', {}, { Cookie: cookie, 'X-CSRF-Token': csrf });
    expect(out.status).toBe(200);
    expect(h.db.count('admin_sessions')).toBe(0);
  });
});

describe('이상 징후 → 장애 → 분석 흐름', () => {
  async function spiking() {
    const h = await createHarness({ now: NOW });
    const id = await setup(h);
    for (let d = 1; d <= 8; d++) addRun(h, id, d, 'success', 300 + d);
    const latest = addRun(h, id, 0.05, 'success', 1800); // 6배 → 심각
    return { h, id, latest };
  }

  it('심각 이상 징후는 장애로 등록되지만 기존 상태 판정은 바꾸지 않는다', async () => {
    const { h } = await spiking();
    const before = (await body(await h.request('GET', '/api/overview'))).data.projects[0].status;
    const scan = await body(await h.request('POST', '/api/anomalies/scan', {}));
    expect(scan.data.opened).toBe(1);
    const a = h.db.get<{ anomaly_type: string; severity: string; incident_id: number }>(
      `SELECT anomaly_type, severity, incident_id FROM anomalies`,
    );
    expect(a).toMatchObject({ anomaly_type: 'DURATION_SPIKE', severity: 'CRITICAL' });
    expect(a.incident_id).toBeTruthy();
    expect(h.db.get<{ category: string }>(`SELECT category FROM incidents WHERE id=?`, a.incident_id).category).toBe(
      'ANOMALY_DURATION_SPIKE',
    );
    const ov = await body(await h.request('GET', '/api/overview'));
    expect(ov.data.projects[0].status).toBe(before);
    expect(h.db.get<{ last_status: string }>(`SELECT last_status FROM projects`).last_status).not.toBe('FAILED');
  });

  it('같은 이상 징후가 반복 감지돼도 한 건만 유지하고(fingerprint) 새 발생일 때만 횟수를 늘린다', async () => {
    const { h, id } = await spiking();
    await h.request('POST', '/api/anomalies/scan', {});
    await h.request('POST', '/api/anomalies/scan', {});
    expect(h.db.count('anomalies')).toBe(1);
    expect(h.db.count('incidents')).toBe(1);
    expect(h.db.get<{ occurrence_count: number }>(`SELECT occurrence_count FROM anomalies`).occurrence_count).toBe(1);
    addRun(h, id, 0.01, 'success', 2000); // 새 실행도 느림
    await h.request('POST', '/api/anomalies/scan', {});
    expect(h.db.count('anomalies')).toBe(1);
    expect(h.db.get<{ occurrence_count: number }>(`SELECT occurrence_count FROM anomalies`).occurrence_count).toBe(2);
    expect(h.db.count('anomaly_observations')).toBe(2);
  });

  it('확인·무시는 감지 기록을 지우지 않고, 조건이 사라지면 자동 해결·연결 장애도 닫는다', async () => {
    const { h, latest } = await spiking();
    await h.request('POST', '/api/anomalies/scan', {});
    const aid = h.db.get<{ id: number }>(`SELECT id FROM anomalies`).id;
    expect((await h.request('POST', `/api/anomalies/${aid}/acknowledge`, { note: '보는 중' })).status).toBe(200);
    expect((await h.request('POST', `/api/anomalies/${aid}/ignore`, {})).status).toBe(200);
    expect(h.db.get<{ status: string }>(`SELECT status FROM anomalies WHERE id=?`, aid).status).toBe('ignored');
    h.db.raw.prepare(`UPDATE runs SET duration_seconds=305 WHERE id=?`).run(latest);
    await h.request('POST', '/api/anomalies/scan', {});
    expect(h.db.get<{ status: string }>(`SELECT status FROM anomalies WHERE id=?`, aid).status).toBe('resolved');
    expect(h.db.count('incidents', `status='resolved'`)).toBe(1);
    const list = await body(await h.request('GET', '/api/anomalies?status=all'));
    expect(list.data).toHaveLength(1);
  });

  it('심각에서 주의로 내려오면 자동 등록한 장애를 닫고, 이상 징후는 주의로 유지한다', async () => {
    const { h, latest } = await spiking();
    await h.request('POST', '/api/anomalies/scan', {});
    expect(h.db.count('incidents', `status='open'`)).toBe(1);
    h.db.raw.prepare(`UPDATE runs SET duration_seconds=900 WHERE id=?`).run(latest); // 약 3배 → 주의
    await h.request('POST', '/api/anomalies/scan', {});
    expect(h.db.get<{ severity: string; status: string }>(`SELECT severity, status FROM anomalies`)).toMatchObject({
      severity: 'WARNING',
      status: 'open',
    });
    expect(h.db.count('incidents', `status='open'`)).toBe(0);
    // 다시 심각해지면 장애를 새로 연다
    h.db.raw.prepare(`UPDATE runs SET duration_seconds=1800 WHERE id=?`).run(latest);
    await h.request('POST', '/api/anomalies/scan', {});
    expect(h.db.count('incidents', `status='open'`)).toBe(1);
  });

  it('Routine 미연결이면 규칙 기반 분석만 하고 AI 완료로 표시하지 않는다. 진행 중 분석이 있으면 중복 요청을 막는다', async () => {
    const { h } = await spiking();
    await h.request('POST', '/api/anomalies/scan', {});
    const incId = h.db.get<{ id: number }>(`SELECT id FROM incidents`).id;
    const r = await h.request('POST', `/api/incidents/${incId}/ai-analysis`, { useRoutine: true });
    expect(r.status).toBe(202);
    const d = (await body(r)).data;
    expect(d.status).toBe('rule_done');
    expect(d.message).toContain('연결되지 않아');
    const detail = await body(await h.request('GET', `/api/incidents/${incId}`));
    expect(detail.data.incident.id).toBe(incId); // 기존 필드 유지
    expect(Array.isArray(detail.data.maintenanceJobs)).toBe(true);
    expect(detail.data.analyses[0].ai).toBeNull();
    expect(detail.data.analyses[0].rule.facts.length).toBeGreaterThan(0);
    expect(detail.data.runbooks.map((x: { key: string }) => x.key)).toContain('duration-review');
    // 진행 중(수집 중) 분석이 있으면 409
    h.db.raw
      .prepare(
        `INSERT INTO ai_analyses (incident_id, provider, status, requested_at, created_at, updated_at) VALUES (?, 'rule_based', 'collecting', ?, ?, ?)`,
      )
      .run(incId, NOW.toISOString(), NOW.toISOString(), NOW.toISOString());
    expect((await h.request('POST', `/api/incidents/${incId}/ai-analysis`, { useRoutine: false })).status).toBe(409);
    // 이력은 덮어쓰지 않는다
    expect(h.db.count('ai_analyses', 'incident_id=?', incId)).toBe(2);
  });

  it('Routine 연결 시 요청됨(완료 아님) → 결과 회신이 와야 AI 분석 완료', async () => {
    const m = externalMock();
    const h = await createHarness({ now: NOW, fetch: m.fn });
    const id = await setup(h);
    addRun(h, id, 0.1, 'failure');
    await h.request('POST', '/api/integrations/claude', {
      displayName: '점검',
      purpose: 'audit',
      fireUrl: FIRE_URL,
      token: ROUTINE_TOKEN,
    });
    h.db.raw
      .prepare(
        `INSERT INTO incidents (project_id, fingerprint, severity, category, title, status, first_seen_at, last_seen_at) VALUES (?, 'project:1:RUN_FAILED', 'high', 'RUN_FAILED', '최근 실행 실패', 'open', ?, ?)`,
      )
      .run(id, NOW.toISOString(), NOW.toISOString());
    const incId = h.db.get<{ id: number }>(`SELECT id FROM incidents`).id;
    const r = (await body(await h.request('POST', `/api/incidents/${incId}/ai-analysis`, { useRoutine: true }))).data;
    expect(r.status).toBe('ai_requested');
    const text = JSON.parse(m.calls.find((c) => c.url === FIRE_URL)!.body).text as string;
    expect(text).toContain('HYPOTHESIS');
    const token = text.match(/Authorization: Bearer (\S+)/)![1]!;
    const jobId = h.db.get<{ maintenance_job_id: number }>(
      `SELECT maintenance_job_id FROM ai_analyses WHERE id=?`,
      r.analysisId,
    ).maintenance_job_id;
    const cb = await h.app.request(
      'https://hq.example.test/api/v1/maintenance/callback',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          jobId,
          status: 'completed',
          summary: '외부 API 401',
          analysis: {
            facts: ['로그 23행 401'],
            hypotheses: [
              { title: 'API 키 만료', confidence: 'high', evidence: ['401 Unauthorized'] },
              { title: '근거 없는 추측', confidence: 'high', evidence: [] },
            ],
            runbooks: ['rerun-failed-jobs', 'curl evil'],
          },
        }),
      },
      h.env,
    );
    expect((await body(cb)).data.analysisStatus).toBe('ai_completed');
    const a = (await body(await h.request('GET', `/api/ai-analyses/${r.analysisId}`))).data;
    expect(a.status).toBe('ai_completed');
    expect(a.ai.hypotheses[1].confidence).toBe('low');
    expect(a.recommendedRunbooks).toEqual(['rerun-failed-jobs']);
  });
});

describe('복구 Runbook', () => {
  it('LOW 점검은 확인 없이 실행·감사 로그를 남기고, MEDIUM은 승인 문구가 없으면 거부한다', async () => {
    const h = await createHarness({ now: NOW });
    const id = await setup(h);
    const low = await h.request('POST', '/api/runbooks/heartbeat-check/execute', {
      projectId: id,
      idempotencyKey: 'key-low-0001',
    });
    expect(low.status).toBe(202);
    const e = (await body(low)).data.execution;
    expect(e).toMatchObject({ status: 'succeeded', verificationStatus: 'not_applicable' });
    expect(h.db.count('audit_logs', `action='runbook.executed'`)).toBe(1);
    expect(
      (
        await h.request('POST', '/api/runbooks/rerun-failed-jobs/execute', {
          projectId: id,
          idempotencyKey: 'key-med-0001',
        })
      ).status,
    ).toBe(400);
    // 미구현 조치는 실행하지 않는다
    expect(
      (
        await h.request('POST', '/api/runbooks/dispatch-workflow/execute', {
          projectId: id,
          idempotencyKey: 'key-x-00001',
          confirm: 'EXECUTE',
        })
      ).status,
    ).toBe(409);
    expect(
      (await h.request('POST', '/api/runbooks/not-a-runbook/execute', { idempotencyKey: 'key-y-00001' })).status,
    ).toBe(404);
  });

  it('재실행 승인 → 요청 수락은 ‘복구 성공’이 아니며 다음 동기화 결과로 검증한다. 중복 실행을 막는다', async () => {
    const m = externalMock((c) => {
      if (c.method === 'GET' && /\/actions\/runs\/\d+$/.test(c.url))
        return json({
          id: 1,
          name: 'daily',
          event: 'schedule',
          status: 'completed',
          conclusion: 'failure',
          head_branch: 'main',
          head_sha: 'a',
          html_url: 'https://github.com/x/y/actions/runs/1',
          created_at: '',
          updated_at: '',
          workflow_id: 1,
        });
      if (c.method === 'POST' && c.url.endsWith('/rerun-failed-jobs')) return new Response('{}', { status: 201 });
      return null;
    });
    const h = await createHarness({ now: NOW, fetch: m.fn });
    const id = await setup(h);
    expect((await h.request('PUT', '/api/integrations/github', { token: GH_TOKEN })).status).toBe(200);
    const runId = addRun(h, id, 0.1, 'failure');
    const req = { projectId: id, runId, idempotencyKey: 'key-rerun-01', confirm: 'EXECUTE' };
    const r = (await body(await h.request('POST', '/api/runbooks/rerun-failed-jobs/execute', req))).data;
    expect(r.execution).toMatchObject({ status: 'succeeded', verificationStatus: 'pending' });
    expect(r.execution.approval.approvedBy).toBe('admin');
    expect(r.execution.preState.runStatus).toBe('failure');
    // 같은 key = 같은 요청
    expect((await body(await h.request('POST', '/api/runbooks/rerun-failed-jobs/execute', req))).data.duplicate).toBe(
      true,
    );
    // 다른 key라도 같은 대상이 검증 중이면 거부
    expect(
      (await h.request('POST', '/api/runbooks/rerun-failed-jobs/execute', { ...req, idempotencyKey: 'key-rerun-02' }))
        .status,
    ).toBe(409);
    // 아직 결과 없음 → 그대로 pending
    expect(await verifyRecoveries(h.db, NOW)).toHaveLength(0);
    h.db.raw.prepare(`UPDATE runs SET run_attempt=2, status='success' WHERE id=?`).run(runId);
    const v = await verifyRecoveries(h.db, NOW);
    expect(v[0]!.outcome).toBe('recovered');
    expect(
      h.db.get<{ verification_status: string }>(
        `SELECT verification_status FROM runbook_executions WHERE idempotency_key='key-rerun-01'`,
      ).verification_status,
    ).toBe('recovered');
  });

  it('대상 run 상태가 바뀌었으면(실패 아님) 실행하지 않고 거부 기록을 남긴다', async () => {
    const m = externalMock();
    const h = await createHarness({ now: NOW, fetch: m.fn });
    const id = await setup(h);
    await h.request('PUT', '/api/integrations/github', { token: GH_TOKEN });
    const runId = addRun(h, id, 0.1, 'success');
    const res = await h.request('POST', '/api/runbooks/rerun-failed-jobs/execute', {
      projectId: id,
      runId,
      idempotencyKey: 'key-chg-0001',
      confirm: 'EXECUTE',
    });
    expect(res.status).toBe(409);
    expect(h.db.get<{ status: string }>(`SELECT status FROM runbook_executions`).status).toBe('rejected');
    expect(m.calls.some((c) => c.url.includes('rerun'))).toBe(false);
  });

  it('6시간 안에 결과가 없으면 복구 미확인', async () => {
    const m = externalMock((c) => {
      if (c.method === 'GET' && /\/actions\/runs\/\d+$/.test(c.url))
        return json({
          id: 1,
          name: 'daily',
          event: 'schedule',
          status: 'completed',
          conclusion: 'failure',
          head_branch: 'main',
          head_sha: 'a',
          html_url: 'https://github.com/x/y/actions/runs/1',
          created_at: '',
          updated_at: '',
          workflow_id: 1,
        });
      if (c.method === 'POST') return new Response('{}', { status: 201 });
      return null;
    });
    const h = await createHarness({ now: NOW, fetch: m.fn });
    const id = await setup(h);
    await h.request('PUT', '/api/integrations/github', { token: GH_TOKEN });
    const runId = addRun(h, id, 0.1, 'failure');
    await h.request('POST', '/api/runbooks/rerun-workflow/execute', {
      projectId: id,
      runId,
      idempotencyKey: 'key-late-001',
      confirm: 'EXECUTE',
    });
    const v = await verifyRecoveries(h.db, new Date(NOW.getTime() + 7 * 3_600_000));
    expect(v[0]!.outcome).toBe('unverified');
  });
});

describe('건강 점수·연동 관리·대시보드 요약', () => {
  it('건강 점수: 데이터가 충분한 프로젝트는 점수, 부족하면 평가 데이터 부족', async () => {
    const h = await createHarness({ now: NOW });
    const a = await setup(h);
    for (let d = 1; d <= 5; d++) addRun(h, a, d, d === 2 ? 'failure' : 'success');
    const b = (
      await body(
        await h.request('POST', '/api/projects', {
          projectKey: 'new-one',
          name: '새 프로젝트',
          expectedCadence: 'irregular',
          expectedTimeLocal: null,
          monitoringMode: 'manual',
        }),
      )
    ).data.id as number;
    const res = (await body(await h.request('GET', '/api/health-scores?days=14'))).data;
    const ha = res.projects.find((p: { projectId: number }) => p.projectId === a);
    const hb = res.projects.find((p: { projectId: number }) => p.projectId === b);
    expect(ha.score).toBeGreaterThan(0);
    expect(hb.score).toBeNull();
    expect((await h.request('GET', '/api/health-scores?days=10')).status).toBe(400);
    const detail = (await body(await h.request('GET', `/api/projects/${a}/health?days=7`))).data;
    expect(detail.health.periodDays).toBe(7);
  });

  it('GitHub 토큰 만료일은 응답 헤더로 자동 확인하고, 사용자 입력도 받는다. 비밀 값은 응답에 없다', async () => {
    const m = externalMock();
    const h = await createHarness({ now: NOW, fetch: m.fn });
    await setup(h);
    await h.request('PUT', '/api/integrations/github', { token: GH_TOKEN });
    const o = await h.request('GET', '/api/integrations/overview');
    const text = await o.text();
    expect(text).not.toContain(GH_TOKEN);
    const d = JSON.parse(text).data;
    expect(d.github.expiry.source).toBe('github_header');
    expect(d.github.state).toBe('EXPIRING'); // 5일 남음
    expect(d.expiring[0].stage).toBe(7);
    expect((await h.request('PUT', '/api/integrations/github/expiry', { expiresAt: '2027-02-13' })).status).toBe(200);
    expect((await h.request('PUT', '/api/integrations/github/expiry', { expiresAt: 'tomorrow' })).status).toBe(400);
    const kakao = JSON.parse(text).data.kakao;
    expect(kakao.state).toBe('DISCONNECTED');
  });

  it('대시보드 요약은 데이터가 없어도 오류 없이 동작한다(신규 설치)', async () => {
    const h = await createHarness({ now: NOW });
    await h.login();
    const s = await h.request('GET', '/api/ops/summary');
    expect(s.status).toBe(200);
    const d = (await body(s)).data;
    expect(d.kpi).toMatchObject({ openAnomalies: 0, openIncidents: 0, recoverySuccessRate: null, healthAverage: null });
    expect(d.anomalyTrend).toHaveLength(14);
  });
});

describe('스케줄러 연동', () => {
  it(':20 tick에서 이상 징후를 점검하고, 심각 건은 규칙 기반 분석까지 만든다(AI 자동 호출 없음)', async () => {
    const h = await createHarness({ now: new Date('2026-11-30T03:20:00Z') });
    const id = await setup(h);
    for (let d = 1; d <= 8; d++) addRun(h, id, d, 'success', 300);
    addRun(h, id, 0.02, 'success', 1800);
    const summary = await runScheduledTick(h.env, h.deps, Date.parse('2026-11-30T03:20:00Z'));
    expect(summary.anomalies).toMatchObject({ opened: 1, incidents: 1 });
    expect(summary.opsVerify).toBeTruthy();
    expect(h.db.get<{ status: string; provider: string }>(`SELECT status, provider FROM ai_analyses`)).toEqual({
      status: 'rule_done',
      provider: 'rule_based',
    });
    // :00 tick에는 이상 징후 점검을 하지 않는다(부하 분산)
    const other = await runScheduledTick(h.env, h.deps, Date.parse('2026-11-30T03:00:00Z'));
    expect(other.anomalies).toBeUndefined();
  });
});
