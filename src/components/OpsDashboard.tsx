import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { HEALTH_GRADE_LABEL, HEALTH_GRADES } from '@shared/ops';
import { errorMessage, get } from '@/lib/api';
import { fmtDateTime, fmtRelative } from '@/lib/format';
import type { OpsSummaryDto } from '@/types/ops';
import { AutomationRuns } from './AutomationRuns';
import { CHART, ChartTooltip, Legend, SegmentedBar } from './charts';
import { DAILY_SYNC_ID } from './overview';
import { Badge, EmptyState, ErrorBox, Loading, Panel, cx } from './ui';
import { AnalysisStatusBadge, HealthBadge, IntegrationStateBadge, SeverityBadge } from './ops';

export const useOpsSummary = () =>
  useQuery({
    queryKey: ['ops-summary'],
    queryFn: () => get<OpsSummaryDto>('/api/ops/summary'),
    refetchInterval: 120_000,
  });

const short = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const GRADE_COLOR: Record<string, string> = {
  EXCELLENT: CHART.good,
  GOOD: CHART.series1,
  NORMAL: CHART.neutral,
  WARNING: CHART.warning,
  CRITICAL: CHART.critical,
  INSUFFICIENT: CHART.grid,
};

function Kpi({
  label,
  value,
  sub,
  to,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  to: string;
  tone?: 'fail' | 'warn';
}) {
  return (
    <Link to={to} className="block min-w-0 bg-surface px-4 py-3.5 transition-colors hover:bg-sunken/50">
      <p className="text-xs font-medium whitespace-nowrap text-ink-mute">{label}</p>
      <p
        className={cx(
          'metric mt-1.5 text-[22px] leading-none font-semibold',
          tone === 'fail' ? 'text-fail-ink' : tone === 'warn' ? 'text-warn-ink' : 'text-ink',
        )}
      >
        {value}
      </p>
      {sub && <p className="mt-0.5 truncate text-xs text-ink-mute">{sub}</p>}
    </Link>
  );
}

/** 대시보드 2행: AI Operations KPI(각 칸에서 상세 화면으로 이동) */
export function OpsKpiRow() {
  const q = useOpsSummary();
  if (q.isLoading)
    return (
      <div className="mt-3">
        <Loading rows={2} label="AI 운영 요약 불러오는 중…" />
      </div>
    );
  if (q.error)
    return (
      <div className="mt-3">
        <ErrorBox
          message={`AI 운영 요약을 불러오지 못했습니다: ${errorMessage(q.error)}`}
          onRetry={() => void q.refetch()}
        />
      </div>
    );
  const k = q.data!.kpi;
  return (
    <section aria-label="AI 운영 지표" className="card mt-4 grid grid-cols-2 gap-px overflow-hidden bg-line sm:grid-cols-4 xl:grid-cols-8">
      <Kpi
        label="평균 건강 점수"
        value={k.healthAverage === null ? '-' : String(k.healthAverage)}
        sub={k.healthAverage === null ? '평가 데이터 부족' : '최근 14일'}
        to="/projects"
      />
      <Kpi
        label="신규 이상 징후"
        value={String(k.newAnomalies24h)}
        sub={`미해결 ${k.openAnomalies} · 심각 ${k.criticalAnomalies}`}
        to="/anomalies"
        tone={k.criticalAnomalies ? 'fail' : k.newAnomalies24h ? 'warn' : undefined}
      />
      <Kpi
        label="미해결 장애"
        value={String(k.openIncidents)}
        to="/incidents"
        tone={k.openIncidents ? 'warn' : undefined}
      />
      <Kpi label="AI 분석 진행" value={String(k.analysesInFlight)} sub="요청됨·수집 중" to="/incidents" />
      <Kpi
        label="복구 조치 대기"
        value={String(k.recoveryAwaiting)}
        sub={`결과 확인 중 ${k.recoveryVerifying}`}
        to="/runbooks"
        tone={k.recoveryAwaiting ? 'warn' : undefined}
      />
      <Kpi
        label="복구 성공률"
        value={k.recoverySuccessRate === null ? '-' : `${k.recoverySuccessRate}%`}
        sub={`최근 30일 판정 ${k.recoveryDecided}건`}
        to="/runbooks"
      />
      <Kpi
        label="연동 만료 예정"
        value={String(k.expiringIntegrations)}
        sub="30일 이내"
        to="/integrations"
        tone={k.expiringIntegrations ? 'warn' : undefined}
      />
      <Kpi
        label="이상 징후 추이"
        value={String(q.data!.anomalyTrend.reduce((s, d) => s + d.INFO + d.WARNING + d.CRITICAL, 0))}
        sub="최근 14일 감지"
        to="/anomalies"
      />
    </section>
  );
}

/** 대시보드 하단: AI 분석 요약 · 이상 징후 모니터 · 복구 센터 · 프로젝트 건강 · 연동 상태 */
export function OpsSections() {
  const q = useOpsSummary();
  if (q.isLoading || q.error || !q.data) return null;
  const d = q.data;
  const trendTotal = d.anomalyTrend.reduce((s, x) => s + x.INFO + x.WARNING + x.CRITICAL, 0);
  const dist = HEALTH_GRADES.map((g) => ({
    key: g,
    label: HEALTH_GRADE_LABEL[g],
    value: d.health.summary.distribution[g] ?? 0,
    color: GRADE_COLOR[g]!,
  }));
  const insufficient = d.health.summary.distribution.INSUFFICIENT ?? 0;

  return (
    <section aria-label="AI 운영" className="mt-10">
      <div className="mb-4 flex items-end justify-between border-t border-line pt-8">
        <div>
          <p className="eyebrow">AI 운영</p>
          <h2 className="mt-1 text-2xl font-semibold tracking-tight">분석 · 이상 징후 · 복구 · 연동</h2>
        </div>
      </div>
    <AutomationRuns items={d.automations} />
    <div className="grid gap-4 lg:grid-cols-2">
      <Panel
        title="AI 분석 요약"
        actions={
          <Link to="/incidents" className="text-xs text-brand-ink hover:underline">
            장애 관리
          </Link>
        }
      >
        {d.analyses.length === 0 ? (
          <EmptyState title="아직 AI 분석 기록이 없습니다.">
            장애 상세에서 ‘AI 분석 시작’을 누르면 원인 후보와 권장 조치가 여기에 요약됩니다.
          </EmptyState>
        ) : (
          <ul className="divide-y divide-line text-sm">
            {d.analyses.slice(0, 5).map((a) => (
              <li key={a.id} className="py-2">
                <div className="flex items-start justify-between gap-2">
                  <Link to={`/incidents/${a.incidentId}`} className="line-clamp-1 font-medium hover:underline">
                    {a.incidentTitle ?? `장애 #${a.incidentId}`}
                  </Link>
                  <AnalysisStatusBadge status={a.status} />
                </div>
                <p className="line-clamp-2 text-xs text-ink-soft">{a.summary || '요약 없음'}</p>
                <p className="tabular text-xs text-ink-mute">{fmtRelative(a.requestedAt)}</p>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel
        title="이상 징후 모니터"
        actions={
          <Link to="/anomalies" className="text-xs text-brand-ink hover:underline">
            전체
          </Link>
        }
      >
        {trendTotal > 0 && (
          <div className="mb-3">
            <div
              className="h-28"
              role="img"
              aria-label={`최근 14일 이상 징후 감지 추이. ${d.anomalyTrend.map((x) => `${short(x.date)} ${x.INFO + x.WARNING + x.CRITICAL}건`).join(', ')}`}
            >
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={d.anomalyTrend}
                  // 개요의 실행 추이와 같은 날짜에서 툴팁이 함께 움직인다(크로스헤어 동기화)
                  syncId={DAILY_SYNC_ID}
                  syncMethod="value"
                  margin={{ top: 4, right: 4, left: -24, bottom: 0 }}
                  barCategoryGap="28%"
                >
                  <CartesianGrid vertical={false} stroke={CHART.grid} />
                  <XAxis
                    dataKey="date"
                    tickFormatter={short}
                    tickLine={false}
                    axisLine={{ stroke: CHART.axis }}
                    tick={{ fill: CHART.inkMute, fontSize: 10 }}
                    interval="preserveStartEnd"
                    minTickGap={16}
                  />
                  <YAxis
                    allowDecimals={false}
                    tickLine={false}
                    axisLine={false}
                    tick={{ fill: CHART.inkMute, fontSize: 10 }}
                    width={34}
                  />
                  <Tooltip
                    cursor={{ fill: CHART.hoverWash }}
                    content={({ active, payload, label }) => (
                      <ChartTooltip
                        active={active}
                        label={label ? short(String(label)) : undefined}
                        rows={(payload ?? []).map((p) => ({
                          name: String(p.name),
                          value: `${p.value}건`,
                          color: String(p.color),
                        }))}
                      />
                    )}
                  />
                  <Bar
                    dataKey="CRITICAL"
                    name="심각"
                    stackId="a"
                    fill={CHART.critical}
                    isAnimationActive={false}
                    maxBarSize={18}
                    stroke={CHART.surface}
                    strokeWidth={1}
                  />
                  <Bar
                    dataKey="WARNING"
                    name="주의"
                    stackId="a"
                    fill={CHART.warning}
                    isAnimationActive={false}
                    maxBarSize={18}
                    stroke={CHART.surface}
                    strokeWidth={1}
                  />
                  <Bar
                    dataKey="INFO"
                    name="참고"
                    stackId="a"
                    fill={CHART.neutral}
                    isAnimationActive={false}
                    maxBarSize={18}
                    radius={[3, 3, 0, 0]}
                    stroke={CHART.surface}
                    strokeWidth={1}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <Legend
              items={[
                { label: '심각', color: CHART.critical },
                { label: '주의', color: CHART.warning },
                { label: '참고', color: CHART.neutral },
              ]}
            />
          </div>
        )}
        {d.anomalies.length === 0 ? (
          <p className="text-sm text-ink-mute">미해결 이상 징후가 없습니다.</p>
        ) : (
          <ul className="divide-y divide-line text-sm">
            {d.anomalies.slice(0, 5).map((a) => (
              <li key={a.id} className="flex items-start justify-between gap-2 py-2">
                <div className="min-w-0">
                  <Link to={`/anomalies/${a.id}`} className="line-clamp-1 font-medium hover:underline">
                    {a.title}
                  </Link>
                  <p className="text-xs text-ink-mute">
                    {a.projectName} · {fmtRelative(a.lastDetectedAt)}
                  </p>
                </div>
                <SeverityBadge severity={a.severity} />
              </li>
            ))}
          </ul>
        )}
        {d.riskyProjects.length > 0 && (
          <p className="mt-2 text-xs text-ink-soft">
            위험 프로젝트: {d.riskyProjects.map((r) => `${r.name}(심각 ${r.critical}·주의 ${r.warning})`).join(', ')}
          </p>
        )}
      </Panel>

      <Panel
        title="복구 센터"
        actions={
          <Link to="/runbooks" className="text-xs text-brand-ink hover:underline">
            Runbook
          </Link>
        }
      >
        {d.recovery.length === 0 ? (
          <p className="text-sm text-ink-mute">승인을 기다리는 복구 조치가 없습니다.</p>
        ) : (
          <ul className="divide-y divide-line text-sm">
            {d.recovery.map((r) => (
              <li key={r.incidentId} className="flex items-start justify-between gap-2 py-2">
                <div className="min-w-0">
                  <Link to={`/incidents/${r.incidentId}`} className="line-clamp-1 font-medium hover:underline">
                    {r.title}
                  </Link>
                  <p className="text-xs text-ink-mute">
                    {r.projectName ?? '전역'} · {r.runbookName ?? '복구 결과 확인 중'}
                  </p>
                </div>
                <Badge tone={r.state === 'verifying' ? 'brand' : 'warn'}>
                  {r.state === 'verifying' ? '결과 확인 중' : '승인 대기'}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel
        title="프로젝트 건강"
        actions={<span className="text-xs text-ink-mute">최근 14일 · 참고 지표(상태 판정과 별개)</span>}
      >
        {d.health.projects.length === 0 ? (
          <EmptyState title="활성 프로젝트가 없습니다." />
        ) : (
          <>
            <SegmentedBar parts={dist} label="건강 등급 분포" />
            <div className="mt-2">
              <Legend
                items={[
                  ...dist.map((p) => ({ label: p.label, color: p.color, value: p.value })),
                  ...(insufficient
                    ? [{ label: '데이터 부족', color: GRADE_COLOR.INSUFFICIENT!, value: insufficient }]
                    : []),
                ]}
              />
            </div>
            <ul className="mt-3 divide-y divide-line text-sm">
              {[...d.health.projects]
                .sort((a, b) => (a.score ?? 101) - (b.score ?? 101))
                .slice(0, 6)
                .map((h) => (
                  <li key={h.projectId} className="flex items-center justify-between gap-2 py-1.5">
                    <Link to={`/projects/${h.projectId}`} className="truncate hover:underline">
                      {h.name}
                    </Link>
                    <HealthBadge score={h.score} grade={h.grade} change={h.change} reason={h.insufficientReason} />
                  </li>
                ))}
            </ul>
            {d.health.summary.dropping.length > 0 && (
              <p className="mt-2 text-xs text-fail-ink">
                최근 점수 하락: {d.health.summary.dropping.map((x) => `${x.name} ${x.change}`).join(', ')}
              </p>
            )}
            {d.health.summary.mostStable.length > 0 && (
              <p className="mt-1 text-xs text-ink-mute">
                가장 안정적: {d.health.summary.mostStable.map((x) => `${x.name}(${x.score})`).join(', ')}
              </p>
            )}
          </>
        )}
      </Panel>

      <Panel
        title="연동 상태"
        className="lg:col-span-2"
        actions={
          <Link to="/integrations" className="text-xs text-brand-ink hover:underline">
            연동 관리
          </Link>
        }
      >
        <ul className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          {d.integrations.states.map((s) => (
            <li key={s.provider} className="flex items-center gap-2">
              <span className="text-ink-soft">{s.name}</span>
              <IntegrationStateBadge state={s.state} />
            </li>
          ))}
        </ul>
        {d.integrations.expiring.length > 0 ? (
          <p className="mt-2 text-sm text-warn-ink">
            만료 예정:{' '}
            {d.integrations.expiring
              .map((e) => `${e.name} ${e.stage === 0 ? '만료됨' : `${fmtDateTime(e.expiresAt)} (${e.daysLeft}일)`}`)
              .join(' · ')}
          </p>
        ) : (
          <p className="mt-2 text-xs text-ink-mute">
            30일 안에 만료되는 연동이 없습니다(만료일을 확인할 수 없는 항목은 연동 관리에서 입력).
          </p>
        )}
      </Panel>
    </div>
    </section>
  );
}
