import assert from 'node:assert/strict';
import test from 'node:test';
import { createMetricsCache } from '../src/modules/vm-metrics/cache.js';
import { metricsCacheKey } from '../src/modules/vm-metrics/handlers.js';

/*
 * 10s TTL / 64 条上限 / 命中返回副本（AC-04.6、安全红线 11）。
 */
test('缓存：TTL 10s 内命中，过期失效；返回值是副本', () => {
  let now = 1000;
  const cache = createMetricsCache({ now: () => now });
  const payload = { enabled: true, series: [{ metric: 'm', points: [[1, 2]] }] };
  cache.set('host:1:1h:60', payload);
  const hit = cache.get('host:1:1h:60');
  assert.deepEqual(hit, payload);
  hit.series[0].points[0][1] = 999;
  assert.deepEqual(cache.get('host:1:1h:60'), payload, '修改命中结果不得影响缓存');
  now += 9_999;
  assert.ok(cache.get('host:1:1h:60'));
  now += 1;
  assert.equal(cache.get('host:1:1h:60'), null);
});

test('缓存：最多 64 条，超出淘汰最旧；键区分类型/ID/range/step', () => {
  const cache = createMetricsCache({ now: () => 1000 });
  for (let i = 0; i < 70; i += 1) {
    cache.set(`host:${i}:1h:60`, { enabled: true, series: [] });
  }
  assert.equal(cache.size(), 64);
  assert.equal(cache.get('host:0:1h:60'), null, '最旧条目被淘汰');
  assert.ok(cache.get('host:69:1h:60'));
  cache.set('host:1:24h:60', { enabled: true, series: [] });
  assert.notDeepEqual(cache.get('host:1:24h:60'), cache.get('host:1:1h:60'));
  cache.clear();
  assert.equal(cache.size(), 0);
});

test('缓存键：区分对象类型、监控类型与 target_version', () => {
  const args = { range: '24h', effectiveStep: 300 };
  const hostKey = metricsCacheKey('host', 7, args, { id: 7, name: 'h' });
  const httpKey = metricsCacheKey('monitor', 7, args, { type: 'http', target_version: 1 });
  const tcpKey = metricsCacheKey('monitor', 7, args, { type: 'tcp', target_version: 1 });
  const editedKey = metricsCacheKey('monitor', 7, args, { type: 'http', target_version: 2 });
  assert.equal(hostKey, 'host:7:24h:300');
  assert.notEqual(httpKey, tcpKey, 'HTTP→TCP 类型变更后不得命中旧序列');
  assert.notEqual(httpKey, editedKey, '改目标（target_version+1）后不得命中旧目标序列');
  assert.notEqual(httpKey, hostKey, '主机与监控对象不共享缓存');
});
