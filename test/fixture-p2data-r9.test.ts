// P2-DATA 第九轮：真实 P0 扫描/等值语义对齐。
// A) header/headers JSON 字符串窄口径递归；B) 等值只扫值并跳过公开跨度；
// C) query 键名 fail-closed 映射。只使用合成库和合成值，不读取任何真实数据。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { Database } from 'node:sqlite';
import { createSyntheticSource } from './helpers/fixture-source.ts';
import { generateFixture } from '../tools/fixture-snapshot.ts';
import {
  MASKING_RULES_VERSION,
  SCAN_PATTERNS_VERSION,
  TOOL_VERSION,
} from '../tools/fixture/constants.ts';
import { PUBLIC_MIME_TYPES } from '../tools/fixture/content-type.ts';
import { mapQueryKey, sanitizeUrl } from '../tools/fixture/deterministic.ts';
import { buildMultiMatcher } from '../tools/fixture/multi-match.ts';
import { emptyScan, scanTextValues } from '../tools/fixture/scan.ts';
import {
  collectSensitiveSourceTokens,
  countSensitiveEquality,
  forEachEqualityValue,
  forEachSensitiveHit,
} from '../tools/fixture/sensitive-equality.ts';

type SyntheticSource = ReturnType<typeof createSyntheticSource>;

const SENTINEL_HEADER = 'fixture-header-0123456789abcdef';
const UA_SENTINEL = 'SubDeckFixture/1.0 (desktop)';
const PRIVATE_QUERY_VALUE = 'PrivateQueryValue9';
const SECRET_PARAM = 'secretParam';

function headerScan(value: string) {
  const scan = emptyScan();
  scanTextValues(JSON.stringify({ header: value }), scan);
  return scan;
}

function collectHits(value: string, tokens: string[]) {
  const hits = new Set();
  const matcher = {
    exact: new Set<string>(),
    matcher: buildMultiMatcher(tokens.map((text) => ({ text }))),
  };
  forEachSensitiveHit(value, matcher, (hit) => hits.add(hit));
  return [...hits];
}

function equalityLeafHits(table: string, column: string, value: string, tokens: string[]) {
  const hits = new Set();
  const matcher = {
    exact: new Set<string>(),
    matcher: buildMultiMatcher(tokens.map((text) => ({ text }))),
  };
  forEachEqualityValue(table, column, value, (leaf: string) => {
    forEachSensitiveHit(leaf, matcher, (hit) => hits.add(hit));
  });
  return [...hits];
}

function openDb(file: string, options: { readOnly?: boolean } = {}) {
  return new Database(file, options);
}

function copyDb(source: string, target: string) {
  fs.copyFileSync(source, target);
  return target;
}

function refreshSetting(db: Database, key: string, value: string) {
  db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(value, key);
}

// 写入后 checkpoint 并清掉 sidecar，源库才能作为一致快照交给 generateFixture。
function closeAndClean(db: Database, file: string) {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch {
    /* 非 WAL 模式 */
  }
  db.close();
  for (const suffix of ['-wal', '-shm', '-journal']) fs.rmSync(`${file}${suffix}`, { force: true });
}

let shared: ReturnType<typeof buildIntegration> | null = null;
async function integration() {
  if (!shared) shared = buildIntegration();
  return shared;
}

async function buildIntegration() {
  const ctx = await createSyntheticSource();
  const sourcePath = path.join(ctx.root, 'r9-source.db');
  copyDb(ctx.source, sourcePath);
  const sourceDb = openDb(sourcePath);
  const legado = [
    {
      bookSourceName: 'PrivateBook Alice',
      bookSourceUrl: `https://private.example.org/PathAlice9?${SECRET_PARAM}=${PRIVATE_QUERY_VALUE}&type=json`,
      header: JSON.stringify({
        'User-Agent': 'Mozilla/5.0 (Alice Private)',
        Accept: 'application/json',
        'X-Custom': 'AlicePrivate',
      }),
    },
  ];
  sourceDb
    .prepare('UPDATE resources SET kind = ?, content = ? WHERE id = 1')
    .run('legado_book_source', JSON.stringify(legado));
  closeAndClean(sourceDb, sourcePath);

  const out = path.join(ctx.root, 'r9-out');
  const generated = generateFixture({ source: sourcePath, out, quiet: true, logger: () => {} });
  return { ctx, sourcePath, out, generated };
}

function assertHeaderRecursion() {
  const allSentinel = headerScan(
    JSON.stringify({
      'User-Agent': UA_SENTINEL,
      Accept: SENTINEL_HEADER,
      'X-Custom': SENTINEL_HEADER,
    }),
  );
  assert.equal(allSentinel.structured_secret, 0, '全哨兵 header JSON 不应命中');
  for (let count = 1; count <= 4; count += 1) {
    const object: Record<string, string> = {};
    for (let index = 0; index < count; index += 1) object[`X-Key-${index}`] = SENTINEL_HEADER;
    assert.equal(
      headerScan(JSON.stringify(object)).structured_secret,
      0,
      `${count} 键全哨兵应放行`,
    );
  }
  const objectForm = emptyScan();
  scanTextValues(
    JSON.stringify({ header: { Accept: SENTINEL_HEADER, 'User-Agent': UA_SENTINEL } }),
    objectForm,
  );
  assert.equal(objectForm.structured_secret, 0, '对象形态 header 全哨兵应放行');

  const oneBad = headerScan(JSON.stringify({ Accept: SENTINEL_HEADER, 'X-Bad': 'AlicePrivate' }));
  assert.equal(oneBad.structured_secret, 1, '一个非哨兵值应命中 1');
  const malformed = headerScan('{"Accept":');
  assert.equal(malformed.structured_secret, 1, '畸形 JSON 必须 fail-closed');
  const nested = headerScan(
    JSON.stringify({ Accept: { inner: [SENTINEL_HEADER, null, true, ''] } }),
  );
  assert.equal(nested.structured_secret, 0, '嵌套对象/数组全安全叶值应放行');
  const nestedBad = headerScan(JSON.stringify({ Accept: { inner: ['AlicePrivate'] } }));
  assert.equal(nestedBad.structured_secret, 1, '嵌套非哨兵叶值应命中');
  const nonAsciiName = headerScan(JSON.stringify({ 头名: SENTINEL_HEADER }));
  assert.equal(nonAsciiName.structured_secret, 1, '非 ASCII 头名必须命中');
  const colonName = headerScan(JSON.stringify({ 'X:Bad': SENTINEL_HEADER }));
  assert.equal(colonName.structured_secret, 1, '非 RFC 7230 token 头名必须命中');
  const longToken = headerScan(JSON.stringify({ Authorization: `Bearer ${'a1'.repeat(32)}` }));
  assert.equal(longToken.structured_secret, 1, '真实长 token 值必须命中');
}

function assertPublicEqualitySemantics() {
  const tokens = [
    'SubDeck',
    'Clash',
    'text',
    'https',
    'User',
    'name',
    'textAlice',
    'Alicehttps',
    'AlicePrivate',
  ];
  assert.deepEqual(collectHits(UA_SENTINEL, tokens), [], '公开 UA 哨兵内的词不命中');
  assert.deepEqual(collectHits('text/plain; charset=utf-8', tokens), [], '公开 MIME 内的词不命中');
  assert.deepEqual(
    collectHits('https://h1.example.test/p12345678', tokens),
    [],
    'URL scheme 不命中',
  );
  assert.deepEqual(
    equalityLeafHits('settings', 'value', 'User-Agent: SubDeckFixture/1.0 (desktop)', tokens),
    [],
    '文本 header 只扫冒号后的值',
  );
  assert.deepEqual(
    equalityLeafHits('settings', 'value', JSON.stringify({ name: 'PublicValue' }), ['name']),
    [],
    'JSON 键名不参与等值',
  );
  assert.deepEqual(
    equalityLeafHits(
      'settings',
      'value',
      `https://h1.example.test/p12345678?${SECRET_PARAM}=q12345678`,
      [SECRET_PARAM],
    ),
    [],
    'URL query 键名不参与等值',
  );
  // AC-06：精确 sk- 哨兵内的片段属于公开跨度；跨出哨兵边界的私有 token 仍命中。
  const skSentinel = 'sk-fixture-token-0123456789abcdef';
  assert.deepEqual(collectHits(skSentinel, ['0123456789abcdef']), [], '哨兵内片段不命中');
  assert.deepEqual(
    collectHits(`${skSentinel}AlicePrivate`, ['AlicePrivate']),
    ['AlicePrivate'],
    '跨哨兵边界的私有 token 仍命中',
  );
}

function assertPrivateEqualitySemantics() {
  assert.ok(
    collectHits('prefix AlicePrivate suffix', ['AlicePrivate']).length > 0,
    '普通文本私有 token 必须命中',
  );
  assert.deepEqual(
    equalityLeafHits('settings', 'value', 'X-Test: AlicePrivate', ['AlicePrivate']),
    ['AlicePrivate'],
    'header 值私有 token 必须命中',
  );
  assert.deepEqual(
    equalityLeafHits('settings', 'value', JSON.stringify({ someKey: 'AlicePrivate' }), [
      'AlicePrivate',
    ]),
    ['AlicePrivate'],
    'JSON 叶子私有 token 必须命中',
  );
  assert.ok(
    collectHits('textAlice', ['textAlice']).length > 0,
    '与公开词重叠的私有 token 必须命中',
  );
  assert.ok(
    collectHits('Alicehttps', ['Alicehttps']).length > 0,
    '跨公开词边界的私有 token 必须命中',
  );
  assert.ok(
    collectHits('Public textAlice here', ['textAlice']).length > 0,
    '公开跨度不得吞掉相邻私有 token',
  );
}

function assertSourceTokenFiltering(root: string, sourcePath: string) {
  const unitSource = path.join(root, 'r9-token-source.db');
  copyDb(sourcePath, unitSource);
  const db = openDb(unitSource);
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('client_labels', ?)").run(
    JSON.stringify([
      {
        family: 'unknown',
        label:
          'SubDeck Clash text https User name AlicePrivate deadbeefdeadbeefdeadbeefdeadbeef private.example.org',
        confirmed: false,
      },
    ]),
  );
  closeAndClean(db, unitSource);
  const read = openDb(unitSource, { readOnly: true });
  try {
    const tokens = collectSensitiveSourceTokens(read);
    for (const publicWord of [
      'SubDeck',
      'Clash',
      'text',
      'https',
      'User',
      'name',
      'text/plain',
      'application/json',
    ]) {
      assert.equal(tokens.sub.has(publicWord), false, `公开词不应进入源 token：${publicWord}`);
      assert.equal(tokens.exact.has(publicWord), false, `公开词不应进入 exact：${publicWord}`);
    }
    for (const privateToken of [
      'AlicePrivate',
      'deadbeefdeadbeefdeadbeefdeadbeef',
      'private.example.org',
    ]) {
      assert.ok(tokens.sub.has(privateToken), `私有 token 必须保留：${privateToken}`);
    }
  } finally {
    read.close();
  }
}

function assertQueryKeyPolicy() {
  assert.equal(PUBLIC_MIME_TYPES.has('text/plain'), true);
  const sanitized = sanitizeUrl(
    `https://private.example.org/PathAlice?${SECRET_PARAM}=${PRIVATE_QUERY_VALUE}&type=json`,
    'r9-url',
  );
  assert.ok(!sanitized.includes(SECRET_PARAM), '未知 query 键名不得保留');
  assert.ok(!sanitized.includes(PRIVATE_QUERY_VALUE), 'query 值不得保留');
  const mapped = mapQueryKey(SECRET_PARAM);
  assert.match(mapped, /^qk[0-9a-f]{8}$/);
  const parsed = new URL(sanitized);
  assert.equal(parsed.searchParams.has(mapped), true, '未知 query 键名映射为 qk<8hex>');
  assert.equal(parsed.searchParams.has(SECRET_PARAM), false);
  assert.equal(parsed.searchParams.has('type'), true, '公开 query 键保留');
  const typeValue = parsed.searchParams.get('type');
  assert.ok(typeValue);
  assert.match(typeValue, /^q[0-9a-f]{8}$/, '公开键的值仍按哨兵映射');
  const mappedValue = parsed.searchParams.get(mapped);
  assert.ok(mappedValue);
  assert.match(mappedValue, /^q[0-9a-f]{8}$/, 'query 值仍按哨兵映射');

  const duplicate = new URL(sanitizeUrl('https://private.example.org/p?a=1&a=2', 'r9-dup'));
  const keys = [...duplicate.searchParams.keys()];
  assert.equal(keys.length, 2, '重复 query 键结构保留');
  assert.deepEqual(keys, [keys[0], keys[0]], '同一键名确定性映射');
  assert.match(keys[0], /^qk[0-9a-f]{8}$/);
}

function assertIntegration(
  ctx: SyntheticSource,
  sourcePath: string,
  out: string,
  generated: ReturnType<typeof generateFixture>,
) {
  assert.equal(generated.report.scan.hits, 0, '合成集成 scan 必须为 0');
  assert.equal(generated.report.sensitive_equality_hits, 0, '合成集成 equality 必须为 0');
  assert.equal(generated.manifest.tool.version, TOOL_VERSION);
  assert.equal(generated.manifest.tool.masking_rules_version, MASKING_RULES_VERSION);
  assert.equal(generated.manifest.scan.patterns_version, SCAN_PATTERNS_VERSION);
  assertGeneratedContent(sourcePath, out);
  assertTamperedDetected(ctx, sourcePath, out);
}

function assertGeneratedContent(sourcePath: string, out: string) {
  const output = openDb(path.join(out, 'subdeck.db'), { readOnly: true });
  const sourceDb = openDb(sourcePath, { readOnly: true });
  try {
    const row = output.prepare('SELECT kind, content FROM resources WHERE id = 1').get() as {
      kind: string;
      content: string;
    };
    assert.equal(row.kind, 'legado_book_source');
    const content = JSON.parse(row.content);
    assert.equal(Array.isArray(content), true);
    const header = JSON.parse(content[0].header);
    for (const value of Object.values<string>(header)) {
      assert.match(value, /^(?:SubDeckFixture\/|fixture-header-)/, 'header 值必须是固定哨兵');
    }
    const contentScan = emptyScan();
    scanTextValues(row.content, contentScan);
    assert.equal(contentScan.structured_secret, 0, '输出 legado header JSON 不得被误报');

    const outputUrl = new URL(content[0].bookSourceUrl);
    assert.equal(outputUrl.searchParams.has(mapQueryKey(SECRET_PARAM)), true);
    assert.equal(outputUrl.searchParams.has(SECRET_PARAM), false);
    assert.equal(outputUrl.searchParams.has('type'), true);

    const tokens = collectSensitiveSourceTokens(sourceDb);
    assert.ok(tokens.sub.has(PRIVATE_QUERY_VALUE), 'query 值仍必须进入源 token 集合');
    assert.equal(tokens.sub.has(SECRET_PARAM), false, 'query 键名不得进入源 token 集合');
    assert.ok(tokens.sub.has('AlicePrivate'), '私有 header 值必须进入源 token 集合');

    const equality = countSensitiveEquality(sourceDb, output);
    assert.equal(equality.hits, 0, '干净输出等值必须为 0');
  } finally {
    output.close();
    sourceDb.close();
  }
}

function assertTamperedDetected(ctx: SyntheticSource, sourcePath: string, out: string) {
  const tampered = copyDb(path.join(out, 'subdeck.db'), path.join(ctx.root, 'r9-tampered.db'));
  const tamperedDb = openDb(tampered);
  refreshSetting(
    tamperedDb,
    'log_retention_days',
    `${'x'.repeat(200)} ${PRIVATE_QUERY_VALUE} ${'y'.repeat(200)}`,
  );
  refreshSetting(
    tamperedDb,
    'ai_thinking_mode',
    `X-Test: AlicePrivate\nAccept: ${SENTINEL_HEADER}`,
  );
  closeAndClean(tamperedDb, tampered);
  const sourceRead = openDb(sourcePath, { readOnly: true });
  const tamperedRead = openDb(tampered, { readOnly: true });
  try {
    const report = countSensitiveEquality(sourceRead, tamperedRead);
    assert.ok(report.hits > 0, '植入的私有 query 值/header 值必须被检出');
    assert.ok(
      report.columns.some((item) => item.table === 'settings' && item.column === 'value'),
      '命中位置必须包含 settings.value',
    );
    const serialized = JSON.stringify(report);
    for (const leaked of [PRIVATE_QUERY_VALUE, 'AlicePrivate']) {
      assert.ok(!serialized.includes(leaked), '报告不得包含源敏感值');
    }
  } finally {
    sourceRead.close();
    tamperedRead.close();
  }
}

test.after(async () => {
  if (shared) {
    const resolved = await shared;
    resolved.ctx.cleanup();
  }
});

test('R9-A header/headers JSON 字符串窄口径递归（全哨兵放行，其余 fail-closed）', () => {
  assertHeaderRecursion();
});

test('R9-B 等值只扫值/跳过公开跨度；私有 token 与跨边界仍命中', () => {
  assertPublicEqualitySemantics();
  assertPrivateEqualitySemantics();
});

test('R9-B2 源 token 过滤只排除精确公开词，私有 token 保留', async () => {
  const { ctx, sourcePath } = await integration();
  assertSourceTokenFiltering(ctx.root, sourcePath);
});

test('R9-C query 键名 fail-closed 映射 qk<8hex>，公开键保留', () => {
  assertQueryKeyPolicy();
});

test('R9-D 合成集成：legado header JSON/URL query/等值全为 0，植入残留可检出', async () => {
  const { ctx, sourcePath, out, generated } = await integration();
  assertIntegration(ctx, sourcePath, out, generated);
});
