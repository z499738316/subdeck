// 多模式匹配器等价性 + 源敏感值子串残留回归（不读取任何生产数据）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { Database } from 'node:sqlite';
import { buildMultiMatcher } from '../tools/fixture/multi-match.mjs';
import { STRUCTURED_COLUMNS } from '../tools/fixture/constants.mjs';
import { EXPECTED_COLUMNS } from '../tools/fixture/schema-columns.mjs';
import {
  emptyScan,
  isStructuredText,
  looksLikeV1Value,
  scanTextValues,
} from '../tools/fixture/scan.mjs';
import {
  buildSensitiveMatchers,
  countSensitiveEquality,
} from '../tools/fixture/sensitive-equality.mjs';
import { generateFixture } from '../tools/fixture-snapshot.mjs';
import { createSyntheticSource } from './helpers/fixture-source.ts';

type MultiMatcher = ReturnType<typeof buildMultiMatcher>;

function escapeRegex(token: string) {
  return token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 旧实现的语义参照：纯字母 token 加词边界，其余 token 按子串。
function referenceHits(value: string, tokens: string[]) {
  const hits = new Set();
  for (const token of tokens) {
    if (/^[A-Za-z]+$/.test(token)) {
      const pattern = new RegExp(`(?<![A-Za-z0-9])${escapeRegex(token)}(?![A-Za-z0-9])`, 'g');
      for (const match of value.matchAll(pattern)) hits.add(match[0]);
    } else if (value.includes(token)) {
      hits.add(token);
    }
  }
  return [...hits].sort();
}

function actualHits(matcher: MultiMatcher, value: string) {
  const hits = new Set();
  matcher.match(value, (hit) => hits.add(hit));
  return [...hits].sort();
}

function entriesOf(tokens: string[]) {
  return tokens.map((text) => ({ text, boundary: /^[A-Za-z]+$/.test(text) }));
}

function lcg(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

test('MATCH 固定样例与旧正则语义一致（子串/词边界/CJK/符号）', () => {
  const tokens = [
    'abc',
    'abcd',
    'bc',
    '中文名字',
    'AbCdEf123456',
    'a+b',
    'x.y',
    'ss://node',
    'hello world',
  ];
  const matcher = buildMultiMatcher(entriesOf(tokens));
  const samples = [
    'xxAbCdEf123456yy',
    'abcd abc bc',
    '中文名字在这里',
    'a+b x.y',
    'hello world!',
    'ss://node-abcd',
    'zzz',
  ];
  for (const sample of samples) {
    assert.deepEqual(actualHits(matcher, sample), referenceHits(sample, tokens), sample);
  }
});

test('MATCH 随机 fuzz 与旧正则语义一致', () => {
  const random = lcg(20261110);
  const alphabet = 'abcXYZ01中-_.';
  const makeText = (length: number) => {
    let text = '';
    for (let i = 0; i < length; i += 1) {
      text += alphabet[Math.floor(random() * alphabet.length)];
    }
    return text;
  };
  for (let round = 0; round < 120; round += 1) {
    const tokens = [
      ...new Set(Array.from({ length: 30 }, () => makeText(1 + Math.floor(random() * 8)))),
    ];
    const matcher = buildMultiMatcher(entriesOf(tokens));
    for (let sampleIndex = 0; sampleIndex < 10; sampleIndex += 1) {
      const sample = makeText(1 + Math.floor(random() * 60));
      assert.deepEqual(actualHits(matcher, sample), referenceHits(sample, tokens));
    }
  }
});

test('MATCH 超过旧 120 分组阈值仍全部命中', () => {
  const tokens = Array.from(
    { length: 300 },
    (_, index) => `token-${index.toString().padStart(3, '0')}`,
  );
  const matcher = buildMultiMatcher(entriesOf(tokens));
  const sample = tokens.join(' | ');
  assert.equal(actualHits(matcher, sample).length, tokens.length);
});

test('SCAN 长 hex 只豁免严格哨兵 token，真实 hex 仍命中', () => {
  const hex = 'a1'.repeat(32);
  const longHexOf = (value: string) => {
    const scan = emptyScan();
    scanTextValues(value, scan);
    return scan.long_hex;
  };
  assert.equal(longHexOf(`prefix ${hex} suffix`), 1);
  assert.equal(longHexOf(`Fixture-12345678-${hex}`), 0);
  assert.equal(longHexOf(`note Fixture-12345678-${hex}`), 0);
  assert.equal(longHexOf(`Fixture-12345678-${hex} ${'b2'.repeat(32)}`), 1);
  assert.equal(longHexOf(`"token":"${hex}"`), 1);
});

test('SCAN 结构化解析只对 allowlist 列或结构值生效', () => {
  for (const key of STRUCTURED_COLUMNS) {
    const [table, column] = key.split('.');
    assert.ok(
      (EXPECTED_COLUMNS[table as keyof typeof EXPECTED_COLUMNS] || []).includes(column),
      `结构化列不存在：${key}`,
    );
  }
  assert.equal(isStructuredText('access_logs', 'user_agent', '{"name":"Alice"}'), true);
  assert.equal(isStructuredText('access_logs', 'user_agent', 'UA {"name":"Alice"}'), false);
  assert.equal(isStructuredText('resources', 'content', 'plain text'), true);
  const flat = emptyScan();
  scanTextValues('{"name":"Alice"}', flat, { structured: false });
  assert.equal(flat.structured_private_name, 0);
  const structured = emptyScan();
  scanTextValues('{"name":"Alice"}', structured, { structured: true });
  assert.equal(structured.structured_private_name, 1);
});

test('SCAN 前置判断保持旧语义（OPML 注释/域名大小写/最短 v1 密文）', () => {
  const opml = emptyScan();
  scanTextValues('<!-- alice secret -->', opml, { structured: false });
  assert.equal(opml.comment_body, 1, '无 # 的 OPML 注释体仍须扫描');
  const domain = emptyScan();
  scanTextValues('访问 FIXTURE-DENIED.TEST 与 SubDeck.Fixture-Denied.Test', domain, {
    structured: false,
    deniedDomains: ['fixture-denied.test'],
  });
  assert.equal(domain.production_domain, 1, '注入的 denylist 匹配须大小写不敏感且每值只计一次');
  const noDeny = emptyScan();
  scanTextValues('访问 fixture-denied.test', noDeny, { structured: false });
  assert.equal(noDeny.production_domain, 0, '默认 denylist 为空时不命中');
  assert.equal(looksLikeV1Value('v1.a.b.c'), true, '旧 V1_SHAPE 允许最短 8 字符');
});

test('MATCH 长文本中间夹带的源敏感值仍被等值检查发现', async (t) => {
  const ctx = await createSyntheticSource();
  t.after(() => ctx.cleanup());
  const token = 'Zq7Kx9Pl4Mn2';
  const sourceDb = new Database(ctx.source);
  sourceDb
    .prepare(
      'UPDATE subscription_checks SET display_name = ? WHERE rowid = (SELECT MIN(rowid) FROM subscription_checks)',
    )
    .run(token);
  sourceDb.close();
  const generated = generateFixture({
    source: ctx.source,
    out: path.join(ctx.root, 'out'),
    quiet: true,
    logger: () => {},
  });
  const read = (file: string) => new Database(file, { readOnly: true });
  const sourceRead = read(ctx.source);
  const output = read(path.join(generated.out, 'subdeck.db'));
  try {
    const matchers = buildSensitiveMatchers(sourceRead) as ReturnType<
      typeof buildSensitiveMatchers
    > & { token_counts: { exact: number; sub: number } };
    assert.ok(matchers.token_counts.exact > 0);
    assert.ok(matchers.token_counts.sub > 0);
    assert.equal(typeof matchers.matcher.match, 'function');
    assert.ok(!JSON.stringify(matchers.token_counts).includes('REAL_'));
    assert.equal(countSensitiveEquality(sourceRead, output).hits, 0, '脱敏后的基线不应有残留');
  } finally {
    sourceRead.close();
    output.close();
  }
  const leakPath = path.join(ctx.root, 'leak.db');
  fs.copyFileSync(path.join(generated.out, 'subdeck.db'), leakPath);
  const leak = new Database(leakPath);
  const planted = `${'x'.repeat(5000)}${token}${'y'.repeat(5000)}`;
  leak.prepare("UPDATE settings SET value = ? WHERE key = 'log_retention_days'").run(planted);
  leak.close();
  const sourceAgain = read(ctx.source);
  const leakRead = read(leakPath);
  try {
    const equality = countSensitiveEquality(sourceAgain, leakRead);
    assert.ok(equality.hits >= 1, '长文本中间夹带的源敏感值必须命中');
    assert.ok(
      equality.columns.some((item) => item.table === 'settings' && item.column === 'value'),
      '命中位置必须包含 settings.value',
    );
    assert.ok(!JSON.stringify(equality).includes(token), '报告不得包含源敏感值');
  } finally {
    sourceAgain.close();
    leakRead.close();
  }
});
