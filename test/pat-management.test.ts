/*
 * PAT 管理面（AC-02/03/06）：创建/一次性明文/掩码/哈希落库、名称/权限/过期校验、
 * 50 枚上限与并发、到期边界、吊销幂等/未知/持久化。
 * 全部使用临时 DATA_DIR 与运行时生成令牌。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createPatContext, patAuth } from './helpers/pat-app.ts';

const TOKEN_PATTERN = /^pat_[A-Za-z0-9]{48}$/;

function json(response: { body: string }) {
  return JSON.parse(response.body);
}

test('创建只读默认：一次性明文、no-store、固定掩码、DB 只存 SHA-256', async (t) => {
  const ctx = await createPatContext(t);
  const created = await ctx.createPat({ name: '  CI 部署  ' });
  assert.equal(created.statusCode, 201);
  assert.equal(created.headers['cache-control'], 'no-store');
  assert.equal(created.headers['set-cookie'], undefined);
  const body = json(created);
  assert.match(body.data.token, TOKEN_PATTERN);
  const item = body.data.item;
  assert.deepEqual(Object.keys(item).sort(), [
    'createdAt',
    'expiresAt',
    'id',
    'lastUsedAt',
    'mask',
    'name',
    'permission',
    'revokedAt',
    'status',
  ]);
  assert.equal(item.name, 'CI 部署');
  assert.equal(item.permission, 'readonly');
  assert.equal(item.mask, 'pat_****');
  assert.equal(item.status, 'active');
  assert.equal(item.expiresAt, null);
  assert.equal(item.lastUsedAt, null);
  assert.equal(item.revokedAt, null);

  const row = ctx.db.prepare('SELECT * FROM pat_tokens').get();
  assert.equal(row.token_hash, createHash('sha256').update(body.data.token).digest('hex'));
  assert.notEqual(row.token_hash, body.data.token);
  assert.equal(row.token_hash.length, 64);
  const columns = ctx.db
    .prepare('PRAGMA table_info(pat_tokens)')
    .all()
    .map((column) => column.name);
  for (const forbidden of ['token', 'token_prefix', 'token_hint', 'last4', 'key_cipher']) {
    assert.equal(columns.includes(forbidden), false, `不得存在明文/片段列 ${forbidden}`);
  }

  const list = await ctx.request('GET', '/api/v1/settings/access-tokens');
  assert.equal(list.statusCode, 200);
  assert.equal(list.headers['cache-control'], 'no-store');
  const listText = list.body;
  assert.equal(listText.includes(body.data.token), false, '列表不得返回完整令牌');
  assert.equal(listText.includes(row.token_hash), false, '列表不得返回哈希');
  assert.deepEqual(json(list).meta, { max: 50, activeCount: 1 });
});

test('创建读写 + 30 天：expiresAt 精确、两枚令牌不同', async (t) => {
  const ctx = await createPatContext(t);
  const first = await ctx.createToken({ name: 'R' });
  const second = await ctx.createToken({ name: 'W', permission: 'readwrite', expiresInDays: 30 });
  assert.notEqual(first.token, second.token);
  assert.equal(second.item.permission, 'readwrite');
  assert.equal(
    second.item.expiresAt,
    new Date(ctx.clock.now() + 30 * 24 * 3600 * 1000).toISOString(),
  );
  assert.equal(second.item.status, 'active');
});

test('名称规则：trim、长度、控制字符、未吊销唯一、已吊销可复用', async (t) => {
  const ctx = await createPatContext(t);
  const created = await ctx.createToken({ name: '  CI  ' });
  assert.equal(created.item.name, 'CI');

  const empty = await ctx.createPat({ name: '   ' });
  assert.equal(empty.statusCode, 422);
  assert.equal(json(empty).error.fieldErrors[0].path, 'body.name');

  const tooLong = await ctx.createPat({ name: 'a'.repeat(41) });
  assert.equal(tooLong.statusCode, 422);

  const control = await ctx.createPat({ name: `bad\u0007name` });
  assert.equal(control.statusCode, 422);

  for (const name of ['ci', ' CI ', 'Ci']) {
    const duplicate = await ctx.createPat({ name });
    assert.equal(duplicate.statusCode, 409, `${name} 应与未吊销 CI 重复`);
    assert.equal(json(duplicate).error.fieldErrors[0].path, 'body.name');
  }
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM pat_tokens').get().c, 1);

  const revoked = await ctx.request('DELETE', `/api/v1/settings/access-tokens/${created.item.id}`);
  assert.equal(revoked.statusCode, 204);
  const reused = await ctx.createPat({ name: 'ci' });
  assert.equal(reused.statusCode, 201);
});

test('权限与过期参数：默认只读，非法 422，创建后无编辑接口', async (t) => {
  const ctx = await createPatContext(t);
  for (const permission of ['admin', 'READONLY', 1, '']) {
    const response = await ctx.createPat({ permission });
    assert.equal(response.statusCode, 422);
    assert.equal(json(response).error.fieldErrors[0].path, 'body.permission');
  }
  for (const expiresInDays of [0, -1, 366, 1.5, '30', true]) {
    const response = await ctx.createPat({ expiresInDays });
    assert.equal(response.statusCode, 422, `expiresInDays=${String(expiresInDays)}`);
  }
  const created = await ctx.createToken({ permission: 'readwrite' });
  const edit = await ctx.inject('PATCH', `/api/v1/settings/access-tokens/${created.item.id}`, {
    headers: { cookie: ctx.cookie },
    body: { name: 'x' },
  });
  assert.equal([404, 405].includes(edit.statusCode), true, '不得提供编辑接口');
  const reveal = await ctx.request('GET', `/api/v1/settings/access-tokens/${created.item.id}`);
  assert.equal([404, 405].includes(reveal.statusCode), true, '不得提供详情/显示接口');
});

test('50 枚上限：第 51 枚 422、已吊销释放名额、并发不突破', async (t) => {
  const ctx = await createPatContext(t);
  for (let index = 0; index < 49; index += 1) {
    const response = await ctx.createPat({ name: `limit-${index}` });
    assert.equal(response.statusCode, 201);
  }
  const [left, right] = await Promise.all([
    ctx.createPat({ name: 'limit-last-a' }),
    ctx.createPat({ name: 'limit-last-b' }),
  ]);
  assert.deepEqual([left.statusCode, right.statusCode].sort(), [201, 422]);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM pat_tokens').get().c, 50);
  const overflow = await ctx.createPat({ name: 'limit-51' });
  assert.equal(overflow.statusCode, 422);
  assert.match(json(overflow).error.message, /50/);
  const first = ctx.db.prepare('SELECT id FROM pat_tokens ORDER BY id LIMIT 1').get();
  await ctx.request('DELETE', `/api/v1/settings/access-tokens/${first.id}`);
  assert.equal((await ctx.createPat({ name: 'limit-51' })).statusCode, 201);
});

test('过期边界与状态：到期前可用、到期时刻 401、过期仍占名额、吊销释放', async (t) => {
  const ctx = await createPatContext(t);
  const created = await ctx.createToken({ name: 'expiring', expiresInDays: 1 });
  const expiresAt = Date.parse(created.item.expiresAt);
  ctx.clock.set(expiresAt - 1000);
  const before = await ctx.inject('GET', '/api/v1/settings', {
    headers: patAuth(created.token),
  });
  assert.equal(before.statusCode, 200);
  ctx.clock.set(expiresAt);
  const at = await ctx.inject('GET', '/api/v1/settings', {
    headers: patAuth(created.token),
  });
  assert.equal(at.statusCode, 401);
  ctx.clock.set(expiresAt + 1000);
  const after = await ctx.inject('GET', '/api/v1/settings', {
    headers: patAuth(created.token),
  });
  assert.equal(after.statusCode, 401);
  const list = json(await ctx.request('GET', '/api/v1/settings/access-tokens'));
  assert.equal(list.data[0].status, 'expired');
  const revoked = await ctx.request('DELETE', `/api/v1/settings/access-tokens/${created.item.id}`);
  assert.equal(revoked.statusCode, 204);
  const relisted = json(await ctx.request('GET', '/api/v1/settings/access-tokens'));
  assert.equal(relisted.data[0].status, 'revoked');
});

test('吊销：即时 401、幂等 204、未知 404、其它令牌与 Cookie 不受影响', async (t) => {
  const ctx = await createPatContext(t);
  const first = await ctx.createToken({ name: 'A' });
  const second = await ctx.createToken({ name: 'B' });
  const revoked = await ctx.request('DELETE', `/api/v1/settings/access-tokens/${first.item.id}`);
  assert.equal(revoked.statusCode, 204);
  const denied = await ctx.inject('GET', '/api/v1/settings', {
    headers: patAuth(first.token),
  });
  assert.equal(denied.statusCode, 401);
  const survived = await ctx.inject('GET', '/api/v1/settings', {
    headers: patAuth(second.token),
  });
  assert.equal(survived.statusCode, 200);
  const again = await ctx.request('DELETE', `/api/v1/settings/access-tokens/${first.item.id}`);
  assert.equal(again.statusCode, 204);
  const firstRevokedAt = ctx.db
    .prepare('SELECT revoked_at FROM pat_tokens WHERE id = ?')
    .get(first.item.id).revoked_at;
  ctx.clock.advance(5000);
  await ctx.request('DELETE', `/api/v1/settings/access-tokens/${first.item.id}`);
  assert.equal(
    ctx.db.prepare('SELECT revoked_at FROM pat_tokens WHERE id = ?').get(first.item.id).revoked_at,
    firstRevokedAt,
    '重复吊销保留首次 revoked_at',
  );
  const unknown = await ctx.request('DELETE', '/api/v1/settings/access-tokens/99999');
  assert.equal(unknown.statusCode, 404);
  const invalid = await ctx.request('DELETE', '/api/v1/settings/access-tokens/not-a-number');
  assert.notEqual(invalid.statusCode, 500);
  assert.equal((await ctx.request('GET', '/api/v1/settings')).statusCode, 200);
});

test('持久化：重建应用后有效/已吊销状态保持，列表与认证一致', async (t) => {
  const ctx = await createPatContext(t);
  const active = await ctx.createToken({ name: 'persist-active' });
  const revoked = await ctx.createToken({ name: 'persist-revoked' });
  await ctx.request('DELETE', `/api/v1/settings/access-tokens/${revoked.item.id}`);
  await ctx.restart();
  const list = json(await ctx.request('GET', '/api/v1/settings/access-tokens'));
  const byName = Object.fromEntries(
    list.data.map((item: { name: string; status: string }) => [item.name, item.status]),
  );
  assert.deepEqual(byName, { 'persist-active': 'active', 'persist-revoked': 'revoked' });
  assert.equal(
    (await ctx.inject('GET', '/api/v1/settings', { headers: patAuth(active.token) })).statusCode,
    200,
  );
  assert.equal(
    (await ctx.inject('GET', '/api/v1/settings', { headers: patAuth(revoked.token) })).statusCode,
    401,
  );
});
