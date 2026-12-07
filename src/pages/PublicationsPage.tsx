import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { PUBLICATION_STAGE_LABEL, type PublicationStage } from '@shared/constants';
import { errorMessage, get } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { PanelRightOpen } from 'lucide-react';
import { Badge, Button, cx, Drawer, EmptyState, ErrorBox, ExternalLink, FilterBar, inputCls, KeyValues, Loading, MetricStrip, Notice, PageHeader, Panel, Segmented, Table, Td, type Tone } from '@/components/ui';
import { FilterTabs } from '@/components/ops';
import { CHART, Legend, SegmentedBar } from '@/components/charts';

interface Publication {
  id: number;
  projectName: string;
  platform: string;
  contentKey: string;
  title: string | null;
  status: string;
  generatedAt: string | null;
  uploadStartedAt: string | null;
  publishedAt: string | null;
  platformUrl: string | null;
  verificationStatus: string;
  failedStage: string | null;
  errorCode: string | null;
  safeErrorMessage: string | null;
  retried: boolean;
  metrics: Record<string, number>;
  updatedAt: string;
}

const stageTone = (s: string): Tone => (s === 'published' ? 'ok' : s === 'failed' ? 'fail' : s === 'verification_pending' ? 'warn' : 'brand');
const VERIFY_LABEL: Record<string, { label: string; tone: Tone }> = {
  official_api_verified: { label: '공식 API 검증', tone: 'ok' },
  heartbeat_reported: { label: '게시 완료 보고됨(파이프라인)', tone: 'brand' },
  unverified: { label: '미검증', tone: 'neutral' },
};

type StageFilter = 'all' | 'progress' | 'published' | 'failed';
const STAGE_FILTER: Record<StageFilter, (p: Publication) => boolean> = {
  all: () => true,
  progress: (p) => p.status !== 'published' && p.status !== 'failed',
  published: (p) => p.status === 'published',
  failed: (p) => p.status === 'failed',
};

export function PublicationsPage() {
  const [platform, setPlatform] = useState('');
  const [stage, setStage] = useState<StageFilter>('all');
  const [q, setQ] = useState('');
  const [peek, setPeek] = useState<Publication | null>(null);
  const pubs = useQuery({ queryKey: ['publications', platform], queryFn: () => get<Publication[]>(`/api/publications${platform ? `?platform=${platform}` : ''}`) });
  const rows = (pubs.data ?? []).filter(
    (p) => STAGE_FILTER[stage](p) && (!q.trim() || `${p.title ?? ''} ${p.contentKey} ${p.projectName}`.toLowerCase().includes(q.trim().toLowerCase())),
  );

  return (
    <>
      <PageHeader title="콘텐츠 게시 현황" description="파이프라인 성공과 실제 게시 완료를 구분해 기록합니다." />
      <Notice tone="neutral">
        게시 확인은 공식 API(YouTube Data API·Instagram Graph API)만 사용합니다. 공식 API가 연결되지 않은 경우 파이프라인 Heartbeat 보고 기준으로 “게시 완료 보고됨”으로 표시하며, 플랫폼 검증과 구분합니다. 조회수·도달은 보고된 값만 표시하고 추정하지 않습니다.
      </Notice>
      <div className="my-4">
        <FilterTabs
          label="플랫폼"
          value={platform}
          onChange={setPlatform}
          options={[
            { value: '', label: '전체' },
            { value: 'youtube', label: 'YouTube' },
            { value: 'instagram', label: 'Instagram' },
            { value: 'other', label: '기타' },
          ]}
        />
      </div>
      {!!pubs.data?.length && <PublicationSummary items={pubs.data} />}
      <Panel>
        <FilterBar active={!!(q || stage !== 'all')} onReset={() => { setQ(''); setStage('all'); }}>
          <Segmented
            label="게시 단계 필터"
            size="sm"
            value={stage}
            onChange={setStage}
            options={[
              { value: 'all', label: '전체' },
              { value: 'progress', label: '예정·진행' },
              { value: 'published', label: '게시 보고됨' },
              { value: 'failed', label: '실패' },
            ]}
          />
          <input aria-label="콘텐츠 검색" placeholder="제목·키·프로젝트 검색" value={q} onChange={(e) => setQ(e.target.value)} className={`${inputCls} !w-52`} />
        </FilterBar>
        {pubs.isLoading ? (
          <Loading />
        ) : pubs.error ? (
          <ErrorBox message={errorMessage(pubs.error)} />
        ) : !pubs.data?.length ? (
          <EmptyState title="게시 기록이 없습니다.">Heartbeat 본문의 publication 필드 또는 /api/publications/events 로 단계별 상태를 보내세요.</EmptyState>
        ) : !rows.length ? (
          <EmptyState title="필터에 맞는 게시 기록이 없습니다." />
        ) : (
          <Table head={['콘텐츠', '플랫폼', '단계', '확인 출처', '생성/업로드/게시', '지표(보고값)', '링크']}>
            {rows.map((p) => (
              <tr key={p.id}>
                <Td>
                  <p className="font-medium">{p.title ?? p.contentKey}</p>
                  <p className="text-xs text-ink-mute">{p.projectName}</p>
                </Td>
                <Td>{p.platform}</Td>
                <Td>
                  <Badge tone={stageTone(p.status)}>{PUBLICATION_STAGE_LABEL[p.status as PublicationStage] ?? p.status}</Badge>
                  {p.status === 'failed' && <p className="mt-1 text-xs text-fail-ink">{p.failedStage ? `${p.failedStage} 단계 · ` : ''}{p.errorCode ?? ''} {p.safeErrorMessage ?? ''}</p>}
                  {p.retried && <p className="text-xs text-ink-mute">재시도됨</p>}
                </Td>
                <Td><Badge tone={VERIFY_LABEL[p.verificationStatus]?.tone ?? 'neutral'}>{VERIFY_LABEL[p.verificationStatus]?.label ?? p.verificationStatus}</Badge></Td>
                <Td className="tabular text-xs text-ink-soft">
                  {fmtDateTime(p.generatedAt)} / {fmtDateTime(p.uploadStartedAt)} / {fmtDateTime(p.publishedAt)}
                </Td>
                <Td className="tabular text-xs text-ink-soft">
                  {Object.keys(p.metrics).length ? Object.entries(p.metrics).map(([k, v]) => `${k}: ${v}`).join(', ') : '미연동'}
                </Td>
                <Td>
                  <div className="flex items-center gap-1">
                    <ExternalLink href={p.platformUrl}>게시물</ExternalLink>
                    <Button variant="ghost" aria-label={`${p.title ?? p.contentKey} 단계 보기`} onClick={() => setPeek(p)}>
                      <PanelRightOpen className="size-3.5" aria-hidden />
                    </Button>
                  </div>
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>
      <Drawer open={!!peek} onClose={() => setPeek(null)} eyebrow={peek ? `${peek.projectName} · ${peek.platform}` : ''} title={peek ? (peek.title ?? peek.contentKey) : ''}>
        {peek && <PublicationDetail p={peek} />}
      </Drawer>
    </>
  );
}

/** 파이프라인 단계와 확인 출처를 분리해 보여 준다: ‘게시 완료 보고됨’ ≠ ‘플랫폼 검증’ */
function PublicationDetail({ p }: { p: Publication }) {
  const failedAt = p.status === 'failed' ? (p.failedStage ?? '') : '';
  const steps = [
    { key: 'generated', label: '생성', at: p.generatedAt },
    { key: 'uploading', label: '업로드', at: p.uploadStartedAt },
    { key: 'published', label: '게시 보고', at: p.publishedAt },
    { key: 'verified', label: '플랫폼 검증', at: p.verificationStatus === 'official_api_verified' ? p.publishedAt : null },
  ];
  const verify = VERIFY_LABEL[p.verificationStatus];
  return (
    <div className="space-y-5">
      <ol className="space-y-0" aria-label="게시 단계">
        {steps.map((s, i) => {
          const failed = !!failedAt && (failedAt.includes(s.key) || (!s.at && steps.slice(0, i).every((x) => x.at)));
          const done = !!s.at;
          return (
            <li key={s.key} className="relative flex gap-3 pb-4 last:pb-0">
              {i < steps.length - 1 && <span className="absolute top-4 left-[5px] h-full w-px bg-line" aria-hidden />}
              <span className={cx('relative mt-1 size-[11px] shrink-0 rounded-full border-2', done ? 'border-ok bg-ok' : failed ? 'border-fail bg-fail' : 'border-line bg-surface')} aria-hidden />
              <div className="min-w-0">
                <p className="text-sm font-medium">
                  {s.label}
                  <span className="sr-only">{done ? ' 완료' : failed ? ' 실패' : ' 미도달'}</span>
                </p>
                <p className="tabular text-xs text-ink-mute">
                  {done ? fmtDateTime(s.at) : failed ? `실패 ${p.errorCode ?? ''} ${p.safeErrorMessage ?? ''}` : s.key === 'verified' ? (p.verificationStatus === 'heartbeat_reported' ? '공식 API 미연결 — 파이프라인 보고만 있음' : '미검증') : '아직 도달하지 않음'}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
      <KeyValues
        items={[
          { k: '현재 단계', v: <Badge tone={stageTone(p.status)}>{PUBLICATION_STAGE_LABEL[p.status as PublicationStage] ?? p.status}</Badge> },
          { k: '확인 출처', v: <Badge tone={verify?.tone ?? 'neutral'}>{verify?.label ?? p.verificationStatus}</Badge> },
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

/** 게시 확인 출처 분포 — ‘파이프라인 성공 = 게시 완료’로 합치지 않는다 */
function PublicationSummary({ items }: { items: Publication[] }) {
  const published = items.filter((p) => p.status === 'published');
  const parts = [
    { key: 'official_api_verified', label: '공식 API 검증', color: CHART.good, value: published.filter((p) => p.verificationStatus === 'official_api_verified').length },
    { key: 'heartbeat_reported', label: '게시 보고됨', color: CHART.series1, value: published.filter((p) => p.verificationStatus === 'heartbeat_reported').length },
    { key: 'unverified', label: '게시·미검증', color: CHART.neutral, value: published.filter((p) => p.verificationStatus === 'unverified').length },
    { key: 'failed', label: '실패', color: CHART.critical, value: items.filter((p) => p.status === 'failed').length },
    { key: 'progress', label: '진행 중', color: CHART.warning, value: items.filter((p) => p.status !== 'published' && p.status !== 'failed').length },
  ];
  return (
    <div className="mb-4 grid gap-4 lg:grid-cols-[1fr_1.4fr]">
      <MetricStrip
        cols={2}
        items={[
          { label: '게시 기록', value: items.length },
          { label: '공식 API 검증', value: parts[0]!.value, sub: `게시 ${published.length}건 중` },
        ]}
      />
      <Panel title="확인 출처별 분포">
        <SegmentedBar label="게시 확인 출처 분포" height={8} parts={parts} />
        <div className="mt-3">
          <Legend items={parts.filter((p) => p.value > 0).map((p) => ({ label: p.label, color: p.color, value: p.value }))} />
        </div>
      </Panel>
    </div>
  );
}
