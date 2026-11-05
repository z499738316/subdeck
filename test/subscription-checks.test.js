import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-checks-test-'));
process.env.DATA_DIR = dataDir;

const { db, setSetting, setSubscriptionEnabled } = await import('../src/db.js');
const {
  DEFAULT_SUBSCRIPTION_UA,
  __test,
  evaluateThreshold,
  getRun,
  getSubscriptionCheckDetail,
  getSubscriptionCheckOverview,
  parseSubscriptionUserInfo,
  probeSubscriptionUrl,
  purgeSubscriptionCheckData,
  renameSubscriptionCheckData,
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
globalThis.fetch = async (input, options = {}) => {
  const url = typeof input === 'string' ? input : input?.url;
  if (String(url).startsWith(ENGINE)) {
    return engineResponse(subscriptions);
  }
  probeCalls.push({ url, options });
  return probe(url, options);
};

test.after(() => {
  globalThis.fetch = originalFetch;
  setSubStoreApiUrl('');
  try {
    db.close();
  } catch {
    /* already closed */
  }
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

test('体检落库成功结果并执行 5 分钟手动限频', async () => {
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

  await assert.rejects(() => runSubscriptionCheck('sub-a'), (err) => {
    assert.equal(err.status, 429);
    assert.ok(err.extra.retryAfterSeconds > 0);
    return true;
  });
  // 自动体检不占用手动额度。
  const auto = await runSubscriptionCheck('sub-a', { trigger: 'auto' });
  assert.equal(auto.ok, true);
  assert.equal(countRows(), 2);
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

test('全部体检并发发起只允许一个', async () => {
  subscriptions = [subscription()];
  probe = async () => responseOk('');

  const first = startRunAll();
  await assert.rejects(
    () => startRunAll(),
    (err) => {
      assert.equal(err.status, 429);
      return true;
    }
  );
  const run = await first;
  let state = getRun(run.runId);
  for (let index = 0; index < 100 && !state.finished; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    state = getRun(run.runId);
  }
  assert.equal(state.finished, true);
  assert.equal(state.done, 1);
});

test('全部体检异步执行、跳过本地/停用/刚手动体检的订阅', async () => {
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
  assert.equal(run.total, 1);
  assert.equal(run.skippedRecent, 1);
  let state = getRun(run.runId);
  for (let index = 0; index < 100 && !state.finished; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    state = getRun(run.runId);
  }
  assert.equal(state.finished, true);
  assert.equal(state.done, 1);
  assert.equal(state.ok, 1);
  assert.equal(state.incomplete, 0);

  await assert.rejects(() => startRunAll(), (err) => {
    assert.equal(err.status, 429);
    return true;
  });
  setSubscriptionEnabled('disabled-one', true);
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
