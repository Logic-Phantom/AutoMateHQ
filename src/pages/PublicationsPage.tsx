import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { PUBLICATION_STAGE_LABEL, type PublicationStage } from '@shared/constants';
import { errorMessage, get } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { Badge, EmptyState, ErrorBox, ExternalLink, Loading, MetricStrip, Notice, PageHeader, Panel, Table, Td, type Tone } from '@/components/ui';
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

export function PublicationsPage() {
  const [platform, setPlatform] = useState('');
  const pubs = useQuery({ queryKey: ['publications', platform], queryFn: () => get<Publication[]>(`/api/publications${platform ? `?platform=${platform}` : ''}`) });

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
        {pubs.isLoading ? (
          <Loading />
        ) : pubs.error ? (
          <ErrorBox message={errorMessage(pubs.error)} />
        ) : !pubs.data?.length ? (
          <EmptyState title="게시 기록이 없습니다.">Heartbeat 본문의 publication 필드 또는 /api/publications/events 로 단계별 상태를 보내세요.</EmptyState>
        ) : (
          <Table head={['콘텐츠', '플랫폼', '단계', '확인 출처', '생성/업로드/게시', '지표(보고값)', '링크']}>
            {pubs.data.map((p) => (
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
                <Td><ExternalLink href={p.platformUrl}>게시물</ExternalLink></Td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>
    </>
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
