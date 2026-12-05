/*
 * 迁移脚本参数解析与 stdout 输出。
 *
 * stdout/JSON 只允许计数、哈希、路径；不得出现真实 slug/name/token。
 */
import fs from 'node:fs';
import path from 'node:path';
import { defaultDataDir } from './migration-util.js';

const VALUE_FLAGS = new Set(['--db', '--db-kind', '--inject-failure']);
const MODE_FLAGS = new Set(['--dry-run', '--report', '--apply']);
const BOOLEAN_FLAGS = new Set(['--json', '--recover', '--confirm-production']);

export function parseMigrationArgs(argv, { allowReport = false, command = 'migrate-slugs' } = {}) {
  const options = {
    mode: 'dry-run',
    db: '',
    dbKind: '',
    injectFailure: '',
    json: false,
    recover: false,
    confirmProduction: false,
    help: false,
  };
  let modeFlag = '';
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const equals = arg.indexOf('=');
    const flag = equals > 0 ? arg.slice(0, equals) : arg;
    const inlineValue = equals > 0 ? arg.slice(equals + 1) : '';
    if (flag === '--help' || flag === '-h') {
      options.help = true;
      continue;
    }
    if (BOOLEAN_FLAGS.has(flag)) {
      if (flag === '--json') options.json = true;
      else if (flag === '--recover') options.recover = true;
      else options.confirmProduction = true;
      continue;
    }
    if (MODE_FLAGS.has(flag)) {
      if (flag === '--report' && !allowReport) {
        throw new Error(`${command} 不支持 --report`);
      }
      if (modeFlag && modeFlag !== flag) throw new Error('--dry-run/--report/--apply 只能选一个');
      modeFlag = flag;
      continue;
    }
    if (VALUE_FLAGS.has(flag)) {
      const value = inlineValue || argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`${flag} 缺少取值`);
      if (!inlineValue) index += 1;
      if (flag === '--db') options.db = value;
      else if (flag === '--db-kind') options.dbKind = value;
      else options.injectFailure = value;
      continue;
    }
    throw new Error(`未知参数：${arg}`);
  }
  if (modeFlag === '--dry-run') options.mode = 'dry-run';
  else if (modeFlag === '--report') options.mode = 'report';
  else if (modeFlag === '--apply') options.mode = 'apply';
  if (options.dbKind && !['copy', 'prod'].includes(options.dbKind)) {
    throw new Error('--db-kind 只能是 copy 或 prod');
  }
  if (options.recover && modeFlag) {
    throw new Error('--recover 不能与 --dry-run/--report/--apply 同时使用');
  }
  if (options.injectFailure && process.env.SUBDECK_MIGRATION_TEST !== '1') {
    throw new Error('--inject-failure 只允许在 SUBDECK_MIGRATION_TEST=1 的测试中使用');
  }
  return options;
}

/** 显式 --db 默认也是生产目标；只有显式 --db-kind copy 才标注为副本。 */
export function databaseKind(options) {
  return options.dbKind || 'prod';
}

const REALTEST_ROOT = String(process.env.SUBDECK_REALTEST_MASTER_ROOT || '').trim();

function realtestRoots() {
  const roots = new Set();
  if (REALTEST_ROOT) roots.add(path.resolve(REALTEST_ROOT));
  if (process.env.SUBDECK_REALTEST_DIR) roots.add(path.resolve(process.env.SUBDECK_REALTEST_DIR));
  return [...roots];
}

function statSafe(filePath) {
  try {
    return fs.statSync(filePath);
  } catch {
    return null;
  }
}

function realpathSafe(filePath) {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

function withinRoot(candidate, root) {
  const normalized = candidate.replace(/\\/g, '/');
  const base = root.replace(/\\/g, '/').replace(/\/+$/, '');
  return normalized === base || normalized.startsWith(`${base}/`);
}

function realtestForbiddenError(action) {
  const error = new Error(
    `--${action} 拒绝写入真库母本目录（含任意深度子目录）；请先复制到临时副本再执行`,
  );
  error.code = 'REALTEST_TARGET_FORBIDDEN';
  return error;
}

function fileIdentity(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return { dev: stat.dev, ino: stat.ino, real: fs.realpathSync(filePath) };
  } catch {
    return null;
  }
}

const REALTEST_SCAN_DEPTH = 5;

function lstatSafe(filePath) {
  try {
    return fs.lstatSync(filePath);
  } catch {
    return null;
  }
}

/** 有界递归收集母本；不跟随符号链接，权限/缺失错误静默跳过。 */
function collectRealtestMasters(dir, depth, found) {
  const master = path.join(dir, 'subdeck.db');
  const masterStat = lstatSafe(master);
  if (masterStat && masterStat.isFile()) found.push(master);
  if (depth >= REALTEST_SCAN_DEPTH) return;
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const child = path.join(dir, name);
    const stat = lstatSafe(child);
    if (stat && stat.isDirectory()) collectRealtestMasters(child, depth + 1, found);
  }
}

function realtestMasters() {
  const paths = [];
  for (const root of realtestRoots()) {
    const stat = statSafe(root);
    if (!stat || !stat.isDirectory()) continue;
    collectRealtestMasters(root, 0, paths);
  }
  return paths;
}

function protectedTargets() {
  return [
    {
      kind: 'default',
      realtest: false,
      path: path.resolve(path.join(defaultDataDir(), 'subdeck.db')),
    },
    ...realtestMasters().map((masterPath) => ({
      kind: 'realtest',
      realtest: true,
      path: masterPath,
    })),
  ];
}

export function findProtectedTarget(dbPath) {
  const target = fileIdentity(dbPath);
  if (!target) return null;
  for (const candidate of protectedTargets()) {
    const ref = fileIdentity(candidate.path);
    if (!ref) continue;
    if (ref.real === target.real || (ref.dev === target.dev && ref.ino === target.ino)) {
      return { ...candidate, real: target.real };
    }
  }
  return null;
}

export function productionTargetInfo(options, dbPath) {
  const protectedMatch = findProtectedTarget(dbPath);
  const production =
    databaseKind(options) === 'prod' ||
    !options.db ||
    Boolean(protectedMatch && !protectedMatch.realtest);
  return { production, protectedMatch, kind: databaseKind(options) };
}

/**
 * REALTEST_ROOT / SUBDECK_REALTEST_DIR 任意深度保护（apply/recover/report 共用）。
 *
 * 词法检查保证路径不存在时也能拦截；realpath 与目录 dev/ino 防止符号链接绕过；
 * 目标文件与递归收集到的母本 inode 比对，防止根外硬链接指向深层母本。
 */
export function assertRealtestTargetAllowed(dbPath, { action = 'apply' } = {}) {
  const resolved = path.resolve(dbPath);
  const dir = path.dirname(resolved);
  for (const root of realtestRoots()) {
    const normalizedRoot = path.resolve(root);
    if (withinRoot(resolved, normalizedRoot) || withinRoot(dir, normalizedRoot)) {
      throw realtestForbiddenError(action);
    }
    const rootReal = realpathSafe(root);
    if (withinRoot(realpathSafe(resolved), rootReal) || withinRoot(realpathSafe(dir), rootReal)) {
      throw realtestForbiddenError(action);
    }
    const rootStat = statSafe(root);
    const dirStat = statSafe(dir);
    if (rootStat && dirStat && rootStat.dev === dirStat.dev && rootStat.ino === dirStat.ino) {
      throw realtestForbiddenError(action);
    }
  }
  const target = fileIdentity(resolved);
  if (target) {
    for (const masterPath of realtestMasters()) {
      const master = fileIdentity(masterPath);
      if (master && master.dev === target.dev && master.ino === target.ino) {
        throw realtestForbiddenError(action);
      }
    }
  }
  return true;
}

/**
 * --report 的母本保护：报告会向数据库父目录写入含真实 slug 的文件，
 * 因此必须在任何 chmod/写入之前拒绝真实母本目录（词法 + realpath + dev/ino）。
 */
export function assertReportTargetAllowed(dbPath) {
  assertRealtestTargetAllowed(dbPath, { action: 'report' });
  if (findProtectedTarget(path.resolve(dbPath))?.realtest) {
    throw realtestForbiddenError('report');
  }
  return true;
}

/**
 * 生产 apply/recover 的双重确认门禁。
 *
 * 未显式 --db、显式 --db-kind prod、显式 --db 默认按生产处理；realpath 或
 * dev/ino 命中默认生产库（硬链接/别名）也视为生产。真库母本一律拒绝写入。
 */
export function assertProductionApplyConfirmed(options, dbPath) {
  const info = productionTargetInfo(options, dbPath);
  if (info.protectedMatch?.realtest) {
    const error = new Error('--apply/--recover 拒绝写入真库母本（realpath/dev/ino 命中）');
    error.code = 'REALTEST_TARGET_FORBIDDEN';
    throw error;
  }
  if (!info.production) return false;
  if (
    options.confirmProduction !== true ||
    process.env.SUBDECK_MIGRATION_CONFIRM_PRODUCTION !== '1'
  ) {
    throw new Error(
      '生产 apply 需要双重确认：同时提供 --confirm-production 与 SUBDECK_MIGRATION_CONFIRM_PRODUCTION=1（--db-kind 只是标签，不构成授权）',
    );
  }
  return true;
}

export function usage(command) {
  return [
    `用法：node scripts/${command}.js [--dry-run|--apply] [--db <path>] [--json]`,
    command === 'migrate-slugs' ? '      node scripts/migrate-slugs.js --report' : '',
    '      node scripts/migrate-slugs.js --recover --db <path>',
    '',
    '默认 --dry-run：只读，不写 DB、不写文件。',
    '--apply 会先备份，再在单事务内写入；失败自动回滚。',
    '--db 指向副本时必须显式加 --db-kind copy；--db 默认按生产目标处理。',
    '生产目标（默认 DATA_DIR、--db-kind prod、显式 --db）的 apply/recover 均须同时提供 --confirm-production 与 SUBDECK_MIGRATION_CONFIRM_PRODUCTION=1。',
    'realpath/dev/ino 命中默认生产库按生产处理；命中 SUBDECK_REALTEST_MASTER_ROOT / SUBDECK_REALTEST_DIR 母本一律拒绝。',
    '--recover 用于提交后清单落盘失败：校验临时清单与库一致后原子改名，不写 DB。',
  ]
    .filter(Boolean)
    .join('\n');
}

export function emitSummary({ mode, dbPath, database, summary, json, extra = {} }) {
  const payload = { mode, db_path: dbPath, database, summary, ...extra };
  if (json) {
    console.log(JSON.stringify(payload));
    return;
  }
  const parts = [
    `objects=${summary.objects}`,
    `update=${summary.update}`,
    `keep=${summary.keep}`,
    `fallback=${summary.fallback_prefix_id}`,
    `conflict=${summary.conflict_suffix}`,
    `mcp=${summary.mcp_servers + summary.mcp_aggregations + summary.mcp_members}`,
    `family=${summary.family}`,
    `token_pending=${summary.token_created}`,
    `token_skipped=${summary.token_skipped}`,
    `warnings=${summary.warnings}`,
  ];
  console.log(
    `[${mode}] db=${dbPath} kind=${database.kind} sha256_before=${database.sha256_before} sha256_after=${database.sha256_after}`,
  );
  console.log(`[${mode}] ${parts.join(' ')}`);
  if (extra.backup_path) console.log(`[${mode}] backup=${extra.backup_path}`);
  if (extra.report_path) console.log(`[${mode}] report=${extra.report_path}`);
  if (extra.report_markdown_path) console.log(`[${mode}] report_md=${extra.report_markdown_path}`);
  if (extra.token_inventory_path)
    console.log(`[${mode}] token_inventory=${extra.token_inventory_path}`);
  if (extra.noop) console.log(`[${mode}] noop（无变更，未写 DB、未生成备份/清单）`);
}
