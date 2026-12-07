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
import { Badge, ErrorBox, Loading, MetricStrip, Notice, PageHeader, Panel } from '@/components/ui';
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
        title="AI Agent"
        description="Agent는 코드에 등록된 Skill만 실행합니다. 명령 문장이나 AI가 만든 문자열을 SQL·Shell·코드로 실행하지 않습니다."
      />
      <AgentTabs />
      <MetricStrip
        className="mb-4"
        items={[
          { label: '등록된 Skill', value: skills.length, sub: '코드에 등록된 것만 실행' },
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
        <Panel title="위험 등급별 Skill">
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
            label="Skill 실행 상태 분포"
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
            미연결 Skill(콘텐츠 제작·게시, 메일, 일정, 예약, 브라우저)은 무료 운영 원칙상 연결하지 않았습니다.
          </p>
        </Panel>
      </div>
      <Panel
        title="Agent 설정"
        actions={
          <label className="flex items-center gap-2 text-xs text-ink-soft">
            <input
              type="checkbox"
              checked={settings.enabled}
              disabled={save.isPending}
              onChange={(e) => save.mutate({ enabled: e.target.checked })}
            />
            Agent 실행 켜기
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

      {groups.map((g) => (
        <Panel key={g} title={GROUP_LABEL[g] ?? g} className="mt-4">
          <ul className="divide-y divide-line">
            {skills
              .filter((s) => s.group === g)
              .map((s) => (
                <li key={s.id} className="py-2.5 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="min-w-0 flex-1 basis-48 text-sm font-medium">{s.name}</span>
                    <AgentRiskBadge risk={s.risk} short />
                    <SkillStateBadge state={s.state} />
                    {s.readOnly && <Badge tone="ok">읽기 전용</Badge>}
                    {s.external && <Badge tone="warn">외부 호출</Badge>}
                  </div>
                  <p className="mt-0.5 text-xs text-ink-soft">{s.description}</p>
                  <p className="mt-0.5 text-xs text-ink-mute">
                    <code>{s.id}</code> · {AGENT_RISK_LABEL[s.risk]} · 제한 시간 {Math.round(s.timeoutMs / 1000)}초 ·
                    최대 {s.maxAttempts}회{s.reason && <> · {s.reason}</>}
                  </p>
                  {s.id === 'runbook.execute' && (
                    <AllowList settings={settings} onSave={(v) => save.mutate({ autoAllowedSkills: v })} />
                  )}
                </li>
              ))}
          </ul>
        </Panel>
      ))}
    </>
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
