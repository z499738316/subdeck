import assert from 'node:assert/strict';
import test from 'node:test';

/*
 * S4-24 C1：Legado 文本规则 parseLegadoRuleDocument / 归一化特征测试（B7 改指最终实现）。
 * 纯函数直调、内联合成数据，无 DB/网络/临时目录；与已删除的旧门面特征测试相比，
 * 本文件保留非法 JSON/竖线/id 保留段等分支（BOM 三态、空内容、未知子类型、
 * 竖线结尾三分支、ID 保留段基础段）只做变体复跑或精确 message 断言，不重复展开。
 * 勘误登记（prep 实测）：非法 JSON 规则侧强制 wrap 成 400（文案透传 parseJsonDocument
 * 的 502 消息原文）；normalize 输出 replace 13 键 / toc 7 键；stats 3 键。
 */

type HttpErrorLike = Error & { status?: number };

interface ParsedRuleItem {
  id: number;
  name: string;
  pattern?: string;
  rule?: string;
  volumeRule?: string;
  serialNumber?: number;
  timeoutMillisecond?: number;
  enable?: boolean;
}

interface ParsedRuleDocument {
  items: ParsedRuleItem[];
  errors: string[];
  warnings: string[];
  stats: { rules: number; duplicates: number; missingName: number };
}

const {
  LEGADO_RULE_FALLBACK_ID_BASE,
  parseLegadoRuleDocument,
}: {
  LEGADO_RULE_FALLBACK_ID_BASE: number;
  parseLegadoRuleDocument: (text: unknown, ruleType: string) => ParsedRuleDocument;
} = await import('../src/modules/legado/rules/index.js');
const { HttpError } = await import('../src/infra/errors.js');

const REPLACE_KEYS = [
  'id',
  'name',
  'group',
  'pattern',
  'replacement',
  'scope',
  'scopeTitle',
  'scopeContent',
  'excludeScope',
  'isEnabled',
  'isRegex',
  'timeoutMillisecond',
  'order',
];

const TOC_KEYS = ['id', 'name', 'rule', 'volumeRule', 'example', 'serialNumber', 'enable'];

test('文档级 400：未知类型、空内容、非法 JSON（文案=透传 parseJsonDocument 消息）、非数组非对象', () => {
  assert.throws(
    () => parseLegadoRuleDocument('[]', 'proxy'),
    (err) =>
      err instanceof HttpError && err.status === 400 && err.message === '未知的 Legado 规则类型',
  );
  assert.throws(
    () => parseLegadoRuleDocument('  ', 'replace'),
    (err: HttpErrorLike) => err.status === 400 && err.message === '书源净化规则内容为空',
  );
  assert.throws(
    () => parseLegadoRuleDocument('not-json', 'replace'),
    (err: HttpErrorLike) =>
      err.status === 400 &&
      /^书源净化规则不是合法 JSON：Unexpected token 'o', "not-json" is not valid JSON$/.test(
        err.message,
      ),
    '规则侧把 parseJsonDocument 的 502 文案原样降级为 400',
  );
  assert.throws(
    () => parseLegadoRuleDocument('{', 'toc'),
    (err: HttpErrorLike) => err.status === 400 && /^书源目录规则不是合法 JSON：/.test(err.message),
  );
  assert.throws(
    () => parseLegadoRuleDocument('"rule"', 'replace'),
    (err: HttpErrorLike) =>
      err.status === 400 && err.message === '书源净化规则必须是规则数组或单条规则对象',
  );
});

test('replace 侧对象无必填别名字段且无 wrapper 数组抛 400「中找不到规则数组」', () => {
  assert.throws(
    () => parseLegadoRuleDocument('{}', 'replace'),
    (err: HttpErrorLike) => err.status === 400 && err.message === '书源净化规则中找不到规则数组',
  );
});

test('wrapper 键族：replace 5 键 / toc 6 键逐个解包，双键对象按声明顺序取先者', () => {
  for (const key of ['replaceRules', 'replaceRule', 'rules', 'data', 'items']) {
    const parsed = parseLegadoRuleDocument(
      JSON.stringify({ [key]: [{ pattern: `p-${key}` }] }),
      'replace',
    );
    assert.deepEqual(parsed.errors, [], key);
    assert.equal(parsed.items.length, 1, key);
    assert.equal(parsed.items[0].pattern, `p-${key}`);
  }
  for (const key of ['txtTocRules', 'txtTocRule', 'tocRules', 'rules', 'data', 'items']) {
    const parsed = parseLegadoRuleDocument(
      JSON.stringify({ [key]: [{ rule: `r-${key}` }] }),
      'toc',
    );
    assert.deepEqual(parsed.errors, [], key);
    assert.equal(parsed.items[0].rule, `r-${key}`);
  }
  const both = parseLegadoRuleDocument(
    JSON.stringify({
      items: [{ pattern: 'from-items' }],
      replaceRules: [{ pattern: 'from-replaceRules' }],
    }),
    'replace',
  );
  assert.deepEqual(
    both.items.map((item) => item.pattern),
    ['from-replaceRules'],
  );
  const bothToc = parseLegadoRuleDocument(
    JSON.stringify({
      items: [{ rule: 'from-items' }],
      txtTocRules: [{ rule: 'from-txtTocRules' }],
    }),
    'toc',
  );
  assert.deepEqual(
    bothToc.items.map((item) => item.rule),
    ['from-txtTocRules'],
  );
});

test('单条判定：pattern 为空时不再回退 regex；单条优先于 wrapper 数组', () => {
  assert.throws(
    () => parseLegadoRuleDocument(JSON.stringify({ pattern: '', regex: 'x' }), 'replace'),
    (err: HttpErrorLike) => err.status === 400 && err.message === '书源净化规则中找不到规则数组',
  );

  const singleFirst = parseLegadoRuleDocument(
    JSON.stringify({ pattern: 'single', rules: [{ pattern: 'wrapper' }] }),
    'replace',
  );
  assert.deepEqual(
    singleFirst.items.map((item) => item.pattern),
    ['single'],
  );

  const tocSingleFirst = parseLegadoRuleDocument(
    JSON.stringify({ chapterRule: 'single', rules: [{ rule: 'wrapper' }] }),
    'toc',
  );
  assert.deepEqual(
    tocSingleFirst.items.map((item) => item.rule),
    ['single'],
  );

  // 跨类型特征：toc 对 pattern 不识别（无别名命中）；有 wrapper 数组则按数组处理。
  const cross = parseLegadoRuleDocument(
    JSON.stringify({ pattern: 'x', items: [{ rule: 'wrapped' }] }),
    'toc',
  );
  assert.deepEqual(
    cross.items.map((item) => item.rule),
    ['wrapped'],
  );
  assert.throws(
    () => parseLegadoRuleDocument(JSON.stringify({ pattern: 'x' }), 'toc'),
    (err: HttpErrorLike) => err.status === 400 && err.message === '书源目录规则中找不到规则数组',
  );
});

test('超过 5000 条规则：报「最多包含 5000 条」且只处理前 5000 条', () => {
  const list = Array.from({ length: 5001 }, (_, i) => ({ pattern: `p${i}` }));
  const parsed = parseLegadoRuleDocument(JSON.stringify(list), 'replace');
  assert.deepEqual(parsed.errors, ['书源净化规则最多包含 5000 条']);
  assert.equal(parsed.items.length, 5000);
  assert.equal(parsed.items[0].pattern, 'p0');
  assert.equal(parsed.items[4999].pattern, 'p4999');
  assert.equal(parsed.stats.rules, 5000);
});

test('非对象元素报「第 N 条规则不是 JSON 对象」，合法规则仍进 items', () => {
  const parsed = parseLegadoRuleDocument(
    JSON.stringify(['x', null, 123, { pattern: 'ok' }]),
    'replace',
  );
  assert.deepEqual(parsed.errors, [
    '第 1 条规则不是 JSON 对象',
    '第 2 条规则不是 JSON 对象',
    '第 3 条规则不是 JSON 对象',
  ]);
  assert.deepEqual(
    parsed.items.map((item) => item.pattern),
    ['ok'],
  );
});

test('卷规则保留优先于停用判断：停用 + volumeRule 非空仍保留（复跑变体）', () => {
  const parsed = parseLegadoRuleDocument(
    JSON.stringify([{ volumeRule: '^第\\S+卷', enable: false }]),
    'toc',
  );
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].volumeRule, '^第\\S+卷');
  assert.equal(parsed.items[0].enable, false);
  assert.deepEqual(parsed.stats, { rules: 1, duplicates: 0, missingName: 1 });
});

test('replace 正则尾竖线：isRegex=true 拒、转义通过、isRegex=false 字面量通过（复跑）', () => {
  const invalid = parseLegadoRuleDocument(
    JSON.stringify([{ pattern: '广告|', isRegex: true }]),
    'replace',
  );
  assert.equal(invalid.items.length, 0);
  assert.deepEqual(invalid.errors, ['第 1 条规则的正则以未转义的 | 结尾，Legado 会判定为无效']);

  const escaped = parseLegadoRuleDocument(
    JSON.stringify([{ pattern: '广告\\|', isRegex: true }]),
    'replace',
  );
  assert.deepEqual(escaped.errors, []);

  const literal = parseLegadoRuleDocument(
    JSON.stringify([{ pattern: '广告|', isRegex: false }]),
    'replace',
  );
  assert.deepEqual(literal.errors, []);
});

test('missingName 在 parse 级统计并出告警文案', () => {
  const parsed = parseLegadoRuleDocument(JSON.stringify([{ pattern: 'p' }]), 'replace');
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.stats.missingName, 1);
  assert.deepEqual(parsed.warnings, ['有 1 条规则缺少名称，客户端会显示为空白名称']);
});

test('去重键字段：name/order/timeout/id 改动仍判重，pattern/scope/isRegex 改动不判重', () => {
  const nonKey = parseLegadoRuleDocument(
    JSON.stringify([
      { id: 1, pattern: 'p', name: 'a' },
      { id: 2, pattern: 'p', name: 'b', order: 9, timeoutMillisecond: 12345 },
    ]),
    'replace',
  );
  assert.deepEqual(nonKey.errors, []);
  assert.equal(nonKey.stats.duplicates, 1);
  assert.equal(nonKey.items.length, 1);

  const keyFields = parseLegadoRuleDocument(
    JSON.stringify([
      { id: 1, pattern: 'p', scope: 's', isRegex: true },
      { id: 2, pattern: 'p', scope: 's', isRegex: true },
      { id: 3, pattern: 'p', scope: 'other', isRegex: true },
      { id: 4, pattern: 'p', scope: 's', isRegex: false },
    ]),
    'replace',
  );
  assert.deepEqual(keyFields.errors, []);
  assert.equal(keyFields.stats.duplicates, 1);
  assert.equal(keyFields.items.length, 3);

  const tocKey = parseLegadoRuleDocument(
    JSON.stringify([
      { id: 1, rule: 'r', volumeRule: 'v' },
      { id: 2, rule: 'r', volumeRule: 'v' },
      { id: 3, rule: 'r', volumeRule: '' },
    ]),
    'toc',
  );
  assert.deepEqual(tocKey.errors, []);
  assert.equal(tocKey.stats.duplicates, 1);
  assert.equal(tocKey.items.length, 2);
});

test('parse 内 ID 唯一化：重复 id、id=0/负数/非数字串按 9e12 保留段递增且全唯一', () => {
  const parsed = parseLegadoRuleDocument(
    JSON.stringify([
      { id: LEGADO_RULE_FALLBACK_ID_BASE, pattern: 'a' },
      { id: LEGADO_RULE_FALLBACK_ID_BASE, pattern: 'b' },
      { id: 0, pattern: 'c' },
      { id: -5, pattern: 'd' },
      { id: 'abc', pattern: 'e' },
      { id: LEGADO_RULE_FALLBACK_ID_BASE + 5, pattern: 'f' },
    ]),
    'replace',
  );
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(
    parsed.items.map((item) => item.id),
    [
      LEGADO_RULE_FALLBACK_ID_BASE,
      LEGADO_RULE_FALLBACK_ID_BASE + 1,
      LEGADO_RULE_FALLBACK_ID_BASE + 2,
      LEGADO_RULE_FALLBACK_ID_BASE + 3,
      LEGADO_RULE_FALLBACK_ID_BASE + 4,
      LEGADO_RULE_FALLBACK_ID_BASE + 5,
    ],
  );
  const ids = parsed.items.map((item) => item.id);
  assert.ok(ids.every((id) => Number.isSafeInteger(id) && id > 0));
  assert.equal(new Set(ids).size, ids.length);
});

test('normalizeReplaceRule：13 键序快照与当前字段（不再接受旧别名）', () => {
  const parsed = parseLegadoRuleDocument(
    JSON.stringify({
      id: 101,
      name: '去掉广告',
      group: ' 默认 ',
      pattern: '\\s+广告\\s+',
      replacement: '',
      scope: '正文',
      isRegex: false,
      isEnabled: false,
      order: 3,
      timeoutMillisecond: 999999,
    }),
    'replace',
  );
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(Object.keys(parsed.items[0]), REPLACE_KEYS);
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
    isEnabled: false,
    isRegex: false,
    timeoutMillisecond: 60000,
    order: 3,
  });

  // 旧字段名不再生效：regex / replaceSummary / useTo / isregex / enable / sortOrder / serialNumber 全部忽略。
  assert.throws(
    () =>
      parseLegadoRuleDocument(
        JSON.stringify({
          regex: 'x',
          replaceSummary: '旧名',
          useTo: '正文',
          isregex: false,
          enable: false,
          sortOrder: 3,
          serialNumber: 7,
        }),
        'replace',
      ),
    (err: HttpErrorLike) => err.status === 400 && err.message === '书源净化规则中找不到规则数组',
  );
});

test('timeoutMillisecond clamp：999999→60000、-5→0、缺省→3000、非数字→3000', () => {
  const parsed = parseLegadoRuleDocument(
    JSON.stringify([
      { pattern: 'a', timeoutMillisecond: 999999 },
      { pattern: 'b', timeoutMillisecond: -5 },
      { pattern: 'c' },
      { pattern: 'd', timeoutMillisecond: 'x' },
    ]),
    'replace',
  );
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(
    parsed.items.map((item) => item.timeoutMillisecond),
    [60000, 0, 3000, 3000],
  );
});

test('normalizeTocRule：7 键序快照、chapterRule/rule 合并、serialNumber 缺省 -1、asString 采样', () => {
  const parsed = parseLegadoRuleDocument(
    JSON.stringify({
      id: 12,
      name: 300,
      chapterRule: '^第\\S+章',
      rule: '^旧版章',
      volumeRule: '^卷',
      example: 123,
      serialNumber: 5,
      enable: false,
    }),
    'toc',
  );
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(Object.keys(parsed.items[0]), TOC_KEYS);
  assert.deepEqual(parsed.items[0], {
    id: 12,
    name: '300',
    rule: '^第\\S+章',
    volumeRule: '^卷',
    example: '123',
    serialNumber: 5,
    enable: false,
  });

  // 旧别名 isEnabled / order 不再读取（serialNumber/enable 保持缺省）。
  const aliasIgnored = parseLegadoRuleDocument(
    JSON.stringify({ rule: 'r', order: 5, isEnabled: false }),
    'toc',
  );
  assert.deepEqual(parsed.items.length, 1);
  assert.equal(aliasIgnored.items[0].serialNumber, -1);
  assert.equal(aliasIgnored.items[0].enable, true);

  const defaults = parseLegadoRuleDocument(JSON.stringify({ rule: 'r' }), 'toc');
  assert.deepEqual(Object.keys(defaults.items[0]), TOC_KEYS);
  // id 缺省 0 经 parse 内 ensureUniqueRuleIds 改写为 9e12 保留段。
  assert.deepEqual(defaults.items[0], {
    id: LEGADO_RULE_FALLBACK_ID_BASE,
    name: '',
    rule: 'r',
    volumeRule: '',
    example: '',
    serialNumber: -1,
    enable: true,
  });
});

test('stats 3 键形状与混合计数', () => {
  const parsed = parseLegadoRuleDocument(
    JSON.stringify([
      { id: 1, pattern: 'p', name: '第一条' },
      { id: 2, pattern: 'p', name: '重复' },
      { id: 3, pattern: 'q' },
    ]),
    'replace',
  );
  assert.deepEqual(Object.keys(parsed), ['items', 'errors', 'warnings', 'stats']);
  assert.deepEqual(Object.keys(parsed.stats), ['rules', 'duplicates', 'missingName']);
  // missingName 在去重前计数：重复条目带名称不计缺名。
  assert.deepEqual(parsed.stats, { rules: 2, duplicates: 1, missingName: 1 });
  assert.deepEqual(parsed.warnings, [
    '有 1 条规则内容重复，已保留第一次出现的规则',
    '有 1 条规则缺少名称，客户端会显示为空白名称',
  ]);
});
