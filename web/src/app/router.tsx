import { Suspense, type ReactNode } from 'react';
import { createHashRouter, Navigate } from 'react-router-dom';
import { AuthGate } from './root-layout';
import { ErrorBoundaryPage } from './error-boundary';
import { RouteFallback } from './route-fallback';
import {
  AggregatesPage,
  AiAssistantPage,
  LoginPage,
  LogsPage,
  McpAggregationDetailPage,
  ProfileEditorPage,
  ResourceEditorRoute,
  ResourcesPage,
  MonitorPage,
  SettingsPage,
  PluginsPage,
  PluginPage,
  SubscriptionEditorPage,
} from './router-pages';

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
      { path: 'subscriptions/:id', element: page(<SubscriptionEditorPage />) },
      { path: 'generic', element: page(<ResourcesPage />) },
      { path: 'mcp', element: page(<ResourcesPage />) },
      { path: 'r/:id', element: page(<ResourceEditorRoute />) },
      { path: 'aggregates', element: page(<AggregatesPage />) },
      { path: 'aggregates/mcp/:id', element: page(<McpAggregationDetailPage />) },
      { path: 'profile/:id', element: page(<ProfileEditorPage />) },
      { path: 'ai', element: page(<AiAssistantPage />) },
      { path: 'monitor', element: page(<MonitorPage />) },
      { path: 'monitor/hosts', element: page(<MonitorPage />) },
      { path: 'monitor/services', element: page(<MonitorPage />) },
      { path: 'logs', element: page(<LogsPage />) },
      { path: 'stats', element: page(<LogsPage />) },
      { path: 'settings', element: page(<SettingsPage />) },
      { path: 'plugins', element: page(<PluginsPage />) },
      { path: 'plugins/:pluginId', element: page(<PluginPage />) },
    ],
  },
  {
    path: '*',
    element: <Navigate to="/" replace />,
  },
]);
