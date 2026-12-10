/*
 * 迁移报告（B2-AC-03/07 / R14）。
 *
 * 只写表/列名、计数与 SHA256 摘要；不写密钥、密文/明文、真实 slug/域名/路径。
 */
import fs from 'node:fs';
import path from 'node:path';
import { PlatformError } from '../errors.js';
import { assertAbsolutePath } from '../database-file.js';
import { COPY_TABLES, SETTINGS_TABLE } from './mapping.js';
import { LEGACY_SETTING_MARKERS, RESET_TABLES, SKIP_TABLES, SOURCE_TABLES } from './plan.js';

/** @typedef {{ column: string, action: 'copy' }} MappingColumn */
/**
 * @typedef {{ mode: 'copy', columns: MappingColumn[], dropped_columns: readonly string[] }
 *   | { mode: 'settings', columns: MappingColumn[], skipped_markers: readonly string[] }
 *   | { mode: 'reset', reason: 'derived_or_history' }
 *   | { mode: 'skip', reason: 'legacy_family' }
 *   | { mode: 'unknown' }} MappingEntry
 */
/** @typedef {{ copied: number, skipped: number, unknownKeys: string[] }} SettingsSummary */
/** @typedef {{ invalid: number, byTable: Record<string, number> }} DerivedJsonSummary */
/**
 * @typedef {object} BuildReportInput
 * @property {string} status 迁移状态（migrated / already_migrated）
 * @property {string} sourceSha256 源库主文件 SHA256
 * @property {number} sourceSize 源库字节数
 * @property {Record<string, number>} [counts] 复制表计数
 * @property {Record<string, number>} [resetCounts] 重置表源行数
 * @property {DerivedJsonSummary} [derivedJson] 派生 JSON 抽样计数
 * @property {SettingsSummary} [settings] settings 复制摘要
 * @property {Record<string, unknown>} [hashes] 集合 SHA256/计数
 * @property {Record<string, unknown>} [checks] 迁移后校验结果
 */

/**
 * @param {string} table 表名
 * @returns {MappingEntry}
 */
function mappingEntry(table) {
  const spec = COPY_TABLES[table];
  if (spec) {
    return {
      mode: 'copy',
      columns: spec.columns.map((column) => ({
        column,
        action: 'copy',
      })),
      dropped_columns: spec.dropped,
    };
  }
  if (table === 'settings') {
    return {
      mode: 'settings',
      columns: SETTINGS_TABLE.columns.map((column) => ({ column, action: 'copy' })),
      skipped_markers: LEGACY_SETTING_MARKERS,
    };
  }
  if (RESET_TABLES.includes(table)) return { mode: 'reset', reason: 'derived_or_history' };
  if (SKIP_TABLES.includes(table)) return { mode: 'skip', reason: 'legacy_family' };
  return { mode: 'unknown' };
}

export const KNOWN_LIMITATIONS = Object.freeze([
  '17 张派生/历史表默认重置（缓存/体检/采样/访问日志/通知投递等）',
  '会话不保留：旧进程会话无法迁移，升级后首次需重新登录（3.0 起会话持久化）',
  'family_services / family_service_checks 不迁移',
  'resources.ai_key / resources.access_token / aggregates.cached_content / cached_at 不迁移',
  '.js 迁移明确拒绝（MIGRATION_JS_UNSUPPORTED）',
  '未做 secret.key 轮换/全量重加密',
  'hosts.last_sample_json 无效时置空并计数',
]);

/** @returns {Record<string, MappingEntry>} 全表映射摘要 */
export function buildMappingTable() {
  /** @type {Record<string, MappingEntry>} */
  const table = {};
  for (const name of SOURCE_TABLES) table[name] = mappingEntry(name);
  return table;
}

/**
 * @param {BuildReportInput} input 迁移结果摘要
 */
export function buildReport({
  status,
  sourceSha256,
  sourceSize,
  counts,
  resetCounts,
  derivedJson,
  settings,
  hashes,
  checks,
}) {
  return {
    schema: 'subdeck.migration-report',
    version: 1,
    generated_at: new Date().toISOString(),
    status,
    source: {
      sha256: sourceSha256,
      size_bytes: sourceSize,
      table_count: SOURCE_TABLES.length,
    },
    target: {
      baseline_version: '001',
      schema_origin: 'migrated-2.10.2',
    },
    counts: {
      copy: counts ?? {},
      reset_source_rows: resetCounts ?? {},
      audit_logs: counts?.audit_logs ?? 0,
      settings: settings ? { copied: settings.copied, skipped_markers: settings.skipped } : null,
    },
    settings_keys: settings ? settings.unknownKeys : [],
    derived_json: derivedJson ?? { invalid: 0, byTable: {} },
    hashes: hashes ?? {},
    checks: checks ?? {},
    limitations: KNOWN_LIMITATIONS,
    mapping: buildMappingTable(),
  };
}

/**
 * @param {string} reportPath 报告文件绝对路径
 * @param {ReturnType<typeof buildReport>} report 报告内容
 * @returns {string} 写入的报告路径
 */
export function writeReport(reportPath, report) {
  assertAbsolutePath(reportPath, 'reportPath');
  const parent = path.dirname(reportPath);
  if (!fs.existsSync(parent)) {
    throw new PlatformError('MIGRATOR_REPORT_PATH_INVALID', '报告父目录不存在');
  }
  try {
    fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
    fs.chmodSync(reportPath, 0o600);
  } catch (err) {
    throw new PlatformError('MIGRATOR_REPORT_WRITE_FAILED', '写入迁移报告失败', { cause: err });
  }
  return reportPath;
}
