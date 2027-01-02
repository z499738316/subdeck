import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { generateSecretKey } from '../src/platform/crypto.js';

/*
 * AI 网关批量报错通知的真实链路验证：临时 server 进程 + fake 上游 + 本地
 * Webhook 接收端。只使用隔离 DATA_DIR，不请求真实飞书 / PushPlus / 外网。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'alerts-e2e-gateway-token';
const UPSTREAM_KEY = 'sk-e2e-upstream-secret';
const SECRET_MARKER = 'SUBDECK_SECRET_MARKER';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-alerts-e2e-'));
// 3.0 空库不生成 secret.key；AI 资源写 API Key 需要配对 key（见 schema-3.0 §9）。
generateSecretKey(path.join(dataDir, 'secret.key'));

let upstream: http.Server | null = null;
let upstreamPort = 0;
let receiver: http.Server | null = null;
let receiverPort = 0;
let child: ChildProcess | null = null;
let base = '';
let cookie = '';
let serverLog = '';
let upstreamMode = 'ok';
let received: Array<{ body: string }> = [];

type DeliveryRow = {
  eventType: string;
  channelName: string;
  result: string;
  eventLabel: string;
  reason: string;
};

function sendJson(res: http.ServerResponse, status: number, value: unknown) {
  const text = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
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

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
    await sleep(100);
  }
  throw new Error(`临时服务未就绪：\n${serverLog}`);
}

async function api(
  pathname: string,
  { method = 'GET', body }: { method?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, text, json };
}

/** 1a：5xx 会让唯一密钥冷却 15s；本文件只验证告警阈值，请求前清冷却。 */
function resetKeyCooldown() {
  try {
    const db = new Database(path.join(dataDir, 'subdeck.db'));
    db.exec(
      "UPDATE ai_upstream_keys SET cooldown_until = NULL, failure_count = 0, last_error_code = ''",
    );
    db.close();
  } catch {
    /* 服务尚未建库时忽略 */
  }
}

async function postMessages(body: unknown) {
  resetKeyCooldown();
  const response = await fetch(`${base}/ai/e2e-ai-alerts/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': TOKEN },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { response, text };
}

function messageBody(model: string) {
  return {
    model,
    max_tokens: 64,
    messages: [{ role: 'user', content: `${SECRET_MARKER} prompt` }],
  };
}

async function waitForReceived(expected: number, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && received.length < expected) {
    await sleep(50);
  }
  return received.length;
}

function handleAlertsUpstream(req: http.IncomingMessage, res: http.ServerResponse) {
  // 请求体内容不用，但要读完才会触发 end。
  req.on('data', () => {});
  req.on('end', () => {
    if (req.url === '/v1/messages/count_tokens') {
      if (upstreamMode === 'count-invalid') {
        sendJson(res, 200, { input_tokens: null });
        return;
      }
      sendJson(res, 200, { input_tokens: 10 });
      return;
    }
    if (req.url === '/v1/messages') {
      if (upstreamMode === 'error400') {
        sendJson(res, 400, {
          error: {
            type: 'invalid_request_error',
            message: `${SECRET_MARKER} upstream rejected at http://127.0.0.1:${upstreamPort}`,
          },
        });
        return;
      }
      if (upstreamMode === 'error500') {
        sendJson(res, 500, {
          error: {
            message: `${SECRET_MARKER} upstream failure at http://127.0.0.1:${upstreamPort}/v1/messages?token=${UPSTREAM_KEY}`,
          },
        });
        return;
      }
      if (upstreamMode === 'sse-error') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(
          `event: error\ndata: ${JSON.stringify({
            type: 'error',
            error: {
              type: 'api_error',
              message: `${SECRET_MARKER} stream failure at http://127.0.0.1:${upstreamPort}`,
            },
          })}\n\n`,
        );
        return;
      }
      sendJson(res, 200, {
        id: 'msg_e2e',
        type: 'message',
        role: 'assistant',
        model: 'mock-model',
        content: [{ type: 'text', text: 'pong' }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 5, output_tokens: 1 },
      });
      return;
    }
    sendJson(res, 404, { error: { message: 'not found' } });
  });
}

async function setupAlertsUpstream() {
  upstream = http.createServer(handleAlertsUpstream);
  await listen(upstream);
  upstreamPort = (upstream.address() as { port: number }).port;
}

function handleAlertsReceiver(req: http.IncomingMessage, res: http.ServerResponse) {
  let raw = '';
  req.on('data', (chunk) => {
    raw += chunk;
  });
  req.on('end', () => {
    received.push({ body: raw });
    sendJson(res, 200, { ok: true });
  });
}

async function setupAlertsReceiver() {
  receiver = http.createServer(handleAlertsReceiver);
  await listen(receiver);
  receiverPort = (receiver.address() as { port: number }).port;
}

async function startAlertsE2eServer() {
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

  const setup = await api('/api/v1/auth/setup', {
    method: 'POST',
    body: { username: 'alertse2e', password: 'alerts-e2e-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
}

const ALERT_MAPPINGS = [
  'mock-model',
  'e2e-burst-1',
  'e2e-quiet-4',
  'e2e-mixed',
  'e2e-stream',
  'e2e-count',
  'e2e-local-400',
  'e2e-blocked-channel',
];

async function createAlertModel(index: number) {
  const resource = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: `E2E Alerts Model ${index}`,
      slug: `e2e-alerts-model-${index}`,
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'anthropic',
        baseUrl: `http://127.0.0.1:${upstreamPort}`,
        model: 'mock-model',
        models: [{ model: 'mock-model', mappings: ALERT_MAPPINGS, type: 'chat' }],
        auth: 'x-api-key',
        apiKey: UPSTREAM_KEY,
      },
    },
  });
  assert.equal(resource.response.status, 201, resource.text);
  return resource.json.data.resource.id;
}

async function createAlertsAggregate(resourceIds: number[]) {
  const aggregate = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: 'E2E AI Alerts',
      slug: 'e2e-ai-alerts',
      kind: 'ai',
      enabled: true,
      accessToken: TOKEN,
      config: {
        mode: 'primary_backup',
        targets: resourceIds.map((resourceId) => ({
          resourceId,
          model: 'mock-model',
          type: 'chat',
          mapping: 'mock-model',
          priority: 10,
          weight: 10,
        })),
      },
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);
}

async function createAlertsChannel() {
  const channel = await api('/api/v1/notification-channels', {
    method: 'POST',
    body: {
      name: 'E2E 接收端',
      type: 'webhook',
      enabled: true,
      url: `http://127.0.0.1:${receiverPort}/hook`,
      events: ['ai_gateway_error_burst'],
    },
  });
  assert.equal(channel.response.status, 201, channel.text);
}

async function createAlertsFixtures() {
  // 冷却目标严格排除：告警阈值用例需要按目标轮换，单个目标无法在 15s 内累计 5 次失败。
  const resourceIds = [];
  for (let index = 1; index <= 8; index += 1) {
    resourceIds.push(await createAlertModel(index));
  }
  await createAlertsAggregate(resourceIds);
  await createAlertsChannel();
}

test.before(async () => {
  await setupAlertsUpstream();
  await setupAlertsReceiver();
  await startAlertsE2eServer();
  await createAlertsFixtures();
});

test.after(async () => {
  const running = child;
  if (running && running.exitCode === null) {
    running.kill('SIGKILL');
    await new Promise((resolve) => running.once('exit', resolve));
  }
  const upstreamServer = upstream;
  if (upstreamServer) await new Promise((resolve) => upstreamServer.close(resolve));
  const alertsReceiver = receiver;
  if (alertsReceiver) await new Promise((resolve) => alertsReceiver.close(resolve));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test.beforeEach(async () => {
  received = [];
  upstreamMode = 'ok';
});

test('5 次最终失败只发 1 条，响应不变且敏感信息不泄漏', async () => {
  // 400 不触达冷却（failover 立即停止），可让同一目标在告警窗口内累计 5 次失败。
  upstreamMode = 'error400';
  const responses = [];
  for (let index = 0; index < 5; index += 1) {
    responses.push(await postMessages(messageBody('e2e-burst-1')));
  }
  for (const item of responses) {
    assert.equal(item.response.status, 400, item.text);
  }
  assert.equal(responses[0].text, responses[4].text, '通知接入不得改变 AI 错误响应');

  assert.equal(await waitForReceived(1), 1);
  await sleep(300);
  assert.equal(received.length, 1);

  const payload = JSON.parse(received[0].body);
  assert.equal(payload.event, 'ai_gateway_error_burst');
  assert.equal(payload.object, 'E2E AI Alerts / e2e-burst-1');
  assert.match(payload.message, /失败次数：5 次/);
  assert.match(payload.message, /最近状态：HTTP 400（上游 400）/);
  const serialized = JSON.stringify(payload);
  assert.ok(!serialized.includes(SECRET_MARKER));
  assert.ok(!serialized.includes(UPSTREAM_KEY));
  assert.ok(!serialized.includes('127.0.0.1'));
  assert.ok(!serialized.includes('prompt'));
  assert.ok(!serialized.includes('/v1/messages'));
  assert.ok(!serialized.includes('upstream failure'));
});

test('4 次失败不触发', async () => {
  upstreamMode = 'error400';
  for (let index = 0; index < 4; index += 1) {
    const result = await postMessages(messageBody('e2e-quiet-4'));
    assert.equal(result.response.status, 400);
  }
  await sleep(600);
  assert.equal(received.length, 0);
});

test('4 次失败 + 1 次成功 + 1 次失败触发（成功不清零）', async () => {
  upstreamMode = 'error400';
  for (let index = 0; index < 4; index += 1) {
    assert.equal((await postMessages(messageBody('e2e-mixed'))).response.status, 400);
  }
  upstreamMode = 'ok';
  assert.equal((await postMessages(messageBody('e2e-mixed'))).response.status, 200);
  upstreamMode = 'error400';
  assert.equal((await postMessages(messageBody('e2e-mixed'))).response.status, 400);
  assert.equal(await waitForReceived(1), 1);
  const payload = JSON.parse(received[0].body);
  assert.match(payload.message, /失败次数：5 次/);
});

test('流式中途 error（HTTP 200 后 error 帧）计入失败', async () => {
  upstreamMode = 'sse-error';
  for (let index = 0; index < 5; index += 1) {
    const result = await postMessages({ ...messageBody('e2e-stream'), stream: true });
    assert.equal(result.response.status, 200, result.text);
  }
  assert.equal(await waitForReceived(1), 1);
  await sleep(300);
  assert.equal(received.length, 1);
  const payload = JSON.parse(received[0].body);
  assert.match(payload.message, /流式中途错误/);
  assert.match(payload.message, /最近状态：HTTP 200（流式中途错误）/);
});

test('count_tokens 回退本地估算不计入', async () => {
  upstreamMode = 'count-invalid';
  for (let index = 0; index < 5; index += 1) {
    const response = await fetch(`${base}/ai/e2e-ai-alerts/v1/messages/count_tokens`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': TOKEN },
      body: JSON.stringify({
        model: 'e2e-count',
        messages: [{ role: 'user', content: SECRET_MARKER }],
      }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-subdeck-token-estimate'), '1');
  }
  await sleep(600);
  assert.equal(received.length, 0);
});

test('本地请求体校验 400 不计入', async () => {
  upstreamMode = 'ok';
  for (let index = 0; index < 5; index += 1) {
    const result = await postMessages({
      model: 'e2e-local-400',
      messages: [{ role: 'user', content: 'missing max_tokens' }],
    });
    assert.equal(result.response.status, 400);
  }
  await sleep(600);
  assert.equal(received.length, 0);
});

test('通知投递失败只写发送记录，不影响 AI 响应', async () => {
  // 新增一个指向关闭端口的 Webhook：投递在入队后失败并记录，不影响 AI 响应。
  const blocked = await api('/api/v1/notification-channels', {
    method: 'POST',
    body: {
      name: 'E2E 阻断渠道',
      type: 'webhook',
      enabled: true,
      url: 'http://127.0.0.1:1/blocked',
      events: ['ai_gateway_error_burst'],
    },
  });
  assert.equal(blocked.response.status, 201, blocked.text);

  upstreamMode = 'error400';
  for (let index = 0; index < 5; index += 1) {
    const result = await postMessages(messageBody('e2e-blocked-channel'));
    assert.equal(result.response.status, 400);
  }

  const deadline = Date.now() + 15_000;
  let failed = null;
  while (Date.now() < deadline) {
    const list = await api('/api/v1/notification-deliveries');
    failed = list.json.data.find(
      (item: DeliveryRow) =>
        item.eventType === 'ai_gateway_error_burst' &&
        item.channelName === 'E2E 阻断渠道' &&
        item.result === 'failed',
    );
    if (failed) break;
    await sleep(50);
  }
  assert.ok(failed, '通知投递失败应写入发送记录');
  assert.equal(failed.eventLabel, 'AI 网关批量报错');
  assert.match(failed.reason, /连接|网络/);
  // 正常渠道仍然收到；AI 响应不受阻断渠道影响（上面 5 次均为 400）。
  await waitForReceived(1);
});
