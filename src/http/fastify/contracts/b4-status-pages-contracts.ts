/* 3.0-B4 status-pages 管理契约（纯常量）。 */
import {
  B4_STATUS_PAGE_RESPONSE,
  B4_STATUS_PAGE_TOKEN_REVEAL_RESPONSE,
  B4_STATUS_PAGE_UPDATE,
  B4_STATUS_PAGE_VIEW,
} from './b4-common-contracts.js';

const COMMON_ERRORS = [401, 403, 405, 413, 415, 422, 500];
const CURRENT = '/api/v1/status-pages/current';

export const SCHEMAS = {
  B4StatusPageView: B4_STATUS_PAGE_VIEW,
  B4StatusPageResponse: B4_STATUS_PAGE_RESPONSE,
  B4StatusPageUpdate: B4_STATUS_PAGE_UPDATE,
  B4StatusPageTokenRevealResponse: B4_STATUS_PAGE_TOKEN_REVEAL_RESPONSE,
};

export const ROUTES = [
  {
    method: 'GET',
    path: CURRENT,
    operationId: 'statusPagesGet',
    ai: false,
    aiReason: '业务接口：是否开放给 AI 工作台另行评估',
    summary: '读取状态页设置（不含 token）',
    query: 'EmptyQuery',
    success: { status: 200, schema: 'B4StatusPageResponse' },
    errors: COMMON_ERRORS,
  },
  {
    method: 'PUT',
    path: CURRENT,
    operationId: 'statusPagesUpdate',
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: '更新状态页设置（严格布尔）',
    query: 'EmptyQuery',
    body: 'B4StatusPageUpdate',
    success: { status: 200, schema: 'B4StatusPageResponse' },
    errors: [401, 403, 405, 413, 415, 422, 429, 500, 503],
  },
  {
    method: 'POST',
    path: `${CURRENT}/secrets/token/reveal`,
    operationId: 'statusPagesRevealToken',
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: '读取状态页 token 明文（审计 + no-store）',
    query: 'EmptyQuery',
    body: 'EmptyBody',
    success: { status: 200, schema: 'B4StatusPageTokenRevealResponse' },
    errors: [401, 403, 405, 409, 413, 415, 422, 429, 500, 503],
  },
  {
    method: 'POST',
    path: `${CURRENT}/actions/rotate-token`,
    operationId: 'statusPagesRotateToken',
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: '轮换状态页 token（slug 不变）',
    query: 'EmptyQuery',
    body: 'EmptyBody',
    success: { status: 200, schema: 'B4StatusPageResponse' },
    errors: [401, 403, 405, 413, 415, 422, 429, 500, 503],
  },
  {
    method: 'POST',
    path: `${CURRENT}/actions/reset-slug`,
    operationId: 'statusPagesResetSlug',
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: '重置状态页 slug（旧链接立即 404）',
    query: 'EmptyQuery',
    body: 'EmptyBody',
    success: { status: 200, schema: 'B4StatusPageResponse' },
    errors: [401, 403, 405, 413, 415, 422, 429, 500, 503],
  },
];
