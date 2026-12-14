/*
 * 订阅节点统计解析（4.9.0，P-01～P-16）：
 * mihomo/Clash YAML 与 sing-box JSON 的受限解析、计数口径、隐私与异常结构。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  NodeStatsParseError,
  parseSubscriptionContent,
  isSupportedFormat,
} from '../src/modules/b3b/aggregates/node-stats/parser.js';
import { detectRegion } from '../src/modules/b3b/aggregates/node-stats/regions.js';
import {
  MAX_NODE_COUNT,
  nodeIdentity,
  summarizeNodes,
} from '../src/modules/b3b/aggregates/node-stats/summarize.js';
import { resolveAggregateFormat } from '../src/modules/b3b/aggregates/links.js';

const OPTS = { format: 'mihomo', clock: () => Date.now(), timeoutMs: 5000 };

type ParseOptions = {
  format: string;
  clock: () => number;
  timeoutMs: number;
};

function yamlBlock(items: string[]) {
  return `proxies:\n${items.map((item) => `  - ${item}`).join('\n')}\n`;
}

async function parse(text: string, options: ParseOptions = OPTS) {
  return parseSubscriptionContent(text, options);
}

async function rejects(text: string, options: ParseOptions = OPTS) {
  await assert.rejects(
    () => parse(text, options),
    (error) => error instanceof NodeStatsParseError && error.code === 'parse_failed',
  );
}

const EIGHT_ITEMS = [
  '{name: "🇭🇰 香港 01", type: ss, server: 192.0.2.1, port: 443, cipher: aes-128-gcm, password: nqs-pass}',
  '{name: "🇭🇰 香港 01 副本", type: shadowsocks, server: 192.0.2.1, port: 443, cipher: aes-128-gcm, password: nqs-pass}',
  '{name: "US 02", type: vmess, server: 192.0.2.2, port: 443, uuid: nqs-node-uuid, ws-opts: {path: /nqs-path}}',
  '{name: "重复名", type: vmess, server: 192.0.2.3, port: 443, uuid: nqs-node-uuid-2}',
  '{name: "重复名", type: vmess, server: 192.0.2.4, port: 443, uuid: nqs-node-uuid-3}',
  '{name: "日本 05", type: trojan, server: 2001:db8::1, port: 443, password: nqs-pass-2}',
  '{name: "神秘节点", type: tuic, server: 192.0.2.5, port: 443, uuid: nqs-node-uuid-4, password: nqs-pass-3}',
  '{name: "缺端口", type: ss, server: 192.0.2.6, password: nqs-pass-4}',
];
const EIGHT_NODES = yamlBlock(EIGHT_ITEMS);

function sumValues(counts: Record<string, number>) {
  return Object.values(counts).reduce((total, value) => total + value, 0);
}

test('P-01 块式 8 节点：计数对账、重复口径、策略组不计入', async () => {
  const text = [
    'mixed-port: 7890',
    'proxy-groups:',
    '  - {name: "自动", type: select, proxies: ["香港 01"]}',
    EIGHT_NODES.trimEnd(),
  ].join('\n');
  const summary = await parse(text);
  assert.equal(summary.nodeCount, 8);
  assert.equal(summary.duplicateCount, 1);
  assert.equal(summary.dedupeCount, 7);
  assert.equal(sumValues(summary.protocolCounts), 8);
  assert.equal(sumValues(summary.regionCounts), 8);
  assert.equal(summary.protocolCounts.ss, 3);
  assert.equal(summary.protocolCounts.vmess, 3);
  assert.equal(summary.regionCounts['香港'], 2);
  assert.equal(summary.regionCounts['未知'], 4);
});

test('P-02 流式/引号/注释/CRLF+BOM/中文 emoji 与块式等价', async () => {
  const blocks =
    "﻿# 头部注释\r\nproxies: [{name: \"🇭🇰 香港 01\", type: \"ss\", server: \"192.0.2.1\", port: 443, cipher: \"aes-128-gcm\", password: \"nqs-pass\"}, {name: '香港 01 副本 # 不是注释', type: 'ss', server: '192.0.2.1', port: '443', cipher: 'aes-128-gcm', password: 'nqs-pass'}] # 行内注释\r\nmixed-port: 7890\r\n";
  const summary = await parse(blocks);
  assert.equal(summary.nodeCount, 2);
  assert.equal(summary.duplicateCount, 1);
  assert.equal(summary.protocolCounts.ss, 2);
  assert.equal(summary.regionCounts['香港'], 2);
  const block = await parse(
    'proxies:\n  - name: "香港 A"\n    type: ss\n    server: 192.0.2.1\n    port: 443\n    password: p # c\n  - name: "日本 B"\n    type: trojan\n    server: 192.0.2.2\n    port: 443\n    password: q\n',
  );
  assert.equal(block.nodeCount, 2);
  assert.equal(block.regionCounts['香港'], 1);
  assert.equal(block.regionCounts['日本'], 1);
});

test('P-03 协议矩阵：别名归一、未知归其他、非节点类型不计入', async () => {
  const items = [
    ['ss', 'ss'],
    ['shadowsocks', 'ss'],
    ['vmess', 'vmess'],
    ['vless', 'vless'],
    ['trojan', 'trojan'],
    ['hysteria2', 'hysteria2'],
    ['tuic', 'tuic'],
    ['wireguard', 'wireguard'],
    ['http', 'http'],
    ['socks5', 'socks5'],
    ['socks', 'socks5'],
    ['brandnew', '其他'],
  ];
  const nodes = items.map(([type], index) => ({
    type,
    name: `N${index}`,
    server: `192.0.2.${index + 1}`,
    port: 443,
    password: `p${index}`,
  }));
  const summary = await summarizeNodes([
    ...nodes,
    { type: 'selector', name: 'S' },
    { type: 'direct', name: 'D' },
    { type: 'block', name: 'B' },
    { type: 'dns', name: 'DNS' },
  ]);
  assert.equal(summary.nodeCount, items.length);
  assert.equal(summary.protocolCounts.ss, 2);
  assert.equal(summary.protocolCounts.socks5, 2);
  assert.equal(summary.protocolCounts['其他'], 1);
  assert.equal(sumValues(summary.protocolCounts), summary.nodeCount);
});

test('P-04 地区矩阵：20+ 常见地区、旗帜优先、无法识别归未知', async () => {
  const cases = [
    ['🇭🇰 香港', '香港'],
    ['🇯🇵 日本', '日本'],
    ['🇸🇬 新加坡', '新加坡'],
    ['🇺🇸 美国', '美国'],
    ['🇰🇷 韩国', '韩国'],
    ['🇬🇧 英国', '英国'],
    ['🇩🇪 德国', '德国'],
    ['🇫🇷 法国', '法国'],
    ['🇳🇱 荷兰', '荷兰'],
    ['🇷🇺 俄罗斯', '俄罗斯'],
    ['🇨🇦 加拿大', '加拿大'],
    ['🇦🇺 澳大利亚', '澳大利亚'],
    ['🇹🇷 土耳其', '土耳其'],
    ['🇦🇪 阿联酋', '阿联酋'],
    ['🇹🇭 泰国', '泰国'],
    ['🇻🇳 越南', '越南'],
    ['🇲🇾 马来西亚', '马来西亚'],
    ['🇵🇭 菲律宾', '菲律宾'],
    ['🇮🇩 印度尼西亚', '印度尼西亚'],
    ['🇮🇹 意大利', '意大利'],
    ['🇪🇸 西班牙', '西班牙'],
    ['🇨🇭 瑞士', '瑞士'],
    ['🇸🇪 瑞典', '瑞典'],
    ['🇵🇱 波兰', '波兰'],
    ['🇿🇦 南非', '南非'],
    ['Frankfurt DE', '德国'],
    ['Tokyo JP', '日本'],
    ['AUS 悉尼', '澳大利亚'],
    ['🇯🇵 香港', '日本'],
    ['完全未知', '未知'],
  ];
  for (const [name, expected] of cases) assert.equal(detectRegion(name), expected, name);
  const summary = await summarizeNodes(
    cases.map(([name], index) => ({
      type: 'ss',
      name,
      server: `192.0.2.${index + 1}`,
      port: 1,
      password: 'p',
    })),
  );
  assert.equal(sumValues(summary.regionCounts), summary.nodeCount);
});

test('P-05 重复身份矩阵：仅名称不同算重复，缺关键字段不算', async () => {
  const base = { type: 'vmess', server: '192.0.2.9', port: 443, uuid: 'nqs-uuid' };
  assert.notEqual(nodeIdentity({ ...base, name: 'A' }), '');
  assert.equal(nodeIdentity({ type: 'vmess', name: 'A' }), '');
  assert.equal(nodeIdentity({ type: 'vmess', server: '192.0.2.9', name: 'A' }), '');
  assert.equal(nodeIdentity({ type: 'vmess', server: '192.0.2.9', port: 443, name: 'A' }), '');
  const sameIdentity = await summarizeNodes([
    { ...base, name: 'A' },
    { ...base, name: 'B' },
    { ...base, name: 'C' },
  ]);
  assert.equal(sameIdentity.duplicateCount, 2);
  const sameName = await summarizeNodes([
    { ...base, name: '同名' },
    { ...base, name: '同名', server: '192.0.2.10' },
    { ...base, name: '同名', uuid: 'nqs-uuid-2' },
  ]);
  assert.equal(sameName.duplicateCount, 0);
  const pathIdentity = await summarizeNodes([
    { ...base, name: 'A', 'ws-opts': { path: '/a' } },
    { ...base, name: 'B', 'ws-opts': { path: '/b' } },
  ]);
  assert.equal(pathIdentity.duplicateCount, 0);
});

test('P-06 重复与对账：3 份同身份 + 1 个同名不同身份', async () => {
  const nodes = [
    { type: 'ss', name: '香港', server: '192.0.2.1', port: 1, password: 'p' },
    { type: 'ss', name: '香港 2', server: '192.0.2.1', port: 1, password: 'p' },
    { type: 'ss', name: '香港 3', server: '192.0.2.1', port: 1, password: 'p' },
    { type: 'ss', name: '香港', server: '192.0.2.1', port: 2, password: 'p' },
    { type: 'vmess', name: '日本', server: '192.0.2.2', port: 1, uuid: 'u' },
  ];
  const summary = await summarizeNodes(nodes);
  assert.equal(summary.nodeCount, 5);
  assert.equal(summary.duplicateCount, 2);
  assert.equal(summary.dedupeCount, 3);
  assert.equal(summary.nodeCount, summary.dedupeCount + summary.duplicateCount);
  assert.equal(sumValues(summary.protocolCounts), 5);
  assert.equal(sumValues(summary.regionCounts), 5);
});

test('P-07 锚点/别名/多文档/非 proxies 顶层 → parse_failed', async () => {
  await rejects('proxies: &p [{name: a, type: ss, server: 192.0.2.1, port: 1, password: p}]\n');
  await rejects('proxies: *p\n');
  await rejects('proxies:\n  - &n {name: a, type: ss, server: 192.0.2.1, port: 1, password: p}\n');
  await rejects('---\nproxies: []\n---\nproxies: []\n');
  await rejects('- {name: a, type: ss, server: 192.0.2.1, port: 1, password: p}\n');
  await rejects('rules:\n  - DOMAIN,a.example\n');
  await rejects('outer:\n  proxies: []\n');
  await rejects('proxies: |\n  - {name: a, type: ss}\n');
});

test('P-08 缺失/非数组/非法项/空数组', async () => {
  await rejects('proxies: {}\n');
  await rejects('proxies: null\n');
  await rejects('proxies:\n  name: not-a-list\n');
  await rejects('proxies:\n  - just-a-string\n');
  await rejects('proxies:\n  - {name: no-type, server: 192.0.2.1, port: 1}\n');
  const empty = await parse('proxies: []\n');
  assert.deepEqual(
    { nodeCount: empty.nodeCount, dedupe: empty.dedupeCount, duplicate: empty.duplicateCount },
    { nodeCount: 0, dedupe: 0, duplicate: 0 },
  );
  assert.deepEqual(empty.protocolCounts, {});
  assert.deepEqual(empty.regionCounts, {});
  const noServer = await parse('proxies:\n  - {type: ss, name: no-server}\n');
  assert.equal(noServer.nodeCount, 1);
  assert.equal(noServer.duplicateCount, 0);
});

test('P-09 sing-box 只统计代理出站', async () => {
  const body = JSON.stringify({
    outbounds: [
      { type: 'selector', tag: 'select', outbounds: [] },
      { type: 'urltest', tag: 'auto', outbounds: [] },
      { type: 'direct', tag: 'direct' },
      { type: 'block', tag: 'block' },
      { type: 'dns', tag: 'dns' },
      {
        type: 'shadowsocks',
        tag: '🇭🇰 香港 1',
        server: '192.0.2.1',
        server_port: 8388,
        method: 'aes-128-gcm',
        password: 'p',
      },
      {
        type: 'shadowsocks',
        tag: '香港 2',
        server: '192.0.2.1',
        server_port: 8388,
        method: 'aes-128-gcm',
        password: 'p',
      },
      { type: 'trojan', tag: '日本 3', server: '2001:db8::2', server_port: 443, password: 'q' },
    ],
  });
  const summary = await parse(body, { ...OPTS, format: 'singbox' });
  assert.equal(summary.nodeCount, 3);
  assert.equal(summary.duplicateCount, 1);
  assert.equal(summary.protocolCounts.ss, 2);
  assert.equal(summary.protocolCounts.trojan, 1);
  assert.equal(summary.regionCounts['香港'], 2);
  assert.equal(summary.regionCounts['日本'], 1);
});

test('P-10 sing-box 缺失/非数组/malformed/空数组', async () => {
  const sb = { ...OPTS, format: 'singbox' };
  await rejects('{}', sb);
  await rejects('{"outbounds":{}}', sb);
  await rejects('{"outbounds":[{"tag":"no-type"}]}', sb);
  await rejects('not-json', sb);
  await rejects('[]', sb);
  const empty = await parse('{"outbounds":[]}', sb);
  assert.equal(empty.nodeCount, 0);
});

test('P-11 非 YAML/JSON、HTML、Base64 列表、根数组、空正文', async () => {
  await rejects('<html><body>error</body></html>\n');
  await rejects('c3M6Ly9leGFtcGxlLnRlc3Q6NDQz\n');
  await rejects('[]\n');
  await rejects('');
  await rejects('{"proxies": []}\n');
  await rejects('proxies: !!seq []\n');
});

test('P-13 确定性/幂等/顺序无关', async () => {
  const one = await parse(EIGHT_NODES);
  const two = await parse(EIGHT_NODES);
  assert.deepEqual(one, two);
  const reversed = await parse(yamlBlock([...EIGHT_ITEMS].reverse()));
  assert.equal(reversed.nodeCount, one.nodeCount);
  assert.equal(reversed.duplicateCount, one.duplicateCount);
  assert.deepEqual(reversed.protocolCounts, one.protocolCounts);
  assert.deepEqual(reversed.regionCounts, one.regionCounts);
});

test('P-14 千级节点在预算内完成', async () => {
  const items = [];
  for (let index = 0; index < 1000; index += 1) {
    items.push(
      `{name: "US node ${index}", type: ss, server: 192.0.2.${(index % 250) + 1}, port: ${1000 + index}, password: nqs-${index}}`,
    );
  }
  const started = Date.now();
  const summary = await parse(yamlBlock(items), { ...OPTS, timeoutMs: 5000 });
  assert.equal(summary.nodeCount, 1000);
  assert.ok(Date.now() - started < 5000);
});

test('P-15 摘要只含计数/地区名，无节点字段', async () => {
  const summary = await parse(EIGHT_NODES);
  assert.deepEqual(Object.keys(summary).sort(), [
    'dedupeCount',
    'duplicateCount',
    'nodeCount',
    'protocolCounts',
    'regionCounts',
  ]);
  const text = JSON.stringify(summary);
  for (const sentinel of [
    'nqs-node-uuid',
    'nqs-pass',
    '192.0.2.1',
    '2001:db8',
    '/nqs-path',
    '香港 01',
    'US 02',
  ]) {
    assert.ok(!text.includes(sentinel), `摘要出现了 ${sentinel}`);
  }
});

test('P-16 target 别名归一 mihomo，选项不建格式', () => {
  for (const alias of ['', 'mihomo', 'clash', 'meta', 'ClashMeta']) {
    assert.equal(resolveAggregateFormat(alias)?.id, 'mihomo', alias);
  }
  assert.equal(resolveAggregateFormat('singbox')?.id, 'singbox');
  for (const value of ['json', 'stash', 'surge', 'uri', 'default', 'v2ray']) {
    assert.notEqual(resolveAggregateFormat(value)?.id, 'mihomo', value);
  }
  assert.equal(isSupportedFormat('mihomo'), true);
  assert.equal(isSupportedFormat('singbox'), true);
  assert.equal(isSupportedFormat('stash'), false);
});

test('P-17 name/tag 超过 256 字符 → parse_failed；等于上限可解析', async () => {
  const long = 'x'.repeat(257);
  await rejects(
    `proxies:\n  - {name: "${long}", type: ss, server: 192.0.2.1, port: 1, password: p}\n`,
  );
  await rejects(
    JSON.stringify({
      outbounds: [
        { type: 'shadowsocks', tag: long, server: '192.0.2.1', server_port: 1, password: 'p' },
      ],
    }),
    { ...OPTS, format: 'singbox' },
  );
  const atLimit = await parse(
    `proxies:\n  - {name: "${'x'.repeat(256)}", type: ss, server: 192.0.2.1, port: 1, password: p}\n`,
  );
  assert.equal(atLimit.nodeCount, 1);
});

test('P-18 节点总数超过 5000 → parse_failed，不返回部分计数', async () => {
  const item = (index: number) =>
    `{name: "N${index}", type: ss, server: 192.0.2.1, port: ${(index % 60000) + 1}, password: p}`;
  await rejects(yamlBlock(Array.from({ length: 5001 }, (_, index) => item(index))));
  const atLimit = await parse(
    yamlBlock(Array.from({ length: MAX_NODE_COUNT }, (_, index) => item(index))),
  );
  assert.equal(atLimit.nodeCount, MAX_NODE_COUNT);
});

test('P-19 summarize 逐节点 checkpoint：可中止且让出事件循环', async () => {
  const nodes = Array.from({ length: 200 }, (_, index) => ({
    type: 'ss',
    name: `N${index}`,
    server: '192.0.2.1',
    port: index + 1,
    password: 'p',
  }));
  let yields = 0;
  let yieldedByImmediate = false;
  setImmediate(() => {
    yieldedByImmediate = true;
  });
  const summary = await summarizeNodes(nodes, {
    checkpoint: async () => {
      yields += 1;
      await new Promise((resolve) => setImmediate(resolve));
    },
  });
  assert.equal(summary.nodeCount, 200);
  assert.ok(yields >= 2, `summarize 未定期 checkpoint（${yields}）`);
  assert.equal(yieldedByImmediate, true);

  const aborted = new NodeStatsParseError('统计已关闭', 'aborted');
  await assert.rejects(
    () =>
      summarizeNodes(nodes, {
        checkpoint: async () => {
          throw aborted;
        },
      }),
    (error) => error === aborted,
  );
});

test('P-20 解析入口把 deadline checkpoint 传入 summarize（汇总阶段超时）', async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      parseSubscriptionContent(
        'proxies: [{name: "香港 01", type: ss, server: 192.0.2.1, port: 1, password: p}]\n',
        {
          format: 'mihomo',
          timeoutMs: 5000,
          // 前三次（deadline/解析前/解析后）未超时；summarize 首次 checkpoint 越过 deadline。
          clock: () => (calls++ >= 3 ? 10_000 : 0),
        },
      ),
    (error) => error instanceof NodeStatsParseError && error.code === 'timeout',
  );
});

test('P-21 接近 5 MiB 的最坏输入在 5 秒上限内退出', async () => {
  const line = `  - {name: "US ${'x'.repeat(200)}", type: ss, server: 192.0.2.1, port: 1, password: p}\n`;
  const repeated = Math.floor((5 * 1024 * 1024 - 32) / line.length);
  const body = `proxies:\n${line.repeat(repeated)}`;
  assert.ok(Buffer.byteLength(body, 'utf8') <= 5 * 1024 * 1024);
  const started = Date.now();
  await assert.rejects(
    () =>
      parseSubscriptionContent(body, {
        format: 'mihomo',
        timeoutMs: 1,
        clock: () => Date.now(),
      }),
    (error) => error instanceof NodeStatsParseError && error.code === 'timeout',
  );
  assert.ok(Date.now() - started < 5000, '最坏输入未在 5 秒内退出');
});
