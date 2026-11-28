import { lazy, Suspense, type ReactNode } from 'react';
import { createHashRouter, Navigate } from 'react-router-dom';
import { AuthGate } from './root-layout';
import { ErrorBoundaryPage } from './error-boundary';
import { RouteFallback } from './route-fallback';

const LoginPage = lazy(() => import('@/pages/login/login-page'));
const ResourcesPage = lazy(() => import('@/pages/resources/resources-page'));
const ResourceEditorRoute = lazy(() => import('@/pages/resources/resource-editor-route'));
const SubscriptionEditorPage = lazy(() => import('@/pages/resources/subscription-editor-page'));
const AggregatesPage = lazy(() => import('@/pages/aggregates/aggregates-page'));
const ProfileEditorPage = lazy(() => import('@/pages/aggregates/profile-editor-page'));
const McpAggregationDetailPage = lazy(() => import('@/pages/mcp/mcp-aggregation-detail-page'));
const LogsPage = lazy(() => import('@/pages/logs/logs-page'));
const ServicesPage = lazy(() => import('@/pages/services/services-page'));
const AiAssistantPage = lazy(() => import('@/pages/ai/ai-assistant-page'));
const SettingsPage = lazy(() => import('@/pages/settings/settings-page'));

function page(node: ReactNode): ReactNode {
  return <Suspense fallback={<RouteFallback />}>{node}</Suspense>;
}

export const router = createHashRouter([
  {
    path: '/login',
    element: page(<LoginPage />),
    errorElement: <ErrorBoundaryPage />,
  },
  {
    path: '/',
    element: <AuthGate />,
    errorElement: <ErrorBoundaryPage />,
    children: [
      { index: true, element: page(<ResourcesPage />) },
      { path: 'rules', element: page(<ResourcesPage />) },
      { path: 'rules/:ruleType', element: page(<ResourcesPage />) },
      { path: 'tvbox', element: page(<ResourcesPage />) },
      { path: 'booksources', element: page(<ResourcesPage />) },
      { path: 'opml', element: page(<ResourcesPage />) },
      { path: 'ai-models', element: page(<ResourcesPage />) },
      { path: 'subscriptions', element: page(<ResourcesPage />) },
      { path: 'subscriptions/new', element: page(<SubscriptionEditorPage />) },
      { path: 'subscriptions/:name', element: page(<SubscriptionEditorPage />) },
      { path: 'generic', element: page(<ResourcesPage />) },
      { path: 'mcp', element: page(<ResourcesPage />) },
      { path: 'r/:id', element: page(<ResourceEditorRoute />) },
      { path: 'aggregates', element: page(<AggregatesPage />) },
      { path: 'aggregates/mcp/:id', element: page(<McpAggregationDetailPage />) },
      { path: 'profile/:id', element: page(<ProfileEditorPage />) },
      { path: 'ai', element: page(<AiAssistantPage />) },
      { path: 'services', element: page(<ServicesPage />) },
      { path: 'services/family', element: page(<ServicesPage />) },
      { path: 'services/clients', element: page(<ServicesPage />) },
      { path: 'logs', element: page(<LogsPage />) },
      { path: 'stats', element: page(<LogsPage />) },
      { path: 'settings', element: page(<SettingsPage />) },
    ],
  },
  {
    path: '*',
    element: <Navigate to="/" replace />,
  },
]);
