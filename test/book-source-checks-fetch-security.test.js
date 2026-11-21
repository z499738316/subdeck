/*
 * S4-17 C1（fetch 域特征测试）：重定向跟随/拒绝矩阵、每跳 SSRF/私网/协议/端口/userinfo
 * 拒绝、每跳请求头恒 { user-agent }、fetch 错误 cause.code 分类、预算中止分类与响应体
 * 读取边界。只经 base 公共入口 src/book-source-checks.js 观察；全部本机 stub，零真实外呼。
 * 分组 A/B/C/F 对应 prep/test-plan.md §2；期望为 base 现状的安全投影，C2 后零改动复跑。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addCollection,
  bodyResponse,
  bsc,
  bookSource,
  delay,
  dnsStub,
  fetchStub,
  redirectResponse,
  resetWorld,
  setProbeTiming,
  teardownStubs,
  textResponse,
} from './helpers/s417-book-source-checks.js';

const { buildBookSourceUniverse, probeBookSourceEntry, probeBookSourceUrl } = bsc;

test.after(teardownStubs);
test.beforeEach(resetWorld);

const HOP_ORIGIN = '11.11.11.13';

function hopPass(host, redirects = 1) {
  return {
    kind: 'pass',
    reasonCode: '',
    httpStatus: 200,
    redirects,
    host,
    bodyBytes: 2,
    truncated: false,
    attempts: 1,
  };
}

function hopBlocked(reasonCode, attempts = 1) {
  return {
    kind: reasonCode === 'dns_error' ? 'suspect' : 'unknown',
    reasonCode,
    httpStatus: 302,
    redirects: 0,
    host: HOP_ORIGIN,
    attempts,
  };
}

test('A1 重定向 5/6 跳边界：5 跳后 200 判 pass，第 6 跳触发 redirects 上限', async () => {
  const chain = (hops) => async (url) => {
    const step = Number(/\/r(\d+)$/.exec(url)[1]);
    if (step < hops) return redirectResponse(`https://${HOP_ORIGIN}/r${step + 1}`);
    return textResponse('ok');
  };
  fetchStub.handler = chain(5);
  const five = await probeBookSourceUrl(`https://${HOP_ORIGIN}/r0`);
  assert.deepEqual(five, hopPass(HOP_ORIGIN, 5));
  assert.equal(fetchStub.log.length, 6);

  fetchStub.reset();
  fetchStub.handler = chain(6);
  const six = await probeBookSourceUrl(`https://${HOP_ORIGIN}/r0`);
  assert.deepEqual(six, {
    kind: 'suspect',
    reasonCode: 'redirects',
    httpStatus: 302,
    redirects: 5,
    host: HOP_ORIGIN,
    attempts: 1,
  });
  assert.equal(fetchStub.log.length, 6, '第 6 次响应触发上限，不再发起第 7 次请求');
  assert.equal(fetchStub.log[5].url, `https://${HOP_ORIGIN}/r5`);
});

test('A2 301/302/303/307/308 跨源全部跟随，每跳恒 GET + manual + 仅 user-agent', async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    fetchStub.reset();
    fetchStub.handler = async (url) => {
      if (url.endsWith('/origin'))
        return redirectResponse('https://11.11.11.14/target', { status });
      return textResponse('ok');
    };
    const result = await probeBookSourceUrl(`https://${HOP_ORIGIN}/origin`, {
      userAgent: 'S417UA/1.0',
    });
    assert.deepEqual(result, hopPass('11.11.11.14'), `status ${status}`);
    assert.equal(fetchStub.log.length, 2, `status ${status}`);
    for (const call of fetchStub.log) {
      assert.equal(call.options.method, 'GET', `status ${status}`);
      assert.equal(call.options.redirect, 'manual', `status ${status}`);
      assert.deepEqual(call.options.headers, { 'user-agent': 'S417UA/1.0' }, `status ${status}`);
      assert.equal('body' in call.options, false, `status ${status}`);
    }
  }
});

test('A2b 书源携带 Cookie/Authorization/Referer：跨源与回同源每跳仍只发 UA，重定向响应体被取消', async () => {
  let cancelledBodies = 0;
  const count = () => {
    cancelledBodies += 1;
  };
  fetchStub.handler = async (url) => {
    if (url.endsWith('/a'))
      return redirectResponse('https://11.11.11.14/b', { onBodyCancel: count });
    if (url.endsWith('/b'))
      return redirectResponse(`https://${HOP_ORIGIN}/c`, { onBodyCancel: count });
    return textResponse('ok');
  };
  const header = JSON.stringify({
    'User-Agent': 'S417UA/2.0',
    Cookie: 's417-session=secret-cookie',
    Authorization: 'Bearer s417-secret-auth',
    Referer: 'https://s417-referrer.example.test/',
  });
  addCollection([
    bookSource(`https://${HOP_ORIGIN}/a`, { header, bookSourceName: 'S417 头部书源' }),
  ]);
  const entry = buildBookSourceUniverse({ resourceIds: null }).sources[0];
  const result = await probeBookSourceEntry(entry, { trigger: 'single' });
  assert.equal(result.status, 'pass');
  assert.equal(result.httpStatusL1, 200);
  assert.equal(result.redirects, 2);
  assert.equal(result.host, HOP_ORIGIN);
  assert.equal(fetchStub.log.length, 3);
  assert.equal(cancelledBodies, 2, '跟随重定向前取消响应体');
  for (const call of fetchStub.log) {
    assert.deepEqual(call.options.headers, { 'user-agent': 'S417UA/2.0' });
    assert.equal(call.options.method, 'GET');
    assert.equal(call.options.redirect, 'manual');
    assert.equal('body' in call.options, false);
  }
  const requests = JSON.stringify(fetchStub.log);
  const forbiddenFragments = [
    ['A2b-COOKIE', 'secret-cookie'],
    ['A2b-AUTHORIZATION', 's417-secret-auth'],
    ['A2b-REFERER', 's417-referrer.example.test'],
  ];
  for (const [caseId, fragment] of forbiddenFragments) {
    assert.equal(requests.includes(fragment), false, caseId);
  }
});

test('A3 Location 形态矩阵：相对/绝对/带端口跟随；userinfo/ftp/畸形/缺失拒绝', async () => {
  const port = 30000 + Math.floor(Math.random() * 20000);
  const cases = [
    ['relative', '/next', hopPass(HOP_ORIGIN), 2, `https://${HOP_ORIGIN}/next`],
    ['absolute', 'https://11.11.11.14/abs', hopPass('11.11.11.14'), 2, 'https://11.11.11.14/abs'],
    [
      'port',
      `http://${HOP_ORIGIN}:${port}/p`,
      hopPass(HOP_ORIGIN),
      2,
      `http://${HOP_ORIGIN}:${port}/p`,
    ],
    ['userinfo', 'https://u:p@11.11.11.13/x', hopBlocked('invalid_url'), 1, null],
    ['ftp', 'ftp://11.11.11.13/x', hopBlocked('invalid_url'), 1, null],
    ['malformed', 'http://[', hopBlocked('redirect_error'), 1, null],
  ];
  for (const [id, location, expected, fetches, nextUrl] of cases) {
    fetchStub.reset();
    fetchStub.handler = async (url) =>
      url.endsWith('/origin') ? redirectResponse(location) : textResponse('ok');
    const result = await probeBookSourceUrl(`https://${HOP_ORIGIN}/origin`);
    assert.deepEqual(result, expected, id);
    assert.equal(fetchStub.log.length, fetches, id);
    if (nextUrl) assert.equal(fetchStub.log[1].url, nextUrl, id);
    if (id === 'userinfo') assert.equal(JSON.stringify(result).includes('u:p'), false, id);
  }
  fetchStub.reset();
  fetchStub.handler = async () => new Response(null, { status: 302 });
  const missing = await probeBookSourceUrl(`https://${HOP_ORIGIN}/origin`);
  assert.deepEqual(missing, hopBlocked('redirect_error'));
  assert.equal(fetchStub.log.length, 1);
});

test('A4 每跳 Location 指向字面量私网/本机/IPv6/CGNAT/fake-IP 段一律阻止', async () => {
  const targets = [
    'http://127.0.0.1/a',
    'http://10.1.2.3/a',
    'http://172.16.5.5/a',
    'http://192.168.1.1/a',
    'http://169.254.169.254/latest/meta-data',
    'http://100.64.0.1/a',
    'http://localhost/a',
    'http://[::1]/a',
    'http://[fd00::1]/a',
    'http://198.18.0.1/a',
  ];
  for (const location of targets) {
    fetchStub.reset();
    fetchStub.handler = async () => redirectResponse(location);
    const result = await probeBookSourceUrl(`https://${HOP_ORIGIN}/start`);
    assert.deepEqual(result, hopBlocked('blocked_private'), location);
    assert.equal(fetchStub.log.length, 1, location);
    const host = new URL(location).hostname.replace(/^\[|\]$/g, '');
    assert.equal(JSON.stringify(result).includes(host), false, location);
  }
});

test('A4b 每跳 Location 域名解析分支：公网/fake-IP 放行，私网与解析失败阻止', async () => {
  dnsStub.set('loc-priv.example.test', [{ address: '10.0.0.5', family: 4 }]);
  dnsStub.set('loc-fail.example.test', 'throw');
  dnsStub.set('loc-empty.example.test', []);
  dnsStub.set('loc-fake.example.test', [{ address: '198.18.0.5', family: 4 }]);
  const cases = [
    ['loc-priv.example.test', hopBlocked('blocked_private'), 1, false],
    ['loc-fail.example.test', hopBlocked('dns_error', 2), 2, false],
    ['loc-empty.example.test', hopBlocked('dns_error', 2), 2, false],
    ['loc-fake.example.test', hopPass('loc-fake.example.test'), 2, true],
    ['loc-pub.example.test', hopPass('loc-pub.example.test'), 2, true],
  ];
  for (const [host, expected, fetches, follows] of cases) {
    fetchStub.clearLog();
    fetchStub.handler = async (url) =>
      url.endsWith('/start') ? redirectResponse(`https://${host}/x`) : textResponse('ok');
    const result = await probeBookSourceUrl(`https://${HOP_ORIGIN}/start`);
    assert.deepEqual(result, expected, host);
    assert.equal(fetchStub.log.length, fetches, host);
    if (fetches === 2) {
      // dns_error 会重试原地址；放行分支才真正请求跳转目标。
      const next = follows ? `https://${host}/x` : `https://${HOP_ORIGIN}/start`;
      assert.equal(fetchStub.log[1].url, next, host);
    }
  }
});

test('B1 初始 URL 扩展：高位端口、公网 IPv6 字面量、域名公网解析放行且 host 归一', async () => {
  const cases = [
    ['https://11.11.11.15:65535/high-port', '11.11.11.15'],
    ['https://[2606:4700::1111]/v6', '[2606:4700::1111]'],
    ['https://Pub.Example.Test/mixed-case', 'pub.example.test'],
  ];
  for (const [url, host] of cases) {
    fetchStub.reset();
    fetchStub.handler = async () => textResponse('ok');
    const result = await probeBookSourceUrl(url);
    assert.deepEqual(
      result,
      {
        kind: 'pass',
        reasonCode: '',
        httpStatus: 200,
        redirects: 0,
        host,
        bodyBytes: 2,
        truncated: false,
        attempts: 1,
      },
      url,
    );
    assert.equal(fetchStub.log.length, 1, url);
    assert.equal(fetchStub.log[0].url, url, '请求 URL 保持书源原文');
  }
  fetchStub.reset();
  const blocked = await probeBookSourceUrl('http://192.168.1.1/secret/path');
  assert.deepEqual(blocked, {
    kind: 'unknown',
    reasonCode: 'blocked_private',
    httpStatus: 0,
    redirects: 0,
    host: '192.168.1.1',
    attempts: 1,
  });
  assert.equal(fetchStub.log.length, 0);
});

test('C1 fetch 错误 cause.code 分类矩阵：dns/tls/timeout/connect 全部 suspect 且重试一次', async () => {
  const codes = [
    ['ENOTFOUND', 'dns_error'],
    ['EAI_AGAIN', 'dns_error'],
    ['CERT_HAS_EXPIRED', 'tls_error'],
    ['SELF_SIGNED_CERT_IN_CHAIN', 'tls_error'],
    ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'tls_error'],
    ['DEPTH_ZERO_SELF_SIGNED_CERT', 'tls_error'],
    ['EPROTO', 'tls_error'],
    ['ETIMEDOUT', 'connect_timeout'],
    ['ECONNRESET', 'connect_error'],
    ['', 'connect_error'],
  ];
  for (const [code, reasonCode] of codes) {
    fetchStub.reset();
    fetchStub.handler = async () => {
      throw Object.assign(new Error('s417 stub network failure'), { cause: { code } });
    };
    const result = await probeBookSourceUrl('https://11.11.11.17/err');
    assert.deepEqual(
      result,
      {
        kind: 'suspect',
        reasonCode,
        httpStatus: 0,
        redirects: 0,
        host: '11.11.11.17',
        attempts: 2,
      },
      code || '(no code)',
    );
    assert.equal(fetchStub.log.length, 2, code || '(no code)');
  }
  fetchStub.reset();
  fetchStub.handler = async () => {
    throw Object.assign(new Error('s417 stub network failure'), { code: 'ENOTFOUND' });
  };
  const top = await probeBookSourceUrl('https://11.11.11.17/err-top');
  assert.deepEqual(top, {
    kind: 'suspect',
    reasonCode: 'dns_error',
    httpStatus: 0,
    redirects: 0,
    host: '11.11.11.17',
    attempts: 2,
  });
});

test('C2 重试交互：白名单错误与 5xx 重试一次且间隔受 retryDelayMs 约束', async () => {
  setProbeTiming({ retryDelayMs: 60 });
  fetchStub.handler = async () => {
    throw Object.assign(new Error('s417 reset'), { cause: { code: 'ECONNRESET' } });
  };
  for (let round = 0; round < 2; round += 1) {
    fetchStub.clearLog();
    const result = await probeBookSourceUrl(`https://11.11.11.18/c2-${round}`);
    assert.deepEqual(result, {
      kind: 'suspect',
      reasonCode: 'connect_error',
      httpStatus: 0,
      redirects: 0,
      host: '11.11.11.18',
      attempts: 2,
    });
    assert.equal(fetchStub.log.length, 2);
    const gap = fetchStub.log[1].at - fetchStub.log[0].at;
    assert.ok(gap >= 30, `round ${round} gap=${gap}`);
  }

  setProbeTiming();
  fetchStub.reset();
  fetchStub.handler = async () => textResponse('server error', { status: 500 });
  const fiveHundred = await probeBookSourceUrl('https://11.11.11.18/c2b');
  assert.deepEqual(fiveHundred, {
    kind: 'suspect',
    reasonCode: 'http_5xx',
    httpStatus: 500,
    redirects: 0,
    host: '11.11.11.18',
    bodyBytes: 12,
    truncated: false,
    attempts: 2,
  });
  assert.equal(fetchStub.log.length, 2);
});

test('C2b 取消与批次超时中止不重试：attempts=1 且不发起请求', async () => {
  fetchStub.reset();
  const cancelled = await probeBookSourceUrl('https://11.11.11.18/c2c', {
    isCancelled: () => true,
  });
  assert.deepEqual(cancelled, {
    kind: 'unknown',
    reasonCode: 'cancelled',
    httpStatus: 0,
    redirects: 0,
    attempts: 1,
  });
  assert.equal(fetchStub.log.length, 0);

  fetchStub.reset();
  const incomplete = await probeBookSourceUrl('https://11.11.11.18/c2d', {
    isRunTimedOut: () => true,
  });
  assert.deepEqual(incomplete, {
    kind: 'unknown',
    reasonCode: 'incomplete',
    httpStatus: 0,
    redirects: 0,
    attempts: 1,
  });
  assert.equal(fetchStub.log.length, 0);
});

test('C3 预算中止分类：预算受限 hop 超时记 incomplete，纯请求超时记 connect_timeout', async () => {
  setProbeTiming({ requestTimeoutMs: 1000, sourceBudgetMs: 80 });
  fetchStub.handler = async (url, options) => {
    await delay(300, options.signal);
    return textResponse('ok');
  };
  for (let round = 0; round < 2; round += 1) {
    fetchStub.clearLog();
    const result = await probeBookSourceUrl(`https://11.11.11.19/budget-${round}`);
    assert.deepEqual(
      result,
      {
        kind: 'unknown',
        reasonCode: 'incomplete',
        httpStatus: 0,
        redirects: 0,
        host: '11.11.11.19',
        attempts: 1,
      },
      `round ${round}`,
    );
    assert.equal(fetchStub.log.length, 1, `round ${round}`);
  }

  setProbeTiming({ requestTimeoutMs: 30, sourceBudgetMs: 2000 });
  for (let round = 0; round < 2; round += 1) {
    fetchStub.clearLog();
    const result = await probeBookSourceUrl(`https://11.11.11.19/hop-${round}`);
    assert.deepEqual(
      result,
      {
        kind: 'suspect',
        reasonCode: 'connect_timeout',
        httpStatus: 0,
        redirects: 0,
        host: '11.11.11.19',
        attempts: 2,
      },
      `round ${round}`,
    );
    assert.equal(fetchStub.log.length, 2, `round ${round}`);
  }
});

test('F1 响应体限额：2MB-1 不截断，2MB/2MB+1 截断并 cancel，嗅探只取前 64KB', async () => {
  const KB = 1024;
  const MB = 1024 * 1024;
  const chunk = (size) => new Uint8Array(size).fill(97);
  let cancels = 0;
  const countCancel = () => {
    cancels += 1;
  };

  fetchStub.handler = async () => bodyResponse([chunk(2 * MB - 1)], { onCancel: countCancel });
  const under = await probeBookSourceUrl('https://11.11.11.19/f1a');
  assert.deepEqual(
    { kind: under.kind, bodyBytes: under.bodyBytes, truncated: under.truncated },
    { kind: 'pass', bodyBytes: 2 * MB - 1, truncated: false },
  );
  assert.equal(cancels, 0);

  fetchStub.handler = async () =>
    bodyResponse(
      Array.from({ length: 33 }, () => chunk(64 * KB)),
      { onCancel: countCancel },
    );
  const exact = await probeBookSourceUrl('https://11.11.11.19/f1b');
  assert.deepEqual(
    { bodyBytes: exact.bodyBytes, truncated: exact.truncated },
    { bodyBytes: 2 * MB, truncated: true },
  );
  assert.equal(cancels, 1);

  // 单块超限：计入整块字节数；保留一块未读，确保截断路径调用 reader.cancel。
  fetchStub.handler = async () =>
    bodyResponse([chunk(2 * MB + 1), chunk(1)], { onCancel: countCancel });
  const over = await probeBookSourceUrl('https://11.11.11.19/f1c');
  assert.deepEqual(
    { bodyBytes: over.bodyBytes, truncated: over.truncated },
    { bodyBytes: 2 * MB + 1, truncated: true },
  );
  assert.equal(cancels, 2);

  const tail = '<html><body>请先登录后查看</body></html>';
  fetchStub.handler = async () => bodyResponse([chunk(100 * KB), tail]);
  const sniffed = await probeBookSourceUrl('https://11.11.11.19/f1d');
  assert.deepEqual(
    {
      kind: sniffed.kind,
      reasonCode: sniffed.reasonCode,
      bodyBytes: sniffed.bodyBytes,
      truncated: sniffed.truncated,
    },
    {
      kind: 'pass',
      reasonCode: '',
      bodyBytes: 100 * KB + Buffer.byteLength(tail),
      truncated: false,
    },
  );
});

test('F2 流中中止：源预算到期记 incomplete，外部取消 signal 按 cancelled 记录', async () => {
  setProbeTiming({ requestTimeoutMs: 5000, sourceBudgetMs: 80 });
  fetchStub.handler = async () =>
    bodyResponse(
      Array.from({ length: 10 }, () => new Uint8Array(1024).fill(97)),
      {
        chunkDelayMs: 40,
      },
    );
  const budgeted = await probeBookSourceUrl('https://11.11.11.19/f2a');
  assert.deepEqual(budgeted, {
    kind: 'unknown',
    reasonCode: 'incomplete',
    httpStatus: 0,
    redirects: 0,
    host: '11.11.11.19',
    attempts: 1,
  });
  await delay(450);

  setProbeTiming({ requestTimeoutMs: 5000, sourceBudgetMs: 2000 });
  const controller = new AbortController();
  let cancelled = false;
  fetchStub.handler = async () =>
    bodyResponse(
      Array.from({ length: 10 }, () => new Uint8Array(1024).fill(98)),
      {
        chunkDelayMs: 40,
      },
    );
  setTimeout(() => {
    cancelled = true;
    controller.abort();
  }, 60);
  const aborted = await probeBookSourceUrl('https://11.11.11.19/f2b', {
    signal: controller.signal,
    isCancelled: () => cancelled,
  });
  assert.deepEqual(aborted, {
    kind: 'unknown',
    reasonCode: 'cancelled',
    httpStatus: 0,
    redirects: 0,
    host: '11.11.11.19',
    attempts: 1,
  });
  await delay(450);
});
