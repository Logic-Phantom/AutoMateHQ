import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { AGENT_RISK_LABEL, type StepDto, type TaskDetailDto } from '@shared/agent';
import { errorMessage, get, post } from '@/lib/api';
import { fmtDateTime, fmtRelative } from '@/lib/format';
import { Badge, Button, ErrorBox, Loading, Modal, Notice, PageHeader, Panel, cx, inputCls } from '@/components/ui';
import { CHART, Legend, SegmentedBar } from '@/components/charts';
import { AgentRiskBadge, ProgressBar, StepStatusBadge, TaskStatusBadge, VerificationBadge } from '@/components/agent';

const LINK_PATH: Record<string, (id: number) => string> = {
  maintenance_job: () => '/maintenance',
  runbook_execution: () => '/runbooks',
  ai_analysis: () => '/incidents',
};

export function AgentTaskPage() {
  const id = Number(useParams().id);
  const qc = useQueryClient();
  const key = ['agent', 'task', id];
  const task = useQuery({
    queryKey: key,
    queryFn: () => get<TaskDetailDto>(`/api/agent/tasks/${id}`),
    enabled: Number.isFinite(id),
  });
  const setTask = (t: TaskDetailDto) => {
    qc.setQueryData(key, t);
    void qc.invalidateQueries({ queryKey: ['agent', 'tasks'] });
  };
  const runM = useMutation({ mutationFn: () => post<TaskDetailDto>(`/api/agent/tasks/${id}/run`), onSuccess: setTask });
  const cancelM = useMutation({
    mutationFn: () => post<TaskDetailDto>(`/api/agent/tasks/${id}/cancel`),
    onSuccess: setTask,
  });
  const [approving, setApproving] = useState<{ step: StepDto; kind: 'approve' | 'reject' } | null>(null);

  // 화면이 열려 있는 동안 남은 Step을 요청 예산 안에서 이어서 처리한다(스케줄러도 10·40분 tick에 이어받음)
  const status = task.data?.status;
  const runPending = runM.isPending;
  const runMutate = runM.mutate;
  useEffect(() => {
    if (!status || runPending) return;
    const delay = status === 'QUEUED' || status === 'RUNNING' ? 1500 : status === 'VERIFYING' ? 60_000 : 0;
    if (!delay) return;
    const t = window.setTimeout(() => runMutate(), delay);
    return () => window.clearTimeout(t);
  }, [status, runPending, runMutate, task.dataUpdatedAt]);

  if (task.isLoading) return <Loading />;
  if (task.error) return <ErrorBox message={errorMessage(task.error)} onRetry={() => void task.refetch()} />;
  const t = task.data!;
  const active = ['PLANNED', 'WAITING_APPROVAL', 'QUEUED', 'RUNNING', 'VERIFYING'].includes(t.status);
  const waiting = t.steps.filter((s) => s.status === 'WAITING_APPROVAL');

  return (
    <>
      <Link to="/agent" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-soft hover:text-ink">
        <ArrowLeft className="size-4" aria-hidden />
        AI Agent
      </Link>
      <PageHeader
        title={`작업 #${t.id}`}
        description={t.command}
        actions={
          <>
            <TaskStatusBadge status={t.status} />
            {t.status === 'VERIFYING' && (
              <Button onClick={() => runM.mutate()} loading={runM.isPending}>
                <RefreshCw className="size-4" aria-hidden />
                결과 다시 확인
              </Button>
            )}
            {active && (
              <Button
                variant="danger"
                onClick={() => cancelM.mutate()}
                loading={cancelM.isPending}
                disabled={t.cancelRequested}
              >
                {t.cancelRequested ? '취소 요청됨' : '작업 취소'}
              </Button>
            )}
          </>
        }
      />
      {(runM.error || cancelM.error) && (
        <div className="mb-3">
          <ErrorBox message={errorMessage(runM.error ?? cancelM.error)} />
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="요약" className="lg:col-span-2">
          <p className="text-sm text-ink">{t.summary || t.plan.summary}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ink-mute">
            <ProgressBar done={t.progress.done} total={t.progress.total} />
            <AgentRiskBadge risk={t.risk} />
            <span>생성 {fmtDateTime(t.createdAt)}</span>
            {t.completedAt && <span>종료 {fmtDateTime(t.completedAt)}</span>}
          </div>
          {t.status === 'WAITING_APPROVAL' && t.approvalExpiresAt && (
            <div className="mt-3">
              <Notice tone="warn">
                승인 대기 {waiting.length}단계 · {fmtDateTime(t.approvalExpiresAt)}까지 승인하지 않으면 만료되고
                실행하지 않습니다.
              </Notice>
            </div>
          )}
          {t.status === 'VERIFYING' && (
            <div className="mt-3">
              <Notice tone="brand">
                외부 작업은 요청만 수락된 상태입니다. 기존 기록(유지보수 작업·Runbook 실행·분석)이 갱신되면 완료로
                바꿉니다.
              </Notice>
            </div>
          )}
          {t.errorMessage && (
            <div className="mt-3">
              <Notice tone="fail">{t.errorMessage}</Notice>
            </div>
          )}
          {!!t.result.highlights?.length && (
            <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">
              {t.result.highlights.map((h, i) => (
                <li key={i}>{h}</li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel title="결과 보고">
          {!t.result.sections?.length ? (
            <p className="text-sm text-ink-mute">{active ? '처리 중입니다.' : '보고할 내용이 없습니다.'}</p>
          ) : (
            <div className="space-y-3">
              {t.result.sections.map((s) => (
                <section key={s.title}>
                  <h3 className="text-xs font-semibold text-ink-soft">{s.title}</h3>
                  <ul className="mt-1 space-y-0.5 text-sm break-words">
                    {s.lines.map((l, i) => (
                      <li key={i}>{l}</li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </Panel>
      </div>

      <Panel title={`실행 단계 ${t.steps.length}개`} className="mt-4">
        <StepDistribution steps={t.steps} />
        <ol className="mt-5">
          {t.steps.map((s) => (
            <StepRow key={s.id} step={s} onDecide={(kind) => setApproving({ step: s, kind })} />
          ))}
        </ol>
      </Panel>

      {t.plan.unsupported.length > 0 && (
        <Panel title="실행하지 않은 요청" className="mt-4">
          <ul className="space-y-1.5 text-sm">
            {t.plan.unsupported.map((u, i) => (
              <li key={i}>
                <span className="font-medium">{u.label}</span>
                {u.projectName && <span className="text-ink-soft"> · {u.projectName}</span>}
                <span className="block text-xs text-ink-mute">{u.reason}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      {t.approvals.length > 0 && (
        <Panel title="승인 기록" className="mt-4">
          <ul className="space-y-1.5 text-xs">
            {t.approvals.map((a) => (
              <li key={a.id} className="flex flex-wrap gap-x-2">
                <Badge tone={a.decision === 'approved' ? 'ok' : 'neutral'}>
                  {a.decision === 'approved' ? '승인' : '거절'}
                </Badge>
                <span>단계 #{t.steps.find((s) => s.id === a.stepId)?.order ?? a.stepId}</span>
                <span className="text-ink-mute">
                  {a.approver} · {fmtRelative(a.decidedAt)}
                </span>
                {a.consumedAt && <span className="text-ink-mute">실행에 사용됨</span>}
                {a.invalidatedAt && <span className="text-fail-ink">무효: {a.invalidReason}</span>}
                {a.note && <span className="w-full text-ink-soft">메모: {a.note}</span>}
              </li>
            ))}
          </ul>
        </Panel>
      )}

      {approving && <DecisionModal taskId={t.id} {...approving} onClose={() => setApproving(null)} onDone={setTask} />}
    </>
  );
}

function StepRow({ step: s, onDecide }: { step: StepDto; onDecide: (kind: 'approve' | 'reject') => void }) {
  const link = s.linked && LINK_PATH[s.linked.type];
  return (
    <li className="relative border-l border-line pb-5 pl-5 last:border-transparent last:pb-0">
      <span
        aria-hidden
        className={cx(
          'absolute top-1 -left-[5px] size-[9px] rounded-full ring-4 ring-surface',
          BUCKET_DOT[bucketOf(s)],
        )}
      />
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-xs text-ink-mute tabular-nums">{String(s.order).padStart(2, '0')}</span>
        <span className="min-w-0 flex-1 basis-40 text-sm font-medium break-words">{s.title}</span>
        <AgentRiskBadge risk={s.risk} short />
        <StepStatusBadge status={s.status} />
        {s.verification !== 'NOT_RUN' && <VerificationBadge status={s.verification} />}
      </div>
      <p className="mt-1 text-xs text-ink-mute">
        <code>{s.skillId}</code>
        {s.projectName && <> · {s.projectName}</>}
        {s.attempts > 0 && (
          <>
            {' '}
            · 시도 {s.attempts}/{s.maxAttempts}
          </>
        )}
        {link && s.linked && (
          <>
            {' '}
            ·{' '}
            <Link className="text-brand-ink hover:underline" to={link(s.linked.id)}>
              연결된 기록 #{s.linked.id}
            </Link>
          </>
        )}
      </p>
      {s.verificationNote && <p className="mt-1 text-xs text-ink-soft">{s.verificationNote}</p>}
      {s.errorMessage && (
        <p className="mt-1 text-xs text-fail-ink">
          {s.errorCode}: {s.errorMessage}
        </p>
      )}
      {s.status === 'WAITING_APPROVAL' && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => onDecide('approve')}>
            승인하고 실행
          </Button>
          <Button onClick={() => onDecide('reject')}>거절</Button>
        </div>
      )}
      {Object.keys(s.output).length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer text-xs text-ink-soft">원본 결과 보기</summary>
          <pre className="mt-1 max-h-64 overflow-auto rounded-sm bg-sunken p-2 text-[11px] leading-relaxed whitespace-pre-wrap break-all">
            {JSON.stringify(s.output, null, 2)}
          </pre>
        </details>
      )}
    </li>
  );
}

function DecisionModal({
  taskId,
  step,
  kind,
  onClose,
  onDone,
}: {
  taskId: number;
  step: StepDto;
  kind: 'approve' | 'reject';
  onClose: () => void;
  onDone: (t: TaskDetailDto) => void;
}) {
  const [note, setNote] = useState('');
  const m = useMutation({
    mutationFn: () =>
      post<TaskDetailDto>(
        `/api/agent/tasks/${taskId}/${kind}`,
        kind === 'approve'
          ? { stepId: step.id, paramsHash: step.paramsHash, note: note || undefined }
          : { stepId: step.id, note: note || undefined },
      ),
    onSuccess: (t) => {
      onDone(t);
      onClose();
    },
  });
  return (
    <Modal
      open
      title={kind === 'approve' ? '이 단계를 승인할까요?' : '이 단계를 거절할까요?'}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>닫기</Button>
          <Button variant={kind === 'approve' ? 'primary' : 'danger'} loading={m.isPending} onClick={() => m.mutate()}>
            {kind === 'approve' ? '승인하고 실행' : '거절'}
          </Button>
        </>
      }
    >
      <p className="font-medium">{step.title}</p>
      <p className="mt-1 text-xs text-ink-mute">
        {AGENT_RISK_LABEL[step.risk]} · <code>{step.skillId}</code>
        {step.projectName && <> · {step.projectName}</>}
      </p>
      <h3 className="mt-3 text-xs font-semibold text-ink-soft">실행 파라미터</h3>
      <pre className="mt-1 max-h-40 overflow-auto rounded-sm bg-sunken p-2 text-[11px] whitespace-pre-wrap break-all">
        {JSON.stringify(step.input, null, 2)}
      </pre>
      {kind === 'approve' && (
        <p className="mt-2 text-xs text-ink-mute">
          승인은 이 파라미터(해시 {step.paramsHash.slice(0, 12)}…)에만 적용되고 24시간 뒤 만료됩니다. 실행 직전에 다시
          확인해 파라미터가 바뀌었으면 실행하지 않습니다. 같은 날 같은 외부 조치는 한 번만 실행합니다.
        </p>
      )}
      <div className="mt-3">
        <label htmlFor="decision-note" className="block text-xs font-medium text-ink-soft">
          메모(선택)
        </label>
        <input
          id="decision-note"
          className={inputCls}
          maxLength={300}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>
      {m.error && (
        <div className="mt-3">
          <ErrorBox message={errorMessage(m.error)} />
        </div>
      )}
    </Modal>
  );
}

/** 단계 상태를 결과 기준 5묶음으로 — ‘요청 수락’과 ‘완료’를 같은 색으로 칠하지 않는다 */
const BUCKETS = [
  { key: 'done', label: '완료', color: CHART.good },
  { key: 'pending', label: '결과 확인 중', color: CHART.series1 },
  { key: 'approval', label: '승인 대기', color: CHART.warning },
  { key: 'fail', label: '실패·확인 불가', color: CHART.critical },
  { key: 'idle', label: '대기·건너뜀', color: CHART.neutral },
] as const;
type Bucket = (typeof BUCKETS)[number]['key'];
const BUCKET_DOT: Record<Bucket, string> = {
  done: 'bg-ok',
  pending: 'bg-brand',
  approval: 'bg-warn',
  fail: 'bg-fail',
  idle: 'bg-line-strong',
};

function bucketOf(s: StepDto): Bucket {
  if (s.status === 'WAITING_APPROVAL') return 'approval';
  if (s.status === 'FAILED' || s.verification === 'FAILED' || s.verification === 'UNCONFIRMED') return 'fail';
  if (
    s.status === 'SUCCEEDED' &&
    (s.verification === 'VERIFIED_COMPLETED' || s.verification === 'REPORTED_COMPLETED' || s.verification === 'PARTIAL')
  )
    return 'done';
  if (s.status === 'SUCCEEDED' || s.status === 'RUNNING' || s.status === 'APPROVED') return 'pending';
  return 'idle';
}

function StepDistribution({ steps }: { steps: StepDto[] }) {
  const counts = BUCKETS.map((b) => ({
    key: b.key,
    label: b.label,
    color: b.color,
    value: steps.filter((s) => bucketOf(s) === b.key).length,
  }));
  return (
    <div>
      <SegmentedBar label="단계 상태 분포" height={8} parts={counts} />
      <div className="mt-2.5">
        <Legend
          items={counts.filter((c) => c.value > 0).map((c) => ({ label: c.label, color: c.color, value: c.value }))}
        />
      </div>
    </div>
  );
}
