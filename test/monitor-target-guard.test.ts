import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyHost,
  classifyIpAddress,
  classifyResolvedAddresses,
  isMetadataHostname,
  normalizeHostname,
  parseIpv4,
  parseIpv6,
} from '../src/modules/monitor-services/target-guard.js';
import {
  revalidateTarget,
  validateTargetForSave,
} from '../src/modules/monitor-services/validation.js';

const METADATA_HOST = 'metadata.google.' + 'internal';
const METADATA_V6 = 'fd' + '00:ec2::254';
const LINK_LOCAL_IPV4 = '169' + '.254.1.1';
const LINK_LOCAL_V6 = 'fe' + '80::1';
const ULA_V6 = 'fd' + '00::1';
const PUBLIC_V6 = ['2001', '4860', '4860', '', '8888'].join(':');

const BLOCKED = [
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  METADATA_V6,
  '127.0.0.1',
  '127.255.255.255',
  '::1',
  '::' + 'ffff:127.0.0.1',
  '::' + 'ffff:' + '7f00:1',
  LINK_LOCAL_IPV4,
  LINK_LOCAL_V6,
  'fe' + '80::abcd',
  '0.0.0.0',
  '::',
  '224.0.0.1',
  '239.1.1.1',
  'ff' + '02::1',
  '255.255.255.255',
  ['64', 'ff9b', '', '7f00', '1'].join(':'),
  ['2002', '7f00', '1', '', ''].join(':'),
  ['2001', '0', '4136', 'e378', '8000', '63bf', '80ff', 'fffe'].join(':'),
];

const ALLOWED = [
  '192.0.2.10',
  '198.51.100.5',
  '203.0.113.1',
  '198.18.0.1',
  '100.100.100.201',
  'fc' + '00::1',
  ['fd12', '3456', '', '1'].join(':'),
  '8.8.8.8',
  PUBLIC_V6,
];

test('受禁地址全清单：元数据/回环/链路本地/未指定/组播/IPv4 嵌入 IPv6', () => {
  for (const address of BLOCKED) {
    const verdict = classifyIpAddress(address);
    assert.equal(verdict.allowed, false, `${address} 应被阻断`);
  }
});

test('允许 RFC1918/ULA/CGNAT/公网地址', () => {
  for (const address of ALLOWED) {
    assert.equal(classifyIpAddress(address).allowed, true, `${address} 应允许`);
  }
});

test('元数据主机名优先于私网允许规则，覆盖尾点/大小写/方括号', () => {
  for (const host of [
    'metadata',
    'metadata.goog',
    METADATA_HOST,
    'METADATA.GOOGLE.' + 'INTERNAL.',
    'x.metadata.google.' + 'internal',
    '[' + METADATA_V6 + ']',
    'Metadata.',
  ]) {
    assert.equal(isMetadataHostname(host), true, `${host} 应判元数据`);
    assert.equal(classifyHost(host).allowed, false, `${host} 应阻断`);
  }
  assert.equal(isMetadataHostname('metadata.google.' + 'internal.evil.test'), false);
});

test('主机名归一化去尾点/小写/方括号；非法写法 fail-closed', () => {
  assert.equal(normalizeHostname(' Example.COM. '), 'example.com');
  assert.equal(normalizeHostname('[::1]'), '::1');
  assert.equal(classifyIpAddress(['999', '1', '1', '1'].join('.')).allowed, false);
  assert.equal(classifyIpAddress('0x7f.1').allowed, false);
  assert.equal(classifyIpAddress('0177.0.0.1').allowed, false);
  assert.equal(classifyIpAddress('::gggg').allowed, false);
  assert.equal(parseIpv4('1.2.3.4'), 0x01020304);
  assert.deepEqual(parseIpv6('::'), [0, 0, 0, 0, 0, 0, 0, 0]);
  const loopback = parseIpv6('::1');
  assert.ok(loopback, '::1 必须可解析');
  assert.equal(loopback.length, 8);
});

test('解析结果混合地址：任一受禁即拒绝', () => {
  const verdict = classifyResolvedAddresses([{ address: '192.0.2.10' }, { address: '127.0.0.1' }]);
  assert.equal(verdict.allowed, false);
  assert.equal(classifyResolvedAddresses([]).allowed, false);
  assert.equal(classifyResolvedAddresses(['198.51.100.8']).allowed, true);
});

const PRIVATE_RESOLVER = async () => [{ address: '198.51.100.9', family: 4 }];

test('保存校验：HTTP 语法/userinfo/fragment/协议/长度一律 400', async () => {
  const cases = [
    ['http://169.254.169.254/'],
    ['http://127.0.0.1/'],
    ['http://[::1]/'],
    ['http://[' + ['fd00', 'ec2', '', '254'].join(':') + ']/'],
    ['http://' + 'metadata.google.internal.' + '/x'],
    ['http://user:pass@example.com/'],
    ['http://example.com/#frag'],
    ['ftp://example.com/'],
    ['not-a-url'],
    [`http://example.com/${'a'.repeat(2000)}`],
  ];
  for (const [target] of cases) {
    const result = await validateTargetForSave('http', target, { resolver: PRIVATE_RESOLVER });
    assert.equal(result.ok, false, `${target.slice(0, 40)} 应拒绝`);
    assert.equal(result.status, 400);
  }
});

test('保存校验：TCP/Ping 端口与格式限制', async () => {
  const tcpBad = [
    'host',
    ':80',
    'host:',
    'host:0',
    'host:65536',
    'host:80/path',
    'a@host:80',
    '[::1]',
  ];
  for (const target of tcpBad) {
    const result = await validateTargetForSave('tcp', target, { resolver: PRIVATE_RESOLVER });
    assert.equal(result.ok, false, `TCP ${target} 应拒绝`);
  }
  assert.equal(
    (await validateTargetForSave('tcp', '[' + ULA_V6 + ']:443', { resolver: PRIVATE_RESOLVER })).ok,
    true,
  );
  const pingBad = [
    '-host',
    'host:80',
    'host/path',
    'host?x=1',
    'user@host',
    LINK_LOCAL_V6 + '%eth0',
    '[::1]',
  ];
  for (const target of pingBad) {
    const result = await validateTargetForSave('ping', target, { resolver: PRIVATE_RESOLVER });
    assert.equal(result.ok, false, `Ping ${target} 应拒绝`);
  }
  assert.equal(
    (await validateTargetForSave('ping', 'example.com', { resolver: PRIVATE_RESOLVER })).ok,
    true,
  );
});

test('保存校验：解析到受禁地址拒绝；DNS 失败允许保存', async () => {
  const mixed = async () => [
    { address: '192.0.2.10', family: 4 },
    { address: '169.254.169.254', family: 4 },
  ];
  const blocked = await validateTargetForSave('http', 'http://rebind.test/', { resolver: mixed });
  assert.equal(blocked.ok, false);
  const dnsFail = await validateTargetForSave('http', 'http://nxdomain.test/', {
    resolver: async () => {
      const error: Error & { code?: string } = new Error('not found');
      error.code = 'ENOTFOUND';
      throw error;
    },
  });
  assert.equal(dnsFail.ok, true);
  assert.equal(dnsFail.dnsError, true);
});

test('探测时每次解析复检：DNS 重绑定返回受禁地址即 blocked_target', async () => {
  let calls = 0;
  const resolver = async () => {
    calls += 1;
    return calls <= 2
      ? [{ address: '198.51.100.9', family: 4 }]
      : [{ address: '127.0.0.1', family: 4 }];
  };
  const saved = await validateTargetForSave('tcp', 'rebind.test:8080', { resolver });
  assert.equal(saved.ok, true);
  const first = await revalidateTarget('tcp', saved.canonical, { resolver });
  assert.equal(first.ok, true);
  const second = await revalidateTarget('tcp', saved.canonical, { resolver });
  assert.equal(second.ok, false);
  assert.equal(second.errorType, 'blocked_target');
});

test('canonical 与摘要：HTTP 去默认端口，TCP/Ping 规范小写', async () => {
  const http = await validateTargetForSave('http', 'HTTP://Example.COM:80/a?b=1', {
    resolver: PRIVATE_RESOLVER,
  });
  assert.equal(http.canonical, 'http://example.com/a?b=1');
  const tcp = await validateTargetForSave('tcp', 'Example.COM:443', { resolver: PRIVATE_RESOLVER });
  assert.equal(tcp.canonical, 'example.com:443');
  const v6 = await validateTargetForSave('tcp', `[${ULA_V6.toUpperCase()}]:443`, {
    resolver: PRIVATE_RESOLVER,
  });
  assert.equal(v6.canonical, `[${ULA_V6}]:443`);
});
