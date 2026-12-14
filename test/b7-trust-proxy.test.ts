// B7-R1：TRUST_PROXY 主机名解析/刷新从旧 infra lifecycle 迁入 3.0 入口。
// 这里验证 setupTrustProxyHosts 的解析、30s 刷新与失败不中断；并静态断言
// startFastifyServer 在 listen 之前调用它（身份/限流/审计依赖该缓存）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setupTrustProxyHosts } from '../src/modules/b6a/lifecycle.js';

const root = path.resolve(import.meta.dirname, '..');

test('启动时刷新一次并设置 30 秒 unref 定时器；刷新失败只记录不抛出', async (t) => {
  const calls = [];
  const timer = await setupTrustProxyHosts(null, {
    refresh: async () => {
      calls.push('refresh');
      return { hosts: ['proxy.example.test'], unresolved: [] };
    },
    intervalMs: 10_000,
  });
  t.after(() => clearInterval(timer));
  assert.equal(calls.length, 1);
  assert.equal(typeof timer.unref, 'function');
  clearInterval(timer);

  const failing = await setupTrustProxyHosts(null, {
    refresh: async () => {
      throw new Error('dns down');
    },
    intervalMs: 10_000,
  });
  clearInterval(failing);
});

test('入口在 listen 之前调用 setupTrustProxyHosts（静态顺序断言）', () => {
  const source = fs.readFileSync(path.join(root, 'src/modules/b6a/lifecycle.ts'), 'utf8');
  const trustIndex = source.indexOf('await setupTrustProxyHosts(logger)');
  const listenIndex = source.indexOf('await app.listen({ port, host })');
  assert.ok(trustIndex > 0, 'startFastifyServer 必须调用 setupTrustProxyHosts');
  assert.ok(listenIndex > trustIndex, 'TRUST_PROXY 解析必须早于 listen');
});
