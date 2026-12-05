/**
 * 公开地址 warning 归一化。
 *
 * 3.0 契约固定为 `{ code, message } | null`；只读取 message（缺省回退 code），
 * 不再接受字符串或其它旧形状。
 */
export function warningText(value: { code?: string; message?: string } | null | undefined): string {
  if (!value) return '';
  const message = typeof value.message === 'string' ? value.message.trim() : '';
  if (message) return message;
  return typeof value.code === 'string' ? value.code.trim() : '';
}
