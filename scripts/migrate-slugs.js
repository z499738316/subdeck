#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { Database } from 'node:sqlite';
import {
  assertApplyTargetAllowed,
  assertCountsEqual,
  assertReadableFile,
  assertStableRead,
  fileTimestamp,
  getGitHead,
  jsonParseErrorInfo,
  resolveDbPath,
  schemaHash,
  sha256File,
  sidecarState,
  tableCounts,
} from './lib/migration-util.js';
import {
  assertProductionApplyConfirmed,
  databaseKind,
  emitSummary,
  parseMigrationArgs,
  usage,
} from './lib/migration-cli.js';
import { createBackup } from './lib/migration-backup.js';
import { applySlugUpdates, planSlugMigration, validateSlugState } from './lib/slug-data.js';
import { EMPTY_SUMMARY, buildReport, summarize } from './lib/slug-report.js';
import { finalizeReportFiles, prepareReportFiles } from './lib/slug-report-files.js';
import { databaseInfo, readOnlySnapshot, reportForApply } from './lib/slug-snapshot.js';
import { applyTokenUpdates, planTokens, validateCreatedTokens } from './lib/token-plan.js';
import { writeTokenInventory } from './lib/token-inventory.js';
import {
  cleanupApplyArtifacts,
  finalizeSlugApply,
  recoverPendingSlugArtifacts,
  warnPendingArtifacts,
} from './lib/apply-artifacts.js';
import { RERANDOM_ALREADY_APPLIED, readRerandomMarkerForPath } from './lib/rerandom-marker.js';

const COMMAND = 'migrate-slugs';

function emitNoop({ options, dbPath, kind, shaBefore, json }) {
  emitSummary({
    mode: options.mode,
    dbPath,
    json,
    database: {
      kind,
      sha256_before: shaBefore,
      sha256_after: shaBefore,
    },
    summary: EMPTY_SUMMARY,
    extra: { noop: true },
  });
}

function throwInjected(point, expected) {
  if (point === expected) throw new Error(`注入失败：${expected}`);
}

function rollbackQuietly(db) {
  try {
    db.exec('ROLLBACK');
  } catch {
    /* 事务可能已结束 */
  }
}

function applyInTransaction({
  rw,
  options,
  secretsDir,
  runStamp,
  kind,
  shaBefore,
  state,
  workspaceRoot,
  gitHead,
  snapshot,
}) {
  rw.exec('PRAGMA busy_timeout = 5000');
  rw.exec('PRAGMA foreign_keys = ON');
  rw.exec('BEGIN IMMEDIATE');
  const schemaBefore = schemaHash(rw);
  const countsBefore = tableCounts(rw);
  const plan = planSlugMigration(rw);
  const tokens = planTokens(rw, { generate: true });
  applySlugUpdates(
    rw,
    plan.entries,
    options.injectFailure === 'after-first-slug-update'
      ? () => throwInjected(options.injectFailure, 'after-first-slug-update')
      : undefined,
  );
  throwInjected(options.injectFailure, 'before-token-update');
  applyTokenUpdates(rw, tokens.entries);
  throwInjected(options.injectFailure, 'before-commit');
  validateSlugState(rw);
  validateCreatedTokens(rw, tokens.entries);
  if (schemaHash(rw) !== schemaBefore) throw new Error('迁移过程中 schema 发生变化');
  assertCountsEqual(countsBefore, tableCounts(rw));
  state.inventory = writeTokenInventory(secretsDir, runStamp, {
    kind,
    shaBefore,
    entries: tokens.entries,
  });
  state.report = prepareReportFiles({
    workspaceRoot,
    runStamp,
    report: reportForApply({ kind, shaBefore, snapshot, plan, tokens, gitHead }),
  });
  rw.exec('COMMIT');
  state.committed = true;
  return { plan, tokens };
}

function createApplyBackup({ dbPath, workspaceRoot, runStamp, snapshot, shaBefore, gitHead }) {
  return createBackup({
    dbPath,
    workspaceRoot,
    prefix: 'pre-slug',
    runStamp,
    expectedCounts: snapshot.counts,
    gitHead,
    sourceSha256: shaBefore,
  });
}

function runApplyTransaction({
  dbPath,
  options,
  secretsDir,
  secretsDirExisted,
  runStamp,
  kind,
  shaBefore,
  state,
  workspaceRoot,
  gitHead,
  snapshot,
}) {
  let rw = null;
  try {
    rw = new Database(dbPath);
    return applyInTransaction({
      rw,
      options,
      secretsDir,
      runStamp,
      kind,
      shaBefore,
      state,
      workspaceRoot,
      gitHead,
      snapshot,
    });
  } catch (err) {
    if (rw) rollbackQuietly(rw);
    if (!state.committed) cleanupApplyArtifacts(state, secretsDir, secretsDirExisted);
    throw err;
  } finally {
    if (rw) rw.close();
  }
}

function applyOnce({
  dbPath,
  snapshot,
  options,
  kind,
  shaBefore,
  workspaceRoot,
  runStamp,
  gitHead,
}) {
  const summary = summarize(snapshot.plan.entries, snapshot.tokenPlan, snapshot.warnings);
  if (summary.update + snapshot.tokenPlan.created === 0) return { noop: true, summary };

  const target = assertApplyTargetAllowed(dbPath);
  const backup = createApplyBackup({
    dbPath,
    workspaceRoot,
    runStamp,
    snapshot,
    shaBefore,
    gitHead,
  });
  const secretsDir = path.join(workspaceRoot, 'secrets');
  const secretsDirExisted = fs.existsSync(secretsDir);
  const state = { inventory: null, report: null, committed: false };
  assertApplyTargetAllowed(dbPath, { expected: target });
  const { plan, tokens } = runApplyTransaction({
    dbPath,
    options,
    secretsDir,
    secretsDirExisted,
    runStamp,
    kind,
    shaBefore,
    state,
    workspaceRoot,
    gitHead,
    snapshot,
  });
  const artifacts = finalizeSlugApply({ state, dbPath, injectFailure: options.injectFailure });
  return {
    noop: false,
    summary: summarize(plan.entries, tokens, snapshot.warnings),
    tokenInventoryPath: artifacts.tokenInventoryPath,
    backupPath: backup.dir,
    report_path: artifacts.report_path,
    report_markdown_path: artifacts.report_markdown_path,
  };
}

function emitReadOnly({
  options,
  dbPath,
  database,
  summary,
  workspaceRoot,
  runStamp,
  gitHead,
  snapshot,
  rerandomApplied = false,
}) {
  const extra = rerandomApplied ? { rerandom_applied: true } : {};
  if (options.mode === 'report') {
    const report = buildReport({
      mode: 'report',
      database,
      entries: snapshot.plan.entries,
      tokenPlan: snapshot.tokenPlan,
      warnings: snapshot.warnings,
      gitHead,
      generatedAt: new Date().toISOString(),
    });
    const files = prepareReportFiles({ workspaceRoot, runStamp, report });
    Object.assign(extra, finalizeReportFiles(files, database.sha256_after));
  }
  emitSummary({ mode: options.mode, dbPath, database, summary, json: options.json, extra });
}

function emitRecovered({ options, dbPath, kind, workspaceRoot }) {
  const recovered = recoverPendingSlugArtifacts({ dbPath, workspaceRoot });
  const database = recovered.report
    ? { ...recovered.report.database, sha256_after: recovered.shaAfter }
    : { kind, sha256_before: '', sha256_after: recovered.shaAfter };
  emitSummary({
    mode: 'recover',
    dbPath,
    json: options.json,
    database,
    summary: recovered.report?.summary || EMPTY_SUMMARY,
    extra: {
      report_path: recovered.report_path,
      report_markdown_path: recovered.report_markdown_path,
      token_inventory_path: recovered.tokenInventoryPath,
    },
  });
}

function reportApplied({ dbPath, kind, shaBefore, snapshot, json, result }) {
  emitSummary({
    mode: 'apply',
    dbPath,
    json,
    database: databaseInfo({
      kind,
      shaBefore,
      shaAfter: sha256File(dbPath),
      snapshot,
    }),
    summary: result.summary,
    extra: {
      backup_path: result.backupPath,
      report_path: result.report_path,
      report_markdown_path: result.report_markdown_path,
      token_inventory_path: result.tokenInventoryPath,
    },
  });
}

function applyRerandomGuard(dbPath, options) {
  const marker = readRerandomMarkerForPath(dbPath);
  if (!marker.present) return false;
  if (options.mode === 'apply' || options.recover) {
    const action = options.recover ? '--recover' : '--apply';
    const error = new Error(
      `${RERANDOM_ALREADY_APPLIED}: 该数据库已执行 P8-R3 全量重随机，旧入口不得再 ${action}；请使用 migrate-slug-rerandom.js`,
    );
    error.code = RERANDOM_ALREADY_APPLIED;
    throw error;
  }
  console.error('[migrate-slugs] 已执行 R3，旧入口不得再 apply，旧 plan/报告恢复不再适用');
  return true;
}

async function main() {
  const options = parseMigrationArgs(process.argv.slice(2), {
    allowReport: true,
    command: COMMAND,
  });
  if (options.help) {
    console.log(usage(COMMAND));
    return;
  }
  const dbPath = resolveDbPath(options.db);
  assertReadableFile(dbPath, '数据库');
  const workspaceRoot = path.dirname(dbPath);
  const kind = databaseKind(options);
  const rerandomMarker = applyRerandomGuard(dbPath, options);
  if (options.recover) {
    assertProductionApplyConfirmed(options, dbPath);
    emitRecovered({ options, dbPath, kind, workspaceRoot });
    return;
  }
  if (options.mode === 'apply') assertProductionApplyConfirmed(options, dbPath);
  const runStamp = fileTimestamp();
  const gitHead = getGitHead();
  const shaBefore = sha256File(dbPath);
  const sidecarsBefore = sidecarState(dbPath);
  const snapshot = readOnlySnapshot(dbPath);
  assertStableRead(dbPath, shaBefore, sidecarsBefore);

  const summary = summarize(snapshot.plan.entries, snapshot.tokenPlan, snapshot.warnings);
  const database = databaseInfo({ kind, shaBefore, shaAfter: shaBefore, snapshot });
  if (options.mode !== 'apply') {
    emitReadOnly({
      options,
      dbPath,
      database,
      summary,
      workspaceRoot,
      runStamp,
      gitHead,
      snapshot,
      rerandomApplied: rerandomMarker,
    });
    return;
  }

  performApply({
    options,
    dbPath,
    workspaceRoot,
    kind,
    runStamp,
    gitHead,
    shaBefore,
    snapshot,
    summary,
  });
}

function performApply({
  options,
  dbPath,
  workspaceRoot,
  kind,
  runStamp,
  gitHead,
  shaBefore,
  snapshot,
  summary,
}) {
  if (summary.update + snapshot.tokenPlan.created === 0) {
    warnPendingArtifacts({ workspaceRoot, command: COMMAND });
    emitNoop({ options, dbPath, kind, shaBefore, json: options.json });
    return;
  }
  const result = applyOnce({
    dbPath,
    snapshot,
    options,
    kind,
    shaBefore,
    workspaceRoot,
    runStamp,
    gitHead,
  });
  if (result.noop) {
    warnPendingArtifacts({ workspaceRoot, command: COMMAND });
    emitNoop({ options, dbPath, kind, shaBefore, json: options.json });
    return;
  }
  reportApplied({ dbPath, kind, shaBefore, snapshot, json: options.json, result });
}

main().catch((err) => {
  // 原始 JSON.parse 错误会带输入片段（可能含真实 slug），一律脱敏为固定文案。
  const message = err instanceof SyntaxError ? jsonParseErrorInfo(err) : err.message;
  const code = err.code && !String(message).includes(err.code) ? `（${err.code}）` : '';
  console.error(`[${COMMAND}] 失败${code}：${message}`);
  if (process.env.SUBDECK_MIGRATION_DEBUG === '1') console.error(err.stack);
  process.exitCode = 1;
});
