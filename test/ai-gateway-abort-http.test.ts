import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { generateSecretKey } from '../src/platform/crypto.js';

/*
 * 真实 HTTP 链路的 499 排障上下文回归：
 * - 上游首帧延迟 1500ms 后客户端断开，499 行的 first_byte_ms 必须保留真实毫秒
 *   （不得被 abort_* 的 0–999 上限截断，P1-1 回归）；
 * - 请求体 prompt/工具参数、x-forwarded-for 完整 IP、上游 baseUrl 路径 canary
 *   均不得进入 detail（AC-04）。
 *
 * 隔离实例：临时 DATA_DIR + 随机回环端口 + 本地 mock 上游 + 客户端 abort；
 * 不访问生产、不依赖真实上游、不使用真实凭据。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUN = `abort499-${process.pid}-${Date.now()}`;
const ACCESS_TOKEN = `${RUN}-access-token`;
const UPSTREAM_KEY = `${RUN}-upstream-key`;
const SLUG = `${RUN}-ai`;
const MESSAGES_PATH = `/ai/${SLUG}/v1/messages`;
const PATH_CANARY = `/upstream-canary-${RUN}`;
const BODY_CANARY = `CANARY-BODY-${RUN}`;
const TOOL_CANARY = `CANARY-TOOL-${RUN}`;
const IP_CANARY = '203.0.113.77';
const FIRST_FRAME_DELAY_MS = 1500;

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-abort-http-'));
// 3.0 空库不生成 secret.key；AI 资源写 API Key 需要配对 key（见 schema-3.0 §9）。
generateSecretKey(path.join(dataDir, 'secret.key'));

let mock: http.Server | null = null;
let mockPort = 0;
let child: ChildProcess | null = null;
let base = '';
let cookie = '';
let serverLog = '';
let upstreamKeyId = 0;
let upstreamKeyName = '';
const mockRequests = [];
const pendingTimers = new Set<ReturnType<typeof setTimeout>>();

interface AccessRow {
  path: string;
  status: number;
  detail: Record<string, unknown>;
  isStream: boolean;
  firstByteMs: number;
  bytes: number;
  ip: string;
}

function listen(server: http.Server) {
  return new Promise<void>((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

async function api(
  pathname: string,
  {
    method = 'GET',
    body,
    headers = {},
  }: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
  const finalHeaders: Record<string, string> = { ...headers };
  if (body !== undefined) finalHeaders['content-type'] = 'application/json';
  if (cookie) finalHeaders.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: finalHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* 非 JSON 响应保持 null */
  }
  return { response, text, json };
}

async function waitForServer(timeoutMs = 30_000) {
  const running = child;
  assert.ok(running);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (running.exitCode !== null) {
      throw new Error(`临时服务提前退出（${running.exitCode}）：\n${serverLog}`);
    }
    try {
      const response = await fetch(`${base}/api/v1/auth/me`);
      if (response.ok) return;
    } catch {
      /* 服务尚未就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`临时服务未就绪：\n${serverLog}`);
}

async function waitFor(predicate: () => boolean, timeoutMs = 5000) {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error('waitFor 超时');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function findAccessRow(
  pathname: string,
  predicate: (entry: AccessRow) => boolean = () => true,
  attempts = 80,
) {
  for (let index = 0; index < attempts; index += 1) {
    const listed = await api(
      `/api/v1/logs/access?kind=ai&range=24h&pageSize=100&q=${encodeURIComponent(RUN)}`,
    );
    assert.equal(listed.response.status, 200, listed.text);
    const row = (listed.json?.data || []).find(
      (entry: AccessRow) => entry.path === pathname && predicate(entry),
    );
    if (row) return row;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return null;
}

/** mock 上游：立即回 SSE 响应头，FIRST_FRAME_DELAY_MS 后才发首帧。 */
function answerUpstream(req: http.IncomingMessage, res: http.ServerResponse) {
  let raw = '';
  req.on('data', (chunk) => {
    raw += chunk;
  });
  req.on('end', () => {
    mockRequests.push({ url: req.url, headers: req.headers, raw });
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
    const timer = setTimeout(() => {
      pendingTimers.delete(timer);
      if (res.destroyed) return;
      res.write(
        `event: message_start\ndata: ${JSON.stringify({
          type: 'message_start',
          message: {
            id: `msg_${RUN}`,
            type: 'message',
            role: 'assistant',
            model: `mock-model-${RUN}`,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 7, output_tokens: 0 },
          },
        })}\n\n`,
      );
    }, FIRST_FRAME_DELAY_MS);
    pendingTimers.add(timer);
    // req 'close' 在请求体读完时也会触发，不能用来判断连接断开。
    res.on('close', () => {
      clearTimeout(timer);
      pendingTimers.delete(timer);
    });
  });
}

async function startMockUpstream() {
  mock = http.createServer(answerUpstream);
  await listen(mock);
  mockPort = (mock.address() as { port: number }).port;
}

async function startTestServer() {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--no-warnings', 'dist/server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      SUBSTORE_EMBEDDED: 'false',
      SUB_DECK_HOLIDAY_SCHEDULER: '0',
      ADMIN_PASSWORD: '',
      AI_THINKING_MODE: 'off',
      TRUST_PROXY: '127.0.0.1',
      PROXY_SECRET: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  assert.ok(child.stdout);
  assert.ok(child.stderr);
  child.stdout.on('data', (chunk) => {
    serverLog += chunk;
  });
  child.stderr.on('data', (chunk) => {
    serverLog += chunk;
  });
  await waitForServer();
}

async function setupAdmin() {
  const setup = await api('/api/v1/auth/setup', {
    method: 'POST',
    body: { username: 'aborttest', password: `${RUN}-admin-password` },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
  assert.ok(cookie);
}

async function setupAggregate() {
  const resource = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: `Abort HTTP Mock ${RUN}`,
      slug: `${RUN}-model`,
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'anthropic',
        // 上游地址路径段带 canary，验证 detail 不落上游 URL/host/path。
        baseUrl: `http://127.0.0.1:${mockPort}${PATH_CANARY}`,
        model: `mock-model-${RUN}`,
        models: [
          {
            model: `mock-model-${RUN}`,
            mappings: ['client-model', '`mock-model-${RUN}`'],
            type: 'chat',
          },
        ],
        auth: 'x-api-key',
        apiKey: UPSTREAM_KEY,
      },
    },
  });
  assert.equal(resource.response.status, 201, resource.text);
  const keys = await api(`/api/v1/resources/${resource.json.data.resource.id}/ai-upstream-keys`);
  assert.equal(keys.response.status, 200, keys.text);
  upstreamKeyId = keys.json.data.items[0].id;
  upstreamKeyName = keys.json.data.items[0].name;
  const aggregate = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: `Abort HTTP ${RUN}`,
      slug: SLUG,
      kind: 'ai',
      enabled: true,
      accessToken: ACCESS_TOKEN,
      config: {
        mode: 'primary_backup',
        targets: [
          {
            resourceId: resource.json.data.resource.id,
            model: `mock-model-${RUN}`,
            type: 'chat',
            mapping: 'client-model',
            priority: 10,
            weight: 10,
          },
        ],
      },
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);
}

/** 发起流式请求，等到上游首帧后断开客户端，返回已断开的响应上下文。 */
async function abortAfterFirstFrame() {
  const controller = new AbortController();
  const response = await fetch(`${base}${MESSAGES_PATH}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': ACCESS_TOKEN,
      'anthropic-version': '2023-06-01',
      'x-forwarded-for': IP_CANARY,
    },
    body: JSON.stringify({
      model: 'client-model',
      max_tokens: 64,
      stream: true,
      system: `system prompt ${BODY_CANARY}`,
      messages: [{ role: 'user', content: `hello ${BODY_CANARY}` }],
      tools: [
        {
          name: 'probe',
          description: `tool ${TOOL_CANARY}`,
          input_schema: { type: 'object', properties: {} },
        },
      ],
    }),
    signal: controller.signal,
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') || '', /text\/event-stream/);
  await waitFor(() => mockRequests.length >= 1);
  assert.ok(response.body);
  const reader = response.body.getReader();
  const first = await reader.read();
  assert.ok(first.value && first.value.length > 0, '应读到上游首帧');
  controller.abort();
  try {
    await reader.cancel();
  } catch {
    /* 已 abort */
  }
}

function assertAbortRow(row: AccessRow) {
  assert.ok(row, '客户端断开后应写入 499 访问日志');
  assert.equal(row.status, 499);
  assert.equal(row.detail.abort_stage, 'streaming');
  assert.equal(row.isStream, true);
  assert.equal(row.detail.abort_upstream_status, 200);
  assert.equal(row.detail.abort_upstream_attempts, 1);
  assert.equal(row.detail.abort_candidate_index, 1);
  assert.equal(row.detail.upstream_key_id, upstreamKeyId);
  assert.equal(row.detail.upstream_key_name, upstreamKeyName);
  assert.equal(Object.hasOwn(row.detail, 'candidate_index'), false);
  assert.equal(Object.hasOwn(row.detail, 'upstream_attempts'), false);
  assert.ok(
    row.firstByteMs > 999,
    `first_byte_ms=${row.firstByteMs} 应保留上游首帧真实耗时（>999ms）`,
  );
  assert.ok(row.bytes > 0);
  // AC-04：请求体/工具参数/完整 IP/上游路径 canary 不得进入 detail。
  const detailJson = JSON.stringify(row.detail);
  for (const [label, value] of [
    ['body', BODY_CANARY],
    ['tool', TOOL_CANARY],
    ['ip', IP_CANARY],
    ['upstream-path', PATH_CANARY],
    ['access-token', ACCESS_TOKEN],
    ['upstream-key', UPSTREAM_KEY],
    ['upstream-host', `127.0.0.1:${mockPort}`],
  ]) {
    assert.ok(!detailJson.includes(value), `detail 不得包含 ${label}`);
  }
  // x-forwarded-for 本身被既有 ip 列采信（证明注入生效），但详情不得复制 IP。
  assert.equal(row.ip, IP_CANARY);
  assert.equal(row.path, MESSAGES_PATH, 'path 不得带 query');
  const abortKeys = Object.keys(row.detail).filter((key) => key.startsWith('abort_'));
  assert.equal(abortKeys.length, 4);
}

test.before(async () => {
  await startMockUpstream();
  await startTestServer();
  await setupAdmin();
  await setupAggregate();
});

test.after(async () => {
  for (const timer of pendingTimers) clearTimeout(timer);
  pendingTimers.clear();
  const running = child;
  if (running && running.exitCode === null) {
    running.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (running.exitCode === null) running.kill('SIGKILL');
        resolve();
      }, 3000);
      running.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  const upstreamServer = mock;
  if (upstreamServer) {
    await new Promise((resolve) => upstreamServer.close(resolve)).catch(() => {});
  }
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* 偶发文件锁，保留临时目录即可 */
  }
});

test(
  'HTTP 网关：上游首帧 1500ms 后断开，499 行保留真实 first_byte_ms 且不泄漏 canary',
  { timeout: 30_000 },
  async () => {
    await abortAfterFirstFrame();
    const row = await findAccessRow(MESSAGES_PATH, (entry) => entry.status === 499);
    assertAbortRow(row);
  },
);
