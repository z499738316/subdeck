import path from 'node:path';
import { Database } from 'node:sqlite';
import {
  assertApplyTargetAllowed,
  assertCountsEqual,
  randomId,
  schemaHash,
  sha256File,
  tableCounts,
} from './migration-util.js';
import { createBackup } from './migration-backup.js';
import { buildRerandomMarker, readRerandomMarker, writeRerandomMarker } from './rerandom-marker.js';
import { planRerandomFromSource, readRerandomSource } from './rerandom-plan.js';
import { applyRerandomSlugUpdates } from './rerandom-updates.js';
import { applyToolScopeUpdates, planToolScope, validateToolScope } from './rerandom-tool-scope.js';
import { invalidateRerandomCaches, validateRerandomCaches } from './rerandom-cache.js';
import { validateMarkerWritten, validateRerandomData } from './rerandom-validate.js';
import { buildRerandomReport } from './rerandom-report.js';
import {
  finalizeRerandomReportFiles,
  removeRerandomReportTemps,
  reportPaths,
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
  state,
}) {
  throwInjected(options.injectFailure, 'before-marker-write');
  const files = reportPaths(workspaceRoot, runStamp);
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
    countsBefore,
    schemaBefore,
  });
  const report = buildRerandomReport({
    mode: 'apply',
    database: databaseInfo(rw, { kind, shaBefore, integrity, schemaBefore }),
    plan,
    toolScope,
    cache,
    warnings: toolScope.warnings,
    gitHead,
    generatedAt: new Date().toISOString(),
    markerBefore,
    markerWritten: marker,
  });
  writeRerandomReportTemps(files, report);
  state.report = files;
  state.marker = marker;
  return marker;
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
  state,
}) {
  rw.exec('PRAGMA busy_timeout = 5000');
  rw.exec('PRAGMA foreign_keys = ON');
  rw.exec('BEGIN IMMEDIATE');
  const schemaBefore = schemaHash(rw);
  const countsBefore = tableCounts(rw);
  assertCountsEqual(snapshot.counts, countsBefore);
  const markerBefore = readRerandomMarker(rw);
  const plan = planRerandomFromSource(readRerandomSource(rw));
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
    if (!args.state.committed) removeRerandomReportTemps(args.state.report);
    throw err;
  } finally {
    if (rw) rw.close();
  }
}

function finalizeApply({ state, dbPath, injectFailure }) {
  const shaAfter = sha256File(dbPath);
  try {
    throwInjected(injectFailure, 'after-commit');
    const files = finalizeRerandomReportFiles(state.report, shaAfter);
    return { shaAfter, ...files, marker: state.marker };
  } catch (err) {
    const temp = state.report?.tempJson || '（未找到）';
    throw new Error(
      `提交已完成但 R3 报告落盘失败：${err.message}。0600 临时报告保留在：${temp}；请勿删除，修复磁盘/权限后运行 --recover --db <path>。`,
      { cause: err },
    );
  }
}

function createApplyBackup({ dbPath, workspaceRoot, runStamp, snapshot, shaBefore, gitHead }) {
  return createBackup({
    dbPath,
    workspaceRoot,
    prefix: 'pre-slug-rerandom',
    runStamp,
    expectedCounts: snapshot.counts,
    gitHead,
    sourceSha256: shaBefore,
  });
}

export function applyRerandom({
  dbPath,
  options,
  kind,
  shaBefore,
  snapshot,
  workspaceRoot,
  runStamp,
  gitHead,
}) {
  const target = assertApplyTargetAllowed(dbPath);
  warnPendingRerandomReports(workspaceRoot);
  const backup = createApplyBackup({
    dbPath,
    workspaceRoot,
    runStamp,
    snapshot,
    shaBefore,
    gitHead,
  });
  const state = { report: null, marker: null, committed: false };
  assertApplyTargetAllowed(dbPath, { expected: target });
  const result = runTransaction({
    dbPath,
    options,
    workspaceRoot,
    runStamp,
    gitHead,
    kind,
    shaBefore,
    snapshot,
    state,
  });
  const finalized = finalizeApply({ state, dbPath, injectFailure: options.injectFailure });
  return { ...result, ...finalized, backupPath: backup.dir };
}
