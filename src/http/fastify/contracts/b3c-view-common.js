/* B3c 视图契约公共片段：基础 schema 工具、分页/作业视图引用与共享对象。 */
import { CHECK_RUN_VIEW } from './b3c-check-schemas.js';
import { PAGINATION } from './common-contracts.js';
const str = (extra = {}) => ({ type: 'string', ...extra });
const int = (extra = {}) => ({ type: 'integer', ...extra });
const num = (extra = {}) => ({ type: 'number', ...extra });
const bool = (extra = {}) => ({ type: 'boolean', ...extra });
const arr = (items, extra = {}) => ({ type: 'array', items, ...extra });
const obj = (properties, required = []) => ({
  type: 'object',
  additionalProperties: false,
  ...(required.length ? { required } : {}),
  properties,
});
const nullable = (schema) => ({ ...schema, type: [schema.type, 'null'] });

const CHECK_RUN_VIEW_REF = CHECK_RUN_VIEW;
const PAGINATION_REF = PAGINATION;

const RATE_LIMIT = obj(
  {
    limited: bool(),
    retryAfterSeconds: int({ minimum: 0 }),
    nextAllowedAt: str(),
  },
  ['limited', 'retryAfterSeconds', 'nextAllowedAt'],
);

const BOOK_SOURCE_COLLECTION = obj({ id: int(), name: str(), enabled: bool() }, [
  'id',
  'name',
  'enabled',
]);
const BOOK_SOURCE_PARSE_ERROR = obj({ id: int(), name: str(), reason: str() }, [
  'id',
  'name',
  'reason',
]);

export {
  arr,
  bool,
  int,
  nullable,
  num,
  obj,
  str,
  BOOK_SOURCE_COLLECTION,
  BOOK_SOURCE_PARSE_ERROR,
  CHECK_RUN_VIEW_REF,
  PAGINATION_REF,
  RATE_LIMIT,
};
