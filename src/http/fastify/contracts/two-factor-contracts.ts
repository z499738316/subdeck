/*
 * 两步验证契约：状态/启用/关闭与登录挑战的唯一 JSON Schema 来源。
 * 纯常量，不 import Fastify/db/service/环境；密钥与验证码只出现在请求/响应字段，
 * 不会进入 URL 或日志。
 */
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
const dataOf = (properties: Schema, required: string[] = []): Schema =>
  obj({ data: obj(properties, required) }, ['data']);

const CODE = str({ minLength: 6, maxLength: 20 });

export const TWO_FACTOR_STATUS_RESPONSE = dataOf(
  {
    available: bool(),
    required: bool(),
    enabled: bool(),
    configured: bool(),
    recoveryCodesRemaining: int({ minimum: 0 }),
    pending: bool(),
  },
  ['available', 'required', 'enabled', 'configured', 'recoveryCodesRemaining', 'pending'],
);

export const TWO_FACTOR_SETUP_RESPONSE = dataOf(
  {
    secret: str(),
    otpauthUrl: str(),
    account: str(),
  },
  ['secret', 'otpauthUrl', 'account'],
);

export const TWO_FACTOR_ENABLE_REQUEST = obj({ code: CODE }, ['code']);
export const TWO_FACTOR_ENABLE_RESPONSE = dataOf(
  {
    enabled: bool(),
    recoveryCodes: arr(str()),
  },
  ['enabled', 'recoveryCodes'],
);

export const TWO_FACTOR_DISABLE_REQUEST = obj(
  {
    password: str({ minLength: 1, maxLength: 128 }),
    code: CODE,
  },
  ['password', 'code'],
);
export const TWO_FACTOR_DISABLE_RESPONSE = dataOf({ enabled: bool() }, ['enabled']);

export const LOGIN_TWO_FACTOR_REQUEST = obj(
  {
    challenge: str({ minLength: 1, maxLength: 4096 }),
    code: CODE,
  },
  ['challenge', 'code'],
);

const USER = obj({ username: str() }, ['username']);

/** 登录成功返回 user；启用两步验证时返回 mfaRequired + challenge。 */
export const AUTH_LOGIN_RESPONSE = obj({
  data: obj({
    user: USER,
    mfaRequired: bool(),
    challenge: str(),
  }),
});

export const LOGIN_TWO_FACTOR_RESPONSE = dataOf({ user: USER }, ['user']);
