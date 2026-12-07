import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import {
  MEMORY_CATEGORIES,
  MEMORY_CATEGORY_LABEL,
  MEMORY_SOURCE_LABEL,
  type MemoryCategory,
  type MemoryDto,
} from '@shared/agent';
import { errorMessage, del, get, patch, post } from '@/lib/api';
import { fmtRelative } from '@/lib/format';
import type { ProjectDto } from '@/types/api';
import {
  Badge,
  Button,
  EmptyState,
  ErrorBox,
  Field,
  Loading,
  Modal,
  PageHeader,
  Panel,
  inputCls,
} from '@/components/ui';
import { AgentTabs } from '@/components/agent';
import { BarList } from '@/components/charts';
import { FilterTabs } from '@/components/ops';

type Filter = 'all' | MemoryCategory;

export function AgentMemoryPage() {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<MemoryDto | 'new' | null>(null);
  const params = new URLSearchParams();
  if (filter !== 'all') params.set('category', filter);
  if (q.trim()) params.set('q', q.trim());
  const all = useQuery({
    queryKey: ['agent', 'memories', 'all'],
    queryFn: () => get<MemoryDto[]>('/api/agent/memories'),
  });
  const list = useQuery({
    queryKey: ['agent', 'memories', filter, q.trim()],
    queryFn: () => get<MemoryDto[]>(`/api/agent/memories?${params}`),
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['agent', 'memories'] });
  const patchM = useMutation({
    mutationFn: (v: { id: number; body: Record<string, unknown> }) => patch(`/api/agent/memories/${v.id}`, v.body),
    onSuccess: refresh,
  });
  const delM = useMutation({ mutationFn: (id: number) => del(`/api/agent/memories/${id}`), onSuccess: refresh });

  return (
    <>
      <PageHeader
        title="AI Agent"
        description="Agent가 계획을 만들 때 참고하는 선호·프로젝트 규칙·운영 사실입니다. 기억은 권한이나 승인 정책을 바꾸지 않고, 토큰·비밀번호 같은 비밀 값은 저장하지 않습니다."
        actions={
          <Button variant="primary" onClick={() => setEditing('new')}>
            <Plus className="size-4" aria-hidden />
            기억 추가
          </Button>
        }
      />
      <AgentTabs />
      {!!all.data?.length && (
        <Panel className="mb-4">
          <div className="grid gap-6 sm:grid-cols-[10rem_1fr] sm:items-center">
            <div>
              <p className="text-xs font-medium text-ink-mute">저장된 기억</p>
              <p className="metric mt-2 text-metric font-semibold">{all.data.length}</p>
              <p className="mt-1.5 text-xs text-ink-mute">
                확인 전 제안 {all.data.filter((m) => m.confidence === 'suggested').length}건
              </p>
            </div>
            <BarList
              unit="건"
              items={MEMORY_CATEGORIES.map((c) => ({
                label: MEMORY_CATEGORY_LABEL[c],
                value: all.data!.filter((m) => m.category === c).length,
              }))}
            />
          </div>
        </Panel>
      )}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <FilterTabs<Filter>
          label="기억 분류"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: '전체' },
            ...MEMORY_CATEGORIES.map((c) => ({ value: c, label: MEMORY_CATEGORY_LABEL[c] })),
          ]}
        />
        <label className="w-full sm:w-60">
          <span className="sr-only">기억 검색</span>
          <input className={inputCls} placeholder="검색" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
      </div>
      {(patchM.error || delM.error) && (
        <div className="mb-3">
          <ErrorBox message={errorMessage(patchM.error ?? delM.error)} />
        </div>
      )}
      <Panel>
        {list.isLoading && <Loading />}
        {list.error && <ErrorBox message={errorMessage(list.error)} onRetry={() => void list.refetch()} />}
        {list.data?.length === 0 && (
          <EmptyState title="저장된 기억이 없습니다.">
            예: “새 유료 API는 쓰지 않는다”, “유튜브 쇼츠는 매일 07:00 게시”
          </EmptyState>
        )}
        <ul className="divide-y divide-line">
          {list.data?.map((m) => (
            <li key={m.id} className="py-3 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="min-w-0 flex-1 basis-48 text-sm font-medium break-words">{m.title}</span>
                <Badge tone="neutral">{MEMORY_CATEGORY_LABEL[m.category]}</Badge>
                {m.projectName && <Badge tone="brand">{m.projectName}</Badge>}
                {m.confidence === 'suggested' && <Badge tone="warn">제안(확인 전)</Badge>}
                {m.status === 'inactive' && <Badge tone="neutral">비활성</Badge>}
              </div>
              <p className="mt-1 text-sm whitespace-pre-wrap text-ink-soft">{m.content}</p>
              {m.evidence.length > 0 && (
                <ul className="mt-1 list-disc pl-5 text-xs text-ink-mute">
                  {m.evidence.map((e, i) => (
                    <li key={i}>{e}</li>
                  ))}
                </ul>
              )}
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ink-mute">
                <span>
                  {MEMORY_SOURCE_LABEL[m.source]} · {fmtRelative(m.updatedAt)}
                </span>
                <span className="flex-1" />
                {m.confidence === 'suggested' && (
                  <Button
                    variant="ghost"
                    onClick={() => patchM.mutate({ id: m.id, body: { confidence: 'confirmed' } })}
                  >
                    확인
                  </Button>
                )}
                <Button
                  variant="ghost"
                  onClick={() =>
                    patchM.mutate({ id: m.id, body: { status: m.status === 'active' ? 'inactive' : 'active' } })
                  }
                >
                  {m.status === 'active' ? '비활성화' : '활성화'}
                </Button>
                <Button variant="ghost" onClick={() => setEditing(m)}>
                  수정
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    if (window.confirm(`‘${m.title}’ 기억을 삭제할까요?`)) delM.mutate(m.id);
                  }}
                >
                  삭제
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </Panel>
      {editing && (
        <MemoryModal memory={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={refresh} />
      )}
    </>
  );
}

function MemoryModal({
  memory,
  onClose,
  onSaved,
}: {
  memory: MemoryDto | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [category, setCategory] = useState<MemoryCategory>(memory?.category ?? 'USER_PREFERENCE');
  const [projectId, setProjectId] = useState<number | null>(memory?.projectId ?? null);
  const [title, setTitle] = useState(memory?.title ?? '');
  const [content, setContent] = useState(memory?.content ?? '');
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => get<ProjectDto[]>('/api/projects') });
  const m = useMutation({
    mutationFn: () =>
      memory
        ? patch(`/api/agent/memories/${memory.id}`, { title, content, projectId })
        : post('/api/agent/memories', { category, projectId, title, content }),
    onSuccess: () => {
      onSaved();
      onClose();
    },
  });
  return (
    <Modal
      open
      title={memory ? '기억 수정' : '기억 추가'}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>취소</Button>
          <Button
            variant="primary"
            loading={m.isPending}
            disabled={!title.trim() || !content.trim()}
            onClick={() => m.mutate()}
          >
            저장
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {!memory && (
          <Field label="분류">
            {(id) => (
              <select
                id={id}
                className={inputCls}
                value={category}
                onChange={(e) => setCategory(e.target.value as MemoryCategory)}
              >
                {MEMORY_CATEGORIES.filter((c) => c !== 'LEARNED_INSIGHT').map((c) => (
                  <option key={c} value={c}>
                    {MEMORY_CATEGORY_LABEL[c]}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}
        <Field
          label="프로젝트"
          hint={
            category === 'PROJECT_RULE' ? '프로젝트 규칙은 프로젝트를 골라야 합니다.' : '전체에 적용하려면 비워 두세요.'
          }
        >
          {(id) => (
            <select
              id={id}
              className={inputCls}
              value={projectId ?? ''}
              onChange={(e) => setProjectId(e.target.value ? Number(e.target.value) : null)}
            >
              <option value="">전체</option>
              {projects.data?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="제목">
          {(id) => (
            <input
              id={id}
              className={inputCls}
              maxLength={120}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          )}
        </Field>
        <Field label="내용" hint="토큰·비밀번호·쿠키·개인 연락처는 저장할 수 없습니다.">
          {(id) => (
            <textarea
              id={id}
              className={`${inputCls} min-h-24`}
              maxLength={2000}
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
          )}
        </Field>
        {m.error && <ErrorBox message={errorMessage(m.error)} />}
      </div>
    </Modal>
  );
}
