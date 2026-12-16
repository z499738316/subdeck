/*
 * WebDAV 传输层（R12/R13/R15）：固定已校验地址、同源重定向逐跳复检、
 * 响应体硬上限（超限即销毁请求）与单次操作总 deadline（可注入时钟）。
 */
import { MAX_REMOTE_URL_LENGTH, pinAddress } from './url.js';
import type { BackupReadStream } from '../fs-ops.js';
import type { LookupFn, PinnedAddress } from './url.js';

export type ResponseView = {
  statusCode?: number;
  headers?: Record<string, unknown>;
  on(event: 'data', listener: (chunk: Buffer | string) => void): unknown;
  on(event: 'end' | 'error' | 'close', listener: () => void): unknown;
  destroy(): unknown;
};
export type RequestView = {
  on(event: 'error', listener: (err: Error) => void): unknown;
  setTimeout(ms: number, callback: () => void): unknown;
  destroy(error?: Error): unknown;
  end(): unknown;
};
export type RequestHeaders = Record<string, string | number>;
export type RequestOptionsView = {
  timeout: number;
  rejectUnauthorized: boolean;
  servername?: string;
  method?: string;
  headers?: Record<string, string | number | string[] | undefined>;
  lookup(
    hostname: string,
    lookupOptions: { all?: boolean },
    callback: (err: Error | null, address: string | PinnedAddress[], family?: number) => void,
  ): void;
};
export type RequestFn = (
  url: URL,
  options: RequestOptionsView,
  callback: (response: ResponseView) => void,
) => RequestView;
export type Deadline = { at: number };
export type TransportClient = {
  request: RequestFn;
  lookup: LookupFn;
  timeoutMs: number;
  totalTimeoutMs: number;
  now: () => number;
};
export type TransportResponse = {
  status: number;
  headers: Record<string, unknown>;
  body: string;
  truncated: boolean;
};
export type RedirectOptions = {
  url: URL;
  method: string;
  headers: RequestHeaders;
  bodyFactory?: (() => BackupReadStream) | undefined;
  deadline?: Deadline;
};

export const DEFAULT_TOTAL_TIMEOUT_MS = 10 * 60_000;
export const MAX_RESPONSE_BYTES = 1024 * 1024;

export class BackupRemoteError extends Error {
  declare category: string;
  declare status: number;
  declare retryable: boolean;

  constructor(
    category: string,
    message: string,
    { status = 0, retryable = true }: { status?: number; retryable?: boolean } = {},
  ) {
    super(message);
    this.name = 'BackupRemoteError';
    this.category = category;
    this.status = status;
    this.retryable = retryable;
  }
}

export function startDeadline(deps: { now: () => number; totalTimeoutMs: number }): Deadline {
  return { at: deps.now() + deps.totalTimeoutMs };
}

export function remainingMs(
  deps: { now: () => number },
  deadline: Deadline | null | undefined,
): number {
  return deadline ? deadline.at - deps.now() : Number.POSITIVE_INFINITY;
}

export function deadlineError(): BackupRemoteError {
  return new BackupRemoteError('timeout', '远程操作超时', { retryable: false });
}

export function assertWithinDeadline(
  deps: { now: () => number },
  deadline: Deadline | null | undefined,
): number {
  const remaining = remainingMs(deps, deadline);
  if (remaining <= 0) throw deadlineError();
  return remaining;
}

/** 收集响应体；达到上限立即销毁响应/中止传输，并标记 truncated（不再继续消费）。 */
export function collectBody(
  response: ResponseView,
  limit: number,
): Promise<{ body: string; truncated: boolean }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let truncated = false;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve({ body: Buffer.concat(chunks).toString('utf8'), truncated });
    };
    response.on('data', (chunk: Buffer | string) => {
      if (done) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (size + buffer.length <= limit) {
        chunks.push(buffer);
        size += buffer.length;
        return;
      }
      const piece = buffer.subarray(0, limit - size);
      if (piece.length) chunks.push(piece);
      size = limit;
      truncated = true;
      finish();
      response.destroy();
    });
    response.on('end', finish);
    response.on('error', finish);
    response.on('close', finish);
  });
}

function buildRequestOptions(
  url: URL,
  pinned: PinnedAddress,
  timeoutMs: number,
): RequestOptionsView {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  return {
    timeout: timeoutMs,
    rejectUnauthorized: true,
    // SNI 用域名；字面量 IP 不发送 SNI，证书仍按域名/IP 校验。
    ...(url.hostname.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(host)
      ? {}
      : { servername: host }),
    lookup(hostname, lookupOptions, callback) {
      if (lookupOptions?.all) {
        callback(null, [{ address: pinned.address, family: pinned.family }]);
        return;
      }
      callback(null, pinned.address, pinned.family);
    },
  };
}

type RequestState = {
  settled: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  deadlineHit: boolean;
  stream: BackupReadStream | null;
  response: ResponseView | null;
};

function armDeadline(req: RequestView, state: RequestState, timeoutMs: number): void {
  state.timer = setTimeout(() => {
    state.deadlineHit = true;
    const err = new Error('backup deadline') as Error & { code?: string };
    err.code = 'BACKUP_DEADLINE';
    try {
      state.response?.destroy();
    } catch {
      /* ignore */
    }
    req.destroy(err);
  }, timeoutMs);
  state.timer.unref?.();
}

function pipeBody(
  req: RequestView,
  state: RequestState,
  bodyFactory: (() => BackupReadStream) | undefined,
  rejectWith: (err: unknown) => void,
): void {
  if (!bodyFactory) {
    req.end();
    return;
  }
  try {
    state.stream = bodyFactory();
  } catch {
    req.destroy();
    rejectWith(new BackupRemoteError('network', '读取备份包失败'));
    return;
  }
  state.stream.on('error', rejectWith);
  state.stream.pipe(req);
}

type SendPinnedRequestArgs = {
  request: RequestFn;
  url: URL;
  options: RequestOptionsView;
  method: string;
  headers: RequestHeaders;
  bodyFactory: (() => BackupReadStream) | undefined;
  timeoutMs: number;
};

function sendPinnedRequest(args: SendPinnedRequestArgs): Promise<TransportResponse> {
  const { request, url, options, method, headers, bodyFactory, timeoutMs } = args;
  return new Promise((resolve, reject) => {
    const state: RequestState = {
      settled: false,
      timer: null,
      deadlineHit: false,
      stream: null,
      response: null,
    };
    const settle = <T>(fn: (value: T) => void, value: T): void => {
      if (state.settled) return;
      state.settled = true;
      if (state.timer) clearTimeout(state.timer);
      fn(value);
    };
    const rejectWith = (err: unknown): void => {
      try {
        state.stream?.destroy();
      } catch {
        /* ignore */
      }
      settle(
        reject,
        err instanceof BackupRemoteError ? err : new BackupRemoteError('network', '网络或证书错误'),
      );
    };
    const onResponse = (response: ResponseView): void => {
      state.response = response;
      collectBody(response, MAX_RESPONSE_BYTES).then(({ body, truncated }) => {
        if (state.deadlineHit) return settle(reject, deadlineError());
        settle(resolve, {
          status: Number(response.statusCode) || 0,
          headers: response.headers || {},
          body,
          truncated,
        });
      });
    };
    let req: RequestView;
    try {
      req = request(url, { ...options, method, headers }, onResponse);
    } catch {
      rejectWith(new BackupRemoteError('network', '网络或证书错误'));
      return;
    }
    req.on('error', (err) => {
      rejectWith(
        state.deadlineHit || (err as Error & { code?: string })?.code === 'BACKUP_DEADLINE'
          ? deadlineError()
          : err,
      );
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    armDeadline(req, state, timeoutMs);
    pipeBody(req, state, bodyFactory, rejectWith);
  });
}

/*** 单次请求：解析 DNS 并把连接固定到已校验地址；不跟随重定向。 */
async function requestOnce(
  client: TransportClient,
  { url, method, headers, bodyFactory, deadline }: RedirectOptions,
): Promise<TransportResponse> {
  let pinned: PinnedAddress;
  try {
    pinned = await pinAddress(url, { lookup: client.lookup });
  } catch (err) {
    // 解析到私网/内部地址是确定性拒绝，不重试（避免 30s/120s 空等）。
    if ((err as { name?: unknown } | null)?.name === 'BackupUrlError') {
      throw new BackupRemoteError('network', '网络或证书错误', { retryable: false });
    }
    throw err;
  }
  const remaining = assertWithinDeadline(client, deadline);
  const timeoutMs = Math.min(client.timeoutMs, remaining);
  const options = buildRequestOptions(url, pinned, timeoutMs);
  return sendPinnedRequest({
    request: client.request,
    url,
    options,
    method,
    headers,
    bodyFactory,
    timeoutMs,
  });
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/**
 * 请求并逐跳复检重定向：只允许同源 https；任何跨源/降级/私网跳转按 unsafe_redirect 失败。
 * 凭据只会发送给配置 origin；每跳都受同一总 deadline 约束。
 */
export async function requestWithRedirects(
  client: TransportClient,
  options: RedirectOptions,
  { maxRedirects = 3, deadline }: { maxRedirects?: number; deadline?: Deadline } = {},
): Promise<TransportResponse & { url: URL }> {
  let current = options.url;
  const baseOrigin = options.url.origin;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const response = await requestOnce(client, { ...options, url: current, deadline });
    if (!isRedirect(response.status)) return { ...response, url: current };
    const location = response.headers?.location;
    if (!location || typeof location !== 'string') {
      throw new BackupRemoteError('unsafe_redirect', '重定向地址被拒绝', {
        status: response.status,
      });
    }
    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      throw new BackupRemoteError('unsafe_redirect', '重定向地址被拒绝', {
        status: response.status,
      });
    }
    if (
      next.protocol !== 'https:' ||
      next.origin !== baseOrigin ||
      next.username ||
      next.password ||
      next.search ||
      next.hash ||
      next.href.length > MAX_REMOTE_URL_LENGTH
    ) {
      throw new BackupRemoteError('unsafe_redirect', '重定向地址被拒绝', {
        status: response.status,
      });
    }
    current = next;
  }
  throw new BackupRemoteError('unsafe_redirect', '重定向地址被拒绝');
}
