/* B3b 聚合访问密钥契约（纯常量）：列表/创建/编辑/启停/轮换/删除/复制链接。 */
const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
const bool = (extra: Schema = {}): Schema => ({ type: 'boolean', ...extra });
const arr = (items: Schema, extra: Schema = {}): Schema => ({ type: 'array', items, ...extra });
const nullableInt = { type: ['integer', 'null'] };
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  additionalProperties: false,
  ...(required.length ? { required } : {}),
  properties,
});

type Schema = Record<string, unknown>;

const ID = str({ pattern: '^[1-9][0-9]{0,11}$' });
const KEY_PARAMS = obj({ id: ID, keyId: ID }, ['id', 'keyId']);
const ID_PARAMS = obj({ id: ID }, ['id']);

const KEY_QUOTA = obj(
  {
    enabled: bool(),
    rpm: nullableInt,
    tpm: nullableInt,
    concurrency: nullableInt,
  },
  ['enabled', 'rpm', 'tpm', 'concurrency'],
);

const KEY_BUDGET_VALUE = {
  type: ['object', 'null'],
  additionalProperties: false,
  properties: {
    enabled: bool(),
    dailyTokens: nullableInt,
    monthlyTokens: nullableInt,
    dailyCost: { type: ['number', 'null'] },
    monthlyCost: { type: ['number', 'null'] },
    softPercent: { type: ['integer', 'null'] },
    hardAction: { type: ['string', 'null'] },
  },
};

const KEY_VIEW = obj(
  {
    id: int(),
    name: str(),
    remark: str(),
    mask: str(),
    enabled: bool(),
    isLegacy: bool(),
    lastUsedAt: { type: ['string', 'null'] },
    requestCount: int({ minimum: 0 }),
    createdAt: str(),
    quota: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: KEY_QUOTA.required,
      properties: KEY_QUOTA.properties,
    },
    budget: KEY_BUDGET_VALUE,
  },
  [
    'id',
    'name',
    'remark',
    'mask',
    'enabled',
    'isLegacy',
    'lastUsedAt',
    'requestCount',
    'createdAt',
    'quota',
    'budget',
  ],
);

const KEY_LIST_META = obj(
  {
    max: int({ minimum: 1 }),
    keyCount: int({ minimum: 0 }),
    enabledKeyCount: int({ minimum: 0 }),
  },
  ['max', 'keyCount', 'enabledKeyCount'],
);

const KEY_LIST_RESPONSE = obj({ data: arr(KEY_VIEW), meta: KEY_LIST_META }, ['data', 'meta']);

// 配额值交由服务层做整数/范围校验；请求 schema 只接受"有值"这一层，
// 避免 AJV strictTypes 对联合类型的警告。
const QUOTA_INPUT = obj({
  enabled: bool(),
  rpm: {},
  tpm: {},
  concurrency: {},
});

const CREATE_BODY = obj({
  name: str({ maxLength: 80 }),
  remark: str({ maxLength: 200 }),
  value: str({ maxLength: 200 }),
  quota: QUOTA_INPUT,
  budget: {},
});

const UPDATE_BODY = obj({
  name: str({ maxLength: 80 }),
  remark: str({ maxLength: 200 }),
  quota: QUOTA_INPUT,
  budget: {},
});

const ENABLED_BODY = obj({ enabled: bool() }, ['enabled']);
const ROTATE_BODY = obj({ value: str({ maxLength: 200 }) });
const EMPTY_BODY = obj({});

const KEY_SECRET_RESPONSE = obj(
  {
    data: obj({ key: KEY_VIEW, secret: str(), url: str() }, ['key', 'secret', 'url']),
  },
  ['data'],
);

const KEY_UPDATE_RESPONSE = obj({ data: obj({ key: KEY_VIEW }, ['key']) }, ['data']);

const KEY_LINK_RESPONSE = obj({ data: obj({ url: str() }, ['url']) }, ['data']);

export const KEY_SCHEMAS = Object.freeze({
  AggregateKeyView: KEY_VIEW,
  AggregateKeyBudget: KEY_BUDGET_VALUE,
  AggregateKeyQuota: KEY_QUOTA,
  AggregateKeysResponse: KEY_LIST_RESPONSE,
  AggregateKeyCreate: CREATE_BODY,
  AggregateKeyUpdate: UPDATE_BODY,
  AggregateKeyEnabledUpdate: ENABLED_BODY,
  AggregateKeyRotate: ROTATE_BODY,
  AggregateKeyEmptyBody: EMPTY_BODY,
  AggregateKeyIdParams: ID_PARAMS,
  AggregateKeyParams: KEY_PARAMS,
  AggregateKeySecretResponse: KEY_SECRET_RESPONSE,
  AggregateKeyUpdateResponse: KEY_UPDATE_RESPONSE,
  AggregateKeyLinkResponse: KEY_LINK_RESPONSE,
});
