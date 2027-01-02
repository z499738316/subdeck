// 合成源库 → 脱敏夹具：全链 72 表矩阵、扫描、一致性与幂等（不接触真实数据）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { Database } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import { MARKERS } from './helpers/fixture-synthetic.ts';
import { createSyntheticSource } from './helpers/fixture-source.ts';
import { generateFixture } from '../tools/fixture-snapshot.ts';
import { decryptWithKey, sha1Hex, sha256Hex, stableStringify } from '../tools/fixture/crypto.ts';
import {
  MASKING_RULES_VERSION,
  SCAN_PATTERNS_VERSION,
  SENSITIVE_COLUMN_ACTIONS,
  TABLE_NAMES,
  TOOL_VERSION,
} from '../tools/fixture/constants.ts';
import {
  collectRowCounts,
  collectSchemaObjects,
  countBusinessTables,
} from '../tools/fixture/verify.ts';
import { profileVersionText } from '../tools/fixture/mask-aggregates.ts';
import { fileDigest } from '../tools/fixture/manifest.ts';

function decryptOrThrow(key: Buffer, payload: string): string {
  const plain = decryptWithKey(key, payload);
  if (plain === null) throw new Error('密文解密失败');
  return plain;
}

type SyntheticSource = {
  root: string;
  source: string;
  cleanup: () => void;
};
type GeneratedFixtureBase = ReturnType<typeof generateFixture>;
type FixtureManifest = Omit<
  GeneratedFixtureBase['manifest'],
  'masking' | 'output' | 'source' | 'scan'
> & {
  masking: {
    tables: Record<string, { rows: number }>;
    classes: Record<string, number>;
    allowed_clears: unknown;
    sensitive_equality_hits: number;
  };
  output: {
    db: { file: string; sha256: string; bytes: number; row_counts: Record<string, number> };
    secret_key: { file: string; bytes: number };
  };
  source: { file: string; sha256: string };
  scan: { patterns_version: string; hits: number; sensitive_equality_hits: number };
};
type GeneratedFixture = Omit<GeneratedFixtureBase, 'out' | 'manifest' | 'report'> & {
  out: string;
  manifest: FixtureManifest;
  report: Omit<GeneratedFixtureBase['report'], 'row_counts'> & {
    row_counts: Record<string, number>;
  };
};

const REQUIRED_CLASSES = [
  'password_hash',
  'v1_ciphertext',
  'url',
  'host',
  'ip',
  'user_agent',
  'name',
  'hash',
];

let ctx: SyntheticSource;
let generated: GeneratedFixture;
let generated2: GeneratedFixture;
const runLogs: string[] = [];
const quietLogs: string[] = [];

function openReadOnly(file: string) {
  const db = new Database(file, { readOnly: true });
  db.exec('PRAGMA query_only=ON');
  return db;
}

function rows<T = unknown>(db: Database, sql: string, ...params: SQLInputValue[]): T[] {
  return db.prepare(sql).all(...params) as T[];
}

function one<T = Record<string, string>>(db: Database, sql: string, ...params: SQLInputValue[]): T {
  return db.prepare(sql).get(...params) as T;
}

function* textValues(db: Database): Generator<{ table: string; column: string; value: string }> {
  for (const table of TABLE_NAMES) {
    const columns = rows<{ name: string }>(db, `PRAGMA table_info("${table}")`).map(
      (row) => row.name,
    );
    for (const column of columns) {
      const statement = db.prepare(`SELECT "${column}" AS v FROM "${table}"`);
      for (const row of statement.iterate()) {
        if (typeof row.v === 'string' && row.v) yield { table, column, value: row.v };
      }
    }
  }
}

function settingsMap(db: Database): Record<string, string> {
  return Object.fromEntries(
    rows<{ key: string; value: string }>(db, 'SELECT key, value FROM settings').map((row) => [
      row.key,
      row.value,
    ]),
  );
}

function decryptedSentinels(fixture: GeneratedFixture) {
  const db = openReadOnly(path.join(fixture.out, 'subdeck.db'));
  const key = fs.readFileSync(path.join(fixture.out, 'secret.key'));
  const values = [];
  try {
    for (const { value } of textValues(db)) {
      if (!/^v1\./.test(value)) continue;
      const plain = decryptWithKey(key, value);
      assert.ok(plain !== null, '夹具 v1 密文必须可用夹具 key 解密');
      values.push(plain);
    }
  } finally {
    db.close();
  }
  return values.sort();
}

function columnValues(file: string, table: string, column: string): unknown[] {
  const db = openReadOnly(file);
  try {
    return rows<{ v: unknown }>(db, `SELECT "${column}" AS v FROM "${table}"`).map((row) => row.v);
  } finally {
    db.close();
  }
}

before(async () => {
  ctx = await createSyntheticSource();
  generated = generateFixture({
    source: ctx.source,
    out: path.join(ctx.root, 'out'),
    quiet: false,
    logger: (line: string) => runLogs.push(line),
  }) as GeneratedFixture;
  generated2 = generateFixture({
    source: ctx.source,
    out: path.join(ctx.root, 'out2'),
    quiet: true,
    logger: (line: string) => quietLogs.push(line),
  }) as GeneratedFixture;
});

after(() => ctx?.cleanup());

test('AC-01 全链表结构、行数、索引触发器与源一致', () => {
  const source = openReadOnly(ctx.source);
  const output = openReadOnly(path.join(generated.out, 'subdeck.db'));
  try {
    const tables = countBusinessTables(output);
    assert.equal(tables.count, TABLE_NAMES.length);
    assert.deepEqual(tables.names, TABLE_NAMES.slice().sort());
    assert.deepEqual(collectRowCounts(output), collectRowCounts(source));
    assert.deepEqual(generated.manifest.output.db.row_counts, collectRowCounts(source));
    for (const table of TABLE_NAMES) {
      assert.equal(
        generated.report.row_counts[table],
        (source.prepare(`SELECT COUNT(*) n FROM "${table}"`).get() as { n: number }).n,
      );
    }
    assert.equal(one(output, 'PRAGMA integrity_check').integrity_check, 'ok');
    assert.equal(rows(output, 'PRAGMA foreign_key_check').length, 0);
    assert.deepEqual(collectSchemaObjects(output), collectSchemaObjects(source));
  } finally {
    source.close();
    output.close();
  }
  assert.equal(fileDigest(ctx.source).sha256, generated.manifest.source.sha256);
  assert.equal(generated.report.scan.hits, 0);
  assert.equal(generated.report.sensitive_equality_hits, 0);
});

test('AC-01/AC-02 每个矩阵敏感列均被替换、清空或重算', () => {
  const sourceDb = openReadOnly(ctx.source);
  const outputDb = openReadOnly(path.join(generated.out, 'subdeck.db'));
  try {
    for (const [table, columns] of Object.entries(SENSITIVE_COLUMN_ACTIONS)) {
      if (table === 'settings') continue;
      for (const [column, action] of Object.entries(columns)) {
        if (!action || action === '保留') continue;
        const before = rows<{ rid: number; v: string }>(
          sourceDb,
          `SELECT rowid AS rid, "${column}" AS v FROM "${table}"`,
        );
        const after = new Map(
          rows<{ rid: number; v: string }>(
            outputDb,
            `SELECT rowid AS rid, "${column}" AS v FROM "${table}"`,
          ).map((row): [number, string] => [row.rid, row.v]),
        );
        for (const row of before) {
          if (row.v === null || row.v === '') continue;
          const next = after.get(row.rid);
          if (table === 'holiday_fetch_state' && column === 'last_error_host') {
            assert.ok(next);
            assert.ok(
              [
                'cdn.jsdelivr.net',
                'fastly.jsdelivr.net',
                'raw.githubusercontent.com',
                'timor.tech',
              ].includes(next) || next.endsWith('.example.test'),
            );
            continue;
          }
          if (next === row.v && !MARKERS.some((marker) => String(row.v).includes(marker))) {
            continue;
          }
          assert.ok(next !== row.v, `${table}.${column} 未脱敏`);
        }
      }
    }
    const sourceSettings = settingsMap(sourceDb);
    const outputSettings = settingsMap(outputDb);
    assert.deepEqual(Object.keys(outputSettings).sort(), Object.keys(sourceSettings).sort());
    assert.equal(outputSettings.password_hash, '');
    assert.equal(outputSettings.admin_username, 'admin');
    for (const key of Object.keys(SENSITIVE_COLUMN_ACTIONS.settings)) {
      if (!sourceSettings[key] || ['password_hash', 'admin_username'].includes(key)) continue;
      assert.ok(outputSettings[key] !== sourceSettings[key], `settings.${key} 未脱敏`);
    }
    assert.equal(outputSettings.log_retention_days, '30');
    assert.equal(outputSettings.ai_thinking_mode, '');
    assert.match(outputSettings.family_status_page_slug, /^[a-z0-9-]{1,64}$/);
    assert.equal(outputSettings.public_base_url, 'https://subdeck.example.test');
    assert.equal(outputSettings.ai_base_url, 'https://ai.example.test');
    assert.equal(outputSettings.web_search_endpoint, 'https://search.example.test');
  } finally {
    sourceDb.close();
    outputDb.close();
  }
});

function assertSentinelSlugs(db: Database) {
  const resourceSlugs = rows<{ slug: string }>(db, 'SELECT slug FROM resources').map(
    (row) => row.slug,
  );
  const aggregateSlugs = rows<{ slug: string }>(db, 'SELECT slug FROM aggregates').map(
    (row) => row.slug,
  );
  for (const slug of [...resourceSlugs, ...aggregateSlugs]) {
    assert.match(slug, /^[a-z0-9-]{1,64}$/);
    assert.ok(!slug.includes('subdeck'));
  }
  assert.equal(new Set(resourceSlugs).size, resourceSlugs.length);
  assert.equal(new Set(aggregateSlugs).size, aggregateSlugs.length);
}

function assertResourcePayload(db: Database, key: Buffer) {
  // 旧锚点 resources.access_token（3.0 已删列）→ 新锚点 resources.source_error。
  const empty = one<{ content: string; source_error: string }>(
    db,
    'SELECT content, source_error FROM resources WHERE id = 2',
  );
  assert.equal(empty.content, '');
  // source_error 为 NOT NULL DEFAULT ''（旧锚点 access_token 是可空列，形状不同）。
  assert.equal(empty.source_error, '');
  const hashes = one<{ content_hash: string; content_bytes: number; payload_encrypted: string }>(
    db,
    'SELECT content_hash, content_bytes, payload_encrypted FROM resource_versions WHERE id = 1',
  );
  assert.match(hashes.content_hash, /^[a-f0-9]{64}$/);
  assert.equal(hashes.payload_encrypted.startsWith('v1.'), true);
  const payload = JSON.parse(decryptOrThrow(key, hashes.payload_encrypted));
  assert.equal(payload.v, 1);
  assert.equal(payload.kind, 'tvbox_json');
  assert.equal(payload.fixture, true);
  assert.equal(Buffer.byteLength(payload.content, 'utf8'), hashes.content_bytes);
  assert.equal(hashes.content_hash, sha256Hex(stableStringify(payload)));
}

function assertHashColumns(db: Database) {
  for (const [table, column, length] of [
    ['resource_versions', 'content_hash', 64],
    ['book_source_checks', 'source_hash', 64],
    ['tvbox_checks', 'target_hash', 64],
    ['tvbox_live_channels', 'target_hash', 64],
    ['subscription_checks', 'config_signature', 40],
    // 旧锚点 tvbox_cache（008 已删表）→ 新锚点 aggregate_tvbox_cache 与
    // aggregate_access_keys.key_digest（重算摘要）。
    ['aggregate_tvbox_cache', 'signature', 40],
    ['aggregate_access_keys', 'key_digest', 64],
    ['mcp_tokens', 'token_hash', 64],
    ['pat_tokens', 'token_hash', 64],
    ['auth_sessions', 'token_hash', 64],
  ]) {
    for (const row of rows<{ v: string }>(db, `SELECT "${column}" AS v FROM "${table}"`)) {
      if (row.v) assert.match(row.v, new RegExp(`^[a-f0-9]{${length}}$`));
    }
  }
}

function assertAggregateVersion(db: Database) {
  const aggVersion = one<{
    config_json: string;
    content_bytes: number;
    content_hash: string;
  }>(db, 'SELECT config_json, content_bytes, content_hash FROM aggregate_versions');
  assert.match(aggVersion.content_hash, /^[a-f0-9]{40}$/);
  const expectedText = profileVersionText(JSON.parse(aggVersion.config_json));
  assert.equal(aggVersion.content_bytes, Buffer.byteLength(expectedText, 'utf8'));
  assert.equal(aggVersion.content_hash, sha1Hex(expectedText));
}

function assertMcpToken(db: Database) {
  const token = one<{ token_hash: string; token_prefix: string }>(
    db,
    'SELECT token_hash, token_prefix FROM mcp_tokens',
  );
  assert.equal(token.token_hash, sha256Hex('fixture-token-1'));
  assert.equal(token.token_prefix, `sdk_${token.token_hash.slice(0, 8)}`);
}

function assertOutputPermissions() {
  assert.equal(generated.manifest.output.secret_key.bytes, 32);
  assert.equal(fs.statSync(path.join(generated.out, 'secret.key')).size, 32);
  assert.equal(fs.statSync(generated.out).mode & 0o777, 0o700);
  for (const name of ['subdeck.db', 'secret.key', 'manifest.json']) {
    assert.equal(fs.statSync(path.join(generated.out, name)).mode & 0o777, 0o600);
  }
}

function assertManifestStats() {
  assert.equal(
    generated.manifest.masking.tables.settings.rows,
    generated.manifest.output.db.row_counts.settings,
  );
  for (const table of TABLE_NAMES) assert.ok(generated.manifest.masking.tables[table]);
  for (const name of REQUIRED_CLASSES) {
    assert.ok(Number(generated.manifest.masking.classes[name]) > 0);
  }
}

test('AC-02 哨兵格式、唯一约束、NULL 与空串、manifest 统计', () => {
  const outputDb = openReadOnly(path.join(generated.out, 'subdeck.db'));
  const fixtureKey = fs.readFileSync(path.join(generated.out, 'secret.key'));
  try {
    assertSentinelSlugs(outputDb);
    assertResourcePayload(outputDb, fixtureKey);
    assertHashColumns(outputDb);
    assertAggregateVersion(outputDb);
    assertMcpToken(outputDb);
    assertOutputPermissions();
    assertManifestStats();
  } finally {
    outputDb.close();
  }
});

// 订阅/聚合/日志/体检段的跨表一致性断言（拆出以控制单测函数规模）。
function assertSubscriptionConsistency(db: Database, key: Buffer): void {
  const resource = one(db, 'SELECT id, slug, name FROM resources WHERE id = 1');
  const aggregate = one(db, 'SELECT id, slug, name, config FROM aggregates WHERE id = 1');
  const hidden = one(db, 'SELECT id, config FROM aggregates WHERE id = 2');
  const hiddenKey = one(
    db,
    'SELECT key_cipher FROM aggregate_access_keys WHERE aggregate_id = 2 AND enabled = 1',
  );
  const subscription = one(db, 'SELECT name FROM subscription_states');
  const secret = one(db, 'SELECT name, secret_encrypted FROM subscription_access_tokens');
  assert.equal(secret.name, subscription.name);
  assert.ok(hiddenKey);
  assert.ok(hiddenKey.key_cipher);
  const hiddenPlain = decryptWithKey(key, hiddenKey.key_cipher);
  assert.ok(hiddenPlain && hiddenPlain.length > 0);
  const secretPlain = decryptWithKey(key, secret.secret_encrypted);
  assert.ok(secretPlain && secretPlain.length > 0);
  const hiddenConfig = JSON.parse(hidden.config);
  assert.equal(hiddenConfig.subscriptions[0], subscription.name);
  const profile = JSON.parse(aggregate.config);
  assert.equal(profile.subscriptions[0].name, subscription.name);
  assert.equal(profile.rules[0].name, resource.name);
  assert.equal(profile.groups[0].name, profile.final);
  const access = one(db, 'SELECT target_name, slug, path FROM access_logs');
  assert.equal(access.slug, aggregate.slug);
  assert.equal(access.target_name, aggregate.name);
  assert.equal(access.path, `/sub/${resource.slug}`);
  const delivery = one(db, 'SELECT object_name, channel_name FROM notification_deliveries');
  assert.equal(delivery.object_name, resource.name);
  assert.equal(delivery.channel_name, one(db, 'SELECT name FROM notification_channels').name);
}

function assertCheckRunConsistency(db: Database): void {
  const bookCheck = one(db, 'SELECT run_id, source_group FROM book_source_checks');
  const bookRun = one(db, 'SELECT run_id, scope_names FROM book_source_check_runs');
  assert.equal(bookCheck.run_id, bookRun.run_id);
  assert.equal(JSON.parse(bookRun.scope_names)[0], bookCheck.source_group);
  const tvCheck = one(
    db,
    'SELECT resource_name, run_id, target_hash, target_name FROM tvbox_checks',
  );
  const tvRun = one(db, 'SELECT run_id, scope_names FROM tvbox_check_runs');
  const live = one(db, 'SELECT run_id, target_hash FROM tvbox_live_channels');
  const resource = one(db, 'SELECT name FROM resources WHERE id = 1');
  assert.equal(tvCheck.resource_name, resource.name);
  assert.equal(tvCheck.run_id, tvRun.run_id);
  assert.equal(tvCheck.run_id, live.run_id);
  assert.equal(tvCheck.target_hash, live.target_hash);
  assert.equal(JSON.parse(tvRun.scope_names)[0], resource.name);
}

// 旧锚点 tvbox_cache（008 已删表）/ family_services（001 不进入 3.0）→
// 新锚点 aggregate_tvbox_cache 与 aggregate_access_keys 密文。
function assertCacheAndAccessKeyConsistency(db: Database, key: Buffer): void {
  const cache = JSON.parse(one(db, 'SELECT content FROM aggregate_tvbox_cache').content);
  assert.equal(cache.lives[0].name, 'Fixture-' + cache.lives[0].name.slice(-8));
  const accessKey = one(db, 'SELECT name, key_cipher FROM aggregate_access_keys WHERE id = 1');
  assert.match(accessKey.name, /^Fixture-/);
  assert.equal(decryptOrThrow(key, accessKey.key_cipher).startsWith('fixture-secret-'), true);
  const channel = one(db, 'SELECT type, config_encrypted FROM notification_channels');
  const channelConfig = JSON.parse(decryptOrThrow(key, channel.config_encrypted));
  assert.equal(channelConfig.type, 'webhook');
  assert.ok(new URL(channelConfig.url).hostname.endsWith('.example.test'));
}

function assertMcpConsistency(db: Database): void {
  const mcp = one(db, 'SELECT slug FROM mcp_aggregation_servers');
  const tool = one(db, 'SELECT tool_name FROM mcp_profile_tools');
  assert.match(tool.tool_name, /^tool-[0-9a-f]{10}$/);
  const scope = JSON.parse(one(db, 'SELECT tool_scope FROM mcp_tokens').tool_scope);
  assert.equal(scope[0], `${mcp.slug}__${tool.tool_name}`);
}

test('AC-02 跨表一致性与夹具 key 可解', () => {
  const outputDb = openReadOnly(path.join(generated.out, 'subdeck.db'));
  const key = fs.readFileSync(path.join(generated.out, 'secret.key'));
  try {
    assertSubscriptionConsistency(outputDb, key);
    assertCheckRunConsistency(outputDb);
    assertCacheAndAccessKeyConsistency(outputDb, key);
    assertMcpConsistency(outputDb);
  } finally {
    outputDb.close();
  }
});

test('AC-04 输出/日志/manifest 无敏感残留', () => {
  const outputDb = openReadOnly(path.join(generated.out, 'subdeck.db'));
  try {
    const allText = [...textValues(outputDb)].map((item) => item.value).join('\n');
    for (const marker of MARKERS) assert.ok(!allText.includes(marker), `输出仍包含哨兵 ${marker}`);
    const manifestText = fs.readFileSync(path.join(generated.out, 'manifest.json'), 'utf8');
    for (const marker of MARKERS) assert.ok(!manifestText.includes(marker));
    assert.ok(!manifestText.includes(generated.out));
    assert.ok(
      !manifestText.includes(fs.readFileSync(path.join(generated.out, 'secret.key'), 'utf8')),
    );
    const logText = runLogs.join('\n');
    for (const marker of MARKERS) assert.ok(!logText.includes(marker));
    assert.ok(!logText.includes('http'));
    assert.equal(runLogs.filter((line) => line.startsWith('table ')).length, TABLE_NAMES.length);
    const lastLog = runLogs.at(-1);
    assert.ok(lastLog);
    assert.match(lastLog, /scan_hits=0/);
    assert.equal(quietLogs.length, 1, 'quiet 模式只输出汇总行');
    assert.match(
      quietLogs[0],
      new RegExp(`tables=${TABLE_NAMES.length} scan_hits=0 equality_hits=0`),
    );
    const scan = generated.report.scan;
    assert.equal(scan.scrypt, 0);
    assert.equal(scan.v1_undecryptable_with_fixture_key, 0);
    assert.equal(scan.v1_decrypted_non_sentinel, 0);
    assert.equal(scan.bearer, 0);
    assert.equal(scan.token, 0);
    assert.equal(scan.url_outside_allowlist, 0);
    assert.equal(scan.ip_outside_allowlist, 0);
    assert.equal(scan.real_user_agent, 0);
    assert.equal(scan.production_domain, 0);
    assert.equal(scan.email, 0);
    assert.equal(scan.phone, 0);
    assert.equal(scan.uuid, 0);
    assert.equal(scan.comment_body, 0);
    assert.ok(scan.v1_total > 0);
    assert.equal(generated.manifest.tool.version, TOOL_VERSION);
    assert.equal(generated.manifest.tool.masking_rules_version, MASKING_RULES_VERSION);
    assert.equal(generated.manifest.scan.patterns_version, SCAN_PATTERNS_VERSION);
    assert.equal(generated.manifest.scan.sensitive_equality_hits, 0);
    assert.equal(generated.manifest.masking.sensitive_equality_hits, 0);
    assert.ok(generated.manifest.notes.some((note) => note.includes('GCM')));
  } finally {
    outputDb.close();
  }
});

test('AC-07 同源两次生成逻辑一致', () => {
  assert.deepEqual(generated2.manifest.masking, generated.manifest.masking);
  assert.deepEqual(generated2.manifest.scan, generated.manifest.scan);
  assert.deepEqual(
    generated2.manifest.output.db.row_counts,
    generated.manifest.output.db.row_counts,
  );
  assert.deepEqual(decryptedSentinels(generated), decryptedSentinels(generated2));
  for (const [table, columns] of [
    ['resources', ['slug', 'name']],
    ['aggregates', ['slug', 'name', 'config']],
    ['resource_versions', ['content_hash']],
    ['aggregate_versions', ['content_hash', 'content_bytes', 'config_json']],
    ['mcp_tokens', ['token_hash', 'token_prefix', 'tool_scope']],
    ['tvbox_checks', ['run_id', 'target_hash']],
    ['tvbox_live_channels', ['run_id', 'target_hash']],
    ['book_source_checks', ['run_id', 'source_hash']],
    ['access_logs', ['slug', 'path', 'target_name']],
  ] as Array<[string, string[]]>) {
    for (const column of columns) {
      assert.deepEqual(
        columnValues(path.join(generated.out, 'subdeck.db'), table, column),
        columnValues(path.join(generated2.out, 'subdeck.db'), table, column),
        `${table}.${column} 两次生成不一致`,
      );
    }
  }
  assert.ok(generated.manifest.notes.some((note) => note.includes('GCM')));
});
