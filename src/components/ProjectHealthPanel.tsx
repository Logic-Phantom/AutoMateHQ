import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { HEALTH_PERIODS } from '@shared/ops';
import { errorMessage, get } from '@/lib/api';
import type { ProjectHealthDto } from '@/types/ops';
import { CHART, ChartTooltip } from './charts';
import { ErrorBox, Loading, Panel, cx } from './ui';
import { FilterTabs, HealthBadge } from './ops';

interface Resp {
  health: ProjectHealthDto | null;
  history: { date: string; score: number | null }[];
  message?: string;
}

/** 프로젝트 상세의 건강 점수: 항목별 점수·근거·감점 사유·추이·개선 권장 */
export function ProjectHealthPanel({ projectId }: { projectId: number }) {
  const [days, setDays] = useState<'7' | '14' | '30'>('14');
  const q = useQuery({
    queryKey: ['project-health', projectId, days],
    queryFn: () => get<Resp>(`/api/projects/${projectId}/health?days=${days}`),
  });
  return (
    <Panel
      title="건강 점수(참고 지표)"
      className="mt-4"
      actions={
        <FilterTabs
          label="평가 기간"
          value={days}
          onChange={setDays}
          options={HEALTH_PERIODS.map((d) => ({ value: String(d) as '7' | '14' | '30', label: `${d}일` }))}
        />
      }
    >
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorBox message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
      ) : !q.data?.health ? (
        <p className="text-sm text-ink-mute">{q.data?.message}</p>
      ) : (
        <HealthBody h={q.data.health} history={q.data.history} />
      )}
    </Panel>
  );
}

function HealthBody({ h, history }: { h: ProjectHealthDto; history: Resp['history'] }) {
  const points = history.filter((x) => x.score !== null);
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <div className="space-y-2">
        <div className="flex flex-wrap items-baseline gap-3">
          {h.score === null ? (
            <span className="text-title font-semibold text-ink-mute">평가 데이터 부족</span>
          ) : (
            <span className="tabular text-metric font-semibold">{h.score}</span>
          )}
          <HealthBadge score={h.score} grade={h.grade} change={h.change} reason={h.insufficientReason} />
        </div>
        <p className="text-xs text-ink-mute">
          평가 시점 {h.computedAt.slice(0, 16).replace('T', ' ')}Z · 평가 가능 범위 {h.evaluableWeight}/100점(데이터
          없는 항목은 빼고 정규화)
          {h.previousScore !== null && ` · 이전(${h.previousDate}) ${h.previousScore}점`}
        </p>
        {h.insufficientReason && <p className="text-sm text-warn-ink">{h.insufficientReason}</p>}
        {points.length >= 2 && (
          <div
            className="h-32"
            role="img"
            aria-label={`건강 점수 추이 ${points.map((p) => `${p.date} ${p.score}`).join(', ')}`}
          >
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={points} margin={{ top: 6, right: 6, left: -24, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke={CHART.grid} />
                <XAxis
                  dataKey="date"
                  tickFormatter={(d: string) => d.slice(5)}
                  tickLine={false}
                  axisLine={{ stroke: CHART.axis }}
                  tick={{ fill: CHART.inkMute, fontSize: 10 }}
                  minTickGap={16}
                />
                <YAxis
                  domain={[0, 100]}
                  tickLine={false}
                  axisLine={false}
                  tick={{ fill: CHART.inkMute, fontSize: 10 }}
                  width={34}
                />
                <Tooltip
                  content={({ active, payload, label }) => (
                    <ChartTooltip
                      active={active}
                      label={String(label ?? '')}
                      rows={(payload ?? []).map((p) => ({
                        name: '점수',
                        value: String(p.value),
                        color: CHART.series1,
                      }))}
                    />
                  )}
                />
                <Line
                  dataKey="score"
                  stroke={CHART.series1}
                  strokeWidth={2}
                  dot={{ r: 3, fill: CHART.series1, stroke: CHART.surface, strokeWidth: 2 }}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
        {h.recommendations.length > 0 && (
          <div>
            <h3 className="mb-1 text-xs font-semibold text-ink-soft">개선 권장</h3>
            <ul className="list-disc space-y-0.5 pl-5 text-sm">
              {h.recommendations.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <ul className="space-y-2.5 text-sm">
        {h.components.map((c) => (
          <li key={c.key}>
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-medium">{c.label}</span>
              <span className={cx('tabular text-xs', c.points === null ? 'text-ink-mute' : 'text-ink')}>
                {c.points === null ? '평가 불가' : `${c.points} / ${c.weight}`}
              </span>
            </div>
            <div className="mt-1 h-1.5 rounded-full bg-sunken" aria-hidden>
              {c.ratio !== null && (
                <div
                  className="h-full rounded-full"
                  style={{
                    width: `${Math.round(c.ratio * 100)}%`,
                    background:
                      c.ratio >= 0.9
                        ? CHART.good
                        : c.ratio >= 0.7
                          ? CHART.series1
                          : c.ratio >= 0.5
                            ? CHART.warning
                            : CHART.critical,
                  }}
                />
              )}
            </div>
            <p className="mt-0.5 text-xs text-ink-mute">
              {c.basis}
              {c.deductions.length ? ` · 감점: ${c.deductions.join(', ')}` : ''}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}
