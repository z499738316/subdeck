import fs from 'node:fs';
import path from 'node:path';
import { chmodPrivateFile, randomId, uniquePath, writePrivateTemp } from './migration-util.js';
import { renderRerandomMarkdown } from './rerandom-report.js';

/*
 * R3 报告两阶段写入（与 P8-R1 的 slug-migration- 前缀隔离）：
 *
 * 1. 事务内 prepareRerandomReportFiles 写 0600 临时 JSON/Markdown；
 * 2. COMMIT 后 finalizeRerandomReportFiles 补 sha256_after 并原子改名；
 * 3. 提交后落盘失败时保留临时文件，--recover 校验库一致后补落盘。
 */

const REPORT_PREFIX = 'slug-rerandom-';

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

export function reportPaths(workspaceRoot, runStamp) {
  const jsonPath = uniquePath(path.join(workspaceRoot, `${REPORT_PREFIX}${runStamp}.json`));
  return {
    jsonPath,
    markdownPath: jsonPath.replace(/\.json$/, '.md'),
    tempJson: path.join(workspaceRoot, tempName(jsonPath)),
    tempMarkdown: path.join(workspaceRoot, tempName(jsonPath.replace(/\.json$/, '.md'))),
  };
}

export function writeRerandomReportTemps(files, report) {
  try {
    writePrivateTemp(files.tempJson, `${JSON.stringify(report, null, 2)}\n`);
    writePrivateTemp(files.tempMarkdown, renderRerandomMarkdown(report));
  } catch (err) {
    removeQuietly(files.tempJson);
    removeQuietly(files.tempMarkdown);
    throw err;
  }
  return files;
}

export function prepareRerandomReportFiles({ workspaceRoot, runStamp, report }) {
  return writeRerandomReportTemps(reportPaths(workspaceRoot, runStamp), report);
}

export function finalizeRerandomMarkdownFile({ markdownPath, tempMarkdown, report }) {
  const temp = tempMarkdown || path.join(path.dirname(markdownPath), tempName(markdownPath));
  writePrivateTemp(temp, renderRerandomMarkdown(report));
  fs.renameSync(temp, markdownPath);
  chmodPrivateFile(markdownPath);
  return markdownPath;
}

export function finalizeRerandomReportFiles(files, shaAfter) {
  const parsed = JSON.parse(fs.readFileSync(files.tempJson, 'utf8'));
  parsed.database.sha256_after = shaAfter;
  writePrivateTemp(files.tempJson, `${JSON.stringify(parsed, null, 2)}\n`);
  fs.renameSync(files.tempJson, files.jsonPath);
  chmodPrivateFile(files.jsonPath);
  finalizeRerandomMarkdownFile({
    markdownPath: files.markdownPath,
    tempMarkdown: files.tempMarkdown,
    report: parsed,
  });
  return { report_path: files.jsonPath, report_markdown_path: files.markdownPath };
}

export function removeRerandomReportTemps(files) {
  if (!files) return;
  removeQuietly(files.tempJson);
  removeQuietly(files.tempMarkdown);
}

/** 从 `.slug-rerandom-x.json.tmp-<pid>-<rand>` 还原正式文件名。 */
function finalNameFromTemp(name) {
  if (!name.startsWith('.')) return '';
  const marker = name.indexOf('.tmp-');
  if (marker <= 1) return '';
  return name.slice(1, marker);
}

export function findPendingRerandomReports(workspaceRoot) {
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

export function warnPendingRerandomReports(workspaceRoot) {
  const pending = findPendingRerandomReports(workspaceRoot);
  const paths = [...pending.json, ...pending.markdown].map((item) => item.temp);
  if (!paths.length) return [];
  console.error(
    `[migrate-slug-rerandom] 警告：发现上次提交后未落盘的 R3 报告临时文件（库已是迁移后状态，请勿删除）：${paths.join('、')}；运行 --recover --db <path> 恢复。`,
  );
  return paths;
}
