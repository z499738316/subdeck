#!/usr/bin/env node
// C1：脱敏夹具算法化审计（只读）。只输出表/列/id/键名/计数/长度/布尔，绝不输出原值。
// 用法：node tools/fixture-audit.mjs --db .testdata/subdeck.db [--manifest .testdata/manifest.json]
// 退出码：0 通过；1 参数/读取错误；2 审计发现违规。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { Database } from 'node:sqlite';
import {
  checkCiphertexts,
  checkGit,
  checkIntegrity,
  checkManifestBinding,
  checkManifestFields,
  checkPermissions,
  checkRowCounts,
  checkTables,
  checkTmpDirs,
  checkUndeclared,
} from './fixture/audit-checks.mjs';
import {
  auditAiEndpoints,
  auditFixtureShapes,
  auditJsonContent,
  auditRawContent,
  auditSettingsValues,
} from './fixture/audit-content.mjs';
import { auditPreservedColumns } from './fixture/audit-preserve.mjs';
import { listToolTmpDirs } from './fixture/tmp-dirs.mjs';

export const EXIT_OK = 0;
export const EXIT_USAGE = 1;
export const EXIT_AUDIT = 2;

class AuditError extends Error {
  constructor(code, exitCode = EXIT_USAGE) {
    super(code);
    this.code = code;
    this.exitCode = exitCode;
  }
}

function aggregateViolations(list) {
  const map = new Map();
  for (const item of list) {
    const id = [item.table, item.column, item.category, item.key || ''].join('|');
    const entry = map.get(id) || {
      table: item.table,
      column: item.column,
      category: item.category,
      key: item.key,
      count: 0,
      ids: [],
      max_length: 0,
    };
    entry.count += 1;
    if (item.id !== undefined && entry.ids.length < 5 && !entry.ids.includes(item.id)) {
      entry.ids.push(item.id);
    }
    if (item.length) entry.max_length = Math.max(entry.max_length, item.length);
    map.set(id, entry);
  }
  return [...map.values()].sort((a, b) =>
    `${a.table}.${a.column}.${a.category}.${a.key || ''}`.localeCompare(
      `${b.table}.${b.column}.${b.category}.${b.key || ''}`,
    ),
  );
}

function aggregateKeys(list) {
  const map = new Map();
  for (const item of list) {
    const id = `${item.table}.${item.column}.${item.key}`;
    const entry = map.get(id) || {
      table: item.table,
      column: item.column,
      key: item.key,
      length: item.length,
      hash_prefix: item.hash_prefix,
      count: 0,
      ids: [],
    };
    entry.count += 1;
    if (entry.ids.length < 5 && !entry.ids.includes(item.id)) entry.ids.push(item.id);
    map.set(id, entry);
  }
  return [...map.values()].sort((a, b) =>
    `${a.table}.${a.column}.${a.key}`.localeCompare(`${b.table}.${b.column}.${b.key}`),
  );
}

function defaultGitIgnored(target, cwd) {
  const result = spawnSync('git', ['check-ignore', '--quiet', '--', target], {
    cwd,
    encoding: 'utf8',
  });
  if (result.error || result.status === null) return null;
  return result.status;
}

function defaultGitStatus(target, cwd) {
  const result = spawnSync('git', ['status', '--porcelain', '--', target], {
    cwd,
    encoding: 'utf8',
  });
  if (result.error || result.status !== 0) return null;
  return result.stdout;
}

function readManifest(manifestPath, required) {
  try {
    if (fs.lstatSync(manifestPath).isSymbolicLink()) {
      throw new AuditError('manifest_symlink', EXIT_AUDIT);
    }
  } catch (err) {
    if (err instanceof AuditError) throw err;
    if (required) throw new AuditError('manifest_unreadable');
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    if (required) throw new AuditError('manifest_unreadable');
    return null;
  }
}

function buildDeps(options, outDir, dbPath) {
  const cwd = path.dirname(outDir);
  const injected = options.deps || {};
  return {
    gitIgnored: injected.gitIgnored || (() => defaultGitIgnored(dbPath, cwd)),
    gitStatusShort: injected.gitStatusShort || (() => defaultGitStatus(outDir, cwd)),
    listToolTmpDirs: injected.listToolTmpDirs || listToolTmpDirs,
  };
}

function collect(deps, outDir) {
  const git = checkGit(deps);
  const tmp = checkTmpDirs(deps, outDir);
  return { git, tmp };
}

function baseReport(dbPath) {
  return {
    ok: true,
    exit_code: EXIT_OK,
    db: { file: path.basename(dbPath), bytes: fs.statSync(dbPath).size },
    checks: {},
    violations: [],
    unknown_keys: [],
  };
}

function openAuditedDb(dbPath) {
  let stat;
  try {
    stat = fs.lstatSync(dbPath);
  } catch {
    throw new AuditError('db_unreadable');
  }
  if (stat.isSymbolicLink()) throw new AuditError('db_symlink', EXIT_AUDIT);
  if (!stat.isFile()) throw new AuditError('db_unreadable');
  try {
    const db = new Database(dbPath, { readOnly: true });
    db.exec('PRAGMA query_only = ON');
    return db;
  } catch {
    throw new AuditError('db_unreadable');
  }
}

function buildChecks(db, context) {
  const { dbPath, manifestPath, outDir, manifest, deps, allowManifestOutside } = context;
  const structure = buildStructureChecks(db, manifest);
  const { binding, manifestCheck } = buildManifestChecks({
    manifest,
    dbPath,
    manifestPath,
    outDir,
    allowManifestOutside,
  });
  const permissions = checkPermissions({ dbPath, manifestPath, outDir, manifest });
  const { git, tmp } = collect(deps, outDir);
  const ciphertext = binding.key
    ? { ...checkCiphertexts(db, binding.key), skipped: false }
    : { ok: false, skipped: true, reason: binding.reason || 'secret_key_missing' };
  const content = buildContentAudit(db);
  const checks = assembleChecks({
    structure,
    manifestCheck,
    permissions,
    git,
    tmp,
    ciphertext,
    ...content,
  });
  return { checks, unknownKeys: content.unknownKeys };
}

function buildStructureChecks(db, manifest) {
  return {
    tables: checkTables(db),
    rows: checkRowCounts(db, manifest),
    integrity: checkIntegrity(db),
    undeclared: checkUndeclared(db),
  };
}

function buildManifestChecks({ manifest, dbPath, manifestPath, outDir, allowManifestOutside }) {
  const binding = checkManifestBinding({
    manifest,
    dbPath,
    manifestPath,
    outDir,
    allowManifestOutside,
  });
  const manifestCheck = manifest
    ? checkManifestFields(manifest, dbPath)
    : { ok: false, fields: { present: false } };
  manifestCheck.present = Boolean(manifest);
  manifestCheck.fields = { ...manifestCheck.fields, ...binding.fields };
  manifestCheck.ok = manifestCheck.ok && binding.ok;
  manifestCheck.binding_error = binding.reason;
  return { binding, manifestCheck };
}

function buildContentAudit(db) {
  const raw = auditRawContent(db);
  const json = auditJsonContent(db);
  const endpoints = auditAiEndpoints(db);
  const shapes = auditFixtureShapes(db);
  const preserved = auditPreservedColumns(db);
  const settingsValues = auditSettingsValues(db);
  const rawViolations = aggregateViolations(raw.violations);
  const jsonViolations = aggregateViolations(json.violations);
  const preservedViolations = aggregateViolations(preserved.violations);
  const settingsValueViolations = aggregateViolations(settingsValues.violations);
  const unknownKeys = aggregateKeys([...raw.keys, ...json.keys]);
  return {
    raw,
    json,
    endpoints,
    shapes,
    preserved,
    settingsValues,
    rawViolations,
    jsonViolations,
    preservedViolations,
    settingsValueViolations,
    unknownKeys,
  };
}

function assembleChecks(parts) {
  const {
    structure,
    manifestCheck,
    permissions,
    git,
    tmp,
    ciphertext,
    raw,
    json,
    endpoints,
    shapes,
    preserved,
    settingsValues,
    rawViolations,
    jsonViolations,
    preservedViolations,
    settingsValueViolations,
    unknownKeys,
  } = parts;
  const checks = {
    structure: recordStructure(structure),
    manifest: manifestCheck,
    permissions,
    gitignore: git,
    tmp_dirs: tmp,
    ciphertext,
    raw_content: {
      ok: rawViolations.length === 0,
      rows_checked: raw.rows_checked,
      violations: rawViolations,
    },
    json_columns: {
      ok: jsonViolations.length === 0,
      values_checked: json.values_checked,
      violations: jsonViolations,
    },
    preserved_columns: {
      ok: preservedViolations.length === 0,
      values_checked: preserved.values_checked,
      violations: preservedViolations,
    },
    settings_values: {
      ok: settingsValueViolations.length === 0,
      values_checked: settingsValues.values_checked,
      violations: settingsValueViolations,
    },
    ai_endpoints: {
      ok: endpoints.violations.length === 0,
      rows_checked: endpoints.rows_checked,
      violations: endpoints.violations,
    },
    key_names: recordKeyNames(unknownKeys),
    fixture_shapes: { ok: shapes.hits === 0, hits: shapes.hits, entries: shapes.entries },
  };
  return checks;
}

function recordStructure(structure) {
  return {
    ...structure,
    ok: structure.tables.ok && structure.rows.ok && structure.integrity.ok,
  };
}

function recordKeyNames(unknownKeys) {
  return { ok: unknownKeys.length === 0, count: unknownKeys.length, entries: unknownKeys };
}

export function auditFixture(options) {
  const dbPath = path.resolve(String(options.dbPath || ''));
  const outDir = path.resolve(String(options.outDir || path.dirname(dbPath)));
  const manifestPath = path.resolve(
    String(options.manifestPath || path.join(outDir, 'manifest.json')),
  );
  const deps = buildDeps(options, outDir, dbPath);
  const db = openAuditedDb(dbPath);
  const report = baseReport(dbPath);
  try {
    const manifest = readManifest(manifestPath, Boolean(options.manifestPath));
    const { checks, unknownKeys } = buildChecks(db, {
      dbPath,
      manifestPath,
      outDir,
      manifest,
      deps,
      allowManifestOutside: Boolean(options.allowManifestOutside),
    });
    report.checks = checks;
    report.unknown_keys = unknownKeys;
    report.violations = summarizeChecks(checks);
    report.ok = report.violations.length === 0;
    report.exit_code = report.ok ? EXIT_OK : EXIT_AUDIT;
    return report;
  } finally {
    db.close();
  }
}

function summarizeChecks(checks) {
  const violations = [];
  const add = (check, category, extra = {}) => violations.push({ check, category, ...extra });
  summarizeStructureViolations(checks, add);
  summarizeManifestViolations(checks, add);
  summarizeAuxViolations(checks, add);
  summarizeContentViolations(checks, add);
  return violations;
}

function summarizeStructureViolations(checks, add) {
  if (!checks.structure.ok) {
    const { tables, rows, integrity } = checks.structure;
    if (!tables.ok) add('structure', 'tables', { missing: tables.missing, extra: tables.extra });
    if (!rows.ok) add('structure', 'row_counts', { mismatched: rows.mismatched });
    if (!integrity.ok) {
      add('structure', 'integrity', {
        integrity_check: integrity.integrity_check,
        foreign_key_check: integrity.foreign_key_check,
      });
    }
  }
  if (!checks.structure.undeclared.ok) {
    add('structure', 'undeclared_columns', {
      undeclared_columns: checks.structure.undeclared.undeclared_columns,
      undeclared_dirty: checks.structure.undeclared.undeclared_dirty,
    });
  }
}

function summarizeManifestViolations(checks, add) {
  if (!checks.manifest.ok) {
    add('manifest', 'fields', {
      failed: Object.entries(checks.manifest.fields || {})
        .filter(([, ok]) => !ok)
        .map(([name]) => name),
      binding_error: checks.manifest.binding_error || undefined,
    });
  }
}

function summarizeAuxViolations(checks, add) {
  if (!checks.permissions.ok) {
    add('permissions', 'modes', {
      dir_mode: checks.permissions.dir_mode,
      files: checks.permissions.files,
    });
  }
  if (!checks.gitignore.ok)
    add('gitignore', 'check', {
      ignored: checks.gitignore.ignored,
      status_clean: checks.gitignore.status_clean,
    });
  if (!checks.tmp_dirs.ok)
    add('tmp_dirs', 'residual', {
      tools: checks.tmp_dirs.tools,
      siblings: checks.tmp_dirs.siblings,
    });
}

function summarizeContentViolations(checks, add) {
  if (!checks.ciphertext.ok) {
    add('ciphertext', checks.ciphertext.skipped ? 'skipped' : 'decrypt', {
      reason: checks.ciphertext.reason || undefined,
    });
  }
  if (!checks.raw_content.ok)
    add('raw_content', 'residual', { count: checks.raw_content.violations.length });
  if (!checks.json_columns.ok)
    add('json_columns', 'residual', { count: checks.json_columns.violations.length });
  if (!checks.preserved_columns.ok)
    add('preserved_columns', 'values', {
      count: checks.preserved_columns.violations.length,
    });
  if (!checks.settings_values.ok)
    add('settings_values', 'values', {
      count: checks.settings_values.violations.length,
    });
  if (!checks.ai_endpoints.ok)
    add('ai_endpoints', 'keys', { count: checks.ai_endpoints.violations.length });
  if (!checks.key_names.ok) add('key_names', 'unknown', { count: checks.key_names.count });
  if (!checks.fixture_shapes.ok)
    add('fixture_shapes', 'hits', { count: checks.fixture_shapes.hits });
}

function parseArgs(argv) {
  const options = { help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--allow-manifest-outside') options.allowManifestOutside = true;
    else if (arg === '--db' || arg === '--manifest') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new AuditError(`missing_${arg.slice(2)}`);
      options[arg === '--db' ? 'dbPath' : 'manifestPath'] = value;
      index += 1;
    } else {
      throw new AuditError('unknown_argument');
    }
  }
  return options;
}

const USAGE =
  'usage: node tools/fixture-audit.mjs --db <db> [--manifest <manifest.json>] [--allow-manifest-outside] [--help]';

export function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
    if (options.help) {
      process.stdout.write(`${USAGE}\n`);
      return EXIT_OK;
    }
    if (!options.dbPath) throw new AuditError('missing_db');
    const report = auditFixture(options);
    process.stdout.write(`${JSON.stringify(report)}\n`);
    return report.exit_code;
  } catch (err) {
    const code = err instanceof AuditError ? err.code : 'audit_error';
    process.stdout.write(`${JSON.stringify({ ok: false, error: code })}\n`);
    return err instanceof AuditError ? err.exitCode : EXIT_USAGE;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = main(process.argv.slice(2));
}
