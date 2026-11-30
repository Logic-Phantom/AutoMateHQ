import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ANOMALY_TYPE_LABEL, type AnomalyType } from '@shared/ops';
import { errorMessage, get, patch } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import type { ExecutionDto, RunbookCatalogItem } from '@/types/ops';
import { Badge, ErrorBox, Loading, Notice, PageHeader, Panel, Table, Td } from '@/components/ui';
import { ExecutionList, RiskBadge } from '@/components/ops';

export function RunbooksPage() {
  const qc = useQueryClient();
  const catalog = useQuery({
    queryKey: ['runbooks'],
    queryFn: () => get<{ settings: { autoExecuteLowRisk: boolean }; runbooks: RunbookCatalogItem[] }>('/api/runbooks'),
  });
  const execs = useQuery({
    queryKey: ['runbooks', 'executions'],
    queryFn: () => get<ExecutionDto[]>('/api/runbooks/executions?limit=50'),
  });
  const toggle = useMutation({
    mutationFn: (v: boolean) => patch('/api/runbooks/settings', { autoExecuteLowRisk: v }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['runbooks'] }),
  });

  if (catalog.isLoading) return <Loading />;
  if (catalog.error) return <ErrorBox message={errorMessage(catalog.error)} onRetry={() => void catalog.refetch()} />;
  const { settings, runbooks } = catalog.data!;

  return (
    <>
      <PageHeader
        title="복구 Runbook"
        description="장애 유형별로 미리 정의한 복구 조치입니다. AI는 이 목록에서 고르기만 하고, 임의 명령·URL은 실행하지 않습니다. 실행은 장애 상세에서 합니다."
      />
      <div className="mb-3 grid gap-3 md:grid-cols-3">
        <Notice tone="ok">
          <strong>LOW</strong> 조회·점검(데이터 변경 없음). 정책에 따라 자동 실행 가능
        </Notice>
        <Notice tone="warn">
          <strong>MEDIUM</strong> 외부 실행(재실행 등). 승인 모달에서 명시적으로 승인해야 실행
        </Notice>
        <Notice tone="fail">
          <strong>HIGH</strong> 설정·외부 변경. 조치 계획만 제공하고 HQ는 실행하지 않음
        </Notice>
      </div>
      <Panel
        title="등록된 Runbook"
        actions={
          <label className="flex items-center gap-2 text-xs text-ink-soft">
            <input
              type="checkbox"
              checked={settings.autoExecuteLowRisk}
              disabled={toggle.isPending}
              onChange={(e) => toggle.mutate(e.target.checked)}
            />
            LOW 점검 Runbook 자동 실행(장애 분석 시 1건)
          </label>
        }
      >
        {toggle.error && <ErrorBox message={errorMessage(toggle.error)} />}
        <Table head={['Runbook', '장애 유형', '위험', '실행', '적용 프로젝트', '최근 30일']}>
          {runbooks.map((r) => (
            <tr key={r.key}>
              <Td className="max-w-sm">
                <p className="font-medium">{r.name}</p>
                <p className="text-xs text-ink-mute">{r.description}</p>
                <p className="mt-1 text-xs text-ink-soft">조건: {r.conditions}</p>
                <p className="text-xs text-ink-soft">복구 확인: {r.verification}</p>
              </Td>
              <Td className="text-xs text-ink-soft">
                {[...r.incidentCategories, ...r.anomalyTypes.map((t) => ANOMALY_TYPE_LABEL[t as AnomalyType])].join(
                  ', ',
                ) || '-'}
              </Td>
              <Td>
                <RiskBadge risk={r.risk} />
              </Td>
              <Td>
                {r.executable ? (
                  <Badge tone="ok">실행 가능</Badge>
                ) : (
                  <Badge title={r.notImplementedReason}>권장 조치만</Badge>
                )}
                {r.autoExecution && (
                  <div className="mt-1">
                    <Badge tone="brand">자동 실행</Badge>
                  </div>
                )}
                {!r.executable && <p className="mt-1 max-w-48 text-xs text-ink-mute">{r.notImplementedReason}</p>}
              </Td>
              <Td className="text-xs text-ink-soft">
                {r.applicableProjects.length ? `${r.applicableProjects.length}개` : r.requires.length ? '없음' : '전역'}
              </Td>
              <Td className="tabular text-xs whitespace-nowrap text-ink-soft">
                실행 {r.stats.total} · 성공 {r.stats.succeeded} · 실패 {r.stats.failed + r.stats.rejected}
                {(r.stats.recovered > 0 || r.stats.notRecovered > 0) && (
                  <div>
                    복구 {r.stats.recovered} / 미복구 {r.stats.notRecovered}
                  </div>
                )}
                {r.stats.lastAt && <div>최근 {fmtDateTime(r.stats.lastAt)}</div>}
              </Td>
            </tr>
          ))}
        </Table>
      </Panel>
      <Panel title="최근 실행 이력" className="mt-3">
        {execs.isLoading ? (
          <Loading />
        ) : execs.error ? (
          <ErrorBox message={errorMessage(execs.error)} />
        ) : (
          <ExecutionList items={execs.data ?? []} showProject />
        )}
      </Panel>
    </>
  );
}
