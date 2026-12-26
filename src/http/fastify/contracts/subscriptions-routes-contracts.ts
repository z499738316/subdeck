/*
 * B3b subscriptions 路由 registry（纯常量）：与 subscriptions-routes.js 的注册路径/方法
 * 一一对应；OpenAPI 与路由测试共用同一事实源。
 * 首批 AI 能力声明常量在本文件导出，契约条目与路由 config 共用同一份。
 */
import { writeDecl } from './ai-workbench-write-decls.js';

import {
  TOOL_DESCRIPTIONS,
  TOOL_INPUT_SCHEMAS,
} from '../../../modules/ai-workbench/tools/schemas.js';

const READ_ONLY_REASON = '只读业务查询：不含凭据与出站地址，出参经白名单投影后开放';

type AiCapability = {
  tool: string;
  description: string;
  risk: 'read';
  inputSchema: Record<string, unknown>;
};
type AiDeclEntry = { ai: AiCapability; aiReason: string };
export const SUBSCRIPTIONS_AI_DECLS: Record<
  'subscriptionsOverview' | 'subscriptionsGet',
  AiDeclEntry
> = {
  subscriptionsOverview: {
    ai: {
      tool: 'list_subscriptions',
      description: TOOL_DESCRIPTIONS.list_subscriptions,
      risk: 'read',
      inputSchema: TOOL_INPUT_SCHEMAS.list_subscriptions,
    },
    aiReason: READ_ONLY_REASON,
  },
  subscriptionsGet: {
    ai: {
      tool: 'get_subscription',
      description: TOOL_DESCRIPTIONS.get_subscription,
      risk: 'read',
      inputSchema: TOOL_INPUT_SCHEMAS.get_subscription,
    },
    aiReason: READ_ONLY_REASON,
  },
};

export const ROUTES = Object.freeze([
  {
    method: 'GET',
    path: '/api/v1/subscriptions/overview',
    operationId: 'subscriptionsOverview',
    ai: SUBSCRIPTIONS_AI_DECLS.subscriptionsOverview.ai,
    aiReason: SUBSCRIPTIONS_AI_DECLS.subscriptionsOverview.aiReason,
    summary: '订阅引擎总览',
    query: 'EmptyQuery',
    success: { status: 200, schema: 'SubscriptionOverviewResponse' },
    errors: [401, 403, 405, 422, 500],
  },
  {
    method: 'GET',
    path: '/api/v1/subscriptions',
    operationId: 'subscriptionsList',
    ai: false,
    aiReason: '业务接口：是否开放给 AI 工作台另行评估',
    summary: '订阅列表（分页）',
    query: 'SubscriptionListQuery',
    success: { status: 200, schema: 'SubscriptionListResponse' },
    errors: [401, 403, 405, 422, 500, 502, 503],
  },
  {
    method: 'POST',
    path: '/api/v1/subscriptions',
    operationId: 'subscriptionsCreate',
    ai: false,
    aiReason: '业务接口：是否开放给 AI 工作台另行评估',
    summary: '创建订阅',
    query: 'EmptyQuery',
    body: 'SubscriptionCreate',
    success: { status: 201, schema: 'SubscriptionMutationResponse' },
    errors: [400, 401, 403, 405, 409, 413, 415, 422, 500, 502, 503],
  },
  {
    method: 'POST',
    path: '/api/v1/subscriptions/preview',
    operationId: 'subscriptionsPreview',
    ai: false,
    aiReason: '业务接口：是否开放给 AI 工作台另行评估',
    summary: '预览订阅处理结果',
    query: 'EmptyQuery',
    body: 'SubscriptionPreviewRequest',
    success: { status: 200, schema: 'SubscriptionPreviewResponse' },
    errors: [400, 401, 403, 405, 413, 415, 422, 429, 500, 502, 503, 504],
  },
  {
    method: 'GET',
    path: '/api/v1/subscriptions/:id',
    operationId: 'subscriptionsGet',
    ai: SUBSCRIPTIONS_AI_DECLS.subscriptionsGet.ai,
    aiReason: SUBSCRIPTIONS_AI_DECLS.subscriptionsGet.aiReason,
    summary: '订阅详情（含编辑字段，no-store）',
    params: 'SubscriptionIdParams',
    query: 'EmptyQuery',
    success: { status: 200, schema: 'SubscriptionDetailResponse' },
    errors: [401, 403, 404, 405, 422, 500, 502, 503],
  },
  {
    method: 'PUT',
    path: '/api/v1/subscriptions/:id',
    operationId: 'subscriptionsUpdate',
    ai: writeDecl('subscriptionsUpdate').ai,
    aiReason: writeDecl('subscriptionsUpdate').aiReason,
    summary: '局部更新订阅（name 不可改）',
    params: 'SubscriptionIdParams',
    query: 'EmptyQuery',
    body: 'SubscriptionUpdate',
    success: { status: 200, schema: 'SubscriptionMutationResponse' },
    errors: [400, 401, 403, 404, 405, 409, 413, 415, 422, 500, 502, 503],
  },
  {
    method: 'DELETE',
    path: '/api/v1/subscriptions/:id',
    operationId: 'subscriptionsDelete',
    ai: writeDecl('subscriptionsDelete').ai,
    aiReason: writeDecl('subscriptionsDelete').aiReason,
    summary: '删除订阅并清理本地联动数据',
    params: 'SubscriptionIdParams',
    query: 'EmptyQuery',
    success: { status: 204, schema: null },
    errors: [401, 403, 404, 405, 422, 500, 502],
  },
  {
    method: 'PUT',
    path: '/api/v1/subscriptions/:id/enabled',
    operationId: 'subscriptionsSetEnabled',
    ai: writeDecl('subscriptionsSetEnabled').ai,
    aiReason: writeDecl('subscriptionsSetEnabled').aiReason,
    summary: '启用/停用订阅',
    params: 'SubscriptionIdParams',
    query: 'EmptyQuery',
    body: 'SubscriptionEnabledUpdate',
    success: { status: 200, schema: 'SubscriptionMutationResponse' },
    errors: [400, 401, 403, 404, 405, 413, 415, 422, 500, 502, 503],
  },
  {
    method: 'POST',
    path: '/api/v1/subscriptions/:id/actions/create-link',
    operationId: 'subscriptionsCreateLink',
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: '创建/读取订阅独立公开链接',
    params: 'SubscriptionIdParams',
    query: 'EmptyQuery',
    body: 'SubscriptionLinkRequest',
    success: { status: 200, schema: 'SubscriptionLinkResponse' },
    errors: [401, 403, 404, 405, 409, 413, 415, 422, 429, 500, 502, 503],
  },
]);
