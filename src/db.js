import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR } from './paths.js';

export const DB_PATH = path.join(DATA_DIR, 'configdeck.db');

export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS resources (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    slug         TEXT NOT NULL UNIQUE,
    name         TEXT NOT NULL,
    kind         TEXT NOT NULL,
    behavior     TEXT NOT NULL DEFAULT 'classical',
    format       TEXT NOT NULL DEFAULT 'text',
    interval     INTEGER NOT NULL DEFAULT 86400,
    description  TEXT NOT NULL DEFAULT '',
    content      TEXT NOT NULL DEFAULT '',
    access_token TEXT,
    enabled      INTEGER NOT NULL DEFAULT 1,
    revision     INTEGER NOT NULL DEFAULT 1,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_resources_kind ON resources(kind);

  CREATE TABLE IF NOT EXISTS aggregates (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    slug           TEXT NOT NULL UNIQUE,
    name           TEXT NOT NULL,
    collection     TEXT NOT NULL,
    rule_ids       TEXT NOT NULL DEFAULT '[]',
    rule_policies  TEXT NOT NULL DEFAULT '{}',
    options        TEXT NOT NULL DEFAULT '{}',
    access_token   TEXT,
    enabled        INTEGER NOT NULL DEFAULT 1,
    revision       INTEGER NOT NULL DEFAULT 1,
    cached_content TEXT,
    cached_at      TEXT,
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_aggregates_updated ON aggregates(updated_at DESC);
`);

export function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setSetting(key, value) {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, String(value));
}

export function deleteSetting(key) {
  db.prepare('DELETE FROM settings WHERE key = ?').run(key);
}

export function rowToResource(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    kind: row.kind,
    behavior: row.behavior,
    format: row.format,
    interval: Number(row.interval),
    description: row.description,
    content: row.content,
    accessToken: row.access_token || '',
    enabled: Boolean(row.enabled),
    revision: Number(row.revision),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listResourceRows({ withContent = true } = {}) {
  const cols = withContent
    ? '*'
    : 'id, slug, name, kind, behavior, format, interval, description, access_token, enabled, revision, created_at, updated_at, length(content) AS content_length';
  return db.prepare(`SELECT ${cols} FROM resources ORDER BY updated_at DESC, id DESC`).all();
}

export function findResourceById(id) {
  return rowToResource(db.prepare('SELECT * FROM resources WHERE id = ?').get(Number(id)));
}

export function findResourceBySlug(slug) {
  return rowToResource(db.prepare('SELECT * FROM resources WHERE slug = ?').get(String(slug)));
}

export function insertResource(resource) {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO resources
        (slug, name, kind, behavior, format, interval, description, content, access_token, enabled, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    )
    .run(
      resource.slug,
      resource.name,
      resource.kind,
      resource.behavior,
      resource.format,
      resource.interval,
      resource.description,
      resource.content,
      resource.accessToken || null,
      resource.enabled ? 1 : 0,
      now,
      now
    );
  return findResourceById(result.lastInsertRowid);
}

export function updateResource(id, resource) {
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE resources SET
      slug = ?, name = ?, kind = ?, behavior = ?, format = ?, interval = ?,
      description = ?, content = ?, access_token = ?, enabled = ?,
      revision = revision + 1, updated_at = ?
     WHERE id = ?`
  ).run(
    resource.slug,
    resource.name,
    resource.kind,
    resource.behavior,
    resource.format,
    resource.interval,
    resource.description,
    resource.content,
    resource.accessToken || null,
    resource.enabled ? 1 : 0,
    now,
    Number(id)
  );
  return findResourceById(id);
}

export function deleteResource(id) {
  return db.prepare('DELETE FROM resources WHERE id = ?').run(Number(id)).changes > 0;
}

export function countResources() {
  return Number(db.prepare('SELECT COUNT(*) AS n FROM resources').get().n);
}
