import fs from 'node:fs';
import { openReadOnly, sha256File } from './migration-util.js';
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
  for (const entry of report.entries) {
    if (currentSlugFor(db, entry) !== entry.new_slug) {
      throw new Error(`临时 R3 报告与当前数据库不一致（${entry.table} id=${entry.id}），拒绝恢复`);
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
    throw new Error('未找到待恢复的 R3 报告临时文件（无需恢复）');
  }
  if (pending.json.length > 1) {
    throw new Error('存在多个待恢复的 R3 报告，请先人工确认后再恢复');
  }
  if (!pending.json.length && pending.markdown.length > 1) {
    throw new Error('存在多个待恢复的 R3 报告 Markdown，请先人工确认后再恢复');
  }
  const db = openReadOnly(dbPath);
  try {
    const shaAfter = sha256File(dbPath);
    if (pending.json.length === 1) {
      const files = pickFiles(pending, pending.json[0]);
      const report = JSON.parse(fs.readFileSync(files.tempJson, 'utf8'));
      verifyReport(db, report);
      return { report, shaAfter, ...finalizeRerandomReportFiles(files, shaAfter) };
    }
    const markdownFinal = pending.markdown[0].final;
    const jsonFinal = markdownFinal.replace(/\.md$/, '.json');
    const report = JSON.parse(fs.readFileSync(jsonFinal, 'utf8'));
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
