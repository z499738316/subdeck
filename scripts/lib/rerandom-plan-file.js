import crypto from 'node:crypto';
import fs from 'node:fs';
import { isReservedSlug, isValidSlug } from '../../src/shared/slug.js';
import { jsonParseError } from './migration-util.js';
import { enrichEntries } from './slug-report.js';
import { planRerandomFromSource } from './rerandom-plan.js';

/*
 * 冻结计划（--plan）：把 --report 的 JSON 当作唯一事实来源。
 *
 * 备份前逐条校验报告与当前 DB 源完全一致，并校验 new_slug 的格式、前缀、
 * 唯一性与新旧集合不交；任何不一致都在备份/事务前非零中止。事务内会用
 * 同一份冻结计划再校验一次，禁止重新随机。
 *
 * 生产 apply 还要求 --plan-sha256 与文件原始字节一致，防止合法 new_slug
 * 被替换成另一组同样合法但不曾审阅的值。
 */

export const RERANDOM_PLAN_SCHEMA = 'subdeck.slug-rerandom';
const PLAN_VERSION = 1;
export const MAX_PLAN_BYTES = 32 * 1024 * 1024;

function fail(message) {
  throw new Error(`冻结计划校验失败：${message}`);
}

function planError(code, message) {
  const error = new Error(`${message}（${code}）`);
  error.code = code;
  return error;
}

function normalizeText(value) {
  return value === null || value === undefined ? '' : String(value);
}

function nullableText(value) {
  return value === null || value === undefined ? null : String(value);
}

function identityKey(entry) {
  if (entry.table === 'settings') return `settings:${normalizeText(entry.key)}`;
  if (entry.table === 'mcp_aggregation_servers') {
    return `${entry.table}:${Number(entry.aggregation_id)}:${Number(entry.id)}`;
  }
  return `${entry.table}:${Number(entry.id)}`;
}

function namespaceKey(entry) {
  if (entry.namespace === 'mcp_members') {
    return `${entry.namespace}:${Number(entry.aggregation_id)}`;
  }
  return String(entry.namespace);
}

function compareIdentity(actual, expected) {
  if (normalizeText(actual.namespace) !== normalizeText(expected.namespace)) {
    fail(`namespace 与当前数据库不一致（${expected.table} id=${expected.id}）`);
  }
  if (actual.table !== expected.table) fail('table 与当前数据库不一致');
  if (expected.table === 'settings') {
    if (actual.id !== null && actual.id !== undefined) fail('settings 条目 id 必须为空');
    if (normalizeText(actual.key) !== normalizeText(expected.key)) {
      fail('settings key 与当前数据库不一致');
    }
  } else if (Number(actual.id) !== Number(expected.id)) {
    fail(`id 与当前数据库不一致（${expected.table}）`);
  }
  if (normalizeText(actual.kind) !== normalizeText(expected.kind)) {
    fail(`kind 与当前数据库不一致（${expected.table} id=${expected.id}）`);
  }
  if (normalizeText(actual.rule_type) !== normalizeText(expected.rule_type)) {
    fail(`rule_type 与当前数据库不一致（${expected.table} id=${expected.id}）`);
  }
  if (normalizeText(actual.old_slug) !== normalizeText(expected.old_slug)) {
    fail(`old_slug 与当前数据库不一致（${expected.table} id=${expected.id}）`);
  }
  if (expected.table === 'aggregates' && Boolean(actual.hidden) !== Boolean(expected.hidden)) {
    fail(`hidden 与当前数据库不一致（aggregates id=${expected.id}）`);
  }
  if (expected.table === 'mcp_aggregation_servers') {
    if (Number(actual.aggregation_id) !== Number(expected.aggregation_id)) {
      fail(`aggregation_id 与当前数据库不一致（mcp_aggregation_servers id=${expected.id}）`);
    }
  }
}

function validateNewSlug(actual, expected) {
  const newSlug = normalizeText(actual.new_slug);
  const oldSlug = normalizeText(expected.old_slug);
  const prefix = normalizeText(expected.new_slug).replace(/-[a-z0-9]{8}$/, '');
  const suffix = newSlug.startsWith(`${prefix}-`) ? newSlug.slice(prefix.length + 1) : '';
  if (
    !isValidSlug(newSlug, 56) ||
    isReservedSlug(newSlug) ||
    newSlug === oldSlug ||
    !/^[a-z0-9]{8}$/.test(suffix)
  ) {
    fail(`new_slug 非法/保留/未变化/前缀不符（${expected.table} id=${expected.id}）`);
  }
}

function validatePaths(actual, expected) {
  const enriched = enrichEntries([
    {
      ...expected,
      old_slug: expected.old_slug,
      new_slug: normalizeText(actual.new_slug),
    },
  ])[0];
  if (
    nullableText(actual.old_path) !== nullableText(enriched.old_path) ||
    nullableText(actual.new_path) !== nullableText(enriched.new_path) ||
    normalizeText(actual.client_action) !== normalizeText(enriched.client_action)
  ) {
    fail(`路径/客户端动作与计划规则不一致（${expected.table} id=${expected.id}）`);
  }
}

function collectNewSlug(actual, expected, newSets) {
  const key = namespaceKey(expected);
  if (!newSets.has(key)) newSets.set(key, new Set());
  const set = newSets.get(key);
  const newSlug = normalizeText(actual.new_slug);
  if (set.has(newSlug)) fail(`new_slug 在命名空间内重复（${expected.table} id=${expected.id}）`);
  set.add(newSlug);
}

function buildNamespaces(expectedPlan, newSets) {
  const result = {};
  for (const name of ['resource_aggregate', 'mcp_servers', 'mcp_aggregations']) {
    result[name] = {
      old: expectedPlan.namespaces[name]?.old || new Set(),
      new: newSets.get(name) || new Set(),
    };
  }
  result.mcp_members = {};
  for (const [aggregationId, group] of Object.entries(expectedPlan.namespaces.mcp_members || {})) {
    result.mcp_members[aggregationId] = {
      old: group.old,
      new: newSets.get(`mcp_members:${aggregationId}`) || new Set(),
    };
  }
  if (expectedPlan.namespaces.family) {
    result.family = {
      old: expectedPlan.namespaces.family.old,
      new: newSets.get('family') || new Set(),
    };
  }
  return result;
}

function assertNoOverlap(namespaces) {
  const groups = [];
  for (const [name, namespace] of Object.entries(namespaces)) {
    if (name === 'mcp_members') {
      for (const [aggregationId, group] of Object.entries(namespace)) {
        groups.push([`mcp_members/${aggregationId}`, group]);
      }
    } else {
      groups.push([name, namespace]);
    }
  }
  for (const [name, group] of groups) {
    for (const slug of group.new) {
      if (group.old.has(slug)) fail(`命名空间 ${name} 的新值与旧值相交`);
    }
  }
}

function internalEntry(expected, actual) {
  return {
    namespace: expected.namespace,
    table: expected.table,
    ...(expected.table === 'settings' ? { key: expected.key } : {}),
    id: expected.id,
    kind: expected.kind,
    rule_type: normalizeText(expected.rule_type),
    ...(expected.aggregation_id ? { aggregation_id: expected.aggregation_id } : {}),
    ...(expected.table === 'aggregates' ? { hidden: Boolean(expected.hidden) } : {}),
    old_slug: normalizeText(expected.old_slug),
    new_slug: normalizeText(actual.new_slug),
    action: 'update',
    reason: expected.reason || 'rerandom',
    ...(expected.insert ? { insert: true } : {}),
  };
}

/** 副本模式的宽权限/属主只告警；生产模式在读取前已经硬拒绝。 */
function planWarnings(stat, production, ownerMismatch) {
  const warnings = [];
  if (production) return warnings;
  if ((stat.mode & 0o077) !== 0) {
    warnings.push({
      code: 'PLAN_FILE_MODE',
      table: 'plan',
      id: null,
      message: `计划文件权限 ${(stat.mode & 0o777).toString(8)} 宽于 0600，请先收紧`,
    });
  }
  if (ownerMismatch) {
    warnings.push({
      code: 'PLAN_FILE_OWNER',
      table: 'plan',
      id: null,
      message: `计划文件属主 uid=${stat.uid} 不是当前用户（uid=${process.getuid()}），副本演练继续但请确认来源可信`,
    });
  }
  return warnings;
}

/** 读取报告文件作为计划；校验普通文件、大小、生产权限与原始字节 sha256。 */
export function loadFrozenPlan(filePath, { production = false } = {}) {
  const stat = fs.lstatSync(filePath);
  if (stat.isSymbolicLink() || !stat.isFile()) fail('--plan 必须是普通文件且非符号链接');
  if (stat.size > MAX_PLAN_BYTES) {
    throw planError('PLAN_FILE_TOO_LARGE', `--plan 超过 ${MAX_PLAN_BYTES} 字节上限`);
  }
  if (production && (stat.mode & 0o077) !== 0) {
    throw planError(
      'PLAN_FILE_MODE',
      `生产 apply 要求 --plan 权限不宽于 0600，当前为 ${(stat.mode & 0o777).toString(8).padStart(3, '0')}`,
    );
  }
  // N11：生产 apply 必须由计划文件的属主执行，避免他人预置“合法但未审阅”的计划。
  const ownerMismatch = typeof process.getuid === 'function' && stat.uid !== process.getuid();
  if (production && ownerMismatch) {
    throw planError(
      'PLAN_FILE_OWNER',
      `生产 apply 要求 --plan 属主为当前执行用户（uid=${process.getuid()}），实际 uid=${stat.uid}`,
    );
  }
  const buffer = fs.readFileSync(filePath);
  if (buffer.length > MAX_PLAN_BYTES) {
    throw planError('PLAN_FILE_TOO_LARGE', `--plan 超过 ${MAX_PLAN_BYTES} 字节上限`);
  }
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  let parsed;
  try {
    parsed = JSON.parse(buffer.toString('utf8'));
  } catch (err) {
    throw jsonParseError(filePath, err, { prefix: '冻结计划校验失败：' });
  }
  if (parsed?.schema !== RERANDOM_PLAN_SCHEMA || parsed.version !== PLAN_VERSION) {
    fail(`schema/version 必须是 ${RERANDOM_PLAN_SCHEMA} v${PLAN_VERSION}`);
  }
  if (parsed.mode !== 'report') fail('--plan 必须来自 --report 模式报告');
  if (!Array.isArray(parsed.entries)) fail('entries 必须是数组');
  if (parsed.summary?.objects !== parsed.entries.length)
    fail('summary.objects 与 entries 数量不一致');
  for (const entry of parsed.entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) fail('entries 含非法条目');
    if (entry.action !== 'update') fail('冻结计划只允许 action=update');
  }
  const warnings = planWarnings(stat, production, ownerMismatch);
  return { report: parsed, warnings, sha256 };
}

function mappingKey(aggregationId, oldPrefix, newPrefix) {
  return `${Number(aggregationId)}:${String(oldPrefix).replace(/__$/, '')}:${String(newPrefix).replace(/__$/, '')}`;
}

function assertPrefixPair(record, label) {
  if (Boolean(record.old_prefix) !== Boolean(record.new_prefix)) {
    fail(`${label} 的 old_prefix/new_prefix 必须成对出现`);
  }
}

function validatePrefixChanges(frozen, changes) {
  const prefixChanges = frozen.report.mcp_tool_prefix_changes;
  if (!Array.isArray(prefixChanges) || prefixChanges.length !== changes.size) {
    fail('mcp_tool_prefix_changes 与冻结条目不一致');
  }
  const seen = new Set();
  for (const change of prefixChanges) {
    assertPrefixPair(change, 'mcp_tool_prefix_changes');
    const key = mappingKey(change.aggregation_id, change.old_prefix, change.new_prefix);
    if (seen.has(key) || !changes.has(key)) {
      fail('mcp_tool_prefix_changes 与冻结条目不一致');
    }
    seen.add(key);
  }
}

function validateScopeRewrites(frozen, changes) {
  const rewrites = frozen.report.mcp_tool_scope_rewrites;
  if (!Array.isArray(rewrites)) fail('mcp_tool_scope_rewrites 必须是数组');
  const seen = new Set();
  for (const rewrite of rewrites) {
    assertPrefixPair(rewrite, 'mcp_tool_scope_rewrites');
    // 未匹配条目保留原 toolScope，不涉及前缀映射。
    if (!rewrite.old_prefix && !rewrite.new_prefix) continue;
    const key = mappingKey(rewrite.aggregation_id, rewrite.old_prefix, rewrite.new_prefix);
    if (seen.has(key) || !changes.has(key)) {
      fail('mcp_tool_scope_rewrites 与冻结前缀映射不一致');
    }
    seen.add(key);
  }
}

function validatePlanMappings(frozen, entries) {
  const changes = new Map(
    entries
      .filter((entry) => entry.table === 'mcp_aggregation_servers')
      .map((entry) => [
        mappingKey(entry.aggregation_id, `${entry.old_slug}__`, `${entry.new_slug}__`),
        entry,
      ]),
  );
  validatePrefixChanges(frozen, changes);
  validateScopeRewrites(frozen, changes);
}

/** 用当前 DB 源逐条校验冻结计划，返回可直接写入的内部计划。 */
export function validateFrozenPlanAgainstSource(frozen, source) {
  const expectedPlan = planRerandomFromSource(source);
  const byKey = new Map(expectedPlan.entries.map((entry) => [identityKey(entry), entry]));
  const reportEntries = frozen.report.entries;
  if (reportEntries.length !== expectedPlan.entries.length) {
    fail('条目数量与当前数据库不一致（可能有新增/删除对象）');
  }
  const seen = new Set();
  const newSets = new Map();
  const entries = [];
  for (const actual of reportEntries) {
    const key = identityKey(actual);
    if (seen.has(key)) fail(`条目重复（${actual.table}）`);
    seen.add(key);
    const expected = byKey.get(key);
    if (!expected) fail(`条目不属于当前数据库（${actual.table}）`);
    compareIdentity(actual, expected);
    validateNewSlug(actual, expected);
    validatePaths(actual, expected);
    collectNewSlug(actual, expected, newSets);
    entries.push(internalEntry(expected, actual));
  }
  if (seen.size !== expectedPlan.entries.length) fail('缺少当前数据库中的对象条目');
  validatePlanMappings(frozen, entries);
  const namespaces = buildNamespaces(expectedPlan, newSets);
  assertNoOverlap(namespaces);
  return { entries, namespaces };
}

export const frozenPlanWarnings = (loaded) => loaded.warnings;
