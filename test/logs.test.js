import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-logs-test-'));
process.env.DATA_DIR = dataDir;
// S6-Opt-3：既有统计用例在关闭缓存下运行（缓存开启路径由 traffic-stats-cache.test.js 覆盖）。
process.env.SUB_DECK_STATS_CACHE = '0';

const {
  ACCESS_RETENTION_DAYS,
  AUDIT_RETENTION_DAYS,
  buildBuckets,
  flushAccessLogs,
  getResourceAvailability,
  getTrafficStats,
  listAccessLogs,
  listAuditLogs,
  pruneLogs,
  recordAccessLog,
  recordAuditLog,
  setAccessContext,
  startLogRetention,
  trackAccess,
} = await import('../src/logs.js');
const { createLogger } = await import('../src/infra/logger.js');
const { db, setSetting } = await import('../src/db.js');
const {
  readLogRetentionDays,
  readStoredLogRetentionDays,
  updateSettings,
} = await import('../src/settings.js');

test.after(() => {
  delete process.env.TRUST_PROXY;
  try {
    db.close();
  } catch {
    /* already closed */
  }
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* Windows 下偶发文件锁，保留临时目录即可 */
  }
});

function resetLogs() {
  // 访问日志是异步批量落库的：先强制写掉队列，清表后状态才确定。
  flushAccessLogs();
  db.exec('DELETE FROM access_logs; DELETE FROM audit_logs;');
}

function accessRow(overrides = {}) {
  return {
    kind: 'subscription',
    targetType: 'aggregate',
    targetId: 1,
    targetName: '演示订阅',
    slug: 'demo',
    variant: 'clash-meta',
    method: 'GET',
    path: '/sub/demo',
    status: 200,
    bytes: 100,
    ...overrides,
  };
}

test('buildBuckets 生成完整且对齐的时间桶', () => {
  const now = new Date(2026, 2, 10, 15, 30, 0).getTime();
  // 桶边界现在由客户端上报的 tz 决定（不再隐式依赖进程本地时区）；
  // 显式传入本机偏移后，墙钟期望值与旧的本地时间行为完全一致。
  const tz = -new Date(now).getTimezoneOffset();

  const hours = buildBuckets('24h', now, tz);
  assert.equal(hours.length, 24);
  assert.equal(hours[0].label, '16:00');
  assert.equal(hours[23].label, '15:00');

  const week = buildBuckets('7d', now, tz);
  assert.equal(week.length, 7);
  assert.equal(week[0].label, '03-04');
  assert.equal(week[6].label, '03-10');

  const month = buildBuckets('30d', now, tz);
  assert.equal(month.length, 30);
  assert.equal(month[29].label, '03-10');
});

function seedTrafficWindowRows() {
  resetLogs();
  const now = new Date(2026, 2, 10, 15, 30, 0).getTime();
  const first = new Date(now);
  first.setMinutes(0, 0, 0);
  first.setHours(first.getHours() - 23);

  recordAccessLog(
    accessRow({
      createdAt: new Date(first.getTime() + 60 * 1000).toISOString(),
      targetId: 3,
      targetName: '窗口起点',
      slug: 'edge',
      bytes: 300,
    })
  );
  // 窗口起点前 1ms 的请求只能排除在统计之外。
  recordAccessLog(
    accessRow({
      createdAt: new Date(first.getTime() - 1).toISOString(),
      targetId: 4,
      targetName: '窗口外',
      bytes: 999,
    })
  );
  recordAccessLog(
    accessRow({
      createdAt: new Date(now - 30 * 60 * 1000).toISOString(),
      bytes: 1000,
    })
  );
  recordAccessLog(
    accessRow({
      createdAt: new Date(now - 90 * 60 * 1000).toISOString(),
      bytes: 500,
      status: 502,
    })
  );
  recordAccessLog(
    accessRow({
      createdAt: new Date(now - 2 * 60 * 60 * 1000).toISOString(),
      kind: 'ai',
      targetType: 'aggregate',
      targetId: 2,
      targetName: 'AI 聚合',
      slug: 'ai',
      variant: '/v1/messages',
      path: '/cc/ai/v1/messages',
      bytes: 200,
    })
  );
  return { now, first };
}

function assertTrafficWindowStats(now, first) {
  const stats = getTrafficStats({ range: '24h', now, tzMinutes: -new Date(now).getTimezoneOffset() });
  assert.equal(stats.range, '24h');
  assert.equal(new Date(stats.since).getTime(), first.getTime());
  assert.equal(stats.totals.requests, 4);
  assert.equal(stats.totals.bytes, 2000);
  assert.equal(stats.totals.errors, 1);
  assert.equal(stats.totals.targets, 3);
  assert.equal(stats.totals.aiRequests, 1);
  assert.equal(stats.series.length, 24);
  assert.equal(stats.series.reduce((sum, point) => sum + point.requests, 0), 4);
  assert.equal(stats.series.reduce((sum, point) => sum + point.bytes, 0), 2000);
  assert.equal(stats.series.reduce((sum, point) => sum + point.errors, 0), 1);
  assert.equal(stats.kinds[0].kind, 'subscription');
  assert.equal(stats.kinds[0].requests, 3);
  assert.equal(stats.kinds[0].bytes, 1800);
  assert.equal(stats.targets[0].targetId, 1);
  assert.equal(stats.targets[0].requests, 2);
  assert.equal(stats.targets[0].bytes, 1500);
  assert.equal(stats.targets.length, 3);
  assert.ok(stats.variants.some((item) => item.kind === 'ai' && item.variant === '/v1/messages'));
}

test('24 小时统计的总量与图表窗口一致', () => {
  const { now, first } = seedTrafficWindowRows();
  assertTrafficWindowStats(now, first);
});

test('7 天与 30 天统计按本地日窗口筛选', () => {
  resetLogs();
  const now = new Date(2026, 2, 10, 12, 0, 0).getTime();

  recordAccessLog(
    accessRow({ createdAt: new Date(2026, 2, 8, 12, 0, 0).toISOString(), bytes: 10 })
  );
  recordAccessLog(
    accessRow({ createdAt: new Date(2026, 2, 2, 12, 0, 0).toISOString(), bytes: 20 })
  );

  const tz = -new Date(now).getTimezoneOffset();
  const week = getTrafficStats({ range: '7d', now, tzMinutes: tz });
  assert.equal(week.totals.requests, 1);
  assert.equal(week.totals.bytes, 10);
  assert.equal(new Date(week.since).getTime(), new Date(2026, 2, 4, 0, 0, 0).getTime());
  assert.equal(week.series.length, 7);

  const month = getTrafficStats({ range: '30d', now, tzMinutes: tz });
  assert.equal(month.totals.requests, 2);
  assert.equal(month.totals.bytes, 30);
  assert.equal(month.series.length, 30);
});

test('24h 分桶按客户端时区偏移：同一条数据在 tz=480 / tz=0 / tz=-330 落不同小时桶', () => {
  resetLogs();
  // 生产容器 TZ=UTC 时旧实现按 UTC 分桶、前端按浏览器本地时间显示，相差 8 小时。
  const now = Date.parse('2026-11-04T20:00:00.000Z'); // 北京时间 2026-11-05 04:00
  recordAccessLog(accessRow({ createdAt: '2026-11-04T18:30:00.000Z', bytes: 10 }));

  // tz=480（东八区）：18:30Z = 北京时间次日 02:30 → 落 02:00 桶。
  const beijing = getTrafficStats({ range: '24h', now, tzMinutes: 480 });
  assert.equal(beijing.totals.requests, 1);
  const bjBucket = beijing.series.find((point) => point.requests > 0);
  assert.equal(bjBucket.label, '02:00');
  assert.equal(bjBucket.bucket, '2026-11-05T02');

  // tz=0（默认，向后兼容不带 tz 的老客户端）：落 18:00 桶。
  const utc = getTrafficStats({ range: '24h', now, tzMinutes: 0 });
  assert.equal(utc.totals.requests, 1);
  const utcBucket = utc.series.find((point) => point.requests > 0);
  assert.equal(utcBucket.label, '18:00');
  assert.equal(utcBucket.bucket, '2026-11-04T18');

  // 负偏移同样对齐（UTC-05:30 → 13:00 桶），验证 '±HH:MM' 修饰符两个方向都工作。
  const minus = getTrafficStats({ range: '24h', now, tzMinutes: -330 });
  const minusBucket = minus.series.find((point) => point.requests > 0);
  assert.equal(minusBucket.label, '13:00');
  assert.equal(minusBucket.bucket, '2026-11-04T13');

  // 每个偏移下 SQL 分桶都必须命中 JS 生成的桶键（错位一格图表就全空）。
  for (const stats of [beijing, utc, minus]) {
    assert.equal(stats.series.reduce((sum, point) => sum + point.requests, 0), 1);
  }
});

test('7d 按天分桶以客户端时区归属：北京时间 0-8 点的请求 tz=480 归今天、tz=0 归昨天', () => {
  resetLogs();
  const now = Date.parse('2026-11-04T10:00:00.000Z'); // 北京时间 2026-11-04 18:00
  // 北京时间 2026-11-04 04:00（凌晨 0-8 点档）= UTC 2026-11-03 20:00。
  recordAccessLog(accessRow({ createdAt: '2026-11-03T20:00:00.000Z', bytes: 10 }));

  const beijing = getTrafficStats({ range: '7d', now, tzMinutes: 480 });
  assert.equal(beijing.totals.requests, 1);
  const bjBucket = beijing.series.find((point) => point.requests > 0);
  assert.equal(bjBucket.bucket, '2026-11-04', 'tz=480 下应归属北京时间当天');
  assert.equal(bjBucket.label, '11-04');

  const utc = getTrafficStats({ range: '7d', now, tzMinutes: 0 });
  assert.equal(utc.totals.requests, 1);
  const utcBucket = utc.series.find((point) => point.requests > 0);
  assert.equal(utcBucket.bucket, '2026-11-03', 'tz=0 下同一请求归属 UTC 前一天');
  assert.equal(utcBucket.label, '11-03');
});

test('非法 tz 回落 0（UTC）且不抛错', () => {
  resetLogs();
  const now = Date.parse('2026-11-04T20:00:00.000Z');
  recordAccessLog(accessRow({ createdAt: '2026-11-04T18:30:00.000Z', bytes: 10 }));
  const baseline = getTrafficStats({ range: '24h', now, tzMinutes: 0 });
  const shape = (stats) => stats.series.map((point) => [point.bucket, point.requests, point.bytes]);

  for (const invalid of ['abc', 100000, -2000, null, undefined, '480.5', NaN, {}]) {
    const stats = getTrafficStats({ range: '24h', now, tzMinutes: invalid });
    assert.deepEqual(shape(stats), shape(baseline), `tz=${String(invalid)} 应回落 UTC`);
  }
  // 合法边界值不回落：±1439 分钟是有效时区偏移。
  const edge = getTrafficStats({ range: '24h', now, tzMinutes: 1439 });
  const edgeBucket = edge.series.find((point) => point.requests > 0);
  assert.equal(edgeBucket.bucket, '2026-11-05T18'); // 18:30Z + 23:59 = 次日 18:29
});

test('字符串形式的合法 tz（查询参数原样透传）按整数解析', () => {
  resetLogs();
  const now = Date.parse('2026-11-04T20:00:00.000Z');
  recordAccessLog(accessRow({ createdAt: '2026-11-04T18:30:00.000Z', bytes: 10 }));
  // server.js 把 query.get('tz') 的字符串原样传进来，'480' 与 ' 480 ' 都应生效。
  const stats = getTrafficStats({ range: '24h', now, tzMinutes: '480' });
  const bucket = stats.series.find((point) => point.requests > 0);
  assert.equal(bucket.bucket, '2026-11-05T02');
  const padded = getTrafficStats({ range: '24h', now, tzMinutes: ' 480 ' });
  assert.equal(
    padded.series.find((point) => point.requests > 0).bucket,
    '2026-11-05T02'
  );
});

function seedAccessLogPages() {
  resetLogs();
  const now = Date.now();

  for (let i = 0; i < 12; i += 1) {
    recordAccessLog(
      accessRow({
        createdAt: new Date(now - i * 1000).toISOString(),
        targetId: i + 10,
        targetName: `Alpha ${i}`,
        slug: `alpha-${i}`,
        path: '/sub/alpha',
        bytes: 100 + i,
      })
    );
  }
  recordAccessLog(
    accessRow({
      createdAt: new Date(now - 20 * 1000).toISOString(),
      kind: 'tvbox',
      targetId: 30,
      targetName: 'Beta TV',
      slug: 'beta',
      path: '/tvbox/beta.json',
      variant: 'tvbox-multi',
      status: 502,
    })
  );
  recordAccessLog(
    accessRow({
      createdAt: new Date(now - 30 * 1000).toISOString(),
      kind: 'ai',
      targetId: 31,
      targetName: '100% Node',
      slug: 'percent',
      path: '/cc/percent/v1/messages',
      variant: '/v1/messages',
      status: 500,
    })
  );
  recordAccessLog(
    accessRow({
      createdAt: new Date(now - 40 * 1000).toISOString(),
      kind: 'ai',
      targetId: 32,
      targetName: '100x Node',
      slug: 'plain',
      path: '/cc/plain/v1/messages',
      variant: '/v1/messages',
      status: 200,
    })
  );
  return now;
}

function assertAccessLogFiltering(now) {
  const all = listAccessLogs({ pageSize: 10, now });
  assert.equal(all.total, 15);
  assert.equal(all.totalPages, 2);
  assert.equal(all.items.length, 10);
  assert.equal(all.items[0].targetName, 'Alpha 0');

  const second = listAccessLogs({ page: 2, pageSize: 10, now });
  assert.equal(second.page, 2);
  assert.equal(second.items.length, 5);

  const clamped = listAccessLogs({ page: 99, pageSize: 10, now });
  assert.equal(clamped.page, 2);
  assert.equal(clamped.totalPages, 2);

  const tvbox = listAccessLogs({ kind: 'tvbox', now });
  assert.equal(tvbox.total, 1);
  assert.equal(tvbox.items[0].targetName, 'Beta TV');

  const errors = listAccessLogs({ status: 'error', now });
  assert.equal(errors.total, 2);
  assert.ok(errors.items.every((item) => item.status >= 400));

  assert.equal(listAccessLogs({ q: '100%', now }).total, 1);
  assert.equal(listAccessLogs({ q: '100', now }).total, 2);
  assert.equal(listAccessLogs({ q: 'beta', now }).total, 1);
  assert.equal(listAccessLogs({ q: '/sub/alpha', now }).total, 12);

  // 非法筛选值回退到默认值，而不是拼接进 SQL。
  const fallback = listAccessLogs({ kind: 'DROP TABLE', status: 'weird', now });
  assert.equal(fallback.total, 15);
}

test('访问日志筛选、搜索转义与分页', () => {
  const now = seedAccessLogPages();
  assertAccessLogFiltering(now);
});

function assertFinishedAccessLog(fakeRequest, fakeResponse) {
  const req = fakeRequest();
  const res = fakeResponse();
  trackAccess(req, res);
  setAccessContext(res, {
    kind: 'subscription',
    targetType: 'aggregate',
    targetId: 9,
    targetName: '演示订阅',
    slug: 'demo',
    variant: 'clash-meta',
  });
  setAccessContext(res, { detail: { model: 'demo-model' } });
  res.statusCode = 206;
  res.socket.bytesWritten = 460;
  res.emit('finish');
  // 正常响应后 close 事件不应重复写入。
  res.emit('close');

  const listed = listAccessLogs({ now: Date.now() });
  assert.equal(listed.total, 1);
  const item = listed.items[0];
  assert.equal(item.path, '/sub/demo');
  assert.equal(item.status, 206);
  assert.equal(item.bytes, 360);
  assert.equal(item.ip, '10.0.0.1');
  assert.equal(item.userAgent, 'probe/1.0');
  assert.equal(item.detail.model, 'demo-model');
  assert.ok(!JSON.stringify(item).includes('super-secret-value'));
}

function assertAbortedAccessLog(fakeRequest, fakeResponse) {
  const abortedRes = fakeResponse();
  abortedRes.writableFinished = false;
  trackAccess(fakeRequest('/cc/demo/v1/messages?api_key=secret'), abortedRes);
  setAccessContext(abortedRes, {
    kind: 'ai',
    targetType: 'aggregate',
    targetId: 10,
    targetName: 'AI 演示',
    slug: 'demo',
  });
  abortedRes.socket.bytesWritten = 142;
  abortedRes.emit('close');

  const afterAbort = listAccessLogs({ now: Date.now() });
  assert.equal(afterAbort.total, 2);
  assert.equal(afterAbort.items[0].status, 499);
  assert.equal(afterAbort.items[0].bytes, 42);
  assert.ok(!JSON.stringify(afterAbort.items[0]).includes('secret'));
}

test('trackAccess 不记录查询串，并可用 bytesWritten 估算流量', () => {
  resetLogs();
  process.env.TRUST_PROXY = '127.0.0.1';

  function fakeRequest(url = '/sub/demo?token=super-secret-value') {
    return {
      method: 'GET',
      url,
      headers: {
        'user-agent': 'probe/1.0',
        'x-forwarded-for': '203.0.113.9, 10.0.0.1',
      },
      socket: { remoteAddress: '127.0.0.1' },
    };
  }

  function fakeResponse() {
    const res = new EventEmitter();
    res.statusCode = 200;
    res.writableFinished = true;
    res.socket = { bytesWritten: 100 };
    return res;
  }

  assertFinishedAccessLog(fakeRequest, fakeResponse);
  assertAbortedAccessLog(fakeRequest, fakeResponse);
});

test('访问日志脱敏：视频签名 ID 的编码写法与尾斜杠也不得泄漏 payload', () => {
  resetLogs();
  process.env.TRUST_PROXY = '127.0.0.1';
  const signature = 'B'.repeat(22);
  const token = `sdv1.eyJyIjoxLCJ1IjoidXBsb2FkIn0.${signature}`;
  const encodedToken = token.replaceAll('.', '%2E');
  const cases = [
    [`/cc/demo/v1/videos/${token}/content`, '/cc/demo/v1/videos/[signed]/content'],
    [`/cc/demo/v1/videos/${encodedToken}/content`, '/cc/demo/v1/videos/[signed]/content'],
    [`/cc/demo/v1/videos/${token}/content/`, '/cc/demo/v1/videos/[signed]/content'],
    [`/cc/demo/v1/videos/${encodedToken}`, '/cc/demo/v1/videos/[signed]'],
    [
      `/cc/demo/v1/videos/${token}/content/extra`,
      '/cc/demo/v1/videos/[signed]/content/extra',
    ],
    [
      `/cc/demo/v1/videos/${encodedToken}/content%0A`,
      '/cc/demo/v1/videos/[signed]/content',
    ],
    [
      `/cc/demo/v1/videos/${encodedToken}/content%00/extra`,
      '/cc/demo/v1/videos/[signed]/content/extra',
    ],
  ];
  for (const [url] of cases) {
    const req = {
      method: 'GET',
      url,
      headers: {},
      socket: { remoteAddress: '127.0.0.1' },
    };
    const res = new EventEmitter();
    res.statusCode = 200;
    res.writableFinished = true;
    res.socket = { bytesWritten: 0 };
    trackAccess(req, res);
    setAccessContext(res, { kind: 'ai', targetType: 'aggregate', slug: 'demo' });
    res.emit('finish');
  }
  const logged = listAccessLogs({ now: Date.now() });
  assert.equal(logged.total, cases.length);
  for (const item of logged.items) {
    assert.ok(!item.path.includes('sdv1.'), `日志泄漏签名 ID：${item.path}`);
    assert.ok(!item.path.includes('eyJyIjox'), `日志泄漏 payload：${item.path}`);
    assert.ok(!/[\u0000-\u001f\u007f]/.test(item.path), `日志含控制字符：${item.path}`); // eslint-disable-line no-control-regex -- 断言日志路径已剥离 C0 控制字符与 DEL，正则必须匹配控制字符
  }
  assert.deepEqual(
    logged.items.map((item) => item.path).sort(),
    cases.map(([, expectedPath]) => expectedPath).sort()
  );
  delete process.env.TRUST_PROXY;
});

test('缺少 kind 或 action 时不写入日志', () => {
  resetLogs();
  recordAccessLog({ targetType: 'aggregate' });
  recordAuditLog({ targetName: '无动作' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM access_logs').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get().n, 0);
});

test('recordAccessLog 异步落库：入队不写库，flush 或读接口时才提交', () => {
  resetLogs();
  recordAccessLog(accessRow({ targetName: '异步一' }));
  recordAccessLog(accessRow({ targetName: '异步二' }));
  // 同一轮事件循环内 setImmediate 还没执行，磁盘上应为空。
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM access_logs').get().n, 0);
  assert.equal(flushAccessLogs(), 2, 'flush 返回实际写入条数');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM access_logs').get().n, 2);

  // 队列里还有记录时，读接口查询前会自动 flush，保证写完立即可读。
  recordAccessLog(accessRow({ targetName: '异步三' }));
  assert.equal(listAccessLogs({ now: Date.now() }).total, 3);
  assert.equal(getTrafficStats({ range: '24h', now: Date.now() }).totals.requests, 3);
  // 空队列再 flush 不报错、返回 0。
  assert.equal(flushAccessLogs(), 0);
});

test('操作日志支持时间范围、搜索与分页', () => {
  resetLogs();
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;

  for (let i = 0; i < 10; i += 1) {
    recordAuditLog({
      createdAt: new Date(now - i * 1000).toISOString(),
      action: 'resource.update',
      targetType: 'resource',
      targetId: i + 1,
      targetName: `资源 ${i}`,
      detail: { fields: ['aiApiKey'], aiKeyChanged: true },
      username: 'admin',
      ip: '198.51.100.2',
      userAgent: 'probe/audit',
    });
  }
  recordAuditLog({
    createdAt: new Date(now - 20 * day).toISOString(),
    action: 'auth.login_failed',
    targetType: 'auth',
    targetName: 'attacker',
    username: 'attacker',
    ip: '198.51.100.3',
  });
  recordAuditLog({
    createdAt: new Date(now - 400 * day).toISOString(),
    action: 'auth.login',
    targetType: 'auth',
    targetName: 'old-admin',
    username: 'admin',
  });

  const recent = listAuditLogs({ pageSize: 10, now });
  assert.equal(recent.total, 11);
  assert.equal(recent.totalPages, 2);
  assert.equal(recent.items.length, 10);
  assert.equal(recent.items[0].targetName, '资源 0');
  assert.deepEqual(recent.items[0].detail.fields, ['aiApiKey']);
  assert.equal(recent.items[0].detail.aiKeyChanged, true);

  assert.equal(listAuditLogs({ page: 2, pageSize: 10, now }).items.length, 1);
  assert.equal(listAuditLogs({ page: 99, pageSize: 10, now }).page, 2);
  assert.equal(listAuditLogs({ range: '7d', now }).total, 10);
  assert.equal(listAuditLogs({ range: 'all', now }).total, 12);

  assert.equal(listAuditLogs({ q: 'attacker', now }).total, 1);
  assert.equal(listAuditLogs({ q: 'auth.login_failed', now }).total, 1);
  assert.equal(listAuditLogs({ q: 'aiKeyChanged', now }).total, 10);
});

test('pruneLogs 按保留期清理访问日志与操作日志', () => {
  resetLogs();
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;

  // 保留期常量与页脚文案保持一致。
  assert.equal(ACCESS_RETENTION_DAYS, 90);
  assert.equal(AUDIT_RETENTION_DAYS, 365);

  recordAccessLog(
    accessRow({ createdAt: new Date(now - 91 * day).toISOString(), targetName: '过期访问' })
  );
  recordAccessLog(
    accessRow({ createdAt: new Date(now - 89 * day).toISOString(), targetName: '保留访问' })
  );
  recordAuditLog({
    createdAt: new Date(now - 366 * day).toISOString(),
    action: 'auth.login',
    targetName: '过期操作',
  });
  recordAuditLog({
    createdAt: new Date(now - 364 * day).toISOString(),
    action: 'auth.login',
    targetName: '保留操作',
  });

  assert.deepEqual(pruneLogs(now), { access: 1, audit: 1 });
  assert.equal(
    db.prepare('SELECT target_name FROM access_logs').get().target_name,
    '保留访问'
  );
  assert.equal(db.prepare('SELECT target_name FROM audit_logs').get().target_name, '保留操作');
});

/* ------------------------- 1.13.0 AI 日志改造 ------------------------- */

test('recordAccessLog 落库 AI 消耗指标列，越界值收敛、超长截断', () => {
  resetLogs();
  recordAccessLog(
    accessRow({
      kind: 'ai',
      targetName: 'AI 聚合',
      slug: 'ai',
      path: '/cc/ai/v1/messages',
      variant: '/v1/messages',
      model: 'claude-sonnet-4-5',
      upstreamModel: 'claude-sonnet-4-5-20260929',
      inputTokens: 1234,
      outputTokens: 567,
      isStream: true,
      firstByteMs: 890,
      detail: { request_type: 'messages', cache: { read_tokens: 10, creation_tokens: 5 } },
    })
  );
  recordAccessLog(
    accessRow({
      kind: 'ai',
      targetName: 'AI 聚合',
      slug: 'ai',
      model: 'x'.repeat(200),
      inputTokens: -5,
      outputTokens: 1.6,
      firstByteMs: -100,
    })
  );

  const { items } = listAccessLogs({ now: Date.now() });
  const full = items.find((item) => item.model === 'claude-sonnet-4-5');
  assert.equal(full.upstreamModel, 'claude-sonnet-4-5-20260929');
  assert.equal(full.inputTokens, 1234);
  assert.equal(full.outputTokens, 567);
  assert.equal(full.isStream, true);
  assert.equal(full.firstByteMs, 890);
  assert.deepEqual(full.detail.cache, { read_tokens: 10, creation_tokens: 5 });

  const clamped = items.find((item) => item.model.startsWith('xxx'));
  assert.equal(clamped.model.length, 120, 'model 超长截断到 120');
  assert.equal(clamped.inputTokens, 0, '负数归零');
  assert.equal(clamped.outputTokens, 2, '小数四舍五入');
  assert.equal(clamped.firstByteMs, 0);
  assert.equal(clamped.isStream, false);
});

test('历史行（无 AI 指标）返回默认值，列表与统计不报错', () => {
  resetLogs();
  const now = Date.now();
  // 模拟 1.12.x 老数据：INSERT 不带新列，全靠列默认值。
  db.prepare(
    "INSERT INTO access_logs (created_at, kind, target_type, target_name, slug, path, status, bytes) VALUES (?, 'ai', 'aggregate', '旧网关', 'legacy', '/cc/legacy/v1/messages', 200, 10)"
  ).run(new Date(now - 1000).toISOString());

  const { items } = listAccessLogs({ now });
  assert.equal(items.length, 1);
  assert.equal(items[0].model, '');
  assert.equal(items[0].upstreamModel, '');
  assert.equal(items[0].inputTokens, 0);
  assert.equal(items[0].outputTokens, 0);
  assert.equal(items[0].isStream, false);
  assert.equal(items[0].firstByteMs, 0);

  const stats = getTrafficStats({ range: '24h', now });
  assert.equal(stats.ai.requests, 1);
  assert.deepEqual(stats.ai.tokens, {
    input: 0,
    output: 0,
    billableInput: 0,
    cacheRead: 0,
    cacheWrite: 0,
    total: 0,
  });
  assert.equal(stats.ai.avgFirstByteMs, 0);
});

test('listAccessLogs 支持模型精确过滤与只看流式', () => {
  resetLogs();
  const now = Date.now();
  recordAccessLog(accessRow({ kind: 'ai', model: 'model-a', isStream: true, targetName: 'A1' }));
  recordAccessLog(accessRow({ kind: 'ai', model: 'model-a', isStream: false, targetName: 'A2' }));
  recordAccessLog(accessRow({ kind: 'ai', model: 'model-b', isStream: true, targetName: 'B1' }));
  recordAccessLog(accessRow({ kind: 'subscription', targetName: 'S1' }));

  assert.equal(listAccessLogs({ model: 'model-a', now }).total, 2);
  assert.equal(listAccessLogs({ kind: 'ai', model: 'model-b', now }).total, 1);
  assert.equal(listAccessLogs({ model: 'model-b', now }).items[0].targetName, 'B1');
  // 只看流式
  assert.equal(listAccessLogs({ kind: 'ai', stream: '1', now }).total, 2);
  assert.equal(listAccessLogs({ model: 'model-a', stream: '1', now }).total, 1);
  // 非法 stream 值不加过滤条件
  assert.equal(listAccessLogs({ stream: 'yes', now }).total, 4);
  assert.equal(listAccessLogs({ stream: '', now }).total, 4);
  // 非 AI 类型 model='' 不会被模型过滤命中
  assert.equal(listAccessLogs({ kind: 'subscription', model: 'model-a', now }).total, 0);
  // 响应带生效的保留天数（脚注文案用）
  assert.equal(listAccessLogs({ now }).retentionDays, 90);
});

function seedAiTrafficRows() {
  resetLogs();
  const now = Date.parse('2026-11-04T20:00:00.000Z'); // 北京时间 11-05 04:00
  const base = {
    kind: 'ai',
    targetType: 'aggregate',
    targetId: 7,
    targetName: 'AI 聚合',
    slug: 'ai',
    variant: '/v1/messages',
    path: '/cc/ai/v1/messages',
  };
  recordAccessLog(
    accessRow({
      ...base,
      createdAt: '2026-11-04T18:30:00.000Z',
      model: 'model-a',
      upstreamModel: 'model-a-real',
      inputTokens: 1000,
      outputTokens: 200,
      isStream: true,
      firstByteMs: 500,
      status: 200,
    })
  );
  recordAccessLog(
    accessRow({
      ...base,
      createdAt: '2026-11-04T19:00:00.000Z',
      model: 'model-a',
      inputTokens: 500,
      outputTokens: 100,
      isStream: false,
      firstByteMs: 700,
      status: 500,
      detail: { error: { type: 'upstream_error', code: 500, status_code: 502 } },
    })
  );
  recordAccessLog(
    accessRow({
      ...base,
      createdAt: '2026-11-04T19:10:00.000Z',
      model: 'model-b',
      inputTokens: 300,
      outputTokens: 0,
      path: '/cc/ai/v1/messages/count_tokens',
      detail: { request_type: 'count_tokens' },
    })
  );
  recordAccessLog(
    accessRow({ createdAt: '2026-11-04T19:20:00.000Z', kind: 'subscription', bytes: 10 })
  );
  return now;
}

function assertAiTrafficTotals(now) {
  const stats = getTrafficStats({ range: '24h', now, tzMinutes: 480 });
  const ai = stats.ai;
  assert.equal(ai.requests, 3);
  assert.equal(ai.countRequests, 1, 'count_tokens 计入 requests 并单独计数');
  assert.equal(ai.errors, 1);
  // count_tokens 行（input 300/output 0）不计入 tokens 口径：免费高频请求并入
  // 会虚增总量（1.13.0 协议审查 minor-2）；requests/countRequests 照常计数。
  assert.deepEqual(ai.tokens, {
    input: 1500,
    output: 300,
    billableInput: 1500,
    cacheRead: 0,
    cacheWrite: 0,
    total: 1800,
  });
  assert.equal(ai.streamRequests, 1);
  assert.ok(Math.abs(ai.streamRatio - 1 / 3) < 1e-9);
  // first_byte_ms=0（未采集）不进平均值：(500+700)/2=600。
  assert.equal(ai.avgFirstByteMs, 600);

  assert.equal(ai.models.length, 2);
  assert.equal(ai.models[0].model, 'model-a', '按请求数降序');
  assert.equal(ai.models[0].requests, 2);
  assert.equal(ai.models[0].inputTokens, 1500);
  assert.equal(ai.models[0].outputTokens, 300);
  assert.equal(ai.models[0].errors, 1);
  assert.equal(ai.models[0].avgFirstByteMs, 600);
  assert.equal(ai.models[0].streamRequests, 1);
  assert.equal(ai.models[1].model, 'model-b');
  assert.equal(ai.models[1].requests, 1);
  assert.equal(ai.models[1].inputTokens, 0, 'count_tokens 行不计入模型 tokens 口径');
  assert.equal(ai.models[1].avgFirstByteMs, 0);

  // tz 分桶与 ai 聚合同窗口共存：18:30Z 在 tz=480 下落次日 02:00 桶。
  const firstBucket = stats.series.find((point) => point.requests > 0);
  assert.equal(firstBucket.bucket, '2026-11-05T02');
  // 非 AI 请求不进 ai 聚合，但进总量。
  assert.equal(stats.totals.requests, 4);
  return ai;
}

function assertAiTrafficSeries(ai) {
  // 1.13.1 Token 消耗趋势：与 ai.tokens 同口径（排除 count_tokens），
  // 桶列表与上方图表完全对齐，桶内拆分输入/输出。
  assert.equal(ai.series.length, 24, '趋势图与 24h 图表桶数一致');
  const bucket02 = ai.series.find((point) => point.bucket === '2026-11-05T02');
  assert.deepEqual(
    { input: bucket02.input, output: bucket02.output, total: bucket02.total },
    { input: 1000, output: 200, total: 1200 }
  );
  const bucket03 = ai.series.find((point) => point.bucket === '2026-11-05T03');
  assert.deepEqual(
    { input: bucket03.input, output: bucket03.output, total: bucket03.total },
    { input: 500, output: 100, total: 600 },
    '同一桶里的 count_tokens 行（input 300）不计入消耗'
  );
  const seriesTotals = ai.series.reduce((sum, point) => sum + point.total, 0);
  assert.equal(seriesTotals, 1800, '趋势图合计与 ai.tokens 总量一致');
}

test('getTrafficStats.ai 聚合 AI 消耗，与 tz 分桶共存', () => {
  const now = seedAiTrafficRows();
  const ai = assertAiTrafficTotals(now);
  assertAiTrafficSeries(ai);
});

function seedAvailabilityRows() {
  resetLogs();
  const now = Date.parse('2026-11-04T20:00:00.000Z'); // 北京时间 11-05 04:00
  const resource = {
    id: 9,
    slug: 'ai-avail',
    name: 'AI 可用性',
    ai: { model: 'model-a' },
  };
  const base = {
    kind: 'ai',
    targetType: 'aggregate',
    targetId: 1,
    targetName: 'AI 聚合',
    slug: 'ai-avail-agg',
    variant: '/v1/messages',
    path: '/cc/ai-avail-agg/v1/messages',
  };
  // 新行用 resource_id / resource_slug 归属：成功 2、500 失败 1、429 失败 1、
  // 上游 400（detail.error）失败 1、流式中途 error 帧（status 200）失败 1。
  recordAccessLog(accessRow({ ...base, createdAt: '2026-11-04T18:10:00.000Z', model: 'model-a', status: 200, firstByteMs: 100, detail: { resource_id: 9 } }));
  recordAccessLog(accessRow({ ...base, createdAt: '2026-11-04T18:20:00.000Z', model: 'model-a', status: 200, firstByteMs: 300, isStream: true, detail: { resource_slug: 'ai-avail' } }));
  recordAccessLog(accessRow({ ...base, createdAt: '2026-11-04T18:30:00.000Z', model: 'model-a', status: 500, detail: { resource_id: 9, error: { type: 'upstream_error', code: 500, status_code: 502 } } }));
  recordAccessLog(accessRow({ ...base, createdAt: '2026-11-04T18:40:00.000Z', model: 'model-a', status: 429, detail: { resource_id: 9 } }));
  recordAccessLog(accessRow({ ...base, createdAt: '2026-11-04T18:50:00.000Z', model: 'model-a', status: 400, detail: { resource_id: 9, error: { type: 'upstream_error', code: 400, status_code: 400 } } }));
  recordAccessLog(accessRow({ ...base, createdAt: '2026-11-04T19:05:00.000Z', model: 'model-a', status: 200, isStream: true, detail: { resource_id: 9, stream_error: true } }));
  // 本地校验 400（无 detail.error）与客户端断开 499：不计入分母，但仍计入请求数。
  recordAccessLog(accessRow({ ...base, createdAt: '2026-11-04T19:10:00.000Z', model: 'model-a', status: 400, detail: { resource_id: 9, client_model: 'm' } }));
  recordAccessLog(accessRow({ ...base, createdAt: '2026-11-04T19:15:00.000Z', model: 'model-a', status: 499, detail: { resource_id: 9 } }));
  // 1.13.0/1.13.1 的历史行只记了资源名称：名称+模型同时匹配才归属。
  recordAccessLog(accessRow({ ...base, createdAt: '2026-11-04T19:20:00.000Z', model: 'model-a', status: 200, detail: { upstream_resource: 'AI 可用性' } }));
  // 同名资源的另一个模型、以及别的资源 ID：都不能混进来。
  // 最后一行连 slug/名称都撞上，但只要带了其他 resource_id，就以 ID 为准。
  recordAccessLog(accessRow({ ...base, createdAt: '2026-11-04T19:30:00.000Z', model: 'model-b', status: 200, detail: { upstream_resource: 'AI 可用性' } }));
  recordAccessLog(accessRow({ ...base, createdAt: '2026-11-04T19:40:00.000Z', model: 'model-a', status: 200, detail: { resource_id: 99, resource_slug: 'ai-avail', upstream_resource: 'AI 可用性' } }));
  return { now, resource };
}

function assertAvailabilityTotals(now, resource) {
  const result = getResourceAvailability({ resource, range: '24h', now, tzMinutes: 480 });
  assert.equal(result.resourceId, 9);
  assert.equal(result.resourceName, 'AI 可用性');
  assert.equal(result.model, 'model-a');
  assert.equal(result.range, '24h');
  assert.equal(result.buckets.length, 24, '24h 有 24 个时间桶');
  assert.equal(result.labels.length, 24);

  // totals：3 成功 / 4 失败（另 2 行不计入分母），requests 含全部归属行。
  assert.equal(result.totals.requests, 9);
  assert.equal(result.totals.ok, 3);
  assert.equal(result.totals.fail, 4);
  assert.equal(result.totals.attempted, 7);
  assert.ok(Math.abs(result.totals.availability - 3 / 7) < 1e-9);
  assert.equal(result.totals.avgFirstByteMs, 200, '只平均 first_byte_ms > 0 的样本');
  assert.equal(result.totals.latencySamples, 2);
  assert.equal(result.totals.lastSeenAt, '2026-11-04T19:20:00.000Z');

  // current 固定最近 1 小时（19:00Z 起）：19:05 失败、19:20 历史成功，其余不计数。
  assert.equal(result.current.requests, 4);
  assert.equal(result.current.ok, 1);
  assert.equal(result.current.fail, 1);
  assert.equal(result.current.attempted, 2);
  assert.equal(result.current.availability, 0.5);
  assert.equal(result.current.latencySamples, 0);
  return result;
}

function assertAvailabilityBuckets(result) {
  // 桶对齐：18:10–18:50Z 在 tz=480 下都落 11-05 02 桶 → 成功 2 / 失败 3。
  const index = result.buckets.findIndex((point) => point.bucket === '2026-11-05T02');
  assert.notEqual(index, -1);
  assert.deepEqual(
    {
      requests: result.buckets[index].requests,
      ok: result.buckets[index].ok,
      fail: result.buckets[index].fail,
      attempted: result.buckets[index].attempted,
      avgFirstByteMs: result.buckets[index].avgFirstByteMs,
      latencySamples: result.buckets[index].latencySamples,
    },
    { requests: 5, ok: 2, fail: 3, attempted: 5, avgFirstByteMs: 200, latencySamples: 2 }
  );
  // 19:05–19:20Z → 03 桶：流式中途 error 帧计失败、历史行计成功；
  // 本地 400 与 499 只计请求数。
  const next = result.buckets.findIndex((point) => point.bucket === '2026-11-05T03');
  assert.notEqual(next, -1);
  assert.deepEqual(
    {
      requests: result.buckets[next].requests,
      ok: result.buckets[next].ok,
      fail: result.buckets[next].fail,
      attempted: result.buckets[next].attempted,
    },
    { requests: 4, ok: 1, fail: 1, attempted: 2 }
  );
  // 无调用的桶 availability 为 null，前端显示空柱。
  assert.equal(result.buckets[0].availability, null);
}

test('getResourceAvailability 按资源归属计算可用率、当前一小时与窗口合计', () => {
  const { now, resource } = seedAvailabilityRows();
  const result = assertAvailabilityTotals(now, resource);
  assertAvailabilityBuckets(result);
});

test('getResourceAvailability 跟随 7d 窗口并兼容空资源', () => {
  resetLogs();
  const now = Date.parse('2026-11-04T20:00:00.000Z');
  const resource = { id: 21, slug: 'empty-model', name: '空模型', ai: { model: 'model-x' } };

  const empty = getResourceAvailability({ resource, range: '7d', now, tzMinutes: 480 });
  assert.equal(empty.range, '7d');
  assert.equal(empty.buckets.length, 7, '7d 有 7 个时间桶');
  assert.equal(empty.totals.requests, 0);
  assert.equal(empty.totals.attempted, 0);
  assert.equal(empty.totals.availability, null);
  assert.equal(empty.current.availability, null);
  assert.equal(empty.current.lastSeenAt, null);

  recordAccessLog(
    accessRow({
      kind: 'ai',
      targetType: 'aggregate',
      targetId: 1,
      createdAt: '2026-10-30T02:05:00.000Z',
      model: 'model-x',
      status: 200,
      detail: { resource_id: 21 },
    })
  );
  const week = getResourceAvailability({ resource, range: '7d', now, tzMinutes: 480 });
  assert.equal(week.totals.requests, 1);
  assert.equal(week.totals.availability, 1);
  const bucket = week.buckets.find((point) => point.requests > 0);
  assert.equal(bucket.bucket, '2026-10-30', '7d 按天分桶，10-30 02:05Z 在 tz=480 下仍属 10-30');
  assert.equal(bucket.availability, 1);

  // 非法 range 回退 24h，与统计接口的归一化规则一致。
  const fallback = getResourceAvailability({ resource, range: 'bogus', now, tzMinutes: 480 });
  assert.equal(fallback.range, '24h');
  assert.equal(fallback.buckets.length, 24);
});


test('getResourceAvailability 按对外名（映射）过滤 totals/current/buckets，响应 model 为选中值', () => {
  const { now, resource } = seedAvailabilityRows();
  const base = {
    kind: 'ai',
    targetType: 'aggregate',
    targetId: 1,
    targetName: 'AI 聚合',
    slug: 'ai-avail-agg',
    variant: '/v1/messages',
    path: '/cc/ai-avail-agg/v1/messages',
  };
  // 同资源（resource_id=9）另一对外名的调用：汇总包含它，按 model-a 过滤时排除。
  recordAccessLog(accessRow({ ...base, createdAt: '2026-11-04T19:45:00.000Z', model: 'model-b', status: 200, detail: { resource_id: 9 } }));
  const window = { resource, range: '24h', now, tzMinutes: 480 };

  // 未指定 model：「全部模型」保持资源汇总口径，响应沿用镜像 ai.model。
  const all = getResourceAvailability(window);
  assert.equal(all.model, 'model-a');
  assert.equal(all.totals.requests, 10);
  assert.equal(all.totals.ok, 4);
  assert.equal(all.current.requests, 5, 'model-b 的 19:45Z 调用落在最近一小时');

  // 指定 model-a：totals/current/buckets 都只含该对外名，命中行口径不变。
  const onlyA = getResourceAvailability({ ...window, model: 'model-a' });
  assert.equal(onlyA.model, 'model-a');
  assert.equal(onlyA.totals.requests, 9);
  assert.equal(onlyA.totals.ok, 3);
  assert.equal(onlyA.totals.fail, 4);
  assert.equal(onlyA.current.requests, 4);
  const bucketA = onlyA.buckets.find((point) => point.bucket === '2026-11-05T03');
  assert.deepEqual({ requests: bucketA.requests, ok: bucketA.ok, fail: bucketA.fail }, { requests: 4, ok: 1, fail: 1 });

  // 指定 model-b：只保留另一对外名的调用，验证桶也按模型过滤。
  const onlyB = getResourceAvailability({ ...window, model: 'model-b' });
  assert.equal(onlyB.model, 'model-b');
  assert.equal(onlyB.totals.requests, 1);
  assert.equal(onlyB.totals.ok, 1);
  assert.equal(onlyB.totals.availability, 1);
  assert.equal(onlyB.current.requests, 1);
  const bucketB = onlyB.buckets.find((point) => point.requests > 0);
  assert.equal(bucketB.bucket, '2026-11-05T03');
  assert.equal(bucketB.requests, 1);
});

test('getResourceAvailability 模型过滤：未知/空白 model 与 7d/30d 窗口参数顺序', () => {
  const { now, resource } = seedAvailabilityRows();
  const window = { resource, range: '24h', now, tzMinutes: 480 };

  // 不存在的模型：空结果而不是回退全部，响应回显查询值。
  const unknown = getResourceAvailability({ ...window, model: 'nope' });
  assert.equal(unknown.model, 'nope');
  assert.equal(unknown.totals.requests, 0);
  assert.equal(unknown.totals.availability, null);
  assert.equal(unknown.current.requests, 0);

  // 空白 model 等同未指定。
  const blank = getResourceAvailability({ ...window, model: '   ' });
  assert.equal(blank.model, 'model-a');
  assert.equal(blank.totals.requests, 9);

  // 参数顺序：带模型过滤的 7d/30d 窗口同样可执行（created_at 与 model 占位符绑定一致）。
  for (const range of ['7d', '30d']) {
    const filtered = getResourceAvailability({ ...window, range, model: 'model-b' });
    assert.equal(filtered.range, range);
    assert.equal(filtered.totals.requests, 0, '本用例未写入 model-b 行');
  }
});

test('访问日志保留期跟随设置：默认 90、合法值生效、非法值静默忽略', () => {
  resetLogs();
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  try {
    // 默认 90 天
    assert.equal(readLogRetentionDays(), 90);
    assert.equal(readStoredLogRetentionDays(), '');

    updateSettings({ logRetentionDays: '30' });
    assert.equal(readLogRetentionDays(), 30);
    assert.equal(readStoredLogRetentionDays(), '30');

    // 越界 / 非法：静默忽略，保持现值
    updateSettings({ logRetentionDays: '3' });
    assert.equal(readStoredLogRetentionDays(), '30');
    updateSettings({ logRetentionDays: '400' });
    assert.equal(readStoredLogRetentionDays(), '30');
    updateSettings({ logRetentionDays: 'abc' });
    assert.equal(readStoredLogRetentionDays(), '30');
    updateSettings({ logRetentionDays: '30.5' });
    assert.equal(readStoredLogRetentionDays(), '30');

    // pruneLogs 按设置保留期清理：30 天外的删、内的留
    recordAccessLog(
      accessRow({ createdAt: new Date(now - 31 * day).toISOString(), targetName: '过期' })
    );
    recordAccessLog(
      accessRow({ createdAt: new Date(now - 29 * day).toISOString(), targetName: '保留' })
    );
    assert.deepEqual(pruneLogs(now), { access: 1, audit: 0 });
    assert.equal(
      db.prepare('SELECT target_name FROM access_logs').get().target_name,
      '保留'
    );

    // 边界值 7 / 365 合法
    updateSettings({ logRetentionDays: '7' });
    assert.equal(readLogRetentionDays(), 7);
    updateSettings({ logRetentionDays: '365' });
    assert.equal(readLogRetentionDays(), 365);

    // 空串 = 清除，回落默认 90
    updateSettings({ logRetentionDays: '' });
    assert.equal(readLogRetentionDays(), 90);
    assert.equal(readStoredLogRetentionDays(), '');

    // DB 里的历史脏数据：读取回落默认、回显空，不抛错
    setSetting('log_retention_days', 'garbage');
    assert.equal(readLogRetentionDays(), 90);
    assert.equal(readStoredLogRetentionDays(), '');
  } finally {
    setSetting('log_retention_days', '');
  }
});

function captureLogs() {
  const lines = [];
  const logger = createLogger({ sink: (line) => lines.push(line) });
  return { lines, logger, records: () => lines.map((line) => JSON.parse(line)) };
}

const S36A_RAISE = "blocked https://evil.example/p/tok-path-s36a?token=tok-query-s36a";

test('S3-6a 访问/操作日志写库失败走注入 logger：error 级、带条数与动作，错误信息去 URL', () => {
  resetLogs();
  const { lines, logger, records } = captureLogs();
  db.exec(`CREATE TEMP TRIGGER s36a_block_access BEFORE INSERT ON access_logs
    BEGIN SELECT RAISE(ABORT, '${S36A_RAISE}'); END;
    CREATE TEMP TRIGGER s36a_block_audit BEFORE INSERT ON audit_logs
    BEGIN SELECT RAISE(ABORT, '${S36A_RAISE}'); END;`);
  try {
    recordAccessLog(accessRow());
    recordAccessLog(accessRow());
    assert.equal(flushAccessLogs({ logger }), 0, '写失败时丢弃本批、返回 0');
    assert.doesNotThrow(() => recordAuditLog({ action: 's36a.audit' }, { logger }));
  } finally {
    db.exec('DROP TRIGGER IF EXISTS s36a_block_access; DROP TRIGGER IF EXISTS s36a_block_audit;');
  }
  const [access, audit] = records();
  assert.equal(access.level, 'error');
  assert.equal(access.module, 'logs');
  assert.equal(access.context.dropped, 2);
  assert.match(access.context.error, /\[url\]/);
  assert.equal(audit.level, 'error');
  assert.equal(audit.module, 'logs');
  assert.equal(audit.context.action, 's36a.audit');
  const joined = lines.join('\n');
  for (const leaked of ['tok-path-s36a', 'tok-query-s36a', 'evil.example/p']) {
    assert.ok(!joined.includes(leaked), `日志不应包含 ${leaked}`);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM access_logs').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get().n, 0);
});

test('S3-6a 启动清理过期日志走注入 logger：info 级、只带清理条数', () => {
  resetLogs();
  const old = new Date(Date.now() - (AUDIT_RETENTION_DAYS + 5) * 86400_000).toISOString();
  db.prepare("INSERT INTO audit_logs (created_at, action) VALUES (?, 's36a.old')").run(old);
  const { logger, records } = captureLogs();
  const timer = startLogRetention({ logger });
  clearInterval(timer);
  const [record] = records();
  assert.equal(record.level, 'info');
  assert.equal(record.module, 'logs');
  assert.equal(record.message, '已清理过期日志');
  assert.deepEqual(record.context, { access: 0, audit: 1 });
});
