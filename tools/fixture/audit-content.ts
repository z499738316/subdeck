// C1 内容审计：raw/YAML 残留 token 与键名、S 标记 JSON 列、ai_endpoints、fixture 子串形状。
import type { Database } from 'node:sqlite';
import { OPML_STRUCTURAL_WORDS, SAFE_STRUCTURAL_KEYS, residualTokens } from './mask-raw-content.ts';
import { normalizeKey } from './key-policy.ts';
import { isStrictSentinel } from './sentinel.ts';
import type { AuditKey, AuditViolation } from './audit-json.ts';
import { auditJsonValue, hashPrefix } from './audit-json.ts';
import { isPublicModelName } from './deterministic.ts';
import { SENSITIVE_COLUMN_ACTIONS, TABLE_NAMES } from './constants.ts';

const RESOURCE_JSON_KINDS = new Set(['tvbox_json', 'legado_book_source', 'ai_model']);
const FIXTURE_SUBSTRING_RE = /fixture|sdtest_|SubDeckFixture/i;
const FIXTURE_TOKEN_SPLIT_RE = /[^A-Za-z0-9_./-]+/;
const JSON_COLUMNS: Record<string, string[]> = {
  resources: ['content', 'ai_endpoints', 'ai_type_config', 'ai_limits'],
  aggregates: ['config', 'rule_policies', 'options'],
  aggregate_versions: ['config_json'],
  aggregate_access_keys: ['budget_json'],
  mcp_aggregation_versions: ['config_json'],
  aggregate_tvbox_cache: ['content'],
  subscription_node_stats: ['protocol_counts', 'region_counts'],
  service_monitors: ['assertions_json'],
  access_logs: ['detail'],
  audit_logs: ['detail'],
  mcp_tool_cache: ['tools_json'],
  ai_workbench_capabilities: ['role_visibility', 'input_schema'],
  ai_workbench_agents: ['tool_policy', 'budget_policy'],
  ai_workbench_runs: ['budget_usage', 'usage_json', 'summary_json', 'diagnosis_json'],
  ai_workbench_messages: ['meta'],
  ai_workbench_run_events: ['payload'],
  ai_workbench_proposals: ['payload', 'diff_json', 'origin', 'snapshot_json'],
};

interface RawContentResult {
  rows_checked: number;
  violations: AuditViolation[];
  keys: AuditKey[];
}

interface JsonContentResult {
  values_checked: number;
  violations: AuditViolation[];
  keys: AuditKey[];
}

interface EndpointViolation {
  id?: unknown;
  category: string;
  keys: string[];
}

interface FixtureShapeEntry {
  table: string;
  column: string;
  count: number;
}

function quote(name: unknown): string {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function extractRawKey(line: string): string {
  const text = String(line).trim();
  if (!text || /^[#<]/.test(text)) return '';
  const stripped = text.replace(/^-\s+/, '');
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(stripped)) return '';
  const match = stripped.match(/^(["']?)([A-Za-z_][A-Za-z0-9_.-]*)\1\s*:/);
  return match ? match[2] : '';
}

function pushKey(list: AuditKey[], table: string, column: string, id: unknown, key: string): void {
  list.push({
    table,
    column,
    id,
    key,
    length: key.length,
    hash_prefix: hashPrefix(key),
  });
}

export function auditRawContent(db: Database): RawContentResult {
  const result: RawContentResult = { rows_checked: 0, violations: [], keys: [] };
  const statement = db.prepare(
    "SELECT rowid AS id, kind AS kind, content AS content FROM resources WHERE content IS NOT NULL AND content != ''",
  );
  for (const row of statement.iterate()) {
    const kind = String(row.kind || '');
    if (RESOURCE_JSON_KINDS.has(kind)) continue;
    result.rows_checked += 1;
    const text = String(row.content);
    const words = kind === 'opml' ? OPML_STRUCTURAL_WORDS : undefined;
    let residual = 0;
    for (const line of text.split(/\r?\n/)) {
      residual += residualTokens(line, words).length;
      const key = extractRawKey(line);
      if (!key) continue;
      if (SAFE_STRUCTURAL_KEYS.has(normalizeKey(key)) || isStrictSentinel(key)) continue;
      pushKey(result.keys, 'resources', 'content', row.id, key);
    }
    if (residual > 0) {
      result.violations.push({
        table: 'resources',
        column: 'content',
        id: row.id,
        kind,
        category: 'raw_residual_token',
        count: residual,
        ascii: true,
      });
    }
  }
  return result;
}

function auditOneJson(
  value: string,
  table: string,
  column: string,
  id: unknown,
): { violations: AuditViolation[]; keys: AuditKey[] } {
  try {
    return auditJsonValue(JSON.parse(value), { table, column, id });
  } catch {
    return {
      violations: [{ table, column, id, category: 'json_parse_error' }],
      keys: [],
    };
  }
}

export function auditJsonContent(db: Database): JsonContentResult {
  const result: JsonContentResult = { values_checked: 0, violations: [], keys: [] };
  for (const [table, columns] of Object.entries(JSON_COLUMNS)) {
    for (const column of columns) {
      const extra = table === 'resources' && column === 'content' ? ', kind AS kind' : '';
      const statement = db.prepare(
        `SELECT rowid AS id${extra}, ${quote(column)} AS value FROM ${quote(table)}`,
      );
      for (const row of statement.iterate()) {
        if (typeof row.value !== 'string' || !row.value.trim()) continue;
        if (
          table === 'resources' &&
          column === 'content' &&
          !RESOURCE_JSON_KINDS.has(String(row.kind || ''))
        ) {
          continue;
        }
        result.values_checked += 1;
        const audit = auditOneJson(row.value, table, column, row.id);
        result.violations.push(...audit.violations);
        result.keys.push(...audit.keys);
      }
    }
  }
  const settings = db.prepare(
    "SELECT rowid AS id, value AS value FROM settings WHERE key = 'ai_holiday_overrides'",
  );
  for (const row of settings.iterate()) {
    if (typeof row.value !== 'string' || !row.value.trim()) continue;
    result.values_checked += 1;
    const audit = auditOneJson(row.value, 'settings', 'value', row.id);
    result.violations.push(...audit.violations);
    result.keys.push(...audit.keys);
  }
  // app_meta.value 与 settings.value 同口径：整列混合形状，仅审计 JSON 形状的行
  // （固定键/派生键的 JSON 行；纯数字/ISO/哨兵行由值级与等值检查覆盖）。
  const appMeta = db.prepare(
    `SELECT rowid AS id, key AS key, value AS value FROM app_meta
     WHERE key = 'subscription_engine_cleanup_v1' OR key LIKE 'subscription_host_meta_v1:%'`,
  );
  for (const row of appMeta.iterate()) {
    if (typeof row.value !== 'string' || !row.value.trim()) continue;
    result.values_checked += 1;
    const audit = auditOneJson(row.value, 'app_meta', 'value', row.id);
    result.violations.push(...audit.violations);
    result.keys.push(...audit.keys);
  }
  return result;
}

const CLIENT_LABEL_FAMILIES = new Set([
  'mihomo',
  'singbox',
  'tvbox',
  'legado',
  'claude',
  'browser',
  'unknown',
]);
const CLIENT_LABEL_FIELDS = new Set(['family', 'label', 'confirmed']);

function addSettingValueViolation(
  result: { violations: AuditViolation[] },
  id: unknown,
  key: string,
  length: number,
  category: string,
): void {
  result.violations.push({
    table: 'settings',
    column: 'value',
    id,
    key,
    length,
    category,
  });
}

// R7：settings 里至少审计 client_labels / ai_model 的值形状。
// 只输出 key/长度/类别，绝不输出值本身。
export function auditSettingsValues(db: Database): {
  values_checked: number;
  violations: AuditViolation[];
} {
  const result: { values_checked: number; violations: AuditViolation[] } = {
    values_checked: 0,
    violations: [],
  };
  const statement = db.prepare(
    "SELECT rowid AS id, key AS key, value AS value FROM settings WHERE key IN ('client_labels','ai_model')",
  );
  for (const row of statement.iterate()) {
    const key = String(row.key || '');
    const value = typeof row.value === 'string' ? row.value : String(row.value ?? '');
    if (!value) continue;
    result.values_checked += 1;
    if (key === 'ai_model') {
      if (!isStrictSentinel(value) && !isPublicModelName(value)) {
        addSettingValueViolation(result, row.id, 'ai_model', value.length, 'setting_model_name');
      }
      continue;
    }
    let parsed;
    try {
      parsed = JSON.parse(value);
    } catch {
      parsed = null;
    }
    if (!Array.isArray(parsed)) {
      addSettingValueViolation(
        result,
        row.id,
        'client_labels',
        value.length,
        'setting_labels_invalid',
      );
      continue;
    }
    settingsAuditHelpers.auditClientLabels(parsed, row, result);
  }
  return result;
}

const settingsAuditHelpers = {
  auditClientLabels(
    parsed: unknown[],
    row: { id?: unknown },
    result: { violations: AuditViolation[] },
  ): void {
    parsed.forEach((item, index) => {
      const prefix = `client_labels[${index}]`;
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        addSettingValueViolation(result, row.id, prefix, 0, 'setting_labels_invalid');
        return;
      }
      for (const field of Object.keys(item)) {
        if (!CLIENT_LABEL_FIELDS.has(field)) {
          addSettingValueViolation(
            result,
            row.id,
            `${prefix}.${field}`,
            field.length,
            'setting_labels_field',
          );
        }
      }
      const record = item as Record<string, unknown>;
      if (!CLIENT_LABEL_FAMILIES.has(String(record.family ?? ''))) {
        addSettingValueViolation(
          result,
          row.id,
          `${prefix}.family`,
          String(record.family ?? '').length,
          'setting_labels_family',
        );
      }
      if (!isStrictSentinel(String(record.label ?? ''))) {
        addSettingValueViolation(
          result,
          row.id,
          `${prefix}.label`,
          String(record.label ?? '').length,
          'setting_labels_label',
        );
      }
      if (typeof record.confirmed !== 'boolean') {
        addSettingValueViolation(
          result,
          row.id,
          `${prefix}.confirmed`,
          0,
          'setting_labels_confirmed',
        );
      }
    });
  },
};

export function auditAiEndpoints(db: Database): {
  rows_checked: number;
  violations: EndpointViolation[];
} {
  const result: { rows_checked: number; violations: EndpointViolation[] } = {
    rows_checked: 0,
    violations: [],
  };
  const statement = db.prepare(
    "SELECT rowid AS id, ai_endpoints AS value FROM resources WHERE ai_endpoints IS NOT NULL AND ai_endpoints != ''",
  );
  for (const row of statement.iterate()) {
    result.rows_checked += 1;
    let parsed;
    try {
      parsed = JSON.parse(String(row.value));
    } catch {
      result.violations.push({ id: row.id, category: 'ai_endpoints_invalid', keys: [] });
      continue;
    }
    if (!Array.isArray(parsed)) {
      result.violations.push({ id: row.id, category: 'ai_endpoints_invalid', keys: [] });
      continue;
    }
    for (const item of parsed) {
      const keys =
        item && typeof item === 'object' && !Array.isArray(item) ? Object.keys(item).sort() : [];
      if (keys.join(',') !== 'method,path,type') {
        result.violations.push({ id: row.id, category: 'ai_endpoints_keys', keys });
      }
    }
  }
  return result;
}

function hasUnsafeFixtureToken(value: unknown): boolean {
  if (typeof value !== 'string' || !FIXTURE_SUBSTRING_RE.test(value)) return false;
  return value
    .split(FIXTURE_TOKEN_SPLIT_RE)
    .some((token) => FIXTURE_SUBSTRING_RE.test(token) && !isStrictSentinel(token));
}

function countColumnHits(db: Database, table: string, column: string): number {
  const statement = db.prepare(
    `SELECT ${quote(column)} AS value FROM ${quote(table)} WHERE ${quote(column)} IS NOT NULL`,
  );
  let count = 0;
  for (const row of statement.iterate()) {
    if (hasUnsafeFixtureToken(row.value)) count += 1;
  }
  return count;
}

function countSettingHits(db: Database): number {
  const actions = SENSITIVE_COLUMN_ACTIONS.settings || {};
  const statement = db.prepare('SELECT key AS key, value AS value FROM settings');
  let count = 0;
  for (const row of statement.iterate()) {
    if (!['S', 'M', 'A'].includes(actions[String(row.key)])) continue;
    if (hasUnsafeFixtureToken(row.value)) count += 1;
  }
  return count;
}

export function auditFixtureShapes(db: Database): { hits: number; entries: FixtureShapeEntry[] } {
  const result: { hits: number; entries: FixtureShapeEntry[] } = { hits: 0, entries: [] };
  for (const table of TABLE_NAMES) {
    if (table === 'settings') continue;
    const actions = SENSITIVE_COLUMN_ACTIONS[table] || {};
    for (const [column, action] of Object.entries(actions)) {
      if (!['S', 'M', 'A'].includes(action)) continue;
      const count = countColumnHits(db, table, column);
      if (!count) continue;
      result.hits += count;
      result.entries.push({ table, column, count });
    }
  }
  const settings = countSettingHits(db);
  if (settings > 0) {
    result.hits += settings;
    result.entries.push({ table: 'settings', column: 'value', count: settings });
  }
  return result;
}
