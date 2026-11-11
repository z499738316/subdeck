import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { chmodPrivateFile, jsonParseError, randomId, writePrivateTemp } from './migration-util.js';
import { renderRerandomMarkdown } from './rerandom-report.js';

/*
 * R3 报告两阶段写入（与 P8-R1 的 slug-migration- 前缀隔离）：
 *
 * 1. reserveReportFiles 用 openSync(..., 'wx') 独占占位最终 JSON/Markdown，
 *    同毫秒并发进程自动改用 -2、-3…，不会覆盖或误删他人报告；
 * 2. 事务内写 0600 临时 JSON/Markdown；
 * 3. COMMIT 后 finalizeRerandomReportFiles 补 sha256_after、原子改名并返回
 *    与实际落盘字节一致的 plan_sha256；
 * 4. 提交后落盘失败时保留本进程产物，--recover 校验库一致后补落盘。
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

function statIdentity(filePath) {
  try {
    const stat = fs.lstatSync(filePath);
    return {
      dev: stat.dev,
      ino: stat.ino,
      size: stat.size,
      mode: stat.mode,
      uid: stat.uid,
      isFile: stat.isFile(),
      isSymbolicLink: stat.isSymbolicLink(),
    };
  } catch {
    return null;
  }
}

function ownedByProcess(stat) {
  if ((stat.mode & 0o177) !== 0) return false;
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) return false;
  return true;
}

function removeOwnedFile(filePath, identity) {
  if (!filePath || !identity) return false;
  const current = statIdentity(filePath);
  if (!current || current.isSymbolicLink || !current.isFile) return false;
  if (current.dev !== identity.dev || current.ino !== identity.ino) return false;
  try {
    fs.unlinkSync(filePath);
    return true;
  } catch {
    return false;
  }
}

function reserveExclusiveFile(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'wx', 0o600);
  } catch (err) {
    if (err.code === 'EEXIST') return null;
    throw err;
  }
  try {
    fs.fchmodSync(fd, 0o600);
    const stat = fs.fstatSync(fd);
    return { dev: stat.dev, ino: stat.ino };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * 独占占位最终报告 JSON 与 Markdown。
 *
 * 两个文件必须同时占位成功；任一 EEXIST 时只关闭并删除本进程刚占位的文件，
 * 再尝试下一个后缀，绝不触碰其他进程的产物。返回带 owned 身份的 files 对象。
 */
export function reserveReportFiles(workspaceRoot, runStamp) {
  for (let index = 0; index < 1000; index += 1) {
    const suffix = index === 0 ? '' : `-${index + 1}`;
    const base = `${REPORT_PREFIX}${runStamp}${suffix}`;
    const jsonPath = path.join(workspaceRoot, `${base}.json`);
    const markdownPath = path.join(workspaceRoot, `${base}.md`);
    const json = reserveExclusiveFile(jsonPath);
    if (!json) continue;
    const markdown = reserveExclusiveFile(markdownPath);
    if (!markdown) {
      removeOwnedFile(jsonPath, json);
      continue;
    }
    return {
      jsonPath,
      markdownPath,
      tempJson: path.join(workspaceRoot, tempName(jsonPath)),
      tempMarkdown: path.join(workspaceRoot, tempName(markdownPath)),
      owned: { json, markdown },
      jsonFinal: null,
      handedOver: false,
    };
  }
  throw new Error('同名报告文件过多，无法独占分配');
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
 * workspaceRoot 本身是符号链接时绝不 chmod（避免修改链接目标），只告警。
 */
export function ensurePrivateReportDir(workspaceRoot, { chmodAllowed = true } = {}) {
  const stat = fs.lstatSync(workspaceRoot);
  if (stat.isSymbolicLink()) {
    return [
      {
        code: 'REPORT_DIR_SYMLINK',
        table: 'report',
        id: null,
        message: `报告目录是符号链接，不自动 chmod：${workspaceRoot}`,
      },
    ];
  }
  if (!stat.isDirectory()) throw new Error(`报告目录不是目录：${workspaceRoot}`);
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

/*
 * 最终文件必须由本进程独占占位（空文件，0600，当前用户）或尚不存在；
 * 已有非空内容说明可能是他人已完成的报告，拒绝覆盖。
 */
function assertMergeTarget(filePath, label) {
  const current = statIdentity(filePath);
  if (!current) return;
  if (current.isSymbolicLink || !current.isFile || !ownedByProcess(current)) {
    throw new Error(`${label}目标不是 0600 的当前用户普通文件：${filePath}`);
  }
  if (current.size !== 0) {
    throw new Error(`${label}目标已有内容，拒绝覆盖：${filePath}`);
  }
}

/** 只保留实际存在的最终/临时路径，错误提示不得指向已被改名/删除的文件。 */
export function retainedReportArtifacts(files) {
  const items = [
    ['最终 JSON', files?.jsonPath],
    ['最终 Markdown', files?.markdownPath],
    ['临时 JSON', files?.tempJson],
    ['临时 Markdown', files?.tempMarkdown],
  ];
  const existing = items.filter(([, filePath]) => filePath && fs.existsSync(filePath));
  if (!existing.length) return '当前没有可保留的报告产物';
  return `当前保留：${existing.map(([label, filePath]) => `${label}=${filePath}`).join('，')}`;
}

function finalizePhaseError(phase, err, files) {
  const label = phase === 'json-finalize' ? 'JSON 报告落盘失败' : 'Markdown 报告落盘失败';
  const error = new Error(`${label}：${err.message}。${retainedReportArtifacts(files)}`);
  error.code = err.code || 'REPORT_FINALIZE_FAILED';
  error.phase = phase;
  error.cause = err;
  return error;
}

export function finalizeRerandomMarkdownFile({ markdownPath, tempMarkdown, report, files }) {
  const temp = tempMarkdown || path.join(path.dirname(markdownPath), tempName(markdownPath));
  assertMergeTarget(markdownPath, '报告 Markdown');
  writePrivateTemp(temp, renderRerandomMarkdown(report));
  fs.renameSync(temp, markdownPath);
  // 记录改名后的 inode：chmod 失败时 --report 模式仍可按本进程归属清理。
  if (files) files.markdownFinal = statIdentity(markdownPath);
  chmodPrivateFile(markdownPath);
  return markdownPath;
}

/**
 * 补 sha256_after 并原子落盘。
 *
 * plan_sha256 取自实际写入最终 JSON 的同一份 bytes，不在 rename 后按路径重读；
 * JSON 成功后 Markdown 失败保留最终 JSON（唯一 old→new 映射），--recover 可补 MD。
 */
export function finalizeRerandomReportFiles(files, shaAfter, { afterJsonFinalize } = {}) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(files.tempJson, 'utf8'));
  } catch (err) {
    throw finalizePhaseError(
      'json-finalize',
      jsonParseError(files.tempJson, err, { prefix: 'R3 临时报告无法解析：' }),
      files,
    );
  }
  parsed.database.sha256_after = shaAfter;
  const content = `${JSON.stringify(parsed, null, 2)}\n`;
  const planSha256 = crypto.createHash('sha256').update(Buffer.from(content, 'utf8')).digest('hex');
  try {
    writePrivateTemp(files.tempJson, content);
    assertMergeTarget(files.jsonPath, '报告 JSON');
    fs.renameSync(files.tempJson, files.jsonPath);
    chmodPrivateFile(files.jsonPath);
    files.jsonFinal = statIdentity(files.jsonPath);
  } catch (err) {
    throw finalizePhaseError('json-finalize', err, files);
  }
  try {
    if (afterJsonFinalize) afterJsonFinalize();
    finalizeRerandomMarkdownFile({
      markdownPath: files.markdownPath,
      tempMarkdown: files.tempMarkdown,
      report: parsed,
      files,
    });
    files.handedOver = true;
  } catch (err) {
    throw finalizePhaseError('markdown-finalize', err, files);
  }
  return {
    report_path: files.jsonPath,
    report_markdown_path: files.markdownPath,
    plan_sha256: planSha256,
  };
}

export function removeRerandomReportTemps(files) {
  if (!files) return;
  removeQuietly(files.tempJson);
  removeQuietly(files.tempMarkdown);
}

/**
 * 只删除本进程占位/inode 未变的最终文件；includeLanded 时也删除已落盘最终文件，
 * 仅供 --report all-or-nothing 清理。
 */
export function removeFinalRerandomReportFiles(files, { includeLanded = false } = {}) {
  if (!files || files.handedOver) return;
  removeOwnedFile(files.jsonPath, files.owned?.json);
  removeOwnedFile(files.markdownPath, files.owned?.markdown);
  if (!includeLanded) return;
  removeOwnedFile(files.jsonPath, files.jsonFinal);
  removeOwnedFile(files.markdownPath, files.markdownFinal);
}

/**
 * mode=apply：保留已落盘最终 JSON 与临时 Markdown 交给 --recover；
 * mode=report：all-or-nothing，连已落盘最终文件一起清理，返回是否已无残留。
 */
export function cleanupFailedReportFiles(files, { mode = 'apply' } = {}) {
  if (!files || files.handedOver) return true;
  if (mode !== 'report' && files.jsonFinal) return true;
  removeRerandomReportTemps(files);
  removeFinalRerandomReportFiles(files, { includeLanded: mode === 'report' });
  return ![files.jsonPath, files.markdownPath, files.tempJson, files.tempMarkdown].some(
    (filePath) => filePath && fs.existsSync(filePath),
  );
}

/** 读取 JSON 报告的 mode；损坏、缺字段或非预期值返回空串（无法判定）。 */
function reportModeOfJson(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed?.mode === 'report' || parsed?.mode === 'apply' ? parsed.mode : '';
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

function reservedPlaceholder(filePath) {
  const stat = statIdentity(filePath);
  return Boolean(stat && stat.isFile && !stat.isSymbolicLink && stat.size === 0);
}

export function findPendingRerandomReports(workspaceRoot) {
  const pending = { json: [], markdown: [], reserved: [] };
  let names;
  try {
    names = fs.readdirSync(workspaceRoot);
  } catch {
    return pending;
  }
  for (const name of names) {
    if (name.startsWith(REPORT_PREFIX)) {
      const full = path.join(workspaceRoot, name);
      if (reservedPlaceholder(full)) pending.reserved.push(full);
      continue;
    }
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
  const pendingJsonFinals = new Set();
  for (const item of pending.json) {
    pendingJsonFinals.add(item.final);
    // 只有 mode=apply 的临时 JSON 才可能是“上次 apply 已提交未落盘”；
    // report 残留或无法判定 mode 一律按 report 未完成处理，绝不提示 --recover。
    if (reportModeOfJson(item.temp) === 'apply') applyFailed.push(item);
    else reportFailed.push(item);
  }
  for (const item of pending.markdown) {
    const pairedJson = item.final.replace(/\.md$/, '.json');
    if (pendingJsonFinals.has(pairedJson)) continue;
    // 只剩临时 Markdown 时以配对最终 JSON 判定：apply 已提交（JSON 非空）才可 recovery。
    if (reportModeOfJson(pairedJson) === 'apply') applyFailed.push(item);
    else reportFailed.push(item);
  }
  if (applyFailed.length) {
    console.error(
      `[migrate-slug-rerandom] 警告：发现上次 apply 提交后未落盘的临时文件（请勿删除）：${applyFailed.map((item) => item.temp).join('、')}；运行 --recover --db <path> 恢复。`,
    );
  }
  if (reportFailed.length) {
    console.error(
      `[migrate-slug-rerandom] 警告：report 未完成，可清理并重跑 --report，不要运行 --recover（数据库未迁移）：${reportFailed.map((item) => item.temp).join('、')}`,
    );
  }
  return [...applyFailed, ...reportFailed].map((item) => item.temp);
}
