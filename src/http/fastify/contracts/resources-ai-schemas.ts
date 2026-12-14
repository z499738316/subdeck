/* B3b resources AI / 上游密钥 / TVBox 响应 schema（纯常量）。 */
import { AI_BUDGET } from './resources-schemas.js';

type Schema = Record<string, unknown>;

const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
const bool = (extra: Schema = {}): Schema => ({ type: 'boolean', ...extra });
const arr = (items: Schema, extra: Schema = {}): Schema => ({ type: 'array', items, ...extra });
const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  additionalProperties: false,
  ...(required.length ? { required } : {}),
  properties,
});
const dataOf = (data: Schema, required: string[] = ['data']): Schema => obj({ data }, required);

export const REVEAL_RESPONSE = dataOf(
  obj(
    {
      apiKey: str(),
      keyId: { type: ['integer', 'null'] },
      keyName: str(),
      enabled: bool(),
    },
    ['apiKey', 'keyId', 'keyName', 'enabled'],
  ),
);

const USAGE = obj({
  tokensIn: int(),
  tokensOut: int(),
  tokens: int(),
  requests: int(),
  billableRequests: int(),
  cost: { type: 'number' },
  costUnknown: int(),
  characters: int(),
  audioSeconds: { type: 'number' },
  images: int(),
  videoSeconds: { type: 'number' },
  estimatedRequests: int(),
  softAlertAt: str(),
  hardAlertAt: str(),
  updatedAt: str(),
  periodType: str(),
  periodKey: str(),
  resetAtMs: int(),
});
export const BUDGET_RESPONSE = dataOf(
  obj(
    {
      budget: AI_BUDGET,
      usage: obj({ day: USAGE, month: USAGE }, ['day', 'month']),
      readOnly: bool(),
    },
    ['budget', 'usage'],
  ),
);

export const UPSTREAM_KEY = obj({
  id: int(),
  name: str(),
  keyPrefix: str(),
  enabled: bool(),
  weight: int(),
  sort: int(),
  lastUsedAt: str(),
  cooldownUntil: str(),
  failureCount: int(),
  lastErrorCode: str(),
  createdAt: str(),
});
const UPSTREAM_KEYS = {
  items: arr(UPSTREAM_KEY),
  max: int(),
  count: int(),
  enabledCount: int(),
  resource: obj({ id: int(), name: str() }, ['id', 'name']),
};
export const UPSTREAM_KEY_LIST_RESPONSE = dataOf(obj(UPSTREAM_KEYS, ['items', 'max', 'count']));
export const UPSTREAM_KEY_RESPONSE = dataOf(obj({ key: UPSTREAM_KEY }, ['key']));
export const UPSTREAM_KEY_TEST_RESPONSE = dataOf(
  obj(
    {
      ok: bool(),
      kind: str(),
      status: int(),
      message: str(),
      errorKind: str(),
      durationMs: int(),
      key: UPSTREAM_KEY,
    },
    ['ok', 'kind', 'status', 'message', 'errorKind', 'durationMs'],
  ),
);
