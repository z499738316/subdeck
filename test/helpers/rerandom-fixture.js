import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';

/*
 * P8-R3 全量重随机测试夹具：全部为合成名称/旧 slug/合成 Token，
 * 只在 mkdtemp 临时目录内建库，绝不读写仓库 data/ 或生产库。
 */
export const LEGACY = {
  resRulesProxy: 'legacy-rules-proxy',
  resRulesReplace: 'legacy-rules-replace',
  resRulesToc: 'legacy-rules-toc',
  resTvbox: 'tvbox-aaaaaaaa',
  resBook: 'legacy-book',
  resOpml: 'legacy-opml',
  resRaw: 'api',
  resAi: 'legacy-ai',
  aggSub: 'legacy-sub',
  aggHidden: 'hidden-sub-1',
  aggRulesProxy: 'legacy-agg-rule-proxy',
  aggRulesReplace: 'legacy-agg-rule-replace',
  aggRulesToc: 'legacy-agg-rule-toc',
  aggTvbox: 'legacy-agg-tvbox',
  aggBook: 'legacy-agg-book',
  aggProfile: 'legacy-profile',
  aggAi: 'legacy-cc',
  mcpServerOne: 'api',
  mcpServerTwo: 'legacy-server-2',
  mcpAggOne: 'legacy-mcp-agg-1',
  mcpAggTwo: 'legacy-mcp-agg-2',
  memberOne: 'member-one-old',
  memberTwo: 'member-two-old',
  family: 'my-family-status',
  resourceToken: 'synthetic-resource-token-123',
  aggregateToken: 'synthetic-aggregate-token-456',
  subscriptionSecret: 'v1.synthetic.synthetic.synthetic',
  tokenHash: 'synthetic-token-hash-do-not-use',
  tokenPrefix: 'synthetic',
  familyCipher: 'v1.synthetic.family.cipher',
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
  cached_content TEXT,
  cached_at TEXT,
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
CREATE TABLE mcp_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  endpoint_type TEXT NOT NULL DEFAULT 'resource',
  endpoint_id INTEGER NOT NULL DEFAULT 0,
  profile TEXT NOT NULL DEFAULT 'readonly',
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  scopes TEXT NOT NULL DEFAULT 'read',
  tool_scope TEXT NOT NULL DEFAULT '[]',
  rate_limit INTEGER NOT NULL DEFAULT 60,
  expires_at TEXT,
  last_used_at TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE aggregate_tvbox_cache (
  aggregate_id INTEGER PRIMARY KEY,
  content TEXT NOT NULL,
  cached_at TEXT NOT NULL,
  signature TEXT NOT NULL DEFAULT '',
  last_error TEXT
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

const RESOURCES = [
  [LEGACY.resRulesProxy, 'Synthetic Proxy Rules', 'rules', 'proxy', 'DOMAIN,a.example,PROXY'],
  [LEGACY.resRulesReplace, 'Synthetic Replace Rules', 'rules', 'replace', '[]'],
  [LEGACY.resRulesToc, 'Synthetic Toc Rules', 'rules', 'toc', '[]'],
  [LEGACY.resTvbox, 'Synthetic TVBox', 'tvbox_json', 'proxy', '{"sites":[]}'],
  [LEGACY.resBook, 'Synthetic Book', 'legado_book_source', 'proxy', '[]'],
  [LEGACY.resOpml, 'Synthetic OPML', 'opml', 'proxy', '{"feeds":[]}'],
  [LEGACY.resRaw, 'Synthetic Raw', 'raw', 'proxy', 'hello'],
  [LEGACY.resAi, 'Synthetic AI Model', 'ai_model', 'proxy', '{}'],
];

const AGGREGATES = [
  [LEGACY.aggSub, 'Synthetic Sub', 'substore', '{}', null, 0, 1],
  [LEGACY.aggHidden, 'Synthetic Hidden', 'substore', '{"subscriptions":["Mirror"]}', null, 1, 1],
  [LEGACY.aggRulesProxy, 'Synthetic Rules Proxy', 'rules', '{"ruleType":"proxy"}', null, 0, 0],
  [
    LEGACY.aggRulesReplace,
    'Synthetic Rules Replace',
    'rules',
    '{"ruleType":"replace"}',
    null,
    0,
    0,
  ],
  [LEGACY.aggRulesToc, 'Synthetic Rules Toc', 'rules', '{"ruleType":"toc"}', null, 0, 0],
  [LEGACY.aggTvbox, 'Synthetic TVBox Agg', 'tvbox', '{}', null, 0, 1],
  [LEGACY.aggBook, 'Synthetic Book Agg', 'book_source', '{}', null, 0, 0],
  [LEGACY.aggProfile, 'Synthetic Profile', 'profile', '{}', LEGACY.aggregateToken, 0, 1],
  [LEGACY.aggAi, 'Synthetic AI Gateway', 'ai', '{}', null, 0, 0],
];

function insertResources(db) {
  const insert = db.prepare(
    `INSERT INTO resources (slug, name, kind, rule_type, content, access_token, enabled, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  );
  for (const [slug, name, kind, ruleType, content] of RESOURCES) {
    insert.run(slug, name, kind, ruleType, content, LEGACY.resourceToken, NOW, NOW);
  }
}

function insertAggregates(db) {
  const insert = db.prepare(
    `INSERT INTO aggregates
       (slug, name, collection, kind, config, access_token, hidden, cached_content, cached_at, enabled, created_at, updated_at)
     VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  );
  for (const [slug, name, kind, config, token, hidden, cached] of AGGREGATES) {
    insert.run(
      slug,
      name,
      kind,
      config,
      token,
      hidden,
      cached ? '{"legacy":"cached-content"}' : null,
      cached ? NOW : null,
      NOW,
      NOW,
    );
  }
}

function insertMcp(db) {
  const server = db.prepare('INSERT INTO mcp_servers (slug, name) VALUES (?, ?)');
  server.run(LEGACY.mcpServerOne, 'Synthetic Server One');
  server.run(LEGACY.mcpServerTwo, 'Synthetic Server Two');
  const agg = db.prepare('INSERT INTO mcp_aggregations (slug, name) VALUES (?, ?)');
  agg.run(LEGACY.mcpAggOne, 'Synthetic MCP Agg One');
  agg.run(LEGACY.mcpAggTwo, 'Synthetic MCP Agg Two');
  const member = db.prepare(
    'INSERT INTO mcp_aggregation_servers (aggregation_id, slug, name) VALUES (?, ?, ?)',
  );
  member.run(1, LEGACY.memberOne, 'Synthetic Member One');
  member.run(1, LEGACY.memberTwo, 'Synthetic Member Two');
  member.run(2, LEGACY.memberOne, 'Synthetic Member One');
}

function insertTokens(db) {
  const insert = db.prepare(
    `INSERT INTO mcp_tokens
       (name, endpoint_type, endpoint_id, profile, token_hash, token_prefix, scopes, tool_scope,
        rate_limit, expires_at, last_used_at, enabled, revoked_at, created_at)
     VALUES (?, ?, ?, 'readonly', ?, ?, 'read', ?, 60, NULL, NULL, 1, NULL, ?)`,
  );
  insert.run(
    'Synthetic Agg Token 1',
    'aggregation',
    1,
    LEGACY.tokenHash,
    LEGACY.tokenPrefix,
    JSON.stringify([
      `${LEGACY.memberOne}__tool_a`,
      `${LEGACY.memberTwo}__tool_b`,
      'orphan__tool_c',
    ]),
    NOW,
  );
  insert.run(
    'Synthetic Agg Token 2',
    'aggregation',
    2,
    `${LEGACY.tokenHash}-2`,
    LEGACY.tokenPrefix,
    JSON.stringify([`${LEGACY.memberOne}__tool_x`]),
    NOW,
  );
  insert.run(
    'Synthetic Resource Token',
    'resource',
    1,
    `${LEGACY.tokenHash}-3`,
    LEGACY.tokenPrefix,
    JSON.stringify([`${LEGACY.memberOne}__tool_a`]),
    NOW,
  );
  insert.run(
    'Synthetic Empty Scope Token',
    'aggregation',
    1,
    `${LEGACY.tokenHash}-4`,
    LEGACY.tokenPrefix,
    '[]',
    NOW,
  );
}

function insertCachesAndSettings(db) {
  const cache = db.prepare(
    'INSERT INTO aggregate_tvbox_cache (aggregate_id, content, cached_at, signature, last_error) VALUES (?, ?, ?, ?, ?)',
  );
  cache.run(
    6,
    JSON.stringify({ sites: [{ api: `https://example.test/tvbox/${LEGACY.aggTvbox}.json` }] }),
    NOW,
    'legacy-signature',
    'legacy-error',
  );
  cache.run(
    1,
    JSON.stringify({ sites: [`${LEGACY.aggSub}.yaml`] }),
    NOW,
    'legacy-signature-2',
    null,
  );
  db.prepare('INSERT INTO settings VALUES (?, ?)').run('family_status_page_slug', LEGACY.family);
  db.prepare('INSERT INTO settings VALUES (?, ?)').run('family_status_page_enabled', '1');
  db.prepare('INSERT INTO settings VALUES (?, ?)').run(
    'family_status_page_token_cipher',
    LEGACY.familyCipher,
  );
  db.prepare('INSERT INTO subscription_access_tokens VALUES (?, ?, ?)').run(
    'Mirror',
    LEGACY.subscriptionSecret,
    NOW,
  );
  db.prepare('INSERT INTO access_logs (slug) VALUES (?)').run(LEGACY.resRulesProxy);
  db.prepare('INSERT INTO audit_logs (detail) VALUES (?)').run('legacy-audit');
}

function writeSecretKey(dir) {
  const keyPath = path.join(dir, 'secret.key');
  fs.writeFileSync(keyPath, crypto.randomBytes(32), { mode: 0o600 });
  fs.chmodSync(keyPath, 0o600);
}

function applyFamilyMode(db, family) {
  if (family === 'missing-enabled') {
    db.prepare('DELETE FROM settings WHERE key = ?').run('family_status_page_slug');
  } else if (family === 'missing-disabled') {
    db.prepare('DELETE FROM settings WHERE key = ?').run('family_status_page_slug');
    db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(
      '0',
      'family_status_page_enabled',
    );
  } else if (family === 'empty-enabled') {
    db.prepare('UPDATE settings SET value = ? WHERE key = ?').run('', 'family_status_page_slug');
  }
}

export function createRerandomFixture({
  secretKey = true,
  empty = false,
  journalMode = 'DELETE',
  family = 'update',
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-slug-rerandom-'));
  fs.chmodSync(dir, 0o700);
  const dbPath = path.join(dir, 'subdeck.db');
  const db = new Database(dbPath);
  try {
    db.exec(`PRAGMA journal_mode = ${journalMode === 'WAL' ? 'WAL' : 'DELETE'}`);
    db.exec(SCHEMA);
    if (!empty) {
      insertResources(db);
      insertAggregates(db);
      insertMcp(db);
      insertTokens(db);
      insertCachesAndSettings(db);
      applyFamilyMode(db, family);
    }
  } finally {
    db.close();
  }
  if (secretKey) writeSecretKey(dir);
  return { dir, dbPath, journalMode };
}

export function openRerandomFixture(dbPath) {
  return new Database(dbPath, { readOnly: true });
}

export function readRerandomState(dbPath) {
  const db = openRerandomFixture(dbPath);
  try {
    return {
      resources: db.prepare('SELECT * FROM resources ORDER BY id').all(),
      aggregates: db.prepare('SELECT * FROM aggregates ORDER BY id').all(),
      mcpServers: db.prepare('SELECT * FROM mcp_servers ORDER BY id').all(),
      mcpAggregations: db.prepare('SELECT * FROM mcp_aggregations ORDER BY id').all(),
      members: db.prepare('SELECT * FROM mcp_aggregation_servers ORDER BY id').all(),
      tokens: db.prepare('SELECT * FROM mcp_tokens ORDER BY id').all(),
      settings: db.prepare('SELECT * FROM settings ORDER BY key').all(),
      caches: db.prepare('SELECT * FROM aggregate_tvbox_cache ORDER BY aggregate_id').all(),
      subscriptions: db.prepare('SELECT * FROM subscription_access_tokens ORDER BY name').all(),
      accessLogs: db.prepare('SELECT * FROM access_logs ORDER BY id').all(),
      auditLogs: db.prepare('SELECT * FROM audit_logs ORDER BY id').all(),
    };
  } finally {
    db.close();
  }
}

export function rowCounts(dbPath) {
  const db = openRerandomFixture(dbPath);
  try {
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all();
    const counts = {};
    for (const { name } of tables) {
      counts[name] = Number(db.prepare(`SELECT COUNT(*) AS count FROM "${name}"`).get().count);
    }
    return counts;
  } finally {
    db.close();
  }
}

export function schemaHash(dbPath) {
  const db = openRerandomFixture(dbPath);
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

function omit(row, keys) {
  return Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key)));
}

/** 除 slug、派生缓存列、marker、family slug 外的业务数据摘要。 */
export function businessDigest(dbPath) {
  const state = readRerandomState(dbPath);
  const resources = state.resources.map((row) => omit(row, ['slug']));
  const aggregates = state.aggregates.map((row) =>
    omit(row, ['slug', 'cached_content', 'cached_at']),
  );
  const mcpServers = state.mcpServers.map((row) => omit(row, ['slug']));
  const mcpAggregations = state.mcpAggregations.map((row) => omit(row, ['slug']));
  const members = state.members.map((row) => omit(row, ['slug']));
  const tokens = state.tokens.map((row) => omit(row, ['tool_scope']));
  const settings = state.settings.filter(
    (row) => !['slug_rerandom_marker', 'family_status_page_slug'].includes(row.key),
  );
  const payload = {
    resources,
    aggregates,
    mcpServers,
    mcpAggregations,
    members,
    tokens,
    settings,
    subscriptions: state.subscriptions,
    accessLogs: state.accessLogs,
    auditLogs: state.auditLogs,
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function credentialDigest(dbPath) {
  const state = readRerandomState(dbPath);
  const payload = {
    resourceTokens: state.resources.map((row) => [row.id, row.access_token]),
    aggregateTokens: state.aggregates.map((row) => [row.id, row.access_token]),
    tokens: state.tokens.map((row) => omit(row, ['tool_scope'])),
    familyCipher: state.settings.find((row) => row.key === 'family_status_page_token_cipher'),
    subscriptions: state.subscriptions,
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function fileSha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

export function listFiles(root, pattern) {
  if (!fs.existsSync(root)) return [];
  const found = [];
  const walk = (dir) => {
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

export function modeOf(filePath) {
  return (fs.statSync(filePath).mode & 0o777).toString(8).padStart(3, '0');
}

export function cleanupFixture(fixture) {
  fs.rmSync(fixture.dir, { recursive: true, force: true });
}
