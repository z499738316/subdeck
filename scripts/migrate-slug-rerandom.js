#!/usr/bin/env node
import path from 'node:path';
import {
  assertQuietTarget,
  assertReadableFile,
  assertStableRead,
  fileTimestamp,
  getGitHead,
  resolveDbPath,
  sha256File,
  sidecarState,
  walDigest,
} from './lib/migration-util.js';
import {
  assertProductionApplyConfirmed,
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
  removeFinalRerandomReportFiles,
  removeRerandomReportTemps,
  reportPaths,
  warnPendingRerandomReports,
  writeRerandomReportTemps,
} from './lib/rerandom-report-files.js';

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

function throwReportInjected(options) {
  if (options.injectFailure === 'report-finalize') throw new Error('注入失败：report-finalize');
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
}) {
  const dirWarnings = ensurePrivateReportDir(workspaceRoot);
  const warnings = [...snapshot.toolScope.warnings, ...dirWarnings];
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
  const files = reportPaths(workspaceRoot, runStamp);
  try {
    writeRerandomReportTemps(files, report);
    throwReportInjected(options);
    const shaAfter = sha256File(dbPath);
    const finalized = finalizeRerandomReportFiles(files, shaAfter);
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
    removeRerandomReportTemps(files);
    removeFinalRerandomReportFiles(files);
    throw err;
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

function emitRecovered({ options, dbPath, kind, workspaceRoot }) {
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
    },
    applyAllowed: false,
  });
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
  const loaded = loadFrozenPlan(path.resolve(options.plan));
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
}) {
  const marker = snapshot.marker;
  assertRerandomAllowed(marker, { force: options.force });
  if (snapshot.plan.entries.length === 0) {
    warnPendingRerandomReports(workspaceRoot);
    emitNoop({ options, dbPath, kind, shaBefore, snapshot, marker });
    return;
  }
  const { frozenPlan, warnings: planWarnings } = prepareFrozenPlan({
    options,
    snapshot,
    production: targetInfo.production,
  });
  const dirWarnings = ensurePrivateReportDir(workspaceRoot);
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
  if (options.recover) {
    assertProductionApplyConfirmed(options, dbPath);
    ensurePrivateReportDir(workspaceRoot);
    emitRecovered({ options, dbPath, kind, workspaceRoot });
    return;
  }
  if (options.mode === 'apply') assertProductionApplyConfirmed(options, dbPath);
  const requireQuiet =
    Boolean(options.requireQuiet) || (options.mode === 'apply' && targetInfo.production);
  // 停写门禁必须在任何只读连接创建 -shm 之前执行；之后的自检读数会留下读标记。
  if (requireQuiet) assertQuietTarget(dbPath);
  const marker = readRerandomMarkerForPath(dbPath);
  if (marker.present && !options.force && ['apply', 'report'].includes(options.mode)) {
    assertRerandomAllowed(marker);
  }
  const runStamp = fileTimestamp();
  const gitHead = getGitHead();
  const shaBefore = sha256File(dbPath);
  const baseline = { main: shaBefore, wal: walDigest(dbPath) };
  const sidecarsBefore = sidecarState(dbPath);
  const snapshot = readRerandomSnapshot(dbPath);
  assertStableRead(dbPath, shaBefore, sidecarsBefore);
  if (options.mode === 'dry-run') {
    const blocked = marker.present && !options.force;
    emitDryRun({ options, dbPath, kind, shaBefore, snapshot, blocked });
    return;
  }
  if (options.mode === 'report') {
    emitReport({ options, dbPath, kind, shaBefore, snapshot, workspaceRoot, runStamp, gitHead });
    return;
  }
  runApply({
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
  });
}

try {
  main();
} catch (err) {
  const code = err.code && !String(err.message).includes(err.code) ? `（${err.code}）` : '';
  console.error(`[${COMMAND}] 失败${code}：${err.message}`);
  if (process.env.SUBDECK_MIGRATION_DEBUG === '1') console.error(err.stack);
  process.exitCode = 1;
}
