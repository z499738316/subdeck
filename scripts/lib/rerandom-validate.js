import {
  assertCountsEqual,
  integrityReport,
  schemaHash,
  tableCounts,
  tableExists,
} from './migration-util.js';
import { isReservedSlug, isValidSlug } from '../../src/shared/slug.js';
import { RERANDOM_MARKER_SCHEMA, readRerandomMarker } from './rerandom-marker.js';

/*
 * 提交前校验：schema/行数/完整性 + 每个命名空间的合法、唯一、非保留字，
 * 以及 new != old、新集合 ∩ 旧集合 = ∅。错误只带表名与 id，不带 slug。
 */

function assertSlugRows(rows, label) {
  const seen = new Set();
  for (const row of rows) {
    const slug = String(row.slug ?? '');
    if (!isValidSlug(slug, 56) || isReservedSlug(slug) || seen.has(slug)) {
      throw new Error(`迁移后 ${label} 存在空值/非法/保留字/重复 slug（id=${row.id}）`);
    }
    seen.add(slug);
  }
}

function slugSet(rows) {
  return new Set(rows.map((row) => String(row.slug ?? '')));
}

function assertSetEquals(actual, expected, label) {
  if (actual.size !== expected.size) {
    throw new Error(`迁移后 ${label} 的 slug 集合与计划不一致`);
  }
  for (const slug of expected) {
    if (!actual.has(slug)) throw new Error(`迁移后 ${label} 的 slug 集合与计划不一致`);
  }
}

function namespaceGroups(namespaces) {
  const groups = [];
  for (const [name, namespace] of Object.entries(namespaces)) {
    if (name === 'mcp_members') {
      for (const [aggregationId, group] of Object.entries(namespace)) {
        groups.push([`mcp_members/${aggregationId}`, group]);
      }
      continue;
    }
    groups.push([name, namespace]);
  }
  return groups;
}

function assertNoOverlap(namespaces) {
  for (const [name, namespace] of namespaceGroups(namespaces)) {
    for (const slug of namespace.new) {
      if (namespace.old.has(slug)) {
        throw new Error(`迁移后命名空间 ${name} 的新值与旧值相交`);
      }
    }
  }
}

function assertEntriesChanged(entries) {
  for (const item of entries) {
    if (item.new_slug === item.old_slug) {
      throw new Error(`迁移未改变对象：${item.table} id=${item.id}`);
    }
  }
}

function familyValue(db) {
  if (!tableExists(db, 'settings')) return '';
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('family_status_page_slug');
  return String(row?.value ?? '');
}

function checkSharedNamespace(db, namespaces) {
  const resources = db.prepare('SELECT id, slug FROM resources ORDER BY id').all();
  const aggregates = db.prepare('SELECT id, slug FROM aggregates ORDER BY id').all();
  assertSlugRows(resources, 'resources');
  assertSlugRows(aggregates, 'aggregates');
  const combined = new Set([...slugSet(resources), ...slugSet(aggregates)]);
  if (combined.size !== resources.length + aggregates.length) {
    throw new Error('迁移后资源与聚合存在跨表重复 slug');
  }
  assertSetEquals(combined, namespaces.resource_aggregate.new, 'resource_aggregate');
}

function checkMcpNamespace(db, namespaces) {
  const servers = db.prepare('SELECT id, slug FROM mcp_servers ORDER BY id').all();
  const aggregations = db.prepare('SELECT id, slug FROM mcp_aggregations ORDER BY id').all();
  assertSlugRows(servers, 'mcp_servers');
  assertSlugRows(aggregations, 'mcp_aggregations');
  assertSetEquals(slugSet(servers), namespaces.mcp_servers.new, 'mcp_servers');
  assertSetEquals(slugSet(aggregations), namespaces.mcp_aggregations.new, 'mcp_aggregations');
  const members = db
    .prepare(
      'SELECT id, aggregation_id, slug FROM mcp_aggregation_servers ORDER BY aggregation_id, id',
    )
    .all();
  const groups = new Map();
  for (const row of members) {
    const key = Number(row.aggregation_id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  for (const [aggregationId, rows] of groups) {
    assertSlugRows(rows, 'mcp_aggregation_servers');
    assertSetEquals(slugSet(rows), namespaces.mcp_members[aggregationId].new, 'mcp_members');
  }
}

function checkFamily(db, namespaces) {
  const value = familyValue(db);
  const expected = namespaces.family?.new;
  if (expected && expected.size === 1) {
    const [slug] = expected;
    if (value !== slug) throw new Error('迁移后家庭状态页 slug 与计划不一致');
    if (!isValidSlug(value, 56) || isReservedSlug(value)) {
      throw new Error('迁移后家庭状态页 slug 非法或为保留字');
    }
    return;
  }
  if (value !== '') throw new Error('迁移后家庭状态页 slug 与计划不一致');
  const enabled = db
    .prepare("SELECT value FROM settings WHERE key = 'family_status_page_enabled'")
    .get();
  if (String(enabled?.value ?? '0') === '1') {
    throw new Error('迁移后家庭状态页启用但缺少 slug');
  }
}

export function countSettingsInserts(plan) {
  let inserts = 0;
  for (const entry of plan.entries) {
    if (!entry.insert) continue;
    if (entry.table !== 'settings') throw new Error(`未知的插入目标表：${String(entry.table)}`);
    inserts += 1;
  }
  return inserts;
}

function expectedCounts(countsBefore, settingsInserted) {
  const expected = { ...countsBefore };
  if (settingsInserted) expected.settings = Number(countsBefore.settings || 0) + settingsInserted;
  return expected;
}

/** 数据写入与标记写入前的校验：仅允许家庭状态页补行导致 settings 增加。 */
export function validateRerandomData({ db, plan, schemaBefore, countsBefore }) {
  if (schemaHash(db) !== schemaBefore) throw new Error('迁移过程中 schema 发生变化');
  assertCountsEqual(expectedCounts(countsBefore, countSettingsInserts(plan)), tableCounts(db));
  const integrity = integrityReport(db);
  if (integrity.integrity !== 'ok') throw new Error('迁移后 integrity_check 未通过');
  if (integrity.foreign_keys !== 'ok') throw new Error('迁移后 foreign_key_check 存在冲突');
  assertEntriesChanged(plan.entries);
  assertNoOverlap(plan.namespaces);
  checkSharedNamespace(db, plan.namespaces);
  checkMcpNamespace(db, plan.namespaces);
  checkFamily(db, plan.namespaces);
  return integrity;
}

/** 标记写入后的校验：首次 apply 增加 marker 行与家庭状态页插入行，其余表不变。 */
export function validateMarkerWritten({
  db,
  marker,
  markerInserted,
  settingsInserted = 0,
  countsBefore,
  schemaBefore,
}) {
  if (schemaHash(db) !== schemaBefore) throw new Error('写入标记时 schema 发生变化');
  const markerRow = readRerandomMarker(db);
  if (!markerRow.present || !markerRow.valid) throw new Error('重随机标记未正确写入');
  if (markerRow.parsed.schema !== RERANDOM_MARKER_SCHEMA) {
    throw new Error('重随机标记 schema 异常');
  }
  if (markerRow.parsed.run_id !== marker.run_id) throw new Error('重随机标记 run_id 不一致');
  if (markerRow.parsed.forced !== marker.forced) throw new Error('重随机标记 forced 不一致');
  if (markerRow.parsed.summary.objects !== marker.summary.objects) {
    throw new Error('重随机标记对象计数不一致');
  }
  const countsAfter = tableCounts(db);
  const expectedSettings =
    Number(countsBefore.settings || 0) + settingsInserted + (markerInserted ? 1 : 0);
  if (Number(countsAfter.settings || 0) !== expectedSettings) {
    throw new Error('迁移后 settings 行数不符合预期（marker）');
  }
  const filteredBefore = { ...countsBefore };
  const filteredAfter = { ...countsAfter };
  delete filteredBefore.settings;
  delete filteredAfter.settings;
  assertCountsEqual(filteredBefore, filteredAfter);
  return countsAfter;
}
