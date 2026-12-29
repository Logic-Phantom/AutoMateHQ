import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { PLATFORM_LABEL, PLATFORMS } from '@shared/constants';
import { PUBLICATION_ORIGIN_LABEL, PUBLICATION_STATE_LABEL, publicationReason, publicationState, type PublicationOrigin, type PublicationState } from '@shared/publications';
import { errorMessage, get } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import type { PublicationDto } from '@/types/api';
import { PanelRightOpen } from 'lucide-react';
import { Button, cx, Drawer, EmptyState, ErrorBox, ExternalLink, FilterBar, inputCls, KeyValues, Loading, MetricStrip, Notice, PageHeader, Panel, Segmented, Table, Td } from '@/components/ui';
import { FilterTabs } from '@/components/ops';
import { platformLabel, PublicationStateBadge } from '@/components/publications';
import { CHART, Legend, SegmentedBar } from '@/components/charts';

type StageFilter = 'all' | 'scheduled' | 'published' | 'check' | 'uncheckable' | 'failed';
const STAGE_STATES: Record<Exclude<StageFilter, 'all'>, PublicationState[]> = {
  scheduled: ['scheduled', 'progress'],
  published: ['verified', 'reported'],
  check: ['awaiting', 'missing', 'unconfirmed'],
  uncheckable: ['unknown'],
  failed: ['failed', 'blocked'],
};
const stateOf = (p: PublicationDto) => publicationState(p, Date.now());

export function PublicationsPage() {
  const [platform, setPlatform] = useState('');
  const [stage, setStage] = useState<StageFilter>('all');
  const [q, setQ] = useState('');
  const [peek, setPeek] = useState<PublicationDto | null>(null);
  const pubs = useQuery({ queryKey: ['publications', platform], queryFn: () => get<PublicationDto[]>(`/api/publications${platform ? `?platform=${platform}` : ''}`) });
  const rows = (pubs.data ?? []).filter(
    (p) => (stage === 'all' || STAGE_STATES[stage].includes(stateOf(p))) && (!q.trim() || `${p.title ?? ''} ${p.contentKey} ${p.projectName}`.toLowerCase().includes(q.trim().toLowerCase())),
  );

  return (
    <>
      <PageHeader title="콘텐츠 게시 현황" description="예약, 게시 완료 보고, 실제 게시 확인을 구분해 기록합니다." />
      <Notice tone="neutral">
        ‘실제 게시 확인’은 HQ가 플랫폼에서 글을 직접 찾은 경우입니다(지금은 YouTube만 가능). ‘게시 완료 보고됨’은 각 프로젝트가 남긴 기록이며, 예약된 글은 올라간 것으로 치지 않습니다. 조회수·도달은 보고된 값만 표시하고 추정하지 않습니다.
      </Notice>
      <div className="my-4">
        <FilterTabs
          label="플랫폼"
          value={platform}
          onChange={setPlatform}
          options={[
            { value: '', label: '전체' },
            ...PLATFORMS.map((p) => ({ value: p as string, label: PLATFORM_LABEL[p] })),
          ]}
        />
      </div>
      {!!pubs.data?.length && <PublicationSummary items={pubs.data} />}
      <Panel>
        <FilterBar active={!!(q || stage !== 'all')} onReset={() => { setQ(''); setStage('all'); }}>
          <Segmented
            label="게시 상태 필터"
            size="sm"
            value={stage}
            onChange={setStage}
            options={[
              { value: 'all', label: '전체' },
              { value: 'scheduled', label: '예약·진행' },
              { value: 'published', label: '게시됨' },
              { value: 'check', label: '확인 필요' },
              { value: 'uncheckable', label: '확인 불가' },
              { value: 'failed', label: '실패·보류' },
            ]}
          />
          <input aria-label="콘텐츠 검색" placeholder="제목·키·프로젝트 검색" value={q} onChange={(e) => setQ(e.target.value)} className={`${inputCls} !w-52`} />
        </FilterBar>
        {pubs.isLoading ? (
          <Loading />
        ) : pubs.error ? (
          <ErrorBox message={errorMessage(pubs.error)} />
        ) : !pubs.data?.length ? (
          <EmptyState title="게시 기록이 없습니다.">등록된 콘텐츠 저장소의 기록은 다음 동기화에서 자동으로 읽습니다. 다른 프로그램은 Heartbeat의 publication 필드로 보내세요.</EmptyState>
        ) : !rows.length ? (
          <EmptyState title="필터에 맞는 게시 기록이 없습니다." />
        ) : (
          <Table head={['콘텐츠', '플랫폼', '상태', '예약', '게시', '링크']}>
            {rows.map((p) => {
              const state = stateOf(p);
              return (
                <tr key={p.id}>
                  <Td>
                    <p className="font-medium">{p.title ?? p.contentKey}</p>
                    <p className="text-xs text-ink-mute">{p.projectName}</p>
                  </Td>
                  <Td>{platformLabel(p.platform)}</Td>
                  <Td>
                    <PublicationStateBadge state={state} />
                    {state === 'failed' && <p className="mt-1 text-xs text-fail-ink">{p.errorCode ?? ''} {p.safeErrorMessage ?? ''}</p>}
                    {state === 'blocked' && p.errorCode && <p className="mt-1 text-xs text-ink-mute">{p.errorCode}</p>}
                    {p.retried && <p className="text-xs text-ink-mute">재시도됨</p>}
                  </Td>
                  <Td className="tabular text-xs whitespace-nowrap text-ink-soft">{fmtDateTime(p.scheduledAt)}</Td>
                  <Td className="tabular text-xs whitespace-nowrap text-ink-soft">{fmtDateTime(p.publishedAt)}</Td>
                  <Td>
                    <div className="flex items-center gap-1">
                      <ExternalLink href={p.platformUrl}>게시물</ExternalLink>
                      <Button variant="ghost" aria-label={`${p.title ?? p.contentKey} 단계 보기`} onClick={() => setPeek(p)}>
                        <PanelRightOpen className="size-3.5" aria-hidden />
                      </Button>
                    </div>
                  </Td>
                </tr>
              );
            })}
          </Table>
        )}
      </Panel>
      <Drawer open={!!peek} onClose={() => setPeek(null)} eyebrow={peek ? `${peek.projectName} · ${platformLabel(peek.platform)}` : ''} title={peek ? (peek.title ?? peek.contentKey) : ''}>
        {peek && <PublicationDetail p={peek} />}
      </Drawer>
    </>
  );
}

/** 단계별 시각과 확인되지 않은 이유. 기록이 없는 단계는 있는 척하지 않고 건너뛴다. */
function PublicationDetail({ p }: { p: PublicationDto }) {
  const state = stateOf(p);
  const reason = publicationReason(p, Date.now());
  const failed = p.status === 'failed';
  const steps = [
    ...(p.generatedAt ? [{ key: 'generated', label: '생성', at: p.generatedAt, note: '' }] : []),
    ...(p.uploadStartedAt ? [{ key: 'uploading', label: '업로드', at: p.uploadStartedAt, note: '' }] : []),
    ...(p.scheduledAt ? [{ key: 'scheduled', label: '예약 시각', at: p.scheduledAt, note: '' }] : []),
    { key: 'published', label: '게시 보고', at: p.publishedAt, note: failed ? `실패 ${p.errorCode ?? ''} ${p.safeErrorMessage ?? ''}` : state === 'blocked' ? '올리지 않기로 했습니다.' : '아직 보고가 없습니다.' },
    { key: 'verified', label: '실제 게시 확인', at: p.verifiedAt, note: reason ?? '아직 확인하지 않았습니다.' },
  ];
  return (
    <div className="space-y-5">
      <ol className="space-y-0" aria-label="게시 단계">
        {steps.map((s, i) => {
          const stepFailed = failed && s.key === 'published' && !s.at;
          const done = !!s.at;
          return (
            <li key={s.key} className="relative flex gap-3 pb-4 last:pb-0">
              {i < steps.length - 1 && <span className="absolute top-4 left-[5px] h-full w-px bg-line" aria-hidden />}
              <span className={cx('relative mt-1 size-[11px] shrink-0 rounded-full border-2', done && !(s.key === 'scheduled' && state === 'scheduled') ? 'border-ok bg-ok' : stepFailed ? 'border-fail bg-fail' : 'border-line bg-surface')} aria-hidden />
              <div className="min-w-0">
                <p className="text-sm font-medium">
                  {s.label}
                  <span className="sr-only">{done ? ' 기록 있음' : stepFailed ? ' 실패' : ' 기록 없음'}</span>
                </p>
                <p className="tabular text-xs text-ink-mute">
                  {done ? fmtDateTime(s.at) : s.note}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
      <KeyValues
        items={[
          { k: '상태', v: <PublicationStateBadge state={state} /> },
          { k: '기록 출처', v: PUBLICATION_ORIGIN_LABEL[p.source as PublicationOrigin] ?? p.source },
          ...(p.verifyAccount ? [{ k: '확인한 채널', v: p.verifyAccount }] : []),
          ...(p.verifyCheckedAt ? [{ k: '마지막 확인 시도', v: fmtDateTime(p.verifyCheckedAt) }] : []),
          { k: '콘텐츠 키', v: <code className="text-xs">{p.contentKey}</code> },
          { k: '재시도', v: p.retried ? '재시도됨' : '없음' },
          { k: '지표(보고값)', v: Object.keys(p.metrics).length ? Object.entries(p.metrics).map(([k, v]) => `${k}: ${v}`).join(', ') : '미연동' },
          { k: '최근 갱신', v: fmtDateTime(p.updatedAt) },
          { k: '게시물', v: <ExternalLink href={p.platformUrl}>열기</ExternalLink> },
        ]}
      />
      <Notice tone="neutral">조회수·도달은 보고된 값만 표시하며 추정하지 않습니다.</Notice>
    </div>
  );
}

/** 상태 분포 — ‘보고됨’과 ‘실제 확인’을 합치지 않는다 */
function PublicationSummary({ items }: { items: PublicationDto[] }) {
  const n = (...states: PublicationState[]) => items.filter((p) => states.includes(stateOf(p))).length;
  const parts = [
    { key: 'verified', label: PUBLICATION_STATE_LABEL.verified, color: CHART.good, value: n('verified') },
    { key: 'reported', label: PUBLICATION_STATE_LABEL.reported, color: CHART.series1, value: n('reported') },
    { key: 'check', label: '확인 필요', color: CHART.warning, value: n(...STAGE_STATES.check) },
    { key: 'scheduled', label: '예약·진행', color: CHART.neutral, value: n('scheduled', 'progress') },
    { key: 'failed', label: '실패·보류', color: CHART.critical, value: n('failed', 'blocked') },
    { key: 'uncheckable', label: '확인 불가', color: CHART.inkMute, value: n(...STAGE_STATES.uncheckable) },
  ];
  return (
    <div className="mb-4 grid gap-4 lg:grid-cols-[1fr_1.4fr]">
      <MetricStrip
        cols={2}
        items={[
          { label: '게시 기록', value: items.length },
          { label: '실제 게시 확인', value: parts[0]!.value, sub: `게시됨 ${n('verified', 'reported')}건 중` },
        ]}
      />
      <Panel title="상태별 분포">
        <SegmentedBar label="게시 상태 분포" height={8} parts={parts} />
        <div className="mt-3">
          <Legend items={parts.filter((p) => p.value > 0).map((p) => ({ label: p.label, color: p.color, value: p.value }))} />
        </div>
      </Panel>
    </div>
  );
}
