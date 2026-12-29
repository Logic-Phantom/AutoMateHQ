import { Link } from 'react-router';
import type { AutomationState, AutomationSummaryDto, RunSummaryFlag, RunSummaryV1 } from '@shared/run-summary';
import { fmtDateTime } from '@/lib/format';
import { PublicationLine } from './publications';
import { Badge, EmptyState, Panel, type Tone } from './ui';

const STATUS: Record<RunSummaryV1['status'], { label: string; tone: Tone }> = {
  PASS: { label: '할 일 마침', tone: 'ok' },
  PARTIAL: { label: '일부만 됨', tone: 'warn' },
  FAIL: { label: '실패', tone: 'fail' },
  BLOCKED: { label: '확인 필요', tone: 'warn' },
};
const NO_SUMMARY: Record<Exclude<AutomationState, 'ok'>, { label: string; hint: string }> = {
  no_run: { label: '오늘 실행 없음', hint: '오늘 끝난 실행이 아직 없습니다.' },
  pending: { label: '읽는 중', hint: '다음 동기화에서 요약을 읽습니다.' },
  missing: { label: '요약 없음', hint: '실행 로그에 요약이 없습니다. 준비 단계에서 멈췄거나 요약 기능이 없던 실행입니다.' },
  invalid: { label: '읽을 수 없음', hint: '요약 형식이 HQ가 아는 형식과 다릅니다.' },
  unavailable: { label: '로그 못 읽음', hint: '로그가 지워졌거나 GitHub 토큰에 읽기 권한이 없습니다.' },
};
const FLAG: Record<RunSummaryFlag, string> = {
  fallback: '대체 모델 사용',
  model_replaced: '모델이 바뀜',
  analytics: '성과 수집 이상',
};

/**
 * 콘텐츠 자동화들이 남긴 오늘 실행 요약. 요약이 없으면 정상으로 보이지 않게 이유를 적는다.
 * 실행 결과(배지)와 실제 게시 상태(아래 줄)는 서로 다른 것이라 나란히 보여 준다.
 */
export function AutomationRuns({ items }: { items: AutomationSummaryDto[] }) {
  const flagged = items.filter(
    (x) =>
      x.flags.length > 0 ||
      (x.state === 'ok' && x.latest?.status !== 'PASS') ||
      x.publications?.some((p) => p.state === 'failed' || p.state === 'missing'),
  ).length;
  return (
    <Panel
      className="mb-4"
      title="오늘 자동화 요약"
      description="오른쪽 표시는 실행 결과이고, 아래 줄은 오늘 글이 실제로 올라갔는지입니다. 실행이 성공해도 글이 안 올라갔을 수 있습니다."
      actions={flagged > 0 ? <Badge tone="warn">살펴볼 곳 {flagged}</Badge> : undefined}
    >
      {items.length === 0 ? (
        <EmptyState title="요약을 남기는 프로젝트가 없습니다." />
      ) : (
        <ul className="grid gap-x-8 sm:grid-cols-2">
          {items.map((x) => {
            const status = x.state === 'ok' && x.latest ? STATUS[x.latest.status] : null;
            const none = x.state === 'ok' ? null : NO_SUMMARY[x.state];
            return (
              <li key={x.projectId} className="min-w-0 border-t border-line py-3 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <Link to={`/projects/${x.projectId}`} className="min-w-0 font-medium break-words hover:underline">
                    {x.name}
                  </Link>
                  {status ? <Badge tone={status.tone}>{status.label}</Badge> : <Badge>{none!.label}</Badge>}
                </div>
                {none && <p className="mt-1 text-xs text-ink-mute">{none.hint}</p>}
                {x.publications?.map((p) => (
                  <div key={p.id} className="mt-1.5 text-sm">
                    <PublicationLine p={p} />
                  </div>
                ))}
                {x.publications?.length === 0 && <p className="mt-1 text-xs text-ink-mute">오늘 게시 기록이 아직 없습니다.</p>}
                {x.flags.map((f) => (
                  <p key={`${f.flag}-${f.runId}`} className="mt-1 text-xs break-words text-warn-ink">
                    {FLAG[f.flag]}: {f.detail}
                  </p>
                ))}
                {x.latest && (
                  <p className="tabular mt-1 text-xs break-words text-ink-mute">
                    {fmtDateTime(x.latest.run_at_kst)} · {x.latest.model_actual ?? 'AI 모델 사용 안 함'}
                    {x.latest.error_code && ` · 원인 ${x.latest.error_code}`}
                    {x.runsToday > 1 && ` · 오늘 ${x.runsToday}번 실행`}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
