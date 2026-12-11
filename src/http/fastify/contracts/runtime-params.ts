/*
 * 运行期路径参数 schema（4.14.0 契约收口，06-decision-01）。
 *
 * registry（API_SCHEMAS）的 resources 路径参数声明为 `integer, minimum 1`，这是
 * 已发布 OpenAPI 的语义；但全局 AJV 配置 `coerceTypes:false` 不会把路径字符串
 * 转成整数，直接使用 integer schema 会让所有合法请求 422。因此运行期改用等价
 * 的字符串 pattern：
 *   - 规范十进制正整数：无正号、无前导零、无小数点/指数/空白；
 *   - 1–12 位（项目既有上限，比 OpenAPI 更严格但不放宽接受集合）。
 * 接受集合与 4.13.0 完全一致。test/fastify-contract-drift.test.js 锁定
 * 「运行期 pattern = OpenAPI integer ≥1 语义」的等价关系；改动这里必须同步
 * 更新 registry 或取得裁决，不得单独放宽。
 */
export const POSITIVE_ID_PATTERN = '^[1-9][0-9]{0,11}$';

const POSITIVE_ID_REGEX = new RegExp(POSITIVE_ID_PATTERN);

const positiveId = () => ({ type: 'string', pattern: POSITIVE_ID_PATTERN });

/** 是否为运行期接受的正整数 id 字面量（B4 metrics 404 优先的前置判断）。 */
export function isPositiveIdLiteral(value: unknown) {
  return typeof value === 'string' && POSITIVE_ID_REGEX.test(value);
}

export const RUNTIME_ID_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: { id: positiveId() },
};

export const RUNTIME_VERSION_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'versionId'],
  properties: { id: positiveId(), versionId: positiveId() },
};

export const RUNTIME_KEY_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'keyId'],
  properties: { id: positiveId(), keyId: positiveId() },
};
