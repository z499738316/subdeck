// P2-DATA 第六轮返修（安全复审阻断修复）：variant/papers 混合文本整值映射、
// content_type MIME 归一化、对象包敏感键递归扫描、RFC 头名与 C1 根串违规。
// 只使用合成库和合成值，不读取任何真实数据。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { Database } from 'node:sqlite';
import { createSyntheticSource } from './helpers/fixture-source.ts';
import { generateFixture } from '../tools/fixture-snapshot.ts';
import { auditFixture, EXIT_OK } from '../tools/fixture-audit.ts';
import { PUBLIC_ENUM_COLUMNS, SENSITIVE_COLUMN_ACTIONS } from '../tools/fixture/constants.ts';
import { isCanonicalContentType, normalizeContentType } from '../tools/fixture/content-type.ts';
import { auditJsonValue } from '../tools/fixture/audit-json.ts';
import {
  collectSensitiveSourceTokens,
  countSensitiveEquality,
} from '../tools/fixture/sensitive-equality.ts';
import { addScanHits, emptyScan, scanTextValues } from '../tools/fixture/scan.ts';
import { sanitizeJsonValue } from '../tools/fixture/json-sanitize.ts';
import { preservedColumnSet } from '../tools/fixture/preserve-columns.ts';

const SECRET = 'REALTOKEN1234567890ABCDEFGHIJKLMNOP';
const HEX_TOKEN = '0123456789abcdef0123456789abcdef';
const DEPS = { gitIgnored: () => 0, gitStatusShort: () => '', listToolTmpDirs: (): string[] => [] };

function scanOf(text: string) {
  const scan = emptyScan();
  scanTextValues(text, scan, { structured: true });
  return addScanHits(scan);
}

const VARIANTS: Record<string, string> = {
  aliceUrl: 'Alice https://real.example.org/Path',
  aliceEmail: 'Alice user@example.org',
  jsonEnum: 'json',
  v2: 'v2',
  tier: 'model-tier-a',
  regular: 'regular',
  empty: '',
  numeric: '2026',
  object: '{"group":"RealPrivateGroup"}',
  ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) RealBrowser/1.2',
};
const CONTENT_TYPES = {
  canonical: 'application/json; charset=utf-8',
  mixedCase: ' Application/JSON ; charset=UTF-8 ',
  param: 'text/plain; name=Alice',
  malicious: 'Alice https://real.example.org/x',
  tokenMime: `text/plain; token=${HEX_TOKEN}`,
  overlong: `${'x'.repeat(300)}/json`,
  empty: '',
};

type Integration = ReturnType<typeof buildIntegration>;

let shared: Integration | null = null;
async function integration() {
  if (!shared) shared = buildIntegration();
  return shared;
}

async function buildIntegration() {
  const ctx = await createSyntheticSource();
  const source = path.join(ctx.root, 'r6-source.db');
  fs.copyFileSync(ctx.source, source);
  const db = new Database(source);
  const logIds: Record<string, number> = {};
  const insertLog = db.prepare(
    'INSERT INTO access_logs (created_at, kind, target_type, variant) VALUES (?,?,?,?)',
  );
  for (const [label, variant] of Object.entries(VARIANTS)) {
    logIds[label] = Number(
      insertLog.run('2026-11-01T00:00:00.000Z', 'subscription', 'resource', variant)
        .lastInsertRowid,
    );
  }
  db.prepare('UPDATE holiday_cache SET papers_json = ? WHERE year = 2026').run(
    '["Title https://real.example.org/Path"]',
  );
  db.prepare(
    'INSERT INTO holiday_cache (year, source, fetched_at, checked_at, papers_json) VALUES (?,?,?,?,?)',
  ).run(
    2027,
    'holiday-cn',
    '2026-11-01T00:00:00.000Z',
    '2026-11-01T00:00:00.000Z',
    '["Title user@example.org","名字 13800138000","2026-01-01","plain text",true]',
  );
  const checkIds: Record<string, number> = {};
  const insertCheck = db.prepare(
    'INSERT INTO subscription_checks (subscription_name, trigger, status, http_status, host, content_type, checked_at, created_at) VALUES (?,?,?,?,?,?,?,?)',
  );
  for (const [label, contentType] of Object.entries(CONTENT_TYPES)) {
    checkIds[label] = Number(
      insertCheck.run(
        `PrivateSub-${label}`,
        'manual',
        'ok',
        200,
        `check-${label}.example.org`,
        contentType,
        '2026-11-01T00:00:00.000Z',
        '2026-11-01T00:00:00.000Z',
      ).lastInsertRowid,
    );
  }
  db.close();
  const out = path.join(ctx.root, 'r6-out');
  const generated = generateFixture({ source, out, quiet: true, logger: () => {} });
  return { ctx, source, out, generated, logIds, checkIds };
}

test.after(async () => {
  if (shared) {
    const ctx = await shared;
    ctx.ctx.cleanup();
  }
});

function assertVariantMasking(output: Database, logIds: Record<string, number>) {
  const variantOf = (label: string) =>
    (
      output.prepare('SELECT variant FROM access_logs WHERE id = ?').get(logIds[label]) as {
        variant: string;
      }
    ).variant;
  assert.equal(variantOf('jsonEnum'), 'json');
  assert.equal(variantOf('empty'), '');
  for (const label of ['aliceUrl', 'aliceEmail', 'v2', 'tier', 'regular', 'numeric']) {
    assert.notEqual(variantOf(label), VARIANTS[label], `${label} 不应逐字保留`);
    assert.match(variantOf(label), /^Fixture-[0-9a-f]{8}/, `${label} 应整值映射`);
  }
  assert.notEqual(variantOf('object'), VARIANTS.object, 'object 不应逐字保留');
  assert.match(variantOf('object'), /^\{"group":"Fixture-[0-9a-f]{8}"\}$/);
  assert.match(variantOf('ua'), /^SubDeckFixture\//);
  for (const [label, value] of Object.entries(VARIANTS)) {
    const masked = variantOf(label);
    for (const leaked of [
      'Alice',
      'real.example.org',
      'RealPrivateGroup',
      'Mozilla/5.0',
      'RealBrowser',
    ]) {
      assert.ok(!masked.includes(leaked), `${label} 残留：${leaked}`);
    }
    if (label === 'jsonEnum' || label === 'empty') assert.equal(masked, value);
  }
}

function assertPapersMasking(output: Database) {
  const papers = output
    .prepare('SELECT year, papers_json FROM holiday_cache WHERE year IN (2026, 2027) ORDER BY year')
    .all() as Array<{ papers_json: string }>;
  const first = JSON.parse(papers[0].papers_json);
  const second = JSON.parse(papers[1].papers_json);
  assert.equal(first.length, 1);
  assert.equal(second.length, 5);
  assert.equal(second[2], '2026-01-01');
  assert.equal(second[4], true);
  const serialized = papers.map((row) => row.papers_json).join('\n');
  for (const leaked of [
    'Title',
    'Alice',
    '名字',
    '13800138000',
    'user@example.org',
    'real.example.org',
    'plain text',
  ]) {
    assert.ok(!serialized.includes(leaked), `papers_json 残留：${leaked}`);
  }
}

test('R6-A variant/papers 混合自由文本整值映射，不再片段替换', async () => {
  const { out, generated, logIds } = await integration();
  assert.equal(generated.report.scan.hits, 0);
  assert.equal(generated.report.sensitive_equality_hits, 0);

  const output = new Database(path.join(out, 'subdeck.db'), { readOnly: true });
  try {
    assertVariantMasking(output, logIds);
    assertPapersMasking(output);
  } finally {
    output.close();
  }

  assert.ok(scanOf(VARIANTS.aliceUrl).url_outside_allowlist >= 1);
  assert.ok(scanOf(VARIANTS.ua).real_user_agent >= 1);
  assert.ok(scanOf(`["Title https://real.example.org/Path"]`).url_outside_allowlist >= 1);
});

test('R6-B content_type 移出公开枚举并按 MIME 归一化，等值仍可检出', async () => {
  assert.equal(PUBLIC_ENUM_COLUMNS.has('subscription_checks.content_type'), false);
  assert.equal(SENSITIVE_COLUMN_ACTIONS.subscription_checks.content_type, 'S');
  assert.equal(preservedColumnSet('subscription_checks').has('content_type'), false);

  assert.equal(normalizeContentType(CONTENT_TYPES.canonical), 'application/json; charset=utf-8');
  assert.equal(normalizeContentType(CONTENT_TYPES.mixedCase), 'application/json; charset=utf-8');
  assert.equal(normalizeContentType(CONTENT_TYPES.param), 'text/plain');
  assert.equal(normalizeContentType(CONTENT_TYPES.tokenMime), 'text/plain');
  assert.equal(normalizeContentType(CONTENT_TYPES.malicious), 'application/octet-stream');
  assert.equal(normalizeContentType(CONTENT_TYPES.overlong), 'application/octet-stream');
  assert.equal(normalizeContentType(CONTENT_TYPES.empty), 'application/octet-stream');
  assert.equal(isCanonicalContentType(CONTENT_TYPES.canonical), true);
  assert.equal(isCanonicalContentType(CONTENT_TYPES.mixedCase), false);
  assert.equal(isCanonicalContentType(CONTENT_TYPES.malicious), false);

  const { source, out, checkIds } = await integration();
  const output = new Database(path.join(out, 'subdeck.db'), { readOnly: true });
  const sourceDb = new Database(source, { readOnly: true });
  try {
    const valueOf = (label: string) => {
      const row = output
        .prepare('SELECT content_type FROM subscription_checks WHERE id = ?')
        .get(checkIds[label]);
      if (row === undefined) throw new Error(`subscription_checks 缺少 ${label}`);
      return row.content_type;
    };
    assert.equal(valueOf('canonical'), 'application/json; charset=utf-8');
    assert.equal(valueOf('mixedCase'), 'application/json; charset=utf-8');
    assert.equal(valueOf('param'), 'text/plain');
    assert.equal(valueOf('tokenMime'), 'text/plain');
    assert.equal(valueOf('malicious'), 'application/octet-stream');
    assert.equal(valueOf('overlong'), 'application/octet-stream');
    assert.equal(valueOf('empty'), 'application/octet-stream');

    const tokens = collectSensitiveSourceTokens(sourceDb);
    assert.equal(tokens.exact.has(CONTENT_TYPES.canonical), false);
    assert.equal(tokens.exact.has(CONTENT_TYPES.malicious), true);
    assert.ok(tokens.sub.has(HEX_TOKEN));

    const probe = path.join(out, 'equality-probe.db');
    fs.copyFileSync(path.join(out, 'subdeck.db'), probe);
    const probeDb = new Database(probe);
    try {
      const anyLogRow = probeDb.prepare('SELECT MIN(id) AS id FROM access_logs').get();
      if (anyLogRow === undefined) throw new Error('access_logs 缺少可探测行');
      const anyLogId = Number(anyLogRow.id);
      probeDb.prepare('UPDATE access_logs SET variant = ? WHERE id = ?').run(HEX_TOKEN, anyLogId);
      const equality = countSensitiveEquality(sourceDb, probeDb);
      assert.ok(equality.hits >= 1, 'content_type 内长 token 泄漏到其他列时应命中');
    } finally {
      probeDb.close();
      fs.rmSync(probe, { force: true });
    }
  } finally {
    sourceDb.close();
    output.close();
  }
});

test('R6-C 头名限 RFC token，冒号裸 Cookie 与非 ASCII 头名整行替换', () => {
  const header = sanitizeJsonValue(
    {
      header:
        'session=abc:def; theme=dark\nx-名字: privateValue\nContent-Type: application/json\nX-Api-Key: REALKEY1234567890\nUser-Agent: Mozilla/5.0 RealBrowser',
    },
    'r6-header',
    {},
  ).header;
  assert.ok(!header.includes('session'));
  assert.ok(!header.includes('abc'));
  assert.ok(!header.includes('privateValue'));
  assert.ok(!header.includes('名字'));
  assert.ok(!header.includes('REALKEY1234567890'));
  assert.ok(!header.includes('Mozilla/5.0'));
  assert.ok(header.includes('Content-Type: fixture-header-'));
  assert.ok(header.includes('X-Api-Key: fixture-header-'));
  assert.ok(header.includes('User-Agent: SubDeckFixture/'));
  assert.equal(scanOf(header).hits, 0);

  const bareCookie = sanitizeJsonValue({ header: 'sid=abc:def' }, 'r6-cookie', {}).header;
  assert.match(bareCookie, /^fixture-header-[0-9a-f]+$/);
  const folded = sanitizeJsonValue({ header: 'folded-without-colon' }, 'r6-fold', {}).header;
  assert.match(folded, /^fixture-header-[0-9a-f]+$/);
});

test('R6-D 对象包敏感键递归扫描：正例命中、容器/元数据不误报', () => {
  assert.equal(scanOf(`token: {"v":"${SECRET}"}`).structured_secret, 1);
  assert.equal(scanOf(`header: {"X-Custom":"${SECRET}"}`).structured_secret, 1);
  assert.equal(scanOf(`{"token":{"nested":{"v":"${SECRET}"}}}`).structured_secret, 1);
  assert.equal(scanOf(`{"headers":{"Authorization":"Bearer ${SECRET}"}}`).structured_secret, 1);
  assert.equal(scanOf(`token: ${SECRET}`).structured_secret, 1);
  assert.equal(scanOf(`{"token":"${SECRET}"}`).structured_secret, 1, '不得双计');
  assert.equal(scanOf('token: {broken').structured_secret, 1, '解析失败 fail-closed');

  assert.equal(
    scanOf('{"tokenId":3,"headerCount":1,"tokenEnabled":true,"header":{},"headers":[]}')
      .structured_secret,
    0,
  );
  assert.equal(scanOf('{"type":"json","enabled":true,"count":2}').structured_secret, 0);
  assert.equal(scanOf('{"host":"h12.example.test","path":"/fx-0123abcd"}').structured_secret, 0);
  assert.equal(scanOf('{"host":"real.example.org"}').structured_secret, 1);

  const deep = `${'{"a":'.repeat(10)}{"v":"${SECRET}"}${'}'.repeat(10)}`;
  assert.equal(scanOf(`{"token":${deep}}`).structured_secret, 1);
  assert.equal(scanOf('{"name":"Alice"}').structured_private_name, 1);
  assert.equal(scanOf('{"name":"auto"}').structured_private_name, 0);
  // AC-06：精确 sk- 夹具哨兵位于敏感键也不计数；近似形状仍命中。
  assert.equal(scanOf('{"token":"sk-fixture-token-0123456789abcdef"}').structured_secret, 0);
  assert.equal(scanOf('{"token":"sk-fixture-token-0123456789abcdefx"}').structured_secret, 1);

  const urlAndUa = scanOf('{"url":"https://real.example.org/x","ua":"Mozilla/5.0 Real"}');
  assert.ok(urlAndUa.url_outside_allowlist >= 1);
  assert.ok(urlAndUa.real_user_agent >= 1);

  const large = JSON.stringify({
    type: 'json',
    items: Array.from({ length: 2000 }, (_, index) => ({ id: index, enabled: index % 2 === 0 })),
  });
  assert.equal(scanOf(large).structured_secret, 0);
});

test('R6-E C1 根/空键字符串新增违规，根 URL/哨兵/安全标量放行', () => {
  const meta = { table: 'holiday_cache', column: 'papers_json', id: 1 };
  const categories = (root: unknown) =>
    auditJsonValue(root, meta).violations.map((item) => item.category);
  assert.deepEqual(categories('Alice https://canary.invalid/x'), ['json_root_string']);
  assert.deepEqual(categories(['Alice user@canary.invalid']), ['json_root_string']);
  assert.deepEqual(categories({ '': 'Alice user@canary.invalid' }), ['json_root_string']);
  assert.ok(!categories('https://h1.example.test/fx-0123abcd').includes('json_root_string'));
  assert.ok(!categories('Fixture-1234abcd').includes('json_root_string'));
  assert.ok(!categories('2026-11-10').includes('json_root_string'));
  assert.ok(!categories(42.5).includes('json_root_string'));
  assert.ok(!categories('json').includes('json_root_string'));
  assert.ok(!categories(true).includes('json_root_string'));
  assert.ok(!categories(42).includes('json_root_string'));
  assert.ok(!categories('').includes('json_root_string'));

  const violation = auditJsonValue('Alice user@canary.invalid', meta).violations[0];
  assert.deepEqual(Object.keys(violation).sort(), [
    'category',
    'column',
    'id',
    'key',
    'length',
    'table',
  ]);
  assert.ok(!JSON.stringify(violation).includes('Alice'));
});

test('R6-F 合规生成夹具通过 C1（content_type 不再触发 preserved_columns）', async () => {
  const { out } = await integration();
  const report = auditFixture({
    dbPath: path.join(out, 'subdeck.db'),
    manifestPath: path.join(out, 'manifest.json'),
    outDir: out,
    deps: DEPS,
  });
  assert.equal(report.exit_code, EXIT_OK);
  assert.deepEqual(report.violations, []);
  assert.equal((report.checks as Record<string, { ok: boolean }>).preserved_columns.ok, true);
  assert.equal((report.checks as Record<string, { ok: boolean }>).json_columns.ok, true);
});
