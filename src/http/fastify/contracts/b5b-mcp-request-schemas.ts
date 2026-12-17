/* B5b MCP 管理面请求 schema（strict additionalProperties:false、布尔严格、无旧别名）。 */
import { PAGINATION_QUERY } from './common-contracts.js';
import { EMPTY_BODY as EmptyBody } from './holiday-contracts.js';
import { arr, bool, int, nullable, obj, str } from './b5b-mcp-common-schemas.js';

const SLUG = str({
  minLength: 1,
  maxLength: 56,
  pattern: '^[a-z0-9](?:[a-z0-9-]{0,54}[a-z0-9])?$',
});
const NAME = str({ minLength: 1, maxLength: 60 });
const PAIR = obj({ key: str({ maxLength: 64 }), value: str({ maxLength: 4096 }) }, [
  'key',
  'value',
]);

export const MCP_SERVER_ID = str({ pattern: '^[0-9]{1,12}$' });
export const MCP_POSITIVE_ID = str({ pattern: '^[1-9][0-9]{0,11}$' });
export const MCP_SERVER_ID_PARAMS = obj({ id: MCP_SERVER_ID }, ['id']);
export const MCP_POSITIVE_ID_PARAMS = obj({ id: MCP_POSITIVE_ID }, ['id']);
export const MCP_MEMBER_PARAMS = obj({ id: MCP_POSITIVE_ID, sid: MCP_POSITIVE_ID }, ['id', 'sid']);
export const MCP_VERSION_PARAMS = obj({ id: MCP_POSITIVE_ID, versionId: MCP_POSITIVE_ID }, [
  'id',
  'versionId',
]);

const SERVER_FIELDS = {
  name: NAME,
  slug: SLUG,
  transport: str({ enum: ['stdio', 'http', 'sse', 'ws'] }),
  command: str({ maxLength: 512 }),
  args: arr(str({ maxLength: 2048 }), { maxItems: 50 }),
  cwd: str({ maxLength: 2048 }),
  url: str({ maxLength: 2048 }),
  env: arr(PAIR, { maxItems: 30 }),
  headers: arr(PAIR, { maxItems: 20 }),
  allowPrivate: bool(),
  timeout: int({ minimum: 1, maximum: 300 }),
  enabled: bool(),
  directEnabled: bool(),
};

export const MCP_SERVER_CREATE = obj(SERVER_FIELDS);
// 边界：schema 属性表按 Record 视图继续 delete（运行期同一对象）。
const MEMBER_FIELDS: Record<string, unknown> = { ...SERVER_FIELDS };
delete MEMBER_FIELDS.directEnabled;
export const MCP_MEMBER_CREATE = obj(MEMBER_FIELDS);
export const MCP_MEMBER_UPDATE = obj(MEMBER_FIELDS);
export const MCP_SERVER_UPDATE = obj(SERVER_FIELDS);

export const MCP_BUILTIN_UPDATE = obj({ enabled: bool() });

export const MCP_AGGREGATION_CREATE = obj({
  name: NAME,
  slug: SLUG,
  description: str({ maxLength: 500 }),
  enabled: bool(),
  expiresAt: nullable(str({ maxLength: 64 })),
});

export const MCP_AGGREGATION_UPDATE = obj({
  name: NAME,
  slug: SLUG,
  description: str({ maxLength: 500 }),
  enabled: bool(),
  expiresAt: nullable(str({ maxLength: 64 })),
});

const BOOLEAN_MAP = { type: 'object', additionalProperties: { type: 'boolean' } };
const TOGGLE_ARRAY = arr(obj({ name: str(), toolName: str(), enabled: bool() }, ['enabled']));
const AGG_TOGGLE_ARRAY = arr(
  obj(
    {
      serverId: int({ minimum: 1 }),
      name: str(),
      finalName: str(),
      toolName: str(),
      enabled: bool(),
    },
    ['enabled'],
  ),
);

export const MCP_BUILTIN_TOOLS_UPDATE = obj({
  prefs: BOOLEAN_MAP,
  category: str({ maxLength: 32 }),
  enabled: bool(),
  tools: BOOLEAN_MAP,
  categories: BOOLEAN_MAP,
});

export const MCP_RESOURCE_TOOLS_UPDATE = {
  anyOf: [
    obj({ tools: TOGGLE_ARRAY }, ['tools']),
    obj({ tools: BOOLEAN_MAP }, ['tools']),
    obj({ prefs: BOOLEAN_MAP }, ['prefs']),
    obj({ category: str({ maxLength: 32 }), enabled: bool() }, ['category', 'enabled']),
    obj({ tools: BOOLEAN_MAP, categories: BOOLEAN_MAP }, ['tools']),
  ],
};

export const MCP_AGGREGATION_TOOLS_UPDATE = {
  anyOf: [obj({ tools: AGG_TOGGLE_ARRAY }, ['tools']), obj({ tools: BOOLEAN_MAP }, ['tools'])],
};

export const MCP_TEST_CALL_BODY = obj({
  tool: str({ minLength: 1, maxLength: 128 }),
  arguments: { type: 'object', additionalProperties: true },
  timeoutMs: int({ minimum: 1 }),
  confirm: bool(),
});

export const MCP_TOKEN_CREATE = obj({
  name: str({ minLength: 1, maxLength: 64 }),
  profile: str({ enum: ['readonly', 'builder', 'full', 'admin'] }),
  expiresInDays: int({ minimum: 1, maximum: 3650 }),
  permanent: bool(),
  rateLimit: int({ minimum: 1, maximum: 600 }),
  toolScope: arr(str({ minLength: 1, maxLength: 128 }), { maxItems: 200 }),
});

export const MCP_LIST_QUERY = obj({
  ...PAGINATION_QUERY.properties,
  q: str({ maxLength: 100 }),
});
export const MCP_AGG_TOOLS_QUERY = obj({ refresh: bool() });
export const MCP_DELETE_AGG_QUERY = obj({ confirm: bool() });
export const MCP_EXPORT_QUERY = obj({
  target: str({ maxLength: 32 }),
  id: int({ minimum: 0, maximum: 1_000_000_000 }),
  format: str({ maxLength: 32 }),
  plaintext: bool(),
  confirm: bool(),
});
export const MCP_PREVIEW_QUERY = obj({ profile: str({ maxLength: 32 }) });
export const MCP_TOKEN_TOOLS_QUERY = obj({ profile: str({ maxLength: 32 }) });
export const MCP_EMPTY_BODY = EmptyBody;
