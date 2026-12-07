import { describe, expect, it } from 'vitest';
import { runScheduledTick } from '../../worker/src/scheduler';
import { QueryBudget } from '../../worker/src/services/agent/budget';
import { advanceTask } from '../../worker/src/services/agent/executor';
import { body, createHarness, json, mockFetch, type MockCall } from '../helpers/harness';

const NOW = new Date('2026-12-07T01:15:00Z'); // 10:15 KST
const DAY = 86_400_000;
const GH_TOKEN = 'github_pat_' + 'A'.repeat(40);
const FIRE_URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_01ABCDEFGHJKLMNOP/fire';
const ROUTINE_TOKEN = 'sk-ant-oat01-' + 'x'.repeat(40);
type H = Awaited<ReturnType<typeof createHarness>>;

function externalMock(extra: (c: MockCall) => Response | null = () => null) {
  return mockFetch((c) => {
    const r = extra(c);
    if (r) return r;
    if (c.url.endsWith('/user')) return json({ login: 'Logic-Phantom' });
    if (c.url.endsWith('/rate_limit'))
      return json({ resources: { core: { limit: 5000, remaining: 4990, reset: 1890000000 } } });
    throw new Error(`예상하지 못한 외부 호출 ${c.method} ${c.url}`);
  });
}

async function addProject(h: H, key: string, name: string, over: Record<string, unknown> = {}) {
  const res = await h.request('POST', '/api/projects', {
    projectKey: key,
    name,
    repoOwner: 'Logic-Phantom',
    repoName: 'Repo-' + key,
    workflowFile: 'daily.yml',
    expectedCadence: 'irregular',
    expectedTimeLocal: null,
    ...over,
  });
  expect(res.status).toBe(201);
  const id = (await body(res)).data.id as number;
  h.db.raw
    .prepare(`UPDATE projects SET created_at=?, last_synced_at=? WHERE id=?`)
    .run(new Date(NOW.getTime() - 30 * DAY).toISOString(), new Date(NOW.getTime() - 5 * 60_000).toISOString(), id);
  return id;
}

let ext = 5000;
function addRun(h: H, projectId: number, hoursAgo: number, status: string) {
  const start = new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString();
  return Number(
    h.db.raw
      .prepare(
        `INSERT INTO runs (project_id, source_type, external_run_id, workflow_name, status, started_at, completed_at, duration_seconds, error_code, created_at, updated_at)
         VALUES (?, 'github_actions', ?, 'daily', ?, ?, ?, 60, ?, ?, ?)`,
      )
      .run(projectId, String(ext++), status, start, start, status === 'failure' ? 'FAILURE' : null, start, start)
      .lastInsertRowid,
  );
}

function addIncident(h: H, projectId: number, runId: number | null, category = 'RUN_FAILED') {
  return Number(
    h.db.raw
      .prepare(
        `INSERT INTO incidents (project_id, fingerprint, severity, category, title, status, first_seen_at, last_seen_at, related_run_id)
         VALUES (?, ?, 'high', ?, '최근 실행 실패', 'open', ?, ?, ?)`,
      )
      .run(projectId, `project:${projectId}:${category}`, category, NOW.toISOString(), NOW.toISOString(), runId)
      .lastInsertRowid,
  );
}

async function plan(h: H, command: string, projectIds?: number[]) {
  const res = await h.request('POST', '/api/agent/plan', { command, projectIds });
  expect(res.status).toBe(200);
  return (await body(res)).data;
}

async function run(h: H, command: string, projectIds?: number[]) {
  const p = await plan(h, command, projectIds);
  const res = await h.request('POST', '/api/agent/tasks', { command, projectIds, planHash: p.planHash });
  let task = (await body(res.clone())).data;
  if (res.status === 201) task = await settle(h, task.id);
  return { res, plan: p, task };
}

/** 화면이 열려 있는 동안처럼 /run을 반복 호출해 요청당 예산으로 나눠 처리한다 */
async function settle(h: H, id: number) {
  let t = (await body(await h.request('GET', `/api/agent/tasks/${id}`))).data;
  for (let i = 0; i < 12 && (t.status === 'QUEUED' || t.status === 'RUNNING'); i++)
    t = (await body(await h.request('POST', `/api/agent/tasks/${id}/run`, {}))).data;
  return t;
}

describe('Agent API 보안', () => {
  it('관리자 세션·CSRF가 필요하다', async () => {
    const h = await createHarness({ now: NOW });
    for (const path of ['/api/agent/skills', '/api/agent/tasks', '/api/agent/memories'])
      expect((await h.request('GET', path)).status).toBe(401);
    await h.login();
    h.setCsrf('wrong');
    expect((await h.request('POST', '/api/agent/plan', { command: '전체 상태' })).status).toBe(403);
  });

  it('클라이언트가 Step을 보낼 수 없고, 화면에서 본 계획과 다르면 실행하지 않는다', async () => {
    const h = await createHarness({ now: NOW });
    await h.login();
    const res = await h.request('POST', '/api/agent/tasks', {
      command: '전체 상태 확인',
      planHash: 'a'.repeat(64),
      steps: [{ skillId: 'shell.exec' }],
    });
    expect(res.status).toBe(409);
    expect((await body(res)).error.code).toBe('PLAN_CHANGED');
    expect(h.db.count('agent_tasks')).toBe(0);
  });
});

describe('D1 migration 0003', () => {
  it('새 테이블만 추가되고 기존 데이터에 영향이 없다', async () => {
    const h = await createHarness({ now: NOW });
    await h.login();
    const id = await addProject(h, 'proj-a', '프로젝트 A');
    for (const t of ['agent_tasks', 'agent_task_steps', 'agent_approvals', 'agent_memories'])
      expect(h.db.count(t)).toBe(0);
    expect(h.db.count('projects', 'id=?', id)).toBe(1);
    // 진행 중 Task 중복은 DB 제약으로도 막힌다
    const ins = `INSERT INTO agent_tasks (command, normalized_command, intent, confidence, plan_hash, status, risk_level, dedupe_key, created_at, updated_at)
                 VALUES ('x','x','status_overview',0.9,'h',?, 'A0','same','t','t')`;
    h.db.raw.prepare(ins).run('QUEUED');
    expect(() => h.db.raw.prepare(ins).run('RUNNING')).toThrow(/UNIQUE/);
    h.db.raw.prepare(`UPDATE agent_tasks SET status='SUCCEEDED'`).run();
    expect(() => h.db.raw.prepare(ins).run('QUEUED')).not.toThrow();
  });
});

describe('시나리오 A — 전체 상태(읽기 전용)', () => {
  it('승인 없이 실행되고 실제 데이터로 결과를 만든다. 외부 호출 없음', async () => {
    const m = externalMock();
    const h = await createHarness({ now: NOW, fetch: m.fn });
    await h.login();
    const a = await addProject(h, 'proj-a', '프로젝트 A');
    const b = await addProject(h, 'proj-b', '프로젝트 B');
    addRun(h, a, 2, 'success');
    addRun(h, b, 1, 'failure');
    const { res, task, plan: p } = await run(h, '오늘 전체 프로젝트 상태를 확인해 줘');
    expect(res.status).toBe(201);
    expect(p.readOnly).toBe(true);
    expect(task.status).toBe('SUCCEEDED');
    expect(task.steps.every((s: { status: string }) => s.status === 'SUCCEEDED')).toBe(true);
    expect(task.steps.every((s: { verification: string }) => s.verification === 'VERIFIED_COMPLETED')).toBe(true);
    const status = task.steps.find((s: { skillId: string }) => s.skillId === 'hq.status');
    expect(status.output.counts.total).toBe(2);
    expect(task.result.sections.find((s: { title: string }) => s.title === '실행 내역').lines[0]).toContain(
      '실행 2건 · 실패 1건',
    );
    expect(m.calls).toHaveLength(0);
    expect(h.db.count('agent_approvals')).toBe(0);
    // 판정은 저장하지 않는다(기존 스케줄러만 기록)
    expect(h.db.count('incidents')).toBe(0);
  });

  it('동기화가 오래된 프로젝트가 있으면 부분 확인(PARTIAL)으로 표시한다', async () => {
    const h = await createHarness({ now: NOW });
    await h.login();
    const a = await addProject(h, 'proj-a', '프로젝트 A');
    h.db.raw
      .prepare(`UPDATE projects SET last_synced_at=? WHERE id=?`)
      .run(new Date(NOW.getTime() - 3 * 3_600_000).toISOString(), a);
    const { task } = await run(h, '전체 프로젝트 상태 확인');
    expect(task.status).toBe('PARTIAL');
    expect(task.steps[0].verification).toBe('PARTIAL');
  });
});

describe('시나리오 C — 복구 계획·승인', () => {
  async function recoverySetup() {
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
      if (c.method === 'GET' && c.url.includes('/actions/runs?')) return json({ total_count: 0, workflow_runs: [] });
      if (c.method === 'GET' && c.url.includes('/actions/workflows/'))
        return json({ id: 1, name: 'daily', path: '.github/workflows/daily.yml', state: 'active' });
      return null;
    });
    const h = await createHarness({ now: NOW, fetch: m.fn });
    await h.login();
    expect((await h.request('PUT', '/api/integrations/github', { token: GH_TOKEN })).status).toBe(200);
    const id = await addProject(h, 'chip', '반도체 브리핑');
    const runId = addRun(h, id, 1, 'failure');
    const incId = addIncident(h, id, runId);
    m.calls.length = 0;
    return { h, m, id, incId };
  }
  const rerunStep = (t: {
    steps: { skillId: string; risk: string; id: number; paramsHash: string; status: string }[];
  }) => t.steps.find((s) => s.skillId === 'runbook.execute' && s.risk === 'A2')!;

  it('승인 전에는 외부 변경을 하지 않고, 승인 후 기존 Runbook 경로로 실행·검증 대기', async () => {
    const { h, m, incId } = await recoverySetup();
    const { task } = await run(h, '복구할 수 있는 장애를 찾아서 처리 계획을 만들어 줘');
    expect(task.status).toBe('WAITING_APPROVAL');
    const step = rerunStep(task);
    expect(step.status).toBe('WAITING_APPROVAL');
    expect(m.calls.some((c) => c.url.includes('rerun'))).toBe(false);
    expect(h.db.count('runbook_executions', `runbook_key='rerun-failed-jobs'`)).toBe(0);

    // 파라미터 해시가 다르면 승인 불가
    const bad = await h.request('POST', `/api/agent/tasks/${task.id}/approve`, {
      stepId: step.id,
      paramsHash: 'b'.repeat(64),
    });
    expect(bad.status).toBe(409);

    const ok = await h.request('POST', `/api/agent/tasks/${task.id}/approve`, {
      stepId: step.id,
      paramsHash: step.paramsHash,
    });
    expect(ok.status).toBe(200);
    const after = (await body(ok)).data;
    const executed = rerunStep(after);
    expect(executed.status).toBe('SUCCEEDED');
    // 요청 수락 ≠ 복구 성공
    expect(after.steps.find((s: { id: number }) => s.id === step.id).verification).toBe('REQUEST_ACCEPTED');
    expect(after.status).toBe('VERIFYING');
    expect(m.calls.filter((c) => c.url.endsWith('/rerun-failed-jobs'))).toHaveLength(1);
    const exec = h.db.get<{ incident_id: number; status: string; verification_status: string }>(
      `SELECT * FROM runbook_executions WHERE runbook_key='rerun-failed-jobs'`,
    );
    expect(exec).toMatchObject({ incident_id: incId, status: 'succeeded', verification_status: 'pending' });
    expect(
      h.db.get<{ consumed_at: string | null }>(`SELECT consumed_at FROM agent_approvals`).consumed_at,
    ).not.toBeNull();
    expect(h.db.count('audit_logs', `action='agent.step.approve'`)).toBe(1);

    // 기존 복구 검증이 끝나면 Agent도 그 결과를 읽어 완료한다(외부 재실행 없음)
    h.db.raw.prepare(`UPDATE runbook_executions SET verification_status='recovered'`).run();
    const done = (await body(await h.request('POST', `/api/agent/tasks/${task.id}/run`, {}))).data;
    expect(done.steps.find((s: { id: number }) => s.id === step.id).verification).toBe('VERIFIED_COMPLETED');
    expect(['SUCCEEDED', 'PARTIAL']).toContain(done.status);
    expect(m.calls.filter((c) => c.url.endsWith('/rerun-failed-jobs'))).toHaveLength(1);
  });

  it('승인 대기 Step이 여러 개여도 승인한 Step은 바로 실행하고, 승인 기한은 늘어나지 않는다', async () => {
    const { h, m } = await recoverySetup();
    const id2 = await addProject(h, 'memo', '메모 앱');
    addIncident(h, id2, addRun(h, id2, 1, 'failure'));
    const { task } = await run(h, '복구할 수 있는 장애를 찾아서 처리 계획을 만들어 줘');
    const waiting = task.steps.filter(
      (s: { skillId: string; risk: string }) => s.skillId === 'runbook.execute' && s.risk === 'A2',
    );
    expect(waiting).toHaveLength(2);
    expect(task.status).toBe('WAITING_APPROVAL');
    const expiresAt = task.approvalExpiresAt;
    h.clock.now = new Date(NOW.getTime() + 3_600_000);
    const res = await h.request('POST', `/api/agent/tasks/${task.id}/approve`, {
      stepId: waiting[0].id,
      paramsHash: waiting[0].paramsHash,
    });
    const t = (await body(res)).data;
    expect(t.steps.find((s: { id: number }) => s.id === waiting[0].id).status).toBe('SUCCEEDED');
    expect(t.steps.find((s: { id: number }) => s.id === waiting[1].id).status).toBe('WAITING_APPROVAL');
    expect(t.status).toBe('WAITING_APPROVAL');
    expect(t.approvalExpiresAt).toBe(expiresAt);
    expect(m.calls.filter((c) => c.url.endsWith('/rerun-failed-jobs'))).toHaveLength(1);
  });

  it('읽기 단계를 처리하는 중(QUEUED)이어도 승인 대기 Step은 승인·거절할 수 있다', async () => {
    const { h, m } = await recoverySetup();
    const { task } = await run(h, '복구할 수 있는 장애를 찾아서 처리 계획을 만들어 줘');
    const step = rerunStep(task);
    h.db.raw.prepare(`UPDATE agent_tasks SET status='QUEUED' WHERE id=?`).run(task.id);
    const res = await h.request('POST', `/api/agent/tasks/${task.id}/approve`, {
      stepId: step.id,
      paramsHash: step.paramsHash,
    });
    expect(res.status).toBe(200);
    const t = await settle(h, task.id);
    expect(t.steps.find((s: { id: number }) => s.id === step.id).status).toBe('SUCCEEDED');
    expect(m.calls.filter((c) => c.url.endsWith('/rerun-failed-jobs'))).toHaveLength(1);
  });

  it('LOW 점검 Runbook은 같은 날 다른 Task에서 다시 돌려도 막지 않는다(외부 변경 없음)', async () => {
    const { h } = await recoverySetup();
    const first = (await run(h, '복구할 수 있는 장애를 찾아서 처리 계획을 만들어 줘')).task;
    await h.request('POST', `/api/agent/tasks/${first.id}/cancel`, {});
    const second = (await run(h, '복구할 수 있는 장애를 찾아서 처리 계획을 만들어 줘')).task;
    const low = second.steps.filter(
      (s: { skillId: string; risk: string }) => s.skillId === 'runbook.execute' && s.risk === 'A1',
    );
    expect(low.length).toBeGreaterThan(0);
    expect(low.every((s: { status: string }) => s.status === 'SUCCEEDED')).toBe(true);
  });

  it('같은 조치는 다른 Task에서도 같은 날 중복 실행하지 않는다', async () => {
    const { h, m } = await recoverySetup();
    const first = (await run(h, '복구할 수 있는 장애를 찾아서 처리 계획을 만들어 줘')).task;
    // 같은 명령의 진행 중 Task는 하나만
    const dup = await run(h, '복구할 수 있는 장애를 찾아서 처리 계획을 만들어 줘');
    expect(dup.plan.duplicateTaskId).toBe(first.id);
    expect(dup.res.status).toBe(409);
    const s1 = rerunStep(first);
    expect(
      (await h.request('POST', `/api/agent/tasks/${first.id}/approve`, { stepId: s1.id, paramsHash: s1.paramsHash }))
        .status,
    ).toBe(200);
    // 첫 Task가 끝난 뒤(진행 중 중복 제한 해제) 같은 조치를 다시 계획해도, 같은 날 같은 외부 조치는 DB 제약으로 막힌다
    h.db.raw.prepare(`UPDATE agent_tasks SET status='SUCCEEDED' WHERE id=?`).run(first.id);
    const second = (await run(h, '장애 복구 계획 세워줘')).task;
    expect(second.id).not.toBe(first.id);
    const s2 = rerunStep(second);
    const res2 = await h.request('POST', `/api/agent/tasks/${second.id}/approve`, {
      stepId: s2.id,
      paramsHash: s2.paramsHash,
    });
    expect(res2.status).toBe(409);
    expect(m.calls.filter((c) => c.url.endsWith('/rerun-failed-jobs'))).toHaveLength(1);
  });

  it('거절하면 실행하지 않고 부분 완료로 끝난다', async () => {
    const { h, m } = await recoverySetup();
    const { task } = await run(h, '복구할 수 있는 장애를 찾아서 처리 계획을 만들어 줘');
    const step = rerunStep(task);
    const res = await h.request('POST', `/api/agent/tasks/${task.id}/reject`, {
      stepId: step.id,
      note: '수동으로 확인',
    });
    const t = (await body(res)).data;
    expect(t.steps.find((s: { id: number }) => s.id === step.id)).toMatchObject({
      status: 'SKIPPED',
      errorCode: 'REJECTED',
    });
    expect(t.status).toBe('PARTIAL');
    expect(m.calls.some((c) => c.url.includes('rerun'))).toBe(false);
    expect(t.approvals[0].decision).toBe('rejected');
  });

  it('승인 기한(24시간)이 지나면 만료되고 실행하지 않는다', async () => {
    const { h, m } = await recoverySetup();
    const { task } = await run(h, '복구할 수 있는 장애를 찾아서 처리 계획을 만들어 줘');
    h.clock.now = new Date(NOW.getTime() + 25 * 3_600_000);
    await h.login(); // 관리자 세션도 하루가 지나 만료됨
    const list = (await body(await h.request('GET', '/api/agent/tasks'))).data;
    expect(list.find((t: { id: number }) => t.id === task.id).status).toBe('EXPIRED');
    const step = rerunStep(task);
    expect(
      (await h.request('POST', `/api/agent/tasks/${task.id}/approve`, { stepId: step.id, paramsHash: step.paramsHash }))
        .status,
    ).toBe(409);
    expect(m.calls.some((c) => c.url.includes('rerun'))).toBe(false);
  });

  it('승인 후 실행 전에 파라미터가 바뀌면 승인을 무효 처리한다', async () => {
    const { h, m } = await recoverySetup();
    const { task } = await run(h, '복구할 수 있는 장애를 찾아서 처리 계획을 만들어 줘');
    const step = rerunStep(task);
    // 승인 기록만 만들고(실행 전) 저장된 입력을 바꾼다 — 실행기가 해시를 다시 계산해 막아야 한다
    h.db.raw.prepare(`UPDATE agent_task_steps SET status='APPROVED' WHERE id=?`).run(step.id);
    h.db.raw
      .prepare(
        `INSERT INTO agent_approvals (task_id, step_id, decision, approver, params_hash, decided_at, expires_at) VALUES (?,?,'approved','admin',?,?,?)`,
      )
      .run(task.id, step.id, step.paramsHash, NOW.toISOString(), new Date(NOW.getTime() + DAY).toISOString());
    h.db.raw
      .prepare(`UPDATE agent_task_steps SET input_json=? WHERE id=?`)
      .run(JSON.stringify({ runbookKey: 'rerun-workflow', incidentId: 999 }), step.id);
    h.db.raw.prepare(`UPDATE agent_tasks SET status='QUEUED' WHERE id=?`).run(task.id);
    await advanceTask(h.env, h.db, h.deps, task.id, { maxSteps: 4, budget: new QueryBudget(40) });
    expect(
      h.db.get<{ invalidated_at: string | null }>(`SELECT invalidated_at FROM agent_approvals`).invalidated_at,
    ).not.toBeNull();
    expect(h.db.get<{ status: string }>(`SELECT status FROM agent_task_steps WHERE id=?`, step.id).status).toBe(
      'WAITING_APPROVAL',
    );
    expect(m.calls.some((c) => c.url.includes('rerun'))).toBe(false);
  });

  it('취소하면 대기 Step도 취소되고 실행하지 않는다', async () => {
    const { h, m } = await recoverySetup();
    const { task } = await run(h, '복구할 수 있는 장애를 찾아서 처리 계획을 만들어 줘');
    const t = (await body(await h.request('POST', `/api/agent/tasks/${task.id}/cancel`, {}))).data;
    expect(t.status).toBe('CANCELLED');
    expect(t.steps.filter((s: { status: string }) => s.status === 'WAITING_APPROVAL')).toHaveLength(0);
    expect((await h.request('POST', `/api/agent/tasks/${task.id}/cancel`, {})).status).toBe(409);
    expect(m.calls.some((c) => c.url.includes('rerun'))).toBe(false);
  });
});

describe('멀티 프로젝트·부분 실패', () => {
  it('여러 프로젝트를 한 번에 확인하고, 삭제된 프로젝트는 계획에서 빠진다', async () => {
    const h = await createHarness({ now: NOW });
    await h.login();
    const a = await addProject(h, 'alpha', 'Alpha');
    const b = await addProject(h, 'beta', 'Beta');
    const { task, plan: p } = await run(h, 'Alpha와 Beta 상세 확인해줘');
    expect(p.steps.filter((s: { skillId: string }) => s.skillId === 'project.inspect')).toHaveLength(2);
    expect(task.status).toBe('SUCCEEDED');
    h.db.raw.prepare(`UPDATE projects SET deleted_at=? WHERE id=?`).run(NOW.toISOString(), b);
    const p2 = await plan(h, '프로젝트 상세 확인해줘', [a, b]);
    expect(p2.projects.map((x: { id: number }) => x.id)).toEqual([a]);
  });

  it('실행 중 프로젝트가 사라지면 그 Step만 실패하고 Task는 부분 성공', async () => {
    const h = await createHarness({ now: NOW });
    await h.login();
    const a = await addProject(h, 'alpha', 'Alpha');
    const b = await addProject(h, 'beta', 'Beta');
    const taskId = Number(
      h.db.raw
        .prepare(
          `INSERT INTO agent_tasks (command, normalized_command, intent, confidence, plan_json, plan_hash, status, risk_level, dedupe_key, created_at, updated_at)
           VALUES ('x','x','project_inspect',0.9,'{}','h','QUEUED','A0','k2',?,?)`,
        )
        .run(NOW.toISOString(), NOW.toISOString()).lastInsertRowid,
    );
    const stepIns = h.db.raw.prepare(
      `INSERT INTO agent_task_steps (task_id, step_order, skill_id, project_id, title, input_json, input_hash, risk_level, approval_policy, status, max_attempts, created_at, updated_at)
       VALUES (?,?,'project.inspect',?,?,?,'h','A0','none','PENDING',2,?,?)`,
    );
    stepIns.run(taskId, 1, a, 'Alpha', JSON.stringify({ projectId: a }), NOW.toISOString(), NOW.toISOString());
    stepIns.run(taskId, 2, b, 'Beta', JSON.stringify({ projectId: b }), NOW.toISOString(), NOW.toISOString());
    h.db.raw.prepare(`UPDATE projects SET deleted_at=? WHERE id=?`).run(NOW.toISOString(), b);
    const status = await advanceTask(h.env, h.db, h.deps, taskId, { maxSteps: 4, budget: new QueryBudget(40) });
    expect(status).toBe('PARTIAL');
    const steps = h.db.raw
      .prepare(`SELECT status, error_code FROM agent_task_steps WHERE task_id=? ORDER BY step_order`)
      .all(taskId) as { status: string; error_code: string | null }[];
    expect(steps.map((s) => s.status)).toEqual(['SUCCEEDED', 'FAILED']);
    expect(steps[1]!.error_code).toBe('NOT_FOUND');
  });
});

describe('시나리오 D·F — 콘텐츠', () => {
  it('Workflow 성공·게시 보고·미확인을 하나의 ‘게시 완료’로 합치지 않는다', async () => {
    const h = await createHarness({ now: NOW });
    await h.login();
    const yt = await addProject(h, 'yt', '유튜브 쇼츠', { category: 'youtube' });
    const ig = await addProject(h, 'ig', '인스타 카드', { category: 'instagram' });
    addRun(h, yt, 2, 'success');
    addRun(h, ig, 2, 'success');
    const pub = h.db.raw.prepare(
      `INSERT INTO publications (project_id, platform, content_key, status, verification_status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)`,
    );
    pub.run(yt, 'youtube', 'c1', 'published', 'heartbeat_reported', NOW.toISOString(), NOW.toISOString());
    pub.run(ig, 'instagram', 'c2', 'published', 'unverified', NOW.toISOString(), NOW.toISOString());
    const { task } = await run(h, '유튜브와 인스타그램 자동화 진행 상황을 확인해 줘');
    expect(task.status).toBe('SUCCEEDED');
    const verify = task.steps.find((s: { skillId: string }) => s.skillId === 'publication.verify').output;
    expect(verify.counts).toMatchObject({ VERIFIED_COMPLETED: 0, REPORTED_COMPLETED: 1, UNCONFIRMED: 1 });
    const status = task.steps.find((s: { skillId: string }) => s.skillId === 'content.status').output.projects;
    expect(status.find((p: { projectId: number }) => p.projectId === yt).stage).toBe('PUBLISH_REPORTED');
  });

  it('제작·게시 요청: 실행 Skill이 없으면 미지원으로 표시하고 현황만 확인(부분 성공)', async () => {
    const m = externalMock();
    const h = await createHarness({ now: NOW, fetch: m.fn });
    await h.login();
    await addProject(h, 'yt', '유튜브 쇼츠', { category: 'youtube' });
    const { task, plan: p } = await run(h, '오늘 자동으로 모든 콘텐츠를 새로 제작해서 게시해 줘');
    expect(p.unsupported.map((u: { capability: string }) => u.capability)).toEqual(
      expect.arrayContaining(['content.generate', 'content.publish']),
    );
    expect(p.steps.every((s: { readOnly: boolean }) => s.readOnly)).toBe(true);
    expect(task.status).toBe('PARTIAL');
    expect(task.result.sections.at(-1).title).toContain('미연결');
    expect(m.calls).toHaveLength(0);
  });
});

describe('시나리오 E — Routine 점검', () => {
  it('승인 후 기존 AUDIT 경로로 호출하고, 회신이 와야 완료로 본다', async () => {
    const m = externalMock((c) =>
      c.url === FIRE_URL
        ? json({
            type: 'routine_fire',
            claude_code_session_id: 's1',
            claude_code_session_url: 'https://claude.ai/code/s1',
          })
        : null,
    );
    const h = await createHarness({ now: NOW, fetch: m.fn });
    await h.login();
    const id = await addProject(h, 'blog', '기술 블로그');
    await h.request('PATCH', `/api/projects/${id}`, { maintenanceEnabled: true, maintenanceMode: 'AUDIT' });
    h.db.raw.prepare(`UPDATE projects SET maintenance_enabled=1, maintenance_mode='AUDIT' WHERE id=?`).run(id);
    expect(
      (
        await h.request('POST', '/api/integrations/claude', {
          displayName: '점검',
          purpose: 'audit',
          fireUrl: FIRE_URL,
          token: ROUTINE_TOKEN,
        })
      ).status,
    ).toBe(201);
    const { task } = await run(h, '기술 블로그를 점검하고 개선안을 만들어 줘');
    const step = task.steps.find((s: { skillId: string }) => s.skillId === 'routine.audit');
    expect(step.status).toBe('WAITING_APPROVAL');
    expect(m.calls.some((c) => c.url === FIRE_URL)).toBe(false);
    const t = (
      await body(
        await h.request('POST', `/api/agent/tasks/${task.id}/approve`, {
          stepId: step.id,
          paramsHash: step.paramsHash,
        }),
      )
    ).data;
    expect(m.calls.filter((c) => c.url === FIRE_URL)).toHaveLength(1);
    expect(t.status).toBe('VERIFYING');
    const s2 = t.steps.find((s: { id: number }) => s.id === step.id);
    expect(s2.verification).toBe('REQUEST_ACCEPTED');
    expect(s2.linked.type).toBe('maintenance_job');
    h.db.raw.prepare(`UPDATE maintenance_jobs SET status='completed' WHERE id=?`).run(s2.linked.id);
    const done = (await body(await h.request('POST', `/api/agent/tasks/${task.id}/run`, {}))).data;
    expect(done.steps.find((s: { id: number }) => s.id === step.id).verification).toBe('REPORTED_COMPLETED');
    expect(done.status).toBe('SUCCEEDED');
  });
});

describe('스케줄러 연동·중단 복구', () => {
  it('남은 Task는 기존 tick의 마지막 단계에서 이어서 처리하고, 기존 단계 결과는 그대로다', async () => {
    const h = await createHarness({ now: NOW, env: { APP_MODE: 'demo' } });
    await h.login();
    await addProject(h, 'proj-a', 'A');
    // 하루 첫 tick은 일일 리포트 등으로 무거워 Agent 단계가 쉬므로(쿼리 한도 보호), 한 번 돌려 둔다
    const warm = await runScheduledTick(h.env, h.deps, Date.UTC(2026, 11, 7, 1, 10));
    expect(warm.agent).toMatchObject({ skipped: 'query-budget' });
    const p = await plan(h, '전체 프로젝트 상태 확인');
    // 요청 경로에서 처리하지 못한 것처럼 QUEUED로 되돌린다
    const res = await h.request('POST', '/api/agent/tasks', {
      command: '전체 프로젝트 상태 확인',
      planHash: p.planHash,
    });
    const id = (await body(res)).data.id as number;
    h.db.raw
      .prepare(
        `UPDATE agent_task_steps SET status='PENDING', verification_status='NOT_RUN', output_json='{}' WHERE task_id=?`,
      )
      .run(id);
    h.db.raw.prepare(`UPDATE agent_tasks SET status='QUEUED' WHERE id=?`).run(id);
    const summary = await runScheduledTick(h.env, h.deps, Date.UTC(2026, 11, 7, 1, 10));
    expect(summary.evaluate).toBeDefined();
    expect(summary.dailyReport).toBeDefined();
    expect((summary.agent as { processed: number }).processed).toBe(id);
    // tick당 Step 상한(2개) — 나머지는 다음 tick
    const st = h.db.raw.prepare(`SELECT status FROM agent_task_steps WHERE task_id=? ORDER BY step_order`).all(id) as {
      status: string;
    }[];
    expect(st.filter((s) => s.status === 'SUCCEEDED').length).toBeLessThanOrEqual(2);
    const total = st.length;
    let ticks = 1;
    const statusOf = () => h.db.get<{ status: string }>(`SELECT status FROM agent_tasks WHERE id=?`, id).status;
    while (statusOf() !== 'SUCCEEDED' && ticks < total + 2) {
      await runScheduledTick(h.env, h.deps, Date.UTC(2026, 11, 7, 1, 10));
      ticks++;
    }
    expect(statusOf()).toBe('SUCCEEDED');
    expect(ticks).toBeLessThanOrEqual(total + 1);
  });

  it('처리 시각대가 아니거나 Agent가 꺼져 있으면 아무것도 하지 않는다', async () => {
    const h = await createHarness({ now: NOW, env: { APP_MODE: 'demo' } });
    await h.login();
    const s1 = await runScheduledTick(h.env, h.deps, Date.UTC(2026, 11, 7, 1, 20));
    expect(s1.agent).toEqual({ skipped: 'slot' });
    await h.request('PATCH', '/api/agent/settings', { enabled: false });
    const s2 = await runScheduledTick(h.env, h.deps, Date.UTC(2026, 11, 7, 1, 40));
    expect(s2.agent).toEqual({ skipped: 'disabled' });
    expect((await plan(h, '전체 상태')).executable).toBe(false);
  });

  it('Worker가 중간에 끊겨 RUNNING으로 남으면 lease 만료 후 읽기 Step은 다시 실행한다', async () => {
    const h = await createHarness({ now: NOW, env: { APP_MODE: 'demo' } });
    await h.login();
    await addProject(h, 'proj-a', 'A');
    const p = await plan(h, '전체 프로젝트 상태 확인');
    const id = (
      await body(
        await h.request('POST', '/api/agent/tasks', { command: '전체 프로젝트 상태 확인', planHash: p.planHash }),
      )
    ).data.id;
    h.db.raw
      .prepare(`UPDATE agent_task_steps SET status='RUNNING', attempts=1 WHERE task_id=? AND step_order=1`)
      .run(id);
    h.db.raw.prepare(`UPDATE agent_task_steps SET status='PENDING' WHERE task_id=? AND step_order>1`).run(id);
    h.db.raw
      .prepare(`UPDATE agent_tasks SET status='RUNNING', lease_until=? WHERE id=?`)
      .run(new Date(NOW.getTime() + 60_000).toISOString(), id);
    // lease가 살아 있으면 다른 호출이 가져가지 않는다
    expect(await advanceTask(h.env, h.db, h.deps, id, { maxSteps: 4, budget: new QueryBudget(40) })).toBe('RUNNING');
    h.clock.now = new Date(NOW.getTime() + 5 * 60_000);
    let s = await advanceTask(h.env, h.db, h.deps, id, { maxSteps: 4, budget: new QueryBudget(40) });
    for (let i = 0; i < 3 && s === 'QUEUED'; i++)
      s = await advanceTask(h.env, h.db, h.deps, id, { maxSteps: 4, budget: new QueryBudget(40) });
    expect(s).toBe('SUCCEEDED');
  });

  it('외부 변경 Step이 실행 중 끊기면 다시 실행하지 않고 확인 불가로 남긴다', async () => {
    const h = await createHarness({ now: NOW });
    await h.login();
    const id = Number(
      h.db.raw
        .prepare(
          `INSERT INTO agent_tasks (command, normalized_command, intent, confidence, plan_json, plan_hash, status, risk_level, dedupe_key, lease_until, created_at, updated_at)
           VALUES ('x','x','maintenance_audit',0.9,'{}','h','RUNNING','A1','k',?,?,?)`,
        )
        .run(new Date(NOW.getTime() - 60_000).toISOString(), NOW.toISOString(), NOW.toISOString()).lastInsertRowid,
    );
    h.db.raw
      .prepare(
        `INSERT INTO agent_task_steps (task_id, step_order, skill_id, title, input_json, input_hash, risk_level, approval_policy, status, attempts, created_at, updated_at)
         VALUES (?,1,'routine.audit','점검','{"projectId":1}','h','A1','required','RUNNING',1,?,?)`,
      )
      .run(id, NOW.toISOString(), NOW.toISOString());
    const s = await advanceTask(h.env, h.db, h.deps, id, { maxSteps: 4, budget: new QueryBudget(40) });
    expect(s).toBe('FAILED');
    expect(
      h.db.get(`SELECT status, verification_status, error_code FROM agent_task_steps WHERE task_id=?`, id),
    ).toMatchObject({
      status: 'FAILED',
      verification_status: 'UNCONFIRMED',
      error_code: 'INTERRUPTED',
    });
  });
});

describe('Project Memory', () => {
  it('등록·검색·수정·비활성·삭제(soft), 비밀 값은 거부', async () => {
    const h = await createHarness({ now: NOW });
    await h.login();
    const pid = await addProject(h, 'yt', '유튜브 쇼츠', { category: 'youtube' });
    const c = await h.request('POST', '/api/agent/memories', {
      category: 'USER_PREFERENCE',
      title: '무료 인프라 우선',
      content: '새 유료 API는 쓰지 않는다',
    });
    expect(c.status).toBe(201);
    const m = (await body(c)).data;
    expect(m).toMatchObject({ source: 'user', confidence: 'confirmed', status: 'active' });
    expect(
      (
        await h.request('POST', '/api/agent/memories', {
          category: 'PROJECT_RULE',
          title: '규칙',
          content: '프로젝트 없음',
        })
      ).status,
    ).toBe(400);
    const r = await h.request('POST', '/api/agent/memories', {
      category: 'PROJECT_RULE',
      projectId: pid,
      title: '게시 형식',
      content: '매일 07:00 쇼츠 1개',
    });
    expect(r.status).toBe(201);
    const secret = await h.request('POST', '/api/agent/memories', {
      category: 'OPERATIONAL_FACT',
      title: '토큰',
      content: 'token=ghp_abcdefghijklmnopqrstuvwx',
    });
    expect(secret.status).toBe(422);
    expect(h.db.count('agent_memories')).toBe(2);

    const found = (await body(await h.request('GET', `/api/agent/memories?q=${encodeURIComponent('쇼츠')}`))).data;
    expect(found).toHaveLength(1);
    expect((await body(await h.request('GET', `/api/agent/memories?projectId=${pid}`))).data).toHaveLength(1);

    const up = (
      await body(
        await h.request('PATCH', `/api/agent/memories/${m.id}`, {
          content: '유료 API·유료 SaaS 금지',
          status: 'inactive',
        }),
      )
    ).data;
    expect(up).toMatchObject({ content: '유료 API·유료 SaaS 금지', status: 'inactive' });
    expect((await h.request('DELETE', `/api/agent/memories/${m.id}`)).status).toBe(200);
    expect((await h.request('GET', `/api/agent/memories/${m.id}`)).status).toBe(404);
    expect(h.db.count('agent_memories', 'deleted_at IS NOT NULL')).toBe(1);

    // 확정된 사용자 선호·프로젝트 규칙은 계획에 ‘참고’로 보인다(권한은 바꾸지 않음)
    const p = await plan(h, '유튜브 쇼츠 상세 확인해줘');
    expect(p.memories.map((x: { title: string }) => x.title)).toContain('게시 형식');
  });

  it('반복 실패는 근거와 함께 ‘제안’ 기억으로 남고 중복 저장하지 않는다', async () => {
    const h = await createHarness({ now: NOW });
    await h.login();
    const id = await addProject(h, 'proj-a', 'A');
    for (let i = 1; i <= 4; i++) addRun(h, id, i * 5, 'failure');
    await run(h, '최근 7일간 가장 불안정했던 프로젝트를 찾아줘');
    const mem = (await body(await h.request('GET', '/api/agent/memories?category=LEARNED_INSIGHT'))).data;
    expect(mem).toHaveLength(1);
    expect(mem[0]).toMatchObject({ source: 'agent', confidence: 'suggested', projectId: id });
    expect(mem[0].evidence[0]).toContain('실패 4/4회');
    h.clock.now = new Date(NOW.getTime() + 3_600_000);
    await run(h, '최근 7일간 가장 불안정했던 프로젝트를 찾아줘');
    expect(h.db.count('agent_memories')).toBe(1);
  });
});

describe('Skill 목록·설정', () => {
  it('미연결 Skill을 표시하고, A2가 아닌 Skill은 사전 허용 목록에 넣을 수 없다', async () => {
    const h = await createHarness({ now: NOW });
    await h.login();
    const s = (await body(await h.request('GET', '/api/agent/skills'))).data;
    expect(s.skills.find((x: { id: string }) => x.id === 'content.publish').state).toBe('not_connected');
    const res = await h.request('PATCH', '/api/agent/settings', {
      autoAllowedSkills: [
        'runbook.execute:rerun-failed-jobs',
        'routine.draft_pr',
        'hq.status',
        'runbook.execute:github-token-rotation',
      ],
    });
    expect((await body(res)).data.autoAllowedSkills).toEqual(['runbook.execute:rerun-failed-jobs']);
  });
});
