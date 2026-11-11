import fs from 'node:fs';
import { checkpointWal, jsonParseError, openReadOnly, sha256File } from './migration-util.js';
import { isReservedSlug, isValidSlug } from '../../src/shared/slug.js';
import { enrichEntries } from './slug-report.js';
import { readRerandomMarker } from './rerandom-marker.js';
import {
  finalizeRerandomMarkdownFile,
  finalizeRerandomReportFiles,
  findPendingRerandomReports,
} from './rerandom-report-files.js';

/*
 * --recover：只修复“事务已提交但报告未落盘”的产物。
 * 不写 DB、不改 marker；临时报告必须与当前库的 slug 和 marker run_id 完全一致。
 */

const SLUG_TABLES = new Set([
  'resources',
  'aggregates',
  'mcp_servers',
  'mcp_aggregations',
  'mcp_aggregation_servers',
]);

function nullable(value) {
  return value === null || value === undefined ? null : String(value);
}

/**
 * 恢复报告是 old→new 映射的唯一副本，必须 0600 且属主为当前进程用户。
 * 无法证明 old_slug 等于迁移前真值仍是已知残余（见 README 与 03-dev）。
 */
function assertTrustedReport(filePath) {
  const untrusted = () => {
    const error = new Error(`拒绝恢复权限/属主不可信的临时报告：${filePath}`);
    error.code = 'RECOVER_REPORT_UNTRUSTED';
    return error;
  };
  const stat = fs.lstatSync(filePath);
  if (stat.isSymbolicLink() || !stat.isFile()) throw untrusted();
  if ((stat.mode & 0o177) !== 0) throw untrusted();
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) throw untrusted();
}

function readReportFile(filePath) {
  assertTrustedReport(filePath);
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    throw jsonParseError(filePath, err, { prefix: 'R3 临时报告无法解析：' });
  }
}

/**
 * --recover 只消费 mode=apply 的报告。report 模式残留说明数据库未迁移：
 * 报告 JSON 仍可作为 --plan，Markdown 需重跑 --report；不自动改名/删除。
 */
function assertReportModeActionable(report, filePath) {
  if (report?.mode !== 'report') return;
  const error = new Error(
    `该 R3 报告是 --report 模式（数据库未迁移）：报告 JSON 可继续作为 --plan，Markdown 需重跑 --report；--recover 不改名、不删除残留：${filePath}`,
  );
  error.code = 'RECOVER_REPORT_MODE';
  throw error;
}

function verifyEntryShape(entry) {
  const newSlug = String(entry.new_slug ?? '');
  const oldSlug = String(entry.old_slug ?? '');
  if (!entry.insert && entry.table !== 'settings' && !oldSlug) {
    throw new Error(`临时 R3 报告缺少 old_slug（${entry.table}），拒绝恢复`);
  }
  if (!isValidSlug(newSlug, 56) || isReservedSlug(newSlug) || newSlug === oldSlug) {
    throw new Error(`临时 R3 报告含非法/保留/未变化的 new_slug（${entry.table}），拒绝恢复`);
  }
  const enriched = enrichEntries([entry])[0];
  if (
    nullable(entry.old_path) !== nullable(enriched.old_path) ||
    nullable(entry.new_path) !== nullable(enriched.new_path) ||
    String(entry.client_action ?? '') !== String(enriched.client_action ?? '')
  ) {
    throw new Error(`临时 R3 报告路径与规则不一致（${entry.table}），拒绝恢复`);
  }
}

function entryKey(entry) {
  if (entry.table === 'settings') return `settings:${entry.key}`;
  if (entry.table === 'mcp_aggregation_servers') {
    return `${entry.table}:${entry.aggregation_id}:${entry.id}`;
  }
  return `${entry.table}:${entry.id}`;
}

function currentSlugFor(db, entry) {
  if (entry.table === 'settings') {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(entry.key);
    return String(row?.value ?? '');
  }
  if (!SLUG_TABLES.has(entry.table)) {
    throw new Error(`临时 R3 报告包含未知表：${String(entry.table)}，拒绝恢复`);
  }
  const row = db.prepare(`SELECT slug FROM "${entry.table}" WHERE id = ?`).get(entry.id);
  return String(row?.slug ?? '');
}

function verifyReport(db, report) {
  if (report?.schema !== 'subdeck.slug-rerandom' || report.mode !== 'apply') {
    throw new Error('临时 R3 报告格式不正确，拒绝恢复');
  }
  if (!Array.isArray(report.entries) || report.summary?.objects !== report.entries.length) {
    throw new Error('临时 R3 报告条目计数不一致，拒绝恢复');
  }
  const marker = readRerandomMarker(db);
  if (!marker.present || !marker.valid) {
    throw new Error('数据库缺少有效的 R3 marker，拒绝恢复');
  }
  if (report.marker?.run_id !== marker.parsed.run_id) {
    throw new Error('临时 R3 报告与数据库 marker run_id 不一致，拒绝恢复');
  }
  if (report.marker?.objects !== report.entries.length) {
    throw new Error('临时 R3 报告 marker 对象计数不一致，拒绝恢复');
  }
  const seen = new Set();
  const oldSlugs = new Set();
  const newSlugs = new Set();
  for (const entry of report.entries) {
    const key = entryKey(entry);
    if (seen.has(key)) throw new Error('临时 R3 报告含重复条目，拒绝恢复');
    seen.add(key);
    verifyEntryShape(entry);
    if (entry.old_slug) oldSlugs.add(String(entry.old_slug));
    if (entry.new_slug) newSlugs.add(String(entry.new_slug));
    if (currentSlugFor(db, entry) !== entry.new_slug) {
      throw new Error(`临时 R3 报告与当前数据库不一致（${entry.table} id=${entry.id}），拒绝恢复`);
    }
  }
  for (const slug of newSlugs) {
    if (oldSlugs.has(slug)) {
      throw new Error('临时 R3 报告的新值与旧值集合相交，拒绝恢复');
    }
  }
  return marker;
}

function pickFiles(pending, jsonItem) {
  return {
    jsonPath: jsonItem.final,
    markdownPath: jsonItem.final.replace(/\.json$/, '.md'),
    tempJson: jsonItem.temp,
    tempMarkdown:
      pending.markdown.find((item) => item.final === jsonItem.final.replace(/\.json$/, '.md'))
        ?.temp || '',
  };
}

export function recoverPendingRerandomReport({ dbPath, workspaceRoot }) {
  const pending = findPendingRerandomReports(workspaceRoot);
  if (!pending.json.length && !pending.markdown.length) {
    if (pending.reserved.length) {
      // N7/N9：只有空占位（进程在事务前/写临时报告前中断）时没有可校验的映射，
      // 不做任何删除；明确告知人工确认后清理，避免误删他人报告。
      const error = new Error(
        `只发现空占位报告文件（没有可恢复的临时报告）：${pending.reserved.join('、')}；请人工确认后清理`,
      );
      error.code = 'RECOVER_PLACEHOLDER_ONLY';
      throw error;
    }
    throw new Error('未找到待恢复的 R3 报告临时文件（无需恢复）');
  }
  if (pending.json.length > 1) {
    throw new Error('存在多个待恢复的 R3 报告，请先人工确认后再恢复');
  }
  if (!pending.json.length && pending.markdown.length > 1) {
    throw new Error('存在多个待恢复的 R3 报告 Markdown，请先人工确认后再恢复');
  }
  const tempJson = pending.json.length === 1 ? pending.json[0].temp : '';
  const jsonFinal =
    pending.json.length === 1
      ? pending.json[0].final
      : pending.markdown[0].final.replace(/\.md$/, '.json');
  // 先只读判定 mode：report 模式残留直接给出指引，不 checkpoint、不改名、不删除。
  const report = readReportFile(tempJson || jsonFinal);
  assertReportModeActionable(report, tempJson || jsonFinal);
  checkpointWal(dbPath, { label: '--recover' });
  const shaAfter = sha256File(dbPath);
  const db = openReadOnly(dbPath);
  try {
    if (pending.json.length === 1) {
      const files = pickFiles(pending, pending.json[0]);
      verifyReport(db, report);
      return { report, shaAfter, ...finalizeRerandomReportFiles(files, shaAfter) };
    }
    const markdownFinal = pending.markdown[0].final;
    verifyReport(db, report);
    finalizeRerandomMarkdownFile({
      markdownPath: markdownFinal,
      tempMarkdown: pending.markdown[0].temp,
      report,
    });
    return { report, shaAfter, report_path: jsonFinal, report_markdown_path: markdownFinal };
  } finally {
    db.close();
  }
}
