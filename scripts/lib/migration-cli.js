/*
 * 迁移脚本参数解析与 stdout 输出。
 *
 * stdout/JSON 只允许计数、哈希、路径；不得出现真实 slug/name/token。
 */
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

export function databaseKind(options) {
  if (options.dbKind) return options.dbKind;
  return options.db ? 'copy' : 'prod';
}

/**
 * 生产 apply 的双重确认门禁。
 *
 * --db-kind 只是报告标签，不能单独作为授权：未显式 --db（默认 DATA_DIR）、
 * 显式 --db-kind prod、或目标就是默认 DATA_DIR/subdeck.db 都视为生产目标，
 * 必须同时提供 --confirm-production 与 SUBDECK_MIGRATION_CONFIRM_PRODUCTION=1。
 */
export function assertProductionApplyConfirmed(options, dbPath) {
  const defaultDbPath = path.resolve(path.join(defaultDataDir(), 'subdeck.db'));
  const production =
    databaseKind(options) === 'prod' || !options.db || path.resolve(dbPath) === defaultDbPath;
  if (!production) return false;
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
    '--db 指向副本时，备份/报告/Token 清单默认写在该副本所在目录。',
    '--db-kind copy|prod 仅用于报告标注，不是生产授权。',
    '生产目标（默认 DATA_DIR 或 --db-kind prod）的 apply/recover 均须同时提供 --confirm-production 与 SUBDECK_MIGRATION_CONFIRM_PRODUCTION=1。',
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
