import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  closeWorld,
  redactSecrets,
  registerSecret,
  rpcMessage,
  secret,
  startRecorder,
} from './helpers/s420-mcp-world.js';
import { startSyntheticInstance } from './helpers/p2cd-instance.js';
import { generateSecretKey } from '../src/platform/crypto.js';

/*
 * S4-20 C1 矩阵④：敏感值脱敏。
 *
 * - sanitizeMessage 经 src/modules/mcp/upstream-http.js 既有导出直测；
 * - redactAuditText/describeArgsForAudit 只经 HTTP 端点 + queryReadOnly 查 audit_logs；
 * - rpcInternalError 经根导出 + sink logger（module='mcp-gateway'，实现搬移后即
 *   LOG_MODULE 保持证明）；
 * - token 明文只在创建/轮换响应一次；列表/审计只见 12 位前缀；撤销/过期 401 语义。
 * - 合成秘密全部登记；断言只输出布尔/键名/长度，不输出值。
 */

const { sanitizeMessage } = await import('../src/modules/mcp/upstream-http.js');
const { rpcInternalError } = await import('../src/mcp-gateway.js');
const { MCP_TOKEN_PREFIX_LENGTH, authenticateMcpRequest, createMcpToken, hashToken } =
  await import('../src/mcp-tokens.js');
const { createLogger } = await import('../src/infra/logger.js');
const { db } = await import('../src/db.js');

test.after(async () => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  await closeWorld();
});

/* ------------------------------ sanitizeMessage ------------------------------ */

test('sanitizeMessage：query 凭据 / URL 内嵌凭据 / Bearer / 200 截断', () => {
  const queryToken = secret('query');
  const apiKey = secret('apikey');
  const bearer = secret('bearer');
  const userPass = secret('userpass');

  const query = sanitizeMessage(`https://example.test/a?token=${queryToken}&x=1`);
  assert.ok(!query.includes(queryToken), 'query token 不得原样出现');
  assert.match(query, /token=\[REDACTED\]/);

  const key = sanitizeMessage(`fetch https://example.test/a?x=1&key=${apiKey} failed`);
  assert.ok(!key.includes(apiKey), 'key 值不得原样出现');
  assert.match(key, /key=\[REDACTED\]/);

  const url = sanitizeMessage(`fetch https://user:${userPass}@example.test/x failed`);
  assert.ok(!url.includes(userPass), 'URL 凭据不得原样出现');
  assert.match(url, /\/\/\[REDACTED\]@/);

  const auth = sanitizeMessage(`upstream said: Bearer ${bearer}`);
  assert.ok(!auth.includes(bearer), 'Bearer 值不得原样出现');
  assert.match(auth, /Bearer \[REDACTED\]/);

  const long = sanitizeMessage(`x=${'a'.repeat(400)}`);
  assert.equal(long.length, 200, '错误消息必须截断到 200 字符');
});

/* ------------------------------ rpcInternalError ------------------------------ */

test('rpcInternalError：返回 -32603，日志 module=mcp-gateway、context 恰为 error+method、去 URL', () => {
  const pathToken = secret('path');
  const queryToken = secret('q2');
  const lines = [];
  const logger = createLogger({ sink: (line) => lines.push(line) });
  const result = rpcInternalError(
    new Error(`upstream https://evil.s420.example/p/${pathToken}?token=${queryToken} 崩溃`),
    'tools/call',
    logger,
  );
  assert.deepEqual(result, {
    error: {
      jsonrpc: '2.0',
      error: { code: -32603, message: 'Internal error', data: { error_code: 'internal_error' } },
    },
  });
  const [record] = lines.map((line) => JSON.parse(line));
  assert.equal(record.level, 'error');
  assert.equal(record.module, 'mcp-gateway');
  assert.deepEqual(Object.keys(record.context).sort(), ['error', 'method']);
  assert.equal(record.context.method, 'tools/call');
  const text = lines.join('\n');
  assert.ok(!text.includes(pathToken), '日志不得包含路径 token');
  assert.ok(!text.includes(queryToken), '日志不得包含 query token');
  assert.match(record.context.error, /\[url\]/);

  const longMethod = 'x'.repeat(80);
  rpcInternalError(new Error('boom'), longMethod, logger);
  const last = JSON.parse(lines[lines.length - 1]);
  assert.equal(last.context.method, 'x'.repeat(64), 'method 必须截断到 64');
});

/* ------------------------------ 审计脱敏（实例端到端） ------------------------------ */

let instance = null;
let mock = null;

// 3.0 空库不生成 secret.key；MCP 端点配置加密需要配对 key（见 schema-3.0 §9）。
function instanceDataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-secrets-'));
  generateSecretKey(path.join(dir, 'secret.key'));
  return dir;
}

test.before(async () => {
  mock = await startRecorder('A', (req, res, hit) => {
    if (hit.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    const message = rpcMessage(hit);
    const headers = { 'content-type': 'application/json', 'mcp-session-id': 's420-secrets-sess' };
    if (!message || message.id === undefined) {
      res.writeHead(202, headers).end();
      return;
    }
    let result = {};
    if (message.method === 'initialize') {
      result = {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 's420-secrets-mock', version: '1.0.0' },
      };
    } else if (message.method === 'tools/list') {
      result = {
        tools: [{ name: 'echo', description: 'Echo', inputSchema: { type: 'object' } }],
      };
    } else if (message.method === 'tools/call') {
      result = { content: [{ type: 'text', text: 'ok' }] };
    }
    res.writeHead(200, headers).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
  instance = await startSyntheticInstance({ preload: false, dataDir: instanceDataDir() });
  await instance.login();
});

test.after(async () => {
  if (instance) await instance.dispose();
  if (mock) await mock.close();
});

async function rpc(payload, { token, pathName = '/mcp' } = {}) {
  const response = await fetch(`${instance.baseUrl}${pathName}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  return { status: response.status, text };
}

function parseDetail(row) {
  try {
    return JSON.parse(row.detail);
  } catch {
    return {};
  }
}

/** 建一个指向回环 mock 的直连资源 + 全量工具 + token。 */
async function createProxyResourceWithToken(name) {
  const created = await instance.request('/api/v1/mcp/servers', {
    method: 'POST',
    body: {
      name,
      transport: 'http',
      url: `${mock.url}/mcp`,
      allowPrivate: true,
      directEnabled: true,
      timeout: 5,
    },
  });
  assert.equal(created.status, 201, redactSecrets(created.text));
  const server = created.body.data.server;
  const config = await instance.request(`/api/v1/mcp/servers/${server.id}/tools`);
  const draft = Object.fromEntries(config.body.data.tools.map((tool) => [tool.name, true]));
  await instance.request(`/api/v1/mcp/servers/${server.id}/tools`, {
    method: 'PUT',
    body: { tools: draft },
  });
  const tokenInfo = await instance.request(`/api/v1/mcp/servers/${server.id}/tokens`, {
    method: 'POST',
    body: { name: `${name}-token`, profile: 'full', rateLimit: 600 },
  });
  assert.equal(tokenInfo.status, 201, redactSecrets(tokenInfo.text));
  return { server, token: tokenInfo.body.data.plaintext };
}

test('describeArgsForAudit：审计只记参数键名 + 白名单摘要键，值全部脱敏', async () => {
  const querySecret = secret('audit-query');
  const apiSecret = secret('audit-api');
  // sk- 形态必须满足 12+ 位才会命中 redactAuditText 的裸凭据模式。
  const skSecret = 'sk-s420redact1234567890';
  registerSecret(querySecret, 'AUDIT_QUERY');
  registerSecret(apiSecret, 'AUDIT_API');
  registerSecret(skSecret, 'AUDIT_SK');

  const { server, token } = await createProxyResourceWithToken('S420 审计脱敏');

  const args = {
    query: `token=${querySecret} api_key:${apiSecret} ${skSecret}`,
    secret_field: 's420-never-in-summary',
    kind: 'raw',
  };
  const outcome = await rpc(
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'echo', arguments: args },
    },
    { token, pathName: `/mcp/s/${server.slug}` },
  );
  assert.equal(outcome.status, 200, redactSecrets(outcome.text));

  const rows = instance.query.all(
    `SELECT detail FROM audit_logs WHERE action = 'mcp.call' AND target_name = ? ORDER BY id DESC LIMIT 5`,
    [server.slug],
  );
  assert.ok(rows.length >= 1, '应有 mcp.call 审计');
  const detail = parseDetail(rows[0]);
  assert.equal(detail.tool, 'echo');
  assert.deepEqual(detail.keys, ['query', 'secret_field', 'kind'], '审计只记参数键名');
  assert.ok(!('summary' in detail), 'detail 不再保存参数摘要');
  const detailText = JSON.stringify(detail);
  assert.ok(!detailText.includes(querySecret), '审计不得包含 query 秘密');
  assert.ok(!detailText.includes(apiSecret), '审计不得包含 api_key 秘密');
  assert.ok(!detailText.includes(skSecret), '审计不得包含 sk- 秘密');
});

/* ------------------------------ token 生命周期 ------------------------------ */

async function createBuiltinToken(name) {
  const created = await instance.request('/api/v1/mcp/servers/0/tokens', {
    method: 'POST',
    body: { name, profile: 'readonly', rateLimit: 600 },
  });
  assert.equal(created.status, 201, redactSecrets(created.text));
  registerSecret(created.body.data.plaintext, 'PLAIN_TOKEN');
  return created.body.data;
}

function tokenAudit(action, name) {
  const rows = instance.query.all(
    `SELECT detail FROM audit_logs WHERE action = ? AND target_name = ? ORDER BY id DESC LIMIT 3`,
    [action, name],
  );
  assert.ok(rows.length >= 1, `${action} 应有审计`);
  return { detail: parseDetail(rows[0]), raw: rows[0].detail };
}

test('token 明文只在创建响应出现一次；列表/审计只见 12 位前缀', async () => {
  const created = await createBuiltinToken('s420-lifecycle');
  const plain = created.plaintext;
  assert.match(plain, /^sk-[A-Za-z0-9]{48}$/);
  assert.equal(plain.length, 51, 'sk- + 48 位 base62');
  assert.equal(MCP_TOKEN_PREFIX_LENGTH, 12);
  assert.equal(created.item.tokenPrefix, plain.slice(0, 12), '前缀必须是明文前 12 位');
  assert.equal(created.item.tokenPrefix.length, 12);

  const list = await instance.request('/api/v1/mcp/servers/0/tokens');
  assert.equal(list.status, 200, redactSecrets(list.text));
  const listed = list.body.data.find((item) => item.id === created.item.id);
  assert.ok(listed, '列表应包含新 token');
  assert.equal(listed.tokenPrefix, plain.slice(0, 12));
  for (const key of ['token', 'plaintext', 'tokenHash', 'token_hash', 'hash']) {
    assert.ok(!(key in listed), `列表不得暴露 ${key}`);
  }
  assert.ok(!list.text.includes(plain), '列表响应不得包含明文');

  const audit = tokenAudit('mcp.token_create', 's420-lifecycle');
  assert.equal(audit.detail.prefix, plain.slice(0, 12), '审计只记 12 位前缀');
  assert.ok(!audit.raw.includes(plain), '审计不得包含明文');
});

test('token 轮换/撤销：previousPrefix、旧明文立即失效、审计只记前后前缀', async () => {
  const created = await createBuiltinToken('s420-rotate');
  const plain = created.plaintext;
  const rotated = await instance.request(`/api/v1/mcp/tokens/${created.item.id}/actions/rotate`, {
    method: 'POST',
  });
  assert.equal(rotated.status, 200, redactSecrets(rotated.text));
  const newPlain = rotated.body.data.plaintext;
  registerSecret(newPlain, 'ROTATED_TOKEN');
  assert.match(newPlain, /^sk-[A-Za-z0-9]{48}$/);
  assert.notEqual(newPlain, plain, '轮换必须换新明文');
  assert.equal(rotated.body.data.previousPrefix, plain.slice(0, 12), '轮换响应带旧前缀');
  assert.equal(rotated.body.data.item.tokenPrefix, newPlain.slice(0, 12));
  const audit = tokenAudit('mcp.token_rotate', 's420-rotate');
  assert.equal(audit.detail.oldPrefix, plain.slice(0, 12));
  assert.equal(audit.detail.prefix, newPlain.slice(0, 12));
  assert.ok(!audit.raw.includes(newPlain), '轮换审计不得包含新明文');

  const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
  const withOld = await rpc(ping, { token: plain });
  assert.equal(withOld.status, 401, '旧 token 轮换后必须立即失效');
  const withNew = await rpc(ping, { token: newPlain });
  assert.equal(withNew.status, 200, redactSecrets(withNew.text));

  const revoked = await instance.request(`/api/v1/mcp/tokens/${created.item.id}`, {
    method: 'DELETE',
  });
  assert.equal(revoked.status, 204, redactSecrets(revoked.text));
  const afterRevoke = await rpc(ping, { token: newPlain });
  assert.equal(afterRevoke.status, 401, '撤销后必须 401');
});

test('authenticateMcpRequest（模块级）：过期 token 区分 token_expired、哈希+前缀双重校验', async () => {
  const created = createMcpToken(
    { name: 's420-expired', profile: 'readonly', rateLimit: 600 },
    { endpointType: 'resource', endpointId: 0 },
  );
  registerSecret(created.token, 'EXPIRED_TOKEN');
  const authOk = authenticateMcpRequest({
    headers: { authorization: `Bearer ${created.token}` },
  });
  assert.equal(authOk.ok, true);
  assert.equal(authOk.token.token_hash, hashToken(created.token), '存储必须是 SHA-256 哈希');

  db.prepare('UPDATE mcp_tokens SET expires_at = ? WHERE id = ?').run(
    new Date(Date.now() - 60_000).toISOString(),
    created.item.id,
  );
  const expired = authenticateMcpRequest({
    headers: { authorization: `Bearer ${created.token}` },
  });
  assert.equal(expired.ok, false);
  assert.equal(expired.reason, 'token_expired', '过期必须与无效区分');

  // 前缀一致性复核：同哈希不同前缀（构造不出同哈希异前缀的真实 token，用 DB 改前缀模拟）。
  db.prepare('UPDATE mcp_tokens SET expires_at = NULL, token_prefix = ? WHERE id = ?').run(
    'sk-tampered0',
    created.item.id,
  );
  const tampered = authenticateMcpRequest({
    headers: { authorization: `Bearer ${created.token}` },
  });
  assert.equal(tampered.ok, false);
  assert.equal(tampered.reason, 'unauthorized', '前缀不符必须拒绝');
});
