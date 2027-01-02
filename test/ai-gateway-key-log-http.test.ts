import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { generateSecretKey } from '../src/platform/crypto.js';

/*
 * AI-2-2 密钥标识进访问日志：真实 server.js + 本地 mock 上游的集成测试。
 * 覆盖 AC-01～AC-03、AC-06；AC-04 的只增不改由访问日志详情契约覆盖。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUN = `t22-${process.pid}-${Date.now()}`;
const TOKEN = `${RUN}-access-token`;
const KEY_A1 = `${RUN}-key-a1`;
const KEY_A2 = `${RUN}-key-a2`;
const KEY_B1 = `${RUN}-key-b1`;
const KEY_B2 = `${RUN}-key-b2`;
const KEY_FAIL_A = `${RUN}-key-fail-a-value`;
const KEY_FAIL_B = `${RUN}-key-fail-b-value`;
const KEY_THINK = `${RUN}-key-think-value`;
const KEY_PB_PRIMARY = `${RUN}-key-pb-primary-value`;
const KEY_PB_BACKUP = `${RUN}-key-pb-backup-value`;
const KEY_PB2_A = `${RUN}-key-pb2-a-value`;
const KEY_PB2_B = `${RUN}-key-pb2-b-value`;
const KEY_PB2_C = `${RUN}-key-pb2-c-value`;
const KEY_PB_ABORT_PRIMARY = `${RUN}-key-pb-abort-primary-value`;
const KEY_PB_ABORT_BACKUP = `${RUN}-key-pb-abort-backup-value`;
const KEY_NAME = `${RUN}-key-name-value`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-t22-keylog-'));
// 3.0 空库不生成 secret.key；AI 资源写 API Key 需要配对 key（见 schema-3.0 §9）。
generateSecretKey(path.join(dataDir, 'secret.key'));
const dbPath = path.join(dataDir, 'subdeck.db');

type ResourceSummary = { id: number; slug: string; name: string };
type AggregateSummary = { id: number; slug: string };
type EndpointSpec = { type: string; path: string; method: string };
type ResourceModelSpec = {
  model: string;
  mappings: string[];
  type: string;
  endpoints?: EndpointSpec[];
};
type ResourceSpec = {
  name: string;
  slug: string;
  model: string;
  auth?: string;
  apiKey?: string;
  thinkingPolicy?: string;
  protocol?: string;
  models?: ResourceModelSpec[];
  endpoints?: EndpointSpec[];
};
type MockRequest = {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: { thinking?: { type?: string } } | null;
};
type ApiOptions = { method?: string; body?: unknown; headers?: Record<string, string> };
type GatewayOptions = { method?: string; headers?: Record<string, string>; body?: unknown };

const CHAT_ENDPOINTS = [
  { type: 'anthropic', path: '/v1/messages', method: 'POST' },
  { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
  { type: 'openai-response', path: '/v1/responses', method: 'POST' },
];
const EMBED_ENDPOINTS = [{ type: 'embeddings', path: '/v1/embeddings', method: 'POST' }];

let mock: http.Server | null = null;
let mockPort = 0;
let child: ChildProcess | null = null;
let base = '';
let cookie = '';
let serverLog = '';
const mockRequests: MockRequest[] = [];
const failKeys = new Set();
const delayKeys = new Set();
let rejectThinking = false;
let delayFirstFrame = false;

let chat: ResourceSummary;
let chatKeyId = 0;
let chatKeyName = '';
let embed: ResourceSummary;
let embedKeyId = 0;
let embedKeyName = '';
let none: ResourceSummary;
let keyFail: ResourceSummary;
let keyFailAId = 0;
let keyFailBId = 0;
let think: ResourceSummary;
let thinkKeyId = 0;
let thinkKeyName = '';
let pbPrimary: ResourceSummary;
let pbBackup: ResourceSummary;
let pbBackupKeyId = 0;
let pbPrimary2: ResourceSummary;
let pbBackup2: ResourceSummary;
let pbBackup2KeyId = 0;
let pbAbortPrimary: ResourceSummary;
let pbAbortBackup: ResourceSummary;
let pbAbortBackupKeyId = 0;
let nokey: ResourceSummary;
let nameRes: ResourceSummary;
let nameKeyId = 0;
let aggChat: AggregateSummary;
let aggEmbed: AggregateSummary;
let aggNoneChat: AggregateSummary;
let aggNoneEmbed: AggregateSummary;
let aggKeyFail: AggregateSummary;
let aggThink: AggregateSummary;
let aggPb: AggregateSummary;
let aggPbAll: AggregateSummary;
let aggPbAbort: AggregateSummary;
let aggNokey: AggregateSummary;
let aggBudget: AggregateSummary;
let aggName: AggregateSummary;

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
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

function sendJson(res: http.ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
}

function parseJson(text: string) {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

async function api(pathname: string, { method = 'GET', body, headers = {} }: ApiOptions = {}) {
  const finalHeaders: Record<string, string> = { ...headers };
  if (body !== undefined) finalHeaders['content-type'] = 'application/json';
  if (cookie) finalHeaders.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: finalHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { response, text, json: parseJson(text) };
}

async function gateway(
  pathname: string,
  { method = 'POST', headers = {}, body }: GatewayOptions = {},
) {
  const finalHeaders: Record<string, string> = { ...headers };
  if (body !== undefined) finalHeaders['content-type'] = 'application/json';
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: finalHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return {
    response,
    text,
    json: parseJson(text),
    requestId: response.headers.get('request-id'),
  };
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

async function findAccessRow(requestId: string | null, attempts = 80) {
  assert.ok(requestId);
  const id = requestId;
  for (let index = 0; index < attempts; index += 1) {
    const listed = await api(
      `/api/v1/logs/access?kind=ai&range=24h&pageSize=100&q=${encodeURIComponent(RUN)}`,
    );
    assert.equal(listed.response.status, 200, listed.text);
    const row = (listed.json?.data || []).find(
      (entry: { detail?: { request_id?: string } }) => entry.detail?.request_id === id,
    );
    if (row) return row;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return null;
}

function handleMockRequest(req: http.IncomingMessage, res: http.ServerResponse) {
  let raw = '';
  req.on('data', (chunk) => {
    raw += chunk;
  });
  req.on('end', () => handleMockEnd(req, res, raw));
}

function upstreamKeyOf(req: http.IncomingMessage) {
  const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  return String(req.headers['x-api-key'] || '') || bearer;
}

function handleMockEnd(req: http.IncomingMessage, res: http.ServerResponse, raw: string) {
  let body;
  try {
    body = raw ? JSON.parse(raw) : null;
  } catch {
    body = raw;
  }
  mockRequests.push({ url: String(req.url), headers: req.headers, body });
  if (failKeys.has(upstreamKeyOf(req))) {
    sendJson(res, 500, { error: { message: 'forced upstream failure' } });
    return;
  }
  if (req.url === '/v1/messages/count_tokens') {
    sendJson(res, 200, { input_tokens: 7 });
    return;
  }
  if (req.url === '/v1/messages') {
    handleMessagesMock(res, body, upstreamKeyOf(req));
    return;
  }
  if (req.url === '/v1/chat/completions') {
    sendJson(res, 200, {
      id: 'chatcmpl-t22',
      object: 'chat.completion',
      model: 't22-upstream-model',
      choices: [
        { index: 0, message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' },
      ],
      usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
    });
    return;
  }
  if (req.url === '/v1/responses') {
    sendJson(res, 200, {
      id: 'resp_t22',
      object: 'response',
      status: 'completed',
      model: 't22-upstream-model',
      output: [
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'pong' }],
        },
      ],
      usage: { input_tokens: 7, output_tokens: 3, total_tokens: 10 },
    });
    return;
  }
  if (req.url === '/v1/embeddings') {
    sendJson(res, 200, {
      object: 'list',
      model: 't22-upstream-model',
      data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2, 0.3] }],
      usage: { prompt_tokens: 3, total_tokens: 3 },
    });
    return;
  }
  sendJson(res, 404, { error: { message: 'not found' } });
}

function handleMessagesMock(
  res: http.ServerResponse,
  body: { thinking?: unknown } | null,
  key = '',
) {
  if (delayFirstFrame || delayKeys.has(key)) {
    sendDelayedFirstFrame(res);
    return;
  }
  if (rejectThinking && body?.thinking) {
    sendJson(res, 400, {
      error: { message: 'thinking.type.disabled is not supported for this model' },
    });
    return;
  }
  sendJson(res, 200, {
    id: 'msg_t22',
    type: 'message',
    role: 'assistant',
    model: 't22-upstream-model',
    content: [{ type: 'text', text: 'pong' }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 7, output_tokens: 3 },
  });
}

function sendDelayedFirstFrame(res: http.ServerResponse) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  res.flushHeaders?.();
  const timer = setTimeout(() => {
    if (res.destroyed) return;
    res.write(
      `event: message_start\ndata: ${JSON.stringify({
        type: 'message_start',
        message: {
          id: 'msg_t22',
          type: 'message',
          role: 'assistant',
          model: 't22-upstream-model',
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 7, output_tokens: 0 },
        },
      })}\n\n`,
    );
  }, 1500);
  res.on('close', () => clearTimeout(timer));
}

async function createResource(spec: ResourceSpec) {
  const {
    name,
    slug,
    model,
    auth = 'x-api-key',
    apiKey,
    thinkingPolicy,
    protocol = 'anthropic',
    models,
    endpoints = CHAT_ENDPOINTS,
  } = spec;
  const rows = models || [{ model, mappings: ['client-model', model], type: 'chat', endpoints }];
  const created = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name,
      slug,
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol,
        baseUrl: `http://127.0.0.1:${mockPort}`,
        model,
        models: rows,
        endpoints,
        auth,
        ...(apiKey ? { apiKey } : {}),
        ...(thinkingPolicy ? { thinkingPolicy } : {}),
      },
    },
  });
  assert.equal(created.response.status, 201, created.text);
  return created.json.data.resource;
}

async function addKey(resourceId: number, name: string, key: string) {
  const created = await api(`/api/v1/resources/${resourceId}/ai-upstream-keys`, {
    method: 'POST',
    body: { name, key },
  });
  assert.equal(created.response.status, 201, created.text);
  return created.json.data.key;
}

async function listKeys(resourceId: number) {
  const listed = await api(`/api/v1/resources/${resourceId}/ai-upstream-keys`);
  assert.equal(listed.response.status, 200, listed.text);
  return listed.json.data.items;
}

async function renameKey(resourceId: number, keyId: number, name: string) {
  const updated = await api(`/api/v1/resources/${resourceId}/ai-upstream-keys/${keyId}`, {
    method: 'PUT',
    body: { name },
  });
  assert.equal(updated.response.status, 200, updated.text);
  return updated.json.data.key;
}

async function createAggregate(name: string, slug: string, config: unknown) {
  const created = await api('/api/v1/aggregates', {
    method: 'POST',
    body: { name, slug, kind: 'ai', enabled: true, accessToken: TOKEN, config },
  });
  assert.equal(created.response.status, 201, created.text);
  return created.json.data.aggregate;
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
      SUB_DECK_MCP_SCHEDULER: '0',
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
    body: { username: 't22test', password: `${RUN}-admin-password` },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
}

async function setupChatResources() {
  chat = await createResource({
    name: 'T22 Chat',
    slug: `${RUN}-chat`,
    model: 't22-chat-model',
    apiKey: KEY_A1,
  });
  await addKey(chat.id, 't22-key-a2', KEY_A2);
  const chatKeys = await listKeys(chat.id);
  await renameKey(chat.id, chatKeys[0].id, 't22-key-a1');
  const renamed = await listKeys(chat.id);
  chatKeyId = renamed[0].id;
  chatKeyName = 't22-key-a1';

  embed = await createResource({
    name: 'T22 Embed',
    slug: `${RUN}-embed`,
    model: 't22-embed-model',
    protocol: 'openai',
    apiKey: KEY_B1,
    models: [
      {
        model: 't22-embed-model',
        mappings: ['t22-embed-model'],
        type: 'embedding',
        endpoints: EMBED_ENDPOINTS,
      },
    ],
    endpoints: EMBED_ENDPOINTS,
  });
  await addKey(embed.id, 't22-key-b2', KEY_B2);
  const embedKeys = await listKeys(embed.id);
  await renameKey(embed.id, embedKeys[0].id, 't22-key-b1');
  embedKeyId = (await listKeys(embed.id))[0].id;
  embedKeyName = 't22-key-b1';
}

async function setupNoneResources() {
  none = await createResource({
    name: 'T22 None',
    slug: `${RUN}-none`,
    model: 't22-none-chat-model',
    auth: 'none',
    models: [
      {
        model: 't22-none-chat-model',
        mappings: ['client-model', 't22-none-chat-model'],
        type: 'chat',
        endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
      },
      {
        model: 't22-none-embed-model',
        mappings: ['t22-none-embed-model'],
        type: 'embedding',
        endpoints: EMBED_ENDPOINTS,
      },
    ],
    endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }, ...EMBED_ENDPOINTS],
  });
}

async function setupFailoverResources() {
  keyFail = await createResource({
    name: 'T22 KeyFail',
    slug: `${RUN}-keyfail`,
    model: 't22-keyfail-model',
    apiKey: KEY_FAIL_A,
  });
  await addKey(keyFail.id, 't22-key-fail-b', KEY_FAIL_B);
  const failKeysList = await listKeys(keyFail.id);
  await renameKey(keyFail.id, failKeysList[0].id, 't22-key-fail-a');
  const renamed = await listKeys(keyFail.id);
  keyFailAId = renamed[0].id;
  keyFailBId = renamed[1].id;

  think = await createResource({
    name: 'T22 Think',
    slug: `${RUN}-think`,
    model: 't22-think-model',
    apiKey: KEY_THINK,
    thinkingPolicy: 'always',
  });
  const thinkKeys = await listKeys(think.id);
  await renameKey(think.id, thinkKeys[0].id, 't22-key-think');
  thinkKeyId = (await listKeys(think.id))[0].id;
  thinkKeyName = 't22-key-think';
}

async function setupPrimaryBackupResources() {
  pbPrimary = await createResource({
    name: 'T22 PB Primary',
    slug: `${RUN}-pb-primary`,
    model: 't22-pb-primary-model',
    apiKey: KEY_PB_PRIMARY,
  });
  pbBackup = await createResource({
    name: 'T22 PB Backup',
    slug: `${RUN}-pb-backup`,
    model: 't22-pb-backup-model',
    apiKey: KEY_PB_BACKUP,
  });
  const backupKeys = await listKeys(pbBackup.id);
  await renameKey(pbBackup.id, backupKeys[0].id, 't22-key-pb-backup');
  pbBackupKeyId = (await listKeys(pbBackup.id))[0].id;

  pbPrimary2 = await createResource({
    name: 'T22 PB Primary 2',
    slug: `${RUN}-pb-primary-2`,
    model: 't22-pb-primary-2-model',
    apiKey: KEY_PB2_A,
  });
  await addKey(pbPrimary2.id, 't22-key-pb2-b', KEY_PB2_B);
  pbBackup2 = await createResource({
    name: 'T22 PB Backup 2',
    slug: `${RUN}-pb-backup-2`,
    model: 't22-pb-backup-2-model',
    apiKey: KEY_PB2_C,
  });
  const backup2Keys = await listKeys(pbBackup2.id);
  await renameKey(pbBackup2.id, backup2Keys[0].id, 't22-key-pb2-c');
  pbBackup2KeyId = (await listKeys(pbBackup2.id))[0].id;
}

async function setupAbortResources() {
  pbAbortPrimary = await createResource({
    name: 'T22 PB Abort Primary',
    slug: `${RUN}-pb-abort-primary`,
    model: 't22-pb-abort-primary-model',
    apiKey: KEY_PB_ABORT_PRIMARY,
  });
  pbAbortBackup = await createResource({
    name: 'T22 PB Abort Backup',
    slug: `${RUN}-pb-abort-backup`,
    model: 't22-pb-abort-backup-model',
    apiKey: KEY_PB_ABORT_BACKUP,
  });
  const backupKeys = await listKeys(pbAbortBackup.id);
  await renameKey(pbAbortBackup.id, backupKeys[0].id, 't22-key-pb-abort-backup');
  pbAbortBackupKeyId = (await listKeys(pbAbortBackup.id))[0].id;
}

async function setupNoKeyAndNameResources() {
  nokey = await createResource({
    name: 'T22 NoKey',
    slug: `${RUN}-nokey`,
    model: 't22-nokey-model',
    auth: 'none',
  });
  const database = new Database(dbPath);
  try {
    database.prepare("UPDATE resources SET ai_auth = 'auto' WHERE id = ?").run(nokey.id);
  } finally {
    database.close();
  }

  nameRes = await createResource({
    name: 'T22 Name',
    slug: `${RUN}-name`,
    model: 't22-name-model',
    apiKey: KEY_NAME,
  });
  const database2 = new Database(dbPath);
  try {
    const nameKeyRow = database2
      .prepare(
        'SELECT id FROM ai_upstream_keys WHERE resource_id = ? ORDER BY sort ASC, id ASC LIMIT 1',
      )
      .get(nameRes.id);
    assert.ok(nameKeyRow);
    nameKeyId = Number(nameKeyRow.id);
  } finally {
    database2.close();
  }
}

function primaryTarget(resourceId: number, model: string, mapping: string, type = 'chat') {
  return { mode: 'primary_backup', targets: [{ resourceId, model, mapping, type }] };
}

async function setupSimpleAggregates() {
  aggChat = await createAggregate(
    'T22 Agg Chat',
    `${RUN}-agg-chat`,
    primaryTarget(chat.id, 't22-chat-model', 'client-model'),
  );
  aggEmbed = await createAggregate(
    'T22 Agg Embed',
    `${RUN}-agg-embed`,
    primaryTarget(embed.id, 't22-embed-model', 't22-embed-model', 'embedding'),
  );
  aggNoneChat = await createAggregate(
    'T22 Agg None Chat',
    `${RUN}-agg-none-chat`,
    primaryTarget(none.id, 't22-none-chat-model', 'client-model'),
  );
  aggNoneEmbed = await createAggregate(
    'T22 Agg None Embed',
    `${RUN}-agg-none-embed`,
    primaryTarget(none.id, 't22-none-embed-model', 't22-none-embed-model', 'embedding'),
  );
  aggKeyFail = await createAggregate(
    'T22 Agg KeyFail',
    `${RUN}-agg-keyfail`,
    primaryTarget(keyFail.id, 't22-keyfail-model', 'client-model'),
  );
  aggThink = await createAggregate(
    'T22 Agg Think',
    `${RUN}-agg-think`,
    primaryTarget(think.id, 't22-think-model', 'client-model'),
  );
}

async function setupPrimaryBackupAggregates() {
  aggPb = await createAggregate('T22 Agg PB', `${RUN}-agg-pb`, {
    mode: 'primary_backup',
    targets: [
      {
        resourceId: pbPrimary.id,
        model: 't22-pb-primary-model',
        mapping: 'client-model',
        type: 'chat',
      },
      {
        resourceId: pbBackup.id,
        model: 't22-pb-backup-model',
        mapping: 'client-model',
        type: 'chat',
      },
    ],
  });
  aggPbAll = await createAggregate('T22 Agg PB All', `${RUN}-agg-pb-all`, {
    mode: 'primary_backup',
    targets: [
      {
        resourceId: pbPrimary2.id,
        model: 't22-pb-primary-2-model',
        mapping: 'client-model',
        type: 'chat',
      },
      {
        resourceId: pbBackup2.id,
        model: 't22-pb-backup-2-model',
        mapping: 'client-model',
        type: 'chat',
      },
    ],
  });
  aggPbAbort = await createAggregate('T22 Agg PB Abort', `${RUN}-agg-pb-abort`, {
    mode: 'primary_backup',
    targets: [
      {
        resourceId: pbAbortPrimary.id,
        model: 't22-pb-abort-primary-model',
        mapping: 'client-model',
        type: 'chat',
      },
      {
        resourceId: pbAbortBackup.id,
        model: 't22-pb-abort-backup-model',
        mapping: 'client-model',
        type: 'chat',
      },
    ],
  });
}

async function setupScenarioAggregates() {
  await setupPrimaryBackupAggregates();
  aggNokey = await createAggregate('T22 Agg NoKey', `${RUN}-agg-nokey`, {
    mode: 'primary_backup',
    targets: [
      {
        resourceId: nokey.id,
        model: 't22-nokey-model',
        mapping: 'client-model',
        type: 'chat',
      },
    ],
  });
  aggBudget = await createAggregate('T22 Agg Budget', `${RUN}-agg-budget`, {
    mode: 'primary_backup',
    targets: [
      {
        resourceId: chat.id,
        model: 't22-chat-model',
        mapping: 'client-model',
        type: 'chat',
      },
    ],
    budget: { enabled: true, dailyTokens: 1, hardAction: 'reject' },
  });
  aggName = await createAggregate('T22 Agg Name', `${RUN}-agg-name`, {
    mode: 'primary_backup',
    targets: [
      {
        resourceId: nameRes.id,
        model: 't22-name-model',
        mapping: 'client-model',
        type: 'chat',
      },
    ],
  });
  seedBudgetCounter(aggBudget.id);
}

async function setupAggregates() {
  await setupSimpleAggregates();
  await setupScenarioAggregates();
}

function seedBudgetCounter(aggregateId: number) {
  const database = new Database(dbPath);
  try {
    const beijingDay = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
    database
      .prepare(
        `INSERT INTO ai_usage_counters
          (scope_type, scope_id, period_type, period_key, tokens_in, tokens_out,
           requests, billable_requests, cost, cost_unknown, characters, audio_seconds,
           images, video_seconds, estimated_requests, updated_at)
         VALUES ('aggregate', ?, 'day', ?, 1000, 1000, 1, 1, 0, 0, 0, 0, 0, 0, 0, ?)`,
      )
      .run(aggregateId, beijingDay, new Date().toISOString());
  } finally {
    database.close();
  }
}

function messagesBody(extra: Record<string, unknown> = {}) {
  return {
    model: 'client-model',
    max_tokens: 16,
    messages: [{ role: 'user', content: 'hi' }],
    ...extra,
  };
}

async function postMessages(aggregate: AggregateSummary, extra: Record<string, unknown> = {}) {
  return gateway(`/ai/${aggregate.slug}/v1/messages`, {
    method: 'POST',
    headers: { 'x-api-key': TOKEN, 'anthropic-version': '2023-06-01' },
    body: messagesBody(extra),
  });
}

async function countMockRequests(predicate: (item: MockRequest) => boolean) {
  return mockRequests.filter(predicate).length;
}

test.before(async () => {
  mock = http.createServer(handleMockRequest);
  await listen(mock);
  mockPort = (mock.address() as net.AddressInfo).port;
  await startTestServer();
  await setupAdmin();
  await setupChatResources();
  await setupNoneResources();
  await setupFailoverResources();
  await setupPrimaryBackupResources();
  await setupAbortResources();
  await setupNoKeyAndNameResources();
  await setupAggregates();
});

test.after(async () => {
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
  const mockServer = mock;
  if (mockServer) {
    mockServer.close();
    await new Promise<void>((resolve) => mockServer.once('close', resolve));
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test(
  'AC-01：chat/completions、responses、count_tokens、embeddings 成功行都带密钥标识',
  { timeout: 30_000 },
  async () => {
    const cases = [
      {
        label: 'chat/completions',
        path: `/ai/${aggChat.slug}/v1/chat/completions`,
        body: {
          model: 'client-model',
          max_tokens: 16,
          messages: [{ role: 'user', content: 'hi' }],
        },
        keyId: chatKeyId,
        keyName: chatKeyName,
      },
      {
        label: 'responses',
        path: `/ai/${aggChat.slug}/v1/responses`,
        body: { model: 'client-model', input: 'hi' },
        keyId: chatKeyId,
        keyName: chatKeyName,
      },
      {
        label: 'count_tokens',
        path: `/ai/${aggChat.slug}/v1/messages/count_tokens`,
        body: { model: 'client-model', messages: [{ role: 'user', content: 'hi' }] },
        keyId: chatKeyId,
        keyName: chatKeyName,
      },
      {
        label: 'embeddings',
        path: `/ai/${aggEmbed.slug}/v1/embeddings`,
        body: { model: 't22-embed-model', input: 'hello' },
        keyId: embedKeyId,
        keyName: embedKeyName,
      },
    ];
    for (const item of cases) {
      const result = await gateway(item.path, {
        method: 'POST',
        headers: { 'x-api-key': TOKEN, 'anthropic-version': '2023-06-01' },
        body: item.body,
      });
      assert.equal(result.response.status, 200, `${item.label}: ${result.text}`);
      const row = await findAccessRow(result.requestId);
      assert.ok(row, `${item.label} 行应落库`);
      assert.equal(row.detail.upstream_key_id, item.keyId, item.label);
      assert.equal(row.detail.upstream_key_name, item.keyName, item.label);
      assert.equal(row.detail.candidate_index, 1, item.label);
      assert.equal(row.detail.upstream_attempts, 1, item.label);
    }
  },
);

test('AC-01：不需要鉴权的三入口记 upstream_key_id=0 且不写 name', { timeout: 30_000 }, async () => {
  const cases = [
    {
      label: 'messages',
      path: `/ai/${aggNoneChat.slug}/v1/messages`,
      body: messagesBody(),
    },
    {
      label: 'count_tokens',
      path: `/ai/${aggNoneChat.slug}/v1/messages/count_tokens`,
      body: { model: 'client-model', messages: [{ role: 'user', content: 'hi' }] },
    },
    {
      label: 'embeddings',
      path: `/ai/${aggNoneEmbed.slug}/v1/embeddings`,
      body: { model: 't22-none-embed-model', input: 'hello' },
    },
  ];
  for (const item of cases) {
    const result = await gateway(item.path, {
      method: 'POST',
      headers: { 'x-api-key': TOKEN, 'anthropic-version': '2023-06-01' },
      body: item.body,
    });
    assert.equal(result.response.status, 200, `${item.label}: ${result.text}`);
    const row = await findAccessRow(result.requestId);
    assert.ok(row, `${item.label} 行应落库`);
    assert.equal(row.detail.upstream_key_id, 0, item.label);
    assert.equal(Object.hasOwn(row.detail, 'upstream_key_name'), false, item.label);
    assert.equal(row.detail.candidate_index, 1, item.label);
    assert.equal(row.detail.upstream_attempts, 1, item.label);
  }
});

test('AC-01：名称含控制字符且超 60 码点时清洗后落库', { timeout: 30_000 }, async () => {
  const rawName = `t22-name\nwith\ttab\u0085\u009f${'x'.repeat(70)}`;
  const database = new Database(dbPath);
  try {
    database.prepare('UPDATE ai_upstream_keys SET name = ? WHERE id = ?').run(rawName, nameKeyId);
  } finally {
    database.close();
  }
  const result = await postMessages(aggName);
  assert.equal(result.response.status, 200, result.text);
  const row = await findAccessRow(result.requestId);
  assert.ok(row, '访问日志应落库');
  assert.equal(row.detail.upstream_key_id, nameKeyId);
  assert.equal(row.detail.upstream_key_name, 't22-namewithtab' + 'x'.repeat(45));
  assert.ok(Array.from(row.detail.upstream_key_name).length <= 60);
  assert.equal(/\p{Cc}/u.test(row.detail.upstream_key_name), false);
});

test('AC-01/AC-03：探测与未触达上游的行不带 4 个新键', { timeout: 30_000 }, async () => {
  const probe = await gateway(`/ai/${aggChat.slug}/api/hello`, { method: 'HEAD' });
  assert.equal(probe.response.status, 200, probe.text);
  const probeRow = await findAccessRow(probe.requestId);
  assert.ok(probeRow, '探测行应落库');
  assert.equal(probeRow.detail.upstream_key_id, undefined);
  assert.equal(probeRow.detail.candidate_index, undefined);

  const validation = await gateway(`/ai/${aggChat.slug}/v1/messages`, {
    method: 'POST',
    headers: { 'x-api-key': TOKEN, 'anthropic-version': '2023-06-01' },
    body: { model: 'client-model', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(validation.response.status, 400, validation.text);

  const budget = await postMessages(aggBudget);
  assert.equal(budget.response.status, 429, budget.text);

  const noKey = await postMessages(aggNokey);
  assert.equal(noKey.response.status, 503, noKey.text);

  for (const result of [validation, budget, noKey]) {
    const row = await findAccessRow(result.requestId);
    assert.ok(row, '失败行应落库');
    for (const key of [
      'upstream_key_id',
      'upstream_key_name',
      'candidate_index',
      'upstream_attempts',
    ]) {
      assert.equal(Object.hasOwn(row.detail, key), false, `${key} 不应出现在未触达上游的行`);
    }
  }
});

test('AC-01：鉴权 401 与未知聚合 404 的行不带 4 个新键', { timeout: 30_000 }, async () => {
  const unauthorized = await gateway(`/ai/${aggChat.slug}/v1/messages`, {
    method: 'POST',
    headers: { 'anthropic-version': '2023-06-01' },
    body: messagesBody(),
  });
  assert.equal(unauthorized.response.status, 401, unauthorized.text);
  const missing = await gateway(`/ai/${RUN}-missing/v1/messages`, {
    method: 'POST',
    headers: { 'x-api-key': TOKEN, 'anthropic-version': '2023-06-01' },
    body: messagesBody(),
  });
  assert.equal(missing.response.status, 404, missing.text);
  for (const result of [unauthorized, missing]) {
    const row = await findAccessRow(result.requestId);
    assert.ok(row, '失败行应落库');
    for (const key of [
      'upstream_key_id',
      'upstream_key_name',
      'candidate_index',
      'upstream_attempts',
    ]) {
      assert.equal(Object.hasOwn(row.detail, key), false, `${key} 不应出现在未触达上游的行`);
    }
  }
});

test(
  'AC-02：第 1 把 429、第 2 把成功 → 记第 2 把，candidate_index=1，upstream_attempts=2',
  { timeout: 30_000 },
  async () => {
    failKeys.add(KEY_FAIL_A);
    try {
      const result = await postMessages(aggKeyFail);
      assert.equal(result.response.status, 200, result.text);
      const row = await findAccessRow(result.requestId);
      assert.ok(row, '访问日志应落库');
      assert.equal(row.detail.upstream_key_id, keyFailBId);
      assert.equal(row.detail.upstream_key_name, 't22-key-fail-b');
      assert.equal(row.detail.candidate_index, 1);
      assert.equal(row.detail.upstream_attempts, 2);
      assert.equal(JSON.stringify(row.detail).includes('t22-key-fail-a'), false);
      assert.equal(
        await countMockRequests(
          (item) =>
            item.url === '/v1/messages' &&
            (item.headers['x-api-key'] === KEY_FAIL_A || item.headers['x-api-key'] === KEY_FAIL_B),
        ),
        2,
      );
    } finally {
      failKeys.delete(KEY_FAIL_A);
    }
  },
);

test(
  'AC-02：thinking 被拒后去掉字段重试成功 → 同一把密钥，upstream_attempts=2',
  { timeout: 30_000 },
  async () => {
    rejectThinking = true;
    try {
      const result = await postMessages(aggThink);
      assert.equal(result.response.status, 200, result.text);
      const row = await findAccessRow(result.requestId);
      assert.ok(row, '访问日志应落库');
      assert.equal(row.detail.upstream_key_id, thinkKeyId);
      assert.equal(row.detail.upstream_key_name, thinkKeyName);
      assert.equal(row.detail.candidate_index, 1);
      assert.equal(row.detail.upstream_attempts, 2);
      const thinkRequests = mockRequests.filter(
        (item) => item.url === '/v1/messages' && item.headers['x-api-key'] === KEY_THINK,
      );
      assert.equal(thinkRequests.length, 2);
      assert.equal(thinkRequests[0].body?.thinking?.type, 'disabled');
      assert.equal(thinkRequests[1].body?.thinking, undefined);
    } finally {
      rejectThinking = false;
    }
  },
);

test('AC-03：主备切换 → 候选 2、attempts=2、密钥为候选 2', { timeout: 30_000 }, async () => {
  failKeys.add(KEY_PB_PRIMARY);
  try {
    const result = await postMessages(aggPb);
    assert.equal(result.response.status, 200, result.text);
    const row = await findAccessRow(result.requestId);
    assert.ok(row, '访问日志应落库');
    assert.equal(row.upstreamModel, 't22-pb-backup-model');
    assert.equal(row.detail.upstream_resource, pbBackup.name);
    assert.equal(row.detail.resource_slug, pbBackup.slug);
    assert.equal(row.detail.resource_id, pbBackup.id);
    assert.equal(row.detail.candidate_index, 2);
    assert.equal(row.detail.upstream_attempts, 2);
    assert.equal(row.detail.upstream_key_id, pbBackupKeyId);
    assert.equal(row.detail.upstream_key_name, 't22-key-pb-backup');
  } finally {
    failKeys.delete(KEY_PB_PRIMARY);
  }
});

test(
  'AC-03：全部失败 502 → candidate_index=2、attempts=3、密钥为候选 2 最后一把',
  { timeout: 30_000 },
  async () => {
    failKeys.add(KEY_PB2_A);
    failKeys.add(KEY_PB2_B);
    failKeys.add(KEY_PB2_C);
    try {
      const result = await postMessages(aggPbAll);
      assert.equal(result.response.status, 502, result.text);
      const row = await findAccessRow(result.requestId);
      assert.ok(row, '访问日志应落库');
      assert.equal(row.status, 502);
      assert.equal(row.detail.candidate_index, 2);
      assert.equal(row.detail.upstream_attempts, 3);
      assert.equal(row.detail.upstream_key_id, pbBackup2KeyId);
      assert.equal(row.detail.upstream_key_name, 't22-key-pb2-c');
      assert.equal(JSON.stringify(row.detail).includes('t22-key-pb2-a'), false);
      assert.equal(JSON.stringify(row.detail).includes('t22-key-pb2-b'), false);
    } finally {
      failKeys.delete(KEY_PB2_A);
      failKeys.delete(KEY_PB2_B);
      failKeys.delete(KEY_PB2_C);
    }
  },
);

test(
  'AC-03：499 行带密钥标识，abort_* 四键不变且无 candidate_index/upstream_attempts',
  { timeout: 30_000 },
  async () => {
    delayFirstFrame = true;
    const controller = new AbortController();
    try {
      const response = await fetch(`${base}/ai/${aggChat.slug}/v1/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': TOKEN,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(messagesBody({ stream: true })),
        signal: controller.signal,
      });
      assert.equal(response.status, 200);
      const requestId = response.headers.get('request-id');
      assert.ok(response.body);
      const reader = response.body.getReader();
      const first = await reader.read();
      assert.ok(first.value && first.value.length > 0, '应读到上游首帧');
      controller.abort();
      await reader.cancel().catch(() => {});
      const row = await findAccessRow(requestId);
      assert.ok(row, '499 行应落库');
      assert.equal(row.status, 499);
      assert.equal(row.detail.upstream_key_id, chatKeyId);
      assert.equal(row.detail.upstream_key_name, chatKeyName);
      assert.equal(row.detail.abort_stage, 'streaming');
      assert.equal(row.detail.abort_upstream_status, 200);
      assert.equal(row.detail.abort_candidate_index, 1);
      assert.equal(row.detail.abort_upstream_attempts, 1);
      assert.equal(Object.hasOwn(row.detail, 'candidate_index'), false);
      assert.equal(Object.hasOwn(row.detail, 'upstream_attempts'), false);
      assert.equal(Object.keys(row.detail).filter((key) => key.startsWith('abort_')).length, 4);
    } finally {
      delayFirstFrame = false;
      controller.abort();
    }
  },
);

test('AC-03：多次尝试后断开 → 499 记最后一次尝试的候选与密钥', { timeout: 30_000 }, async () => {
  failKeys.add(KEY_PB_ABORT_PRIMARY);
  delayKeys.add(KEY_PB_ABORT_BACKUP);
  const controller = new AbortController();
  try {
    const response = await fetch(`${base}/ai/${aggPbAbort.slug}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': TOKEN,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(messagesBody({ stream: true })),
      signal: controller.signal,
    });
    assert.equal(response.status, 200);
    const requestId = response.headers.get('request-id');
    assert.ok(response.body);
    const reader = response.body.getReader();
    const first = await reader.read();
    assert.ok(first.value && first.value.length > 0, '应读到上游首帧');
    controller.abort();
    await reader.cancel().catch(() => {});
    const row = await findAccessRow(requestId);
    assert.ok(row, '499 行应落库');
    assert.equal(row.status, 499);
    assert.equal(row.detail.abort_candidate_index, 2);
    assert.equal(row.detail.abort_upstream_attempts, 2);
    assert.equal(row.detail.upstream_key_id, pbAbortBackupKeyId);
    assert.equal(row.detail.upstream_key_name, 't22-key-pb-abort-backup');
    assert.equal(Object.hasOwn(row.detail, 'candidate_index'), false);
    assert.equal(Object.hasOwn(row.detail, 'upstream_attempts'), false);
  } finally {
    failKeys.delete(KEY_PB_ABORT_PRIMARY);
    delayKeys.delete(KEY_PB_ABORT_BACKUP);
    controller.abort();
  }
});

test(
  'AC-06：假密钥、打码值、key_cipher、Authorization、上游 URL 不进日志与操作日志',
  { timeout: 30_000 },
  async () => {
    const keyRow = openKeyRow(keyFailAId);
    assert.ok(keyRow);
    const secrets = [
      ['fake-key', KEY_FAIL_A],
      ['mask', keyRow.key_prefix],
      ['key_cipher', keyRow.key_cipher],
      ['authorization', `Bearer ${KEY_FAIL_A}`],
      ['upstream-url', `http://127.0.0.1:${mockPort}`],
    ];
    const auditBefore = await api('/api/v1/logs/audit?pageSize=100');
    const auditCountBefore = Number(auditBefore.json?.pagination?.total || 0);
    const okResult = await postMessages(aggChat);
    assert.equal(okResult.response.status, 200, okResult.text);
    failKeys.add(KEY_FAIL_B);
    try {
      const failResult = await postMessages(aggKeyFail);
      assert.equal(failResult.response.status, 502, failResult.text);
      const okRow = await findAccessRow(okResult.requestId);
      const failRow = await findAccessRow(failResult.requestId);
      assert.ok(okRow && failRow, '两条访问日志都应落库');
      const list = await api(
        `/api/v1/logs/access?kind=ai&range=24h&pageSize=100&q=${encodeURIComponent(RUN)}`,
      );
      const audit = await api('/api/v1/logs/audit?pageSize=100');
      assert.equal(
        Number(audit.json?.pagination?.total || 0),
        auditCountBefore,
        '网关请求不写操作日志',
      );
      assertAc06LogsRedacted(okRow.detail, failRow.detail, list.text, audit.text, secrets);
    } finally {
      failKeys.delete(KEY_FAIL_B);
    }
  },
);

test('AC-06：新增 4 键只含 id/name/序号/次数，不含密钥内容', { timeout: 30_000 }, async () => {
  const result = await postMessages(aggChat);
  assert.equal(result.response.status, 200, result.text);
  const row = await findAccessRow(result.requestId);
  assert.ok(row, '访问日志应落库');
  assert.equal(typeof row.detail.upstream_key_id, 'number');
  assert.equal(typeof row.detail.upstream_key_name, 'string');
  assert.equal(typeof row.detail.candidate_index, 'number');
  assert.equal(typeof row.detail.upstream_attempts, 'number');
  assert.equal(JSON.stringify(row.detail).includes(KEY_A1), false);
  assert.equal(JSON.stringify(row.detail).includes('sk-'), false);
});

function assertAc06LogsRedacted(
  okDetail: Record<string, unknown>,
  failDetail: Record<string, unknown>,
  listText: string,
  auditText: string,
  secrets: string[][],
) {
  const okMeta = withoutAttribution(okDetail);
  const failMeta = withoutAttribution(failDetail);
  const dumps = {
    'access-detail': `${JSON.stringify(okMeta)}\n${JSON.stringify(failMeta)}`,
    'access-attribution': `${JSON.stringify(okDetail.attribution ?? null)}\n${JSON.stringify(failDetail.attribution ?? null)}`,
    'access-list': listText,
    'server-log': serverLog,
  };
  // 06-decision-01：归因上游密钥也只保留末 4 位掩码 `****末4`，旧 key_prefix 掩码不得出现。
  assertNoSecrets(dumps, secrets);
  // 资源配置审计会按既有口径记录脱敏后的 baseUrl；这里只扫网关请求相关的
  // 审计增量（0 条）与密钥值/掩码/密文/Authorization，不把配置审计的 baseUrl 算进来。
  assertNoSecrets(
    { 'audit-list': auditText },
    secrets.filter(([label]) => label !== 'upstream-url'),
  );
  assertNoSecretsInDatabase(secrets);
}

function openKeyRow(keyId: number) {
  const database = new Database(dbPath);
  try {
    return database
      .prepare('SELECT key_cipher, key_prefix FROM ai_upstream_keys WHERE id = ?')
      .get(Number(keyId)) as { key_cipher: string; key_prefix: string } | undefined;
  } finally {
    database.close();
  }
}

function assertNoSecrets(dumps: Record<string, string>, secrets: string[][]) {
  for (const [where, dump] of Object.entries(dumps)) {
    for (const [label, secret] of secrets) {
      if (!secret) continue;
      assert.ok(!dump.includes(secret), `${where} 不得包含 ${label}`);
    }
  }
}

function withoutAttribution(detail: Record<string, unknown>) {
  const copy = { ...detail };
  delete copy.attribution;
  return copy;
}

function splitAccessDetail(text: string) {
  try {
    const parsed = JSON.parse(text || '{}') as Record<string, unknown>;
    return {
      meta: JSON.stringify(withoutAttribution(parsed)),
      attribution: JSON.stringify(parsed.attribution ?? null),
    };
  } catch {
    return { meta: text, attribution: '' };
  }
}

function assertNoSecretsInDatabase(secrets: string[][]) {
  const database = new Database(dbPath);
  try {
    const details = database
      .prepare('SELECT detail FROM access_logs')
      .all()
      .map((row) => splitAccessDetail(String(row.detail || '')));
    const accessMeta = details.map((item) => item.meta).join('\n');
    const accessAttribution = details.map((item) => item.attribution).join('\n');
    const auditDetails = database
      .prepare(
        `SELECT detail FROM audit_logs
          WHERE action LIKE 'resource.ai_upstream_key%' OR action LIKE '%ai_gateway%'`,
      )
      .all()
      .map((row) => String(row.detail || ''))
      .join('\n');
    for (const [label, secret] of secrets) {
      if (!secret) continue;
      assert.ok(!accessMeta.includes(secret), `access_logs.detail 不得包含 ${label}`);
      assert.ok(!accessAttribution.includes(secret), `access_logs.attribution 不得包含 ${label}`);
      assert.ok(!auditDetails.includes(secret), `audit_logs.detail 不得包含 ${label}`);
    }
  } finally {
    database.close();
  }
}
