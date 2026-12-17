/*
 * B3b 外部依赖 stub：HTTP fake server、Sub-Store 引擎 stub、fetch 毒化、env 恢复。
 * 只用 127.0.0.1 随机端口；测试断言 0 真实外网请求。
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

interface FakeResponse {
  status?: number;
  body?: string;
  headers?: Record<string, string>;
  contentType?: string;
}

interface FakeRequestRecord {
  method: string | undefined;
  path: string;
  query: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

interface FakeServerContext {
  url: URL;
  body: string;
}

type FakeHandler = (
  req: http.IncomingMessage,
  ctx: FakeServerContext,
) => FakeResponse | undefined | Promise<FakeResponse | undefined>;

interface SubstoreStubFailure {
  status?: number;
  body?: string;
  method?: string;
  pathPrefix?: string;
}

interface SubstoreStubOptions {
  subscriptions?: Array<Record<string, unknown>>;
  collections?: Array<Record<string, unknown>>;
  downloads?: Record<string, string>;
  failure?: SubstoreStubFailure | null;
}

interface SubstoreStubState {
  subscriptions: Array<Record<string, unknown>>;
  collections: Array<Record<string, unknown>>;
  downloads: Record<string, string>;
  failure: SubstoreStubFailure | null;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function writeResponse(res: http.ServerResponse, result: FakeResponse | undefined) {
  const status = Number(result?.status) || 200;
  const body = result?.body === undefined ? '' : String(result.body);
  res.writeHead(status, {
    'content-type': result?.contentType || 'application/json; charset=utf-8',
    ...(result?.headers || {}),
  });
  res.end(body);
}

/**
 * 本地 HTTP stub。handler(req, { url, body }) 返回 { status, body, headers, contentType }；
 * 返回 undefined 时按 200 空体。记录每个请求供断言。
 */
export async function startFakeServer(handler: FakeHandler): Promise<{
  url: string;
  requests: FakeRequestRecord[];
  close: () => Promise<void>;
}> {
  const requests: FakeRequestRecord[] = [];
  const server = http.createServer(async (req, res) => {
    const body = await readBody(req);
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const record: FakeRequestRecord = {
      method: req.method,
      path: url.pathname,
      query: url.search,
      headers: req.headers,
      body,
    };
    requests.push(record);
    try {
      writeResponse(res, await handler(req, { url, body }));
    } catch (err) {
      const message =
        typeof err === 'object' && err !== null && 'message' in err ? err.message : undefined;
      writeResponse(res, { status: 500, body: String(message || 'stub error') });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    async close() {
      await new Promise<void>((resolve) => server.close(resolve as () => void));
    },
  };
}

function envelope(data: unknown): string {
  return JSON.stringify({ status: 'success', data });
}

/**
 * Sub-Store 引擎 stub：内存订阅/组合订阅 + /download/collection 文本。
 * state.subscriptions / state.collections 可直接改成测试需要的形状。
 */
function stubFailure(state: SubstoreStubState, req: { method?: string }, url: URL) {
  if (!state.failure) return null;
  if (state.failure.method && req.method !== state.failure.method) return null;
  if (state.failure.pathPrefix && !url.pathname.startsWith(state.failure.pathPrefix)) return null;
  return { status: state.failure.status || 500, body: state.failure.body || 'engine error' };
}

function handleStubSub(
  state: SubstoreStubState,
  pathname: string,
  method: string,
  payload: Record<string, unknown>,
) {
  if (pathname === '/api/subs' && method === 'GET') return { body: envelope(state.subscriptions) };
  if (pathname === '/api/subs' && method === 'POST') {
    state.subscriptions.push({ ...payload });
    return { body: envelope(payload) };
  }
  const match = /^\/api\/sub\/(.+)$/.exec(pathname);
  if (!match) return null;
  const name = decodeURIComponent(match[1]);
  const index = state.subscriptions.findIndex((item) => item.name === name);
  if (index < 0) return { status: 404, body: 'not found', contentType: 'text/html' };
  if (method === 'GET') return { body: envelope(state.subscriptions[index]) };
  if (method === 'PATCH' || method === 'PUT') {
    state.subscriptions[index] = { ...state.subscriptions[index], ...payload };
    return { body: envelope(state.subscriptions[index]) };
  }
  if (method === 'DELETE') {
    state.subscriptions.splice(index, 1);
    return { body: envelope({}) };
  }
  return null;
}

function handleStubCollection(
  state: SubstoreStubState,
  pathname: string,
  method: string,
  payload: Record<string, unknown>,
) {
  if (pathname === '/api/collections' && method === 'GET')
    return { body: envelope(state.collections) };
  if (pathname === '/api/collections' && method === 'POST') {
    state.collections.push({ ...payload });
    return { body: envelope(payload) };
  }
  const match = /^\/api\/collection\/(.+)$/.exec(pathname);
  if (!match || (method !== 'PATCH' && method !== 'DELETE')) return null;
  const name = decodeURIComponent(match[1]);
  if (method === 'PATCH') {
    const target = state.collections.find((item) => item.name === name);
    if (!target) return { status: 404, body: 'not found', contentType: 'text/plain' };
    Object.assign(target, payload);
    return { body: envelope(target) };
  }
  state.collections = state.collections.filter((item) => item.name !== name);
  return { body: envelope({}) };
}

function handleStubDownload(state: SubstoreStubState, pathname: string) {
  const match = /^\/download\/collection\/(.+)$/.exec(pathname);
  if (!match) return null;
  const name = decodeURIComponent(match[1]);
  return {
    body: state.downloads[name] || 'proxies:\n  - {name: fixture-node}\n',
    contentType: 'text/yaml; charset=utf-8',
  };
}

export async function startSubstoreStub(options: SubstoreStubOptions = {}) {
  const state: SubstoreStubState = {
    subscriptions: options.subscriptions ? options.subscriptions.map((item) => ({ ...item })) : [],
    collections: options.collections ? options.collections.map((item) => ({ ...item })) : [],
    downloads: options.downloads || {},
    failure: options.failure || null,
  };
  const server = await startFakeServer((req, { url, body }) => {
    const failure = stubFailure(state, req, url);
    if (failure) return failure;
    const payload = body ? JSON.parse(body) : {};
    return (
      handleStubSub(state, url.pathname, req.method || 'GET', payload) ||
      handleStubCollection(state, url.pathname, req.method || 'GET', payload) ||
      handleStubDownload(state, url.pathname) || {
        status: 404,
        body: 'not found',
        contentType: 'text/plain',
      }
    );
  });
  return { ...server, state };
}

/** 把 globalThis.fetch 换成记录并抛错的函数；返回 calls 与 restore。 */
export function poisonFetch(): { calls: string[]; restore: () => void } {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = async (url: string | URL | Request) => {
    calls.push(String(url));
    throw new Error('unexpected external fetch');
  };
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

/** 保存/恢复指定环境变量；fn 内异常也会恢复。 */
export async function withEnv<T>(
  values: Record<string, string | undefined>,
  fn: () => T | Promise<T>,
): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(values)) {
    saved.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = String(value);
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}
