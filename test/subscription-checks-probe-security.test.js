import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checks,
  EMPTY_USERINFO,
  PUBLIC_URL,
  observableResponse,
  resetWorld,
  response,
  restoreWorld,
  setDns,
  withDateNow,
  world,
} from './helpers/s421-subscription-world.js';

const { classifyProbeError, parseSubscriptionUserInfo, probeSubscriptionUrl } = checks;
test.after(restoreWorld);
test.beforeEach(resetWorld);

test('U01-U05 userinfo 缺失、分隔符、非法整数、到期和重复字段保持原语义', () => {
  for (const raw of [undefined, null, '', '   ']) {
    assert.deepEqual(parseSubscriptionUserInfo(raw), EMPTY_USERINFO);
    assert.deepEqual(Object.keys(parseSubscriptionUserInfo(raw)), Object.keys(EMPTY_USERINFO));
  }
  assert.deepEqual(parseSubscriptionUserInfo(' UPLOAD=1,download=2; TOTAL=3; expire=1893456000 '), {
    upload: 1,
    download: 2,
    total: 3,
    expire: 1893456000000,
    userinfoPresent: true,
  });
  const invalidValues = ['', '-1', 'abc', '1.1', '1x', String(Number.MAX_SAFE_INTEGER + 1)];
  for (const field of ['upload', 'download', 'total']) {
    for (const value of invalidValues) {
      const parsed = parseSubscriptionUserInfo(`${field}=${value}`);
      assert.equal(parsed[field], null, `${field} 非法值应保留 null`);
    }
    assert.equal(parseSubscriptionUserInfo(`${field}=0`)[field], 0);
  }
  assert.deepEqual(parseSubscriptionUserInfo('expire=0').expire, 0);
  assert.equal(parseSubscriptionUserInfo('expire=123456789012').expire, 123456789012000);
  assert.equal(parseSubscriptionUserInfo('expire=1234567890123').expire, 1234567890123);
  assert.equal(parseSubscriptionUserInfo('expire=12345678901234').expire, 12345678901234);
  assert.equal(parseSubscriptionUserInfo('expire=-1').expire, null);
  const duplicate = parseSubscriptionUserInfo('ignored;=also;upload=1=2;download=7');
  assert.equal(duplicate.upload, null);
  assert.equal(duplicate.download, 7);
  assert.equal(parseSubscriptionUserInfo('upload=1;upload=7').upload, 7);
  assert.equal(parseSubscriptionUserInfo('=').userinfoPresent, true);
});

const PROBE_CODES = [
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_UNTRUSTED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_TLS_HANDSHAKE_TIMEOUT',
  'ERR_TLS_INVALID_PROTOCOL_VERSION',
  'ERR_TLS_PROTOCOL_VERSION_CONFLICT',
  'ERR_SSL_WRONG_VERSION_NUMBER',
  'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION',
  'ERR_SSL_TLSV1_ALERT_UNKNOWN_CA',
  'ERR_SSL_PACKET_LENGTH_TOO_LONG',
  'EPROTO',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENETDOWN',
  'ENETRESET',
  'EPIPE',
  'EADDRNOTAVAIL',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CLOSED',
  'UND_ERR_ABORTED',
];

test('L01 标签与回退文案保持原样', () => {
  assert.equal(checks.statusLabel('ok'), '正常');
  assert.equal(checks.statusLabel('failed'), '失败');
  assert.equal(checks.statusLabel('unknown'), '未知');
  assert.equal(checks.statusLabel('local'), '本地');
  assert.equal(checks.statusLabel('other'), '未知');
  const labels = {
    dns: 'DNS 解析失败',
    tls: 'TLS 握手失败',
    connect: '连接失败',
    timeout: '连接超时',
    http_4xx: 'HTTP 4xx',
    http_5xx: 'HTTP 5xx',
    redirects: '重定向次数过多',
    too_large: '响应过大',
    blocked_private: '已被安全策略阻止（内网/本机）',
    invalid_url: '订阅地址无效',
    engine_unavailable: '订阅引擎未就绪',
    incomplete: '未完成',
    secret_unavailable: '配置不可用',
  };
  for (const [kind, label] of Object.entries(labels))
    assert.equal(checks.errorKindLabel(kind), label);
  assert.equal(checks.errorKindLabel('other'), '');
});

test('C01 完整有序错误码白名单', () => {
  assert.deepEqual([...checks.PROBE_ERROR_CODES], PROBE_CODES);
});

test('P01/P02 只取首地址；默认、自定义、CRLF 和长度 UA 仅进入 user-agent', async () => {
  const observed = [];
  world.probeHandler = async (url, options) => {
    observed.push({ url, options });
    return response();
  };
  const result = await probeSubscriptionUrl(` \n ${PUBLIC_URL} \r\n http://1.1.1.1/unused `, {
    ua: '  custom\r\nagent  ',
  });
  assert.equal(result.status, 'ok');
  assert.equal(observed.length, 1);
  assert.equal(observed[0].url, PUBLIC_URL);
  assert.deepEqual(observed[0].options.headers, { 'user-agent': 'custom agent' });
  assert.equal(observed[0].options.method, 'GET');
  assert.equal(observed[0].options.redirect, 'manual');
  assert.equal(observed[0].options.body, undefined);
  assert.ok(observed[0].options.signal instanceof AbortSignal);

  await probeSubscriptionUrl(PUBLIC_URL);
  assert.deepEqual(world.fetchLog.at(-1).options.headers, {
    'user-agent': checks.DEFAULT_SUBSCRIPTION_UA,
  });
  const longUa = ` ${'a'.repeat(513)} `;
  await probeSubscriptionUrl(PUBLIC_URL, { ua: `\t${longUa}\n` });
  assert.deepEqual(Object.keys(world.fetchLog.at(-1).options.headers), ['user-agent']);
  assert.equal(world.fetchLog.at(-1).options.headers['user-agent'], 'a'.repeat(512));
  const empty = await probeSubscriptionUrl(' \r\n ');
  assert.deepEqual(empty, {
    status: 'failed',
    kind: 'invalid_url',
    errorCode: '',
    httpStatus: 0,
    ttfbMs: 0,
    host: '',
    contentType: '',
    userinfo: EMPTY_USERINFO,
    redirects: 0,
  });
});

test('P03 初始私网、本机、特殊地址、协议、畸形和 userinfo 均在 fetch 前拒绝', async () => {
  const cases = [
    ['http://127.0.0.1/a', 'blocked_private'],
    ['http://localhost/a', 'blocked_private'],
    ['http://10.0.0.1/a', 'blocked_private'],
    ['http://172.16.0.1/a', 'blocked_private'],
    ['http://192.168.1.1/a', 'blocked_private'],
    ['http://169.254.169.254/a', 'blocked_private'],
    ['http://100.64.0.1/a', 'blocked_private'],
    ['http://[::1]/a', 'blocked_private'],
    ['http://[fd00::1]/a', 'blocked_private'],
    ['http://service.internal/a', 'blocked_private'],
    ['ftp://8.8.8.8/a', 'invalid_url'],
    ['not a url', 'invalid_url'],
    ['http://user:password@8.8.8.8/a', 'invalid_url'],
  ];
  for (const [url, kind] of cases) {
    const result = await probeSubscriptionUrl(url);
    assert.equal(result.status, 'failed');
    assert.equal(result.kind, kind);
    assert.equal(result.httpStatus, 0);
    assert.equal(result.ttfbMs, 0);
    assert.equal(result.redirects, 0);
    assert.deepEqual(result.userinfo, EMPTY_USERINFO);
  }
  assert.equal(world.fetchLog.length, 0);
  assert.equal(world.dnsLog.length, 0);
});

test('P04/P05 域名 DNS 公网/私网/错误/空结果，测试放行不放宽协议和 userinfo', async () => {
  for (const [addresses, kind] of [
    ['10.0.0.1', 'blocked_private'],
    ['throw', 'dns'],
    [[], 'dns'],
    ['93.184.216.34', 'ok'],
  ]) {
    setDns('s421-dns.example.test', addresses);
    const result = await probeSubscriptionUrl('http://s421-dns.example.test/a');
    assert.equal(result.kind, kind === 'ok' ? '' : kind);
  }
  assert.equal(world.fetchLog.length, 1);
  assert.equal(world.dnsLog.length, 4);
  assert.deepEqual(world.dnsLog[0].options, { all: true, verbatim: true });

  const allowed = await probeSubscriptionUrl('http://127.0.0.1/s421-stub', { allowPrivate: true });
  assert.equal(allowed.status, 'ok');
  assert.equal(world.dnsLog.length, 4);
  for (const url of ['ftp://127.0.0.1/a', 'http://user:password@127.0.0.1/a']) {
    const result = await probeSubscriptionUrl(url, { allowPrivate: true });
    assert.equal(result.kind, 'invalid_url');
  }
  assert.equal(world.fetchLog.length, 2);
});

test('P06 每种重定向状态、相对/绝对 Location 均 manual GET 且每跳复检', async () => {
  for (const [index, status] of [301, 302, 303, 307, 308].entries()) {
    resetWorld();
    const location = index % 2 ? 'http://1.1.1.1/final' : '/relative';
    world.probeHandler = async (url, options, count) =>
      response({ status, headers: count === 1 ? { location } : {} });
    const result = await probeSubscriptionUrl(PUBLIC_URL);
    assert.equal(result.redirects, 1);
    assert.equal(result.httpStatus, status);
    assert.equal(result.kind, 'redirects');
    assert.equal(world.fetchLog.length, 2);
    for (const call of world.fetchLog) {
      assert.equal(call.options.method, 'GET');
      assert.equal(call.options.redirect, 'manual');
      assert.deepEqual(call.options.headers, { 'user-agent': checks.DEFAULT_SUBSCRIPTION_UA });
    }
  }
  setDns('s421-redirect.example.test', '10.0.0.1');
  const dnsBefore = world.dnsLog.length;
  const fetchBefore = world.fetchLog.length;
  world.probeHandler = async () =>
    response({
      status: 302,
      headers: { location: 'http://s421-redirect.example.test/target' },
    });
  const blocked = await probeSubscriptionUrl(PUBLIC_URL);
  assert.equal(blocked.kind, 'blocked_private');
  assert.equal(world.dnsLog.length - dnsBefore, 2);
  assert.equal(world.fetchLog.length - fetchBefore, 1);
});

test('P07 允许 5 跳后成功，第 6 个重定向响应保留状态且绝不发第 7 请求', async () => {
  world.probeHandler = async (url, options, count) =>
    count <= 5
      ? response({ status: 301, headers: { location: `/hop-${count}` } })
      : response({ headers: { 'subscription-userinfo': 'total=1' } });
  const success = await probeSubscriptionUrl(PUBLIC_URL);
  assert.equal(success.status, 'ok');
  assert.equal(success.redirects, 5);
  assert.equal(world.fetchLog.length, 6);
  world.fetchLog = [];
  world.probeHandler = async (url, options, count) =>
    response({
      status: 308,
      headers: { location: `/hop-${count}` },
    });
  const failed = await probeSubscriptionUrl(PUBLIC_URL);
  assert.equal(failed.kind, 'redirects');
  assert.equal(failed.httpStatus, 308);
  assert.equal(failed.redirects, 5);
  assert.equal(world.fetchLog.length, 6);
});

test('P08/P10 重定向异常先 cancel，再校验 Location；cancel 拒绝被隔离', async () => {
  for (const [location, kind] of [
    [null, 'redirects'],
    ['http://[bad', 'invalid_url'],
    ['http://user:password@1.1.1.1/a', 'invalid_url'],
    ['ftp://1.1.1.1/a', 'invalid_url'],
    ['http://127.0.0.1/a', 'blocked_private'],
  ]) {
    resetWorld();
    const observed = observableResponse({
      status: 302,
      headers: location === null ? {} : { location },
      cancel: () => Promise.reject(new Error('s421 synthetic cancel')),
    });
    world.probeHandler = async () => observed.response;
    const result = await probeSubscriptionUrl(PUBLIC_URL);
    assert.equal(result.kind, kind);
    assert.equal(result.httpStatus, 302);
    assert.equal(result.redirects, 0);
    assert.equal(result.host, '8.8.8.8');
    assert.equal(result.contentType, 'application/yaml');
    assert.deepEqual(
      world.events.map((entry) => entry.kind).filter((kind) => kind !== 'dns'),
      ['fetch', 'cancel'],
    );
    assert.equal(observed.wasRead(), false);
  }
});

test('P09/P10 最终 2xx/非 2xx、userinfo、content-type 和正文取消矩阵', async () => {
  for (const status of [200, 204, 206, 299, 300, 304, 400, 429, 500, 599]) {
    resetWorld();
    const observed = [204, 304].includes(status)
      ? { response: response({ status }), wasRead: () => false }
      : observableResponse({
          status,
          headers: {
            'content-type': ` ${'x'.repeat(210)} `,
            'subscription-userinfo': 'upload=1;download=2;total=3',
          },
          cancel: () => Promise.reject(new Error('s421 synthetic cancel')),
        });
    world.probeHandler = async () => observed.response;
    const result = await probeSubscriptionUrl(PUBLIC_URL);
    const ok = status >= 200 && status < 300;
    assert.equal(result.status, ok ? 'ok' : 'failed');
    assert.equal(result.kind, ok ? '' : status >= 500 ? 'http_5xx' : 'http_4xx');
    assert.equal(result.httpStatus, status);
    assert.equal(
      result.contentType,
      [204, 304].includes(status) ? 'application/yaml' : 'x'.repeat(200),
    );
    assert.deepEqual(
      result.userinfo,
      ok && status !== 204
        ? { upload: 1, download: 2, total: 3, expire: null, userinfoPresent: true }
        : EMPTY_USERINFO,
    );
    assert.deepEqual(
      world.events.map((entry) => entry.kind).filter((kind) => kind !== 'dns'),
      [204, 304].includes(status) ? ['fetch'] : ['fetch', 'cancel'],
    );
    assert.equal(observed.wasRead(), false);
  }
  world.probeHandler = async () => response({ body: null });
  const cancelEventsBefore = world.events.filter((entry) => entry.kind === 'cancel').length;
  await probeSubscriptionUrl(PUBLIC_URL);
  assert.equal(world.events.filter((entry) => entry.kind === 'cancel').length, cancelEventsBefore);
});

test('T01/T03 默认 10s 常量与短超时 abort/TimeoutError 均返回 timeout', async () => {
  assert.equal(checks.__test.RUN_ALL_BUDGET_MS, 90000);
  world.probeHandler = async (url, { signal }) =>
    new Promise((resolve, reject) => {
      const abort = () => reject(Object.assign(new Error('s421 abort'), { name: 'AbortError' }));
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    });
  const timedOut = await probeSubscriptionUrl(PUBLIC_URL, { timeoutMs: 20 });
  assert.deepEqual(timedOut, {
    status: 'failed',
    kind: 'timeout',
    errorCode: '',
    httpStatus: 0,
    ttfbMs: 0,
    host: '8.8.8.8',
    contentType: '',
    userinfo: EMPTY_USERINFO,
    redirects: 0,
  });
  world.probeHandler = async () => {
    throw Object.assign(new Error('s421 timeout'), { name: 'TimeoutError' });
  };
  assert.equal((await probeSubscriptionUrl(PUBLIC_URL)).kind, 'timeout');
});

test('T02 Date-only 时钟证明各跳共用总 deadline，而非重置 10s', async () => {
  await withDateNow(1_000, async () => {
    let currentNow = 1_000;
    Date.now = () => currentNow;
    world.probeHandler = async () => {
      currentNow += 4_000;
      return response({ status: 302, headers: { location: '/next' } });
    };
    const result = await probeSubscriptionUrl(PUBLIC_URL);
    assert.equal(result.kind, 'timeout');
    assert.equal(result.httpStatus, 0);
    assert.equal(result.ttfbMs, 0);
    assert.equal(result.redirects, 3);
    assert.equal(world.fetchLog.length, 3);
  });
});

test('E01-E03 异常名、DNS/TLS/网络优先级、白名单与异常链深度', () => {
  const coded = (code, name = 'Error') =>
    Object.assign(new Error('s421 synthetic'), { code, name });
  assert.deepEqual(classifyProbeError(coded('ENOTFOUND', 'AbortError')), {
    kind: 'timeout',
    errorCode: '',
  });
  assert.deepEqual(classifyProbeError(coded('CERT_HAS_EXPIRED', 'TimeoutError')), {
    kind: 'timeout',
    errorCode: '',
  });
  assert.deepEqual(classifyProbeError(coded('CERT_HAS_EXPIRED', 'Error')), {
    kind: 'tls',
    errorCode: 'CERT_HAS_EXPIRED',
  });
  const chain = coded('UND_ERR_SOCKET');
  chain.cause = coded('ECONNREFUSED');
  assert.deepEqual(classifyProbeError(chain), { kind: 'connect', errorCode: 'ECONNREFUSED' });
  const aggregate = new AggregateError(
    [coded('UND_ERR_CONNECT_TIMEOUT'), coded('ETIMEDOUT')],
    's421',
  );
  assert.deepEqual(classifyProbeError(aggregate), { kind: 'connect', errorCode: 'ETIMEDOUT' });
  for (const [code, kind, stored] of [
    ['ETIMEDOUT', 'connect', 'ETIMEDOUT'],
    ['UND_ERR_CONNECT_TIMEOUT', 'connect', 'UND_ERR_CONNECT_TIMEOUT'],
    ['ERR_CERT_UNKNOWN', 'tls', ''],
    ['ERR_TLS_UNKNOWN', 'tls', ''],
    ['ERR_SSL_UNKNOWN', 'tls', ''],
    ['UNABLE_TO_UNKNOWN', 'tls', ''],
    ['UNKNOWN_SECRET', 'connect', ''],
  ])
    assert.deepEqual(classifyProbeError(coded(code)), { kind, errorCode: stored });
  const self = coded('ENOTFOUND');
  self.cause = self;
  assert.deepEqual(classifyProbeError(self), { kind: 'dns', errorCode: 'ENOTFOUND' });
  let deep = coded('ECONNREFUSED');
  for (let index = 0; index < 7; index += 1)
    deep = Object.assign(new Error('s421'), { cause: deep });
  assert.deepEqual(classifyProbeError(deep), { kind: 'connect', errorCode: '' });
});

test('E04 探测错误不返回异常 message、未知 code、URL 或敏感字段', async () => {
  const syntheticUrl = 'http://8.8.8.8/s421/path?credential=s421-value';
  world.probeHandler = async () => {
    throw Object.assign(new Error(`failed ${syntheticUrl}`), {
      code: 'S421_UNKNOWN',
      cause: { code: 'ALSO_UNKNOWN', message: syntheticUrl },
    });
  };
  const result = await probeSubscriptionUrl(syntheticUrl);
  assert.deepEqual(result, {
    status: 'failed',
    kind: 'connect',
    errorCode: '',
    httpStatus: 0,
    ttfbMs: 0,
    host: '8.8.8.8',
    contentType: '',
    userinfo: EMPTY_USERINFO,
    redirects: 0,
  });
  assert.equal(JSON.stringify(result).includes('s421-value'), false, 'E04 不得泄漏合成敏感值');
  assert.equal(Object.hasOwn(result, 'message'), false);
});
