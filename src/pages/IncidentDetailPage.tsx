import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { Brain, GitCompare } from 'lucide-react';
import { RUN_STATUS_LABEL, SEVERITY_LABEL, type RunStatus } from '@shared/constants';
import { ANALYSIS_INFLIGHT, RUNBOOK_BY_KEY, type RunbookDefinition } from '@shared/ops';
import { errorMessage, get, post } from '@/lib/api';
import { fmtDateTime, fmtRelative } from '@/lib/format';
import type { IncidentDto } from '@/types/api';
import type { AnalysisDto, AnomalyDto, ExecutionDto } from '@/types/ops';
import {
  Badge,
  Button,
  EmptyState,
  ErrorBox,
  ExternalLink,
  Loading,
  Notice,
  PageHeader,
  Panel,
  runTone,
} from '@/components/ui';
import {
  AnalysisSections,
  AnalysisStatusBadge,
  ExecutionList,
  RiskBadge,
  RunbookAction,
  SeverityBadge,
} from '@/components/ops';

interface IncidentDetail {
  incident: IncidentDto;
  maintenanceJobs: {
    id: number;
    mode: string;
    status: string;
    routine_session_url: string | null;
    created_at: string;
  }[];
  project: { id: number; name: string; repo_owner: string | null } | null;
  relatedRun: {
    id: number;
    status: string;
    workflowName: string | null;
    startedAt: string | null;
    externalUrl: string | null;
    sourceType: string;
    runAttempt: number;
  } | null;
  analyses: AnalysisDto[];
  executions: ExecutionDto[];
  anomalies: AnomalyDto[];
  runbooks: RunbookDefinition[];
}

const STATUS_LABEL: Record<string, string> = {
  open: '열림',
  acknowledged: '확인 중',
  resolved: '해결됨',
  suppressed: '숨김',
};

export function IncidentDetailPage() {
  const id = Number(useParams().id);
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['incident', id],
    queryFn: () => get<IncidentDetail>(`/api/incidents/${id}`),
    // 분석이 진행 중일 때만 30초마다 다시 읽는다(불필요한 폴링 최소화)
    refetchInterval: (query) =>
      query.state.data?.analyses.some((a) => ANALYSIS_INFLIGHT.includes(a.status)) ? 30_000 : false,
  });
  const [useRoutine, setUseRoutine] = useState(true);
  const [selected, setSelected] = useState<number | null>(null);
  const [compare, setCompare] = useState<number | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['incident', id] });
    void qc.invalidateQueries({ queryKey: ['incidents'] });
    void qc.invalidateQueries({ queryKey: ['ops-summary'] });
  };
  const start = useMutation({
    mutationFn: () =>
      post<{ analysisId: number; status: string; message: string; sessionUrl: string | null }>(
        `/api/incidents/${id}/ai-analysis`,
        { useRoutine },
      ),
    onSuccess: (r) => {
      setSelected(r.analysisId);
      refresh();
    },
  });
  const act = useMutation({
    mutationFn: (action: 'acknowledge' | 'resolve') => post(`/api/incidents/${id}/${action}`, {}),
    onSuccess: refresh,
  });

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  const d = q.data!;
  const inc = d.incident;
  const inflight = d.analyses.find((a) => ANALYSIS_INFLIGHT.includes(a.status));
  const current = d.analyses.find((a) => a.id === selected) ?? d.analyses[0] ?? null;
  const other = compare ? d.analyses.find((a) => a.id === compare) : null;
  // 분석이 권장한 Runbook을 앞에, 장애 유형 기본 Runbook을 뒤에
  const recKeys = current?.recommendedRunbooks ?? [];
  const runbooks = [
    ...recKeys.map((k) => RUNBOOK_BY_KEY.get(k)).filter((x): x is RunbookDefinition => Boolean(x)),
    ...d.runbooks.filter((r) => !recKeys.includes(r.key)),
  ];
  const label = `${d.project?.name ?? '전역'} · ${inc.title}`;

  return (
    <>
      <PageHeader
        title={inc.title}
        description={
          <>
            {d.project ? (
              <Link to={`/projects/${d.project.id}`} className="hover:underline">
                {d.project.name}
              </Link>
            ) : (
              '전역 장애'
            )}{' '}
            · {inc.category} · 최초 {fmtDateTime(inc.firstSeenAt)} · 최근 {fmtRelative(inc.lastSeenAt)} · 반복{' '}
            {inc.occurrenceCount}회
          </>
        }
        actions={
          <>
            <Badge tone={inc.severity === 'critical' || inc.severity === 'high' ? 'fail' : 'warn'}>
              {SEVERITY_LABEL[inc.severity]}
            </Badge>
            <Badge tone={inc.status === 'resolved' ? 'ok' : 'warn'}>{STATUS_LABEL[inc.status] ?? inc.status}</Badge>
            {inc.status === 'open' && <Button onClick={() => act.mutate('acknowledge')}>확인</Button>}
            {inc.status !== 'resolved' && <Button onClick={() => act.mutate('resolve')}>해결</Button>}
          </>
        }
      />
      {inc.description && inc.description !== inc.title && <Notice>{inc.description}</Notice>}
      {act.error && <ErrorBox message={errorMessage(act.error)} />}

      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="space-y-4">
          <Panel
            title={
              <span className="inline-flex items-center gap-1.5">
                <Brain className="size-4" aria-hidden /> AI 장애 분석
              </span>
            }
            actions={
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1.5 text-xs text-ink-soft">
                  <input type="checkbox" checked={useRoutine} onChange={(e) => setUseRoutine(e.target.checked)} />{' '}
                  Claude Routine 상세 분석 포함
                </label>
                <Button
                  variant="primary"
                  onClick={() => start.mutate()}
                  loading={start.isPending}
                  disabled={Boolean(inflight)}
                  title={inflight ? '진행 중인 분석이 있습니다' : undefined}
                >
                  {d.analyses.length ? '다시 분석' : 'AI 분석 시작'}
                </Button>
              </div>
            }
          >
            {start.data && (
              <div className="mb-3">
                <Notice
                  tone={
                    start.data.status === 'ai_requested'
                      ? 'brand'
                      : start.data.status.includes('fail')
                        ? 'warn'
                        : 'neutral'
                  }
                >
                  {start.data.message}{' '}
                  {start.data.sessionUrl && <ExternalLink href={start.data.sessionUrl}>세션 열기</ExternalLink>}
                </Notice>
              </div>
            )}
            {start.error && <ErrorBox message={errorMessage(start.error)} />}
            {inflight && (
              <div className="mb-3">
                <Notice tone="brand">
                  분석 #{inflight.id} 진행 중 — <AnalysisStatusBadge status={inflight.status} /> 결과 회신을 기다리는
                  동안 중복 요청은 막습니다(최대 6시간).{' '}
                  {inflight.routineSessionUrl && (
                    <ExternalLink href={inflight.routineSessionUrl}>Routine 세션</ExternalLink>
                  )}
                </Notice>
              </div>
            )}
            {!current ? (
              <EmptyState title="아직 분석 기록이 없습니다.">
                HQ에 쌓인 실행 이력·커밋·이전 장애를 모아 원인 후보를 정리합니다. Routine이 연결돼 있으면 같은 데이터로
                상세 분석을 요청합니다.
              </EmptyState>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-2 text-xs text-ink-mute">
                  <span>분석 #{current.id}</span>
                  <AnalysisStatusBadge status={current.status} />
                  <span>요청 {fmtDateTime(current.requestedAt)}</span>
                  {current.completedAt && <span>완료 {fmtDateTime(current.completedAt)}</span>}
                  <span>
                    제공: {current.provider === 'claude_routine' ? 'Claude Routine + 규칙 기반' : '규칙 기반(AI 아님)'}
                  </span>
                </div>
                {current.errorMessage && <Notice tone="warn">{current.errorMessage}</Notice>}
                {current.ai ? (
                  <div className="rounded-md border border-brand/30 p-3">
                    <AnalysisSections body={current.ai} title="AI 분석 결과(Claude Routine 회신)" />
                  </div>
                ) : current.provider === 'claude_routine' ? (
                  <p className="text-xs text-ink-mute">
                    AI 결과가 아직 도착하지 않았습니다. 아래는 HQ 규칙 기반 분석입니다.
                  </p>
                ) : null}
                <div className="rounded-md border border-line p-3">
                  <AnalysisSections
                    body={{ ...current.rule, summary: current.ai ? undefined : current.summary }}
                    title="규칙 기반 분석(HQ 데이터)"
                  />
                </div>
                <details className="text-sm">
                  <summary className="cursor-pointer text-ink-soft">
                    근거 데이터 · 데이터 접근 상태 · 관련 실행 · 이전 유사 장애
                  </summary>
                  <div className="mt-2 grid gap-3 md:grid-cols-2">
                    <div>
                      <h4 className="mb-1 text-xs font-semibold text-ink-soft">데이터 접근</h4>
                      <ul className="space-y-0.5 text-xs">
                        {current.dataAccess.map((x, i) => (
                          <li key={i}>
                            <Badge tone={x.status === 'ok' ? 'ok' : x.status === 'empty' ? 'neutral' : 'warn'}>
                              {x.status === 'ok' ? '확인' : x.status === 'empty' ? '데이터 없음' : '접근 불가'}
                            </Badge>{' '}
                            {x.source} — {x.detail}
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <h4 className="mb-1 text-xs font-semibold text-ink-soft">관련 실행</h4>
                      <ul className="space-y-0.5 text-xs">
                        {current.relatedRuns.map((r) => (
                          <li key={r.id} className="tabular">
                            #{r.id} {fmtDateTime(r.startedAt)} {r.workflow ?? ''}{' '}
                            <Badge tone={runTone(r.status)}>
                              {RUN_STATUS_LABEL[r.status as RunStatus] ?? r.status}
                            </Badge>{' '}
                            {r.errorCode ?? ''}
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div className="md:col-span-2">
                      <h4 className="mb-1 text-xs font-semibold text-ink-soft">이전 유사 장애</h4>
                      {current.similarIncidents.length ? (
                        <ul className="space-y-0.5 text-xs">
                          {current.similarIncidents.map((s) => (
                            <li key={s.id}>
                              <Link to={`/incidents/${s.id}`} className="hover:underline">
                                #{s.id} {s.title}
                              </Link>{' '}
                              · {s.projectName ?? '전역'} ·{' '}
                              {s.resolvedAt ? `해결 ${fmtDateTime(s.resolvedAt)}` : '미해결'}
                              {s.analysisSummary && <span className="block text-ink-mute">{s.analysisSummary}</span>}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-xs text-ink-mute">최근 90일 안에 같은 유형의 장애가 없습니다.</p>
                      )}
                    </div>
                  </div>
                </details>
              </div>
            )}
          </Panel>

          {d.analyses.length > 1 && (
            <Panel
              title={
                <span className="inline-flex items-center gap-1.5">
                  <GitCompare className="size-4" aria-hidden /> 분석 이력·비교
                </span>
              }
            >
              <ul className="divide-y divide-line text-sm">
                {d.analyses.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <button type="button" className="text-left hover:underline" onClick={() => setSelected(a.id)}>
                      #{a.id} {fmtDateTime(a.requestedAt)} <AnalysisStatusBadge status={a.status} />{' '}
                      {a.id === current?.id && <Badge tone="brand">표시 중</Badge>}
                    </button>
                    {a.id !== current?.id && (
                      <Button variant="ghost" onClick={() => setCompare(compare === a.id ? null : a.id)}>
                        {compare === a.id ? '비교 닫기' : '현재 분석과 비교'}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
              {other && current && <AnalysisCompare a={current} b={other} />}
            </Panel>
          )}
        </div>

        <div className="space-y-4">
          <Panel title="관련 실행">
            {d.relatedRun ? (
              <div className="space-y-1 text-sm">
                <p>
                  #{d.relatedRun.id} {d.relatedRun.workflowName ?? d.relatedRun.sourceType} · 시도{' '}
                  {d.relatedRun.runAttempt}회차
                </p>
                <p className="tabular text-ink-soft">
                  {fmtDateTime(d.relatedRun.startedAt)}{' '}
                  <Badge tone={runTone(d.relatedRun.status)}>
                    {RUN_STATUS_LABEL[d.relatedRun.status as RunStatus] ?? d.relatedRun.status}
                  </Badge>
                </p>
                <ExternalLink href={d.relatedRun.externalUrl}>원본 실행 열기</ExternalLink>
              </div>
            ) : (
              <p className="text-sm text-ink-mute">연결된 실행이 없습니다.</p>
            )}
          </Panel>

          <Panel
            title="복구 Runbook"
            actions={
              <Link to="/runbooks" className="text-xs text-brand-ink hover:underline">
                전체
              </Link>
            }
          >
            {runbooks.length === 0 ? (
              <p className="text-sm text-ink-mute">이 장애 유형에 등록된 Runbook이 없습니다.</p>
            ) : (
              <ul className="divide-y divide-line text-sm">
                {runbooks.map((rb) => (
                  <li key={rb.key} className="space-y-1.5 py-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium">{rb.name}</span>
                      <RiskBadge risk={rb.risk} />
                      {recKeys.includes(rb.key) && <Badge tone="brand">분석 권장</Badge>}
                    </div>
                    <p className="text-xs text-ink-mute">{rb.executable ? rb.conditions : rb.notImplementedReason}</p>
                    {inc.status !== 'resolved' || rb.risk === 'LOW' ? (
                      <RunbookAction
                        rb={rb}
                        target={{
                          projectId: d.project?.id ?? null,
                          incidentId: inc.id,
                          analysisId: current?.id ?? null,
                          runId: d.relatedRun?.id ?? null,
                          label,
                        }}
                        onDone={refresh}
                      />
                    ) : (
                      <p className="text-xs text-ink-mute">해결된 장애에는 외부 실행 조치를 하지 않습니다.</p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="복구 실행 이력">
            <ExecutionList items={d.executions} />
          </Panel>

          {d.anomalies.length > 0 && (
            <Panel title="연결된 이상 징후">
              <ul className="space-y-1.5 text-sm">
                {d.anomalies.map((a) => (
                  <li key={a.id} className="flex items-center gap-2">
                    <SeverityBadge severity={a.severity} />
                    <Link to={`/anomalies/${a.id}`} className="hover:underline">
                      {a.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      </div>
    </>
  );
}

/** 두 분석의 원인 후보를 나란히: 새로 나온 것·사라진 것·신뢰도 변화 */
function AnalysisCompare({ a, b }: { a: AnalysisDto; b: AnalysisDto }) {
  const hyp = (x: AnalysisDto) => x.ai?.hypotheses ?? x.rule.hypotheses;
  const ha = hyp(a);
  const hb = hyp(b);
  const titlesB = new Map(hb.map((h) => [h.title, h.confidence]));
  const titlesA = new Set(ha.map((h) => h.title));
  return (
    <div className="mt-3 grid gap-3 text-sm md:grid-cols-2">
      <div>
        <h4 className="mb-1 text-xs font-semibold">현재 #{a.id}</h4>
        <ul className="space-y-1">
          {ha.map((h, i) => (
            <li key={i}>
              {!titlesB.has(h.title) && <Badge tone="brand">새로 나옴</Badge>} {h.title}{' '}
              <span className="text-xs text-ink-mute">
                ({h.confidence}
                {titlesB.has(h.title) && titlesB.get(h.title) !== h.confidence ? ` ← ${titlesB.get(h.title)}` : ''})
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div>
        <h4 className="mb-1 text-xs font-semibold">비교 #{b.id}</h4>
        <ul className="space-y-1">
          {hb.map((h, i) => (
            <li key={i} className={titlesA.has(h.title) ? '' : 'text-ink-mute line-through'}>
              {h.title} <span className="text-xs">({h.confidence})</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
