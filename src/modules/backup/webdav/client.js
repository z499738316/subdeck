/*
 * WebDAV 客户端（R11–R15）：HTTPS + Basic Auth；每次请求重新解析并固定地址；
 * 同源重定向逐跳复检，跨源/降级按 unsafe_redirect 失败且不发送凭据；
 * 上传用唯一临时名 → MOVE 正式名（Overwrite: F），失败清理临时对象；
 * 保留只 DELETE 配置 origin + 配置目录 + 前缀匹配对象，列举失败/截断不删除。
 * 401/403/404/413 不重试；429/5xx/408/网络最多 3 次（30s/120s）；单次上传/列举/清理有总 deadline。
 */
import crypto from 'node:crypto';
import https from 'node:https';
import { parseFinalName, selectDeletions, compareOldestFirst } from '../retention.js';
import { defaultFsOps } from '../fs-ops.js';
import { objectUrl, sameOrigin, validateRemoteUrl, lookupAddresses } from './url.js';
import {
  BackupRemoteError,
  DEFAULT_TOTAL_TIMEOUT_MS,
  requestWithRedirects,
  startDeadline,
  remainingMs,
  deadlineError,
  assertWithinDeadline,
} from './transport.js';

export const RETRY_DELAYS_MS = Object.freeze([30_000, 120_000]);
const RETRY_CATEGORIES = new Set(['rate_limited', 'server', 'network']);
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_LIST_ENTRIES = 1000;

export { BackupRemoteError, DEFAULT_TOTAL_TIMEOUT_MS };

export function classifyStatus(status) {
  const code = Number(status) || 0;
  if (code === 401 || code === 403) return 'auth';
  if (code === 404) return 'not_found';
  if (code === 413) return 'too_large';
  if (code === 429) return 'rate_limited';
  if (code === 408 || (code >= 500 && code <= 599)) return 'server';
  if (code >= 400 && code <= 499) return 'server';
  return 'unknown';
}

export function isRetryable(category) {
  return RETRY_CATEGORIES.has(category);
}

function basicAuth(username, password) {
  return `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
}

function sleepDefault(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function decodeXml(value) {
  return String(value)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

/** 从 PROPFIND 响应提取 href（大小写不敏感，忽略命名空间前缀）；超条目上限时标记 truncated。 */
export function parsePropfindHrefs(body, limit = MAX_LIST_ENTRIES) {
  const hrefs = [];
  let truncated = false;
  const pattern = /<(?:\w+:)?href\b[^>]*>([\s\S]*?)<\/(?:\w+:)?href>/gi;
  for (const match of String(body || '').matchAll(pattern)) {
    const href = decodeXml(match[1]).trim();
    if (!href) continue;
    if (hrefs.length >= limit) {
      truncated = true;
      break;
    }
    hrefs.push(href);
  }
  return { hrefs, truncated };
}

/** 把服务器 href 映射为配置目录下的单层最终包名；跨源/目录外/临时名一律忽略。 */
export function nameFromHref(href, dirUrl) {
  let url;
  try {
    url = new URL(href, dirUrl);
  } catch {
    return null;
  }
  if (!sameOrigin(url, dirUrl)) return null;
  if (url.search || url.hash) return null;
  let pathname;
  let dirPath;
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

async function withRetry(deps, deadline, run) {
  let last;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    assertWithinDeadline(deps, deadline);
    try {
      return await run(attempt);
    } catch (err) {
      const category = err?.category || 'network';
      last =
        err instanceof BackupRemoteError ? err : new BackupRemoteError(category, '网络或证书错误');
      if (err?.retryable === false || !isRetryable(category) || attempt >= 2) throw last;
      const remaining = remainingMs(deps, deadline);
      if (remaining <= 0) throw deadlineError();
      const delay = deps.retryDelaysMs[Math.min(attempt, deps.retryDelaysMs.length - 1)];
      await deps.sleep(Math.min(remaining, delay));
    }
  }
  throw last;
}

function deleteUrlRaw(deps, url, headers, deadline) {
  return requestWithRedirects(
    deps,
    { url, method: 'DELETE', headers: { ...headers, 'content-length': 0 } },
    { deadline },
  );
}

function deleteObjectRaw(deps, dirUrl, name, headers, deadline) {
  return deleteUrlRaw(deps, objectUrl(dirUrl, name), headers, deadline);
}

function movePlaced(deps, { url, destination, headers, deadline }) {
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

async function uploadWith(deps, { dirUrl, filename, filePath, size, username, password }) {
  const parsed = validateRemoteUrl(dirUrl.href);
  const finalUrl = objectUrl(parsed, filename);
  const tempName = `${filename}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  const tempUrl = objectUrl(parsed, tempName);
  const baseHeaders = {
    authorization: basicAuth(username, password),
    'user-agent': 'subdeck-backup/1',
  };
  const deadline = startDeadline(deps);
  return withRetry(deps, deadline, async () => {
    const put = await requestWithRedirects(
      deps,
      {
        url: tempUrl,
        method: 'PUT',
        headers: {
          ...baseHeaders,
          'content-type': 'application/octet-stream',
          'content-length': String(size),
        },
        bodyFactory: () => deps.fsOps.createReadStream(filePath),
      },
      { deadline },
    );
    const putUrl = put.url || tempUrl;
    if (put.status < 200 || put.status >= 300) {
      await deleteUrlRaw(deps, putUrl, baseHeaders, deadline).catch(() => null);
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
      await deleteUrlRaw(deps, putUrl, baseHeaders, deadline).catch(() => null);
      throw new BackupRemoteError(
        move.status === 412 ? 'server' : classifyStatus(move.status),
        '重命名远程对象失败',
        { status: move.status },
      );
    }
    return { ok: true, category: null, status: move.status };
  }).catch((err) => ({
    ok: false,
    category: err?.category || 'network',
    status: Number(err?.status) || 0,
  }));
}

async function listWith(deps, { dirUrl, username, password }, deadline = startDeadline(deps)) {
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
  const seen = new Set();
  const files = [];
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

async function pruneWith(deps, { dirUrl, retention, currentName, username, password }) {
  const deadline = startDeadline(deps);
  let files;
  try {
    files = await listWith(deps, { dirUrl, username, password }, deadline);
  } catch {
    return { deleted: [], warnings: [{ category: 'list_failed' }] };
  }
  const targets = selectDeletions(files, retention, currentName);
  const parsed = validateRemoteUrl(dirUrl.href);
  const headers = { authorization: basicAuth(username, password) };
  const deleted = [];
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

/**
 * @param {{request?:Function, lookup?:Function, sleep?:Function, timeoutMs?:number,
 *          retryDelaysMs?:number[], totalTimeoutMs?:number, now?:Function,
 *          fsOps?:object}} deps
 */
export function createWebdavClient({
  request = https.request,
  lookup = lookupAddresses,
  sleep = sleepDefault,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  retryDelaysMs = RETRY_DELAYS_MS,
  totalTimeoutMs = DEFAULT_TOTAL_TIMEOUT_MS,
  now = Date.now,
  fsOps = defaultFsOps,
} = {}) {
  const deps = { request, lookup, sleep, timeoutMs, retryDelaysMs, totalTimeoutMs, now, fsOps };
  return {
    upload: (args) => uploadWith(deps, args),
    list: (args) => listWith(deps, args),
    prune: (args) => pruneWith(deps, args),
    deleteObjectRaw: (dirUrl, name, headers) =>
      deleteObjectRaw(deps, dirUrl, name, headers, startDeadline(deps)),
  };
}
