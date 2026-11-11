#!/usr/bin/env node
import path from 'node:path';
import {
  assertReadableFile,
  assertStableRead,
  fileTimestamp,
  getGitHead,
  resolveDbPath,
  sha256File,
  sidecarState,
} from './lib/migration-util.js';
import { assertProductionApplyConfirmed, databaseKind } from './lib/migration-cli.js';
import { emitRerandomSummary, parseRerandomArgs, usage } from './lib/rerandom-cli.js';
import { assertRerandomAllowed, readRerandomMarkerForPath } from './lib/rerandom-marker.js';
import { emptyRerandomSummary } from './lib/rerandom-plan.js';
import { readRerandomSnapshot } from './lib/rerandom-snapshot.js';
import { applyRerandom } from './lib/rerandom-apply.js';
import { recoverPendingRerandomReport } from './lib/rerandom-recover.js';
import { buildRerandomReport, summarizeReport } from './lib/rerandom-report.js';
import {
  finalizeRerandomReportFiles,
  prepareRerandomReportFiles,
  warnPendingRerandomReports,
} from './lib/rerandom-report-files.js';

const COMMAND = 'migrate-slug-rerandom';

function databaseInfo({ kind, shaBefore, shaAfter, snapshot }) {
  return {
    kind,
    sha256_before: shaBefore,
    sha256_after: shaAfter,
    integrity: snapshot.integrity.integrity,
    foreign_keys: snapshot.integrity.foreign_keys,
    journal_mode: snapshot.journal,
    schema_sha256: snapshot.schema,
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
  const extra = blocked ? { apply_allowed: false, force_required: true } : { apply_allowed: true };
  emitRerandomSummary({
    mode: 'dry-run',
    dbPath,
    json: options.json,
    database: databaseInfo({ kind, shaBefore, shaAfter: shaBefore, snapshot }),
    summary,
    marker: snapshot.marker,
    extra,
  });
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
  const report = buildRerandomReport({
    mode: 'report',
    database: databaseInfo({ kind, shaBefore, shaAfter: shaBefore, snapshot }),
    plan: snapshot.plan,
    toolScope: snapshot.toolScope,
    cache: { cache_rows: 0, cached_aggregates: 0 },
    warnings: snapshot.toolScope.warnings,
    gitHead,
    generatedAt: new Date().toISOString(),
    markerBefore: snapshot.marker,
    markerWritten: null,
  });
  const files = prepareRerandomReportFiles({ workspaceRoot, runStamp, report });
  const finalized = finalizeRerandomReportFiles(files, sha256File(dbPath));
  emitRerandomSummary({
    mode: 'report',
    dbPath,
    json: options.json,
    database: databaseInfo({ kind, shaBefore, shaAfter: sha256File(dbPath), snapshot }),
    summary: report.summary,
    marker: snapshot.marker,
    extra: { ...finalized, apply_allowed: true },
  });
}

function emitNoop({ options, dbPath, kind, shaBefore, snapshot, marker }) {
  emitRerandomSummary({
    mode: 'apply',
    dbPath,
    json: options.json,
    database: databaseInfo({ kind, shaBefore, shaAfter: shaBefore, snapshot }),
    summary: emptyReportSummary(),
    marker,
    extra: { noop: true, apply_allowed: true },
  });
}

function emitApplied({ options, dbPath, kind, shaBefore, snapshot, result }) {
  const summary = summarizeReport({
    plan: result.plan,
    toolScope: result.toolScope,
    cache: result.cache,
    warnings: result.toolScope.warnings,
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
      apply_allowed: true,
    },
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
      apply_allowed: false,
    },
  });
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
}) {
  const marker = snapshot.marker;
  assertRerandomAllowed(marker, { force: options.force });
  if (snapshot.plan.entries.length === 0) {
    warnPendingRerandomReports(workspaceRoot);
    emitNoop({ options, dbPath, kind, shaBefore, snapshot, marker });
    return;
  }
  const result = applyRerandom({
    dbPath,
    options,
    kind,
    shaBefore,
    snapshot,
    workspaceRoot,
    runStamp,
    gitHead,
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
  const kind = databaseKind(options);
  if (options.recover) {
    assertProductionApplyConfirmed(options, dbPath);
    emitRecovered({ options, dbPath, kind, workspaceRoot });
    return;
  }
  if (options.mode === 'apply') assertProductionApplyConfirmed(options, dbPath);
  const marker = readRerandomMarkerForPath(dbPath);
  if (marker.present && !options.force && options.mode === 'apply') {
    assertRerandomAllowed(marker);
  }
  if (marker.present && !options.force && options.mode === 'report') {
    assertRerandomAllowed(marker);
  }
  const runStamp = fileTimestamp();
  const gitHead = getGitHead();
  const shaBefore = sha256File(dbPath);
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
  runApply({ options, dbPath, kind, workspaceRoot, runStamp, gitHead, shaBefore, snapshot });
}

try {
  main();
} catch (err) {
  const code = err.code && !String(err.message).includes(err.code) ? `（${err.code}）` : '';
  console.error(`[${COMMAND}] 失败${code}：${err.message}`);
  if (process.env.SUBDECK_MIGRATION_DEBUG === '1') console.error(err.stack);
  process.exitCode = 1;
}
