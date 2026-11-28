import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-checks-test-'));
process.env.DATA_DIR = dataDir;

const { db, setSetting, setSubscriptionEnabled } = await import('../src/db.js');
const {
  DEFAULT_SUBSCRIPTION_UA,
  PROBE_ERROR_CODES,
  __test,
  classifyProbeError,
  evaluateThreshold,
  getRun,
  getSubscriptionCheckDetail,
  getSubscriptionCheckOverview,
  parseSubscriptionUserInfo,
  probeSubscriptionUrl,
  purgeSubscriptionCheckData,
  renameSubscriptionCheckData,
  runAutoTickForTest,
  runSubscriptionCheck,
  startRunAll,
} = await import('../src/subscription-checks.js');
const { setSubStoreApiUrl } = await import('../src/substore.js');

const ENGINE = 'http://engine.test';
setSubStoreApiUrl(ENGINE);

let subscriptions = [];
let probe = async () => responseOk('');
let probeCalls = [];

function engineResponse(data) {
  return new Response(JSON.stringify({ status: 'success', data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function responseOk(body = '', headers = {}) {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'application/yaml', ...headers },
  });
}

function subscription(overrides = {}) {
  return {
    name: 'sub-a',
    displayName: '订阅 A',
    source: 'remote',
    url: 'http://8.8.8.8/sub.yaml',
    ua: '',
    noFlow: false,
    enabled: true,
    ...overrides,
  };
}

const originalFetch = globalThis.fetch;
const fetchStub = async (input, options = {}) => {
  const url = typeof input === 'string' ? input : input?.url;
  if (String(url).startsWith(ENGINE)) {
    return engineResponse(subscriptions);
  }
  probeCalls.push({ url, options });
  return probe(url, options);
};
globalThis.fetch = fetchStub;

test.after(() => {
  globalThis.fetch = originalFetch;
  setSubStoreApiUrl('');
  try {
    db.close();
  } catch {
    /* already closed */
  }
  if (tlsFixture) fs.rmSync(tlsFixture.dir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test.beforeEach(() => {
  db.exec('DELETE FROM subscription_checks');
  db.exec('DELETE FROM notification_channels');
  db.exec('DELETE FROM notification_deliveries');
  db.exec('DELETE FROM notification_event_state');
  setSetting('subscription_check_all_started_at', '');
  setSetting('subscription_check_auto_last_at', '');
  setSetting('subscription_check_auto', '0');
  subscriptions = [];
  probe = async () => responseOk('');
  probeCalls = [];
});

function insertRow({
  name = 'sub-a',
  displayName = '订阅 A',
  trigger = 'manual',
  status = 'ok',
  httpStatus = 200,
  ttfbMs = 100,
  errorKind = '',
  host = '8.8.8.8',
  contentType = 'application/yaml',
  upload = 100,
  download = 200,
  total = 1000,
  expire = null,
  userinfoPresent = true,
  noFlow = false,
  signature = '',
  checkedAt = new Date().toISOString(),
} = {}) {
  db.prepare(
    `INSERT INTO subscription_checks
      (subscription_name, display_name, trigger, status, http_status, ttfb_ms,
       error_kind, host, content_type, upload, download, total, expire,
       userinfo_present, no_flow, config_signature, checked_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    name,
    displayName,
    trigger,
    status,
    httpStatus,
    ttfbMs,
    errorKind,
    host,
    contentType,
    upload,
    download,
    total,
    expire,
    userinfoPresent ? 1 : 0,
    noFlow ? 1 : 0,
    signature,
    checkedAt,
    checkedAt
  );
}

function countRows(name = 'sub-a') {
  return db
    .prepare('SELECT COUNT(*) AS count FROM subscription_checks WHERE subscription_name = ?')
    .get(name).count;
}

/* ------------------------- 本地真实网络 mock ------------------------- */

/*
 * 测试用自签证书在运行时用 openssl 生成到临时目录，避免把私钥/证书提交进仓库。
 * 仅监听 127.0.0.1、有效期 1 天；缺少 openssl 时明确失败，不静默跳过。
 */
let tlsFixture = null;

function loadTlsFixture() {
  if (tlsFixture) return tlsFixture;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-tls-test-'));
  const keyPath = path.join(dir, 'key.pem');
  const certPath = path.join(dir, 'cert.pem');
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        keyPath,
        '-out',
        certPath,
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
        '-addext',
        'subjectAltName=IP:127.0.0.1,DNS:localhost',
      ],
      { stdio: 'pipe' }
    );
    tlsFixture = {
      dir,
      key: fs.readFileSync(keyPath),
      cert: fs.readFileSync(certPath),
    };
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true });
    const detail = error.stderr?.toString().trim() || error.message;
    throw new Error(`需要 openssl 才能生成测试自签证书：${detail}`, { cause: error });
  }
  return tlsFixture;
}

async function closeServer(server) {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
}

async function listenLocal(handler, { tls = false } = {}) {
  const fixture = tls ? loadTlsFixture() : null;
  const server = fixture
    ? https.createServer({ key: fixture.key, cert: fixture.cert }, handler)
    : http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    server,
    port: server.address().port,
    close: () => closeServer(server),
  };
}

/* 真实网络断言期间临时恢复原生 fetch，结束后无条件还原 stub。 */
async function withRealFetch(fn) {
  globalThis.fetch = originalFetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = fetchStub;
  }
}

test('解析 subscription-userinfo：秒/毫秒、0 到期与非法字段', () => {
  const parsed = parseSubscriptionUserInfo(
    'upload=1024; download=2048; total=1048576; expire=1893456000'
  );
  assert.equal(parsed.userinfoPresent, true);
  assert.equal(parsed.upload, 1024);
  assert.equal(parsed.download, 2048);
  assert.equal(parsed.total, 1048576);
  assert.equal(parsed.expire, 1893456000 * 1000);

  const ms = parseSubscriptionUserInfo('expire=1893456000123');
  assert.equal(ms.expire, 1893456000123);

  const noExpiry = parseSubscriptionUserInfo('upload=1, download=2, total=0, expire=0');
  assert.equal(noExpiry.total, 0);
  assert.equal(noExpiry.expire, 0);

  const invalid = parseSubscriptionUserInfo('upload=abc; download=-1; total=; expire=x');
  assert.equal(invalid.upload, null);
  assert.equal(invalid.download, null);
  assert.equal(invalid.total, null);
  assert.equal(invalid.expire, null);
  assert.equal(parseSubscriptionUserInfo('').userinfoPresent, false);
});

test('阈值判定：流量/到期命中，noFlow 与失败不提醒', () => {
  const now = Date.parse('2026-01-01T00:00:00.000Z');
  const check = {
    status: 'ok',
    upload: 90,
    download: 10,
    total: 100,
    expire: now + 3 * 86400_000,
    noFlow: false,
  };
  const result = evaluateThreshold(check, { flowThreshold: 80, expireDays: 7 }, now);
  assert.equal(result.flowHit, true);
  assert.equal(result.expireHit, true);
  assert.equal(result.any, true);
  assert.match(result.reasons.join(' '), /流量已用 100\.0%/);
  assert.match(result.reasons.join(' '), /剩余 3 天/);

  const expired = evaluateThreshold(
    { ...check, expire: now - 86400_000 },
    { flowThreshold: 80, expireDays: 7 },
    now
  );
  assert.match(expired.reasons.join(' '), /已到期/);

  assert.equal(
    evaluateThreshold({ ...check, noFlow: true }, { flowThreshold: 80, expireDays: 7 }, now).any,
    false
  );
  assert.equal(
    evaluateThreshold({ ...check, status: 'failed' }, { flowThreshold: 80, expireDays: 7 }, now)
      .any,
    false
  );
  assert.equal(__test.flowPercent(check), 100);
  assert.equal(__test.usedBytes({ ...check, download: null }), null);
});

test('探测只读取响应头：默认 UA、TTFB、userinfo 与正文取消', async () => {
  let cancelled = false;
  probe = async (url, options) => {
    assert.equal(url, 'http://8.8.8.8/sub.yaml');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers['user-agent'], 'custom-ua');
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('should not be downloaded'));
      },
      cancel() {
        cancelled = true;
      },
    });
    return new Response(stream, {
      status: 206,
      headers: {
        'content-type': 'text/yaml',
        'subscription-userinfo': 'upload=10; download=20; total=100',
      },
    });
  };
  const result = await probeSubscriptionUrl(' http://8.8.8.8/sub.yaml\nhttp://second.local/x ', {
    ua: 'custom-ua',
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.httpStatus, 206);
  assert.equal(result.host, '8.8.8.8');
  assert.equal(result.userinfo.upload, 10);
  assert.equal(result.userinfo.total, 100);
  assert.ok(result.ttfbMs >= 0);
  assert.equal(cancelled, true);
});

test('探测默认使用订阅 UA 并支持逐跳重定向', async () => {
  let calls = 0;
  probe = async (url, options) => {
    calls += 1;
    if (calls === 1) {
      assert.equal(options.headers['user-agent'], DEFAULT_SUBSCRIPTION_UA);
      return new Response('', {
        status: 302,
        headers: { location: 'http://1.1.1.1/final' },
      });
    }
    assert.equal(url, 'http://1.1.1.1/final');
    return responseOk('', { 'subscription-userinfo': 'total=100' });
  };
  const result = await probeSubscriptionUrl('http://8.8.8.8/start');
  assert.equal(result.status, 'ok');
  assert.equal(result.redirects, 1);
  assert.equal(calls, 2);
});

test('探测默认阻止本机/内网，重定向逐跳复检', async () => {
  let calls = 0;
  probe = async () => {
    calls += 1;
    return new Response('', {
      status: 302,
      headers: { location: 'http://127.0.0.1/secret' },
    });
  };
  const blocked = await probeSubscriptionUrl('http://127.0.0.1/start');
  assert.equal(blocked.status, 'failed');
  assert.equal(blocked.kind, 'blocked_private');
  assert.equal(calls, 0);

  const redirected = await probeSubscriptionUrl('http://8.8.8.8/start');
  assert.equal(redirected.status, 'failed');
  assert.equal(redirected.kind, 'blocked_private');
  assert.equal(redirected.httpStatus, 302);
  assert.equal(calls, 1);
});

test('探测限制 5 次重定向与 10 秒级超时', async () => {
  let calls = 0;
  probe = async () => {
    calls += 1;
    return new Response('', {
      status: 307,
      headers: { location: `http://8.8.8.8/hop-${calls}` },
    });
  };
  const redirected = await probeSubscriptionUrl('http://8.8.8.8/start');
  assert.equal(redirected.status, 'failed');
  assert.equal(redirected.kind, 'redirects');
  assert.equal(calls, 6);

  calls = 0;
  probe = async (url, options) =>
    new Promise((resolve, reject) => {
      calls += 1;
      const signal = options.signal;
      const abort = () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      };
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    });
  const timedOut = await probeSubscriptionUrl('http://8.8.8.8/start', { timeoutMs: 20 });
  assert.equal(timedOut.status, 'failed');
  assert.equal(timedOut.kind, 'timeout');
  assert.ok(calls >= 1);
});

test('错误分类：TLS/连接/DNS/超时边界与白名单错误码', () => {
  runClassifiedProbeErrorTest();
});

function runClassifiedProbeErrorTest() {
  const coded = (name, code, extra = {}) =>
    Object.assign(new Error('sensitive raw text'), { name, code, ...extra });

  assertClassifyTlsCodes(coded);
  assertClassifyConnectAndDnsCodes(coded);
  assertClassifyWrappedErrors(coded);
  assertProbeErrorWhitelist();
}

function assertClassifyTlsCodes(coded) {
  assert.deepEqual(classifyProbeError(coded('Error', 'DEPTH_ZERO_SELF_SIGNED_CERT')), {
    kind: 'tls',
    errorCode: 'DEPTH_ZERO_SELF_SIGNED_CERT',
  });
  assert.deepEqual(classifyProbeError(coded('Error', 'ERR_TLS_CERT_ALTNAME_INVALID')), {
    kind: 'tls',
    errorCode: 'ERR_TLS_CERT_ALTNAME_INVALID',
  });
  assert.deepEqual(classifyProbeError(coded('Error', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE')), {
    kind: 'tls',
    errorCode: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  });
  assert.deepEqual(classifyProbeError(coded('Error', 'EPROTO')), {
    kind: 'tls',
    errorCode: 'EPROTO',
  });
  // 同类但不在白名单的 TLS 码仍归 tls，只用于分类、不落库。
  assert.deepEqual(classifyProbeError(coded('Error', 'ERR_CERT_FUTURE_REASON')), {
    kind: 'tls',
    errorCode: '',
  });
}

function assertClassifyConnectAndDnsCodes(coded) {
  assert.deepEqual(classifyProbeError(coded('Error', 'ECONNREFUSED')), {
    kind: 'connect',
    errorCode: 'ECONNREFUSED',
  });
  assert.deepEqual(classifyProbeError(coded('Error', 'ECONNRESET')), {
    kind: 'connect',
    errorCode: 'ECONNRESET',
  });
  // TCP 连接阶段超时保持 connect，由 errorCode 区分具体原因。
  assert.deepEqual(classifyProbeError(coded('Error', 'ETIMEDOUT')), {
    kind: 'connect',
    errorCode: 'ETIMEDOUT',
  });
  assert.deepEqual(classifyProbeError(coded('Error', 'ENOTFOUND')), {
    kind: 'dns',
    errorCode: 'ENOTFOUND',
  });
  assert.deepEqual(classifyProbeError(coded('Error', 'EAI_AGAIN')), {
    kind: 'dns',
    errorCode: 'EAI_AGAIN',
  });
  // 整次体检预算耗尽的 AbortError 归 timeout。
  assert.deepEqual(classifyProbeError(coded('AbortError', 'ABORT_ERR')), {
    kind: 'timeout',
    errorCode: '',
  });
  assert.deepEqual(classifyProbeError(coded('Error', 'SOMETHING_INTERNAL')), {
    kind: 'connect',
    errorCode: '',
  });
}

function assertClassifyWrappedErrors(coded) {
  // undici 的包装链：fetch failed -> cause，及 AggregateError 多地址错误。
  const wrapped = new TypeError('fetch failed', {
    cause: coded('Error', 'UND_ERR_CONNECT_TIMEOUT'),
  });
  assert.deepEqual(classifyProbeError(wrapped), {
    kind: 'connect',
    errorCode: 'UND_ERR_CONNECT_TIMEOUT',
  });
  const aggregate = new AggregateError(
    [coded('Error', 'ECONNREFUSED'), coded('Error', 'ETIMEDOUT')],
    'all addresses failed'
  );
  assert.deepEqual(classifyProbeError(aggregate), {
    kind: 'connect',
    errorCode: 'ECONNREFUSED',
  });
}

function assertProbeErrorWhitelist() {
  for (const code of [
    'ECONNREFUSED',
    'ECONNRESET',
    'ETIMEDOUT',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'UND_ERR_SOCKET',
    'UND_ERR_CONNECT_TIMEOUT',
    'ENOTFOUND',
    'EAI_AGAIN',
    'CERT_HAS_EXPIRED',
    'DEPTH_ZERO_SELF_SIGNED_CERT',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'ERR_TLS_CERT_ALTNAME_INVALID',
    'EPROTO',
  ]) {
    assert.equal(PROBE_ERROR_CODES.has(code), true, `${code} 应在白名单`);
  }
}

test('真实网络探测：关闭端口归 connect/ECONNREFUSED', async () => {
  await withRealFetch(async () => {
    const closed = await listenLocal(() => {});
    const port = closed.port;
    await closed.close();

    const result = await probeSubscriptionUrl(`http://127.0.0.1:${port}/sub`, {
      allowPrivate: true,
      timeoutMs: 2000,
    });
    assert.equal(result.status, 'failed');
    assert.equal(result.kind, 'connect');
    assert.equal(result.errorCode, 'ECONNREFUSED');
    assert.equal(result.httpStatus, 0);
    assert.equal(result.ttfbMs, 0);
    assert.equal(Object.hasOwn(result, 'message'), false);
  });
});

test('真实网络探测：连接被重置仍归 connect', async () => {
  await withRealFetch(async () => {
    const reset = await listenLocal((req) => req.socket.destroy());
    try {
      const result = await probeSubscriptionUrl(`http://127.0.0.1:${reset.port}/sub`, {
        allowPrivate: true,
        timeoutMs: 2000,
      });
      assert.equal(result.status, 'failed');
      assert.equal(result.kind, 'connect');
      // Node/undici 可能暴露底层 ECONNRESET，也可能包装成 UND_ERR_SOCKET。
      assert.ok(
        ['ECONNRESET', 'UND_ERR_SOCKET'].includes(result.errorCode),
        `unexpected errorCode ${result.errorCode}`
      );
    } finally {
      await reset.close();
    }
  });
});

test('真实网络探测：迟迟不返回响应头归 timeout', async () => {
  await withRealFetch(async () => {
    const hang = await listenLocal(() => {});
    try {
      const result = await probeSubscriptionUrl(`http://127.0.0.1:${hang.port}/sub`, {
        allowPrivate: true,
        timeoutMs: 150,
      });
      assert.equal(result.status, 'failed');
      assert.equal(result.kind, 'timeout');
      assert.equal(result.errorCode, '');
      assert.equal(result.httpStatus, 0);
    } finally {
      await hang.close();
    }
  });
});

test('真实网络探测：401/403/404/429/502 保留原始状态码', async () => {
  await withRealFetch(async () => {
    const server = await listenLocal((req, res) => {
      const status = Number(String(req.url).replace(/^\//, '')) || 200;
      res.writeHead(status, { 'content-type': 'text/plain' });
      res.end('');
    });
    try {
      for (const status of [401, 403, 404, 429]) {
        const result = await probeSubscriptionUrl(
          `http://127.0.0.1:${server.port}/${status}`,
          { allowPrivate: true, timeoutMs: 2000 }
        );
        assert.equal(result.status, 'failed');
        assert.equal(result.kind, 'http_4xx');
        assert.equal(result.httpStatus, status);
        assert.equal(result.errorCode, '');
      }
      const badGateway = await probeSubscriptionUrl(
        `http://127.0.0.1:${server.port}/502`,
        { allowPrivate: true, timeoutMs: 2000 }
      );
      assert.equal(badGateway.status, 'failed');
      assert.equal(badGateway.kind, 'http_5xx');
      assert.equal(badGateway.httpStatus, 502);
      assert.equal(badGateway.errorCode, '');
    } finally {
      await server.close();
    }
  });
});

test('真实网络探测：自签证书归 tls 且只记录白名单码', async () => {
  await withRealFetch(async () => {
    const server = await listenLocal(
      (req, res) => {
        res.writeHead(200, { 'content-type': 'text/yaml' });
        res.end('');
      },
      { tls: true }
    );
    try {
      const result = await probeSubscriptionUrl(`https://127.0.0.1:${server.port}/sub`, {
        allowPrivate: true,
        timeoutMs: 3000,
      });
      assert.equal(result.status, 'failed');
      assert.equal(result.kind, 'tls');
      assert.ok(
        [
          'DEPTH_ZERO_SELF_SIGNED_CERT',
          'SELF_SIGNED_CERT_IN_CHAIN',
          'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
        ].includes(result.errorCode),
        `unexpected errorCode ${result.errorCode}`
      );
      assert.equal(PROBE_ERROR_CODES.has(result.errorCode), true);
      assert.equal(Object.hasOwn(result, 'message'), false);
    } finally {
      await server.close();
    }
  });
});

test('真实网络探测：重定向循环归 redirects', async () => {
  await withRealFetch(async () => {
    let hits = 0;
    const server = await listenLocal((req, res) => {
      hits += 1;
      res.writeHead(302, { location: '/loop' });
      res.end('');
    });
    try {
      const result = await probeSubscriptionUrl(`http://127.0.0.1:${server.port}/loop`, {
        allowPrivate: true,
        timeoutMs: 3000,
      });
      assert.equal(result.status, 'failed');
      assert.equal(result.kind, 'redirects');
      assert.equal(result.httpStatus, 302);
      assert.equal(result.errorCode, '');
      assert.equal(hits, 6);
    } finally {
      await server.close();
    }
  });
});

test('探测：.invalid 域名归 dns，非法地址归 invalid_url', async () => {
  const dnsResult = await probeSubscriptionUrl('http://subdeck-check.invalid/sub');
  assert.equal(dnsResult.status, 'failed');
  assert.equal(dnsResult.kind, 'dns');
  assert.equal(dnsResult.errorCode, '');

  const invalid = await probeSubscriptionUrl('not a url');
  assert.equal(invalid.status, 'failed');
  assert.equal(invalid.kind, 'invalid_url');
  assert.equal(invalid.errorCode, '');

  const blocked = await probeSubscriptionUrl('http://127.0.0.1/sub');
  assert.equal(blocked.status, 'failed');
  assert.equal(blocked.kind, 'blocked_private');
  assert.equal(blocked.errorCode, '');
});

test('体检落库成功结果；手动体检不限频可连续执行', async () => {
  subscriptions = [subscription()];
  probe = async () =>
    responseOk('', {
      'subscription-userinfo': 'upload=1024; download=2048; total=8192',
    });
  const first = await runSubscriptionCheck('sub-a');
  assert.equal(first.ok, true);
  assert.equal(first.check.status, 'ok');
  assert.equal(first.check.host, '8.8.8.8');
  assert.equal(first.check.upload, 1024);
  assert.equal(first.check.total, 8192);
  assert.equal(countRows(), 1);

  // 手动体检不限频（2026-11-28 用户反馈）：连续调用直接执行并落库。
  const second = await runSubscriptionCheck('sub-a');
  assert.equal(second.ok, true);
  assert.equal(second.check.trigger, 'manual');
  assert.equal(countRows(), 2);
  // 自动体检仍按自身调度执行，不受手动触发次数影响。
  const auto = await runSubscriptionCheck('sub-a', { trigger: 'auto' });
  assert.equal(auto.ok, true);
  assert.equal(auto.check.trigger, 'auto');
  assert.equal(countRows(), 3);
});

test('失败落库只保存白名单 errorCode，不保存异常原文/URL/token', async () => {
  subscriptions = [
    subscription({
      url: 'http://8.8.8.8/sub.yaml?token=SUPER-SECRET-TOKEN',
    }),
  ];
  probe = async () => {
    const err = new Error(
      'connect failed for http://8.8.8.8/sub.yaml?token=SUPER-SECRET-TOKEN raw-detail'
    );
    err.code = 'ECONNREFUSED';
    throw err;
  };
  const result = await runSubscriptionCheck('sub-a', { trigger: 'auto' });
  assert.equal(result.ok, false);
  assert.equal(result.check.status, 'failed');
  assert.equal(result.check.errorKind, 'connect');
  assert.equal(result.check.errorCode, 'ECONNREFUSED');

  let row = db.prepare('SELECT * FROM subscription_checks ORDER BY id DESC LIMIT 1').get();
  assert.equal(row.error_code, 'ECONNREFUSED');
  const serialized = JSON.stringify(row);
  for (const forbidden of ['SUPER-SECRET-TOKEN', 'sub.yaml', 'raw-detail', 'connect failed']) {
    assert.equal(serialized.includes(forbidden), false, `落库不应包含 ${forbidden}`);
  }
  const detail = await getSubscriptionCheckDetail('sub-a');
  assert.equal(detail.history[0].errorCode, 'ECONNREFUSED');

  // 非白名单错误码只用于分类，不落库。
  probe = async () => {
    const err = new Error('secret raw exception text');
    err.code = 'ERR_INTERNAL_SECRET';
    throw err;
  };
  const second = await runSubscriptionCheck('sub-a', { trigger: 'auto' });
  assert.equal(second.check.errorKind, 'connect');
  assert.equal(second.check.errorCode, '');
  row = db.prepare('SELECT * FROM subscription_checks ORDER BY id DESC LIMIT 1').get();
  assert.equal(row.error_code, '');
  assert.equal(JSON.stringify(row).includes('secret raw exception text'), false);

  // 1.25.0 之前的旧记录没有 error_code，接口回退为空串。
  db.exec('DELETE FROM subscription_checks');
  insertRow({});
  const legacy = await getSubscriptionCheckDetail('sub-a');
  assert.equal(legacy.history[0].errorCode, '');
  assert.equal(legacy.item.latest.errorCode, '');
});

test('本地订阅拒绝体检，含远程地址的合并订阅仍可体检', async () => {
  subscriptions = [subscription({ source: 'local', url: '' })];
  await assert.rejects(() => runSubscriptionCheck('sub-a'), (err) => {
    assert.equal(err.status, 400);
    assert.match(err.message, /本地订阅没有上游地址/);
    return true;
  });

  // 上游 source 标为 local，但存在远程地址：按「有无远程地址」视为远程。
  subscriptions = [
    subscription({
      source: 'local',
      url: 'http://8.8.8.8/sub.yaml',
      mergeSources: 'localFirst',
    }),
  ];
  const merged = await runSubscriptionCheck('sub-a', { trigger: 'manual' });
  assert.equal(merged.ok, true);
  assert.equal(probeCalls.length, 1);

  subscriptions = [subscription({ noFlow: true })];
  probe = async () =>
    responseOk('', {
      'subscription-userinfo': 'upload=900; download=900; total=1000; expire=0',
    });
  const result = await runSubscriptionCheck('sub-a', { trigger: 'auto' });
  assert.equal(result.ok, true);
  const row = db
    .prepare('SELECT * FROM subscription_checks WHERE subscription_name = ? ORDER BY id DESC')
    .get('sub-a');
  assert.equal(row.status, 'ok');
  assert.equal(row.no_flow, 1);
  assert.equal(row.userinfo_present, 0);
  assert.equal(row.upload, null);

  const overview = await getSubscriptionCheckOverview();
  const item = overview.items.find((entry) => entry.name === 'sub-a');
  assert.equal(item.noFlow, true);
  assert.equal(item.traffic.noFlow, true);
  assert.equal(item.attention.any, false);
});

test('同一订阅并发体检只允许一个进入探测', async () => {
  subscriptions = [subscription()];
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  probe = async () => {
    await gate;
    return responseOk('');
  };

  const first = runSubscriptionCheck('sub-a', { trigger: 'auto' });
  await assert.rejects(
    () => runSubscriptionCheck('sub-a', { trigger: 'auto' }),
    (err) => {
      assert.equal(err.status, 409);
      assert.match(err.message, /正在体检中/);
      return true;
    }
  );
  release();
  const result = await first;
  assert.equal(result.ok, true);
  assert.equal(probeCalls.length, 1);
  assert.equal(countRows(), 1);
});

test('概览中位数取最近 10 次成功样本，失败时展示上次成功值', async () => {
  subscriptions = [subscription()];
  const signature = __test.signatureOf(subscriptions[0]);
  insertRow({ ttfbMs: 100, signature, checkedAt: '2026-01-01T00:00:00.000Z' });
  insertRow({ ttfbMs: 300, signature, checkedAt: '2026-01-01T00:01:00.000Z' });
  insertRow({ ttfbMs: 200, signature, checkedAt: '2026-01-01T00:02:00.000Z' });

  let overview = await getSubscriptionCheckOverview();
  let item = overview.items.find((entry) => entry.name === 'sub-a');
  assert.equal(item.ttfb.recent, 200);
  assert.equal(item.ttfb.median, 200);
  assert.equal(item.ttfb.sampleCount, 3);

  insertRow({
    status: 'failed',
    ttfbMs: 0,
    errorKind: 'timeout',
    signature,
    checkedAt: '2026-01-01T00:03:00.000Z',
  });
  overview = await getSubscriptionCheckOverview();
  item = overview.items.find((entry) => entry.name === 'sub-a');
  assert.equal(item.status, 'failed');
  assert.equal(item.traffic.stale, true);
  assert.equal(item.traffic.used, 300);
  assert.equal(item.attention.any, false);
  assert.equal(overview.summary.failed, 1);
});

test('配置签名变化时旧结果标记为已变更且不参与阈值', async () => {
  subscriptions = [subscription()];
  const signature = __test.signatureOf(subscriptions[0]);
  insertRow({
    upload: 950,
    download: 0,
    total: 1000,
    expire: Date.now() + 86400_000,
    signature,
  });
  subscriptions = [subscription({ url: 'http://8.8.8.8/changed.yaml' })];
  const overview = await getSubscriptionCheckOverview();
  const item = overview.items.find((entry) => entry.name === 'sub-a');
  assert.equal(item.configChanged, true);
  assert.equal(item.checkState, 'config_changed');
  assert.equal(item.status, 'unknown');
  assert.equal(item.attention.any, false);

  const detail = await getSubscriptionCheckDetail('sub-a');
  assert.equal(detail.item.configChanged, true);
  assert.equal(detail.history[0].configChanged, true);
  assert.equal(detail.hint, '正常只代表可拉取，不代表节点可用。');
});

test('概览汇总新增未体检/配置变更/流量预警/即将到期计数', async () => {
  const okSignature = __test.signatureOf(subscription({ name: 'sub-ok' }));
  const oldSignature = __test.signatureOf(
    subscription({ name: 'sub-changed', url: 'http://8.8.8.8/old.yaml' })
  );
  subscriptions = [
    subscription({ name: 'sub-ok', displayName: '正常订阅' }),
    subscription({ name: 'sub-never', displayName: '未体检订阅' }),
    subscription({ name: 'sub-changed', displayName: '配置变更订阅' }),
  ];
  insertRow({
    name: 'sub-ok',
    displayName: '正常订阅',
    signature: okSignature,
    upload: 900,
    download: 0,
    total: 1000,
    expire: Date.now() + 3 * 86400_000,
  });
  insertRow({
    name: 'sub-changed',
    displayName: '配置变更订阅',
    signature: oldSignature,
  });

  const overview = await getSubscriptionCheckOverview();
  assert.equal(overview.summary.total, 3);
  assert.equal(overview.summary.ok, 1);
  assert.equal(overview.summary.failed, 0);
  assert.equal(overview.summary.never, 1);
  assert.equal(overview.summary.configChanged, 1);
  assert.equal(overview.summary.flowWarn, 1);
  assert.equal(overview.summary.expireWarn, 1);
  assert.equal(overview.summary.attention, 1);
  assert.equal(overview.summary.local, 0);
  assert.equal(overview.summary.running, 0);

  const okItem = overview.items.find((entry) => entry.name === 'sub-ok');
  assert.equal(okItem.latest.errorCode, '');
  const changedItem = overview.items.find((entry) => entry.name === 'sub-changed');
  assert.equal(changedItem.checkState, 'config_changed');
});

test('详情返回最近 10 次历史与 html 警告', async () => {
  subscriptions = [subscription()];
  const signature = __test.signatureOf(subscriptions[0]);
  for (let index = 0; index < 12; index += 1) {
    insertRow({
      signature,
      contentType: 'text/html',
      checkedAt: new Date(Date.now() - (12 - index) * 60_000).toISOString(),
    });
  }
  const detail = await getSubscriptionCheckDetail('sub-a');
  assert.equal(detail.history.length, 10);
  assert.equal(detail.item.htmlWarning, true);
  assert.equal(detail.item.firstHost, '8.8.8.8');
  await assert.rejects(() => getSubscriptionCheckDetail('missing'), (err) => {
    assert.equal(err.status, 404);
    return true;
  });
});

test('历史保留最近 100 条，最新一条始终保留', async () => {
  subscriptions = [subscription()];
  const signature = __test.signatureOf(subscriptions[0]);
  for (let index = 0; index < 105; index += 1) {
    insertRow({
      signature,
      ttfbMs: index,
      checkedAt: new Date(Date.now() - (105 - index) * 60_000).toISOString(),
    });
  }
  probe = async () => responseOk('');
  await runSubscriptionCheck('sub-a', { trigger: 'auto' });
  assert.equal(countRows(), 100);
  const latest = db
    .prepare('SELECT ttfb_ms FROM subscription_checks WHERE subscription_name = ? ORDER BY id DESC LIMIT 1')
    .get('sub-a');
  assert.ok(Number.isInteger(latest.ttfb_ms));
});

test('重命名迁移体检历史，删除清理历史与事件状态', () => {
  const signature = __test.signatureOf(subscription());
  insertRow({ signature });
  db.prepare(
    `INSERT INTO notification_event_state (event_type, event_key, object_name, last_dispatched_at)
     VALUES ('subscription_threshold', 'sub-a', 'sub-a', ?)`
  ).run(new Date().toISOString());

  renameSubscriptionCheckData('sub-a', 'sub-b');
  assert.equal(countRows('sub-a'), 0);
  assert.equal(countRows('sub-b'), 1);
  const state = db
    .prepare(
      "SELECT * FROM notification_event_state WHERE event_type = 'subscription_threshold' AND event_key = 'sub-b'"
    )
    .get();
  assert.ok(state);
  assert.equal(state.object_name, 'sub-b');

  purgeSubscriptionCheckData('sub-b');
  assert.equal(countRows('sub-b'), 0);
  const remaining = db
    .prepare(
      "SELECT COUNT(*) AS count FROM notification_event_state WHERE event_key IN ('sub-a', 'sub-b')"
    )
    .get();
  assert.equal(remaining.count, 0);
});

async function waitRunFinished(runId) {
  let state = getRun(runId);
  for (let index = 0; index < 100 && !state.finished; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    state = getRun(runId);
  }
  return state;
}

test('全部体检可连续发起（手动不限频）', async () => {
  subscriptions = [subscription()];
  probe = async () => responseOk('');

  const first = await startRunAll();
  const state = await waitRunFinished(first.runId);
  assert.equal(state.finished, true);
  assert.equal(state.done, 1);

  const second = await startRunAll();
  assert.ok(second.runId);
  assert.notEqual(second.runId, first.runId);
  const secondState = await waitRunFinished(second.runId);
  assert.equal(secondState.finished, true);
  assert.equal(secondState.done, 1);
  assert.equal(secondState.skippedRecent, 0);
});

test('全部体检异步执行、跳过本地/停用，近期手动体检不再跳过', async () => {
  subscriptions = [
    subscription({ name: 'remote-ok', displayName: '远程正常' }),
    subscription({ name: 'remote-b', displayName: '远程二' }),
    subscription({ name: 'local-one', source: 'local', url: '' }),
    subscription({ name: 'disabled-one', displayName: '停用' }),
  ];
  setSubscriptionEnabled('disabled-one', false);
  setSubscriptionEnabled('remote-b', true);
  probe = async () => responseOk('');
  await runSubscriptionCheck('remote-b', { trigger: 'manual' });

  const run = await startRunAll();
  assert.ok(run.runId);
  assert.equal(run.total, 2);
  assert.equal(run.skippedRecent, 0);
  const state = await waitRunFinished(run.runId);
  assert.equal(state.finished, true);
  assert.equal(state.done, 2);
  assert.equal(state.ok, 2);
  assert.equal(state.incomplete, 0);

  // 连续发起不再返回 429。
  const again = await startRunAll();
  assert.ok(again.runId);
  await waitRunFinished(again.runId);
  setSubscriptionEnabled('disabled-one', true);
});

test('全部体检任务项回传脱敏 errorCode', async () => {
  subscriptions = [subscription()];
  probe = async () => {
    const err = new Error('raw failure text');
    err.code = 'ECONNREFUSED';
    throw err;
  };
  const run = await startRunAll();
  let state = getRun(run.runId);
  for (let index = 0; index < 100 && !state.finished; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    state = getRun(run.runId);
  }
  assert.equal(state.finished, true);
  assert.equal(state.items[0].status, 'failed');
  assert.equal(state.items[0].errorKind, 'connect');
  assert.equal(state.items[0].errorCode, 'ECONNREFUSED');
  assert.equal(JSON.stringify(state.items[0]).includes('raw failure text'), false);
});

test('引擎不可用时概览回退历史，体检返回 503', async () => {
  const signature = __test.signatureOf(subscription());
  insertRow({ signature, status: 'ok', trigger: 'auto' });
  setSubStoreApiUrl('');
  try {
    const overview = await getSubscriptionCheckOverview();
    assert.equal(overview.engineReady, false);
    assert.equal(overview.items.length, 1);
    assert.equal(overview.items[0].host, '8.8.8.8');
    await assert.rejects(() => runSubscriptionCheck('sub-a'), (err) => {
      assert.equal(err.status, 503);
      return true;
    });
  } finally {
    setSubStoreApiUrl(ENGINE);
  }
});

test('订阅阈值提醒派发失败走 logger：只带订阅名与错误信息，不含 URL 与 token，体检结果不受影响', async () => {
  const { createLogger } = await import('../src/infra/logger.js');
  const lines = [];
  const logger = createLogger({ sink: (line) => lines.push(line) });
  subscriptions = [subscription({ name: 'sub-s3-2', url: 'http://8.8.8.8/FAKE_SUB_PATH/sub.yaml?token=FAKE_SUB_QUERY' })];
  probe = async () => responseOk('', { 'subscription-userinfo': 'upload=1; download=2; total=8' });
  const notify = () => {
    throw new Error('POST https://hook.example.test/send/FAKE_PATH_TOKEN_123?access_token=FAKE_QUERY_TOKEN_456 失败');
  };
  const result = await runSubscriptionCheck('sub-s3-2', { trigger: 'auto', notify, logger });
  assert.equal(result.ok, true);
  assert.equal(result.check.status, 'ok');
  assert.equal(countRows('sub-s3-2'), 1);
  assert.equal(lines.length, 1);
  const record = JSON.parse(lines[0]);
  assert.equal(record.level, 'warn');
  assert.equal(record.message, '订阅阈值提醒派发失败');
  assert.equal(record.module, 'subscription-check');
  assert.deepEqual(record.context, { subscription: 'sub-s3-2', error: 'POST [url] 失败' });
  for (const secret of ['FAKE_PATH_TOKEN_123', 'FAKE_QUERY_TOKEN_456', 'hook.example.test', 'FAKE_SUB_PATH', 'FAKE_SUB_QUERY', '8.8.8.8']) {
    assert.equal(lines[0].includes(secret), false, secret);
  }
});

test('S3-6a 自动体检调度异常走注入 logger：warn 级、module 正确、错误信息去 URL，不抛出', async () => {
  const { createLogger } = await import('../src/infra/logger.js');
  const lines = [];
  const logger = createLogger({ sink: (line) => lines.push(line) });
  const raise = 'blocked https://evil.example/p/tok-path-s36a?token=tok-query-s36a';
  setSetting('subscription_check_auto', '1');
  subscriptions = [subscription({ name: 'sub-s36a' })];
  db.exec(`CREATE TEMP TRIGGER s36a_block_last BEFORE INSERT ON settings
    WHEN NEW.key = 'subscription_check_auto_last_at' BEGIN SELECT RAISE(ABORT, '${raise}'); END;`);
  try {
    await assert.doesNotReject(() => runAutoTickForTest({ logger }));
  } finally {
    db.exec('DROP TRIGGER IF EXISTS s36a_block_last;');
    setSetting('subscription_check_auto', '0');
  }
  assert.equal(countRows('sub-s36a'), 0);
  assert.equal(lines.length, 1);
  const record = JSON.parse(lines[0]);
  assert.equal(record.level, 'warn');
  assert.equal(record.module, 'subscription-check');
  assert.equal(record.message, '自动体检失败');
  assert.match(record.context.error, /\[url\]/);
  for (const leaked of ['tok-path-s36a', 'tok-query-s36a', 'evil.example/p']) {
    assert.equal(lines[0].includes(leaked), false, leaked);
  }
});
