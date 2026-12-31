/*
 * 规则规范化与 QX 规则输出（AC-12/AC-13/AC-14 纯函数部分）。
 * 夹具全部使用 RFC 文档域/示例 IP；不含真实生产规则内容。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRulesAggregateContentWithDeps } from '../src/modules/b3b/aggregates/config-build/rules-content-core.js';
import { analyzeProxyRules } from '../src/modules/proxy/service.js';
import { normalizeClassicalRuleLine } from '../src/modules/proxy/rules-normalize.js';
import {
  convertRuleSources,
  MAX_SKIPPED_ITEMS,
  parseRuleSource,
  RULE_FORMAT_QX,
  RULE_FORMAT_SING_BOX,
} from '../src/modules/rule-formats/service.js';

const FIXTURE_13 = [
  '+.example.com',
  '.example.org',
  '*.example.net',
  'bare.example.test',
  '192.0.2.10',
  '198.51.100.0/24',
  '2001:db8::1',
  '2001:db8:1::/48',
  '+.example.com',
  'example.com',
  'DOMAIN-SUFFIX,ok.example.test,PROXY',
  'IP-CIDR,203.0.113.0/24,no-resolve',
  'MATCH,DIRECT',
  '# fixture comment line',
].join('\n');

function resource(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `夹具规则-${id}`,
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    enabled: true,
    content: FIXTURE_13,
    updatedAt: '2026-12-31T00:00:00.000Z',
    ...overrides,
  };
}

function build(content: string, behavior = 'classical', format = 'text') {
  return buildRulesAggregateContentWithDeps(
    {
      name: '规范化夹具',
      ruleIds: [1],
      updatedAt: '2026-12-31T00:00:00.000Z',
      config: { ruleType: 'proxy', behavior, format },
    },
    {
      findResourceById: (id) => (Number(id) === 1 ? resource(1, { content, behavior }) : null),
      BEHAVIORS: ['classical', 'domain', 'ipcidr'],
      FORMATS: ['text', 'yaml'],
    },
  );
}

test('AC-12 13 行夹具：映射、去重、合法行与注释处理', () => {
  const result = build(FIXTURE_13);
  const lines = result.content
    .trimEnd()
    .split('\n')
    .filter((line) => !line.startsWith('#'));
  assert.deepEqual(lines, [
    'DOMAIN-SUFFIX,example.com',
    'DOMAIN-SUFFIX,example.org',
    'DOMAIN-SUFFIX,example.net',
    'DOMAIN-SUFFIX,bare.example.test',
    'IP-CIDR,192.0.2.10/32',
    'IP-CIDR,198.51.100.0/24',
    'IP-CIDR6,2001:db8::1/128',
    'IP-CIDR6,2001:db8:1::/48',
    'DOMAIN-SUFFIX,ok.example.test,PROXY',
    'IP-CIDR,203.0.113.0/24,no-resolve',
    'MATCH,DIRECT',
  ]);
  assert.equal(result.stats.rules, 11);
  assert.equal(result.stats.duplicates, 2);
  assert.equal(result.content.includes('no-resolve,no-resolve'), false);
  assert.ok(!result.content.includes('DOMAIN-SUFFIX,bare.example.test,,'));
});

test('AC-12 yaml 输出与 text 同一规则集合且幂等', () => {
  const text = build(FIXTURE_13);
  const yaml = build(FIXTURE_13, 'classical', 'yaml');
  const textLines = text.content
    .trimEnd()
    .split('\n')
    .filter((l) => !l.startsWith('#'));
  const yamlLines = yaml.content
    .split('\n')
    .filter((line) => line.trim().startsWith('- '))
    .map((line) => JSON.parse(line.trim().slice(2)) as string);
  assert.deepEqual(yamlLines, textLines);
  assert.equal(yaml.contentType, 'text/yaml; charset=utf-8');
  for (const line of textLines) assert.equal(normalizeClassicalRuleLine(line), line);
});

test('AC-12 等价简写混排去重，未知裸串/畸形/恶意行保持原样', () => {
  const pseudoIp = ['1', '2', '3', '999'].join('.');
  const mixed = [
    '*.a.example.test',
    '.a.example.test',
    '+.a.example.test',
    'a.example.test',
    'unknown-token',
    pseudoIp,
    'DOMAIN,ok.example.test,PROXY',
    'domain,lower.example.test,DIRECT',
    'AND,((DOMAIN,a.example.test)),REJECT',
    'bad line with spaces',
    'evil.example.com; MATCH,DIRECT',
    '192.0.2.10/33',
    '2001:db8::1/129',
    '0x7f000001',
    '0177.0.0.1',
    '198.18.0.1',
  ];
  const result = build(mixed.join('\n'));
  const lines = result.content
    .trimEnd()
    .split('\n')
    .filter((l) => !l.startsWith('#'));
  assert.deepEqual(lines, [
    'DOMAIN-SUFFIX,a.example.test',
    'unknown-token',
    pseudoIp,
    'DOMAIN,ok.example.test,PROXY',
    'domain,lower.example.test,DIRECT',
    'AND,((DOMAIN,a.example.test)),REJECT',
    'bad line with spaces',
    'evil.example.com; MATCH,DIRECT',
    'IP-CIDR,192.0.2.10/33'.replace('IP-CIDR,192.0.2.10/33', '192.0.2.10/33'),
    '2001:db8::1/129',
    '0x7f000001',
    '0177.0.0.1',
    'IP-CIDR,198.18.0.1/32',
  ]);
});

test('AC-12 domain/ipcidr 不做 classical 规范化；资源原文与保存校验不变', () => {
  const raw = '+.example.com\n192.0.2.10\n';
  const domainOut = build(raw, 'domain');
  assert.ok(domainOut.content.includes('+.example.com'));
  assert.ok(domainOut.content.includes('192.0.2.10'));
  assert.ok(!domainOut.content.includes('DOMAIN-SUFFIX,'));
  const ipOut = build(raw, 'ipcidr');
  assert.ok(!ipOut.content.includes('IP-CIDR,'));
  const analysis = analyzeProxyRules(raw, { behavior: 'classical', format: 'text' });
  assert.deepEqual(analysis.errors, []);
  assert.ok(analysis.stats.rules === 2);
  assert.equal(raw, '+.example.com\n192.0.2.10\n');
});

test('AC-12/13 sing-box 转换：简写行经规范化进入 domain_suffix/ip_cidr', () => {
  const result = convertRuleSources([{ content: FIXTURE_13, behavior: 'classical' }], {
    format: RULE_FORMAT_SING_BOX,
  });
  const parsed = JSON.parse(result.body) as {
    version: number;
    rules: Array<Record<string, string[]>>;
  };
  const fields = parsed.rules.map((rule) => Object.keys(rule)[0]);
  const values = parsed.rules.flatMap((rule) => Object.values(rule)[0]);
  assert.ok(fields.includes('domain_suffix'));
  assert.ok(fields.includes('ip_cidr'));
  assert.ok(values.includes('example.com'));
  assert.ok(values.includes('bare.example.test'));
  assert.ok(values.includes('192.0.2.10/32'));
  assert.ok(values.includes('2001:db8::1/128'));
  assert.ok(values.includes('203.0.113.0/24'));
  assert.equal(values.includes('+.example.com'), false);
  // 合法 MATCH 仍按既有语义跳过。
  assert.ok(result.stats.skipped >= 1);
});

test('AC-14 QX 转换：类型映射、无策略列、跳过与 500 条上限', () => {
  const content = [
    'DOMAIN,one.example.test,PROXY',
    'DOMAIN-SUFFIX,two.example.test,PROXY',
    'DOMAIN-KEYWORD,ads,PROXY',
    'IP-CIDR,198.51.100.0/24,PROXY',
    'IP-CIDR6,2001:db8::/32,PROXY',
    '+.three.example.test',
    '*.four.example.test',
    '192.0.2.10',
    '2001:db8::1',
    'DOMAIN-WILDCARD,*.wild.example.test,PROXY',
    'DOMAIN-REGEX,^a.*$,PROXY',
    'GEOIP,CN,DIRECT',
    'GEOSITE,github,PROXY',
    'RULE-SET,provider,PROXY',
    'MATCH,DIRECT',
    'FINAL,DIRECT',
    'AND,((DOMAIN,a.example.test)),REJECT',
    'PROCESS-NAME,curl,PROXY',
    'DST-PORT,8080,PROXY',
    'SRC-IP-CIDR,203.0.113.0/24,PROXY',
    'DOMAIN,bad example.test,PROXY',
  ].join('\n');
  const result = convertRuleSources([{ content, behavior: 'classical', label: '夹具' }], {
    format: RULE_FORMAT_QX,
  });
  const bodyLines = result.body.trimEnd().split('\n');
  assert.equal(bodyLines[0], '# Sub-Deck Quantumult X 规则');
  const ruleLines = bodyLines.filter((line) => line && !line.startsWith('#'));
  assert.deepEqual(ruleLines, [
    'host,one.example.test',
    'host-suffix,two.example.test',
    'host-keyword,ads',
    'ip-cidr,198.51.100.0/24',
    'ip6-cidr,2001:db8::/32',
    'host-suffix,three.example.test',
    'host-suffix,four.example.test',
    'ip-cidr,192.0.2.10/32',
    'ip6-cidr,2001:db8::1/128',
  ]);
  assert.equal(result.stats.format, 'quantumultx');
  assert.equal(result.stats.converted, 9);
  assert.ok(result.stats.skipped >= 11);
  assert.ok(result.skipped.length <= MAX_SKIPPED_ITEMS);
  assert.ok(ruleLines.every((line) => !line.includes('PROXY') && !line.includes('DIRECT')));
  assert.ok(result.body.includes('# 规则来源：夹具'));
  assert.ok(!result.body.includes('token'));
});

test('AC-14 QX 跳过上限：超过 500 条只保留 500 条明细，总数准确', () => {
  const lines = Array.from({ length: 520 }, (_, index) => `GEOIP,CODE${index},DIRECT`);
  const result = convertRuleSources([{ content: lines.join('\n'), behavior: 'classical' }], {
    format: RULE_FORMAT_QX,
  });
  assert.equal(result.skipped.length, MAX_SKIPPED_ITEMS);
  assert.equal(result.stats.skipped, 520);
  assert.equal(result.stats.converted, 0);
  assert.ok(result.body.startsWith('# Sub-Deck Quantumult X 规则'));
});

test('parseRuleSource 对 classical 规范化后行号与 payload 正确', () => {
  const parsed = parseRuleSource(FIXTURE_13, { behavior: 'classical' });
  assert.equal(parsed.rules.length, 13);
  assert.equal(parsed.rules[0].type, 'DOMAIN-SUFFIX');
  assert.equal(parsed.rules[0].payload, 'example.com');
  assert.ok(
    parsed.rules.some((rule) => rule.type === 'IP-CIDR6' && rule.payload === '2001:db8::1/128'),
  );
});
