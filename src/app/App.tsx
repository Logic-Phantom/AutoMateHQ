import { lazy } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router';
import { AppLayout } from '@/components/layout/AppLayout';
import { Loading } from '@/components/ui';
import { useSession } from './session';
import { LoginPage } from '@/pages/LoginPage';
import { OverviewPage } from '@/pages/OverviewPage';

// 개요·로그인 외 화면은 처음 방문할 때 불러온다(초기 번들 축소)
const ProjectsPage = lazy(() => import('@/pages/ProjectsPage').then((m) => ({ default: m.ProjectsPage })));
const ProjectDetailPage = lazy(() => import('@/pages/ProjectDetailPage').then((m) => ({ default: m.ProjectDetailPage })));
const RunsPage = lazy(() => import('@/pages/RunsPage').then((m) => ({ default: m.RunsPage })));
const IncidentsPage = lazy(() => import('@/pages/IncidentsPage').then((m) => ({ default: m.IncidentsPage })));
const MaintenancePage = lazy(() => import('@/pages/MaintenancePage').then((m) => ({ default: m.MaintenancePage })));
const PublicationsPage = lazy(() => import('@/pages/PublicationsPage').then((m) => ({ default: m.PublicationsPage })));
const UsagePage = lazy(() => import('@/pages/UsagePage').then((m) => ({ default: m.UsagePage })));
const NotificationsPage = lazy(() => import('@/pages/NotificationsPage').then((m) => ({ default: m.NotificationsPage })));
const SettingsPage = lazy(() => import('@/pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const ReportPage = lazy(() => import('@/pages/ReportPage').then((m) => ({ default: m.ReportPage })));
const NotFoundPage = lazy(() => import('@/pages/NotFoundPage').then((m) => ({ default: m.NotFoundPage })));
const AnomaliesPage = lazy(() => import('@/pages/AnomaliesPage').then((m) => ({ default: m.AnomaliesPage })));
const AnomalyDetailPage = lazy(() => import('@/pages/AnomalyDetailPage').then((m) => ({ default: m.AnomalyDetailPage })));
const IncidentDetailPage = lazy(() => import('@/pages/IncidentDetailPage').then((m) => ({ default: m.IncidentDetailPage })));
const RunbooksPage = lazy(() => import('@/pages/RunbooksPage').then((m) => ({ default: m.RunbooksPage })));
const IntegrationsPage = lazy(() => import('@/pages/IntegrationsPage').then((m) => ({ default: m.IntegrationsPage })));
const AgentPage = lazy(() => import('@/pages/AgentPage').then((m) => ({ default: m.AgentPage })));
const AgentTaskPage = lazy(() => import('@/pages/AgentTaskPage').then((m) => ({ default: m.AgentTaskPage })));
const AgentMemoryPage = lazy(() => import('@/pages/AgentMemoryPage').then((m) => ({ default: m.AgentMemoryPage })));
const AgentSkillsPage = lazy(() => import('@/pages/AgentSkillsPage').then((m) => ({ default: m.AgentSkillsPage })));

export function App() {
  const { session } = useSession();
  if (!session) return <Loading label="세션 확인 중…" />;
  if (!session.authenticated) return <LoginPage />;
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<AppLayout />}>
          <Route index element={<OverviewPage />} />
          <Route path="agent" element={<AgentPage />} />
          <Route path="agent/tasks/:id" element={<AgentTaskPage />} />
          <Route path="agent/memory" element={<AgentMemoryPage />} />
          <Route path="agent/skills" element={<AgentSkillsPage />} />
          <Route path="projects" element={<ProjectsPage />} />
          <Route path="projects/:id" element={<ProjectDetailPage />} />
          <Route path="runs" element={<RunsPage />} />
          <Route path="incidents" element={<IncidentsPage />} />
          <Route path="incidents/:id" element={<IncidentDetailPage />} />
          <Route path="anomalies" element={<AnomaliesPage />} />
          <Route path="anomalies/:id" element={<AnomalyDetailPage />} />
          <Route path="runbooks" element={<RunbooksPage />} />
          <Route path="integrations" element={<IntegrationsPage />} />
          <Route path="maintenance" element={<MaintenancePage />} />
          <Route path="publications" element={<PublicationsPage />} />
          <Route path="usage" element={<UsagePage />} />
          <Route path="notifications" element={<NotificationsPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="reports/:date" element={<ReportPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
