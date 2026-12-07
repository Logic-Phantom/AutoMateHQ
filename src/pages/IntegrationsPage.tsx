import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { PlugZap } from 'lucide-react';
import { INTEGRATION_HEALTH_LABEL, type IntegrationHealthState } from '@shared/ops';
import { errorMessage, get, post, put } from '@/lib/api';
import { fmtDateTime, fmtRelative } from '@/lib/format';
import type { ExpiryDto, IntegrationOverviewDto } from '@/types/ops';
import { Badge, Button, cx, ErrorBox, Field, inputCls, Loading, Notice, PageHeader, Panel, StatusDot, type Tone } from '@/components/ui';
import { IntegrationStateBadge } from '@/components/ops';

function ExpiryLine({ e, empty }: { e: ExpiryDto; empty: string }) {
  if (!e.expiresAt) return <span className="text-ink-mute">{empty}</span>;
  const tone = e.stage === 0 ? 'fail' : e.stage !== null && e.stage <= 7 ? 'fail' : e.stage !== null ? 'warn' : 'ok';
  const src =
    e.source === 'github_header'
      ? 'GitHub 응답 헤더'
      : e.source === 'manual'
        ? '직접 입력'
        : e.source === 'kakao_token_response'
          ? '카카오 토큰 응답'
          : '';
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <span className="tabular">{fmtDateTime(e.expiresAt)}</span>
      <Badge tone={tone}>{e.stage === 0 ? '만료됨' : `${e.daysLeft}일 남음`}</Badge>
      {src && <span className="text-xs text-ink-mute">출처: {src}</span>}
    </span>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="contents">
      <dt className="text-ink-mute">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

const STATE_TONE: Record<IntegrationHealthState, Tone> = { CONNECTED: 'ok', EXPIRING: 'warn', EXPIRED: 'fail', DISCONNECTED: 'neutral', ERROR: 'fail', UNKNOWN: 'neutral' };

/** 연동 상태 한눈에 보기: 지금 정상인가 / 곧 끊기는가 / 연결 자체가 없는가를 나눠 보여 준다 */
function StatusRail({ items }: { items: { id: string; name: string; state: IntegrationHealthState; hint: string }[] }) {
  return (
    <nav aria-label="연동 상태 요약" className="card mb-4 grid grid-cols-2 gap-px overflow-hidden bg-line sm:grid-cols-3 lg:grid-cols-5 [&>*:last-child:nth-child(odd)]:col-span-2 sm:[&>*:last-child:nth-child(odd)]:col-span-1">
      {items.map((i) => (
        <a key={i.id} href={`#${i.id}`} className="group flex flex-col gap-1 bg-surface px-4 py-3 transition-colors hover:bg-raised">
          <span className="flex items-center gap-2 text-xs text-ink-mute">
            <StatusDot tone={STATE_TONE[i.state]} pulse={i.state === 'ERROR' || i.state === 'EXPIRED'} />
            {i.name}
          </span>
          <span className={cx('text-sm font-semibold', STATE_TONE[i.state] === 'fail' && 'text-fail-ink', STATE_TONE[i.state] === 'warn' && 'text-warn-ink')}>{INTEGRATION_HEALTH_LABEL[i.state]}</span>
          <span className="truncate text-[11px] text-ink-mute">{i.hint}</span>
        </a>
      ))}
    </nav>
  );
}

function Card({
  id,
  title,
  state,
  actions,
  children,
}: {
  id?: string;
  title: string;
  state: IntegrationHealthState;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Panel
      id={id}
      className="scroll-mt-32"
      title={
        <span className="inline-flex items-center gap-2">
          {title} <IntegrationStateBadge state={state} />
        </span>
      }
      actions={actions}
    >
      {children}
    </Panel>
  );
}

export function IntegrationsPage() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['integrations-overview'],
    queryFn: () => get<IntegrationOverviewDto>('/api/integrations/overview'),
  });
  const [expiry, setExpiry] = useState<string | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['integrations-overview'] });
  const ghTest = useMutation({
    mutationFn: () => post<{ ok: boolean; message?: string; login?: string }>('/api/integrations/github/test'),
    onSuccess: refresh,
  });
  const saveExpiry = useMutation({
    mutationFn: (v: string | null) => put('/api/integrations/github/expiry', { expiresAt: v }),
    onSuccess: () => {
      setExpiry(null);
      refresh();
    },
  });

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  const d = q.data!;
  const gd = d.github.details as Record<string, string | number | null>;
  const kd = d.kakao.details as Record<string, string | boolean | null>;

  return (
    <>
      <PageHeader
        title="연동 관리"
        description="외부 서비스가 지금 정상인지와 앞으로 끊길 가능성(토큰 만료)을 함께 봅니다. 만료일은 실제 근거가 있을 때만 표시하고, 비밀 값은 앞자리만 보여 줍니다."
        actions={
          <Link to="/settings" className="text-sm text-brand-ink hover:underline">
            연동 설정(토큰 등록)
          </Link>
        }
      />
      <StatusRail
        items={[
          { id: 'int-github', name: 'GitHub', state: d.github.state, hint: d.github.expiry.expiresAt ? `만료 ${d.github.expiry.daysLeft}일 남음` : `저장소 ${d.github.repositories.length}개` },
          { id: 'int-kakao', name: '카카오톡', state: d.kakao.state, hint: d.kakao.expiry.expiresAt ? `Refresh ${d.kakao.expiry.daysLeft}일 남음` : '만료 정보 없음' },
          { id: 'int-routine', name: 'Claude Routine', state: d.routine.state, hint: `등록 ${d.routine.routines.length}개` },
          { id: 'int-webhook', name: 'GitHub Webhook', state: d.webhook.state, hint: d.webhook.secretConfigured ? `7일 수신 ${d.webhook.last7d.valid}건` : 'Secret 미설정' },
          {
            id: 'int-heartbeat',
            name: 'Heartbeat',
            state: d.heartbeat.projects.some((h) => h.state === 'ERROR') ? 'ERROR' : d.heartbeat.projects.length ? (d.heartbeat.projects.every((h) => h.state === 'CONNECTED') ? 'CONNECTED' : 'UNKNOWN') : 'DISCONNECTED',
            hint: `프로젝트 ${d.heartbeat.projects.length}개`,
          },
        ]}
      />
      {d.expiring.length > 0 && (
        <div className="mb-3">
          <Notice tone={d.expiring.some((e) => e.stage !== null && e.stage <= 7) ? 'fail' : 'warn'}>
            만료 예정:{' '}
            {d.expiring.map((e) => `${e.name} ${e.stage === 0 ? '만료됨' : `${e.daysLeft}일 남음`}`).join(' · ')}{' '}
            (30·14·7·3·1일 전 단계로 알림)
          </Notice>
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card
          id="int-github"
          title="GitHub"
          state={d.github.state}
          actions={
            <Button onClick={() => ghTest.mutate()} loading={ghTest.isPending}>
              <PlugZap className="size-4" aria-hidden /> 연결 테스트
            </Button>
          }
        >
          {ghTest.data && (
            <div className="mb-2">
              <Notice tone={ghTest.data.ok ? 'ok' : 'warn'}>
                {ghTest.data.ok ? `정상 — ${ghTest.data.login}` : ghTest.data.message}
              </Notice>
            </div>
          )}
          {ghTest.error && <ErrorBox message={errorMessage(ghTest.error)} />}
          <dl className="grid grid-cols-[7.5rem_1fr] gap-x-3 gap-y-1.5 text-sm">
            <Row label="PAT 상태">
              {INTEGRATION_HEALTH_LABEL[d.github.state]} ({d.github.rawStatus})
            </Row>
            <Row label="계정·토큰">
              {gd.login ?? '-'} · {gd.tokenType ?? '-'} · <code>{gd.tokenHint ?? '-'}</code>
            </Row>
            <Row label="만료 예정일">
              <ExpiryLine e={d.github.expiry} empty="정보 없음(직접 입력 가능)" />
            </Row>
            <Row label="API 호출 한도">
              {gd.rateLimitRemaining != null
                ? `${gd.rateLimitRemaining} / ${gd.rateLimit} 남음 · 초기화 ${fmtDateTime(String(gd.rateLimitResetAt))}`
                : gd.rateLimit
                  ? `${gd.rateLimit}/시간`
                  : '-'}
            </Row>
            <Row label="최근 정상 통신">{fmtDateTime(String(gd.lastApiOkAt ?? '')) || '-'}</Row>
            <Row label="권한">{String(gd.permissions ?? '-')}</Row>
            {d.github.lastErrorMessage && (
              <Row label="오류">
                <span className="text-fail-ink">
                  {d.github.lastErrorCode} {d.github.lastErrorMessage}
                </span>
              </Row>
            )}
          </dl>
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <Field label="만료일 직접 입력(API로 확인되지 않을 때)">
              {(id) => (
                <input
                  id={id}
                  type="date"
                  className={`${inputCls} !w-auto`}
                  value={expiry ?? d.github.manualExpiresAt ?? ''}
                  onChange={(e) => setExpiry(e.target.value)}
                />
              )}
            </Field>
            <Button
              onClick={() => saveExpiry.mutate(expiry || null)}
              loading={saveExpiry.isPending}
              disabled={expiry === null}
            >
              저장
            </Button>
            {d.github.manualExpiresAt && (
              <Button variant="ghost" onClick={() => saveExpiry.mutate(null)}>
                입력 값 삭제
              </Button>
            )}
          </div>
          {saveExpiry.error && <ErrorBox message={errorMessage(saveExpiry.error)} />}
          {d.github.notes.map((n) => (
            <p key={n} className="mt-2 text-xs text-ink-mute">
              {n}
            </p>
          ))}
          {d.github.repositories.length > 0 && (
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer text-ink-soft">
                접근 저장소 {d.github.repositories.length}개(관련 프로젝트)
              </summary>
              <ul className="mt-1 space-y-0.5 text-xs">
                {d.github.repositories.map((r) => (
                  <li key={r.projectId} className="flex justify-between gap-2">
                    <Link to={`/projects/${r.projectId}`} className="hover:underline">
                      {r.repo}
                    </Link>
                    <Badge tone={r.access === 'ok' ? 'ok' : r.access === 'unknown' ? 'neutral' : 'fail'}>
                      {r.access === 'ok'
                        ? `정상 · ${fmtRelative(r.lastSyncedAt)}`
                        : r.access === 'unknown'
                          ? '미확인'
                          : (r.errorCode ?? '오류')}
                    </Badge>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </Card>

        <Card
          id="int-kakao"
          title="카카오톡"
          state={d.kakao.state}
          actions={
            <Link to="/notifications" className="text-xs text-brand-ink hover:underline">
              연결·테스트 메시지
            </Link>
          }
        >
          <dl className="grid grid-cols-[7.5rem_1fr] gap-x-3 gap-y-1.5 text-sm">
            <Row label="OAuth 상태">
              {d.kakao.rawStatus}
              {kd.reconnectRequired ? ' — 재연결 필요' : ''}
            </Row>
            <Row label="Access Token">
              {kd.accessTokenExpiresAt
                ? `${fmtDateTime(String(kd.accessTokenExpiresAt))} (${kd.accessTokenState === 'valid' ? '유효' : '다음 발송 때 자동 갱신'})`
                : '정보 없음'}
            </Row>
            <Row label="Refresh 만료">
              <ExpiryLine e={d.kakao.expiry} empty="정보 없음" />
            </Row>
            <Row label="마지막 갱신">{fmtDateTime(String(kd.lastRefreshAt ?? ''))}</Row>
            <Row label="마지막 발송">{fmtDateTime(String(kd.lastSentAt ?? ''))}</Row>
            <Row label="앱 키">{kd.appConfigured ? '설정됨' : '미설정'}</Row>
            {d.kakao.lastErrorMessage && (
              <Row label="오류">
                <span className="text-fail-ink">{d.kakao.lastErrorMessage}</span>
              </Row>
            )}
          </dl>
          {d.kakao.notes.map((n) => (
            <p key={n} className="mt-2 text-xs text-ink-mute">
              {n}
            </p>
          ))}
        </Card>

        <Card
          id="int-routine"
          title="Claude Routine"
          state={d.routine.state}
          actions={
            <Link to="/settings" className="text-xs text-brand-ink hover:underline">
              Routine 등록
            </Link>
          }
        >
          {d.routine.routines.length === 0 ? (
            <p className="text-sm text-ink-mute">
              등록된 Routine이 없습니다. 미연결이어도 규칙 기반 분석·점검은 동작합니다.
            </p>
          ) : (
            <ul className="divide-y divide-line text-sm">
              {d.routine.routines.map((r) => (
                <li key={r.id} className="py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">
                      {r.name}{' '}
                      <span className="text-xs text-ink-mute">
                        ({r.purpose}) {r.routineIdHint}
                      </span>
                    </span>
                    <IntegrationStateBadge state={r.state} />
                  </div>
                  <p className="tabular text-xs text-ink-soft">
                    최근 호출 {fmtDateTime(r.lastFireAt)} · 최근 회신 {fmtDateTime(r.lastReplyAt)} · 회신 대기{' '}
                    {r.awaitingReply}건{r.overdueReply ? ` (6시간 초과 ${r.overdueReply})` : ''}
                  </p>
                  {r.lastErrorMessage && <p className="text-xs text-fail-ink">{r.lastErrorMessage}</p>}
                </li>
              ))}
            </ul>
          )}
          {d.routine.notes.map((n) => (
            <p key={n} className="mt-2 text-xs text-warn-ink">
              {n}
            </p>
          ))}
        </Card>

        <Card id="int-webhook" title="GitHub Webhook" state={d.webhook.state}>
          <dl className="grid grid-cols-[7.5rem_1fr] gap-x-3 gap-y-1.5 text-sm">
            <Row label="Secret">{d.webhook.secretConfigured ? '설정됨' : '미설정'}</Row>
            <Row label="마지막 수신">{fmtDateTime(d.webhook.lastReceivedAt)}</Row>
            <Row label="최근 7일">
              서명 성공 {d.webhook.last7d.valid} · 서명 실패 {d.webhook.last7d.invalidSignature} · 중복{' '}
              {d.webhook.last7d.duplicate} · 처리 실패 {d.webhook.last7d.failed}
            </Row>
          </dl>
          {d.webhook.notes.map((n) => (
            <p key={n} className="mt-2 text-xs text-ink-mute">
              {n}
            </p>
          ))}
        </Card>

        <div className="lg:col-span-2">
          <Panel id="int-heartbeat" className="scroll-mt-32" title="Heartbeat(프로젝트별)">
            {d.heartbeat.projects.length === 0 ? (
              <p className="text-sm text-ink-mute">Heartbeat로 연결된 프로젝트가 없습니다.</p>
            ) : (
              <ul className="divide-y divide-line text-sm">
                {d.heartbeat.projects.map((h) => (
                  <li key={h.projectId} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span>
                      <Link to={`/projects/${h.projectId}`} className="font-medium hover:underline">
                        {h.name}
                      </Link>{' '}
                      <span className="text-xs text-ink-mute">키 {h.keyHint ?? '없음'}</span>
                    </span>
                    <span className="tabular text-xs text-ink-soft">
                      마지막 수신 {fmtRelative(h.lastReceivedAt)} · 평균 간격 {h.averageIntervalHours ?? '-'}시간 · 실패{' '}
                      {h.failures14d} · 서명 불일치 {h.signatureMismatches14d}
                    </span>
                    <IntegrationStateBadge state={h.state} />
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}
