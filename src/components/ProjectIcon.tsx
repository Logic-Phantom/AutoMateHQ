import {
  BookOpen,
  Briefcase,
  Building2,
  Camera,
  Clapperboard,
  CloudSun,
  Compass,
  Cpu,
  DatabaseBackup,
  Folder,
  MessagesSquare,
  Music2,
  Newspaper,
  PawPrint,
  PenLine,
  Smartphone,
  Sunrise,
  UserRound,
  Wallet,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { cx } from './ui';

/** 프로젝트별 아이콘·색. 키가 없으면 분류 아이콘, 그것도 없으면 폴더. */
const BY_KEY: Record<string, { Icon: LucideIcon; color: string }> = {
  morningbrief: { Icon: Sunrise, color: '#f59e0b' },
  jarvis: { Icon: CloudSun, color: '#0ea5e9' },
  fixedcost: { Icon: Wallet, color: '#d97706' },
  chiply: { Icon: Cpu, color: '#3b82f6' },
  'subscription-radar': { Icon: Building2, color: '#16a34a' },
  'strange-records': { Icon: Clapperboard, color: '#ef4b4b' },
  factbokai: { Icon: Camera, color: '#d946ef' },
  issueflow: { Icon: MessagesSquare, color: '#334155' },
  'haru-discovery': { Icon: Compass, color: '#2563eb' },
  imjr: { Icon: PawPrint, color: '#be123c' },
  cloudrepo: { Icon: DatabaseBackup, color: '#14b8a6' },
  techlog: { Icon: BookOpen, color: '#8b5cf6' },
  'logic-phantom-blog': { Icon: PenLine, color: '#6366f1' },
  'logic-phantom-profile': { Icon: UserRound, color: '#475569' },
  devvibe: { Icon: Briefcase, color: '#0f766e' },
};

const BY_CATEGORY: Record<string, LucideIcon> = {
  youtube: Clapperboard,
  instagram: Camera,
  threads: MessagesSquare,
  facebook: Compass,
  tiktok: Music2,
  briefing: Newspaper,
  app: Smartphone,
  devtool: Wrench,
};

const COLORS = ['#ef4b4b', '#d946ef', '#16a34a', '#3b82f6', '#f59e0b', '#0ea5e9', '#8b5cf6', '#14b8a6'];

export function projectIcon(projectKey?: string | null, category?: string | null, name = ''): { Icon: LucideIcon; color: string } {
  const known = projectKey ? BY_KEY[projectKey] : undefined;
  if (known) return known;
  let h = 0;
  for (const ch of name || projectKey || '?') h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return { Icon: (category && BY_CATEGORY[category]) || Folder, color: COLORS[h % COLORS.length]! };
}

/** 목록·표 앞에 붙는 프로젝트 아이콘(장식용, 이름은 옆 글자가 전한다) */
export function ProjectIcon({ projectKey, category, name, size = 'md', className }: { projectKey?: string | null; category?: string | null; name?: string; size?: 'sm' | 'md'; className?: string }) {
  const { Icon, color } = projectIcon(projectKey, category, name);
  return (
    <span
      aria-hidden
      data-project-icon={projectKey ?? ''}
      className={cx('flex shrink-0 items-center justify-center text-white', size === 'sm' ? 'size-7 rounded-lg' : 'size-8 rounded-[10px]', className)}
      style={{ background: color }}
    >
      <Icon className={size === 'sm' ? 'size-3.5' : 'size-4'} strokeWidth={2.2} />
    </span>
  );
}
