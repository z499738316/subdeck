import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Database } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/*
 * 迁移脚本共用只读/文件工具。
 *
 * 本文件不 import src/ 下的模块：src/infra/paths.js 会在 import 时创建 DATA_DIR，
 * 迁移脚本的 --dry-run 必须保证零文件写入，因此数据库路径与密钥路径全部
 * 由调用方显式传入。
 */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/* 生产真库只读母本目录；--apply 永远不允许指向这里。默认空，由部署环境通过
 * SUBDECK_REALTEST_MASTER_ROOT 注入；公开仓库不写内部母本路径。 */
const APPLY_FORBIDDEN_ROOTS = String(process.env.SUBDECK_REALTEST_MASTER_ROOT || '')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);

export function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    let read = 0;
    while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

export function fileInfo(filePath) {
  const stat = fs.statSync(filePath);
  return {
    size: stat.size,
    mtime: stat.mtime.toISOString(),
    mode: (stat.mode & 0o777).toString(8).padStart(3, '0'),
  };
}

export function fileTimestamp(date = new Date()) {
  return date.toISOString().replace(/[-:.]/g, '');
}

export function defaultDataDir() {
  return path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
}

export function resolveDbPath(dbOption) {
  if (dbOption) return path.resolve(dbOption);
  return path.join(defaultDataDir(), 'subdeck.db');
}

export function assertReadableFile(filePath, label) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    throw new Error(`${label}不存在：${filePath}`);
  }
  if (!stat.isFile()) throw new Error(`${label}不是普通文件：${filePath}`);
}

function normalizePath(value) {
  return path.resolve(value).replace(/\\/g, '/');
}

function canonicalPath(value) {
  const resolved = normalizePath(value);
  try {
    return fs.realpathSync(resolved).replace(/\\/g, '/');
  } catch {
    return resolved;
  }
}

function isWithinRoot(target, root) {
  return target === root || target.startsWith(`${root}/`);
}

function assertNotForbidden(candidate, forbiddenRoots) {
  for (const forbidden of forbiddenRoots) {
    if (
      isWithinRoot(candidate, normalizePath(forbidden)) ||
      isWithinRoot(candidate, canonicalPath(forbidden))
    ) {
      throw new Error('--apply 拒绝写入真库母本目录，请先复制到临时副本再执行');
    }
  }
}

/**
 * --apply 的纵深防御：拒绝真库母本目录，并解析符号链接。
 *
 * 1. 先按词法路径拒绝母本目录（路径不存在时也能拦截）；
 * 2. 目标文件本身不能是 symlink，必须是普通文件；
 * 3. 父目录 realpath 解析后再检查一次母本目录，防止 symlink 目录绕过；
 * 4. 解析前后的 dev/ino 必须一致；传入 expected 时校验未被替换。
 * forbiddenRoots 仅供测试注入合成目录，CLI 永远使用默认值。
 */
export function assertApplyTargetAllowed(
  dbPath,
  { forbiddenRoots = APPLY_FORBIDDEN_ROOTS, expected = null } = {},
) {
  const resolved = normalizePath(dbPath);
  assertNotForbidden(resolved, forbiddenRoots);
  let targetStat;
  try {
    targetStat = fs.lstatSync(resolved);
  } catch {
    throw new Error(`--apply 目标不存在：${resolved}`);
  }
  if (targetStat.isSymbolicLink()) {
    throw new Error('--apply 拒绝符号链接目标，请使用真实文件路径');
  }
  if (!targetStat.isFile()) throw new Error('--apply 目标必须是普通文件');
  const parentReal = fs.realpathSync(path.dirname(resolved));
  if (!fs.statSync(parentReal).isDirectory()) {
    throw new Error('--apply 目标父目录不是目录');
  }
  const canonical = `${parentReal.replace(/\\/g, '/')}/${path.basename(resolved)}`;
  const canonicalStat = fs.lstatSync(canonical);
  if (canonicalStat.isSymbolicLink() || !canonicalStat.isFile()) {
    throw new Error('--apply 目标解析后不是普通文件');
  }
  if (canonicalStat.dev !== targetStat.dev || canonicalStat.ino !== targetStat.ino) {
    throw new Error('--apply 目标路径与真实文件 inode 不一致（可能被替换）');
  }
  assertNotForbidden(canonical, forbiddenRoots);
  if (expected && (canonicalStat.dev !== expected.dev || canonicalStat.ino !== expected.ino)) {
    throw new Error('--apply 目标在检查后被替换（inode 不一致），已中止');
  }
  return { dev: canonicalStat.dev, ino: canonicalStat.ino, realpath: canonical };
}

/** 只读检查前后必须保持不变的侧车文件状态；存在时记录内容哈希，不存在记空串。 */
export function sidecarState(dbPath) {
  const state = {};
  for (const suffix of ['wal', 'shm']) {
    const filePath = `${dbPath}-${suffix}`;
    state[suffix] = fs.existsSync(filePath) ? sha256File(filePath) : '';
  }
  return state;
}

/**
 * 主库与 WAL 内容未变化才算稳定快照；-shm 是读标记/锁页，会随只读连接变化，
 * 不作为数据变化依据（停写门禁另有非空 -wal/-shm 检查）。
 */
export function assertStableRead(dbPath, shaBefore, sidecarsBefore) {
  const walAfter = walDigest(dbPath);
  const walBefore = sidecarsBefore.wal || EMPTY_WAL_SHA256;
  if (sha256File(dbPath) !== shaBefore || walBefore !== walAfter) {
    throw new Error('只读检查阶段数据库或 WAL 发生变化，请先 checkpoint 或关闭服务后重试');
  }
}

const EMPTY_WAL_SHA256 = crypto.createHash('sha256').digest('hex');

/** WAL 摘要：不存在或 0 字节都视为空，避免把“无 WAL”和“空 WAL”误判为变化。 */
export function walDigest(dbPath) {
  const walPath = `${dbPath}-wal`;
  try {
    if (fs.statSync(walPath).size === 0) return EMPTY_WAL_SHA256;
  } catch {
    return EMPTY_WAL_SHA256;
  }
  return sha256File(walPath);
}

/** 停写稳定性基线：只比较主库内容与 WAL 内容，忽略 -shm 读标记噪声。 */
export function quietBaseline(dbPath) {
  return { main: sha256File(dbPath), wal: walDigest(dbPath) };
}

export function assertQuietUnchanged(dbPath, baseline, label = '迁移') {
  if (baseline.main !== sha256File(dbPath) || baseline.wal !== walDigest(dbPath)) {
    throw new Error(`${label}期间数据库或 WAL 发生变化，请停止写入并 checkpoint 后重试`);
  }
}

function sidecarSize(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

/** --require-quiet：非空 -wal/-shm 或活动写连接都视为未停写。 */
export function assertQuietTarget(dbPath) {
  for (const suffix of ['wal', 'shm']) {
    const filePath = `${dbPath}-${suffix}`;
    if (sidecarSize(filePath) > 0) {
      const error = new Error(
        `数据库存在非空 -${suffix}，请先停止服务并执行 PRAGMA wal_checkpoint(TRUNCATE) 后重试`,
      );
      error.code = 'DB_NOT_QUIET';
      throw error;
    }
  }
  assertNoActiveWriter(dbPath);
}

function assertNoActiveWriter(dbPath) {
  const db = new Database(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 0');
    db.exec('BEGIN IMMEDIATE');
    db.exec('ROLLBACK');
  } catch (err) {
    const error = new Error('数据库存在活动写连接，请先停止服务后重试');
    error.code = 'DB_NOT_QUIET';
    error.cause = err;
    throw error;
  } finally {
    db.close();
  }
}

/** 提交并关闭连接后 checkpoint；busy 或残留非空 WAL 都必须显式失败。 */
export function checkpointWal(dbPath, { label = '迁移' } = {}) {
  const db = new Database(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    const mode = String(db.prepare('PRAGMA journal_mode').get()?.journal_mode || '').toLowerCase();
    if (mode === 'wal') {
      const row = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
      if (Number(row?.busy || 0) !== 0) {
        const error = new Error(`${label}后 WAL checkpoint 未完成（仍有活动读者）`);
        error.code = 'WAL_CHECKPOINT_BUSY';
        throw error;
      }
    }
  } finally {
    db.close();
  }
  if (sidecarSize(`${dbPath}-wal`) > 0) {
    const error = new Error(`${label}后 WAL 仍非空，不能把不完整的主文件哈希当作最终值`);
    error.code = 'WAL_CHECKPOINT_INCOMPLETE';
    throw error;
  }
}

export function makePrivateDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  fs.chmodSync(dirPath, 0o700);
}

/*
 * 独占分配 0700 私有目录。
 *
 * uniquePath() + mkdir(recursive) 存在 TOCTOU：两个进程同毫秒会选中同一目录，
 * recursive mkdir 不报 EEXIST，后写入者覆盖/清理前者产物。这里改为非递归
 * mkdir 独占创建，EEXIST 时依次尝试 -2、-3……；只有真正创建成功的调用者
 * 才能使用并在失败时清理该目录。
 */
export function reservePrivateDir(parentDir, baseName) {
  fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  for (let index = 0; index < 1000; index += 1) {
    const name = index === 0 ? baseName : `${baseName}-${index + 1}`;
    const candidate = path.join(parentDir, name);
    try {
      fs.mkdirSync(candidate, { mode: 0o700 });
    } catch (err) {
      if (err.code === 'EEXIST') continue;
      throw err;
    }
    try {
      fs.chmodSync(candidate, 0o700);
    } catch (err) {
      fs.rmSync(candidate, { recursive: true, force: true });
      throw err;
    }
    return candidate;
  }
  throw new Error('同名私有目录过多，无法独占分配');
}

/** JSON.parse 错误只保留位置/行列，绝不拼接 err.message 原文。 */
export function jsonParseErrorInfo(err) {
  const message = String(err?.message || '');
  const parts = [];
  const position = /position\s+(\d+)/i.exec(message);
  const line = /line\s+(\d+)/i.exec(message);
  const column = /column\s+(\d+)/i.exec(message);
  if (position) parts.push(`position=${position[1]}`);
  if (line) parts.push(`line=${line[1]}`);
  if (column) parts.push(`column=${column[1]}`);
  const shape = err?.constructor?.name === 'SyntaxError' ? 'JSON 语法错误' : 'JSON 解析失败';
  return parts.length ? `${shape}（${parts.join(' ')}）` : shape;
}

/** 构造脱敏的 JSON 解析错误：固定文案 + 文件路径 + 位置/行列。 */
export function jsonParseError(filePath, err, { prefix = '' } = {}) {
  const error = new Error(`${prefix}${jsonParseErrorInfo(err)}：${filePath}`);
  error.code = 'JSON_PARSE_FAILED';
  error.cause = err;
  return error;
}

export function chmodPrivateFile(filePath) {
  fs.chmodSync(filePath, 0o600);
}

/** 同目录临时文件 → chmod 0600 → rename；失败不留下目标文件。 */
export function atomicWritePrivate(filePath, content) {
  const dir = path.dirname(filePath);
  const temp = path.join(dir, `.${path.basename(filePath)}.tmp-${process.pid}-${randomId()}`);
  fs.writeFileSync(temp, content, { mode: 0o600 });
  fs.chmodSync(temp, 0o600);
  fs.renameSync(temp, filePath);
  fs.chmodSync(filePath, 0o600);
  return filePath;
}

export function writePrivateTemp(filePath, content) {
  fs.writeFileSync(filePath, content, { mode: 0o600 });
  fs.chmodSync(filePath, 0o600);
  return filePath;
}

export function randomId() {
  return crypto.randomBytes(6).toString('hex');
}

export function uniquePath(filePath) {
  if (!fs.existsSync(filePath)) return filePath;
  const ext = path.extname(filePath);
  const base = ext ? filePath.slice(0, -ext.length) : filePath;
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${base}-${index}${ext}`;
    if (!fs.existsSync(candidate)) return candidate;
  }
  throw new Error('同名文件过多，无法分配唯一文件名');
}

export function listTables(db) {
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
}

export function tableExists(db, table) {
  return Boolean(
    db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(table),
  );
}

export function tableCounts(db) {
  const counts = {};
  for (const table of listTables(db)) {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get();
    counts[table] = Number(row.count);
  }
  return counts;
}

export function schemaHash(db) {
  const rows = db
    .prepare(
      "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
    )
    .all();
  return crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

export function integrityReport(db) {
  const integrityRows = db.prepare('PRAGMA integrity_check').all();
  const integrity = integrityRows.map((row) => row.integrity_check).join('; ');
  const foreignKeyRows = db.prepare('PRAGMA foreign_key_check').all();
  return {
    integrity,
    foreign_keys: foreignKeyRows.length === 0 ? 'ok' : `${foreignKeyRows.length} 条冲突`,
  };
}

export function journalMode(db) {
  return String(db.prepare('PRAGMA journal_mode').get()?.journal_mode || 'unknown');
}

export function getGitHead() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

export function quoteSqlString(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

export function assertCountsEqual(before, after) {
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const name of names) {
    if (before[name] !== after[name]) {
      throw new Error(`迁移前后行数不一致：${name}`);
    }
  }
}

export function openReadOnly(dbPath) {
  const db = new Database(dbPath, { readOnly: true });
  db.exec('PRAGMA query_only = ON');
  return db;
}
