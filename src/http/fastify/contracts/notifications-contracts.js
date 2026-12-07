/*
 * B3b notifications 契约 registry：请求/响应 JSON Schema 与路由表。
 * 纯常量，不 import Fastify/db/service/环境；OpenAPI 与运行期校验同源。
 */
const TYPES = ['feishu', 'pushplus', 'webhook', 'ntfy', 'bark', 'gotify', 'email'];
const EVENTS = [
  'source_sync_failed',
  'subscription_threshold',
  'book_source_check_failed',
  'ai_gateway_error_burst',
  'tvbox_check_failed',
  'mcp_check_failed',
  'mcp_tools_changed',
  'ai_budget_alert',
  'service_down',
  'service_recovered',
];
const BARK_LEVELS = ['active', 'timeSensitive', 'passive'];

const str = (extra = {}) => ({ type: 'string', ...extra });
const int = (extra = {}) => ({ type: 'integer', ...extra });
const bool = (extra = {}) => ({ type: 'boolean', ...extra });
const arr = (items, extra = {}) => ({ type: 'array', items, ...extra });
const obj = (properties, required = []) => ({
  type: 'object',
  additionalProperties: false,
  ...(required.length ? { required } : {}),
  properties,
});
const dataOf = (data) => obj({ data }, ['data']);

const EMPTY_QUERY = obj({});
const EMPTY_BODY = obj({});
const ID_PARAMS = obj({ id: str({ pattern: '^[1-9][0-9]{0,11}$' }) }, ['id']);

const CHANNEL_FIELDS = {
  name: str({ minLength: 1, maxLength: 64 }),
  type: str({ enum: TYPES }),
  enabled: bool(),
  events: arr(str({ enum: EVENTS }), { maxItems: 10 }),
  url: str({ maxLength: 2048 }),
  token: str({ maxLength: 512 }),
  headerName: str({ maxLength: 100 }),
  headerValue: str({ maxLength: 512 }),
  signingSecret: str({ maxLength: 256 }),
  topic: str({ maxLength: 64 }),
  priority: int({ minimum: 0, maximum: 10 }),
  tags: arr(str({ maxLength: 32 }), { maxItems: 10 }),
  key: str({ maxLength: 256 }),
  group: str({ maxLength: 64 }),
  sound: str({ maxLength: 64 }),
  level: str({ enum: BARK_LEVELS }),
  host: str({ maxLength: 255 }),
  port: int({ minimum: 1, maximum: 65535 }),
  secure: bool(),
  allowInsecureAuth: bool(),
  username: str({ maxLength: 256 }),
  password: str({ maxLength: 512 }),
  from: str({ maxLength: 254 }),
  to: arr(str({ maxLength: 254 }), { maxItems: 10 }),
};

const CHANNEL_CREATE = obj(CHANNEL_FIELDS, ['name', 'type']);
const CHANNEL_UPDATE = obj({
  ...CHANNEL_FIELDS,
  clearUrl: bool(),
  clearToken: bool(),
  clearHeaderValue: bool(),
  clearSigningSecret: bool(),
  clearKey: bool(),
  clearPassword: bool(),
});
const CHANNEL_DRAFT = obj({ ...CHANNEL_FIELDS, id: int({ minimum: 1 }) });
const CHANNEL_ENABLED = obj({ enabled: bool() }, ['enabled']);

const CHANNEL_META = obj({
  headerName: str(),
  hasSigningSecret: bool(),
  hasHeaderValue: bool(),
  priority: int(),
  tags: arr(str()),
  group: str(),
  sound: str(),
  level: str(),
  host: str(),
  port: int(),
  secure: bool(),
  allowInsecureAuth: bool(),
  username: str(),
  from: str(),
  to: arr(str()),
});
const CHANNEL_VIEW = obj(
  {
    id: int(),
    name: str(),
    type: str(),
    typeLabel: str(),
    legacy: bool(),
    sendable: bool(),
    enabled: bool(),
    events: arr(str({ enum: [...EVENTS, 'test'] })),
    configAvailable: bool(),
    maskedTarget: str(),
    hasSecret: bool(),
    meta: CHANNEL_META,
    lastTestAt: str(),
    createdAt: str(),
    updatedAt: str(),
  },
  [
    'id',
    'name',
    'type',
    'typeLabel',
    'legacy',
    'sendable',
    'enabled',
    'events',
    'configAvailable',
    'maskedTarget',
    'hasSecret',
    'meta',
    'lastTestAt',
    'createdAt',
    'updatedAt',
  ],
);

const TEST_RESULT = obj(
  {
    ok: bool(),
    kind: str(),
    status: int(),
    message: str(),
    errorKind: str(),
    durationMs: int(),
    deliveryId: int(),
  },
  ['ok', 'kind', 'status', 'message', 'errorKind', 'durationMs', 'deliveryId'],
);

const DELIVERY_VIEW = obj(
  {
    id: int(),
    createdAt: str(),
    eventType: str(),
    eventLabel: str(),
    objectName: str(),
    channelId: { type: ['integer', 'null'] },
    channelName: str(),
    result: str(),
    reason: str(),
    attempts: int(),
    durationMs: int(),
  },
  [
    'id',
    'createdAt',
    'eventType',
    'eventLabel',
    'objectName',
    'channelId',
    'channelName',
    'result',
    'reason',
    'attempts',
    'durationMs',
  ],
);

const PAGINATION = obj(
  {
    page: int(),
    pageSize: int(),
    total: int(),
    totalPages: int(),
    hasMore: bool(),
  },
  ['page', 'pageSize', 'total', 'totalPages', 'hasMore'],
);
const DELIVERY_QUERY = obj({
  page: int({ minimum: 1, maximum: 1_000_000 }),
  pageSize: int({ minimum: 1, maximum: 200 }),
});

const CHANNEL_LIST_RESPONSE = dataOf(arr(CHANNEL_VIEW));
const CHANNEL_MUTATION_RESPONSE = dataOf(obj({ channel: CHANNEL_VIEW }, ['channel']));
const CHANNEL_TEST_RESPONSE = dataOf(TEST_RESULT);
const DELIVERY_LIST_RESPONSE = obj(
  {
    data: arr(DELIVERY_VIEW),
    pagination: PAGINATION,
    meta: obj({ retentionDays: int() }, ['retentionDays']),
  },
  ['data', 'pagination', 'meta'],
);

export const SCHEMAS = Object.freeze({
  NotificationEmptyQuery: EMPTY_QUERY,
  NotificationEmptyBody: EMPTY_BODY,
  NotificationIdParams: ID_PARAMS,
  NotificationChannelCreate: CHANNEL_CREATE,
  NotificationChannelUpdate: CHANNEL_UPDATE,
  NotificationChannelDraft: CHANNEL_DRAFT,
  NotificationChannelEnabled: CHANNEL_ENABLED,
  NotificationChannelView: CHANNEL_VIEW,
  NotificationChannelListResponse: CHANNEL_LIST_RESPONSE,
  NotificationChannelMutationResponse: CHANNEL_MUTATION_RESPONSE,
  NotificationTestResult: TEST_RESULT,
  NotificationTestResponse: CHANNEL_TEST_RESPONSE,
  NotificationDeliveryView: DELIVERY_VIEW,
  NotificationDeliveryQuery: DELIVERY_QUERY,
  NotificationDeliveryListResponse: DELIVERY_LIST_RESPONSE,
});

const ok = (schema, status = 200) => ({ status, schema });
const EMPTY = 'NotificationEmptyQuery';
const BODY_EMPTY = 'NotificationEmptyBody';
const PARAMS = 'NotificationIdParams';

export const ROUTES = Object.freeze([
  {
    method: 'GET',
    path: '/api/v1/notification-channels',
    operationId: 'notificationChannelsList',
    summary: '通知渠道列表（不分页，上限 10）',
    query: EMPTY,
    success: ok('NotificationChannelListResponse'),
    errors: [401, 403, 405, 422, 500],
  },
  {
    method: 'POST',
    path: '/api/v1/notification-channels',
    operationId: 'notificationChannelsCreate',
    summary: '创建通知渠道',
    query: EMPTY,
    body: 'NotificationChannelCreate',
    success: ok('NotificationChannelMutationResponse', 201),
    errors: [401, 403, 405, 409, 413, 415, 422, 500],
  },
  {
    method: 'POST',
    path: '/api/v1/notification-channels/actions/test',
    operationId: 'notificationChannelsTestDraft',
    summary: '测试草稿渠道（不落库配置）',
    query: EMPTY,
    body: 'NotificationChannelDraft',
    success: ok('NotificationTestResponse'),
    errors: [401, 403, 404, 405, 409, 413, 415, 422, 429, 500],
  },
  {
    method: 'PUT',
    path: '/api/v1/notification-channels/:id',
    operationId: 'notificationChannelUpdate',
    summary: '更新通知渠道（局部更新）',
    query: EMPTY,
    params: PARAMS,
    body: 'NotificationChannelUpdate',
    success: ok('NotificationChannelMutationResponse'),
    errors: [401, 403, 404, 405, 409, 413, 415, 422, 500],
  },
  {
    method: 'DELETE',
    path: '/api/v1/notification-channels/:id',
    operationId: 'notificationChannelDelete',
    summary: '删除通知渠道（投递历史保留）',
    query: EMPTY,
    params: PARAMS,
    success: ok(null, 204),
    errors: [401, 403, 404, 405, 422, 500],
  },
  {
    method: 'PUT',
    path: '/api/v1/notification-channels/:id/enabled',
    operationId: 'notificationChannelSetEnabled',
    summary: '启用/停用通知渠道',
    query: EMPTY,
    params: PARAMS,
    body: 'NotificationChannelEnabled',
    success: ok('NotificationChannelMutationResponse'),
    errors: [401, 403, 404, 405, 409, 413, 415, 422, 500],
  },
  {
    method: 'POST',
    path: '/api/v1/notification-channels/:id/actions/test',
    operationId: 'notificationChannelTest',
    summary: '测试已保存渠道（单次尝试）',
    query: EMPTY,
    params: PARAMS,
    body: BODY_EMPTY,
    success: ok('NotificationTestResponse'),
    errors: [401, 403, 404, 405, 409, 413, 415, 422, 429, 500],
  },
  {
    method: 'GET',
    path: '/api/v1/notification-deliveries',
    operationId: 'notificationDeliveriesList',
    summary: '通知投递记录分页',
    query: 'NotificationDeliveryQuery',
    success: ok('NotificationDeliveryListResponse'),
    errors: [401, 403, 405, 422, 500],
  },
]);
