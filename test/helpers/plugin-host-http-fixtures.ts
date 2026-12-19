/*
 * 公共插件路由 / 流式 IPC 测试夹具：真实端口 HTTP 客户端、原始 socket、sentinel 扫描、
 * 可复用 handleHttp 测试插件模板（动态生成到临时 DATA_DIR，不入库）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {
  baseManifest,
  filesToZip,
  installUpload,
  pluginFiles,
  type HostCtx,
} from './plugin-host-fixtures.ts';

export interface PublicManifestOptions {
  permissions?: Record<string, unknown>;
  [key: string]: unknown;
}

export function publicHttpManifest(
  id: string,
  options: PublicManifestOptions = {},
): Record<string, unknown> {
  const { permissions, ...rest } = options;
  return baseManifest({
    id,
    name: `公共插件 ${id}`,
    permissions: {
      network: [],
      allowPrivateNetwork: false,
      hostApi: ['log.write'],
      publicHttp: true,
      ...(permissions || {}),
    },
    ...rest,
  });
}

export interface AppListenLike {
  listen(options: { port: number; host: string }): Promise<string>;
}

export async function listenTestServer(ctx: HostCtx): Promise<number> {
  const app = ctx.app as unknown as AppListenLike;
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  return Number(new URL(address).port);
}

export interface HttpExchange {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
  text: string;
}

export interface SimpleRequestOptions {
  headers?: Record<string, string>;
  body?: string | Buffer;
  timeoutMs?: number;
  pauseAfterFirstChunkMs?: number;
}

export function httpRequest(
  port: number,
  method: string,
  rawPath: string,
  options: SimpleRequestOptions = {},
): Promise<HttpExchange> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, method, path: rawPath, headers: options.headers || {} },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
          if (options.pauseAfterFirstChunkMs) {
            res.pause();
            setTimeout(() => res.resume(), options.pauseAfterFirstChunkMs);
          }
        });
        res.on('end', () => finish(resolve, res, chunks));
        res.on('aborted', () => finish(resolve, res, chunks));
        res.on('error', () => finish(resolve, res, chunks));
      },
    );
    req.on('error', reject);
    if (options.timeoutMs) {
      req.setTimeout(options.timeoutMs, () => req.destroy(new Error('request timeout')));
    }
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

function finish(
  resolve: (value: HttpExchange) => void,
  res: http.IncomingMessage,
  chunks: Buffer[],
): void {
  const body = Buffer.concat(chunks);
  resolve({
    status: res.statusCode || 0,
    headers: res.headers,
    body,
    text: body.toString('utf8'),
  });
}

export function rawSocketRequest(
  port: number,
  rawRequest: string,
  timeoutMs = 3000,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(Buffer.concat(chunks).toString('utf8'));
    }, timeoutMs);
    socket.on('connect', () => socket.write(rawRequest));
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    socket.on('end', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    socket.on('error', (err) => {
      clearTimeout(timer);
      if (chunks.length > 0) resolve(Buffer.concat(chunks).toString('utf8'));
      else reject(err);
    });
  });
}

export function parseRawStatus(raw: string): number {
  const match = /^HTTP\/1\.[01] (\d{3})/.exec(raw);
  return match ? Number(match[1]) : 0;
}

export function parseRawBody(raw: string): string {
  const index = raw.indexOf('\r\n\r\n');
  return index < 0 ? '' : raw.slice(index + 4);
}

export function jsonBody(result: HttpExchange): Record<string, unknown> {
  return JSON.parse(result.text) as Record<string, unknown>;
}

export function assertFixedError(
  result: { status: number; text: string },
  status: number,
  code: string,
): void {
  assert.equal(result.status, status, result.text);
  const parsed = JSON.parse(result.text) as {
    error: { type: string; param: unknown; code: string; message: string };
  };
  assert.equal(parsed.error.type, 'plugin_http_error');
  assert.equal(parsed.error.param, null);
  assert.equal(parsed.error.code, code);
}

export async function installEntryPlugin(
  ctx: HostCtx,
  id: string,
  entry: string,
  options: PublicManifestOptions = {},
): Promise<Record<string, unknown>> {
  const manifest = publicHttpManifest(id, options);
  const zip = filesToZip(pluginFiles({ manifest, entry }));
  const res = await installUpload(ctx, zip);
  assert.equal(res.statusCode, 201, res.payload);
  return (JSON.parse(res.payload).data as Record<string, unknown>) || {};
}

export function scanDbForSentinel(db: HostCtx['db'], needle: string): string[] {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
    name: string;
  }>;
  const hits: string[] = [];
  for (const table of tables) {
    if (!/^[a-zA-Z0-9_]+$/.test(table.name)) continue;
    const rows = db.prepare(`SELECT * FROM ${table.name}`).all();
    for (const row of rows) {
      if (JSON.stringify(row).includes(needle)) hits.push(table.name);
    }
  }
  return hits;
}

export function scanDirForSentinel(dir: string, needle: string): string[] {
  const hits: string[] = [];
  if (!fs.existsSync(dir)) return hits;
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && fs.readFileSync(full).includes(Buffer.from(needle))) {
        hits.push(path.relative(dir, full));
      }
    }
  };
  walk(dir);
  return hits;
}

export const ECHO_HTTP_ENTRY = `
import fs from 'node:fs';
import path from 'node:path';
let hostApi;
let count = 0;
function writeProbe(name, data) {
  try {
    const text = typeof data === 'string' ? data : JSON.stringify(data);
    fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, name), text);
  } catch {}
}
export async function activate(host) { hostApi = host; }
export async function deactivate() {}
export async function handleHttp(request, response) {
  count += 1;
  const p = request.path;
  const q = request.query;
  if (p === '/v1/ping' || p === '/v1/ping/') {
    return response.json(200, {
      ok: true, method: request.method, path: p, query: q, headers: request.headers,
      requestId: request.requestId, count,
      frozen: Object.isFrozen(request) && Object.isFrozen(request.headers) && Object.isFrozen(request.query),
    });
  }
  if (p === '/pat-hit') {
    writeProbe('pat-hit.txt', String(count));
    return response.json(200, { ok: true, count });
  }
  if (p === '/auth') {
    return response.json(200, {
      authorization: request.headers.authorization || null,
      apiKey: request.headers['x-api-key'] || null,
      headers: request.headers,
    });
  }
  if (p === '/echo-body') {
    let total = 0; let chunks = 0;
    for await (const chunk of request.body) { total += chunk.length; chunks += 1; }
    return response.json(200, { total, chunks });
  }
  if (p === '/echo-body-stream') {
    let total = 0; let chunks = 0; let chunkMax = 0;
    for await (const chunk of request.body) { total += chunk.length; chunks += 1; chunkMax = Math.max(chunkMax, chunk.length); }
    return response.json(200, { total, chunks, maxChunk: chunkMax });
  }
  if (p === '/sse') {
    response.status(200);
    response.setHeader('content-type', 'text/event-stream');
    await response.write('data: {"n":1}\\n\\n');
    const delay = Number(Array.isArray(q.delay) ? q.delay[0] : q.delay || 0);
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    await response.write('data: {"n":2}\\n\\n');
    await response.end('data: [DONE]\\n\\n');
    return;
  }
  if (p === '/large') {
    const size = Number(Array.isArray(q.size) ? q.size[0] : q.size || 2 * 1024 * 1024);
    const chunk = new Uint8Array(16 * 1024).fill(97);
    response.status(200);
    response.setHeader('content-type', 'application/octet-stream');
    let sent = 0;
    while (sent < size) {
      const piece = chunk.subarray(0, Math.min(chunk.length, size - sent));
      await response.write(piece);
      sent += piece.length;
    }
    await response.end();
    return;
  }
  if (p === '/body-cancel-sse') {
    response.status(200);
    response.setHeader('content-type', 'text/event-stream');
    for await (const _chunk of request.body) { break; }
    await response.write('data: {"n":1}\\n\\n');
    await new Promise((resolve) => setTimeout(resolve, 320));
    await response.write('data: {"n":2}\\n\\n');
    await response.end('data: [DONE]\\n\\n');
    return;
  }
  const statusMatch = /^\\/status\\/(\\d+)$/.exec(p);
  if (statusMatch) {
    const code = Number(statusMatch[1]);
    response.status(code);
    if (code === 204 || code === 304) return response.end();
    return response.json(code, { plugin: true, code });
  }
  if (p === '/headers') {
    response.status(201);
    response.setHeader('content-type', 'application/json; charset=utf-8');
    response.setHeader('retry-after', '2');
    response.setHeader('www-authenticate', 'Bearer');
    response.setHeader('x-ratelimit-limit', '10');
    response.setHeader('x-ratelimit-remaining', '9');
    response.setHeader('x-ratelimit-reset', '60');
    response.setHeader('openai-processing-ms', '12');
    response.setHeader('content-disposition', 'inline');
    return response.end(JSON.stringify({ ok: true }));
  }
  if (p === '/bad-header') { response.setHeader('set-cookie', 'a=1'); return; }
  if (p === '/nonlatin1-header') {
    response.setHeader('content-disposition', 'attachment; filename="中文.txt"');
    return response.text(200, 'x');
  }
  if (p === '/latin1-header') {
    response.setHeader('content-disposition', 'attachment; filename="café.txt"');
    return response.text(200, 'ok');
  }
  if (p === '/long-latin1-header') {
    try {
      response.setHeader('content-disposition', 'é'.repeat(300));
      return response.text(200, 'unexpected');
    } catch (e) {
      return response.json(200, { code: e && e.code });
    }
  }
  if (p === '/bad-status') { response.status(600); return; }
  if (p === '/oversize-write') { await response.write('x'.repeat(17000)); return; }
  if (p === '/throw') { throw new Error('SENTINEL_PLUGIN_ERROR'); }
  if (p === '/throw-after') { await response.write('partial'); throw new Error('after'); }
  if (p === '/text') { return response.text(200, '你好'.repeat(10000)); }
  if (p === '/binary') {
    response.setHeader('content-type', 'application/octet-stream');
    return response.end(Buffer.from([0, 1, 2, 255, 254]));
  }
  if (p === '/default-ct') { await response.write(Buffer.from('abc')); return response.end(); }
  if (p === '/implicit') { return; }
  if (p === '/json-big') { return response.json(200, { data: 'x'.repeat(40000) }); }
  if (p === '/hold') {
    const ms = Number(Array.isArray(q.ms) ? q.ms[0] : q.ms || 200);
    await new Promise((resolve) => setTimeout(resolve, ms));
    return response.json(200, { held: ms });
  }
  if (p === '/hang') { await new Promise(() => {}); return; }
  if (p === '/drip') {
    const ms = Number(Array.isArray(q.ms) ? q.ms[0] : q.ms || 500);
    response.status(200);
    response.setHeader('content-type', 'text/plain; charset=utf-8');
    await response.write('first');
    await new Promise((resolve) => setTimeout(resolve, ms));
    await response.write('second');
    await response.end();
    return;
  }
  if (p === '/stream-head') {
    response.status(200);
    response.setHeader('content-type', 'text/plain; charset=utf-8');
    response.setHeader('x-ratelimit-limit', '7');
    await response.write('abc');
    await response.end('def');
    return;
  }
  if (p === '/contract-file') {
    const out = {};
    try { response.status(199); } catch (e) { out.status199 = e.code; }
    try { response.setHeader('set-cookie', 'x'); } catch (e) { out.setCookie = e.code; }
    try { response.setHeader('content-type', 'not-valid'); } catch (e) { out.badContentType = e.code; }
    try { await response.write('x'.repeat(17000)); } catch (e) { out.bigChunk = e.code; }
    try { const cyclic = {}; cyclic.self = cyclic; await response.json(200, cyclic); } catch (e) { out.cyclic = e.code; }
    response.status(200);
    response.setHeader('content-type', 'text/plain; charset=utf-8');
    await response.write('hello');
    try { await response.write('x'.repeat(17000)); } catch (e) { out.bigAfterHead = e.code; }
    try { response.status(201); } catch (e) { out.statusAfterHead = e.code; }
    await response.end();
    try { await response.write('z'); } catch (e) { out.writeAfterEnd = e.code; }
    writeProbe('contract.json', { ...out, writableEnded: response.writableEnded, signalSame: request.signal === response.signal });
    return;
  }
  if (p === '/probe-stream') {
    const total = Number(Array.isArray(q.chunks) ? q.chunks[0] : q.chunks || 200);
    const chunk = new Uint8Array(16 * 1024).fill(99);
    const state = { started: true, total, resolved: 0, awaiting: 0, rejected: 0, rejectedCode: null, signalAborted: false };
    request.signal.addEventListener('abort', () => { state.signalAborted = true; writeProbe('probe-stream.json', state); });
    response.status(200);
    response.setHeader('content-type', 'application/octet-stream');
    try {
      for (let i = 0; i < total; i += 1) {
        state.awaiting = i + 1;
        writeProbe('probe-stream.json', state);
        await response.write(chunk);
        state.resolved += 1;
        state.awaiting = 0;
        writeProbe('probe-stream.json', state);
      }
      await response.end();
    } catch (e) {
      state.rejected += 1; state.rejectedCode = e && e.code;
    }
    writeProbe('probe-stream.json', state);
    return;
  }
  if (p === '/probe-host-stream') {
    const state = { started: true, resolved: 0, errorCode: null, upstreamAborted: false, signalAborted: false };
    request.signal.addEventListener('abort', () => { state.signalAborted = true; writeProbe('probe-host-stream.json', state); });
    try {
      const upstream = await hostApi.http.stream({
        url: 'http://127.0.0.1:' + String(q.port) + '/slow-sse',
        signal: request.signal,
      });
      response.status(200);
      response.setHeader('content-type', 'text/event-stream');
      for await (const chunk of upstream.body) {
        await response.write(chunk);
        state.resolved += 1;
        writeProbe('probe-host-stream.json', state);
      }
      await response.end();
    } catch (e) {
      state.errorCode = (e && e.code) || 'error';
      writeProbe('probe-host-stream.json', state);
      try { await response.end(); } catch {}
    }
    return;
  }
  if (p === '/crash-before') { process.exit(1); return; }
  if (p === '/crash-after') {
    response.status(200);
    response.setHeader('content-type', 'text/plain');
    await response.write('before-crash');
    setTimeout(() => process.exit(1), 20);
    await new Promise((resolve) => setTimeout(resolve, 5000));
    return;
  }
  if (p === '/' || p.startsWith('/echo')) {
    return response.json(200, { echo: true, method: request.method, path: p, query: q });
  }
  response.text(404, 'not-found');
}
`;
