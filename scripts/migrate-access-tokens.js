#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  assertApplyTargetAllowed,
  assertCountsEqual,
  assertReadableFile,
  assertStableRead,
  fileTimestamp,
  getGitHead,
  integrityReport,
  journalMode,
  openReadOnly,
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
import { applyTokenUpdates, planTokens, validateCreatedTokens } from './lib/token-plan.js';
import { writeTokenInventory } from './lib/token-inventory.js';
import {
  cleanupApplyArtifacts,
  finalizeTokenApply,
  recoverPendingTokenArtifacts,
  warnPendingArtifacts,
} from './lib/apply-artifacts.js';

const COMMAND = 'migrate-access-tokens';

function emptySummary(tokens) {
  return {
    objects: 0,
    update: 0,
    keep: 0,
    fallback_prefix_id: 0,
    conflict_suffix: 0,
    resources: 0,
    aggregates: 0,
    mcp_servers: 0,
    mcp_aggregations: 0,
    mcp_members: 0,
    family: 0,
    token_created: tokens.created,
    token_skipped: tokens.skipped,
    warnings: 0,
  };
}

function readOnlySnapshot(dbPath) {
  const db = openReadOnly(dbPath);
  try {
    return {
      tokens: planTokens(db, { generate: false }),
      counts: tableCounts(db),
      schema: schemaHash(db),
      integrity: integrityReport(db),
      journal: journalMode(db),
    };
  } finally {
    db.close();
  }
}

function databaseInfo({ kind, shaBefore, shaAfter, snapshot }) {
  return {
    kind,
    sha256_before: shaBefore,
    sha256_after: shaAfter,
    schema_sha256: snapshot.schema,
    integrity: snapshot.integrity.integrity,
    foreign_keys: snapshot.integrity.foreign_keys,
    journal_mode: snapshot.journal,
  };
}

function throwInjected(point, expected) {
  if (point === expected) throw new Error(`注入失败：${expected}`);
}

function applyInTransaction({ rw, options, secretsDir, runStamp, kind, shaBefore, state }) {
  rw.exec('PRAGMA busy_timeout = 5000');
  rw.exec('PRAGMA foreign_keys = ON');
  rw.exec('BEGIN IMMEDIATE');
  const schemaBefore = schemaHash(rw);
  const countsBefore = tableCounts(rw);
  const tokens = planTokens(rw, { generate: true });
  applyTokenUpdates(
    rw,
    tokens.entries,
    options.injectFailure === 'after-first-token-update'
      ? () => throwInjected(options.injectFailure, 'after-first-token-update')
      : undefined,
  );
  throwInjected(options.injectFailure, 'before-commit');
  validateCreatedTokens(rw, tokens.entries);
  if (schemaHash(rw) !== schemaBefore) throw new Error('迁移过程中 schema 发生变化');
  assertCountsEqual(countsBefore, tableCounts(rw));
  state.inventory = writeTokenInventory(secretsDir, runStamp, {
    kind,
    shaBefore,
    entries: tokens.entries,
  });
  rw.exec('COMMIT');
  state.committed = true;
  return tokens;
}

function runApply({
  dbPath,
  snapshot,
  options,
  kind,
  shaBefore,
  workspaceRoot,
  runStamp,
  gitHead,
}) {
  const target = assertApplyTargetAllowed(dbPath);
  const backup = createBackup({
    dbPath,
    workspaceRoot,
    prefix: 'pre-token',
    runStamp,
    expectedCounts: snapshot.counts,
    gitHead,
    sourceSha256: shaBefore,
  });
  const secretsDir = path.join(workspaceRoot, 'secrets');
  const secretsDirExisted = fs.existsSync(secretsDir);
  const state = { inventory: null, committed: false };
  let rw = null;
  let tokens;
  try {
    assertApplyTargetAllowed(dbPath, { expected: target });
    rw = new DatabaseSync(dbPath);
    tokens = applyInTransaction({
      rw,
      options,
      secretsDir,
      runStamp,
      kind,
      shaBefore,
      state,
    });
  } catch (err) {
    if (rw) {
      try {
        rw.exec('ROLLBACK');
      } catch {
        /* 事务可能已结束 */
      }
    }
    if (!state.committed) cleanupApplyArtifacts(state, secretsDir, secretsDirExisted);
    throw err;
  } finally {
    if (rw) rw.close();
  }

  const artifacts = finalizeTokenApply({ state, dbPath, injectFailure: options.injectFailure });
  return {
    summary: emptySummary(tokens),
    tokenInventoryPath: artifacts.tokenInventoryPath,
    backupPath: backup.dir,
  };
}

function emitRecovered({ options, dbPath, workspaceRoot }) {
  const recovered = recoverPendingTokenArtifacts({ dbPath, workspaceRoot });
  emitSummary({
    mode: 'recover',
    dbPath,
    json: options.json,
    database: { ...recovered.inventory.database, sha256_after: recovered.shaAfter },
    summary: emptySummary({
      created: recovered.inventory.summary.created,
      skipped: recovered.inventory.summary.skipped_existing,
    }),
    extra: { token_inventory_path: recovered.tokenInventoryPath },
  });
}

function emitReadOnlyOrNoop({ options, dbPath, kind, shaBefore, snapshot, json, workspaceRoot }) {
  const database = databaseInfo({ kind, shaBefore, shaAfter: shaBefore, snapshot });
  if (options.mode !== 'apply') {
    emitSummary({
      mode: options.mode,
      dbPath,
      database,
      summary: emptySummary(snapshot.tokens),
      json,
    });
    return true;
  }
  if (snapshot.tokens.created === 0) {
    warnPendingArtifacts({ workspaceRoot, command: COMMAND });
    emitSummary({
      mode: 'apply',
      dbPath,
      database,
      summary: emptySummary(snapshot.tokens),
      json,
      extra: { noop: true },
    });
    return true;
  }
  return false;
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
      token_inventory_path: result.tokenInventoryPath,
    },
  });
}

async function main() {
  const options = parseMigrationArgs(process.argv.slice(2), {
    allowReport: false,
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
  if (options.recover) {
    assertProductionApplyConfirmed(options, dbPath);
    emitRecovered({ options, dbPath, workspaceRoot });
    return;
  }
  if (options.mode === 'apply') assertProductionApplyConfirmed(options, dbPath);
  const runStamp = fileTimestamp();
  const gitHead = getGitHead();
  const shaBefore = sha256File(dbPath);
  const sidecarsBefore = sidecarState(dbPath);
  const snapshot = readOnlySnapshot(dbPath);
  assertStableRead(dbPath, shaBefore, sidecarsBefore);
  if (
    emitReadOnlyOrNoop({
      options,
      dbPath,
      kind,
      shaBefore,
      snapshot,
      json: options.json,
      workspaceRoot,
    })
  ) {
    return;
  }

  const result = runApply({
    dbPath,
    snapshot,
    options,
    kind,
    shaBefore,
    workspaceRoot,
    runStamp,
    gitHead,
  });
  reportApplied({ dbPath, kind, shaBefore, snapshot, json: options.json, result });
}

main().catch((err) => {
  console.error(`[${COMMAND}] 失败：${err.message}`);
  process.exitCode = 1;
});
