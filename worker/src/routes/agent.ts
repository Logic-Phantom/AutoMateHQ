import { Hono } from 'hono';
import {
  AGENT_LIMITS,
  agentApprovalSchema,
  agentCommandSchema,
  agentRejectSchema,
  agentSettingsSchema,
  agentTaskCreateSchema,
  memoryInputSchema,
  memoryPatchSchema,
  TASK_STATUSES,
} from '../../../shared/agent';
import type { AppDeps, Env } from '../env';
import { badRequest, tooMany } from '../lib/http';
import { audit, putSetting, rateLimit } from '../repositories/common';
import type { AppContext, AppVars } from '../security/session';
import { QueryBudget } from '../services/agent/budget';
import { advanceTask, expireApprovals, reverifyTask } from '../services/agent/executor';
import { createMemory, deleteMemory, getMemory, listMemories, updateMemory } from '../services/agent/memory';
import { COMMAND_EXAMPLES } from '../services/agent/planner/intents';
import { loadPlanContext } from '../services/agent/planner/plan-builder';
import { AGENT_SETTINGS_KEY, getAgentSettings, sanitizeAutoAllowed } from '../services/agent/policy';
import { allSkills, listSkills } from '../services/agent/skills/registry';
import { riskOf } from '../services/agent/types';
import {
  approveStep,
  cancelTask,
  createTask,
  getTaskDetail,
  getTaskRow,
  listTasks,
  planCommand,
  rejectStep,
} from '../services/agent/tasks';
import { idParam, ok, parseJsonBody } from './helpers';

/**
 * Personal Agent API(3.0-A). adminRoutes 안에 붙어 관리자 세션·CSRF 미들웨어를 그대로 쓴다.
 * 경로는 기존 관리자 API 규칙(/api/*)을 따른다(/api/v1/*는 외부 서명 계약 전용).
 */
export function agentRoutes(deps: AppDeps) {
  const app = new Hono<{ Bindings: Env; Variables: AppVars }>();

  /** 요청 한 번에서 Agent가 쓸 D1 쿼리 예산(세션 확인 등 미들웨어 몫을 남긴다) */
  const requestBudget = () => new QueryBudget(AGENT_LIMITS.queryBudgetPerRequest);

  /** 요청 경로에서 Task를 예산 안에서 이어서 처리한다(스케줄러는 남은 것을 이어받는다) */
  const pump = async (env: Env, taskId: number, budget: QueryBudget, actor: string) => {
    const t = await getTaskRow(budget.wrap(env.DB), taskId);
    // 최종 응답(Task 상세 3쿼리) 몫을 남기고 처리한다
    const work = new QueryBudget(Math.max(budget.remaining() - 3, 0));
    if (t.status === 'QUEUED' || t.status === 'RUNNING')
      await advanceTask(env, env.DB, deps, taskId, { maxSteps: AGENT_LIMITS.stepsPerRequest, budget: work, actor });
    else if (t.status === 'VERIFYING') await reverifyTask(env, env.DB, deps, taskId, work);
    budget.used += work.used;
  };

  app.get('/api/agent/skills', async (c) => {
    const settings = await getAgentSettings(c.env.DB);
    const ctx = await loadPlanContext(c.env.DB, c.env.APP_MODE === 'demo', settings);
    return ok(c, { settings, skills: listSkills(ctx.avail, settings), examples: COMMAND_EXAMPLES });
  });

  app.get('/api/agent/settings', async (c) => ok(c, await getAgentSettings(c.env.DB)));
  app.patch('/api/agent/settings', async (c) => {
    const now = deps.now();
    const input = await parseJsonBody(c, agentSettingsSchema);
    const cur = await getAgentSettings(c.env.DB);
    const skills = allSkills();
    // 허용 목록에는 A2 Skill(또는 A2 Runbook 키)만. A3·A4는 설정으로도 자동 실행할 수 없다
    const isA2 = (key: string) => {
      if (key.startsWith('runbook.execute:'))
        return (
          riskOf(
            skills.find((s) => s.id === 'runbook.execute')!,
            { runbookKey: key.slice(16) },
          ) === 'A2'
        );
      const s = skills.find((x) => x.id === key);
      return Boolean(s && s.enabled && typeof s.risk !== 'function' && s.risk === 'A2');
    };
    const next = {
      enabled: input.enabled ?? cur.enabled,
      autoAllowedSkills: input.autoAllowedSkills
        ? sanitizeAutoAllowed(input.autoAllowedSkills, isA2)
        : cur.autoAllowedSkills,
    };
    await putSetting(c.env.DB, AGENT_SETTINGS_KEY, next, now);
    await audit(c.env.DB, now, c.get('actor'), 'agent.settings', 'settings', AGENT_SETTINGS_KEY, {
      enabled: next.enabled,
      autoAllowedSkills: next.autoAllowedSkills,
    });
    return ok(c, next);
  });

  app.post('/api/agent/plan', async (c) => {
    const now = deps.now();
    if (!(await rateLimit(c.env.DB, 'agent-plan', 60, 600, now))) throw tooMany('계획 요청은 10분에 60번까지입니다.');
    const input = await parseJsonBody(c, agentCommandSchema);
    return ok(c, await planCommand(c.env, c.env.DB, deps, input));
  });

  app.post('/api/agent/tasks', async (c) => {
    const now = deps.now();
    if (!(await rateLimit(c.env.DB, 'agent-task', 30, 3600, now)))
      throw tooMany('Agent 작업은 시간당 30개까지 만들 수 있습니다.');
    const input = await parseJsonBody(c, agentTaskCreateSchema);
    const budget = requestBudget();
    budget.used += 1; // 위 rateLimit
    const { taskId } = await createTask(c.env, budget.wrap(c.env.DB), deps, input, c.get('actor'));
    await pump(c.env, taskId, budget, c.get('actor'));
    return ok(c, await getTaskDetail(c.env.DB, taskId), 201);
  });

  app.get('/api/agent/tasks', async (c) => {
    const status = c.req.query('status');
    if (status && !(TASK_STATUSES as readonly string[]).includes(status))
      throw badRequest('status 값이 올바르지 않습니다.');
    await expireApprovals(c.env.DB, deps, new QueryBudget(8));
    return ok(c, await listTasks(c.env.DB, { status, limit: Number(c.req.query('limit') ?? 30) || 30 }));
  });

  app.get('/api/agent/tasks/:id', async (c) => ok(c, await getTaskDetail(c.env.DB, idParam(c))));

  /** 남은 Step을 지금 이어서 처리(화면이 열려 있는 동안 진행 상황을 갱신). 처리 상한은 요청당 예산과 같다 */
  app.post('/api/agent/tasks/:id/run', async (c) => {
    const id = idParam(c);
    const now = deps.now();
    if (!(await rateLimit(c.env.DB, 'agent-run', 120, 600, now))) throw tooMany('잠시 후 다시 시도하세요.');
    const budget = requestBudget();
    budget.used += 1;
    await pump(c.env, id, budget, c.get('actor'));
    return ok(c, await getTaskDetail(c.env.DB, id));
  });

  const approval = (kind: 'approve' | 'reject') => async (c: AppContext) => {
    const id = idParam(c);
    const now = deps.now();
    if (!(await rateLimit(c.env.DB, 'agent-approval', 60, 600, now))) throw tooMany('잠시 후 다시 시도하세요.');
    const budget = requestBudget();
    budget.used += 1;
    const db = budget.wrap(c.env.DB);
    if (kind === 'approve')
      await approveStep(db, deps, id, await parseJsonBody(c, agentApprovalSchema), c.get('actor'));
    else await rejectStep(db, deps, id, await parseJsonBody(c, agentRejectSchema), c.get('actor'));
    await pump(c.env, id, budget, c.get('actor'));
    return ok(c, await getTaskDetail(c.env.DB, id));
  };
  app.post('/api/agent/tasks/:id/approve', approval('approve'));
  app.post('/api/agent/tasks/:id/reject', approval('reject'));

  app.post('/api/agent/tasks/:id/cancel', async (c) => {
    const id = idParam(c);
    await cancelTask(c.env.DB, deps, id, c.get('actor'));
    return ok(c, await getTaskDetail(c.env.DB, id));
  });

  // ---------------- 기억 ----------------
  app.get('/api/agent/memories', async (c) => {
    const q = c.req.query();
    return ok(
      c,
      await listMemories(c.env.DB, {
        category: q.category,
        projectId: q.projectId ? Number(q.projectId) : undefined,
        q: q.q,
        status: q.status,
        source: q.source,
      }),
    );
  });
  app.get('/api/agent/memories/:id', async (c) => ok(c, await getMemory(c.env.DB, idParam(c))));
  app.post('/api/agent/memories', async (c) => {
    const input = await parseJsonBody(c, memoryInputSchema);
    return ok(c, await createMemory(c.env.DB, deps.now(), input, c.get('actor')), 201);
  });
  app.patch('/api/agent/memories/:id', async (c) => {
    const input = await parseJsonBody(c, memoryPatchSchema);
    return ok(c, await updateMemory(c.env.DB, deps.now(), idParam(c), input, c.get('actor')));
  });
  app.delete('/api/agent/memories/:id', async (c) => {
    await deleteMemory(c.env.DB, deps.now(), idParam(c), c.get('actor'));
    return ok(c, { deleted: true });
  });

  return app;
}
