/*
 * 六客户端完整配置合并（AC-07/AC-13 纯函数）与模板获取安全（AC-09/AC-10 单元）。
 * 夹具使用 RFC 文档域/示例 IP 与合成节点；不访问真实外网，不写仓库 data/。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { parse as parseYaml } from 'yaml';
import {
  mergeFullConfig,
  FullConfigMergeError,
} from '../src/modules/b6a/public/full-config-merge.js';
import {
  fetchFullConfigTemplate,
  FullConfigUnavailableError,
  FULL_CONFIG_MAX_BYTES,
  FULL_CONFIG_MAX_REDIRECTS,
  FULL_CONFIG_TIMEOUT_MS,
} from '../src/modules/b6a/public/full-config-template.js';
import { parseFullConfigTemplateUrl } from '../src/modules/b3b/aggregates/full-config.js';
import { buildFullConfigContent } from '../src/modules/b6a/public/full-config.js';
import { resolveSafeTarget } from '../src/infra/outbound-http.js';
import { readSafeTarget } from '../src/shared/safe-target.js';

const TOKEN = 'fixture-template-token-123';
const MIHOMO_TEMPLATE = [
  'proxies:',
  '  - { name: 直连, type: direct, udp: true }',
  'proxy-groups:',
  '  - name: 默认代理',
  '    type: select',
  '    include-all: true',
  'rule-providers:',
  '  proxy:',
  '    type: http',
  '    behavior: classical',
  '    url: https://subdeck.example.test/rules/proxy/rule-a?token=' + TOKEN,
  'rules:',
  '  - RULE-SET,proxy,默认代理',
  '  - MATCH,直连',
  'dns:',
  '  enable: true',
].join('\n');

const MIHOMO_ENGINE = [
  'proxies:',
  '  - { name: node-a, type: ss, server: 192.0.2.10, port: 443, cipher: aes-128-gcm, password: x }',
  '  - { name: 直连, type: direct, udp: false }',
  '  - name: node-b',
  '    type: vless',
  '    server: 192.0.2.11',
  '    port: 443',
].join('\n');

const SING_TEMPLATE = JSON.stringify({
  log: { level: 'info' },
  outbounds: [
    { type: 'direct', tag: 'direct' },
    { type: 'selector', tag: 'proxy', outbounds: ['__PROXIES__', 'direct'] },
    { type: 'urltest', tag: 'auto', outbounds: ['__PROXIES__'] },
    { type: 'direct', tag: 'plain', outbounds: ['__PROXIES__'] },
  ],
  endpoints: [{ type: 'wireguard', tag: 'wg', server: '192.0.2.20' }],
  route: {
    rule_set: [
      {
        tag: 'rules',
        type: 'remote',
        format: 'source',
        url: `https://subdeck.example.test/rules/proxy/rule-a?token=${TOKEN}`,
      },
    ],
    rules: [{ rule_set: ['rules'], action: 'route', outbound: 'direct' }],
  },
});

const SING_ENGINE = JSON.stringify({
  outbounds: [
    { type: 'vless', tag: 'node-a', server: '192.0.2.10' },
    { type: 'direct', tag: 'direct' },
    { type: 'vless', tag: 'node-b', server: '192.0.2.11' },
  ],
  endpoints: [{ type: 'wireguard', tag: 'node-wg' }],
});

const LOON_TEMPLATE = [
  '[General]',
  'loglevel = info',
  '',
  '[Proxy]',
  '静态节点 = direct, 192.0.2.1',
  '',
  '[Remote Rule]',
  `https://subdeck.example.test/rules/proxy/rule-a?token=${TOKEN}, policy=🎯 直连, tag=直连规则, enabled=true`,
  '',
  '[Rule]',
  'FINAL,🎯 直连',
].join('\n');

const LOON_ENGINE = [
  'node-loon=vless,192.0.2.10,443,username=u1,tls=true,sni=example.test',
  '静态节点=direct,192.0.2.9',
  'node-hy2=Hysteria2,192.0.2.12,8443,pass,up=0,down=0',
].join('\n');

const QX_TEMPLATE = [
  '[general]',
  'server_check_url=http://www.gstatic.com/generate_204',
  '',
  '[policy]',
  'static=direct, server-tag-regex=.*',
  '',
  '[server_local]',
  'shadowsocks=192.0.2.2:1, method=aes-128-gcm, password=x, tag=静态节点',
  '',
  '[filter_remote]',
  `https://subdeck.example.test/rules/proxy/rule-a.qx.txt?token=${TOKEN}, tag=代理规则, force-policy=proxy, enabled=true`,
  '',
  '[filter_local]',
  'host-suffix, local.example.test, direct',
].join('\n');

const QX_ENGINE = [
  'vless=192.0.2.10:443, method=none, password=u1, tls-verification=false, tag=node-qx',
  'shadowsocks=192.0.2.9:1, method=aes-128-gcm, password=x, tag=静态节点',
].join('\n');

const SHADOW_TEMPLATE = [
  '[General]',
  'bypass-system = true',
  '',
  '[Proxy Group]',
  'Proxy = select, policy-regex-filter=.*',
  '',
  '[Rule]',
  'FINAL,Proxy',
  '',
  '[Host]',
  'example.test = 192.0.2.1',
].join('\n');

function b64(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64');
}

const SHADOW_URIS = [
  'vless://11111111-2222-3333-4444-555555555555@192.0.2.10:443?encryption=none&security=reality&sni=example.test&fp=chrome&pbk=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&sid=0123&type=ws&path=%2Fws#node-vless',
  'hysteria2://synthetic-pass@192.0.2.12:8443?sni=example.test&insecure=1#node-hy2',
  'ss://' + b64('aes-128-gcm:synthetic-secret') + '@192.0.2.13:8388#node-ss',
  'trojan://synthetic-pass@192.0.2.14:443?sni=example.test#node-trojan',
  'vmess://' +
    b64(
      JSON.stringify({
        ps: 'node-vmess',
        add: '192.0.2.15',
        port: '443',
        id: '11111111-2222-3333-4444-555555555555',
        aid: '0',
        scy: 'auto',
        net: 'ws',
        path: '/v',
        host: 'example.test',
        tls: 'tls',
      }),
    ),
  'unknown://skip-me#node-unknown',
  'not-a-uri',
].join('\n');

function expectMergeError(fn: () => unknown, label: string) {
  assert.throws(fn, (err: unknown) => err instanceof FullConfigMergeError, label);
}

interface FakeResponseInit {
  status?: number;
  headers?: Record<string, string>;
  chunks?: Array<string | Uint8Array>;
  never?: boolean;
}

function fakeResponse({ status = 200, headers = {}, chunks = [], never }: FakeResponseInit) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  let cancelled = false;
  return {
    status,
    headers: { get: (name: string) => map.get(name.toLowerCase()) ?? null },
    body: never
      ? null
      : {
          getReader: () => {
            let index = 0;
            return {
              read: async () => {
                if (index >= chunks.length) return { done: true };
                const value = chunks[index++];
                return {
                  done: false,
                  value: typeof value === 'string' ? new TextEncoder().encode(value) : value,
                };
              },
              cancel: async () => {
                cancelled = true;
              },
            };
          },
        },
    text: async () => chunks.map((chunk) => (typeof chunk === 'string' ? chunk : '')).join(''),
    wasCancelled: () => cancelled,
  };
}

function fakeAggregates(options: {
  raw?: Record<string, unknown> | null;
  allowed?: boolean;
  captured?: Array<{ credentials: string[] }>;
}) {
  return {
    findInternalBySlug: () => options.raw ?? null,
    accessKeyAuth: {
      resolve: (input: { credentials: string[] }) => {
        options.captured?.push({ credentials: input.credentials });
        return { allowed: options.allowed !== false, anonymous: false, key: null };
      },
    },
  } as never;
}

test('mihomo：模板静态节点优先、其它键与规则 URL token 原样保留', () => {
  const output = mergeFullConfig('mihomo', MIHOMO_TEMPLATE, MIHOMO_ENGINE);
  const parsed = parseYaml(output) as Record<string, unknown>;
  const proxies = parsed.proxies as Array<{ name: string }>;
  assert.deepEqual(
    proxies.map((item) => item.name),
    ['直连', 'node-a', 'node-b'],
  );
  assert.deepEqual(parsed['proxy-groups'], parseYaml(MIHOMO_TEMPLATE)['proxy-groups']);
  assert.deepEqual(parsed.rules, ['RULE-SET,proxy,默认代理', 'MATCH,直连']);
  assert.deepEqual(parsed.dns, { enable: true });
  const providers = JSON.stringify(parsed['rule-providers']);
  assert.ok(providers.includes(`token=${TOKEN}`));
  assert.ok(output.endsWith('\n'));
});

test('mihomo：非法模板/引擎与 malicious 节点名清洗', () => {
  expectMergeError(() => mergeFullConfig('mihomo', 'proxies: [', MIHOMO_ENGINE), 'syntax');
  expectMergeError(() => mergeFullConfig('mihomo', '- a\n- b\n', MIHOMO_ENGINE), 'non-mapping');
  expectMergeError(() => mergeFullConfig('mihomo', 'proxies: {}\n', MIHOMO_ENGINE), 'proxies-list');
  expectMergeError(() => mergeFullConfig('mihomo', 'a: 1\na: 2\n', MIHOMO_ENGINE), 'dup-key');
  expectMergeError(() => mergeFullConfig('mihomo', '__proto__:\n  x: 1\n', MIHOMO_ENGINE), 'proto');
  expectMergeError(() => mergeFullConfig('mihomo', MIHOMO_TEMPLATE, 'proxies: []\n'), 'empty');
  const bomb =
    'a: &a ["x","x"]\nb: &b [*a,*a]\nproxies: []\nmetadata: [*b,*b,*b,*b,*b,*b,*b,*b,*b,*b,*b,*b]\n';
  expectMergeError(() => mergeFullConfig('mihomo', bomb, MIHOMO_ENGINE), 'alias');
  const evil = 'proxies:\n  - name: "evil\\n[Rule]"\n    type: direct\n';
  const merged = mergeFullConfig('mihomo', MIHOMO_TEMPLATE, evil);
  const parsed = parseYaml(merged) as { proxies: Array<{ name: string }> };
  assert.ok(parsed.proxies.some((item) => item.name.includes('[Rule]')));
  assert.ok(!parsed.proxies.some((item) => item.name.includes('\n')));
});

test('sing-box：outbounds/endpoints 去重与 __PROXIES__ 精确替换', () => {
  const output = mergeFullConfig('singbox', SING_TEMPLATE, SING_ENGINE);
  const parsed = JSON.parse(output) as {
    outbounds: Array<Record<string, unknown>>;
    endpoints: Array<Record<string, unknown>>;
    route: unknown;
    log: unknown;
  };
  const byTag = new Map(parsed.outbounds.map((item) => [String(item.tag), item]));
  assert.equal(byTag.get('direct')?.type, 'direct');
  assert.deepEqual(byTag.get('proxy')?.outbounds, ['node-a', 'node-b', 'node-wg', 'direct']);
  assert.deepEqual(byTag.get('auto')?.outbounds, ['node-a', 'node-b', 'node-wg']);
  assert.deepEqual(byTag.get('plain')?.outbounds, ['__PROXIES__']);
  assert.deepEqual(
    parsed.endpoints.map((item) => item.tag),
    ['wg', 'node-wg'],
  );
  assert.deepEqual(parsed.log, { level: 'info' });
  assert.ok(JSON.stringify(parsed.route).includes(`token=${TOKEN}`));
  assert.equal(JSON.stringify(parseYaml(SING_TEMPLATE)).length > 0, true);
});

test('sing-box：占位符边界、组内去重、空注入移除与非数组结构拒绝', () => {
  const template = JSON.stringify({
    outbounds: [
      { type: 'selector', tag: 'g', outbounds: ['__PROXIES__', 'dup', 'dup', '__PROXIES__'] },
      { type: 'urltest', tag: 'empty', outbounds: ['__PROXIES__'] },
    ],
  });
  const engine = JSON.stringify({ outbounds: [{ type: 'vless', tag: 'dup' }] });
  const parsed = JSON.parse(mergeFullConfig('singbox', template, engine)) as {
    outbounds: Array<Record<string, unknown>>;
    endpoints?: unknown;
  };
  assert.deepEqual(parsed.outbounds[0].outbounds, ['dup']);
  assert.deepEqual(parsed.outbounds[1].outbounds, ['dup']);
  assert.equal(parsed.endpoints, undefined);
  expectMergeError(() => mergeFullConfig('singbox', '[1]', engine), 'top-array');
  expectMergeError(() => mergeFullConfig('singbox', '{"outbounds":{}}', engine), 'outbounds');
  expectMergeError(() => mergeFullConfig('singbox', '{"endpoints":{}}', engine), 'endpoints');
  expectMergeError(() => mergeFullConfig('singbox', '{"outbounds":[]', engine), 'json');
  expectMergeError(
    () => mergeFullConfig('singbox', '{"__proto__":{"x":1},"outbounds":[]}', engine),
    'proto',
  );
  const createMissing = JSON.parse(
    mergeFullConfig('singbox', '{"log":{"level":"info"}}', SING_ENGINE),
  ) as { outbounds: unknown[]; endpoints: unknown[] };
  assert.equal(createMissing.outbounds.length, 3);
  assert.equal(createMissing.endpoints.length, 1);
});

test('Loon / Surge / QX：INI 注入、同名模板优先、无段追加与其它段保留', () => {
  const loon = mergeFullConfig('loon', LOON_TEMPLATE, LOON_ENGINE);
  assert.ok(loon.includes('node-loon=vless,192.0.2.10,443'));
  assert.ok(loon.includes('node-hy2=Hysteria2,192.0.2.12,8443'));
  assert.equal(loon.match(/静态节点\s*=/g)?.length, 1);
  assert.ok(loon.includes(`token=${TOKEN}, policy=🎯 直连`));
  assert.ok(loon.includes('[Rule]\nFINAL,🎯 直连'));
  const noSection = mergeFullConfig('surge', '[General]\nloglevel = notify\n', LOON_ENGINE);
  assert.ok(noSection.startsWith('[General]\nloglevel = notify\n'));
  assert.ok(noSection.includes('[Proxy]'));
  assert.ok(noSection.includes('node-loon=vless'));
  const qx = mergeFullConfig('quantumultx', QX_TEMPLATE, QX_ENGINE);
  assert.ok(
    qx.includes(
      'vless=192.0.2.10:443, method=none, password=u1, tls-verification=false, tag=node-qx',
    ),
  );
  assert.equal(qx.match(/tag=静态节点/g)?.length, 1);
  assert.ok(qx.includes(`rule-a.qx.txt?token=${TOKEN}, tag=代理规则`));
  assert.ok(qx.includes('[filter_local]\nhost-suffix, local.example.test, direct'));
});

test('INI：恶意节点名不注入新段/新行，空引擎与非法模板 502 语义', () => {
  const evil = 'bad=direct, 1.2.3.4\n[Rule]\nFINAL,DIRECT';
  const merged = mergeFullConfig('loon', '[General]\nx = 1\n', evil);
  assert.equal(merged.match(/\[Rule\]/g), null);
  assert.ok(merged.includes('bad=direct, 1.2.3.4'));
  expectMergeError(() => mergeFullConfig('loon', '', LOON_ENGINE), 'empty-template');
  expectMergeError(
    () => mergeFullConfig('loon', 'no section here\nx = 1\n', LOON_ENGINE),
    'no-section',
  );
  expectMergeError(
    () => mergeFullConfig('loon', LOON_TEMPLATE, '# only comment\n'),
    'empty-engine',
  );
  expectMergeError(() => mergeFullConfig('surge', 'a\u0000b\n[Proxy]\n', LOON_ENGINE), 'nul');
});

test('Shadowrocket：URI 列表解码转换、不可转换跳过与全部不可转换保留模板', () => {
  const engine = b64(SHADOW_URIS + '\n');
  const output = mergeFullConfig('shadowrocket', SHADOW_TEMPLATE, engine);
  assert.ok(
    output.includes(
      'node-vless = vless, 192.0.2.10, 443, username=11111111-2222-3333-4444-555555555555, tls=true',
    ),
  );
  assert.ok(output.includes('node-hy2 = hysteria2, 192.0.2.12, 8443, password=synthetic-pass'));
  assert.ok(output.includes('node-ss = ss, 192.0.2.13, 8388, encrypt-method=aes-128-gcm'));
  assert.ok(output.includes('node-trojan = trojan, 192.0.2.14, 443'));
  assert.ok(output.includes('node-vmess = vmess, 192.0.2.15, 443'));
  assert.ok(!output.includes('node-unknown'));
  assert.ok(output.includes('policy-regex-filter=.*'));
  assert.ok(output.includes('[Host]\nexample.test = 192.0.2.1'));
  const none = mergeFullConfig('shadowrocket', SHADOW_TEMPLATE, b64('unknown://x\n'));
  assert.equal(none.includes('[Proxy]'), false);
  assert.ok(none.includes('[Proxy Group]'));
  const broken = mergeFullConfig('shadowrocket', SHADOW_TEMPLATE, '!!!not-base64!!!');
  assert.ok(broken.includes('[Rule]'));
});

test('parseFullConfigTemplateUrl：合法/非法形态矩阵（不含 token 回显）', () => {
  assert.equal(parseFullConfigTemplateUrl('/raw/abc-123').ok, true);
  assert.equal(parseFullConfigTemplateUrl('/raw/abc-123?token=fixture').ok, true);
  assert.equal(parseFullConfigTemplateUrl('  https://example.test/t.yaml  ').ok, true);
  assert.equal(parseFullConfigTemplateUrl('HTTP://EXAMPLE.TEST/t').ok, true);
  const invalid = [
    '',
    '   ',
    null,
    1,
    'ftp://example.test/a',
    'file:///etc/passwd',
    'data:text/plain,x',
    'javascript:alert(1)',
    'https://user:pass@example.test/t',
    'https://example.test/a#frag',
    '/raw/x?foo=1',
    '/raw/x?token=a&b=1',
    '/raw/x?token=',
    '/raw/x#frag',
    '/raw/',
    '/raw/a/b',
    '/raw/..',
    '/raw/ab',
    '/raw/ABC-123',
    '/raw/abc.point',
    '/raw/abc%2e',
    '/raw/abc-123?%74oken=x',
    'https://example.test/a b',
    'https://example.test/a\nb',
    'https://example.test/\u0000',
    'https://example.test/' + 'a'.repeat(2050),
  ];
  for (const value of invalid) {
    const result = parseFullConfigTemplateUrl(value);
    assert.equal(result.ok, false, `应拒绝 ${JSON.stringify(value).slice(0, 60)}`);
    if (!result.ok) assert.ok(!result.message.includes('fixture'));
  }
});

const RAW_TEMPLATE_AGG = {
  id: 7,
  slug: 'raw-template-1',
  kind: 'file',
  config: { format: 'raw' },
  enabled: true,
  expiresAt: null,
  updatedAt: '2026-12-31T00:00:00.000Z',
};

function rawTemplateParsed() {
  const parsed = parseFullConfigTemplateUrl('/raw/raw-template-1?token=fixture-token');
  assert.equal(parsed.ok, true);
  if (!parsed.ok) throw new Error('parsed');
  return parsed.value;
}

test('raw 模板内部解析：不发起出站、按 URL token 校验', async () => {
  let fetchCalls = 0;
  const captured: Array<{ credentials: string[] }> = [];
  const deps = {
    aggregates: fakeAggregates({ raw: RAW_TEMPLATE_AGG, captured }),
    buildFile: () => ({ content: 'proxies: []\n', lastModified: '2026-12-30T00:00:00.000Z' }),
    fetchImpl: async () => {
      fetchCalls += 1;
      return fakeResponse({ chunks: ['x'] });
    },
    now: () => 1000,
  };
  const result = await fetchFullConfigTemplate(deps, rawTemplateParsed());
  assert.equal(result.content, 'proxies: []\n');
  assert.match(result.contentHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(captured[0].credentials, ['fixture-token']);
  assert.equal(fetchCalls, 0, 'raw 模板不得发起任何出站请求');
  await assert.rejects(
    fetchFullConfigTemplate(
      { ...deps, aggregates: fakeAggregates({ raw: RAW_TEMPLATE_AGG, allowed: false }) },
      rawTemplateParsed(),
    ),
    (err: unknown) =>
      err instanceof FullConfigUnavailableError && err.message === 'full_config_unavailable',
  );
  await assert.rejects(
    fetchFullConfigTemplate(
      { ...deps, aggregates: fakeAggregates({ raw: { ...RAW_TEMPLATE_AGG, kind: 'substore' } }) },
      rawTemplateParsed(),
    ),
    FullConfigUnavailableError,
  );
});

test('raw 模板内部解析：停用/过期/格式不符/HTML/超 1 MiB 失败', async () => {
  const deps = {
    aggregates: fakeAggregates({ raw: RAW_TEMPLATE_AGG }),
    buildFile: () => ({ content: 'proxies: []\n' }),
    now: () => 1000,
  };
  for (const variant of [
    { ...RAW_TEMPLATE_AGG, enabled: false },
    { ...RAW_TEMPLATE_AGG, expiresAt: '2000-01-01T00:00:00.000Z' },
    { ...RAW_TEMPLATE_AGG, config: { format: 'opml' } },
  ]) {
    await assert.rejects(
      fetchFullConfigTemplate(
        { ...deps, aggregates: fakeAggregates({ raw: variant }) },
        rawTemplateParsed(),
      ),
      FullConfigUnavailableError,
    );
  }
  await assert.rejects(
    fetchFullConfigTemplate(
      { ...deps, buildFile: () => ({ content: '<html>x</html>' }) },
      rawTemplateParsed(),
    ),
    FullConfigUnavailableError,
  );
  await assert.rejects(
    fetchFullConfigTemplate(
      { ...deps, buildFile: () => ({ content: 'a'.repeat(FULL_CONFIG_MAX_BYTES + 1) }) },
      rawTemplateParsed(),
    ),
    FullConfigUnavailableError,
  );
});

const ip = (...parts: Array<number | string>) => parts.join('.');
const BLOCKED_URLS = [
  'http://127.0.0.1/t',
  'http://[::1]/t',
  `http://${ip(10, 0, 0, 1)}/t`,
  `http://${ip(172, 16, 0, 1)}/t`,
  `http://${ip(192, 168, 1, 1)}/t`,
  'http://169.254.169.254/latest/meta-data/',
  `http://${ip(100, 64, 0, 1)}/t`,
  'http://localhost/t',
  'http://metadata.google.internal/t',
  'http://x.local/t',
  'http://x.internal/t',
  'http://198.18.0.1/t',
  'http://0x7f000001/t',
  'http://0177.0.0.1/t',
  'http://127.1/t',
];

test('外部模板安全出站：私网/回环/元数据/非法协议在连接前拒绝（默认 resolveSafeTarget）', async () => {
  assert.equal(FULL_CONFIG_TIMEOUT_MS, 10_000);
  assert.equal(FULL_CONFIG_MAX_BYTES, 1024 * 1024);
  assert.equal(FULL_CONFIG_MAX_REDIRECTS, 3);
  let fetchCalls = 0;
  const deps = {
    aggregates: fakeAggregates({}),
    buildFile: () => ({ content: '' }),
    fetchImpl: async () => {
      fetchCalls += 1;
      return fakeResponse({ chunks: ['x'] });
    },
    now: () => 1_000_000,
  };
  for (const raw of BLOCKED_URLS) {
    const parsed = parseFullConfigTemplateUrl(raw);
    assert.equal(parsed.ok, true, `保存形态应合法：${raw}`);
    if (!parsed.ok) continue;
    await assert.rejects(
      fetchFullConfigTemplate(deps, parsed.value),
      FullConfigUnavailableError,
      raw,
    );
  }
  assert.equal(fetchCalls, 0, 'SSRF 阻断必须发生在连接前');
});

test('外部模板安全出站：域名解析到私网同样在连接前拒绝', async () => {
  let fetchCalls = 0;
  const parsed = parseFullConfigTemplateUrl('https://templates.example.test/a.yaml');
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  await assert.rejects(
    fetchFullConfigTemplate(
      {
        aggregates: fakeAggregates({}),
        buildFile: () => ({ content: '' }),
        now: () => 1_000_000,
        fetchImpl: async () => {
          fetchCalls += 1;
          return fakeResponse({ chunks: ['x'] });
        },
        resolveTarget: (url: string) =>
          resolveSafeTarget(url, {
            lookup: async () => [{ address: ip(10, 1, 2, 3), family: 4 }],
          }),
      },
      parsed.value,
    ),
    FullConfigUnavailableError,
  );
  assert.equal(fetchCalls, 0);
});

function externalBaseDeps() {
  return {
    aggregates: fakeAggregates({}),
    buildFile: () => ({ content: '' }),
    resolveTarget: async (url: string) => new URL(url),
    fetchImpl: async () => fakeResponse({ chunks: ['x'] }),
    now: () => 1_000_000,
  };
}

test('外部模板出站：重定向逐跳校验与最多 3 跳', async () => {
  const parsed = parseFullConfigTemplateUrl('https://templates.example.test/a.yaml');
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const baseDeps = externalBaseDeps();
  const visited: string[] = [];
  const redirectFetch = (statuses: number[]) => async (input: unknown) => {
    visited.push(String(input));
    const status = statuses[Math.min(visited.length - 1, statuses.length - 1)];
    if (status >= 300 && status < 400) {
      return fakeResponse({ status, headers: { location: `/hop-${visited.length}` } });
    }
    return fakeResponse({ status, chunks: ['proxies: []\n'] });
  };
  const ok3 = await fetchFullConfigTemplate(
    { ...baseDeps, fetchImpl: redirectFetch([302, 302, 302, 200]) },
    parsed.value,
  );
  assert.equal(ok3.content, 'proxies: []\n');
  visited.length = 0;
  await assert.rejects(
    fetchFullConfigTemplate(
      { ...baseDeps, fetchImpl: redirectFetch([302, 302, 302, 302]) },
      parsed.value,
    ),
    FullConfigUnavailableError,
  );
  assert.equal(visited.length, 4);
  visited.length = 0;
  await assert.rejects(
    fetchFullConfigTemplate(
      {
        ...baseDeps,
        resolveTarget: async (url: string) => {
          if (url.includes('private.example.test')) throw new Error('blocked');
          return new URL(url);
        },
        fetchImpl: async (input: unknown) => {
          visited.push(String(input));
          return fakeResponse({
            status: 302,
            headers: { location: 'http://private.example.test/x' },
          });
        },
      },
      parsed.value,
    ),
    FullConfigUnavailableError,
  );
  assert.equal(visited.length, 1, '重定向到私网不得发起第二跳');
});

test('外部模板出站：非 2xx/HTML 拒绝，Content-Type 不强制', async () => {
  const parsed = parseFullConfigTemplateUrl('https://templates.example.test/a.yaml');
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const baseDeps = externalBaseDeps();
  for (const status of [404, 500]) {
    await assert.rejects(
      fetchFullConfigTemplate(
        { ...baseDeps, fetchImpl: async () => fakeResponse({ status, chunks: ['err'] }) },
        parsed.value,
      ),
      FullConfigUnavailableError,
    );
  }
  const html = fakeResponse({
    headers: { 'content-type': 'text/html' },
    chunks: ['  <!DOCTYPE html><html></html>'],
  });
  await assert.rejects(
    fetchFullConfigTemplate({ ...baseDeps, fetchImpl: async () => html }, parsed.value),
    FullConfigUnavailableError,
  );
  const octet = fakeResponse({
    headers: { 'content-type': 'application/octet-stream' },
    chunks: ['proxies: []\n'],
  });
  const okOctet = await fetchFullConfigTemplate(
    { ...baseDeps, fetchImpl: async () => octet },
    parsed.value,
  );
  assert.equal(okOctet.content, 'proxies: []\n');
});

test('外部模板出站：1 MiB 边界与整体超时失败', async () => {
  const parsed = parseFullConfigTemplateUrl('https://templates.example.test/a.yaml');
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const baseDeps = externalBaseDeps();
  await assert.rejects(
    fetchFullConfigTemplate(
      {
        ...baseDeps,
        fetchImpl: async () =>
          fakeResponse({ chunks: [Buffer.alloc(FULL_CONFIG_MAX_BYTES + 1, 0x61)] }),
      },
      parsed.value,
    ),
    FullConfigUnavailableError,
  );
  const exact = await fetchFullConfigTemplate(
    {
      ...baseDeps,
      fetchImpl: async () => fakeResponse({ chunks: [Buffer.alloc(FULL_CONFIG_MAX_BYTES, 0x61)] }),
    },
    parsed.value,
  );
  assert.equal(exact.content.length, FULL_CONFIG_MAX_BYTES);
  const slow = async (_input: unknown, init: Record<string, unknown>) =>
    new Promise((_resolve, reject) => {
      const signal = init.signal as AbortSignal;
      signal.addEventListener('abort', () => reject(new Error('aborted')));
    });
  await assert.rejects(
    fetchFullConfigTemplate({ ...baseDeps, fetchImpl: slow, timeoutMs: 30 }, parsed.value),
    FullConfigUnavailableError,
  );
});

test('外部模板出站：每跳重新解析并固定地址，第二跳私网/DNS rebinding 阻断', async () => {
  const parsed = parseFullConfigTemplateUrl('https://templates.example.test/a.yaml');
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const resolved: string[] = [];
  let hop = 0;
  const ok = await fetchFullConfigTemplate(
    {
      aggregates: fakeAggregates({}),
      buildFile: () => ({ content: '' }),
      now: () => 1_000_000,
      resolveTarget: async (url: string) => {
        resolved.push(url);
        return resolveSafeTarget(url, {
          lookup: async () => [{ address: '93.184.216.34', family: 4 }],
        });
      },
      fetchImpl: async (input: unknown) => {
        const tagged = readSafeTarget(input);
        assert.deepEqual(tagged?.addresses, [{ address: '93.184.216.34', family: 4 }]);
        hop += 1;
        if (hop === 1) return fakeResponse({ status: 302, headers: { location: '/next' } });
        return fakeResponse({ chunks: ['proxies: []\n'] });
      },
    },
    parsed.value,
  );
  assert.equal(ok.content, 'proxies: []\n');
  assert.deepEqual(resolved, [
    'https://templates.example.test/a.yaml',
    'https://templates.example.test/next',
  ]);
  let fetches = 0;
  await assert.rejects(
    fetchFullConfigTemplate(
      {
        aggregates: fakeAggregates({}),
        buildFile: () => ({ content: '' }),
        now: () => 1_000_000,
        resolveTarget: (url: string) =>
          resolveSafeTarget(url, {
            lookup: async () =>
              url.includes('/next')
                ? [{ address: ip(10, 0, 0, 5), family: 4 }]
                : [{ address: '93.184.216.34', family: 4 }],
          }),
        fetchImpl: async () => {
          fetches += 1;
          return fakeResponse({ status: 302, headers: { location: '/next' } });
        },
      },
      parsed.value,
    ),
    FullConfigUnavailableError,
  );
  assert.equal(fetches, 1, '重定向后的私网解析必须在第二跳连接前阻断');
});

/* ---------------- F-5 守卫：完整配置模板获取的 deadline 使用注入实时时钟 ---------------- */

interface GuardHarness {
  clock: { value: number };
  counts: { fetch: number; resolve: number; engine: number; db: number; cancel: number };
  logs: Array<{ message: string; fields?: Record<string, unknown> }>;
  result?: unknown;
}

const GUARD_AGGREGATE = {
  id: 41,
  slug: 'guard-full-config',
  kind: 'substore',
  collection: 'default',
  config: { subscriptions: ['节点'] },
  enabled: true,
  revision: 1,
  updatedAt: '2026-12-30T00:00:00.000Z',
};

function guardHarness(): GuardHarness {
  return {
    clock: { value: 1_000_000 },
    counts: { fetch: 0, resolve: 0, engine: 0, db: 0, cancel: 0 },
    logs: [],
  };
}

function guardDeps(
  harness: GuardHarness,
  fetchImpl: (input: unknown, init: Record<string, unknown>) => Promise<unknown>,
  options: { timeoutMs?: number; now?: () => number } = {},
) {
  return {
    db: {
      prepare: () => {
        harness.counts.db += 1;
        return { get: () => undefined, run: () => ({ changes: 0 }) };
      },
    },
    aggregates: {
      findInternalBySlug: () => null,
      isSubscriptionEnabled: () => true,
      accessKeyAuth: null,
    },
    buildFile: () => ({ content: '' }),
    fetchEngine: async () => {
      harness.counts.engine += 1;
      return MIHOMO_ENGINE;
    },
    fetchImpl: (input: unknown, init: Record<string, unknown>) => {
      harness.counts.fetch += 1;
      return fetchImpl(input, init);
    },
    resolveTarget: async (url: string) => {
      harness.counts.resolve += 1;
      return new URL(url);
    },
    now: options.now ?? (() => harness.clock.value),
    log: {
      warn: (message: string, fields?: Record<string, unknown>) =>
        harness.logs.push({ message, fields }),
    },
    templateLimits: { timeoutMs: options.timeoutMs ?? 30 },
  };
}

function guardInput() {
  return {
    aggregate: GUARD_AGGREGATE,
    client: 'mihomo',
    templateUrl: 'https://templates.example.test/guard.yaml',
    options: {},
  };
}

async function expectGuardReject(promise: Promise<unknown>) {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof FullConfigUnavailableError);
    assert.equal(err.message, 'full_config_unavailable');
    return true;
  });
}

function expectGuardLog(harness: GuardHarness) {
  assert.equal(harness.logs.length, 1);
  assert.equal(harness.logs[0].message, '完整配置模板获取失败');
  assert.deepEqual(harness.logs[0].fields, {
    slug: 'guard-full-config',
    client: 'mihomo',
    category: 'template_fetch',
  });
}

test('F-5 守卫对照组：时钟不推进时经 buildFullConfigContent 成功合并返回', async () => {
  const harness = guardHarness();
  const deps = guardDeps(harness, async () => fakeResponse({ chunks: [MIHOMO_TEMPLATE] }));
  const result = await buildFullConfigContent(deps as never, guardInput() as never);
  assert.equal(result.cache, 'fresh');
  assert.match(result.body, /node-a/);
  assert.equal(harness.counts.fetch, 1);
  assert.equal(harness.counts.resolve, 1);
  assert.equal(harness.counts.engine, 1);
  assert.equal(harness.logs.length, 0);
});

test('F-5 守卫：未注入 deps.now 时使用实时时钟（成功路径不变）', async () => {
  const harness = guardHarness();
  const deps = {
    ...guardDeps(harness, async () => fakeResponse({ chunks: [MIHOMO_TEMPLATE] }), {
      timeoutMs: 5_000,
    }),
    now: undefined,
  };
  const result = await buildFullConfigContent(deps as never, guardInput() as never);
  assert.equal(result.cache, 'fresh');
  assert.equal(harness.counts.fetch, 1);
  assert.equal(harness.counts.engine, 1);
});

test('F-5 守卫跳间：首跳 3xx 后时钟越过 deadline 拒绝且不发起后续 fetch', async () => {
  const harness = guardHarness();
  const deps = guardDeps(harness, async () => {
    harness.clock.value += 100;
    return fakeResponse({ status: 302, headers: { location: '/next' } });
  });
  await expectGuardReject(buildFullConfigContent(deps as never, guardInput() as never));
  assert.equal(harness.counts.fetch, 1, '超 deadline 不得发起第二跳 fetch');
  assert.equal(harness.counts.resolve, 1);
  assert.equal(harness.counts.engine, 0);
  assert.equal(harness.counts.db, 0);
  expectGuardLog(harness);
});

test('F-5 守卫块间：reader 读数推进时钟越过 deadline 时取消 reader 并拒绝', async () => {
  const harness = guardHarness();
  let reads = 0;
  const deps = guardDeps(harness, async () => ({
    status: 200,
    headers: { get: () => null },
    body: {
      getReader: () => ({
        read: async () => {
          reads += 1;
          if (reads > 1) return { done: true };
          harness.clock.value += 100;
          return { done: false, value: new TextEncoder().encode('proxies: []\n') };
        },
        cancel: async () => {
          harness.counts.cancel += 1;
        },
      }),
    },
  }));
  await expectGuardReject(buildFullConfigContent(deps as never, guardInput() as never));
  assert.equal(harness.counts.fetch, 1);
  assert.equal(harness.counts.resolve, 1);
  assert.equal(harness.counts.cancel, 1, '块间超时必须 cancel reader');
  assert.equal(harness.counts.engine, 0);
  assert.equal(harness.counts.db, 0);
  expectGuardLog(harness);
});
