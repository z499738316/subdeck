/*
 * WebDAV 客户端（R11–R15）：HTTPS + Basic Auth；每次请求重新解析并固定地址；
 * 同源重定向逐跳复检，跨源/降级按 unsafe_redirect 失败且不发送凭据；
 * 上传用唯一临时名 → MOVE 正式名（Overwrite: F），失败清理临时对象；
 * 保留只 DELETE 配置 origin + 配置目录 + 前缀匹配对象，列举失败/截断不删除。
 * 401/403/404/413 不重试；429/5xx/408/网络最多 3 次（30s/120s）；单次上传/列举/清理有总 deadline。
 */
import crypto from 'node:crypto';
import https from 'node:https';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { parseFinalName, selectDeletions, compareOldestFirst } from '../retention.js';
import type { FinalName, RetentionWarning } from '../retention.js';
import { defaultFsOps } from '../fs-ops.js';
import type { FsOps } from '../fs-ops.js';
import { objectUrl, sameOrigin, validateRemoteUrl, lookupAddresses } from './url.js';
import type { LookupFn } from './url.js';
import {
  BackupRemoteError,
  DEFAULT_TOTAL_TIMEOUT_MS,
  requestWithRedirects,
  startDeadline,
  remainingMs,
  deadlineError,
  assertWithinDeadline,
} from './transport.js';
import type { Deadline, RequestFn, TransportClient, TransportResponse } from './transport.js';

export type UploadArgs = {
  dirUrl: URL;
  filename: string;
  filePath: string;
  size: number;
  username: string;
  password: string;
};
export type UploadResult = { ok: boolean; category: string | null; status: number };
export type ListArgs = { dirUrl: URL; username: string; password: string };
export type PruneArgs = {
  dirUrl: URL;
  retention: number;
  currentName: string;
  username: string;
  password: string;
};
export type PruneResult = { deleted: string[]; warnings: RetentionWarning[] };
export type WebdavDeps = TransportClient & {
  sleep: (ms: number) => unknown;
  retryDelaysMs: readonly number[];
  fsOps: FsOps;
};
export type WebdavClientOptions = {
  request?: unknown;
  lookup?: LookupFn;
  sleep?: (ms: number) => unknown;
  timeoutMs?: number;
  retryDelaysMs?: readonly number[];
  totalTimeoutMs?: number;
  now?: () => number;
  fsOps?: FsOps;
};
export type BackupWebdavClient = ReturnType<typeof createWebdavClient>;

export const RETRY_DELAYS_MS = Object.freeze([30_000, 120_000]);
const RETRY_CATEGORIES = new Set(['rate_limited', 'server', 'network']);
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_LIST_ENTRIES = 1000;

export { BackupRemoteError, DEFAULT_TOTAL_TIMEOUT_MS };

export function classifyStatus(status: unknown): string {
  const code = Number(status) || 0;
  if (code === 401 || code === 403) return 'auth';
  if (code === 404) return 'not_found';
  if (code === 413) return 'too_large';
  if (code === 429) return 'rate_limited';
  if (code === 408 || (code >= 500 && code <= 599)) return 'server';
  if (code >= 400 && code <= 499) return 'server';
  return 'unknown';
}

export function isRetryable(category: unknown): boolean {
  return RETRY_CATEGORIES.has(category as string);
}

function basicAuth(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
}

function sleepDefault(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve as () => void, ms);
    timer.unref?.();
  });
}

const MAX_XML_NESTING = 8192;
const XML_ENTITY = /&(?:(#x[0-9a-f]+)|(#\d+)|(amp|lt|gt|quot|apos));/gi;
const PROPFIND_XML_PARSER = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  processEntities: false,
  htmlEntities: false,
  commentPropName: false,
  cdataPropName: false,
  allowBooleanAttributes: true,
  maxNestedTags: MAX_XML_NESTING,
});

type OrderedXmlNode = Record<string, unknown>;

function decodeCodePoint(raw: number): string | null {
  if (!Number.isSafeInteger(raw) || raw <= 0 || raw > 0x10ffff) return null;
  if (raw >= 0xd800 && raw <= 0xdfff) return null;
  if (raw < 0x20 && raw !== 0x9 && raw !== 0xa && raw !== 0xd) return null;
  return String.fromCodePoint(raw);
}

function decodeXmlEntity(match: string, hex?: string, dec?: string, named?: string): string {
  if (hex) return decodeCodePoint(Number.parseInt(hex.slice(2), 16)) ?? match;
  if (dec) return decodeCodePoint(Number.parseInt(dec.slice(1), 10)) ?? match;
  switch (String(named).toLowerCase()) {
    case 'amp':
      return '&';
    case 'lt':
      return '<';
    case 'gt':
      return '>';
    case 'quot':
      return '"';
    case 'apos':
      return "'";
    default:
      return match;
  }
}

function decodeXml(value: unknown): string {
  // 单次扫描解码，避免先解数字实体、再解 &amp; 造成的双重解码；非法码点保持原文不抛错。
  return String(value).replace(XML_ENTITY, (match, hex, dec, named) =>
    decodeXmlEntity(match, hex, dec, named),
  );
}

function failClosedHrefs(): { hrefs: string[]; truncated: boolean } {
  return { hrefs: [], truncated: true };
}

function elementTagName(record: OrderedXmlNode): string | null {
  if (Object.hasOwn(record, '#text')) return null;
  for (const key of Object.keys(record)) {
    if (key !== ':@' && key !== '#text') return key;
  }
  return null;
}

function isHrefTag(tagName: string): boolean {
  const colon = tagName.lastIndexOf(':');
  const local = colon >= 0 ? tagName.slice(colon + 1) : tagName;
  return local.toLowerCase() === 'href';
}

function pushChildren(children: unknown, stack: unknown[]): void {
  if (!Array.isArray(children)) return;
  for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]);
}

/** 标准 XML 文本语义：拼接所有后代文本节点（CDATA 已由库转为文本），不注入嵌套标签原文。 */
function collectText(children: unknown): string {
  const stack: unknown[] = [];
  pushChildren(children, stack);
  let text = '';
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    const record = node as OrderedXmlNode;
    if (typeof record['#text'] === 'string') {
      text += record['#text'];
      continue;
    }
    for (const key of Object.keys(record)) {
      if (key === ':@' || key.startsWith('?')) continue;
      pushChildren(record[key], stack);
    }
  }
  return text;
}

function hasSingleRoot(parsed: unknown[]): boolean {
  let roots = 0;
  for (const node of parsed) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return false;
    const record = node as OrderedXmlNode;
    const tag = elementTagName(record);
    if (tag === null) {
      if (String(record['#text'] ?? '').trim()) return false;
      continue;
    }
    if (tag.startsWith('?')) continue;
    roots += 1;
  }
  return roots === 1;
}

/** 根元素后只允许空白/注释；返回去掉尾随注释/空白后的残留片段供 fail-closed 判断。 */
function trailingTextAfterRoot(text: string): string {
  let end = text.trimEnd();
  while (end.endsWith('-->')) {
    const start = end.lastIndexOf('<!--');
    if (start < 0) break;
    end = end.slice(0, start).trimEnd();
  }
  return end.slice(end.lastIndexOf('>') + 1);
}

/** 迭代遍历 preserveOrder 结果，按文档顺序提取 href；达到 limit 后再遇非空 href 即截断。 */
function collectHrefs(parsed: unknown, limit: number): { hrefs: string[]; truncated: boolean } {
  const hrefs: string[] = [];
  const stack: unknown[] = [];
  pushChildren(parsed, stack);
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
    const record = node as OrderedXmlNode;
    const tag = elementTagName(record);
    if (tag === null) continue;
    if (isHrefTag(tag)) {
      const href = decodeXml(collectText(record[tag])).trim();
      if (!href) continue;
      if (hrefs.length >= limit) return { hrefs, truncated: true };
      hrefs.push(href);
      continue;
    }
    pushChildren(record[tag], stack);
  }
  return { hrefs, truncated: false };
}

/** 从 PROPFIND 响应提取 href（大小写不敏感，忽略命名空间前缀）；超条目上限时标记 truncated。 */
export function parsePropfindHrefs(
  body: unknown,
  limit = MAX_LIST_ENTRIES,
): { hrefs: string[]; truncated: boolean } {
  const text = String(body || '');
  // 多状态响应不应携带 DTD/实体声明：fail-closed 交给上层按 list_failed 处理，不展开实体。
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) return failClosedHrefs();
  let parsed: unknown;
  try {
    if (XMLValidator.validate(text) !== true) return failClosedHrefs();
    parsed = PROPFIND_XML_PARSER.parse(text);
  } catch {
    return failClosedHrefs();
  }
  if (!Array.isArray(parsed)) return failClosedHrefs();
  if (!hasSingleRoot(parsed)) return failClosedHrefs();
  if (trailingTextAfterRoot(text).trim()) return failClosedHrefs();
  return collectHrefs(parsed, limit);
}

/** 把服务器 href 映射为配置目录下的单层最终包名；跨源/目录外/临时名一律忽略。 */
export function nameFromHref(href: string, dirUrl: URL): string | null {
  let url: URL;
  try {
    url = new URL(href, dirUrl);
  } catch {
    return null;
  }
  if (!sameOrigin(url, dirUrl)) return null;
  if (url.search || url.hash) return null;
  let pathname: string;
  let dirPath: string;
  try {
    pathname = decodeURIComponent(url.pathname);
    dirPath = decodeURIComponent(dirUrl.pathname);
  } catch {
    return null;
  }
  if (!dirPath.endsWith('/')) dirPath = `${dirPath}/`;
  if (!pathname.startsWith(dirPath)) return null;
  const rest = pathname.slice(dirPath.length);
  if (!rest || rest.includes('/')) return null;
  return parseFinalName(rest) ? rest : null;
}

async function withRetry<T>(
  deps: WebdavDeps,
  deadline: Deadline | undefined,
  run: (attempt: number) => Promise<T>,
): Promise<T> {
  let last: BackupRemoteError | undefined;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    assertWithinDeadline(deps, deadline);
    try {
      return await run(attempt);
    } catch (err) {
      const category = (err as { category?: string } | null)?.category || 'network';
      last =
        err instanceof BackupRemoteError ? err : new BackupRemoteError(category, '网络或证书错误');
      const retryable = (err as { retryable?: unknown } | null)?.retryable;
      if (retryable === false || !isRetryable(category) || attempt >= 2) throw last;
      const remaining = remainingMs(deps, deadline);
      if (remaining <= 0) throw deadlineError();
      const delay = deps.retryDelaysMs[Math.min(attempt, deps.retryDelaysMs.length - 1)];
      await deps.sleep(Math.min(remaining, delay));
    }
  }
  throw last;
}

function deleteUrlRaw(
  deps: WebdavDeps,
  url: URL,
  headers: Record<string, string>,
  deadline: Deadline | undefined,
): Promise<TransportResponse & { url: URL }> {
  return requestWithRedirects(
    deps,
    { url, method: 'DELETE', headers: { ...headers, 'content-length': 0 } },
    { deadline },
  );
}

function deleteObjectRaw(
  deps: WebdavDeps,
  dirUrl: URL,
  name: string,
  headers: Record<string, string>,
  deadline: Deadline | undefined,
): Promise<TransportResponse & { url: URL }> {
  return deleteUrlRaw(deps, objectUrl(dirUrl, name), headers, deadline);
}

function movePlaced(
  deps: WebdavDeps,
  {
    url,
    destination,
    headers,
    deadline,
  }: {
    url: URL;
    destination: string;
    headers: Record<string, string>;
    deadline: Deadline | undefined;
  },
): Promise<TransportResponse & { url: URL }> {
  return requestWithRedirects(
    deps,
    {
      url,
      method: 'MOVE',
      headers: { ...headers, destination, overwrite: 'F', 'content-length': '0' },
    },
    { deadline },
  );
}

async function uploadWith(deps: WebdavDeps, args: UploadArgs): Promise<UploadResult> {
  const parsed = validateRemoteUrl(args.dirUrl.href);
  const finalUrl = objectUrl(parsed, args.filename);
  const tempName = `${args.filename}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  const tempUrl = objectUrl(parsed, tempName);
  const baseHeaders = {
    authorization: basicAuth(args.username, args.password),
    'user-agent': 'subdeck-backup/1',
  };
  const deadline = startDeadline(deps);
  return withRetry<UploadResult>(deps, deadline, async (): Promise<UploadResult> => {
    const put = await requestWithRedirects(
      deps,
      {
        url: tempUrl,
        method: 'PUT',
        headers: {
          ...baseHeaders,
          'content-type': 'application/octet-stream',
          'content-length': String(args.size),
        },
        bodyFactory: () => deps.fsOps.createReadStream(args.filePath),
      },
      { deadline },
    );
    const putUrl = put.url || tempUrl;
    if (put.status < 200 || put.status >= 300) {
      await deleteUrlRaw(deps, putUrl, baseHeaders, deadline).catch((): null => null);
      throw new BackupRemoteError(classifyStatus(put.status), '上传请求失败', {
        status: put.status,
      });
    }
    const move = await movePlaced(deps, {
      url: putUrl,
      destination: finalUrl.href,
      headers: baseHeaders,
      deadline,
    });
    if (move.status < 200 || move.status >= 300) {
      await deleteUrlRaw(deps, putUrl, baseHeaders, deadline).catch((): null => null);
      throw new BackupRemoteError(
        move.status === 412 ? 'server' : classifyStatus(move.status),
        '重命名远程对象失败',
        { status: move.status },
      );
    }
    return { ok: true, category: null, status: move.status };
  }).catch((err) => ({
    ok: false,
    category: (err as { category?: string } | null)?.category || 'network',
    status: Number((err as { status?: unknown } | null)?.status) || 0,
  }));
}

async function listWith(
  deps: WebdavDeps,
  { dirUrl, username, password }: ListArgs,
  deadline: Deadline = startDeadline(deps),
): Promise<FinalName[]> {
  const parsed = validateRemoteUrl(dirUrl.href);
  const response = await requestWithRedirects(
    deps,
    {
      url: parsed,
      method: 'PROPFIND',
      headers: {
        authorization: basicAuth(username, password),
        depth: '1',
        'content-type': 'application/xml; charset=utf-8',
        'content-length': '0',
      },
    },
    { deadline },
  );
  // 响应体被截断时不能把 207 当作完整列表：按 list_failed 处理并跳过清理。
  if (response.truncated) {
    throw new BackupRemoteError('list_failed', '远程列表读取失败', {
      status: response.status,
      retryable: false,
    });
  }
  if (response.status !== 207 && (response.status < 200 || response.status >= 300)) {
    throw new BackupRemoteError('list_failed', '远程列表读取失败', { status: response.status });
  }
  const seen = new Set<string>();
  const files: FinalName[] = [];
  const listed = parsePropfindHrefs(response.body);
  if (listed.truncated) {
    throw new BackupRemoteError('list_failed', '远程列表读取失败', {
      status: response.status,
      retryable: false,
    });
  }
  for (const href of listed.hrefs) {
    const name = nameFromHref(href, parsed);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const info = parseFinalName(name);
    if (info) files.push(info);
  }
  return files.sort(compareOldestFirst);
}

async function pruneWith(deps: WebdavDeps, args: PruneArgs): Promise<PruneResult> {
  const deadline = startDeadline(deps);
  let files: FinalName[];
  try {
    files = await listWith(
      deps,
      { dirUrl: args.dirUrl, username: args.username, password: args.password },
      deadline,
    );
  } catch {
    return { deleted: [], warnings: [{ category: 'list_failed' }] };
  }
  const targets = selectDeletions(files, args.retention, args.currentName);
  const parsed = validateRemoteUrl(args.dirUrl.href);
  const headers = { authorization: basicAuth(args.username, args.password) };
  const deleted: string[] = [];
  let failed = 0;
  for (const target of targets) {
    try {
      const response = await deleteObjectRaw(deps, parsed, target.name, headers, deadline);
      if ((response.status >= 200 && response.status < 300) || response.status === 404) {
        deleted.push(target.name);
      } else {
        failed += 1;
      }
    } catch {
      failed += 1;
    }
  }
  return { deleted, warnings: failed ? [{ category: 'delete_failed', count: failed }] : [] };
}

export function createWebdavClient({
  request = https.request,
  lookup = lookupAddresses,
  sleep = sleepDefault,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  retryDelaysMs = RETRY_DELAYS_MS,
  totalTimeoutMs = DEFAULT_TOTAL_TIMEOUT_MS,
  now = Date.now,
  fsOps = defaultFsOps,
}: WebdavClientOptions = {}): {
  upload(args: UploadArgs): Promise<UploadResult>;
  list(args: ListArgs, deadline?: Deadline): Promise<FinalName[]>;
  prune(args: PruneArgs): Promise<PruneResult>;
  deleteObjectRaw(
    dirUrl: URL,
    name: string,
    headers: Record<string, string>,
  ): Promise<TransportResponse & { url: URL }>;
} {
  const deps: WebdavDeps = {
    request: request as RequestFn,
    lookup,
    sleep,
    timeoutMs,
    retryDelaysMs,
    totalTimeoutMs,
    now,
    fsOps,
  };
  return {
    upload: (args) => uploadWith(deps, args),
    list: (args) => listWith(deps, args),
    prune: (args) => pruneWith(deps, args),
    deleteObjectRaw: (dirUrl, name, headers) =>
      deleteObjectRaw(deps, dirUrl, name, headers, startDeadline(deps)),
  };
}
