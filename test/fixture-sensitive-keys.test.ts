// N2/N3/N4 返工：敏感键归一化、未知键 fail-closed、ai_endpoints 白名单、等值计数落 manifest。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { Database } from 'node:sqlite';
import { createSyntheticSource } from './helpers/fixture-source.ts';
import { FixtureError, generateFixture } from '../tools/fixture-snapshot.ts';
import { sanitizeJsonValue } from '../tools/fixture/json-sanitize.ts';
import { isSensitiveKey, normalizeKey } from '../tools/fixture/key-policy.ts';
import { addScanHits, emptyScan, scanTextValues } from '../tools/fixture/scan.ts';
import { countSensitiveEquality } from '../tools/fixture/sensitive-equality.ts';

type SyntheticSource = ReturnType<typeof createSyntheticSource>;
type FakeCtx = {
  classes: Record<string, number>;
  bumpClass(name: string, count?: number): void;
  notes: string[];
  note(table: string, message: string): void;
  allowedClears: Record<string, number>;
  allowedClear(key: string): void;
};

let ctx: SyntheticSource;

before(async () => {
  ctx = await createSyntheticSource();
});

after(() => ctx?.cleanup());

function fakeCtx(): FakeCtx {
  return {
    classes: {},
    bumpClass(name, count = 1) {
      this.classes[name] = (this.classes[name] || 0) + count;
    },
    notes: [],
    note(table, message) {
      this.notes.push(`${table}:${message}`);
    },
    allowedClears: {},
    allowedClear(key) {
      this.allowedClears[key] = (this.allowedClears[key] || 0) + 1;
    },
  };
}

function copySource(name: string) {
  const target = path.join(ctx.root, `${name}.db`);
  fs.copyFileSync(ctx.source, target);
  fs.chmodSync(target, 0o600);
  return target;
}

function open(dbPath: string, options: { readOnly?: boolean } = {}) {
  return new Database(dbPath, options);
}

test('N3 键名归一化覆盖 src/modules/b3b/resources/versions/redact.ts 敏感键集合并含常见变体', () => {
  const source = fs.readFileSync(
    path.resolve(
      path.dirname(new URL(import.meta.url).pathname),
      '..',
      'src',
      'modules',
      'b3b',
      'resources',
      'versions',
      'redact.ts',
    ),
    'utf8',
  );
  const block = source.slice(
    source.indexOf('const SENSITIVE_JSON_KEYS'),
    source.indexOf('function normalizeKey'),
  );
  const jsonKeys = [...block.matchAll(/^\s*'([^']+)',$/gm)].map((match) => match[1]);
  const urlArray = block.match(/const SENSITIVE_URL_PARAMS[\s\S]*?\[([\s\S]*?)\]/);
  assert.ok(urlArray, '未解析到 SENSITIVE_URL_PARAMS');
  const urlKeys = [...urlArray[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
  const keys = [...jsonKeys, ...urlKeys];
  assert.ok(keys.length >= 30, '未解析到 src/modules/b3b/resources/versions/redact.ts 敏感键集合');
  for (const key of keys) assert.equal(isSensitiveKey(key), true, `未覆盖键：${key}`);
  for (const key of [
    'x-api-key',
    'api-key',
    'accessKey',
    'access-key',
    'key',
    'auth',
    'authorization',
    'session',
    'header-value',
    'x-auth-token',
    'clientSecret',
    'pass',
  ]) {
    assert.equal(isSensitiveKey(key), true, key);
  }
  assert.equal(isSensitiveKey('type'), false);
  assert.equal(normalizeKey(' X_API-Key '), 'xapikey');
});

test('N3 JSON 敏感键短值全部映射，未知键 fail-closed，合法枚举/数值保留', () => {
  const local = fakeCtx();
  const input = {
    'x-api-key': 'AbCdEf123456',
    apiKey: 'ShortKey1234',
    'access-key': 'Access123456',
    key: 'PlainKey1234',
    auth: 'user:pass',
    authorization: 'Bearer abcdefghijkl',
    session: 'sess12345678',
    headers: { 'X-Auth': 'HeaderValue1234' },
    token: 'tok1234567890',
    unknown_field: 'PrivateUnknown123',
    mode: 'rule',
    status: 'active',
    count: 3,
    enabled: true,
    scene: 'chat',
  };
  const output = sanitizeJsonValue(input, 'n3:json', local);
  const text = JSON.stringify(output);
  for (const marker of [
    'AbCdEf123456',
    'ShortKey1234',
    'Access123456',
    'PlainKey1234',
    'user:pass',
    'Bearer abcdefghijkl',
    'sess12345678',
    'HeaderValue1234',
    'tok1234567890',
    'PrivateUnknown123',
  ]) {
    assert.ok(!text.includes(marker), marker);
  }
  assert.match(output.unknown_field, /^Fixture-/);
  assert.equal(output.mode, 'rule');
  assert.equal(output.status, 'active');
  assert.equal(output.count, 3);
  assert.equal(output.enabled, true);
  assert.equal(output.scene, 'chat');
  assert.ok(local.classes.json_unknown_key >= 1);
  assert.ok(local.allowedClears['json.unknown_key'] >= 1);
});

test('N3 扫描器识别 x-api-key/accessKey/裸 key/auth/session 的 12 位短 token', () => {
  const sample = [
    'x-api-key: AbCdEf123456',
    'accessKey: GhIjKl654321',
    'key: MnOpQr123456',
    'auth: StUvWx789012',
    'session: YzAbCd345678',
    'header-value: Bearer QwErTyUiOp12',
  ].join('\n');
  const scan = emptyScan();
  scanTextValues(sample, scan, {});
  addScanHits(scan);
  assert.ok(scan.structured_secret >= 6, '短 token/敏感键未命中');
  assert.ok(scan.hits > 0);
});

test('N3 源敏感短 token 出现在保留列时，等值检查命中且报告不含原值', () => {
  const source = copySource('n3-equality-source');
  const sourceDb = open(source);
  const token = 'AbCdEf123456';
  sourceDb
    .prepare('UPDATE resources SET ai_type_config = ? WHERE id = 1')
    .run(JSON.stringify({ 'x-api-key': token }));
  sourceDb.close();
  const validOut = path.join(ctx.root, 'n3-equality-valid');
  generateFixture({ source: ctx.source, out: validOut, quiet: true, logger: () => {} });
  const sourceRead = open(source, { readOnly: true });
  const output = open(path.join(validOut, 'subdeck.db'));
  try {
    output.prepare('UPDATE resources SET behavior = ? WHERE id = 1').run(token);
    const equality = countSensitiveEquality(sourceRead, output);
    assert.ok(equality.hits >= 1, '短 token 残留未命中');
    const hit = equality.columns.find(
      (entry) => entry.table === 'resources' && entry.column === 'behavior',
    );
    assert.ok(hit, '未定位残留列');
    assert.ok(!JSON.stringify(equality).includes(token));
  } finally {
    output.close();
    sourceRead.close();
  }
});

function insertEndpointRows(source: string) {
  const db = open(source);
  const now = '2026-11-01T00:00:00.000Z';
  const endpoints = [
    {
      type: 'openai',
      path: '/tenant-private/v1/messages',
      method: 'post',
      headers: { authorization: 'Bearer REAL_ENDPOINT_TOKEN' },
      key: 'REAL_ENDPOINT_KEY',
    },
    { type: 'invalid type 中文', path: '/x/private', method: 'patch' },
    { path: '/missing-type' },
    'not-an-object',
  ];
  db.prepare(
    'INSERT INTO resources (slug, name, kind, content, ai_endpoints, ai_type_config, ai_limits, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    'n2-endpoint',
    'fixture-n2-endpoint',
    'ai_model',
    '',
    JSON.stringify(endpoints),
    '{}',
    '{}',
    now,
    now,
  );
  db.prepare(
    'INSERT INTO resources (slug, name, kind, content, ai_endpoints, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run('n2-not-array', 'fixture-n2-not-array', 'ai_model', '', '{"not":"array"}', now, now);
  db.close();
}

test('N2 ai_endpoints 仅保留 type/path/method，额外字段/非法项丢弃并计数', () => {
  const source = copySource('n2-endpoints-source');
  insertEndpointRows(source);
  const out = path.join(ctx.root, 'n2-endpoints-out');
  const generated = generateFixture({ source, out, quiet: true, logger: () => {} });
  assert.equal(generated.report.scan.hits, 0);
  assert.equal(generated.report.sensitive_equality_hits, 0);
  assert.ok(generated.manifest.masking.allowed_clears['resources.ai_endpoints'] >= 1);
  assert.ok(
    (generated.manifest.masking.classes as Record<string, number>).endpoint_extra_field >= 2,
  );
  assert.ok((generated.manifest.masking.classes as Record<string, number>).endpoint_dropped >= 2);
  assert.match(
    (generated.manifest.masking.tables as Record<string, { notes: string[] }>).resources.notes.join(
      '\n',
    ),
    /ai_endpoints/,
  );
  const output = open(path.join(out, 'subdeck.db'), { readOnly: true });
  try {
    const rows = output
      .prepare('SELECT ai_endpoints FROM resources WHERE id IN (3, 4) ORDER BY id')
      .all() as Array<{ ai_endpoints: string }>;
    assert.equal(rows[1].ai_endpoints, '[]');
    const parsed = JSON.parse(rows[0].ai_endpoints);
    assert.equal(parsed.length, 2, '非法 endpoint 应被丢弃');
    for (const endpoint of parsed) {
      assert.deepEqual(Object.keys(endpoint).sort(), ['method', 'path', 'type']);
      assert.match(endpoint.method, /^[A-Z]+$/);
    }
    const text = JSON.stringify(parsed);
    for (const marker of [
      'REAL_ENDPOINT_TOKEN',
      'REAL_ENDPOINT_KEY',
      'tenant-private',
      'invalid type',
    ]) {
      assert.ok(!text.includes(marker), marker);
    }
  } finally {
    output.close();
  }
});

test('N4 manifest 双位置记录 sensitive_equality_hits，quiet 摘要含 equality_hits', () => {
  const out = path.join(ctx.root, 'n4-manifest-out');
  const logs: string[] = [];
  const generated = generateFixture({
    source: ctx.source,
    out,
    quiet: true,
    logger: (line: string) => logs.push(line),
  });
  assert.equal(generated.manifest.scan.sensitive_equality_hits, 0);
  assert.equal(generated.manifest.masking.sensitive_equality_hits, 0);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /scan_hits=0 equality_hits=0/);
  const manifestText = fs.readFileSync(path.join(out, 'manifest.json'), 'utf8');
  assert.ok(manifestText.includes('"sensitive_equality_hits": 0'));
});

test('N4 源敏感值残留非 0 时生成失败（退出 3）且不写 manifest', () => {
  const source = copySource('n4-leak-source');
  const db = open(source);
  // 旧锚点 REAL_ACCESS_TOKEN（resources.access_token 已删）→
  // 用源敏感列真实值 aggregates.access_token 注入保留列。
  db.prepare("UPDATE resources SET behavior = 'REAL_HIDDEN_AGG_TOKEN' WHERE id = 1").run();
  db.close();
  const out = path.join(ctx.root, 'n4-leak-out');
  assert.throws(
    () => generateFixture({ source, out, quiet: true, logger: () => {} }),
    (err) =>
      err instanceof FixtureError &&
      err.exitCode === 3 &&
      /源敏感值残留命中非 0/.test(err.message) &&
      !err.message.includes('REAL_HIDDEN_AGG_TOKEN'),
  );
  assert.equal(fs.existsSync(out), false);
});
