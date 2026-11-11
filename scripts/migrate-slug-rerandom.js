#!/usr/bin/env node
import path from 'node:path';
import {
  assertApplyTargetAllowed,
  assertQuietTarget,
  assertReadableFile,
  assertStableRead,
  fileTimestamp,
  getGitHead,
  jsonParseErrorInfo,
  resolveDbPath,
  sha256File,
  sidecarState,
  walDigest,
} from './lib/migration-util.js';
import {
  assertProductionApplyConfirmed,
  assertRealtestTargetAllowed,
  assertReportTargetAllowed,
  databaseKind,
  productionTargetInfo,
} from './lib/migration-cli.js';
import { emitRerandomSummary, parseRerandomArgs, usage } from './lib/rerandom-cli.js';
import { assertRerandomAllowed, readRerandomMarkerForPath } from './lib/rerandom-marker.js';
import { emptyRerandomSummary } from './lib/rerandom-plan.js';
import { readRerandomSnapshot } from './lib/rerandom-snapshot.js';
import { applyRerandom } from './lib/rerandom-apply.js';
import { recoverPendingRerandomReport } from './lib/rerandom-recover.js';
import { buildRerandomReport, summarizeReport } from './lib/rerandom-report.js';
import { loadFrozenPlan, validateFrozenPlanAgainstSource } from './lib/rerandom-plan-file.js';
import {
  ensurePrivateReportDir,
  finalizeRerandomReportFiles,
  reserveReportFiles,
  sidecarWarnings,
  warnPendingRerandomReports,
  writeRerandomReportTemps,
} from './lib/rerandom-report-files.js';
import { reportCompletionError } from './lib/rerandom-report-failure.js';

const COMMAND = 'migrate-slug-rerandom';

function databaseInfo({ kind, shaBefore, shaAfter, snapshot, walSha }) {
  return {
    kind,
    sha256_before: shaBefore,
    sha256_after: shaAfter,
    integrity: snapshot.integrity.integrity,
    foreign_keys: snapshot.integrity.foreign_keys,
    journal_mode: snapshot.journal,
    schema_sha256: snapshot.schema,
    ...(walSha === undefined ? {} : { wal_sha256: walSha }),
  };
}

function emptyReportSummary() {
  const summary = emptyRerandomSummary();
  return {
    ...summary,
    tool_scope_tokens: 0,
    tool_scope_rewritten: 0,
    tool_scope_unmatched: 0,
    cache_rows: 0,
    cached_aggregates: 0,
  };
}

function emitDryRun({ options, dbPath, kind, shaBefore, snapshot, blocked }) {
  const summary = blocked
    ? emptyReportSummary()
    : summarizeReport({
        plan: snapshot.plan,
        toolScope: snapshot.toolScope,
        cache: { cache_rows: 0, cached_aggregates: 0 },
        warnings: snapshot.toolScope.warnings,
      });
  emitRerandomSummary({
    mode: 'dry-run',
    dbPath,
    json: options.json,
    database: databaseInfo({
      kind,
      shaBefore,
      shaAfter: shaBefore,
      snapshot,
      walSha: walDigest(dbPath),
    }),
    summary,
    marker: snapshot.marker,
    extra: blocked ? { force_required: true } : {},
    applyAllowed: !blocked,
  });
}

function throwReportInjected(options, point) {
  if (options.injectFailure === point) throw new Error(`注入失败：${point}`);
}

function emitReport({
  options,
  dbPath,
  kind,
  shaBefore,
  snapshot,
  workspaceRoot,
  runStamp,
  gitHead,
  chmodAllowed = true,
}) {
  const dirWarnings = ensurePrivateReportDir(workspaceRoot, { chmodAllowed });
  const warnings = [...snapshot.toolScope.warnings, ...dirWarnings, ...sidecarWarnings(dbPath)];
  const database = (shaAfter) =>
    databaseInfo({ kind, shaBefore, shaAfter, snapshot, walSha: walDigest(dbPath) });
  const report = buildRerandomReport({
    mode: 'report',
    database: database(shaBefore),
    plan: snapshot.plan,
    toolScope: snapshot.toolScope,
    cache: { cache_rows: 0, cached_aggregates: 0 },
    warnings,
    gitHead,
    generatedAt: new Date().toISOString(),
    markerBefore: snapshot.marker,
    markerWritten: null,
    planInfo: {
      source: 'generated_report',
      reviewed: false,
      note: '待人工审阅后作为 --plan 使用',
    },
  });
  let files = null;
  try {
    files = reserveReportFiles(workspaceRoot, runStamp);
    writeRerandomReportTemps(files, report);
    throwReportInjected(options, 'report-finalize');
    const shaAfter = sha256File(dbPath);
    const finalized = finalizeRerandomReportFiles(files, shaAfter, {
      afterJsonFinalize: () => throwReportInjected(options, 'after-json-finalize'),
    });
    emitRerandomSummary({
      mode: 'report',
      dbPath,
      json: options.json,
      database: database(shaAfter),
      summary: report.summary,
      marker: snapshot.marker,
      extra: { ...finalized, warnings },
      applyAllowed: true,
    });
  } catch (err) {
    throw reportCompletionError(err, files);
  }
}

function emitNoop({ options, dbPath, kind, shaBefore, snapshot, marker }) {
  emitRerandomSummary({
    mode: 'apply',
    dbPath,
    json: options.json,
    database: databaseInfo({ kind, shaBefore, shaAfter: shaBefore, snapshot }),
    summary: emptyReportSummary(),
    marker,
    extra: { noop: true },
    applyAllowed: true,
  });
}

function emitApplied({ options, dbPath, kind, shaBefore, snapshot, result }) {
  const summary = summarizeReport({
    plan: result.plan,
    toolScope: result.toolScope,
    cache: result.cache,
    warnings: result.warnings || result.toolScope.warnings,
  });
  emitRerandomSummary({
    mode: 'apply',
    dbPath,
    json: options.json,
    database: databaseInfo({ kind, shaBefore, shaAfter: result.shaAfter, snapshot }),
    summary,
    marker: { present: true, valid: true, parsed: result.marker },
    extra: {
      backup_path: result.backupPath,
      report_path: result.report_path,
      report_markdown_path: result.report_markdown_path,
      run_id: result.marker.run_id,
      plan_source: result.planSource,
      warnings: result.warnings || [],
    },
    applyAllowed: true,
  });
}

function emitRecovered({ options, dbPath, kind, workspaceRoot, dirWarnings = [] }) {
  const recovered = recoverPendingRerandomReport({ dbPath, workspaceRoot });
  const report = recovered.report || {};
  emitRerandomSummary({
    mode: 'recover',
    dbPath,
    json: options.json,
    database: {
      kind,
      sha256_before: report.database?.sha256_before || '',
      sha256_after: recovered.shaAfter,
    },
    summary: report.summary || emptyReportSummary(),
    marker: readRerandomMarkerForPath(dbPath),
    extra: {
      report_path: recovered.report_path,
      report_markdown_path: recovered.report_markdown_path,
      plan_source: recovered.report?.plan?.source || '',
      warnings: dirWarnings,
    },
    applyAllowed: false,
  });
}

function planError(code, message) {
  const error = new Error(`${message}（${code}）`);
  error.code = code;
  return error;
}

function assertPlanSha256(options, loaded, production) {
  if (options.planSha256) {
    if (loaded.sha256 !== options.planSha256) {
      throw planError(
        'PLAN_SHA256_MISMATCH',
        '--plan-sha256 与计划文件原始字节 sha256 不一致，拒绝执行',
      );
    }
    return;
  }
  if (production) {
    throw planError(
      'PLAN_SHA256_REQUIRED',
      '生产 apply 必须提供 --plan-sha256 <64位小写十六进制>（--report 输出 plan_sha256）',
    );
  }
}

function prepareFrozenPlan({ options, snapshot, production }) {
  if (!options.plan) {
    if (production) {
      throw new Error(
        '生产 apply 必须提供 --plan <report.json>：先 --report 生成旧→新清单并人工审阅，再冻结执行',
      );
    }
    return { frozenPlan: null, warnings: [] };
  }
  const loaded = loadFrozenPlan(path.resolve(options.plan), { production });
  assertPlanSha256(options, loaded, production);
  validateFrozenPlanAgainstSource(loaded, snapshot.source);
  return { frozenPlan: loaded, warnings: loaded.warnings };
}

function runApply({
  options,
  dbPath,
  kind,
  workspaceRoot,
  runStamp,
  gitHead,
  shaBefore,
  snapshot,
  targetInfo,
  baseline,
  chmodAllowed = true,
}) {
  const marker = snapshot.marker;
  assertRerandomAllowed(marker, { force: options.force });
  if (snapshot.plan.entries.length === 0) {
    warnPendingRerandomReports(workspaceRoot);
    emitNoop({ options, dbPath, kind, shaBefore, snapshot, marker });
    return;
  }
  // N8：冻结计划与 --plan-sha256 校验必须先于报告目录 chmod，坏 sha 不得产生副作用。
  const { frozenPlan, warnings: planWarnings } = prepareFrozenPlan({
    options,
    snapshot,
    production: targetInfo.production,
  });
  const dirWarnings = ensurePrivateReportDir(workspaceRoot, { chmodAllowed });
  const result = applyRerandom({
    dbPath,
    options,
    kind,
    shaBefore,
    snapshot,
    workspaceRoot,
    runStamp,
    gitHead,
    frozenPlan,
    baseline,
    planWarnings: [...planWarnings, ...dirWarnings],
  });
  emitApplied({ options, dbPath, kind, shaBefore, snapshot, result });
}

/**
 * 目标合法性检查必须先于备份/报告目录 chmod/写入；recover 在此顺带处理目录权限。
 */
function guardTargets({ options, dbPath, workspaceRoot, targetInfo }) {
  const chmodAllowed = !targetInfo.production;
  if (options.recover) {
    assertProductionApplyConfirmed(options, dbPath);
    assertApplyTargetAllowed(dbPath);
    // N10：recover 与 report 共用母本 withinRoot 检查（含任意深度子目录），先于目录 chmod。
    assertRealtestTargetAllowed(dbPath, { action: 'recover' });
    const dirWarnings = ensurePrivateReportDir(workspaceRoot, { chmodAllowed });
    return { chmodAllowed, recoverWarnings: dirWarnings };
  }
  if (options.mode === 'apply') {
    assertProductionApplyConfirmed(options, dbPath);
    assertApplyTargetAllowed(dbPath);
    assertRealtestTargetAllowed(dbPath, { action: 'apply' });
  }
  if (options.mode === 'report') {
    // 报告含真实 slug，母本目录必须在任何 chmod/写报告之前拒绝。
    assertReportTargetAllowed(dbPath);
  }
  return { chmodAllowed };
}

/**
 * 测试专用固定时间戳：只允许在 SUBDECK_MIGRATION_TEST=1 下覆盖，
 * 让并发用例确定性地制造“同毫秒报告文件名”场景。
 */
function migrationRunStamp() {
  const override = process.env.SUBDECK_MIGRATION_RUN_STAMP;
  if (process.env.SUBDECK_MIGRATION_TEST === '1' && override) return override;
  return fileTimestamp();
}

function main() {
  const options = parseRerandomArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage(COMMAND));
    return;
  }
  const dbPath = resolveDbPath(options.db);
  assertReadableFile(dbPath, '数据库');
  const workspaceRoot = path.dirname(dbPath);
  const targetInfo = productionTargetInfo(options, dbPath);
  const kind = targetInfo.production ? 'prod' : databaseKind(options);
  const { chmodAllowed, recoverWarnings } = guardTargets({
    options,
    dbPath,
    workspaceRoot,
    targetInfo,
  });
  if (options.recover) {
    emitRecovered({ options, dbPath, kind, workspaceRoot, dirWarnings: recoverWarnings });
    return;
  }
  const requireQuiet =
    Boolean(options.requireQuiet) || (options.mode === 'apply' && targetInfo.production);
  // 停写门禁必须在任何只读连接创建 -shm 之前执行；之后的自检读数会留下读标记。
  if (requireQuiet) assertQuietTarget(dbPath);
  const marker = readRerandomMarkerForPath(dbPath);
  if (marker.present && !options.force && ['apply', 'report'].includes(options.mode)) {
    assertRerandomAllowed(marker);
  }
  const runStamp = migrationRunStamp();
  const gitHead = getGitHead();
  const shaBefore = sha256File(dbPath);
  const baseline = { main: shaBefore, wal: walDigest(dbPath) };
  const sidecarsBefore = sidecarState(dbPath);
  const snapshot = readRerandomSnapshot(dbPath);
  assertStableRead(dbPath, shaBefore, sidecarsBefore);
  const context = { options, dbPath, kind, shaBefore, snapshot, workspaceRoot, runStamp, gitHead };
  if (options.mode === 'dry-run') {
    emitDryRun({ ...context, blocked: marker.present && !options.force });
    return;
  }
  if (options.mode === 'report') {
    emitReport({ ...context, chmodAllowed });
    return;
  }
  runApply({ ...context, targetInfo, baseline, chmodAllowed });
}

try {
  main();
} catch (err) {
  // JSON.parse 的 err.message 会带输入片段（可能含真实 slug），一律脱敏。
  const message = err instanceof SyntaxError ? jsonParseErrorInfo(err) : err.message;
  const code = err.code && !String(message).includes(err.code) ? `（${err.code}）` : '';
  console.error(`[${COMMAND}] 失败${code}：${message}`);
  if (process.env.SUBDECK_MIGRATION_DEBUG === '1') console.error(err.stack);
  process.exitCode = 1;
}
