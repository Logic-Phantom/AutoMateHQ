import { useState } from 'react';
import { NavLink, Outlet } from 'react-router';
import {
  Activity,
  AlertOctagon,
  Bell,
  Bot,
  BrainCircuit,
  FolderGit2,
  LayoutDashboard,
  LogOut,
  Menu,
  Megaphone,
  Radar,
  Cable,
  Wrench,
  Receipt,
  Settings,
  X,
} from 'lucide-react';
import { useSession } from '@/app/session';
import { cx, SampleBanner } from '@/components/ui';
import { post } from '@/lib/api';

const NAV_GROUPS = [
  {
    label: '개요',
    items: [
      { to: '/', label: '대시보드', Icon: LayoutDashboard, end: true },
      { to: '/agent', label: 'AI Agent', Icon: BrainCircuit },
    ],
  },
  {
    label: '운영',
    items: [
      { to: '/projects', label: '프로젝트', Icon: FolderGit2 },
      { to: '/runs', label: '실행 이력', Icon: Activity },
      { to: '/anomalies', label: '이상 징후', Icon: Radar },
      { to: '/incidents', label: '장애 관리', Icon: AlertOctagon },
      { to: '/runbooks', label: '복구 Runbook', Icon: Wrench },
      { to: '/maintenance', label: 'AI 유지보수', Icon: Bot },
      { to: '/publications', label: '콘텐츠 게시', Icon: Megaphone },
    ],
  },
  {
    label: '관리',
    items: [
      { to: '/usage', label: '비용·사용량', Icon: Receipt },
      { to: '/notifications', label: '알림', Icon: Bell },
      { to: '/integrations', label: '연동 관리', Icon: Cable },
      { to: '/settings', label: '연동 설정', Icon: Settings },
    ],
  },
] as const;

export function AppLayout() {
  const { session, logout } = useSession();
  const [open, setOpen] = useState(false);
  const nav = (
    <nav aria-label="주 메뉴" className="space-y-5">
      {NAV_GROUPS.map((g) => (
        <div key={g.label}>
          <p className="eyebrow mb-1.5 px-2.5">// {g.label}</p>
          <div className="space-y-px">
            {g.items.map(({ to, label, Icon, ...rest }) => (
              <NavLink
                key={to}
                to={to}
                end={'end' in rest ? rest.end : undefined}
                onClick={() => setOpen(false)}
                className={({ isActive }) =>
                  cx(
                    'group flex items-center gap-2.5 rounded-md px-2.5 py-[6px] text-label transition-colors',
                    isActive ? 'bg-ink font-medium text-surface' : 'text-ink-soft hover:bg-surface/80 hover:text-ink',
                  )
                }
              >
                <Icon className="size-[15px] opacity-80" strokeWidth={1.75} aria-hidden />
                {label}
              </NavLink>
            ))}
          </div>
        </div>
      ))}
    </nav>
  );
  return (
    <div className="min-h-screen">
      {session?.mode === 'demo' && <SampleBanner />}
      <div className="flex">
        <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col overflow-y-auto px-4 py-6 md:flex">
          <Brand />
          <div className="mt-9 flex-1">{nav}</div>
          <SystemLine />
          <LogoutButton onLogout={logout} />
        </aside>
        <div className="min-w-0 flex-1">
          <header className="sticky top-0 z-20 flex items-center justify-between border-b border-line bg-canvas/85 px-4 py-2.5 backdrop-blur md:hidden">
            <Brand />
            <button type="button" aria-label={open ? '메뉴 닫기' : '메뉴 열기'} aria-expanded={open} onClick={() => setOpen(!open)} className="rounded-md p-1.5 hover:bg-sunken">
              {open ? <X className="size-5" /> : <Menu className="size-5" />}
            </button>
          </header>
          {open && (
            <div className="border-b border-line bg-canvas px-3 py-4 md:hidden">
              {nav}
              <div className="mt-2">
                <LogoutButton onLogout={logout} />
              </div>
            </div>
          )}
          <main className="mx-auto max-w-7xl px-4 py-6 md:px-10 md:py-9">
            <Outlet />
          </main>
        </div>
      </div>
    </div>
  );
}

function Brand() {
  return (
    <div className="flex items-center gap-2.5 px-1.5">
      <img src="/icon.webp" alt="" className="size-7 rounded-[8px]" />
      <span className="leading-tight">
        <span className="block text-sm font-semibold tracking-tight">AI Automation HQ</span>
        <span className="eyebrow block">personal ops · v3</span>
      </span>
    </div>
  );
}

/** 사이드바 아래 한 줄: 스케줄러 주기와 무료 운영 원칙 */
function SystemLine() {
  return (
    <div className="mb-3 px-2.5">
      <p className="eyebrow flex items-center gap-2">
        <span aria-hidden className="live-dot size-1.5 rounded-full bg-ok" />
        tick 10m · free tier
      </p>
    </div>
  );
}

function LogoutButton({ onLogout }: { onLogout: () => Promise<void> }) {
  const { refresh } = useSession();
  const logoutAll = async () => {
    if (!window.confirm('로그인 유지 중인 모든 기기에서 로그아웃합니다. 계속할까요?')) return;
    await post('/api/auth/logout-all').catch(() => undefined);
    await refresh();
  };
  return (
    <>
    <button type="button" onClick={() => void onLogout()} className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-sm text-ink-soft hover:bg-sunken hover:text-ink">
      <LogOut className="size-4" aria-hidden /> 로그아웃
    </button>
    <button type="button" onClick={() => void logoutAll()} className="w-full rounded-md px-2.5 py-1 text-left text-xs text-ink-mute hover:bg-sunken hover:text-ink">
      모든 기기 로그아웃
    </button>
    </>
  );
}
