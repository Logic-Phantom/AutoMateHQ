import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, BookMarked, ChevronDown, CornerDownLeft, History, ListChecks, PanelRightClose, PanelRightOpen, Plus, RotateCcw, ShieldCheck, Sparkles, Target, X } from 'lucide-react';
import {
  AGENT_LIMITS,
  AGENT_RISK_LABEL,
  AGENT_RISK_LEVELS,
  MEMORY_CATEGORY_LABEL,
  TASK_STATUS_LABEL,
  type AgentRisk,
  type PlanDto,
  type PlanStepDto,
  type SkillDto,
  type AgentSettingsDto,
  type TaskDto,
  type TaskStatus,
} from '@shared/agent';
import { ApiError, errorMessage, get, post } from '@/lib/api';
import { fmtRelative } from '@/lib/format';
import { fuzzyScore, pushRecentCommand, readRecentCommands } from '@/lib/hooks';
import type { ProjectDto } from '@/types/api';
import { Badge, Button, EmptyState, ErrorBox, Kbd, Loading, Notice, Panel, Segmented, StatusDot, cx, inputCls } from '@/components/ui';
import { CHART, DailyStackChart, Legend, SegmentedBar, dayKey, lastDays } from '@/components/charts';
import { AgentRiskBadge, ProgressBar, TaskStatusBadge } from '@/components/agent';

interface SkillsResponse {
  settings: AgentSettingsDto;
  skills: SkillDto[];
  examples: string[];
}

const ACTIVE: TaskStatus[] = ['QUEUED', 'RUNNING', 'VERIFYING'];

export function AgentPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [command, setCommand] = useState(() => params.get('cmd') ?? '');
  const [projectIds, setProjectIds] = useState<number[]>([]);
  const [showProjects, setShowProjects] = useState(false);
  const [contextOpen, setContextOpen] = useState(true);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const meta = useQuery({ queryKey: ['agent', 'skills'], queryFn: () => get<SkillsResponse>('/api/agent/skills') });
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => get<ProjectDto[]>('/api/projects'), enabled: showProjects || projectIds.length > 0 });
  const tasks = useQuery({
    queryKey: ['agent', 'tasks'],
    queryFn: () => get<TaskDto[]>('/api/agent/tasks?limit=100'),
    refetchInterval: (q) => (q.state.data?.some((t) => ACTIVE.includes(t.status)) ? 15_000 : false),
  });

  // 커맨드 팔레트에서 넘어온 명령·포커스 요청
  useEffect(() => {
    const cmd = params.get('cmd');
    if (cmd) setCommand(cmd);
    if (cmd || params.get('focus')) {
      inputRef.current?.focus();
      setParams({}, { replace: true });
    }
  }, [params, setParams]);

  const body = () => ({ command: command.trim(), projectIds: projectIds.length ? projectIds : undefined });
  const planM = useMutation({
    mutationFn: () => post<PlanDto>('/api/agent/plan', body()),
    onMutate: () => pushRecentCommand(command),
  });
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
  const stale = !!plan && plan.command !== command.trim();
  const all = tasks.data ?? [];
  const running = all.filter((t) => ACTIVE.includes(t.status)).length;
  const waiting = all.filter((t) => t.status === 'WAITING_APPROVAL').length;
  const submit = () => {
    if (command.trim().length >= 2 && !planM.isPending) planM.mutate();
  };
  const reset = () => {
    setCommand('');
    setProjectIds([]);
    planM.reset();
    createM.reset();
    inputRef.current?.focus();
  };
  const enabled = meta.data?.settings.enabled ?? true;

  return (
    <>
      {/* 작업 공간 머리: 에이전트 상태 · 최근 작업 · 진행 · 승인 대기 · 기록 · 새 작업 */}
      <div className="mb-8 flex flex-wrap items-end justify-between gap-x-6 gap-y-4 border-b border-line pb-6">
        <div className="min-w-0">
          <p className="eyebrow mb-3">AI 에이전트 / 명령·작업</p>
          <h1 className="text-title font-semibold">
            AI 에이전트 <span className="text-headline">작업 공간</span>
          </h1>
          <p className="mt-2.5 max-w-2xl text-[15px] leading-relaxed text-ink-mute">
            자연어 명령을 등록된 스킬의 실행 계획으로 바꿉니다. 읽기 작업은 바로 실행하고, 외부에 영향을 주는 단계는 승인한 뒤에만 실행합니다. 유료 AI API는 쓰지 않습니다.
          </p>
          <ul className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-sm" aria-label="에이전트 상태">
            <li className="flex items-center gap-2">
              <StatusDot tone={enabled ? 'ok' : 'neutral'} pulse={enabled} />
              <span className="text-ink-soft">{enabled ? '에이전트 켜짐' : '에이전트 꺼짐'}</span>
            </li>
            <li className="text-ink-mute">
              진행 중 <span className="tabular font-semibold text-ink">{running}</span>
            </li>
            <li className="text-ink-mute">
              승인 대기 <span className={cx('tabular font-semibold', waiting ? 'text-warn-ink' : 'text-ink')}>{waiting}</span>
            </li>
            <li className="text-ink-mute">
              최근 작업 <span className="tabular font-semibold text-ink">{all.length}</span>
            </li>
          </ul>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" onClick={() => document.getElementById('history')?.scrollIntoView({ behavior: 'smooth' })}>
            <History className="size-3.5" aria-hidden /> 작업 기록
          </Button>
          <Button variant="ghost" onClick={() => setContextOpen((v) => !v)} aria-pressed={contextOpen} className="max-lg:hidden">
            {contextOpen ? <PanelRightClose className="size-3.5" aria-hidden /> : <PanelRightOpen className="size-3.5" aria-hidden />}
            {contextOpen ? '컨텍스트 접기' : '컨텍스트 펼치기'}
          </Button>
          <Button variant="primary" onClick={reset}>
            <Plus className="size-3.5" aria-hidden /> 새 작업
          </Button>
        </div>
      </div>

      {meta.data && !enabled && (
        <div className="mb-4">
          <Notice tone="warn">
            에이전트 기능이 꺼져 있습니다. 계획은 볼 수 있지만 실행하지 않습니다.{' '}
            <Link to="/agent/skills" className="underline">
              스킬·설정
            </Link>
            에서 켤 수 있습니다.
          </Notice>
        </div>
      )}

      <div className={cx('grid gap-6', contextOpen && 'lg:grid-cols-[minmax(0,1fr)_340px]')}>
        <div className="min-w-0 space-y-6">
          <CommandConsole
            inputRef={inputRef}
            command={command}
            setCommand={setCommand}
            onSubmit={submit}
            pending={planM.isPending}
            examples={meta.data?.examples ?? []}
            projectIds={projectIds}
            setProjectIds={setProjectIds}
            projects={projects.data}
            projectsLoading={projects.isLoading}
            showProjects={showProjects}
            setShowProjects={setShowProjects}
          />

          {planM.isPending && <Planning command={command} />}
          {planM.error && <ErrorBox message={errorMessage(planM.error)} />}
          {plan && !planM.isPending && (
            <PlanConversation
              plan={plan}
              stale={stale}
              creating={createM.isPending}
              error={createM.error}
              skills={meta.data?.skills ?? []}
              onRun={() => createM.mutate(plan)}
              onRewrite={() => inputRef.current?.focus()}
              onReplan={() => planM.mutate()}
            />
          )}
          {!plan && !planM.isPending && <IdleHint examples={meta.data?.examples ?? []} onPick={(e) => setCommand(e)} />}
        </div>
        {contextOpen && <ContextPanel plan={plan} skills={meta.data?.skills ?? []} projectIds={projectIds} projects={projects.data} />}
      </div>

      <TaskHistory tasks={tasks.data} loading={tasks.isLoading} error={tasks.error} onRetry={() => void tasks.refetch()} />
    </>
  );
}

// ---------------------------------------------------------------------------
// 명령 입력: 입력 중 추천·최근 명령, Ctrl/⌘+Enter 제출, 대상 프로젝트 선택
// ---------------------------------------------------------------------------
function CommandConsole({
  inputRef,
  command,
  setCommand,
  onSubmit,
  pending,
  examples,
  projectIds,
  setProjectIds,
  projects,
  projectsLoading,
  showProjects,
  setShowProjects,
}: {
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  command: string;
  setCommand: (v: string) => void;
  onSubmit: () => void;
  pending: boolean;
  examples: string[];
  projectIds: number[];
  setProjectIds: (fn: (ids: number[]) => number[]) => void;
  projects: ProjectDto[] | undefined;
  projectsLoading: boolean;
  showProjects: boolean;
  setShowProjects: (fn: (v: boolean) => boolean) => void;
}) {
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(-1);
  const recent = useMemo(() => readRecentCommands(), [pending]); // eslint-disable-line react-hooks/exhaustive-deps
  const suggestions = useMemo(() => {
    const pool = [...recent.map((c) => ({ text: c, kind: '최근' as const })), ...examples.filter((e) => !recent.includes(e)).map((e) => ({ text: e, kind: '추천' as const }))];
    const q = command.trim();
    if (!q) return pool.slice(0, 6);
    return pool
      .map((p) => ({ ...p, s: fuzzyScore(q, p.text) }))
      .filter((p) => p.s > 0 && p.text !== q)
      .sort((a, b) => b.s - a.s)
      .slice(0, 6);
  }, [command, examples, recent]);
  const open = focused && suggestions.length > 0;
  const selectedNames = (projects ?? []).filter((p) => projectIds.includes(p.id));

  return (
    <section className="card spotlight" aria-label="명령 입력">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
      >
        <div className="relative">
          <span aria-hidden className="pointer-events-none absolute top-[18px] left-5 font-mono text-lg text-brand">
            ›
          </span>
          <label htmlFor="agent-command" className="sr-only">
            Agent 명령
          </label>
          <textarea
            ref={inputRef}
            id="agent-command"
            role="combobox"
            aria-expanded={open}
            aria-controls="agent-suggest"
            aria-autocomplete="list"
            className="block min-h-28 w-full resize-none rounded-t-xl bg-transparent py-4 pr-5 pl-11 text-[17px] leading-relaxed placeholder:text-ink-faint focus:outline-none"
            placeholder="무엇을 점검할까요? 예: 실패한 배포 원인을 분석해 줘"
            maxLength={AGENT_LIMITS.commandMaxLength}
            value={command}
            onFocus={() => setFocused(true)}
            onBlur={() => window.setTimeout(() => setFocused(false), 120)}
            onChange={(e) => {
              setCommand(e.target.value);
              setActive(-1);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                onSubmit();
              } else if (open && e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((a) => Math.min(suggestions.length - 1, a + 1));
              } else if (open && e.key === 'ArrowUp' && active >= 0) {
                e.preventDefault();
                setActive((a) => a - 1);
              } else if (open && e.key === 'Tab' && active >= 0) {
                e.preventDefault();
                setCommand(suggestions[active]!.text);
              } else if (open && e.key === 'Enter' && active >= 0) {
                e.preventDefault();
                setCommand(suggestions[active]!.text);
                setActive(-1);
              } else if (e.key === 'Escape') {
                setFocused(false);
              }
            }}
          />
          {open && (
            <ul id="agent-suggest" role="listbox" aria-label="추천 명령" className="animate-pop absolute inset-x-3 top-[calc(100%-8px)] z-20 rounded-lg border border-line bg-surface p-1.5 shadow-pop">
              {suggestions.map((s, i) => (
                <li
                  key={`${s.kind}-${s.text}`}
                  role="option"
                  aria-selected={i === active}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    setCommand(s.text);
                    setActive(-1);
                  }}
                  onMouseMove={() => setActive(i)}
                  className={cx('flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-sm', i === active ? 'bg-sunken text-ink' : 'text-ink-soft')}
                >
                  <span className="eyebrow w-8 shrink-0">{s.kind}</span>
                  <span className="truncate">{s.text}</span>
                  {i === active && <CornerDownLeft className="ml-auto size-3.5 text-ink-mute" aria-hidden />}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <button
              type="button"
              aria-expanded={showProjects}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-line px-2.5 text-xs text-ink-soft hover:border-line-strong hover:text-ink"
              onClick={() => setShowProjects((v) => !v)}
            >
              <Target className="size-3.5" aria-hidden />
              {projectIds.length ? `대상 프로젝트 ${projectIds.length}개 선택됨` : '대상 프로젝트 직접 선택(선택 안 하면 명령에서 찾음)'}
            </button>
            {selectedNames.map((p) => (
              <span key={p.id} className="inline-flex h-7 items-center gap-1 rounded-md bg-brand-soft pr-1 pl-2.5 text-xs text-brand-ink">
                {p.name}
                <button type="button" aria-label={`${p.name} 선택 해제`} onClick={() => setProjectIds((ids) => ids.filter((x) => x !== p.id))} className="rounded p-0.5 hover:bg-brand/10">
                  <X className="size-3" aria-hidden />
                </button>
              </span>
            ))}
          </div>
          <div className="flex items-center gap-3">
            <span className="tabular hidden text-xs text-ink-mute sm:inline">
              {command.length}/{AGENT_LIMITS.commandMaxLength}
            </span>
            <span className="hidden items-center gap-1 text-xs text-ink-mute md:flex">
              <Kbd>Ctrl</Kbd>
              <Kbd>Enter</Kbd>
            </span>
            <Button type="submit" variant="brand" loading={pending} disabled={command.trim().length < 2}>
              <ListChecks className="size-4" aria-hidden />
              계획 만들기
            </Button>
          </div>
        </div>
        {showProjects && (
          <fieldset className="animate-enter border-t border-line px-4 py-3">
            <legend className="sr-only">대상 프로젝트</legend>
            {projectsLoading && <Loading rows={2} />}
            <div className="flex flex-wrap gap-1.5">
              {projects?.map((p) => {
                const on = projectIds.includes(p.id);
                return (
                  <label key={p.id} className={cx('inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs transition-colors', on ? 'border-brand bg-brand-soft text-brand-ink' : 'border-line text-ink-soft hover:border-line-strong')}>
                    <input type="checkbox" className="sr-only" checked={on} onChange={(e) => setProjectIds((ids) => (e.target.checked ? [...ids, p.id] : ids.filter((x) => x !== p.id)))} />
                    {on && <span aria-hidden>✓</span>}
                    {p.name}
                  </label>
                );
              })}
            </div>
          </fieldset>
        )}
      </form>
      {examples.length > 0 && (
        <div className="flex flex-wrap gap-1.5 border-t border-line bg-raised px-4 py-3" aria-label="명령 예시">
          <span className="eyebrow mr-1 self-center">추천</span>
          {examples.map((ex) => (
            <button
              key={ex}
              type="button"
              onClick={() => {
                setCommand(ex);
                inputRef.current?.focus();
              }}
              className="rounded-full border border-line bg-surface px-3 py-1 text-xs text-ink-soft transition-colors hover:border-brand/40 hover:text-ink"
            >
              {ex}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function IdleHint({ examples, onPick }: { examples: string[]; onPick: (e: string) => void }) {
  const flow = ['명령 해석', '서버에서 계획 생성', '위험 등급 판정', '필요한 단계만 승인', '실행', '기존 기록으로 검증'];
  return (
    <section className="rounded-xl border border-dashed border-line px-6 py-8">
      <p className="eyebrow">작동 방식</p>
      <ol className="mt-4 flex flex-wrap items-center gap-2 text-sm">
        {flow.map((f, i) => (
          <li key={f} className="flex items-center gap-2">
            <span className="flex items-center gap-2 rounded-md bg-sunken px-2.5 py-1.5 text-ink-soft">
              <span className="tabular eyebrow">{String(i + 1).padStart(2, '0')}</span>
              {f}
            </span>
            {i < flow.length - 1 && <ArrowRight className="size-3.5 text-ink-faint" aria-hidden />}
          </li>
        ))}
      </ol>
      <p className="mt-5 text-sm text-ink-mute">
        계획은 서버의 규칙 기반 해석기가 만들고 해시(planHash)로 고정합니다. 화면은 계획을 보여 주고 승인만 받을 뿐, 단계를 임의로 만들지 않습니다.
        {examples[0] && (
          <>
            {' '}
            처음이라면{' '}
            <button type="button" className="text-brand-ink underline-offset-2 hover:underline" onClick={() => onPick(examples[0]!)}>
              ‘{examples[0]}’
            </button>
            로 시작해 보세요.
          </>
        )}
      </p>
    </section>
  );
}

/** 계획 생성 중(서버 응답 대기). 진행률을 꾸며내지 않고 '처리 중'만 표시한다. */
function Planning({ command }: { command: string }) {
  return (
    <section aria-live="polite" className="space-y-3">
      <UserBubble text={command} />
      <div className="card p-6">
        <p className="flex items-center gap-2 text-sm text-ink-soft">
          <Sparkles className="size-4 text-brand" aria-hidden /> 명령을 해석하고 실행 계획을 만드는 중…
        </p>
        <div className="scan-bar mt-3 h-1 rounded-full bg-sunken" />
      </div>
    </section>
  );
}

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <p className="animate-enter max-w-[85%] rounded-xl rounded-br-sm bg-ink px-4 py-2.5 text-sm text-canvas">{text}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 실행 계획: 대화처럼 '요청 → 해석 → 단계 → 선택지' 순서로 펼친다(모두 서버가 만든 실제 계획)
// ---------------------------------------------------------------------------
function PlanConversation({
  plan,
  stale,
  creating,
  error,
  skills,
  onRun,
  onRewrite,
  onReplan,
}: {
  plan: PlanDto;
  stale: boolean;
  creating: boolean;
  error: unknown;
  skills: SkillDto[];
  onRun: () => void;
  onRewrite: () => void;
  onReplan: () => void;
}) {
  const approvals = plan.steps.filter((s) => s.approval === 'required');
  const skillMap = new Map(skills.map((s) => [s.id, s]));
  return (
    <section className="stagger space-y-3" aria-labelledby="plan-heading">
      <UserBubble text={plan.command} />

      {/* 해석 결과 */}
      <div className="card p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="eyebrow flex items-center gap-1.5">
            <Sparkles className="size-3.5 text-brand" aria-hidden /> 작업 분석
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone="neutral">{plan.intentLabel}</Badge>
            <AgentRiskBadge risk={plan.risk} />
            {plan.readOnly ? <Badge tone="ok">읽기 전용</Badge> : <Badge tone="warn">승인 필요 {plan.approvalSteps}단계</Badge>}
          </div>
        </div>
        <p className="mt-3 text-[15px] leading-relaxed text-ink">{plan.summary}</p>
        <dl className="mt-4 grid gap-3 text-xs sm:grid-cols-3">
          <div>
            <dt className="text-ink-mute">해석 신뢰도</dt>
            <dd className="mt-1 flex items-center gap-2">
              <span className="h-1.5 w-20 overflow-hidden rounded-full bg-sunken">
                <span className="block h-full rounded-full bg-brand" style={{ width: `${Math.round(plan.confidence * 100)}%` }} />
              </span>
              <span className="tabular font-medium text-ink">{Math.round(plan.confidence * 100)}%</span>
            </dd>
          </div>
          <div>
            <dt className="text-ink-mute">해석기</dt>
            <dd className="mt-1 font-medium text-ink">{plan.provider === 'deterministic' ? '규칙 기반(무료)' : plan.provider}</dd>
          </div>
          <div>
            <dt className="text-ink-mute">대상</dt>
            <dd className="mt-1 truncate font-medium text-ink">{plan.projects.length ? plan.projects.map((p) => p.name).join(', ') : '전체'}</dd>
          </div>
        </dl>
        {stale && (
          <div className="mt-3">
            <Notice tone="warn">
              명령이 바뀌었습니다. 계획을 다시 만든 뒤 실행하세요.{' '}
              <button type="button" className="underline" onClick={onReplan}>
                지금 다시 만들기
              </button>
            </Notice>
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
          <ul className="mt-3 list-disc pl-5 text-xs text-ink-soft">
            {plan.suggestions.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        )}
      </div>

      {/* 실행 계획 */}
      <div className="card p-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="plan-heading" className="text-sm font-semibold">
            실행 계획 미리보기
          </h2>
          <span className="eyebrow">
            {plan.steps.length}단계 · planHash {plan.planHash.slice(0, 10)}…
          </span>
        </div>
        {plan.steps.length > 0 ? (
          <ol className="mt-4">
            {plan.steps.map((s, i) => (
              <PlanStep key={s.order} step={s} skill={skillMap.get(s.skillId)} last={i === plan.steps.length - 1} />
            ))}
          </ol>
        ) : (
          <p className="mt-3 text-sm text-ink-mute">실행할 단계가 없습니다.</p>
        )}

        {plan.unsupported.length > 0 && (
          <div className="mt-5">
            <h3 className="text-xs font-semibold text-ink-soft">실행하지 않는 요청(미연결·미지원)</h3>
            <ul className="mt-2 space-y-1.5">
              {plan.unsupported.map((u, i) => (
                <li key={`${u.capability}-${u.projectId ?? 'all'}-${i}`} className="rounded-md border border-dashed border-line px-3 py-2 text-xs">
                  <span className="font-medium text-ink">{u.label}</span>
                  {u.projectName && <span className="text-ink-soft"> · {u.projectName}</span>}
                  <p className="mt-0.5 text-ink-mute">{u.reason}</p>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* 선택지 */}
      <div className="card p-6">
        <p className="flex items-center gap-1.5 text-xs text-ink-mute">
          <ShieldCheck className="size-3.5" aria-hidden />
          {approvals.length ? `읽기 단계는 바로 실행하고, ${approvals.length}개 단계는 작업 화면에서 승인해야 실행합니다.` : '모든 단계가 승인 없이 실행됩니다.'}
        </p>
        {error != null && (
          <div className="mt-3">
            <ErrorBox message={errorMessage(error)} />
          </div>
        )}
        <div className="mt-4 grid gap-2 sm:grid-cols-[1fr_auto_auto]">
          <Button variant={approvals.length ? 'primary' : 'brand'} className="h-10 justify-between px-4" onClick={onRun} loading={creating} disabled={!plan.executable || stale || !!plan.duplicateTaskId}>
            <span>{approvals.length ? '작업 만들기' : '실행'}</span>
            <span className="flex items-center gap-1 text-xs opacity-75">
              {approvals.length ? '승인 단계에서 멈춤' : '바로 실행'} <ArrowRight className="size-4" aria-hidden />
            </span>
          </Button>
          <Button className="h-10" onClick={onRewrite}>
            명령 고치기
          </Button>
          <Button variant="ghost" className="h-10" onClick={onReplan}>
            <RotateCcw className="size-3.5" aria-hidden /> 다시 계획
          </Button>
        </div>
      </div>
    </section>
  );
}

function PlanStep({ step: s, skill, last }: { step: PlanStepDto; skill: SkillDto | undefined; last: boolean }) {
  const [open, setOpen] = useState(false);
  const blocked = s.approval === 'blocked';
  return (
    <li className={cx('relative pl-9', !last && 'pb-4')}>
      {!last && <span aria-hidden className="absolute top-7 bottom-0 left-[13px] w-px bg-line" />}
      <span aria-hidden className={cx('tabular absolute top-0.5 left-0 flex size-[27px] items-center justify-center rounded-full border text-[11px] font-semibold', s.approval === 'required' ? 'border-warn bg-warn-soft text-warn-ink' : blocked ? 'border-fail bg-fail-soft text-fail-ink' : 'border-line bg-surface text-ink-soft')}>
        {s.order}
      </span>
      <button type="button" aria-expanded={open} aria-label={`단계 ${s.order} 상세: ${s.title}`} onClick={() => setOpen((v) => !v)} className="group flex w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-md py-1 text-left">
        <span className="min-w-0 flex-1 basis-48 text-sm font-medium break-words group-hover:underline">{s.title}</span>
        <AgentRiskBadge risk={s.risk} short />
        {s.approval === 'required' ? <Badge tone="warn">승인 후 실행</Badge> : blocked ? <Badge tone="fail">차단</Badge> : <Badge tone="ok">바로 실행</Badge>}
        <ChevronDown className={cx('size-4 text-ink-mute transition-transform duration-150', open && 'rotate-180')} aria-hidden />
      </button>
      <p className="text-xs text-ink-mute">
        {s.skillName} <code className="text-ink-soft">{s.skillId}</code>
        {s.projectName && <> · {s.projectName}</>}
      </p>
      {open && (
        <div className="animate-enter mt-3 rounded-md bg-sunken/60 p-3 text-xs">
          <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1.5">
            <dt className="text-ink-mute">작업 설명</dt>
            <dd className="text-ink">{s.description || skill?.description || '-'}</dd>
            <dt className="text-ink-mute">대상 프로젝트</dt>
            <dd>{s.projectName ?? '전체'}</dd>
            <dt className="text-ink-mute">위험 등급</dt>
            <dd>{AGENT_RISK_LABEL[s.risk]}</dd>
            <dt className="text-ink-mute">실행 가능</dt>
            <dd>{blocked ? '아니오(정책상 차단)' : skill?.state === 'not_connected' ? `아니오(${skill.reason ?? '미연결'})` : '예'}</dd>
            <dt className="text-ink-mute">승인</dt>
            <dd>{s.approval === 'required' ? '필요(파라미터 해시 기준, 24시간 유효)' : s.approval === 'blocked' ? '승인해도 실행 불가' : '필요 없음'}</dd>
            <dt className="text-ink-mute">현재 상태</dt>
            <dd>계획됨(아직 실행 전)</dd>
            <dt className="text-ink-mute">파라미터</dt>
            <dd>
              <pre className="max-h-40 overflow-auto rounded-sm bg-surface p-2 text-[11px] whitespace-pre-wrap break-all">{JSON.stringify(s.input, null, 2)}</pre>
            </dd>
          </dl>
        </div>
      )}
    </li>
  );
}

// ---------------------------------------------------------------------------
// 오른쪽 컨텍스트: 현재 프로젝트 · 관련 기억 · 스킬 · 위험도 · 실행 요약
// ---------------------------------------------------------------------------
function ContextPanel({ plan, skills, projectIds, projects }: { plan: PlanDto | undefined; skills: SkillDto[]; projectIds: number[]; projects: ProjectDto[] | undefined }) {
  const targetNames = plan?.projects.length ? plan.projects.map((p) => p.name) : (projects ?? []).filter((p) => projectIds.includes(p.id)).map((p) => p.name);
  const usedSkills = plan ? [...new Set(plan.steps.map((s) => s.skillId))].map((id) => skills.find((s) => s.id === id)).filter((s): s is SkillDto => !!s) : [];
  return (
    <aside className="space-y-4 lg:sticky lg:top-32 lg:self-start" aria-label="작업 컨텍스트">
      <Panel title="현재 프로젝트">
        {targetNames.length ? (
          <ul className="flex flex-wrap gap-1.5">
            {targetNames.map((n) => (
              <li key={n}>
                <Badge tone="brand">{n}</Badge>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-ink-mute">선택하지 않으면 명령 문장에서 대상을 찾고, 없으면 전체 프로젝트가 대상입니다.</p>
        )}
      </Panel>
      <Panel title="작업 위험도">
        <RiskScale risk={plan?.risk ?? null} />
      </Panel>
      <Panel title="실행 요약">
        {plan ? (
          <dl className="grid grid-cols-2 gap-3 text-center">
            {[
              ['단계', plan.steps.length],
              ['승인 필요', plan.approvalSteps],
              ['바로 실행', plan.steps.filter((s) => s.approval === 'none').length],
              ['미연결·미지원', plan.unsupported.length],
            ].map(([k, v]) => (
              <div key={k} className="rounded-md bg-sunken/60 py-2.5">
                <dd className="metric text-xl leading-none">{v}</dd>
                <dt className="mt-1 text-[11px] text-ink-mute">{k}</dt>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-xs text-ink-mute">계획을 만들면 단계 수와 승인 필요 여부가 여기에 요약됩니다.</p>
        )}
      </Panel>
      <Panel title="관련 기억" actions={<Link to="/agent/memory" className="text-xs text-brand-ink hover:underline">관리</Link>}>
        {plan?.memories.length ? (
          <ul className="space-y-2">
            {plan.memories.map((m) => (
              <li key={m.id} className="flex items-start gap-2 text-sm">
                <BookMarked className="mt-0.5 size-3.5 shrink-0 text-ink-mute" aria-hidden />
                <span className="min-w-0">
                  <span className="block truncate">{m.title}</span>
                  <span className="text-xs text-ink-mute">{MEMORY_CATEGORY_LABEL[m.category]}</span>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-ink-mute">{plan ? '이 계획에 참고한 기억이 없습니다.' : '계획에 참고한 기억이 표시됩니다.'} 기억은 권한·승인 정책을 바꾸지 않습니다.</p>
        )}
      </Panel>
      <Panel title="스킬 정보" actions={<Link to="/agent/skills" className="text-xs text-brand-ink hover:underline">전체</Link>}>
        {usedSkills.length ? (
          <ul className="space-y-2.5">
            {usedSkills.map((s) => (
              <li key={s.id} className="text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium">{s.name}</span>
                  <AgentRiskBadge risk={s.risk} short />
                </div>
                <p className="line-clamp-2 text-xs text-ink-mute">{s.description}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-ink-mute">등록된 스킬 {skills.length}개 중 계획에 쓰인 스킬이 표시됩니다.</p>
        )}
      </Panel>
    </aside>
  );
}

function RiskScale({ risk }: { risk: AgentRisk | null }) {
  const colors: Record<AgentRisk, string> = { A0: CHART.good, A1: CHART.series1, A2: CHART.warning, A3: CHART.critical, A4: CHART.critical };
  return (
    <div>
      <div className="flex gap-1" role="img" aria-label={risk ? `현재 계획 위험도 ${AGENT_RISK_LABEL[risk]}` : '계획 전'}>
        {AGENT_RISK_LEVELS.map((r) => {
          const on = risk !== null && r <= risk;
          return <span key={r} className="h-2 flex-1 rounded-full transition-colors duration-300" style={{ background: on ? colors[risk!] : 'var(--color-sunken)' }} />;
        })}
      </div>
      <div className="eyebrow mt-1.5 flex justify-between">
        {AGENT_RISK_LEVELS.map((r) => (
          <span key={r} className={cx(risk === r && 'font-semibold text-ink')}>
            {r}
          </span>
        ))}
      </div>
      <p className="mt-2 text-xs text-ink-soft">{risk ? AGENT_RISK_LABEL[risk] : '계획을 만들면 가장 높은 단계의 위험 등급이 표시됩니다.'}</p>
      <p className="mt-1 text-xs text-ink-mute">A3는 승인 후에만, A4는 승인과 관계없이 실행하지 않습니다(서버 정책).</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 작업 기록: 상태 필터 · 검색 · 추이
// ---------------------------------------------------------------------------
type HistFilter = 'all' | 'active' | 'waiting' | 'done' | 'failed';
function TaskHistory({ tasks, loading, error, onRetry }: { tasks: TaskDto[] | undefined; loading: boolean; error: unknown; onRetry: () => void }) {
  const [filter, setFilter] = useState<HistFilter>('all');
  const [q, setQ] = useState('');
  const stats = taskStats(tasks ?? []);
  const list = (tasks ?? [])
    .filter((t) =>
      filter === 'all'
        ? true
        : filter === 'active'
          ? ['PLANNED', ...ACTIVE].includes(t.status)
          : filter === 'waiting'
            ? t.status === 'WAITING_APPROVAL'
            : filter === 'done'
              ? t.status === 'SUCCEEDED' || t.status === 'PARTIAL'
              : ['FAILED', 'CANCELLED', 'EXPIRED'].includes(t.status),
    )
    .filter((t) => !q.trim() || `${t.command} ${t.summary} ${t.intentLabel}`.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <section id="history" className="mt-12 scroll-mt-32">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3 border-t border-line pt-8">
        <div>
          <p className="eyebrow">작업 기록</p>
          <h2 className="mt-1 text-2xl font-semibold tracking-tight">최근 작업</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input aria-label="작업 검색" value={q} onChange={(e) => setQ(e.target.value)} placeholder="명령·요약 검색" className={`${inputCls} h-8 w-44 py-1 text-xs`} />
          <Segmented
            label="작업 상태 필터"
            size="sm"
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: '전체' },
              { value: 'active', label: '진행' },
              { value: 'waiting', label: '승인 대기' },
              { value: 'done', label: '완료' },
              { value: 'failed', label: '실패·취소' },
            ]}
          />
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="작업 목록" className="min-w-0 lg:col-span-2">
          {loading && <Loading />}
          {error != null && <ErrorBox message={errorMessage(error)} onRetry={onRetry} />}
          {tasks && tasks.length === 0 && <EmptyState title="아직 Agent 작업이 없습니다.">위에서 명령을 입력해 계획을 만들어 보세요.</EmptyState>}
          {tasks && tasks.length > 0 && list.length === 0 && <EmptyState title="조건에 맞는 작업이 없습니다." />}
          <ul className="divide-y divide-line">
            {list.slice(0, 20).map((t) => (
              <li key={t.id}>
                <Link to={`/agent/tasks/${t.id}`} className="-mx-2 grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1.5 rounded-md px-2 py-3 transition-colors hover:bg-raised">
                  <span className="min-w-0">
                    <span className="flex items-center gap-2">
                      <span className="tabular eyebrow">#{t.id}</span>
                      <span className="truncate text-sm font-medium text-ink">{t.command}</span>
                    </span>
                    <span className="block truncate text-xs text-ink-mute">{t.summary || t.intentLabel}</span>
                  </span>
                  <TaskStatusBadge status={t.status} />
                  <span className="col-span-2 flex items-center justify-between gap-3">
                    <span className={cx('flex items-center gap-2', ACTIVE.includes(t.status) && 'scan-bar rounded-full')}>
                      <ProgressBar done={t.progress.done} total={t.progress.total} />
                    </span>
                    <span className="text-xs text-ink-mute">{fmtRelative(t.createdAt)}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
        <div className="space-y-4">
          <Panel title="최근 14일 작업" description={`완료율 ${stats.rate === null ? '-' : `${stats.rate}%`} · ${TASK_STATUS_LABEL.PARTIAL} ${stats.partial}`}>
            <DailyStackChart data={stats.daily} series={OUTCOME_SERIES} label="최근 14일 일별 Agent 작업 결과" height={150} />
            <div className="mt-3">
              <Legend items={OUTCOME_SERIES.map((x) => ({ label: x.label, color: x.color }))} />
            </div>
          </Panel>
          <Panel title="결과 분포">
            <SegmentedBar label="Agent 작업 결과 분포" height={8} parts={OUTCOME_SERIES.map((x) => ({ key: x.key, label: x.label, value: stats.totals[x.key] ?? 0, color: x.color }))} />
            <div className="mt-3">
              <Legend items={OUTCOME_SERIES.map((x) => ({ label: x.label, color: x.color, value: stats.totals[x.key] ?? 0 }))} />
            </div>
            <p className="mt-3 text-xs text-ink-mute">부분 완료는 미연결 스킬·거절·확인 불가 단계가 섞인 작업입니다.</p>
          </Panel>
        </div>
      </div>
    </section>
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
  return { daily, totals, partial: totals.partial!, rate: done ? Math.round((totals.ok! / done) * 100) : null };
}
