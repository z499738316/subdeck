import type { CodeLanguage } from '@/components/common/code-editor';
import type { ResourceView } from '@/lib/contracts/generated';

const MAX_IMPORT_BYTES = 4 * 1024 * 1024;
export const IMPORT_FILE_TOO_LARGE_ERROR = '文件超过 4 MB，请先在本地精简后再导入';
const FILENAME_BASE_MAX = 80;
const FILENAME_CONTROL_CHARS = /[\u0000-\u001F\u007F]/g; // eslint-disable-line no-control-regex -- 文件名清洗移除控制字符
const FILENAME_EDGE_CHARS = /^[\s.]+|[\s.]+$/g;

export function languageForResource(resource: ResourceView): CodeLanguage {
  if (resource.kind === 'opml') return 'xml';
  if (resource.kind === 'tvbox_json' || resource.kind === 'legado_book_source') return 'json';
  if (resource.kind === 'rules') return resource.format === 'yaml' ? 'yaml' : 'text';
  return 'text';
}

export function isOpmlResource(resource: ResourceView): boolean {
  return resource.kind === 'opml';
}

/** 下载文件名内的格式后缀；不再从公开路径取文件名。 */
function extensionForResource(resource: ResourceView): string {
  if (resource.kind === 'opml') return 'opml';
  if (
    resource.kind === 'tvbox_json' ||
    resource.kind === 'legado_book_source' ||
    resource.kind === 'ai_model'
  ) {
    return 'json';
  }
  if (resource.kind === 'rules' && resource.format === 'yaml') return 'yaml';
  return 'txt';
}

export function sanitizeFilenameBase(value: string, fallback = 'subscriptions'): string {
  const text = typeof value === 'string' ? value : '';
  const cleaned = text
    .replace(FILENAME_CONTROL_CHARS, '')
    .replace(/[\\/]/g, '')
    .replace(FILENAME_EDGE_CHARS, '')
    .slice(0, FILENAME_BASE_MAX)
    .replace(FILENAME_EDGE_CHARS, '');
  return cleaned || fallback;
}

export function opmlFilenameForResource(
  resource?: { slug?: string; name?: string } | null,
): string {
  for (const candidate of [resource?.slug, resource?.name]) {
    if (!candidate) continue;
    const base = sanitizeFilenameBase(candidate, '');
    if (base) return `${base}.opml`;
  }
  return 'subscriptions.opml';
}

export function filenameForResource(resource: ResourceView): string {
  if (resource.kind === 'opml') return opmlFilenameForResource(resource);
  return `${resource.slug || resource.name || 'resource'}.${extensionForResource(resource)}`;
}

export function extensionForRuleFormat(format: string): string {
  if (format === 'mihomo-yaml') return 'yaml';
  if (format === 'sing-box') return 'sing-box.json';
  if (format === 'adguard') return 'adguard.txt';
  if (format === 'quantumultx') return 'qx.txt';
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
    throw new Error(IMPORT_FILE_TOO_LARGE_ERROR);
  }
  return file.text();
}

export function errorMessageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return '操作失败，请稍后重试';
}
