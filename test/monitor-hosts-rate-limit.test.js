/*
 * 上报 per-IP 限流：
 * - 固定窗口 120 次/分钟，未鉴权请求也计入；超限 429；
 * - TTL 与 10000 容量上限（随机 IP 不能把内存撑大）；
 * - 不同来源 IP 互不影响；未受信 X-Forwarded-For 不改变 resolveClientIp；
 * - HTTP 层：130 次后出现 429 + Retry-After，无 5xx，服务保持可用。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveClientIp } from '../src/infra/client-ip.js';
import {
  REPORT_RATE_LIMIT,
  REPORT_RATE_MAX_ENTRIES,
  REPORT_RATE_WINDOW_MS,
  consumeReportRate,
  reportRateEntryCount,
  resetReportRateLimits,
} from '../src/modules/monitor-hosts/rate-limit.js';
import { startHostsWorld } from './helpers/monitor-hosts-world.js';

test('纯函数：120 次窗口、Retry-After 与不同 IP 隔离', () => {
  resetReportRateLimits();
  const start = 1_800_000_000_000;
  for (let index = 0; index < REPORT_RATE_LIMIT; index += 1) {
    assert.equal(consumeReportRate('192.0.2.1', start).allowed, true, `第 ${index + 1} 次`);
  }
  const blocked = consumeReportRate('192.0.2.1', start);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSec, 60);
  assert.equal(consumeReportRate('192.0.2.2', start).allowed, true);
  assert.equal(consumeReportRate('192.0.2.1', start + 30_000).retryAfterSec, 30);
  assert.equal(consumeReportRate('192.0.2.1', start + REPORT_RATE_WINDOW_MS).allowed, true);
});

test('纯函数：TTL 过期重置与 10000 容量上限', () => {
  resetReportRateLimits();
  const start = 2_000_000_000_000;
  assert.equal(consumeReportRate('1.1.1.1', start).allowed, true);
  assert.equal(consumeReportRate('1.1.1.1', start + REPORT_RATE_WINDOW_MS).allowed, true);
  assert.equal(reportRateEntryCount(), 1);

  resetReportRateLimits();
  for (let index = 0; index < REPORT_RATE_MAX_ENTRIES + 50; index += 1) {
    consumeReportRate(`10.9.${Math.floor(index / 256)}.${index % 256}`, start);
  }
  assert.ok(reportRateEntryCount() <= REPORT_RATE_MAX_ENTRIES);
  resetReportRateLimits();
  assert.equal(reportRateEntryCount(), 0);
});

test('未受信 X-Forwarded-For 不改变 resolveClientIp', () => {
  const request = {
    headers: { 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '5.6.7.8' },
    socket: { remoteAddress: '198.51.100.123' },
    connection: { remoteAddress: '198.51.100.123' },
  };
  assert.equal(resolveClientIp(request, { trustProxy: '', proxySecret: '' }), '198.51.100.123');
});

test('HTTP：130 次随机 token 上报出现 429 + Retry-After，无 5xx', async () => {
  const world = await startHostsWorld();
  try {
    const token = `hk_${'x'.repeat(32)}`;
    const body = JSON.stringify({ ts: Math.floor(Date.now() / 1000) });
    let saw429 = null;
    for (let index = 0; index < 130; index += 1) {
      const response = await world.request('/api/v1/host/report', {
        method: 'POST',
        auth: false,
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'x-forwarded-for': `203.0.113.${index % 250}`,
        },
        rawBody: body,
      });
      assert.ok(response.status < 500, `HTTP ${response.status}`);
      assert.ok(response.status === 401 || response.status === 429, `HTTP ${response.status}`);
      if (response.status === 429) {
        if (!saw429) saw429 = response;
      }
    }
    assert.ok(saw429, '未出现 429');
    const retryAfter = Number(saw429.headers['retry-after']);
    assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1);
    const health = await world.request('/health', { auth: false });
    assert.equal(health.status, 200);
  } finally {
    await world.dispose();
  }
});
