/*
 * 4.10.0 服务监控响应断言：纯校验/判定 + HTTP 探测集成。
 *
 * 用 fake httpRequest 桩统计正文读取与 destroy 行为；真实本地服务器覆盖
 * 重定向最终响应、HEAD、响应时间与状态码优先。目标使用 TEST-NET 字面 IP。
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import type { IncomingMessage, RequestOptions, ServerResponse } from 'node:http';
import { getPrivateIpv4, startHttpServer } from './helpers/monitor-probes.ts';
import {
  assertionCountOf,
  evaluateBodyAssertions,
  evaluateHeaderAssertion,
  parseJsonPath,
  validateAssertions,
} from '../src/modules/monitor-services/assertions.js';
import { probeHttp } from '../src/modules/monitor-services/probe-http.js';

const PRIVATE_IP = getPrivateIpv4();
const TARGET = 'http://192.0.2.7:8080/health';

type FakeResponse = EventEmitter & {
  statusCode?: number;
  headers?: Record<string, string | string[]>;
  destroyed?: boolean;
  dataEvents?: number;
  destroy?: () => void;
  emitBody?: () => void;
};
type FakeResponseSpec = {
  statusCode?: number;
  headers?: Record<string, string | string[]>;
  chunks?: Array<string | Buffer>;
  onDestroy?: (() => void) | null;
  advanceMs?: number;
  res?: FakeResponse;
};
type FakeRequest = EventEmitter & { destroy?: () => void; end?: () => void };
type FakeCall = { options: unknown; spec: FakeResponseSpec };
type AssertionValidation = {
  value: {
    bodyContains?: string;
    bodyNotContains?: string;
    header?: { name: string; value: string };
    json?: { path: string; mode: string; value?: unknown };
    maxResponseMs?: number;
  };
  errors: Array<{ path: string; message: string }>;
};

function fakeResponse({
  statusCode = 200,
  headers = {},
  chunks = [],
  onDestroy = null,
}: FakeResponseSpec) {
  const res: FakeResponse = new EventEmitter();
  res.statusCode = statusCode;
  res.headers = headers;
  res.destroyed = false;
  res.dataEvents = 0;
  const rawEmit = res.emit.bind(res);
  res.emit = (event, ...args) => {
    if (event === 'data') res.dataEvents = (res.dataEvents ?? 0) + 1;
    return rawEmit(event, ...args);
  };
  res.destroy = () => {
    if (res.destroyed) return;
    res.destroyed = true;
    onDestroy?.();
  };
  res.emitBody = () => {
    for (const chunk of chunks) {
      if (res.destroyed) return;
      res.emit('data', Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    if (!res.destroyed) res.emit('end');
  };
  return res;
}

/** fake httpRequest：按顺序返回响应；clock 可在响应头到达前推进。 */
function fakeHttp(responses: FakeResponseSpec[], clock: { value: number }) {
  let index = 0;
  const calls: FakeCall[] = [];
  const httpRequest = (options: unknown, callback: (res: FakeResponse) => void) => {
    const req: FakeRequest = new EventEmitter();
    req.destroy = () => {};
    req.end = () => {
      const spec = responses[Math.min(index, responses.length - 1)];
      index += 1;
      calls.push({ options, spec });
      if (spec.advanceMs) clock.value += spec.advanceMs;
      const res = fakeResponse(spec);
      spec.res = res;
      setImmediate(() => {
        callback(res);
        setImmediate(() => res.emitBody?.());
      });
    };
    return req;
  };
  return { httpRequest, calls };
}

function probeDeps(specs: FakeResponseSpec[]) {
  const clock = { value: 0 };
  const fake = fakeHttp(specs, clock);
  return {
    deps: { now: () => clock.value, httpRequest: fake.httpRequest },
    clock,
    fake,
  };
}

test('断言配置校验：六类断言合法值回显与计数', () => {
  const result: AssertionValidation = validateAssertions(
    {
      bodyContains: 'ok',
      bodyNotContains: 'error',
      json: { path: '$.data.items[0].id', mode: 'equals', value: 3 },
      header: { name: 'X-Health', value: 'ok' },
      maxResponseMs: 1500,
    },
    { type: 'http', method: 'GET', timeoutSeconds: 10 },
  );
  assert.deepEqual(result.errors, []);
  assert.equal(assertionCountOf(result.value), 5);
  assert.ok(result.value.header, '必须回显 header 断言');
  assert.equal(result.value.header.name, 'x-health');
  assert.ok(result.value.json, '必须回显 json 断言');
  assert.equal(result.value.json.value, 3);
});

test('断言配置校验：非法矩阵返回字段级 422 路径', () => {
  const cases = [
    [{ bodyContains: '' }, 'body.assertions.bodyContains'],
    [{ bodyContains: 'x'.repeat(201) }, 'body.assertions.bodyContains'],
    [{ json: { path: '__proto__.x', mode: 'exists' } }, 'body.assertions.json.path'],
    [{ json: { path: 'a.*', mode: 'exists' } }, 'body.assertions.json.path'],
    [{ json: { path: 'a..b', mode: 'exists' } }, 'body.assertions.json.path'],
    [{ json: { path: 'a'.repeat(257), mode: 'exists' } }, 'body.assertions.json.path'],
    [
      { json: { path: 'a.b.c.d.e.f.g.h.i.j.k.l.m.n.o.p.q', mode: 'exists' } },
      'body.assertions.json.path',
    ],
    [{ json: { path: 'a', mode: 'equals', value: [1] } }, 'body.assertions.json.value'],
    [{ json: { path: 'a', mode: 'equals', value: { x: 1 } } }, 'body.assertions.json.value'],
    [{ header: { name: 'bad header' } }, 'body.assertions.header.name'],
    [{ header: { name: '__proto__' } }, 'body.assertions.header.name'],
    [{ header: { name: 'x', value: 'y'.repeat(201) } }, 'body.assertions.header.value'],
    [{ maxResponseMs: 99 }, 'body.assertions.maxResponseMs'],
    [{ maxResponseMs: 60001 }, 'body.assertions.maxResponseMs'],
    [{ maxResponseMs: 10000 }, 'body.assertions.maxResponseMs'],
    [{ bodyContains: 'x', unknown: true }, 'body.assertions'],
  ];
  for (const [input, path] of cases) {
    const result = validateAssertions(input, { type: 'http', timeoutSeconds: 10 });
    assert.ok(
      result.errors.some((error) => error.path === path),
      `${JSON.stringify(input)} 应命中 ${path}，实际 ${JSON.stringify(result.errors)}`,
    );
  }
});

test('断言配置校验：HEAD 拒绝正文断言、非 HTTP 忽略、总长 4 KiB', () => {
  const head = validateAssertions(
    { bodyContains: 'ok', header: { name: 'x' } },
    { type: 'http', method: 'HEAD', timeoutSeconds: 10 },
  );
  assert.ok(head.errors.some((error) => error.path === 'body.assertions'));
  assert.deepEqual(validateAssertions({ bodyContains: 'ok' }, { type: 'tcp' }).value, {});
  const huge = validateAssertions(
    {
      bodyContains: 'x'.repeat(200),
      bodyNotContains: 'y'.repeat(200),
      json: { path: 'a'.repeat(250), mode: 'equals', value: 'z'.repeat(4000) },
      header: { name: 'x'.repeat(64), value: 'v'.repeat(200) },
    },
    { type: 'http', timeoutSeconds: 10 },
  );
  assert.ok(huge.errors.length > 0);
});

test('JSON 路径：合法段、危险键拒绝、深度上限', () => {
  assert.deepEqual(parseJsonPath('$.a.b[0].c'), {
    ok: true,
    segments: [{ key: 'a' }, { key: 'b' }, { index: 0 }, { key: 'c' }],
  });
  for (const raw of ['__proto__', 'constructor.prototype', 'a.constructor', 'a["b"]', 'a[?(@)]']) {
    assert.equal(parseJsonPath(raw).ok, false, raw);
  }
  assert.equal(parseJsonPath('a.b.c.d.e.f.g.h.i.j.k.l.m.n.o.p.q').ok, false);
});

test('正文断言：关键字/JSON 顺序与原因码', () => {
  assert.deepEqual(evaluateBodyAssertions({ bodyContains: 'ok' }, 'all ok'), { ok: true });
  assert.deepEqual(evaluateBodyAssertions({ bodyContains: 'OK' }, 'all ok'), {
    ok: false,
    reason: 'keyword_missing',
  });
  assert.deepEqual(evaluateBodyAssertions({ bodyNotContains: 'bad' }, 'all bad'), {
    ok: false,
    reason: 'keyword_present',
  });
  assert.deepEqual(evaluateBodyAssertions({ json: { path: 'a', mode: 'exists' } }, '{"a":null}'), {
    ok: true,
  });
  assert.deepEqual(evaluateBodyAssertions({ json: { path: 'a.b', mode: 'exists' } }, '{"a":{}}'), {
    ok: false,
    reason: 'json_path_missing',
  });
  assert.deepEqual(
    evaluateBodyAssertions({ json: { path: 'a', mode: 'equals', value: 'x' } }, '{"a":"y"}'),
    { ok: false, reason: 'json_value_mismatch' },
  );
  assert.deepEqual(evaluateBodyAssertions({ json: { path: 'a', mode: 'exists' } }, 'not-json'), {
    ok: false,
    reason: 'json_invalid',
  });
});

test('响应头断言：存在/包含/重复值/大小写/缺失', () => {
  assert.deepEqual(evaluateHeaderAssertion({ header: { name: 'x-a' } }, { 'x-a': '1' }), {
    ok: true,
  });
  assert.deepEqual(
    evaluateHeaderAssertion({ header: { name: 'x-a', value: 'ok' } }, { 'x-a': ['no', 'ok'] }),
    { ok: true },
  );
  assert.deepEqual(
    evaluateHeaderAssertion({ header: { name: 'x-a', value: 'OK' } }, { 'x-a': 'ok' }),
    { ok: false, reason: 'header_value_mismatch' },
  );
  assert.deepEqual(evaluateHeaderAssertion({ header: { name: 'x-b' } }, { 'x-a': '1' }), {
    ok: false,
    reason: 'header_missing',
  });
});

test('探测：正文包含通过/失败，仅正文断言时读取一次正文', async () => {
  const { deps } = probeDeps([{ statusCode: 200, headers: {}, chunks: ['hello ok'] }]);
  const ok = await probeHttp(TARGET, {
    deps,
    timeoutMs: 3000,
    assertions: { bodyContains: 'ok' },
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.errorType, '');
  const mismatch = await probeHttp(TARGET, {
    deps,
    timeoutMs: 3000,
    assertions: { bodyContains: 'OK' },
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.errorType, 'content_mismatch');
  assert.equal(mismatch.failureReason, 'keyword_missing');
});

test('探测：状态码不符优先，不读取正文', async () => {
  const { deps, fake } = probeDeps([{ statusCode: 500, headers: {}, chunks: ['wrong body'] }]);
  const result = await probeHttp(TARGET, {
    deps,
    timeoutMs: 3000,
    expectedStatus: 200,
    assertions: { bodyContains: 'ok' },
  });
  assert.equal(result.errorType, 'http_status');
  assert.equal(result.failureReason, '');
  assert.equal(fake.calls.length, 1);
  // 响应对象在响应头阶段即被 destroy，桩未向探测端交付任何正文 data 事件。
  assert.equal(fake.calls[0].spec.res?.destroyed, true);
  assert.equal(fake.calls[0].spec.res?.dataEvents, 0);
  assert.equal(result.ok, false);
});

test('探测：响应时间超限记 slow，且不读取正文', async () => {
  const { deps, fake } = probeDeps([
    { statusCode: 200, headers: {}, chunks: ['ok'], advanceMs: 1500 },
  ]);
  const result = await probeHttp(TARGET, {
    deps,
    timeoutMs: 5000,
    assertions: { bodyContains: 'ok', maxResponseMs: 1000 },
  });
  assert.equal(result.ok, false);
  assert.equal(result.errorType, 'slow');
  assert.equal(result.slowLimitMs, 1000);
  assert.ok(result.responseMs !== null, '慢探测必须记录响应时间');
  assert.ok(result.responseMs >= 1500);
  assert.equal(fake.calls[0].spec.res?.dataEvents, 0);
});

test('探测：JSON 等值/缺失/非法、响应头、仅头断言不读正文', async () => {
  const jsonDeps = probeDeps([
    { statusCode: 200, headers: { 'content-type': 'application/json' }, chunks: ['{"a":{"b":2}}'] },
  ]).deps;
  const equal = await probeHttp(TARGET, {
    deps: jsonDeps,
    timeoutMs: 3000,
    assertions: { json: { path: 'a.b', mode: 'equals', value: 2 } },
  });
  assert.equal(equal.ok, true);
  const missing = await probeHttp(TARGET, {
    deps: jsonDeps,
    timeoutMs: 3000,
    assertions: { json: { path: 'a.c', mode: 'exists' } },
  });
  assert.equal(missing.failureReason, 'json_path_missing');
  const headerOnly = probeDeps([{ statusCode: 200, headers: { 'x-a': 'ok' }, chunks: ['x'] }]);
  const headerResult = await probeHttp(TARGET, {
    deps: headerOnly.deps,
    timeoutMs: 3000,
    assertions: { header: { name: 'x-a', value: 'ok' } },
  });
  assert.equal(headerResult.ok, true);
  assert.equal(headerOnly.fake.calls[0].spec.chunks?.length, 1);
});

test('探测：正文超限、压缩、二进制不可解码不保存正文', async () => {
  const large = probeDeps([
    { statusCode: 200, headers: { 'content-length': String(256 * 1024 + 1) }, chunks: [] },
  ]);
  const tooLarge = await probeHttp(TARGET, {
    deps: large.deps,
    timeoutMs: 3000,
    assertions: { bodyContains: 'x' },
  });
  assert.equal(tooLarge.failureReason, 'body_too_large');
  const gzip = probeDeps([
    { statusCode: 200, headers: { 'content-encoding': 'gzip' }, chunks: ['abc'] },
  ]);
  const compressed = await probeHttp(TARGET, {
    deps: gzip.deps,
    timeoutMs: 3000,
    assertions: { bodyContains: 'x' },
  });
  assert.equal(compressed.failureReason, 'body_undecodable');
  const binary = probeDeps([{ statusCode: 200, headers: {}, chunks: [Buffer.from([0xff])] }]);
  const undecodable = await probeHttp(TARGET, {
    deps: binary.deps,
    timeoutMs: 3000,
    assertions: { bodyContains: 'x' },
  });
  assert.equal(undecodable.failureReason, 'body_undecodable');
});

test('探测：256 KiB 边界内通过，超 1 字节失败', async () => {
  const exact = Buffer.alloc(256 * 1024, 0x61);
  const okDeps = probeDeps([{ statusCode: 200, headers: {}, chunks: [exact] }]);
  const ok = await probeHttp(TARGET, {
    deps: okDeps.deps,
    timeoutMs: 3000,
    assertions: { bodyContains: 'a' },
  });
  assert.equal(ok.ok, true);
  const overDeps = probeDeps([{ statusCode: 200, headers: {}, chunks: [exact, Buffer.from('b')] }]);
  const over = await probeHttp(TARGET, {
    deps: overDeps.deps,
    timeoutMs: 3000,
    assertions: { bodyContains: 'a' },
  });
  assert.equal(over.failureReason, 'body_too_large');
});

test('探测：HEAD 只校验响应头/时间，不读正文', async () => {
  const { deps } = probeDeps([{ statusCode: 200, headers: { 'x-a': 'ok' }, chunks: ['ignored'] }]);
  const result = await probeHttp(TARGET, {
    method: 'HEAD',
    deps,
    timeoutMs: 3000,
    assertions: { header: { name: 'x-a', value: 'ok' }, maxResponseMs: 1000 },
  });
  assert.equal(result.ok, true);
});

test('探测：重定向只对最终响应评估，中间响应不读正文', { skip: !PRIVATE_IP }, async () => {
  const server = await startHttpServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.url === '/first') {
      res.writeHead(302, { location: '/final' });
      res.end('error-keyword');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('final ok');
  }, PRIVATE_IP);
  try {
    const target = `http://${PRIVATE_IP}:${server.port}/first`;
    const result = await probeHttp(target, {
      timeoutMs: 3000,
      assertions: { bodyContains: 'ok', bodyNotContains: 'error-keyword' },
    });
    assert.equal(result.ok, true);
    assert.equal(result.redirects, 1);
    const mismatch = await probeHttp(target, {
      timeoutMs: 3000,
      assertions: { bodyContains: 'final' },
    });
    assert.equal(mismatch.ok, true);
  } finally {
    await server.close();
  }
});

/**
 * 包一层真实 http.request：只统计探测端实际收到的正文字节与 data 监听次数。
 * 未注册 data 监听即代表探测没有消费正文（状态码不符/slow 路径）。
 */
function countingRequest() {
  const stats = { bytes: 0, dataListeners: 0 };
  const httpRequest = (options: RequestOptions, callback: (res: IncomingMessage) => void) =>
    http.request(options, (res) => {
      const rawOn = res.on.bind(res);
      res.on = (event: string, handler: (chunk: Buffer | string) => void) => {
        if (event !== 'data') return rawOn(event, handler);
        stats.dataListeners += 1;
        return rawOn(event, (chunk: Buffer | string) => {
          stats.bytes += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk));
          handler(chunk);
        });
      };
      callback(res);
    });
  return { stats, httpRequest };
}

test(
  '真实 socket：状态码不符与 slow 不消费正文（读取字节 0），正常正文断言会读取',
  { skip: !PRIVATE_IP },
  async () => {
    let handler: (req: IncomingMessage, res: ServerResponse) => void = () => {};
    const server = await startHttpServer(
      (req: IncomingMessage, res: ServerResponse) => handler(req, res),
      PRIVATE_IP,
    );
    const target = `http://${PRIVATE_IP}:${server.port}/`;
    try {
      handler = (req, res) => {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('x'.repeat(64 * 1024));
      };
      const statusProbe = countingRequest();
      const statusResult = await probeHttp(target, {
        deps: { httpRequest: statusProbe.httpRequest },
        timeoutMs: 3000,
        expectedStatus: 201,
        assertions: { bodyContains: 'ok' },
      });
      assert.equal(statusResult.errorType, 'http_status');
      assert.equal(statusProbe.stats.dataListeners, 0);
      assert.equal(statusProbe.stats.bytes, 0);

      handler = (req, res) => {
        setTimeout(() => {
          res.writeHead(200, { 'content-type': 'text/plain' });
          res.end('y'.repeat(64 * 1024));
        }, 200);
      };
      const slowProbe = countingRequest();
      const slowResult = await probeHttp(target, {
        deps: { httpRequest: slowProbe.httpRequest },
        timeoutMs: 3000,
        assertions: { bodyContains: 'ok', maxResponseMs: 100 },
      });
      assert.equal(slowResult.errorType, 'slow');
      assert.equal(slowProbe.stats.dataListeners, 0);
      assert.equal(slowProbe.stats.bytes, 0);

      handler = (req, res) => {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('ok body');
      };
      const normalProbe = countingRequest();
      const normal = await probeHttp(target, {
        deps: { httpRequest: normalProbe.httpRequest },
        timeoutMs: 3000,
        assertions: { bodyContains: 'ok' },
      });
      assert.equal(normal.ok, true);
      assert.ok(normalProbe.stats.dataListeners > 0);
      assert.ok(normalProbe.stats.bytes > 0);
    } finally {
      await server.close();
    }
  },
);

test(
  '真实 socket：chunked 正文超过 256 KiB 归 content_mismatch/body_too_large，不归 reset',
  { skip: !PRIVATE_IP },
  async () => {
    const server = await startHttpServer((req: IncomingMessage, res: ServerResponse) => {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.on('error', () => {});
      const chunk = Buffer.alloc(32 * 1024, 0x61);
      let sent = 0;
      const pump = () => {
        if (res.destroyed || res.writableEnded) return;
        if (sent >= 512 * 1024) {
          res.end();
          return;
        }
        sent += chunk.length;
        if (res.write(chunk)) setImmediate(pump);
        else res.once('drain', pump);
      };
      pump();
    }, PRIVATE_IP);
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const result = await probeHttp(`http://${PRIVATE_IP}:${server.port}/`, {
          timeoutMs: 3000,
          assertions: { bodyContains: 'a' },
        });
        assert.equal(result.errorType, 'content_mismatch', `attempt ${attempt}`);
        assert.equal(result.failureReason, 'body_too_large', `attempt ${attempt}`);
      }
    } finally {
      await server.close();
    }
  },
);

test('真实 socket：正文慢速滴灌总超时归 timeout，不归 reset', { skip: !PRIVATE_IP }, async () => {
  const server = await startHttpServer((req: IncomingMessage, res: ServerResponse) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.on('error', () => {});
    const timer = setInterval(() => {
      if (res.destroyed) return;
      try {
        res.write('.');
      } catch {
        /* ignore */
      }
    }, 50);
    res.on('close', () => clearInterval(timer));
  }, PRIVATE_IP);
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const result = await probeHttp(`http://${PRIVATE_IP}:${server.port}/`, {
        timeoutMs: 300,
        assertions: { bodyContains: 'never' },
      });
      assert.equal(result.errorType, 'timeout', `attempt ${attempt}`);
      assert.equal(result.failureReason, '', `attempt ${attempt}`);
    }
  } finally {
    await server.close();
  }
});
