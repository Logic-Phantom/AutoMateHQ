import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, CornerDownLeft, FolderGit2, History, Keyboard, Monitor, Moon, Search, SquareTerminal, Sun } from 'lucide-react';
import { get } from '@/lib/api';
import { ALL_NAV_ITEMS } from '@/lib/nav';
import { fuzzyScore, readRecentCommands } from '@/lib/hooks';
import { setTheme } from '@/lib/theme';
import type { ProjectDto } from '@/types/api';
import { Kbd, cx } from '@/components/ui';

interface Entry {
  id: string;
  group: string;
  label: string;
  hint?: string;
  keywords?: string;
  icon: ReactNode;
  run: () => void;
}

/**
 * 전역 커맨드 팔레트(Ctrl/Cmd + K).
 * 존재하는 화면·프로젝트·지원되는 동작으로 '이동'만 한다. 작업을 임의로 실행하지 않는다.
 */
export function CommandPalette({ open, onClose, onShortcuts }: { open: boolean; onClose: () => void; onShortcuts: () => void }) {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  // 프로젝트 목록은 팔레트를 열었을 때만(다른 화면과 같은 캐시 키 사용)
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => get<ProjectDto[]>('/api/projects'), enabled: open });

  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal?.();
      setQ('');
      setActive(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
    if (!open && d.open) d.close?.();
  }, [open]);

  const entries = useMemo<Entry[]>(() => {
    const go = (to: string) => () => {
      onClose();
      void navigate(to);
    };
    const pages: Entry[] = ALL_NAV_ITEMS.map((i) => ({
      id: `page:${i.to}`,
      group: '화면',
      label: i.label,
      hint: i.description,
      keywords: `${i.keywords ?? ''} ${i.to}`,
      icon: <i.Icon className="size-4" aria-hidden />,
      run: go(i.to),
    }));
    const projs: Entry[] = (projects.data ?? []).map((p) => ({
      id: `project:${p.id}`,
      group: '프로젝트',
      label: p.name,
      hint: [p.repoOwner && p.repoName ? `${p.repoOwner}/${p.repoName}` : null, p.isActive ? null : '비활성'].filter(Boolean).join(' · ') || p.category,
      keywords: `${p.projectKey} ${p.repoName ?? ''}`,
      icon: <FolderGit2 className="size-4" aria-hidden />,
      run: go(`/projects/${p.id}`),
    }));
    const recent: Entry[] = readRecentCommands().map((c, i) => ({
      id: `recent:${i}`,
      group: '최근 명령',
      label: c,
      hint: '에이전트 입력창에 채우기(실행은 계획 확인 후)',
      icon: <History className="size-4" aria-hidden />,
      run: go(`/agent?cmd=${encodeURIComponent(c)}`),
    }));
    const actions: Entry[] = [
      { id: 'act:agent', group: '동작', label: '새 에이전트 명령', hint: '명령 입력창으로 이동', keywords: 'agent new command 새 작업', icon: <SquareTerminal className="size-4" aria-hidden />, run: go('/agent?focus=1') },
      { id: 'act:light', group: '동작', label: '라이트 테마', keywords: 'theme light 밝게', icon: <Sun className="size-4" aria-hidden />, run: () => { setTheme('light'); onClose(); } },
      { id: 'act:dark', group: '동작', label: '다크 테마', keywords: 'theme dark 어둡게', icon: <Moon className="size-4" aria-hidden />, run: () => { setTheme('dark'); onClose(); } },
      { id: 'act:system', group: '동작', label: '시스템 테마 따르기', keywords: 'theme system os', icon: <Monitor className="size-4" aria-hidden />, run: () => { setTheme('system'); onClose(); } },
      { id: 'act:keys', group: '동작', label: '단축키 안내', keywords: 'shortcut keyboard help ?', icon: <Keyboard className="size-4" aria-hidden />, run: () => { onClose(); onShortcuts(); } },
    ];
    return [...pages, ...actions, ...recent, ...projs];
  }, [projects.data, navigate, onClose, onShortcuts]);

  const results = useMemo(() => {
    if (!q.trim()) return entries.slice(0, 40);
    return entries
      .map((e) => ({ e, s: Math.max(fuzzyScore(q, e.label) * 2, fuzzyScore(q, `${e.keywords ?? ''} ${e.hint ?? ''}`)) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 30)
      .map((x) => x.e);
  }, [entries, q]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  if (!open) return null;
  let lastGroup = '';
  return (
    <dialog
      ref={dialogRef}
      aria-label="커맨드 팔레트"
      onClose={onClose}
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
      className="animate-pop mx-auto mt-[12vh] w-[min(94vw,620px)] overflow-hidden rounded-[22px] border border-line/60 bg-surface p-0 text-ink shadow-overlay backdrop:bg-scrim backdrop:backdrop-blur-sm"
    >
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Search className="size-4 text-ink-mute" aria-hidden />
        <input
          ref={inputRef}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((a) => Math.min(results.length - 1, a + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => Math.max(0, a - 1));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              results[active]?.run();
            }
          }}
          role="combobox"
          aria-expanded
          aria-controls="palette-list"
          aria-activedescendant={results[active] ? `palette-${results[active]!.id}` : undefined}
          aria-label="화면·프로젝트·동작 검색"
          placeholder="화면, 프로젝트, 동작 검색…"
          className="h-14 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-ink-mute"
        />
        <Kbd>Esc</Kbd>
      </div>
      <ul id="palette-list" ref={listRef} role="listbox" className="thin-scroll max-h-[52vh] overflow-y-auto p-2">
        {results.length === 0 && <li className="px-3 py-8 text-center text-sm text-ink-mute">‘{q}’와 일치하는 항목이 없습니다.</li>}
        {results.map((r, i) => {
          const header = r.group !== lastGroup ? r.group : null;
          lastGroup = r.group;
          return (
            <li key={r.id} role="presentation">
              {header && <p className="eyebrow px-3 pt-3 pb-1.5">{header}</p>}
              <div
                id={`palette-${r.id}`}
                role="option"
                aria-selected={i === active}
                data-idx={i}
                onMouseMove={() => setActive(i)}
                onClick={() => r.run()}
                className={cx('flex cursor-pointer items-center gap-3 rounded-md px-3 py-2', i === active ? 'bg-sunken text-ink' : 'text-ink-soft')}
              >
                <span className={cx('flex size-7 shrink-0 items-center justify-center rounded-md border border-line', i === active && 'border-brand/40 text-brand')}>{r.icon}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-ink">{r.label}</span>
                  {r.hint && <span className="block truncate text-xs text-ink-mute">{r.hint}</span>}
                </span>
                {i === active && <ArrowRight className="size-4 text-ink-mute" aria-hidden />}
              </div>
            </li>
          );
        })}
      </ul>
      <div className="flex items-center gap-4 border-t border-line bg-raised px-4 py-2 text-xs text-ink-mute">
        <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> 이동</span>
        <span className="flex items-center gap-1"><Kbd><CornerDownLeft className="size-3" aria-hidden /></Kbd> 열기</span>
        <span className="ml-auto">이동만 합니다 · 작업은 해당 화면에서 확인 후 실행</span>
      </div>
    </dialog>
  );
}

export const SHORTCUTS: { keys: string[]; label: string }[] = [
  { keys: ['Ctrl/⌘', 'K'], label: '커맨드 팔레트' },
  { keys: ['/'], label: '커맨드 팔레트(검색)' },
  { keys: ['g', 'o'], label: '운영 개요' },
  { keys: ['g', 'a'], label: 'AI 에이전트' },
  { keys: ['g', 'p'], label: '프로젝트' },
  { keys: ['g', 'r'], label: '실행 이력' },
  { keys: ['g', 'i'], label: '장애 관리' },
  { keys: ['g', 'n'], label: '알림' },
  { keys: ['Ctrl/⌘', 'Enter'], label: '에이전트 명령 제출(입력창에서)' },
  { keys: ['?'], label: '단축키 안내' },
  { keys: ['Esc'], label: '패널·대화상자 닫기' },
];
