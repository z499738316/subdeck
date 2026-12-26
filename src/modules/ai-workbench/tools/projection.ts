/*
 * 白名单投影与兜底复扫（Phase 1 批次 2，T7-01 / §7 红线 1）：
 * - projectWhitelist(template, source)：按模板树取字段，输出键集合与模板逐键相等；
 *   字符串叶子先归零（URL/IPv4）后截断；源接口新增字段一律不进结果。
 * - scanSensitive(result)：投影后的兜底复扫——键名词根与字符串值样式两道；
 *   命中即由分发器抛 closed（失败关闭，结果不交给运行时）。
 * 本文件不做任何 I/O；redactProtectedLinks 只用于 get_resource.content（取舍 5）。
 */
import { type Template, type TemplateFields } from './templates.js';

/** URL 归零语义与 logger.redactUrls 一致：任意 scheme 的 URL 整段替换。 */
const URL_PATTERN = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;
/** 裸 IPv4（严格八位组界），时间戳 / 版本号 / 小数不会命中。 */
const IPV4_PATTERN =
  /\b(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}\b/g;

/** 自由文本归零：先 URL 后 IPv4（URL 内可能含 IP，须整段先替换）。 */
export function redactFreeText(value: unknown): string {
  return String(value ?? '')
    .replace(URL_PATTERN, '[链接已脱敏]')
    .replace(IPV4_PATTERN, '[IP已脱敏]');
}

/** get_resource.content 专用（取舍 5）：本站受保护链接整段归零（含 query 残段）与令牌字样，第三方地址保留。 */
export function redactProtectedLinks(value: unknown): string {
  return String(value ?? '')
    .replace(/\/s\/[A-Za-z0-9._~-]{8,}\S*/g, '/s/[已脱敏]')
    .replace(/\/i\/[A-Za-z0-9._~-]{4,}\S*/g, '/i/[已脱敏]')
    .replace(/\/ai\/[A-Za-z0-9._~-]+(?:\/\S*)?/g, '/ai/[已脱敏]')
    .replace(/\b(?:pat_|spt_|hk_)[A-Za-z0-9._~-]*/g, '[已脱敏]');
}

/** 剥离 C0 控制字符与 DEL（不用正则字面量，规避 no-control-regex）。 */
function stripControlChars(value: string): string {
  let out = '';
  for (const point of value) {
    const code = point.codePointAt(0) ?? 0;
    if (code <= 31 || code === 127) continue;
    out += point;
  }
  return out;
}

function textLeaf(value: string, node: { max: number; redact: boolean }): string {
  const cleaned = stripControlChars(value);
  const safe = node.redact ? redactFreeText(cleaned) : cleaned;
  return node.max > 0 ? safe.slice(0, node.max) : safe;
}

function projectNode(node: Template, value: unknown): unknown {
  switch (node.kind) {
    case 'str':
      return textLeaf(typeof value === 'string' ? value : '', node);
    case 'num':
      return typeof value === 'number' && Number.isFinite(value) ? value : 0;
    case 'bool':
      return typeof value === 'boolean' ? value : false;
    case 'scalar':
      return projectScalar(value);
    case 'strArr':
      return projectStrArr(value);
    case 'numArr':
      return projectNumArr(value);
    case 'arr':
      return Array.isArray(value) ? value.map((item) => projectNode(node.item, item)) : [];
    case 'rec':
      return projectRecord(node, value);
    case 'opt':
      return isPlainObject(value) ? projectFields(node.fields, value) : null;
    case 'obj':
      return projectFields(node.fields, isPlainObject(value) ? value : {});
  }
}

function projectScalar(value: unknown): unknown {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') return textLeaf(value, { max: 200, redact: true });
  return null;
}

function projectStrArr(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => textLeaf(item, { max: 200, redact: true }));
}

function projectNumArr(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is number => typeof item === 'number' && Number.isFinite(item));
}

function projectRecord(
  node: Extract<Template, { kind: 'rec' }>,
  value: unknown,
): Record<string, unknown> {
  if (!isPlainObject(value)) return {};
  return Object.fromEntries(
    Object.keys(value).map((key) => [key, projectNode(node.item, value[key])]),
  );
}

function projectFields(
  fields: TemplateFields,
  source: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.keys(fields).map((key) => [key, projectNode(fields[key], source[key])]),
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 模板投影唯一入口：输出键集合与模板逐键相等（数组取源长度，元素按模板）。 */
export function projectWhitelist(
  template: TemplateFields,
  source: unknown,
): Record<string, unknown> {
  return projectFields(template, isPlainObject(source) ? source : {});
}

/** 键名词根：按驼峰 / 蛇形分词后整词命中，hostid 这类连写词不误报。 */
const KEY_ROOTS: ReadonlySet<string> = new Set([
  'key',
  'secret',
  'token',
  'password',
  'cookie',
  'authorization',
  'bearer',
  'url',
  'host',
  'endpoint',
  'proxy',
  'ip',
]);
/** 显式豁免键（布尔 / 周期标签语义，名字含词根但值不含凭据）。 */
const KEY_EXCEPTIONS: ReadonlySet<string> = new Set(['hasAccessToken', 'hasKey', 'periodKey']);

const CREDENTIAL_PATTERN = /(?:^|[^A-Za-z])sk-|\bpat_|\bspt_|\bhk_|\bBearer\s|\btoken=/;
const EXTERNAL_PATTERN = /https?:\/\//;
/** 复扫专用无 g 标记样式（g 标记的 lastIndex 会让 test() 结果漂移）。 */
const IPV4_TEST_PATTERN =
  /\b(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}\b/;

function keyHitsRoot(key: string): boolean {
  if (KEY_EXCEPTIONS.has(key)) return false;
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return words.some((word) => KEY_ROOTS.has(word));
}

export interface ScanOptions {
  /** 豁免值样式检查的叶子路径（如 get_resource 的 content，取舍 5）。 */
  skipValuePaths?: (path: string) => boolean;
}

export interface ScanHit {
  path: string;
  reason: string;
}

function scanString(path: string, value: string, options: ScanOptions, hits: ScanHit[]): void {
  if (options.skipValuePaths?.(path) === true) return;
  if (CREDENTIAL_PATTERN.test(value)) {
    hits.push({ path, reason: 'credential' });
    return;
  }
  if (EXTERNAL_PATTERN.test(value) || IPV4_TEST_PATTERN.test(value)) {
    hits.push({ path, reason: 'external' });
  }
}

function scanValue(path: string, value: unknown, options: ScanOptions, hits: ScanHit[]): void {
  if (typeof value === 'string') {
    scanString(path, value, options, hits);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => scanValue(`${path}[${index}]`, item, options, hits));
    return;
  }
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      if (keyHitsRoot(key)) {
        hits.push({ path: `${path}.${key}`, reason: 'key' });
        continue;
      }
      scanValue(path ? `${path}.${key}` : key, value[key], options, hits);
    }
  }
}

/** 兜底复扫：返回命中清单（空数组即通过）；不修改结果，命中由分发器失败关闭。 */
export function scanSensitive(result: unknown, options: ScanOptions = {}): ScanHit[] {
  const hits: ScanHit[] = [];
  scanValue('', result, options, hits);
  return hits;
}
