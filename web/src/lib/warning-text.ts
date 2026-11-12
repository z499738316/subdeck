/**
 * 公开地址 warning 归一化。
 *
 * 后端 `src/public-url.js` 的 `PUBLIC_URL_WARNING` 是 `{ code, message }` 对象，
 * 经 `mcpPublicInfo` 原样进入列表/详情响应；旧夹具或个别接口可能给字符串。
 * 直接把它当 React child 会触发 React error #31，这里统一转成安全字符串。
 */

/** 把 `string | {code,message} | null | undefined` 归一化为可安全渲染的文案。 */
export function warningText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const message = typeof record.message === 'string' ? record.message.trim() : '';
    if (message) return message;
    const code = typeof record.code === 'string' ? record.code.trim() : '';
    return code;
  }
  return '';
}
