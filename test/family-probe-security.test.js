/*
 * S4-19 C1 family 探测安全矩阵（AC-02）：元数据永久阻断（含 allowPrivate）、
 * assertFamilyUrl 协议/userinfo/私网（经 createFamilyService/probeFamilyUrl 公共入口）、
 * 探测 GET/manual/每跳重验/3 跳/5s/64KB/仅 UA、状态分类与错误码、冷却/单飞。
 * 网络层全打桩（fetch/dns），零真实外呼；结果对象键序精确锁。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertNoSecrets,
  createFamilySvc,
  dnsStub,
  fam,
  fetchStub,
  redirectResponse,
  resetWorld,
  teardownWorld,
  textResponse,
  trackingBodyResponse,
} from './helpers/s419-family-auth-resource.js';

test.after(() => {
  teardownWorld();
});

test.beforeEach(() => {
  resetWorld();
});

test('FAM-META-01 云元数据地址集合：含 IPv6/短名/谷歌子域后缀，大小写与方括号归一', () => {
  const blocked = [
    '169.254.169.254',
    '169.254.170.2',
    '100.100.100.200',
    'fd00:ec2::254',
    'metadata',
    'metadata.google.internal',
    'metadata.goog',
    'node-1.metadata.google.internal',
    'a.b.metadata.google.internal',
    '[169.254.169.254]',
    '[metadata.google.internal]',
    'METADATA.GOOGLE.INTERNAL',
    'Metadata.Google.Internal',
  ];
  for (const host of blocked) {
    assert.equal(fam.familyMetadataHostname(host), true, `FAM-META-01 ${host}`);
  }
  const allowed = [
    'example.test',
    '8.8.8.8',
    '169.254.169.253',
    'metadata.google.internal.evil.test',
    'notmetadata.google.internal',
    '',
  ];
  for (const host of allowed) {
    assert.equal(fam.familyMetadataHostname(host), false, `FAM-META-01 ${host || 'empty'}`);
  }
});

test('FAM-META-02 createFamilyService：元数据地址即使 allowPrivate=true 也 400', async () => {
  for (const url of [
    'http://169.254.169.254/latest/meta-data',
    'https://metadata.google.internal/computeMetadata/v1',
    'http://node-1.metadata.google.internal/x',
    'http://[fd00:ec2::254]/x',
  ]) {
    await assert.rejects(
      fam.createFamilyService({ name: 'S419 元数据', url, allowPrivate: true }),
      (err) => {
        assert.equal(err.status, 400, `FAM-META-02 ${url} status`);
        assert.equal(err.message, '云元数据地址不允许探测');
        return true;
      },
    );
  }
  // 网络层零调用：校验在 fetch 之前完成。
  assert.deepEqual(fetchStub.log, [], 'FAM-META-02 未发起任何网络请求');
});

test('FAM-META-03 probeFamilyUrl：元数据目标返回 target_blocked，elapsedMs=0', async () => {
  const result = await fam.probeFamilyUrl('http://169.254.169.254/latest', {
    allowPrivate: true,
  });
  assert.deepEqual(Object.keys(result), ['status', 'httpStatus', 'elapsedMs', 'errorCode']);
  assert.deepEqual(result, {
    status: 'offline',
    httpStatus: 0,
    elapsedMs: 0,
    errorCode: 'target_blocked',
  });
  assert.deepEqual(fetchStub.log, [], 'FAM-META-03 未发起任何网络请求');
});

test('FAM-URL-01 assertFamilyUrl 经公共入口：协议/userinfo/非法 URL', async () => {
  await assert.rejects(
    fam.createFamilyService({ name: 'S419 协议', url: 'ftp://a.example.test/x' }),
    (err) => {
      assert.equal(err.status, 400);
      assert.equal(err.message, '服务 URL 只支持 http/https 地址');
      assert.equal(err.extra.field, 'url');
      return true;
    },
  );
  await assert.rejects(
    fam.createFamilyService({ name: 'S419 凭据', url: 'https://user:pass@a.example.test/x' }),
    (err) => {
      assert.equal(err.status, 400);
      assert.equal(err.message, '服务 URL 不能包含账号密码');
      return true;
    },
  );
  await assert.rejects(
    fam.createFamilyService({ name: 'S419 非法', url: '::not a url::' }),
    (err) => {
      assert.equal(err.status, 400);
      assert.equal(err.message, '服务 URL 不合法');
      return true;
    },
  );
});

test('FAM-URL-02 allowPrivate=false 走 SSRF 校验：localhost/字面私网/DNS 私网/DNS 失败', async () => {
  await assert.rejects(
    fam.createFamilyService({ name: 'S419 localhost', url: 'http://localhost:8080/x' }),
    (err) => {
      assert.equal(err.status, 400);
      assert.equal(err.message, '源地址 localhost 指向本地网络，已阻止');
      return true;
    },
  );
  await assert.rejects(
    fam.createFamilyService({ name: 'S419 回环', url: 'http://127.0.0.1:9/x' }),
    (err) => {
      assert.equal(err.status, 400);
      assert.equal(err.message, '源地址 127.0.0.1 指向内网，已阻止');
      return true;
    },
  );
  await assert.rejects(
    fam.createFamilyService({ name: 'S419 内网段', url: 'http://10.1.2.3/x' }),
    (err) => {
      assert.equal(err.status, 400);
      assert.equal(err.message, '源地址 10.1.2.3 指向内网，已阻止');
      return true;
    },
  );
  // 域名解析到私网地址同样阻止。
  dnsStub.set('private-s419.example.test', [{ address: '192.168.1.5', family: 4 }]);
  await assert.rejects(
    fam.createFamilyService({ name: 'S419 解析私网', url: 'https://private-s419.example.test/x' }),
    (err) => {
      assert.equal(err.status, 400);
      assert.equal(err.message, '源地址 private-s419.example.test 指向内网，已阻止');
      return true;
    },
  );
  // DNS 解析失败为 502。
  dnsStub.set('missing-s419.example.test', 'throw');
  await assert.rejects(
    fam.createFamilyService({ name: 'S419 DNS 失败', url: 'https://missing-s419.example.test/x' }),
    (err) => {
      assert.equal(err.status, 502);
      assert.equal(err.message, '无法解析源域名 missing-s419.example.test');
      return true;
    },
  );
  // allowPrivate=true 的非元数据私网地址放行，host 入库。
  const allowed = await fam.createFamilyService({
    name: 'S419 私网放行',
    url: 'http://127.0.0.1:9/x',
    allowPrivate: true,
  });
  assert.equal(allowed.host, '127.0.0.1:9');
});

test('FAM-REQ-01 探测请求语义：只读 GET、manual 重定向、每跳仅 UA 头', async () => {
  fetchStub.handler = async (url) => {
    if (url === 'https://hop1-s419.example.test/a') {
      return redirectResponse('/b');
    }
    if (url === 'https://hop1-s419.example.test/b') {
      return redirectResponse('https://hop2-s419.example.test/c');
    }
    return textResponse('ok');
  };
  const result = await fam.probeFamilyUrl('https://hop1-s419.example.test/a');
  assert.deepEqual(
    [result.status, result.httpStatus, result.errorCode],
    ['online', 200, ''],
    'FAM-REQ-01 两跳后 200',
  );
  assert.deepEqual(
    fetchStub.log.map((entry) => entry.url),
    [
      'https://hop1-s419.example.test/a',
      'https://hop1-s419.example.test/b',
      'https://hop2-s419.example.test/c',
    ],
    'FAM-REQ-01 每跳 URL 顺序（相对地址按当前 URL 解析）',
  );
  for (const entry of fetchStub.log) {
    assert.equal(entry.options.method, 'GET', 'FAM-REQ-01 method=GET');
    assert.equal(entry.options.redirect, 'manual', 'FAM-REQ-01 redirect=manual');
    assert.deepEqual(
      entry.options.headers,
      { 'user-agent': 'Sub-Deck-StatusProbe/1.0' },
      'FAM-REQ-01 请求头恰为 UA，无 Cookie/Authorization/自定义头',
    );
  }
});

test('FAM-RED-01 3 跳内跟随、第 4 跳 redirect_limit、非法 location redirect_blocked', async () => {
  fetchStub.handler = async (url) => {
    if (url.endsWith('/r4')) return redirectResponse('https://final-s419.example.test/ok');
    return redirectResponse(`${url}x`);
  };
  const ok = await fam.probeFamilyUrl('https://red-s419.example.test/r');
  assert.equal(ok.errorCode, 'redirect_limit', 'FAM-RED-01 第 4 跳被拒');
  assert.equal(ok.status, 'offline');
  assert.equal(ok.httpStatus, 0);
  assert.equal(fetchStub.log.length, 4, 'FAM-RED-01 3 次跟随 + 1 次拒绝');

  fetchStub.clearLog();
  fetchStub.handler = async () => redirectResponse('http://[invalid-location');
  const invalid = await fam.probeFamilyUrl('https://red-s419.example.test/a');
  assert.deepEqual(
    [invalid.status, invalid.httpStatus, invalid.errorCode],
    ['offline', 0, 'redirect_blocked'],
    'FAM-RED-01 非法 location',
  );
  assert.equal(fetchStub.log.length, 1);
});

test('FAM-RED-02 每跳重验：跳向元数据/私网（allowPrivate=false）返回 redirect_blocked', async () => {
  fetchStub.handler = async () =>
    redirectResponse('http://169.254.169.254/latest', { status: 301 });
  const toMetadata = await fam.probeFamilyUrl('https://hop-s419.example.test/a', {
    allowPrivate: true,
  });
  assert.equal(toMetadata.errorCode, 'redirect_blocked', 'FAM-RED-02 跳向元数据被拒');

  fetchStub.clearLog();
  fetchStub.handler = async () => redirectResponse('http://127.0.0.1:9/x');
  const toPrivate = await fam.probeFamilyUrl('https://hop-s419.example.test/a');
  assert.equal(
    toPrivate.errorCode,
    'redirect_blocked',
    'FAM-RED-02 跳向私网（allowPrivate=false）被拒',
  );

  fetchStub.clearLog();
  fetchStub.handler = async () => new Response(null, { status: 301, headers: {} });
  const noLocation = await fam.probeFamilyUrl('https://hop-s419.example.test/a');
  assert.deepEqual(
    [noLocation.status, noLocation.httpStatus, noLocation.errorCode],
    ['online', 301, ''],
    'FAM-RED-02 3xx 无 location 走状态分类（2xx-3xx online）',
  );
});

test('FAM-TIME-01 总预算 5s：跨跳推进超时返回 timeout，elapsedMs 确定性', async (t) => {
  const START = Date.parse('2026-11-21T12:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date'], now: START });
  try {
    fetchStub.handler = async () => {
      t.mock.timers.tick(2000);
      return redirectResponse('https://slow-s419.example.test/next');
    };
    const result = await fam.probeFamilyUrl('https://slow-s419.example.test/start');
    assert.deepEqual(
      [result.status, result.httpStatus, result.elapsedMs, result.errorCode],
      ['offline', 0, 6000, 'timeout'],
      'FAM-TIME-01 3 跳各 2s 超过 5s 总预算',
    );
  } finally {
    t.mock.timers.reset();
  }
});

test('FAM-TIME-02 单跳 AbortError：真实 5s 预算耗尽返回 timeout', { timeout: 20_000 }, async () => {
  fetchStub.handler = (url, options) =>
    new Promise((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => {
        const err = new Error('This operation was aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  const result = await fam.probeFamilyUrl('https://hang-s419.example.test/never');
  assert.equal(result.status, 'offline');
  assert.equal(result.httpStatus, 0);
  assert.ok(result.elapsedMs >= 5000, 'FAM-TIME-02 5s 预算耗尽');
  assert.equal(result.errorCode, 'timeout');
});

test('FAM-BODY-01 64KB 截断：到达上限即取消流，不读完整响应体', async () => {
  const { response, state } = trackingBodyResponse(96 * 1024);
  fetchStub.handler = async () => response;
  const result = await fam.probeFamilyUrl('https://big-s419.example.test/big');
  assert.equal(fam.FAMILY_CHECK_MAX_BYTES, 64 * 1024, 'FAM-BODY-01 上限常量 64KB');
  assert.equal(result.status, 'online', 'FAM-BODY-01 截断不影响状态判定');
  assert.equal(result.errorCode, '');
  assert.equal(state.cancelled, true, 'FAM-BODY-01 未消费的响应体被主动取消');
  assert.ok(state.delivered < 96 * 1024, 'FAM-BODY-01 未读取完整 96KB');
});

test('FAM-CLS-01 状态分类：2xx-3xx online、401/403 auth、其他 error', async () => {
  const cases = [
    [200, 'online'],
    [204, 'online'],
    [401, 'auth'],
    [403, 'auth'],
    [404, 'error'],
    [500, 'error'],
  ];
  for (const [status, expected] of cases) {
    fetchStub.clearLog();
    // 204 等 null-body 状态码不能携带响应体。
    fetchStub.handler = async () =>
      status === 204 || status === 304
        ? new Response(null, { status })
        : textResponse('x', { status });
    const result = await fam.probeFamilyUrl('https://cls-s419.example.test/x');
    assert.deepEqual(Object.keys(result), ['status', 'httpStatus', 'elapsedMs', 'errorCode']);
    assert.equal(result.status, expected, `FAM-CLS-01 HTTP ${status}`);
    assert.equal(result.httpStatus, status);
    assert.equal(result.errorCode, '');
  }
});

test('FAM-CLS-02 fetch 异常分类：dns/tls/network', async () => {
  const cases = [
    [{ code: 'ENOTFOUND' }, 'dns'],
    [{ code: 'EAI_AGAIN' }, 'dns'],
    [{ code: 'ERR_TLS_CERT_ALTNAME_INVALID' }, 'tls'],
    [{ code: 'SELF_SIGNED_CERT_IN_CHAIN' }, 'tls'],
    [{ code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }, 'tls'],
    [{ code: 'ECONNRESET' }, 'network'],
  ];
  for (const [props, expected] of cases) {
    fetchStub.clearLog();
    fetchStub.handler = async () => {
      throw Object.assign(new Error(`stub ${props.code}`), props);
    };
    const result = await fam.probeFamilyUrl('https://err-s419.example.test/x');
    assert.equal(result.errorCode, expected, `FAM-CLS-02 ${props.code}`);
    assert.equal(result.status, 'offline');
    assert.equal(result.httpStatus, 0);
  }
  // err.cause.code 分支同样生效。
  fetchStub.clearLog();
  fetchStub.handler = async () => {
    throw Object.assign(new Error('wrapped'), { cause: { code: 'ENOTFOUND' } });
  };
  const viaCause = await fam.probeFamilyUrl('https://err-s419.example.test/x');
  assert.equal(viaCause.errorCode, 'dns', 'FAM-CLS-02 cause.code');
});

test('FAM-URL-03 probeFamilyUrl 入口校验：协议/userinfo/私网（allowPrivate=false）→ target_blocked', async () => {
  const cases = [
    'ftp://a.example.test/x',
    'https://user:pass@a.example.test/x',
    'http://127.0.0.1:9/x',
  ];
  for (const url of cases) {
    const result = await fam.probeFamilyUrl(url);
    assert.deepEqual(
      [result.status, result.httpStatus, result.errorCode],
      ['offline', 0, 'target_blocked'],
      `FAM-URL-03 ${url}`,
    );
  }
  assert.deepEqual(fetchStub.log, [], 'FAM-URL-03 入口校验失败不发起网络请求');
});

test('FAM-COOL-01 手动全检 60s 冷却：429 + retryAfterSeconds 与解锁边界', async (t) => {
  const START = Date.parse('2026-11-21T13:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date'], now: START });
  try {
    const first = await fam.checkAllFamilyServices({ manual: true });
    assert.deepEqual(
      Object.keys(first),
      ['checked', 'online', 'auth', 'error', 'offline', 'at'],
      'FAM-COOL-01 汇总键序',
    );
    assert.equal(first.checked, 0, 'FAM-COOL-01 空服务列表');

    await assert.rejects(fam.checkAllFamilyServices({ manual: true }), (err) => {
      assert.equal(err.status, 429);
      assert.equal(err.message, '全部检查过于频繁，请稍后再试');
      assert.equal(err.extra.retryAfterSeconds, 60);
      return true;
    });
    t.mock.timers.tick(59_999);
    await assert.rejects(fam.checkAllFamilyServices({ manual: true }), (err) => {
      assert.equal(err.status, 429);
      assert.equal(err.extra.retryAfterSeconds, 1, 'FAM-COOL-01 边界 59_999ms 剩余 1s');
      return true;
    });
    t.mock.timers.tick(1);
    const unlocked = await fam.checkAllFamilyServices({ manual: true });
    assert.equal(unlocked.checked, 0, 'FAM-COOL-01 60_000ms 整解锁');

    // 复位钩子仅测试使用：复位后立即可再检。
    fam.checkAllFamilyServices({ manual: true }).catch(() => {});
    await assert.rejects(fam.checkAllFamilyServices({ manual: true }));
    fam.resetFamilyCheckAllLimitForTest();
    const afterReset = await fam.checkAllFamilyServices({ manual: true });
    assert.equal(afterReset.checked, 0, 'FAM-COOL-01 复位限频');
  } finally {
    t.mock.timers.reset();
    fam.resetFamilyCheckAllLimitForTest();
  }
});

test('FAM-COOL-02 全局探测开关关闭：手动与非手动全检均 400', async () => {
  fam.setFamilyProbeEnabled(false);
  try {
    await assert.rejects(fam.checkAllFamilyServices({ manual: true }), (err) => {
      assert.equal(err.status, 400);
      assert.equal(err.message, '全局探测开关已关闭');
      return true;
    });
    assert.deepEqual(
      await fam.runDueFamilyChecks(),
      { checked: 0, skipped: 0 },
      'FAM-COOL-02 调度路径直接返回',
    );
  } finally {
    fam.setFamilyProbeEnabled(true);
  }
});

test('FAM-DUE-01 runDueFamilyChecks 单飞：并发第二次 busy，完成后标志复位', async () => {
  await createFamilySvc({ url: 'https://due-s419.example.test/a' });
  let releaseFetch;
  fetchStub.handler = () =>
    new Promise((resolve) => {
      releaseFetch = resolve;
    });
  const first = fam.runDueFamilyChecks();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(fetchStub.log.length >= 1, 'FAM-DUE-01 首轮已发起探测');

  const busy = await fam.runDueFamilyChecks();
  assert.deepEqual(Object.keys(busy), ['checked', 'skipped', 'busy'], 'FAM-DUE-01 busy 返回键序');
  assert.deepEqual(busy, { checked: 0, skipped: 0, busy: true });

  releaseFetch(textResponse('ok'));
  const done = await first;
  assert.equal(done.checked, 1, 'FAM-DUE-01 首轮完成 1 条');

  // 标志复位：间隔未到，再次运行不再 busy。
  const again = await fam.runDueFamilyChecks();
  assert.equal(again.busy, undefined, 'FAM-DUE-01 无 busy 键');
  assert.equal(again.checked, 0, 'FAM-DUE-01 未到期不再检查');
});

test('FAM-SCHED-01 startFamilyChecks 单例 timer、stop 清理', () => {
  const noopRun = async () => ({ checked: 0, skipped: 0 });
  const first = fam.startFamilyChecks({ tickMs: 3_600_000, run: noopRun });
  const second = fam.startFamilyChecks({ tickMs: 3_600_000, run: noopRun });
  assert.equal(first === second, true, 'FAM-SCHED-01 二次启动返回同一 timer');
  fam.stopFamilyChecks();
  const third = fam.startFamilyChecks({ tickMs: 3_600_000, run: noopRun });
  assert.equal(third === first, false, 'FAM-SCHED-01 stop 后重启创建新 timer');
  fam.stopFamilyChecks();
  fam.stopFamilyChecks();
});

test('FAM-CHECK-01 checkServiceRow 不保存响应体/地址/请求头；结果键集受限', async () => {
  const service = await createFamilySvc({ url: 'https://chk-s419.example.test/x' });
  fetchStub.handler = async () => textResponse('secret-body-s419-not-saved');
  const result = await fam.checkFamilyService(service.id);
  assert.deepEqual(
    Object.keys(result),
    ['serviceId', 'name', 'status', 'httpStatus', 'elapsedMs', 'errorCode', 'checkedAt'],
    'FAM-CHECK-01 检查结果键序（无 body/url/headers 键）',
  );
  assert.equal(result.serviceId, service.id);
  assert.equal(result.status, 'online');

  const history = fam.listFamilyChecks(service.id);
  assert.equal(history.length, 1);
  assert.deepEqual(
    Object.keys(history[0]),
    ['status', 'httpStatus', 'elapsedMs', 'errorCode', 'checkedAt'],
    'FAM-CHECK-01 历史记录键序（无 body/url/headers 键）',
  );
  const historyDump = JSON.stringify(history);
  assert.equal(
    historyDump.includes('secret-body-s419-not-saved'),
    false,
    'FAM-CHECK-01 响应体不入历史',
  );
  assert.equal(historyDump.includes('chk-s419.example.test'), false, 'FAM-CHECK-01 地址不入历史');
  assertNoSecrets(historyDump, 'FAM-CHECK-01');
});
