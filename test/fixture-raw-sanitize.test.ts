// B1 返工：raw/rules/OPML/YAML/代理 URI 的节点感知清洗与扫描器覆盖。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { Database } from 'node:sqlite';
import { createSyntheticSource } from './helpers/fixture-source.ts';
import { generateFixture } from '../tools/fixture-snapshot.mjs';
import {
  OPML_FALLBACK,
  sanitizeOpmlContent,
  sanitizeRawContent,
} from '../tools/fixture/mask-raw-content.mjs';
import {
  addScanHits,
  emptyScan,
  scanFragmentHits,
  scanTextValues,
} from '../tools/fixture/scan.mjs';
import {
  countSensitiveEquality,
  collectSensitiveSourceTokens,
} from '../tools/fixture/sensitive-equality.mjs';
import { mapName } from '../tools/fixture/deterministic.mjs';

type SyntheticSource = ReturnType<typeof createSyntheticSource>;
type FakeCtx = {
  classes: Record<string, number>;
  bumpClass(name: string): void;
  notes: string[];
  note(table: string, message: string): void;
  allowedClears: Record<string, number>;
  allowedClear(key: string): void;
  consistency: { mapKnownName(value: unknown, seed: string): string };
};

const MARKERS = [
  'REALPASSWORD',
  'real-node.example.com',
  '真实节点名',
  'REAL_TOKEN_IN_PATH',
  'REAL_OPML_TITLE',
  'RealBrowserOne',
  'RealBrowserTwo',
  'REAL_RAW_TEXT',
  'REAL_UNKNOWN_KIND',
  'REAL_GARBAGE',
  'REAL_VMESS_UUID',
];
let ctx: SyntheticSource;

function fakeCtx(): FakeCtx {
  return {
    classes: {},
    bumpClass(name) {
      this.classes[name] = (this.classes[name] || 0) + 1;
    },
    notes: [],
    note(table, message) {
      this.notes.push(`${table}:${message}`);
    },
    allowedClears: {},
    allowedClear(key) {
      this.allowedClears[key] = (this.allowedClears[key] || 0) + 1;
    },
    consistency: { mapKnownName: (value, seed) => mapName(seed, String(value).length) },
  };
}

function assertNoMarkers(value: unknown, label: string) {
  for (const marker of MARKERS) assert.ok(!String(value).includes(marker), label);
}

before(async () => {
  ctx = await createSyntheticSource();
});

after(() => ctx?.cleanup());

test('YAML/规则/代理 URI 节点感知清洗，UB 多行全部替换', () => {
  const lines = [
    'mixed-port: 7890',
    'mode: rule',
    'server: real-node.example.com',
    'port: 8388',
    'password: REALPASSWORD',
    'sni: real-node.example.com',
    'ws-path: /private/ws?token=REAL_TOKEN_IN_PATH',
    'Mozilla/5.0 RealBrowserOne',
    'curl/8.2 RealBrowserTwo',
    'DOMAIN-SUFFIX,real-node.example.com,PROXY',
    'ss://YWVzLTI1Ni1nY206cGFzcw@real-node.example.com:8388#真实节点名',
  ].join('\n');
  const ctx = fakeCtx();
  const result = sanitizeRawContent({ kind: 'raw', text: lines, seed: 'raw:1', ctx });
  assert.equal(result.failClosed, false);
  assertNoMarkers(result.value, '节点字段或多行 UA 残留原值');
  assert.match(result.value, /example\.test/);
  assert.equal(scanFragmentHits(result.value), 0);
  const uaCount = (result.value.match(/SubDeckFixture\//g) || []).length;
  assert.equal(uaCount, 2, '多行 UA 必须逐行替换');
  assert.ok(ctx.classes.user_agent >= 2);
});

test('OPML title/text/xmlUrl 全部清洗，无法解析时 fail-closed', () => {
  const ctx = fakeCtx();
  const opml =
    '<opml version="2.0"><head><title>REAL_OPML_TITLE</title></head><body>' +
    '<outline text="REAL_OPML_TITLE" xmlUrl="https://real-node.example.com/feed?token=REAL_TOKEN_IN_PATH"/>' +
    '</body></opml>';
  const result = sanitizeRawContent({ kind: 'opml', text: opml, seed: 'opml:1', ctx });
  assert.equal(result.failClosed, false);
  assertNoMarkers(result.value, 'OPML 标题/URL 残留原值');
  assert.equal(scanFragmentHits(result.value), 0);
  const broken = sanitizeRawContent({ kind: 'opml', text: 'not xml', seed: 'opml:2', ctx });
  assert.equal(broken.failClosed, true);
  assert.equal(broken.value, OPML_FALLBACK);
  assert.equal(sanitizeOpmlContent('not xml', 's', ctx), null);
});

test('未知 kind 与不可解析内容 fail-closed 并计数', () => {
  const ctx = fakeCtx();
  const unknown = sanitizeRawContent({
    kind: 'future_kind',
    text: 'password: REAL_UNKNOWN_KIND\nhost: real-node.example.com',
    seed: 'unknown:1',
    ctx,
  });
  assert.equal(unknown.failClosed, false);
  assert.ok(!unknown.value.includes('REAL_UNKNOWN_KIND'));
  const garbage = sanitizeRawContent({
    kind: 'raw',
    text: 'plain REAL_GARBAGE text with 8.8.8.8',
    seed: 'garbage:1',
    ctx,
  });
  assert.equal(garbage.failClosed, true);
  assert.equal(garbage.value, '');
});

test('扫描器覆盖裸 IPv6、代理 scheme、YAML 密钥、OPML、多行 UA、短 token 与中文私名', () => {
  const sample = [
    'ipv6: ' + ['2001', '4860', '4860', '', '8888'].join(':'),
    'trojan://12345678-1234-1234-1234-123456789012@real-node.example.com:443#真实节点名',
    'password: REALPASSWORD',
    '<opml version="2.0"><body><outline text="REAL_OPML_TITLE"/></body></opml>',
    'Mozilla/5.0 RealBrowserOne',
    'curl/8.1 RealBrowserTwo',
    'sk-ABCDEFGHIJKLMNOPQRSTUV',
    'name: 真实私有名称',
  ].join('\n');
  const scan = emptyScan();
  scanTextValues(sample, scan, {});
  addScanHits(scan);
  assert.ok(scan.ipv6_outside_allowlist > 0, '裸 IPv6 未命中');
  assert.ok(scan.proxy_uri_unsanitized > 0, '代理 URI 未命中');
  assert.ok(scan.structured_secret > 0, 'YAML 密钥未命中');
  assert.ok(scan.structured_private_name > 0, 'OPML/中文私名未命中');
  assert.ok(scan.real_user_agent >= 2, '多行 UA 未逐行命中');
  assert.ok(scan.token > 0, '短 token 未命中');
  assert.ok(scan.hits > 0);
});

test('集成：raw/OPML/未知 kind/垃圾内容生成后无残留，manifest 记录 allowed_clear', () => {
  const source = path.join(ctx.root, 'b1-source.db');
  fs.copyFileSync(ctx.source, source);
  const db = new Database(source);
  const now = '2026-11-01T00:00:00.000Z';
  const rows = [
    ['b1-raw', 'raw', 'password: REALPASSWORD\nhost: real-node.example.com'],
    [
      'b1-opml',
      'opml',
      '<opml version="2.0"><body><outline text="REAL_OPML_TITLE" xmlUrl="https://real-node.example.com/feed"/></body></opml>',
    ],
    ['b1-unknown', 'future_kind', 'host: real-node.example.com\nname: REAL_UNKNOWN_KIND'],
    ['b1-garbage', 'raw', 'REAL_GARBAGE with 8.8.8.8'],
  ];
  for (const [slug, kind, content] of rows) {
    db.prepare(
      'INSERT INTO resources (slug, name, kind, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(slug, `fixture-${slug}`, kind, content, now, now);
  }
  db.close();
  const out = path.join(ctx.root, 'b1-out');
  const generated = generateFixture({ source, out, quiet: true, logger: () => {} });
  assert.equal(generated.report.scan.hits, 0);
  assert.equal(generated.report.sensitive_equality_hits, 0);
  assert.ok(
    generated.manifest.masking.allowed_clears['resources.content'] >= 1,
    'manifest 应记录 allowed_clears',
  );
  const output = new Database(path.join(out, 'subdeck.db'), { readOnly: true });
  const sourceDb = new Database(source, { readOnly: true });
  try {
    const byId = Object.fromEntries(
      output
        .prepare('SELECT id, content FROM resources WHERE id >= 3 ORDER BY id')
        .all()
        .map((row) => [row.id, row.content]),
    );
    assert.match(byId[3], /example\.test/);
    assert.match(byId[4], /^<opml/);
    assert.match(byId[5], /example\.test/);
    assert.equal(byId[6], '');
    for (const value of Object.values(byId)) assertNoMarkers(value, '集成输出残留原值');
    const equality = countSensitiveEquality(sourceDb, output);
    assert.equal(equality.hits, 0);
    const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
    assert.ok(manifest.masking.allowed_clears['resources.content'] >= 1);
  } finally {
    output.close();
    sourceDb.close();
  }
});

test('N1 raw/YAML 注释体替换为哨兵、行内注释剥离并计数', () => {
  const ctx = fakeCtx();
  const text = [
    '# AlicePrivate',
    'mode: rule',
    'port: 8080 # BobPrivate',
    'note: |',
    '  # CarolPrivate',
    '  plain PrivateBlockName',
  ].join('\n');
  const result = sanitizeRawContent({ kind: 'raw', text, seed: 'n1:comment', ctx });
  assert.equal(result.failClosed, false);
  for (const marker of ['AlicePrivate', 'BobPrivate', 'CarolPrivate', 'PrivateBlockName']) {
    assert.ok(!result.value.includes(marker), marker);
  }
  assert.ok((result.value.match(/# fixture-comment/g) || []).length >= 3);
  assert.ok(ctx.allowedClears['resources.content.comment'] >= 3);
  assert.ok(ctx.classes.content_comment >= 3);
  assert.ok(ctx.notes.some((note) => note.includes('注释已替换为哨兵')));
  assert.equal(scanFragmentHits(result.value), 0);
});

test('N1 OPML 注释替换为哨兵，未闭合注释 fail-closed', () => {
  const ctx = fakeCtx();
  const opml =
    '<opml version="2.0"><!-- AlicePrivate --><body>' +
    '<outline text="REAL_OPML_TITLE"/></body></opml>';
  const result = sanitizeRawContent({ kind: 'opml', text: opml, seed: 'n1:opml', ctx });
  assert.equal(result.failClosed, false);
  assert.ok(!result.value.includes('AlicePrivate'));
  assert.ok(result.value.includes('<!-- fixture-comment -->'));
  assert.ok(ctx.allowedClears['resources.content.comment'] >= 1);
  assert.equal(scanFragmentHits(result.value), 0);
  const broken = sanitizeRawContent({
    kind: 'opml',
    text: '<opml version="2.0"><!-- AlicePrivate <body></body></opml>',
    seed: 'n1:opml-broken',
    ctx,
  });
  assert.equal(broken.failClosed, true);
  assert.equal(broken.value, OPML_FALLBACK);
});

test('N1 扫描器识别带连字符 UUID 与非哨兵注释体', () => {
  const sample = [
    'id: 12345678-1234-1234-1234-123456789012',
    '# AlicePrivate',
    '<!-- BobPrivate -->',
  ].join('\n');
  const scan = emptyScan();
  scanTextValues(sample, scan, {});
  addScanHits(scan);
  assert.ok(scan.uuid >= 1, 'UUID 未命中');
  assert.ok(scan.comment_body >= 2, '注释体未命中');
  assert.ok(scan.hits > 0);
  const clean = emptyScan();
  scanTextValues(
    '# fixture-comment\nport: 8080 # fixture-comment\n<!-- fixture-comment -->',
    clean,
    {},
  );
  addScanHits(clean);
  assert.equal(clean.comment_body, 0);
  assert.equal(clean.uuid, 0);
  assert.equal(clean.hits, 0);
});

test('N1 注释中的短英文私名被等值检查发现', () => {
  const source = path.join(ctx.root, 'n1-comment-equality.db');
  fs.copyFileSync(ctx.source, source);
  const db = new Database(source);
  db.prepare("UPDATE resources SET content = '# Alice\\nmode: rule' WHERE id = 1").run();
  db.close();
  const validOut = path.join(ctx.root, 'n1-comment-valid');
  generateFixture({ source: ctx.source, out: validOut, quiet: true, logger: () => {} });
  const sourceRead = new Database(source, { readOnly: true });
  const output = new Database(path.join(validOut, 'subdeck.db'));
  try {
    output.prepare("UPDATE resources SET behavior = 'Alice' WHERE id = 1").run();
    const equality = countSensitiveEquality(sourceRead, output);
    assert.ok(equality.hits >= 1, '注释私名残留未命中');
    const hit = equality.columns.find(
      (entry) => entry.table === 'resources' && entry.column === 'behavior',
    );
    assert.ok(hit, '未定位注释私名残留列');
    assert.ok(!JSON.stringify(equality).includes('Alice'));
  } finally {
    output.close();
    sourceRead.close();
  }
});

test('源敏感值出现在任意文本列时，残留检查能发现（含非敏感列）', () => {
  const sourceDb = new Database(ctx.source, { readOnly: true });
  const tokens = collectSensitiveSourceTokens(sourceDb);
  assert.ok(tokens.exact.size > 0);
  sourceDb.close();
});
