import path from 'node:path';
import { Database } from 'node:sqlite';
import {
  assertApplyTargetAllowed,
  assertCountsEqual,
  assertQuietUnchanged,
  checkpointWal,
  randomId,
  schemaHash,
  sha256File,
  tableCounts,
} from './migration-util.js';
import { createBackup } from './migration-backup.js';
import {
  assertRerandomAllowed,
  buildRerandomMarker,
  readRerandomMarker,
  writeRerandomMarker,
} from './rerandom-marker.js';
import { planRerandomFromSource, readRerandomSource } from './rerandom-plan.js';
import { validateFrozenPlanAgainstSource } from './rerandom-plan-file.js';
import { applyRerandomSlugUpdates } from './rerandom-updates.js';
import { applyToolScopeUpdates, planToolScope, validateToolScope } from './rerandom-tool-scope.js';
import { invalidateRerandomCaches, validateRerandomCaches } from './rerandom-cache.js';
import {
  countSettingsInserts,
  validateMarkerWritten,
  validateRerandomData,
} from './rerandom-validate.js';
import { buildRerandomReport } from './rerandom-report.js';
import {
  finalizeRerandomReportFiles,
  removeFinalRerandomReportFiles,
  removeRerandomReportTemps,
  reserveReportFiles,
  retainedReportArtifacts,
  warnPendingRerandomReports,
  writeRerandomReportTemps,
} from './rerandom-report-files.js';

/*
 * R3 apply：备份 → 单事务（slug + tool_scope + 缓存 + 校验 + marker + 报告临时文件）
 * → COMMIT → 报告补哈希落盘。任一步失败回滚并清临时报告，备份保留。
 */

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

function databaseInfo(db, { kind, shaBefore, integrity, schemaBefore }) {
  return {
    kind,
    sha256_before: shaBefore,
    sha256_after: '',
    integrity: integrity.integrity,
    foreign_keys: integrity.foreign_keys,
    journal_mode: String(db.prepare('PRAGMA journal_mode').get()?.journal_mode || 'unknown'),
    schema_sha256: schemaBefore,
  };
}

function prepareMarker({ runStamp, gitHead, forced, files, objects }) {
  return buildRerandomMarker({
    appliedAt: new Date().toISOString(),
    runId: `${runStamp}-${randomId()}`,
    gitHead,
    forced,
    reportFile: path.basename(files.jsonPath),
    objects,
  });
}

function validateBeforeMarker({ rw, plan, toolScope, schemaBefore, countsBefore }) {
  const integrity = validateRerandomData({ db: rw, plan, schemaBefore, countsBefore });
  validateToolScope(rw, toolScope.updates);
  validateRerandomCaches(rw);
  return integrity;
}

function writeMarkerAndReport({
  rw,
  options,
  workspaceRoot,
  runStamp,
  gitHead,
  kind,
  shaBefore,
  schemaBefore,
  countsBefore,
  plan,
  toolScope,
  cache,
  integrity,
  markerBefore,
  settingsInserted,
  planInfo,
  extraWarnings,
  state,
}) {
  throwInjected(options.injectFailure, 'before-marker-write');
  const files = reserveReportFiles(workspaceRoot, runStamp);
  state.report = files;
  const marker = prepareMarker({
    runStamp,
    gitHead,
    forced: Boolean(markerBefore.present),
    files,
    objects: plan.entries.length,
  });
  writeRerandomMarker(rw, marker);
  validateMarkerWritten({
    db: rw,
    marker,
    markerInserted: !markerBefore.present,
    settingsInserted,
    countsBefore,
    schemaBefore,
  });
  const warnings = [...toolScope.warnings, ...extraWarnings];
  const report = buildRerandomReport({
    mode: 'apply',
    database: databaseInfo(rw, { kind, shaBefore, integrity, schemaBefore }),
    plan,
    toolScope,
    cache,
    warnings,
    gitHead,
    generatedAt: new Date().toISOString(),
    markerBefore,
    markerWritten: marker,
    planInfo,
  });
  writeRerandomReportTemps(files, report);
  state.report = files;
  state.marker = marker;
  return marker;
}

function applyPlanChanges(rw, plan, options) {
  applyRerandomSlugUpdates(
    rw,
    plan.entries,
    options.injectFailure === 'after-first-slug-update'
      ? () => throwInjected(options.injectFailure, 'after-first-slug-update')
      : undefined,
  );
  const toolScope = planToolScope(rw, plan);
  applyToolScopeUpdates(rw, toolScope.updates);
  const cache = invalidateRerandomCaches(rw);
  return { toolScope, cache };
}

function applyInTransaction({
  rw,
  options,
  workspaceRoot,
  runStamp,
  gitHead,
  kind,
  shaBefore,
  snapshot,
  frozenPlan,
  planInfo,
  extraWarnings,
  state,
}) {
  rw.exec('PRAGMA busy_timeout = 5000');
  rw.exec('PRAGMA foreign_keys = ON');
  rw.exec('BEGIN IMMEDIATE');
  const schemaBefore = schemaHash(rw);
  const countsBefore = tableCounts(rw);
  assertCountsEqual(snapshot.counts, countsBefore);
  const markerBefore = readRerandomMarker(rw);
  assertRerandomAllowed(markerBefore, { force: options.force });
  const source = readRerandomSource(rw);
  const plan = frozenPlan
    ? validateFrozenPlanAgainstSource(frozenPlan, source)
    : planRerandomFromSource(source);
  const settingsInserted = countSettingsInserts(plan);
  const { toolScope, cache } = applyPlanChanges(rw, plan, options);
  const integrity = validateBeforeMarker({ rw, plan, toolScope, schemaBefore, countsBefore });
  const marker = writeMarkerAndReport({
    rw,
    options,
    workspaceRoot,
    runStamp,
    gitHead,
    kind,
    shaBefore,
    schemaBefore,
    countsBefore,
    plan,
    toolScope,
    cache,
    integrity,
    markerBefore,
    settingsInserted,
    planInfo,
    extraWarnings,
    state,
  });
  throwInjected(options.injectFailure, 'before-commit');
  rw.exec('COMMIT');
  state.committed = true;
  return { plan, toolScope, cache, marker };
}

function runTransaction(args) {
  let rw = null;
  try {
    rw = new Database(args.dbPath);
    return applyInTransaction({ ...args, rw });
  } catch (err) {
    if (rw) rollbackQuietly(rw);
    if (!args.state.committed) {
      removeRerandomReportTemps(args.state.report);
      removeFinalRerandomReportFiles(args.state.report);
    }
    throw err;
  } finally {
    if (rw) rw.close();
  }
}

const FINALIZE_PHASE_LABELS = {
  'post-commit': '提交后目标复核前',
  'target-check': '目标 inode 复核',
  checkpoint: 'WAL checkpoint ',
  hash: '提交后哈希计算',
};

function finalizeFailure(phase, err, files) {
  const label = err.phase ? '' : `${FINALIZE_PHASE_LABELS[phase] || phase}失败：`;
  const detail = err.phase ? err.message : `${err.message}。${retainedReportArtifacts(files)}`;
  const error = new Error(
    `提交已完成但 ${label}${detail}；请勿删除，修复后运行 --recover --db <path>（recover 会先 checkpoint 再计算最终哈希）。`,
    { cause: err },
  );
  error.code = err.code || 'REPORT_FINALIZE_FAILED';
  error.phase = err.phase || phase;
  return error;
}

function finalizeApply({ state, dbPath, injectFailure, target }) {
  try {
    throwInjected(injectFailure, 'after-commit');
  } catch (err) {
    throw finalizeFailure('post-commit', err, state.report);
  }
  try {
    assertApplyTargetAllowed(dbPath, { expected: target });
  } catch (err) {
    throw finalizeFailure('target-check', err, state.report);
  }
  try {
    checkpointWal(dbPath, { label: 'apply 提交' });
  } catch (err) {
    throw finalizeFailure('checkpoint', err, state.report);
  }
  let shaAfter;
  try {
    shaAfter = sha256File(dbPath);
  } catch (err) {
    throw finalizeFailure('hash', err, state.report);
  }
  try {
    return {
      shaAfter,
      ...finalizeRerandomReportFiles(state.report, shaAfter, {
        afterJsonFinalize: () => throwInjected(injectFailure, 'after-json-finalize'),
      }),
      marker: state.marker,
    };
  } catch (err) {
    throw finalizeFailure('markdown-finalize', err, state.report);
  }
}

function createApplyBackup({
  dbPath,
  options,
  workspaceRoot,
  runStamp,
  snapshot,
  shaBefore,
  gitHead,
}) {
  return createBackup({
    dbPath,
    workspaceRoot,
    prefix: 'pre-slug-rerandom',
    runStamp,
    expectedCounts: snapshot.counts,
    gitHead,
    sourceSha256: shaBefore,
    allowMissingSecretKey: Boolean(options.allowMissingSecretKey),
  });
}

function prepareApplyBackup(ctx, baseline, target) {
  assertQuietUnchanged(ctx.dbPath, baseline, 'apply 前');
  const backup = createApplyBackup(ctx);
  assertQuietUnchanged(ctx.dbPath, baseline, '备份后');
  assertApplyTargetAllowed(ctx.dbPath, { expected: target });
  assertQuietUnchanged(ctx.dbPath, baseline, '事务前');
  return backup;
}

function runtimePlanInfo() {
  return {
    source: 'runtime_random',
    reviewed: false,
    note: '非预审计划：副本演练运行时随机生成，未经 --report 人工审阅',
  };
}

const NOT_REVIEWED_WARNING = {
  code: 'PLAN_NOT_REVIEWED',
  table: 'plan',
  id: null,
  message:
    '本次 apply 未使用 --plan 冻结计划，仅供副本演练；生产 apply 必须提供 --report 生成并审阅的计划',
};

export function applyRerandom({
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
  planWarnings = [],
}) {
  const target = assertApplyTargetAllowed(dbPath);
  warnPendingRerandomReports(workspaceRoot);
  const ctx = {
    dbPath,
    options,
    workspaceRoot,
    runStamp,
    gitHead,
    kind,
    shaBefore,
    snapshot,
    frozenPlan,
  };
  const backup = prepareApplyBackup(ctx, baseline, target);
  const planInfo = frozenPlan
    ? { source: 'reviewed_report', reviewed: true, note: '按 --plan 冻结计划执行，未重新随机' }
    : runtimePlanInfo();
  const extraWarnings = [
    ...planWarnings,
    ...backup.warnings,
    ...(frozenPlan ? [] : [NOT_REVIEWED_WARNING]),
  ];
  const state = { report: null, marker: null, committed: false };
  const result = runTransaction({ ...ctx, planInfo, extraWarnings, state });
  const finalized = finalizeApply({
    state,
    dbPath,
    injectFailure: options.injectFailure,
    target,
  });
  return {
    ...result,
    ...finalized,
    backupPath: backup.dir,
    warnings: extraWarnings,
    planSource: planInfo.source,
  };
}
