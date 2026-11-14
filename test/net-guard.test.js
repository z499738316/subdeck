import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-net-guard-test-'));

const guard = await import('../src/shared/net-guard.js');
const tvbox = await import('../src/tvbox.js');

test('tvbox 再导出的判定函数与共享模块是同一实现', () => {
  assert.equal(tvbox.isBlockedHostname, guard.isBlockedHostname);
  assert.equal(tvbox.isPrivateIp, guard.isPrivateIp);
});

test('isBlockedHostname 拦截本地域名，放行公网域名', () => {
  for (const host of [
    '',
    'localhost',
    'a.localhost',
    'nas.local',
    'x.internal',
    'r.lan',
    '[LOCALHOST]',
  ]) {
    assert.equal(guard.isBlockedHostname(host), true, host);
  }
  assert.equal(guard.isBlockedHostname('example.com'), false);
});

test('isPrivateIp 覆盖 IPv4/IPv6 私网与映射地址', () => {
  for (const ip of [
    '10.0.0.1',
    '127.0.0.1',
    '100.64.0.1',
    '172.16.0.1',
    '192.168.1.1',
    '198.18.0.1',
    '::1',
    'fd00::1',
    'fe80::1',
    '::ffff:7f00:1',
    '::ffff:10.0.0.1',
    'not-an-ip',
  ]) {
    assert.equal(guard.isPrivateIp(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700::1111']) {
    assert.equal(guard.isPrivateIp(ip), false, ip);
  }
});
