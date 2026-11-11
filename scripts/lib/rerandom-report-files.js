import fs from 'node:fs';
import path from 'node:path';
import {
  chmodPrivateFile,
  jsonParseError,
  randomId,
  uniquePath,
  writePrivateTemp,
} from './migration-util.js';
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

/*
 * --report 只读连接退出后可能留下 -wal/-shm；生产 apply 默认 --require-quiet
 * 会拒绝，因此在报告阶段给出 fail-closed 提示（不改变只读行为）。
 */
export function sidecarWarnings(dbPath) {
  const warnings = [];
  for (const suffix of ['wal', 'shm']) {
    if (!fs.existsSync(`${dbPath}-${suffix}`)) continue;
    warnings.push({
      code: 'REPORT_SIDECAR_PRESENT',
      table: 'database',
      id: null,
      message: `--report 结束后仍存在 -${suffix}；apply 前请再次执行 PRAGMA wal_checkpoint(TRUNCATE) 并确认无 -wal/-shm`,
    });
  }
  return warnings;
}

/**
 * 报告父目录必须 0700。
 *
 * chmodAllowed=false 用于生产 DATA_DIR：只检查并给 REPORT_DIR_MODE 警告，
 * 不修改共享数据目录权限；副本目标（copy）仍收紧到 0700。
 */
export function ensurePrivateReportDir(workspaceRoot, { chmodAllowed = true } = {}) {
  const stat = fs.statSync(workspaceRoot);
  if ((stat.mode & 0o777) === 0o700) return [];
  if (!chmodAllowed) {
    return [
      {
        code: 'REPORT_DIR_MODE',
        table: 'report',
        id: null,
        message: `报告目录权限 ${(stat.mode & 0o777).toString(8)} 不是 0700；生产目标不自动修改目录权限，请人工确认`,
      },
    ];
  }
  try {
    fs.chmodSync(workspaceRoot, 0o700);
    return [];
  } catch {
    return [
      {
        code: 'REPORT_DIR_MODE',
        table: 'report',
        id: null,
        message: `报告目录权限 ${(stat.mode & 0o777).toString(8)} 不是 0700 且无法修正`,
      },
    ];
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
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(files.tempJson, 'utf8'));
  } catch (err) {
    throw jsonParseError(files.tempJson, err, { prefix: 'R3 临时报告无法解析：' });
  }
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

/** --report 自身失败时清理本次已生成/改名的正式文件（文件名唯一，不会误删旧报告）。 */
export function removeFinalRerandomReportFiles(files) {
  if (!files) return;
  removeQuietly(files.jsonPath);
  removeQuietly(files.markdownPath);
}

function reportMode(tempPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(tempPath, 'utf8'));
    return parsed?.mode === 'report' ? 'report' : 'apply';
  } catch {
    return '';
  }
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
  if (!pending.json.length && !pending.markdown.length) return [];
  const reportFailed = [];
  const applyFailed = [];
  for (const item of pending.json) {
    (reportMode(item.temp) === 'report' ? reportFailed : applyFailed).push(item);
  }
  for (const item of pending.markdown) {
    if (!pending.json.some((json) => json.final === item.final.replace(/\.md$/, '.json'))) {
      applyFailed.push(item);
    }
  }
  if (applyFailed.length) {
    console.error(
      `[migrate-slug-rerandom] 警告：发现上次 apply 提交后未落盘的临时文件（请勿删除）：${applyFailed.map((item) => item.temp).join('、')}；运行 --recover --db <path> 恢复。`,
    );
  }
  if (reportFailed.length) {
    console.error(
      `[migrate-slug-rerandom] 警告：发现上次 --report 生成失败留下的临时文件（数据库未迁移，不要运行 --recover）：${reportFailed.map((item) => item.temp).join('、')}；确认后可清理并重跑 --report。`,
    );
  }
  return [...applyFailed, ...reportFailed].map((item) => item.temp);
}
