import fs from 'node:fs';
import path from 'node:path';
import {
  chmodPrivateFile,
  jsonParseError,
  randomId,
  uniquePath,
  writePrivateTemp,
} from './migration-util.js';
import { renderMarkdown } from './slug-report.js';

/*
 * slug 迁移报告的两阶段写入：
 *
 * 1. 事务内 prepareReportFiles：先写 0600 临时 JSON/Markdown，内容包含完整
 *    旧→新映射，不依赖提交后的数据；此时 database.sha256_after 为空。
 * 2. 提交后 finalizeReportFiles：补 sha256_after、重写临时文件、原子 rename。
 *
 * 这样即使提交后磁盘/权限失败，临时报告仍能重建映射；--recover 可从临时
 * 文件恢复正式报告。失败路径由调用方决定是否清理临时文件。
 */

const REPORT_PREFIX = 'slug-migration-';

function tempName(finalPath) {
  return `.${path.basename(finalPath)}.tmp-${process.pid}-${randomId()}`;
}

function removeQuietly(filePath) {
  try {
    fs.unlinkSync(filePath);
  } catch {
    /* 临时文件可能尚未创建或已被清理 */
  }
}

export function prepareReportFiles({ workspaceRoot, runStamp, report }) {
  const jsonPath = uniquePath(path.join(workspaceRoot, `${REPORT_PREFIX}${runStamp}.json`));
  const markdownPath = jsonPath.replace(/\.json$/, '.md');
  const tempJson = path.join(workspaceRoot, tempName(jsonPath));
  const tempMarkdown = path.join(workspaceRoot, tempName(markdownPath));
  try {
    writePrivateTemp(tempJson, `${JSON.stringify(report, null, 2)}\n`);
    writePrivateTemp(tempMarkdown, renderMarkdown(report));
  } catch (err) {
    removeQuietly(tempJson);
    removeQuietly(tempMarkdown);
    throw err;
  }
  return { jsonPath, markdownPath, tempJson, tempMarkdown };
}

/**
 * 单独落盘 Markdown：JSON 已改名、Markdown 改名失败时，--recover 可只补这一步。
 * tempMarkdown 不存在时在目标目录新建 0600 临时文件后再原子改名。
 */
export function finalizeMarkdownFile({ markdownPath, tempMarkdown, report }) {
  const temp = tempMarkdown || path.join(path.dirname(markdownPath), tempName(markdownPath));
  writePrivateTemp(temp, renderMarkdown(report));
  fs.renameSync(temp, markdownPath);
  chmodPrivateFile(markdownPath);
  return markdownPath;
}

export function finalizeReportFiles(files, shaAfter) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(files.tempJson, 'utf8'));
  } catch (err) {
    // N12：原始 JSON.parse 错误会带输入片段（可能含真实 slug），必须脱敏。
    throw jsonParseError(files.tempJson, err, { prefix: '迁移临时报告无法解析：' });
  }
  parsed.database.sha256_after = shaAfter;
  writePrivateTemp(files.tempJson, `${JSON.stringify(parsed, null, 2)}\n`);
  fs.renameSync(files.tempJson, files.jsonPath);
  chmodPrivateFile(files.jsonPath);
  finalizeMarkdownFile({
    markdownPath: files.markdownPath,
    tempMarkdown: files.tempMarkdown,
    report: parsed,
  });
  return { report_path: files.jsonPath, report_markdown_path: files.markdownPath };
}

/** 从 `.slug-migration-x.json.tmp-<pid>-<rand>` 还原正式文件名。 */
function finalNameFromTemp(name) {
  if (!name.startsWith('.')) return '';
  const marker = name.indexOf('.tmp-');
  if (marker <= 1) return '';
  return name.slice(1, marker);
}

export function findPendingReportFiles(workspaceRoot) {
  const pending = { json: [], markdown: [] };
  let names;
  try {
    names = fs.readdirSync(workspaceRoot);
  } catch {
    return pending;
  }
  for (const name of names) {
    const final = finalNameFromTemp(name);
    if (!final.startsWith(REPORT_PREFIX)) continue;
    const item = { temp: path.join(workspaceRoot, name), final: path.join(workspaceRoot, final) };
    if (final.endsWith('.json')) pending.json.push(item);
    else if (final.endsWith('.md')) pending.markdown.push(item);
  }
  return pending;
}

/** 同一正式报告对应的 Markdown 临时文件；不存在时返回空串。 */
export function findPendingMarkdown(pending, jsonFinalPath) {
  const markdownFinal = jsonFinalPath.replace(/\.json$/, '.md');
  return pending.markdown.find((item) => item.final === markdownFinal)?.temp || '';
}

export function removeReportTemps(files) {
  if (!files) return;
  removeQuietly(files.tempJson);
  removeQuietly(files.tempMarkdown);
}
