import assert from 'node:assert/strict';
import test from 'node:test';
import {
  convertRuleSources,
  MAX_SKIPPED_ITEMS,
  normalizeStrategy,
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

function hasControlChars(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
    if (code === 0x2028 || code === 0x2029) return true;
  }
  return false;
}

test('normalizeStrategy 表驱动：默认/旧哨兵/控制字符/截断', () => {
  const cases: Array<[unknown, string]> = [
    [undefined, 'REJECT'],
    [null, 'REJECT'],
    ['', 'REJECT'],
    ['   ', 'REJECT'],
    ['\u0000\u007f\u0085\u2028\u2029', 'REJECT'],
    ['merge', 'REJECT'],
    ['dedupe', 'REJECT'],
    ['MERGE', 'REJECT'],
    ['Dedupe', 'REJECT'],
    ['  dedupe  ', 'REJECT'],
    ['\u0000merge\u2028', 'REJECT'],
    [' PROXY ', 'PROXY'],
    ['proxy', 'proxy'],
    ['RE\u0000JECT', 'REJECT'],
    ['RE\nJECT\t ', 'REJECT'],
    ['A'.repeat(100), 'A'.repeat(80)],
    [`${'B'.repeat(79)}  CD`, 'B'.repeat(79)],
    // 截断（80）并 trim 后才判断 merge/dedupe 旧哨兵，与前端 normalizeAdguardStrategy 同序。
    [`merge${' '.repeat(75)}x`, 'REJECT'],
    [`dedupe${' '.repeat(74)}x`, 'REJECT'],
    [`MERGE${' '.repeat(75)}x`, 'REJECT'],
    [`${'A'.repeat(80)}x`, 'A'.repeat(80)],
  ];
  for (const [input, expected] of cases) {
    assert.equal(normalizeStrategy(input), expected, JSON.stringify(input));
  }
});

const POLICY_RULES = [
  'DOMAIN-SUFFIX,reject.example,REJECT',
  'DOMAIN-SUFFIX,merge.example,MERGE',
  'DOMAIN-SUFFIX,dedupe.example,DEDUPE',
  'DOMAIN-SUFFIX,direct.example,DIRECT',
  'DOMAIN-SUFFIX,proxy.example,PROXY',
].join('\n');

test('AdGuard 默认/空白/旧哨兵策略回落 REJECT 且不命中 MERGE/DEDUPE', () => {
  const strategies = [
    undefined,
    '',
    '   ',
    'merge',
    'dedupe',
    'MERGE',
    'Dedupe',
    ' merge ',
    '\u0000merge',
  ];
  for (const strategy of strategies) {
    const result = convertRuleSources(sources(POLICY_RULES), {
      format: RULE_FORMAT_ADGUARD,
      strategy,
    });
    assert.equal(result.stats.strategy, 'REJECT', String(strategy));
    assert.match(result.body, /^! 策略：REJECT$/m);
    assert.match(result.body, /^\|\|reject\.example\^$/m);
    for (const name of ['merge.example', 'dedupe.example', 'direct.example', 'proxy.example']) {
      assert.ok(!result.body.includes(name), `${String(strategy)} 不应包含 ${name}`);
    }
    assert.equal(result.stats.converted, 1);
    for (const skipped of result.skipped) {
      assert.ok(Number.isInteger(skipped.line) && skipped.line > 0);
      assert.equal(typeof skipped.type, 'string');
      assert.ok(skipped.reason.length > 0);
      assert.equal(typeof skipped.source, 'string');
    }
    const mergeSkip = result.skipped.find((item) => item.reason.includes('MERGE'));
    assert.ok(mergeSkip);
    assert.equal(mergeSkip.line, 2);
    assert.match(mergeSkip.reason, /策略为 MERGE，未纳入所选策略 REJECT/);
  }
  const direct = convertRuleSources(sources(POLICY_RULES), {
    format: RULE_FORMAT_ADGUARD,
    strategy: 'direct',
  });
  assert.equal(direct.stats.strategy, 'direct');
  assert.match(direct.body, /^! 策略：direct$/m);
  assert.match(direct.body, /^\|\|direct\.example\^$/m);
  assert.equal(direct.stats.converted, 1);
  const custom = convertRuleSources(sources(POLICY_RULES), {
    format: RULE_FORMAT_ADGUARD,
    strategy: 'PROXY',
  });
  assert.match(custom.body, /^\|\|proxy\.example\^$/m);
});

test('AdGuard 策略控制字符不注入换行且截断到 80', () => {
  const injection = 'REJECT\n! injected\n||evil.example^';
  const result = convertRuleSources(sources('DOMAIN-SUFFIX,ok.example,REJECT\n'), {
    format: RULE_FORMAT_ADGUARD,
    strategy: injection,
  });
  const expected = 'REJECT! injected||evil.example^';
  assert.equal(result.stats.strategy, expected);
  assert.ok(result.body.includes(`! 策略：${expected}\n`));
  const lines = result.body.trimEnd().split('\n');
  assert.ok(lines.every((line) => line.startsWith('!')));
  assert.equal(result.stats.converted, 0);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].line, 1);
  const longName = 'X'.repeat(120);
  const long = convertRuleSources(sources('DOMAIN-SUFFIX,ok.example,REJECT\n'), {
    format: RULE_FORMAT_ADGUARD,
    strategy: longName,
  });
  assert.equal(long.stats.strategy, 'X'.repeat(80));
  assert.equal(long.body.split('\n')[1], `! 策略：${'X'.repeat(80)}`);
  const ctrl = convertRuleSources(sources('DOMAIN-SUFFIX,ok.example,REJECT\n'), {
    format: RULE_FORMAT_ADGUARD,
    strategy: '\u0085\u2028\u2029',
  });
  assert.equal(ctrl.stats.strategy, 'REJECT');
  assert.equal(ctrl.stats.converted, 1);
});

test('AdGuard 聚合来源：跳过项带安全来源，顺序/去重/计数一致', () => {
  const result = convertRuleSources(
    [
      {
        content:
          'DOMAIN-SUFFIX,first.example,REJECT\nDOMAIN-SUFFIX,dup.example,REJECT\nAND,((DOMAIN,a.example),(DOMAIN,b.example)),REJECT\nDOMAIN-SUFFIX,merge.example,MERGE\n',
        behavior: 'classical',
        label: '资源甲',
      },
      {
        content:
          'DOMAIN-SUFFIX,dup.example,REJECT\nDOMAIN-SUFFIX,second.example,REJECT\nDOMAIN-SUFFIX,direct.example,DIRECT\n',
        behavior: 'classical',
        label: '资源乙\n\u0000',
      },
      { content: 'ip-only.example\n', behavior: 'domain', label: '资源丙' },
    ],
    { format: RULE_FORMAT_ADGUARD, strategy: 'REJECT' },
  );
  const ruleLines = result.body
    .trimEnd()
    .split('\n')
    .filter((line) => !line.startsWith('!'));
  assert.deepEqual(ruleLines, ['||first.example^', '||dup.example^', '||second.example^']);
  assert.equal(result.stats.converted, 3);
  assert.equal(result.stats.skipped, result.skipped.length);
  assert.equal(result.stats.total, result.stats.converted + result.stats.skipped);
  for (const item of result.skipped) {
    assert.deepEqual(Object.keys(item).sort(), ['line', 'reason', 'source', 'type']);
    assert.ok(item.line >= 1 && item.type && item.reason);
    assert.equal(typeof item.source, 'string');
  }
  const logic = result.skipped.find((item) => item.type === 'AND');
  assert.ok(logic);
  assert.equal(logic.line, 3);
  assert.equal(logic.source, '资源甲');
  assert.match(logic.reason, /逻辑规则/);
  const merge = result.skipped.find((item) => item.reason.includes('MERGE'));
  assert.ok(merge);
  assert.equal(merge.source, '资源甲');
  assert.equal(merge.line, 4);
  const noPolicy = result.skipped.find((item) => item.reason.includes('规则没有策略'));
  assert.ok(noPolicy);
  assert.equal(noPolicy.type, 'DOMAIN-SUFFIX');
  assert.equal(noPolicy.source, '资源丙');
  assert.equal(noPolicy.line, 1);
  const second = result.skipped.find((item) => /资源乙/.test(item.source ?? ''));
  assert.ok(second);
  assert.equal(second.source, '资源乙');
  assert.equal(second.line, 3);
  assert.ok(!hasControlChars(second.source ?? ''));
});

test('AdGuard 跳过项类型/原因/来源剥离控制字符并限制长度', () => {
  const longPolicy = `${'P'.repeat(150)}\u0000\u2028`;
  const longType = `EVIL\u0085${'T'.repeat(150)}`;
  const longLabel = `来源\n${'L'.repeat(150)}\u0000`;
  const result = convertRuleSources(
    [
      {
        content: `${longType},target.example,REJECT\nDOMAIN-SUFFIX,policy.example,${longPolicy}\n`,
        behavior: 'classical',
        label: longLabel,
      },
    ],
    { format: RULE_FORMAT_ADGUARD, strategy: 'REJECT' },
  );
  assert.equal(result.stats.converted, 0);
  assert.equal(result.skipped.length, 2);
  for (const item of result.skipped) {
    const source = item.source ?? '';
    assert.ok(!hasControlChars(item.type));
    assert.ok(!hasControlChars(item.reason));
    assert.ok(!hasControlChars(source));
    assert.ok(item.type.length <= 120);
    assert.ok(item.reason.length <= 120);
    assert.ok(source.length <= 120);
    assert.equal(source, `来源${'L'.repeat(118)}`);
  }
  const policySkip = result.skipped.find((item) => /策略为/.test(item.reason));
  assert.ok(policySkip);
  assert.match(policySkip.reason, /^策略为 P+，未纳入所选策略 REJECT$/);
  assert.ok(!policySkip.reason.includes('\u0000'));
});

test('sing-box 忽略 strategy 参数且旧哨兵不影响输出', () => {
  const content =
    'DOMAIN,a.example,REJECT\nDOMAIN-SUFFIX,b.example,MERGE\nDOMAIN-SUFFIX,c.example,DEDUPE\n';
  const plain = convertRuleSources(sources(content), { format: RULE_FORMAT_SING_BOX });
  for (const strategy of ['REJECT', 'DIRECT', 'merge', 'dedupe', '']) {
    const withStrategy = convertRuleSources(sources(content), {
      format: RULE_FORMAT_SING_BOX,
      strategy,
    });
    assert.deepEqual(withStrategy, plain);
  }
  assert.equal(plain.stats.converted, 3);
  assert.equal(plain.stats.strategy, undefined);
});

test('跳过多于上限时服务端只返回前 N 条并保留 stats.skipped 总数', () => {
  const lines = Array.from(
    { length: MAX_SKIPPED_ITEMS + 120 },
    (_, index) => `DOMAIN-KEYWORD,keyword${index},REJECT`,
  ).join('\n');
  const adguard = convertRuleSources(
    [{ content: lines, behavior: 'classical', label: '大规则集' }],
    { format: RULE_FORMAT_ADGUARD, strategy: 'REJECT' },
  );
  assert.equal(adguard.skipped.length, MAX_SKIPPED_ITEMS);
  assert.equal(adguard.stats.skipped, MAX_SKIPPED_ITEMS + 120);
  assert.equal(adguard.stats.total, MAX_SKIPPED_ITEMS + 120);
  assert.ok(
    adguard.body.includes(`! 已转换 0 条 / 跳过 ${MAX_SKIPPED_ITEMS + 120} 条`),
    adguard.body.split('\n').slice(0, 4).join('\n'),
  );
  const singbox = convertRuleSources(
    [
      {
        content: Array.from(
          { length: MAX_SKIPPED_ITEMS + 30 },
          (_, index) => `GEOIP,CN${index}`,
        ).join('\n'),
        behavior: 'classical',
      },
    ],
    { format: RULE_FORMAT_SING_BOX },
  );
  assert.equal(singbox.skipped.length, MAX_SKIPPED_ITEMS);
  assert.equal(singbox.stats.skipped, MAX_SKIPPED_ITEMS + 30);
  assert.equal(singbox.stats.total, MAX_SKIPPED_ITEMS + 30);
});

test('parseRuleSource 跳过明细封顶 500 并保留 skippedTotal 总数', () => {
  const total = MAX_SKIPPED_ITEMS + 120;
  const skippedLines = Array.from(
    { length: total },
    (_, index) => `AND,((DOMAIN,a${index}.example),(DOMAIN,b${index}.example)),REJECT`,
  ).join('\n');
  const parsed = parseRuleSource(skippedLines, { behavior: 'classical' });
  assert.equal(parsed.rules.length, 0);
  assert.equal(parsed.skipped.length, MAX_SKIPPED_ITEMS);
  assert.equal(parsed.skippedTotal, total);
  assert.equal(parsed.skipped[0]?.line, 1);
  assert.equal(parsed.skipped.at(-1)?.line, MAX_SKIPPED_ITEMS);

  const mixed = parseRuleSource(`DOMAIN-SUFFIX,ok.example,REJECT\n${skippedLines}\n`, {
    behavior: 'classical',
  });
  assert.equal(mixed.rules.length, 1);
  assert.equal(mixed.skipped.length, MAX_SKIPPED_ITEMS);
  assert.equal(mixed.skippedTotal, total);
  assert.equal(mixed.skipped[0]?.line, 2);
});

test('解析期跳过项超上限时渲染总计数仍精确且明细有界', () => {
  const total = MAX_SKIPPED_ITEMS + 70;
  const content = Array.from(
    { length: total },
    (_, index) => `AND,((DOMAIN,a${index}.example),(DOMAIN,b${index}.example)),REJECT`,
  ).join('\n');
  const adguard = convertRuleSources([{ content, behavior: 'classical', label: '逻辑规则集' }], {
    format: RULE_FORMAT_ADGUARD,
    strategy: 'REJECT',
  });
  assert.equal(adguard.skipped.length, MAX_SKIPPED_ITEMS);
  assert.equal(adguard.stats.skipped, total);
  assert.equal(adguard.stats.total, total);
  assert.ok(adguard.skipped.every((item) => item.source === '逻辑规则集'));
  assert.ok(adguard.body.includes(`! 已转换 0 条 / 跳过 ${total} 条`));

  const singbox = convertRuleSources([{ content, behavior: 'classical' }], {
    format: RULE_FORMAT_SING_BOX,
  });
  assert.equal(singbox.skipped.length, MAX_SKIPPED_ITEMS);
  assert.equal(singbox.stats.skipped, total);
  assert.equal(singbox.stats.total, total);
  assert.equal(JSON.parse(singbox.body).rules.length, 0);
});
