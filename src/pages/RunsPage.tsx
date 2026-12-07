import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCcw } from 'lucide-react';
import { RUN_STATUS_LABEL, RUN_STATUSES, type RunStatus } from '@shared/constants';
import { errorMessage, get, post } from '@/lib/api';
import { fmtDateTime, fmtDuration, newIdempotencyKey } from '@/lib/format';
import type { ProjectDto, RunRow } from '@/types/api';
import { Badge, Button, Drawer, EmptyState, ErrorBox, ExternalLink, FilterBar, inputCls, KeyValues, Loading, MetricStrip, Modal, Notice, PageHeader, Panel, runTone, Table, Td } from '@/components/ui';
import { CHART, DailyStackChart, Legend, Sparkline } from '@/components/charts';

interface RunDetail {
  run: Record<string, unknown>;
  events: { event_type: string; status: string | null; stage: string | null; message: string | null; created_at: string }[];
  reruns: { status: string; response_code: number | null; safe_error_message: string | null; github_run_url: string | null; created_at: string }[];
}

export function RunsPage() {
  const qc = useQueryClient();
  // 필터는 URL과 같이 움직인다(대시보드 차트·모자이크에서 넘어온 기간·프로젝트를 그대로 적용)
  const [params, setParams] = useSearchParams();
  const [projectId, setProjectId] = useState(params.get('projectId') ?? '');
  const [status, setStatus] = useState(params.get('status') ?? '');
  const [from, setFrom] = useState(params.get('from') ?? '');
  const [to, setTo] = useState(params.get('to') ?? '');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const next = new URLSearchParams();
    if (projectId) next.set('projectId', projectId);
    if (status) next.set('status', status);
    if (from) next.set('from', from);
    if (to) next.set('to', to);
    setParams(next, { replace: true });
  }, [projectId, status, from, to, setParams]);
  const resetFilters = () => {
    setProjectId('');
    setStatus('');
    setFrom('');
    setTo('');
    setSearch('');
  };
  const [selected, setSelected] = useState<RunRow | null>(null);
  const [rerunTarget, setRerunTarget] = useState<RunRow | null>(null);
  const [idemKey, setIdemKey] = useState(newIdempotencyKey());

  const qs = new URLSearchParams();
  if (projectId) qs.set('projectId', projectId);
  if (status) qs.set('status', status);
  if (from) qs.set('from', new Date(`${from}T00:00:00+09:00`).toISOString());
  if (to) qs.set('to', new Date(`${to}T23:59:59+09:00`).toISOString());
  const runs = useQuery({ queryKey: ['runs', qs.toString()], queryFn: () => get<RunRow[]>(`/api/runs?${qs}`) });
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => get<ProjectDto[]>('/api/projects') });
  const detail = useQuery({ queryKey: ['run', selected?.id], queryFn: () => get<RunDetail>(`/api/runs/${selected!.id}`), enabled: Boolean(selected) });

  const rerun = useMutation({
    mutationFn: (r: RunRow) => post<{ duplicate: boolean; status: string; url: string | null }>(`/api/runs/${r.id}/rerun`, { confirm: 'RERUN', idempotencyKey: idemKey, failedJobsOnly: true }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['runs'] });
    },
  });

  return (
    <>
      <PageHeader title="실행 이력" description="GitHub Actions와 Heartbeat 실행 기록. 시간은 한국 시간." />
      <RunTrend />
      <Panel>
        <FilterBar onReset={resetFilters} active={!!(projectId || status || from || to || search)}>
          <input aria-label="실행 검색" placeholder="워크플로·오류 검색" value={search} onChange={(e) => setSearch(e.target.value)} className={`${inputCls} !w-48`} />
          <select aria-label="프로젝트" value={projectId} onChange={(e) => setProjectId(e.target.value)} className={`${inputCls} !w-auto`}>
            <option value="">모든 프로젝트</option>
            {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <select aria-label="상태" value={status} onChange={(e) => setStatus(e.target.value)} className={`${inputCls} !w-auto`}>
            <option value="">모든 상태</option>
            {RUN_STATUSES.map((s) => <option key={s} value={s}>{RUN_STATUS_LABEL[s]}</option>)}
          </select>
          <label className="flex items-center gap-1 text-xs text-ink-soft">시작일 <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={`${inputCls} !w-auto`} /></label>
          <label className="flex items-center gap-1 text-xs text-ink-soft">종료일 <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={`${inputCls} !w-auto`} /></label>
        </FilterBar>
        {runs.isLoading ? (
          <Loading />
        ) : runs.error ? (
          <ErrorBox message={errorMessage(runs.error)} onRetry={() => void runs.refetch()} />
        ) : !runs.data?.length ? (
          <EmptyState title="조건에 맞는 실행 기록이 없습니다.">필터를 줄이거나 기간을 넓혀 보세요.</EmptyState>
        ) : (
          <Table head={['시작', '프로젝트', '워크플로/단계', '상태', '소요', '오류', '링크', '']}>
            {runs.data.filter((r) => !search.trim() || `${r.projectName} ${r.workflowName ?? ''} ${r.stage ?? ''} ${r.safeErrorMessage ?? ''} ${r.errorCode ?? ''}`.toLowerCase().includes(search.trim().toLowerCase())).map((r) => (
              <tr key={r.id}>
                <Td className="tabular whitespace-nowrap">
                  <button type="button" className="text-left hover:underline" onClick={() => setSelected(r)}>{fmtDateTime(r.startedAt)}</button>
                </Td>
                <Td>{r.projectName}</Td>
                <Td className="text-ink-soft">
                  {r.workflowName ?? '-'}{r.stage ? ` · ${r.stage}` : ''}
                  <div className="text-xs text-ink-mute">{r.sourceType === 'github_actions' ? `GitHub · ${r.triggerType ?? ''}` : r.sourceType === 'github_commits' ? 'GitHub 커밋' : 'Heartbeat'}{r.runAttempt && r.runAttempt > 1 ? ` · 시도 ${r.runAttempt}` : ''}</div>
                </Td>
                <Td>
                  <Badge tone={runTone(r.status)}>{RUN_STATUS_LABEL[r.status as RunStatus] ?? r.status}</Badge>
                  {r.rerunStatus && <div className="mt-1"><Badge tone="brand">재실행 {r.rerunStatus}</Badge></div>}
                </Td>
                <Td className="tabular whitespace-nowrap text-ink-soft">{fmtDuration(r.durationSeconds)}</Td>
                <Td className="max-w-[16rem] text-xs text-ink-soft">{r.safeErrorMessage ?? r.errorCode ?? '-'}</Td>
                <Td><ExternalLink href={r.externalUrl}>원본</ExternalLink></Td>
                <Td>
                  {r.sourceType === 'github_actions' && r.status === 'failure' && (
                    <Button
                      onClick={() => {
                        setIdemKey(newIdempotencyKey());
                        rerun.reset();
                        setRerunTarget(r);
                      }}
                    >
                      <RotateCcw className="size-4" aria-hidden /> 재실행
                    </Button>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>

      <Modal
        open={rerunTarget !== null}
        title="실패한 워크플로 재실행"
        onClose={() => setRerunTarget(null)}
        footer={
          rerun.isSuccess ? (
            <Button onClick={() => setRerunTarget(null)}>닫기</Button>
          ) : (
            <>
              <Button onClick={() => setRerunTarget(null)}>취소</Button>
              <Button variant="danger" loading={rerun.isPending} onClick={() => rerunTarget && rerun.mutate(rerunTarget)}>재실행 승인</Button>
            </>
          )
        }
      >
        {rerunTarget && (
          <div className="space-y-3">
            <p>
              <strong>{rerunTarget.projectName}</strong> · {rerunTarget.workflowName} ({fmtDateTime(rerunTarget.startedAt)})
            </p>
            <Notice tone="warn">
              실패한 job만 다시 실행합니다. 실행 직전에 GitHub에서 상태를 다시 확인하며, 실행 중이거나 성공한 run은 재실행하지 않습니다. 업로드/게시 작업은 중복 게시 위험이 있으니 게시 여부를 먼저 확인하세요.
            </Notice>
            {rerun.data && <Notice tone={rerun.data.duplicate ? 'neutral' : 'ok'}>{rerun.data.duplicate ? '이미 처리된 요청입니다(중복 방지).' : '재실행 요청이 수락되었습니다.'} <ExternalLink href={rerun.data.url}>GitHub에서 보기</ExternalLink></Notice>}
            {rerun.error && <ErrorBox message={errorMessage(rerun.error)} />}
          </div>
        )}
      </Modal>

      <Drawer
        open={selected !== null}
        eyebrow={selected ? `${selected.projectName} · ${fmtDateTime(selected.startedAt)}` : ''}
        title={selected ? `실행 상세 · ${selected.workflowName ?? selected.sourceType}` : '실행 상세'}
        onClose={() => setSelected(null)}
        footer={
          <>
            {selected?.externalUrl && <a href={selected.externalUrl} target="_blank" rel="noopener noreferrer" className="inline-flex h-8 items-center rounded-md border border-line px-3 text-label">GitHub에서 보기</a>}
            <Button onClick={() => setSelected(null)}>닫기</Button>
          </>
        }
      >
        {selected && (
          <div className="mb-5">
            <KeyValues
              items={[
                { k: '상태', v: <Badge tone={runTone(selected.status)}>{RUN_STATUS_LABEL[selected.status as RunStatus] ?? selected.status}</Badge> },
                { k: '소요', v: fmtDuration(selected.durationSeconds) },
                { k: '출처', v: selected.sourceType === 'github_actions' ? 'GitHub Actions' : selected.sourceType === 'github_commits' ? 'GitHub 커밋' : 'Heartbeat' },
              ]}
            />
          </div>
        )}
        {detail.isLoading ? (
          <Loading />
        ) : detail.data ? (
          <div className="space-y-4">
            <dl className="grid grid-cols-[8rem_1fr] gap-y-1 text-sm">
              {(['status', 'stage', 'branch', 'commit_sha', 'trigger_type', 'run_attempt', 'error_code', 'safe_error_message', 'summary'] as const).map((k) =>
                detail.data.run[k] !== null && detail.data.run[k] !== undefined ? (
                  <div key={k} className="contents">
                    <dt className="text-ink-mute">{RUN_FIELD_LABEL[k]}</dt>
                    <dd className="break-all">{String(detail.data.run[k])}</dd>
                  </div>
                ) : null,
              )}
            </dl>
            <div>
              <h3 className="mb-1 text-xs font-semibold text-ink-soft">이벤트 타임라인</h3>
              {detail.data.events.length === 0 ? (
                <p className="text-xs text-ink-mute">이벤트 없음(폴링으로 수집된 실행)</p>
              ) : (
                <ol className="space-y-1 text-xs">
                  {detail.data.events.map((e, i) => (
                    <li key={i} className="tabular">{fmtDateTime(e.created_at)} · {e.event_type} {e.status ?? ''} {e.stage ?? ''} {e.message ?? ''}</li>
                  ))}
                </ol>
              )}
            </div>
            {detail.data.reruns.length > 0 && (
              <div>
                <h3 className="mb-1 text-xs font-semibold text-ink-soft">재실행 요청</h3>
                <ul className="space-y-1 text-xs">
                  {detail.data.reruns.map((r, i) => (
                    <li key={i}>{fmtDateTime(r.created_at)} · {r.status} {r.response_code ?? ''} {r.safe_error_message ?? ''}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ) : null}
      </Drawer>
    </>
  );
}

const RUN_FIELD_LABEL: Record<string, string> = {
  status: '상태',
  stage: '단계',
  branch: '브랜치',
  commit_sha: '커밋',
  trigger_type: '트리거',
  run_attempt: '시도 횟수',
  error_code: '오류 코드',
  safe_error_message: '오류 내용',
  summary: '요약',
};

const RUN_SERIES = [
  { key: 'success', label: '성공', color: CHART.good },
  { key: 'failure', label: '실패', color: CHART.critical },
  { key: 'other', label: '기타', color: CHART.neutral },
];

/** 최근 14일 전체 실행 추이(대시보드와 같은 집계 API) */
function RunTrend() {
  const q = useQuery({
    queryKey: ['stats', 14],
    queryFn: () => get<{ daily: { date: string; success: number; failure: number; other: number }[] }>('/api/overview/stats?days=14'),
  });
  const daily = q.data?.daily ?? [];
  if (!daily.length) return null;
  const total = daily.reduce((s, d) => s + d.success + d.failure + d.other, 0);
  const fail = daily.reduce((s, d) => s + d.failure, 0);
  const ok = daily.reduce((s, d) => s + d.success, 0);
  return (
    <div className="mb-4 grid gap-4 lg:grid-cols-[1fr_2fr]">
      <MetricStrip
        cols={2}
        className="content-start lg:grid-cols-1"
        items={[
          { label: '14일 실행', value: total.toLocaleString('ko-KR'), chart: <Sparkline values={daily.map((d) => d.success + d.failure + d.other)} label="14일 일별 실행" width={84} height={26} /> },
          { label: '성공률', value: ok + fail ? `${Math.round((ok / (ok + fail)) * 100)}%` : '-', sub: `실패 ${fail}회 · 취소·건너뜀 제외` },
        ]}
      />
      <Panel title="최근 14일 실행 결과" actions={<Legend items={RUN_SERIES} />}>
        <DailyStackChart data={daily} series={RUN_SERIES} unit="회" height={168} label="최근 14일 일별 실행 결과" />
      </Panel>
    </div>
  );
}
