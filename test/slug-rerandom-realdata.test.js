import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Database } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import {
  REALTEST_DIR_ENV,
  REALTEST_PRELOAD_FILE,
  assertExpectedMaster,
  assertSnapshotUnchanged,
  realtestDirFromEnv,
  snapshotMaster,
} from './helpers/realtest-instance.js';
import { fileSha256, listFiles, modeOf } from './helpers/rerandom-fixture.js';
import { isReservedSlug, isValidSlug } from '../src/shared/slug.js';
import { integrityReport, schemaHash, tableCounts } from '../scripts/lib/migration-util.js';

/*
 * P8-R3 真库只读副本演练：master 只读，所有写操作只发生在 mkdtemp 副本；
 * 报告/备份只留在副本目录，用例结束删除。真实 slug/name/token/key 不进入
 * 断言消息或测试输出，只做本地哈希比对。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const R3_SCRIPT = path.join(root, 'scripts', 'migrate-slug-rerandom.js');
const OLD_SCRIPT = path.join(root, 'scripts', 'migrate-slugs.js');
const masterDir = realtestDirFromEnv();
const skip = masterDir ? false : `${REALTEST_DIR_ENV} 未设置（真库套件条件跳过）`;
const PUBLIC_TABLES = [
  'resources',
  'aggregates',
  'mcp_servers',
  'mcp_aggregations',
  'mcp_aggregation_servers',
];

function cleanEnv() {
  const env = { ...process.env };
  delete env.SUBDECK_MIGRATION_TEST;
  delete env.SUBDECK_MIGRATION_DEBUG;
  delete env.SUBDECK_MIGRATION_CONFIRM_PRODUCTION;
  return env;
}

function run(script, args, env = {}) {
  return spawnSync(process.execPath, ['--no-warnings', script, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...cleanEnv(), ...env },
    maxBuffer: 16 * 1024 * 1024,
  });
}

function preloadEnv(dir) {
  return {
    NODE_OPTIONS: `--import ${pathToFileURL(REALTEST_PRELOAD_FILE).href}`,
    SUBDECK_REALTEST_NET_LOG: path.join(dir, 'net.log'),
  };
}

function copyMaster(master, parent) {
  const dir = fs.mkdtempSync(path.join(parent, 'subdeck-real-rerandom-'));
  fs.chmodSync(dir, 0o700);
  const dbPath = path.join(dir, 'subdeck.db');
  fs.copyFileSync(path.join(master, 'subdeck.db'), dbPath, fs.constants.COPYFILE_EXCL);
  fs.copyFileSync(
    path.join(master, 'secret.key'),
    path.join(dir, 'secret.key'),
    fs.constants.COPYFILE_EXCL,
  );
  fs.chmodSync(dbPath, 0o600);
  fs.chmodSync(path.join(dir, 'secret.key'), 0o600);
  return { dir, dbPath };
}

function withDb(dbPath, fn) {
  const db = new Database(dbPath, { readOnly: true });
  try {
    db.exec('PRAGMA query_only = ON');
    return fn(db);
  } finally {
    db.close();
  }
}

function hash(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function omit(row, keys) {
  return Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key)));
}

function logsDigest(db) {
  const digest = crypto.createHash('sha256');
  for (const table of ['access_logs', 'audit_logs']) {
    const exists = db
      .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table);
    if (!exists) continue;
    digest.update(table);
    for (const row of db.prepare(`SELECT * FROM ${table} ORDER BY id`).iterate()) {
      digest.update(JSON.stringify(row));
    }
  }
  return digest.digest('hex');
}

function readState(dbPath) {
  return withDb(dbPath, (db) => ({
    resources: db
      .prepare(
        'SELECT id, slug, name, kind, rule_type, access_token, enabled, revision, created_at, updated_at, source_auto_update FROM resources ORDER BY id',
      )
      .all(),
    aggregates: db
      .prepare(
        'SELECT id, slug, name, kind, collection, config, access_token, hidden, enabled, revision, created_at, updated_at FROM aggregates ORDER BY id',
      )
      .all(),
    mcpServers: db
      .prepare(
        'SELECT id, slug, name, transport, config_cipher, host, enabled, direct_enabled, builtin, locked, created_at, updated_at FROM mcp_servers ORDER BY id',
      )
      .all(),
    mcpAggregations: db
      .prepare(
        'SELECT id, slug, name, description, enabled, created_at, updated_at FROM mcp_aggregations ORDER BY id',
      )
      .all(),
    members: db
      .prepare(
        'SELECT id, aggregation_id, slug, name, transport, config_cipher, host, enabled, created_at, updated_at FROM mcp_aggregation_servers ORDER BY id',
      )
      .all(),
    tokens: db.prepare('SELECT * FROM mcp_tokens ORDER BY id').all(),
    settings: db.prepare('SELECT key, value FROM settings ORDER BY key').all(),
    subscriptions: db.prepare('SELECT * FROM subscription_access_tokens ORDER BY name').all(),
    logs: logsDigest(db),
    counts: tableCounts(db),
    schema: schemaHash(db),
    integrity: integrityReport(db),
  }));
}

function stateDigests(state) {
  const settings = state.settings.filter(
    (row) => !['slug_rerandom_marker', 'family_status_page_slug'].includes(row.key),
  );
  return {
    business: hash({
      resources: state.resources.map((row) => omit(row, ['slug'])),
      aggregates: state.aggregates.map((row) => omit(row, ['slug'])),
      mcpServers: state.mcpServers.map((row) => omit(row, ['slug'])),
      mcpAggregations: state.mcpAggregations.map((row) => omit(row, ['slug'])),
      members: state.members.map((row) => omit(row, ['slug'])),
      tokens: state.tokens.map((row) => omit(row, ['tool_scope'])),
      settings,
      subscriptions: state.subscriptions,
      logs: state.logs,
    }),
    credentials: hash({
      resourceTokens: state.resources.map((row) => [row.id, row.access_token]),
      aggregateTokens: state.aggregates.map((row) => [row.id, row.access_token]),
      tokens: state.tokens.map((row) => omit(row, ['tool_scope'])),
      familyCipher: state.settings.find((row) => row.key === 'family_status_page_token_cipher'),
      subscriptions: state.subscriptions,
    }),
  };
}

function rowsByTable(state) {
  return {
    resources: new Map(state.resources.map((row) => [Number(row.id), row])),
    aggregates: new Map(state.aggregates.map((row) => [Number(row.id), row])),
    mcp_servers: new Map(state.mcpServers.map((row) => [Number(row.id), row])),
    mcp_aggregations: new Map(state.mcpAggregations.map((row) => [Number(row.id), row])),
    mcp_aggregation_servers: new Map(state.members.map((row) => [Number(row.id), row])),
  };
}

function assertRandomSlug(row, label) {
  assert.equal(
    isValidSlug(row.slug) && !isReservedSlug(row.slug) && /-[0-9a-z]{8}$/.test(row.slug),
    true,
    `${label} 不是 <prefix>-<8 位 base36> 或为保留字（id=${row.id}）`,
  );
}

const STATE_KEYS = {
  resources: 'resources',
  aggregates: 'aggregates',
  mcp_servers: 'mcpServers',
  mcp_aggregations: 'mcpAggregations',
  mcp_aggregation_servers: 'members',
};

function assertAllRerandom(before, after) {
  for (const table of PUBLIC_TABLES) {
    const oldRows = before[STATE_KEYS[table]];
    const newRows = after[STATE_KEYS[table]];
    assert.equal(newRows.length, oldRows.length, `${table} 行数变化`);
    const oldSet = new Set(oldRows.map((row) => row.slug));
    for (let index = 0; index < oldRows.length; index += 1) {
      assertRandomSlug(newRows[index], table);
      assert.notEqual(
        newRows[index].slug,
        oldRows[index].slug,
        `${table} 仍保留旧 slug（id=${oldRows[index].id}）`,
      );
      assert.equal(oldSet.has(newRows[index].slug), false, `${table} 新 slug 与旧集合相交`);
    }
  }
  const combinedOld = new Set([
    ...before.resources.map((row) => row.slug),
    ...before.aggregates.map((row) => row.slug),
  ]);
  const combinedNew = new Set();
  for (const row of [...after.resources, ...after.aggregates]) {
    assert.equal(combinedOld.has(row.slug), false, '资源/聚合新 slug 命中旧集合');
    assert.equal(combinedNew.has(row.slug), false, '资源与聚合新 slug 跨表重复');
    combinedNew.add(row.slug);
  }
  const familyOld = before.settings.find((row) => row.key === 'family_status_page_slug')?.value;
  const familyNew = after.settings.find((row) => row.key === 'family_status_page_slug')?.value;
  if (familyOld) {
    assert.ok(familyNew, '家庭状态页 slug 丢失');
    assert.notEqual(familyNew, familyOld, '家庭状态页 slug 未改变');
    assert.equal(
      isValidSlug(familyNew) && !isReservedSlug(familyNew),
      true,
      '家庭状态页 slug 非法',
    );
  }
}

function expectedToolScope(before, after) {
  const prefixPairs = new Map();
  for (const row of after.members) {
    const old = before.members.find((item) => Number(item.id) === Number(row.id));
    if (!prefixPairs.has(Number(row.aggregation_id)))
      prefixPairs.set(Number(row.aggregation_id), []);
    prefixPairs
      .get(Number(row.aggregation_id))
      .push({ old: `${old.slug}__`, next: `${row.slug}__` });
  }
  return prefixPairs;
}

function assertToolScopes(before, after) {
  assert.equal(after.tokens.length, before.tokens.length, 'Token 行数变化');
  const prefixPairs = expectedToolScope(before, after);
  for (const oldToken of before.tokens) {
    const newToken = after.tokens.find((row) => Number(row.id) === Number(oldToken.id));
    assert.ok(newToken, `Token 丢失（id=${oldToken.id}）`);
    assert.deepEqual(
      omit(newToken, ['tool_scope']),
      omit(oldToken, ['tool_scope']),
      `Token 凭据/绑定变化（id=${oldToken.id}）`,
    );
    const oldScope = JSON.parse(oldToken.tool_scope || '[]');
    const newScope = JSON.parse(newToken.tool_scope || '[]');
    assert.deepEqual(
      newScope.length,
      oldScope.length,
      `tool_scope 条目数变化（id=${oldToken.id}）`,
    );
    const pairs =
      oldToken.endpoint_type === 'aggregation'
        ? prefixPairs.get(Number(oldToken.endpoint_id)) || []
        : [];
    const expected = oldScope.map((item) => {
      if (typeof item !== 'string') return item;
      const pair = pairs.find((candidate) => item.startsWith(candidate.old));
      return pair ? `${pair.next}${item.slice(pair.old.length)}` : item;
    });
    assert.deepEqual(newScope, expected, `tool_scope 前缀重写不正确（id=${oldToken.id}）`);
  }
}

function assertReportEntries(report, before, after) {
  const beforeRows = rowsByTable(before);
  const afterRows = rowsByTable(after);
  const expectedObjects =
    PUBLIC_TABLES.reduce((sum, table) => sum + afterRows[table].size, 0) +
    (before.settings.some((row) => row.key === 'family_status_page_slug') ? 1 : 0);
  assert.equal(report.schema, 'subdeck.slug-rerandom');
  assert.equal(report.version, 1);
  assert.equal(report.entries.length, expectedObjects);
  for (const entry of report.entries) {
    assert.equal(entry.action, 'update');
    assert.equal(entry.reason, 'rerandom');
    assert.notEqual(entry.old_slug, entry.new_slug);
    if (entry.table === 'settings') {
      assert.equal(
        entry.new_slug,
        after.settings.find((row) => row.key === 'family_status_page_slug').value,
      );
      assert.equal(entry.new_path, `/status/${entry.new_slug}`);
      continue;
    }
    const oldRow = beforeRows[entry.table].get(Number(entry.id));
    const newRow = afterRows[entry.table].get(Number(entry.id));
    assert.equal(entry.old_slug, oldRow.slug, `报告旧值不符（${entry.table} id=${entry.id}）`);
    assert.equal(entry.new_slug, newRow.slug, `报告新值不符（${entry.table} id=${entry.id}）`);
    if (entry.table === 'resources' && entry.kind === 'ai_model') {
      assert.equal(entry.new_path, null);
    } else {
      assert.ok(
        entry.new_path && entry.new_path.includes(entry.new_slug),
        `报告新链接缺失（${entry.table} id=${entry.id}）`,
      );
    }
  }
  const keys = new Set(report.entries.map((entry) => `${entry.table}/${entry.id}`));
  assert.equal(keys.size, report.entries.length, '报告条目重复');
}

function assertNoSecrets(report, state) {
  const serialized = JSON.stringify(report);
  const secrets = [
    ...state.resources.map((row) => row.access_token),
    ...state.aggregates.map((row) => row.access_token),
    ...state.tokens.flatMap((row) => [row.token_hash, row.token_prefix]),
    ...state.settings
      .filter((row) =>
        ['family_status_page_token_cipher', 'password_hash', 'ai_api_key'].includes(row.key),
      )
      .map((row) => row.value),
    ...state.subscriptions.map((row) => row.secret_encrypted),
  ].filter((value) => typeof value === 'string' && value.length > 0);
  for (const secret of secrets)
    assert.equal(serialized.includes(secret), false, '报告包含 Token/密钥/密码');
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    assert.equal(Object.hasOwn(node, 'name'), false, '报告包含对象名称');
    Object.values(node).forEach(walk);
  };
  walk(report);
}

function reportFiles(dir) {
  return listFiles(dir, /^slug-rerandom-.*\.(json|md)$/).filter(
    (file) => !path.basename(file).startsWith('.'),
  );
}

function backupDirs(dir) {
  const backups = path.join(dir, 'backups');
  return fs.existsSync(backups)
    ? fs
        .readdirSync(backups)
        .filter((name) => name.startsWith('pre-slug-rerandom-'))
        .sort()
    : [];
}

function netAttempts(dir) {
  const log = path.join(dir, 'net.log');
  return fs.existsSync(log) ? fs.statSync(log).size : 0;
}

function assertBackup(copy, backupPath, before, masterSha) {
  assert.ok(backupPath && fs.existsSync(backupPath), '未生成备份');
  assert.equal(modeOf(backupPath), '700');
  for (const name of ['subdeck.db', 'secret.key', 'manifest.json', 'SHA256SUMS']) {
    assert.equal(modeOf(path.join(backupPath, name)), '600', `备份文件权限错误：${name}`);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(backupPath, 'manifest.json'), 'utf8'));
  assert.equal(manifest.source.sha256, masterSha);
  assert.equal(manifest.integrity.integrity, 'ok');
  assert.equal(manifest.integrity.foreign_keys, 'ok');
  assert.equal(manifest.secret_key.present, true);
  assert.deepEqual(manifest.row_counts, before.counts);
  assert.equal(
    fs.readFileSync(path.join(backupPath, 'SHA256SUMS'), 'utf8').trim().split('\n').length,
    2,
  );
}

function dryRunPhase(copy, env, masterSha, before) {
  const dry = run(R3_SCRIPT, ['--db', copy.dbPath, '--db-kind', 'copy', '--json'], env);
  assert.equal(dry.status, 0, dry.stderr);
  const output = JSON.parse(dry.stdout);
  assert.equal(output.mode, 'dry-run');
  assert.equal(output.marker_present, false);
  assert.equal(output.apply_allowed, true);
  assert.equal(
    output.summary.objects,
    before.resources.length +
      before.aggregates.length +
      before.mcpServers.length +
      before.mcpAggregations.length +
      before.members.length +
      1,
  );
  assert.equal(output.summary.update, output.summary.objects);
  assert.equal(output.summary.keep, 0);
  assert.equal(output.summary.resources, before.resources.length);
  assert.equal(output.summary.aggregates, before.aggregates.length);
  assert.equal(output.summary.mcp_servers, before.mcpServers.length);
  assert.equal(output.summary.mcp_aggregations, before.mcpAggregations.length);
  assert.equal(output.summary.mcp_members, before.members.length);
  assert.equal(output.summary.family, 1);
  assert.equal(fileSha256(copy.dbPath), masterSha);
  assert.deepEqual(backupDirs(copy.dir), []);
  assert.deepEqual(reportFiles(copy.dir), []);
  assert.equal(netAttempts(copy.dir), 0);
  return dry;
}

function reportPhase(copy, env, masterSha, before) {
  const result = run(
    R3_SCRIPT,
    ['--report', '--db', copy.dbPath, '--db-kind', 'copy', '--json'],
    env,
  );
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.mode, 'report');
  assert.equal(output.report_path, path.join(copy.dir, path.basename(output.report_path)));
  assert.equal(output.apply_allowed, true);
  assert.equal(fileSha256(copy.dbPath), masterSha);
  assert.deepEqual(backupDirs(copy.dir), []);
  const files = reportFiles(copy.dir);
  assert.equal(files.length, 2);
  for (const file of files) assert.equal(modeOf(file), '600');
  const report = JSON.parse(fs.readFileSync(output.report_path, 'utf8'));
  assert.equal(report.mode, 'report');
  assert.equal(report.marker.written, false);
  assert.equal(report.database.sha256_before, masterSha);
  assert.equal(report.database.sha256_after, masterSha);
  assert.equal(report.database.integrity, 'ok');
  assert.equal(report.database.foreign_keys, 'ok');
  assert.equal(
    report.summary.objects,
    before.resources.length +
      before.aggregates.length +
      before.mcpServers.length +
      before.mcpAggregations.length +
      before.members.length +
      1,
  );
  assert.equal(report.entries.length, report.summary.objects);
  assert.equal(report.summary.cache_rows, 0);
  assert.equal(report.summary.cached_aggregates, 0);
  assert.equal(netAttempts(copy.dir), 0);
  return { result, output, report, reportFile: output.report_path };
}

function assertApplyMarker(after, before) {
  const markerRow = after.settings.find((row) => row.key === 'slug_rerandom_marker');
  assert.ok(markerRow, '缺少重随机标记');
  const marker = JSON.parse(markerRow.value);
  assert.equal(marker.version, 1);
  assert.equal(marker.forced, false);
  assert.equal(
    marker.summary.objects,
    before.resources.length +
      before.aggregates.length +
      before.mcpServers.length +
      before.mcpAggregations.length +
      before.members.length +
      1,
  );
  return marker;
}

function assertApplyArtifacts(copy, applied, before, masterSha, shaAfterApply, marker, after) {
  assert.equal(fs.existsSync(applied.report_path), true);
  assert.equal(fs.existsSync(applied.report_markdown_path), true);
  assert.equal(modeOf(applied.report_path), '600');
  assert.equal(modeOf(applied.report_markdown_path), '600');
  assert.equal(path.dirname(applied.report_path), copy.dir);
  assert.equal(marker.report_file, path.basename(applied.report_path));
  assertBackup(copy, applied.backup_path, before, masterSha);
  const applyReport = JSON.parse(fs.readFileSync(applied.report_path, 'utf8'));
  assert.equal(applyReport.mode, 'apply');
  assert.equal(applyReport.marker.written, true);
  assert.equal(applyReport.marker.forced, false);
  assert.equal(applyReport.marker.run_id, applied.run_id);
  assert.equal(applyReport.database.sha256_after, shaAfterApply);
  assert.equal(applyReport.summary.cache_rows, before.counts.aggregate_tvbox_cache || 0);
  assert.equal(applyReport.summary.cached_aggregates, before.aggregates.length);
  assertReportEntries(applyReport, before, after);
  assertNoSecrets(applyReport, before);
  assert.deepEqual(applyReport.mcp_tool_scope_rewrites, []);
  assert.equal(fileSha256(copy.dbPath), shaAfterApply);
}

function applyPhase(copy, env, before, digestsBefore, masterSha) {
  const apply = run(
    R3_SCRIPT,
    ['--apply', '--db', copy.dbPath, '--db-kind', 'copy', '--json'],
    env,
  );
  assert.equal(apply.status, 0, apply.stderr);
  const applied = JSON.parse(apply.stdout);
  assert.equal(applied.mode, 'apply');
  assert.equal(applied.marker_present, true);
  assert.equal(applied.marker_valid, true);
  assert.equal(applied.run_id.length > 0, true);
  assert.equal(applied.database.sha256_before, masterSha);
  const shaAfterApply = fileSha256(copy.dbPath);
  assert.equal(applied.database.sha256_after, shaAfterApply);
  assert.notEqual(shaAfterApply, masterSha);
  assert.equal(netAttempts(copy.dir), 0);

  const after = readState(copy.dbPath);
  const digestsAfter = stateDigests(after);
  assert.equal(after.integrity.integrity, 'ok');
  assert.equal(after.integrity.foreign_keys, 'ok');
  assert.equal(after.schema, before.schema);
  assert.equal(digestsAfter.business, digestsBefore.business, '业务数据/ID/关系发生变化');
  assert.equal(digestsAfter.credentials, digestsBefore.credentials, 'Token/密钥/绑定发生变化');
  assert.deepEqual(after.counts, {
    ...before.counts,
    settings: Number(before.counts.settings) + 1,
  });
  assertAllRerandom(before, after);
  assertToolScopes(before, after);
  const marker = assertApplyMarker(after, before);
  assertApplyArtifacts(copy, applied, before, masterSha, shaAfterApply, marker, after);
  return { applied, after, shaAfterApply };
}

function assertBlockedApply(copy, env, shaAfterApply) {
  const secondApply = run(
    R3_SCRIPT,
    ['--apply', '--db', copy.dbPath, '--db-kind', 'copy', '--json'],
    env,
  );
  assert.equal(secondApply.status, 1);
  assert.match(secondApply.stderr, /SLUG_RERANDOM_ALREADY_APPLIED/);
  assert.equal(fileSha256(copy.dbPath), shaAfterApply);
  assert.equal(backupDirs(copy.dir).length, 1);
  const blockedDry = run(R3_SCRIPT, ['--db', copy.dbPath, '--db-kind', 'copy', '--json'], env);
  assert.equal(blockedDry.status, 0, blockedDry.stderr);
  const blocked = JSON.parse(blockedDry.stdout);
  assert.equal(blocked.marker_present, true);
  assert.equal(blocked.apply_allowed, false);
  assert.equal(blocked.summary.objects, 0);
  assert.equal(fileSha256(copy.dbPath), shaAfterApply);
  assert.equal(netAttempts(copy.dir), 0);

  const oldApply = run(OLD_SCRIPT, ['--apply', '--db', copy.dbPath, '--db-kind', 'copy'], env);
  assert.equal(oldApply.status, 1);
  assert.match(oldApply.stderr, /SLUG_RERANDOM_ALREADY_APPLIED/);
  assert.equal(fileSha256(copy.dbPath), shaAfterApply);
  assert.equal(backupDirs(copy.dir).length, 1);
  assert.deepEqual(listFiles(copy.dir, /^slug-migration-.*\.json$/), []);
  assert.deepEqual(listFiles(copy.dir, /^access-tokens-.*\.json$/), []);
  const oldDry = run(OLD_SCRIPT, ['--db', copy.dbPath, '--db-kind', 'copy', '--json'], env);
  assert.equal(oldDry.status, 0, oldDry.stderr);
  assert.equal(JSON.parse(oldDry.stdout).rerandom_applied, true);
  assert.equal(fileSha256(copy.dbPath), shaAfterApply);
  assert.equal(netAttempts(copy.dir), 0);
}

test('真库副本：R3 dry-run/report/apply/旧入口守卫，master 只读', { skip }, async () => {
  assert.ok(masterDir, '真库 master 未设置');
  const masterBefore = snapshotMaster(masterDir);
  assertExpectedMaster(masterBefore);
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-real-rerandom-parent-'));
  fs.chmodSync(tempRoot, 0o700);
  const copies = [];
  let bodyError = null;
  try {
    const copy = copyMaster(masterDir, tempRoot);
    copies.push(copy);
    const env = preloadEnv(copy.dir);
    assert.equal(fileSha256(copy.dbPath), masterBefore.dbSha256);
    const before = readState(copy.dbPath);
    assert.equal(before.integrity.integrity, 'ok');
    assert.equal(before.integrity.foreign_keys, 'ok');
    assert.equal(
      before.settings.some((row) => row.key === 'slug_rerandom_marker'),
      false,
    );
    const digestsBefore = stateDigests(before);

    dryRunPhase(copy, env, masterBefore.dbSha256, before);
    const reportRun = reportPhase(copy, env, masterBefore.dbSha256, before);
    assertNoSecrets(reportRun.report, before);

    const { shaAfterApply } = applyPhase(copy, env, before, digestsBefore, masterBefore.dbSha256);
    assertBlockedApply(copy, env, shaAfterApply);
    assert.equal(reportRun.reportFile, reportRun.output.report_path);
  } catch (err) {
    bodyError = err;
  }
  let cleanupError = null;
  try {
    const masterAfter = snapshotMaster(masterDir);
    assertSnapshotUnchanged(masterBefore, masterAfter, '真库 master（R3 演练结束）');
  } catch (err) {
    cleanupError = err;
  } finally {
    for (const copy of copies) fs.rmSync(copy.dir, { recursive: true, force: true });
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
  assert.equal(fs.existsSync(tempRoot), false, '临时副本目录未删除');
  if (bodyError) throw bodyError;
  if (cleanupError) throw cleanupError;
});
