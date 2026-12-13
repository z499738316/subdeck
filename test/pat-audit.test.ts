/*
 * PAT 最后使用与审计（AC-07）：分钟粒度 60 秒节流；401/403/429 口径；
 * pat.create / pat.revoke / pat.write_denied 字段；业务写 via=pat；
 * 审计/最后使用写失败不阻塞；读取不产生逐条业务审计。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { auditRows, createPatContext, patAuth } from './helpers/pat-app.ts';

type PatContext = Awaited<ReturnType<typeof createPatContext>>;

function lastUsed(ctx: PatContext, id: number) {
  return ctx.db.prepare('SELECT last_used_at FROM pat_tokens WHERE id = ?').get(id).last_used_at;
}

test('最后使用：从未使用→首次更新→60 秒内不重复→满 60 秒再更新', async (t) => {
  const ctx = await createPatContext(t);
  const created = await ctx.createToken({ name: 'touch' });
  assert.equal(lastUsed(ctx, created.item.id), null);
  const start = ctx.clock.now();
  await ctx.inject('GET', '/api/v1/settings', { headers: patAuth(created.token) });
  const first = lastUsed(ctx, created.item.id);
  assert.equal(first, new Date(Math.floor(start / 60_000) * 60_000).toISOString());
  ctx.clock.advance(30_000);
  await ctx.inject('GET', '/api/v1/settings', { headers: patAuth(created.token) });
  assert.equal(lastUsed(ctx, created.item.id), first);
  ctx.clock.advance(30_000);
  await ctx.inject('GET', '/api/v1/settings', { headers: patAuth(created.token) });
  assert.notEqual(lastUsed(ctx, created.item.id), first);
});

test('401 不更新、403 更新、429 不更新', async (t) => {
  const ctx = await createPatContext(t);
  const readonly = await ctx.createToken({ name: 'R' });
  const invalid = await ctx.inject('GET', '/api/v1/settings', {
    headers: { authorization: 'Bearer nope' },
  });
  assert.equal(invalid.statusCode, 401);
  assert.equal(lastUsed(ctx, readonly.item.id), null);

  const denied = await ctx.inject('PUT', '/api/v1/settings', {
    headers: patAuth(readonly.token),
    body: {},
  });
  assert.equal(denied.statusCode, 403);
  assert.notEqual(lastUsed(ctx, readonly.item.id), null, '403 应更新最后使用');

  const fresh = await createPatContext(t);
  const token = await fresh.createToken({ name: 'blocked' });
  for (let index = 0; index < 30; index += 1) {
    await fresh.inject('GET', '/api/v1/settings', { headers: { authorization: 'Bearer nope' } });
  }
  const limited = await fresh.inject('GET', '/api/v1/settings', {
    headers: patAuth(token.token),
  });
  assert.equal(limited.statusCode, 429);
  assert.equal(lastUsed(fresh, token.item.id), null, '429 不更新最后使用');
});

test('pat.create / pat.revoke / pat.write_denied 字段与零敏感值', async (t) => {
  const ctx = await createPatContext(t);
  const created = await ctx.createToken({
    name: '审计令牌',
    permission: 'readwrite',
    expiresInDays: 7,
  });
  const createAudit = auditRows(ctx.db, 'pat.create').at(-1);
  assert.ok(createAudit, '缺少 pat.create 审计');
  assert.equal(createAudit.target_type, 'pat_token');
  assert.equal(Number(createAudit.target_id), created.item.id);
  assert.equal(createAudit.target_name, '审计令牌');
  assert.deepEqual(createAudit.detail, {
    permission: 'readwrite',
    expiresAt: created.item.expiresAt,
    result: 'success',
  });
  assert.equal(createAudit.username, 'admin');
  assert.equal(JSON.stringify(createAudit).includes(created.token), false);
  assert.equal(JSON.stringify(createAudit).includes('pat_****'), false);

  await ctx.request('DELETE', `/api/v1/settings/access-tokens/${created.item.id}`);
  const revokeAudit = auditRows(ctx.db, 'pat.revoke').at(-1);
  assert.ok(revokeAudit, '缺少 pat.revoke 审计');
  assert.deepEqual(revokeAudit.detail, { result: 'success', previousStatus: 'active' });
  await ctx.request('DELETE', `/api/v1/settings/access-tokens/${created.item.id}`);
  assert.equal(auditRows(ctx.db, 'pat.revoke').length, 1, '重复吊销不重复写成功审计');

  const readonly = await ctx.createToken({ name: 'R' });
  await ctx.inject('PUT', '/api/v1/settings', { headers: patAuth(readonly.token), body: {} });
  const denied = auditRows(ctx.db, 'pat.write_denied').at(-1);
  assert.ok(denied, '缺少 pat.write_denied 审计');
  assert.equal(denied.target_name, 'R');
  assert.deepEqual(denied.detail, {
    method: 'PUT',
    path: '/api/v1/settings',
    result: 'denied',
    reason: 'readonly',
  });
  assert.equal(JSON.stringify(denied).includes(readonly.token), false);
});

test('经 PAT 的业务写：保留原 action/target，补 via=pat/tokenId/tokenName', async (t) => {
  const ctx = await createPatContext(t);
  const token = await ctx.createToken({ name: '自动化', permission: 'readwrite' });
  const response = await ctx.inject('PUT', '/api/v1/settings', {
    headers: patAuth(token.token),
    body: { notificationDedupeMinutes: 11 },
  });
  assert.equal(response.statusCode, 200);
  const update = auditRows(ctx.db, 'settings.update').at(-1);
  assert.ok(update, '缺少 settings.update 审计');
  assert.equal(update.username, 'admin');
  assert.equal(update.detail.via, 'pat');
  assert.equal(update.detail.tokenId, token.item.id);
  assert.equal(update.detail.tokenName, '自动化');
  assert.equal(
    update.detail.changes.some(
      (change: { field: string }) => change.field === 'notificationDedupeMinutes',
    ),
    true,
  );
  assert.equal(JSON.stringify(update).includes(token.token), false);
});

test('审计写失败不阻塞创建/吊销/拒绝/业务写', async (t) => {
  const ctx = await createPatContext(t);
  ctx.db.exec(`CREATE TRIGGER pat_audit_fail BEFORE INSERT ON audit_logs
    BEGIN SELECT RAISE(FAIL, 'audit down'); END`);
  const created = await ctx.createPat({ name: 'no-audit' });
  assert.equal(created.statusCode, 201);
  const token = JSON.parse(created.body).data;
  const denied = await ctx.inject('PUT', '/api/v1/settings', {
    headers: patAuth(token.token),
    body: {},
  });
  assert.equal(denied.statusCode, 403);
  const revoked = await ctx.request('DELETE', `/api/v1/settings/access-tokens/${token.item.id}`);
  assert.equal(revoked.statusCode, 204);
  assert.equal((await ctx.request('GET', '/api/v1/settings')).statusCode, 200);
});

test('最后使用写失败不阻塞请求、不回显错误、不产生逐条审计', async (t) => {
  const ctx = await createPatContext(t);
  const token = await ctx.createToken({ name: 'no-touch' });
  const auditCount = ctx.db.prepare('SELECT COUNT(*) AS c FROM audit_logs').get().c;
  ctx.db.exec(`CREATE TRIGGER pat_touch_fail BEFORE UPDATE ON pat_tokens
    BEGIN SELECT RAISE(FAIL, 'touch down'); END`);
  const response = await ctx.inject('GET', '/api/v1/settings', { headers: patAuth(token.token) });
  assert.equal(response.statusCode, 200);
  assert.equal(lastUsed(ctx, token.item.id), null);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM audit_logs').get().c, auditCount);
  assert.equal(response.body.includes('touch down'), false);
  assert.equal(ctx.internalErrors.length, 0);
});

test('S-06 拒绝审计节流：同令牌+方法+路径+原因 60 秒只留首条', async (t) => {
  const ctx = await createPatContext(t);
  const readonly = await ctx.createToken({ name: 'deny-throttle' });
  const denySettings = () =>
    ctx.inject('PUT', '/api/v1/settings', { headers: patAuth(readonly.token), body: {} });
  for (let index = 0; index < 3; index += 1) {
    assert.equal((await denySettings()).statusCode, 403);
  }
  assert.equal(auditRows(ctx.db, 'pat.write_denied').length, 1, '同一窗口只保留首条');
  ctx.clock.advance(59_000);
  assert.equal((await denySettings()).statusCode, 403);
  assert.equal(auditRows(ctx.db, 'pat.write_denied').length, 1, '窗口内继续返回 403 但不写审计');
  ctx.clock.advance(1_000);
  assert.equal((await denySettings()).statusCode, 403);
  assert.equal(auditRows(ctx.db, 'pat.write_denied').length, 2, '满 60 秒后写新一条');
  // 不同路径/原因独立计数
  const write = await ctx.inject('POST', '/api/v1/resources', {
    headers: patAuth(readonly.token),
    body: {},
  });
  assert.equal(write.statusCode, 403);
  const rows = auditRows(ctx.db, 'pat.write_denied');
  assert.equal(rows.length, 3);
  const lastRow = rows.at(-1);
  assert.ok(lastRow, '缺少 pat.write_denied 审计');
  assert.equal(lastRow.detail.reason, 'readonly');
  assert.equal(lastRow.detail.path, '/api/v1/resources');
});
