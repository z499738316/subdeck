/* 公开聚合按 IP 限流：不认证也不能无限放大请求。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { closeB3b, createB3bApp } from './helpers/b3b-app.js';
import { PUBLIC_RATE_LIMIT } from '../src/modules/b6a/public/plugin.js';

test('公开聚合族：每 IP 每分钟 120 次，超出返回 429 且带 Retry-After', async (t) => {
  const ctx = await createB3bApp();
  t.after(() => closeB3b(ctx));

  for (let index = 0; index < PUBLIC_RATE_LIMIT.max; index += 1) {
    const res = await ctx.request('GET', '/sub/nonexistent');
    assert.equal(res.statusCode, 404, `第 ${index + 1} 次应正常返回 404`);
  }
  const limited = await ctx.request('GET', '/sub/nonexistent');
  assert.equal(limited.statusCode, 429);
  assert.ok(Number(limited.headers['retry-after']) >= 1);

  // 每个公开族独立计数：其他族不受 /sub 额度影响。
  const other = await ctx.request('GET', '/raw/nonexistent');
  assert.equal(other.statusCode, 404);
});
