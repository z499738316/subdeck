import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-logs-test-'));
process.env.DATA_DIR = dataDir;

const {
  ACCESS_RETENTION_DAYS,
  AUDIT_RETENTION_DAYS,
  buildBuckets,
  getTrafficStats,
  listAccessLogs,
  listAuditLogs,
  pruneLogs,
  recordAccessLog,
  recordAuditLog,
  setAccessContext,
  trackAccess,
} = await import('../src/logs.js');
const { db } = await import('../src/db.js');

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

  const hours = buildBuckets('24h', now);
  assert.equal(hours.length, 24);
  assert.equal(hours[0].label, '16:00');
  assert.equal(hours[23].label, '15:00');

  const week = buildBuckets('7d', now);
  assert.equal(week.length, 7);
  assert.equal(week[0].label, '03-04');
  assert.equal(week[6].label, '03-10');

  const month = buildBuckets('30d', now);
  assert.equal(month.length, 30);
  assert.equal(month[29].label, '03-10');
});

test('24 小时统计的总量与图表窗口一致', () => {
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

  const stats = getTrafficStats({ range: '24h', now });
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

  const week = getTrafficStats({ range: '7d', now });
  assert.equal(week.totals.requests, 1);
  assert.equal(week.totals.bytes, 10);
  assert.equal(new Date(week.since).getTime(), new Date(2026, 2, 4, 0, 0, 0).getTime());
  assert.equal(week.series.length, 7);

  const month = getTrafficStats({ range: '30d', now });
  assert.equal(month.totals.requests, 2);
  assert.equal(month.totals.bytes, 30);
  assert.equal(month.series.length, 30);
});

test('访问日志筛选、搜索转义与分页', () => {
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
});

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
});

test('缺少 kind 或 action 时不写入日志', () => {
  resetLogs();
  recordAccessLog({ targetType: 'aggregate' });
  recordAuditLog({ targetName: '无动作' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM access_logs').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get().n, 0);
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
