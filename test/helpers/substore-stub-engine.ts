// Sub-Store 内部 API 的本机桩引擎（仅测试使用，监听 127.0.0.1 随机端口）。
// 覆盖 Sub-Deck adapter 用到的接口；不访问外网、不读取真实数据。
import http from 'node:http';
import type { AddressInfo } from 'node:net';

type SubstoreRecord = Record<string, unknown>;

interface SubstoreRequestEntry {
  method: string | undefined;
  pathname: string;
  search: string;
  body: SubstoreRecord | null;
}

interface SubstoreBehavior {
  kind?: string;
  method?: string;
  pathPrefix?: string;
  collection?: string;
  target?: string;
  skipWhenIgnoreFailedRemoteSub?: boolean;
  delayMs?: number;
  afterDelayStatus?: number;
  status?: number;
  message?: string;
  details?: unknown;
  body?: string;
  contentType?: string;
}

interface SubstoreStubState {
  subscriptions: SubstoreRecord[];
  collections: SubstoreRecord[];
  requests: SubstoreRequestEntry[];
  behavior: SubstoreBehavior | null;
  downloadBody?: string;
  downloadBodies?: Record<string, string>;
}

function sendJson(res: http.ServerResponse, status: number, data: unknown) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendText(
  res: http.ServerResponse,
  status: number,
  body: string,
  contentType = 'text/plain; charset=utf-8',
) {
  res.writeHead(status, { 'content-type': contentType, 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

async function readBody(req: http.IncomingMessage): Promise<SubstoreRecord> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

function matchBehavior(
  behavior: SubstoreBehavior | null,
  pathname: string,
  url: URL,
  method?: string,
): SubstoreBehavior | null {
  if (!behavior) return null;
  if (behavior.method && String(method || '').toUpperCase() !== behavior.method.toUpperCase()) {
    return null;
  }
  if (behavior.pathPrefix && !pathname.startsWith(behavior.pathPrefix)) return null;
  // 按聚合内部集合名隔离：只让某个聚合的下载失败（AC-07 跨聚合隔离）。
  if (behavior.collection && !pathname.includes(`/download/collection/${behavior.collection}`)) {
    return null;
  }
  // 按引擎 target 隔离：只让某个格式失败（多格式隔离）。
  if (behavior.target && url.searchParams.get('target') !== behavior.target) return null;
  // 模拟单个成员失效：严格下载失败，带 ignoreFailedRemoteSub 的容错下载成功。
  if (
    behavior.skipWhenIgnoreFailedRemoteSub &&
    url.searchParams.get('ignoreFailedRemoteSub') === 'true'
  ) {
    return null;
  }
  return behavior;
}

function delayOrAbort(ms: number, res: http.ServerResponse): Promise<boolean> {
  return new Promise((resolve) => {
    if (res.destroyed) {
      resolve(true);
      return;
    }
    let settled = false;
    const finish = (aborted: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      res.removeListener('close', onClose);
      resolve(aborted);
    };
    const timer = setTimeout(() => finish(false), ms);
    const onClose = (): void => {
      if (!res.writableEnded) finish(true);
    };
    res.on('close', onClose);
  });
}

async function applyBehavior(behavior: SubstoreBehavior | null, res: http.ServerResponse) {
  if (!behavior) return false;
  if (behavior.kind === 'delay') {
    const aborted = await delayOrAbort(behavior.delayMs ?? 0, res);
    if (aborted) return true;
    if (behavior.afterDelayStatus) {
      try {
        sendJson(res, behavior.afterDelayStatus, {
          status: 'failed',
          error: { message: 'stub delayed error' },
        });
      } catch {
        /* 客户端可能已超时断开 */
      }
      return true;
    }
    return false;
  }
  if (behavior.kind === 'http-error') {
    sendJson(res, behavior.status || 500, {
      status: 'failed',
      error: { message: behavior.message || 'stub upstream error', details: behavior.details },
    });
    return true;
  }
  if (behavior.kind === 'raw') {
    sendText(res, behavior.status || 200, behavior.body ?? '', behavior.contentType);
    return true;
  }
  if (behavior.kind === 'envelope-error') {
    sendJson(res, 200, {
      status: 'failed',
      error: { message: behavior.message || 'stub 读取失败' },
    });
    return true;
  }
  return false;
}

/**
 * 启动桩引擎。
 * - state.subscriptions / state.collections：可变内存数据；
 * - state.behavior：可选 { kind, pathPrefix, ... }，按 URL 前缀注入失败/延迟；
 * - state.requests：按顺序记录 { method, pathname, search, body }；
 * - state.downloadBody：可选自定义下载内容（默认按 target 生成可断言文本）。
 */
async function handleSubscriptions(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  body: SubstoreRecord | null,
  state: SubstoreStubState,
): Promise<boolean> {
  const method = req.method;
  if (method === 'GET' && pathname === '/api/subs') {
    sendJson(res, 200, { status: 'success', data: state.subscriptions });
    return true;
  }
  if (method === 'POST' && pathname === '/api/subs') {
    if (body === null) {
      sendJson(res, 400, { status: 'failed', error: { message: 'missing body' } });
      return true;
    }
    state.subscriptions.push({ ...body });
    sendJson(res, 200, { status: 'success', data: body });
    return true;
  }
  if ((method === 'PATCH' || method === 'DELETE') && pathname.startsWith('/api/sub/')) {
    const name = pathname.slice('/api/sub/'.length);
    const item = state.subscriptions.find((entry) => entry.name === name);
    if (method === 'PATCH') {
      if (!item) {
        sendJson(res, 404, { status: 'failed', error: { message: 'not found' } });
        return true;
      }
      Object.assign(item, body);
      sendJson(res, 200, { status: 'success', data: item });
      return true;
    }
    const before = state.subscriptions.length;
    state.subscriptions = state.subscriptions.filter((entry) => entry.name !== name);
    if (state.subscriptions.length === before) {
      sendJson(res, 404, { status: 'failed', error: { message: 'not found' } });
      return true;
    }
    sendJson(res, 200, { status: 'success', data: {} });
    return true;
  }
  return false;
}

function handleCollections(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  body: SubstoreRecord | null,
  state: SubstoreStubState,
): boolean {
  const method = req.method;
  if (method === 'GET' && pathname === '/api/collections') {
    sendJson(res, 200, { status: 'success', data: state.collections });
    return true;
  }
  if (method === 'POST' && pathname === '/api/collections') {
    if (body === null) {
      sendJson(res, 400, { status: 'failed', error: { message: 'missing body' } });
      return true;
    }
    if (!state.collections.some((entry) => entry.name === body.name)) {
      state.collections.push(body);
    }
    sendJson(res, 200, { status: 'success', data: body });
    return true;
  }
  if ((method === 'PATCH' || method === 'DELETE') && pathname.startsWith('/api/collection/')) {
    const name = pathname.slice('/api/collection/'.length);
    const item = state.collections.find((entry) => entry.name === name);
    if (method === 'PATCH') {
      if (!item) {
        sendJson(res, 404, { status: 'failed', error: { message: 'not found' } });
        return true;
      }
      Object.assign(item, body);
      sendJson(res, 200, { status: 'success', data: item });
      return true;
    }
    state.collections = state.collections.filter((entry) => entry.name !== name);
    sendJson(res, 200, { status: 'success', data: {} });
    return true;
  }
  return false;
}

function handlePreview(req: http.IncomingMessage, res: http.ServerResponse, pathname: string) {
  if (req.method !== 'POST' || pathname !== '/api/preview/sub') return false;
  sendJson(res, 200, {
    status: 'success',
    data: { original: [{ name: 'a' }, { name: 'b' }], processed: [{ name: 'a' }] },
  });
  return true;
}

function handleDownload(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  url: URL,
  state: SubstoreStubState,
) {
  if (req.method !== 'GET' || !pathname.startsWith('/download/collection/')) return false;
  const target = url.searchParams.get('target') || '';
  // 按 target 定制正文（如 shadowrocket 映射 V2Ray 的 base64），未命中回退 downloadBody。
  const body = state.downloadBodies?.[target] ?? state.downloadBody;
  sendText(res, 200, body || `proxies: []\n# target=${target}\n`, 'text/yaml; charset=utf-8');
  return true;
}

function createStubRequestHandler(state: SubstoreStubState) {
  return async (req: http.IncomingMessage, res: http.ServerResponse) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = decodeURIComponent(url.pathname);
      let body: SubstoreRecord | null = null;
      if (req.method === 'POST' || req.method === 'PATCH' || req.method === 'PUT') {
        body = await readBody(req);
      }
      state.requests.push({ method: req.method, pathname, search: url.search, body });
      const behavior = matchBehavior(state.behavior, pathname, url, req.method);
      if (await applyBehavior(behavior, res)) return;
      if (await handleSubscriptions(req, res, pathname, body, state)) return;
      if (handleCollections(req, res, pathname, body, state)) return;
      if (handlePreview(req, res, pathname)) return;
      if (handleDownload(req, res, pathname, url, state)) return;
      sendJson(res, 404, { status: 'failed', error: { message: `unhandled ${pathname}` } });
    } catch (err) {
      sendJson(res, 500, {
        status: 'failed',
        error: { message: err instanceof Error ? err.message : undefined },
      });
    }
  };
}

/**
 * 启动桩引擎。
 * - state.subscriptions / state.collections：可变内存数据；
 * - state.behavior：可选 { kind, pathPrefix, ... }，按 URL 前缀注入失败/延迟；
 * - state.requests：按顺序记录 { method, pathname, search, body }；
 * - state.downloadBody：可选自定义下载内容（默认按 target 生成可断言文本）；
 * - state.downloadBodies：可选按 target 定制下载内容，优先于 downloadBody。
 */
export async function startSubstoreStub({
  subscriptions = [],
  collections = [],
}: { subscriptions?: SubstoreRecord[]; collections?: SubstoreRecord[] } = {}) {
  const state: SubstoreStubState = {
    subscriptions: subscriptions.map((item) => ({ ...item })),
    collections: collections.map((item) => ({ ...item })),
    requests: [],
    behavior: null,
    downloadBody: '',
    downloadBodies: {},
  };
  const server = http.createServer(createStubRequestHandler(state));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let closed = false;
  return {
    origin,
    state,
    requestsFor(prefix: string) {
      return state.requests.filter((entry) => entry.pathname.startsWith(prefix));
    },
    resetRequests() {
      state.requests = [];
    },
    setBehavior(behavior: SubstoreBehavior | null) {
      state.behavior = behavior;
    },
    async close() {
      if (closed) return;
      closed = true;
      await new Promise<void>((resolve) => server.close(resolve as () => void));
    },
  };
}
