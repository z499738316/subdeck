// C1 内容审计：raw/YAML 残留 token 与键名、S 标记 JSON 列、ai_endpoints、fixture 子串形状。
import {
  OPML_STRUCTURAL_WORDS,
  SAFE_STRUCTURAL_KEYS,
  residualTokens,
} from './mask-raw-content.mjs';
import { normalizeKey } from './key-policy.mjs';
import { isStrictSentinel } from './sentinel.mjs';
import { auditJsonValue, hashPrefix } from './audit-json.mjs';
import { isPublicModelName } from './deterministic.mjs';
import { SENSITIVE_COLUMN_ACTIONS, TABLE_NAMES } from './constants.mjs';

const RESOURCE_JSON_KINDS = new Set(['tvbox_json', 'legado_book_source', 'ai_model']);
const FIXTURE_SUBSTRING_RE = /fixture|sdtest_|SubDeckFixture/i;
const FIXTURE_TOKEN_SPLIT_RE = /[^A-Za-z0-9_./-]+/;
const JSON_COLUMNS = {
  resources: ['content', 'ai_endpoints', 'ai_type_config', 'ai_limits'],
  aggregates: ['config', 'rule_policies', 'options'],
  aggregate_versions: ['config_json'],
  tvbox_cache: ['content'],
  aggregate_tvbox_cache: ['content'],
  access_logs: ['detail'],
  audit_logs: ['detail'],
  mcp_tool_cache: ['tools_json'],
};

function quote(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function extractRawKey(line) {
  const text = String(line).trim();
  if (!text || /^[#<]/.test(text)) return '';
  const stripped = text.replace(/^-\s+/, '');
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(stripped)) return '';
  const match = stripped.match(/^(["']?)([A-Za-z_][A-Za-z0-9_.-]*)\1\s*:/);
  return match ? match[2] : '';
}

function pushKey(list, table, column, id, key) {
  list.push({
    table,
    column,
    id,
    key,
    length: key.length,
    hash_prefix: hashPrefix(key),
  });
}

export function auditRawContent(db) {
  const result = { rows_checked: 0, violations: [], keys: [] };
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

function auditOneJson(value, table, column, id) {
  try {
    return auditJsonValue(JSON.parse(value), { table, column, id });
  } catch {
    return {
      violations: [{ table, column, id, category: 'json_parse_error' }],
      keys: [],
    };
  }
}

export function auditJsonContent(db) {
  const result = { values_checked: 0, violations: [], keys: [] };
  for (const [table, columns] of Object.entries(JSON_COLUMNS)) {
    for (const column of columns) {
      const extra = table === 'resources' && column === 'content' ? ', kind AS kind' : '';
      const statement = db.prepare(
        `SELECT rowid AS id${extra}, ${quote(column)} AS value FROM ${quote(table)}`,
      );
      for (const row of statement.iterate()) {
        if (typeof row.value !== 'string' || !row.value.trim()) continue;
        if (table === 'resources' && column === 'content' && !RESOURCE_JSON_KINDS.has(row.kind)) {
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

function addSettingValueViolation(result, id, key, length, category) {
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
export function auditSettingsValues(db) {
  const result = { values_checked: 0, violations: [] };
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
  auditClientLabels(parsed, row, result) {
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
      if (!CLIENT_LABEL_FAMILIES.has(String(item.family ?? ''))) {
        addSettingValueViolation(
          result,
          row.id,
          `${prefix}.family`,
          String(item.family ?? '').length,
          'setting_labels_family',
        );
      }
      if (!isStrictSentinel(String(item.label ?? ''))) {
        addSettingValueViolation(
          result,
          row.id,
          `${prefix}.label`,
          String(item.label ?? '').length,
          'setting_labels_label',
        );
      }
      if (typeof item.confirmed !== 'boolean') {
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

export function auditAiEndpoints(db) {
  const result = { rows_checked: 0, violations: [] };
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

function hasUnsafeFixtureToken(value) {
  if (typeof value !== 'string' || !FIXTURE_SUBSTRING_RE.test(value)) return false;
  return value
    .split(FIXTURE_TOKEN_SPLIT_RE)
    .some((token) => FIXTURE_SUBSTRING_RE.test(token) && !isStrictSentinel(token));
}

function countColumnHits(db, table, column) {
  const statement = db.prepare(
    `SELECT ${quote(column)} AS value FROM ${quote(table)} WHERE ${quote(column)} IS NOT NULL`,
  );
  let count = 0;
  for (const row of statement.iterate()) {
    if (hasUnsafeFixtureToken(row.value)) count += 1;
  }
  return count;
}

function countSettingHits(db) {
  const actions = SENSITIVE_COLUMN_ACTIONS.settings || {};
  const statement = db.prepare('SELECT key AS key, value AS value FROM settings');
  let count = 0;
  for (const row of statement.iterate()) {
    if (!['S', 'M', 'A'].includes(actions[row.key])) continue;
    if (hasUnsafeFixtureToken(row.value)) count += 1;
  }
  return count;
}

export function auditFixtureShapes(db) {
  const result = { hits: 0, entries: [] };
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
