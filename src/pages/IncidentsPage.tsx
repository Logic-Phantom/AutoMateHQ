import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { SEVERITY_LABEL } from '@shared/constants';
import { errorMessage, get, post } from '@/lib/api';
import { fmtDateTime, fmtRelative } from '@/lib/format';
import type { IncidentDto } from '@/types/api';
import { Badge, Button, EmptyState, ErrorBox, Loading, MetricStrip, Notice, PageHeader, Panel, Table, Td } from '@/components/ui';
import { FilterTabs } from '@/components/ops';
import { BarList, CHART, Legend, SegmentedBar } from '@/components/charts';

const FILTERS = [
  { value: '', label: '전체' },
  { value: 'open', label: '열린 장애' },
  { value: 'acknowledged', label: '확인 중' },
  { value: 'resolved', label: '해결됨' },
];

export function IncidentsPage() {
  const qc = useQueryClient();
  const [status, setStatus] = useState('open');
  const incidents = useQuery({ queryKey: ['incidents', status], queryFn: () => get<IncidentDto[]>(`/api/incidents${status ? `?status=${status}` : ''}`) });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['incidents'] });
    void qc.invalidateQueries({ queryKey: ['overview'] });
  };
  const act = useMutation({ mutationFn: ({ id, action }: { id: number; action: 'acknowledge' | 'resolve' }) => post(`/api/incidents/${id}/${action}`, {}), onSuccess: refresh });
  const analyze = useMutation({
    mutationFn: (id: number) => post<{ status: string; message?: string; sessionUrl?: string | null }>(`/api/incidents/${id}/analyze`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['maintenance'] }),
  });

  return (
    <>
      <PageHeader title="장애 관리" description="같은 원인(fingerprint)은 하나로 묶고, 반복 횟수와 최근 발생 시각을 갱신합니다." />
      <div className="mb-4">
        <FilterTabs label="상태 필터" value={status} options={FILTERS} onChange={setStatus} />
      </div>
      {!!incidents.data?.length && <IncidentSummary items={incidents.data} />}
      {analyze.data && (
        <div className="mb-3">
          <Notice tone={analyze.data.status === 'started' ? 'brand' : 'neutral'}>
            {analyze.data.status === 'started' ? 'Claude Routine 분석 세션이 시작되었습니다(완료 아님).' : analyze.data.message} AI 유지보수 화면에서 진행을 확인하세요.
          </Notice>
        </div>
      )}
      {(act.error || analyze.error) && <ErrorBox message={errorMessage(act.error ?? analyze.error)} />}
      <Panel>
        {incidents.isLoading ? (
          <Loading />
        ) : incidents.error ? (
          <ErrorBox message={errorMessage(incidents.error)} />
        ) : !incidents.data?.length ? (
          <EmptyState title="해당하는 장애가 없습니다.">실패·미실행이 감지되면 자동으로 열리고, 다음 성공 실행에서 자동으로 닫힙니다.</EmptyState>
        ) : (
          <Table head={['심각도', '장애', '프로젝트', '최초/최근', '반복', '상태', '조치']}>
            {incidents.data.map((i) => (
              <tr key={i.id}>
                <Td><Badge tone={i.severity === 'critical' || i.severity === 'high' ? 'fail' : i.severity === 'medium' ? 'warn' : 'neutral'}>{SEVERITY_LABEL[i.severity]}</Badge></Td>
                <Td className="max-w-md">
                  <Link to={`/incidents/${i.id}`} className="font-medium hover:underline">{i.title}</Link>
                  <p className="text-xs text-ink-mute">{i.category}{i.relatedRunId ? ` · 관련 실행 #${i.relatedRunId}` : ''}</p>
                </Td>
                <Td>{i.projectName ?? <span className="text-ink-mute">전역</span>}</Td>
                <Td className="tabular whitespace-nowrap text-xs text-ink-soft">
                  {fmtDateTime(i.firstSeenAt)}
                  <br />
                  {fmtRelative(i.lastSeenAt)}
                </Td>
                <Td className="tabular">{i.occurrenceCount}</Td>
                <Td><Badge tone={i.status === 'resolved' ? 'ok' : i.status === 'acknowledged' ? 'brand' : 'warn'}>{{ open: '열림', acknowledged: '확인 중', resolved: '해결됨', suppressed: '숨김' }[i.status] ?? i.status}</Badge></Td>
                <Td>
                  <div className="flex flex-wrap gap-1">
                    {i.status === 'open' && <Button onClick={() => act.mutate({ id: i.id, action: 'acknowledge' })}>확인</Button>}
                    {i.status !== 'resolved' && <Button onClick={() => act.mutate({ id: i.id, action: 'resolve' })}>해결</Button>}
                    {i.projectId && i.status !== 'resolved' && <Button variant="ghost" onClick={() => analyze.mutate(i.id)} loading={analyze.isPending && analyze.variables === i.id}>분석 요청</Button>}
                    <Link to={`/incidents/${i.id}`} className="inline-flex h-8 items-center rounded-md px-2 text-label text-brand-ink hover:bg-sunken">상세·AI 분석</Link>
                  </div>
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>
    </>
  );
}

/** 심각도 묶음: 같은 색을 두 칸에 쓰지 않도록 ‘심각·높음’을 하나로 묶는다 */
function IncidentSummary({ items }: { items: IncidentDto[] }) {
  const count = (...sev: string[]) => items.filter((i) => sev.includes(i.severity)).length;
  const parts = [
    { key: 'high', label: `${SEVERITY_LABEL.critical}·${SEVERITY_LABEL.high}`, value: count('critical', 'high'), color: CHART.critical },
    { key: 'medium', label: SEVERITY_LABEL.medium, value: count('medium'), color: CHART.warning },
    { key: 'low', label: SEVERITY_LABEL.low, value: count('low'), color: CHART.neutral },
  ];
  const byProject = new Map<string, number>();
  for (const i of items) byProject.set(i.projectName ?? '프로젝트 없음', (byProject.get(i.projectName ?? '프로젝트 없음') ?? 0) + 1);
  const top = [...byProject.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const repeats = items.reduce((s, i) => s + i.occurrenceCount, 0);
  return (
    <div className="mb-4 grid gap-4 lg:grid-cols-[1.2fr_1fr]">
      <div className="space-y-4">
        <MetricStrip
          cols={3}
          items={[
            { label: '장애 묶음', value: items.length },
            { label: '높음 이상', value: parts[0]!.value, tone: parts[0]!.value ? 'fail' : undefined },
            { label: '누적 발생', value: repeats, sub: '같은 원인 반복 포함' },
          ]}
        />
        <Panel title="심각도 분포">
          <SegmentedBar label="장애 심각도 분포" height={8} parts={parts} />
          <div className="mt-3">
            <Legend items={parts.filter((p) => p.value > 0).map((p) => ({ label: p.label, color: p.color, value: p.value }))} />
          </div>
        </Panel>
      </div>
      <Panel title="프로젝트별 장애">
        <BarList unit="건" color={CHART.series1} items={top.map(([label, value]) => ({ label, value }))} />
      </Panel>
    </div>
  );
}
