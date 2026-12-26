/*
 * 3.0-B4 状态页事件管理契约（纯常量）。
 * 事件全部公开；标题/说明会出现在公开页，管理端写入前提示。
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
export const STATUS_EVENTS_AI_DECLS: Record<'statusEventsList', AiDeclEntry> = {
  statusEventsList: {
    ai: {
      tool: 'list_status_events',
      description: TOOL_DESCRIPTIONS.list_status_events,
      risk: 'read',
      inputSchema: TOOL_INPUT_SCHEMAS.list_status_events,
    },
    aiReason: READ_ONLY_REASON,
  },
};

const ID_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: { id: { type: 'string', pattern: '^[1-9][0-9]{0,11}$' } },
};

const SCOPE_PROPERTIES = {
  scopeType: { type: 'string', enum: ['all', 'monitors', 'group'] },
  scopeMonitorIds: {
    type: 'array',
    items: { type: 'integer', minimum: 1 },
    maxItems: 50,
  },
  scopeGroup: { type: 'string', maxLength: 20 },
};

export const B4_STATUS_EVENT_UPDATE = {
  type: 'object',
  additionalProperties: false,
  required: ['status', 'statusLabel', 'note', 'createdAt'],
  properties: {
    status: { type: 'string', enum: ['investigating', 'identified', 'monitoring', 'resolved'] },
    statusLabel: { type: 'string' },
    note: { type: 'string' },
    createdAt: { type: 'string' },
  },
};

export const B4_STATUS_EVENT_VIEW = {
  type: 'object',
  additionalProperties: false,
  required: [
    'id',
    'title',
    'status',
    'statusLabel',
    'scopeType',
    'scopeMonitorIds',
    'scopeGroup',
    'scopeLabel',
    'createdAt',
    'updatedAt',
    'resolvedAt',
    'updates',
    'updateCount',
    'latestNote',
    'latestAt',
  ],
  properties: {
    id: { type: 'integer' },
    title: { type: 'string' },
    status: { type: 'string', enum: ['investigating', 'identified', 'monitoring', 'resolved'] },
    statusLabel: { type: 'string' },
    ...SCOPE_PROPERTIES,
    scopeLabel: { type: 'string' },
    createdAt: { type: 'string' },
    updatedAt: { type: 'string' },
    resolvedAt: { type: ['string', 'null'] },
    updates: { type: 'array', items: { $ref: '#/components/schemas/B4StatusEventUpdate' } },
    updateCount: { type: 'integer' },
    latestNote: { type: 'string' },
    latestAt: { type: 'string' },
  },
};

export const B4_STATUS_EVENT_LIST_RESPONSE = {
  type: 'object',
  additionalProperties: false,
  required: ['data', 'pagination', 'meta'],
  properties: {
    data: { type: 'array', items: { $ref: '#/components/schemas/B4StatusEventView' } },
    pagination: { $ref: '#/components/schemas/Pagination' },
    meta: {
      type: 'object',
      additionalProperties: false,
      required: ['active', 'resolved'],
      properties: { active: { type: 'integer' }, resolved: { type: 'integer' } },
    },
  },
};

export const B4_STATUS_EVENT_RESPONSE = {
  type: 'object',
  additionalProperties: false,
  required: ['data'],
  properties: { data: { $ref: '#/components/schemas/B4StatusEventView' } },
};

export const B4_STATUS_EVENT_CREATE = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'scopeType'],
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 80 },
    ...SCOPE_PROPERTIES,
    note: { type: 'string', maxLength: 500 },
  },
};

export const B4_STATUS_EVENT_UPDATE_BODY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 80 },
    ...SCOPE_PROPERTIES,
  },
};

export const B4_STATUS_EVENT_PROGRESS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: { type: 'string', enum: ['investigating', 'identified', 'monitoring', 'resolved'] },
    note: { type: 'string', maxLength: 500 },
  },
};

export const B4_STATUS_EVENT_DELETE_QUERY = {
  type: 'object',
  additionalProperties: false,
  required: ['confirmTitle'],
  properties: { confirmTitle: { type: 'string', maxLength: 80 } },
};

const COMMON_ERRORS = [401, 403, 405, 413, 415, 422, 500];
const BASE = '/api/v1/status-page-events';

export const SCHEMAS = {
  B4StatusEventUpdate: B4_STATUS_EVENT_UPDATE,
  B4StatusEventView: B4_STATUS_EVENT_VIEW,
  B4StatusEventListResponse: B4_STATUS_EVENT_LIST_RESPONSE,
  B4StatusEventResponse: B4_STATUS_EVENT_RESPONSE,
  B4StatusEventCreate: B4_STATUS_EVENT_CREATE,
  B4StatusEventUpdateBody: B4_STATUS_EVENT_UPDATE_BODY,
  B4StatusEventProgress: B4_STATUS_EVENT_PROGRESS,
  B4StatusEventDeleteQuery: B4_STATUS_EVENT_DELETE_QUERY,
  B4StatusEventIdParams: ID_PARAMS,
};

export const ROUTES = [
  {
    method: 'GET',
    path: BASE,
    operationId: 'statusEventsList',
    ai: STATUS_EVENTS_AI_DECLS.statusEventsList.ai,
    aiReason: STATUS_EVENTS_AI_DECLS.statusEventsList.aiReason,
    summary: '状态页事件列表（分页）',
    query: 'B4MonitorPaginationQuery',
    success: { status: 200, schema: 'B4StatusEventListResponse' },
    errors: COMMON_ERRORS,
  },
  {
    method: 'POST',
    path: BASE,
    operationId: 'statusEventsCreate',
    ai: writeDecl('statusEventsCreate').ai,
    aiReason: writeDecl('statusEventsCreate').aiReason,
    summary: '创建状态页事件',
    query: 'EmptyQuery',
    body: 'B4StatusEventCreate',
    success: { status: 201, schema: 'B4StatusEventResponse' },
    errors: [401, 403, 405, 413, 415, 422, 429, 500],
  },
  {
    method: 'GET',
    path: `${BASE}/:id`,
    operationId: 'statusEventsGet',
    ai: false,
    aiReason: '业务接口：是否开放给 AI 工作台另行评估',
    summary: '状态页事件详情（时间线）',
    query: 'EmptyQuery',
    params: 'B4StatusEventIdParams',
    success: { status: 200, schema: 'B4StatusEventResponse' },
    errors: COMMON_ERRORS,
  },
  {
    method: 'PUT',
    path: `${BASE}/:id`,
    operationId: 'statusEventsUpdate',
    ai: false,
    aiReason: '业务接口：是否开放给 AI 工作台另行评估',
    summary: '编辑未恢复事件标题/范围',
    query: 'EmptyQuery',
    params: 'B4StatusEventIdParams',
    body: 'B4StatusEventUpdateBody',
    success: { status: 200, schema: 'B4StatusEventResponse' },
    errors: [401, 403, 405, 409, 413, 415, 422, 429, 500],
  },
  {
    method: 'POST',
    path: `${BASE}/:id/actions/progress`,
    operationId: 'statusEventsProgress',
    ai: false,
    aiReason: '业务接口：是否开放给 AI 工作台另行评估',
    summary: '推进事件状态或追加说明',
    query: 'EmptyQuery',
    params: 'B4StatusEventIdParams',
    body: 'B4StatusEventProgress',
    success: { status: 200, schema: 'B4StatusEventResponse' },
    errors: [401, 403, 405, 409, 413, 415, 422, 429, 500],
  },
  {
    method: 'DELETE',
    path: `${BASE}/:id`,
    operationId: 'statusEventsDelete',
    ai: false,
    aiReason: '业务接口：是否开放给 AI 工作台另行评估',
    summary: '删除状态页事件（confirmTitle）',
    query: 'B4StatusEventDeleteQuery',
    params: 'B4StatusEventIdParams',
    success: { status: 204, schema: null },
    errors: [401, 403, 405, 413, 415, 422, 429, 500],
  },
];
