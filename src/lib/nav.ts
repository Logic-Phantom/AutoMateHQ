import {
  Activity,
  AlertOctagon,
  Bell,
  BookMarked,
  Cable,
  FolderGit2,
  LayoutDashboard,
  Megaphone,
  Radar,
  Receipt,
  Settings,
  Sparkles,
  SquareTerminal,
  Wrench,
  Hammer,
  type LucideIcon,
} from 'lucide-react';

/** 전역 정보 구조(3.1). 경로는 기존 React Router 경로를 그대로 쓴다. */
export interface NavItem {
  to: string;
  label: string;
  description: string;
  Icon: LucideIcon;
  end?: boolean;
  /** 커맨드 팔레트 검색용 별칭 */
  keywords?: string;
  /** g + 키 이동 단축키 */
  hotkey?: string;
}
export interface NavSection {
  key: string;
  label: string;
  to: string;
  /** 이 섹션에 속하는 경로 접두사 */
  match: string[];
  items: NavItem[];
}

export const NAV: NavSection[] = [
  {
    key: 'overview',
    label: '개요',
    to: '/',
    match: ['/', '/reports'],
    items: [{ to: '/', label: '운영 개요', description: '오늘의 상태·추이·다음 작업', Icon: LayoutDashboard, end: true, keywords: 'overview dashboard 대시보드 홈', hotkey: 'o' }],
  },
  {
    key: 'agent',
    label: 'AI 에이전트',
    to: '/agent',
    match: ['/agent'],
    items: [
      { to: '/agent', label: '명령·작업', description: '자연어 명령 → 실행 계획 → 승인·검증', Icon: SquareTerminal, end: true, keywords: 'agent command task 에이전트 명령', hotkey: 'a' },
      { to: '/agent/memory', label: '프로젝트 기억', description: '선호·규칙·운영 사실·인사이트 제안', Icon: BookMarked, keywords: 'memory 메모리 기억' },
      { to: '/agent/skills', label: '스킬·설정', description: '실행 가능한 스킬과 위험 정책', Icon: Sparkles, keywords: 'skill settings 스킬' },
    ],
  },
  {
    key: 'projects',
    label: '프로젝트',
    to: '/projects',
    match: ['/projects'],
    items: [{ to: '/projects', label: '프로젝트', description: '등록·스케줄·Heartbeat·건강 점수', Icon: FolderGit2, keywords: 'projects repo 저장소', hotkey: 'p' }],
  },
  {
    key: 'ops',
    label: '운영',
    to: '/runs',
    match: ['/runs', '/anomalies', '/incidents', '/runbooks', '/maintenance', '/publications', '/usage', '/notifications'],
    items: [
      { to: '/runs', label: '실행 이력', description: '시간순 실행 기록·재실행', Icon: Activity, keywords: 'runs history actions', hotkey: 'r' },
      { to: '/anomalies', label: '이상 징후', description: '유형·심각도·발생 이력', Icon: Radar, keywords: 'anomaly 이상' },
      { to: '/incidents', label: '장애 관리', description: '장애 상세·AI 분석·유사 장애', Icon: AlertOctagon, keywords: 'incident 장애', hotkey: 'i' },
      { to: '/runbooks', label: '복구 Runbook', description: '복구 조치·승인 조건·검증', Icon: Wrench, keywords: 'runbook recovery 복구 런북' },
      { to: '/maintenance', label: 'AI 유지보수', description: '점검·개선안·Draft PR', Icon: Hammer, keywords: 'maintenance routine 유지보수' },
      { to: '/publications', label: '콘텐츠 게시', description: '예약·게시 보고·실제 게시 확인', Icon: Megaphone, keywords: 'publication youtube instagram threads tiktok facebook 게시 예약' },
      { to: '/usage', label: '비용·사용량', description: '실행 시간·비용 기록', Icon: Receipt, keywords: 'usage cost 비용' },
      { to: '/notifications', label: '알림', description: '카카오톡 보고서·발송 이력', Icon: Bell, keywords: 'notification kakao 알림 카카오', hotkey: 'n' },
    ],
  },
  {
    key: 'integrations',
    label: '연동',
    to: '/integrations',
    match: ['/integrations', '/settings'],
    items: [
      { to: '/integrations', label: '연동 관리', description: '연동 상태·만료일·테스트', Icon: Cable, keywords: 'integrations github kakao webhook 연동' },
      { to: '/settings', label: '연동 설정', description: '시스템·토큰·Routine 설정', Icon: Settings, keywords: 'settings 설정 token' },
    ],
  },
];

export const ALL_NAV_ITEMS: NavItem[] = NAV.flatMap((s) => s.items);

export function sectionOf(pathname: string): NavSection | undefined {
  if (pathname === '/') return NAV[0];
  return NAV.find((s) => s.match.some((m) => m !== '/' && (pathname === m || pathname.startsWith(`${m}/`))));
}

export function itemOf(pathname: string): NavItem | undefined {
  const exact = ALL_NAV_ITEMS.find((i) => i.to === pathname);
  if (exact) return exact;
  return [...ALL_NAV_ITEMS].sort((a, b) => b.to.length - a.to.length).find((i) => i.to !== '/' && pathname.startsWith(`${i.to}/`));
}
