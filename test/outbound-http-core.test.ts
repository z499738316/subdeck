/*
 * 统一出站传输核心测试（AC-01/03/04/05/06/07/08/13）：
 * 校验与连接使用同一份 DNS 结果、TLS SNI/Host、IPv4/IPv6、多地址、流式、超时/中止、
 * 代理环境变量、fake-IP 与错误脱敏。只连本机回环/本地桩，不访问真实外网。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  createPinnedLookup,
  outboundFetch,
  resolveSafeTarget,
  trustedTarget,
} from '../src/infra/outbound-http.js';
import { readSafeTarget } from '../src/shared/safe-target.js';
import {
  createTestCert,
  makeLookup,
  opensslAvailable,
  startHttpServer,
  startHttpsServer,
  withConnectRecorder,
  withTlsCa,
} from './helpers/outbound-testkit.ts';

const SENTINEL_PUBLIC = '93.184.216.34';
const HAS_OPENSSL = opensslAvailable();

type ServerHandle = Awaited<ReturnType<typeof startHttpServer>>;
type FetchFailure = {
  name?: string;
  message?: string;
  code?: string;
  cause?: { code?: string };
};
type LookupCallbackError = { code?: string; message?: string } | null;
type LookupCallbackArgs = [
  error?: LookupCallbackError,
  addressOrList?: string | Array<{ address: string; family: number }>,
  family?: number,
];
type LookupOptionsLike = { all?: unknown; family?: unknown };

type SafeTargetView = NonNullable<ReturnType<typeof readSafeTarget>>;

function safeTargetOf(value: unknown): SafeTargetView {
  const safe = readSafeTarget(value);
  assert.ok(safe, '目标必须携带安全解析结果');
  return safe;
}

function sentinelMapper(address: string) {
  return address === SENTINEL_PUBLIC ? '127.0.0.1' : address;
}

async function closeAll(...servers: ServerHandle[]) {
  await Promise.all(servers.map((server) => server?.close?.()));
}

test('AC-01 HTTP：连接只用校验时解析出的地址，二次解析私网不生效', async () => {
  const publicMock = await startHttpServer((req: IncomingMessage, res: ServerResponse) =>
    res.end('public-body'),
  );
  const privateMock = await startHttpServer((req: IncomingMessage, res: ServerResponse) =>
    res.end('private-body'),
  );
  const lookup = makeLookup({
    'rebind.example.test': [
      [{ address: SENTINEL_PUBLIC, family: 4 }],
      [{ address: '127.0.0.1', family: 4 }],
    ],
  });
  const recorder = withConnectRecorder({ mapAddress: sentinelMapper });
  try {
    const target = await resolveSafeTarget(`http://rebind.example.test:${publicMock.port}/x`, {
      lookup: lookup.lookup,
    });
    assert.deepEqual(
      safeTargetOf(target).addresses?.map((item) => item.address),
      [SENTINEL_PUBLIC],
    );
    const response = await outboundFetch(target);
    assert.equal(await response.text(), 'public-body');
    assert.equal(lookup.calls.length, 1, '连接阶段不得再次解析域名');
    assert.deepEqual(
      recorder.records.map((item) => item.addresses),
      [[SENTINEL_PUBLIC]],
    );
    assert.equal(privateMock.hits?.length ?? 0, 0, '私网 mock 零请求');
    assert.equal(publicMock.hits?.length ?? 0, 1);
  } finally {
    recorder.restore();
    await closeAll(privateMock, publicMock);
  }
});

test(
  'AC-01 HTTPS：TLS 目标同样固定校验地址，SNI/Host 保持原域名',
  { skip: !HAS_OPENSSL },
  async () => {
    const pems = createTestCert('DNS:outbound-test.example');
    const publicMock = await startHttpsServer(pems, (req: IncomingMessage, res: ServerResponse) =>
      res.end('tls-body'),
    );
    const privateMock = await startHttpServer((req: IncomingMessage, res: ServerResponse) =>
      res.end('private-body'),
    );
    const lookup = makeLookup({
      'outbound-test.example': [
        [{ address: SENTINEL_PUBLIC, family: 4 }],
        [{ address: '127.0.0.1', family: 4 }],
      ],
    });
    const recorder = withConnectRecorder({ mapAddress: sentinelMapper });
    const ca = withTlsCa(pems.cert);
    try {
      const target = await resolveSafeTarget(
        `https://outbound-test.example:${publicMock.port}/secure`,
        { lookup: lookup.lookup },
      );
      const response = await outboundFetch(target);
      assert.equal(await response.text(), 'tls-body');
      assert.deepEqual(publicMock.sni, ['outbound-test.example']);
      const publicHit = publicMock.hits?.[0];
      assert.ok(publicHit, 'HTTPS mock 必须收到请求');
      assert.equal(publicHit.headers.host, `outbound-test.example:${publicMock.port}`);
      assert.equal(lookup.calls.length, 1);
      assert.deepEqual(recorder.records[0].addresses, [SENTINEL_PUBLIC]);
      assert.equal(privateMock.hits?.length ?? 0, 0);
    } finally {
      ca.restore();
      recorder.restore();
      await closeAll(privateMock, publicMock);
      pems.cleanup();
    }
  },
);

test('AC-03 证书不匹配必须失败，不回退为跳过校验', { skip: !HAS_OPENSSL }, async () => {
  const serverPems = createTestCert('DNS:other.example');
  const server = await startHttpsServer(serverPems, (req: IncomingMessage, res: ServerResponse) =>
    res.end('should-not-reach'),
  );
  const lookup = makeLookup({
    'outbound-test.example': [{ address: SENTINEL_PUBLIC, family: 4 }],
  });
  const target = await resolveSafeTarget(`https://outbound-test.example:${server.port}/`, {
    lookup: lookup.lookup,
  });
  const ca = withTlsCa(serverPems.cert);
  let failure: FetchFailure | null = null;
  try {
    const recorder = withConnectRecorder({ mapAddress: sentinelMapper });
    try {
      await outboundFetch(target, { signal: AbortSignal.timeout(2000) });
    } catch (err) {
      // 边界：catch 变量是 unknown，异常对象按失败视图读取。
      failure = err as FetchFailure;
    } finally {
      recorder.restore();
    }
    assert.ok(failure, '证书不匹配必须失败');
    assert.match(
      String(failure.code || failure.cause?.code || failure.message),
      /CERT|SSL|TLS|altnames/i,
    );
    assert.equal(server.hits?.length ?? 0, 0, 'TLS 未通过时不得到达 HTTP handler');
  } finally {
    ca.restore();
    await server.close();
    serverPems.cleanup();
  }
});

test('AC-03 字面量 IP 不发送 SNI；Host 为 IP:端口', { skip: !HAS_OPENSSL }, async () => {
  const pems = createTestCert('IP:127.0.0.1');
  const server = await startHttpsServer(pems, (req: IncomingMessage, res: ServerResponse) =>
    res.end('ip-body'),
  );
  const ca = withTlsCa(pems.cert);
  try {
    const response = await outboundFetch(trustedTarget(`https://127.0.0.1:${server.port}/`));
    assert.equal(await response.text(), 'ip-body');
    assert.deepEqual(server.sni, []);
    const serverHit = server.hits?.[0];
    assert.ok(serverHit, 'HTTPS mock 必须收到请求');
    assert.equal(serverHit.headers.host, `127.0.0.1:${server.port}`);
  } finally {
    ca.restore();
    await server.close();
    pems.cleanup();
  }
});

test('AC-04 IPv4 字面量、IPv6 字面量与多地址（同一份集合内重试）', async (t: TestContext) => {
  const server = await startHttpServer((req: IncomingMessage, res: ServerResponse) =>
    res.end('ok'),
  );
  let ipv6: { port: number; close: () => Promise<unknown> } | null = null;
  try {
    const v4 = await outboundFetch(trustedTarget(`http://127.0.0.1:${server.port}/`));
    assert.equal(await v4.text(), 'ok');
  } finally {
    await server.close();
  }

  const recorder = withConnectRecorder();
  const second = await startHttpServer((req: IncomingMessage, res: ServerResponse) =>
    res.end('multi-ok'),
  );
  try {
    const target = trustedTarget(`http://multi.example.test:${second.port}/`);
    // 直接附上「同一份已校验集合」：首条不可达、第二条可达。
    const { attachSafeTarget } = await import('../src/shared/safe-target.js');
    attachSafeTarget(target, {
      addresses: [
        { address: '127.0.0.2', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ],
    });
    const response = await outboundFetch(target);
    assert.equal(await response.text(), 'multi-ok');
    assert.deepEqual(recorder.records[0].addresses, ['127.0.0.2', '127.0.0.1']);
  } finally {
    recorder.restore();
    await second.close();
  }

  try {
    const probe = http.createServer((req: IncomingMessage, res: ServerResponse) => res.end('v6'));
    ipv6 = await new Promise((resolve) => {
      probe.once('error', () => resolve(null));
      probe.listen(0, '::1', () => {
        resolve({
          port: (probe.address() as { port: number }).port,
          close: () => new Promise((done) => probe.close(done)),
        });
      });
    });
    if (!ipv6) {
      t.diagnostic('IPv6 回环不可用，跳过 IPv6 字面量用例');
      return;
    }
    const response = await outboundFetch(trustedTarget(`http://[::1]:${ipv6.port}/`));
    assert.equal(await response.text(), 'v6');
  } finally {
    await ipv6?.close?.();
  }
});

test('AC-04 lookup 契约：all=true 返回数组，all=false 返回 address/family', async () => {
  const lookup = createPinnedLookup([
    { address: '::1', family: 6 },
    { address: SENTINEL_PUBLIC, family: 4 },
  ]);
  const all = await new Promise((resolve, reject) =>
    lookup('example.test', { all: true }, (err, list) => (err ? reject(err) : resolve(list))),
  );
  assert.deepEqual(all, [
    { address: '::1', family: 6 },
    { address: SENTINEL_PUBLIC, family: 4 },
  ]);
  const one = await new Promise((resolve, reject) =>
    lookup('example.test', {}, (err, address, family) =>
      err ? reject(err) : resolve({ address, family }),
    ),
  );
  assert.deepEqual(one, { address: '::1', family: 6 });
  const v4Only = await new Promise((resolve, reject) =>
    lookup('example.test', { family: 4, all: true }, (err, list) =>
      err ? reject(err) : resolve(list),
    ),
  );
  assert.deepEqual(v4Only, [{ address: SENTINEL_PUBLIC, family: 4 }]);
});

test('AC-H04 固定 lookup：family 无匹配 fail closed，不跨 family 回退', async () => {
  const invoke = (lookup: ReturnType<typeof createPinnedLookup>, options: LookupOptionsLike) =>
    new Promise<LookupCallbackArgs>((resolve) => {
      lookup('pinned.example.test', options, (...args) => resolve(args));
    });

  const v4Only = createPinnedLookup([{ address: SENTINEL_PUBLIC, family: 4 }]);
  for (const options of [{ family: 6 }, { family: 6, all: true }]) {
    const [error, address, family] = await invoke(v4Only, options);
    assert.ok(error, 'family 无匹配必须报错');
    assert.equal(error.code, 'EAI_AGAIN');
    assert.equal(address, undefined, '不得回传另一 family 的地址');
    assert.equal(family, undefined);
  }
  const v6Only = createPinnedLookup([{ address: '::1', family: 6 }]);
  const [v6Error, v6Address] = await invoke(v6Only, { family: 4, all: true });
  assert.equal(v6Error?.code, 'EAI_AGAIN');
  assert.equal(v6Address, undefined);
  const [emptyError] = await invoke(createPinnedLookup([]), {});
  assert.equal(emptyError?.code, 'EAI_AGAIN', '空地址集合同样 fail closed');

  // family 匹配或未指定 family 时行为不变：all 契约与地址顺序保持。
  const dual = createPinnedLookup([
    { address: '::1', family: 6 },
    { address: SENTINEL_PUBLIC, family: 4 },
  ]);
  const [allError, all] = await invoke(dual, { all: true });
  assert.equal(allError, null);
  assert.deepEqual(all, [
    { address: '::1', family: 6 },
    { address: SENTINEL_PUBLIC, family: 4 },
  ]);
  const [oneError, oneAddress, oneFamily] = await invoke(dual, {});
  assert.equal(oneError, null);
  assert.deepEqual({ address: oneAddress, family: oneFamily }, { address: '::1', family: 6 });
  const [v4Error, v4List] = await invoke(dual, { family: 4, all: true });
  assert.equal(v4Error, null);
  assert.deepEqual(v4List, [{ address: SENTINEL_PUBLIC, family: 4 }]);
});

test('AC-H02 trustedTarget：仅接受 http/https 且无 userinfo，仍跳过私网/DNS', () => {
  for (const value of [
    'file:///etc/passwd',
    'ftp://example.test/x',
    'ws://example.test/x',
    'wss://example.test/x',
  ]) {
    assert.throws(
      () => trustedTarget(value),
      (err: FetchFailure) => {
        assert.equal(err.code, 'ERR_TRUSTED_TARGET');
        assert.ok(err.message, '拒绝信息必须存在');
        assert.match(err.message, /只支持 http\/https 地址/);
        assert.equal(err.message.includes(value), false, '拒绝信息不得回显原 URL');
        return true;
      },
      value,
    );
  }

  const secret = 'do-not-leak-password';
  let userinfoError: FetchFailure | null = null;
  try {
    trustedTarget(`http://admin:${secret}@example.test/x`);
  } catch (err) {
    // 边界：catch 变量是 unknown，异常对象按失败视图读取。
    userinfoError = err as FetchFailure;
  }
  assert.equal(userinfoError?.code, 'ERR_TRUSTED_TARGET');
  assert.ok(userinfoError, '必须抛出受信目标错误');
  assert.ok(userinfoError.message, '拒绝信息必须存在');
  assert.match(userinfoError.message, /不能包含账号密码/);
  assert.equal(userinfoError.message.includes(secret), false, '拒绝信息不得包含密码');
  assert.equal(userinfoError.message.includes('admin'), false, '拒绝信息不得包含用户名');

  // 受信目标仍跳过私网/DNS 校验：回环/局域网字面量与域名都可接受。
  const loopback = trustedTarget('http://127.0.0.1:9/x');
  assert.equal(safeTargetOf(loopback).allowPrivate, true);
  assert.equal(safeTargetOf(loopback).addresses, null);
  assert.equal(trustedTarget('https://example.test/x').href, 'https://example.test/x');
});

test('AC-05 流式：首事件在流结束前到达（不整体缓冲）', async () => {
  // Promise executor 同步执行，首个读取前 releaseServer 必已赋值；占位仅满足 TS2454。
  let releaseServer: () => void = () => {};
  const firstSeen = new Promise<void>((resolve) => {
    releaseServer = resolve;
  });
  const server = await startHttpServer(async (req: IncomingMessage, res: ServerResponse) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: first\n\n');
    await firstSeen;
    res.write('data: second\n\n');
    res.end();
  });
  const response = await outboundFetch(trustedTarget(`http://127.0.0.1:${server.port}/sse`));
  assert.ok(response.body, 'SSE 响应必须带正文');
  const reader = response.body.getReader();
  try {
    const first = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('首块超时')), 2000)),
    ]);
    assert.ok(!first.done, '首块必须已读出');
    assert.match(Buffer.from(first.value).toString('utf8'), /first/);
    releaseServer();
    let rest = '';
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      rest += Buffer.from(chunk.value).toString('utf8');
    }
    assert.match(rest, /second/);
  } finally {
    await reader.cancel().catch(() => {});
    await server.close();
  }
});

test('AC-05/06 客户端中止：上游连接关闭且无未处理拒绝', async (t: TestContext) => {
  const unhandled: unknown[] = [];
  const onUnhandled = (err: unknown) => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  let upstreamClosed: () => void;
  const closed = new Promise<void>((resolve) => {
    upstreamClosed = resolve;
  });
  const server = await startHttpServer((req: IncomingMessage, res: ServerResponse) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: first\n\n');
    res.on('close', upstreamClosed);
  });
  t.after(() => {
    process.removeListener('unhandledRejection', onUnhandled);
  });
  const controller = new AbortController();
  try {
    const response = await outboundFetch(trustedTarget(`http://127.0.0.1:${server.port}/sse`), {
      signal: controller.signal,
    });
    assert.ok(response.body, 'SSE 响应必须带正文');
    const reader = response.body.getReader();
    const first = await reader.read();
    assert.ok(!first.done, '首块必须已读出');
    assert.match(Buffer.from(first.value).toString('utf8'), /first/);
    controller.abort();
    await reader.read().catch((): null => null);
    await Promise.race([
      closed,
      new Promise((_, reject) => setTimeout(() => reject(new Error('上游未关闭')), 1500)),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(unhandled, []);
  } finally {
    await server.close();
  }
});

test('FormData：Node 内置 FormData 按 multipart 转发到上游（ASR 兼容）', async () => {
  const server = await startHttpServer((req: IncomingMessage, res: ServerResponse) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ length: req.headers['content-length'] || '' }));
  });
  const form = new FormData();
  form.append('model', 'asr-model');
  form.append('file', new Blob([Buffer.from('wav-bytes')], { type: 'audio/wav' }), 'a.wav');
  try {
    const response = await outboundFetch(trustedTarget(`http://127.0.0.1:${server.port}/asr`), {
      method: 'POST',
      body: form,
    });
    assert.equal(response.status, 200);
    const hit = server.hits?.[0];
    assert.ok(hit, 'ASR mock 必须收到请求');
    assert.match(String(hit.headers['content-type'] ?? ''), /^multipart\/form-data; boundary=/i);
    assert.match(hit.body ?? '', /name="model"\r\n\r\nasr-model/);
    assert.match(hit.body ?? '', /name="file"; filename="a.wav"/);
    assert.ok((hit.body ?? '').includes('wav-bytes'));
  } finally {
    await server.close();
  }
});

test('AC-06 超时/中止映射与连接拒绝：不悬挂、错误类别可识别', async () => {
  const hanging = await startHttpServer(() => {});
  const timeoutError = await outboundFetch(trustedTarget(`http://127.0.0.1:${hanging.port}/`), {
    signal: AbortSignal.timeout(80),
  }).then(
    (): null => null,
    (err: FetchFailure) => err,
  );
  assert.ok(timeoutError, '挂起上游必须超时');
  assert.ok(timeoutError.name, '超时错误必须带 name');
  assert.ok(['TimeoutError', 'AbortError'].includes(timeoutError.name), timeoutError.name);

  const controller = new AbortController();
  setTimeout(() => controller.abort(), 30);
  const abortError = await outboundFetch(trustedTarget(`http://127.0.0.1:${hanging.port}/`), {
    signal: controller.signal,
  }).then(
    (): null => null,
    (err: FetchFailure) => err,
  );
  assert.equal(abortError?.name, 'AbortError');

  const closed = await startHttpServer((req: IncomingMessage, res: ServerResponse) =>
    res.end('closed'),
  );
  const refusedPort = closed.port;
  await closed.close();
  const refused = await outboundFetch(trustedTarget(`http://127.0.0.1:${refusedPort}/`), {
    signal: AbortSignal.timeout(2000),
  }).then(
    (): null => null,
    (err: FetchFailure) => err,
  );
  assert.ok(refused, '连接拒绝必须失败');
  assert.equal(refused.cause?.code, 'ECONNREFUSED');
  await hanging.close();
});

test('AC-06 无悬挂句柄：一次超时请求后子进程自然退出', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-outbound-child-'));
  // 子进程不经 dist loader：显式 import 构建产物，与 npm test 的唯一测试路径一致。
  const moduleUrl = pathToFileURL(
    path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../dist/src/infra/outbound-http.js',
    ),
  ).href;
  const script = path.join(dir, 'run.mjs');
  fs.writeFileSync(
    script,
    [
      "import http from 'node:http';",
      `import { outboundFetch, trustedTarget } from ${JSON.stringify(moduleUrl)};`,
      'const server = http.createServer(() => {});',
      "await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));",
      'const url = `http://127.0.0.1:${server.address().port}/`;',
      'await outboundFetch(trustedTarget(url), { signal: AbortSignal.timeout(80) }).catch(() => null);',
      'server.close();',
      "console.log('done');",
    ].join('\n'),
  );
  try {
    const output = execFileSync(process.execPath, [script], {
      timeout: 5000,
      encoding: 'utf8',
    });
    assert.match(output, /done/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AC-07 代理环境变量被忽略：直连成功、代理服务零连接', async () => {
  const proxyHits: string[] = [];
  const proxy = await startHttpServer((req: IncomingMessage, res: ServerResponse) => {
    proxyHits.push(req.url ?? '');
    res.end('proxied');
  });
  const target = await startHttpServer((req: IncomingMessage, res: ServerResponse) =>
    res.end('direct'),
  );
  const saved: Record<string, string | undefined> = {};
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY']) {
    saved[key] = process.env[key];
    process.env[key] = `http://127.0.0.1:${proxy.port}`;
  }
  try {
    const response = await outboundFetch(trustedTarget(`http://127.0.0.1:${target.port}/`));
    assert.equal(await response.text(), 'direct');
    assert.deepEqual(proxyHits, []);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await closeAll(proxy, target);
  }
});

test('AC-07/08 fake-IP：域名解析结果放行，字面量仍拒绝，混合私网整体拒绝', async () => {
  const fakeV4 = makeLookup({ 'fake.example.test': [{ address: '198.18.0.5', family: 4 }] });
  const allowed = await resolveSafeTarget('http://fake.example.test/x', { lookup: fakeV4.lookup });
  assert.deepEqual(
    safeTargetOf(allowed).addresses?.map((item) => item.address),
    ['198.18.0.5'],
  );

  const fakeV6 = makeLookup({
    'fake6.example.test': [{ address: 'fdfe:dcba:9876::1', family: 6 }],
  });
  const allowedV6 = await resolveSafeTarget('http://fake6.example.test/x', {
    lookup: fakeV6.lookup,
  });
  assert.deepEqual(
    safeTargetOf(allowedV6).addresses?.map((item) => item.address),
    ['fdfe:dcba:9876::1'],
  );

  await assert.rejects(
    () => resolveSafeTarget('http://198.18.0.5/x'),
    /指向内网/,
    '字面量 fake-IP 仍拒绝',
  );
  const mixed = makeLookup({
    'mixed.example.test': [
      { address: '198.18.0.5', family: 4 },
      { address: '127.0.0.2', family: 4 },
    ],
  });
  await assert.rejects(
    () => resolveSafeTarget('http://mixed.example.test/x', { lookup: mixed.lookup }),
    /指向内网/,
    '任一私网即整体拒绝',
  );
});

test('AC-08 表驱动：各私网/元数据段默认拒绝，allowPrivate 放行', async () => {
  const ten = ['10', '1', '2', '3'].join('.');
  const rfc172 = ['172', '16', '0', '1'].join('.');
  const rfc192 = ['192', '168', '0', '1'].join('.');
  const cgnat = ['100', '64', '0', '1'].join('.');
  const literalCases = [
    `http://${ten}/`,
    `http://${rfc172}/`,
    `http://${rfc192}/`,
    `http://${cgnat}/`,
    'http://169.254.169.254/latest/meta-data/',
    'http://100.100.100.200/latest/meta-data/',
    'http://[::1]/',
    'http://[fd00:ec2::254]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:169.254.169.254]/',
  ];
  for (const value of literalCases) {
    await assert.rejects(() => resolveSafeTarget(value), /指向内网|指向本地网络/, value);
  }
  const lookupCases = [
    { address: ten, family: 4 },
    { address: rfc172, family: 4 },
    { address: rfc192, family: 4 },
    { address: cgnat, family: 4 },
    { address: '::1', family: 6 },
    { address: 'fd00:ec2::254', family: 6 },
    { address: '::ffff:169.254.169.254', family: 6 },
  ];
  for (const item of lookupCases) {
    await assert.rejects(
      () => resolveSafeTarget('http://matrix.example.test/x', { lookup: async () => [item] }),
      /指向内网/,
      item.address,
    );
  }
  const allowed = await resolveSafeTarget(`http://${ten}/`, { allowPrivate: true });
  assert.equal(safeTargetOf(allowed).allowPrivate, true);
  assert.equal(safeTargetOf(allowed).addresses, null);
});

test('AC-08/13 私网拒绝与错误文案：只含用户输入 host，不含解析 IP', async () => {
  const cases: Array<[() => Promise<URL>, RegExp]> = [
    [async () => resolveSafeTarget('not-a-url'), /来源 URL 不合法/],
    [async () => resolveSafeTarget('ftp://example.test/x'), /只支持 http\/https/],
    [async () => resolveSafeTarget('http://user:pass@example.test/x'), /不能包含账号密码/],
    [async () => resolveSafeTarget('http://localhost/x'), /指向本地网络/],
    [
      async () =>
        resolveSafeTarget('http://private.example.test/x', {
          lookup: async () => [{ address: '169.254.169.254', family: 4 }],
        }),
      /源地址 private\.example\.test 指向内网/,
    ],
    [
      async () =>
        resolveSafeTarget('http://broken.example.test/x', {
          lookup: async () => {
            throw Object.assign(new Error('dns down'), { code: 'EAI_AGAIN' });
          },
        }),
      /无法解析源域名 broken\.example\.test/,
    ],
    [
      async () => resolveSafeTarget('http://empty.example.test/x', { lookup: async () => [] }),
      /无法解析源域名 empty\.example\.test/,
    ],
  ];
  for (const [run, pattern] of cases) {
    await assert.rejects(run, pattern);
  }
  let message = '';
  try {
    await resolveSafeTarget('http://private.example.test/x', {
      lookup: async () => [{ address: '127.0.0.2', family: 4 }],
    });
  } catch (err) {
    // 边界：catch 变量是 unknown，只读取异常对象 message。
    message = String((err as { message?: unknown }).message);
  }
  assert.ok(message.includes('private.example.test'));
  assert.equal(message.includes('127.0.0.2'), false, '错误文案不得包含解析 IP');
});

test('AC-01 严格目标缺少解析结果时 fail closed，不回退系统解析', async () => {
  const target = new URL('http://missing.example.test/');
  const { attachSafeTarget } = await import('../src/shared/safe-target.js');
  attachSafeTarget(target, { allowPrivate: false, addresses: null });
  await assert.rejects(() => outboundFetch(target), /缺少安全解析结果/);
});

test('AC-01 公网地址不可达：返回网络错误，不回退到后解析的私网地址', async () => {
  const privateMock = await startHttpServer((req: IncomingMessage, res: ServerResponse) =>
    res.end('private'),
  );
  const lookup = makeLookup({
    'unreachable.example.test': [
      [{ address: SENTINEL_PUBLIC, family: 4 }],
      [{ address: '127.0.0.1', family: 4 }],
    ],
  });
  // 把「已校验的公网地址」改写到未监听的 127.0.0.2 制造连接失败；
  // 若实现二次解析到 127.0.0.1，则会命中下面监听的 mock。
  const recorder = withConnectRecorder({
    mapAddress: (address: string) => (address === SENTINEL_PUBLIC ? '127.0.0.2' : address),
  });
  try {
    const target = await resolveSafeTarget(`http://unreachable.example.test:${privateMock.port}/`, {
      lookup: lookup.lookup,
    });
    const error = await outboundFetch(target, { signal: AbortSignal.timeout(300) }).then(
      (): null => null,
      (err: FetchFailure) => err,
    );
    assert.ok(error, '不可达目标必须失败');
    assert.equal(lookup.calls.length, 1);
    assert.deepEqual(recorder.records[0].addresses, [SENTINEL_PUBLIC]);
    assert.equal(privateMock.hits?.length ?? 0, 0, '不得回退连接私网 mock');
  } finally {
    recorder.restore();
    await privateMock.close();
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
});

test('AC-04/07 受信目标单次解析并绑定（localhost 回环）', async () => {
  const server = await startHttpServer((req: IncomingMessage, res: ServerResponse) =>
    res.end('loopback'),
  );
  try {
    const response = await outboundFetch(trustedTarget(`http://localhost:${server.port}/`), {
      signal: AbortSignal.timeout(3000),
    });
    assert.equal(await response.text(), 'loopback');
    assert.equal(server.hits?.length ?? 0, 1);
  } finally {
    await server.close();
  }
});
