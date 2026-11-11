/*
 * P8-R3 CLI 参数解析与 stdout 输出。
 *
 * stdout/JSON 只允许计数、哈希、路径、marker 元数据；不得出现真实
 * slug/name/token/报告内容。
 */

const VALUE_FLAGS = new Set(['--db', '--db-kind', '--plan', '--plan-sha256', '--inject-failure']);
const MODE_FLAGS = new Set(['--dry-run', '--report', '--apply']);
const BOOLEAN_FLAGS = new Set([
  '--json',
  '--recover',
  '--force-rerandom',
  '--confirm-production',
  '--allow-missing-secret-key',
  '--require-quiet',
]);
const INJECT_POINTS = new Set([
  'after-first-slug-update',
  'before-marker-write',
  'before-commit',
  'after-commit',
  'report-finalize',
  'after-json-finalize',
]);

function readValue(argv, index, flag, inlineValue) {
  const value = inlineValue || argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${flag} 缺少取值`);
  return { value, consumed: inlineValue ? 0 : 1 };
}

function applyBoolean(options, flag) {
  if (flag === '--json') options.json = true;
  else if (flag === '--recover') options.recover = true;
  else if (flag === '--force-rerandom') options.force = true;
  else if (flag === '--allow-missing-secret-key') options.allowMissingSecretKey = true;
  else if (flag === '--require-quiet') options.requireQuiet = true;
  else options.confirmProduction = true;
}

function applyValue(options, flag, value) {
  if (flag === '--db') options.db = value;
  else if (flag === '--db-kind') options.dbKind = value;
  else if (flag === '--plan') options.plan = value;
  else if (flag === '--plan-sha256') options.planSha256 = value;
  else options.injectFailure = value;
}

function setMode(options, flag, modeFlags) {
  if (modeFlags.modeFlag && modeFlags.modeFlag !== flag) {
    throw new Error('--dry-run/--report/--apply 只能选一个');
  }
  modeFlags.modeFlag = flag;
  if (flag === '--dry-run') options.mode = 'dry-run';
  else if (flag === '--report') options.mode = 'report';
  else options.mode = 'apply';
}

function finalizeOptions(options, modeFlag) {
  if (options.dbKind && !['copy', 'prod'].includes(options.dbKind)) {
    throw new Error('--db-kind 只能是 copy 或 prod');
  }
  if (options.recover && modeFlag) {
    throw new Error('--recover 不能与 --dry-run/--report/--apply 同时使用');
  }
  for (const flag of ['plan', 'allowMissingSecretKey', 'requireQuiet']) {
    if (options[flag] && options.mode !== 'apply') {
      const name = {
        plan: '--plan',
        allowMissingSecretKey: '--allow-missing-secret-key',
        requireQuiet: '--require-quiet',
      }[flag];
      throw new Error(`${name} 只能与 --apply 同时使用`);
    }
  }
  if (options.planSha256) {
    if (!/^[a-f0-9]{64}$/.test(options.planSha256)) {
      throw new Error('--plan-sha256 必须是 64 位小写十六进制 sha256');
    }
    if (options.mode !== 'apply' || !options.plan) {
      throw new Error('--plan-sha256 只能与 --apply --plan 同时使用');
    }
  }
  if (options.injectFailure) {
    if (process.env.SUBDECK_MIGRATION_TEST !== '1') {
      throw new Error('--inject-failure 只允许在 SUBDECK_MIGRATION_TEST=1 的测试中使用');
    }
    if (!INJECT_POINTS.has(options.injectFailure)) {
      throw new Error('未知的 --inject-failure 注入点');
    }
  }
}

export function parseRerandomArgs(argv) {
  const options = {
    mode: 'dry-run',
    db: '',
    dbKind: '',
    plan: '',
    planSha256: '',
    injectFailure: '',
    json: false,
    recover: false,
    force: false,
    confirmProduction: false,
    allowMissingSecretKey: false,
    requireQuiet: false,
    help: false,
  };
  const modeFlags = { modeFlag: '' };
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
      applyBoolean(options, flag);
      continue;
    }
    if (MODE_FLAGS.has(flag)) {
      setMode(options, flag, modeFlags);
      continue;
    }
    if (VALUE_FLAGS.has(flag)) {
      const { value, consumed } = readValue(argv, index, flag, inlineValue);
      index += consumed;
      applyValue(options, flag, value);
      continue;
    }
    throw new Error(`未知参数：${arg}`);
  }
  finalizeOptions(options, modeFlags.modeFlag);
  return options;
}

export function usage(command) {
  return [
    `用法：node scripts/${command}.js [--dry-run|--report|--apply] [--db <path>] [--json]`,
    '      node scripts/migrate-slug-rerandom.js --recover --db <path>',
    '',
    '默认 --dry-run：只读，不写 DB、文件、备份或标记。',
    '--report 只读 DB，写 0600 JSON/Markdown 旧→新清单。',
    '--apply 先备份（DB + secret.key + manifest/SHA256SUMS），再在单事务内写入并写一次性标记。',
    '--plan <report.json> 用 --report 的冻结计划 apply：逐条校验旧值后按报告新值写入，不再重随机。',
    '--plan-sha256 <64hex> 核对 --plan 文件原始字节的 sha256（--report 输出 plan_sha256）；生产 apply 必填。',
    '生产目标 apply 必须提供 --plan 与 --plan-sha256；副本演练可省略，但报告会标注“非预审计划”。',
    '--plan 文件必须是非符号链接普通文件、≤32 MiB；生产 apply 还要求权限不宽于 0600 且属主为当前执行用户（PLAN_FILE_OWNER）。',
    '同一时刻只允许一个迁移/报告进程：禁止并发执行 report/apply（报告文件相互独立，但审计口径要求串行）。',
    '--allow-missing-secret-key 仅允许副本演练在缺少 secret.key 时继续，并显著告警。',
    '--require-quiet 要求停写（无活动连接、WAL/SHM 为空）；生产 apply 默认开启。',
    '--db 指向副本时必须显式加 --db-kind copy；--db 默认按生产目标处理。',
    '生产目标（默认 DATA_DIR、--db-kind prod、显式 --db）的 apply/recover 均须同时提供 --confirm-production 与 SUBDECK_MIGRATION_CONFIRM_PRODUCTION=1。',
    '--inject-failure 仅用于 SUBDECK_MIGRATION_TEST=1 的失败注入测试。',
  ].join('\n');
}

function markerFields(marker) {
  if (!marker?.present) {
    return { marker_present: false, marker_valid: false };
  }
  return {
    marker_present: true,
    marker_valid: Boolean(marker.valid),
    marker_applied_at: marker.parsed?.applied_at || '',
    marker_run_id: marker.parsed?.run_id || '',
    marker_forced: marker.parsed?.forced ?? false,
    marker_objects: marker.parsed?.summary?.objects ?? 0,
  };
}

function summaryParts(summary) {
  return [
    `objects=${summary.objects}`,
    `update=${summary.update}`,
    `keep=${summary.keep}`,
    `hidden_aggregates=${summary.hidden_aggregates || 0}`,
    `resources=${summary.resources}`,
    `aggregates=${summary.aggregates}`,
    `mcp=${summary.mcp_servers + summary.mcp_aggregations + summary.mcp_members}`,
    `family=${summary.family}`,
    `tool_scope_rewritten=${summary.tool_scope_rewritten || 0}`,
    `tool_scope_unmatched=${summary.tool_scope_unmatched || 0}`,
    `cache_rows=${summary.cache_rows || 0}`,
    `warnings=${summary.warnings}`,
  ];
}

export function emitRerandomSummary({
  mode,
  dbPath,
  database,
  summary,
  marker,
  json,
  extra = {},
  applyAllowed = false,
}) {
  const payload = {
    mode,
    db_path: dbPath,
    database,
    summary,
    ...extra,
    ...markerFields(marker),
    apply_allowed: applyAllowed,
  };
  for (const warning of Array.isArray(extra.warnings) ? extra.warnings : []) {
    console.error(`[${mode}] 警告 ${warning.code}: ${warning.message || ''}`.trim());
  }
  if (json) {
    console.log(JSON.stringify(payload));
    return;
  }
  console.log(
    `[${mode}] db=${dbPath} kind=${database.kind} sha256_before=${database.sha256_before} sha256_after=${database.sha256_after}`,
  );
  console.log(`[${mode}] ${summaryParts(summary).join(' ')}`);
  console.log(
    `[${mode}] marker_present=${payload.marker_present} marker_valid=${payload.marker_valid} apply_allowed=${payload.apply_allowed}`,
  );
  if (extra.backup_path) console.log(`[${mode}] backup=${extra.backup_path}`);
  if (extra.report_path) console.log(`[${mode}] report=${extra.report_path}`);
  if (extra.report_markdown_path) console.log(`[${mode}] report_md=${extra.report_markdown_path}`);
  if (extra.noop) console.log(`[${mode}] noop（无对象，未写 DB、未生成备份/报告）`);
  if (extra.plan_sha256) console.log(`[${mode}] plan_sha256=${extra.plan_sha256}`);
  if (extra.plan_source) console.log(`[${mode}] plan_source=${extra.plan_source}`);
}
