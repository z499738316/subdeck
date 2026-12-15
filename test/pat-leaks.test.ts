/*
 * PAT 明文/哈希零泄露（AC-02/07/10）：除创建 201 响应体一次外，响应/审计/日志/
 * 错误体都不出现完整令牌（pat_ + 48 位）或 64 位哈希；DB 只存 SHA-256。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { auditRows, createPatContext, patAuth } from './helpers/pat-app.ts';

const TOKEN_PATTERN = /pat_[A-Za-z0-9]{48}/;
const HASH_PATTERN = /\b[0-9a-f]{64}\b/;

function assertNoSecretText(text: string, label: string) {
  assert.equal(TOKEN_PATTERN.test(text), false, `${label} 出现了完整令牌`);
  assert.equal(HASH_PATTERN.test(text), false, `${label} 出现了 64 位哈希`);
}

test('响应矩阵：创建之外任何响应都不含明文/哈希', async (t) => {
  const ctx = await createPatContext(t);
  const created = await ctx.createToken({ name: 'leak' });
  const hash = ctx.db.prepare('SELECT token_hash FROM pat_tokens').get().token_hash;

  const list = await ctx.request('GET', '/api/v1/settings/access-tokens');
  assertNoSecretText(list.body, '列表');
  const duplicate = await ctx.createPat({ name: 'leak' });
  assertNoSecretText(duplicate.body, '409');
  const unauthorized = await ctx.inject('GET', '/api/v1/settings', {
    headers: { authorization: 'Bearer nope' },
  });
  assertNoSecretText(unauthorized.body, '401');
  const forbidden = await ctx.inject('PUT', '/api/v1/settings', {
    headers: { authorization: `Bearer ${created.token}` },
    body: {},
  });
  assertNoSecretText(forbidden.body, '403');
  const cookieOnly = await ctx.inject('GET', '/api/v1/settings/access-tokens', {
    headers: patAuth(created.token),
  });
  assertNoSecretText(cookieOnly.body, 'cookie-only 403');

  for (let index = 0; index < 30; index += 1) {
    await ctx.inject('GET', '/api/v1/settings', { headers: { authorization: 'Bearer nope' } });
  }
  const limited = await ctx.inject('GET', '/api/v1/settings', {
    headers: patAuth(created.token),
  });
  assert.equal(limited.statusCode, 429);
  assertNoSecretText(limited.body, '429');

  ctx.db.exec('ALTER TABLE pat_tokens RENAME TO pat_tokens_bak');
  const failure = await ctx.inject('GET', '/api/v1/settings', {
    headers: patAuth(created.token),
    remoteAddress: '203.0.113.99',
  });
  ctx.db.exec('ALTER TABLE pat_tokens_bak RENAME TO pat_tokens');
  assert.equal(failure.statusCode, 500);
  assertNoSecretText(failure.body, '500');
  assert.equal(ctx.internalErrors.length > 0, true);
  for (const record of ctx.internalErrors) {
    if (typeof record !== 'object' || record === null) {
      throw new Error('内部错误记录必须是对象');
    }
    assert.deepEqual(Object.keys(record).sort(), ['code', 'message', 'name', 'requestId']);
    assertNoSecretText(JSON.stringify(record), '内部错误日志');
  }
  assert.equal(list.body.includes(hash), false);

  const revoked = await ctx.request('DELETE', `/api/v1/settings/access-tokens/${created.item.id}`);
  assert.equal(revoked.statusCode, 204);
  assert.equal(revoked.body, '');
  assertNoSecretText(revoked.headers['cache-control'] + revoked.body, '吊销响应');
});

test('数据库/审计：只存哈希与元数据，无明文/片段/掩码', async (t) => {
  const ctx = await createPatContext(t);
  const created = await ctx.createToken({ name: 'db' });
  const row = ctx.db.prepare('SELECT * FROM pat_tokens').get() as { token_hash: string };
  const text = JSON.stringify(row);
  assert.equal(TOKEN_PATTERN.test(text), false, 'DB 行不得含明文令牌');
  assert.equal(row.token_hash.length, 64);
  assert.equal(row.token_hash.includes(created.token.slice(4, 12)), false);

  const audits = ctx.db.prepare('SELECT * FROM audit_logs').all();
  const auditsText = JSON.stringify(audits);
  assertNoSecretText(auditsText, '审计');
  assert.equal(auditsText.includes('pat_****'), false);
  assert.equal(auditRows(ctx.db, 'pat.create').length, 1);

  await ctx.inject('GET', '/api/v1/settings', { headers: patAuth(created.token) });
  assert.equal(ctx.accessLogs.filter((log) => JSON.stringify(log).includes('pat_')).length, 0);
});

test('PAT 不替代公开/其它凭据：公开聚合与状态页仍按各自 token 判定', async (t) => {
  const ctx = await createPatContext(t);
  const created = await ctx.createToken();
  for (const url of ['/sub/whatever', '/status-page', '/raw/x.txt']) {
    const response = await ctx.inject('GET', url, { headers: patAuth(created.token) });
    assert.notEqual(response.statusCode, 200);
  }
});
