/*
 * W1-2 AC-01 真实入口关停：dist/server.js 独立进程 + 临时 DATA_DIR，
 * 发起 AI 网关请求（b5a 队列）与 accessLog 路由请求（通用 sink 队列）后
 * SIGTERM，进程正常退出（exit 0），断言两类日志行全部落库（关停链 flush）。
 */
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
import { initDb } from '../src/platform/db.js';
import type { PlatformDatabase } from '../src/types/db.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUN = `w12term-${process.pid}-${Date.now()}`;
const ACCESS_TOKEN = `${RUN}-access-token`;
const UPSTREAM_KEY = `${RUN}-upstream-key`;
const SLUG = `${RUN}-ai`;
const MESSAGES_PATH = `/ai/${SLUG}/v1/messages`;

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-w12-term-'));
// 3.0 空库不生成 secret.key；AI 资源写 API Key 需要配对 key。
generateSecretKey(path.join(dataDir, 'secret.key'));

let mock: http.Server | null = null;
let child: ChildProcess | null = null;
let base = '';
let cookie = '';
let serverLog = '';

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

/** mock 上游：非流式 /v1/messages 直接回完整 Anthropic message JSON。 */
function answerUpstream(_req: http.IncomingMessage, res: http.ServerResponse) {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(
    JSON.stringify({
      id: `msg_${RUN}`,
      type: 'message',
      role: 'assistant',
      model: `mock-model-${RUN}`,
      content: [{ type: 'text', text: 'w12-echo' }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 3, output_tokens: 1 },
    }),
  );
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

async function setupSeed() {
  const setup = await api('/api/v1/auth/setup', {
    method: 'POST',
    body: { username: 'w12termtest', password: `${RUN}-admin-password` },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
  assert.ok(cookie);
  const resource = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: `W12 Term Mock ${RUN}`,
      slug: `${RUN}-model`,
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'anthropic',
        baseUrl: `http://127.0.0.1:${(mock?.address() as { port: number }).port}`,
        model: `mock-model-${RUN}`,
        models: [
          {
            model: `mock-model-${RUN}`,
            mappings: ['client-model'],
            type: 'chat',
          },
        ],
        auth: 'x-api-key',
        apiKey: UPSTREAM_KEY,
      },
    },
  });
  assert.equal(resource.response.status, 201, resource.text);
  const aggregate = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: `W12 Term ${RUN}`,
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

/** SIGTERM 关停：预算 5 秒内正常退出（exit 0），否则视为关停链卡死。 */
async function shutdownAndAssertExit() {
  const running = child;
  assert.ok(running && running.exitCode === null);
  running.kill('SIGTERM');
  const deadline = Date.now() + 5000;
  while (running.exitCode === null && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (running.exitCode === null) {
    running.kill('SIGKILL');
    assert.fail(`SIGTERM 后 5 秒未退出（关停链未完成？）：\n${serverLog.slice(-2000)}`);
  }
  assert.equal(running.exitCode, 0, `进程应正常退出，实际 exit ${running.exitCode}`);
}

interface AccessRow {
  kind: string;
  path: string;
  status: number;
  request_id: string;
}

function accessRows(db: PlatformDatabase, wherePath: string): AccessRow[] {
  // 边界：node:sqlite 行形状为 Record<string, SQLOutputValue>；这里只读 4 个固定列。
  return db
    .prepare('SELECT kind, path, status, request_id FROM access_logs WHERE path = ? ORDER BY id')
    .all(wherePath) as unknown as AccessRow[];
}

test.before(async () => {
  mock = http.createServer(answerUpstream);
  await new Promise<void>((resolve, reject) => {
    mock?.once('error', reject);
    mock?.listen(0, '127.0.0.1', resolve);
  });
  await startTestServer();
  await setupSeed();
});

test.after(async () => {
  const running = child;
  if (running && running.exitCode === null) {
    running.kill('SIGKILL');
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

test('SIGTERM 关停：队列日志行全部落库且进程 exit 0', { timeout: 60_000 }, async () => {
  // b5a 队列：AI 网关非流式请求（落 access_logs kind=ai）。
  const gateway = await api(MESSAGES_PATH, {
    method: 'POST',
    headers: { 'x-api-key': ACCESS_TOKEN, 'anthropic-version': '2023-06-01' },
    body: { model: 'client-model', max_tokens: 32, messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(gateway.response.status, 200, gateway.text);
  const gateway2 = await api(MESSAGES_PATH, {
    method: 'POST',
    headers: { 'x-api-key': ACCESS_TOKEN, 'anthropic-version': '2023-06-01' },
    body: { model: 'client-model', max_tokens: 16, messages: [{ role: 'user', content: 'hi2' }] },
  });
  assert.equal(gateway2.response.status, 200, gateway2.text);

  await shutdownAndAssertExit();

  const { db } = initDb({ dataDir });
  try {
    // 批次 5：accessLog:true 的旧对话路由随旧助手下线；通用 sink 队列（同一队列）
    // 以网关两行验证关停 flush 全部落库。
    const aiRows = accessRows(db, MESSAGES_PATH);
    assert.ok(aiRows.length >= 2, 'AI 网关日志行应在关停 flush 后全部落库');
    for (const row of aiRows) {
      assert.equal(row.kind, 'ai');
      assert.equal(row.status, 200);
    }
  } finally {
    db.close();
  }
});
