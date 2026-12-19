/* 本地 mock SSE/HTTP 上游（127.0.0.1:0）：命中记录、abort 记录、流式/错误/重定向/大响应夹具。 */
import http from 'node:http';
import type net from 'node:net';

export interface MockHit {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  bodyLength: number;
  bodyText: string;
  aborted?: boolean;
}

export interface MockUpstream {
  port: number;
  baseUrl: string;
  hits: MockHit[];
  aborted: string[];
  server: http.Server;
}

export interface MockUpstreamOptions {
  delayMs?: number;
  bigBytes?: number;
}

function collectBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', () => resolve(Buffer.concat(chunks)));
    req.on('aborted', () => resolve(Buffer.concat(chunks)));
  });
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  payload: unknown,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(payload));
}

function openAiError(code: string, type: string, message: string): unknown {
  return { error: { message, type, param: null, code } };
}

function writeSseChunks(res: http.ServerResponse, model: string, delayMs: number): void {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const pieces = ['Hello', ' ', 'world'];
  let index = 0;
  const timer = setInterval(() => {
    if (res.destroyed) {
      clearInterval(timer);
      return;
    }
    if (index < pieces.length) {
      const frame = {
        id: 'chatcmpl-mock',
        object: 'chat.completion.chunk',
        model,
        choices: [{ index: 0, delta: { content: pieces[index] }, finish_reason: null }],
      };
      res.write(`data: ${JSON.stringify(frame)}\n\n`);
      index += 1;
      return;
    }
    clearInterval(timer);
    res.write('data: [DONE]\n\n');
    res.end();
  }, delayMs);
  res.on('close', () => {
    if (!res.writableFinished) clearInterval(timer);
  });
}

function chatErrorScenario(res: http.ServerResponse, scenario: string): boolean {
  const map: Record<string, [number, string, string, string, Record<string, string>?]> = {
    moderation: [400, 'content_policy_violation', 'invalid_request_error', 'blocked'],
    quota: [402, 'quota_exceeded', 'insufficient_quota', 'quota exceeded'],
    'always-429': [
      429,
      'rate_limit_exceeded',
      'rate_limit_error',
      'slow down',
      { 'retry-after': '2' },
    ],
    unauth: [401, 'unauthorized', 'authentication_error', 'bad upstream key'],
    'upstream-500': [500, 'upstream_error', 'server_error', 'boom'],
  };
  const entry = map[scenario];
  if (!entry) return false;
  sendJson(res, entry[0], openAiError(entry[1], entry[2], entry[3]), entry[4] || {});
  return true;
}

function streamingScenario(res: http.ServerResponse, scenario: string, delayMs: number): boolean {
  if (scenario === 'hang') {
    res.on('close', () => {
      if (!res.writableFinished) (res as unknown as { __aborted?: boolean }).__aborted = true;
    });
    return true;
  }
  if (scenario === 'cut-after-first') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
    setTimeout(() => res.destroy(), Math.max(5, delayMs));
    return true;
  }
  if (scenario === 'slow-stream') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    let index = 0;
    const timer = setInterval(
      () => {
        if (res.destroyed) {
          clearInterval(timer);
          return;
        }
        res.write(`data: {"choices":[{"delta":{"content":"c${index}"}}]}\n\n`);
        index += 1;
        if (index >= 200) {
          clearInterval(timer);
          res.end('data: [DONE]\n\n');
        }
      },
      Math.max(10, delayMs),
    );
    res.on('close', () => clearInterval(timer));
    return true;
  }
  return false;
}

function handleChatScenario(
  res: http.ServerResponse,
  scenario: string,
  model: string,
  stream: boolean,
  delayMs: number,
): void {
  if (chatErrorScenario(res, scenario) || streamingScenario(res, scenario, delayMs)) return;
  if (stream) {
    writeSseChunks(res, model, delayMs);
    return;
  }
  sendJson(res, 200, {
    id: 'chatcmpl-mock',
    object: 'chat.completion',
    model,
    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
  });
}

function handleChatRoute(
  res: http.ServerResponse,
  req: http.IncomingMessage,
  body: Buffer,
  scenario: string,
  account: string,
  delayMs: number,
): void {
  let parsed: Record<string, unknown>;
  try {
    parsed = body.length ? (JSON.parse(body.toString('utf8')) as Record<string, unknown>) : {};
  } catch {
    parsed = {};
  }
  if (scenario === 'primary-429' && account === 'primary') {
    sendJson(res, 429, openAiError('rate_limit_exceeded', 'rate_limit_error', 'primary busy'), {
      'retry-after': '2',
    });
    return;
  }
  if (scenario === 'primary-500' && account === 'primary') {
    sendJson(res, 500, openAiError('upstream_error', 'server_error', 'primary failed'));
    return;
  }
  handleChatScenario(
    res,
    scenario,
    String(parsed.model || 'model-a'),
    parsed.stream !== false,
    delayMs,
  );
}

function handleSlowPaths(res: http.ServerResponse, pathname: string, delayMs: number): boolean {
  if (pathname === '/slow-sse') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    let index = 0;
    const timer = setInterval(
      () => {
        if (res.destroyed) {
          clearInterval(timer);
          return;
        }
        res.write(`data: {"n":${index}}\n\n`);
        index += 1;
        if (index > 200) {
          clearInterval(timer);
          res.end('data: [DONE]\n\n');
        }
      },
      Math.max(5, delayMs),
    );
    res.on('close', () => clearInterval(timer));
    return true;
  }
  if (pathname === '/sse-short') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: {"n":1}\n\n');
    res.write('data: {"n":2}\n\n');
    res.end('data: [DONE]\n\n');
    return true;
  }
  return false;
}

function recordMockHit(
  upstream: MockUpstream,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  body: Buffer,
  pathname: string,
  url: URL,
): void {
  const hit: MockHit = {
    method: String(req.method || 'GET'),
    url: pathname + url.search,
    headers: req.headers,
    bodyLength: body.length,
    bodyText: body.toString('utf8'),
  };
  upstream.hits.push(hit);
  res.on('close', () => {
    if (!res.writableFinished) {
      hit.aborted = true;
      upstream.aborted.push(pathname);
    }
  });
}

function handleRedirectPath(
  res: http.ServerResponse,
  pathname: string,
  query: URLSearchParams,
): boolean {
  if (pathname === '/redirect') {
    const status = Number(query.get('status') || 302);
    const to = query.get('to') || '/json';
    res.writeHead(status, { location: to });
    res.end();
    return true;
  }
  if (pathname === '/redirect-missing') {
    res.writeHead(302);
    res.end();
    return true;
  }
  if (pathname === '/redirect-loop') {
    res.writeHead(307, { location: '/redirect-loop' });
    res.end();
    return true;
  }
  return false;
}

function handleDataPath(res: http.ServerResponse, pathname: string, bigBytes: number): boolean {
  if (pathname === '/json') {
    sendJson(res, 200, { ok: true, from: 'mock' });
    return true;
  }
  if (pathname === '/headers-echo') {
    sendJson(res, 200, { ok: true });
    return true;
  }
  if (pathname === '/binary') {
    res.writeHead(200, { 'content-type': 'application/octet-stream' });
    res.end(Buffer.from([0, 1, 2, 3, 255, 254]));
    return true;
  }
  if (pathname === '/empty') {
    res.writeHead(204);
    res.end();
    return true;
  }
  if (pathname === '/not-modified') {
    res.writeHead(304, { etag: '"v1"' });
    res.end();
    return true;
  }
  if (pathname === '/big') {
    res.writeHead(200, { 'content-type': 'application/octet-stream' });
    const total = bigBytes;
    let sent = 0;
    const chunk = Buffer.alloc(64 * 1024, 0x61);
    const pump = (): void => {
      while (sent < total) {
        const piece = chunk.subarray(0, Math.min(chunk.length, total - sent));
        sent += piece.length;
        if (!res.write(piece)) {
          res.once('drain', pump);
          return;
        }
      }
      res.end();
    };
    pump();
    return true;
  }
  return false;
}

async function routeMock(
  upstream: MockUpstream,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  body: Buffer,
  options: MockUpstreamOptions,
): Promise<void> {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const pathname = url.pathname;
  const scenario = String(req.headers['x-mock-scenario'] || '');
  const account = String(req.headers['x-account'] || '');
  recordMockHit(upstream, req, res, body, pathname, url);
  const delayMs = options.delayMs ?? 10;
  if (pathname === '/hang-head') return;
  if (pathname === '/echo-body') {
    sendJson(res, 200, {
      length: body.length,
      prefix: body.toString('utf8').slice(0, 16),
      account,
    });
    return;
  }
  if (pathname === '/echo-headers') {
    sendJson(res, 200, { headers: req.headers });
    return;
  }
  if (pathname === '/v1/chat/completions' || pathname === '/chat') {
    handleChatRoute(res, req, body, scenario, account, delayMs);
    return;
  }
  if (handleSlowPaths(res, pathname, delayMs)) return;
  if (handleRedirectPath(res, pathname, url.searchParams)) return;
  if (handleDataPath(res, pathname, options.bigBytes ?? 6 * 1024 * 1024)) return;
  sendJson(res, 404, openAiError('not_found', 'invalid_request_error', 'missing'));
}

export async function startMockUpstream(
  t: { after(fn: () => unknown): unknown },
  options: MockUpstreamOptions = {},
): Promise<MockUpstream> {
  const upstream: MockUpstream = {
    port: 0,
    baseUrl: '',
    hits: [],
    aborted: [],
    server: http.createServer(),
  };
  upstream.server.on('request', (req, res) => {
    void collectBody(req).then((body) => routeMock(upstream, req, res, body, options));
  });
  await new Promise<void>((resolve) => upstream.server.listen(0, '127.0.0.1', resolve));
  const address = upstream.server.address() as net.AddressInfo;
  upstream.port = address.port;
  upstream.baseUrl = `http://127.0.0.1:${upstream.port}`;
  t.after(
    () =>
      new Promise<void>((resolve) => {
        upstream.server.closeAllConnections?.();
        upstream.server.close(() => resolve());
      }),
  );
  return upstream;
}

export { openAiError };
