import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ANOMALY_TYPE_LABEL, RISK_LABEL, type AnomalyType, type RiskLevel } from '@shared/ops';
import { errorMessage, get, patch } from '@/lib/api';
import { fmtDateTime, fmtRelative } from '@/lib/format';
import type { ExecutionDto, RunbookCatalogItem } from '@/types/ops';
import { Badge, cx, EmptyState, ErrorBox, inputCls, KeyValues, Loading, MetricStrip, Notice, PageHeader, Panel, Segmented } from '@/components/ui';
import { ExecutionList, RiskBadge } from '@/components/ops';
import { CHART, Legend, SegmentedBar } from '@/components/charts';

type RiskFilter = 'all' | RiskLevel;

const RISK_NOTE: Record<RiskLevel, { tone: 'ok' | 'warn' | 'fail'; text: string }> = {
  LOW: { tone: 'ok', text: '조회·점검만 합니다(데이터 변경 없음). 정책에 따라 자동 실행할 수 있습니다.' },
  MEDIUM: { tone: 'warn', text: '외부 실행(재실행 등)을 합니다. 승인 모달에서 명시적으로 승인해야 실행됩니다.' },
  HIGH: { tone: 'fail', text: '설정·외부 변경이 필요합니다. 조치 계획만 제공하고 HQ는 실행하지 않습니다.' },
};

const REQUIRE_LABEL: Record<string, string> = { github: 'GitHub 연동', failed_github_run: '실패한 GitHub 실행', project: '프로젝트 지정' };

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
  const [risk, setRisk] = useState<RiskFilter>('all');
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<string | null>(null);

  if (catalog.isLoading) return <Loading />;
  if (catalog.error) return <ErrorBox message={errorMessage(catalog.error)} onRetry={() => void catalog.refetch()} />;
  const { settings, runbooks } = catalog.data!;
  const list = runbooks.filter(
    (r) => (risk === 'all' || r.risk === risk) && (!q.trim() || `${r.name} ${r.description} ${r.incidentCategories.join(' ')}`.toLowerCase().includes(q.trim().toLowerCase())),
  );
  const sel = list.find((r) => r.key === selected) ?? list[0];
  const total = runbooks.reduce((s, r) => s + r.stats.total, 0);
  const recovered = runbooks.reduce((s, r) => s + r.stats.recovered, 0);
  const notRecovered = runbooks.reduce((s, r) => s + r.stats.notRecovered, 0);
  const riskParts = (['LOW', 'MEDIUM', 'HIGH'] as const).map((k) => ({
    key: k,
    label: RISK_LABEL[k],
    value: runbooks.filter((r) => r.risk === k).length,
    color: k === 'LOW' ? CHART.good : k === 'MEDIUM' ? CHART.warning : CHART.critical,
  }));

  return (
    <>
      <PageHeader
        title="복구 Runbook"
        description="장애 유형별로 미리 정의한 복구 조치입니다. AI는 이 목록에서 고르기만 하고, 임의 명령·URL은 실행하지 않습니다. 실행은 장애 상세에서 합니다."
      />
      <div className="mb-4 grid gap-4 lg:grid-cols-[1.3fr_1fr]">
        <MetricStrip
          cols={4}
          items={[
            { label: '등록된 Runbook', value: runbooks.length, sub: `실행 가능 ${runbooks.filter((r) => r.executable).length}개` },
            { label: '최근 30일 실행', value: total },
            { label: '복구 확인', value: recovered, sub: '실행 후 검증 통과' },
            { label: '미복구', value: notRecovered, tone: notRecovered ? 'fail' : undefined },
          ]}
        />
        <Panel title="위험 등급 분포">
          <SegmentedBar label="Runbook 위험 등급 분포" height={8} parts={riskParts} />
          <div className="mt-3">
            <Legend items={riskParts.map((p) => ({ label: p.label, color: p.color, value: p.value }))} />
          </div>
        </Panel>
      </div>

      <section className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]" aria-label="Runbook 목록과 상세">
        <Panel
          title={`Runbook ${list.length}개`}
          actions={
            <Segmented
              label="위험 등급 필터"
              size="sm"
              value={risk}
              onChange={setRisk}
              options={[
                { value: 'all', label: '전체' },
                { value: 'LOW', label: '낮음' },
                { value: 'MEDIUM', label: '보통' },
                { value: 'HIGH', label: '높음' },
              ]}
            />
          }
        >
          <input aria-label="Runbook 검색" placeholder="이름·설명·장애 유형 검색" value={q} onChange={(e) => setQ(e.target.value)} className={`${inputCls} mb-3`} />
          {!list.length ? (
            <EmptyState title="조건에 맞는 Runbook이 없습니다." />
          ) : (
            <ul role="listbox" aria-label="Runbook" className="space-y-0.5">
              {list.map((r) => (
                <li key={r.key} role="option" aria-selected={r.key === sel?.key}>
                  <button
                    type="button"
                    onClick={() => setSelected(r.key)}
                    className={cx('flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left transition-colors', r.key === sel?.key ? 'bg-sunken' : 'hover:bg-raised', !r.executable && 'opacity-75')}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{r.name}</span>
                      <span className="tabular block truncate text-[11px] text-ink-mute">
                        실행 {r.stats.total}회{r.stats.lastAt ? ` · 최근 ${fmtRelative(r.stats.lastAt)}` : ''}
                      </span>
                    </span>
                    <RiskBadge risk={r.risk} />
                    {r.executable ? <Badge tone="ok">실행 가능</Badge> : <Badge title={r.notImplementedReason}>권장 조치만</Badge>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <div className="lg:sticky lg:top-32 lg:self-start">
          {sel ? (
            <RunbookDetail key={sel.key} r={sel} execs={(execs.data ?? []).filter((e) => e.runbookKey === sel.key)} />
          ) : (
            <EmptyState title="Runbook을 선택하세요." />
          )}
        </div>
      </section>

      <Panel
        title="최근 실행 이력"
        className="mt-4"
        actions={
          <label className="flex items-center gap-2 text-xs text-ink-soft">
            <input type="checkbox" checked={settings.autoExecuteLowRisk} disabled={toggle.isPending} onChange={(e) => toggle.mutate(e.target.checked)} />
            LOW 점검 Runbook 자동 실행(장애 분석 시 1건)
          </label>
        }
      >
        {toggle.error && <ErrorBox message={errorMessage(toggle.error)} />}
        {execs.isLoading ? <Loading /> : execs.error ? <ErrorBox message={errorMessage(execs.error)} /> : <ExecutionList items={execs.data ?? []} showProject />}
      </Panel>
    </>
  );
}

function RunbookDetail({ r, execs }: { r: RunbookCatalogItem; execs: ExecutionDto[] }) {
  const note = RISK_NOTE[r.risk as RiskLevel];
  const types = [...r.incidentCategories, ...r.anomalyTypes.map((t) => ANOMALY_TYPE_LABEL[t as AnomalyType])];
  const failed = r.stats.failed + r.stats.rejected;
  return (
    <Panel className="animate-enter" title={r.name} description={<code>{r.key}</code>} actions={<RiskBadge risk={r.risk} />}>
      <p className="text-[15px] leading-relaxed text-ink">{r.description}</p>
      {note && (
        <div className="mt-3">
          <Notice tone={note.tone}>{note.text}</Notice>
        </div>
      )}
      {!r.executable && r.notImplementedReason && (
        <div className="mt-2">
          <Notice tone="neutral">권장 조치만 제공: {r.notImplementedReason}</Notice>
        </div>
      )}
      <KeyValues
        className="mt-5"
        items={[
          { k: '실행 방식', v: r.executable ? (r.autoExecution ? '실행 가능 · 자동 실행 대상' : r.risk === 'LOW' ? '실행 가능' : '실행 가능 · 승인 필요') : '권장 조치만(실행하지 않음)' },
          { k: '적용 장애 유형', v: types.length ? types.join(', ') : '-' },
          { k: '실행 조건', v: r.conditions },
          { k: '복구 확인 방법', v: r.verification },
          { k: '필요한 연결', v: r.requires.length ? r.requires.map((x) => REQUIRE_LABEL[x] ?? x).join(', ') : '없음' },
          {
            k: '적용 프로젝트',
            v: r.applicableProjects.length ? r.applicableProjects.map((p) => p.name).join(', ') : r.requires.length ? '없음' : '전역',
          },
        ]}
      />
      <section className="mt-5">
        <h3 className="eyebrow mb-2">최근 30일 결과</h3>
        {r.stats.total === 0 ? (
          <p className="text-sm text-ink-mute">실행 기록이 없습니다.</p>
        ) : (
          <>
            <SegmentedBar
              label={`${r.name} 실행 결과`}
              height={6}
              parts={[
                { key: 'ok', label: '성공', value: r.stats.succeeded, color: CHART.good },
                { key: 'fail', label: '실패·거부', value: failed, color: CHART.critical },
              ]}
            />
            <p className="tabular mt-2 text-xs text-ink-soft">
              실행 {r.stats.total} · 성공 {r.stats.succeeded} · 실패 {failed}
              {(r.stats.recovered > 0 || r.stats.notRecovered > 0) && ` · 복구 ${r.stats.recovered} / 미복구 ${r.stats.notRecovered}`}
              {r.stats.lastAt && ` · 최근 ${fmtDateTime(r.stats.lastAt)}`}
            </p>
          </>
        )}
      </section>
      {execs.length > 0 && (
        <section className="mt-5">
          <h3 className="eyebrow mb-1">이 Runbook의 최근 실행</h3>
          <ExecutionList items={execs.slice(0, 5)} showProject />
        </section>
      )}
    </Panel>
  );
}
