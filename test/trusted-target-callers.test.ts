/*
 * 4.12.0 H02：受信目标非法协议/userinfo 在发出请求前被拒（三个允许调用方）。
 *
 * trustedTarget 仅用于 Sub-Store、VM 指标与 AI 助手三个管理员受信端点；
 * 非法配置不得产生任何出站请求，且各调用方保持既有错误形态。
 * 本文件只注入 fetch 探针，不发真实网络请求、不读写 DB。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createSubstoreClient } from '../src/modules/b3b/substore-client.js';
import { postPrometheusImport } from '../src/modules/vm-metrics/client.js';
import { HttpError } from '../src/infra/errors.js';

function fetchProbe() {
  const calls: unknown[] = [];
  return {
    calls,
    fetchImpl: async (...args: [URL, unknown]) => {
      calls.push(args);
      throw new Error('非法受信目标不得发出请求');
    },
  };
}

test('H02 Sub-Store：非 http(s) 配置发出请求前失败，错误形态不变（502 固定文案）', async () => {
  const probe = fetchProbe();
  const client = createSubstoreClient({
    baseUrl: 'ftp://substore.example.test',
    fetchImpl: probe.fetchImpl,
  });
  const error = await client.request('/api/subs').then(
    (): null => null,
    (err) => err,
  );
  assert.ok(error instanceof HttpError);
  assert.equal(error.status, 502);
  assert.equal(error.message, '无法连接订阅引擎');
  assert.equal(error.extra?.code, 'upstream_error');
  assert.equal(error.message.includes('ftp://'), false);
  assert.equal(probe.calls.length, 0);
});

test('H02 Sub-Store：带账号密码的配置发出请求前失败，拒绝信息不含密码', async () => {
  const probe = fetchProbe();
  const client = createSubstoreClient({
    baseUrl: 'http://admin:secret-pass@substore.example.test',
    fetchImpl: probe.fetchImpl,
  });
  const error = await client.request('/api/subs').then(
    (): null => null,
    (err) => err,
  );
  assert.ok(error instanceof HttpError);
  assert.equal(error.status, 502);
  assert.equal(error.message, '无法连接订阅引擎');
  assert.equal(error.message.includes('secret-pass'), false);
  assert.equal(probe.calls.length, 0);
});

test('H02 VM 指标：非 http(s) 配置按既有 network 类别返回，零请求', async () => {
  const probe = fetchProbe();
  const result = await postPrometheusImport(
    { baseUrl: 'file:///tmp/vm', writeTimeoutMs: 100 },
    'subdeck_metric 1\n',
    { fetchImpl: probe.fetchImpl },
  );
  assert.deepEqual(result, { ok: false, category: 'network' });
  assert.equal(probe.calls.length, 0);
});
