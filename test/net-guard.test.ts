import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanupTempDir, createTempDir } from './helpers/temp-dir.js';

type CleanupOptions = {
  prefix: string;
  rmSyncImpl?: (path: string, options?: { recursive?: boolean; force?: boolean }) => void;
};

const NET_GUARD_PREFIX = 'subdeck-net-guard-test-';
const dataDir = createTempDir(NET_GUARD_PREFIX);
process.env.DATA_DIR = dataDir;
test.after(() => cleanupTempDir(dataDir, { prefix: NET_GUARD_PREFIX } as CleanupOptions));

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

test('isPrivateIp 拦截 IPv6 内嵌 IPv4（NAT64/6to4/Teredo）与站点本地段', () => {
  for (const ip of [
    '64:ff9b::a9fe:a9fe', // NAT64 → 169.254.169.254
    '64:ff9b::7f00:1', // NAT64 → 127.0.0.1
    '2002:a9fe:a9fe::1', // 6to4 → 169.254.169.254
    '2002:7f00:1::', // 6to4 → 127.0.0.1
    '2001:0:aaaa:bbbb:0:0:80ff:fffe', // Teredo → 混淆后的 127.0.0.1
    'fec0::1', // 已废弃的站点本地
    'fd00:ec2::254', // 云元数据 IPv6
  ]) {
    assert.equal(guard.isPrivateIp(ip), true, ip);
  }
  for (const ip of ['2606:4700:4700::1111', '2002:808:808::1']) {
    assert.equal(guard.isPrivateIp(ip), false, ip);
  }
});
