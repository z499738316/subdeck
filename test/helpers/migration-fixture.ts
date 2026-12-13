import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';

/*
 * P6 slug/Token 迁移测试夹具：只使用合成名称与旧格式 slug，
 * 在 mkdtemp 临时目录内建最小 schema，绝不读取仓库 data/ 或生产库。
 */
export const LEGACY = {
  resourceRules: 'Alpha.Rules_Old',
  resourceChinese: '中文资源',
  resourceReplace: 'replace.old',
  resourceOpml: 'opml.old',
  resourceTvbox: 'tvbox.old',
  resourceBook: 'book.old',
  resourceReserved: 'api',
  aggregateConflict: 'Alpha Rules',
  aggregateAi: 'AI.Old',
  aggregateProfile: 'profile',
  aggregateHidden: 'hidden-old',
  aggregateRules: 'rules-agg-old',
  aggregateTvbox: 'tvbox-agg-old',
  aggregateBook: 'book-agg-old',
  aggregateAiExisting: 'ai-existing-old',
  mcpServerReserved: 'api',
  mcpServerKeep: 'server-two',
  mcpAggregation: 'Agg.Old',
  memberOne: 'Tool.Server',
  memberTwo: 'tool-server-old',
  family: '我的状态',
  existingProfileToken: 'existing-token-123',
  existingAiToken: 'existing-ai-token-123',
  resourceToken: 'legacy-resource-token',
};

export const EXPECTED = {
  resourceRules: 'alpha-rules',
  resourceChinese: 'raw-2',
  resourceReserved: 'raw-7',
  aggregateConflict: 'alpha-rules-2',
  aggregateProfile: 'profile-3',
  mcpServerReserved: 'mcp-1',
  memberTwo: 'tool-server-2',
  family: 'status',
};

const SCHEMA = `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE resources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  rule_type TEXT NOT NULL DEFAULT 'proxy',
  content TEXT NOT NULL DEFAULT '',
  access_token TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE aggregates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  collection TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'substore',
  config TEXT NOT NULL DEFAULT '{}',
  access_token TEXT,
  hidden INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE mcp_servers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE mcp_aggregations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE mcp_aggregation_servers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  aggregation_id INTEGER NOT NULL,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  UNIQUE(aggregation_id, slug)
);
CREATE TABLE subscription_access_tokens (
  name TEXT PRIMARY KEY,
  secret_encrypted TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE access_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL DEFAULT '');
CREATE TABLE audit_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, detail TEXT NOT NULL DEFAULT '');
`;

const NOW = '2026-01-01T00:00:00.000Z';
const JSON_OPML = JSON.stringify({ version: 1, title: 'Synthetic', feeds: [] });
const JSON_TVBOX = JSON.stringify({ sites: [] });

const RESOURCE_ROWS = [
  [
    LEGACY.resourceRules,
    'Alpha Rules',
    'rules',
    'proxy',
    'DOMAIN,a.example,PROXY',
    LEGACY.resourceToken,
  ],
  [LEGACY.resourceChinese, '中文资源', 'raw', 'proxy', 'hello', null],
  [LEGACY.resourceReplace, 'Replace Rules', 'rules', 'replace', '[]', null],
  [LEGACY.resourceOpml, 'My OPML', 'opml', 'proxy', JSON_OPML, null],
  [LEGACY.resourceTvbox, 'TVBox Source', 'tvbox_json', 'proxy', JSON_TVBOX, null],
  [LEGACY.resourceBook, 'Book Source', 'legado_book_source', 'proxy', '[]', null],
  [LEGACY.resourceReserved, 'api', 'raw', 'proxy', 'x', null],
];

const AGGREGATE_ROWS = [
  [LEGACY.aggregateConflict, 'Alpha Rules', '', 'substore', '{}', null, 0],
  [LEGACY.aggregateAi, 'AI 网关', '', 'ai', '{}', null, 0],
  [LEGACY.aggregateProfile, 'Profile', '', 'profile', '{}', LEGACY.existingProfileToken, 0],
  [
    LEGACY.aggregateHidden,
    'Hidden',
    '',
    'substore',
    JSON.stringify({ subscriptions: ['Mirror Sub'] }),
    null,
    1,
  ],
  [
    LEGACY.aggregateRules,
    'Rules Aggregate',
    '',
    'rules',
    JSON.stringify({ ruleType: 'proxy' }),
    null,
    0,
  ],
  [LEGACY.aggregateTvbox, 'TVBox Aggregate', '', 'tvbox', '{}', null, 0],
  [LEGACY.aggregateBook, 'Book Aggregate', '', 'book_source', '{}', null, 0],
  [LEGACY.aggregateAiExisting, 'AI Existing', '', 'ai', '{}', LEGACY.existingAiToken, 0],
];

function insertResources(db: Database) {
  const insert = db.prepare(
    `INSERT INTO resources (slug, name, kind, rule_type, content, access_token, enabled, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  );
  for (const row of RESOURCE_ROWS) insert.run(...row, NOW, NOW);
}

function insertAggregates(db: Database) {
  const insert = db.prepare(
    `INSERT INTO aggregates (slug, name, collection, kind, config, access_token, hidden, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const row of AGGREGATE_ROWS) insert.run(...row, NOW, NOW);
  db.prepare('INSERT INTO subscription_access_tokens VALUES (?, ?, ?)').run(
    'Mirror Sub',
    'v1.synthetic.synthetic.synthetic',
    NOW,
  );
}

function insertMcp(db: Database) {
  const insertServer = db.prepare('INSERT INTO mcp_servers (slug, name) VALUES (?, ?)');
  insertServer.run(LEGACY.mcpServerReserved, 'API');
  insertServer.run(LEGACY.mcpServerKeep, 'Server Two');
  db.prepare('INSERT INTO mcp_aggregations (slug, name) VALUES (?, ?)').run(
    LEGACY.mcpAggregation,
    'MCP Agg',
  );
  const insertMember = db.prepare(
    'INSERT INTO mcp_aggregation_servers (aggregation_id, slug, name) VALUES (?, ?, ?)',
  );
  insertMember.run(1, LEGACY.memberOne, 'Tool Server');
  insertMember.run(1, LEGACY.memberTwo, 'Tool Server');
  insertMember.run(2, LEGACY.memberOne, 'Tool Server');
}

function insertSettingsAndLogs(db: Database) {
  db.prepare('INSERT INTO settings VALUES (?, ?)').run('family_status_page_slug', LEGACY.family);
  db.prepare('INSERT INTO settings VALUES (?, ?)').run('family_status_page_enabled', '1');
  db.prepare("INSERT INTO access_logs (slug) VALUES ('legacy-access')").run();
  db.prepare("INSERT INTO audit_logs (detail) VALUES ('legacy-audit')").run();
}

function writeSecretKey(dir: string) {
  const keyPath = path.join(dir, 'secret.key');
  fs.writeFileSync(keyPath, crypto.randomBytes(32), { mode: 0o600 });
  fs.chmodSync(keyPath, 0o600);
}

export function createMigrationFixture({ secretKey = true }: { secretKey?: boolean } = {}): {
  dir: string;
  dbPath: string;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-slug-migration-'));
  fs.chmodSync(dir, 0o700);
  const dbPath = path.join(dir, 'subdeck.db');
  const db = new Database(dbPath);
  try {
    db.exec('PRAGMA journal_mode = DELETE');
    db.exec(SCHEMA);
    insertResources(db);
    insertAggregates(db);
    insertMcp(db);
    insertSettingsAndLogs(db);
  } finally {
    db.close();
  }
  if (secretKey) writeSecretKey(dir);
  return { dir, dbPath };
}

export function openFixture(dbPath: string): Database {
  return new Database(dbPath, { readOnly: true });
}

export function fixtureSlugs(dbPath: string) {
  const db = openFixture(dbPath);
  try {
    return {
      resources: db.prepare('SELECT id, slug FROM resources ORDER BY id').all(),
      aggregates: db.prepare('SELECT id, slug FROM aggregates ORDER BY id').all(),
      mcp_servers: db.prepare('SELECT id, slug FROM mcp_servers ORDER BY id').all(),
      mcp_aggregations: db.prepare('SELECT id, slug FROM mcp_aggregations ORDER BY id').all(),
      mcp_members: db
        .prepare('SELECT id, aggregation_id, slug FROM mcp_aggregation_servers ORDER BY id')
        .all(),
      family: db.prepare("SELECT value FROM settings WHERE key = 'family_status_page_slug'").get()
        ?.value,
    };
  } finally {
    db.close();
  }
}

export function fixtureTokens(dbPath: string) {
  const db = openFixture(dbPath);
  try {
    return db.prepare('SELECT id, kind, access_token FROM aggregates ORDER BY id').all();
  } finally {
    db.close();
  }
}

export function contentHash(dbPath: string) {
  const db = openFixture(dbPath);
  try {
    const payload = {
      resources: db.prepare('SELECT id, slug FROM resources ORDER BY id').all(),
      aggregates: db.prepare('SELECT id, slug, access_token FROM aggregates ORDER BY id').all(),
      mcp_servers: db.prepare('SELECT id, slug FROM mcp_servers ORDER BY id').all(),
      mcp_aggregations: db.prepare('SELECT id, slug FROM mcp_aggregations ORDER BY id').all(),
      mcp_members: db
        .prepare('SELECT id, aggregation_id, slug FROM mcp_aggregation_servers ORDER BY id')
        .all(),
      settings: db.prepare('SELECT key, value FROM settings ORDER BY key').all(),
    };
    return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  } finally {
    db.close();
  }
}

export function rowCounts(dbPath: string) {
  const db = openFixture(dbPath);
  try {
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all() as Array<{ name: string }>;
    const counts: Record<string, number> = {};
    for (const { name } of tables) {
      const row = db.prepare(`SELECT COUNT(*) AS count FROM "${name}"`).get();
      if (row === undefined) throw new Error('COUNT 查询无返回行');
      counts[name] = Number(row.count);
    }
    return counts;
  } finally {
    db.close();
  }
}

export function schemaHash(dbPath: string) {
  const db = openFixture(dbPath);
  try {
    const rows = db
      .prepare(
        "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
      )
      .all();
    return crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  } finally {
    db.close();
  }
}

export function fileSha256(filePath: string) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

export function listFiles(root: string, pattern?: RegExp) {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      const stat = fs.statSync(full);
      if (stat.isDirectory()) walk(full);
      else if (!pattern || pattern.test(name)) found.push(full);
    }
  };
  walk(root);
  return found.sort();
}

export function cleanupFixture(fixture: { dir: string }) {
  fs.rmSync(fixture.dir, { recursive: true, force: true });
}
