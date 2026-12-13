// P2-DATA 第五轮返修：哨兵白名单、扫描误报收敛、holiday/variant 覆盖、
// 等值检查叶子口径与短 token 噪声。只使用合成库，不读取任何真实数据。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { Database } from 'node:sqlite';
import { generateFixture } from '../tools/fixture-snapshot.ts';
import { sanitizeText } from '../tools/fixture/deterministic.ts';
import { sanitizeJsonValue } from '../tools/fixture/json-sanitize.ts';
import {
  addScanHits,
  emptyScan,
  isAllowedHost,
  isSentinelPlaintext,
  pathValueSafe,
  scanTextValues,
} from '../tools/fixture/scan.ts';
import {
  collectSensitiveSourceTokens,
  countSensitiveEquality,
  forEachEqualityValue,
} from '../tools/fixture/sensitive-equality.ts';
import { createSyntheticSource } from './helpers/fixture-source.ts';

type SyntheticSource = ReturnType<typeof createSyntheticSource>;

function scanOf(text: string) {
  const scan = emptyScan();
  scanTextValues(text, scan, { structured: true });
  return addScanHits(scan);
}

// src/db.js 的模块单例只能打开一次，多个用例共用一份合成源库上下文。
let sharedCtx: SyntheticSource | null = null;
function getCtx() {
  if (!sharedCtx) sharedCtx = createSyntheticSource();
  return sharedCtx;
}

test.after(async () => {
  if (sharedCtx) {
    const ctx = await sharedCtx;
    ctx.cleanup();
  }
});

function copyDb(from: string, to: string) {
  fs.copyFileSync(from, to);
  return to;
}

function openWrite(file: string) {
  return new Database(file);
}

test('R5-1 哨兵白名单只放开 example.test 本身，URL 识别大小写不敏感', () => {
  assert.equal(isAllowedHost('example.test'), true);
  assert.equal(isAllowedHost('h12.example.test'), true);
  assert.equal(isAllowedHost('notexample.test'), false);
  assert.equal(isSentinelPlaintext('https://example.test/fx-0123abcd'), true);
  assert.equal(isSentinelPlaintext('https://example.test/private'), true);
  assert.equal(pathValueSafe('/fx-0123abcd'), true);
  assert.equal(pathValueSafe('/fx-0123abcde'), false);
  assert.equal(pathValueSafe('/PrivatePath'), false);

  const bare = scanOf('https://example.test/fx-0123abcd');
  assert.equal(bare.url_outside_allowlist, 0);
  assert.equal(bare.hits, 0);

  const upper = scanOf('HTTP://a.example.org/x Https://b.example.org/y hTtP://c.example.org/z');
  assert.equal(upper.url_outside_allowlist, 3);

  const text = sanitizeText(
    'see HTTP://RealHost.example.org/PrivatePath?token=RealToken123 end',
    'case-seed',
  );
  assert.ok(!text.includes('RealHost'));
  assert.ok(!text.includes('PrivatePath'));
  assert.ok(!text.includes('RealToken123'));
  assert.equal(scanOf(text).url_outside_allowlist, 0);
});

test('R5-2 敏感键计数/对象/布尔值不再计凭据，真实 token 仍命中', () => {
  assert.equal(scanOf('tokenId: 3').structured_secret, 0);
  assert.equal(scanOf('headerCount: 1').structured_secret, 0);
  assert.equal(scanOf('apiKeyName: 3').structured_secret, 0);
  assert.equal(scanOf('tokenEnabled: true').structured_secret, 0);
  assert.equal(scanOf('header: {}').structured_secret, 0);
  // R6：对象容器本身不计数，但对象内叶值递归检查；`User-Agent` 值 `x` 不是哨兵/枚举，
  // 按敏感头对象叶值计 1（旧期望 0 已按安全复审收紧）。
  assert.equal(scanOf('header: {"User-Agent":"x"}').structured_secret, 1);
  assert.equal(scanOf('token: REALTOKEN1234567890').structured_secret, 1);
  assert.equal(scanOf('tokenId: abcdefghijklmnop').structured_secret, 1);
  // AC-06：精确 sk- 夹具哨兵不误报，近似哨兵仍按凭据命中。
  assert.equal(scanOf('token: sk-fixture-token-0123456789abcdef').structured_secret, 0);
  assert.equal(scanOf('token: sk-fixture-token-0123456789abcdefx').structured_secret, 1);
});

test('R5-3 文本 header 的 Cookie/Authorization/UA/其它头都被替换', () => {
  const header = sanitizeJsonValue(
    {
      header:
        'Cookie: a=b; c=d\nAuthorization: Bearer REALHEADERTOKEN1234\nUser-Agent: Mozilla/5.0 RealBrowser\nX-Custom: PrivateValue',
    },
    'header-seed',
    {},
  ).header;
  assert.ok(header.includes('Cookie: fixture-header-'));
  assert.ok(header.includes('Authorization: fixture-header-'));
  assert.ok(header.includes('User-Agent: SubDeckFixture/'));
  assert.ok(!header.includes('PrivateValue'));
  assert.ok(!header.includes('REALHEADERTOKEN1234'));
  assert.equal(scanOf(header).hits, 0);

  const bareCookie = sanitizeJsonValue({ header: 'a=b; c=d' }, 'cookie-seed', {}).header;
  assert.match(bareCookie, /^fixture-header-[0-9a-f]+$/);

  const objectHeader = sanitizeJsonValue(
    { header: { 'X-Api-Key': 'REALKEY1234567890', 'User-Agent': 'curl/8.1' } },
    'object-seed',
    {},
  );
  const serialized = JSON.stringify(objectHeader);
  assert.ok(!serialized.includes('REALKEY1234567890'));
  assert.ok(!serialized.includes('curl/8.1'));
  assert.equal(scanOf(serialized).hits, 0);
});

test('R5-4 等值检查只扫叶子、跳过公开枚举与密文/哈希列', () => {
  const leaves: string[] = [];
  forEachEqualityValue(
    'resources',
    'content',
    JSON.stringify({ keyName: 'leafValue', nested: { deepNum: 7 } }),
    (value: string) => leaves.push(value),
  );
  assert.deepEqual(leaves.sort(), ['7', 'leafValue']);

  const opmlLeaves: string[] = [];
  forEachEqualityValue(
    'resources',
    'content',
    '<opml><outline text="PrivateText" url="https://private.example.org/Path"/></opml>',
    (value: string) => opmlLeaves.push(value),
  );
  assert.ok(opmlLeaves.includes('PrivateText'));
  assert.ok(opmlLeaves.some((value) => value.includes('private.example.org')));
  assert.ok(!opmlLeaves.includes('outline'));

  const failClosed: string[] = [];
  forEachEqualityValue('resources', 'content', '{not-json', (value: string) =>
    failClosed.push(value),
  );
  assert.deepEqual(failClosed, ['{not-json']);

  const whole: string[] = [];
  forEachEqualityValue('settings', 'value', 'plain text', (value: string) => whole.push(value));
  assert.deepEqual(whole, ['plain text']);

  const enumHits: string[] = [];
  forEachEqualityValue('audit_logs', 'action', 'settings.update', (value: string) =>
    enumHits.push(value),
  );
  assert.deepEqual(enumHits, []);

  const cipherHits: string[] = [];
  forEachEqualityValue('resource_versions', 'payload_encrypted', 'v1.a.b.c', (value: string) =>
    cipherHits.push(value),
  );
  assert.deepEqual(cipherHits, []);
});

test('R5-5 3 字符整值残留仍被等值命中，3 字符子串不再命中', async () => {
  const ctx = await getCtx();
  const sourcePath = copyDb(ctx.source, path.join(ctx.root, 'short-source.db'));
  const writer = openWrite(sourcePath);
  writer.prepare("UPDATE tvbox_live_channels SET channel_name = 'abc' WHERE id = 1").run();
  writer.close();

  const outDir = path.join(ctx.root, 'short-out');
  generateFixture({ source: sourcePath, out: outDir, quiet: true, logger: () => {} });
  const cleanOutput = path.join(outDir, 'subdeck.db');

  const exactPath = copyDb(cleanOutput, path.join(ctx.root, 'short-exact.db'));
  const exact = openWrite(exactPath);
  exact.prepare("UPDATE settings SET value = 'abc' WHERE key = 'log_retention_days'").run();
  exact.close();

  const subPath = copyDb(cleanOutput, path.join(ctx.root, 'short-sub.db'));
  const sub = openWrite(subPath);
  sub.prepare("UPDATE settings SET value = 'xabcx' WHERE key = 'log_retention_days'").run();
  sub.close();

  const sourceRead = new Database(sourcePath, { readOnly: true });
  const exactRead = new Database(exactPath, { readOnly: true });
  const subRead = new Database(subPath, { readOnly: true });
  try {
    assert.ok(countSensitiveEquality(sourceRead, exactRead).hits > 0, '整值 3 字符必须命中');
    assert.equal(countSensitiveEquality(sourceRead, subRead).hits, 0, '3 字符子串不应命中');
  } finally {
    sourceRead.close();
    exactRead.close();
    subRead.close();
  }
});

test('R5-6 JSON 键名不进入源 token，JSON 叶子仍可命中', async () => {
  const ctx = await getCtx();
  const sourcePath = copyDb(ctx.source, path.join(ctx.root, 'json-source.db'));
  const writer = openWrite(sourcePath);
  writer.prepare('UPDATE resources SET content = ? WHERE id = 1').run(
    JSON.stringify({
      url: 'https://private.example.org/PrivatePath123?token=QuerySecret123',
      真实键名: '隐藏值',
    }),
  );
  writer.close();

  const tokenSource = new Database(sourcePath, { readOnly: true });
  let tokens;
  try {
    tokens = collectSensitiveSourceTokens(tokenSource);
  } finally {
    tokenSource.close();
  }
  assert.ok(tokens.sub.has('PrivatePath123'));
  assert.ok(tokens.sub.has('QuerySecret123'));
  assert.ok(!tokens.sub.has('真实键名'), 'JSON 键名不能作为源敏感 token');

  const outDir = path.join(ctx.root, 'json-out');
  generateFixture({ source: sourcePath, out: outDir, quiet: true, logger: () => {} });
  const cleanOutput = path.join(outDir, 'subdeck.db');

  const keyOnlyPath = copyDb(cleanOutput, path.join(ctx.root, 'json-key-only.db'));
  const keyOnly = openWrite(keyOnlyPath);
  keyOnly
    .prepare('UPDATE settings SET value = ? WHERE key = ?')
    .run(JSON.stringify({ PrivatePath123: 'UnrelatedLeafValue7' }), 'log_retention_days');
  keyOnly.close();

  const leafPath = copyDb(cleanOutput, path.join(ctx.root, 'json-leaf.db'));
  const leaf = openWrite(leafPath);
  leaf
    .prepare('UPDATE settings SET value = ? WHERE key = ?')
    .run(JSON.stringify({ someKey: 'PrivatePath123' }), 'log_retention_days');
  leaf.close();

  const sourceRead = new Database(sourcePath, { readOnly: true });
  const keyOnlyRead = new Database(keyOnlyPath, { readOnly: true });
  const leafRead = new Database(leafPath, { readOnly: true });
  try {
    assert.equal(countSensitiveEquality(sourceRead, keyOnlyRead).hits, 0, 'JSON 键名不应命中');
    assert.ok(countSensitiveEquality(sourceRead, leafRead).hits > 0, 'JSON 叶子残留必须命中');
  } finally {
    sourceRead.close();
    keyOnlyRead.close();
    leafRead.close();
  }
});

const COVERAGE_PAPERS = [2026, 2027, 2028].map((year) =>
  JSON.stringify([
    {
      year,
      title: `真实论文标题${year}`,
      url: `https://papers${year}.example.org/RealPaperPath${year}?token=RealPaperToken${year}`,
      authors: ['张三'],
    },
  ]),
);
const COVERAGE_PAPER_LEAKS = COVERAGE_PAPERS.map((_, index) => {
  const year = 2026 + index;
  return [
    `papers${year}.example.org`,
    `RealPaperPath${year}`,
    `RealPaperToken${year}`,
    `真实论文标题${year}`,
  ];
});
const COVERAGE_VARIANTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) RealVariantBrowser/1.2',
  'json',
  JSON.stringify({ group: 'RealPrivateGroup', platform: 'android' }),
  'HTTP://private.example.org/VariantPath?token=VariantToken123',
];

function writeCoverageSource(sourcePath: string) {
  const writer = openWrite(sourcePath);
  writer
    .prepare('UPDATE holiday_cache SET papers_json = ? WHERE year = 2026')
    .run(COVERAGE_PAPERS[0]);
  const insertHoliday = writer.prepare(
    'INSERT INTO holiday_cache (year, source, fetched_at, checked_at, papers_json) VALUES (?,?,?,?,?)',
  );
  for (let index = 1; index < COVERAGE_PAPERS.length; index += 1) {
    insertHoliday.run(
      2026 + index,
      'holiday-cn',
      '2026-11-01T00:00:00.000Z',
      '2026-11-01T00:00:00.000Z',
      COVERAGE_PAPERS[index],
    );
  }
  writer.prepare('UPDATE access_logs SET variant = ? WHERE id = 1').run(COVERAGE_VARIANTS[0]);
  const insertLog = writer.prepare(
    'INSERT INTO access_logs (created_at, kind, target_type, variant) VALUES (?,?,?,?)',
  );
  for (const variant of COVERAGE_VARIANTS.slice(1)) {
    insertLog.run('2026-11-01T00:00:00.000Z', 'ai', 'resource', variant);
  }
  writer
    .prepare('INSERT INTO holiday_fetch_state (source, year, last_error_host) VALUES (?,?,?)')
    .run('holiday-cn', 2099, 'private-holiday.example.org');
  writer.close();
  return COVERAGE_PAPERS;
}

function assertPapersMasked(output: Database, papers: string[]) {
  const statement = output.prepare('SELECT papers_json FROM holiday_cache WHERE year = ?');
  papers.forEach((raw, index) => {
    const holiday = statement.get(2026 + index) as { papers_json: string };
    assert.notEqual(holiday.papers_json, raw);
    for (const leaked of COVERAGE_PAPER_LEAKS[index]) {
      assert.ok(!holiday.papers_json.includes(leaked), `papers_json 残留：${leaked}`);
    }
    assert.ok(Array.isArray(JSON.parse(holiday.papers_json)));
  });
}

function assertVariantsMasked(output: Database) {
  const values = output
    .prepare('SELECT variant FROM access_logs ORDER BY id')
    .all()
    .map((row) => row.variant) as string[];
  assert.ok(values.includes('json'), '公开枚举 variant 应保留');
  for (const leaked of [
    'Mozilla/5.0',
    'RealVariantBrowser',
    'RealPrivateGroup',
    'VariantPath',
    'VariantToken123',
    'private.example.org',
  ]) {
    assert.ok(
      values.every((value) => !value.includes(leaked)),
      `variant 残留：${leaked}`,
    );
  }
}

function assertCoverageOutput(output: Database, papers: string[]) {
  assertPapersMasked(output, papers);
  assertVariantsMasked(output);
  const host = (
    output
      .prepare('SELECT last_error_host AS host FROM holiday_fetch_state WHERE year = 2099')
      .get() as { host: string }
  ).host;
  assert.match(host, /\.example\.test$/);
  assert.ok(!host.includes('private-holiday'));
}

test('R5-7 holiday_cache.papers_json / access_logs.variant / 私有 host 全部脱敏', async () => {
  const ctx = await getCtx();
  const sourcePath = copyDb(ctx.source, path.join(ctx.root, 'coverage-source.db'));
  const papers = writeCoverageSource(sourcePath);
  const outDir = path.join(ctx.root, 'coverage-out');
  const generated = generateFixture({
    source: sourcePath,
    out: outDir,
    quiet: true,
    logger: () => {},
  });
  assert.equal(generated.report.scan.url_outside_allowlist, 0);
  assert.equal(generated.report.scan.structured_secret, 0);
  assert.equal(generated.report.scan.real_user_agent, 0);
  assert.equal(generated.report.scan.hits, 0);
  assert.equal(generated.report.sensitive_equality_hits, 0);

  const output = new Database(path.join(outDir, 'subdeck.db'), { readOnly: true });
  try {
    assertCoverageOutput(output, papers);
  } finally {
    output.close();
  }
});
