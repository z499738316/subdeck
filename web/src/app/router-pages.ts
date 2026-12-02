import { lazy } from 'react';

export const LoginPage = lazy(() => import('@/pages/login/login-page'));
export const ResourcesPage = lazy(() => import('@/pages/resources/resources-page'));
export const ResourceEditorRoute = lazy(() => import('@/pages/resources/resource-editor-route'));
export const SubscriptionEditorPage = lazy(
  () => import('@/pages/resources/subscription-editor-page'),
);
export const AggregatesPage = lazy(() => import('@/pages/aggregates/aggregates-page'));
export const ProfileEditorPage = lazy(() => import('@/pages/aggregates/profile-editor-page'));
export const McpAggregationDetailPage = lazy(
  () => import('@/pages/mcp/mcp-aggregation-detail-page'),
);
export const LogsPage = lazy(() => import('@/pages/logs/logs-page'));
export const ServicesPage = lazy(() => import('@/pages/services/services-page'));
export const AiAssistantPage = lazy(() => import('@/pages/ai/ai-assistant-page'));
export const SettingsPage = lazy(() => import('@/pages/settings/settings-page'));
