/* B5b MCP 契约基础 schema：原始类型构造器与通用视图。纯常量。 */
import { PAGINATION, PUBLIC_BASE_VIEW } from './common-contracts.js';

type Schema = Record<string, unknown>;

export const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
export const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
export const num = (extra: Schema = {}): Schema => ({ type: 'number', ...extra });
export const bool = (extra: Schema = {}): Schema => ({ type: 'boolean', ...extra });
export const arr = (items: Schema, extra: Schema = {}): Schema => ({
  type: 'array',
  items,
  ...extra,
});
export const obj = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  additionalProperties: false,
  ...(required.length ? { required } : {}),
  properties,
});
export const nullable = (schema: Schema): Schema => ({ ...schema, type: [schema.type, 'null'] });

export { PAGINATION, PUBLIC_BASE_VIEW };

export const WARNING = obj({ code: str(), message: str() }, ['code', 'message']);

export const HEALTH = obj(
  {
    status: str(),
    lastCheckAt: str(),
    lastError: str(),
    lastErrorCode: str(),
    toolCount: int({ minimum: 0 }),
  },
  ['status', 'lastCheckAt', 'lastError', 'toolCount'],
);
