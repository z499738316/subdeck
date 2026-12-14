/* 整包配置 YAML 输出的转义、文件名清洗与公开地址拼接。 */
import { quote } from '../../../shared/string.js';

export { quote };

export function commentText(value: unknown): string {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' '); // eslint-disable-line no-control-regex -- 有意把连续 C0 控制字符和 DEL 合并成一个空格
}

export function sanitizeFilePart(value: unknown, fallback: string): string {
  const text = String(value || '')
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .replace(/^_+/, '')
    .slice(0, 60);
  return text || fallback;
}

function renderToken(token: string, maskTokens: boolean | undefined): string {
  return maskTokens ? '****' : encodeURIComponent(token);
}

export function publicUrl(
  baseUrl: unknown,
  publicPath: string,
  token: string | undefined,
  maskTokens: boolean | undefined,
): string {
  const configured = String(baseUrl || '')
    .trim()
    .replace(/\/+$/, '');
  const base = configured || '{{BASE}}';
  const query = token ? `?token=${renderToken(token, maskTokens)}` : '';
  return `${base}${publicPath}${query}`;
}

export function yamlScalar(value: unknown): string {
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  const text = String(value ?? '');
  // 白名单枚举只有安全字符，保持 mihomo 常见写法（mode: rule）。
  if (/^[A-Za-z0-9._-]+$/.test(text)) return text;
  return quote(text);
}
