/*
 * PAT 物理删除（purge，AC-01）：仅吊销行可删；204 无响应体 + no-store；
 * 条件 DELETE 并发一成一败；404/409/422/401/403 分支与拒绝审计；
 * pat.purge 审计恰一条且零明文/哈希/掩码；CSRF 三分支（威胁 T2）；
 * 策略表 purge 模板对六种方法均 Cookie-only（威胁 T1）。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { isCookieOnlyRoute } from '../src/modules/auth/pat/policy.js';
import { auditRows, createPatContext, patAuth } from './helpers/pat-app.ts';

type PatContext = Awaited<ReturnType<typeof createPatContext>>;
type HttpResponse = { body: string; headers: Record<string, string>; statusCode: number };
type AuditRow = {
  action?: string;
  target_type?: string;
  target_id?: number | null;
  target_name?: string;
  username?: string | null;
  detail: Record<string, unknown>;
};

function json(response: HttpResponse) {
  return JSON.parse(response.body) as {
    error?: { code?: string; message?: string };
    data?: unknown;
    meta?: { max?: number; activeCount?: number };
  };
}

function patRowCount(ctx: PatContext) {
  return Number(ctx.db.prepare('SELECT COUNT(*) AS c FROM pat_tokens').get().c);
}

function rowById(ctx: PatContext, id: number) {
  return ctx.db
    .prepare('SELECT id, name, permission, revoked_at FROM pat_tokens WHERE id = ?')
    .get(id) as
    { id: number; name: string; permission: string; revoked_at: string | null } | undefined;
}

/** CSRF 状态：GET /api/v1/auth/me 的 data.csrfToken 与 set-cookie 的 _csrf。 */
async function loadCsrf(ctx: PatContext) {
  const me = await ctx.inject('GET', '/api/v1/auth/me', { headers: { cookie: ctx.cookie } });
  const csrfToken = readCsrfToken(me);
  const raw = me.headers['set-cookie'];
  const text = Array.isArray(raw) ? raw.join(';') : String(raw || '');
  const match = /(?:^|,\s*)_csrf=([^;,]+)/.exec(text);
  return { csrfToken, csrfCookie: match ? `_csrf=${match[1]}` : '' };
}

function readCsrfToken(me: HttpResponse): string {
  try {
    const data = json(me).data as { csrfToken?: string } | null | undefined;
    return String(data?.csrfToken || '');
  } catch {
    return '';
  }
}

type CsrfState = { csrfToken: string; csrfCookie: string };

/** 带 Origin 的 Cookie purge 请求（浏览器形态），可控制是否携带 CSRF token。 */
function purgeWithOrigin(
  ctx: PatContext,
  csrf: CsrfState,
  id: number,
  token?: string,
  origin?: string,
) {
  return ctx.inject('POST', `/api/v1/settings/access-tokens/${id}/actions/purge`, {
    headers: {
      origin: origin ?? 'http://localhost',
      ...(token ? { 'x-csrf-token': token } : {}),
      cookie: [ctx.cookie, csrf.csrfCookie].filter(Boolean).join('; '),
    },
  });
}

/** 预置：B 已过期（建后改库）、A 有效、C 已吊销（吊销时间记为 T1）。 */
async function seedAbc(ctx: PatContext) {
  const expired = await ctx.createToken({ name: '过期令牌', permission: 'readwrite' });
  ctx.db.prepare('UPDATE pat_tokens SET expires_at = ?').run('2020-01-01T00:00:00.000Z');
  const active = await ctx.createToken({ name: '有效令牌' });
  const revoked = await ctx.createToken({ name: '吊销令牌', permission: 'readwrite' });
  const revoke = await ctx.request('DELETE', `/api/v1/settings/access-tokens/${revoked.item.id}`);
  assert.equal(revoke.statusCode, 204);
  const revokedAt = rowById(ctx, revoked.item.id)?.revoked_at;
  assert.ok(revokedAt, '吊销后 revoked_at 应非空');
  return { active, expired, revoked, revokedAt };
}

test('策略表：purge 模板对 GET/POST/PUT/DELETE/PATCH/HEAD 均 Cookie-only', () => {
  // 与运行期一致：guard 用已注册路由模板（routeOptions.url）匹配；
  // 字面 id 不是模板参数，按设计不命中（真实请求走 HTTP 级用例覆盖）。
  for (const template of [
    '/api/v1/settings/access-tokens/:id/actions/purge',
    '/api/v1/settings/access-tokens/:id(^[1-9][0-9]{0,11}$)/actions/purge',
  ]) {
    for (const method of ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD']) {
      assert.equal(isCookieOnlyRoute(template, method), true, `${method} ${template}`);
    }
  }
});

test('删除已吊销令牌：204/no-store/无响应体/行消失/名额不变/审计恰一条且零敏感值', async (t) => {
  const ctx = await createPatContext(t);
  const { active, revoked, revokedAt } = await seedAbc(ctx);
  const listBefore = json(await ctx.request('GET', '/api/v1/settings/access-tokens'));
  assert.equal(listBefore.meta?.activeCount, 2, '吊销行本就不占名额');
  const hash = createHash('sha256').update(revoked.token).digest('hex');

  const response = await ctx.request(
    'POST',
    `/api/v1/settings/access-tokens/${revoked.item.id}/actions/purge`,
    { body: {} },
  );
  assert.equal(response.statusCode, 204, response.body);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.body, '', '204 无响应体');

  assert.equal(rowById(ctx, revoked.item.id), undefined, '库中 C 行已物理删除');
  const list = json(await ctx.request('GET', '/api/v1/settings/access-tokens'));
  const ids = (list.data as Array<{ id: number }>).map((item) => item.id);
  assert.equal(ids.includes(revoked.item.id), false, '列表不含 C');
  assert.equal(list.meta?.activeCount, 2, '未吊销名额不变');

  const rows = auditRows(ctx.db, 'pat.purge');
  assert.equal(rows.length, 1, '仅成功写一条 pat.purge');
  const row = rows[0] as AuditRow;
  assert.equal(row.target_type, 'pat_token');
  assert.equal(Number(row.target_id), revoked.item.id);
  assert.equal(row.target_name, '吊销令牌');
  assert.equal(row.username, 'admin');
  assert.deepEqual(
    Object.keys(row.detail).sort(),
    ['permission', 'result', 'revokedAt'],
    'detail 恰为 revokedAt/permission/result 三键',
  );
  assert.equal(row.detail.revokedAt, revokedAt, 'revokedAt 取库内首次吊销时间原值');
  assert.equal(row.detail.permission, 'readwrite');
  assert.equal(row.detail.result, 'success');

  const serialized = JSON.stringify(rows);
  assert.equal(serialized.includes(revoked.token), false, '审计不含令牌明文');
  assert.equal(/pat_[A-Za-z0-9]{48}/.test(serialized), false, '审计不含 pat_ 明文形态');
  assert.equal(serialized.includes(hash), false, '审计不含 token_hash 值');
  assert.equal(serialized.includes('pat_****'), false, '审计不含掩码');
  assert.equal(patRowCount(ctx), 2, '只剩 A/B 两行');
  assert.equal(
    (await ctx.inject('GET', '/api/v1/settings', { headers: patAuth(active.token) })).statusCode,
    200,
    '其他令牌不受影响',
  );
});

test('重复删除 404 不写审计；并发两次恰一 204 一 404', async (t) => {
  const ctx = await createPatContext(t);
  const { revoked } = await seedAbc(ctx);
  const first = await ctx.request(
    'POST',
    `/api/v1/settings/access-tokens/${revoked.item.id}/actions/purge`,
  );
  assert.equal(first.statusCode, 204);
  assert.equal(auditRows(ctx.db, 'pat.purge').length, 1);

  const repeat = await ctx.request(
    'POST',
    `/api/v1/settings/access-tokens/${revoked.item.id}/actions/purge`,
  );
  assert.equal(repeat.statusCode, 404);
  assert.equal(json(repeat).error?.code, 'not_found');
  assert.equal(json(repeat).error?.message, '资源不存在');
  assert.equal(auditRows(ctx.db, 'pat.purge').length, 1, '404 不写成功审计');

  // 另吊销一枚后并发删除：条件 DELETE 按 changes 判定，恰一成一败。
  const second = await ctx.createToken({ name: '并发令牌' });
  await ctx.request('DELETE', `/api/v1/settings/access-tokens/${second.item.id}`);
  const results = await Promise.all([
    ctx.request('POST', `/api/v1/settings/access-tokens/${second.item.id}/actions/purge`),
    ctx.request('POST', `/api/v1/settings/access-tokens/${second.item.id}/actions/purge`),
  ]);
  assert.deepEqual(
    results.map((result) => result.statusCode).sort(),
    [204, 404],
    '并发两次删除恰一 204 一 404',
  );
  assert.equal(auditRows(ctx.db, 'pat.purge').length, 2, '只新增一次成功审计');
});

test('有效/过期令牌删除 409：行仍在、令牌仍可认证、不写成功审计', async (t) => {
  const ctx = await createPatContext(t);
  const { active, expired } = await seedAbc(ctx);
  for (const token of [active, expired]) {
    const response = await ctx.request(
      'POST',
      `/api/v1/settings/access-tokens/${token.item.id}/actions/purge`,
    );
    assert.equal(response.statusCode, 409, `${token.item.name} 应 409`);
    assert.equal(json(response).error?.code, 'conflict');
    assert.equal(json(response).error?.message, '仅吊销状态的令牌可删除');
    assert.ok(rowById(ctx, token.item.id), `${token.item.name} 行仍在`);
  }
  assert.equal(
    (await ctx.inject('GET', '/api/v1/settings', { headers: patAuth(active.token) })).statusCode,
    200,
    'A 的 token 仍可认证（业务 GET 200）',
  );
  assert.equal(auditRows(ctx.db, 'pat.purge').length, 0, '409 不写成功审计');
  const list = json(await ctx.request('GET', '/api/v1/settings/access-tokens'));
  assert.equal((list.data as unknown[]).length, 3, '三行都在');
});

test('不存在 id 404；非正整数 id 422 且行数不变', async (t) => {
  const ctx = await createPatContext(t);
  await seedAbc(ctx);
  const missing = await ctx.request('POST', '/api/v1/settings/access-tokens/99999/actions/purge');
  assert.equal(missing.statusCode, 404);
  assert.equal(json(missing).error?.code, 'not_found');
  const before = patRowCount(ctx);
  for (const id of ['0', '-1', 'abc', '1e3', '01']) {
    const response = await ctx.request(
      'POST',
      `/api/v1/settings/access-tokens/${id}/actions/purge`,
    );
    assert.equal(response.statusCode, 422, `id=${id} 应 422`);
  }
  assert.equal(patRowCount(ctx), before, '非法 id 不删行');
  assert.equal(auditRows(ctx.db, 'pat.purge').length, 0);
});

test('PAT 访问 purge 403 并写拒绝审计；未登录 401', async (t) => {
  const ctx = await createPatContext(t);
  const { revoked } = await seedAbc(ctx);
  const ro = await ctx.createToken({ name: 'R-purge' });
  const rw = await ctx.createToken({ name: 'W-purge', permission: 'readwrite' });
  const url = `/api/v1/settings/access-tokens/${revoked.item.id}/actions/purge`;
  const before = patRowCount(ctx);

  // purge 在 Cookie-only 高敏面：evaluatePatAccess 先查 cookie-only，
  // 只读与读写 PAT 一律 reason=cookie_only（与吊销同口径）。
  for (const token of [ro.token, rw.token]) {
    const denied = await ctx.inject('POST', url, {
      headers: patAuth(token),
      body: {},
    });
    assert.equal(denied.statusCode, 403, denied.body);
    assert.equal(json(denied).error?.code, 'forbidden');
  }
  assert.equal(patRowCount(ctx), before, 'PAT 访问不删行');
  const deniedRows = auditRows(ctx.db, 'pat.write_denied').filter((row) => row.detail.path === url);
  assert.deepEqual(
    deniedRows.map((row) => row.detail.reason),
    ['cookie_only', 'cookie_only'],
    '只读/读写 PAT 各写一条 cookie_only 拒绝审计',
  );

  const anon = await ctx.inject('POST', url, { body: {} });
  assert.equal(anon.statusCode, 401);
  assert.equal(patRowCount(ctx), before, '未登录不删行');
  assert.equal(auditRows(ctx.db, 'pat.purge').length, 0);
});

test('CSRF 三分支：同源缺 token 403 / 跨站 403 / 同源带 token 204', async (t) => {
  const ctx = await createPatContext(t);
  const { revoked } = await seedAbc(ctx);
  const csrf = await loadCsrf(ctx);
  assert.ok(csrf.csrfToken, '应取到 CSRF token');
  assert.ok(csrf.csrfCookie, '应取到 _csrf cookie');
  const before = patRowCount(ctx);

  // 同源缺 token：@fastify/csrf-protection 直接 reply.send(FST_CSRF_INVALID_TOKEN)，
  // 全局错误处理器按 403 映射 code=forbidden（与既有 Cookie-only POST 端点一致）。
  const missingToken = await purgeWithOrigin(ctx, csrf, revoked.item.id);
  assert.equal(missingToken.statusCode, 403);
  assert.equal(json(missingToken).error?.code, 'forbidden');

  // 跨站 Origin：命中 hook 的同源校验分支，code=csrf_origin_mismatch。
  const crossSite = await purgeWithOrigin(
    ctx,
    csrf,
    revoked.item.id,
    csrf.csrfToken,
    'http://evil.example',
  );
  assert.equal(crossSite.statusCode, 403);
  assert.equal(json(crossSite).error?.code, 'csrf_origin_mismatch');

  const ok = await purgeWithOrigin(ctx, csrf, revoked.item.id, csrf.csrfToken);
  assert.equal(ok.statusCode, 204, ok.body);
  assert.equal(patRowCount(ctx), before - 1, '同源带 token 删除成功');
  assert.equal(auditRows(ctx.db, 'pat.purge').length, 1);
});
