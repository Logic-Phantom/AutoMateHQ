import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, ArrowRight, ArrowUpRight, BarChart3, Bot, CalendarClock, CircleDot, Clock3, FileText, FlaskConical, FolderOpen, GitBranch, LayoutGrid, PlugZap, Radar, ShieldAlert, Table2, TriangleAlert, X, Zap } from 'lucide-react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ComposedChart, Line, Pie, PieChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { DEFAULT_DURATION_SPIKE_RULE, replayDurationSpikes, type DurationSpikeRule } from '@shared/anomaly-rules';
import { ProjectIcon } from './ProjectIcon';
import { CATEGORY_LABEL, DAILY_REPORT_TIME_LABEL, RUN_STATUS_LABEL, type ProjectCategory, type RunStatus } from '@shared/constants';
import type { TaskDto } from '@shared/agent';
import { errorMessage, get, post } from '@/lib/api';
import { fmtDateTime, fmtDuration, fmtRelative } from '@/lib/format';
import { useNow } from '@/lib/hooks';
import type { OverviewDto, ProjectDto, RunRow } from '@/types/api';
import type { OpsSummaryDto } from '@/types/ops';
import { CHART, ChartTooltip, Sparkline, type StripCell } from './charts';
import { Badge, Button, Drawer, EmptyState, ErrorBox, KeyValues, Loading, Panel, Segmented, StatusBadge, Ticker, cx, runTone, toast, type Tone } from './ui';
import { HealthBadge } from './ops';
import { ProjectHealthPanel } from './ProjectHealthPanel';
import { TaskStatusBadge } from './agent';

export interface StatsDto {
  dates: string[];
  daily: { date: string; success: number; failure: number; other: number }[];
  projects: { id: number; name: string; cells: StripCell[] }[];
  /** 바로 앞 같은 길이 기간(기간 비교용). 이전 버전 서버에는 없다 */
  previous?: { dates: string[]; daily: StatsDto['daily']; projects: { id: number; cells: StripCell[] }[] };
}
export type Period = '24h' | '7d' | '14d' | '30d';

/** 차트 간 크로스헤어 동기화 키(같은 날짜 값을 가진 차트끼리 툴팁이 함께 움직인다) */
export const DAILY_SYNC_ID = 'hq-daily';

/** 크로스 필터: 선택한 프로젝트가 있으면 그 프로젝트의 일별 셀로, 없으면 전체 합계로 */
export function scopedDaily(stats: StatsDto | undefined, projectId: number | null) {
  if (!stats) return { daily: undefined, prevDaily: undefined };
  if (projectId === null) return { daily: stats.daily, prevDaily: stats.previous?.daily };
  return {
    daily: stats.projects.find((p) => p.id === projectId)?.cells ?? stats.dates.map((date) => ({ date, success: 0, failure: 0, other: 0 })),
    prevDaily: stats.previous?.projects.find((p) => p.id === projectId)?.cells,
  };
}

const sumRuns = (rows: { success: number; failure: number; other: number }[]) => rows.reduce((s, d) => s + d.success + d.failure + d.other, 0);
const successRate = (rows: { success: number; failure: number }[]) => {
  const ok = rows.reduce((s, d) => s + d.success, 0);
  const fail = rows.reduce((s, d) => s + d.failure, 0);
  return ok + fail ? (ok / (ok + fail)) * 100 : null;
};

/** 이전 기간 대비 증감 표시. better: 오를 때 좋은 지표(up)·내릴 때 좋은 지표(down)·좋고 나쁨이 없는 양(neutral, 실행 수 등) */
export function Delta({ now, prev, unit = '', better = 'up', digits = 0 }: { now: number | null; prev: number | null | undefined; unit?: string; better?: 'up' | 'down' | 'neutral'; digits?: number }) {
  if (now === null || prev === null || prev === undefined) return null;
  const diff = now - prev;
  const shown = Math.abs(diff).toFixed(digits);
  if (Number(shown) === 0) return <span className="text-xs text-ink-mute">± 0{unit}</span>;
  const good = (diff > 0) === (better === 'up');
  return (
    <span className={cx('text-xs font-medium tabular', better === 'neutral' ? 'text-ink-mute' : good ? 'text-ok-ink' : 'text-fail-ink')}>
      {diff > 0 ? '▲' : '▼'} {shown}
      {unit}
    </span>
  );
}
export const PERIOD_DAYS: Record<Exclude<Period, '24h'>, number> = { '7d': 7, '14d': 14, '30d': 30 };
const short = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const KST_HOUR = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', hour12: false });
const KST_DATE = (d: Date) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(d);

// =====================================================================
// 히어로 오른쪽: 운영 로그(실제 최근 이벤트를 터미널처럼). 새 이벤트가 오면 한 줄씩 타이핑되듯 나타난다.
// =====================================================================
export interface FeedEvent {
  key: string;
  at: string | null;
  kind: 'run' | 'incident' | 'anomaly' | 'agent' | 'report' | 'recovery' | 'analysis';
  tone: Tone;
  title: string;
  detail?: string;
  to: string;
}

const KIND_META: Record<FeedEvent['kind'], { label: string; Icon: typeof Zap }> = {
  run: { label: '실행', Icon: Zap },
  incident: { label: '장애', Icon: ShieldAlert },
  anomaly: { label: '이상 징후', Icon: Radar },
  agent: { label: 'AI 에이전트', Icon: Bot },
  report: { label: '보고서', Icon: FileText },
  recovery: { label: '복구', Icon: PlugZap },
  analysis: { label: 'AI 분석', Icon: CircleDot },
};

export function LiveLog({ events }: { events: FeedEvent[] }) {
  const lines = events.slice(0, 6);
  return (
    <div className="spotlight overflow-hidden rounded-lg border border-line bg-surface">
      <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
        <span className="eyebrow flex items-center gap-2">
          <span aria-hidden className="live-dot size-1.5 rounded-full bg-ok" />
          운영 로그 · 최근 이벤트
        </span>
        <span className="eyebrow">tail -f</span>
      </div>
      <ol className="stagger space-y-0.5 px-4 py-3 font-mono text-[12px] leading-6" aria-label="최근 운영 이벤트">
        {lines.length === 0 && <li className="text-ink-mute">기록된 이벤트가 없습니다.</li>}
        {lines.map((e) => (
          <li key={e.key} className="flex min-w-0 items-center gap-2.5">
            <span className="tabular shrink-0 text-ink-mute">{e.at ? fmtDateTime(e.at).slice(-5) : '--:--'}</span>
            <span aria-hidden className={cx('size-1.5 shrink-0 rounded-full', toneDot(e.tone))} />
            <Link to={e.to} className="min-w-0 truncate text-ink-soft hover:text-ink">
              <span className="text-ink-mute">{KIND_META[e.kind].label}</span> {e.title}
            </Link>
          </li>
        ))}
        <li className="flex items-center gap-2.5 text-ink-mute">
          <span className="tabular">{'›'}</span>
          <span className="caret">다음 동기화 대기</span>
        </li>
      </ol>
    </div>
  );
}

const toneDot = (t: Tone) => ({ ok: 'bg-ok', fail: 'bg-fail', warn: 'bg-warn', brand: 'bg-brand', neutral: 'bg-neutral' })[t];

// =====================================================================
// 운영 모자이크: 프로젝트 × 날짜 조각들이 모여 한 장의 그림이 된다.
// 드래그로 범위를 고르면 그 조각들만 집계하고, 해당 실행 이력으로 이동할 수 있다.
// =====================================================================
type Sel = { r0: number; c0: number; r1: number; c1: number };

function cellColor(c: StripCell) {
  const total = c.success + c.failure + c.other;
  if (total === 0) return 'var(--color-sunken)';
  if (c.failure > 0 && c.success === 0) return CHART.critical;
  if (c.failure > 0) return CHART.warning;
  if (c.success > 0) return CHART.good;
  return CHART.neutral;
}
function cellOpacity(c: StripCell, max: number) {
  const total = c.success + c.failure + c.other;
  if (total === 0) return 1;
  return 0.45 + 0.55 * Math.min(1, total / Math.max(1, max));
}

export function OpsMosaic({
  stats,
  loading,
  focusId = null,
  hoverDay = null,
  onHoverDay,
}: {
  stats: StatsDto | undefined;
  loading: boolean;
  /** 크로스 필터로 고른 프로젝트(다른 행은 흐리게) */
  focusId?: number | null;
  /** 크로스헤어: 다른 차트에서 가리키는 날짜(같은 열을 강조) */
  hoverDay?: string | null;
  onHoverDay?: (day: string | null) => void;
}) {
  const navigate = useNavigate();
  const [sel, setSel] = useState<Sel | null>(null);
  const [dragging, setDragging] = useState(false);
  const [hover, setHover] = useState<{ r: number; c: number } | null>(null);
  const rows = useMemo(() => stats?.projects ?? [], [stats]);
  const dates = stats?.dates ?? [];
  const max = Math.max(1, ...rows.flatMap((p) => p.cells.map((c) => c.success + c.failure + c.other)));
  // 조각이 모이는 연출은 첫 로드 때 한 번만(같은 데이터로 다시 그릴 때는 생략)
  const [assembled, setAssembled] = useState(false);
  useEffect(() => {
    if (!rows.length || assembled) return;
    const t = window.setTimeout(() => setAssembled(true), 900);
    return () => window.clearTimeout(t);
  }, [rows.length, assembled]);
  useEffect(() => {
    if (!dragging) return;
    const up = () => setDragging(false);
    window.addEventListener('pointerup', up);
    return () => window.removeEventListener('pointerup', up);
  }, [dragging]);

  const norm = useMemo(() => (sel ? { r0: Math.min(sel.r0, sel.r1), r1: Math.max(sel.r0, sel.r1), c0: Math.min(sel.c0, sel.c1), c1: Math.max(sel.c0, sel.c1) } : null), [sel]);
  const inSel = (r: number, c: number) => !!norm && r >= norm.r0 && r <= norm.r1 && c >= norm.c0 && c <= norm.c1;
  const agg = useMemo(() => {
    if (!norm) return null;
    let success = 0;
    let failure = 0;
    let other = 0;
    for (let r = norm.r0; r <= norm.r1; r++)
      for (let c = norm.c0; c <= norm.c1; c++) {
        const cell = rows[r]?.cells[c];
        if (!cell) continue;
        success += cell.success;
        failure += cell.failure;
        other += cell.other;
      }
    return { success, failure, other, total: success + failure + other };
  }, [norm, rows]);

  if (loading) return <Panel title="운영 모자이크"><Loading rows={4} /></Panel>;
  if (!rows.length) return null;
  const hoverCell = hover ? rows[hover.r]?.cells[hover.c] : null;
  const runsLink = () => {
    if (!norm) return '/runs';
    const qs = new URLSearchParams({ from: dates[norm.c0]!, to: dates[norm.c1]! });
    if (norm.r0 === norm.r1) qs.set('projectId', String(rows[norm.r0]!.id));
    return `/runs?${qs}`;
  };

  return (
    <Panel
      title="운영 모자이크"
      description={`프로젝트 ${rows.length}개 × 최근 ${dates.length}일 · 조각을 드래그해 범위를 고르면 그 구간만 집계합니다`}
      actions={
        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-soft">
          {[
            ['성공', CHART.good],
            ['실패 후 복구', CHART.warning],
            ['실패', CHART.critical],
            ['실행 없음', 'var(--color-sunken)'],
          ].map(([l, c]) => (
            <li key={l} className="flex items-center gap-1.5">
              <span aria-hidden className="size-2 rounded-[2px] border border-line" style={{ background: c }} />
              {l}
            </li>
          ))}
        </ul>
      }
    >
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_260px]">
        <div className="thin-scroll min-w-0 overflow-x-auto pb-1">
          <div
            role="grid"
            aria-label="프로젝트별 일자 실행 결과 모자이크. 드래그해서 범위를 선택할 수 있습니다."
            className="inline-grid min-w-full touch-none gap-[3px] select-none"
            style={{ gridTemplateColumns: `minmax(7rem, 11rem) repeat(${dates.length}, minmax(14px, 1fr))` }}
            onPointerLeave={() => {
              setHover(null);
              onHoverDay?.(null);
            }}
          >
            <span />
            {dates.map((d, c) => (
              <span key={d} className={cx('eyebrow rounded-sm text-center text-[9.5px]', c % 2 === 1 && 'max-sm:invisible', d === hoverDay && 'bg-ink text-surface')} aria-hidden>
                {c === 0 || c === dates.length - 1 || c % 3 === 0 ? short(d) : ''}
              </span>
            ))}
            {rows.map((p, r) => (
              <div key={p.id} role="row" className="contents">
                <Link to={`/projects/${p.id}`} role="rowheader" className={cx('truncate pr-2 text-xs leading-[22px] hover:text-ink', p.id === focusId ? 'font-semibold text-ink' : focusId !== null ? 'text-ink-mute' : 'text-ink-soft')}>
                  {p.name}
                </Link>
                {p.cells.map((cell, c) => {
                  const total = cell.success + cell.failure + cell.other;
                  // 조각마다 다른 방향에서 날아와 자리를 잡는다(결정적 의사난수: 새로고침마다 같은 모양)
                  const seed = Math.sin((r + 1) * 12.9898 + (c + 1) * 78.233) * 43758.5453;
                  const fx = ((seed % 1) - 0.5) * 120;
                  const fy = (((seed * 7) % 1) - 0.5) * 80;
                  return (
                    <button
                      key={cell.date}
                      type="button"
                      role="gridcell"
                      aria-selected={inSel(r, c)}
                      aria-label={`${p.name} ${cell.date} 성공 ${cell.success} 실패 ${cell.failure} 기타 ${cell.other}`}
                      onPointerDown={(e) => {
                        e.preventDefault();
                        setSel({ r0: r, c0: c, r1: r, c1: c });
                        setDragging(true);
                      }}
                      onPointerEnter={() => {
                        setHover({ r, c });
                        onHoverDay?.(cell.date);
                        if (dragging) setSel((s) => (s ? { ...s, r1: r, c1: c } : s));
                      }}
                      onFocus={() => setHover({ r, c })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSel({ r0: r, c0: c, r1: r, c1: c });
                        }
                      }}
                      className={cx(
                        'h-[22px] rounded-[3px] transition-[transform,box-shadow,opacity] duration-150 hover:z-10 hover:scale-[1.35] focus-visible:z-10',
                        inSel(r, c) && 'ring-2 ring-ink ring-offset-1 ring-offset-surface',
                        !inSel(r, c) && cell.date === hoverDay && 'ring-1 ring-ink/60',
                        norm && !inSel(r, c) && 'opacity-35',
                      )}
                      style={{
                        background: cellColor(cell),
                        opacity: norm && !inSel(r, c) ? 0.35 : focusId !== null && p.id !== focusId ? 0.18 : cellOpacity(cell, max),
                        animation: assembled ? undefined : `hq-piece 700ms var(--ease-out-quint) ${(r * 40 + c * 18) % 600}ms both`,
                        ['--fx' as string]: `${fx}px`,
                        ['--fy' as string]: `${fy}px`,
                        boxShadow: total === 0 ? 'inset 0 0 0 1px var(--color-line)' : undefined,
                      }}
                    />
                  );
                })}
              </div>
            ))}
          </div>
        </div>
        <aside className="rounded-md bg-sunken/60 p-4 text-sm" aria-live="polite">
          {agg && norm ? (
            <div className="animate-enter space-y-3">
              <p className="eyebrow">선택 구간</p>
              <p className="font-medium text-ink">
                {norm.r0 === norm.r1 ? rows[norm.r0]!.name : `프로젝트 ${norm.r1 - norm.r0 + 1}개`}
                <span className="block text-xs font-normal text-ink-mute tabular">
                  {short(dates[norm.c0]!)} ~ {short(dates[norm.c1]!)} · {norm.c1 - norm.c0 + 1}일
                </span>
              </p>
              <div className="grid grid-cols-3 gap-2 text-center">
                <MiniStat label="성공" value={agg.success} cls="text-ok-ink" />
                <MiniStat label="실패" value={agg.failure} cls="text-fail-ink" />
                <MiniStat label="기타" value={agg.other} cls="text-ink-soft" />
              </div>
              <p className="text-xs text-ink-mute">
                성공률 {agg.success + agg.failure ? `${Math.round((agg.success / (agg.success + agg.failure)) * 100)}%` : '-'} · 총 {agg.total}회
              </p>
              <div className="flex gap-2">
                <Button variant="primary" onClick={() => void navigate(runsLink())} disabled={agg.total === 0}>
                  실행 이력 보기 <ArrowRight className="size-3.5" aria-hidden />
                </Button>
                <Button variant="ghost" onClick={() => setSel(null)}>
                  선택 해제
                </Button>
              </div>
            </div>
          ) : hoverCell && hover ? (
            <div className="space-y-2">
              <p className="eyebrow">{hoverCell.date}</p>
              <p className="font-medium">{rows[hover.r]!.name}</p>
              <p className="text-xs text-ink-soft tabular">
                성공 {hoverCell.success} · 실패 {hoverCell.failure} · 기타 {hoverCell.other}
                {hoverCell.failure > 0 && hoverCell.success > 0 ? ' · 실패 후 복구' : ''}
              </p>
              <p className="text-xs text-ink-mute">누르고 끌어서 여러 날·여러 프로젝트를 한 번에 고를 수 있습니다.</p>
            </div>
          ) : (
            <div className="space-y-2 text-ink-mute">
              <p className="eyebrow">사용법</p>
              <p className="text-xs leading-relaxed">조각 하나는 프로젝트의 하루입니다. 진할수록 실행이 많은 날입니다. 누른 채로 끌면 범위를 고를 수 있고, 고른 구간의 실제 실행 이력으로 바로 이동합니다.</p>
            </div>
          )}
        </aside>
      </div>
    </Panel>
  );
}

function MiniStat({ label, value, cls }: { label: string; value: number; cls: string }) {
  return (
    <div className="rounded-md bg-surface px-2 py-2">
      <p className={cx('metric text-xl leading-none', cls)}>
        <Ticker value={value} />
      </p>
      <p className="mt-1 text-[11px] text-ink-mute">{label}</p>
    </div>
  );
}

// =====================================================================
// 실행 추이(기간 전환·범례 토글·지점 클릭 → 실행 이력·표 보기)
// =====================================================================
const TREND_SERIES = [
  { key: 'success', label: '성공', color: CHART.series1 },
  { key: 'failure', label: '실패', color: CHART.critical },
  { key: 'other', label: '기타(취소·건너뜀·진행)', color: CHART.neutral },
] as const;
type SeriesKey = (typeof TREND_SERIES)[number]['key'];

export function hourlyFromRuns(runs: RunRow[], now = Date.now()) {
  const start = now - 24 * 3600_000;
  const buckets = Array.from({ length: 24 }, (_, i) => {
    const t = new Date(start + (i + 1) * 3600_000);
    return { date: t.toISOString(), label: `${KST_HOUR.format(t)}시`, day: KST_DATE(t), success: 0, failure: 0, other: 0 };
  });
  for (const r of runs) {
    if (!r.startedAt) continue;
    const t = new Date(r.startedAt).getTime();
    if (t < start || t > now) continue;
    const idx = Math.min(23, Math.floor((t - start) / 3600_000));
    const b = buckets[idx]!;
    const k: SeriesKey = r.status === 'success' ? 'success' : r.status === 'failure' ? 'failure' : 'other';
    b[k]++;
  }
  return buckets;
}

export function ExecutionTrend({
  period,
  onPeriod,
  daily,
  prevDaily,
  hourly,
  loading,
  error,
  className,
  focusName,
  onClearFocus,
  hoverDay = null,
  onHoverDay,
}: {
  className?: string;
  period: Period;
  onPeriod: (p: Period) => void;
  daily: StatsDto['daily'] | undefined;
  /** 바로 앞 같은 길이 기간(기간 비교). 24H에는 없다 */
  prevDaily?: StatsDto['daily'];
  hourly: ReturnType<typeof hourlyFromRuns> | undefined;
  loading: boolean;
  error: unknown;
  /** 크로스 필터로 고른 프로젝트 이름(없으면 전체) */
  focusName?: string | null;
  onClearFocus?: () => void;
  /** 크로스헤어: 다른 차트(모자이크)에서 가리키는 날짜 */
  hoverDay?: string | null;
  onHoverDay?: (day: string | null) => void;
}) {
  const navigate = useNavigate();
  const [hidden, setHidden] = useState<Set<SeriesKey>>(new Set());
  const [table, setTable] = useState(false);
  const [compare, setCompare] = useState(true);
  const isDaily = period !== '24h';
  const prev = isDaily && prevDaily && daily && prevDaily.length === daily.length ? prevDaily : undefined;
  const data = useMemo(
    () =>
      isDaily
        ? (daily ?? []).map((d, i) => ({ ...d, x: short(d.date), day: d.date, prevTotal: prev?.[i] ? prev[i].success + prev[i].failure + prev[i].other : undefined, prevDate: prev?.[i]?.date }))
        : (hourly ?? []).map((h) => ({ ...h, x: h.label, prevTotal: undefined, prevDate: undefined })),
    [isDaily, hourly, daily, prev],
  );
  const fail = data.reduce((s, d) => s + d.failure, 0);
  const total = sumRuns(data);
  const rate = successRate(data);
  const prevTotal = prev ? sumRuns(prev) : null;
  const prevRate = prev ? successRate(prev) : null;
  const prevFail = prev ? prev.reduce((s, d) => s + d.failure, 0) : null;
  const label = isDaily ? `최근 ${PERIOD_DAYS[period]}일` : '최근 24시간';
  const showCompare = compare && !!prev;
  const goRuns = (day: string | undefined) => {
    if (!day) return;
    void navigate(`/runs?from=${day}&to=${day}`);
  };

  return (
    <Panel
      className={className}
      icon={<BarChart3 aria-hidden />}
      title={
        <span className="flex flex-wrap items-center gap-2">
          자동화 실행 추이
          {focusName && <FocusChip name={focusName} onClear={onClearFocus} />}
        </span>
      }
      actions={
        <Segmented
          label="기간"
          value={period}
          onChange={onPeriod}
          size="sm"
          options={[
            { value: '24h', label: '24H', title: '최근 실행 기록(최대 100건)으로 시간대별 집계' },
            { value: '7d', label: '7D' },
            { value: '14d', label: '14D' },
            { value: '30d', label: '30D' },
          ]}
        />
      }
    >
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="flex items-baseline gap-3">
            <span className="metric text-[48px] leading-none font-bold">{rate === null ? '-' : <Ticker value={rate} decimals={1} suffix={<span className="ml-0.5 text-2xl font-semibold">%</span>} />}</span>
            {prev && <Delta now={rate} prev={prevRate} unit="%p" digits={1} />}
          </p>
          <p className="mt-2 text-[15px] text-ink-soft">
            {label} 성공률 · 실행 <span className="tabular text-ink-soft">{total.toLocaleString('ko-KR')}</span>회 {prev && <Delta now={total} prev={prevTotal} unit="회" better="neutral" />} · 실패{' '}
            <span className="tabular text-fail-ink">{fail}</span>회 {prev && <Delta now={fail} prev={prevFail} unit="회" better="down" />}
          </p>
          {prev && <p className="mt-0.5 text-xs text-ink-mute">증감은 바로 앞 {PERIOD_DAYS[period as Exclude<Period, '24h'>]}일({short(prev[0]!.date)}~{short(prev[prev.length - 1]!.date)}) 대비</p>}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {TREND_SERIES.map((s) => {
            const off = hidden.has(s.key);
            return (
              <button
                key={s.key}
                type="button"
                aria-pressed={!off}
                onClick={() =>
                  setHidden((h) => {
                    const n = new Set(h);
                    if (n.has(s.key)) n.delete(s.key);
                    else n.add(s.key);
                    return n;
                  })
                }
                className={cx('flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors', off ? 'border-dashed border-line text-ink-mute line-through' : 'border-line/80 bg-surface text-ink-soft hover:border-line-strong')}
              >
                <span aria-hidden className="size-2 rounded-full" style={{ background: off ? 'transparent' : s.color, boxShadow: off ? `inset 0 0 0 1px ${s.color}` : undefined }} />
                {s.label}
              </button>
            );
          })}
          {prev && (
            <button
              type="button"
              aria-pressed={compare}
              title="바로 앞 같은 길이 기간의 일별 전체 실행 수를 점선으로 겹쳐 봅니다"
              onClick={() => setCompare((v) => !v)}
              className={cx('flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors', compare ? 'border-line/80 bg-surface text-ink-soft hover:border-line-strong' : 'border-dashed border-line text-ink-mute line-through')}
            >
              <span aria-hidden className="w-3 border-t-2 border-dashed" style={{ borderColor: CHART.inkMute }} />
              이전 기간
            </button>
          )}
          <Button variant="ghost" className="h-7 px-2" aria-pressed={table} onClick={() => setTable((v) => !v)}>
            <Table2 className="size-3.5" aria-hidden /> {table ? '차트' : '표'}
          </Button>
        </div>
      </div>
      <div className="mt-4">
        {loading ? (
          <Loading rows={5} />
        ) : error ? (
          <ErrorBox message={errorMessage(error)} />
        ) : total === 0 && !prevTotal ? (
          <EmptyState title={`${label} 실행 기록이 없습니다.`}>{focusName ? '다른 프로젝트를 고르거나 필터를 해제해 보세요.' : '프로젝트를 등록하고 GitHub 토큰을 연결하면 다음 동기화부터 쌓입니다.'}</EmptyState>
        ) : table ? (
          <div className="thin-scroll max-h-64 overflow-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">{label} 실행 결과 표</caption>
              <thead className="sticky top-0 bg-surface text-xs text-ink-mute">
                <tr className="border-b border-line">
                  <th scope="col" className="py-2 text-left font-medium">{isDaily ? '날짜' : '시간'}</th>
                  <th scope="col" className="py-2 text-right font-medium">성공</th>
                  <th scope="col" className="py-2 text-right font-medium">실패</th>
                  <th scope="col" className="py-2 text-right font-medium">기타</th>
                  {prev && <th scope="col" className="py-2 text-right font-medium">이전 기간</th>}
                  <th scope="col" className="py-2 text-right font-medium" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line tabular">
                {[...data].reverse().map((d) => (
                  <tr key={d.date}>
                    <td className="py-1.5">{d.x}</td>
                    <td className="py-1.5 text-right">{d.success}</td>
                    <td className={cx('py-1.5 text-right', d.failure > 0 && 'text-fail-ink')}>{d.failure}</td>
                    <td className="py-1.5 text-right text-ink-mute">{d.other}</td>
                    {prev && <td className="py-1.5 text-right text-ink-mute">{d.prevTotal ?? '-'}</td>}
                    <td className="py-1.5 text-right">
                      <button type="button" className="text-xs text-brand-ink hover:underline" onClick={() => goRuns(d.day)}>
                        기록
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="h-60 cursor-pointer" role="img" aria-label={`${label} 실행 결과. ${data.map((d) => `${d.x} 성공 ${d.success} 실패 ${d.failure}`).join(', ')}`}>
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={data}
                margin={{ top: 8, right: 4, left: -18, bottom: 0 }}
                // 일별일 때만 다른 일별 차트(이상 징후 추이)와 크로스헤어를 맞춘다(날짜 값으로 매칭)
                syncId={isDaily ? DAILY_SYNC_ID : undefined}
                syncMethod="value"
                onMouseMove={(s) => {
                  if (!isDaily || !onHoverDay) return;
                  const day = s?.activeLabel === undefined ? null : String(s.activeLabel);
                  if (day !== hoverDay) onHoverDay(day);
                }}
                onMouseLeave={() => onHoverDay?.(null)}
                onClick={(s) => {
                  const idx = s?.activeIndex;
                  const row = typeof idx === 'number' || typeof idx === 'string' ? data[Number(idx)] : undefined;
                  goRuns(row?.day);
                }}
              >
                <defs>
                  {TREND_SERIES.map((s) => (
                    <linearGradient key={s.key} id={`g-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={s.color} stopOpacity={0.28} />
                      <stop offset="100%" stopColor={s.color} stopOpacity={0} />
                    </linearGradient>
                  ))}
                </defs>
                <CartesianGrid vertical={false} stroke={CHART.grid} />
                <XAxis
                  dataKey={isDaily ? 'day' : 'x'}
                  tickFormatter={isDaily ? (v: string) => short(v) : undefined}
                  tickLine={false}
                  axisLine={{ stroke: CHART.axis }}
                  tick={{ fill: CHART.inkMute, fontSize: 11 }}
                  interval="preserveStartEnd"
                  minTickGap={18}
                />
                <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fill: CHART.inkMute, fontSize: 11 }} width={40} />
                <Tooltip
                  cursor={{ stroke: CHART.inkMute, strokeDasharray: '3 3' }}
                  content={({ active, payload }) => {
                    const row = payload?.[0]?.payload as (typeof data)[number] | undefined;
                    return (
                      <ChartTooltip
                        active={active && !!row}
                        label={
                          <span>
                            {row?.x} <span className="font-normal text-ink-mute">· 클릭하면 실행 이력</span>
                          </span>
                        }
                        rows={(payload ?? []).map((p) => ({
                          name: p.dataKey === 'prevTotal' && row?.prevDate ? `이전 기간(${short(row.prevDate)}) 전체` : String(p.name),
                          value: `${p.value}회`,
                          color: String(p.stroke ?? p.color),
                        }))}
                      />
                    );
                  }}
                />
                {isDaily && hoverDay && data.some((d) => d.day === hoverDay) && <ReferenceLine x={hoverDay} stroke={CHART.ink} strokeDasharray="3 3" ifOverflow="hidden" />}
                {TREND_SERIES.filter((s) => !hidden.has(s.key)).map((s) => (
                  <Area
                    key={s.key}
                    type="monotone"
                    dataKey={s.key}
                    name={s.label}
                    stroke={s.color}
                    strokeWidth={2.5}
                    fill={`url(#g-${s.key})`}
                    isAnimationActive
                    animationDuration={600}
                    activeDot={{ r: 6, stroke: CHART.surface, strokeWidth: 3, fill: s.color }}
                  />
                ))}
                {showCompare && <Line type="monotone" dataKey="prevTotal" name="이전 기간 전체" stroke={CHART.inkMute} strokeWidth={1.5} strokeDasharray="5 4" dot={false} activeDot={{ r: 3 }} isAnimationActive={false} />}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </Panel>
  );
}

/** 크로스 필터 표시(누르면 해제) */
export function FocusChip({ name, onClear }: { name: string; onClear?: () => void }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-ink px-2.5 py-0.5 text-xs font-medium text-surface">
      필터: {name}
      {onClear && (
        <button type="button" onClick={onClear} aria-label={`${name} 필터 해제`} className="-mr-1 rounded-full p-0.5 hover:bg-surface/20">
          <X className="size-3" aria-hidden />
        </button>
      )}
    </span>
  );
}

// =====================================================================
// 프로젝트 상태 도넛
// =====================================================================
export function StatusDonut({ kpi, className }: { kpi: OverviewDto['kpi']; className?: string }) {
  const parts = [
    { key: 'NORMAL', label: '정상', value: kpi.normal, color: CHART.good },
    { key: 'ATTENTION', label: '확인 필요', value: kpi.attention, color: CHART.warning },
    { key: 'FAILED', label: '실패', value: kpi.failed, color: CHART.critical },
    { key: 'UNKNOWN', label: '확인 불가', value: kpi.unknown, color: CHART.neutral },
  ];
  const [active, setActive] = useState<string | null>(null);
  const shown = parts.filter((p) => p.value > 0);
  const focus = parts.find((p) => p.key === active);
  return (
    <Panel className={className} icon={<LayoutGrid aria-hidden />} title="프로젝트 상태" actions={<Link to="/projects" className="text-xs text-ink-mute hover:text-ink">관리</Link>}>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-5 py-2">
        <div className="relative size-36 shrink-0" role="img" aria-label={`프로젝트 상태: ${parts.map((p) => `${p.label} ${p.value}`).join(', ')}`}>
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={shown.length ? shown : [{ key: 'none', label: '없음', value: 1, color: 'var(--color-sunken)' }]}
                dataKey="value"
                innerRadius="80%"
                outerRadius="100%"
                paddingAngle={shown.length > 1 ? 4 : 0}
                cornerRadius={12}
                stroke="none"
                startAngle={90}
                endAngle={-270}
                onMouseEnter={(_, i) => setActive(shown[i]?.key ?? null)}
                onMouseLeave={() => setActive(null)}
                isAnimationActive
                animationDuration={700}
              >
                {(shown.length ? shown : [{ key: 'none', color: 'var(--color-sunken)' }]).map((p) => (
                  <Cell key={p.key} fill={p.color} opacity={active && active !== p.key ? 0.3 : 1} />
                ))}
              </Pie>
            </PieChart>
          </ResponsiveContainer>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
            <p className="metric text-[34px] leading-none font-bold">
              {focus ? focus.value : kpi.normal}
              <span className="text-xl font-medium text-ink-mute"> / {kpi.activeProjects}</span>
            </p>
            <p className="mt-1.5 text-sm text-ink-soft">{focus ? focus.label : '정상'}</p>
          </div>
        </div>
        <ul className="min-w-[8rem] flex-1 space-y-3.5 text-[15px]">
          {parts.map((p) => (
            <li key={p.key} onMouseEnter={() => setActive(p.key)} onMouseLeave={() => setActive(null)} className={cx('flex items-center justify-between gap-2 transition-opacity', active && active !== p.key && 'opacity-40')}>
              <span className="flex items-center gap-2 text-ink-soft">
                <span aria-hidden className="size-2.5 rounded-full" style={{ background: p.color }} />
                {p.label}
              </span>
              <span className="tabular font-semibold">{p.value}</span>
            </li>
          ))}
        </ul>
      </div>
      {kpi.unknown > 0 && <p className="mt-3 text-xs text-ink-mute">확인 불가는 정상으로 세지 않습니다(연동 없음·데이터 부족).</p>}
    </Panel>
  );
}

// =====================================================================
// 다음 작업(반전 카드) — 실제 예정 시각까지 카운트다운
// =====================================================================
export function NextTaskCard({ projects, todayReport, className }: { projects: OverviewDto['projects']; todayReport: OverviewDto['todayReport']; className?: string }) {
  const now = useNow(1000);
  const upcoming = projects
    .filter((p) => p.isActive && p.nextExpectedAt && new Date(p.nextExpectedAt).getTime() > now - 60_000)
    .sort((a, b) => a.nextExpectedAt!.localeCompare(b.nextExpectedAt!));
  const next = upcoming[0];
  const diff = next ? new Date(next.nextExpectedAt!).getTime() - now : 0;
  const hh = Math.max(0, Math.floor(diff / 3600_000));
  const mm = Math.max(0, Math.floor((diff % 3600_000) / 60_000));
  const ss = Math.max(0, Math.floor((diff % 60_000) / 1000));
  const time = next ? new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(next.nextExpectedAt!)) : '--:--';
  return (
    <section className={cx('relative isolate flex min-h-[264px] flex-col overflow-hidden rounded-[20px] bg-inverse p-6 text-inverse-ink shadow-card', className)} aria-label="다음 예정 작업">
      <svg aria-hidden viewBox="0 0 300 120" preserveAspectRatio="none" className="pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-32 w-full">
        <defs>
          <linearGradient id="wave-fill" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.02" />
            <stop offset="100%" stopColor="#8f9bff" stopOpacity="0.22" />
          </linearGradient>
        </defs>
        <path d="M0 110 C 70 105, 110 70, 170 60 S 260 20, 300 8 L300 120 L0 120 Z" fill="url(#wave-fill)" />
        <path d="M0 110 C 70 105, 110 70, 170 60 S 260 20, 300 8" fill="none" stroke="#c7ccff" strokeOpacity="0.35" strokeWidth="1" />
      </svg>
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2.5 text-[17px] font-semibold">
          <Clock3 className="size-5" aria-hidden /> 다음 작업
        </h2>
        {next && (
          <Link to={`/projects/${next.id}`} aria-label={`${next.name} 프로젝트로 이동`} className="flex size-9 items-center justify-center rounded-full bg-white/10 text-inverse-ink transition-transform duration-150 hover:translate-x-0.5 hover:bg-white/15">
            <ArrowRight className="size-4" aria-hidden />
          </Link>
        )}
      </div>
      <p className="metric mt-6 text-[60px] leading-none font-bold">{time}</p>
      <p className="mt-2 truncate text-lg">{next ? next.name : '예정된 실행 없음'}</p>
      {next && (
        <p className="tabular mt-1 text-xs text-inverse-mute">
          {diff > 0 ? `${hh ? `${hh}시간 ` : ''}${mm}분 ${String(ss).padStart(2, '0')}초 후` : '예정 시각 도달 · 결과 수집 대기'} · {CATEGORY_LABEL[next.category as ProjectCategory] ?? next.category}
        </p>
      )}
      <div className="mt-auto pt-6 text-xs text-inverse-mute">
        <div className="flex items-center justify-between gap-2">
          <span>정기 보고서 {DAILY_REPORT_TIME_LABEL} KST</span>
          <span className="text-inverse-ink">
            {todayReport ? (todayReport.status === 'sent' ? '오늘 발송 완료' : todayReport.status === 'failed' ? '오늘 발송 실패' : todayReport.status === 'skipped' ? '샘플 모드(미발송)' : '처리 중') : '오늘 아직 없음'}
          </span>
        </div>
        {upcoming.length > 1 && <p className="mt-1.5 truncate">이어서 {upcoming.slice(1, 3).map((p) => p.name).join(' · ')}</p>}
      </div>
    </section>
  );
}

// =====================================================================
// 프로젝트별 실행 현황 · 실행 시간 추이 · 건강 점수 변화
// =====================================================================
export function ProjectBreakdown({
  stats,
  days,
  focusId = null,
  onFocus,
}: {
  stats: StatsDto | undefined;
  days: number;
  /** 크로스 필터: 고른 프로젝트(다른 막대는 흐리게) */
  focusId?: number | null;
  /** 막대를 누르면 같은 화면의 다른 차트가 그 프로젝트로 바뀐다(같은 막대를 다시 누르면 해제) */
  onFocus?: (id: number | null) => void;
}) {
  const prevById = new Map((stats?.previous?.projects ?? []).map((p) => [p.id, sumRuns(p.cells)]));
  const data = (stats?.projects ?? [])
    .map((p) => ({
      name: p.name,
      id: p.id,
      success: p.cells.reduce((s, c) => s + c.success, 0),
      failure: p.cells.reduce((s, c) => s + c.failure, 0),
      other: p.cells.reduce((s, c) => s + c.other, 0),
      prev: prevById.get(p.id),
    }))
    .sort((a, b) => b.success + b.failure + b.other - (a.success + a.failure + a.other))
    .slice(0, 8);
  const navigate = useNavigate();
  const focused = data.find((d) => d.id === focusId) ?? (focusId !== null ? stats?.projects.find((p) => p.id === focusId) : undefined);
  return (
    <Panel
      title="프로젝트별 실행 현황"
      description={`최근 ${days}일 · 막대를 누르면 화면의 추이·모자이크·실행 시간이 그 프로젝트로 바뀝니다`}
    >
      {data.length === 0 ? (
        <EmptyState title="집계할 실행이 없습니다." />
      ) : (
        <>
          {/* 선택 여부와 관계없이 한 줄을 차지해 막대 위치가 움직이지 않게 한다 */}
          <p className="mb-2 flex h-5 items-center gap-2 text-xs text-ink-mute" aria-live="polite">
            {focused ? (
              <>
                <span className="truncate">
                  선택: <span className="font-medium text-ink">{focused.name}</span> · 같은 막대를 다시 누르면 해제
                </span>
                <Link to={`/runs?projectId=${focusId}`} className="ml-auto flex shrink-0 items-center gap-0.5 text-brand-ink hover:underline">
                  실행 이력 <ArrowRight className="size-3" aria-hidden />
                </Link>
              </>
            ) : (
              '전체 프로젝트'
            )}
          </p>
          <div style={{ height: Math.max(160, data.length * 30) }} role="img" aria-label={`프로젝트별 실행: ${data.map((d) => `${d.name} 성공 ${d.success} 실패 ${d.failure}`).join(', ')}`}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data} layout="vertical" margin={{ top: 0, right: 8, left: 0, bottom: 0 }} barCategoryGap="30%">
                <XAxis type="number" hide allowDecimals={false} />
                <YAxis type="category" dataKey="name" tickLine={false} axisLine={false} width={110} tick={{ fill: CHART.inkSoft, fontSize: 11 }} />
                <Tooltip
                  cursor={{ fill: CHART.hoverWash }}
                  content={({ active, payload, label }) => {
                    const row = payload?.[0]?.payload as (typeof data)[number] | undefined;
                    const now = row ? row.success + row.failure + row.other : 0;
                    return (
                      <ChartTooltip
                        active={active}
                        label={label}
                        rows={[
                          ...(payload ?? []).map((p) => ({ name: String(p.name), value: `${p.value}회`, color: String(p.color) })),
                          ...(row?.prev !== undefined ? [{ name: `이전 ${days}일 전체`, value: <span>{row.prev}회 <Delta now={now} prev={row.prev} unit="" better="neutral" /></span>, color: CHART.inkMute }] : []),
                        ]}
                      />
                    );
                  }}
                />
                {(['success', 'failure', 'other'] as const).map((k, i) => (
                  <Bar
                    key={k}
                    dataKey={k}
                    stackId="a"
                    name={{ success: '성공', failure: '실패', other: '기타' }[k]}
                    fill={{ success: CHART.good, failure: CHART.critical, other: CHART.neutral }[k]}
                    radius={i === 2 ? [0, 3, 3, 0] : undefined}
                    className="cursor-pointer"
                    onClick={(d) => {
                      const id = (d.payload as { id?: number } | undefined)?.id;
                      if (!id) return;
                      if (onFocus) onFocus(id === focusId ? null : id);
                      else void navigate(`/runs?projectId=${id}`);
                    }}
                    isAnimationActive
                    animationDuration={500}
                  >
                    {data.map((d) => (
                      <Cell key={d.id} fillOpacity={focusId === null || d.id === focusId ? 1 : 0.25} />
                    ))}
                  </Bar>
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
    </Panel>
  );
}

const RULE_LIMITS = { ratio: { min: 1.2, max: 5, step: 0.1 }, deltaMin: { min: 0, max: 10, step: 0.5 } };

export function DurationTrend({ runs, loading, projectId = null }: { runs: RunRow[] | undefined; loading: boolean; projectId?: number | null }) {
  const [simOpen, setSimOpen] = useState(false);
  const [rule, setRule] = useState<DurationSpikeRule>(DEFAULT_DURATION_SPIKE_RULE);
  // 판정은 받아 온 실행 전체(최대 100건)를 표본으로 다시 돌린다 → 차트는 최근 40회만
  const pool = useMemo(
    () =>
      (runs ?? []).filter(
        (r) => r.startedAt && typeof r.durationSeconds === 'number' && r.sourceType === 'github_actions' && (r.status === 'success' || r.status === 'failure') && (projectId === null || r.projectId === projectId),
      ),
    [runs, projectId],
  );
  const replayInput = useMemo(() => pool.map((r) => ({ key: `${r.projectId}:${r.workflowName ?? r.sourceType}`, startedAt: r.startedAt!, seconds: r.durationSeconds ?? 0 })), [pool]);
  const baseHits = useMemo(() => replayDurationSpikes(replayInput, DEFAULT_DURATION_SPIKE_RULE), [replayInput]);
  const simHits = useMemo(() => (simOpen ? replayDurationSpikes(replayInput, rule) : baseHits), [simOpen, replayInput, rule, baseHits]);
  const shownIdx = pool.map((_, i) => i).slice(0, 40).reverse();
  const data = shownIdx.map((i) => {
    const r = pool[i]!;
    return { t: r.startedAt!, minutes: Math.round(((r.durationSeconds ?? 0) / 60) * 10) / 10, seconds: r.durationSeconds ?? 0, status: r.status, name: r.projectName, spike: simHits.has(i), baseSpike: baseHits.has(i) };
  });
  const avg = data.length ? data.reduce((s, d) => s + d.seconds, 0) / data.length : 0;
  const baseCount = data.filter((d) => d.baseSpike).length;
  const simCount = data.filter((d) => d.spike).length;
  const isDefault = rule.ratio === DEFAULT_DURATION_SPIKE_RULE.ratio && rule.minDeltaSeconds === DEFAULT_DURATION_SPIKE_RULE.minDeltaSeconds;
  return (
    <Panel
      title="실행 시간 추이"
      description={`최근 GitHub Actions 실행 40회 · 벽시계 기준${projectId !== null ? ' · 선택한 프로젝트만' : ''}`}
      actions={
        <Button variant="ghost" className="h-7 px-2 text-xs" aria-pressed={simOpen} aria-expanded={simOpen} onClick={() => setSimOpen((v) => !v)}>
          <FlaskConical className="size-3.5" aria-hidden /> 기준 시뮬레이션
        </Button>
      }
    >
      {loading ? (
        <Loading rows={4} />
      ) : data.length < 2 ? (
        <EmptyState title="소요 시간을 그릴 실행이 부족합니다." />
      ) : (
        <>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="metric text-2xl leading-none">{fmtDuration(Math.round(avg))}</p>
              <p className="mt-1 text-xs text-ink-mute">평균 소요 시간</p>
            </div>
            <p className="text-xs text-ink-soft" aria-live="polite">
              <span aria-hidden className="mr-1 inline-block size-2 rounded-full" style={{ background: CHART.critical }} />
              {simOpen && !isDefault ? (
                <>
                  급증 판정 <span className="font-semibold text-ink tabular">{simCount}회</span> <span className="text-ink-mute">(현재 기준 {baseCount}회)</span>
                </>
              ) : (
                <>
                  현재 기준 급증 판정 <span className="font-semibold text-ink tabular">{baseCount}회</span>
                </>
              )}
            </p>
          </div>
          <div className="mt-3 h-36" role="img" aria-label={`최근 실행 ${data.length}회 소요 시간 추이. 급증 판정 ${simCount}회`}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data} margin={{ top: 6, right: 4, left: -8, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke={CHART.grid} />
                <XAxis dataKey="t" hide />
                <YAxis tickLine={false} axisLine={false} tick={{ fill: CHART.inkMute, fontSize: 10 }} width={40} unit="분" />
                <Tooltip
                  cursor={{ stroke: CHART.inkMute, strokeDasharray: '3 3' }}
                  content={({ active, payload }) => {
                    const p = payload?.[0]?.payload as (typeof data)[number] | undefined;
                    return (
                      <ChartTooltip
                        active={active && !!p}
                        label={p ? `${p.name} · ${fmtDateTime(p.t)}` : undefined}
                        rows={
                          p
                            ? [
                                { name: RUN_STATUS_LABEL[p.status as RunStatus] ?? p.status, value: fmtDuration(p.seconds), color: p.status === 'failure' ? CHART.critical : CHART.series1 },
                                ...(p.spike || p.baseSpike ? [{ name: '급증 판정', value: p.spike && p.baseSpike ? '현재 기준·시뮬레이션' : p.spike ? '시뮬레이션에서만' : '현재 기준에서만', color: CHART.critical }] : []),
                              ]
                            : []
                        }
                      />
                    );
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="minutes"
                  stroke={CHART.series1}
                  strokeWidth={2}
                  fill={CHART.series1Wash}
                  dot={(props: { cx?: number; cy?: number; index?: number }) => {
                    const row = props.index === undefined ? undefined : data[props.index];
                    if (!row?.spike || props.cx === undefined || props.cy === undefined) return <g key={`d-${props.index}`} />;
                    return <circle key={`d-${props.index}`} cx={props.cx} cy={props.cy} r={4} fill={CHART.critical} stroke={CHART.surface} strokeWidth={1.5} />;
                  }}
                  activeDot={{ r: 4, stroke: CHART.surface, strokeWidth: 2 }}
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          {simOpen && (
            <div className="mt-3 space-y-3 rounded-md bg-sunken/60 p-3 text-xs">
              <p className="text-ink-soft">
                실행 시간 급증 기준을 바꾸면 위 실행 중 몇 회가 경고였을지 미리 봅니다. 서버 판정은 바뀌지 않습니다(기준은 <code className="text-[11px]">shared/anomaly-rules.ts</code>).
              </p>
              <RuleSlider
                label="평소(중앙값) 대비 배수"
                value={rule.ratio}
                display={`${rule.ratio.toFixed(1)}배`}
                base={`${DEFAULT_DURATION_SPIKE_RULE.ratio}배`}
                {...RULE_LIMITS.ratio}
                onChange={(v) => setRule((r) => ({ ...r, ratio: v }))}
              />
              <RuleSlider
                label="최소 증가 시간"
                value={rule.minDeltaSeconds / 60}
                display={`${(rule.minDeltaSeconds / 60).toFixed(1)}분`}
                base={`${DEFAULT_DURATION_SPIKE_RULE.minDeltaSeconds / 60}분`}
                {...RULE_LIMITS.deltaMin}
                onChange={(v) => setRule((r) => ({ ...r, minDeltaSeconds: Math.round(v * 60) }))}
              />
              <div className="flex flex-wrap items-center justify-between gap-2 text-ink-mute">
                <span>같은 워크플로의 이전 실행 {DEFAULT_DURATION_SPIKE_RULE.minSamples}회 이상·P95 초과 조건은 그대로 · 최근 100건 안에서 계산한 근사치</span>
                <Button variant="ghost" className="h-7 px-2 text-xs" disabled={isDefault} onClick={() => setRule(DEFAULT_DURATION_SPIKE_RULE)}>
                  현재 기준으로
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </Panel>
  );
}

function RuleSlider({ label, value, display, base, min, max, step, onChange }: { label: string; value: number; display: string; base: string; min: number; max: number; step: number; onChange: (v: number) => void }) {
  return (
    <label className="grid grid-cols-[7.5rem_minmax(0,1fr)_4rem] items-center gap-3">
      <span className="text-ink-soft">{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-[var(--color-brand)]" aria-valuetext={display} />
      <span className="text-right tabular">
        <span className="font-semibold text-ink">{display}</span>
        <span className="block text-[10px] text-ink-mute">현재 {base}</span>
      </span>
    </label>
  );
}

export function HealthChange({ ops }: { ops: OpsSummaryDto | undefined }) {
  const rows = (ops?.health.projects ?? []).filter((p) => p.score !== null).sort((a, b) => (a.score ?? 0) - (b.score ?? 0));
  return (
    <Panel title="건강 점수 변화" description="최근 14일 평가 · 이전 평가 대비" actions={<Link to="/projects" className="text-xs text-brand-ink hover:underline">전체</Link>}>
      {!ops ? (
        <Loading rows={4} />
      ) : rows.length === 0 ? (
        <EmptyState title="평가 가능한 프로젝트가 없습니다." />
      ) : (
        <ul className="space-y-2.5">
          {rows.slice(0, 7).map((h) => (
            <li key={h.projectId} className="grid grid-cols-[minmax(0,1fr)_96px_auto] items-center gap-3 text-xs">
              <Link to={`/projects/${h.projectId}`} className="truncate text-ink-soft hover:text-ink">
                {h.name}
              </Link>
              <span className="h-1.5 overflow-hidden rounded-full bg-sunken" aria-hidden>
                <span className="block h-full rounded-full transition-[width] duration-700" style={{ width: `${h.score}%`, background: (h.score ?? 0) >= 80 ? CHART.good : (h.score ?? 0) >= 60 ? CHART.series1 : (h.score ?? 0) >= 40 ? CHART.warning : CHART.critical }} />
              </span>
              <HealthBadge score={h.score} grade={h.grade} change={h.change} compact />
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

// =====================================================================
// 프로젝트 개요 표 + Inspector
// =====================================================================
export function ProjectOverview({
  overview,
  projects,
  stats,
  ops,
  compact,
  className,
}: {
  compact?: boolean;
  className?: string;
  overview: OverviewDto;
  projects: ProjectDto[] | undefined;
  stats: StatsDto | undefined;
  ops: OpsSummaryDto | undefined;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<'all' | 'FAILED' | 'ATTENTION' | 'NORMAL'>('all');
  const order: Record<string, number> = { FAILED: 0, ATTENTION: 1, UNKNOWN: 2, NORMAL: 3 };
  const byId = new Map((projects ?? []).map((p) => [p.id, p]));
  const cells = new Map((stats?.projects ?? []).map((p) => [p.id, p.cells]));
  const health = new Map((ops?.health.projects ?? []).map((h) => [h.projectId, h]));
  const rows = overview.projects
    .filter((p) => p.isActive)
    .filter((p) => status === 'all' || p.status === status)
    .filter((p) => !q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => order[a.status]! - order[b.status]! || a.name.localeCompare(b.name));
  const sel = overview.projects.find((p) => p.id === selected);
  const [showAll, setShowAll] = useState(false);
  const inspector = (
    <ProjectInspector
      open={!!sel}
      project={sel}
      full={sel ? byId.get(sel.id) : undefined}
      cells={sel ? cells.get(sel.id) : undefined}
      onClose={() => setSelected(null)}
    />
  );

  if (compact) {
    const shown = showAll ? rows : rows.slice(0, 5);
    return (
      <Panel className={className} icon={<FolderOpen aria-hidden />} title="프로젝트" actions={<Link to="/projects" className="flex items-center gap-1 text-xs text-ink-mute hover:text-ink">전체 보기 <ArrowRight className="size-3.5" aria-hidden /></Link>}>
        {rows.length === 0 ? (
          <EmptyState title="등록된 활성 프로젝트가 없습니다.">
            <Link to="/projects" className="text-brand-ink hover:underline">프로젝트 등록하기</Link>
          </EmptyState>
        ) : (
          <>
            <div role="list" aria-label="프로젝트 현황" className="-mx-2 space-y-0.5">
              {shown.map((p) => {
                const c = cells.get(p.id);
                return (
                  <div key={p.id} role="listitem">
                    <button
                      type="button"
                      onClick={() => setSelected(p.id)}
                      aria-label={`${p.name} 상세 열기`}
                      className="group grid w-full grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-3 rounded-xl px-2 py-2 text-left transition-colors hover:bg-raised sm:grid-cols-[2rem_minmax(0,1fr)_7rem_auto]"
                    >
                      <ProjectIcon projectKey={byId.get(p.id)?.projectKey} category={p.category} name={p.name} />
                      <span className="min-w-0">
                        <span className="block truncate text-[15px] font-medium text-ink">{p.name}</span>
                        <span className="block truncate text-xs text-ink-mute">{fmtRelative(p.lastRunAt)} 실행</span>
                      </span>
                      <span className="max-sm:hidden">{c ? <Sparkline values={c.map((x) => x.success + x.failure + x.other)} label={`${p.name} 일별 실행`} width={112} height={26} color={c.some((x) => x.failure) ? CHART.critical : CHART.series1} /> : null}</span>
                      <StatusBadge status={p.status} />
                    </button>
                  </div>
                );
              })}
            </div>
            {rows.length > 5 && (
              <button type="button" onClick={() => setShowAll((v) => !v)} className="mt-2 text-xs text-ink-mute hover:text-ink">
                {showAll ? '접기' : `+ ${rows.length - 5}개 프로젝트 더 보기`}
              </button>
            )}
          </>
        )}
        {inspector}
      </Panel>
    );
  }

  return (
    <Panel
      className={className}
      title="프로젝트 현황"
      description="행을 누르면 화면을 떠나지 않고 오른쪽에서 상세를 봅니다"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <input aria-label="프로젝트 검색" placeholder="이름 검색" value={q} onChange={(e) => setQ(e.target.value)} className="h-8 w-36 rounded-md border border-line bg-surface px-2.5 text-xs focus:border-brand focus:outline-none" />
          <Segmented
            label="상태 필터"
            size="sm"
            value={status}
            onChange={setStatus}
            options={[
              { value: 'all', label: '전체' },
              { value: 'FAILED', label: '실패' },
              { value: 'ATTENTION', label: '확인 필요' },
              { value: 'NORMAL', label: '정상' },
            ]}
          />
        </div>
      }
    >
      {rows.length === 0 ? (
        <EmptyState title={overview.projects.length ? '조건에 맞는 프로젝트가 없습니다.' : '등록된 활성 프로젝트가 없습니다.'}>
          {overview.projects.length ? (
            <button type="button" className="text-brand-ink hover:underline" onClick={() => { setQ(''); setStatus('all'); }}>필터 초기화</button>
          ) : (
            <Link to="/projects" className="text-brand-ink hover:underline">프로젝트 등록하기</Link>
          )}
        </EmptyState>
      ) : (
        <div className="text-sm">
          <div aria-hidden className="hidden grid-cols-[minmax(0,1.6fr)_6.5rem_6rem_6rem_7rem_8rem_7rem] gap-3 border-b border-line pb-2 text-xs text-ink-mute md:grid">
            {['프로젝트', '상태', '최근 동기화', '마지막 실행', '건강 점수', '최근 추이', '다음 예정'].map((h) => (
              <span key={h}>{h}</span>
            ))}
          </div>
          <div role="list" aria-label="프로젝트 현황" className="divide-y divide-line">
            {rows.map((p) => {
              const full = byId.get(p.id);
              const c = cells.get(p.id);
              const h = health.get(p.id);
              return (
                <div key={p.id} role="listitem">
                <button
                  type="button"
                  onClick={() => setSelected(p.id)}
                  aria-label={`${p.name} 상세 열기`}
                  className="group -mx-2 grid w-[calc(100%+1rem)] grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-md px-2 py-3 text-left transition-colors hover:bg-raised md:grid-cols-[minmax(0,1.6fr)_6.5rem_6rem_6rem_7rem_8rem_7rem]"
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <ProjectIcon projectKey={full?.projectKey} category={p.category} name={p.name} size="sm" />
                    <span className="min-w-0">
                    <span className="block truncate font-medium text-ink group-hover:underline">{p.name}</span>
                    <span className="block truncate text-xs text-ink-mute" title={p.reason ?? ''}>{p.reason ?? CATEGORY_LABEL[p.category as ProjectCategory] ?? p.category}</span>
                    </span>
                  </span>
                  <span><StatusBadge status={p.status} /></span>
                  <span className="tabular text-xs text-ink-soft max-md:hidden">{fmtRelative(full?.lastSyncedAt)}</span>
                  <span className="tabular text-xs text-ink-soft max-md:hidden">{fmtRelative(p.lastRunAt)}</span>
                  <span className="max-md:hidden">{h ? <HealthBadge score={h.score} grade={h.grade} change={h.change} compact /> : <span className="text-xs text-ink-mute">-</span>}</span>
                  <span className="max-md:hidden">{c ? <Sparkline values={c.map((x) => x.success + x.failure + x.other)} label={`${p.name} 일별 실행`} width={112} height={24} color={c.some((x) => x.failure) ? CHART.warning : CHART.series1} /> : null}</span>
                  <span className="tabular text-xs text-ink-soft max-md:col-span-2">
                    <span className="md:hidden">다음 </span>
                    {fmtDateTime(p.nextExpectedAt)}
                  </span>
                </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {inspector}
    </Panel>
  );
}

function ProjectInspector({
  open,
  project,
  full,
  cells,
  onClose,
}: {
  open: boolean;
  project: OverviewDto['projects'][number] | undefined;
  full: ProjectDto | undefined;
  cells: StripCell[] | undefined;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const runs = useQuery({
    queryKey: ['runs', `projectId=${project?.id}&limit=8`],
    queryFn: () => get<RunRow[]>(`/api/runs?projectId=${project!.id}&limit=8`),
    enabled: open && !!project,
  });
  const test = useMutation({
    mutationFn: () => post<{ ok: boolean; message?: string }>(`/api/projects/${project!.id}/test-connection`),
    onSuccess: (r) => {
      toast(r.ok ? '연결 테스트 성공' : `연결 테스트 실패${r.message ? `: ${r.message}` : ''}`, r.ok ? 'ok' : 'fail');
      void qc.invalidateQueries({ queryKey: ['projects'] });
    },
    onError: (e) => toast(errorMessage(e), 'fail'),
  });
  if (!project) return null;
  const s = (cells ?? []).reduce((a, c) => ({ ok: a.ok + c.success, fail: a.fail + c.failure, other: a.other + c.other }), { ok: 0, fail: 0, other: 0 });
  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={560}
      eyebrow={`프로젝트 · ${CATEGORY_LABEL[project.category as ProjectCategory] ?? project.category}`}
      title={project.name}
      footer={
        <>
          {full?.repoOwner && (
            <Button loading={test.isPending} onClick={() => test.mutate()}>
              <PlugZap className="size-3.5" aria-hidden /> 연결 테스트
            </Button>
          )}
          <Link to={`/projects/${project.id}`} className="inline-flex h-8 items-center gap-1.5 rounded-md bg-ink px-3 text-label font-medium text-canvas hover:bg-ink/88">
            상세·수정 <ArrowUpRight className="size-3.5" aria-hidden />
          </Link>
        </>
      }
    >
      <div className="space-y-6">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={project.status} />
          {project.reason && <span className="text-xs text-ink-soft">{project.reason}</span>}
        </div>
        <KeyValues
          items={[
            { k: '저장소', v: full?.repoOwner ? <span className="mono">{full.repoOwner}/{full.repoName}</span> : '연결 안 됨' },
            { k: '감시 방식', v: full ? `${full.monitoringMode} · ${full.expectedCadence}` : '-' },
            { k: '최근 동기화', v: full?.lastSyncedAt ? `${fmtDateTime(full.lastSyncedAt)} (${fmtRelative(full.lastSyncedAt)})` : '-' },
            { k: '연결 상태', v: full?.lastSyncErrorCode ? <Badge tone="fail">{full.lastSyncErrorCode}</Badge> : <Badge tone="ok">오류 없음</Badge> },
            { k: 'Heartbeat', v: full?.hasHeartbeat ? '키 발급됨' : '사용 안 함' },
            { k: '마지막 성공', v: fmtDateTime(project.lastSuccessAt) },
            { k: '다음 예정', v: fmtDateTime(project.nextExpectedAt) },
          ]}
        />
        <section>
          <h3 className="eyebrow mb-2">성공 / 실패 · 최근 14일</h3>
          <div className="grid grid-cols-3 gap-2">
            <MiniStat label="성공" value={s.ok} cls="text-ok-ink" />
            <MiniStat label="실패" value={s.fail} cls="text-fail-ink" />
            <MiniStat label="기타" value={s.other} cls="text-ink-soft" />
          </div>
        </section>
        <section>
          <div className="mb-2 flex items-center justify-between">
            <h3 className="eyebrow">최근 실행</h3>
            <Link to={`/runs?projectId=${project.id}`} className="text-xs text-brand-ink hover:underline">전체</Link>
          </div>
          {runs.isLoading ? (
            <Loading rows={3} />
          ) : !runs.data?.length ? (
            <p className="text-xs text-ink-mute">실행 기록이 없습니다.</p>
          ) : (
            <ul className="divide-y divide-line">
              {runs.data.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-3 py-2">
                  <span className="min-w-0">
                    <span className="block truncate text-sm">{r.workflowName ?? r.sourceType}</span>
                    <span className="tabular text-xs text-ink-mute">{fmtDateTime(r.startedAt)} · {fmtDuration(r.durationSeconds)}</span>
                    {r.safeErrorMessage && <span className="block truncate text-xs text-fail-ink">{r.safeErrorMessage}</span>}
                  </span>
                  <Badge tone={runTone(r.status)}>{RUN_STATUS_LABEL[r.status as RunStatus] ?? r.status}</Badge>
                </li>
              ))}
            </ul>
          )}
        </section>
        <ProjectHealthPanel projectId={project.id} />
      </div>
    </Drawer>
  );
}

// =====================================================================
// 활동 타임라인(필터 + 상세 패널)
// =====================================================================
const FEED_FILTERS: { value: 'all' | FeedEvent['kind']; label: string }[] = [
  { value: 'all', label: '전체' },
  { value: 'run', label: '실행' },
  { value: 'incident', label: '장애' },
  { value: 'anomaly', label: '이상 징후' },
  { value: 'agent', label: 'AI 에이전트' },
  { value: 'report', label: '보고서' },
  { value: 'recovery', label: '복구' },
];

export function ActivityTimeline({ events, loading, className, limit = 14 }: { events: FeedEvent[]; loading: boolean; className?: string; limit?: number }) {
  const [filter, setFilter] = useState<(typeof FEED_FILTERS)[number]['value']>('all');
  const [open, setOpen] = useState<FeedEvent | null>(null);
  const counts = new Map<string, number>();
  for (const e of events) counts.set(e.kind, (counts.get(e.kind) ?? 0) + 1);
  const list = events.filter((e) => filter === 'all' || e.kind === filter).slice(0, limit);
  return (
    <Panel
      className={className}
      icon={<Activity aria-hidden />}
      title="최근 활동"
      actions={
        <div className="no-scrollbar flex max-w-full gap-1 overflow-x-auto" role="tablist" aria-label="이벤트 유형">
          {FEED_FILTERS.filter((f) => f.value === 'all' || counts.get(f.value)).map((f) => (
            <button
              key={f.value}
              type="button"
              role="tab"
              aria-selected={filter === f.value}
              onClick={() => setFilter(f.value)}
              className={cx('shrink-0 rounded-full px-2.5 py-1 text-xs transition-colors', filter === f.value ? 'bg-ink text-canvas' : 'text-ink-mute hover:bg-sunken hover:text-ink')}
            >
              {f.label}
              {f.value !== 'all' && <span className="tabular ml-1 opacity-60">{counts.get(f.value)}</span>}
            </button>
          ))}
        </div>
      }
    >
      {loading ? (
        <Loading rows={5} />
      ) : list.length === 0 ? (
        <EmptyState title="표시할 이벤트가 없습니다." />
      ) : (
        <ol className="relative -mx-2">
          <span aria-hidden className="absolute top-4 bottom-4 left-[17px] w-px bg-line" />
          {list.map((e) => {
            const M = KIND_META[e.kind];
            return (
              <li key={e.key}>
                <button type="button" onClick={() => setOpen(e)} className="group grid w-full grid-cols-[20px_48px_minmax(0,1fr)_auto] items-center gap-2 rounded-xl px-2 py-2 text-left transition-colors hover:bg-raised">
                  <span className="relative z-10 flex justify-center">
                    <span aria-hidden className={cx('size-2.5 rounded-full ring-4 ring-surface', toneDot(e.tone))} />
                  </span>
                  <span className="tabular text-[15px] text-ink-soft">{e.at ? fmtDateTime(e.at).slice(-5) : '--:--'}</span>
                  <span className="min-w-0">
                    <span className="block truncate text-[15px] text-ink">{e.title}</span>
                    <span className="block truncate text-xs text-ink-mute">{M.label}{e.detail ? ` · ${e.detail}` : ''}</span>
                  </span>
                  <Badge tone={e.tone}>{{ ok: '성공', fail: '실패', warn: '주의', brand: '진행', neutral: '정보' }[e.tone]}</Badge>
                </button>
              </li>
            );
          })}
        </ol>
      )}
      <Drawer
        open={!!open}
        onClose={() => setOpen(null)}
        eyebrow={open ? KIND_META[open.kind].label : ''}
        title={open?.title ?? ''}
        width={440}
        footer={
          open && (
            <Link to={open.to} className="inline-flex h-8 items-center gap-1.5 rounded-md bg-ink px-3 text-label font-medium text-canvas">
              관련 화면 열기 <ArrowUpRight className="size-3.5" aria-hidden />
            </Link>
          )
        }
      >
        {open && (
          <KeyValues
            items={[
              { k: '유형', v: KIND_META[open.kind].label },
              { k: '시각', v: `${fmtDateTime(open.at)} (${fmtRelative(open.at)})` },
              { k: '상태', v: <Badge tone={open.tone}>{{ ok: '정상·완료', fail: '실패·위험', warn: '주의·대기', brand: '진행 중', neutral: '정보' }[open.tone]}</Badge> },
              ...(open.detail ? [{ k: '내용', v: open.detail }] : []),
            ]}
          />
        )}
      </Drawer>
    </Panel>
  );
}

// =====================================================================
// 다음 운영(예정 실행 · 승인 대기 · 보고서)
// =====================================================================
export function NextOperations({ overview, tasks, ops, className }: { overview: OverviewDto; tasks: TaskDto[] | undefined; ops: OpsSummaryDto | undefined; className?: string }) {
  const now = Date.now();
  const upcoming = overview.projects
    .filter((p) => p.isActive && p.nextExpectedAt && new Date(p.nextExpectedAt).getTime() > now)
    .sort((a, b) => a.nextExpectedAt!.localeCompare(b.nextExpectedAt!))
    .slice(0, 4);
  const waiting = (tasks ?? []).filter((t) => t.status === 'WAITING_APPROVAL');
  const recovery = (ops?.recovery ?? []).filter((r) => r.state === 'awaiting_approval');
  return (
    <Panel className={className} icon={<CalendarClock aria-hidden />} title="다음 운영">
      <div className="space-y-5">
        <Group title="승인 대기" count={waiting.length + recovery.length} icon={<TriangleAlert className="size-3.5" aria-hidden />}>
          {waiting.length + recovery.length === 0 ? (
            <p className="text-xs text-ink-mute">승인을 기다리는 작업이 없습니다.</p>
          ) : (
            <>
              {waiting.slice(0, 3).map((t) => (
                <Row key={`t${t.id}`} to={`/agent/tasks/${t.id}`} title={t.command} meta={t.approvalExpiresAt ? `만료 ${fmtRelative(t.approvalExpiresAt)}` : 'AI 에이전트'} badge={<TaskStatusBadge status={t.status} />} />
              ))}
              {recovery.slice(0, 2).map((r) => (
                <Row key={`r${r.incidentId}`} to={`/incidents/${r.incidentId}`} title={r.title} meta={`복구 · ${r.runbookName ?? '조치'}`} badge={<Badge tone="warn">승인 대기</Badge>} />
              ))}
            </>
          )}
        </Group>
        <Group title="예정 실행" count={upcoming.length} icon={<GitBranch className="size-3.5" aria-hidden />}>
          {upcoming.length === 0 ? (
            <p className="text-xs text-ink-mute">예정된 실행이 없습니다.</p>
          ) : (
            upcoming.map((p) => <Row key={p.id} to={`/projects/${p.id}`} title={p.name} meta={fmtDateTime(p.nextExpectedAt)} badge={<span className="tabular text-xs text-ink-mute">{fmtRelative(p.nextExpectedAt)}</span>} />)
          )}
        </Group>
        <Group title="정기 보고서" icon={<FileText className="size-3.5" aria-hidden />}>
          <Row
            to={overview.todayReport ? `/reports/${overview.todayReport.reportDate}` : '/notifications'}
            title={`매일 ${DAILY_REPORT_TIME_LABEL} KST 카카오톡 보고서`}
            meta={overview.todayReport?.sentAt ? `발송 ${fmtDateTime(overview.todayReport.sentAt)}` : overview.todayReport?.error ?? '오늘 보고서 대기'}
            badge={
              <Badge tone={overview.todayReport?.status === 'sent' ? 'ok' : overview.todayReport?.status === 'failed' ? 'fail' : 'neutral'}>
                {overview.todayReport ? (overview.todayReport.status === 'sent' ? '발송 완료' : overview.todayReport.status === 'failed' ? '발송 실패' : overview.todayReport.status === 'skipped' ? '샘플 모드' : '처리 중') : '예정'}
              </Badge>
            }
          />
        </Group>
      </div>
    </Panel>
  );
}

function Group({ title, count, icon, children }: { title: string; count?: number; icon: ReactNode; children: ReactNode }) {
  return (
    <section>
      <h3 className="eyebrow mb-1.5 flex items-center gap-1.5">
        {icon}
        {title}
        {count !== undefined && <span className="tabular text-ink-soft">{count}</span>}
      </h3>
      <ul className="divide-y divide-line">{children}</ul>
    </section>
  );
}
function Row({ to, title, meta, badge }: { to: string; title: string; meta: string; badge: ReactNode }) {
  return (
    <li>
      <Link to={to} className="flex items-center justify-between gap-3 py-2 hover:text-ink">
        <span className="min-w-0">
          <span className="block truncate text-sm text-ink hover:underline">{title}</span>
          <span className="tabular block truncate text-xs text-ink-mute">{meta}</span>
        </span>
        <span className="shrink-0">{badge}</span>
      </Link>
    </li>
  );
}

/** 여러 데이터에서 활동 이벤트를 만든다(새 API 없음) */
export function buildFeed(o: OverviewDto | undefined, timeline: RunRow[] | undefined, ops: OpsSummaryDto | undefined, tasks: TaskDto[] | undefined): FeedEvent[] {
  const ev: FeedEvent[] = [];
  for (const r of timeline ?? [])
    ev.push({
      key: `run${r.id}`,
      at: r.startedAt,
      kind: 'run',
      tone: runTone(r.status),
      title: `${r.projectName} ${r.workflowName ?? (r.sourceType === 'heartbeat' ? 'Heartbeat' : '실행')}`,
      detail: `${RUN_STATUS_LABEL[r.status as RunStatus] ?? r.status}${r.sourceType === 'github_actions' ? ' · GitHub Actions' : r.sourceType === 'github_commits' ? ' · GitHub 커밋' : ''}`,
      to: `/runs?projectId=${r.projectId}`,
    });
  for (const i of o?.openIncidents ?? []) ev.push({ key: `inc${i.id}`, at: i.lastSeenAt, kind: 'incident', tone: i.severity === 'critical' || i.severity === 'high' ? 'fail' : 'warn', title: i.title, detail: `반복 ${i.occurrenceCount}회 · 미해결`, to: `/incidents/${i.id}` });
  for (const a of ops?.anomalies ?? []) ev.push({ key: `an${a.id}`, at: a.lastDetectedAt, kind: 'anomaly', tone: a.severity === 'CRITICAL' ? 'fail' : a.severity === 'WARNING' ? 'warn' : 'neutral', title: a.title, detail: a.projectName, to: `/anomalies/${a.id}` });
  for (const a of ops?.analyses ?? []) ev.push({ key: `ai${a.id}`, at: a.completedAt ?? a.requestedAt, kind: 'analysis', tone: 'brand', title: a.incidentTitle ?? `장애 #${a.incidentId} 분석`, detail: a.summary || undefined, to: `/incidents/${a.incidentId}` });
  for (const r of ops?.recovery ?? []) ev.push({ key: `rc${r.incidentId}`, at: null, kind: 'recovery', tone: r.state === 'verifying' ? 'brand' : 'warn', title: r.title, detail: r.state === 'verifying' ? '복구 결과 확인 중' : '복구 승인 대기', to: `/incidents/${r.incidentId}` });
  for (const t of (tasks ?? []).slice(0, 10))
    ev.push({
      key: `ag${t.id}`,
      at: t.completedAt ?? t.createdAt,
      kind: 'agent',
      tone: t.status === 'SUCCEEDED' ? 'ok' : t.status === 'FAILED' ? 'fail' : t.status === 'WAITING_APPROVAL' || t.status === 'PARTIAL' ? 'warn' : ['RUNNING', 'QUEUED', 'VERIFYING'].includes(t.status) ? 'brand' : 'neutral',
      title: t.command,
      detail: t.summary || t.intentLabel,
      to: `/agent/tasks/${t.id}`,
    });
  if (o?.todayReport) ev.push({ key: `rep${o.todayReport.reportDate}`, at: o.todayReport.sentAt, kind: 'report', tone: o.todayReport.status === 'sent' ? 'ok' : o.todayReport.status === 'failed' ? 'fail' : 'neutral', title: `${o.todayReport.reportDate} 일일 보고서`, detail: o.todayReport.status === 'sent' ? '카카오톡 발송 완료' : o.todayReport.error ?? o.todayReport.status, to: `/reports/${o.todayReport.reportDate}` });
  return ev.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
}
