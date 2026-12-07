import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, ListChecks, ShieldCheck } from 'lucide-react';
import {
  AGENT_LIMITS,
  MEMORY_CATEGORY_LABEL,
  type PlanDto,
  type SkillDto,
  type AgentSettingsDto,
  type TaskDto,
} from '@shared/agent';
import { ApiError, errorMessage, get, post } from '@/lib/api';
import { fmtRelative } from '@/lib/format';
import type { ProjectDto } from '@/types/api';
import {
  Badge,
  Button,
  EmptyState,
  ErrorBox,
  Loading,
  MetricStrip,
  Notice,
  PageHeader,
  Panel,
  inputCls,
} from '@/components/ui';
import { CHART, DailyStackChart, Legend, SegmentedBar, Sparkline, dayKey, lastDays } from '@/components/charts';
import { AgentRiskBadge, AgentTabs, ProgressBar, TaskStatusBadge } from '@/components/agent';

interface SkillsResponse {
  settings: AgentSettingsDto;
  skills: SkillDto[];
  examples: string[];
}

export function AgentPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [command, setCommand] = useState('');
  const [projectIds, setProjectIds] = useState<number[]>([]);
  const [showProjects, setShowProjects] = useState(false);
  const meta = useQuery({ queryKey: ['agent', 'skills'], queryFn: () => get<SkillsResponse>('/api/agent/skills') });
  const projects = useQuery({
    queryKey: ['projects'],
    queryFn: () => get<ProjectDto[]>('/api/projects'),
    enabled: showProjects,
  });
  const tasks = useQuery({
    queryKey: ['agent', 'tasks'],
    queryFn: () => get<TaskDto[]>('/api/agent/tasks?limit=100'),
    refetchInterval: (q) =>
      q.state.data?.some((t) => ['QUEUED', 'RUNNING', 'VERIFYING'].includes(t.status)) ? 15_000 : false,
  });

  const body = () => ({ command: command.trim(), projectIds: projectIds.length ? projectIds : undefined });
  const planM = useMutation({ mutationFn: () => post<PlanDto>('/api/agent/plan', body()) });
  const createM = useMutation({
    mutationFn: (plan: PlanDto) => post<TaskDto>('/api/agent/tasks', { ...body(), planHash: plan.planHash }),
    onSuccess: (t) => {
      void qc.invalidateQueries({ queryKey: ['agent', 'tasks'] });
      void navigate(`/agent/tasks/${t.id}`);
    },
    onError: (err) => {
      // 계획이 바뀌었으면 새 계획을 다시 보여 준다(옛 계획으로 실행하지 않음)
      if (err instanceof ApiError && err.code === 'PLAN_CHANGED') planM.mutate();
    },
  });
  const plan = planM.data;
  const stale = plan && plan.command !== command.trim();
  const stats = taskStats(tasks.data ?? []);

  return (
    <>
      <PageHeader
        title="AI Agent"
        description="자연어 명령을 등록된 Skill 실행 계획으로 바꿉니다. 읽기 전용 작업은 바로 실행하고, 외부에 영향을 주는 작업은 승인한 뒤에만 실행합니다. 유료 AI API는 쓰지 않습니다."
      />
      <AgentTabs />
      {meta.data && !meta.data.settings.enabled && (
        <div className="mb-3">
          <Notice tone="warn">
            Agent 기능이 꺼져 있습니다. 계획은 볼 수 있지만 실행하지 않습니다.{' '}
            <Link to="/agent/skills" className="underline">
              Skill·설정
            </Link>
            에서 켤 수 있습니다.
          </Notice>
        </div>
      )}

      {tasks.data && tasks.data.length > 0 && (
        <MetricStrip
          className="mb-4"
          items={[
            {
              label: '최근 14일 작업',
              value: stats.recent,
              sub: `전체 ${tasks.data.length}건 기준`,
              chart: (
                <Sparkline
                  values={stats.daily.map((d) => d.total)}
                  label="최근 14일 일별 Agent 작업 수"
                  width={84}
                  height={26}
                />
              ),
            },
            {
              label: '완료율',
              value: stats.rate === null ? '-' : `${stats.rate}%`,
              sub: `완료 ${stats.succeeded} · 부분 ${stats.partial} · 실패 ${stats.failed}`,
            },
            {
              label: '승인 대기',
              value: stats.waiting,
              sub: '승인 전에는 실행하지 않음',
              tone: stats.waiting ? 'warn' : undefined,
            },
            { label: '결과 확인 중', value: stats.verifying, sub: '요청 수락 ≠ 완료' },
          ]}
        />
      )}

      <Panel title="명령">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (command.trim().length >= 2) planM.mutate();
          }}
        >
          <label htmlFor="agent-command" className="sr-only">
            Agent 명령
          </label>
          <textarea
            id="agent-command"
            className={`${inputCls} min-h-20 resize-y`}
            placeholder="예: 오늘 전체 프로젝트 상태를 확인해 줘"
            maxLength={AGENT_LIMITS.commandMaxLength}
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                if (command.trim().length >= 2) planM.mutate();
              }
            }}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              className="text-xs text-ink-soft underline-offset-2 hover:underline"
              onClick={() => setShowProjects((v) => !v)}
            >
              {projectIds.length
                ? `대상 프로젝트 ${projectIds.length}개 선택됨`
                : '대상 프로젝트 직접 선택(선택 안 하면 명령에서 찾음)'}
            </button>
            <div className="flex items-center gap-2">
              <span className="text-xs text-ink-mute tabular-nums">
                {command.length}/{AGENT_LIMITS.commandMaxLength}
              </span>
              <Button type="submit" variant="primary" loading={planM.isPending} disabled={command.trim().length < 2}>
                <ListChecks className="size-4" aria-hidden />
                계획 만들기
              </Button>
            </div>
          </div>
          {showProjects && (
            <fieldset className="rounded-md border border-line p-3">
              <legend className="px-1 text-xs text-ink-soft">대상 프로젝트</legend>
              {projects.isLoading && <Loading rows={2} />}
              {projects.error && <ErrorBox message={errorMessage(projects.error)} />}
              <div className="grid gap-1.5 sm:grid-cols-2">
                {projects.data?.map((p) => (
                  <label key={p.id} className="flex min-w-0 items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={projectIds.includes(p.id)}
                      onChange={(e) =>
                        setProjectIds((ids) => (e.target.checked ? [...ids, p.id] : ids.filter((x) => x !== p.id)))
                      }
                    />
                    <span className="truncate">{p.name}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          {meta.data && (
            <div className="flex flex-wrap gap-1.5" aria-label="명령 예시">
              {meta.data.examples.map((ex) => (
                <button
                  key={ex}
                  type="button"
                  onClick={() => setCommand(ex)}
                  className="rounded-full border border-line px-2.5 py-1 text-xs text-ink-soft hover:bg-sunken hover:text-ink"
                >
                  {ex}
                </button>
              ))}
            </div>
          )}
        </form>
      </Panel>

      {planM.error && (
        <div className="mt-3">
          <ErrorBox message={errorMessage(planM.error)} />
        </div>
      )}
      {plan && (
        <PlanPreview
          plan={plan}
          stale={!!stale}
          creating={createM.isPending}
          error={createM.error}
          onRun={() => createM.mutate(plan)}
        />
      )}

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Panel title="최근 작업" className="min-w-0 lg:col-span-2">
          {tasks.isLoading && <Loading />}
          {tasks.error && <ErrorBox message={errorMessage(tasks.error)} onRetry={() => void tasks.refetch()} />}
          {tasks.data && tasks.data.length === 0 && (
            <EmptyState title="아직 Agent 작업이 없습니다.">위에서 명령을 입력해 계획을 만들어 보세요.</EmptyState>
          )}
          <ul className="divide-y divide-line">
            {tasks.data?.slice(0, 15).map((t) => (
              <li key={t.id}>
                <Link
                  to={`/agent/tasks/${t.id}`}
                  className="-mx-2 grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1.5 rounded-md px-2 py-3 hover:bg-sunken/60"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-ink">{t.command}</span>
                    <span className="block truncate text-xs text-ink-mute">{t.summary || t.intentLabel}</span>
                  </span>
                  <TaskStatusBadge status={t.status} />
                  <span className="col-span-2 flex items-center justify-between gap-3">
                    <ProgressBar done={t.progress.done} total={t.progress.total} />
                    <span className="text-xs text-ink-mute">{fmtRelative(t.createdAt)}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
        <div className="space-y-4">
          <Panel title="최근 14일 작업">
            <DailyStackChart
              data={stats.daily}
              series={OUTCOME_SERIES}
              label="최근 14일 일별 Agent 작업 결과"
              height={150}
            />
            <div className="mt-3">
              <Legend items={OUTCOME_SERIES.map((x) => ({ label: x.label, color: x.color }))} />
            </div>
          </Panel>
          <Panel title="결과 분포">
            <SegmentedBar
              label="Agent 작업 결과 분포"
              height={8}
              parts={OUTCOME_SERIES.map((x) => ({
                key: x.key,
                label: x.label,
                value: stats.totals[x.key] ?? 0,
                color: x.color,
              }))}
            />
            <div className="mt-3">
              <Legend
                items={OUTCOME_SERIES.map((x) => ({ label: x.label, color: x.color, value: stats.totals[x.key] ?? 0 }))}
              />
            </div>
            <p className="mt-3 text-xs text-ink-mute">
              부분 완료는 미연결 Skill·거절·확인 불가 단계가 섞인 작업입니다.
            </p>
          </Panel>
        </div>
      </div>
    </>
  );
}

function PlanPreview({
  plan,
  stale,
  creating,
  error,
  onRun,
}: {
  plan: PlanDto;
  stale: boolean;
  creating: boolean;
  error: unknown;
  onRun: () => void;
}) {
  const approvals = plan.steps.filter((s) => s.approval === 'required');
  return (
    <Panel
      className="mt-4"
      title="실행 계획 미리보기"
      actions={
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone="neutral">{plan.intentLabel}</Badge>
          <AgentRiskBadge risk={plan.risk} />
          {plan.readOnly ? (
            <Badge tone="ok">읽기 전용</Badge>
          ) : (
            <Badge tone="warn">승인 필요 {plan.approvalSteps}단계</Badge>
          )}
        </div>
      }
    >
      <p className="text-sm text-ink">{plan.summary}</p>
      <p className="mt-1 text-xs text-ink-mute">
        해석 신뢰도 {Math.round(plan.confidence * 100)}% · 해석기{' '}
        {plan.provider === 'deterministic' ? '규칙 기반(무료)' : plan.provider}
        {plan.projects.length > 0 && <> · 대상 {plan.projects.map((p) => p.name).join(', ')}</>}
      </p>

      {stale && (
        <div className="mt-3">
          <Notice tone="warn">명령이 바뀌었습니다. 계획을 다시 만든 뒤 실행하세요.</Notice>
        </div>
      )}
      {plan.blockedReason && (
        <div className="mt-3">
          <Notice tone="warn">{plan.blockedReason}</Notice>
        </div>
      )}
      {plan.duplicateTaskId && (
        <div className="mt-3">
          <Notice tone="warn">
            같은 작업이 이미 진행 중입니다.{' '}
            <Link className="underline" to={`/agent/tasks/${plan.duplicateTaskId}`}>
              진행 중인 작업 보기
            </Link>
          </Notice>
        </div>
      )}
      {plan.suggestions.length > 0 && (
        <ul className="mt-2 list-disc pl-5 text-xs text-ink-soft">
          {plan.suggestions.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
      )}

      {plan.steps.length > 0 && (
        <ol className="mt-4 space-y-2">
          {plan.steps.map((s) => (
            <li key={s.order} className="rounded-md border border-line px-3 py-2">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-xs text-ink-mute tabular-nums">{s.order}</span>
                <span className="min-w-0 flex-1 text-sm font-medium break-words">{s.title}</span>
                <AgentRiskBadge risk={s.risk} short />
                {s.approval === 'required' ? (
                  <Badge tone="warn">승인 후 실행</Badge>
                ) : (
                  <Badge tone="ok">바로 실행</Badge>
                )}
              </div>
              <p className="mt-1 text-xs text-ink-mute">
                {s.skillName} <code className="text-ink-soft">{s.skillId}</code>
                {s.projectName && <> · {s.projectName}</>}
              </p>
            </li>
          ))}
        </ol>
      )}

      {plan.unsupported.length > 0 && (
        <div className="mt-4">
          <h3 className="text-xs font-semibold text-ink-soft">실행하지 않는 요청(미연결·미지원)</h3>
          <ul className="mt-1.5 space-y-1.5">
            {plan.unsupported.map((u, i) => (
              <li
                key={`${u.capability}-${u.projectId ?? 'all'}-${i}`}
                className="rounded-md bg-sunken px-3 py-2 text-xs"
              >
                <span className="font-medium text-ink">{u.label}</span>
                {u.projectName && <span className="text-ink-soft"> · {u.projectName}</span>}
                <p className="mt-0.5 text-ink-mute">{u.reason}</p>
              </li>
            ))}
          </ul>
        </div>
      )}

      {plan.memories.length > 0 && (
        <div className="mt-4">
          <h3 className="text-xs font-semibold text-ink-soft">참고한 프로젝트 기억(권한·정책은 바꾸지 않음)</h3>
          <ul className="mt-1.5 flex flex-wrap gap-1.5">
            {plan.memories.map((m) => (
              <li key={m.id}>
                <Badge tone="neutral" title={MEMORY_CATEGORY_LABEL[m.category]}>
                  {m.title}
                </Badge>
              </li>
            ))}
          </ul>
        </div>
      )}

      {error != null && (
        <div className="mt-3">
          <ErrorBox message={errorMessage(error)} />
        </div>
      )}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
        <p className="flex items-center gap-1.5 text-xs text-ink-mute">
          <ShieldCheck className="size-3.5" aria-hidden />
          {approvals.length
            ? `읽기 단계는 바로 실행하고, ${approvals.length}개 단계는 작업 화면에서 승인해야 실행합니다.`
            : '모든 단계가 승인 없이 실행됩니다.'}
        </p>
        <Button
          variant="primary"
          onClick={onRun}
          loading={creating}
          disabled={!plan.executable || stale || !!plan.duplicateTaskId}
        >
          {approvals.length ? '작업 만들기' : '실행'}
          <ArrowRight className="size-4" aria-hidden />
        </Button>
      </div>
    </Panel>
  );
}

const OUTCOME_SERIES = [
  { key: 'ok', label: '완료', color: CHART.good },
  { key: 'partial', label: '부분', color: CHART.warning },
  { key: 'fail', label: '실패·취소', color: CHART.critical },
  { key: 'open', label: '진행·대기', color: CHART.neutral },
];

function outcomeOf(t: TaskDto): string {
  if (t.status === 'SUCCEEDED') return 'ok';
  if (t.status === 'PARTIAL') return 'partial';
  if (t.status === 'FAILED' || t.status === 'CANCELLED' || t.status === 'EXPIRED') return 'fail';
  return 'open';
}

/** 최근 작업 목록에서 화면용 지표를 만든다(서버 쿼리 추가 없음) */
function taskStats(tasks: TaskDto[]) {
  const days = lastDays(14);
  const daily = days.map((date) => ({ date, ok: 0, partial: 0, fail: 0, open: 0, total: 0 }));
  const byDay = new Map(daily.map((d) => [d.date, d]));
  const totals: Record<string, number> = { ok: 0, partial: 0, fail: 0, open: 0 };
  for (const t of tasks) {
    const o = outcomeOf(t);
    totals[o] = (totals[o] ?? 0) + 1;
    const d = byDay.get(dayKey(t.createdAt));
    if (d) {
      d[o as 'ok' | 'partial' | 'fail' | 'open']++;
      d.total++;
    }
  }
  const done = totals.ok! + totals.partial! + totals.fail!;
  return {
    daily,
    totals,
    recent: daily.reduce((s, d) => s + d.total, 0),
    succeeded: totals.ok!,
    partial: totals.partial!,
    failed: totals.fail!,
    rate: done ? Math.round((totals.ok! / done) * 100) : null,
    waiting: tasks.filter((t) => t.status === 'WAITING_APPROVAL').length,
    verifying: tasks.filter((t) => t.status === 'VERIFYING').length,
  };
}
