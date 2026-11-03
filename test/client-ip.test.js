import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveClientIp } from '../src/client-ip.js';

function request({ socket = '127.0.0.1', xff, realIp } = {}) {
  const headers = {};
  if (xff !== undefined) headers['x-forwarded-for'] = xff;
  if (realIp !== undefined) headers['x-real-ip'] = realIp;
  return { socket: { remoteAddress: socket }, headers };
}

test('默认不信任 X-Forwarded-For', () => {
  assert.equal(
    resolveClientIp(request({ xff: '203.0.113.9, 10.0.0.1' }), { trustProxy: '' }),
    '127.0.0.1'
  );
});

test('只有直连对端受信任时才解析 XFF，并从右向左取第一个未受信任地址', () => {
  const options = { trustProxy: '127.0.0.1' };
  assert.equal(
    resolveClientIp(request({ xff: '203.0.113.9, 10.0.0.1' }), options),
    '10.0.0.1'
  );
  assert.equal(
    resolveClientIp(request({ socket: '203.0.113.50', xff: '1.2.3.4' }), options),
    '203.0.113.50'
  );
});

test('支持 CIDR、IPv6 和 IPv4-mapped IPv6', () => {
  assert.equal(
    resolveClientIp(request({ socket: '10.1.2.3', xff: '198.51.100.7' }), {
      trustProxy: '10.0.0.0/8',
    }),
    '198.51.100.7'
  );
  assert.equal(
    resolveClientIp(request({ socket: '[::1]', xff: '2001:db8::1' }), {
      trustProxy: '::1',
    }),
    '2001:db8::1'
  );
  assert.equal(
    resolveClientIp(request({ socket: '::ffff:127.0.0.1', xff: '198.51.100.8' }), {
      trustProxy: '127.0.0.1',
    }),
    '198.51.100.8'
  );
});

test('支持 XFF 中的 ip:port，无法解析的条目失败关闭', () => {
  const options = { trustProxy: '127.0.0.1' };
  assert.equal(
    resolveClientIp(request({ xff: '203.0.113.9, 198.51.100.10:443' }), options),
    '198.51.100.10'
  );
  assert.equal(
    resolveClientIp(request({ xff: '1.1.1.1, not-an-ip' }), options),
    '127.0.0.1'
  );
  assert.equal(
    resolveClientIp(request({ xff: 'garbage, 198.51.100.11' }), options),
    '198.51.100.11'
  );

  const ipv6 = { trustProxy: '::1' };
  assert.equal(
    resolveClientIp(request({ socket: '[::1]', xff: '[2001:db8::2]:443' }), ipv6),
    '2001:db8::2'
  );
});

test('受信任代理没有 XFF 时回退到 X-Real-IP，否则使用 socket 地址', () => {
  assert.equal(
    resolveClientIp(request({ realIp: '198.51.100.9' }), { trustProxy: '127.0.0.1' }),
    '198.51.100.9'
  );
  assert.equal(
    resolveClientIp(request({ socket: '203.0.113.50', realIp: '1.2.3.4' }), {
      trustProxy: '127.0.0.1',
    }),
    '203.0.113.50'
  );
  assert.equal(resolveClientIp({ socket: {}, headers: {} }, { trustProxy: '' }), 'unknown');
});
