import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import test from 'node:test';

/*
 * 统一随机令牌格式（AC-01/02/03）：
 * - generateToken() 只产出 `sk-` + 48 位 base62（总长 51），前缀 12 位、hash 为 SHA-256；
 * - 创建/列表/审计：明文只在创建/轮换响应出现一次，列表与审计只有 12 位前缀；
 * - 认证仍为完整值 SHA-256 查行 + 12 位前缀二次校验（不按前缀查行）；
 * - 旧 `sdk_<8hex>_<48hex>` Token 继续有效，且新建/轮换其他 Token 不改写旧行；
 * - 轮换只影响自身，已撤销轮换仍报 token_revoked。
 *
 * 断言消息只输出状态/长度/布尔，不打印完整 Token 或 hash。
 */

const legacyDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-token-legacy-'));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-token-format-'));
process.env.DATA_DIR = legacyDataDir;
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';
process.env.SUB_DECK_MCP_SCHEDULER = '0';

const { generateToken, MCP_TOKEN_PREFIX_LENGTH } = await import('../src/mcp-tokens.js');
const { db } = await import('../src/db.js');
const { startSyntheticInstance } = await import('./helpers/p2cd-instance.js');
const { generateSecretKey } = await import('../src/platform/crypto.js');
// 3.0 空库不生成 secret.key；MCP 端点配置加密需要配对 key（见 schema-3.0 §9）。
generateSecretKey(path.join(dataDir, 'secret.key'));

const TOKEN_PATTERN = /^sk-[A-Za-z0-9]{48}$/;
const PREFIX_PATTERN = /^sk-[A-Za-z0-9]{9}$/;
const LEGACY_PATTERN = /^sdk_[0-9a-f]{8}_[0-9a-f]{48}$/;
const PING = { jsonrpc: '2.0', id: 1, method: 'ping' };

let instance = null;
let dbWriter = null;

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

async function rpc({ token, pathName = '/mcp', headers = {} } = {}) {
  return instance.request(pathName, {
    method: 'POST',
    auth: false,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    rawBody: JSON.stringify(PING),
  });
}

async function createToken(pathname, name) {
  const result = await instance.request(pathname, {
    method: 'POST',
    body: { name, profile: 'readonly', rateLimit: 600 },
  });
  assert.equal(result.status, 201, `创建 Token 应返回 201：${result.status}`);
  return result.body.data;
}

function tokenRow(id) {
  return instance.query.get('SELECT token_hash, token_prefix FROM mcp_tokens WHERE id = ?', [id]);
}

function latestTokenAudit(action, name) {
  const row = instance.query.get(
    'SELECT detail FROM audit_logs WHERE action = ? AND target_name = ? ORDER BY id DESC LIMIT 1',
    [action, name],
  );
  assert.ok(row, `${action} 应有审计`);
  return { raw: String(row.detail), detail: JSON.parse(row.detail) };
}

function insertLegacyToken(plain, name) {
  const result = dbWriter
    .prepare(
      `INSERT INTO mcp_tokens
        (name, endpoint_type, endpoint_id, profile, token_hash, token_prefix,
         scopes, tool_scope, rate_limit, enabled, created_at)
       VALUES (?, 'resource', 0, 'readonly', ?, ?, 'read', '[]', 600, 1, ?)`,
    )
    .run(name, sha256(plain), plain.slice(0, MCP_TOKEN_PREFIX_LENGTH), new Date().toISOString());
  return Number(result.lastInsertRowid);
}

test.before(async () => {
  instance = await startSyntheticInstance({ preload: false, dataDir });
  await instance.login();
  dbWriter = new Database(instance.dbPath);
  dbWriter.exec('PRAGMA busy_timeout = 5000');
  dbWriter.exec('PRAGMA journal_mode = WAL');
});

test.after(async () => {
  try {
    dbWriter?.close();
  } catch {
    /* already closed */
  }
  if (instance) await instance.dispose();
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(legacyDataDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/* ------------------------------ 生成函数 ------------------------------ */

test('generateToken：200 次全部为 sk-+48 位 base62、唯一、覆盖 62 字符、前缀与 hash 正确', () => {
  assert.equal(MCP_TOKEN_PREFIX_LENGTH, 12);
  const samples = Array.from({ length: 200 }, () => generateToken());
  const plains = new Set();
  const characters = new Set();
  for (const sample of samples) {
    assert.match(sample.plain, TOKEN_PATTERN, '明文必须匹配 sk-+48 base62');
    assert.equal(sample.plain.length, 51);
    assert.equal(sample.plain.startsWith('sk-'), true);
    assert.equal(/[-_+/=]/.test(sample.plain.slice(3)), false, 'sk- 后不得含 - _ + / =');
    assert.match(sample.prefix, PREFIX_PATTERN, '前缀必须为 sk-+9 位 base62');
    assert.equal(sample.prefix.length, 12);
    assert.equal(sample.prefix, sample.plain.slice(0, MCP_TOKEN_PREFIX_LENGTH));
    assert.equal(sample.hash, sha256(sample.plain), 'hash 必须是完整明文的 SHA-256');
    assert.match(sample.hash, /^[0-9a-f]{64}$/);
    plains.add(sample.plain);
    for (const character of sample.plain.slice(3)) characters.add(character);
  }
  assert.equal(plains.size, 200, '200 次生成必须互不相同');
  // 200*48 次抽样覆盖 62 个字母数字中每一个（非概率性阈值，只防字符集退化为 hex）。
  assert.equal(characters.size, 62, '字符集必须覆盖 A-Za-z0-9 共 62 个');
});

/* --------------------------- 创建 / 列表 / 审计 --------------------------- */

test('创建/列表/审计：明文只在创建响应一次，列表与审计只含 12 位前缀', async () => {
  const name = '格式-创建列表';
  const created = await createToken('/api/v1/mcp/tokens', name);
  assert.match(created.plaintext, TOKEN_PATTERN);
  assert.equal(created.item.tokenPrefix, created.plaintext.slice(0, 12));

  const serverCreated = await createToken('/api/v1/mcp/servers/0/tokens', '格式-端点创建');
  assert.match(serverCreated.plaintext, TOKEN_PATTERN);
  assert.equal(serverCreated.item.tokenPrefix, serverCreated.plaintext.slice(0, 12));

  const list = await instance.request('/api/v1/mcp/tokens');
  assert.equal(list.status, 200);
  const listed = list.body.data.find((item) => item.id === created.item.id);
  assert.ok(listed, '列表应包含新 Token');
  assert.match(listed.tokenPrefix, PREFIX_PATTERN);
  assert.equal(listed.tokenPrefix.length, 12);
  for (const key of ['token', 'plaintext', 'tokenHash', 'token_hash', 'hash']) {
    assert.equal(key in listed, false, `列表不得暴露 ${key}`);
  }
  assert.equal(list.text.includes(created.plaintext), false, '列表响应不得包含明文');
  assert.equal(list.text.includes(tokenRow(created.item.id).token_hash), false, '列表不得含 hash');

  const audit = latestTokenAudit('mcp.token_create', name);
  assert.equal(audit.detail.prefix, created.plaintext.slice(0, 12), '审计只记 12 位前缀');
  assert.equal(audit.raw.includes(created.plaintext), false, '审计不得包含明文');
  assert.equal(audit.raw.includes(tokenRow(created.item.id).token_hash), false, '审计不得含 hash');
  assert.equal(Object.hasOwn(audit.detail, 'token'), false);
  assert.equal(Object.hasOwn(audit.detail, 'plaintext'), false);
});

/* ------------------------------ 调用鉴权 ------------------------------ */

test('调用：正确值 ping 200；错误值/仅前缀/同前缀不同后缀 401；query token 不生效', async () => {
  const created = await createToken('/api/v1/mcp/servers/0/tokens', '格式-鉴权');
  const plain = created.plaintext;

  const ok = await rpc({ token: plain });
  assert.equal(ok.status, 200, '正确 Token 必须 200');

  for (const [label, token] of [
    ['错误值', `sk-${'A'.repeat(48)}`],
    ['仅 12 位前缀', plain.slice(0, 12)],
    ['同前缀不同后缀', `${plain.slice(0, 12)}${'B'.repeat(39)}`],
  ]) {
    const denied = await rpc({ token });
    assert.equal(denied.status, 401, `${label} 必须 401`);
  }

  const query = await instance.request(`/mcp?token=${encodeURIComponent(plain)}`, {
    method: 'POST',
    auth: false,
    headers: { 'content-type': 'application/json' },
    rawBody: JSON.stringify(PING),
  });
  assert.equal(query.status, 401, 'query token 不得鉴权');
});

/* -------------------------------- 轮换 -------------------------------- */

test('轮换：新值新格式、previousPrefix、旧值 401、其它 Token 200、只改目标行、审计只含前缀', async () => {
  const target = await createToken('/api/v1/mcp/tokens', '格式-轮换目标');
  const other = await createToken('/api/v1/mcp/tokens', '格式-轮换无关');
  const plain = target.plaintext;
  const targetBefore = tokenRow(target.item.id);
  const otherBefore = tokenRow(other.item.id);

  const rotated = await instance.request(`/api/v1/mcp/tokens/${target.item.id}/actions/rotate`, {
    method: 'POST',
  });
  assert.equal(rotated.status, 200, '轮换应 200');
  const newPlain = rotated.body.data.plaintext;
  assert.match(newPlain, TOKEN_PATTERN, '轮换值必须为新格式');
  assert.equal(rotated.body.data.previousPrefix, target.item.tokenPrefix);
  assert.equal(rotated.body.data.item.tokenPrefix, newPlain.slice(0, 12));

  assert.equal((await rpc({ token: plain })).status, 401, '旧值轮换后必须 401');
  assert.equal((await rpc({ token: newPlain })).status, 200, '新值必须 200');
  assert.equal((await rpc({ token: other.plaintext })).status, 200, '其它 Token 不受影响');

  const targetAfter = tokenRow(target.item.id);
  const otherAfter = tokenRow(other.item.id);
  assert.notEqual(targetAfter.token_hash, targetBefore.token_hash);
  assert.equal(targetAfter.token_prefix, newPlain.slice(0, 12));
  assert.equal(otherAfter.token_hash, otherBefore.token_hash, '无关 Token 的 hash 不得变化');
  assert.equal(otherAfter.token_prefix, otherBefore.token_prefix, '无关 Token 的前缀不得变化');

  const audit = latestTokenAudit('mcp.token_rotate', '格式-轮换目标');
  assert.equal(audit.detail.oldPrefix, target.item.tokenPrefix);
  assert.equal(audit.detail.prefix, newPlain.slice(0, 12));
  assert.equal(audit.raw.includes(newPlain), false, '轮换审计不得包含新明文');

  const revoke = await instance.request(`/api/v1/mcp/tokens/${target.item.id}`, {
    method: 'DELETE',
  });
  assert.equal(revoke.status, 204, '撤销应 204');
  const again = await instance.request(`/api/v1/mcp/tokens/${target.item.id}/actions/rotate`, {
    method: 'POST',
  });
  assert.equal(again.status, 400, '已撤销轮换必须 400');
  assert.equal(again.body?.error?.code, 'token_revoked');
});

/* --------------------------- 旧 sdk_ Token 兼容 --------------------------- */

test('旧 sdk_ Token：继续鉴权、同前缀不同 hash 各自可用、新建/轮换后行逐字节不变、撤销后 401', async () => {
  const sharedPrefix = `sdk_${crypto.randomBytes(4).toString('hex')}`;
  const plainA = `${sharedPrefix}_${crypto.randomBytes(24).toString('hex')}`;
  const plainB = `${sharedPrefix}_${crypto.randomBytes(24).toString('hex')}`;
  assert.match(plainA, LEGACY_PATTERN);
  assert.match(plainB, LEGACY_PATTERN);
  assert.equal(plainA.slice(0, 12), plainB.slice(0, 12), '用例必须共用 12 位前缀');

  const idA = insertLegacyToken(plainA, '旧格式-A');
  const idB = insertLegacyToken(plainB, '旧格式-B');
  const beforeA = tokenRow(idA);
  const beforeB = tokenRow(idB);

  assert.equal((await rpc({ token: plainA })).status, 200, '旧格式 A 必须可鉴权');
  assert.equal((await rpc({ token: plainB })).status, 200, '旧格式 B 必须可鉴权');
  assert.notEqual(beforeA.token_hash, beforeB.token_hash, '同前缀必须不同 hash');

  // 新建与轮换其他新格式 Token 后，旧行 hash/prefix 逐字节不变。
  const fresh = await createToken('/api/v1/mcp/tokens', '旧格式-新相邻');
  await instance.request(`/api/v1/mcp/tokens/${fresh.item.id}/actions/rotate`, { method: 'POST' });
  assert.deepEqual(tokenRow(idA), beforeA, '旧格式 A 行不得被改写');
  assert.deepEqual(tokenRow(idB), beforeB, '旧格式 B 行不得被改写');
  assert.equal((await rpc({ token: plainA })).status, 200, '新建/轮换后旧格式 A 仍 200');

  const list = await instance.request('/api/v1/mcp/servers/0/tokens');
  assert.equal(list.status, 200);
  for (const id of [idA, idB]) {
    const item = list.body.data.find((entry) => entry.id === id);
    assert.ok(item, '列表应包含旧格式 Token');
    assert.equal(item.tokenPrefix, sharedPrefix, '列表必须显示旧前缀原值');
  }
  assert.equal(list.text.includes(plainA), false, '列表不得包含旧明文');

  const revoked = await instance.request(`/api/v1/mcp/tokens/${idA}`, { method: 'DELETE' });
  assert.equal(revoked.status, 204);
  assert.equal((await rpc({ token: plainA })).status, 401, '撤销后旧格式必须 401');
  assert.equal((await rpc({ token: plainB })).status, 200, '撤销 A 不影响同前缀的 B');
  assert.deepEqual(tokenRow(idB), beforeB, '撤销 A 不得改写 B 行');
  assert.deepEqual(tokenRow(idA), beforeA, '撤销只写 revoked_at，不改 hash/prefix');
});
