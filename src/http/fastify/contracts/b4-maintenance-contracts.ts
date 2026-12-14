/*
 * 3.0-B4 维护窗口管理契约（纯常量）。
 * 范围只含类型、监控 id 数组与分组名；备注仅管理端可见。
 */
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

export const B4_MAINTENANCE_WINDOW_VIEW = {
  type: 'object',
  additionalProperties: false,
  required: [
    'id',
    'title',
    'scopeType',
    'scopeMonitorIds',
    'scopeGroup',
    'scopeLabel',
    'startsAt',
    'endsAt',
    'note',
    'status',
    'createdAt',
    'updatedAt',
  ],
  properties: {
    id: { type: 'integer' },
    title: { type: 'string' },
    ...SCOPE_PROPERTIES,
    scopeLabel: { type: 'string' },
    startsAt: { type: 'string' },
    endsAt: { type: 'string' },
    note: { type: 'string' },
    status: { type: 'string', enum: ['active', 'upcoming', 'ended'] },
    createdAt: { type: 'string' },
    updatedAt: { type: 'string' },
  },
};

export const B4_MAINTENANCE_LIST_RESPONSE = {
  type: 'object',
  additionalProperties: false,
  required: ['data', 'meta'],
  properties: {
    data: {
      type: 'array',
      items: { $ref: '#/components/schemas/B4MaintenanceWindowView' },
    },
    meta: {
      type: 'object',
      additionalProperties: false,
      required: ['active', 'upcoming', 'ended'],
      properties: {
        active: { type: 'integer' },
        upcoming: { type: 'integer' },
        ended: { type: 'integer' },
      },
    },
  },
};

export const B4_MAINTENANCE_RESPONSE = {
  type: 'object',
  additionalProperties: false,
  required: ['data'],
  properties: { data: { $ref: '#/components/schemas/B4MaintenanceWindowView' } },
};

export const B4_MAINTENANCE_CREATE = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'scopeType', 'startsAt', 'endsAt'],
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 80 },
    ...SCOPE_PROPERTIES,
    startsAt: { type: 'string', minLength: 1, maxLength: 40 },
    endsAt: { type: 'string', minLength: 1, maxLength: 40 },
    note: { type: 'string', maxLength: 200 },
  },
};

export const B4_MAINTENANCE_UPDATE = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 80 },
    ...SCOPE_PROPERTIES,
    startsAt: { type: 'string', minLength: 1, maxLength: 40 },
    endsAt: { type: 'string', minLength: 1, maxLength: 40 },
    note: { type: 'string', maxLength: 200 },
  },
};

export const B4_MAINTENANCE_DELETE_QUERY = {
  type: 'object',
  additionalProperties: false,
  required: ['confirmTitle'],
  properties: { confirmTitle: { type: 'string', maxLength: 80 } },
};

/** 提前结束需服务端二次确认：标题必须与窗口完全一致（同删除口径）。 */
export const B4_MAINTENANCE_END_BODY = {
  type: 'object',
  additionalProperties: false,
  required: ['confirmTitle'],
  properties: { confirmTitle: { type: 'string', maxLength: 80 } },
};

const COMMON_ERRORS = [401, 403, 405, 413, 415, 422, 500];
const BASE = '/api/v1/monitor-maintenance-windows';

type RouteContract = {
  method: string;
  path: string;
  operationId: string;
  summary: string;
  query?: string;
  params?: string;
  body?: string;
  success: { status: number; schema?: string | null; contentType?: string };
  errors: number[];
};

export const SCHEMAS = {
  B4MaintenanceWindowView: B4_MAINTENANCE_WINDOW_VIEW,
  B4MaintenanceListResponse: B4_MAINTENANCE_LIST_RESPONSE,
  B4MaintenanceResponse: B4_MAINTENANCE_RESPONSE,
  B4MaintenanceCreate: B4_MAINTENANCE_CREATE,
  B4MaintenanceUpdate: B4_MAINTENANCE_UPDATE,
  B4MaintenanceDeleteQuery: B4_MAINTENANCE_DELETE_QUERY,
  B4MaintenanceEndBody: B4_MAINTENANCE_END_BODY,
  B4MaintenanceIdParams: ID_PARAMS,
};

export const ROUTES: RouteContract[] = [
  {
    method: 'GET',
    path: BASE,
    operationId: 'maintenanceList',
    summary: '维护窗口列表',
    query: 'EmptyQuery',
    success: { status: 200, schema: 'B4MaintenanceListResponse' },
    errors: COMMON_ERRORS,
  },
  {
    method: 'POST',
    path: BASE,
    operationId: 'maintenanceCreate',
    summary: '创建维护窗口',
    query: 'EmptyQuery',
    body: 'B4MaintenanceCreate',
    success: { status: 201, schema: 'B4MaintenanceResponse' },
    errors: [401, 403, 405, 413, 415, 422, 429, 500],
  },
  {
    method: 'PUT',
    path: `${BASE}/:id`,
    operationId: 'maintenanceUpdate',
    summary: '编辑维护窗口',
    query: 'EmptyQuery',
    params: 'B4MaintenanceIdParams',
    body: 'B4MaintenanceUpdate',
    success: { status: 200, schema: 'B4MaintenanceResponse' },
    errors: [401, 403, 405, 409, 413, 415, 422, 429, 500],
  },
  {
    method: 'POST',
    path: `${BASE}/:id/actions/end`,
    operationId: 'maintenanceEnd',
    summary: '提前结束维护窗口（confirmTitle）',
    query: 'EmptyQuery',
    params: 'B4MaintenanceIdParams',
    body: 'B4MaintenanceEndBody',
    success: { status: 200, schema: 'B4MaintenanceResponse' },
    errors: [401, 403, 405, 409, 413, 415, 422, 429, 500],
  },
  {
    method: 'DELETE',
    path: `${BASE}/:id`,
    operationId: 'maintenanceDelete',
    summary: '删除维护窗口（confirmTitle）',
    query: 'B4MaintenanceDeleteQuery',
    params: 'B4MaintenanceIdParams',
    success: { status: 204, schema: null },
    errors: [401, 403, 405, 413, 415, 422, 429, 500],
  },
];
