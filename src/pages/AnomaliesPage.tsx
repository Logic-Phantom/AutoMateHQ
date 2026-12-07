import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { PanelRightOpen, Radar } from 'lucide-react';
import { ANOMALY_STATUS_LABEL, ANOMALY_TYPE_LABEL } from '@shared/ops';
import { errorMessage, get, post } from '@/lib/api';
import { fmtDateTime, fmtRelative } from '@/lib/format';
import type { ProjectDto } from '@/types/api';
import type { AnomalyDto } from '@/types/ops';
import {
  Badge,
  Button,
  Drawer,
  EmptyState,
  KeyValues,
  MetricStrip,
  ErrorBox,
  inputCls,
  Loading,
  Notice,
  PageHeader,
  Panel,
  Table,
  Td,
} from '@/components/ui';
import { FilterTabs, fmtValue, SeverityBadge } from '@/components/ops';
import { BarList, CHART } from '@/components/charts';

type StatusFilter = 'open,acknowledged' | 'ignored' | 'resolved' | 'all';

interface ScanResult {
  projects: number;
  detected: number;
  opened: number;
  resolved: number;
  baselines: {
    projectId: number;
    name: string;
    baseline: {
      sufficient: boolean;
      completedRuns: number;
      scheduleSamples: number | null;
      dataStale: boolean;
      reasons: string[];
    };
  }[];
}

export function AnomaliesPage() {
  const qc = useQueryClient();
  const [status, setStatus] = useState<StatusFilter>('open,acknowledged');
  const [severity, setSeverity] = useState('');
  const [projectId, setProjectId] = useState('');
  const [days, setDays] = useState('14');
  const [search, setSearch] = useState('');
  const [peek, setPeek] = useState<AnomalyDto | null>(null);
  const act = useMutation({
    mutationFn: ({ id, action }: { id: number; action: 'acknowledge' | 'ignore' | 'resolve' }) => post(`/api/anomalies/${id}/${action}`, {}),
    onSuccess: () => {
      setPeek(null);
      void qc.invalidateQueries({ queryKey: ['anomalies'] });
      void qc.invalidateQueries({ queryKey: ['ops-summary'] });
    },
  });
  const qs = new URLSearchParams({ status });
  if (severity) qs.set('severity', severity);
  if (projectId) qs.set('projectId', projectId);
  // 기간 시작은 기간을 바꿀 때만 다시 계산한다(렌더마다 바뀌면 조회 키가 계속 달라져 무한 로딩)
  const from = useMemo(
    () => (days ? new Date(Math.floor(Date.now() / 60_000) * 60_000 - Number(days) * 86_400_000).toISOString() : null),
    [days],
  );
  if (from) qs.set('from', from);
  const list = useQuery({
    queryKey: ['anomalies', qs.toString()],
    queryFn: () => get<AnomalyDto[]>(`/api/anomalies?${qs}`),
  });
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => get<ProjectDto[]>('/api/projects') });
  const scan = useMutation({
    mutationFn: () => post<ScanResult>('/api/anomalies/scan'),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['anomalies'] });
      void qc.invalidateQueries({ queryKey: ['ops-summary'] });
    },
  });
  const rows = (list.data ?? []).filter((a) => !search.trim() || `${a.title} ${a.projectName ?? ''} ${ANOMALY_TYPE_LABEL[a.type] ?? a.type}`.toLowerCase().includes(search.trim().toLowerCase()));
  const insufficient = scan.data?.baselines.filter((b) => !b.baseline.sufficient || b.baseline.dataStale) ?? [];

  return (
    <>
      <PageHeader
        title="이상 징후"
        description="실행 이력의 패턴(평소보다 느려짐·실패가 잦아짐·지연·게시 미확인)을 규칙 기반으로 30분마다 점검합니다. 장애와는 별개이며, 심각 등급만 장애로 등록합니다."
        actions={
          <Button onClick={() => scan.mutate()} loading={scan.isPending}>
            <Radar className="size-4" aria-hidden /> 지금 점검
          </Button>
        }
      />
      {scan.data && (
        <div className="mb-3">
          <Notice tone="brand">
            프로젝트 {scan.data.projects}개 점검 · 감지 {scan.data.detected}건 · 새로 열림 {scan.data.opened}건 · 자동
            해결 {scan.data.resolved}건
          </Notice>
        </div>
      )}
      {scan.error && <ErrorBox message={errorMessage(scan.error)} />}
      {!!list.data?.length && <AnomalySummary items={list.data} />}
      <Panel>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <input aria-label="이상 징후 검색" placeholder="제목·프로젝트·유형 검색" value={search} onChange={(e) => setSearch(e.target.value)} className={`${inputCls} !w-52`} />
          <FilterTabs
            label="상태 필터"
            value={status}
            onChange={setStatus}
            options={[
              { value: 'open,acknowledged', label: '미해결' },
              { value: 'ignored', label: '무시' },
              { value: 'resolved', label: '해결됨' },
              { value: 'all', label: '전체' },
            ]}
          />
          <select
            aria-label="심각도"
            value={severity}
            onChange={(e) => setSeverity(e.target.value)}
            className={`${inputCls} !w-auto`}
          >
            <option value="">모든 심각도</option>
            <option value="CRITICAL">심각</option>
            <option value="WARNING">주의</option>
            <option value="INFO">참고</option>
          </select>
          <select
            aria-label="프로젝트"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            className={`${inputCls} !w-auto`}
          >
            <option value="">모든 프로젝트</option>
            {(projects.data ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <select
            aria-label="발생 기간"
            value={days}
            onChange={(e) => setDays(e.target.value)}
            className={`${inputCls} !w-auto`}
          >
            <option value="1">최근 24시간</option>
            <option value="7">최근 7일</option>
            <option value="14">최근 14일</option>
            <option value="30">최근 30일</option>
            <option value="">전체 기간</option>
          </select>
        </div>
        {list.isLoading ? (
          <Loading />
        ) : list.error ? (
          <ErrorBox message={errorMessage(list.error)} onRetry={() => void list.refetch()} />
        ) : !list.data?.length ? (
          <EmptyState title="해당하는 이상 징후가 없습니다.">
            표본이 충분한 프로젝트에서 평소와 다른 패턴이 보이면 여기에 쌓입니다. 새 프로젝트는 기준 데이터가 모일
            때까지 판정하지 않습니다.
          </EmptyState>
        ) : (
          <Table head={['심각도', '이상 징후', '프로젝트', '기준값 → 현재값', '최초/최근', '횟수', '상태', '']}>
            {rows.map((a) => (
              <tr key={a.id}>
                <Td>
                  <SeverityBadge severity={a.severity} />
                </Td>
                <Td className="max-w-md">
                  <Link to={`/anomalies/${a.id}`} className="font-medium hover:underline">
                    {a.title}
                  </Link>
                  <p className="text-xs text-ink-mute">
                    {ANOMALY_TYPE_LABEL[a.type] ?? a.type}
                    {a.incidentId && (
                      <>
                        {' · '}
                        <Link to={`/incidents/${a.incidentId}`} className="text-brand-ink hover:underline">
                          장애 #{a.incidentId}
                        </Link>
                      </>
                    )}
                  </p>
                </Td>
                <Td>{a.projectName}</Td>
                <Td className="tabular whitespace-nowrap text-ink-soft">
                  {fmtValue(a.baselineValue, a.unit)} →{' '}
                  <strong className="text-ink">{fmtValue(a.currentValue, a.unit)}</strong>
                </Td>
                <Td className="tabular whitespace-nowrap text-xs text-ink-soft">
                  {fmtDateTime(a.firstDetectedAt)}
                  <br />
                  {fmtRelative(a.lastDetectedAt)}
                </Td>
                <Td className="tabular">{a.occurrenceCount}</Td>
                <Td>
                  <Badge
                    tone={
                      a.status === 'open'
                        ? 'warn'
                        : a.status === 'resolved'
                          ? 'ok'
                          : a.status === 'ignored'
                            ? 'neutral'
                            : 'brand'
                    }
                  >
                    {ANOMALY_STATUS_LABEL[a.status]}
                  </Badge>
                </Td>
                <Td>
                  <Button variant="ghost" aria-label={`${a.title} 미리보기`} onClick={() => setPeek(a)}>
                    <PanelRightOpen className="size-3.5" aria-hidden />
                  </Button>
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>
      <Drawer
        open={!!peek}
        onClose={() => setPeek(null)}
        eyebrow={peek ? `${peek.projectName ?? ''} · ${ANOMALY_TYPE_LABEL[peek.type] ?? peek.type}` : ''}
        title={peek?.title ?? ''}
        footer={
          peek && (
            <>
              {peek.status === 'open' && <Button loading={act.isPending} onClick={() => act.mutate({ id: peek.id, action: 'acknowledge' })}>확인</Button>}
              {peek.status !== 'ignored' && peek.status !== 'resolved' && <Button variant="ghost" loading={act.isPending} onClick={() => act.mutate({ id: peek.id, action: 'ignore' })}>무시</Button>}
              {peek.status !== 'resolved' && <Button loading={act.isPending} onClick={() => act.mutate({ id: peek.id, action: 'resolve' })}>해결</Button>}
              <Link to={`/anomalies/${peek.id}`} className="inline-flex h-8 items-center rounded-md bg-ink px-3 text-label font-medium text-canvas">상세 보기</Link>
            </>
          )
        }
      >
        {peek && (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-2 text-center">
              <div className="rounded-md bg-sunken/60 py-3">
                <p className="metric text-2xl leading-none text-ink-soft">{fmtValue(peek.baselineValue, peek.unit)}</p>
                <p className="mt-1 text-xs text-ink-mute">기준값</p>
              </div>
              <div className="rounded-md bg-sunken/60 py-3">
                <p className={`metric text-2xl leading-none ${peek.severity === 'CRITICAL' ? 'text-fail-ink' : peek.severity === 'WARNING' ? 'text-warn-ink' : 'text-ink'}`}>{fmtValue(peek.currentValue, peek.unit)}</p>
                <p className="mt-1 text-xs text-ink-mute">현재값</p>
              </div>
            </div>
            <KeyValues
              items={[
                { k: '심각도', v: <SeverityBadge severity={peek.severity} /> },
                { k: '상태', v: ANOMALY_STATUS_LABEL[peek.status] },
                { k: '발생 횟수', v: `${peek.occurrenceCount}회` },
                { k: '최초 감지', v: fmtDateTime(peek.firstDetectedAt) },
                { k: '최근 감지', v: `${fmtDateTime(peek.lastDetectedAt)} (${fmtRelative(peek.lastDetectedAt)})` },
                ...(peek.incidentId ? [{ k: '관련 장애', v: <Link className="text-brand-ink hover:underline" to={`/incidents/${peek.incidentId}`}>장애 #{peek.incidentId}</Link> }] : []),
                ...(peek.statusNote ? [{ k: '메모', v: peek.statusNote }] : []),
              ]}
            />
            {peek.recommendedAction && (
              <section>
                <h3 className="eyebrow mb-1.5">권장 조치</h3>
                <p className="leading-relaxed text-ink-soft">{peek.recommendedAction}</p>
              </section>
            )}
            {act.error && <ErrorBox message={errorMessage(act.error)} />}
          </div>
        )}
      </Drawer>
      {insufficient.length > 0 && (
        <Panel title="기준 데이터 부족·판정 제외" className="mt-3">
          <ul className="divide-y divide-line text-sm">
            {insufficient.map((b) => (
              <li key={b.projectId} className="py-2">
                <Link to={`/projects/${b.projectId}`} className="font-medium hover:underline">
                  {b.name}
                </Link>
                <p className="text-xs text-ink-mute">
                  {b.baseline.reasons.join(' · ') || `완료 실행 ${b.baseline.completedRuns}회`}
                </p>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </>
  );
}

/** 목록 요약: 심각도·유형별 발생 빈도(받은 목록으로 계산, 추가 호출 없음) */
function AnomalySummary({ items }: { items: AnomalyDto[] }) {
  const byType = new Map<string, number>();
  for (const a of items) byType.set(ANOMALY_TYPE_LABEL[a.type] ?? a.type, (byType.get(ANOMALY_TYPE_LABEL[a.type] ?? a.type) ?? 0) + a.occurrenceCount);
  const crit = items.filter((a) => a.severity === 'CRITICAL').length;
  const warn = items.filter((a) => a.severity === 'WARNING').length;
  return (
    <div className="mb-4 grid gap-4 lg:grid-cols-[1.2fr_1fr]">
      <MetricStrip
        cols={3}
        className="content-start"
        items={[
          { label: '이상 징후', value: items.length, sub: '현재 필터 기준' },
          { label: '심각', value: crit, tone: crit ? 'fail' : undefined, sub: '장애로 자동 등록' },
          { label: '주의', value: warn, tone: warn ? 'warn' : undefined },
        ]}
      />
      <Panel title="유형별 발생 빈도" description="같은 이상 징후의 반복 발생 포함">
        <BarList unit="회" color={CHART.series1} items={[...byType.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([label, value]) => ({ label, value }))} />
      </Panel>
    </div>
  );
}
