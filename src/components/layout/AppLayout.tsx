import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Bell, Check, ChevronDown, Keyboard, LogOut, Menu, Monitor, Moon, Search, Sun, X } from 'lucide-react';
import type { TaskDto } from '@shared/agent';
import { useSession } from '@/app/session';
import { cx, Kbd, Loading, Modal, SampleBanner } from '@/components/ui';
import { get, post } from '@/lib/api';
import { fmtRelative } from '@/lib/format';
import { isTypingTarget, useNow, useSpotlight, useSyncState } from '@/lib/hooks';
import { ALL_NAV_ITEMS, NAV, sectionOf, type NavSection } from '@/lib/nav';
import { useTheme, type ThemePref } from '@/lib/theme';
import type { OverviewDto } from '@/types/api';
import { CommandPalette, SHORTCUTS } from './CommandPalette';

const KST_CLOCK = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

export function AppLayout() {
  const { session } = useSession();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  useSpotlight();

  // 화면 이동 시 모바일 메뉴를 닫고 맨 위로
  useEffect(() => {
    setMobileOpen(false);
    window.scrollTo({ top: 0 });
  }, [pathname]);

  // 전역 단축키: Ctrl/⌘+K, /, ?, g + 키
  useEffect(() => {
    let gPending = 0;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if (isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.querySelector('dialog[open]')) return;
      if (e.key === '/') {
        e.preventDefault();
        setPaletteOpen(true);
      } else if (e.key === '?') {
        setKeysOpen(true);
      } else if (e.key === 'g') {
        gPending = Date.now();
      } else if (gPending && Date.now() - gPending < 1200) {
        const target = ALL_NAV_ITEMS.find((i) => i.hotkey === e.key.toLowerCase());
        gPending = 0;
        if (target) void navigate(target.to, { viewTransition: true });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate]);

  const closePalette = useCallback(() => setPaletteOpen(false), []);
  const openKeys = useCallback(() => setKeysOpen(true), []);
  const section = sectionOf(pathname);

  return (
    <div className="min-h-screen">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[70] focus:rounded-md focus:bg-surface focus:px-3 focus:py-2">
        본문으로 건너뛰기
      </a>
      {session?.mode === 'demo' && <SampleBanner />}
      <header className="sticky top-0 z-30 bg-canvas/55 backdrop-blur-xl backdrop-saturate-150">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center gap-3 px-4 md:px-10">
          <Wordmark />
          <PrimaryNav />
          <div className="ml-auto flex items-center gap-1">
            <SyncIndicator />
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="hidden h-9 items-center gap-2 rounded-full border border-line/70 bg-surface/80 pr-1.5 pl-3 text-xs text-ink-mute shadow-card transition-colors hover:text-ink sm:inline-flex"
              aria-label="검색 및 커맨드 팔레트 열기"
            >
              <Search className="size-3.5" aria-hidden />
              <span className="hidden xl:inline">검색·이동</span>
              <Kbd className="ml-1">Ctrl K</Kbd>
            </button>
            <button type="button" onClick={() => setPaletteOpen(true)} aria-label="검색" className="rounded-md p-2 text-ink-soft hover:bg-sunken sm:hidden">
              <Search className="size-4" aria-hidden />
            </button>
            <NotificationsMenu />
            <ThemeMenu />
            <UserMenu onShortcuts={openKeys} />
            <button
              type="button"
              aria-label={mobileOpen ? '메뉴 닫기' : '메뉴 열기'}
              aria-expanded={mobileOpen}
              onClick={() => setMobileOpen(!mobileOpen)}
              className="rounded-md p-2 text-ink hover:bg-sunken lg:hidden"
            >
              {mobileOpen ? <X className="size-5" aria-hidden /> : <Menu className="size-5" aria-hidden />}
            </button>
          </div>
        </div>
        {section && section.items.length > 1 && <SubNav section={section} />}
        {mobileOpen && <MobileNav />}
      </header>
      <main id="main" key={pathname} className="animate-enter mx-auto max-w-[1440px] px-4 pt-6 pb-16 md:px-10 md:pt-10">
        <Suspense fallback={<Loading label="화면 불러오는 중…" />}>
          <Outlet />
        </Suspense>
      </main>
      <Footer />
      <CommandPalette open={paletteOpen} onClose={closePalette} onShortcuts={openKeys} />
      <Modal open={keysOpen} title="단축키" onClose={() => setKeysOpen(false)}>
        <ul className="divide-y divide-line">
          {SHORTCUTS.map((s) => (
            <li key={s.label} className="flex items-center justify-between py-2">
              <span className="text-ink-soft">{s.label}</span>
              <span className="flex items-center gap-1">
                {s.keys.map((k) => (
                  <Kbd key={k}>{k}</Kbd>
                ))}
              </span>
            </li>
          ))}
        </ul>
      </Modal>
    </div>
  );
}

function Wordmark() {
  return (
    <Link to="/" viewTransition className="group mr-2 flex shrink-0 items-center gap-2.5" aria-label="AI Automation HQ 운영 개요">
      <svg aria-hidden viewBox="0 0 34 22" className="h-[18px] w-[28px] text-ink transition-transform duration-200 group-hover:-skew-x-6">
        <path d="M9 0h8L8 22H0z" fill="currentColor" />
        <path d="M25 0h9l-9 22h-8z" fill="currentColor" opacity=".9" />
      </svg>
      <span className="hidden text-[17px] font-semibold tracking-tight sm:inline">AI Automation HQ</span>
    </Link>
  );
}

/** 상단 주 메뉴(데스크톱). 하위 화면이 있는 섹션은 드롭다운으로 연다. */
function PrimaryNav() {
  const { pathname } = useLocation();
  const current = sectionOf(pathname);
  return (
    <nav aria-label="주 메뉴" className="ml-4 hidden items-center gap-0.5 rounded-full border border-line/60 bg-surface/70 p-1 shadow-card lg:flex">
      {NAV.map((s) =>
        s.items.length === 1 ? (
          <NavLink
            key={s.key}
            to={s.to}
            end={s.to === '/'}
            viewTransition
            className={() => cx('relative rounded-full px-3.5 py-1.5 text-label transition-colors', current?.key === s.key ? 'bg-ink font-medium text-canvas' : 'text-ink-mute hover:bg-sunken hover:text-ink')}
          >
            {s.label}
          </NavLink>
        ) : (
          <NavDropdown key={s.key} section={s} active={current?.key === s.key} />
        ),
      )}
    </nav>
  );
}


function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);
  return ref;
}

function NavDropdown({ section, active }: { section: NavSection; active: boolean }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss(open, close);
  const timer = useRef<number>(0);
  return (
    <div
      ref={ref}
      className="relative"
      onMouseEnter={() => {
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setOpen(true), 80);
      }}
      onMouseLeave={() => {
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setOpen(false), 160);
      }}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen((v) => !v)}
        className={cx('relative flex items-center gap-1 rounded-full px-3.5 py-1.5 text-label transition-colors', active ? 'bg-ink font-medium text-canvas' : 'text-ink-mute hover:bg-sunken hover:text-ink')}
      >
        {section.label}
        <ChevronDown className={cx('size-3.5 transition-transform duration-150', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div className="animate-pop absolute top-[calc(100%+10px)] left-0 z-40 w-[min(92vw,540px)] rounded-[18px] border border-line/70 bg-surface p-2 shadow-pop">
          <p className="eyebrow px-2.5 pt-1 pb-2">{section.label}</p>
          <ul className={cx('grid gap-0.5', section.items.length > 4 && 'sm:grid-cols-2')}>
            {section.items.map((i) => (
              <li key={i.to}>
                <NavLink
                  to={i.to}
                  end={i.end}
                  viewTransition
                  onClick={close}
                  className={({ isActive }) => cx('group flex items-start gap-3 rounded-xl px-2.5 py-2 transition-colors', isActive ? 'bg-sunken' : 'hover:bg-sunken')}
                >
                  <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-sunken text-ink-soft transition-colors group-hover:bg-brand-soft group-hover:text-brand">
                    <i.Icon className="size-3.5" aria-hidden />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-ink">{i.label}</span>
                    <span className="block truncate text-xs text-ink-mute">{i.description}</span>
                  </span>
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** 섹션 안의 화면 탭(항상 보이므로 드롭다운 없이도 이동 가능) */
function SubNav({ section }: { section: NavSection }) {
  return (
    <nav aria-label={`${section.label} 하위 메뉴`}>
      <div className="no-scrollbar mx-auto flex max-w-[1440px] gap-1.5 overflow-x-auto px-4 pb-3 md:px-10">
        {section.items.map((i) => (
          <NavLink
            key={i.to}
            to={i.to}
            end={i.end}
            viewTransition
            className={({ isActive }) =>
              cx('flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-label whitespace-nowrap transition-colors', isActive ? 'border-transparent bg-surface font-medium text-ink shadow-card' : 'border-transparent text-ink-mute hover:bg-surface/60 hover:text-ink')
            }
          >
            <i.Icon className="size-3.5" aria-hidden />
            {i.label}
          </NavLink>
        ))}
      </div>
    </nav>
  );
}

function MobileNav() {
  const { logout } = useSession();
  return (
    <div className="animate-enter max-h-[calc(100dvh-64px)] overflow-y-auto bg-canvas/95 px-4 pt-3 pb-6 lg:hidden">
      <nav aria-label="모바일 메뉴" className="space-y-5">
        {NAV.map((s) => (
          <div key={s.key}>
            <p className="eyebrow mb-1.5 px-1">{s.label}</p>
            <ul className="grid grid-cols-2 gap-1">
              {s.items.map((i) => (
                <li key={i.to}>
                  <NavLink
                    to={i.to}
                    end={i.end}
                    className={({ isActive }) => cx('flex items-center gap-2 rounded-xl px-3 py-2.5 text-sm shadow-card', isActive ? 'bg-ink font-medium text-canvas' : 'bg-surface text-ink-soft')}
                  >
                    <i.Icon className="size-4 shrink-0" aria-hidden />
                    <span className="truncate">{i.label}</span>
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <button type="button" onClick={() => void logout()} className="mt-6 flex items-center gap-2 text-sm text-ink-soft">
        <LogOut className="size-4" aria-hidden /> 로그아웃
      </button>
    </div>
  );
}

/** 실시간 동기화 상태 + 마지막 업데이트(쿼리 캐시 기준, 추가 호출 없음) + KST 시계 */
function SyncIndicator() {
  const now = useNow(1000);
  const { lastUpdatedAt, fetching, errors } = useSyncState();
  const state = errors > 0 ? { label: '일부 연결 오류', dot: 'bg-fail' } : fetching ? { label: '동기화 중', dot: 'bg-brand' } : { label: '실시간', dot: 'bg-ok live-dot' };
  return (
    <div className="mr-2 hidden items-center gap-2.5 text-xs text-ink-mute md:flex" aria-live="polite">
      <span className="flex items-center gap-1.5 font-medium text-ink-soft">
        <span aria-hidden className={cx('size-1.5 rounded-full', state.dot)} />
        {state.label}
      </span>
      <span aria-hidden className="h-3 w-px bg-line-strong" />
      <span className="tabular" title="마지막으로 데이터를 받은 시각">
        업데이트 {lastUpdatedAt ? fmtRelative(new Date(lastUpdatedAt).toISOString(), now) : '-'}
      </span>
      <span aria-hidden className="hidden h-3 w-px bg-line-strong xl:block" />
      <time className="tabular hidden xl:block" dateTime={new Date(now).toISOString()}>
        {KST_CLOCK.format(now)} KST
      </time>
    </div>
  );
}

function Popover({ label, icon, children, badge, width = 320 }: { label: string; icon: ReactNode; children: (close: () => void) => ReactNode; badge?: number; width?: number }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss(open, close);
  return (
    <div ref={ref} className="relative">
      <button type="button" aria-label={label} aria-expanded={open} onClick={() => setOpen((v) => !v)} className="relative rounded-full p-2 text-ink-soft transition-colors hover:bg-surface hover:text-ink hover:shadow-card">
        {icon}
        {!!badge && (
          <span className="tabular absolute top-1 right-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-fail px-1 text-[9px] font-semibold text-white">{badge > 9 ? '9+' : badge}</span>
        )}
      </button>
      {open && (
        <div className="animate-pop absolute top-[calc(100%+10px)] right-0 z-40 rounded-[18px] border border-line/70 bg-surface shadow-pop" style={{ width: `min(92vw, ${width}px)` }}>
          {children(close)}
        </div>
      )}
    </div>
  );
}

/** 알림: 이미 받아 둔 데이터(개요·에이전트 작업)만 읽는다. 이 메뉴 때문에 새 요청을 하지 않는다. */
function NotificationsMenu() {
  const overview = useQuery({ queryKey: ['overview'], queryFn: () => get<OverviewDto>('/api/overview'), enabled: false });
  const tasks = useQuery({ queryKey: ['agent', 'tasks'], queryFn: () => get<TaskDto[]>('/api/agent/tasks?limit=100'), enabled: false });
  const incidents = overview.data?.openIncidents ?? [];
  const waiting = (tasks.data ?? []).filter((t) => t.status === 'WAITING_APPROVAL');
  const failed = overview.data?.projects.filter((p) => p.isActive && p.status === 'FAILED') ?? [];
  const items = [
    ...waiting.map((t) => ({ key: `t${t.id}`, to: `/agent/tasks/${t.id}`, tone: 'bg-warn', title: `승인 대기 · ${t.command}`, at: t.createdAt })),
    ...failed.map((p) => ({ key: `p${p.id}`, to: `/projects/${p.id}`, tone: 'bg-fail', title: `실패 · ${p.name}`, at: p.lastRunAt })),
    ...incidents.map((i) => ({ key: `i${i.id}`, to: `/incidents/${i.id}`, tone: 'bg-fail', title: `장애 · ${i.title}`, at: i.lastSeenAt })),
  ].slice(0, 8);
  return (
    <Popover label={`알림 ${items.length}건`} icon={<Bell className="size-4" aria-hidden />} badge={items.length} width={360}>
      {(close) => (
        <div>
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <p className="text-sm font-semibold">확인할 일</p>
            <Link to="/notifications" onClick={close} className="text-xs text-brand-ink hover:underline">
              알림 이력
            </Link>
          </div>
          {items.length === 0 ? (
            <p className="px-4 py-6 text-center text-sm text-ink-mute">{overview.data ? '지금 확인할 일이 없습니다.' : '개요 화면을 열면 최신 상태를 가져옵니다.'}</p>
          ) : (
            <ul className="thin-scroll max-h-80 overflow-y-auto p-1.5">
              {items.map((i) => (
                <li key={i.key}>
                  <Link to={i.to} onClick={close} className="flex items-start gap-2.5 rounded-md px-2.5 py-2 hover:bg-sunken">
                    <span aria-hidden className={cx('mt-1.5 size-1.5 shrink-0 rounded-full', i.tone)} />
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2 text-sm text-ink">{i.title}</span>
                      <span className="tabular text-xs text-ink-mute">{fmtRelative(i.at)}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Popover>
  );
}

const THEME_OPTIONS: { value: ThemePref; label: string; Icon: typeof Sun }[] = [
  { value: 'system', label: '시스템 설정', Icon: Monitor },
  { value: 'light', label: '라이트', Icon: Sun },
  { value: 'dark', label: '다크', Icon: Moon },
];
function ThemeMenu() {
  const [pref, setPref] = useTheme();
  const Current = THEME_OPTIONS.find((o) => o.value === pref)!.Icon;
  return (
    <Popover label="테마 설정" icon={<Current className="size-4" aria-hidden />} width={200}>
      {(close) => (
        <ul className="p-1.5" role="menu" aria-label="테마">
          {THEME_OPTIONS.map((o) => (
            <li key={o.value}>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={pref === o.value}
                onClick={() => {
                  setPref(o.value);
                  close();
                }}
                className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-sm text-ink-soft hover:bg-sunken hover:text-ink"
              >
                <o.Icon className="size-4" aria-hidden />
                <span className="flex-1 text-left">{o.label}</span>
                {pref === o.value && <Check className="size-4 text-brand" aria-hidden />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Popover>
  );
}

function UserMenu({ onShortcuts }: { onShortcuts: () => void }) {
  const { session, logout, refresh } = useSession();
  const logoutAll = async () => {
    if (!window.confirm('로그인 유지 중인 모든 기기에서 로그아웃합니다. 계속할까요?')) return;
    await post('/api/auth/logout-all').catch(() => undefined);
    await refresh();
  };
  return (
    <Popover label="사용자 메뉴" icon={<span className="flex size-6 items-center justify-center rounded-full bg-ink text-[10px] font-semibold text-canvas">관</span>} width={240}>
      {(close) => (
        <div>
          <div className="border-b border-line px-4 py-3">
            <p className="text-sm font-semibold">관리자</p>
            <p className="text-xs text-ink-mute">
              {session?.mode === 'demo' ? '샘플 모드' : '운영 모드'}
              {session?.persistent ? ' · 이 기기에서 로그인 유지' : ''}
            </p>
          </div>
          <ul className="p-1.5 text-sm">
            <li>
              <button
                type="button"
                onClick={() => {
                  close();
                  onShortcuts();
                }}
                className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-ink-soft hover:bg-sunken hover:text-ink"
              >
                <Keyboard className="size-4" aria-hidden /> 단축키 안내 <Kbd className="ml-auto">?</Kbd>
              </button>
            </li>
            <li>
              <button type="button" onClick={() => void logout()} className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-ink-soft hover:bg-sunken hover:text-ink">
                <LogOut className="size-4" aria-hidden /> 로그아웃
              </button>
            </li>
            <li>
              <button type="button" onClick={() => void logoutAll()} className="w-full rounded-md px-2.5 py-2 pl-9 text-left text-xs text-ink-mute hover:bg-sunken hover:text-ink">
                모든 기기 로그아웃
              </button>
            </li>
          </ul>
        </div>
      )}
    </Popover>
  );
}

function Footer() {
  const now = useNow(30_000);
  const { lastUpdatedAt, errors } = useSyncState();
  return (
    <footer>
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2 px-4 pt-2 pb-8 text-xs text-ink-mute md:px-10">
        <span className="flex flex-wrap items-center gap-3">
          <span className="flex items-center gap-2">
            <span aria-hidden className={cx('size-2 rounded-full', errors ? 'bg-fail' : 'bg-ok')} /> {errors ? '일부 연결 오류' : '시스템 정상'}
          </span>
          <span aria-hidden className="h-3 w-px bg-line-strong" />
          <span className="tabular">마지막 동기화 {lastUpdatedAt ? fmtRelative(new Date(lastUpdatedAt).toISOString(), now) : '-'}</span>
          <span aria-hidden className="hidden h-3 w-px bg-line-strong sm:block" />
          <span className="hidden sm:inline">스케줄러 10분 주기 · Cloudflare 무료 한도 안에서 운영</span>
        </span>
        <span>AI Automation HQ v3.2 · 단축키 ? · 검색 Ctrl K</span>
      </div>
    </footer>
  );
}
