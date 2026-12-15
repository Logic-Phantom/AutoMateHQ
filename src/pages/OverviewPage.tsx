import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { BarChart3, Bot, CalendarClock, FolderGit2, HeartPulse, Play, RotateCw, Settings, ShieldAlert, Zap } from 'lucide-react';
import { DAILY_REPORT_TIME_LABEL } from '@shared/constants';
import type { TaskDto } from '@shared/agent';
import { get, errorMessage } from '@/lib/api';
import type { OverviewDto, ProjectDto, RunRow } from '@/types/api';
import { OpsSections, useOpsSummary } from '@/components/OpsDashboard';
import {
  ActivityTimeline,
  DurationTrend,
  ExecutionTrend,
  FocusChip,
  HealthChange,
  NextOperations,
  NextTaskCard,
  OpsMosaic,
  PERIOD_DAYS,
  ProjectBreakdown,
  ProjectOverview,
  StatusDonut,
  buildFeed,
  scopedDaily,
  hourlyFromRuns,
  type Period,
  type StatsDto,
} from '@/components/overview';
import { ErrorBox, Loading, Panel, Skeleton, cx } from '@/components/ui';

const PERIODS: Period[] = ['24h', '7d', '14d', '30d'];

export function OverviewPage() {
  const [params, setParams] = useSearchParams();
  const period: Period = PERIODS.includes(params.get('period') as Period) ? (params.get('period') as Period) : '14d';
  const setPeriod = (p: Period) => {
    const next = new URLSearchParams(params);
    if (p === '14d') next.delete('period');
    else next.set('period', p);
    setParams(next, { replace: true });
  };
  const days = period === '24h' ? 14 : PERIOD_DAYS[period];
  // 크로스 필터: 프로젝트별 실행 현황에서 고른 프로젝트로 추이·모자이크·실행 시간을 함께 좁힌다(URL에 남겨 공유·새로고침 유지)
  const focusId = Number(params.get('project')) || null;
  const setFocus = (id: number | null) => {
    const next = new URLSearchParams(params);
    if (id === null) next.delete('project');
    else next.set('project', String(id));
    setParams(next, { replace: true });
  };
  // 크로스헤어: 실행 추이와 모자이크가 같은 날짜를 함께 가리킨다
  const [hoverDay, setHoverDay] = useState<string | null>(null);

  const overview = useQuery({ queryKey: ['overview'], queryFn: () => get<OverviewDto>('/api/overview'), refetchInterval: 60_000 });
  // 기간 전환 시에만 해당 기간을 요청(서버 지원 범위 7~30일). 같은 기간은 캐시를 다시 쓴다.
  const stats = useQuery({ queryKey: ['stats', days], queryFn: () => get<StatsDto>(`/api/overview/stats?days=${days}`), refetchInterval: 120_000 });
  const timeline = useQuery({ queryKey: ['timeline'], queryFn: () => get<RunRow[]>('/api/overview/timeline'), refetchInterval: 60_000 });
  const ops = useOpsSummary();
  const tasks = useQuery({ queryKey: ['agent', 'tasks'], queryFn: () => get<TaskDto[]>('/api/agent/tasks?limit=100') });
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => get<ProjectDto[]>('/api/projects') });
  // 최근 실행 100건: 24시간 시간대별 집계와 실행 시간 추이에 함께 쓴다(한 번의 요청)
  const recent = useQuery({ queryKey: ['runs', 'limit=100'], queryFn: () => get<RunRow[]>('/api/runs?limit=100') });

  if (overview.isLoading) return <OverviewSkeleton />;
  if (overview.error) return <ErrorBox message={errorMessage(overview.error)} onRetry={() => void overview.refetch()} />;
  const d = overview.data!;
  const waiting = (tasks.data ?? []).filter((t) => t.status === 'WAITING_APPROVAL').length;
  const feed = buildFeed(d, timeline.data, ops.data, tasks.data);
  const focusName = focusId === null ? null : (stats.data?.projects.find((p) => p.id === focusId)?.name ?? d.projects.find((p) => p.id === focusId)?.name ?? `#${focusId}`);
  const scoped = scopedDaily(stats.data, focusId);
  const scopedRecent = focusId === null ? recent.data : recent.data?.filter((r) => r.projectId === focusId);
  const failRate = d.kpi.runs24h ? (d.kpi.failures24h / d.kpi.runs24h) * 100 : null;
  const refresh = () => void Promise.all([overview.refetch(), stats.refetch(), timeline.refetch(), ops.refetch(), tasks.refetch(), recent.refetch()]);

  return (
    <>
      {/* 1. 히어로: 두 톤 제목 + 지금 상태 한 문장 + 핵심 칩 / 오른쪽은 궤도 그래픽과 상태 알약 */}
      <header className="relative mb-10 grid gap-8 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:items-center">
        <div className="relative z-10 min-w-0">
          <h1 className="text-display font-bold tracking-[-0.045em] break-keep">
            <span className="animate-rise inline-block">오늘의 자동화</span>{' '}
            <span className="animate-rise inline-block text-headline" style={{ animationDelay: '80ms' }}>
              운영 현황
            </span>
          </h1>
          <p className="animate-enter mt-5 max-w-2xl text-lg leading-relaxed text-ink-soft md:text-xl" style={{ animationDelay: '160ms' }}>
            <Headline active={d.kpi.activeProjects} failed={d.kpi.failed} attention={d.kpi.attention} waiting={waiting} incidents={d.openIncidents.length} />
          </p>
          <section aria-label="핵심 지표" className="mt-8">
          <ul className="stagger grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-3">
            <Chip icon={<FolderGit2 aria-hidden />} to="/projects" title="전체 프로젝트" value={`${d.kpi.activeProjects}개`} sub={`정상 ${d.kpi.normal} · 실패 ${d.kpi.failed}`} dot={d.kpi.failed ? 'bg-fail' : d.kpi.attention ? 'bg-warn' : 'bg-ok'} />
            <Chip icon={<HeartPulse aria-hidden />} to="/projects" title="전체 건강 점수" value={ops.data?.kpi.healthAverage == null ? '-' : `${ops.data.kpi.healthAverage}점`} sub={ops.data?.kpi.healthAverage == null ? '평가 데이터 부족' : '14일 평균 · 참고'} />
            <Chip icon={<Zap aria-hidden />} to="/runs" title="24시간 실행" value={`${d.kpi.runs24h}회`} sub={`실패율 ${failRate === null ? '-' : `${failRate.toFixed(1)}%`}`} dot={d.kpi.failures24h ? 'bg-warn' : 'bg-ok'} />
            <Chip icon={<ShieldAlert aria-hidden />} to="/incidents" title="미해결 장애" value={`${d.openIncidents.length}건`} sub={ops.data ? `이상 징후 ${ops.data.kpi.openAnomalies}건` : '집계 중'} dot={d.openIncidents.length ? 'bg-fail' : 'bg-ok'} />
            <Chip icon={<Bot aria-hidden />} to="/agent" title="AI 에이전트" value={waiting ? `승인 대기 ${waiting}건` : '모두 처리됨'} dot={waiting ? 'bg-warn' : 'bg-ok'} />
            <Chip icon={<CalendarClock aria-hidden />} to="/notifications" title="다음 보고서" value={`${DAILY_REPORT_TIME_LABEL} KST`} />
          </ul>
          </section>
        </div>
        <OrbitHero tone={d.kpi.failed || d.openIncidents.length ? 'fail' : d.kpi.attention || waiting ? 'warn' : 'ok'} message={statusMessage(d.kpi.failed, d.kpi.attention, d.openIncidents.length, waiting)} />
      </header>

      {/* 2. 실행 추이 · 프로젝트 상태 · 다음 작업 */}
      <div className="grid gap-5 lg:grid-cols-2 xl:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)_minmax(0,0.85fr)]">
        <ExecutionTrend
          className="lg:col-span-2 xl:col-span-1"
          period={period}
          onPeriod={setPeriod}
          daily={scoped.daily}
          prevDaily={scoped.prevDaily}
          hourly={scopedRecent ? hourlyFromRuns(scopedRecent) : undefined}
          focusName={focusName}
          onClearFocus={() => setFocus(null)}
          hoverDay={hoverDay}
          onHoverDay={setHoverDay}
          loading={period === '24h' ? recent.isLoading : stats.isLoading}
          error={period === '24h' ? recent.error : stats.error}
        />
        <StatusDonut kpi={d.kpi} />
        <NextTaskCard projects={d.projects} todayReport={d.todayReport} />
      </div>

      {/* 3. 최근 활동 · 프로젝트 · 빠른 실행 */}
      <div className="mt-5 grid gap-5 lg:grid-cols-2 xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,0.8fr)]">
        <ActivityTimeline events={feed} loading={timeline.isLoading} limit={6} />
        <ProjectOverview compact overview={d} projects={projects.data} stats={stats.data} ops={ops.data} />
        <QuickActions onRefresh={refresh} refreshing={overview.isFetching} reportDate={d.todayReport?.reportDate} />
      </div>

      {/* 4. 상세 분석 */}
      <section aria-labelledby="deep-dive" className="mt-14">
        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="deep-dive" className="text-2xl font-bold tracking-tight">
              상세 분석 <span className="text-headline">· 어디서 문제가 생기나</span>
            </h2>
            <p className="mt-1 text-sm text-ink-mute">프로젝트 막대를 누르면 화면 전체가 그 프로젝트로 좁혀지고, 모자이크 칸을 드래그하면 그 구간의 실행 이력으로 이동합니다.</p>
          </div>
          {focusName && <FocusChip name={focusName} onClear={() => setFocus(null)} />}
        </div>
        <OpsMosaic stats={stats.data} loading={stats.isLoading} focusId={focusId} hoverDay={hoverDay} onHoverDay={setHoverDay} />
        <div className="mt-5 grid gap-5 lg:grid-cols-2">
          <ProjectBreakdown stats={stats.data} days={days} focusId={focusId} onFocus={setFocus} />
          <DurationTrend runs={recent.data} loading={recent.isLoading} projectId={focusId} />
          <HealthChange ops={ops.data} />
          <NextOperations overview={d} tasks={tasks.data} ops={ops.data} />
        </div>
      </section>

      {/* 5. AI 운영 영역 */}
      <OpsSections />
    </>
  );
}

function statusMessage(failed: number, attention: number, incidents: number, waiting: number) {
  if (failed) return `실패한 프로젝트 ${failed}개 확인 필요`;
  if (incidents) return `미해결 장애 ${incidents}건`;
  if (attention) return `확인이 필요한 프로젝트 ${attention}개`;
  if (waiting) return `승인 대기 ${waiting}건`;
  return '모든 자동화가 정상 동작 중';
}

/** 기울어진 궤도 위를 구가 천천히 돈다(모션 감소 설정이면 멈춤). 지금 상태를 알약으로 함께 보여 준다 */
const ORBIT = "path('M28.9 197.3 A260 90 -15 1 1 531.1 62.7 A260 90 -15 1 1 28.9 197.3')";
function OrbitHero({ tone, message }: { tone: 'ok' | 'warn' | 'fail'; message: string }) {
  return (
    <div className="relative hidden h-[260px] lg:block" aria-hidden={false}>
      <div className="absolute top-1/2 left-1/2 h-[260px] w-[560px] -translate-x-1/2 -translate-y-1/2">
        <div aria-hidden className="absolute top-[34%] left-[58%] size-56 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[radial-gradient(circle,var(--color-glow-a),transparent_68%)] blur-xl" />
        <svg aria-hidden viewBox="0 0 560 260" className="absolute inset-0 size-full overflow-visible">
          <path d="M28.9 197.3 A260 90 -15 1 1 531.1 62.7 A260 90 -15 1 1 28.9 197.3" fill="none" stroke="var(--color-brand)" strokeOpacity="0.32" strokeWidth="1.2" />
          <path d="M80 175 A215 70 -15 1 1 480 70" fill="none" stroke="var(--color-brand)" strokeOpacity="0.12" strokeWidth="1" strokeDasharray="2 6" />
        </svg>
        <span aria-hidden className="orbit-dot absolute top-0 left-0 -mt-4 -ml-4 block size-8 rounded-full bg-[radial-gradient(circle_at_35%_30%,#5a5f7a,#14151d_62%)] shadow-[0_6px_18px_rgb(20_22_40/0.35)]" style={{ offsetPath: ORBIT }}>
          <span className="absolute top-1/2 left-1/2 h-px w-20 -translate-x-1/2 -translate-y-1/2 -rotate-[15deg] bg-gradient-to-r from-transparent via-brand/60 to-transparent" />
        </span>
      </div>
      <p role="status" className="animate-float absolute top-[52%] right-0 flex items-center gap-2.5 rounded-full border border-line/60 bg-surface/85 px-4 py-2 text-sm font-medium text-ink shadow-card backdrop-blur-md">
        <span aria-hidden className={cx('size-2.5 rounded-full', tone === 'ok' ? 'bg-ok live-dot' : tone === 'warn' ? 'bg-warn' : 'bg-fail')} />
        {message}
      </p>
    </div>
  );
}

function QuickActions({ onRefresh, refreshing, reportDate }: { onRefresh: () => void; refreshing: boolean; reportDate?: string }) {
  const today = reportDate ?? new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  const tile = 'card-hover flex flex-col items-center justify-center gap-2.5 rounded-2xl border border-line/70 bg-raised px-3 py-5 text-sm text-ink-soft hover:bg-surface hover:text-ink';
  return (
    <Panel icon={<Zap aria-hidden />} title="빠른 실행">
      <div className="grid grid-cols-2 gap-3">
        <Link to="/agent?focus=1" className={tile}>
          <Play className="size-5 fill-current text-ink" aria-hidden /> 에이전트 명령
        </Link>
        <button type="button" onClick={onRefresh} disabled={refreshing} className={tile}>
          <RotateCw className={cx('size-5 text-ink', refreshing && 'animate-spin')} aria-hidden /> 데이터 새로고침
        </button>
        <Link to={`/reports/${today}`} className={tile}>
          <BarChart3 className="size-5 text-ink" aria-hidden /> 보고서 보기
        </Link>
        <Link to="/settings" className={tile}>
          <Settings className="size-5 text-ink" aria-hidden /> 연동 설정
        </Link>
      </div>
    </Panel>
  );
}

function Chip({ icon, title, value, sub, to, dot }: { icon: React.ReactNode; title: string; value: string; sub?: string; to: string; dot?: string }) {
  return (
    <li>
      <Link to={to} className="card card-hover spotlight flex items-center gap-3 rounded-2xl p-3 sm:gap-3.5 sm:p-4">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-sunken text-ink sm:size-10 [&>svg]:size-[18px] sm:[&>svg]:size-5">{icon}</span>
        <span className="min-w-0">
          <span className="block truncate text-[13px] text-ink-mute">{title}</span>
          <span className="flex items-center gap-1.5 truncate text-[15px] font-semibold text-ink">
            {dot && <span aria-hidden className={cx('size-2 shrink-0 rounded-full', dot)} />}
            {value}
            {sub && <span className="hidden truncate text-xs font-normal text-ink-mute sm:inline">· {sub}</span>}
          </span>
        </span>
      </Link>
    </li>
  );
}

function Headline({ active, failed, attention, waiting, incidents }: { active: number; failed: number; attention: number; waiting: number; incidents: number }) {
  if (active === 0) return <>아직 감시 중인 프로젝트가 없습니다. 프로젝트를 등록하면 이곳에 오늘의 상태가 한 문장으로 요약됩니다.</>;
  const parts: React.ReactNode[] = [];
  if (!failed && !attention) parts.push(<span key="ok">모든 프로젝트 {active}개가 <span className="mark-ok">정상</span> 운영 중입니다.</span>);
  else
    parts.push(
      <span key="bad">
        프로젝트 {active}개 중 {failed > 0 && <span className="mark-fail">{failed}개에서 실패</span>}
        {failed > 0 && attention > 0 && ', '}
        {attention > 0 && <span className="mark-warn">{attention}개 확인 필요</span>}
        {failed > 0 ? '가 감지되었습니다.' : '합니다.'}
      </span>,
    );
  if (waiting) parts.push(<span key="w"> AI 에이전트에서 <span className="mark-warn">{waiting}개의 승인 대기</span> 작업이 있습니다.</span>);
  if (incidents) parts.push(<span key="i"> 미해결 장애는 {incidents}건입니다.</span>);
  return <>{parts}</>;
}

function OverviewSkeleton() {
  return (
    <div role="status" aria-live="polite" className="space-y-6">
      <span className="sr-only">운영 현황 불러오는 중…</span>
      <Skeleton className="h-4 w-48" />
      <Skeleton className="h-20 w-2/3" />
      <Skeleton className="h-5 w-1/2" />
      <div className="grid gap-4 lg:grid-cols-4">
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
      </div>
      <Loading rows={4} />
    </div>
  );
}
