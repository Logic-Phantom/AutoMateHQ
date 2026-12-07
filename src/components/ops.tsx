import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { AlertTriangle, Info, OctagonAlert, Play, ShieldCheck } from 'lucide-react';
import {
  ANALYSIS_STATUS_LABEL,
  ANOMALY_SEVERITY_LABEL,
  CONFIDENCE_LABEL,
  EXECUTION_STATUS_LABEL,
  HEALTH_GRADE_LABEL,
  INTEGRATION_HEALTH_LABEL,
  RISK_LABEL,
  VERIFICATION_STATUS_LABEL,
  type AnalysisStatus,
  type AnomalySeverity,
  type Confidence,
  type HealthGrade,
  type IntegrationHealthState,
  type RiskLevel,
  type RunbookDefinition,
} from '@shared/ops';
import { errorMessage, post } from '@/lib/api';
import { fmtDateTime, newIdempotencyKey } from '@/lib/format';
import type { AnalysisBody, ExecutionDto } from '@/types/ops';
import { Badge, Button, ErrorBox, Modal, Notice, cx, type Tone } from './ui';

// ---------------- 배지 ----------------
const SEV_TONE: Record<AnomalySeverity, Tone> = { INFO: 'neutral', WARNING: 'warn', CRITICAL: 'fail' };
const SEV_ICON = { INFO: Info, WARNING: AlertTriangle, CRITICAL: OctagonAlert } as const;
export function SeverityBadge({ severity }: { severity: AnomalySeverity }) {
  const Icon = SEV_ICON[severity] ?? Info;
  return (
    <Badge tone={SEV_TONE[severity] ?? 'neutral'}>
      <Icon className="mr-1 size-3" aria-hidden />
      {ANOMALY_SEVERITY_LABEL[severity] ?? severity}
    </Badge>
  );
}

export const gradeTone = (g: HealthGrade | null): Tone =>
  !g
    ? 'neutral'
    : g === 'EXCELLENT' || g === 'GOOD'
      ? 'ok'
      : g === 'NORMAL'
        ? 'brand'
        : g === 'WARNING'
          ? 'warn'
          : 'fail';

/** 건강 점수. 데이터 부족이면 숫자를 보여 주지 않는다. */
export function HealthBadge({
  score,
  grade,
  change,
  reason,
  compact,
}: {
  score: number | null;
  grade: HealthGrade | null;
  change?: number | null;
  reason?: string | null;
  compact?: boolean;
}) {
  if (score === null) return <Badge title={reason ?? undefined}>평가 데이터 부족</Badge>;
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span className="tabular text-sm font-semibold text-ink">{score}</span>
      {!compact && grade && <Badge tone={gradeTone(grade)}>{HEALTH_GRADE_LABEL[grade]}</Badge>}
      {change !== null && change !== undefined && change !== 0 && (
        <span className={cx('tabular text-xs', change < 0 ? 'text-fail-ink' : 'text-ok-ink')}>
          {change > 0 ? '▲' : '▼'}
          {Math.abs(change)}
        </span>
      )}
    </span>
  );
}

const STATE_TONE: Record<IntegrationHealthState, Tone> = {
  CONNECTED: 'ok',
  EXPIRING: 'warn',
  EXPIRED: 'fail',
  DISCONNECTED: 'neutral',
  ERROR: 'fail',
  UNKNOWN: 'neutral',
};
export const IntegrationStateBadge = ({ state }: { state: IntegrationHealthState }) => (
  <Badge tone={STATE_TONE[state]}>{INTEGRATION_HEALTH_LABEL[state] ?? state}</Badge>
);

const RISK_TONE: Record<RiskLevel, Tone> = { LOW: 'ok', MEDIUM: 'warn', HIGH: 'fail' };
export const RiskBadge = ({ risk }: { risk: RiskLevel }) => (
  <Badge tone={RISK_TONE[risk]} title={RISK_LABEL[risk]}>
    위험 {risk}
  </Badge>
);

const ANALYSIS_TONE: Record<AnalysisStatus, Tone> = {
  collecting: 'brand',
  rule_done: 'neutral',
  ai_requested: 'brand',
  ai_completed: 'ok',
  ai_failed: 'fail',
  ai_no_reply: 'warn',
  failed: 'fail',
};
export const AnalysisStatusBadge = ({ status }: { status: AnalysisStatus }) => (
  <Badge tone={ANALYSIS_TONE[status] ?? 'neutral'}>{ANALYSIS_STATUS_LABEL[status] ?? status}</Badge>
);

const CONF_TONE: Record<Confidence, Tone> = { high: 'fail', medium: 'warn', low: 'neutral' };
export const ConfidenceBadge = ({ c }: { c: Confidence }) => (
  <Badge tone={CONF_TONE[c]}>신뢰도 {CONFIDENCE_LABEL[c]}</Badge>
);

export function ExecutionBadges({ e }: { e: Pick<ExecutionDto, 'status' | 'verificationStatus'> }) {
  const st: Tone =
    e.status === 'succeeded' ? 'ok' : e.status === 'failed' || e.status === 'rejected' ? 'fail' : 'brand';
  const vt: Tone =
    e.verificationStatus === 'recovered'
      ? 'ok'
      : e.verificationStatus === 'not_recovered'
        ? 'fail'
        : e.verificationStatus === 'unverified'
          ? 'warn'
          : e.verificationStatus === 'pending'
            ? 'brand'
            : 'neutral';
  return (
    <span className="inline-flex flex-wrap gap-1">
      <Badge tone={st}>{EXECUTION_STATUS_LABEL[e.status] ?? e.status}</Badge>
      {e.verificationStatus !== 'not_applicable' && (
        <Badge tone={vt}>{VERIFICATION_STATUS_LABEL[e.verificationStatus] ?? e.verificationStatus}</Badge>
      )}
    </span>
  );
}

// ---------------- 분석 본문 ----------------
/** FACT / HYPOTHESIS / UNKNOWN을 반드시 나눠 보여 준다 */
export function AnalysisSections({ body, title }: { body: AnalysisBody; title?: string }) {
  return (
    <div className="space-y-3 text-sm">
      {title && <h3 className="text-label font-semibold text-ink">{title}</h3>}
      {body.summary && <p className="text-ink-soft">{body.summary}</p>}
      <section aria-label="확인된 사실">
        <h4 className="mb-1 text-xs font-semibold text-ok-ink">FACT · 확인된 사실</h4>
        {body.facts.length ? (
          <ul className="list-disc space-y-0.5 pl-5 text-ink">
            {body.facts.map((f, i) => (
              <li key={i}>{f}</li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-ink-mute">회신에 사실 항목이 없습니다.</p>
        )}
      </section>
      <section aria-label="추정 원인">
        <h4 className="mb-1 text-xs font-semibold text-warn-ink">HYPOTHESIS · 추정 원인(확정 아님)</h4>
        {body.hypotheses.length ? (
          <ol className="space-y-2">
            {body.hypotheses.map((h, i) => (
              <li key={i} className="rounded-md border border-line px-3 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">{h.title}</span>
                  <ConfidenceBadge c={h.confidence} />
                </div>
                {h.evidence.length > 0 && (
                  <details className="mt-1 text-xs text-ink-soft">
                    <summary className="cursor-pointer text-ink-mute">근거 {h.evidence.length}건</summary>
                    <ul className="mt-1 list-disc pl-5">
                      {h.evidence.map((e, j) => (
                        <li key={j} className="break-all">
                          {e}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-xs text-ink-mute">원인 후보 없음</p>
        )}
      </section>
      <section aria-label="판단 불가">
        <h4 className="mb-1 text-xs font-semibold text-neutral-ink">UNKNOWN · 지금 데이터로 판단할 수 없는 것</h4>
        {body.unknowns.length ? (
          <ul className="list-disc space-y-0.5 pl-5 text-ink-soft">
            {body.unknowns.map((u, i) => (
              <li key={i}>{u}</li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-ink-mute">없음</p>
        )}
      </section>
      {body.recommendations.length > 0 && (
        <section aria-label="권장 조치">
          <h4 className="mb-1 text-xs font-semibold text-brand-ink">권장 조치</h4>
          <ul className="list-disc space-y-0.5 pl-5">
            {body.recommendations.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

// ---------------- Runbook 실행 ----------------
export interface RunbookTarget {
  projectId?: number | null;
  incidentId?: number | null;
  anomalyId?: number | null;
  analysisId?: number | null;
  runId?: number | null;
  label: string;
}

/**
 * Runbook 실행 버튼 + 승인 모달. 기존 재실행 모달과 같은 절차(확인 → idempotency key → 결과 표시)를 쓴다.
 * LOW는 확인 문구 없이 실행, MEDIUM은 ‘승인’ 버튼이 확인 문구(EXECUTE)를 보낸다, 실행기가 없는 조치는 버튼을 두지 않는다.
 */
export function RunbookAction({
  rb,
  target,
  onDone,
}: {
  rb: RunbookDefinition;
  target: RunbookTarget;
  onDone?: () => void;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState(newIdempotencyKey());
  const exec = useMutation({
    mutationFn: () =>
      post<{ duplicate: boolean; execution: ExecutionDto }>(`/api/runbooks/${rb.key}/execute`, {
        projectId: target.projectId ?? undefined,
        incidentId: target.incidentId ?? undefined,
        anomalyId: target.anomalyId ?? undefined,
        analysisId: target.analysisId ?? undefined,
        runId: target.runId ?? undefined,
        idempotencyKey: key,
        ...(rb.risk !== 'LOW' ? { confirm: 'EXECUTE' } : {}),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['incident'] });
      void qc.invalidateQueries({ queryKey: ['runbooks'] });
      void qc.invalidateQueries({ queryKey: ['ops-summary'] });
      onDone?.();
    },
  });
  if (!rb.executable) return <Badge title={rb.notImplementedReason}>권장 조치(실행 버튼 없음)</Badge>;
  const result = exec.data?.execution;
  return (
    <>
      <Button
        variant={rb.risk === 'LOW' ? 'secondary' : 'primary'}
        onClick={() => {
          setKey(newIdempotencyKey());
          exec.reset();
          setOpen(true);
        }}
      >
        <Play className="size-3.5" aria-hidden /> {rb.risk === 'LOW' ? '점검 실행' : '실행 승인 요청'}
      </Button>
      <Modal
        open={open}
        title={`${rb.name}${rb.risk === 'LOW' ? '' : ' — 승인'}`}
        onClose={() => setOpen(false)}
        footer={
          exec.isSuccess ? (
            <Button onClick={() => setOpen(false)}>닫기</Button>
          ) : (
            <>
              <Button onClick={() => setOpen(false)}>취소</Button>
              <Button
                variant={rb.risk === 'LOW' ? 'primary' : 'danger'}
                loading={exec.isPending}
                onClick={() => exec.mutate()}
              >
                {rb.risk === 'LOW' ? '실행' : '승인하고 실행'}
              </Button>
            </>
          )
        }
      >
        <div className="space-y-3">
          <p>
            <strong>{target.label}</strong>
          </p>
          <p className="text-ink-soft">{rb.description}</p>
          <dl className="grid grid-cols-[6rem_1fr] gap-y-1 text-xs">
            <dt className="text-ink-mute">위험 등급</dt>
            <dd>
              <RiskBadge risk={rb.risk} /> {RISK_LABEL[rb.risk]}
            </dd>
            <dt className="text-ink-mute">실행 조건</dt>
            <dd>{rb.conditions}</dd>
            <dt className="text-ink-mute">복구 확인</dt>
            <dd>{rb.verification}</dd>
          </dl>
          {rb.risk !== 'LOW' && (
            <Notice tone="warn">
              외부 실행에 영향을 주는 조치입니다. 실행 직전에 대상 상태를 다시 확인하며, 요청이 수락돼도 ‘복구 성공’이
              아니라 다음 동기화 결과로 검증합니다. 업로드/게시 작업은 중복 게시 위험이 있으니 게시 여부를 먼저
              확인하세요.
            </Notice>
          )}
          {result && (
            <Notice tone={result.status === 'succeeded' ? 'ok' : 'fail'}>
              <div className="flex flex-wrap items-center gap-2">
                <ExecutionBadges e={result} /> {exec.data?.duplicate && <span>(이미 처리된 요청 — 중복 방지)</span>}
              </div>
              {result.result.summary && <p className="mt-1">{result.result.summary}</p>}
              {result.failureReason && <p className="mt-1">{result.failureReason}</p>}
              {result.result.findings && <FindingList findings={result.result.findings} />}
            </Notice>
          )}
          {exec.error && <ErrorBox message={errorMessage(exec.error)} />}
          <p className="flex items-center gap-1 text-xs text-ink-mute">
            <ShieldCheck className="size-3.5" aria-hidden /> 사전에 정의된 내부 조치만 실행합니다. 모든 실행은 감사
            로그에 남습니다.
          </p>
        </div>
      </Modal>
    </>
  );
}

export function FindingList({ findings }: { findings: { title: string; severity: string; detail?: string }[] }) {
  return (
    <ul className="mt-2 space-y-1 text-xs">
      {findings.map((f, i) => (
        <li key={i} className="flex gap-2">
          <Badge tone={f.severity === 'high' ? 'fail' : f.severity === 'medium' ? 'warn' : 'neutral'}>
            {f.severity}
          </Badge>
          <span className="min-w-0 break-words">
            {f.title}
            {f.detail && <span className="block text-ink-mute">{f.detail}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function ExecutionList({ items, showProject }: { items: ExecutionDto[]; showProject?: boolean }) {
  if (!items.length) return <p className="text-sm text-ink-mute">실행 기록이 없습니다.</p>;
  return (
    <ul className="divide-y divide-line text-sm">
      {items.map((e) => (
        <li key={e.id} className="py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">
              {e.runbookName}
              {showProject && e.projectName && <span className="text-ink-mute"> · {e.projectName}</span>}
              {e.incidentId && (
                <Link to={`/incidents/${e.incidentId}`} className="ml-1 text-xs text-brand-ink hover:underline">
                  장애 #{e.incidentId}
                </Link>
              )}
            </span>
            <ExecutionBadges e={e} />
          </div>
          <p className="tabular text-xs text-ink-mute">
            {fmtDateTime(e.createdAt)} · {e.trigger === 'auto' ? '자동(정책)' : `요청 ${e.actor}`}
            {e.result.summary ? ` · ${e.result.summary}` : ''}
            {e.failureReason ? ` · ${e.failureReason}` : ''}
            {e.result.verification ? ` · 검증: ${e.result.verification.detail}` : ''}
          </p>
        </li>
      ))}
    </ul>
  );
}

/** 상태 탭(필터) — 기존 화면과 같은 모양 */
export function FilterTabs<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div role="tablist" aria-label={label} className="inline-flex max-w-full flex-wrap gap-0.5 rounded-md bg-sunken p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={value === o.value}
          onClick={() => onChange(o.value)}
          className={cx(
            'rounded-[6px] px-3 py-1 text-label transition-colors',
            value === o.value ? 'bg-surface font-medium text-ink shadow-hairline ring-1 ring-line' : 'text-ink-mute hover:text-ink',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** 단위가 있는 값 표시 */
export function fmtValue(v: number | null, unit: string): string {
  if (v === null || v === undefined) return '-';
  switch (unit) {
    case 'seconds':
      return v >= 60 ? `${Math.round((v / 60) * 10) / 10}분` : `${Math.round(v)}초`;
    case 'minutes':
      return `${Math.round(v)}분`;
    case 'hours':
      return `${v}시간`;
    case 'percent':
      return `${v}%`;
    case 'consecutive_failures':
      return `연속 ${v}회`;
    case 'failures_in_5':
      return `5회 중 ${v}회`;
    case 'missed_occurrences':
      return `${v}회`;
    default:
      return String(v);
  }
}
