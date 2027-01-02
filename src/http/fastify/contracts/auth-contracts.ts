/*
 * B1 契约 registry：auth 请求/响应与 ApiError 的唯一 JSON Schema 来源。
 * 运行期路由校验（auth-routes.js）与 scripts/contract/generate.mjs 共用；
 * 纯常量、无副作用，不包含任何密钥/真实地址。
 */
import {
  AUTH_LOGIN_RESPONSE,
  LOGIN_TWO_FACTOR_REQUEST,
  LOGIN_TWO_FACTOR_RESPONSE,
} from './two-factor-contracts.js';

export { AUTH_LOGIN_RESPONSE, LOGIN_TWO_FACTOR_REQUEST, LOGIN_TWO_FACTOR_RESPONSE };

export const EMPTY_QUERY = { type: 'object', properties: {} };

export const FIELD_ERROR = {
  type: 'object',
  required: ['path', 'message'],
  additionalProperties: false,
  properties: {
    path: { type: 'string' },
    message: { type: 'string' },
  },
};

export const API_ERROR = {
  type: 'object',
  required: ['error'],
  additionalProperties: false,
  properties: {
    error: {
      type: 'object',
      required: ['code', 'message', 'fieldErrors', 'requestId'],
      additionalProperties: false,
      properties: {
        code: { type: 'string' },
        message: { type: 'string' },
        fieldErrors: { type: 'array', items: { $ref: '#/components/schemas/FieldError' } },
        requestId: { type: 'string' },
        details: {
          type: 'object',
          additionalProperties: false,
          properties: {
            parameter: { type: 'string' },
            index: { type: 'integer', minimum: 0 },
            length: { type: 'integer', minimum: 1 },
            missing: { type: 'array', items: { type: 'string' } },
            status: {
              type: 'string',
              enum: ['queued', 'running', 'finished', 'failed', 'cancelled'],
            },
            activeRunId: { type: 'string' },
            type: { type: 'string' },
            reasons: { type: 'array', items: { type: 'string' } },
            reason: { type: 'string' },
            nextAllowedAt: { type: 'string' },
            // Phase 4 批 4：角色预算用尽 details 白名单。
            period: { type: 'string', enum: ['day', 'month'] },
            limit: { type: 'integer', minimum: 0 },
            used: { type: 'integer', minimum: 0 },
            resetAt: { type: 'string' },
            tool: { type: 'string' },
            rolledBack: { type: 'boolean' },
            requiresDataLossConfirm: { type: 'boolean' },
            requiresPermissionConfirm: { type: 'boolean' },
            requiresConfirmation: { type: 'boolean' },
            previousVersion: { type: 'string' },
            currentVersion: { type: 'string' },
            fromVersion: { type: 'string' },
            toVersion: { type: 'string' },
            action: { type: 'string', enum: ['install', 'upgrade'] },
          },
        },
      },
    },
  },
};

export const SETUP_REQUEST = {
  type: 'object',
  required: ['username', 'password'],
  additionalProperties: false,
  properties: {
    username: { type: 'string', minLength: 3, maxLength: 32, pattern: '^\\S+$' },
    password: { type: 'string', minLength: 6, maxLength: 128 },
  },
};

export const LOGIN_REQUEST = {
  type: 'object',
  required: ['username', 'password'],
  additionalProperties: false,
  properties: {
    username: { type: 'string', maxLength: 32 },
    password: { type: 'string', maxLength: 128 },
  },
};

export const AUTH_USER_RESPONSE = {
  type: 'object',
  required: ['data'],
  additionalProperties: false,
  properties: {
    data: {
      type: 'object',
      required: ['user'],
      additionalProperties: false,
      properties: {
        user: {
          type: 'object',
          required: ['username'],
          additionalProperties: false,
          properties: { username: { type: 'string' } },
        },
      },
    },
  },
};

export const ME_RESPONSE = {
  type: 'object',
  required: ['data'],
  additionalProperties: false,
  properties: {
    data: {
      type: 'object',
      required: [
        'initialized',
        'authenticated',
        'username',
        'version',
        'icpNumber',
        'policeNumber',
        'csrfToken',
      ],
      additionalProperties: false,
      properties: {
        initialized: { type: 'boolean' },
        authenticated: { type: 'boolean' },
        username: { type: ['string', 'null'] },
        version: { type: 'string' },
        icpNumber: { type: 'string' },
        policeNumber: { type: 'string' },
        csrfToken: { type: 'string' },
      },
    },
  },
};

export const API_SCHEMAS = Object.freeze({
  SetupRequest: SETUP_REQUEST,
  LoginRequest: LOGIN_REQUEST,
  AuthUserResponse: AUTH_USER_RESPONSE,
  AuthLoginResponse: AUTH_LOGIN_RESPONSE,
  LoginTwoFactorRequest: LOGIN_TWO_FACTOR_REQUEST,
  LoginTwoFactorResponse: LOGIN_TWO_FACTOR_RESPONSE,
  MeResponse: ME_RESPONSE,
  ApiError: API_ERROR,
  FieldError: FIELD_ERROR,
});

/**
 * auth 路由契约；errors 只列状态码，OpenAPI 统一引用 ApiError。
 * 成功响应 { status, schema }；204 不产出 content。
 */
export const AUTH_ROUTES = Object.freeze([
  {
    method: 'POST',
    path: '/api/v1/auth/setup',
    operationId: 'authSetup',
    auth: false,
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: '首次初始化管理员账号',
    body: 'SetupRequest',
    success: { status: 201, schema: 'AuthUserResponse' },
    errors: [400, 403, 405, 409, 413, 415, 422, 500],
  },
  {
    method: 'POST',
    path: '/api/v1/auth/login',
    operationId: 'authLogin',
    auth: false,
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: '管理员登录（启用两步验证时返回挑战）',
    body: 'LoginRequest',
    success: { status: 200, schema: 'AuthLoginResponse' },
    errors: [400, 403, 405, 409, 413, 415, 422, 429, 500],
  },
  {
    method: 'POST',
    path: '/api/v1/auth/login/2fa',
    operationId: 'authLoginTwoFactor',
    auth: false,
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: '两步验证登录',
    body: 'LoginTwoFactorRequest',
    success: { status: 200, schema: 'LoginTwoFactorResponse' },
    errors: [400, 401, 403, 405, 409, 413, 415, 422, 429, 500],
  },
  {
    method: 'POST',
    path: '/api/v1/auth/logout',
    operationId: 'authLogout',
    auth: false,
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: '管理员登出（幂等）',
    success: { status: 204, schema: null },
    errors: [400, 403, 405, 413, 415, 500],
  },
  {
    method: 'GET',
    path: '/api/v1/auth/me',
    operationId: 'authMe',
    auth: false,
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: '当前会话与初始化状态',
    success: { status: 200, schema: 'MeResponse' },
    errors: [400, 403, 405, 500],
  },
]);
