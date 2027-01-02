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
import type { FinalName, RetentionWarning } from '../retention.js';
import { defaultFsOps } from '../fs-ops.js';
import type { FsOps } from '../fs-ops.js';
import { objectUrl, validateRemoteUrl, lookupAddresses } from './url.js';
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
import { parsePropfindHrefs, nameFromHref } from './propfind.js';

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

function headerValue(headers: Record<string, unknown> | undefined, name: string): string {
  if (!headers) return '';
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== target) continue;
    if (Array.isArray(value)) return String(value[0] ?? '');
    return value === undefined || value === null ? '' : String(value);
  }
  return '';
}

/**
 * MOVE 结果未知时用 HEAD 核对正式对象是否就是本次上传：双方都有 ETag 时以 ETag 为准，
 * 否则回退 content-length；大小相同但 ETag 不同不得判成功。
 */
async function placedMatchesUpload(
  deps: WebdavDeps,
  finalUrl: URL,
  headers: Record<string, string>,
  deadline: Deadline,
  size: number,
  expectedEtag: string,
): Promise<boolean> {
  try {
    const probe = await requestWithRedirects(
      deps,
      { url: finalUrl, method: 'HEAD', headers },
      { deadline },
    );
    if (probe.status < 200 || probe.status >= 300) return false;
    const probeEtag = headerValue(probe.headers, 'etag').trim();
    if (expectedEtag && probeEtag) return expectedEtag === probeEtag;
    const length = Number(headerValue(probe.headers, 'content-length'));
    return Number.isFinite(length) && length === size;
  } catch {
    return false;
  }
}

interface UploadAttemptContext {
  deps: WebdavDeps;
  args: UploadArgs;
  finalUrl: URL;
  tempUrl: URL;
  baseHeaders: Record<string, string>;
  deadline: Deadline;
  /** 本次上传内是否出现过 MOVE 结果未知（响应丢失）；仅此场景才把 412 + 对象匹配视为幂等成功。 */
  state: { ambiguousMove: boolean };
}

type MoveOutcome =
  { ok: true; move: TransportResponse & { url: URL } } | { ok: false; error: unknown };

async function cleanupTemp(
  deps: WebdavDeps,
  putUrl: URL,
  headers: Record<string, string>,
  deadline: Deadline,
): Promise<void> {
  await deleteUrlRaw(deps, putUrl, headers, deadline).catch((): null => null);
}

function uploadSuccess(status: number): UploadResult {
  return { ok: true, category: null, status };
}

async function settleMovedUpload(
  context: UploadAttemptContext,
  putUrl: URL,
  putEtag: string,
  outcome: MoveOutcome,
): Promise<UploadResult> {
  const { deps, args, finalUrl, baseHeaders, deadline, state } = context;
  const matchFinal = () =>
    placedMatchesUpload(deps, finalUrl, baseHeaders, deadline, args.size, putEtag);
  if (!outcome.ok) {
    // 响应丢失但服务端可能已完成 MOVE：核对正式对象与本次上传匹配才按成功处理。
    state.ambiguousMove = true;
    if (!(await matchFinal())) {
      await cleanupTemp(deps, putUrl, baseHeaders, deadline);
      throw outcome.error;
    }
    await cleanupTemp(deps, putUrl, baseHeaders, deadline);
    return uploadSuccess(200);
  }
  const { move } = outcome;
  if (move.status >= 200 && move.status < 300) return uploadSuccess(move.status);
  // 412 = 目标已存在（Overwrite: F）：仅当本次上传此前出现过结果未知的 MOVE（重试场景）且
  // 正式对象与本次 PUT 匹配时才视为上次已成功；首次即 412 说明目标原本就存在，直接失败不重试。
  if (move.status === 412 && state.ambiguousMove && (await matchFinal())) {
    await cleanupTemp(deps, putUrl, baseHeaders, deadline);
    return uploadSuccess(200);
  }
  await cleanupTemp(deps, putUrl, baseHeaders, deadline);
  throw new BackupRemoteError(
    move.status === 412 ? 'server' : classifyStatus(move.status),
    '重命名远程对象失败',
    { status: move.status, retryable: move.status !== 412 },
  );
}

async function uploadAttempt({
  deps,
  args,
  finalUrl,
  tempUrl,
  baseHeaders,
  deadline,
  state,
}: UploadAttemptContext): Promise<UploadResult> {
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
    await cleanupTemp(deps, putUrl, baseHeaders, deadline);
    throw new BackupRemoteError(classifyStatus(put.status), '上传请求失败', {
      status: put.status,
    });
  }
  let outcome: MoveOutcome;
  try {
    outcome = {
      ok: true,
      move: await movePlaced(deps, {
        url: putUrl,
        destination: finalUrl.href,
        headers: baseHeaders,
        deadline,
      }),
    };
  } catch (error) {
    outcome = { ok: false, error };
  }
  return settleMovedUpload(
    { deps, args, finalUrl, tempUrl, baseHeaders, deadline, state },
    putUrl,
    headerValue(put.headers, 'etag').trim(),
    outcome,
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
  const context: UploadAttemptContext = {
    deps,
    args,
    finalUrl,
    tempUrl,
    baseHeaders,
    deadline,
    state: { ambiguousMove: false },
  };
  return withRetry<UploadResult>(deps, deadline, () => uploadAttempt(context)).catch((err) => ({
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
