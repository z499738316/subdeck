import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startSyntheticInstance } from './helpers/p2cd-instance.js';

/*
 * P4 公开 MCP 基线 parity：e923e6a worktree vs 当前工作树。
 * 两侧都启隔离实例，种子对象同名同 slug；只比较状态/头/JSON-RPC 体，
 * 不比较端口、Token 明文/前缀、时间戳。全程无真实外呼。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'e923e6a';
const worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-p4-parity-wt-'));
const suffix = crypto.randomBytes(3).toString('hex');
const slugs = {
  resource: `p4par-res-${suffix}`,
  aggregation: `p4par-agg-${suffix}`,
  member: `p4par-mem-${suffix}`,
};
const HEADER_KEYS = ['content-type', 'cache-control', 'allow', 'www-authenticate'];

let base = null;
let current = null;
let baseCtx = null;
let currentCtx = null;

function pickHeaders(result) {
  const out = {};
  for (const key of HEADER_KEYS) {
    if (result.headers[key] !== undefined) out[key] = result.headers[key];
  }
  return out;
}

// P9 2.0.0 版本升级后，parity 只比较协议形状，不比较 serverInfo.version 字面量：
// 基线 worktree 与当前树的版本号必然不同（版本正确性由 mcp-p4-public-api 等套件断言）。
const VERSION_PLACEHOLDER = '[VERSION]';

// 2.1.0 用户可见品牌改为「订阅控制台（Sub-Deck）」；parity 只比较协议形状，
// 品牌文案按等价别名归一（含中文排版空格差异），品牌契约由品牌测试断言。
const BRAND_TEXT = '订阅控制台（Sub-Deck）';

// Token 格式已统一为 sk-+48 base62；基线 worktree（e923e6a）仍生成旧 sdk_ 值，
// parity 只比较协议形状，因此两侧格式都必须接受。
const TOKEN_EITHER = /^(?:sk-[A-Za-z0-9]{48}|sdk_[0-9a-f]{8}_[0-9a-f]{48})$/;

function normalizeBrand(value) {
  if (typeof value === 'string') {
    return value
      .split(BRAND_TEXT)
      .join('Sub-Deck')
      .replace(/\s*Sub-Deck\s*/g, ' Sub-Deck ');
  }
  if (Array.isArray(value)) return value.map(normalizeBrand);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, normalizeBrand(item)]),
  );
}

function normalizeBody(body) {
  if (Array.isArray(body)) return body.map(normalizeBody);
  if (!body || typeof body !== 'object') return body;
  if (!body.result || typeof body.result !== 'object' || Array.isArray(body.result)) return body;
  const { serverInfo } = body.result;
  if (!serverInfo || typeof serverInfo !== 'object' || Array.isArray(serverInfo)) return body;
  if (typeof serverInfo.version !== 'string') return body;
  return {
    ...body,
    result: { ...body.result, serverInfo: { ...serverInfo, version: VERSION_PLACEHOLDER } },
  };
}

/*
 * 工具描述属于有意演进的文案（资源不直接发布、新增 file 聚合等），parity 只比较
 * 协议/工具注册表形状；描述文案由本文件末尾的显式断言与 MCP 特征测试覆盖。
 */
function normalizeToolDescriptions(value) {
  if (Array.isArray(value)) return value.map(normalizeToolDescriptions);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === 'description' && typeof item === 'string') {
      out[key] = '[description]';
    } else {
      out[key] = normalizeToolDescriptions(item);
    }
  }
  return out;
}

function normalize(result) {
  return {
    status: result.status,
    headers: pickHeaders(result),
    body: normalizeToolDescriptions(normalizeBrand(normalizeBody(result.body))),
  };
}

function scrub(value, origin) {
  if (typeof value === 'string') return value.split(origin).join('[BASE]');
  if (Array.isArray(value)) return value.map((item) => scrub(item, origin));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrub(item, origin)]));
}

async function seedObjects(instance) {
  await instance.login();
  const resource = await instance.request('/api/mcp/servers', {
    method: 'POST',
    body: {
      name: 'P4 Parity Resource',
      slug: slugs.resource,
      transport: 'http',
      url: 'http://127.0.0.1:9/mcp',
      allowPrivate: true,
      directEnabled: true,
      timeout: 1,
    },
  });
  assert.equal(resource.status, 201);
  const aggregation = await instance.request('/api/mcp/aggregations', {
    method: 'POST',
    body: { name: 'P4 Parity Aggregation', slug: slugs.aggregation },
  });
  assert.equal(aggregation.status, 201);
  const member = await instance.request(
    `/api/mcp/aggregations/${aggregation.body.aggregation.id}/servers`,
    {
      method: 'POST',
      body: {
        name: 'P4 Parity Member',
        slug: slugs.member,
        transport: 'http',
        url: 'http://127.0.0.1:9/mcp',
        allowPrivate: true,
        timeout: 1,
      },
    },
  );
  assert.equal(member.status, 201);
  return { resourceId: resource.body.server.id, aggregationId: aggregation.body.aggregation.id };
}

async function seedTokens(instance, objects) {
  const builtin = await instance.request('/api/mcp/tokens', {
    method: 'POST',
    body: { name: 'p4par-builtin', profile: 'full' },
  });
  assert.equal(builtin.status, 201);
  const resourceToken = await instance.request(`/api/mcp/servers/${objects.resourceId}/tokens`, {
    method: 'POST',
    body: { name: 'p4par-resource', profile: 'full' },
  });
  assert.equal(resourceToken.status, 201);
  const aggregationToken = await instance.request(
    `/api/mcp/aggregations/${objects.aggregationId}/tokens`,
    { method: 'POST', body: { name: 'p4par-aggregation', profile: 'full' } },
  );
  assert.equal(aggregationToken.status, 201);
  assert.match(builtin.body.plaintext, TOKEN_EITHER);
  return {
    builtinToken: builtin.body.plaintext,
    builtinTokenId: builtin.body.item.id,
    resourceToken: resourceToken.body.plaintext,
    aggregationToken: aggregationToken.body.plaintext,
  };
}

async function seed(instance) {
  const objects = await seedObjects(instance);
  return seedTokens(instance, objects);
}

function rpc(instance, pathName, body, { token, rawBody, headers = {}, method = 'POST' } = {}) {
  const finalHeaders = { ...headers };
  if (token) finalHeaders.authorization = `Bearer ${token}`;
  return instance.request(pathName, { method, body, rawBody, headers: finalHeaders, auth: false });
}

async function compare(name, run) {
  const [left, right] = await Promise.all([run(base, baseCtx), run(current, currentCtx)]);
  assert.deepEqual(normalize(right), normalize(left), `parity 差异：${name}`);
}

async function compareTokens(name, run, leftToken, rightToken) {
  const [left, right] = await Promise.all([run(base, leftToken), run(current, rightToken)]);
  assert.deepEqual(normalize(right), normalize(left), `parity 差异：${name}`);
}

async function sseFirstEvent(instance, token) {
  const controller = new AbortController();
  const response = await fetch(`${instance.baseUrl}/mcp`, {
    headers: { authorization: `Bearer ${token}`, accept: 'text/plain' },
    signal: controller.signal,
  });
  const reader = response.body.getReader();
  const first = await reader.read();
  controller.abort();
  return {
    status: response.status,
    contentType: response.headers.get('content-type'),
    event: Buffer.from(first.value).toString('utf8'),
  };
}

before(async () => {
  execFileSync('git', ['worktree', 'add', '--detach', worktree, BASE], { cwd: root });
  base = await startSyntheticInstance({ cwd: worktree });
  current = await startSyntheticInstance({ cwd: root });
  baseCtx = await seed(base);
  currentCtx = await seed(current);
});

after(async () => {
  if (base) await base.dispose();
  if (current) await current.dispose();
  try {
    execFileSync('git', ['worktree', 'remove', '--force', worktree], { cwd: root });
  } catch {
    fs.rmSync(worktree, { recursive: true, force: true });
    try {
      execFileSync('git', ['worktree', 'prune'], { cwd: root });
    } catch {
      /* ignore */
    }
  }
});

const PUBLIC_CASES = [
  [
    '未知路径',
    (i, c) =>
      rpc(
        i,
        '/mcp/s/not-exist-p4',
        { jsonrpc: '2.0', id: 1, method: 'ping' },
        { token: c.builtinToken },
      ),
  ],
  ['非 POST/GET', (i, c) => rpc(i, '/mcp', null, { method: 'PUT', token: c.builtinToken })],
  [
    '坏 Token + 错 CT',
    (i) => rpc(i, '/mcp', null, { token: 'bad', headers: { 'content-type': 'text/plain' } }),
  ],
  [
    '绑定不匹配 + 错 CT',
    (i, c) =>
      rpc(i, `/mcp/s/${slugs.resource}`, null, {
        token: c.builtinToken,
        headers: { 'content-type': 'text/plain' },
      }),
  ],
  [
    '合法 Token + 错 CT',
    (i, c) =>
      rpc(i, '/mcp', null, {
        token: c.builtinToken,
        headers: { 'content-type': 'text/plain' },
      }),
  ],
  [
    '超大 body + 非法 JSON',
    (i, c) =>
      rpc(i, '/mcp', null, {
        token: c.builtinToken,
        rawBody: 'x'.repeat(1024 * 1024 + 1),
        headers: { 'content-type': 'application/json' },
      }),
  ],
  [
    '合法 CT + 非法 JSON',
    (i, c) =>
      rpc(i, '/mcp', null, {
        token: c.builtinToken,
        rawBody: '{oops',
        headers: { 'content-type': 'application/json' },
      }),
  ],
  ['JSON 数组', (i, c) => rpc(i, '/mcp', [], { token: c.builtinToken })],
  [
    '未知 method',
    (i, c) => rpc(i, '/mcp', { jsonrpc: '2.0', id: 9, method: 'nope' }, { token: c.builtinToken }),
  ],
  [
    'initialize 任意 Accept',
    (i, c) =>
      rpc(
        i,
        '/mcp',
        { jsonrpc: '2.0', id: 2, method: 'initialize', params: {} },
        {
          token: c.builtinToken,
          headers: { accept: 'text/plain' },
        },
      ),
  ],
  [
    'ping',
    (i, c) => rpc(i, '/mcp', { jsonrpc: '2.0', id: 3, method: 'ping' }, { token: c.builtinToken }),
  ],
  [
    '内置 tools/list',
    (i, c) =>
      rpc(i, '/mcp', { jsonrpc: '2.0', id: 4, method: 'tools/list' }, { token: c.builtinToken }),
  ],
  [
    '资源 initialize',
    (i, c) =>
      rpc(
        i,
        `/mcp/s/${slugs.resource}`,
        { jsonrpc: '2.0', id: 5, method: 'initialize', params: {} },
        {
          token: c.resourceToken,
        },
      ),
  ],
  [
    '聚合 initialize',
    (i, c) =>
      rpc(
        i,
        `/mcp/g/${slugs.aggregation}`,
        { jsonrpc: '2.0', id: 6, method: 'initialize', params: {} },
        {
          token: c.aggregationToken,
        },
      ),
  ],
];

test('公开入口判定顺序与错误体逐场景 0 差异', async () => {
  for (const [name, run] of PUBLIC_CASES) await compare(name, run);
});

test('公开 SSE 首帧与响应头 0 差异', async () => {
  const [left, right] = await Promise.all([
    sseFirstEvent(base, baseCtx.builtinToken),
    sseFirstEvent(current, currentCtx.builtinToken),
  ]);
  assert.equal(right.status, left.status);
  assert.equal(right.contentType, left.contentType);
  assert.equal(right.event, left.event);
  assert.match(left.event, /event: endpoint/);
});

test('Token 生命周期（轮换/旧 Token 失效/吊销）0 差异', async () => {
  const rotate = async (instance, ctx) => {
    const result = await instance.request(`/api/mcp/tokens/${ctx.builtinTokenId}/rotate`, {
      method: 'POST',
    });
    assert.equal(result.status, 200);
    assert.match(result.body.plaintext, TOKEN_EITHER);
    return result.body.plaintext;
  };
  const baseNew = await rotate(base, baseCtx);
  const currentNew = await rotate(current, currentCtx);
  await compare('轮换后旧 Token', (i, c) =>
    rpc(i, '/mcp', { jsonrpc: '2.0', id: 10, method: 'ping' }, { token: c.builtinToken }),
  );
  await compareTokens(
    '轮换后新 Token',
    (i, token) => rpc(i, '/mcp', { jsonrpc: '2.0', id: 11, method: 'ping' }, { token }),
    baseNew,
    currentNew,
  );
  const baseRevoke = await base.request(`/api/mcp/tokens/${baseCtx.builtinTokenId}`, {
    method: 'DELETE',
  });
  const currentRevoke = await current.request(`/api/mcp/tokens/${currentCtx.builtinTokenId}`, {
    method: 'DELETE',
  });
  assert.equal(currentRevoke.status, baseRevoke.status);
  assert.equal(currentRevoke.body.item.status, baseRevoke.body.item.status);
  await compareTokens(
    '吊销后的新 Token',
    (i, token) => rpc(i, '/mcp', { jsonrpc: '2.0', id: 12, method: 'ping' }, { token }),
    baseNew,
    currentNew,
  );
});

test('内置启停与删除保护的管理端响应 0 差异', async () => {
  const freshToken = async (instance) => {
    const result = await instance.request('/api/mcp/tokens', {
      method: 'POST',
      body: { name: 'p4par-fresh', profile: 'full' },
    });
    assert.equal(result.status, 201);
    return result.body.plaintext;
  };
  const baseFresh = await freshToken(base);
  const currentFresh = await freshToken(current);
  const disable = (instance) =>
    instance.request('/api/mcp/servers/0', {
      method: 'PUT',
      body: { enabled: false },
    });
  const enable = (instance) =>
    instance.request('/api/mcp/servers/0', {
      method: 'PUT',
      body: { enabled: true },
    });
  const baseDisable = await disable(base);
  const currentDisable = await disable(current);
  assert.equal(currentDisable.status, baseDisable.status);
  await compareTokens(
    '停用后公开 ping',
    (i, token) => rpc(i, '/mcp', { jsonrpc: '2.0', id: 13, method: 'ping' }, { token }),
    baseFresh,
    currentFresh,
  );
  const baseDelete = await base.request('/api/mcp/servers/0', { method: 'DELETE' });
  const currentDelete = await current.request('/api/mcp/servers/0', { method: 'DELETE' });
  assert.deepEqual(normalize(currentDelete), normalize(baseDelete));
  await enable(base);
  await enable(current);
});

test('管理端工具注册表与 Profile 响应 0 差异（归一化端口，描述文案除外）', async () => {
  const baseTools = await base.request('/api/mcp/tools');
  const currentTools = await current.request('/api/mcp/tools');
  assert.equal(baseTools.status, 200);
  assert.equal(currentTools.status, 200);
  assert.deepEqual(
    normalizeToolDescriptions(normalizeBrand(scrub(currentTools.body, current.baseUrl))),
    normalizeToolDescriptions(normalizeBrand(scrub(baseTools.body, base.baseUrl))),
  );
  // 当前实现的工具描述按新发布口径更新：资源不再宣称有公开路径，聚合列表含 file。
  const byName = new Map(currentTools.body.tools.map((tool) => [tool.name, tool]));
  assert.match(byName.get('list_resources').description, /资源不直接发布/);
  assert.ok(!byName.get('list_resources').description.includes('公开路径摘要'));
  assert.match(byName.get('list_aggregates').description, /file/);
  const baseProfiles = await base.request('/api/mcp/profiles');
  const currentProfiles = await current.request('/api/mcp/profiles');
  assert.deepEqual(normalize(currentProfiles), normalize(baseProfiles));
});
