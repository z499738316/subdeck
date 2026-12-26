/*
 * 管理 API 访问令牌（PAT）契约：列表/创建/吊销/物理删除的唯一 JSON Schema 与
 * OpenAPI 路由来源。纯常量，不 import Fastify/db/service/环境。
 *
 * - 列表只返回固定掩码 pat_**** 与元数据；不返回 token/hash/前缀/末四位；
 * - 创建响应是完整令牌唯一出现的位置；request 只接受 name/permission/expiresInDays；
 * - 四个操作都只允许管理员 Cookie 会话（PAT 访问一律 403，运行期策略）；
 *   purge 仅已吊销行可物理删除（active/expired 409），204 无响应体。
 */
const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  additionalProperties: false,
  ...(required.length ? { required } : {}),
  properties,
});

type Schema = Record<string, unknown>;

export const PAT_TOKEN_VIEW = obj(
  {
    id: int(),
    name: str({ minLength: 1, maxLength: 40 }),
    permission: str({ enum: ['readonly', 'readwrite'] }),
    mask: str({ const: 'pat_****' }),
    status: str({ enum: ['active', 'expired', 'revoked'] }),
    createdAt: str(),
    expiresAt: { type: ['string', 'null'] },
    lastUsedAt: { type: ['string', 'null'] },
    revokedAt: { type: ['string', 'null'] },
  },
  [
    'id',
    'name',
    'permission',
    'mask',
    'status',
    'createdAt',
    'expiresAt',
    'lastUsedAt',
    'revokedAt',
  ],
);

export const PAT_TOKEN_LIST_RESPONSE = obj(
  {
    data: { type: 'array', items: { $ref: '#/components/schemas/PatTokenView' } },
    meta: obj(
      {
        max: int({ minimum: 1 }),
        activeCount: int({ minimum: 0 }),
      },
      ['max', 'activeCount'],
    ),
  },
  ['data', 'meta'],
);

export const PAT_TOKEN_CREATE_REQUEST = obj(
  {
    // 长度由服务层按 Unicode 字符数复核（1–40）；schema 只做粗上限，避免 UTF-16 误杀。
    name: str({ minLength: 1, maxLength: 80 }),
    permission: str({ enum: ['readonly', 'readwrite'] }),
    expiresInDays: { type: ['integer', 'null'], minimum: 1, maximum: 365 },
  },
  ['name'],
);

export const PAT_TOKEN_CREATE_RESPONSE = obj(
  {
    data: obj(
      {
        token: str({ pattern: '^pat_[A-Za-z0-9]{48}$' }),
        item: { $ref: '#/components/schemas/PatTokenView' },
      },
      ['token', 'item'],
    ),
  },
  ['data'],
);

const PAT_BASE = '/api/v1/settings/access-tokens';
const READ_ERRORS = [401, 403, 405, 422, 500];
const WRITE_ERRORS = [400, 401, 403, 405, 409, 413, 415, 422, 500];

export const ROUTES = Object.freeze([
  {
    method: 'GET',
    path: PAT_BASE,
    operationId: 'accessTokensList',
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: '访问令牌列表（固定掩码，不含明文/哈希）',
    query: 'EmptyQuery',
    success: { status: 200, schema: 'PatTokenListResponse' },
    errors: READ_ERRORS,
  },
  {
    method: 'POST',
    path: PAT_BASE,
    operationId: 'accessTokensCreate',
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: '创建访问令牌（完整令牌只返回一次）',
    query: 'EmptyQuery',
    body: 'PatTokenCreateRequest',
    success: { status: 201, schema: 'PatTokenCreateResponse' },
    errors: WRITE_ERRORS,
  },
  {
    method: 'DELETE',
    path: `${PAT_BASE}/:id`,
    operationId: 'accessTokensRevoke',
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: '吊销访问令牌（204，幂等）',
    query: 'EmptyQuery',
    params: 'PatTokenIdParams',
    success: { status: 204, schema: null },
    errors: [401, 403, 404, 405, 422, 500],
  },
  {
    method: 'POST',
    path: `${PAT_BASE}/:id/actions/purge`,
    operationId: 'accessTokensPurge',
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: '删除已吊销访问令牌（物理删除，不可恢复）',
    query: 'EmptyQuery',
    body: 'EmptyBody',
    params: 'PatTokenIdParams',
    success: { status: 204, schema: null },
    errors: [401, 403, 404, 405, 409, 413, 415, 422, 500],
  },
]);

// 路径参数按字符串模式校验（全局 coerceTypes:false）：非正整数路径 422，绝不 500。
export const PAT_TOKEN_ID_PARAMS = obj({ id: str({ pattern: '^[1-9][0-9]{0,11}$' }) }, ['id']);

export const SCHEMAS = Object.freeze({
  PatTokenView: PAT_TOKEN_VIEW,
  PatTokenListResponse: PAT_TOKEN_LIST_RESPONSE,
  PatTokenCreateRequest: PAT_TOKEN_CREATE_REQUEST,
  PatTokenCreateResponse: PAT_TOKEN_CREATE_RESPONSE,
  PatTokenIdParams: PAT_TOKEN_ID_PARAMS,
});
