import assert from 'node:assert/strict';
import test from 'node:test';
import {
  convertRuleSources,
  parseRuleSource,
  RULE_FORMAT_ADGUARD,
  RULE_FORMAT_SING_BOX,
} from '../src/modules/rule-formats/service.js';

const MATRIX = [
  'DOMAIN,example.com,REJECT',
  'DOMAIN-SUFFIX,example.org,REJECT',
  'DOMAIN-KEYWORD,ads,REJECT',
  'DOMAIN-REGEX,^a.*$,REJECT',
  'IP-CIDR,198.51.100.0/24,REJECT',
  'IP-CIDR6,2001:db8::/32,REJECT',
  'SRC-IP-CIDR,203.0.113.0/24,REJECT',
  'DST-PORT,8080,REJECT',
  'SRC-PORT,443,REJECT',
  'GEOIP,CN,REJECT',
  'GEOSITE,github,REJECT',
  'RULE-SET,some-provider,REJECT',
  'MATCH,REJECT',
  'PROCESS-NAME,curl,REJECT',
  'DOMAIN,direct.example,DIRECT',
  'DOMAIN-SUFFIX,dup.example,REJECT',
  'DOMAIN-SUFFIX,dup.example,REJECT',
].join('\n');

function sources(content: string) {
  return [{ content, behavior: 'classical' }];
}

test('sing-box 矩阵：字段正确、去重、不可转换规则带行号跳过', () => {
  const result = convertRuleSources(sources(MATRIX), { format: RULE_FORMAT_SING_BOX });
  const parsed = JSON.parse(result.body);
  assert.equal(parsed.version, 1);
  assert.ok(Array.isArray(parsed.rules));
  assert.equal(parsed.rules.length, 11);
  assert.deepEqual(parsed.rules[0], { domain: ['example.com'] });
  assert.deepEqual(parsed.rules[1], { domain_suffix: ['example.org'] });
  assert.deepEqual(parsed.rules[2], { domain_keyword: ['ads'] });
  assert.deepEqual(parsed.rules[3], { domain_regex: ['^a.*$'] });
  assert.deepEqual(parsed.rules[4], { ip_cidr: ['198.51.100.0/24'] });
  assert.deepEqual(parsed.rules[5], { ip_cidr: ['2001:db8::/32'] });
  assert.deepEqual(parsed.rules[6], { source_ip_cidr: ['203.0.113.0/24'] });
  assert.deepEqual(parsed.rules[7], { port: ['8080'] });
  assert.deepEqual(parsed.rules[8], { source_port: ['443'] });
  assert.deepEqual(parsed.rules[9], { domain: ['direct.example'] });
  assert.deepEqual(parsed.rules[10], { domain_suffix: ['dup.example'] });

  assert.equal(result.stats.converted, 11);
  assert.equal(result.stats.skipped, 5);
  const reasons = result.skipped.map((item) => item.reason).join(' ');
  assert.match(reasons, /GEOIP/);
  assert.match(reasons, /GEOSITE/);
  assert.match(reasons, /rule-set/);
  assert.ok(result.skipped.every((item) => Number.isInteger(item.line) && item.line > 0));
  assert.ok(!result.body.includes('dup.example,REJECT'));
});

test('AdGuard 只输出所选策略的域名规则，跳过项包含行号与原因', () => {
  const result = convertRuleSources(sources(MATRIX), {
    format: RULE_FORMAT_ADGUARD,
    strategy: 'REJECT',
  });
  const lines = result.body.trimEnd().split('\n');
  assert.equal(lines[0], '! Sub-Deck AdGuard DNS filter');
  assert.match(lines.join('\n'), /策略：REJECT/);
  assert.match(result.body, /^\|example\.com\^$/m);
  assert.match(result.body, /^\|\|example\.org\^$/m);
  assert.match(result.body, /^\|\|dup\.example\^$/m);
  assert.ok(!result.body.includes('||direct.example^'));
  assert.ok(!result.body.includes('ads'));
  assert.ok(!result.body.includes('198.51.100.0/24'));
  assert.equal(result.stats.converted, 3);
  assert.ok(result.stats.skipped >= 13);
  const keyword = result.skipped.find((item) => item.type === 'DOMAIN-KEYWORD');
  assert.ok(keyword);
  assert.equal(keyword.line, 3);
  assert.match(keyword.reason, /关键词/);
  const geo = result.skipped.find((item) => item.type === 'GEOIP');
  assert.ok(geo);
  assert.match(geo.reason, /GEOIP/);
  // 源顺序保持：example.com 在 example.org 之前
  assert.ok(result.body.indexOf('|example.com^') < result.body.indexOf('||example.org^'));
});

test('AdGuard 选择其他策略时 results 为空但仍输出合法注释文件', () => {
  const result = convertRuleSources(
    sources('DOMAIN,a.example,DIRECT\nDOMAIN-SUFFIX,b.example,REJECT\n'),
    {
      format: RULE_FORMAT_ADGUARD,
      strategy: 'DIRECT',
    },
  );
  assert.match(result.body, /^\|a\.example\^$/m);
  assert.ok(!result.body.includes('b.example'));
  assert.equal(result.stats.converted, 1);

  const empty = convertRuleSources(sources('DOMAIN,a.example,REJECT\n'), {
    format: RULE_FORMAT_ADGUARD,
    strategy: 'DIRECT',
  });
  assert.equal(empty.stats.converted, 0);
  assert.match(empty.body, /合法的空过滤器/);
  assert.equal(empty.body.split('\n').filter((line) => line && !line.startsWith('!')).length, 0);
});

test('空规则集输出合法空结构与 200 等价响应', () => {
  const sing = convertRuleSources(sources(''), { format: RULE_FORMAT_SING_BOX });
  assert.equal(sing.body, '{"version":1,"rules":[]}');
  assert.deepEqual(JSON.parse(sing.body), { version: 1, rules: [] });
  assert.equal(sing.stats.converted, 0);

  const adg = convertRuleSources(sources('# comment only\n'), {
    format: RULE_FORMAT_ADGUARD,
    strategy: 'REJECT',
  });
  assert.match(adg.body, /^! /);
  assert.equal(adg.stats.converted, 0);
});

test('behavior=domain/ipcidr 的纯值规则集按对应字段输出', () => {
  const domain = convertRuleSources(
    [{ content: 'example.com\nexample.net\n', behavior: 'domain' }],
    { format: RULE_FORMAT_SING_BOX },
  );
  assert.deepEqual(JSON.parse(domain.body).rules, [
    { domain_suffix: ['example.com'] },
    { domain_suffix: ['example.net'] },
  ]);
  // 无策略，AdGuard 全部跳过但仍 200 合法空文件
  const adg = convertRuleSources([{ content: 'example.com\n', behavior: 'domain' }], {
    format: RULE_FORMAT_ADGUARD,
    strategy: 'REJECT',
  });
  assert.equal(adg.stats.converted, 0);
  assert.match(adg.skipped[0].reason, /策略/);

  const ip = convertRuleSources(
    [{ content: '198.51.100.0/24\n2001:db8::/32\n', behavior: 'ipcidr' }],
    { format: RULE_FORMAT_SING_BOX },
  );
  assert.deepEqual(JSON.parse(ip.body).rules, [
    { ip_cidr: ['198.51.100.0/24'] },
    { ip_cidr: ['2001:db8::/32'] },
  ]);
});

test('YAML rule-provider 归一化后可转换，注释与大小写兼容', () => {
  const yaml = `payload:\n  - "DOMAIN-SUFFIX,yaml.example,REJECT"\n  - "IP-CIDR,198.18.0.0/15,REJECT"\n`;
  const parsed = parseRuleSource(yaml, { behavior: 'classical' });
  assert.equal(parsed.rules.length, 2);
  const result = convertRuleSources(sources(yaml), { format: RULE_FORMAT_SING_BOX });
  assert.deepEqual(JSON.parse(result.body).rules, [
    { domain_suffix: ['yaml.example'] },
    { ip_cidr: ['198.18.0.0/15'] },
  ]);
});

test('AdGuard 过滤通配符与过滤语法字符，避免注入', () => {
  const result = convertRuleSources(
    sources(
      'DOMAIN,*.wild.example,REJECT\nDOMAIN,evil|example^,REJECT\nDOMAIN-SUFFIX,+.ok.example,REJECT\n',
    ),
    { format: RULE_FORMAT_ADGUARD, strategy: 'REJECT' },
  );
  assert.ok(!result.body.includes('*.wild'));
  assert.ok(!result.body.includes('evil|'));
  assert.match(result.body, /^\|\|ok\.example\^$/m);
  assert.equal(result.stats.converted, 1);
  assert.equal(result.stats.skipped, 2);
});
