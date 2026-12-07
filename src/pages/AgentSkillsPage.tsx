import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AGENT_RISK_LABEL,
  AGENT_RISK_LEVELS,
  SKILL_STATE_LABEL,
  SKILL_STATES,
  type AgentSettingsDto,
  type SkillDto,
} from '@shared/agent';
import { errorMessage, get, patch } from '@/lib/api';
import { EmptyState, ErrorBox, KeyValues, Loading, MetricStrip, Notice, PageHeader, Panel, Segmented, cx, inputCls } from '@/components/ui';
import { BarList, CHART, Legend, SegmentedBar } from '@/components/charts';
import { AgentRiskBadge, AgentTabs, SkillStateBadge } from '@/components/agent';

interface SkillsResponse {
  settings: AgentSettingsDto;
  skills: SkillDto[];
}

const GROUP_LABEL: Record<string, string> = {
  hq: 'HQ 상태',
  project: '프로젝트',
  incident: '장애·이상 징후',
  recovery: '분석·복구',
  maintenance: 'Claude Routine(기존 연동)',
  content: '콘텐츠',
  extension: '확장(미연결)',
};

export function AgentSkillsPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['agent', 'skills'], queryFn: () => get<SkillsResponse>('/api/agent/skills') });
  const save = useMutation({
    mutationFn: (body: Partial<AgentSettingsDto>) => patch<AgentSettingsDto>('/api/agent/settings', body),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['agent'] }),
  });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  const { settings, skills } = q.data!;
  const groups = [...new Set(skills.map((s) => s.group))];

  return (
    <>
      <PageHeader
        title="스킬·설정"
        description="에이전트는 코드에 등록된 스킬만 실행합니다. 명령 문장이나 AI가 만든 문자열을 SQL·Shell·코드로 실행하지 않습니다."
      />
      <AgentTabs />
      <MetricStrip
        className="mb-4"
        items={[
          { label: '등록된 스킬', value: skills.length, sub: '코드에 등록된 것만 실행' },
          { label: '바로 실행', value: skills.filter((s) => s.state === 'enabled').length, sub: '읽기·내부 분석' },
          {
            label: '승인 필요',
            value: skills.filter((s) => s.state === 'approval_required').length,
            sub: '외부 실행·변경',
            tone: undefined,
          },
          {
            label: '미연결',
            value: skills.filter((s) => s.state === 'not_connected').length,
            sub: '실행하지 않고 이유만 표시',
          },
        ]}
      />
      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Panel title="위험 등급별 스킬">
          <BarList
            items={AGENT_RISK_LEVELS.map((r) => ({
              label: AGENT_RISK_LABEL[r],
              value: skills.filter((s) => s.risk === r).length,
            }))}
            unit="개"
            color={CHART.series1}
          />
        </Panel>
        <Panel title="실행 상태">
          <SegmentedBar
            label="스킬 실행 상태 분포"
            height={8}
            parts={SKILL_STATES.map((st) => ({
              key: st,
              label: SKILL_STATE_LABEL[st],
              value: skills.filter((s) => s.state === st).length,
              color: STATE_COLOR[st],
            }))}
          />
          <div className="mt-3">
            <Legend
              items={SKILL_STATES.map((st) => ({
                label: SKILL_STATE_LABEL[st],
                color: STATE_COLOR[st],
                value: skills.filter((s) => s.state === st).length,
              })).filter((x) => x.value > 0)}
            />
          </div>
          <p className="mt-3 text-xs text-ink-mute">
            미연결 스킬(콘텐츠 제작·게시, 메일, 일정, 예약, 브라우저)은 무료 운영 원칙상 연결하지 않았습니다.
          </p>
        </Panel>
      </div>
      <Panel
        title="에이전트 설정"
        actions={
          <label className="flex items-center gap-2 text-xs text-ink-soft">
            <input
              type="checkbox"
              checked={settings.enabled}
              disabled={save.isPending}
              onChange={(e) => save.mutate({ enabled: e.target.checked })}
            />
            에이전트 실행 켜기
          </label>
        }
      >
        {save.error && <ErrorBox message={errorMessage(save.error)} />}
        <div className="grid gap-2 md:grid-cols-2">
          <Notice tone="ok">
            A0 읽기 전용·A1 내부 분석: 승인 없이 실행(외부 할당량을 쓰는 Routine 호출은 승인 필요)
          </Notice>
          <Notice tone="warn">A2 등록된 자동화 실행: 승인 필요. 아래에서 사전 허용한 항목만 승인 없이 실행</Notice>
          <Notice tone="fail">A3 외부 변경(PR 초안 등): 항상 승인 필요</Notice>
          <Notice tone="neutral">A4 되돌리기 어려운 작업: 실행하지 않음(계획에도 넣지 않음)</Notice>
        </div>
        {settings.autoAllowedSkills.length > 0 && (
          <p className="mt-3 text-xs text-ink-soft">사전 허용(A2): {settings.autoAllowedSkills.join(', ')}</p>
        )}
      </Panel>

      <SkillBrowser skills={skills} groups={groups} settings={settings} onSaveAllow={(v) => save.mutate({ autoAllowedSkills: v })} />
    </>
  );
}

const APPROVAL_LABEL = { none: '승인 없이 실행', required: '단계마다 승인 필요(24시간 유효)', blocked: '실행하지 않음(차단)' } as const;

/** 스킬 목록(왼쪽) + 상세 패널(오른쪽). 미연결 스킬은 실행 가능한 것처럼 보이지 않게 흐리게 표시한다. */
function SkillBrowser({ skills, groups, settings, onSaveAllow }: { skills: SkillDto[]; groups: string[]; settings: AgentSettingsDto; onSaveAllow: (v: string[]) => void }) {
  const [selectedId, setSelectedId] = useState<string>(skills[0]?.id ?? '');
  const [q, setQ] = useState('');
  const [state, setState] = useState<'all' | 'runnable' | 'approval' | 'off'>('all');
  const match = (s: SkillDto) =>
    (state === 'all' || (state === 'runnable' ? s.state === 'enabled' : state === 'approval' ? s.state === 'approval_required' : ['not_connected', 'disabled', 'blocked'].includes(s.state))) &&
    (!q.trim() || `${s.name} ${s.id} ${s.description}`.toLowerCase().includes(q.trim().toLowerCase()));
  const sel = skills.find((s) => s.id === selectedId);
  return (
    <section className="mt-6 grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]" aria-label="스킬 목록과 상세">
      <Panel
        title={`스킬 ${skills.length}개`}
        actions={
          <Segmented
            label="실행 상태 필터"
            size="sm"
            value={state}
            onChange={setState}
            options={[
              { value: 'all', label: '전체' },
              { value: 'runnable', label: '바로 실행' },
              { value: 'approval', label: '승인 필요' },
              { value: 'off', label: '미연결·차단' },
            ]}
          />
        }
      >
        <input aria-label="스킬 검색" placeholder="이름·ID·설명 검색" value={q} onChange={(e) => setQ(e.target.value)} className={`${inputCls} mb-3`} />
        <div className="space-y-4">
          {groups.map((g) => {
            const list = skills.filter((s) => s.group === g && match(s));
            if (!list.length) return null;
            return (
              <div key={g}>
                <p className="eyebrow mb-1">{GROUP_LABEL[g] ?? g}</p>
                <ul role="listbox" aria-label={GROUP_LABEL[g] ?? g} className="space-y-0.5">
                  {list.map((s) => {
                    const off = ['not_connected', 'disabled', 'blocked'].includes(s.state);
                    return (
                      <li key={s.id} role="option" aria-selected={s.id === selectedId}>
                        <button
                          type="button"
                          onClick={() => setSelectedId(s.id)}
                          className={cx('flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left transition-colors', s.id === selectedId ? 'bg-sunken' : 'hover:bg-raised', off && 'opacity-60')}
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium">{s.name}</span>
                            <code className="block truncate text-[11px] text-ink-mute">{s.id}</code>
                          </span>
                          <AgentRiskBadge risk={s.risk} short />
                          <SkillStateBadge state={s.state} />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </div>
      </Panel>
      <div className="lg:sticky lg:top-32 lg:self-start">
        {sel ? (
          <Panel key={sel.id} className="animate-enter" title={sel.name} description={<code>{sel.id}</code>} actions={<SkillStateBadge state={sel.state} />}>
            <p className="text-[15px] leading-relaxed text-ink">{sel.description}</p>
            {sel.reason && (
              <div className="mt-3">
                <Notice tone={sel.state === 'blocked' ? 'fail' : 'neutral'}>
                  {sel.state === 'not_connected' ? '미연결 사유: ' : '사유: '}
                  {sel.reason}
                </Notice>
              </div>
            )}
            <KeyValues
              className="mt-5"
              items={[
                { k: '실행 가능 상태', v: SKILL_STATE_LABEL[sel.state] },
                { k: '위험 정책', v: <span className="flex flex-wrap items-center gap-1.5"><AgentRiskBadge risk={sel.risk} /> {APPROVAL_LABEL[sel.approval]}</span> },
                { k: '필요 파라미터', v: sel.inputFields.length ? <span className="flex flex-wrap gap-1">{sel.inputFields.map((f) => <code key={f} className="rounded-sm bg-sunken px-1.5 py-0.5 text-[11px]">{f}</code>)}</span> : '없음' },
                { k: '지원 범위', v: `${GROUP_LABEL[sel.group] ?? sel.group} · ${sel.readOnly ? '읽기 전용' : '변경 작업'} · ${sel.external ? '외부 호출' : '내부 처리'}` },
                { k: '제한', v: `제한 시간 ${Math.round(sel.timeoutMs / 1000)}초 · 최대 ${sel.maxAttempts}회 시도` },
              ]}
            />
            {sel.id === 'runbook.execute' && <AllowList settings={settings} onSave={onSaveAllow} />}
          </Panel>
        ) : (
          <EmptyState title="스킬을 선택하세요." />
        )}
      </div>
    </section>
  );
}

/** A2 Runbook 사전 허용 — 기존 Runbook 카탈로그에서 MEDIUM(A2)만 */
function AllowList({ settings, onSave }: { settings: AgentSettingsDto; onSave: (v: string[]) => void }) {
  const rb = useQuery({
    queryKey: ['runbooks'],
    queryFn: () =>
      get<{ runbooks: { key: string; name: string; risk: string; executable: boolean }[] }>('/api/runbooks'),
  });
  const medium = rb.data?.runbooks.filter((r) => r.risk === 'MEDIUM' && r.executable) ?? [];
  if (!medium.length) return null;
  return (
    <fieldset className="mt-2 rounded-md border border-line p-2.5">
      <legend className="px-1 text-xs text-ink-soft">승인 없이 실행할 A2 Runbook(사전 허용)</legend>
      <div className="grid gap-1 sm:grid-cols-2">
        {medium.map((r) => {
          const key = `runbook.execute:${r.key}`;
          const on = settings.autoAllowedSkills.includes(key);
          return (
            <label key={r.key} className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={on}
                onChange={(e) =>
                  onSave(
                    e.target.checked
                      ? [...settings.autoAllowedSkills, key]
                      : settings.autoAllowedSkills.filter((k) => k !== key),
                  )
                }
              />
              {r.name}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

const STATE_COLOR: Record<(typeof SKILL_STATES)[number], string> = {
  enabled: CHART.good,
  approval_required: CHART.warning,
  not_connected: CHART.neutral,
  disabled: CHART.neutral,
  blocked: CHART.critical,
};
