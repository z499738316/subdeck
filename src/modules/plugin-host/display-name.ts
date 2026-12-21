/*
 * 插件自定义显示名校验（01 §2.1 / AC-04）：
 * - null 或去首尾空白后为空 = 清空（恢复 manifest 默认名）；
 * - 去首尾空白后按 Unicode 码点计数 1–60（`Array.from`；emoji 计 1 个字符，
 *   与前端输入侧 UTF-16 maxLength=60 的偏差见 03-dev 字符计数口径）；
 * - 禁止换行/制表等 C0/DEL/C1 控制字符、零宽（U+200B–200D、U+FEFF）
 *   与双向控制字符（U+202A–202E、U+2066–U+2069）；仅作展示文本，不参与匹配；
 * - 不要求唯一；不解析 HTML，前端按纯文本渲染。
 */
import { pluginError, fieldError } from './errors.js';

export const DISPLAY_NAME_MAX_CODEPOINTS = 60;

/** manifest name 沿用 C0+DEL（manifest-common CONTROL_PATTERN）；此处再加 C1 与零宽/双向。 */
const FORBIDDEN_DISPLAY_PATTERN =
  // eslint-disable-next-line no-control-regex -- 展示名禁止控制字符（C0/DEL/C1 与零宽/双向控制），显式白名单
  /[\u0000-\u001f\u007f\u0080-\u009f\u200b-\u200d\ufeff\u202a-\u202e\u2066-\u2069]/;
export interface DisplayNameInput {
  /** 归一化后的显示名；null = 清空。 */
  value: string | null;
  /** 请求明确传 null（区别于空串清空，供审计 cleared 判断参考）。 */
  explicitNull: boolean;
}

export function normalizeDisplayNameInput(body: unknown): DisplayNameInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw pluginError('invalid_params', { message: '请求体不合法' });
  }
  const input = body as Record<string, unknown>;
  for (const key of Object.keys(input)) {
    if (key !== 'displayName') {
      throw pluginError('invalid_params', {
        fieldErrors: [fieldError(`body.${key}`, '不支持的字段')],
      });
    }
  }
  if (!('displayName' in input) || input.displayName === undefined) {
    throw pluginError('invalid_params', {
      fieldErrors: [fieldError('body.displayName', 'displayName 必填')],
    });
  }
  const raw = input.displayName;
  if (raw === null) return { value: null, explicitNull: true };
  if (typeof raw !== 'string') {
    throw pluginError('invalid_params', {
      fieldErrors: [fieldError('body.displayName', 'displayName 必须是字符串或 null')],
    });
  }
  const value = raw.trim();
  if (!value) return { value: null, explicitNull: false };
  assertValidDisplayName(value);
  return { value, explicitNull: false };
}

export function assertValidDisplayName(value: string): void {
  const codepoints = Array.from(value).length;
  if (codepoints < 1 || codepoints > DISPLAY_NAME_MAX_CODEPOINTS) {
    throw pluginError('invalid_params', {
      fieldErrors: [
        fieldError('body.displayName', `显示名需为 1–${DISPLAY_NAME_MAX_CODEPOINTS} 个字符`),
      ],
    });
  }
  if (FORBIDDEN_DISPLAY_PATTERN.test(value)) {
    throw pluginError('invalid_params', {
      fieldErrors: [fieldError('body.displayName', '显示名不能包含控制字符、零宽或双向控制字符')],
    });
  }
}
