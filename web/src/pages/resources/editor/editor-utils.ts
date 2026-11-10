import type { CodeLanguage } from '@/components/common/code-editor';
import type { ResourceDetail } from '@/lib/api-types';

export const MAX_IMPORT_BYTES = 4 * 1024 * 1024;

export function languageForResource(resource: ResourceDetail): CodeLanguage {
  if (resource.kind === 'opml') return 'xml';
  if (resource.kind === 'tvbox_json' || resource.kind === 'legado_book_source') return 'json';
  if (resource.kind === 'rules') return resource.format === 'yaml' ? 'yaml' : 'text';
  return 'text';
}

export function isOpmlResource(resource: ResourceDetail): boolean {
  return resource.kind === 'opml';
}

export function isProxyRules(resource: ResourceDetail): boolean {
  return resource.kind === 'rules' && resource.ruleType === 'proxy';
}

export function publicAbsoluteUrl(publicPath: string): string {
  if (typeof window === 'undefined') return publicPath;
  try {
    return new URL(publicPath, window.location.origin).toString();
  } catch {
    return publicPath;
  }
}

/** 受保护链接只在点击复制时拼 token，不进入 state、URL 展示或日志。 */
export function protectedAbsoluteUrl(publicPath: string, token: string | null): string {
  if (!token) return '';
  const url = publicAbsoluteUrl(publicPath);
  const separator = url.includes('?') ? '&' : '?';
  const hasQuery = url.includes('?');
  const query = `${separator}token=${encodeURIComponent(token)}`;
  // 保留 publicPath 已有查询（例如 adguard strategy），再追加 token。
  return hasQuery ? `${url}${query}` : `${url}${query}`;
}

export function filenameFromPath(publicPath: string, fallback: string): string {
  const clean = publicPath.split('?')[0] || '';
  const name = clean.split('/').filter(Boolean).pop();
  return name && name.includes('.') ? name : fallback;
}

export function filenameForResource(resource: ResourceDetail): string {
  return filenameFromPath(resource.publicPath, `${resource.slug || 'resource'}.txt`);
}

export function extensionForRuleFormat(format: string): string {
  if (format === 'mihomo-yaml') return 'yaml';
  if (format === 'sing-box') return 'sing-box.json';
  if (format === 'adguard') return 'adguard.txt';
  return 'list';
}

export function downloadText(filename: string, content: string, type = 'text/plain'): boolean {
  if (typeof document === 'undefined') return false;
  const blob = new Blob([content], { type: `${type};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

export async function readTextFile(file: File): Promise<string> {
  if (file.size > MAX_IMPORT_BYTES) {
    throw new Error('文件超过 4 MB，请先在本地精简后再导入');
  }
  return file.text();
}

export function errorMessageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return '操作失败，请稍后重试';
}
