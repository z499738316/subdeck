/*
 * PAT 限流（AC-08）：每令牌 600/60s（跨路由/方法）、每 IP 1200/60s、
 * 失败每 IP 30/60s（DB 前判定、成功不清零）、429 + Retry-After、窗口重置、
 * Cookie 不受影响、计数不落库。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createPatContext, patAuth } from './helpers/pat-app.ts';

type HttpResult = { statusCode: number; body: string; headers: Record<string, string> };

function json(response: { body: string }) {
  return JSON.parse(response.body);
}

function assertLimited(response: HttpResult) {
  assert.equal(response.statusCode, 429);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(json(response).error.code, 'rate_limited');
  assert.match(response.headers['retry-after'], /^\d+$/);
  const seconds = Number(response.headers['retry-after']);
  assert.equal(Number.isInteger(seconds) && seconds >= 1 && seconds <= 60, true);
  assert.equal(response.body.includes('pat_****'), false);
}

test('每令牌 600/60s：第 601 次 429、其它令牌不受影响、窗口重置', async (t) => {
  const ctx = await createPatContext(t);
  const first = await ctx.createToken({ name: 'A' });
  const second = await ctx.createToken({ name: 'B' });
  for (let index = 0; index < 600; index += 1) {
    const response = await ctx.inject('GET', '/api/v1/settings', {
      headers: patAuth(first.token),
      remoteAddress: '203.0.113.21',
    });
    assert.equal(response.statusCode, 200, `第 ${index + 1} 次`);
  }
  assertLimited(
    await ctx.inject('GET', '/api/v1/settings', {
      headers: patAuth(first.token),
      remoteAddress: '203.0.113.21',
    }),
  );
  assert.equal(
    (
      await ctx.inject('GET', '/api/v1/settings', {
        headers: patAuth(second.token),
        remoteAddress: '203.0.113.22',
      })
    ).statusCode,
    200,
  );
  ctx.clock.advance(60_000);
  assert.equal(
    (
      await ctx.inject('GET', '/api/v1/settings', {
        headers: patAuth(first.token),
        remoteAddress: '203.0.113.21',
      })
    ).statusCode,
    200,
  );
});

test('每 IP 1200/60s：跨令牌合计，第 1201 次 429', async (t) => {
  const ctx = await createPatContext(t);
  const tokens = [];
  for (let index = 0; index < 3; index += 1) {
    tokens.push(await ctx.createToken({ name: `ip-${index}` }));
  }
  const extra = await ctx.createToken({ name: 'ip-extra' });
  for (let index = 0; index < 1200; index += 1) {
    const response = await ctx.inject('GET', '/api/v1/settings', {
      headers: patAuth(tokens[index % 3].token),
      remoteAddress: '203.0.113.30',
    });
    assert.equal(response.statusCode, 200, `第 ${index + 1} 次`);
  }
  assertLimited(
    await ctx.inject('GET', '/api/v1/settings', {
      headers: patAuth(extra.token),
      remoteAddress: '203.0.113.30',
    }),
  );
});

test('失败桶 30/60s：第 31 次 429，有效 PAT 也 429，Cookie 不受影响，窗口恢复', async (t) => {
  const ctx = await createPatContext(t);
  const token = await ctx.createToken({ name: 'fail' });
  for (let index = 0; index < 30; index += 1) {
    const response = await ctx.inject('GET', '/api/v1/settings', {
      headers: { authorization: 'Bearer nope' },
      remoteAddress: '203.0.113.40',
    });
    assert.equal(response.statusCode, 401, `第 ${index + 1} 次`);
  }
  assertLimited(
    await ctx.inject('GET', '/api/v1/settings', {
      headers: patAuth(token.token),
      remoteAddress: '203.0.113.40',
    }),
  );
  assert.equal(
    (await ctx.request('GET', '/api/v1/settings')).statusCode,
    200,
    'Cookie 会话不受 PAT 失败桶影响',
  );
  assert.equal(
    (
      await ctx.inject('GET', '/api/v1/settings', {
        headers: patAuth(token.token),
        remoteAddress: '203.0.113.41',
      })
    ).statusCode,
    200,
    '另一 IP 不受影响',
  );
  ctx.clock.advance(60_000);
  assert.equal(
    (
      await ctx.inject('GET', '/api/v1/settings', {
        headers: patAuth(token.token),
        remoteAddress: '203.0.113.40',
      })
    ).statusCode,
    200,
  );
});

test('403 计入令牌桶：600 次只读拒绝写，第 601 次 429', async (t) => {
  const ctx = await createPatContext(t);
  const token = await ctx.createToken({ name: 'deny' });
  for (let index = 0; index < 600; index += 1) {
    const response = await ctx.inject('PUT', '/api/v1/settings', {
      headers: patAuth(token.token),
      body: {},
      remoteAddress: '203.0.113.50',
    });
    assert.equal(response.statusCode, 403, `第 ${index + 1} 次`);
  }
  assertLimited(
    await ctx.inject('PUT', '/api/v1/settings', {
      headers: patAuth(token.token),
      body: {},
      remoteAddress: '203.0.113.50',
    }),
  );
});

test('限流计数只在进程内：不写数据库表/行', async (t) => {
  const ctx = await createPatContext(t);
  const token = await ctx.createToken({ name: 'mem' });
  await ctx.inject('GET', '/api/v1/settings', { headers: patAuth(token.token) });
  const tables = ctx.db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%rate%'")
    .all();
  assert.deepEqual(tables, []);
  const tokenRow = ctx.db
    .prepare('SELECT name, permission, token_hash FROM pat_tokens WHERE id = ?')
    .get(token.item.id);
  assert.equal(Object.keys(tokenRow).includes('count'), false);
});
