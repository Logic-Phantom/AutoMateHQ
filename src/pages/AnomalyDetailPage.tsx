import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { ArrowUpRight } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ANOMALY_STATUS_LABEL, ANOMALY_TYPE_LABEL } from '@shared/ops';
import { errorMessage, get, post } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import type { AnomalyDetailDto } from '@/types/ops';
import { CHART, ChartTooltip } from '@/components/charts';
import { Badge, Button, EmptyState, ErrorBox, Loading, Notice, PageHeader, Panel } from '@/components/ui';
import { fmtValue, RiskBadge, RunbookAction, SeverityBadge } from '@/components/ops';

export function AnomalyDetailPage() {
  const id = Number(useParams().id);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['anomaly', id], queryFn: () => get<AnomalyDetailDto>(`/api/anomalies/${id}`) });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['anomaly', id] });
    void qc.invalidateQueries({ queryKey: ['anomalies'] });
    void qc.invalidateQueries({ queryKey: ['ops-summary'] });
  };
  const act = useMutation({
    mutationFn: (action: string) => post(`/api/anomalies/${id}/${action}`, {}),
    onSuccess: refresh,
  });
  const escalate = useMutation({
    mutationFn: () => post<{ incidentId: number | null }>(`/api/anomalies/${id}/escalate`, {}),
    onSuccess: (r) => {
      refresh();
      if (r.incidentId) navigate(`/incidents/${r.incidentId}`);
    },
  });

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  const { anomaly: a, observations, history, incident, runbooks, rule } = q.data!;
  const chart = [
    { name: '기준값', value: a.baselineValue ?? 0, fill: CHART.neutral },
    {
      name: '현재값',
      value: a.currentValue ?? 0,
      fill: a.severity === 'CRITICAL' ? CHART.critical : a.severity === 'WARNING' ? CHART.warning : CHART.series1,
    },
  ];
  const active = a.status !== 'resolved';

  return (
    <>
      <PageHeader
        title={a.title}
        description={
          <>
            <Link to={`/projects/${a.projectId}`} className="hover:underline">
              {a.projectName}
            </Link>{' '}
            · {ANOMALY_TYPE_LABEL[a.type]} · 최초 {fmtDateTime(a.firstDetectedAt)} · 최근{' '}
            {fmtDateTime(a.lastDetectedAt)} · {a.occurrenceCount}회
          </>
        }
        actions={
          <>
            <SeverityBadge severity={a.severity} />
            <Badge>{ANOMALY_STATUS_LABEL[a.status]}</Badge>
          </>
        }
      />
      {a.statusNote && <Notice>{a.statusNote}</Notice>}
      <div className="mt-3 flex flex-wrap gap-2">
        {a.status === 'open' && (
          <Button onClick={() => act.mutate('acknowledge')} loading={act.isPending && act.variables === 'acknowledge'}>
            확인
          </Button>
        )}
        {active && a.status !== 'ignored' && (
          <Button
            variant="ghost"
            onClick={() => act.mutate('ignore')}
            loading={act.isPending && act.variables === 'ignore'}
          >
            무시
          </Button>
        )}
        {a.status === 'ignored' && (
          <Button variant="ghost" onClick={() => act.mutate('reopen')}>
            무시 해제
          </Button>
        )}
        {active && (
          <Button onClick={() => act.mutate('resolve')} loading={act.isPending && act.variables === 'resolve'}>
            해결
          </Button>
        )}
        {active && !incident && (
          <Button variant="primary" onClick={() => escalate.mutate()} loading={escalate.isPending}>
            장애로 등록하고 AI 분석
          </Button>
        )}
        {incident && (
          <Link
            to={`/incidents/${incident.id}`}
            className="inline-flex h-8 items-center gap-1 rounded-md border border-line-strong px-3 text-label font-medium hover:bg-sunken"
          >
            관련 장애 #{incident.id}·AI 분석 <ArrowUpRight className="size-3.5" aria-hidden />
          </Link>
        )}
      </div>
      <p className="mt-1 text-xs text-ink-mute">
        확인·무시·해결은 상태만 바꾸며 감지 기록은 지우지 않습니다. 무시한 항목은 다시 감지돼도 알리지 않습니다.
      </p>
      {(act.error || escalate.error) && <ErrorBox message={errorMessage(act.error ?? escalate.error)} />}

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Panel title="기준값과 현재값">
          {a.baselineValue === null && a.currentValue === null ? (
            <p className="text-sm text-ink-mute">수치 비교가 없는 유형입니다.</p>
          ) : (
            <div
              className="h-40"
              role="img"
              aria-label={`기준값 ${fmtValue(a.baselineValue, a.unit)}, 현재값 ${fmtValue(a.currentValue, a.unit)}`}
            >
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chart} layout="vertical" margin={{ top: 4, right: 16, left: 8, bottom: 0 }}>
                  <CartesianGrid horizontal={false} stroke={CHART.grid} />
                  <XAxis
                    type="number"
                    tickLine={false}
                    axisLine={{ stroke: CHART.axis }}
                    tick={{ fill: CHART.inkMute, fontSize: 11 }}
                  />
                  <YAxis
                    type="category"
                    dataKey="name"
                    tickLine={false}
                    axisLine={false}
                    tick={{ fill: CHART.inkSoft, fontSize: 12 }}
                    width={56}
                  />
                  <Tooltip
                    cursor={{ fill: CHART.hoverWash }}
                    content={({ active, payload }) => (
                      <ChartTooltip
                        active={active}
                        rows={(payload ?? []).map((p) => ({
                          name: String(p.payload.name),
                          value: fmtValue(Number(p.value), a.unit),
                          color: String(p.payload.fill),
                        }))}
                      />
                    )}
                  />
                  <Bar dataKey="value" isAnimationActive={false} radius={[0, 4, 4, 0]} maxBarSize={22}>
                    {chart.map((c) => (
                      <Cell key={c.name} fill={c.fill} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          <p className="mt-2 text-sm">
            기준 {fmtValue(a.baselineValue, a.unit)} → 현재 <strong>{fmtValue(a.currentValue, a.unit)}</strong>
          </p>
          {rule && <p className="mt-1 text-xs text-ink-mute">판정 기준: {rule}</p>}
        </Panel>
        <Panel title="감지 근거">
          <pre className="max-h-64 overflow-auto rounded-md bg-sunken px-3 py-2 text-xs whitespace-pre-wrap break-all text-ink-soft">
            {JSON.stringify(a.evidence, null, 2)}
          </pre>
          <p className="mt-2 text-sm">
            <span className="text-ink-mute">권장 조치:</span> {a.recommendedAction}
          </p>
        </Panel>
        <Panel title="권장 Runbook">
          {runbooks.length === 0 ? (
            <p className="text-sm text-ink-mute">연결된 Runbook이 없습니다.</p>
          ) : (
            <ul className="divide-y divide-line text-sm">
              {runbooks.map((rb) => (
                <li key={rb.key} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>
                    <span className="font-medium">{rb.name}</span> <RiskBadge risk={rb.risk} />
                    <span className="block text-xs text-ink-mute">{rb.description}</span>
                  </span>
                  {rb.risk === 'LOW' ? (
                    <RunbookAction
                      rb={rb}
                      target={{
                        projectId: a.projectId,
                        anomalyId: a.id,
                        incidentId: incident?.id ?? null,
                        label: `${a.projectName} · ${a.title}`,
                      }}
                      onDone={refresh}
                    />
                  ) : (
                    <span className="text-xs text-ink-mute">장애 상세에서 승인 후 실행</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel title="탐지 이력">
          {observations.length === 0 ? (
            <EmptyState title="탐지 기록이 없습니다." />
          ) : (
            <ol className="space-y-1 text-xs">
              {observations.map((o, i) => (
                <li key={i} className="tabular flex justify-between gap-2">
                  <span>
                    {fmtDateTime(o.detectedAt)} · {o.severity}
                  </span>
                  <span className="text-ink-soft">
                    {fmtValue(o.baselineValue, a.unit)} → {fmtValue(o.currentValue, a.unit)}
                  </span>
                </li>
              ))}
            </ol>
          )}
          {history.length > 0 && (
            <>
              <h3 className="mt-3 mb-1 text-xs font-semibold text-ink-soft">같은 유형의 이전 기록</h3>
              <ul className="space-y-1 text-xs">
                {history.map((h) => (
                  <li key={h.id}>
                    <Link to={`/anomalies/${h.id}`} className="hover:underline">
                      {fmtDateTime(h.firstDetectedAt)} · {h.title}
                    </Link>{' '}
                    <Badge>{ANOMALY_STATUS_LABEL[h.status]}</Badge>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Panel>
      </div>
    </>
  );
}
