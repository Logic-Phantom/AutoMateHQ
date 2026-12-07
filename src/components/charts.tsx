import type { ReactNode } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { cx } from './ui';

/**
 * 차트 공용 조각(dataviz 기준).
 * - 상태색(정상/실패/확인 필요/확인 불가)은 예약 색이며 항상 라벨·범례와 함께 쓴다.
 * - 텍스트는 시리즈 색을 입지 않는다(잉크 토큰만).
 * - 막대 끝 4px 라운드, 선 2px, 마커 8px + 2px 표면 링, 그리드는 1px 실선 헤어라인.
 */
// 값은 styles/index.css의 토큰만 참조한다(색을 두 곳에서 관리하지 않는다). SVG fill/stroke도 CSS 변수를 받는다.
export const CHART = {
  surface: 'var(--color-surface)',
  grid: 'var(--color-line)',
  axis: 'var(--color-line-strong)',
  ink: 'var(--color-ink)',
  inkSoft: 'var(--color-ink-soft)',
  inkMute: 'var(--color-ink-mute)',
  series1: 'var(--color-brand)',
  series1Wash: 'var(--color-series1-wash)',
  good: 'var(--color-ok)',
  critical: 'var(--color-fail)',
  warning: 'var(--color-warn)',
  neutral: 'var(--color-line-strong)',
  hoverWash: 'var(--color-hover-wash)',
};

export const STATUS_COLOR: Record<string, string> = {
  NORMAL: CHART.good,
  FAILED: CHART.critical,
  ATTENTION: CHART.warning,
  UNKNOWN: CHART.neutral,
};

/** 범례 한 줄: 색 표시는 마크(점) 옆에, 텍스트는 잉크색 */
export function Legend({ items }: { items: { label: string; color: string; value?: ReactNode }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-soft">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-1.5">
          <span aria-hidden className="inline-block size-2 rounded-[2px]" style={{ background: i.color }} />
          {i.label}
          {i.value !== undefined && <span className="tabular font-medium text-ink">{i.value}</span>}
        </li>
      ))}
    </ul>
  );
}

/** 하나의 전체를 나눈 막대(얇은 형). 값이 0인 부분은 그리지 않는다. */
export function SegmentedBar({ parts, label, height = 8 }: { parts: { key: string; label: string; value: number; color: string }[]; label: string; height?: number }) {
  const total = parts.reduce((s, p) => s + p.value, 0);
  const visible = parts.filter((p) => p.value > 0);
  return (
    <div role="img" aria-label={`${label}: ${parts.map((p) => `${p.label} ${p.value}`).join(', ')}`} className="flex w-full gap-[2px]" style={{ height }}>
      {total === 0 ? (
        <div className="h-full w-full rounded-full bg-sunken" />
      ) : (
        visible.map((p, i) => (
          <div
            key={p.key}
            title={`${p.label} ${p.value}개 (${Math.round((p.value / total) * 100)}%)`}
            className={cx('h-full', i === 0 && 'rounded-l-full', i === visible.length - 1 && 'rounded-r-full')}
            style={{ width: `${(p.value / total) * 100}%`, background: p.color }}
          />
        ))
      )}
    </div>
  );
}

/** 작은 추세선(스파크라인). 단일 시리즈, 마지막 점만 강조. */
export function Sparkline({
  values,
  color = CHART.series1,
  width = 96,
  height = 28,
  label,
  fluid,
}: {
  values: number[];
  color?: string;
  width?: number;
  height?: number;
  label: string;
  /** 부모 폭에 맞춰 늘린다(선 굵기는 유지, 끝점 표시는 생략) */
  fluid?: boolean;
}) {
  if (values.length < 2) return null;
  const max = Math.max(1, ...values);
  const step = (width - 6) / (values.length - 1);
  const pts = values.map((v, i) => [3 + i * step, height - 3 - (v / max) * (height - 6)] as const);
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const last = pts[pts.length - 1]!;
  return (
    <svg
      role="img"
      aria-label={`${label}: ${values.join(', ')}`}
      width={fluid ? '100%' : width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio={fluid ? 'none' : undefined}
      className="block overflow-visible"
    >
      <path d={`${d} L${last[0]},${height - 3} L3,${height - 3} Z`} fill={color} opacity={0.1} />
      <path d={d} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      {!fluid && <circle cx={last[0]} cy={last[1]} r={4} fill={color} stroke={CHART.surface} strokeWidth={2} />}
    </svg>
  );
}

export interface StripCell {
  date: string;
  success: number;
  failure: number;
  other: number;
}

/** 프로젝트별 일자 스트립: 날짜마다 한 칸, 그날 결과를 상태색으로. 색만으로 구분하지 않도록 툴팁·범례를 함께 둔다. */
export function RunStrip({ cells, name }: { cells: StripCell[]; name: string }) {
  return (
    <div role="img" aria-label={`${name} 최근 ${cells.length}일 실행 결과`} className="flex gap-[2px]">
      {cells.map((c) => {
        const total = c.success + c.failure + c.other;
        const color = total === 0 ? CHART.grid : c.failure > 0 && c.success === 0 ? CHART.critical : c.failure > 0 ? CHART.warning : c.success > 0 ? CHART.good : CHART.neutral;
        const text =
          total === 0 ? '실행 없음' : `성공 ${c.success} · 실패 ${c.failure}${c.other ? ` · 기타 ${c.other}` : ''}${c.failure > 0 && c.success > 0 ? ' (실패 후 복구)' : ''}`;
        return <span key={c.date} title={`${c.date.slice(5).replace('-', '/')} ${text}`} className="h-5 w-[7px] rounded-[2px]" style={{ background: color }} />;
      })}
    </div>
  );
}

export const STRIP_LEGEND = [
  { label: '성공', color: CHART.good },
  { label: '실패 후 복구', color: CHART.warning },
  { label: '실패', color: CHART.critical },
  { label: '실행 없음', color: CHART.grid },
];

/** recharts 툴팁 내용 */
export function ChartTooltip({
  active,
  label,
  rows,
}: {
  active?: boolean;
  label?: ReactNode;
  rows: { name: string; value: ReactNode; color: string }[];
}) {
  if (!active) return null;
  return (
    <div className="rounded-xl border border-line/70 bg-surface px-3 py-2 text-xs shadow-pop">
      {label !== undefined && <p className="mb-1 font-medium text-ink">{label}</p>}
      <ul className="space-y-0.5">
        {rows.map((r) => (
          <li key={r.name} className="flex items-center justify-between gap-4 text-ink-soft">
            <span className="flex items-center gap-1.5">
              <span aria-hidden className="inline-block size-2 rounded-[2px]" style={{ background: r.color }} />
              {r.name}
            </span>
            <span className="tabular font-medium text-ink">{r.value}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 일별 누적 막대(한 축). 시리즈 색은 상태색만 쓰고, 범례는 호출하는 쪽 Panel 머리에 둔다. */
export function DailyStackChart({
  data,
  series,
  unit = '건',
  height = 176,
  label,
}: {
  data: Record<string, number | string>[];
  series: { key: string; label: string; color: string }[];
  unit?: string;
  height?: number;
  label: string;
}) {
  const shortDate = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  return (
    <div style={{ height }} role="img" aria-label={label}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 6, right: 0, left: -22, bottom: 0 }} barCategoryGap="30%">
          <CartesianGrid vertical={false} stroke={CHART.grid} />
          <XAxis
            dataKey="date"
            tickFormatter={(d: string) => shortDate(String(d))}
            tickLine={false}
            axisLine={{ stroke: CHART.axis }}
            tick={{ fill: CHART.inkMute, fontSize: 11 }}
            interval="preserveStartEnd"
            minTickGap={14}
          />
          <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fill: CHART.inkMute, fontSize: 11 }} width={40} />
          <Tooltip
            cursor={{ fill: CHART.hoverWash }}
            content={({ active, payload, label: l }) => (
              <ChartTooltip
                active={active}
                label={l ? shortDate(String(l)) : undefined}
                rows={(payload ?? []).map((p) => ({ name: String(p.name), value: `${p.value}${unit}`, color: String(p.color) }))}
              />
            )}
          />
          {series.map((s, i) => (
            <Bar
              key={s.key}
              dataKey={s.key}
              name={s.label}
              stackId="s"
              fill={s.color}
              maxBarSize={22}
              isAnimationActive={false}
              stroke={CHART.surface}
              strokeWidth={1}
              radius={i === series.length - 1 ? [4, 4, 0, 0] : undefined}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** 최근 n일 날짜 키(로컬 YYYY-MM-DD) */
export function lastDays(n: number, now = new Date()): string[] {
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(now.getTime() - (n - 1 - i) * 86_400_000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });
}

/** ISO 시각 → 로컬 날짜 키 */
export function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 가로 막대 목록(크기 비교). 막대는 한 색, 값은 잉크색 숫자로 오른쪽에 */
export function BarList({ items, unit = '', color = CHART.series1 }: { items: { label: string; value: number; hint?: string }[]; unit?: string; color?: string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <ul className="space-y-2.5">
      {items.map((i) => (
        <li key={i.label} title={i.hint} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3 text-xs">
          <span className="truncate text-ink-soft">{i.label}</span>
          <span className="h-1.5 overflow-hidden rounded-full bg-sunken">
            <span className="block h-full rounded-full" style={{ width: `${(i.value / max) * 100}%`, background: color }} />
          </span>
          <span className="tabular w-10 text-right font-medium text-ink">
            {i.value}
            {unit}
          </span>
        </li>
      ))}
    </ul>
  );
}
