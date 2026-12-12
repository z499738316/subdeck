import assert from 'node:assert/strict';
import test from 'node:test';
import { VmUnavailableError, vmQueryRange } from '../src/modules/vm-metrics/client.js';

/*
 * VM 查询客户端契约：固定路径、参数编码、nocache=1（长 range 立即可查）、
 * 失败只抛类别。VM 结果缓存默认会把求值网格对齐到缓存桶，导致刚写入样本在
 * 24h/7d/30d 返回空；查询侧必须逐次带 nocache=1。
 */
const CONFIG = {
  baseUrl: 'http://127.0.0.1:8428',
  queryTimeoutMs: 1000,
  responseLimitBytes: 1024 * 1024,
};

function matrixResponse(result: unknown[] = []) {
  return new Response(
    JSON.stringify({ status: 'success', data: { resultType: 'matrix', result } }),
    {
      status: 200,
      headers: { 'content-type': 'application/json' },
    },
  );
}

test('query_range：固定路径、nocache=1、URL 参数完整编码', async () => {
  const calls: string[] = [];
  const fetchImpl = async (url: URL | string) => {
    calls.push(String(url));
    return matrixResponse();
  };
  const query = `last_over_time({__name__=~"a|b",host_id="7"}[300s])`;
  const series = await vmQueryRange(CONFIG, {
    query,
    start: 100,
    end: 200,
    step: 300,
    fetchImpl,
  });
  assert.deepEqual(series, []);
  assert.equal(calls.length, 1);
  const url = new URL(calls[0]);
  assert.equal(url.origin, 'http://127.0.0.1:8428');
  assert.equal(url.pathname, '/api/v1/query_range');
  assert.equal(url.searchParams.get('query'), query, 'PromQL 原样交给 URLSearchParams 编码');
  assert.equal(url.searchParams.get('start'), '100');
  assert.equal(url.searchParams.get('end'), '200');
  assert.equal(url.searchParams.get('step'), '300');
  assert.equal(url.searchParams.get('nocache'), '1', '必须绕过 VM 结果缓存');
});

test('query_range：过滤非法/重复点，只保留升序有限值', async () => {
  const fetchImpl = async () =>
    matrixResponse([
      {
        metric: { __name__: 'm', host_id: '1' },
        values: [
          [100, '1.5'],
          [100, '9'],
          [90, '2'],
          [110, 'NaN'],
          [120, 'Infinity'],
          [130, '3'],
          ['bad', '4'],
          [140],
        ],
      },
      { metric: { __name__: 'empty' }, values: [] },
      { metric: null, values: [[1, '2']] },
    ]);
  const series = await vmQueryRange(CONFIG, {
    query: 'up',
    start: 1,
    end: 200,
    step: 10,
    fetchImpl,
  });
  assert.equal(series.length, 1);
  assert.deepEqual(series[0].points, [
    [100, 1.5],
    [130, 3],
  ]);
});

test('query_range：非 2xx/畸形响应统一抛类别，不带上游正文', async () => {
  await assert.rejects(
    vmQueryRange(CONFIG, {
      query: 'up',
      start: 1,
      end: 2,
      step: 1,
      fetchImpl: async () => new Response('boom', { status: 500 }),
    }),
    (error) => error instanceof VmUnavailableError && error.category === 'status',
  );
  await assert.rejects(
    vmQueryRange(CONFIG, {
      query: 'up',
      start: 1,
      end: 2,
      step: 1,
      fetchImpl: async () => new Response('not-json', { status: 200 }),
    }),
    (error) => error instanceof VmUnavailableError && error.category === 'parse',
  );
  await assert.rejects(
    vmQueryRange(CONFIG, {
      query: 'up',
      start: 1,
      end: 2,
      step: 1,
      fetchImpl: async () =>
        new Response(JSON.stringify({ status: 'success', data: { resultType: 'vector' } }), {
          status: 200,
        }),
    }),
    (error) => error instanceof VmUnavailableError && error.category === 'shape',
  );
});
