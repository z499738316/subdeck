import type { ResourceView } from '@/lib/contracts/generated';
import { parseOpmlContent } from './opml-content';

export interface ContentStats {
  lines: number;
  bytes: number;
  entries: number;
}

export interface ContentValidation {
  ok: boolean;
  message?: string;
}

export function countLines(content: string): number {
  if (!content) return 0;
  return content.split(/\r\n?|\n/).length;
}

function byteLength(content: string): number {
  if (typeof TextEncoder === 'undefined') return content.length;
  return new TextEncoder().encode(content).length;
}

function countJsonEntries(content: string, kind: string): number {
  try {
    const parsed: unknown = JSON.parse(content);
    if (kind === 'tvbox_json' && parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>;
      return arraySize(record.sites) + arraySize(record.lives);
    }
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

function arraySize(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

export function computeContentStats(content: string, kind: string): ContentStats {
  const base = { lines: countLines(content), bytes: byteLength(content) };
  if (kind === 'opml') {
    const parsed = parseOpmlContent(content);
    return { ...base, entries: parsed.ok ? parsed.doc.feeds.length : 0 };
  }
  if (kind === 'tvbox_json' || kind === 'legado_book_source') {
    return { ...base, entries: countJsonEntries(content, kind) };
  }
  return {
    ...base,
    entries: content ? content.split(/\r\n?|\n/).filter((line) => line.trim()).length : 0,
  };
}

function validateJson(content: string): ContentValidation {
  if (!content.trim()) return { ok: false, message: '内容为空' };
  try {
    JSON.parse(content);
    return { ok: true };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'JSON 解析失败' };
  }
}

const XML_MAX_BYTES = 4 * 1024 * 1024;
const XML_MAX_DEPTH = 64;
const XML_MAX_NODES = 20000;
// 原文前置检查，避免 DOMParser 展开 DTD/实体
const XML_DTD_PATTERN = /<\s*!\s*(?:DOCTYPE|ENTITY)\b/i;

function xmlTreeWithinLimits(root: Element): boolean {
  const stack: Array<{ node: Element; depth: number }> = [{ node: root, depth: 1 }];
  let nodes = 0;
  while (stack.length) {
    const current = stack.pop();
    if (!current) break;
    nodes += 1;
    if (nodes > XML_MAX_NODES || current.depth > XML_MAX_DEPTH) return false;
    for (let index = 0; index < current.node.children.length; index += 1) {
      const child = current.node.children[index];
      if (child) stack.push({ node: child, depth: current.depth + 1 });
    }
  }
  return true;
}

function validateXml(content: string): ContentValidation {
  if (!content.trim()) return { ok: false, message: '内容为空' };
  if (byteLength(content) > XML_MAX_BYTES) return { ok: false, message: '内容不能超过 4 MB' };
  if (XML_DTD_PATTERN.test(content)) {
    return { ok: false, message: '文件包含 DTD 或 ENTITY，无法校验' };
  }
  if (typeof DOMParser === 'undefined') return { ok: true };
  const doc = new DOMParser().parseFromString(content, 'application/xml');
  const root = doc.documentElement;
  if (
    !root ||
    root.localName?.toLowerCase() === 'parsererror' ||
    doc.getElementsByTagName('parsererror').length > 0
  ) {
    return { ok: false, message: 'XML 解析失败' };
  }
  if (!xmlTreeWithinLimits(root)) return { ok: false, message: 'XML 嵌套或节点过多' };
  return { ok: true };
}

export function validateContent(resource: ResourceView, content: string): ContentValidation {
  if (resource.kind === 'opml') {
    const parsed = parseOpmlContent(content);
    return parsed.ok ? { ok: true } : { ok: false, message: parsed.error };
  }
  if (resource.kind === 'rules') {
    if (resource.format === 'yaml') {
      return content.trim()
        ? { ok: true, message: 'YAML 结构将在保存时由服务端校验' }
        : { ok: false, message: '内容为空' };
    }
    return { ok: true };
  }
  if (resource.kind === 'tvbox_json' || resource.kind === 'legado_book_source') {
    return validateJson(content);
  }
  if (resource.kind === 'raw' && resource.slug.endsWith('.xml')) return validateXml(content);
  return content.trim() ? { ok: true } : { ok: false, message: '内容为空' };
}

export function formatJsonContent(content: string): ContentValidation & { value?: string } {
  const validation = validateJson(content);
  if (!validation.ok) return validation;
  try {
    return { ok: true, value: `${JSON.stringify(JSON.parse(content), null, 2)}\n` };
  } catch {
    return { ok: false, message: 'JSON 格式化失败' };
  }
}

export function supportsJsonFormat(resource: ResourceView): boolean {
  return ['tvbox_json', 'legado_book_source'].includes(resource.kind);
}

export function contentLanguageLabel(resource: ResourceView): string {
  if (resource.kind === 'opml') return 'OPML';
  if (resource.kind === 'tvbox_json' || resource.kind === 'legado_book_source') return 'JSON';
  if (resource.kind === 'rules') return resource.format === 'yaml' ? 'YAML' : 'Text';
  return 'Text';
}
