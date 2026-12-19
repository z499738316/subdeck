/* 备份 manifest 文本工具。 */

export function asString(value: unknown): string {
  return typeof value === 'string' ? value : String(value ?? '');
}
