// V1 密文敏感扫描口径：整值 V1 只做密文分类，文本/等值规则不参与（任务 20261202101847）。
// 两条路径 scanOutputDatabase（生成自检）与 scanDatabase（兼容 API）都必须一致。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { Database } from 'node:sqlite';
import { TABLE_NAMES } from '../tools/fixture/constants.mjs';
import { buildMultiMatcher } from '../tools/fixture/multi-match.mjs';
import { encryptWithKey, generateFixtureKey } from '../tools/fixture/crypto.mjs';
import {
  addScanHits,
  classifyV1Value,
  emptyScan,
  looksLikeV1Value,
  scanCiphertexts,
  scanDatabase,
  scanFragmentHits,
  scanManifestText,
  scanTextValues,
} from '../tools/fixture/scan.mjs';
import { scanOutputDatabase } from '../tools/fixture/output-scan.mjs';
import {
  countSensitiveEquality,
  forEachEqualityValue,
} from '../tools/fixture/sensitive-equality.mjs';
import { generateFixture } from '../tools/fixture-snapshot.mjs';
import { verifyFixture } from '../tools/fixture/verify.mjs';
import { createSyntheticSource } from './helpers/fixture-source.js';

const TEXT_COUNTERS = [
  'scrypt',
  'bearer',
  'token',
  'long_hex',
  'url_outside_allowlist',
  'ip_outside_allowlist',
  'ipv6_outside_allowlist',
  'real_user_agent',
  'production_domain',
  'email',
  'phone',
  'proxy_uri_unsanitized',
  'structured_secret',
  'structured_private_name',
  'uuid',
  'comment_body',
];
const NO_MATCHERS = { exact: new Set(), matcher: buildMultiMatcher([]) };

type SyntheticSource = {
  root: string;
  source: string;
  cleanup: () => void;
};
type TestKey = ReturnType<typeof generateFixtureKey>;
type ScanCounters = { [counter: string]: number };
type ScanBothOptions = { column?: string; deniedDomains?: string[] };
type ScanBoth = { output: ScanCounters; legacy: unknown };
type ScanOutputOptions = {
  db: Database;
  key: TestKey;
  matchers: unknown;
  deniedDomains?: string[];
  onProgress: unknown;
};
type VerifyFixtureOptions = {
  sourceDb: Database;
  outputDb: Database;
  key: TestKey;
  sourceShaBefore: unknown;
  sourceShaAfter: unknown;
  profile?: boolean;
  onProgress: unknown;
};

let ctx: SyntheticSource;
let key: TestKey;
let otherKey: TestKey;
let emptyDbPath: string;

before(async () => {
  ctx = await createSyntheticSource();
  key = generateFixtureKey();
  otherKey = generateFixtureKey();
  emptyDbPath = path.join(ctx.root, 'scan-empty.db');
  fs.copyFileSync(ctx.source, emptyDbPath);
  const db = new Database(emptyDbPath);
  db.exec('PRAGMA foreign_keys = OFF');
  for (const table of TABLE_NAMES) db.prepare(`DELETE FROM "${table}"`).run();
  db.close();
});

after(() => ctx?.cleanup());

let dbSeq = 0;

function openScanDb(): Database {
  dbSeq += 1;
  const file = path.join(ctx.root, `scan-${dbSeq}.db`);
  fs.copyFileSync(emptyDbPath, file);
  return new Database(file);
}

function insertAuditValues(db: Database, values: string[], column = 'target_name') {
  const sql = `INSERT INTO audit_logs (created_at, action, ${column}) VALUES ('2026-12-02T00:00:00Z', 'fixture_scan', ?)`;
  const statement = db.prepare(sql);
  for (const value of values) statement.run(value);
}

function withScanDb<T>(
  values: string[],
  fn: (db: Database) => T,
  options: ScanBothOptions = {},
): T {
  const db = openScanDb();
  try {
    insertAuditValues(db, values, options.column);
    return fn(db);
  } finally {
    db.close();
  }
}

function scans(db: Database, { deniedDomains = [] }: { deniedDomains?: string[] } = {}): ScanBoth {
  return {
    output: scanOutputDatabase({
      db,
      key,
      matchers: NO_MATCHERS,
      deniedDomains,
    } as ScanOutputOptions).scan,
    legacy: scanDatabase(db, key, { deniedDomains } as { deniedDomains?: string[] }),
  };
}

function scanBoth(values: string[], options?: ScanBothOptions): ScanBoth {
  return withScanDb(values, (db) => scans(db, options), options);
}

function assertNoTextHits(scan: ScanCounters) {
  for (const name of TEXT_COUNTERS) assert.equal(scan[name], 0, `${name} 应为 0`);
}

function assertBothEqual(both: ScanBoth) {
  assert.deepEqual(both.output, both.legacy);
}

function manualV1(data: string) {
  const iv = crypto.randomBytes(12).toString('base64url');
  const tag = crypto.randomBytes(16).toString('base64url');
  return `v1.${iv}.${tag}.${data}`;
}

function sentinelBatch(count: number) {
  return Array.from({ length: count }, () =>
    encryptWithKey(key, `fixture-secret-${crypto.randomBytes(4).toString('hex')}`),
  );
}

test('T1/T2/T3 混合样本：V1 只做分类，文本计数 0，v1_total 精确，重复一致', () => {
  const values = [
    encryptWithKey(key, 'fixture-secret-0123abcd'),
    encryptWithKey(otherKey, 'https://evil.example.org/secret'),
    'plain fixture note',
  ];
  const first = scanBoth(values);
  assertBothEqual(first);
  assertNoTextHits(first.output);
  assert.equal(first.output.v1_total, 2);
  assert.equal(first.output.v1_undecryptable_with_fixture_key, 1);
  assert.equal(first.output.v1_decrypted_non_sentinel, 0);
  assert.equal(first.output.hits, 1);
  const second = scanBoth(values);
  const third = scanBoth(values);
  assert.deepEqual(second.output, first.output);
  assert.deepEqual(third.output, first.output);
  assert.deepEqual(second.legacy, first.legacy);
});

test('T4/T5 可解密但明文为 URL/IP：只计 v1_decrypted_non_sentinel，url/ip 为 0', () => {
  const samples = [
    encryptWithKey(key, 'https://evil.example.org/private?token=abc'),
    encryptWithKey(key, 'http://8.8.8.8/secret'),
  ];
  for (const sample of samples) {
    assert.equal(classifyV1Value(key, sample, new Map()), 'other');
    const both = scanBoth([sample]);
    assertBothEqual(both);
    assertNoTextHits(both.output);
    assert.equal(both.output.v1_total, 1);
    assert.equal(both.output.v1_decrypted_non_sentinel, 1);
    assert.equal(both.output.v1_undecryptable_with_fixture_key, 0);
    assert.equal(both.output.hits, 1);
  }
});

test('T6 批量随机 V1 密文（60×3 轮）：hits 0、v1_total 60、重复一致', () => {
  for (let round = 0; round < 3; round += 1) {
    const batch = sentinelBatch(60);
    const first = scanBoth(batch);
    assertBothEqual(first);
    assertNoTextHits(first.output);
    assert.equal(first.output.v1_total, 60);
    assert.equal(first.output.v1_undecryptable_with_fixture_key, 0);
    assert.equal(first.output.v1_decrypted_non_sentinel, 0);
    assert.equal(first.output.hits, 0);
    const again = scanBoth(batch);
    const third = scanBoth(batch);
    assert.deepEqual(again.output, first.output);
    assert.deepEqual(third.output, first.output);
  }
});

test('T7 毒样本：V1 形状含 token/长 hex/UUID/手机号/UA 仍只计不可解密', () => {
  const poisons = [
    manualV1(`sk-${'A'.repeat(16)}`),
    manualV1('a1'.repeat(20)),
    manualV1('123e4567-e89b-12d3-a456-426614174000'),
    manualV1('13800138000'),
    manualV1('ClashMetaCore'),
  ];
  for (const sample of poisons) {
    assert.equal(looksLikeV1Value(sample), true);
    assert.equal(classifyV1Value(key, sample, new Map()), 'undecryptable');
  }
  const both = scanBoth(poisons);
  assertBothEqual(both);
  assertNoTextHits(both.output);
  assert.equal(both.output.v1_total, 5);
  assert.equal(both.output.v1_undecryptable_with_fixture_key, 5);
  assert.equal(both.output.v1_decrypted_non_sentinel, 0);
  assert.equal(both.output.hits, 5);
});

test('T8 非工具生成的 V1 形状（明文 URL）：不可解密命中且不产生 url/ip 文本命中', () => {
  const encrypted = encryptWithKey(otherKey, 'https://evil.example.org/secret');
  const encoded = manualV1(Buffer.from('https://evil.example.org/x', 'utf8').toString('base64url'));
  for (const sample of [encrypted, encoded]) {
    assert.equal(looksLikeV1Value(sample), true);
    const both = scanBoth([sample]);
    assertBothEqual(both);
    assertNoTextHits(both.output);
    assert.equal(both.output.v1_total, 1);
    assert.equal(both.output.v1_undecryptable_with_fixture_key, 1);
    assert.equal(both.output.hits, 1);
  }
  const combined = scanBoth([encrypted, encoded]);
  assert.equal(combined.output.v1_total, 2);
  assert.equal(combined.output.v1_undecryptable_with_fixture_key, 2);
  assert.equal(combined.output.hits, 2);
});

test('T9 文本内嵌 v1 形状仍按文本扫描，不整体豁免', () => {
  const sample = 'note v1.aaaaaaaa.bbbbbbbb.cccccccc https://evil.example.org/x';
  assert.equal(looksLikeV1Value(sample), false);
  const both = scanBoth([sample]);
  assertBothEqual(both);
  assert.equal(both.output.url_outside_allowlist, 1);
  assert.equal(both.output.v1_total, 1);
  assert.equal(both.output.v1_undecryptable_with_fixture_key, 0);
  assert.equal(both.output.hits, 1);
});

test('T10/T13 三类密文分类：不可解密/非哨兵命中，哨兵不计；重复一致', () => {
  const values = [
    encryptWithKey(otherKey, 'https://evil.example.org/secret'),
    encryptWithKey(key, 'AlicePrivateEvidence'),
    encryptWithKey(key, 'fixture-secret-0123abcd'),
  ];
  for (let round = 0; round < 3; round += 1) {
    const both = scanBoth(values);
    assertBothEqual(both);
    assertNoTextHits(both.output);
    assert.equal(both.output.v1_total, 3);
    assert.equal(both.output.v1_undecryptable_with_fixture_key, 1);
    assert.equal(both.output.v1_decrypted_non_sentinel, 1);
    assert.equal(both.output.hits, 2);
  }
});

test('T11 scanCiphertexts 口径不变：密文分类计数与扫描路径一致', () => {
  const values = [
    encryptWithKey(otherKey, 'https://evil.example.org/secret'),
    encryptWithKey(key, 'AlicePrivateEvidence'),
    encryptWithKey(key, 'fixture-secret-0123abcd'),
  ];
  const scan = withScanDb(values, (db) => {
    const result = emptyScan();
    scanCiphertexts(db, key, result);
    return addScanHits(result);
  });
  assert.equal(scan.v1_undecryptable_with_fixture_key, 1);
  assert.equal(scan.v1_decrypted_non_sentinel, 1);
  assert.equal(scan.hits, 2);
  assert.equal(scan.v1_total, 0, 'scanCiphertexts 只做分类，v1_total 由输出扫描维护');
});

function mutateAuditRows(outputDb: Database, values: string[]) {
  const minId = (
    outputDb.prepare('SELECT MIN(rowid) AS id FROM audit_logs').get() as { id: number }
  ).id;
  const maxId = (
    outputDb.prepare('SELECT MAX(rowid) AS id FROM audit_logs').get() as { id: number }
  ).id;
  const statement = outputDb.prepare('UPDATE audit_logs SET target_name = ? WHERE rowid = ?');
  statement.run(values[0], minId);
  statement.run(values[1], maxId);
}

test('T12 完整生成自检：基线 0 命中，混入两类残留后仍失败且不泄漏原值', () => {
  const generated = generateFixture({
    source: ctx.source,
    out: path.join(ctx.root, 'verify-out'),
    quiet: true,
    logger: () => {},
  });
  assert.equal(generated.report.scan.hits, 0);
  const fixtureKey = fs.readFileSync(path.join(generated.out, 'secret.key'));
  const plainOther = 'AlicePrivateEvidence';
  const planted = [
    encryptWithKey(otherKey, 'https://evil.example.org/secret'),
    encryptWithKey(fixtureKey, plainOther),
  ];
  const outputDb = new Database(path.join(generated.out, 'subdeck.db'));
  const sourceDb = new Database(ctx.source, { readOnly: true });
  try {
    mutateAuditRows(outputDb, planted);
    for (let round = 0; round < 3; round += 1) {
      const report = verifyFixture({
        sourceDb,
        outputDb,
        key: fixtureKey,
      } as VerifyFixtureOptions);
      assert.equal(report.ok, false);
      assert.deepEqual(report.errors, ['敏感扫描命中非 0']);
      assert.equal(report.scan.v1_undecryptable_with_fixture_key, 1);
      assert.equal(report.scan.v1_decrypted_non_sentinel, 1);
      assert.equal(report.scan.hits, 2);
      assert.equal(report.scan.v1_total, generated.report.scan.v1_total + 2);
      assert.equal(report.sensitive_equality_hits, 0);
      const text = JSON.stringify(report);
      for (const value of [...planted, plainOther]) assert.ok(!text.includes(value));
    }
  } finally {
    sourceDb.close();
    outputDb.close();
  }
});

test('T14 非 V1 敏感形状仍逐项命中（两条路径一致）', () => {
  const values = [
    'https://evil.example.org/x',
    '1.2.3.4',
    'alice@example.org',
    'a1'.repeat(20),
    'Mozilla/5.0 (X11; Linux x86_64) FixtureBrowser',
    'sk-AAAAAAAAAAAAAAAA',
    '13800138000',
    'FIXTURE-DENIED.TEST',
    'note v1.aaaaaaaa.bbbbbbbb.cccccccc https://evil.example.org/x',
  ];
  const both = scanBoth(values, { deniedDomains: ['fixture-denied.test'] });
  assertBothEqual(both);
  const scan = both.output;
  assert.equal(scan.v1_total, 1);
  assert.equal(scan.v1_undecryptable_with_fixture_key, 0);
  assert.equal(scan.v1_decrypted_non_sentinel, 0);
  assert.equal(scan.url_outside_allowlist, 2);
  assert.equal(scan.ip_outside_allowlist, 1);
  assert.equal(scan.email, 1);
  assert.equal(scan.long_hex, 1);
  assert.equal(scan.real_user_agent, 1);
  assert.equal(scan.token, 1);
  assert.equal(scan.phone, 1);
  assert.equal(scan.production_domain, 1);
  assert.equal(scan.hits, 9);
  const zeros = [
    'scrypt',
    'bearer',
    'ipv6_outside_allowlist',
    'proxy_uri_unsanitized',
    'structured_secret',
    'structured_private_name',
    'uuid',
    'comment_body',
  ];
  for (const name of zeros) assert.equal(scan[name], 0, `${name} 应为 0`);
});

test('T15 scanTextValues 未被全局改动：V1 毒样本直接调用仍按文本规则命中', () => {
  const poison = manualV1(`sk-${'A'.repeat(16)}`);
  const direct = emptyScan();
  scanTextValues(poison, direct);
  addScanHits(direct);
  assert.equal(direct.token, 1);
  assert.equal(direct.v1_total, 1);
  assert.equal(direct.hits, 1);
  const cases = [
    ['https://evil.example.org/x', 'url_outside_allowlist'],
    ['1.2.3.4', 'ip_outside_allowlist'],
    ['alice@example.org', 'email'],
    ['a1'.repeat(20), 'long_hex'],
    ['Mozilla/5.0 FixtureBrowser', 'real_user_agent'],
  ];
  for (const [value, counter] of cases) {
    const scan: ScanCounters = emptyScan();
    scanTextValues(value, scan);
    assert.equal(scan[counter], 1, `${counter} 扫描口径未变`);
  }
});

test('T16 manifest/fragment 扫描口径不变（不豁免 V1 形状文本）', () => {
  const poison = manualV1(`sk-${'A'.repeat(16)}`);
  assert.equal(scanManifestText(poison).hits, 1);
  assert.equal(scanFragmentHits(poison), 1);
  const manifestSamples = [
    'https://evil.example.org/x',
    'alice@example.org',
    'Mozilla/5.0 FixtureBrowser',
  ];
  for (const value of manifestSamples) assert.ok(scanManifestText(value).hits > 0);
  for (const value of [...manifestSamples, 'a1'.repeat(20)]) {
    assert.ok(scanFragmentHits(value) > 0);
  }
  assert.equal(scanManifestText('fixture-secret-0123abcd').hits, 0);
  assert.equal(scanFragmentHits('fixture-secret-0123abcd'), 0);
});

test('T17 等值检查：非 V1 命中，整值 V1 跳过且仍做密文分类', () => {
  const token = 'AlicePrivateEvidence';
  const v1Sample = 'v1.AlicePrivateEvidence.bbbbbbbb.cccccccc';
  assert.equal(looksLikeV1Value(v1Sample), true);
  const db = openScanDb();
  try {
    insertAuditValues(db, [token], 'target_name');
    insertAuditValues(db, [v1Sample], 'username');
    const matchers = {
      exact: new Set([token]),
      matcher: buildMultiMatcher([{ text: token, boundary: true }]),
    };
    const result = scanOutputDatabase({ db, key, matchers } as ScanOutputOptions);
    assert.equal(result.sensitive_equality_hits, 1);
    assert.deepEqual(result.sensitive_equality_columns, [
      { table: 'audit_logs', column: 'target_name', count: 1 },
    ]);
    assert.equal(result.scan.v1_undecryptable_with_fixture_key, 1);
    assert.equal(result.scan.hits, 1);
  } finally {
    db.close();
  }
  const leaves: string[] = [];
  forEachEqualityValue('audit_logs', 'username', v1Sample, (leaf: string) => leaves.push(leaf));
  assert.deepEqual(leaves, [v1Sample]);
});

test('T17b 审计路径 countSensitiveEquality 不共享 V1 等值豁免（安全红线 5）', () => {
  const token = 'AlicePrivateEvidence';
  const v1Sample = 'v1.AlicePrivateEvidence.bbbbbbbb.cccccccc';
  const sourcePath = path.join(ctx.root, 'equality-source.db');
  fs.copyFileSync(emptyDbPath, sourcePath);
  const sourceDb = new Database(sourcePath);
  const outputDb = openScanDb();
  try {
    insertAuditValues(sourceDb, [token], 'target_name');
    insertAuditValues(outputDb, [token], 'target_name');
    insertAuditValues(outputDb, [v1Sample], 'username');
    const result = countSensitiveEquality(sourceDb, outputDb);
    assert.equal(result.hits, 2, '审计路径仍按原口径检查 V1 文本，不随输出扫描豁免');
    const columns = result.columns.slice().sort((a, b) => a.column.localeCompare(b.column));
    assert.deepEqual(columns, [
      { table: 'audit_logs', column: 'target_name', count: 1 },
      { table: 'audit_logs', column: 'username', count: 1 },
    ]);
  } finally {
    sourceDb.close();
    outputDb.close();
  }
});
