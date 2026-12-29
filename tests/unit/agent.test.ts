import { describe, expect, it } from 'vitest';
import { canTransition, TASK_STATUSES, TASK_TRANSITIONS } from '../../shared/agent';
import { canonicalJson, paramsHash, QueryBudget } from '../../worker/src/services/agent/budget';
import { isRetriable } from '../../worker/src/services/agent/executor';
import { detectSensitive } from '../../worker/src/services/agent/memory';
import { parseCommand, type CatalogProject } from '../../worker/src/services/agent/planner/command-parser';
import { buildPlan, type PlanContext } from '../../worker/src/services/agent/planner/plan-builder';
import { approvalPolicyFor } from '../../worker/src/services/agent/policy';
import { publicationEvidence } from '../../worker/src/services/agent/skills/content-skills';
import {
  getSkill,
  listSkills,
  validateSkillInput,
  validateSkillOutput,
} from '../../worker/src/services/agent/skills/registry';
import { buildReport } from '../../worker/src/services/agent/summarize';
import { agentSlot, agentTickBudget } from '../../worker/src/services/agent/scheduler';
import { AppError } from '../../worker/src/lib/http';
import { TestD1 } from '../helpers/d1';

const CATALOG: CatalogProject[] = [
  { id: 1, name: 'StrangeRecords', projectKey: 'strange-records', repoName: 'StrangeRecords', category: 'youtube' },
  { id: 2, name: 'FactBokAI', projectKey: 'factbok', repoName: 'FactBokAI', category: 'instagram' },
  { id: 3, name: '기술 블로그', projectKey: 'tech-blog', repoName: 'Logic-Phantom.github.io', category: 'other' },
  { id: 4, name: 'DevVibe', projectKey: 'devvibe', repoName: 'DevVibe', category: 'other' },
  { id: 5, name: 'IssueFlow', projectKey: 'issueflow', repoName: 'IssueFlow', category: 'threads' },
  { id: 6, name: '반도체 브리핑', projectKey: 'chip-brief', repoName: 'CHIPLY', category: 'briefing' },
];

function ctx(over: Partial<PlanContext> = {}): PlanContext {
  return {
    projects: CATALOG.map((p) => ({
      ...p,
      isActive: true,
      hasRepo: true,
      maintenanceEnabled: p.id === 3,
      maintenanceMode: 'AUDIT' as const,
    })),
    openIncidents: [],
    avail: { demo: false, githubConnected: true, routinePurposes: ['audit'] },
    settings: { enabled: true, autoAllowedSkills: [] },
    memories: [],
    ...over,
  };
}

describe('명령 해석(규칙 기반)', () => {
  it('시나리오 A: 전체 상태 확인', () => {
    const p = parseCommand('오늘 전체 프로젝트 상태를 확인해 줘.', CATALOG);
    expect(p.intent).toBe('status_overview');
    expect(p.confidence).toBeGreaterThanOrEqual(0.9);
    expect(p.scope).toBe('all');
    expect(p.periodDays).toBe(1);
  });

  it('시나리오 B: 최근 7일 불안정 프로젝트', () => {
    const p = parseCommand('최근 7일간 가장 불안정했던 프로젝트를 찾아줘', CATALOG);
    expect(p.intent).toBe('instability');
    expect(p.periodDays).toBe(7);
  });

  it('시나리오 C: 복구 계획 — “계획을 만들어 줘”를 콘텐츠 제작으로 오해하지 않는다', () => {
    const p = parseCommand('복구할 수 있는 장애를 찾아서 처리 계획을 만들어 줘', CATALOG);
    expect(p.intent).toBe('recovery');
    expect(p.unsupported).toEqual([]);
  });

  it('시나리오 D: 플랫폼 이름으로 분류를 찾는다', () => {
    const p = parseCommand('유튜브와 인스타그램 자동화 진행 상황을 확인해 줘', CATALOG);
    expect(p.intent).toBe('content_status');
    expect(p.categories.sort()).toEqual(['instagram', 'youtube']);
    expect(parseCommand('틱톡 자동화 진행 상황을 확인해 줘', CATALOG).categories).toEqual(['tiktok']);
  });

  it('시나리오 E: 프로젝트 이름(조사 포함)과 점검 의도', () => {
    const p = parseCommand('기술 블로그와 DevVibe를 점검하고 개선할 부분을 정리해 줘', CATALOG);
    expect(p.intent).toBe('maintenance_audit');
    expect(p.projects.map((x) => x.id).sort()).toEqual([3, 4]);
    expect(p.maintenanceMode).toBe('AUDIT');
  });

  it('시나리오 F: 제작·게시 요청은 미연결로 표시하고 현황 확인으로 계획한다', () => {
    const p = parseCommand('오늘 자동으로 모든 콘텐츠를 새로 제작해서 게시해 줘', CATALOG);
    expect(p.unsupported.map((u) => u.capability).sort()).toEqual(['content.generate', 'content.publish']);
    expect(p.intent).toBe('content_status');
  });

  it('해석할 수 없는 명령은 낮은 신뢰도', () => {
    const p = parseCommand('안녕 반가워', CATALOG);
    expect(p.intent).toBe('unknown');
    expect(p.confidence).toBeLessThan(0.6);
  });

  it('장애 번호·AI 분석 요청을 읽는다', () => {
    const p = parseCommand('장애 #12 원인을 AI 분석 해줘', CATALOG);
    expect(p.incidentIds).toEqual([12]);
    expect(p.useRoutine).toBe(true);
  });

  it('삭제·Secret 변경·결제는 미지원(A4)으로 분류한다', () => {
    expect(parseCommand('깃허브 토큰 교체해줘', CATALOG).unsupported[0]!.capability).toBe('destructive');
    expect(parseCommand('호텔 예약해줘', CATALOG).unsupported[0]!.capability).toBe('life.booking');
  });
});

describe('계획 생성', () => {
  it('전체 상태: 읽기 전용 Step만, 승인 없음', async () => {
    const plan = await buildPlan(parseCommand('오늘 전체 프로젝트 상태를 확인해 줘', CATALOG), ctx());
    expect(plan.executable).toBe(true);
    expect(plan.steps.map((s) => s.skillId)).toEqual([
      'hq.status',
      'project.executions',
      'anomaly.list',
      'incident.list',
    ]);
    expect(plan.readOnly).toBe(true);
    expect(plan.risk).toBe('A0');
    expect(plan.approvalSteps).toBe(0);
    expect(plan.planHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('복구: 실행 가능한 Runbook만 승인 대기 Step으로, 실행기가 없으면 미지원으로', async () => {
    const plan = await buildPlan(
      parseCommand('복구할 수 있는 장애를 찾아서 처리 계획을 만들어 줘', CATALOG),
      ctx({
        openIncidents: [
          { id: 10, projectId: 6, category: 'RUN_FAILED', title: '최근 실행 실패' },
          { id: 11, projectId: null, category: 'NOT_A_REAL_CATEGORY', title: '?' },
        ],
      }),
    );
    const rbs = plan.steps.filter((s) => s.skillId === 'runbook.execute');
    const check = rbs.find((s) => s.risk === 'A1')!;
    const rerun = rbs.find((s) => s.risk === 'A2')!;
    expect(check.approval).toBe('none'); // LOW 점검: 데이터 변경 없음
    expect(rerun.input).toMatchObject({ runbookKey: 'rerun-failed-jobs', incidentId: 10, projectId: 6 });
    expect(rerun.approval).toBe('required');
    expect(plan.unsupported.some((u) => u.label.includes('#11'))).toBe(true);
  });

  it('A2 사전 허용 목록에 있으면 승인 없이 실행 계획', async () => {
    const plan = await buildPlan(
      parseCommand('장애 복구 계획', CATALOG),
      ctx({
        openIncidents: [{ id: 10, projectId: 6, category: 'RUN_FAILED', title: '실패' }],
        settings: { enabled: true, autoAllowedSkills: ['runbook.execute:rerun-failed-jobs'] },
      }),
    );
    expect(plan.steps.filter((s) => s.skillId === 'runbook.execute').every((s) => s.approval === 'none')).toBe(true);
  });

  it('점검: 유지보수가 꺼진 프로젝트는 실행하지 않고 이유를 표시, Routine은 승인 필요', async () => {
    const plan = await buildPlan(parseCommand('기술 블로그와 DevVibe를 점검하고 개선안을 만들어 줘', CATALOG), ctx());
    const audit = plan.steps.filter((s) => s.skillId === 'routine.audit');
    expect(audit.map((s) => s.projectId)).toEqual([3]);
    expect(audit[0]!.approval).toBe('required');
    expect(plan.unsupported.find((u) => u.projectId === 4)!.reason).toContain('유지보수가 꺼져');
  });

  it('제작·게시 요청: 콘텐츠 프로젝트마다 미연결 표시, 읽기 Step만 실행', async () => {
    const plan = await buildPlan(parseCommand('오늘 자동으로 모든 콘텐츠를 새로 제작해서 게시해 줘', CATALOG), ctx());
    expect(plan.steps.every((s) => s.readOnly)).toBe(true);
    const gen = plan.unsupported.filter((u) => u.capability === 'content.generate').map((u) => u.projectId);
    expect(gen.sort()).toEqual([1, 2, 5]);
  });

  it('신뢰도가 낮으면 실행하지 않고 예시를 안내', async () => {
    const plan = await buildPlan(parseCommand('음', CATALOG), ctx());
    expect(plan.executable).toBe(false);
    expect(plan.suggestions.length).toBeGreaterThan(0);
  });

  it('Agent가 꺼져 있으면 실행 불가', async () => {
    const plan = await buildPlan(
      parseCommand('전체 상태', CATALOG),
      ctx({ settings: { enabled: false, autoAllowedSkills: [] } }),
    );
    expect(plan.executable).toBe(false);
  });

  it('같은 입력이면 같은 계획 해시', async () => {
    const a = await buildPlan(parseCommand('전체 상태', CATALOG), ctx());
    const b = await buildPlan(parseCommand('전체   상태', CATALOG), ctx());
    expect(a.planHash).toBe(b.planHash);
  });
});

describe('위험 등급·승인 정책', () => {
  const base = { skillId: 'x', allowKey: 'x', external: false, autoAllowed: [] as string[] };
  it('A0 없음 · A1 내부 없음/외부 필요 · A2 허용 목록 · A3 항상 · A4 차단', () => {
    expect(approvalPolicyFor({ ...base, risk: 'A0' })).toBe('none');
    expect(approvalPolicyFor({ ...base, risk: 'A1' })).toBe('none');
    expect(approvalPolicyFor({ ...base, risk: 'A1', external: true })).toBe('required');
    expect(approvalPolicyFor({ ...base, risk: 'A2' })).toBe('required');
    expect(approvalPolicyFor({ ...base, risk: 'A2', autoAllowed: ['x'] })).toBe('none');
    expect(approvalPolicyFor({ ...base, risk: 'A3', autoAllowed: ['x'] })).toBe('required');
    expect(approvalPolicyFor({ ...base, risk: 'A4', autoAllowed: ['x'] })).toBe('blocked');
  });
});

describe('Task 상태 전이', () => {
  it('정의된 전이만 허용하고 종료 상태에서는 나갈 수 없다', () => {
    expect(canTransition('QUEUED', 'RUNNING')).toBe(true);
    expect(canTransition('WAITING_APPROVAL', 'EXPIRED')).toBe(true);
    expect(canTransition('QUEUED', 'SUCCEEDED')).toBe(false);
    expect(canTransition('PLANNED', 'RUNNING')).toBe(false);
    for (const s of ['SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED', 'EXPIRED'] as const)
      for (const t of TASK_STATUSES) expect(canTransition(s, t)).toBe(false);
    for (const [from, tos] of Object.entries(TASK_TRANSITIONS))
      for (const to of tos) {
        expect(TASK_STATUSES).toContain(to);
        expect(TASK_STATUSES).toContain(from);
      }
  });
});

describe('Skill Registry', () => {
  it('등록되지 않은 Skill·잘못된 입력은 거부', () => {
    expect(getSkill('shell.exec')).toBeNull();
    expect(() => validateSkillInput('shell.exec', {})).toThrow(AppError);
    expect(() => validateSkillInput('project.inspect', { projectId: 'DROP TABLE' })).toThrow(/입력값/);
    expect(() => validateSkillInput('runbook.execute', { runbookKey: 'curl evil', incidentId: 1 })).toThrow();
    expect(validateSkillInput('project.health', {})).toMatchObject({ days: 14 });
  });

  it('출력 스키마가 맞지 않으면 실패', () => {
    expect(() => validateSkillOutput('hq.status', { counts: 1 })).toThrow(/결과 형식/);
  });

  it('확장 Skill은 미연결, 위험도는 Runbook에 따라 정해진다', () => {
    const list = listSkills(
      { demo: false, githubConnected: true, routinePurposes: [] },
      { enabled: true, autoAllowedSkills: [] },
    );
    const by = (id: string) => list.find((s) => s.id === id)!;
    expect(by('content.publish').state).toBe('not_connected');
    expect(by('life.booking').state).toBe('not_connected');
    expect(by('routine.draft_pr').state).toBe('not_connected');
    expect(by('routine.audit').state).toBe('approval_required');
    expect(by('hq.status').state).toBe('enabled');
    expect(by('runbook.execute').risk).toBe('A2');
    const rb = getSkill('runbook.execute')!;
    expect(typeof rb.risk === 'function' && rb.risk({ runbookKey: 'heartbeat-check' })).toBe('A1');
    expect(typeof rb.risk === 'function' && rb.risk({ runbookKey: 'github-token-rotation' })).toBe('A4');
  });
});

describe('재시도 정책', () => {
  it('읽기 Skill의 일시 오류만 재시도, 외부 변경·4xx는 재시도 안 함', () => {
    expect(isRetriable({ readOnly: true }, new Error('db busy'))).toBe(true);
    expect(isRetriable({ readOnly: true }, new AppError(404, 'NOT_FOUND', 'x'))).toBe(false);
    expect(isRetriable({ readOnly: true }, new AppError(503, 'X', 'x'))).toBe(true);
    expect(isRetriable({ readOnly: false }, new Error('timeout'))).toBe(false);
  });
});

describe('결과 검증', () => {
  it('게시: 공식 API 검증만 확정, 보고는 보고, 확인 수단 없으면 미확인', () => {
    expect(publicationEvidence({ status: 'published', verificationStatus: 'official_api_verified' })).toBe(
      'VERIFIED_COMPLETED',
    );
    expect(publicationEvidence({ status: 'published', verificationStatus: 'heartbeat_reported' })).toBe(
      'REPORTED_COMPLETED',
    );
    expect(publicationEvidence({ status: 'published', verificationStatus: 'unverified' })).toBe('UNCONFIRMED');
    expect(publicationEvidence({ status: 'uploading', verificationStatus: 'unverified' })).toBe('STARTED');
    expect(publicationEvidence({ status: 'failed', verificationStatus: 'unverified' })).toBe('FAILED');
  });

  it('불안정도 비교는 순위가 아니라 위험 묶음, 데이터 부족은 평가 불가', () => {
    const r = buildReport(
      'instability',
      [
        {
          skillId: 'project.executions',
          title: 'x',
          status: 'SUCCEEDED',
          verification: 'VERIFIED_COMPLETED',
          verificationNote: null,
          errorMessage: null,
          output: {
            days: 7,
            projects: [
              { projectId: 1, name: 'A', total: 10, failure: 4 },
              { projectId: 2, name: 'B', total: 10, failure: 0 },
              { projectId: 3, name: 'C', total: 0, failure: 0 },
            ],
          },
        },
      ],
      [],
    );
    const sec = r.sections[0]!;
    expect(sec.title).toContain('순위 아님');
    expect(sec.lines.join('\n')).toMatch(/\[위험 높음\] 1개\n {2}A/);
    expect(sec.lines.join('\n')).toContain('[위험 평가 불가] 1개');
    expect(r.insights).toHaveLength(1);
    expect(r.insights[0]!.evidence[0]).toContain('실패 4/10회');
  });
});

describe('해시·쿼리 예산', () => {
  it('키 순서와 무관한 해시, 파라미터가 바뀌면 다른 해시', async () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe('{"a":[2,{"c":2,"d":1}],"b":1}');
    expect(await paramsHash('x', { a: 1, b: 2 })).toBe(await paramsHash('x', { b: 2, a: 1 }));
    expect(await paramsHash('x', { a: 1 })).not.toBe(await paramsHash('x', { a: 2 }));
    expect(await paramsHash('x', { a: 1 })).not.toBe(await paramsHash('y', { a: 1 }));
  });

  it('쿼리 수를 세고 batch는 1개로 센다', async () => {
    const db = new TestD1();
    const b = new QueryBudget(10);
    const w = b.wrap(db);
    await w.prepare('SELECT 1').first();
    await w.prepare('SELECT ?').bind(1).all();
    await w.batch([
      w.prepare(`INSERT INTO settings (key, value_json, updated_at) VALUES ('a','{}','x')`),
      w.prepare(`INSERT INTO settings (key, value_json, updated_at) VALUES ('b','{}','x')`),
    ]);
    expect(b.used).toBe(3);
    expect(b.remaining()).toBe(7);
    expect(db.count('settings')).toBe(2);
  });

  it('스케줄러 처리 시각: 이상 징후·건강 점수 단계와 겹치지 않는다', () => {
    const at = (m: number) => Date.UTC(2026, 11, 7, 0, m);
    expect([10, 15, 40, 45].map((m) => agentSlot(at(m)))).toEqual([true, true, true, true]);
    expect([0, 5, 20, 30, 50].map((m) => agentSlot(at(m)))).toEqual([false, false, false, false, false]);
  });

  it('tick의 앞 단계가 쓴 쿼리 수만큼 Agent 예산을 줄인다(호출당 50개 한도)', () => {
    expect(agentTickBudget(16)).toBe(24);
    expect(agentTickBudget(30)).toBe(14);
    expect(agentTickBudget(53)).toBeLessThan(0);
  });
});

describe('기억 보호', () => {
  it('비밀 값·개인정보로 보이는 내용은 거부', () => {
    expect(detectSensitive('토큰: github_pat_ABCDEFGHIJKLMNOPQRSTU')).toBe('GitHub 토큰');
    expect(detectSensitive('password=hunter2')).toBe('비밀 값');
    expect(detectSensitive('연락처 010-1234-5678')).toBe('전화번호');
    expect(detectSensitive('메일 me@example.com')).toBe('이메일 주소');
    expect(detectSensitive('무료 인프라를 우선하고 유료 API는 쓰지 않는다')).toBeNull();
    expect(detectSensitive('매일 07:00 KST에 쇼츠 1개 게시')).toBeNull();
  });
});
