/* S4-22 C1（AC-02）：重定向 / SSRF / 探测结果分类特征矩阵（全 stub，无真实外呼）。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checks,
  freshState,
  hangingHandler,
  jsonResponse,
  redirectResponse,
  resetWorld,
  restoreWorld,
  setDns,
  setTiming,
  streamResponse,
  target,
  textResponse,
  world,
} from './helpers/s422-tvbox-world.js';

test.after(restoreWorld);
test.beforeEach(() => {
  resetWorld();
  setTiming();
});

function fetches() {
  return world.fetchLog.map((entry) => entry.url);
}

function guardEvents() {
  return world.events.filter((event) => event.kind === 'dns');
}

function assertRequestShape() {
  for (const entry of world.fetchLog) {
    assert.deepEqual(Object.keys(entry.options).sort(), [
      'headers',
      'method',
      'redirect',
      'signal',
    ]);
    assert.equal(entry.options.method, 'GET');
    assert.equal(entry.options.redirect, 'manual');
    assert.deepEqual(entry.options.headers, { 'user-agent': checks.DEFAULT_TVBOX_UA });
    assert.ok(entry.options.signal instanceof AbortSignal);
  }
}

test('A01 空地址拒绝集合与键序', () => {
  for (const value of ['', '   ', null, undefined]) {
    const result = checks.analyzeTvboxTargetUrl(value);
    assert.deepEqual(result, { ok: false, reasonCode: 'invalid_url', url: '', host: '' });
    assert.deepEqual(Object.keys(result), ['ok', 'reasonCode', 'url', 'host']);
  }
});

test('A02 长度 / 模板注入 / 协议拒绝与大写协议归一', () => {
  const rejected = [
    `http://11.11.12.11/${'a'.repeat(2100)}`,
    'http://11.11.12.11/{{page}}',
    'http://11.11.12.11/@js:x',
    'http://11.11.12.11/<js></js>',
    'ftp://11.11.12.11/x',
    'javascript:alert(1)',
    'not-a-url',
  ];
  for (const url of rejected) {
    assert.equal(checks.analyzeTvboxTargetUrl(url).ok, false, url.slice(0, 40));
  }
  const normalized = checks.analyzeTvboxTargetUrl('HTTP://Pub.S422.Example.Test/a.json');
  assert.equal(normalized.ok, true);
  assert.equal(normalized.host, 'pub.s422.example.test');
  assert.equal(normalized.reasonCode, '');
});

test('A03 userinfo 一律拒绝', () => {
  assert.equal(checks.analyzeTvboxTargetUrl('http://u:p@11.11.12.1/x').ok, false);
  assert.equal(checks.analyzeTvboxTargetUrl('https://user@pub.s422.example.test/x').ok, false);
});

test('R01 初始 SSRF：字面量私网 / 本机 / 域名解析私网 / 解析失败', async () => {
  const blocked = [
    'http://127.0.0.1:4022/x',
    'http://localhost/x',
    'http://10.1.2.3/x',
    'http://172.16.200.4/x',
    'http://192.168.1.5/x',
    'http://169.254.9.9/x',
    'http://100.64.0.1/x',
    'http://[::1]/x',
    'http://[fd00::1]/x',
    'http://[fe80::1]/x',
  ];
  for (const url of blocked) {
    const result = await checks.probeTvboxTarget(target(url));
    assert.equal(result.status, 'unknown', url);
    assert.equal(result.reasonCode, 'blocked_private', url);
    assert.equal(result.httpStatus, 0);
    assert.equal(result.redirects, 0);
    assert.equal(result.attempts, 1);
    assert.equal(result.host.length > 0, true);
  }
  assert.equal(world.fetchLog.length, 0);
  assert.equal(world.dnsLog.length, 0);

  setDns('private.s422.example.test', '10.9.9.9');
  const resolved = await checks.probeTvboxTarget(target('http://private.s422.example.test/x'));
  assert.equal(resolved.status, 'unknown');
  assert.equal(resolved.reasonCode, 'blocked_private');
  assert.equal(world.fetchLog.length, 0);
  assert.equal(world.dnsLog.length, 1);
  assert.deepEqual(world.dnsLog[0].options, { all: true, verbatim: true });

  setDns('throw.s422.example.test', 'throw');
  const failed = await checks.probeTvboxTarget(target('http://throw.s422.example.test/x'));
  assert.equal(failed.status, 'suspect');
  assert.equal(failed.reasonCode, 'dns_error');
  assert.equal(failed.attempts, 2, 'dns_error 可重试一次');
  assert.equal(world.fetchLog.length, 0);
  assert.equal(
    world.dnsLog.filter((entry) => entry.host === 'throw.s422.example.test').length,
    2,
    '两次尝试各做一次 DNS 安全校验',
  );
});

test('R02 逐跳 SSRF：location 指私网 / userinfo 时不再发下一跳', async () => {
  setDns('hop2.s422.example.test', '93.184.216.34');
  world.probeHandler = async (url) => {
    if (url.includes('hop2.s422.example.test')) {
      return streamResponse([new TextEncoder().encode('redirect')], {
        status: 302,
        headers: { location: 'http://192.168.7.7/x' },
        url,
      }).response;
    }
    return textResponse('ok');
  };
  const result = await checks.probeTvboxTarget(target('http://hop2.s422.example.test/a'));
  assert.equal(result.status, 'unknown');
  assert.equal(result.reasonCode, 'blocked_private');
  assert.equal(result.httpStatus, 302);
  assert.equal(result.redirects, 0);
  assert.equal(result.host, 'hop2.s422.example.test');
  assert.equal(world.fetchLog.length, 1);
  assert.equal(world.dnsLog.length, 1);
  assertRequestShape();

  resetWorld();
  setTiming();
  setDns('hop3.s422.example.test', '93.184.216.34');
  world.probeHandler = async (url) =>
    url.includes('hop3.s422.example.test')
      ? redirectResponse('http://u:p@next.s422.example.test/x')
      : textResponse('ok');
  const userinfo = await checks.probeTvboxTarget(target('http://hop3.s422.example.test/a'));
  assert.equal(userinfo.status, 'unknown');
  assert.equal(userinfo.reasonCode, 'invalid_url');
  assert.equal(userinfo.redirects, 0);
  assert.equal(world.fetchLog.length, 1);
});

test('R01b CGNAT / ULA / link-local DNS 结果同样拒绝', async () => {
  for (const address of ['100.64.0.1', 'fd00::1', 'fe80::1']) {
    resetWorld();
    setTiming();
    setDns('resolved-private.s422.example.test', address);
    const result = await checks.probeTvboxTarget(
      target('http://resolved-private.s422.example.test/a'),
    );
    assert.equal(result.status, 'unknown');
    assert.equal(result.reasonCode, 'blocked_private');
    assert.equal(world.fetchLog.length, 0);
    assert.equal(world.dnsLog.length, 1);
  }
});

test('R02b 跨协议 location 在第二跳前拒绝且不消耗请求', async () => {
  for (const location of ['ftp://11.11.12.90/a', 'file:///s422-private-file']) {
    resetWorld();
    setTiming();
    world.probeHandler = async (url) =>
      streamResponse([new TextEncoder().encode('redirect')], {
        status: 302,
        headers: { location },
        url,
      }).response;
    const state = freshState();
    const result = await checks.probeTvboxTarget(target('http://11.11.12.11/a'), { state });
    assert.equal(result.status, 'unknown');
    assert.equal(result.reasonCode, 'invalid_url');
    assert.equal(result.httpStatus, 302);
    assert.equal(result.redirects, 0);
    assert.equal(result.attempts, 1);
    assert.equal(state.requestCount, 1, '只有首个 http 请求计入预算');
    assert.equal(world.fetchLog.length, 1, 'ftp/file 不得发起下一跳');
    assert.equal(world.events.filter((event) => event.kind === 'body-cancel').length, 1);
  }
});

test('R03 301/302/303/307/308 跟随：双重校验、请求形状与 body 取消顺序', async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    resetWorld();
    setTiming();
    world.probeHandler = async (url) => {
      if (url.includes('first.s422.example.test')) {
        return streamResponse([new TextEncoder().encode('redirect')], {
          status,
          headers: { location: 'http://next.s422.example.test/b.json' },
          url,
        }).response;
      }
      return jsonResponse({ sites: [{ key: 'a' }] });
    };
    const result = await checks.probeTvboxTarget(target('http://first.s422.example.test/a'));
    assert.equal(result.status, 'pass', String(status));
    assert.equal(result.httpStatus, 200);
    assert.equal(result.redirects, 1);
    assert.equal(result.host, 'next.s422.example.test');
    assert.equal(world.fetchLog.length, 2);
    // 初始 + 逐跳（location 解析后 + 循环顶）各恰一次 assertSafeUrl
    assert.equal(world.dnsLog.length, 3);
    assert.deepEqual(
      world.events.map((event) => event.kind),
      ['dns', 'fetch', 'body-cancel', 'dns', 'dns', 'fetch'],
    );
    assertRequestShape();
  }
});

test('R04 相对 location 按 current 解析', async () => {
  world.probeHandler = async (url) => {
    if (url.endsWith('/a/b/c.json')) return redirectResponse('/next.json');
    if (url.endsWith('/a/x')) return jsonResponse({ sites: [{ key: 'a' }] });
    return jsonResponse({ sites: [{ key: 'a' }] });
  };
  const absolute = await checks.probeTvboxTarget(target('http://rel.s422.example.test/a/b/c.json'));
  assert.equal(absolute.status, 'pass');
  assert.equal(absolute.redirects, 1);
  assert.deepEqual(fetches()[1], 'http://rel.s422.example.test/next.json');

  resetWorld();
  setTiming();
  world.probeHandler = async (url) => {
    if (url.endsWith('/a/b/c.json')) return redirectResponse('../x');
    return jsonResponse({ sites: [{ key: 'a' }] });
  };
  const parent = await checks.probeTvboxTarget(target('http://rel.s422.example.test/a/b/c.json'));
  assert.equal(parent.status, 'pass');
  assert.deepEqual(fetches()[1], 'http://rel.s422.example.test/a/x');
});

test('R05 跳满 5 次：6 个请求后按 redirects 返回且不重试', async () => {
  let hops = 0;
  world.probeHandler = async (url) => {
    if (url.includes('redir.s422.example.test')) {
      hops += 1;
      return streamResponse([new TextEncoder().encode('redirect')], {
        status: 302,
        headers: { location: `http://redir.s422.example.test/r/${hops}` },
        url,
      }).response;
    }
    return textResponse('ok');
  };
  const result = await checks.probeTvboxTarget(target('http://redir.s422.example.test/r/0'));
  assert.equal(result.status, 'suspect');
  assert.equal(result.reasonCode, 'redirects');
  assert.equal(result.httpStatus, 302);
  assert.equal(result.redirects, 5);
  assert.equal(result.host, 'redir.s422.example.test');
  assert.equal(result.attempts, 1);
  assert.equal(world.fetchLog.length, 6);
  const cancels = world.events.filter((event) => event.kind === 'body-cancel');
  assert.equal(cancels.length, 6, '每个 3xx 响应（含第 6 个触发上限的）都先取消 body');
});

test('R06 location 缺失 / 非法：redirect_error，redirects 不增', async () => {
  world.probeHandler = async (url) =>
    streamResponse([new TextEncoder().encode('redirect')], { status: 302, url }).response;
  const missing = await checks.probeTvboxTarget(target('http://11.11.12.11/a'));
  assert.equal(missing.status, 'unknown');
  assert.equal(missing.reasonCode, 'redirect_error');
  assert.equal(missing.httpStatus, 302);
  assert.equal(missing.redirects, 0);
  assert.equal(world.events.filter((event) => event.kind === 'body-cancel').length, 1);

  resetWorld();
  setTiming();
  world.probeHandler = async () => redirectResponse('http://[');
  const invalid = await checks.probeTvboxTarget(target('http://11.11.12.11/a'));
  assert.equal(invalid.status, 'unknown');
  assert.equal(invalid.reasonCode, 'redirect_error');
  assert.equal(invalid.redirects, 0);
  assert.equal(world.fetchLog.length, 1);
});

test('R07 其他 3xx 不跟随：http_3xx', async () => {
  world.probeHandler = async () => textResponse('x', { status: 300 });
  const multiple = await checks.probeTvboxTarget(target('http://11.11.12.11/a'));
  assert.equal(multiple.status, 'unknown');
  assert.equal(multiple.reasonCode, 'http_3xx');
  assert.equal(multiple.bodyBytes, 1);
  assert.equal(world.fetchLog.length, 1);

  resetWorld();
  setTiming();
  world.probeHandler = async () => new Response(null, { status: 304 });
  const notModified = await checks.probeTvboxTarget(target('http://11.11.12.11/a'));
  assert.equal(notModified.status, 'unknown');
  assert.equal(notModified.reasonCode, 'http_3xx');
  assert.equal(notModified.bodyBytes, 0);
  assert.equal(notModified.truncated, false);
});

async function probeStatus(status, body = 'x', headers = {}) {
  resetWorld();
  setTiming();
  // 204/205/304 是 null-body 状态，不允许携带 body。
  const nullBody = status === 204 || status === 205 || status === 304;
  world.probeHandler = async () =>
    nullBody ? new Response(null, { status }) : textResponse(body, { status, headers });
  return checks.probeTvboxTarget(target('http://11.11.12.11/a'));
}

test('R08 状态分类：2xx/401/403/429/404/410/5xx/其他 4xx', async () => {
  const ok = await probeStatus(200, JSON.stringify({ sites: [{ key: 'a' }] }), {
    'content-type': 'application/json',
  });
  assert.equal(ok.status, 'pass');
  assert.equal(ok.reasonCode, '');
  assert.equal(ok.parseStatus, 'ok');

  const noContent = await probeStatus(204);
  assert.equal(noContent.status, 'unknown');
  assert.equal(noContent.reasonCode, 'empty_body');

  const edge2xx = await probeStatus(
    299,
    JSON.stringify({ lives: [{ url: 'http://11.11.12.2/x' }] }),
    {
      'content-type': 'application/json',
    },
  );
  assert.equal(edge2xx.status, 'pass');

  for (const [status, reason] of [
    [401, 'http_401'],
    [403, 'http_403'],
    [429, 'rate_limited'],
  ]) {
    const result = await probeStatus(status);
    assert.equal(result.status, 'unknown', String(status));
    assert.equal(result.reasonCode, reason);
    assert.equal(result.attempts, 1);
  }
  for (const [status, reason] of [
    [404, 'http_404'],
    [410, 'http_410'],
  ]) {
    const result = await probeStatus(status);
    assert.equal(result.status, 'suspect', String(status));
    assert.equal(result.reasonCode, reason);
    assert.equal(result.attempts, 1);
  }
  for (const status of [500, 502, 599]) {
    const result = await probeStatus(status);
    assert.equal(result.status, 'suspect', String(status));
    assert.equal(result.reasonCode, 'http_5xx');
    assert.equal(result.attempts, 2, '5xx 可重试一次');
  }
  for (const status of [400, 405, 418]) {
    const result = await probeStatus(status);
    assert.equal(result.status, 'unknown', String(status));
    assert.equal(result.reasonCode, 'http_4xx');
    assert.equal(result.attempts, 1);
  }
});

test('R09 网络异常分类：dns/tls/connect_timeout/connect_error（含 cause 链）', async () => {
  const cases = [
    [{ code: 'ENOTFOUND' }, 'dns_error'],
    [{ code: 'EAI_AGAIN' }, 'dns_error'],
    [{ cause: { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' } }, 'tls_error'],
    [{ code: 'CERT_HAS_EXPIRED' }, 'tls_error'],
    [{ code: 'EPROTO' }, 'tls_error'],
    [{ code: 'ETIMEDOUT' }, 'connect_timeout'],
    [{ cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }, 'connect_timeout'],
    [{}, 'connect_error'],
  ];
  for (const [extra, reasonCode] of cases) {
    resetWorld();
    setTiming();
    world.probeHandler = async () => {
      throw Object.assign(new Error('s422 synthetic failure'), extra);
    };
    const result = await checks.probeTvboxTarget(target('http://11.11.12.11/a'));
    assert.equal(result.status, 'suspect', reasonCode);
    assert.equal(result.reasonCode, reasonCode);
    assert.equal(result.httpStatus, 0);
    assert.equal(result.host, '11.11.12.11');
    assert.equal(result.attempts, 2);
  }
});

test('R10 请求超时 connect_timeout；外部取消 cancelled', async () => {
  setTiming({ requestTimeoutMs: 60 });
  world.probeHandler = hangingHandler();
  const timedOut = await checks.probeTvboxTarget(target('http://11.11.12.11/a'));
  assert.equal(timedOut.status, 'suspect');
  assert.equal(timedOut.reasonCode, 'connect_timeout');
  assert.equal(timedOut.httpStatus, 0);
  assert.equal(timedOut.attempts, 2);
  const fetchCount = world.fetchLog.length;
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(world.fetchLog.length, fetchCount, 'timer 已清理，无悬挂回调再发请求');

  resetWorld();
  setTiming();
  let cancelled = false;
  const controller = new AbortController();
  world.probeHandler = hangingHandler();
  setTimeout(() => {
    cancelled = true;
    controller.abort();
  }, 20);
  const result = await checks.probeTvboxTarget(target('http://11.11.12.11/a'), {
    signal: controller.signal,
    isCancelled: () => cancelled,
  });
  assert.equal(result.status, 'unknown');
  assert.equal(result.reasonCode, 'cancelled');
  assert.equal(result.attempts, 1);
});

test('R11 run/target 预算与 deadline 传播 markRunDeadline', async () => {
  const runTimedOut = await checks.probeTvboxTarget(target('http://11.11.12.11/a'), {
    isRunTimedOut: () => true,
  });
  assert.equal(runTimedOut.status, 'unknown');
  assert.equal(runTimedOut.reasonCode, 'incomplete');
  assert.equal(world.fetchLog.length, 0);

  const targetTimedOut = await checks.probeTvboxTarget(target('http://11.11.12.11/a'), {
    isTargetTimedOut: () => true,
  });
  assert.equal(targetTimedOut.reasonCode, 'incomplete');
  assert.equal(world.fetchLog.length, 0);

  const marksRun = freshState({ runDeadlineAt: Date.now() - 2000 });
  const atRunDeadline = await checks.probeTvboxTarget(target('http://11.11.12.11/a'), {
    state: marksRun,
    deadlineAt: Date.now() - 1000,
  });
  assert.equal(atRunDeadline.reasonCode, 'incomplete');
  assert.equal(marksRun.timedOut, true, 'deadlineAt>=runDeadlineAt 时置位 state.timedOut');

  const belowRun = freshState({ runDeadlineAt: Date.now() + 60000 });
  const targetOnly = await checks.probeTvboxTarget(target('http://11.11.12.11/a'), {
    state: belowRun,
    deadlineAt: Date.now() - 1000,
  });
  assert.equal(targetOnly.reasonCode, 'incomplete');
  assert.equal(belowRun.timedOut, false, '未到 run 预算不置位');
});

test('R12 requestLimit 打满 capReached；安全失败不消耗预算', async () => {
  const capped = freshState({ requestCount: 5, requestLimit: 5 });
  const result = await checks.probeTvboxTarget(target('http://11.11.12.11/a'), { state: capped });
  assert.equal(result.status, 'unknown');
  assert.equal(result.reasonCode, 'incomplete');
  assert.equal(capped.capReached, true);
  assert.equal(capped.requestCount, 5);
  assert.equal(world.fetchLog.length, 0);

  const blocked = freshState();
  await checks.probeTvboxTarget(target('http://127.0.0.1/a'), { state: blocked });
  assert.equal(blocked.requestCount, 0, '安全校验失败不自增 requestCount');
  const allowed = freshState();
  world.probeHandler = async () => jsonResponse({ sites: [{ key: 'a' }] });
  await checks.probeTvboxTarget(target('http://11.11.12.11/a'), { state: allowed });
  assert.equal(allowed.requestCount, 1, '安全校验通过后才自增');
});

test('R13 body 限制：2MB 截断 / 64KB 挑战嗅探边界', async () => {
  const twoMb = 2 * 1024 * 1024;
  // 不 close：截断时 reader.cancel 才会触发流的 cancel 回调。
  world.probeHandler = async (url) =>
    streamResponse([new Uint8Array(twoMb + 1)], { url, close: false }).response;
  const over = await checks.probeTvboxTarget(target('http://11.11.12.11/a'));
  assert.equal(over.bodyBytes, twoMb);
  assert.equal(over.truncated, true);
  assert.equal(over.status, 'unknown');
  assert.equal(over.reasonCode, 'parse_error');
  assert.equal(world.events.filter((event) => event.kind === 'body-cancel').length, 1);

  resetWorld();
  setTiming();
  world.probeHandler = async (url) => streamResponse([new Uint8Array(twoMb - 1)], { url }).response;
  const under = await checks.probeTvboxTarget(target('http://11.11.12.11/a'));
  assert.equal(under.bodyBytes, twoMb - 1);
  assert.equal(under.truncated, false);

  resetWorld();
  setTiming();
  world.probeHandler = async (url) => streamResponse([new Uint8Array(twoMb)], { url }).response;
  const exact = await checks.probeTvboxTarget(target('http://11.11.12.11/a'));
  assert.equal(exact.bodyBytes, twoMb);
  assert.equal(exact.truncated, true, 'base 口径：total>=BODY_LIMIT 即截断（含恰 2MB）');
});

test('R13b 挑战嗅探只用前 64KB', async () => {
  const marker = '请先登录';
  const inner = `${'x'.repeat(1024)}${marker}${'y'.repeat(1024)}`;
  world.probeHandler = async () => textResponse(inner);
  const inside = await checks.probeTvboxTarget(target('http://11.11.12.11/a'));
  assert.equal(inside.status, 'unknown');
  assert.equal(inside.reasonCode, 'login_or_captcha');

  resetWorld();
  setTiming();
  const beyond = `${'x'.repeat(70 * 1024)}${marker}`;
  world.probeHandler = async () => textResponse(beyond);
  const outside = await checks.probeTvboxTarget(target('http://11.11.12.11/a'));
  assert.equal(outside.reasonCode, 'parse_error', '64KB 之后的标记不参与嗅探');

  resetWorld();
  setTiming();
  world.probeHandler = async () => textResponse('__cf_chl somewhere');
  const challenge = await checks.probeTvboxTarget(target('http://11.11.12.11/a'));
  assert.equal(challenge.status, 'unknown');
  assert.equal(challenge.reasonCode, 'js_challenge');
});

test('R14 正文分类：空 / HTML / M3U / TXT / JSON', async () => {
  const empty = await probeStatus(200, '');
  assert.equal(empty.status, 'unknown');
  assert.equal(empty.reasonCode, 'empty_body');

  const M3U = [
    '#EXTM3U',
    '#EXTINF:-1 tvg-id="c1" group-title="央视",CCTV1',
    'http://11.11.12.90/1.m3u8',
    'oops',
  ].join('\n');
  const liveTarget = target('http://11.11.12.11/a', 'live');
  resetWorld();
  setTiming();
  world.probeHandler = async () => textResponse('<html><body>ok</body></html>');
  const htmlLive = await checks.probeTvboxTarget(liveTarget);
  assert.equal(htmlLive.status, 'unknown');
  assert.equal(htmlLive.reasonCode, 'parse_error');

  resetWorld();
  setTiming();
  world.probeHandler = async () => textResponse(M3U, { headers: { 'content-type': 'text/plain' } });
  const m3u = await checks.probeTvboxTarget(liveTarget);
  assert.equal(m3u.status, 'pass');
  assert.equal(m3u.channels.length, 1);
  assert.equal(m3u.groupCount, 1);
  assert.equal(m3u.badLines, 1);

  resetWorld();
  setTiming();
  world.probeHandler = async () =>
    textResponse('央视,#genre#\nCCTV1,http://11.11.12.91/1.m3u8', {
      headers: { 'content-type': 'text/plain' },
    });
  const txt = await checks.probeTvboxTarget(liveTarget);
  assert.equal(txt.status, 'pass');
  assert.equal(txt.channels.length, 1);

  const noSites = await probeStatus(200, JSON.stringify({ spider: 'x' }), {
    'content-type': 'application/json',
  });
  assert.equal(noSites.status, 'unknown');
  assert.equal(noSites.reasonCode, 'parse_error');

  const withSites = await probeStatus(200, JSON.stringify({ sites: [{ key: 'a' }] }), {
    'content-type': 'application/json',
  });
  assert.equal(withSites.status, 'pass');
});

test('R15 重试组合：可重试集合两次、间隔取小、其余一次', async () => {
  setTiming({ retryDelayMs: 25 });
  let calls = 0;
  world.probeHandler = async () => {
    calls += 1;
    if (calls === 1) return textResponse('x', { status: 503 });
    return jsonResponse({ sites: [{ key: 'a' }] });
  };
  const recovered = await checks.probeTvboxTarget(target('http://11.11.12.11/a'));
  assert.equal(recovered.status, 'pass');
  assert.equal(recovered.attempts, 2);
  assert.equal(world.fetchLog.length, 2);
  assert.ok(
    world.fetchLog[1].at - world.fetchLog[0].at >= 20,
    '重试间隔至少接近 retryDelayMs（与剩余 deadline 取小）',
  );

  for (const setup of [
    () => textResponse('x', { status: 404 }),
    () => textResponse('x', { status: 401 }),
    () => textResponse(''),
  ]) {
    resetWorld();
    setTiming();
    world.probeHandler = async () => setup();
    const result = await checks.probeTvboxTarget(target('http://11.11.12.11/a'));
    assert.equal(result.attempts, 1, result.reasonCode);
  }

  resetWorld();
  setTiming({ retryDelayMs: 5 });
  let first = true;
  let cancelled = false;
  world.probeHandler = async () => {
    if (first) {
      first = false;
      cancelled = true;
    }
    return textResponse('x', { status: 500 });
  };
  const midCancelled = await checks.probeTvboxTarget(target('http://11.11.12.11/a'), {
    isCancelled: () => cancelled,
  });
  assert.equal(midCancelled.reasonCode, 'http_5xx');
  assert.equal(midCancelled.attempts, 1, '取消后不再重试');

  resetWorld();
  setTiming({ requestTimeoutMs: 200, retryDelayMs: 5 });
  world.probeHandler = hangingHandler();
  const exhausted = await checks.probeTvboxTarget(target('http://11.11.12.11/a'), {
    deadlineAt: Date.now() + 30,
  });
  // 30ms 预算 + 200ms requestTimeout：deadline 到期路径 vs hop timer 路径都是合法的
  // base 竞态。deadline 先触发时 FR1 在第二跳前直接返回 incomplete；hop timer 先触发时
  // 是 connect_timeout。attempts 可能是 1 或 2：第一次 fetch 若在 30ms 内被 abort 且
  // 剩余 retryDelay 尚有余量时 probeTvboxTarget 会启动第二次尝试（base 同样行为）。
  // 关键不变量：不无限重试（最多 2 次）且原因码体现预算截止。
  assert.ok(['connect_timeout', 'incomplete'].includes(exhausted.reasonCode));
  assert.ok(exhausted.attempts >= 1 && exhausted.attempts <= 2, '重试最多 2 次（base 上限）');
});

test('R16 host 节流与节流中被 abort', async () => {
  setTiming({ hostIntervalMs: 80 });
  world.probeHandler = async () => jsonResponse({ sites: [{ key: 'a' }] });
  const state = freshState();
  await checks.probeTvboxTarget(target('http://11.11.61.1/a'), { state });
  await checks.probeTvboxTarget(target('http://11.11.61.1/b'), { state });
  assert.equal(world.fetchLog.length, 2);
  assert.ok(
    world.fetchLog[1].at - world.fetchLog[0].at >= 75,
    '同 host 第二次请求等待 hostIntervalMs',
  );

  const controller = new AbortController();
  controller.abort();
  const interrupted = await checks.probeTvboxTarget(target('http://11.11.61.1/c'), {
    state,
    signal: controller.signal,
  });
  assert.equal(interrupted.status, 'unknown');
  assert.equal(interrupted.reasonCode, 'incomplete');
  assert.equal(world.fetchLog.length, 2, '节流等待被 abort 打断，不再发请求');
});

test('R17 请求形状：仅 GET / manual / 单 UA 头', async () => {
  world.probeHandler = async (url) => {
    if (url.endsWith('/first')) return redirectResponse('http://11.11.62.2/next');
    if (url.endsWith('/next')) return textResponse('x', { status: 500 });
    return jsonResponse({ sites: [{ key: 'a' }] });
  };
  await checks.probeTvboxTarget(target('http://11.11.62.1/first'));
  assert.equal(world.fetchLog.length, 4, '2 跳 × 2 次尝试');
  assertRequestShape();
});

test('L01/L02 标签 parity：meta 键数与未知回退', () => {
  assert.equal(Object.keys(checks.TVBOX_REASON_META).length, 24);
  assert.equal(checks.tvboxReasonLabel('s422-unknown-code'), '');
  assert.equal(checks.tvboxReasonLabel('http_410'), '页面已删除（410）');
  assert.equal(checks.tvboxStatusLabel('s422-unknown'), '未知');
  assert.equal(checks.tvboxTargetTypeLabel('s422-unknown'), 's422-unknown');
  assert.equal(checks.tvboxTargetTypeLabel(''), '');
});

test('guard 顺序：每次 fetch 前都有安全校验事件', async () => {
  world.probeHandler = async (url) => {
    if (url.endsWith('/a')) return redirectResponse('http://seq.s422.example.test/b');
    return jsonResponse({ sites: [{ key: 'a' }] });
  };
  await checks.probeTvboxTarget(target('http://seq.s422.example.test/a'));
  const kinds = world.events.filter((event) => ['dns', 'fetch'].includes(event.kind));
  assert.deepEqual(
    kinds.map((event) => event.kind),
    ['dns', 'fetch', 'dns', 'dns', 'fetch'],
    '初始校验 → fetch → location 校验 → 循环顶再校验 → fetch',
  );
  assert.equal(guardEvents().length, 3);
});
