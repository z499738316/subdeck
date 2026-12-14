/*
 * 统一出站传输路径级测试（AC-01/02/05/09 + I1 生产默认装配）：
 * 真实模块入口 + 真实校验器 + 默认出站传输；只注入 DNS 计划与连接记录器，
 * 目标全部是本地回环/本地 mock，不访问真实外网。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { fetchAiUpstream } from '../src/modules/ai-gateway/internal/upstream-fetch.js';
import { outboundFetch } from '../src/infra/outbound-http.js';
import { createToolIo } from '../src/modules/ai-tools/io.js';
import { createSafeUrl } from '../src/modules/b3c/safe-url.js';
import { seedBookSourceResource, bookSource } from './helpers/b3c-seed.ts';
import { closeB3c, createB3cApp, json } from './helpers/b3c-app.ts';
import { fetchUpstream } from '../src/modules/b5b/mcp/upstream/upstream-http.js';
import { MCP_PROTOCOL_VERSION } from '../src/modules/b5b/mcp/upstream/constants.js';
import { deliverOnceWithDeps } from '../src/modules/notifications/delivery/deliver.js';
import { clampText } from '../src/modules/b3b/text.js';
import { fetchHolidayDocument } from '../src/modules/holidays/fetch/document.js';
import {
  HOLIDAY_BACKUP_HOST,
  HOLIDAY_BACKUP_SOURCE,
  HOLIDAY_MAX_REDIRECTS,
  HOLIDAY_PRIMARY_HOSTS,
  HOLIDAY_PRIMARY_SOURCE,
  HOLIDAY_UA,
} from '../src/modules/holidays/constants.js';
import { fetchRemoteText } from '../src/modules/tvbox/core/index.js';
import type { FetchedHolidayDocument } from '../src/modules/holidays/parse/index.js';
import {
  createTestCert,
  makeLookup,
  opensslAvailable,
  startHttpServer,
  startHttpsServer,
  withConnectRecorder,
  withTlsCa,
} from './helpers/outbound-testkit.ts';

const SENTINEL = '93.184.216.34';
const HAS_OPENSSL = opensslAvailable();
const mapSentinel = (address: string) => (address === SENTINEL ? '127.0.0.1' : address);

type Req = IncomingMessage;
type Res = ServerResponse;
type ServerHandle = Awaited<ReturnType<typeof startHttpServer>>;
type HttpHandler = (req: Req, res: Res) => unknown;
type FetchFailure = { name?: string; message?: string; status?: number; code?: string };
type RemoteFetchOptions = { lookup?: unknown; headers?: Record<string, string> };
type AiUpstream = (options: {
  ai: { baseUrl: string; protocol: string; auth: string };
  apiKey: string;
  body: { model: string };
  stream: boolean;
  signal?: AbortSignal;
}) => Promise<unknown>;

async function withServer(handler: HttpHandler, run: (server: ServerHandle) => Promise<unknown>) {
  const server = await startHttpServer(handler);
  try {
    return await run(server);
  } finally {
    await server.close();
  }
}

test('AC-01/09 TVBox 路径：默认传输只用校验地址（HTTP + HTTPS）', async (t) => {
  const privateMock = await startHttpServer((req: Req, res: Res) => res.end('private'));
  const publicMock = await startHttpServer((req: Req, res: Res) => res.end('tvbox-ok'));
  const lookup = makeLookup({
    'tvbox.example.test': [
      [{ address: SENTINEL, family: 4 }],
      [{ address: '127.0.0.1', family: 4 }],
    ],
  });
  const recorder = withConnectRecorder({ mapAddress: mapSentinel });
  try {
    const result = await fetchRemoteText(`http://tvbox.example.test:${publicMock.port}/a`, {
      lookup: lookup.lookup,
    } as RemoteFetchOptions);
    assert.equal(result.text, 'tvbox-ok');
    assert.equal(lookup.calls.length, 1);
    assert.deepEqual(
      recorder.records.map((item) => item.addresses),
      [[SENTINEL]],
    );
    assert.equal(privateMock.hits?.length ?? 0, 0);
  } finally {
    recorder.restore();
    await publicMock.close();
    await privateMock.close();
  }

  if (!HAS_OPENSSL) {
    t.diagnostic('openssl 不可用，跳过 TVBox HTTPS 用例');
    return;
  }
  const pems = createTestCert('DNS:tvbox.example.test');
  const tlsServer = await startHttpsServer(pems, (req: Req, res: Res) => res.end('tvbox-tls'));
  const privateTls = await startHttpServer((req: Req, res: Res) => res.end('private'));
  const tlsLookup = makeLookup({
    'tvbox.example.test': [{ address: SENTINEL, family: 4 }],
  });
  const tlsRecorder = withConnectRecorder({ mapAddress: mapSentinel });
  const ca = withTlsCa(pems.cert);
  try {
    const result = await fetchRemoteText(`https://tvbox.example.test:${tlsServer.port}/b`, {
      lookup: tlsLookup.lookup,
    } as RemoteFetchOptions);
    assert.equal(result.text, 'tvbox-tls');
    assert.deepEqual(tlsServer.sni, ['tvbox.example.test']);
    const tlsHit = tlsServer.hits?.[0];
    assert.ok(tlsHit, 'TLS 服务必须收到请求');
    assert.equal(tlsHit.headers.host, `tvbox.example.test:${tlsServer.port}`);
    assert.equal(tlsLookup.calls.length, 1);
    assert.deepEqual(tlsRecorder.records[0].addresses, [SENTINEL]);
    assert.equal(privateTls.hits?.length ?? 0, 0);
  } finally {
    ca.restore();
    tlsRecorder.restore();
    await tlsServer.close();
    await privateTls.close();
    pems.cleanup();
  }
});

test('AC-01/09 AI 工具抓取路径：默认传输固定校验地址', async () => {
  const privateMock = await startHttpServer((req: Req, res: Res) => res.end('private'));
  const server = await startHttpServer((req: Req, res: Res) => res.end('tool-body'));
  const lookup = makeLookup({
    'tool.example.test': [
      [{ address: SENTINEL, family: 4 }],
      [{ address: '127.0.0.1', family: 4 }],
    ],
  });
  const recorder = withConnectRecorder({ mapAddress: mapSentinel });
  try {
    const io = createToolIo({ assertSafeUrl: createSafeUrl({ lookup: lookup.lookup }) });
    const result = await io.fetchRemoteText(`http://tool.example.test:${server.port}/x`);
    assert.equal(result.text, 'tool-body');
    assert.equal(lookup.calls.length, 1);
    assert.deepEqual(recorder.records[0].addresses, [SENTINEL]);
    assert.equal(privateMock.hits?.length ?? 0, 0);
  } finally {
    recorder.restore();
    await server.close();
    await privateMock.close();
  }
});

test('AC-02/09 MCP 路径：每跳独立校验并固定；私网跳发出前拒绝', async () => {
  const privateMock = await startHttpServer((req: Req, res: Res) => res.end('private'));
  const server = await startHttpServer((req: Req, res: Res) => {
    res.writeHead(302, { location: `http://127.0.0.1:${privateMock.port}/secret` });
    res.end();
  });
  const lookup = makeLookup({
    'mcp.example.test': [[{ address: SENTINEL, family: 4 }], [{ address: '127.0.0.1', family: 4 }]],
  });
  const recorder = withConnectRecorder({ mapAddress: mapSentinel });
  try {
    const deps = {
      MCP_PROTOCOL_VERSION,
      MCP_UPSTREAM_BODY_LIMIT: 4 * 1024 * 1024,
      MCP_SERVER_VERSION: '0.0.0-test',
      // 边界：UpstreamDeps 的 fetch seam 形参为 unknown，运行期转交同一 outboundFetch。
      fetchImpl: (url: unknown, init?: unknown) =>
        outboundFetch(url, init as Parameters<typeof outboundFetch>[1]),
      dnsLookup: lookup.lookup,
    };
    const error = await fetchUpstream(deps, `http://mcp.example.test:${server.port}/start`, {
      allowPrivate: false,
      method: 'POST',
      headers: {},
      body: '{}',
    }).then(
      (): null => null,
      (err: FetchFailure) => err,
    );
    assert.equal(error?.code, 'upstream_unavailable');
    assert.equal(privateMock.hits?.length ?? 0, 0, '私网跳零请求');
    assert.equal(lookup.calls.length, 1);
    assert.deepEqual(recorder.records[0].addresses, [SENTINEL]);
  } finally {
    recorder.restore();
    await server.close();
    await privateMock.close();
  }
});

test('AC-02/09 AI 网关路径：默认传输 3xx 拒绝，Key 不发往第二目标', async () => {
  const second = await startHttpServer((req: Req, res: Res) => res.end('second'));
  const first = await startHttpServer((req: Req, res: Res) => {
    res.writeHead(302, { location: `http://127.0.0.1:${second.port}/next` });
    res.end();
  });
  try {
    const error = await (fetchAiUpstream as AiUpstream)({
      ai: { baseUrl: `http://127.0.0.1:${first.port}`, protocol: 'openai', auth: 'none' },
      apiKey: 'sk-should-not-leak',
      body: { model: 'm' },
      stream: false,
    }).then(
      (): null => null,
      (err: FetchFailure) => err,
    );
    assert.equal(error?.status, 502);
    assert.match(String(error?.message), /重定向/);
    assert.equal(second.hits?.length ?? 0, 0, '第二个目标零请求');
  } finally {
    await first.close();
    await second.close();
  }
});

test('AC-09 通知投递路径：默认出站交付到本机 Webhook', async () => {
  await withServer(
    (req: Req, res: Res) => res.end('{}'),
    async (server) => {
      const result = await deliverOnceWithDeps(
        { clampText },
        {
          channel: { type: 'webhook', config: { url: `http://127.0.0.1:${server.port}/hook` } },
          payload: { eventType: 'test', objectName: 'o', title: 't', message: 'm' },
        },
      );
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(server.hits?.length ?? 0, 1);
    },
  );
});

test('AC-01/09 节假日路径：注入校验器 + 默认传输只连校验地址', async (t) => {
  if (!HAS_OPENSSL) {
    t.diagnostic('openssl 不可用，跳过节假日路径用例');
    return;
  }
  const lookup = makeLookup({
    [HOLIDAY_PRIMARY_HOSTS[0]]: [{ address: '198.18.0.5', family: 4 }],
  });
  const recorder = withConnectRecorder({ mapAddress: () => '127.0.0.2' });
  const deps = {
    HOLIDAY_PRIMARY_SOURCE,
    HOLIDAY_BACKUP_SOURCE,
    HOLIDAY_PRIMARY_HOSTS,
    HOLIDAY_BACKUP_HOST,
    HOLIDAY_MAX_BYTES: 1024,
    HOLIDAY_MAX_REDIRECTS,
    HOLIDAY_FETCH_TIMEOUT_MS: 300,
    HOLIDAY_UA,
    truncateText: (value: unknown, max = 200) => String(value ?? '').slice(0, max),
    assertSafeUrl: createSafeUrl({ lookup: lookup.lookup }),
    validateFetchedDocument: (): FetchedHolidayDocument => ({
      notPublished: false,
      records: [],
      papers: [],
    }),
  };
  try {
    const result = await fetchHolidayDocument(
      HOLIDAY_PRIMARY_SOURCE,
      `https://${HOLIDAY_PRIMARY_HOSTS[0]}/2026.json`,
      2026,
      { deadline: Date.now() + 1000, cacheRow: null },
      deps,
    );
    assert.equal(result.ok, false, '映射到未监听的 127.0.0.2:443 应失败');
    assert.equal(lookup.calls.length, 1);
    assert.deepEqual(recorder.records[0].addresses, ['198.18.0.5']);
  } finally {
    recorder.restore();
  }
});

test('I1 生产默认装配：buildApp 不传 fetchImpl，书源体检仍固定校验地址', async (t) => {
  const privateMock = await startHttpServer((req: Req, res: Res) => res.end('private'));
  const publicMock = await startHttpServer((req: Req, res: Res) => res.end('ok'));
  const lookup = makeLookup({
    'app-default.example.test': [
      [{ address: SENTINEL, family: 4 }],
      [{ address: '127.0.0.1', family: 4 }],
    ],
  });
  const recorder = withConnectRecorder({ mapAddress: mapSentinel });
  const ctx = await createB3cApp({ dnsLookup: lookup.lookup });
  t.after(() => closeB3c(ctx));
  try {
    seedBookSourceResource(ctx.db, {
      name: '默认装配集合',
      sources: [
        bookSource('默认装配源', `http://app-default.example.test:${publicMock.port}/book`),
      ],
    });
    const list = json(await ctx.request('GET', '/api/v1/book-source-checks'));
    const hash = list.data[0].hash;
    const res = await ctx.request('POST', `/api/v1/book-source-checks/${hash}/actions/check`);
    assert.equal(res.statusCode, 200, res.payload);
    const check = json(res).data.check;
    assert.ok(['pass', 'suspect', 'unknown'].includes(check.status), check.status);
    assert.equal(check.httpStatusL1, 200, '首跳必须到达本地 mock');
    assert.equal(lookup.calls.length, 1, '每跳只解析一次');
    assert.deepEqual(
      recorder.records.map((item) => item.addresses),
      [[SENTINEL]],
    );
    assert.equal(privateMock.hits?.length ?? 0, 0, '生产默认装配不得回退私网');
  } finally {
    recorder.restore();
    await publicMock.close();
    await privateMock.close();
  }
});
