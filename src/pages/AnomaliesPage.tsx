import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Radar } from 'lucide-react';
import { ANOMALY_STATUS_LABEL, ANOMALY_TYPE_LABEL } from '@shared/ops';
import { errorMessage, get, post } from '@/lib/api';
import { fmtDateTime, fmtRelative } from '@/lib/format';
import type { ProjectDto } from '@/types/api';
import type { AnomalyDto } from '@/types/ops';
import {
  Badge,
  Button,
  EmptyState,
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
      <Panel>
        <div className="mb-3 flex flex-wrap items-center gap-2">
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
            className={`${inputCls} w-auto`}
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
            className={`${inputCls} w-auto`}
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
            className={`${inputCls} w-auto`}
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
          <Table head={['심각도', '이상 징후', '프로젝트', '기준값 → 현재값', '최초/최근', '횟수', '상태']}>
            {list.data.map((a) => (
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
              </tr>
            ))}
          </Table>
        )}
      </Panel>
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
