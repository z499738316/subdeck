/*
 * 3.0 契约汇总（B3a）：API_SCHEMAS 与 API_ROUTES 是运行期 schema 与
 * OpenAPI/TS 生成器的唯一来源。纯常量，不 import Fastify/db/service/环境。
 */
import {
  API_ERROR,
  AUTH_ROUTES,
  EMPTY_QUERY,
  AUTH_USER_RESPONSE,
  FIELD_ERROR,
  LOGIN_REQUEST,
  ME_RESPONSE,
  SETUP_REQUEST,
} from './auth-contracts.js';
import { PAGINATION, PUBLIC_BASE_VIEW } from './common-contracts.js';
import {
  AI_KEY_REVEAL_RESPONSE,
  AI_TEST_RESPONSE,
  PASSWORD_UPDATE_REQUEST,
  PASSWORD_UPDATE_RESPONSE,
  PRICING_PREVIEW_REQUEST,
  PRICING_PREVIEW_RESPONSE,
  SETTINGS_RESPONSE,
  SETTINGS_UPDATE,
  SETTINGS_VIEW,
} from './settings-contracts.js';
import {
  EMPTY_BODY,
  HOLIDAY_CALENDAR,
  HOLIDAY_CALENDAR_RESPONSE,
  HOLIDAY_REFRESH_REQUEST,
  HOLIDAY_REFRESH_RESPONSE,
  HOLIDAY_REMOTE,
  HOLIDAY_SAVE_REQUEST,
  HOLIDAY_SOURCE_REQUEST,
  HOLIDAY_SOURCE_RESPONSE,
} from './holiday-contracts.js';
import {
  ACCESS_LOGS_RESPONSE,
  ACCESS_LOG_QUERY,
  AUDIT_LOGS_RESPONSE,
  AUDIT_LOG_QUERY,
  TRAFFIC_QUERY,
} from './logs-contracts.js';
import { TRAFFIC_RESPONSE, TRAFFIC_STATS } from './traffic-contracts.js';
import { SCHEMAS as RESOURCES_SCHEMAS, ROUTES as RESOURCES_ROUTES } from './resources-contracts.js';
import {
  SCHEMAS as AGGREGATES_SCHEMAS,
  ROUTES as AGGREGATES_ROUTES,
} from './aggregates-contracts.js';
import {
  SCHEMAS as SUBSCRIPTIONS_SCHEMAS,
  ROUTES as SUBSCRIPTIONS_ROUTES,
} from './subscriptions-contracts.js';
import {
  SCHEMAS as NOTIFICATIONS_SCHEMAS,
  ROUTES as NOTIFICATIONS_ROUTES,
} from './notifications-contracts.js';
import { SCHEMAS as B3C_SCHEMAS, ROUTES as B3C_ROUTES } from './b3c-contracts.js';
import { SCHEMAS as B4_HOSTS_SCHEMAS } from './b4-hosts-contracts.js';
import { ROUTES as B4_HOSTS_ROUTES } from './b4-hosts-routes-contracts.js';
import {
  SCHEMAS as B4_MONITORS_SCHEMAS,
  ROUTES as B4_MONITORS_ROUTES,
} from './b4-monitors-contracts.js';
import {
  SCHEMAS as B4_STATUS_PAGES_SCHEMAS,
  ROUTES as B4_STATUS_PAGES_ROUTES,
} from './b4-status-pages-contracts.js';
import {
  SCHEMAS as B5A_AI_CHAT_SCHEMAS,
  ROUTES as B5A_AI_CHAT_ROUTES,
} from './b5a-ai-chat-contracts.js';
import { SCHEMAS as B5B_MCP_SCHEMAS, ROUTES as B5B_MCP_ROUTES } from './b5b-mcp-contracts.js';

export const API_SCHEMAS = Object.freeze({
  ...RESOURCES_SCHEMAS,
  ...AGGREGATES_SCHEMAS,
  ...SUBSCRIPTIONS_SCHEMAS,
  ...NOTIFICATIONS_SCHEMAS,
  ...B3C_SCHEMAS,
  ...B4_HOSTS_SCHEMAS,
  ...B4_MONITORS_SCHEMAS,
  ...B4_STATUS_PAGES_SCHEMAS,
  ...B5A_AI_CHAT_SCHEMAS,
  ...B5B_MCP_SCHEMAS,
  SetupRequest: SETUP_REQUEST,
  LoginRequest: LOGIN_REQUEST,
  AuthUserResponse: AUTH_USER_RESPONSE,
  MeResponse: ME_RESPONSE,
  ApiError: API_ERROR,
  FieldError: FIELD_ERROR,
  Pagination: PAGINATION,
  PublicBaseView: PUBLIC_BASE_VIEW,
  SettingsView: SETTINGS_VIEW,
  SettingsUpdate: SETTINGS_UPDATE,
  SettingsResponse: SETTINGS_RESPONSE,
  AiKeyRevealResponse: AI_KEY_REVEAL_RESPONSE,
  PasswordUpdateRequest: PASSWORD_UPDATE_REQUEST,
  PasswordUpdateResponse: PASSWORD_UPDATE_RESPONSE,
  AiTestResponse: AI_TEST_RESPONSE,
  PricingPreviewRequest: PRICING_PREVIEW_REQUEST,
  PricingPreviewResponse: PRICING_PREVIEW_RESPONSE,
  HolidayCalendar: HOLIDAY_CALENDAR,
  HolidayRemote: HOLIDAY_REMOTE,
  HolidayCalendarResponse: HOLIDAY_CALENDAR_RESPONSE,
  HolidaySaveRequest: HOLIDAY_SAVE_REQUEST,
  HolidayRefreshRequest: HOLIDAY_REFRESH_REQUEST,
  HolidayRefreshResponse: HOLIDAY_REFRESH_RESPONSE,
  HolidaySourceRequest: HOLIDAY_SOURCE_REQUEST,
  HolidaySourceResponse: HOLIDAY_SOURCE_RESPONSE,
  AccessLogQuery: ACCESS_LOG_QUERY,
  AuditLogQuery: AUDIT_LOG_QUERY,
  TrafficQuery: TRAFFIC_QUERY,
  AccessLogsResponse: ACCESS_LOGS_RESPONSE,
  AuditLogsResponse: AUDIT_LOGS_RESPONSE,
  TrafficStats: TRAFFIC_STATS,
  TrafficResponse: TRAFFIC_RESPONSE,
  EmptyQuery: EMPTY_QUERY,
  EmptyBody: EMPTY_BODY,
});

const AUTH_ROUTE_QUERY = 'EmptyQuery';

export const B3A_ROUTES = Object.freeze([
  ...AUTH_ROUTES.map((route) => ({ ...route, query: AUTH_ROUTE_QUERY })),
  {
    method: 'GET',
    path: '/api/v1/settings',
    operationId: 'settingsGet',
    summary: '读取系统设置与公开地址',
    query: 'EmptyQuery',
    success: { status: 200, schema: 'SettingsResponse' },
    errors: [401, 403, 405, 422, 500],
  },
  {
    method: 'PUT',
    path: '/api/v1/settings',
    operationId: 'settingsUpdate',
    summary: '更新系统设置（整单校验）',
    query: 'EmptyQuery',
    body: 'SettingsUpdate',
    success: { status: 200, schema: 'SettingsResponse' },
    errors: [400, 401, 403, 405, 413, 415, 422, 500],
  },
  {
    method: 'POST',
    path: '/api/v1/settings/secrets/ai-key/reveal',
    operationId: 'settingsRevealAiKey',
    summary: '读取 AI Key 明文（审计 + no-store）',
    query: 'EmptyQuery',
    body: 'EmptyBody',
    success: { status: 200, schema: 'AiKeyRevealResponse' },
    errors: [401, 403, 405, 413, 415, 422, 500],
  },
  {
    method: 'PUT',
    path: '/api/v1/settings/password',
    operationId: 'settingsUpdatePassword',
    summary: '修改管理员账号或密码',
    query: 'EmptyQuery',
    body: 'PasswordUpdateRequest',
    success: { status: 200, schema: 'PasswordUpdateResponse' },
    errors: [400, 401, 403, 405, 413, 415, 422, 429, 500],
  },
  {
    method: 'POST',
    path: '/api/v1/settings/ai/test',
    operationId: 'settingsTestAi',
    summary: '测试已保存的 AI 连接',
    query: 'EmptyQuery',
    body: 'EmptyBody',
    success: { status: 200, schema: 'AiTestResponse' },
    errors: [400, 401, 403, 405, 413, 415, 422, 429, 500, 502, 504],
  },
  {
    method: 'POST',
    path: '/api/v1/ai/pricing/preview',
    operationId: 'aiPricingPreview',
    summary: '计费表达式试算',
    query: 'EmptyQuery',
    body: 'PricingPreviewRequest',
    success: { status: 200, schema: 'PricingPreviewResponse' },
    errors: [400, 401, 403, 405, 413, 415, 422, 500],
  },
  {
    method: 'GET',
    path: '/api/v1/settings/ai-holidays',
    operationId: 'holidaysGet',
    summary: '读取节假日日历',
    query: 'EmptyQuery',
    success: { status: 200, schema: 'HolidayCalendarResponse' },
    errors: [401, 403, 405, 422, 500],
  },
  {
    method: 'PUT',
    path: '/api/v1/settings/ai-holidays',
    operationId: 'holidaysSave',
    summary: '保存节假日覆盖',
    query: 'EmptyQuery',
    body: 'HolidaySaveRequest',
    success: { status: 200, schema: 'HolidayCalendarResponse' },
    errors: [400, 401, 403, 405, 413, 415, 422, 500],
  },
  {
    method: 'POST',
    path: '/api/v1/settings/ai-holidays/reset',
    operationId: 'holidaysReset',
    summary: '重置节假日覆盖',
    query: 'EmptyQuery',
    body: 'EmptyBody',
    success: { status: 200, schema: 'HolidayCalendarResponse' },
    errors: [401, 403, 405, 413, 415, 422, 500],
  },
  {
    method: 'POST',
    path: '/api/v1/settings/ai-holidays/refresh',
    operationId: 'holidaysRefresh',
    summary: '手动刷新远程节假日',
    query: 'EmptyQuery',
    body: 'HolidayRefreshRequest',
    success: { status: 200, schema: 'HolidayRefreshResponse' },
    errors: [400, 401, 403, 405, 409, 413, 415, 422, 429, 500],
  },
  {
    method: 'PUT',
    path: '/api/v1/settings/ai-holidays/source',
    operationId: 'holidaysSource',
    summary: '更新节假日远程源配置',
    query: 'EmptyQuery',
    body: 'HolidaySourceRequest',
    success: { status: 200, schema: 'HolidaySourceResponse' },
    errors: [400, 401, 403, 405, 413, 415, 422, 500],
  },
  {
    method: 'DELETE',
    path: '/api/v1/settings/ai-holidays/cache',
    operationId: 'holidaysClearCache',
    summary: '清空节假日远程缓存（幂等）',
    query: 'EmptyQuery',
    success: { status: 204, schema: null },
    errors: [401, 403, 405, 422, 500],
  },
  {
    method: 'GET',
    path: '/api/v1/logs/access',
    operationId: 'logsAccess',
    summary: '访问日志查询',
    query: 'AccessLogQuery',
    success: { status: 200, schema: 'AccessLogsResponse' },
    errors: [401, 403, 405, 422, 500],
  },
  {
    method: 'GET',
    path: '/api/v1/logs/audit',
    operationId: 'logsAudit',
    summary: '操作日志查询',
    query: 'AuditLogQuery',
    success: { status: 200, schema: 'AuditLogsResponse' },
    errors: [401, 403, 405, 422, 500],
  },
  {
    method: 'GET',
    path: '/api/v1/stats/traffic',
    operationId: 'statsTraffic',
    summary: '流量统计',
    query: 'TrafficQuery',
    success: { status: 200, schema: 'TrafficResponse' },
    errors: [401, 403, 405, 422, 500],
  },
]);

export const API_ROUTES = Object.freeze([
  ...B3A_ROUTES,
  ...RESOURCES_ROUTES,
  ...AGGREGATES_ROUTES,
  ...SUBSCRIPTIONS_ROUTES,
  ...NOTIFICATIONS_ROUTES,
  ...B3C_ROUTES,
  ...B4_HOSTS_ROUTES,
  ...B4_MONITORS_ROUTES,
  ...B4_STATUS_PAGES_ROUTES,

  ...B5A_AI_CHAT_ROUTES,
  ...B5B_MCP_ROUTES,
]);
