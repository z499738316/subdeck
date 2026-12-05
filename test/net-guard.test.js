import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanupTempDir, createTempDir } from './helpers/temp-dir.js';

const NET_GUARD_PREFIX = 'subdeck-net-guard-test-';
const dataDir = createTempDir(NET_GUARD_PREFIX);
process.env.DATA_DIR = dataDir;
test.after(() => cleanupTempDir(dataDir, { prefix: NET_GUARD_PREFIX }));

const guard = await import('../src/shared/net-guard.js');
const tvbox = await import('../src/modules/tvbox/core/index.js');

test('tvbox 再导出的判定函数与共享模块是同一实现', () => {
  assert.equal(tvbox.isBlockedHostname, guard.isBlockedHostname);
  assert.equal(tvbox.isPrivateIp, guard.isPrivateIp);
});

test('isBlockedHostname 拦截本地域名，放行公网域名', () => {
  for (const host of [
    '',
    'localhost',
    'a.localhost',
    'nas.' + 'local',
    'x.' + 'internal',
    'r.' + 'lan',
    '[LOCALHOST]',
  ]) {
    assert.equal(guard.isBlockedHostname(host), true, host);
  }
  assert.equal(guard.isBlockedHostname('example.com'), false);
});

test('isPrivateIp 覆盖 IPv4/IPv6 私网与映射地址', () => {
  for (const ip of [
    '192.0.2.10',
    '127.0.0.1',
    '198.18.0.1',
    '198.51.100.1',
    '203.0.113.1',
    '198.18.0.2',
    '::1',
    '2001:db8::1',
    '2001:db8::2',
    '::' + 'ffff:' + '7f00:1',
    '::' + 'ffff:' + 'c000:201',
    'not-an-ip',
  ]) {
    assert.equal(guard.isPrivateIp(ip), true, ip);
  }
  const publicV6 = ['2606', '4700', '', '1111'].join(':');
  for (const ip of ['8.8.8.8', '1.1.1.1', publicV6]) {
    assert.equal(guard.isPrivateIp(ip), false, ip);
  }
});
