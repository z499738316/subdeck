import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-legado-rules-test-'));
process.env.DATA_DIR = dataDir;

const {
  LEGADO_RULE_FALLBACK_ID_BASE,
  ensureUniqueRuleIds,
  isLegadoRuleType,
  legadoRuleLabel,
  mergeLegadoRules,
  normalizeRuleType,
  parseLegadoRuleDocument,
  stringifyLegadoRules,
} = await import('../src/legado-rules.js');
const {
  computeStats,
  normalizeResourceInput,
  renderPublicContent,
  resourcePublicPath,
} = await import('../src/resources.js');
const { importResourceFromUrl } = await import('../src/resource-import.js');
const {
  aggregatePublicPath,
  buildRulesAggregateContent,
  normalizeAggregateInput,
} = await import('../src/aggregates.js');
const { db, insertResource } = await import('../src/db.js');
const { HttpError } = await import('../src/errors.js');

const originalFetch = globalThis.fetch;
test.after(() => {
  globalThis.fetch = originalFetch;
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

let slugCounter = 0;

function replaceRule(overrides = {}) {
  return {
    id: 1001,
    name: '去掉广告',
    pattern: '\\s*广告\\s*',
    replacement: '',
    ...overrides,
  };
}

function tocRule(overrides = {}) {
  return {
    id: 2001,
    name: '第 N 章',
    rule: '第\\S+章.*',
    example: '第一章 起点',
    ...overrides,
  };
}

function addRuleResource(ruleType, content, overrides = {}) {
  slugCounter += 1;
  return insertResource({
    slug: `legado-rule-${slugCounter}`,
    name: `${legadoRuleLabel(ruleType)} ${slugCounter}`,
    kind: 'rules',
    ruleType,
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content,
    accessToken: '',
    enabled: true,
    ...overrides,
  });
}

function textResponse(value, contentType = 'application/json; charset=utf-8') {
  return new Response(value, {
    status: 200,
    headers: { 'content-type': contentType },
  });
}

test('规则子类型归一化与中文标签', () => {
  assert.equal(normalizeRuleType('replace'), 'replace');
  assert.equal(normalizeRuleType('toc'), 'toc');
  assert.equal(normalizeRuleType('proxy'), 'proxy');
  assert.equal(normalizeRuleType('unknown'), 'proxy');
  assert.equal(normalizeRuleType(undefined), 'proxy');
  assert.equal(normalizeRuleType('unknown', 'toc'), 'toc');
  assert.equal(isLegadoRuleType('replace'), true);
  assert.equal(isLegadoRuleType('toc'), true);
  assert.equal(isLegadoRuleType('proxy'), false);
  assert.equal(legadoRuleLabel('replace'), '书源净化规则');
  assert.equal(legadoRuleLabel('toc'), '书源目录规则');
  assert.equal(legadoRuleLabel('proxy'), '代理规则');
});

test('单条替换规则兼容 Legado 旧字段', () => {
  const parsed = parseLegadoRuleDocument(
    JSON.stringify({
      id: 101,
      replaceSummary: '去掉广告',
      group: ' 默认 ',
      regex: '\\s+广告\\s+',
      replacement: '',
      useTo: '正文',
      isregex: false,
      enable: true,
      sortOrder: 3,
      timeoutMillisecond: 999999,
    }),
    'replace'
  );

  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.items.length, 1);
  assert.deepEqual(parsed.items[0], {
    id: 101,
    name: '去掉广告',
    group: '默认',
    pattern: '\\s+广告\\s+',
    replacement: '',
    scope: '正文',
    scopeTitle: false,
    scopeContent: true,
    excludeScope: '',
    isEnabled: true,
    isRegex: false,
    timeoutMillisecond: 60000,
    order: 3,
  });
});

test('替换规则支持数组和常见包装字段', () => {
  const wrapped = parseLegadoRuleDocument(
    JSON.stringify({
      replaceRules: [replaceRule({ id: 1 }), replaceRule({ id: 2, pattern: '第\\d+页' })],
    }),
    'replace'
  );
  assert.deepEqual(wrapped.errors, []);
  assert.equal(wrapped.items.length, 2);
  assert.equal(wrapped.items[1].pattern, '第\\d+页');

  const single = parseLegadoRuleDocument(JSON.stringify(replaceRule({ id: 3 })), 'replace');
  assert.equal(single.items.length, 1);
  assert.equal(single.items[0].pattern, '\\s*广告\\s*');
  assert.equal(single.items[0].scopeContent, true);
  assert.equal(single.items[0].scopeTitle, false);
});

test('目录规则支持单条对象、包装字段和默认值', () => {
  const parsed = parseLegadoRuleDocument(
    JSON.stringify({
      txtTocRules: [
        tocRule({ id: 11 }),
        {
          id: 12,
          name: '卷标题',
          rule: '^第\\S+卷',
          enable: false,
        },
      ],
    }),
    'toc'
  );

  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.items.length, 2);
  assert.deepEqual(parsed.items[0], {
    id: 11,
    name: '第 N 章',
    rule: '第\\S+章.*',
    volumeRule: '',
    example: '第一章 起点',
    serialNumber: -1,
    enable: true,
  });
  assert.equal(parsed.items[1].enable, false);
  assert.equal(parsed.items[1].example, '');

  const single = parseLegadoRuleDocument(JSON.stringify(tocRule({ id: 13 })), 'toc');
  assert.equal(single.items.length, 1);
  assert.equal(single.items[0].rule, '第\\S+章.*');
});

test('目录规则兼容新版 chapterRule / volumeRule 字段', () => {
  const parsed = parseLegadoRuleDocument(
    JSON.stringify([
      {
        id: -1,
        name: '新版目录',
        chapterRule: '^第\\S+章.*',
        volumeRule: '^第\\S+卷.*',
        example: '第一章 开始',
        serialNumber: 0,
        enable: true,
      },
      { id: -2, name: '旧版目录', rule: '^第\\S+节.*', example: '第一节' },
      { id: -3, name: '同章不同卷', chapterRule: '^第\\S+章.*', volumeRule: '^卷\\S+.*' },
      { id: -4, name: '只有卷规则', volumeRule: '^第\\S+部.*', enable: true },
      { id: -5, name: '停用占位符', chapterRule: '', volumeRule: '', enable: false },
    ]),
    'toc'
  );

  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.items.length, 4);
  assert.deepEqual(
    parsed.items.map((item) => item.rule),
    ['^第\\S+章.*', '^第\\S+节.*', '^第\\S+章.*', '']
  );
  assert.deepEqual(
    parsed.items.map((item) => item.volumeRule),
    ['^第\\S+卷.*', '', '^卷\\S+.*', '^第\\S+部.*']
  );
  assert.equal(new Set(parsed.items.map((item) => item.id)).size, 4);
  assert.match(parsed.warnings.join('\n'), /1 条停用的空规则已跳过/);

  const single = parseLegadoRuleDocument(JSON.stringify({ chapterRule: '^第\\S+章' }), 'toc');
  assert.equal(single.items.length, 1);
  assert.equal(single.items[0].rule, '^第\\S+章');

  // 单条纯卷规则也应被识别为规则对象，而不是当成包装字段。
  const singleVolume = parseLegadoRuleDocument(
    JSON.stringify({ name: '单卷规则', volumeRule: '^第\\S+卷' }),
    'toc'
  );
  assert.equal(singleVolume.items.length, 1);
  assert.equal(singleVolume.items[0].volumeRule, '^第\\S+卷');

  // 输出统一改写为旧版也能识别的 rule；volumeRule 原样保留给新版 Legado。
  const output = JSON.parse(stringifyLegadoRules(parsed.items));
  assert.equal(output[0].rule, '^第\\S+章.*');
  assert.equal(output[0].chapterRule, undefined);
  assert.equal(output[0].volumeRule, '^第\\S+卷.*');
});

test('旧版替换规则未声明 isRegex 时按字面量处理', () => {
  const legacy = parseLegadoRuleDocument(
    JSON.stringify([{ regex: '广告', replaceSummary: '旧规则' }]),
    'replace'
  );
  assert.deepEqual(legacy.errors, []);
  assert.equal(legacy.items[0].isRegex, false);

  const modern = parseLegadoRuleDocument(JSON.stringify([{ pattern: '广告' }]), 'replace');
  assert.equal(modern.items[0].isRegex, true);

  const explicit = parseLegadoRuleDocument(
    JSON.stringify([{ regex: '广告', isRegex: true }]),
    'replace'
  );
  assert.equal(explicit.items[0].isRegex, true);
});

test('规则解析拒绝空内容、非法 JSON 和未知子类型', () => {
  assert.throws(
    () => parseLegadoRuleDocument('  ', 'replace'),
    (err) => err instanceof HttpError && err.status === 400 && /内容为空/.test(err.message)
  );
  assert.throws(
    () => parseLegadoRuleDocument('{', 'replace'),
    (err) => err instanceof HttpError && err.status === 400 && /不是合法 JSON/.test(err.message)
  );
  assert.throws(
    () => parseLegadoRuleDocument('[]', 'proxy'),
    (err) => err instanceof HttpError && err.status === 400 && /未知的 Legado 规则类型/.test(err.message)
  );
  assert.throws(
    () => parseLegadoRuleDocument('"rule"', 'replace'),
    (err) => err instanceof HttpError && err.status === 400 && /规则数组或单条规则对象/.test(err.message)
  );
});

test('规则必填字段缺失会记录到 errors', () => {
  const missingPattern = parseLegadoRuleDocument(
    JSON.stringify([replaceRule(), { id: 2, name: '缺少表达式' }]),
    'replace'
  );
  assert.equal(missingPattern.items.length, 1);
  assert.match(missingPattern.errors.join('\n'), /第 2 条规则缺少 pattern/);

  const missingRule = parseLegadoRuleDocument(
    JSON.stringify([tocRule(), { id: 2, name: '缺少目录表达式' }]),
    'toc'
  );
  assert.equal(missingRule.items.length, 1);
  assert.match(missingRule.errors.join('\n'), /第 2 条规则缺少 rule/);

  assert.throws(
    () => parseLegadoRuleDocument(JSON.stringify({ name: '空对象' }), 'toc'),
    (err) => err instanceof HttpError && /找不到规则数组/.test(err.message)
  );
});

test('替换正则末尾未转义的竖线会被拒绝', () => {
  const invalid = parseLegadoRuleDocument(
    JSON.stringify([replaceRule({ pattern: '广告|', isRegex: true })]),
    'replace'
  );
  assert.equal(invalid.items.length, 0);
  assert.match(invalid.errors.join('\n'), /未转义的 \| 结尾/);

  const escaped = parseLegadoRuleDocument(
    JSON.stringify([replaceRule({ pattern: '广告\\|', isRegex: true })]),
    'replace'
  );
  assert.deepEqual(escaped.errors, []);
  assert.equal(escaped.items.length, 1);

  const literal = parseLegadoRuleDocument(
    JSON.stringify([replaceRule({ pattern: '广告|', isRegex: false })]),
    'replace'
  );
  assert.deepEqual(literal.errors, []);
  assert.equal(literal.items.length, 1);
});

test('规则内容去重且 ID 始终唯一', () => {
  const parsed = parseLegadoRuleDocument(
    JSON.stringify([
      replaceRule({ id: 5, name: '第一条' }),
      replaceRule({ id: 5, name: '重复内容' }),
      replaceRule({ id: 5, name: '另一条', pattern: '第\\d+页' }),
      replaceRule({ id: 0, name: '缺少 ID', pattern: '作者的话' }),
    ]),
    'replace'
  );

  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.items.length, 3);
  assert.equal(parsed.stats.rules, 3);
  assert.equal(parsed.stats.duplicates, 1);
  assert.match(parsed.warnings.join('\n'), /1 条规则内容重复/);

  const ids = parsed.items.map((item) => item.id);
  assert.equal(ids[0], 5);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids[1], LEGADO_RULE_FALLBACK_ID_BASE);
  assert.equal(ids[2], LEGADO_RULE_FALLBACK_ID_BASE + 1);
  assert.ok(ids.every((id) => Number.isSafeInteger(id) && id > 0));
});

test('ensureUniqueRuleIds 为缺失和重复 ID 分配保留段', () => {
  const items = [{ id: 7 }, { id: 7 }, { id: 0 }, { id: -3 }];
  ensureUniqueRuleIds(items);
  assert.deepEqual(
    items.map((item) => item.id),
    [7, LEGADO_RULE_FALLBACK_ID_BASE, LEGADO_RULE_FALLBACK_ID_BASE + 1, LEGADO_RULE_FALLBACK_ID_BASE + 2]
  );
});

test('stringifyLegadoRules 输出带换行的格式化数组', () => {
  const text = stringifyLegadoRules([tocRule()]);
  assert.ok(text.endsWith('\n'));
  const parsed = JSON.parse(text);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].name, '第 N 章');
  assert.equal(stringifyLegadoRules(null), '[]\n');
});

test('公开内容会补齐唯一 ID 并保持 JSON 类型', () => {
  const resource = addRuleResource(
    'replace',
    JSON.stringify([{ pattern: '广告', replacement: '', name: '旧数据' }])
  );
  const rendered = renderPublicContent(resource);
  assert.equal(rendered.contentType, 'application/json; charset=utf-8');
  const parsed = JSON.parse(rendered.body);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].id, LEGADO_RULE_FALLBACK_ID_BASE);

  const broken = renderPublicContent(
    addRuleResource('toc', '{ 损坏内容', { enabled: false })
  );
  assert.equal(broken.body, '{ 损坏内容');
  assert.equal(broken.contentType, 'application/json; charset=utf-8');
});

test('computeStats 按子类型统计 Legado 规则', () => {
  const replace = computeStats({
    kind: 'rules',
    ruleType: 'replace',
    content: JSON.stringify([
      replaceRule({ name: '' }),
      replaceRule({ name: '', pattern: '另一条' }),
      { id: 3, pattern: '重复', name: '' },
      { id: 4, pattern: '重复', name: '' },
    ]),
  });
  assert.equal(replace.ruleType, 'replace');
  assert.equal(replace.rules, 3);
  assert.equal(replace.entries, 3);
  assert.equal(replace.duplicates, 1);
  assert.equal(replace.missingName, 4);
  assert.ok(replace.bytes > 0);

  const toc = computeStats({
    kind: 'rules',
    ruleType: 'toc',
    content: stringifyLegadoRules([tocRule(), tocRule({ id: 2, rule: '^第\\S+卷' })]),
  });
  assert.equal(toc.ruleType, 'toc');
  assert.equal(toc.rules, 2);

  const proxy = computeStats({
    kind: 'rules',
    ruleType: 'proxy',
    content: '# 注释\nDOMAIN-SUFFIX,a.example,PROXY\nDOMAIN,b.example,DIRECT\n',
  });
  assert.equal(proxy.entries, 2);
  assert.equal(proxy.rules, undefined);
  assert.equal(proxy.ruleType, 'proxy');
});

test('保存 Legado 规则时强制文本参数并输出规范化 JSON', () => {
  const result = normalizeResourceInput({
    name: '净化规则',
    slug: 'replace-demo',
    kind: 'rules',
    ruleType: 'replace',
    behavior: 'domain',
    format: 'yaml',
    interval: 3600,
    content: JSON.stringify([{ pattern: '广告', replacement: '', name: '净化' }]),
  });

  assert.deepEqual(result.errors, []);
  assert.equal(result.value.ruleType, 'replace');
  assert.equal(result.value.behavior, 'classical');
  assert.equal(result.value.format, 'text');
  assert.equal(result.value.interval, 86400);
  const stored = JSON.parse(result.value.content);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].id, LEGADO_RULE_FALLBACK_ID_BASE);
});

test('创建后规则子类型不可变更', () => {
  const existing = {
    kind: 'rules',
    ruleType: 'replace',
    name: '净化规则',
    slug: 'replace-locked',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    content: stringifyLegadoRules([replaceRule()]),
  };
  const result = normalizeResourceInput(
    {
      name: '净化规则',
      slug: 'replace-locked',
      kind: 'rules',
      ruleType: 'toc',
      content: stringifyLegadoRules([tocRule()]),
    },
    existing
  );
  assert.equal(result.value.ruleType, 'replace');
});

test('未知规则子类型回退到代理规则并给出警告', () => {
  const result = normalizeResourceInput({
    name: '未知规则',
    slug: 'unknown-rule',
    kind: 'rules',
    ruleType: 'bogus',
    content: 'DOMAIN-SUFFIX,a.example,PROXY\n',
  });
  assert.deepEqual(result.errors, []);
  assert.equal(result.value.ruleType, 'proxy');
  assert.match(result.warnings.join('\n'), /未知的规则子类型/);
});

test('Legado 规则内容非法时保存会报错', () => {
  const result = normalizeResourceInput({
    name: '损坏规则',
    slug: 'broken-rule',
    kind: 'rules',
    ruleType: 'toc',
    content: JSON.stringify([{ name: '缺少表达式' }]),
  });
  assert.match(result.errors.join('\n'), /第 1 条规则缺少 rule/);
});

test('聚合 Legado 规则去重并跳过停用、类型不符和损坏资源', () => {
  const shared = replaceRule({ id: 1, name: '', pattern: '共享规则' });
  const first = addRuleResource('replace', stringifyLegadoRules([shared]));
  const second = addRuleResource(
    'replace',
    stringifyLegadoRules([
      { ...shared, id: 2 },
      replaceRule({ id: 3, name: '新增规则', pattern: '新增规则' }),
    ])
  );
  const disabled = addRuleResource(
    'replace',
    stringifyLegadoRules([replaceRule({ id: 4, pattern: '停用规则' })]),
    { enabled: false }
  );
  const otherType = addRuleResource('toc', stringifyLegadoRules([tocRule()]));
  const broken = addRuleResource('replace', '{ 损坏');
  const invalid = addRuleResource(
    'replace',
    JSON.stringify([replaceRule({ id: 6, pattern: '广告|' })])
  );

  const result = mergeLegadoRules(
    [first, second, disabled, otherType, broken, invalid].map((resource) => ({
      ...resource,
    })),
    'replace',
    { label: '净化规则聚合「测试」' }
  );

  assert.equal(result.stats.ruleType, 'replace');
  assert.equal(result.stats.resources, 2);
  assert.equal(result.stats.rules, 2);
  assert.equal(result.stats.duplicates, 1);
  assert.equal(result.stats.skipped, 4);
  assert.equal(result.contentType, 'application/json; charset=utf-8');
  assert.deepEqual(
    result.included.map((item) => item.rules),
    [1, 1]
  );
  assert.equal(result.skipped[0].reason, '已停用');
  assert.equal(result.skipped[1].reason, '规则子类型不一致');
  assert.match(result.skipped[2].reason, /不是合法 JSON/);
  assert.match(result.skipped[3].reason, /未转义的 \| 结尾/);
  const merged = JSON.parse(result.content);
  assert.equal(merged.length, 2);
  assert.deepEqual(
    merged.map((item) => item.pattern),
    ['共享规则', '新增规则']
  );
  assert.equal(new Set(merged.map((item) => item.id)).size, 2);
});

test('聚合中没有可用 Legado 规则时返回 502', () => {
  const disabled = addRuleResource(
    'toc',
    stringifyLegadoRules([tocRule()]),
    { enabled: false }
  );
  assert.throws(
    () => mergeLegadoRules([disabled], 'toc', { label: '目录规则聚合' }),
    (err) =>
      err instanceof HttpError &&
      err.status === 502 &&
      /目录规则聚合没有可用规则/.test(err.message) &&
      /已停用/.test(err.message)
  );
  assert.throws(
    () => mergeLegadoRules([], 'replace'),
    (err) => err instanceof HttpError && err.status === 502 && /没有启用中的规则/.test(err.message)
  );
});

test('规则聚合按子类型输出公开内容', () => {
  const replaceA = addRuleResource(
    'replace',
    stringifyLegadoRules([replaceRule({ id: 1, pattern: '规则 A' })])
  );
  const replaceB = addRuleResource(
    'replace',
    stringifyLegadoRules([replaceRule({ id: 2, pattern: '规则 B' })])
  );
  const toc = addRuleResource('toc', stringifyLegadoRules([tocRule({ id: 3 })]));
  const proxy = addRuleResource('proxy', 'DOMAIN-SUFFIX,a.example,PROXY\n');

  const replaceAggregate = buildRulesAggregateContent({
    name: '净化聚合',
    config: { ruleType: 'replace' },
    ruleIds: [replaceA.id, replaceB.id, toc.id, proxy.id],
    updatedAt: '2026-11-04T00:00:00.000Z',
  });
  assert.equal(replaceAggregate.contentType, 'application/json; charset=utf-8');
  assert.equal(replaceAggregate.stats.ruleType, 'replace');
  assert.equal(replaceAggregate.stats.rules, 2);
  assert.deepEqual(
    JSON.parse(replaceAggregate.content).map((item) => item.pattern),
    ['规则 A', '规则 B']
  );

  const tocAggregate = buildRulesAggregateContent({
    name: '目录聚合',
    config: { ruleType: 'toc' },
    ruleIds: [replaceA.id, toc.id],
    updatedAt: '2026-11-04T00:00:00.000Z',
  });
  assert.equal(tocAggregate.stats.ruleType, 'toc');
  assert.equal(tocAggregate.stats.rules, 1);
  assert.equal(JSON.parse(tocAggregate.content)[0].rule, '第\\S+章.*');

  const proxyAggregate = buildRulesAggregateContent({
    name: '代理聚合',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [proxy.id, replaceA.id],
    updatedAt: '2026-11-04T00:00:00.000Z',
  });
  assert.equal(proxyAggregate.contentType, 'text/plain; charset=utf-8');
  assert.match(proxyAggregate.content, /DOMAIN-SUFFIX,a\.example,PROXY\n$/);
  assert.doesNotMatch(proxyAggregate.content, /规则 A/);
});

test('规则聚合与资源的公开路径按子类型区分', () => {
  assert.equal(
    aggregatePublicPath({ kind: 'rules', slug: 'demo', config: { ruleType: 'proxy' } }),
    '/rules/proxy/demo.list'
  );
  assert.equal(
    aggregatePublicPath({ kind: 'rules', slug: 'demo', config: { ruleType: 'replace' } }),
    '/rules/replacerule/demo.json'
  );
  assert.equal(
    aggregatePublicPath({ kind: 'rules', slug: 'demo', config: { ruleType: 'toc' } }),
    '/rules/tocrule/demo.json'
  );
  assert.equal(
    resourcePublicPath({ kind: 'rules', slug: 'demo', ruleType: 'proxy' }),
    '/rules/proxy/demo.list'
  );
  assert.equal(
    resourcePublicPath({ kind: 'rules', slug: 'demo', ruleType: 'replace' }),
    '/rules/replacerule/demo.json'
  );
  assert.equal(
    resourcePublicPath({ kind: 'rules', slug: 'demo', ruleType: 'toc' }),
    '/rules/tocrule/demo.json'
  );
});

test('聚合配置只接受同子类型资源且创建后不可变更', () => {
  const replace = addRuleResource(
    'replace',
    stringifyLegadoRules([replaceRule({ id: 1, pattern: '净化' })])
  );
  const proxy = addRuleResource('proxy', 'DOMAIN-SUFFIX,a.example,PROXY\n');

  const valid = normalizeAggregateInput({
    name: '净化聚合',
    slug: 'replace-aggregate',
    kind: 'rules',
    config: { ruleType: 'replace', behavior: 'domain', format: 'yaml' },
    ruleIds: [replace.id],
  });
  assert.deepEqual(valid.errors, []);
  assert.deepEqual(valid.value.config, { ruleType: 'replace' });
  assert.deepEqual(valid.value.ruleIds, [replace.id]);

  const mixed = normalizeAggregateInput({
    name: '混合聚合',
    slug: 'mixed-aggregate',
    kind: 'rules',
    config: { ruleType: 'replace' },
    ruleIds: [proxy.id],
  });
  assert.match(mixed.errors.join('\n'), /请至少选择一个书源净化规则资源/);
  assert.match(mixed.warnings.join('\n'), /不是书源净化规则资源/);

  const existing = {
    kind: 'rules',
    config: { ruleType: 'replace' },
    name: '净化聚合',
    slug: 'replace-aggregate',
  };
  const locked = normalizeAggregateInput(
    {
      name: '净化聚合',
      slug: 'replace-aggregate',
      kind: 'rules',
      config: { ruleType: 'toc' },
      ruleIds: [replace.id],
    },
    existing
  );
  assert.equal(locked.value.config.ruleType, 'replace');
});

test('从链接导入 Legado 替换规则和目录规则', async () => {
  globalThis.fetch = async () =>
    textResponse(
      JSON.stringify({
        replaceRules: [replaceRule({ id: 0, pattern: '导入规则' })],
      })
    );

  const replace = await importResourceFromUrl({
    url: 'https://1.1.1.1/legado/replace.json',
    kind: 'rules',
    ruleType: 'replace',
  });
  assert.equal(replace.kind, 'rules');
  assert.equal(replace.ruleType, 'replace');
  assert.equal(replace.stats.rules, 1);
  const replaceItems = JSON.parse(replace.content);
  assert.equal(replaceItems.length, 1);
  assert.equal(replaceItems[0].id, LEGADO_RULE_FALLBACK_ID_BASE);
  assert.equal(replaceItems[0].pattern, '导入规则');

  globalThis.fetch = async () => textResponse(JSON.stringify(tocRule({ id: 9 })));
  const toc = await importResourceFromUrl({
    url: 'https://1.1.1.1/legado/toc.json',
    kind: 'rules',
    ruleType: 'toc',
  });
  assert.equal(toc.ruleType, 'toc');
  assert.equal(JSON.parse(toc.content)[0].id, 9);

  globalThis.fetch = async () => textResponse('<html>not json</html>');
  await assert.rejects(
    importResourceFromUrl({
      url: 'https://1.1.1.1/legado/html.json',
      kind: 'rules',
      ruleType: 'replace',
    }),
    (err) => err instanceof HttpError && err.status === 502 && /网页/.test(err.message)
  );

  globalThis.fetch = async () => textResponse('{ 损坏');
  await assert.rejects(
    importResourceFromUrl({
      url: 'https://1.1.1.1/legado/broken.json',
      kind: 'rules',
      ruleType: 'replace',
    }),
    (err) => err instanceof HttpError && err.status === 502 && /不是合法 JSON/.test(err.message)
  );

  globalThis.fetch = async () => textResponse(JSON.stringify([{ name: '缺少表达式' }]));
  await assert.rejects(
    importResourceFromUrl({
      url: 'https://1.1.1.1/legado/invalid.json',
      kind: 'rules',
      ruleType: 'toc',
    }),
    (err) => err instanceof HttpError && err.status === 502 && /缺少 rule/.test(err.message)
  );
});
