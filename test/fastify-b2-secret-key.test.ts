import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { Database } from 'node:sqlite';
import { initDb } from '../src/platform/db.js';
import { fileURLToPath } from 'node:url';
import {
  CIPHERTEXT_COLUMNS,
  SETTINGS_CIPHERTEXT_KEYS,
  encryptCiphertext,
  generateSecretKey,
  sha256File,
} from '../src/platform/crypto.js';
import { MIGRATION_COUNT } from './helpers/structure-baseline.ts';

/*
 * B2-AC-04：每个密文位置的 fail-fast（缺失/长度/不匹配）、错误脱敏、
 * 恢复指引、空库不生成 key、显式生成 0600。全部临时 DATA_DIR。
 */
const NOW = '2026-01-02T03:04:05.000Z';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATE_CLI = path.join(REPO_ROOT, 'dist', 'scripts', 'db-migrate.js');

type Db = ReturnType<typeof initDb>['db'];
type CiphertextLocation = { table: string; column: string };
type KeyError = { code?: string; message: string; table?: string; column?: string };

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-b2-key-'));
}

function cleanup(...dirs: string[]) {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
}

function seedParents(db: Db) {
  db.prepare(
    'INSERT OR IGNORE INTO resources (id, slug, name, kind, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?)',
  ).run('fixture-resource', 'Fixture Resource', 'rules', NOW, NOW);
}

function seedAggregateParent(db: Db) {
  db.prepare(
    "INSERT OR IGNORE INTO aggregates (id, slug, name, collection, created_at, updated_at) VALUES (1, ?, ?, '', ?, ?)",
  ).run('fixture-key-aggregate', 'Fixture Key Aggregate', NOW, NOW);
}

function seedAggregateKeyLocation(db: Db, value: string) {
  seedAggregateParent(db);
  db.prepare(
    'INSERT INTO aggregate_access_keys (id, aggregate_id, name, key_cipher, key_digest, created_at, updated_at) VALUES (1, 1, ?, ?, ?, ?, ?)',
  ).run('Fixture Key', value, 'fixture-digest', NOW, NOW);
}

function seedHostPluginConfig(db: Db, value: string) {
  db.prepare(
    "INSERT INTO host_plugins (id, name, version, type, description, enabled, auto_update, auto_restart, config_reload, data_version, manifest_json, source_kind, installed_at, updated_at, last_status, revision) VALUES ('fixture-plugin', 'Fixture Plugin', '1.0.0', 'utility', '', 0, 0, 0, 'restart', 1, '{}', 'upload', ?, ?, 'stopped', 1)",
  ).run(NOW, NOW);
  db.prepare(
    'INSERT INTO host_plugin_configs (plugin_id, config_cipher, updated_at) VALUES (?, ?, ?)',
  ).run('fixture-plugin', value, NOW);
}

function seedServiceMonitorLocation(db: Db, column: string, value: string) {
  db.prepare(
    'INSERT OR IGNORE INTO service_monitors (id, name, name_key, type, target_cipher, target_summary_cipher, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?, ?, ?)',
  ).run('Fixture Monitor', 'fixture-monitor', 'http', '', '', NOW, NOW);
  db.prepare(`UPDATE service_monitors SET "${column}" = ? WHERE id = 1`).run(value);
}

function seedLocation(db: Db, table: string, column: string, value: string) {
  switch (`${table}.${column}`) {
    case 'resource_versions.payload_encrypted':
      seedParents(db);
      db.prepare(
        'INSERT INTO resource_versions (id, resource_id, version_no, created_at, source, content_hash, payload_encrypted) VALUES (1, 1, 1, ?, ?, ?, ?)',
      ).run(NOW, 'manual', 'fixture-hash', value);
      break;
    case 'ai_upstream_keys.key_cipher':
      seedParents(db);
      db.prepare(
        'INSERT INTO ai_upstream_keys (id, resource_id, name, key_cipher, created_at) VALUES (1, 1, ?, ?, ?)',
      ).run('Fixture Key', value, NOW);
      break;
    case 'aggregate_access_keys.key_cipher':
      seedAggregateKeyLocation(db, value);
      break;
    case 'subscription_access_tokens.secret_encrypted':
      db.prepare(
        'INSERT INTO subscription_access_tokens (name, secret_encrypted, updated_at) VALUES (?, ?, ?)',
      ).run('Fixture Sub', value, NOW);
      break;
    case 'notification_channels.config_encrypted':
      db.prepare(
        'INSERT INTO notification_channels (id, name, type, config_encrypted, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?)',
      ).run('Fixture Channel', 'webhook', value, NOW, NOW);
      break;
    case 'mcp_servers.config_cipher':
      db.prepare(
        'INSERT INTO mcp_servers (id, name, slug, transport, config_cipher, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?, ?)',
      ).run('Fixture MCP', 'fixture-mcp', 'stdio', value, NOW, NOW);
      break;
    case 'mcp_aggregation_servers.config_cipher':
      db.prepare(
        'INSERT INTO mcp_aggregations (id, name, slug, created_at, updated_at) VALUES (1, ?, ?, ?, ?)',
      ).run('Fixture Aggregation', 'fixture-mcp-aggregation', NOW, NOW);
      db.prepare(
        'INSERT INTO mcp_aggregation_servers (id, aggregation_id, name, slug, transport, config_cipher, created_at, updated_at) VALUES (1, 1, ?, ?, ?, ?, ?, ?)',
      ).run('Fixture Member', 'fixture-member', 'stdio', value, NOW, NOW);
      break;
    case 'hosts.token_cipher':
      db.prepare(
        'INSERT INTO hosts (id, name, name_key, token_cipher, token_hash, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?, ?)',
      ).run('Fixture Host', 'fixture-host', value, 'fixture-token-hash', NOW, NOW);
      break;
    case 'host_plugin_configs.config_cipher':
      seedHostPluginConfig(db, value);
      break;
    case 'service_monitors.target_cipher':
    case 'service_monitors.target_summary_cipher':
      seedServiceMonitorLocation(db, column, value);
      break;
    default:
      if (table === 'settings' && SETTINGS_CIPHERTEXT_KEYS.includes(column)) {
        db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(column, value);
        return;
      }
      throw new Error(`unknown location ${table}.${column}`);
  }
}

function buildDbWithLocations(locations: CiphertextLocation[], key: Buffer) {
  const dataDir = makeTempDir();
  const { db } = initDb({ dataDir });
  try {
    for (const location of locations) {
      const value = encryptCiphertext(key, 'fixture-plaintext-sentinel');
      seedLocation(db, location.table, location.column, value);
    }
  } finally {
    db.close();
  }
  return dataDir;
}

function writeKey(dataDir: string, key: Buffer) {
  const keyPath = path.join(dataDir, 'secret.key');
  fs.writeFileSync(keyPath, key, { mode: 0o600 });
  fs.chmodSync(keyPath, 0o600);
  return keyPath;
}

function expectKeyError(
  dataDir: string,
  code: string,
  expected: CiphertextLocation,
  { keyFilePresent = false }: { keyFilePresent?: boolean } = {},
) {
  const dbPath = path.join(dataDir, 'subdeck.db');
  const before = sha256File(dbPath);
  assert.throws(
    () => initDb({ dataDir }),
    (error: KeyError) => {
      assert.equal(error.code, code);
      if (expected?.table) assert.equal(error.table, expected.table);
      if (expected?.column) assert.equal(error.column, expected.column);
      assert.match(error.message, /从与数据库成对的备份恢复 secret\.key，不要生成新 key/);
      assert.equal(error.message.includes(dataDir), false);
      assert.equal(error.message.includes('fixture-plaintext-sentinel'), false);
      assert.equal(error.message.includes('v1.'), false);
      return true;
    },
  );
  assert.equal(sha256File(dbPath), before);
  assert.equal(fs.existsSync(path.join(dataDir, 'secret.key')), keyFilePresent);
}

const ALL_LOCATIONS = [
  ...CIPHERTEXT_COLUMNS,
  ...SETTINGS_CIPHERTEXT_KEYS.map((key) => ({ table: 'settings', column: key })),
];

test('空库无密文：无 key 初始化成功且不生成 key', () => {
  const dataDir = makeTempDir();
  try {
    const result = initDb({ dataDir });
    try {
      assert.equal(result.applied.length, MIGRATION_COUNT);
      assert.equal(result.skipped.length, 0);
    } finally {
      result.db.close();
    }
    assert.equal(fs.existsSync(path.join(dataDir, 'secret.key')), false);
  } finally {
    cleanup(dataDir);
  }
});

test('空密文列与明文 settings：不把整列 settings 当密文', () => {
  const dataDir = makeTempDir();
  const { db } = initDb({ dataDir });
  try {
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('theme', 'dark');
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('ai_api_key', '');
    db.prepare(
      'INSERT INTO notification_channels (id, name, type, config_encrypted, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?)',
    ).run('Fixture Channel', 'webhook', '', NOW, NOW);
  } finally {
    db.close();
  }
  try {
    const result = initDb({ dataDir });
    result.db.close();
    assert.equal(fs.existsSync(path.join(dataDir, 'secret.key')), false);
  } finally {
    cleanup(dataDir);
  }
});

test('全部密文位置 + 正确 key：初始化成功（baseline 幂等跳过）', () => {
  const key = crypto.randomBytes(32);
  const dataDir = buildDbWithLocations(ALL_LOCATIONS, key);
  try {
    writeKey(dataDir, key);
    const result = initDb({ dataDir });
    try {
      assert.equal(result.applied.length, 0);
      assert.equal(result.skipped.length, MIGRATION_COUNT);
    } finally {
      result.db.close();
    }
  } finally {
    cleanup(dataDir);
  }
});

test('每个密文位置：缺 key → SECRET_KEY_MISSING，错误只给表/列', () => {
  for (const location of ALL_LOCATIONS) {
    const dataDir = buildDbWithLocations([location], crypto.randomBytes(32));
    try {
      expectKeyError(dataDir, 'SECRET_KEY_MISSING', location);
    } finally {
      cleanup(dataDir);
    }
  }
});

test('每个密文位置：key 长度非 32 → SECRET_KEY_INVALID', () => {
  for (const location of ALL_LOCATIONS) {
    const dataDir = buildDbWithLocations([location], crypto.randomBytes(32));
    try {
      writeKey(dataDir, Buffer.alloc(31, 3));
      expectKeyError(dataDir, 'SECRET_KEY_INVALID', location, { keyFilePresent: true });
    } finally {
      cleanup(dataDir);
    }
  }
});

test('每个密文位置：错误 key → SECRET_KEY_MISMATCH', () => {
  for (const location of ALL_LOCATIONS) {
    const dataDir = buildDbWithLocations([location], crypto.randomBytes(32));
    try {
      writeKey(dataDir, crypto.randomBytes(32));
      expectKeyError(dataDir, 'SECRET_KEY_MISMATCH', location, { keyFilePresent: true });
    } finally {
      cleanup(dataDir);
    }
  }
});

test('显式生成 key：0600、幂等、异常长度拒绝覆盖', () => {
  const dataDir = makeTempDir();
  try {
    const keyPath = path.join(dataDir, 'secret.key');
    const first = generateSecretKey(keyPath);
    assert.equal(first.length, 32);
    assert.equal(fs.statSync(keyPath).mode & 0o777, 0o600);
    const second = generateSecretKey(keyPath);
    assert.deepEqual(second, first);
    fs.writeFileSync(keyPath, Buffer.alloc(20, 9));
    assert.throws(
      () => generateSecretKey(keyPath),
      (error: { code?: string }) => error.code === 'SECRET_KEY_INVALID',
    );
    assert.equal(fs.readFileSync(keyPath).length, 20);
  } finally {
    cleanup(dataDir);
  }
});

test('密文可解密但不是本库 key：初始化不监听端口、不修改库', () => {
  const key = crypto.randomBytes(32);
  const dataDir = buildDbWithLocations([{ table: 'hosts', column: 'token_cipher' }], key);
  const dbPath = path.join(dataDir, 'subdeck.db');
  const before = sha256File(dbPath);
  try {
    writeKey(dataDir, crypto.randomBytes(32));
    assert.throws(
      () => initDb({ dataDir }),
      (error: { code?: string }) => error.code === 'SECRET_KEY_MISMATCH',
    );
    assert.equal(sha256File(dbPath), before);
    assert.equal(fs.existsSync(`${dbPath}-wal`), false);
    assert.equal(fs.existsSync(`${dbPath}-shm`), false);
  } finally {
    cleanup(dataDir);
  }
});

test('密钥 fail-fast 先于 WAL：DELETE 库错 key 后库头不变且无 sidecar', () => {
  const key = crypto.randomBytes(32);
  const dataDir = buildDbWithLocations([{ table: 'hosts', column: 'token_cipher' }], key);
  const dbPath = path.join(dataDir, 'subdeck.db');
  try {
    const raw = new Database(dbPath);
    try {
      raw.prepare('PRAGMA journal_mode = DELETE').get();
    } finally {
      raw.close();
    }
    const before = sha256File(dbPath);
    writeKey(dataDir, crypto.randomBytes(32));
    assert.throws(
      () => initDb({ dataDir }),
      (error: { code?: string }) => error.code === 'SECRET_KEY_MISMATCH',
    );
    assert.equal(sha256File(dbPath), before);
    assert.equal(fs.existsSync(`${dbPath}-wal`), false);
    assert.equal(fs.existsSync(`${dbPath}-shm`), false);
    const bytes = fs.readFileSync(dbPath);
    assert.equal(bytes[18], 1);
    assert.equal(bytes[19], 1);
  } finally {
    cleanup(dataDir);
  }
});

test('夹具：密文与 key 配对（平台加密路径与 2.10.2 格式一致）', () => {
  const key = crypto.randomBytes(32);
  const dataDir = buildDbWithLocations([{ table: 'hosts', column: 'token_cipher' }], key);
  try {
    const cipher = withDb(dataDir, (db) => {
      const row = db.prepare('SELECT token_cipher FROM hosts WHERE id = 1').get();
      if (row === undefined) throw new Error('hosts 缺少 token_cipher 行');
      return row.token_cipher;
    }) as string;
    assert.match(cipher, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    writeKey(dataDir, key);
    const result = initDb({ dataDir });
    result.db.close();
  } finally {
    cleanup(dataDir);
  }
});

function withDb<T>(dataDir: string, fn: (db: Database) => T): T {
  const db = new Database(path.join(dataDir, 'subdeck.db'), { readOnly: true });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

test('CLI：有密文缺 key 退出 1，错误只含表/列与恢复指引', () => {
  const dataDir = buildDbWithLocations(
    [{ table: 'hosts', column: 'token_cipher' }],
    crypto.randomBytes(32),
  );
  try {
    const result = spawnSync(process.execPath, [MIGRATE_CLI, 'apply', '--data-dir', dataDir], {
      encoding: 'utf8',
      cwd: REPO_ROOT,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /hosts/);
    assert.match(result.stderr, /token_cipher/);
    assert.match(result.stderr, /不要生成新 key/);
    assert.equal(result.stderr.includes(dataDir), false);
    writeKey(dataDir, crypto.randomBytes(32));
    const mismatch = spawnSync(process.execPath, [MIGRATE_CLI, 'apply', '--data-dir', dataDir], {
      encoding: 'utf8',
      cwd: REPO_ROOT,
    });
    assert.equal(mismatch.status, 1);
    assert.match(mismatch.stderr, /不匹配/);
  } finally {
    cleanup(dataDir);
  }
});
