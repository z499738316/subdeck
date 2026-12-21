/* L2 插件元数据 SQLite repository：host_plugins / host_plugin_versions / host_plugin_configs。 */
import type { PlatformDatabase, SqlRow, SqlValue } from '../../types/db.js';
import type { PluginManifest } from './types.js';

export interface HostPluginRow extends SqlRow {
  id: string;
  name: string;
  version: string;
  type: string;
  description: string;
  enabled: number;
  auto_update: number;
  auto_restart: number;
  config_reload: string;
  data_version: number;
  manifest_json: string;
  source_kind: string;
  source_repo_url: SqlValue;
  source_path: SqlValue;
  source_ref: SqlValue;
  source_ref_kind: SqlValue;
  source_commit: SqlValue;
  archive_sha256: SqlValue;
  lockfile_sha256: SqlValue;
  previous_version: SqlValue;
  last_snapshot: SqlValue;
  installed_at: string;
  updated_at: string;
  health_at: SqlValue;
  last_error_category: SqlValue;
  last_error_at: SqlValue;
  last_error_message: SqlValue;
  last_status: string;
  revision: number;
  display_name: SqlValue;
}

export interface HostVersionRow extends SqlRow {
  plugin_id: string;
  version: string;
  manifest_json: string;
  source_kind: string;
  source_repo_url: SqlValue;
  source_path: SqlValue;
  source_ref: SqlValue;
  source_ref_kind: SqlValue;
  source_commit: SqlValue;
  archive_sha256: SqlValue;
  lockfile_sha256: SqlValue;
  installed_at: string;
}

export interface HostPluginRecord {
  id: string;
  manifest: PluginManifest;
  enabled: boolean;
  autoUpdate: boolean;
  autoRestart: boolean;
  dataVersion: number;
  previousVersion: string | null;
  lastSnapshot: string | null;
  sourceKind: 'git' | 'upload';
  repoUrl: string;
  repoPath: string;
  ref: string;
  refKind: 'branch' | 'tag' | 'commit' | 'default' | null;
  commit: string | null;
  archiveSha256: string | null;
  lockfileSha256: string | null;
  installedAt: string;
  updatedAt: string;
  healthAt: string | null;
  lastError: { category: string; at: string; message: string } | null;
  lastStatus: 'stopped' | 'running' | 'error';
  revision: number;
  displayName: string | null;
}

export function transaction<T>(db: PlatformDatabase, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 已回滚 */
    }
    throw error;
  }
}

function fallbackManifest(row: HostPluginRow): PluginManifest {
  const type = ['connector', 'ai-adapter', 'utility'].includes(String(row.type))
    ? (String(row.type) as PluginManifest['type'])
    : 'utility';
  return {
    apiVersion: 'host.v1',
    id: String(row.id || ''),
    name: String(row.name || row.id || ''),
    version: String(row.version || ''),
    type,
    entry: '__invalid_manifest__.js',
    description: String(row.description || ''),
    compatibility: { subdeck: '*' },
    permissions: { network: [], allowPrivateNetwork: false, hostApi: [], publicHttp: false },
    dataVersion:
      Number.isInteger(Number(row.data_version)) && Number(row.data_version) >= 1
        ? Number(row.data_version)
        : 1,
    configSchema: [],
    configReload: String(row.config_reload) === 'live' ? 'live' : 'restart',
  };
}

function usableManifest(value: unknown): value is PluginManifest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const manifest = value as Partial<PluginManifest>;
  if (
    typeof manifest.id !== 'string' ||
    typeof manifest.name !== 'string' ||
    typeof manifest.version !== 'string' ||
    typeof manifest.entry !== 'string' ||
    !manifest.permissions ||
    typeof manifest.permissions !== 'object' ||
    !Array.isArray(manifest.permissions.network) ||
    !Array.isArray(manifest.permissions.hostApi) ||
    !Array.isArray(manifest.configSchema)
  ) {
    return false;
  }
  return true;
}

export function normalizeStoredManifest(manifest: PluginManifest): PluginManifest {
  return {
    ...manifest,
    permissions: { ...manifest.permissions, publicHttp: manifest.permissions.publicHttp === true },
  };
}

function parseManifest(row: HostPluginRow): PluginManifest {
  try {
    const parsed: unknown = JSON.parse(String(row.manifest_json));
    if (usableManifest(parsed)) return normalizeStoredManifest(parsed);
  } catch {
    /* 损坏 JSON 由 fallback 隔离 */
  }
  return fallbackManifest(row);
}

function nullableString(value: SqlValue): string | null {
  return value === null || value === undefined ? null : String(value);
}

function errorOf(row: HostPluginRow): HostPluginRecord['lastError'] {
  if (!row.last_error_category || !row.last_error_at) return null;
  return {
    category: String(row.last_error_category),
    at: String(row.last_error_at),
    message: String(row.last_error_message || ''),
  };
}

export function toRecord(row: HostPluginRow): HostPluginRecord {
  return {
    id: row.id,
    manifest: parseManifest(row),
    enabled: Number(row.enabled) === 1,
    autoUpdate: Number(row.auto_update) === 1,
    autoRestart: Number(row.auto_restart) === 1,
    dataVersion: Number(row.data_version),
    previousVersion: nullableString(row.previous_version),
    lastSnapshot: nullableString(row.last_snapshot),
    sourceKind: row.source_kind === 'git' ? 'git' : 'upload',
    repoUrl: String(row.source_repo_url || ''),
    repoPath: String(row.source_path || ''),
    ref: String(row.source_ref || ''),
    refKind: (nullableString(row.source_ref_kind) as HostPluginRecord['refKind']) || null,
    commit: nullableString(row.source_commit),
    archiveSha256: nullableString(row.archive_sha256),
    lockfileSha256: nullableString(row.lockfile_sha256),
    installedAt: row.installed_at,
    updatedAt: row.updated_at,
    healthAt: nullableString(row.health_at),
    lastError: errorOf(row),
    lastStatus:
      row.last_status === 'running' ? 'running' : row.last_status === 'error' ? 'error' : 'stopped',
    revision: Number(row.revision),
    displayName: nullableString(row.display_name),
  };
}

export function listHostRows(db: PlatformDatabase): HostPluginRecord[] {
  return db
    .prepare('SELECT * FROM host_plugins ORDER BY id ASC')
    .all()
    .map((row) => toRecord(row as unknown as HostPluginRow));
}

export function countHostPlugins(db: PlatformDatabase): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM host_plugins').get() as SqlRow | undefined;
  return Number(row?.n ?? 0);
}

export function getHostRecord(db: PlatformDatabase, id: string): HostPluginRecord | null {
  const row = db.prepare('SELECT * FROM host_plugins WHERE id = ?').get(id) as unknown as
    HostPluginRow | undefined;
  return row ? toRecord(row) : null;
}

export interface PluginInsertInput {
  manifest: PluginManifest;
  enabled: boolean;
  sourceKind: 'git' | 'upload';
  repoUrl?: string;
  repoPath?: string;
  ref?: string;
  refKind?: string | null;
  commit?: string | null;
  archiveSha256?: string | null;
  lockfileSha256?: string | null;
  now: string;
}

export function insertHostPlugin(db: PlatformDatabase, input: PluginInsertInput): void {
  const manifest = input.manifest;
  db.prepare(
    `INSERT INTO host_plugins (
      id, name, version, type, description, enabled, auto_update, auto_restart, config_reload,
      data_version, manifest_json, source_kind, source_repo_url, source_path, source_ref,
      source_ref_kind, source_commit, archive_sha256, lockfile_sha256, installed_at, updated_at,
      last_status, revision
    ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'stopped', 1)`,
  ).run(
    manifest.id,
    manifest.name,
    manifest.version,
    manifest.type,
    manifest.description,
    input.enabled ? 1 : 0,
    manifest.configReload,
    manifest.dataVersion,
    JSON.stringify(manifest),
    input.sourceKind,
    input.repoUrl || null,
    input.repoPath || '',
    input.ref || '',
    input.refKind || null,
    input.commit || null,
    input.archiveSha256 || null,
    input.lockfileSha256 || null,
    input.now,
    input.now,
  );
}

export function insertVersionRow(db: PlatformDatabase, input: PluginInsertInput): void {
  db.prepare(
    `INSERT INTO host_plugin_versions (
      plugin_id, version, manifest_json, source_kind, source_repo_url, source_path, source_ref,
      source_ref_kind, source_commit, archive_sha256, lockfile_sha256, installed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.manifest.id,
    input.manifest.version,
    JSON.stringify(input.manifest),
    input.sourceKind,
    input.repoUrl || null,
    input.repoPath || '',
    input.ref || '',
    input.refKind || null,
    input.commit || null,
    input.archiveSha256 || null,
    input.lockfileSha256 || null,
    input.now,
  );
}

const COLUMN_MAP: Readonly<Record<string, string>> = Object.freeze({
  name: 'name',
  version: 'version',
  type: 'type',
  description: 'description',
  enabled: 'enabled',
  autoUpdate: 'auto_update',
  autoRestart: 'auto_restart',
  configReload: 'config_reload',
  dataVersion: 'data_version',
  manifestJson: 'manifest_json',
  sourceKind: 'source_kind',
  repoUrl: 'source_repo_url',
  repoPath: 'source_path',
  ref: 'source_ref',
  refKind: 'source_ref_kind',
  commit: 'source_commit',
  archiveSha256: 'archive_sha256',
  lockfileSha256: 'lockfile_sha256',
  previousVersion: 'previous_version',
  lastSnapshot: 'last_snapshot',
  updatedAt: 'updated_at',
  healthAt: 'health_at',
  lastErrorCategory: 'last_error_category',
  lastErrorAt: 'last_error_at',
  lastErrorMessage: 'last_error_message',
  lastStatus: 'last_status',
  displayName: 'display_name',
});

function columnValue(value: unknown): SqlValue {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number' || typeof value === 'string') return value;
  return JSON.stringify(value);
}

export function updateHostPlugin(
  db: PlatformDatabase,
  id: string,
  changes: Record<string, unknown>,
): void {
  const sets: string[] = [];
  const values: SqlValue[] = [];
  for (const [key, value] of Object.entries(changes)) {
    const column = COLUMN_MAP[key];
    if (!column) continue;
    sets.push(`${column} = ?`);
    values.push(columnValue(value));
  }
  if (!sets.length) return;
  sets.push('revision = revision + 1');
  values.push(id);
  db.prepare(`UPDATE host_plugins SET ${sets.join(', ')} WHERE id = ?`).run(...values);
}

export function deleteHostPlugin(db: PlatformDatabase, id: string): void {
  db.prepare('DELETE FROM host_plugins WHERE id = ?').run(id);
}

export function getConfigCipher(
  db: PlatformDatabase,
  id: string,
): { cipher: string; updatedAt: string } | null {
  const row = db
    .prepare('SELECT config_cipher, updated_at FROM host_plugin_configs WHERE plugin_id = ?')
    .get(id) as { config_cipher?: string; updated_at?: string } | undefined;
  if (!row?.config_cipher) return null;
  return { cipher: row.config_cipher, updatedAt: String(row.updated_at || '') };
}

export function setConfigCipher(
  db: PlatformDatabase,
  id: string,
  cipher: string,
  updatedAt: string,
): void {
  db.prepare(
    `INSERT INTO host_plugin_configs (plugin_id, config_cipher, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(plugin_id) DO UPDATE SET config_cipher = excluded.config_cipher, updated_at = excluded.updated_at`,
  ).run(id, cipher, updatedAt);
}

export function listVersionRows(db: PlatformDatabase, id: string): HostVersionRow[] {
  return db
    .prepare('SELECT * FROM host_plugin_versions WHERE plugin_id = ? ORDER BY installed_at DESC')
    .all(id) as unknown as HostVersionRow[];
}

export function deleteVersionRow(db: PlatformDatabase, id: string, version: string): void {
  db.prepare('DELETE FROM host_plugin_versions WHERE plugin_id = ? AND version = ?').run(
    id,
    version,
  );
}
