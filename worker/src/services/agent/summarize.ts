// Step 결과(실제 HQ 데이터)만으로 종합 보고를 만든다. 추측 문장을 만들지 않고, 데이터가 없으면 ‘평가 불가’라고 쓴다.
import { PROJECT_STATUS_LABEL, type ProjectStatus } from '../../../../shared/constants';
import {
  VERIFICATION_LABEL,
  type StepStatus,
  type UnsupportedItemDto,
  type VerificationStatus,
} from '../../../../shared/agent';

type Obj = Record<string, unknown>;
export interface SummaryStep {
  skillId: string;
  title: string;
  status: StepStatus;
  verification: VerificationStatus;
  verificationNote: string | null;
  errorMessage: string | null;
  output: Obj;
}
export interface InsightSuggestion {
  projectId: number;
  title: string;
  content: string;
  evidence: string[];
  dedupeKey: string;
}
export interface TaskReport {
  summary: string;
  highlights: string[];
  sections: { title: string; lines: string[] }[];
  insights: InsightSuggestion[];
}

const arr = (v: unknown): Obj[] => (Array.isArray(v) ? (v as Obj[]) : []);
const num = (v: unknown) => (typeof v === 'number' ? v : 0);
const str = (v: unknown) => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v));

const STAGE_LABEL: Record<string, string> = {
  API_VERIFIED: '게시 공식 API 검증됨',
  PUBLISH_REPORTED: '게시 완료 보고됨(미검증)',
  WORKFLOW_SUCCEEDED: 'Workflow 성공(게시 확인 없음)',
  RUNNING: '실행 중',
  FAILED: '오늘 실패 있음',
  NO_RUN_TODAY: '오늘 실행 기록 없음',
};

function sectionFor(step: SummaryStep): { title: string; lines: string[] } | null {
  const o = step.output;
  if (step.status !== 'SUCCEEDED') {
    const why =
      step.errorMessage ??
      (step.status === 'SKIPPED' ? '건너뜀' : step.status === 'WAITING_APPROVAL' ? '승인 대기' : step.status);
    return { title: step.title, lines: [`실행되지 않음: ${why}`] };
  }
  switch (step.skillId) {
    case 'hq.status': {
      const c = (o.counts ?? {}) as Obj;
      const lines = [
        `활성 ${num(c.total)}개 — 정상 ${num(c.NORMAL)} · 실패 ${num(c.FAILED)} · 확인 필요 ${num(c.ATTENTION)} · 확인 불가 ${num(c.UNKNOWN)}`,
      ];
      for (const p of arr(o.projects).filter((p) => p.status !== 'NORMAL'))
        lines.push(
          `${str(p.name)}: ${PROJECT_STATUS_LABEL[p.status as ProjectStatus] ?? str(p.status)}${p.reason ? ` — ${str(p.reason)}` : ''}`,
        );
      const stale = arr(o.staleProjects);
      if (stale.length) lines.push(`동기화 지연(최신 아닐 수 있음): ${stale.map((s) => str(s.name)).join(', ')}`);
      return { title: '프로젝트 상태', lines };
    }
    case 'project.executions': {
      const ps = arr(o.projects);
      const total = ps.reduce((a, p) => a + num(p.total), 0);
      const fail = ps.reduce((a, p) => a + num(p.failure), 0);
      const active = ps.reduce((a, p) => a + num(p.active), 0);
      const lines = [`최근 ${num(o.days)}일 실행 ${total}건 · 실패 ${fail}건 · 진행 중 ${active}건`];
      for (const p of ps
        .filter((p) => num(p.failure) > 0)
        .sort((a, b) => num(b.failure) - num(a.failure))
        .slice(0, 8))
        lines.push(`${str(p.name)}: 실패 ${num(p.failure)} / ${num(p.total)}회`);
      if (total === 0) lines.push('기간 내 수집된 실행이 없습니다.');
      return { title: '실행 내역', lines };
    }
    case 'anomaly.list': {
      const as = arr(o.anomalies);
      if (!as.length) return { title: '이상 징후', lines: ['미해결 이상 징후가 없습니다.'] };
      const crit = as.filter((a) => a.severity === 'CRITICAL').length;
      const warn = as.filter((a) => a.severity === 'WARNING').length;
      return {
        title: '이상 징후',
        lines: [
          `미해결 ${as.length}건(심각 ${crit} · 주의 ${warn})`,
          ...as.slice(0, 6).map((a) => `${str(a.projectName)}: ${str(a.title)}`),
        ],
      };
    }
    case 'incident.list': {
      const is = arr(o.incidents);
      if (!is.length) return { title: '미해결 장애', lines: ['미해결 장애가 없습니다.'] };
      return {
        title: '미해결 장애',
        lines: [
          `${is.length}건`,
          ...is
            .slice(0, 6)
            .map((i) => `#${num(i.id)} ${str(i.projectName) || '전역'}: ${str(i.title)} (${str(i.severity)})`),
        ],
      };
    }
    case 'project.health': {
      const ps = arr(o.projects);
      return {
        title: `건강 점수(${num(o.days)}일)`,
        lines: ps.length
          ? ps.map((p) =>
              p.score === null
                ? `${str(p.name)}: 평가 불가 — ${str(p.insufficientReason) || '데이터 부족'}`
                : `${str(p.name)}: ${num(p.score)}점(${str(p.grade)})`,
            )
          : ['대상 프로젝트가 없습니다.'],
      };
    }
    case 'runbook.recommend': {
      const is = arr(o.incidents);
      if (!is.length) return { title: 'Runbook 권장 조치', lines: ['조치할 미해결 장애가 없습니다.'] };
      return {
        title: 'Runbook 권장 조치',
        lines: is.slice(0, 8).map((i) => {
          const rbs = arr(i.runbooks);
          const exec = rbs.find((r) => r.executable);
          return `#${num(i.incidentId)} ${str(i.title)} → ${exec ? `${str(exec.name)}(${str(exec.risk)})` : rbs[0] ? `${str(rbs[0].name)} — 권장 조치만` : '적용 Runbook 없음'}`;
        }),
      };
    }
    case 'content.status': {
      const ps = arr(o.projects);
      return {
        title: `콘텐츠 상태(${str(o.date)})`,
        lines: ps.length
          ? ps.map((p) => {
              const pub = (p.publications ?? {}) as Obj;
              const tail = p.publicationTracking
                ? ` · 게시 기록 ${num(pub.total)}건(검증 ${num(pub.apiVerified)} · 보고 ${num(pub.reported)} · 미확인 ${num(pub.unconfirmed)} · 실패 ${num(pub.failed)})`
                : ' · 게시 추적 연동 없음';
              return `${str(p.name)}: ${STAGE_LABEL[str(p.stage)] ?? str(p.stage)}${tail}`;
            })
          : ['콘텐츠 자동화 프로젝트가 없습니다.'],
      };
    }
    case 'publication.verify': {
      const c = (o.counts ?? {}) as Obj;
      return {
        title: `게시 확인 수준(${num(o.days)}일)`,
        lines: [
          `공식 API 검증 ${num(c.VERIFIED_COMPLETED)} · 게시 완료 보고 ${num(c.REPORTED_COMPLETED)} · 미확인 ${num(c.UNCONFIRMED)} · 진행 중 ${num(c.STARTED)} · 실패 ${num(c.FAILED)}`,
          '보고·미확인 건은 게시 완료로 확정하지 않습니다(공식 API 검증만 확정).',
        ],
      };
    }
    case 'project.inspect': {
      const p = (o.project ?? {}) as Obj;
      return {
        title: str(p.name) || step.title,
        lines: [
          `저장된 판정: ${PROJECT_STATUS_LABEL[p.status as ProjectStatus] ?? '없음'}${p.reason ? ` — ${str(p.reason)}` : ''}`,
          `미해결 장애 ${arr(o.openIncidents).length} · 이상 징후 ${arr(o.openAnomalies).length} · 최근 실행 ${arr(o.recentRuns).length}건`,
        ],
      };
    }
    default:
      return {
        title: step.title,
        lines: [
          `${VERIFICATION_LABEL[step.verification]}${step.verificationNote ? ` — ${step.verificationNote}` : ''}`,
        ],
      };
  }
}

/** 7일 불안정도 비교: 순위가 아니라 근거와 함께 위험 수준 묶음으로 보여 준다 */
function instabilitySection(
  steps: SummaryStep[],
): { section: { title: string; lines: string[] }; insights: InsightSuggestion[]; highlight: string | null } | null {
  const ok = (id: string) => steps.find((s) => s.skillId === id && s.status === 'SUCCEEDED')?.output;
  const health = ok('project.health');
  const execs = ok('project.executions');
  if (!health && !execs) return null;
  const anomalies = arr(ok('anomaly.list')?.anomalies);
  const incidents = arr(ok('incident.list')?.incidents);
  const days = num(execs?.days) || 7;
  const rows = new Map<
    number,
    {
      name: string;
      total: number;
      failure: number;
      score: number | null;
      anomalies: number;
      incidents: number;
      severe: boolean;
    }
  >();
  for (const p of arr(execs?.projects))
    rows.set(num(p.projectId), {
      name: str(p.name),
      total: num(p.total),
      failure: num(p.failure),
      score: null,
      anomalies: 0,
      incidents: 0,
      severe: false,
    });
  for (const h of arr(health?.projects)) {
    const r = rows.get(num(h.projectId)) ?? {
      name: str(h.name),
      total: 0,
      failure: 0,
      score: null,
      anomalies: 0,
      incidents: 0,
      severe: false,
    };
    r.score = typeof h.score === 'number' ? h.score : null;
    rows.set(num(h.projectId), r);
  }
  for (const a of anomalies) {
    const r = rows.get(num(a.projectId));
    if (r) r.anomalies++;
  }
  for (const i of incidents) {
    const r = rows.get(num(i.projectId));
    if (r) {
      r.incidents++;
      if (i.severity === 'high' || i.severity === 'critical') r.severe = true;
    }
  }
  const level = (r: {
    total: number;
    failure: number;
    score: number | null;
    anomalies: number;
    incidents: number;
    severe: boolean;
  }) => {
    if (r.total < 3 && r.score === null && r.anomalies === 0 && r.incidents === 0) return '평가 불가';
    if (r.failure >= 3 || r.severe || (r.score !== null && r.score < 60)) return '높음';
    if (r.failure >= 1 || r.anomalies > 0 || r.incidents > 0 || (r.score !== null && r.score < 80)) return '주의';
    return '낮음';
  };
  const groups: Record<string, string[]> = { 높음: [], 주의: [], 낮음: [], '평가 불가': [] };
  const insights: InsightSuggestion[] = [];
  for (const [id, r] of rows) {
    const lv = level(r);
    const ev = `실패 ${r.failure}/${r.total}회 · 미해결 장애 ${r.incidents} · 이상 징후 ${r.anomalies} · 건강 점수 ${r.score === null ? '평가 불가' : r.score}`;
    groups[lv]!.push(`${r.name} — ${ev}`);
    if (r.failure >= 3)
      insights.push({
        projectId: id,
        title: `${r.name}: 최근 ${days}일 실패 ${r.failure}회 반복`,
        content: `최근 ${days}일 동안 실행 ${r.total}회 중 ${r.failure}회 실패했습니다. 원인 분석(장애 상세의 AI 분석)이 필요합니다.`,
        evidence: [ev],
        dedupeKey: `insight:failures:${id}:${days}d`,
      });
  }
  const lines: string[] = [];
  for (const lv of ['높음', '주의', '낮음', '평가 불가']) {
    const g = groups[lv]!;
    if (g.length) lines.push(`[위험 ${lv}] ${g.length}개`, ...g.sort().map((x) => `  ${x}`));
  }
  const high = groups['높음']!;
  return {
    section: {
      title: `최근 ${days}일 불안정도 비교(순위 아님)`,
      lines: lines.length ? lines : ['비교할 데이터가 없습니다.'],
    },
    insights,
    highlight: high.length
      ? `위험 높음 ${high.length}개: ${high.map((x) => x.split(' — ')[0]).join(', ')}`
      : rows.size
        ? '위험 높음으로 분류된 프로젝트가 없습니다.'
        : null,
  };
}

export function buildReport(intent: string, steps: SummaryStep[], unsupported: UnsupportedItemDto[]): TaskReport {
  const sections: { title: string; lines: string[] }[] = [];
  const highlights: string[] = [];
  let insights: InsightSuggestion[] = [];
  if (intent === 'instability') {
    const inst = instabilitySection(steps);
    if (inst) {
      sections.push(inst.section);
      insights = inst.insights;
      if (inst.highlight) highlights.push(inst.highlight);
    }
  }
  for (const s of steps) {
    const sec = sectionFor(s);
    if (sec) sections.push(sec);
  }
  const hq = steps.find((s) => s.skillId === 'hq.status' && s.status === 'SUCCEEDED')?.output;
  if (hq) {
    const c = (hq.counts ?? {}) as Obj;
    highlights.push(
      `정상 ${num(c.NORMAL)} · 실패 ${num(c.FAILED)} · 확인 필요 ${num(c.ATTENTION)} · 확인 불가 ${num(c.UNKNOWN)}`,
    );
  }
  const waiting = steps.filter((s) => s.status === 'WAITING_APPROVAL').length;
  const failed = steps.filter((s) => s.status === 'FAILED').length;
  const pending = steps.filter((s) => s.verification === 'REQUEST_ACCEPTED' || s.verification === 'STARTED').length;
  const unconfirmed = steps.filter((s) => s.verification === 'UNCONFIRMED' || s.verification === 'PARTIAL').length;
  if (waiting) highlights.push(`승인 대기 ${waiting}단계 — 승인 전에는 실행하지 않습니다.`);
  if (pending) highlights.push(`외부 결과 대기 ${pending}단계(요청 수락 ≠ 완료)`);
  if (failed) highlights.push(`실패 ${failed}단계`);
  if (unconfirmed) highlights.push(`일부만 확인/확인 불가 ${unconfirmed}단계`);
  if (unsupported.length) {
    highlights.push(`연결되지 않은 요청 ${unsupported.length}건(실행하지 않음)`);
    sections.push({
      title: '실행하지 않은 요청(미연결·미지원)',
      lines: unsupported.map((u) => `${u.projectName ? `${u.projectName}: ` : ''}${u.label} — ${u.reason}`),
    });
  }
  const done = steps.filter((s) => s.status === 'SUCCEEDED').length;
  return {
    summary: highlights[0] ? `${done}/${steps.length}단계 완료 · ${highlights[0]}` : `${done}/${steps.length}단계 완료`,
    highlights,
    sections,
    insights,
  };
}
