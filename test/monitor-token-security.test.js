/*
 * 主机 token 生命周期、存储脱敏与 secret.key 场景：
 * - `hk_` + 32 位 base62、列表只显示 hk_••••<末4位>、完整 token 仅显式 POST；
 * - DB 只存密文 + SHA-256 哈希 + 末 4 位提示，db/wal/shm 无完整 token 明文；
 * - 轮换后旧 token 立即 401、新 token 2xx；删除后旧 token 统一 401；
 * - 审计记录存在且不含 token；
 * - 名称/分组/到期/标签校验与编辑（改名不改 token）；
 * - secret.key 缺失且已有密文时：列表可读、查看/轮换/安装命令/新建/上报返回可操作 503，
 *   不 500、不回显密文，也不静默生成新 key。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  HOST_NAME_PREFIX,
  buildReportPayload,
  startHostsWorld,
} from './helpers/monitor-hosts-world.js';

const world = await startHostsWorld();
test.after(async () => {
  await world.dispose();
});

async function createHost(suffix, extra = {}) {
  const response = await world.request('/api/hosts', {
    method: 'POST',
    body: { name: `${HOST_NAME_PREFIX}${suffix}`, ...extra },
  });
  return response;
}

async function createOk(suffix, extra = {}) {
  const response = await createHost(suffix, extra);
  assert.equal(response.status, 201, response.text);
  return response.body.host;
}

async function revealToken(id) {
  const response = await world.request(`/api/hosts/${id}/token`, { method: 'POST' });
  assert.equal(response.status, 200, response.text);
  return response.body.token;
}

function report(token, body) {
  return world.request('/api/host/report', {
    method: 'POST',
    auth: false,
    headers: { authorization: `Bearer ${token}` },
    body,
  });
}

test('名称/分组/到期/标签校验与编辑不改 token', async () => {
  const created = await createOk('validate', {
    expiresAt: '2027-06-01',
    tags: ['主力', '200 Mbps'],
  });
  assert.equal(created.expiresAt, '2027-06-01');
  assert.deepEqual(created.tags, ['主力', '200 Mbps']);
  const token = await revealToken(created.id);

  const duplicates = [
    { name: `${HOST_NAME_PREFIX}validate` },
    { name: `  ${HOST_NAME_PREFIX}VALIDATE  ` },
  ];
  for (const body of duplicates) {
    const response = await world.request('/api/hosts', { method: 'POST', body });
    assert.equal(response.status, 400, response.text);
  }
  const invalid = [
    { name: '' },
    { name: 'a'.repeat(33) },
    { name: 'bad\u0007name' },
    { name: `${HOST_NAME_PREFIX}bad-group`, group: 'g'.repeat(21) },
    { name: `${HOST_NAME_PREFIX}bad-exp`, expiresAt: '2027-02-30' },
    { name: `${HOST_NAME_PREFIX}bad-exp2`, expiresAt: '1969-12-31' },
    { name: `${HOST_NAME_PREFIX}bad-exp3`, expiresAt: '2101-01-01' },
    { name: `${HOST_NAME_PREFIX}bad-exp4`, expiresAt: '2027/06/01' },
    { name: `${HOST_NAME_PREFIX}bad-tags`, tags: ['1', '2', '3', '4'] },
    { name: `${HOST_NAME_PREFIX}bad-tags2`, tags: ['a'.repeat(17)] },
    { name: `${HOST_NAME_PREFIX}bad-tags3`, tags: ['A', 'a'] },
    { name: `${HOST_NAME_PREFIX}bad-tags4`, tags: ['ok', 'x\u0000y'] },
  ];
  for (const body of invalid) {
    const response = await world.request('/api/hosts', { method: 'POST', body });
    assert.equal(response.status, 400, `${JSON.stringify(body).slice(0, 60)} -> ${response.text}`);
  }

  const edge = await createOk('edge', { expiresAt: '1970-01-01', tags: ['A', 'b'] });
  assert.equal(edge.expiresAt, '1970-01-01');
  const edge2 = await createOk('edge2', { expiresAt: '2100-12-31' });
  assert.equal(edge2.expiresAt, '2100-12-31');

  const updated = await world.request(`/api/hosts/${created.id}`, {
    method: 'PUT',
    body: { name: `${HOST_NAME_PREFIX}renamed`, group: '', expiresAt: null, tags: ['新标签'] },
  });
  assert.equal(updated.status, 200, updated.text);
  assert.equal(updated.body.host.name, `${HOST_NAME_PREFIX}renamed`);
  assert.equal(updated.body.host.group, '');
  assert.equal(updated.body.host.expiresAt, null);
  assert.deepEqual(updated.body.host.tags, ['新标签']);
  assert.equal(await revealToken(created.id), token);

  const missing = await world.request('/api/hosts/999999', { method: 'PUT', body: { name: 'x' } });
  assert.equal(missing.status, 404);
  const badUpdate = await world.request(`/api/hosts/${created.id}`, {
    method: 'PUT',
    body: { tags: ['dup', 'DUP'] },
  });
  assert.equal(badUpdate.status, 400);
});

test('token 存储、脱敏、查看/轮换/删除与审计', async () => {
  const host = await createOk('lifecycle');
  const token = await revealToken(host.id);
  assert.match(token, /^hk_[A-Za-z0-9]{32}$/);

  const row = world.get('SELECT token_cipher, token_hash, token_hint FROM hosts WHERE id = ?', [
    host.id,
  ]);
  assert.match(row.token_cipher, /^v1\./);
  assert.equal(row.token_hash, crypto.createHash('sha256').update(token).digest('hex'));
  assert.equal(row.token_hint, token.slice(-4));
  for (const buffer of world.databaseFileBuffers()) {
    assert.equal(buffer.includes(Buffer.from(token, 'utf8')), false);
  }

  const list = await world.request('/api/hosts');
  const item = list.body.hosts.find((entry) => entry.id === host.id);
  assert.equal(item.tokenHint, `hk_••••${token.slice(-4)}`);
  assert.doesNotMatch(list.text, new RegExp(token));

  const rotated = await world.request(`/api/hosts/${host.id}/rotate`, { method: 'POST' });
  assert.equal(rotated.status, 200);
  assert.equal(rotated.body.ok, true);
  assert.ok(rotated.body.lastRotatedAt);
  const newToken = await revealToken(host.id);
  assert.notEqual(newToken, token);
  const ts = Math.floor(Date.now() / 1000);
  assert.equal((await report(token, buildReportPayload({ ts }))).status, 401);
  const accepted = await report(newToken, buildReportPayload({ ts }));
  assert.equal(accepted.status, 200, accepted.text);

  const afterRotate = await world.request('/api/hosts');
  const rotatedItem = afterRotate.body.hosts.find((entry) => entry.id === host.id);
  assert.equal(rotatedItem.tokenHint, `hk_••••${newToken.slice(-4)}`);
  assert.ok(rotatedItem.lastRotatedAt);

  const audits = world.query(
    "SELECT action, detail, target_name FROM audit_logs WHERE action LIKE 'host.%' ORDER BY id ASC",
  );
  const actions = new Set(audits.map((audit) => audit.action));
  for (const expected of ['host.create', 'host.token.view', 'host.rotate']) {
    assert.ok(actions.has(expected), expected);
  }
  for (const audit of audits) {
    const text = `${audit.detail} ${audit.target_name}`;
    assert.doesNotMatch(text, new RegExp(`${token}|${newToken}`));
  }
});

test('删除主机后旧 token 401、同名可重建且新 token 生效', async () => {
  const host = await createOk('recreate', { tags: ['x'] });
  const token = await revealToken(host.id);
  const wrong = await world.request(`/api/hosts/${host.id}`, {
    method: 'DELETE',
    body: { confirmName: 'not-the-name' },
  });
  assert.equal(wrong.status, 400);
  const nonString = await world.request(`/api/hosts/${host.id}`, {
    method: 'DELETE',
    body: { confirmName: 123 },
  });
  assert.equal(nonString.status, 400);

  const deleted = await world.request(`/api/hosts/${host.id}`, {
    method: 'DELETE',
    body: { confirmName: host.name },
  });
  assert.equal(deleted.status, 200);
  const ts = Math.floor(Date.now() / 1000);
  assert.equal((await report(token, buildReportPayload({ ts }))).status, 401);

  const recreated = await createHost('recreate', { tags: ['x'] });
  assert.equal(recreated.status, 201, recreated.text);
  const newToken = await revealToken(recreated.body.host.id);
  assert.notEqual(newToken, token);
  assert.equal((await report(newToken, buildReportPayload({ ts }))).status, 200);
  assert.equal((await report(token, buildReportPayload({ ts: ts + 1 }))).status, 401);
});

async function assertMissingKeyBehavior(world, hostId, token) {
  const list = await world.request('/api/hosts');
  assert.equal(list.status, 200);
  assert.equal(list.body.hosts.length, 1);
  assert.doesNotMatch(list.text, new RegExp(token));

  const view = await world.request(`/api/hosts/${hostId}/token`, { method: 'POST' });
  assert.equal(view.status, 503);
  assert.match(view.body.error.message, /secret\.key/);
  assert.doesNotMatch(view.text, /v1\./);
  assert.doesNotMatch(view.text, new RegExp(token));

  const rotate = await world.request(`/api/hosts/${hostId}/rotate`, { method: 'POST' });
  assert.equal(rotate.status, 503);
  const install = await world.request(`/api/hosts/${hostId}/install-command`, {
    method: 'POST',
    body: { base: 'https://panel.example.com' },
  });
  assert.equal(install.status, 503);
  const recreated = await world.request('/api/hosts', {
    method: 'POST',
    body: { name: `${HOST_NAME_PREFIX}secret-new` },
  });
  assert.equal(recreated.status, 503);

  const reportResponse = await world.request('/api/host/report', {
    method: 'POST',
    auth: false,
    headers: { authorization: `Bearer ${token}` },
    body: buildReportPayload({ ts: Math.floor(Date.now() / 1000) }),
  });
  assert.equal(reportResponse.status, 503);
  assert.doesNotMatch(reportResponse.text, new RegExp(token));
}

test('secret.key 缺失且已有密文：列表可读，其余返回可操作 503 且不回显密文', async () => {
  const first = await startHostsWorld();
  let dataDir = first.dataDir;
  try {
    const host = await first.request('/api/hosts', {
      method: 'POST',
      body: { name: `${HOST_NAME_PREFIX}secret` },
    });
    assert.equal(host.status, 201, host.text);
    const tokenResponse = await first.request(`/api/hosts/${host.body.host.id}/token`, {
      method: 'POST',
    });
    assert.equal(tokenResponse.status, 200);
    const token = tokenResponse.body.token;
    await first.stop();
    fs.rmSync(path.join(dataDir, 'secret.key'), { force: true });

    const second = await startHostsWorld({ providedDataDir: dataDir });
    try {
      await assertMissingKeyBehavior(second, host.body.host.id, token);
    } finally {
      await second.dispose();
    }
  } finally {
    await first.stop();
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
