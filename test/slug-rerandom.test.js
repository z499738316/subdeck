import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  LEGACY,
  businessDigest,
  cleanupFixture,
  createRerandomFixture,
  credentialDigest,
  fileSha256,
  listFiles,
  modeOf,
  openRerandomFixture,
  readRerandomState,
  rowCounts,
  schemaHash,
} from './helpers/rerandom-fixture.js';
import { readRerandomSnapshot } from '../scripts/lib/rerandom-snapshot.js';
import { planRerandomFromSource } from '../scripts/lib/rerandom-plan.js';
import { enrichEntries } from '../scripts/lib/slug-report.js';
import { isReservedSlug, isValidSlug } from '../src/shared/slug.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(root, 'scripts', 'migrate-slug-rerandom.js');
const OLD_SCRIPT = path.join(root, 'scripts', 'migrate-slugs.js');
const fixtures = [];
const PREFIX_BY_KIND = {
  proxy: 'rules',
  replace: 'rules-replace',
  toc: 'rules-toc',
};

function fixture(options) {
  const created = createRerandomFixture(options);
  fixtures.push(created);
  return created;
}

function cleanEnv() {
  const env = { ...process.env };
  delete env.SUBDECK_MIGRATION_TEST;
  delete env.SUBDECK_MIGRATION_DEBUG;
  delete env.SUBDECK_MIGRATION_CONFIRM_PRODUCTION;
  delete env.DATA_DIR;
  return env;
}

function run(args, { env = {}, script = SCRIPT } = {}) {
  return spawnSync(process.execPath, ['--no-warnings', script, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...cleanEnv(), ...env },
  });
}

function applyArgs(dbPath, extra = []) {
  return ['--apply', '--db', dbPath, '--db-kind', 'copy', ...extra];
}

function reportFiles(dir) {
  return listFiles(dir, /^slug-rerandom-.*\.json$/);
}

function reportMarkdown(filePath) {
  return filePath.replace(/\.json$/, '.md');
}

function tempReportFiles(dir) {
  return listFiles(dir, /^\.slug-rerandom-.*\.tmp-/);
}

function backupDirs(dir) {
  const backups = path.join(dir, 'backups');
  return fs.existsSync(backups)
    ? fs
        .readdirSync(backups)
        .filter((name) => name.startsWith('pre-slug-rerandom-'))
        .map((name) => path.join(backups, name))
        .sort()
    : [];
}

function oldReportFiles(dir) {
  return listFiles(dir, /^slug-migration-.*\.json$/);
}

function readReport(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function slugsOf(state) {
  return {
    resources: state.resources.map((row) => row.slug),
    aggregates: state.aggregates.map((row) => row.slug),
    mcpServers: state.mcpServers.map((row) => row.slug),
    mcpAggregations: state.mcpAggregations.map((row) => row.slug),
    members: state.members.map((row) => row.slug),
    family: state.settings.find((row) => row.key === 'family_status_page_slug')?.value,
  };
}

function assertFormat(slug, prefix) {
  assert.match(slug, new RegExp(`^${prefix}-[a-z0-9]{8}$`));
  assert.ok(isValidSlug(slug));
  assert.ok(!isReservedSlug(slug));
}

function expectedPrefix(entry) {
  if (entry.table === 'mcp_servers') return 'mcp';
  if (entry.table === 'mcp_aggregations') return 'mcp-agg';
  if (entry.table === 'mcp_aggregation_servers') return 'mcp';
  if (entry.table === 'settings') return 'status';
  if (entry.kind === 'rules') return PREFIX_BY_KIND[entry.rule_type] || 'rules';
  return {
    tvbox_json: 'tvbox',
    legado_book_source: 'booksrc',
    opml: 'opml',
    raw: 'raw',
    ai_model: 'ai',
    substore: 'sub',
    tvbox: 'tvbox-agg',
    book_source: 'booksrc-agg',
    profile: 'profile',
    ai: 'cc',
  }[entry.kind];
}

function assertNoOverlap(oldValues, newValues) {
  const oldSet = new Set(oldValues);
  for (const value of newValues) assert.ok(!oldSet.has(value), '新值集合不得与旧值集合相交');
}

function assertChangedAndDisjoint(beforeSlugs, afterSlugs, label) {
  assert.notDeepEqual(afterSlugs.family, beforeSlugs.family, `${label} family 必须变化`);
  assert.match(afterSlugs.family, /^status-[a-z0-9]{8}$/);
  for (const key of Object.keys(beforeSlugs)) {
    if (key === 'family') continue;
    assert.notDeepEqual(afterSlugs[key], beforeSlugs[key], `${label} ${key} 必须全部变化`);
    assertNoOverlap(beforeSlugs[key], afterSlugs[key]);
  }
  if (label === 'apply') assert.ok(!afterSlugs.members.includes(LEGACY.memberOne));
}

function assertIntegrity(dbPath) {
  const db = openRerandomFixture(dbPath);
  try {
    const integrity = db
      .prepare('PRAGMA integrity_check')
      .all()
      .map((row) => row.integrity_check);
    assert.deepEqual(integrity, ['ok']);
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  } finally {
    db.close();
  }
}

function assertCachesInvalidated(after, before) {
  for (const row of after.caches) {
    assert.equal(row.content, '');
    assert.equal(row.cached_at, '');
    assert.equal(row.signature, '');
    assert.equal(row.last_error, null);
  }
  assert.equal(after.caches.length, before.caches.length);
  assert.ok(after.aggregates.every((row) => row.cached_content === null && row.cached_at === null));
}

function assertToolScopesRewritten(after) {
  const token1 = after.tokens.find((row) => row.id === 1);
  const token2 = after.tokens.find((row) => row.id === 2);
  const token3 = after.tokens.find((row) => row.id === 3);
  const token4 = after.tokens.find((row) => row.id === 4);
  assert.equal(JSON.parse(token1.tool_scope).length, 3);
  assert.equal(JSON.parse(token1.tool_scope)[2], 'orphan__tool_c');
  const memberRows = after.members;
  const memberOneNew = memberRows.find((row) => row.aggregation_id === 1 && row.id === 1).slug;
  const memberTwoNew = memberRows.find((row) => row.aggregation_id === 1 && row.id === 2).slug;
  assert.deepEqual(JSON.parse(token1.tool_scope), [
    `${memberOneNew}__tool_a`,
    `${memberTwoNew}__tool_b`,
    'orphan__tool_c',
  ]);
  const memberOneAgg2 = memberRows.find((row) => row.aggregation_id === 2 && row.id === 3).slug;
  assert.deepEqual(JSON.parse(token2.tool_scope), [`${memberOneAgg2}__tool_x`]);
  assert.deepEqual(JSON.parse(token3.tool_scope), [`${LEGACY.memberOne}__tool_a`]);
  assert.deepEqual(JSON.parse(token4.tool_scope), []);
}

function assertMarkerAfterApply(after) {
  const markerRow = after.settings.find((row) => row.key === 'slug_rerandom_marker');
  const marker = JSON.parse(markerRow.value);
  assert.equal(marker.schema, 'subdeck.slug-rerandom-marker');
  assert.equal(marker.version, 1);
  assert.equal(typeof marker.applied_at, 'string');
  assert.equal(typeof marker.run_id, 'string');
  assert.equal(marker.forced, false);
  assert.equal(marker.summary.objects, 25);
  assert.match(marker.report_file, /^slug-rerandom-.*\.json$/);
  assert.ok(!markerRow.value.includes(LEGACY.resRulesProxy));
  assert.ok(!markerRow.value.includes(LEGACY.tokenHash));
  return marker;
}

function assertApplyReport(dir, dbPath, beforeSha, after, marker) {
  const files = reportFiles(dir);
  assert.equal(files.length, 1);
  assert.equal(modeOf(files[0]), '600');
  assert.equal(modeOf(reportMarkdown(files[0])), '600');
  const report = readReport(files[0]);
  assert.equal(report.schema, 'subdeck.slug-rerandom');
  assert.equal(report.mode, 'apply');
  assert.equal(report.marker.written, true);
  assert.equal(report.marker.run_id, marker.run_id);
  assert.equal(report.database.sha256_before, beforeSha);
  assert.equal(report.database.sha256_after, fileSha256(dbPath));
  assert.equal(report.entries.length, 25);
  assert.equal(report.summary.cache_rows, 2);
  assert.equal(report.summary.cached_aggregates, 9);
  assert.equal(report.mcp_tool_prefix_changes.length, 3);
  assert.equal(report.mcp_tool_scope_rewrites.length, 3);
  assert.equal(report.warnings[0].code, 'TOOL_SCOPE_UNMATCHED');
  const entry = report.entries.find((item) => item.table === 'resources' && item.id === 1);
  assert.equal(entry.new_slug, after.resources[0].slug);
}

function assertBackupArtifacts(dir, beforeSha) {
  const dirs = backupDirs(dir);
  assert.equal(dirs.length, 1);
  assert.equal(modeOf(dirs[0]), '700');
  const manifest = JSON.parse(fs.readFileSync(path.join(dirs[0], 'manifest.json'), 'utf8'));
  assert.equal(manifest.schema, 'subdeck.migration-backup');
  assert.equal(manifest.source.sha256, beforeSha);
  assert.equal(manifest.integrity.integrity, 'ok');
  assert.equal(manifest.secret_key.present, true);
  for (const name of ['subdeck.db', 'secret.key', 'SHA256SUMS']) {
    assert.equal(modeOf(path.join(dirs[0], name)), '600');
  }
  assert.ok(fs.readFileSync(path.join(dirs[0], 'SHA256SUMS'), 'utf8').includes('secret.key'));
  assert.equal(fileSha256(path.join(dirs[0], 'subdeck.db')), manifest.backup.sha256);
  const backupDb = openRerandomFixture(path.join(dirs[0], 'subdeck.db'));
  try {
    const oldFamily = backupDb
      .prepare("SELECT value FROM settings WHERE key = 'family_status_page_slug'")
      .get();
    assert.equal(oldFamily.value, LEGACY.family);
    assert.equal(
      backupDb.prepare('SELECT slug FROM resources WHERE id = 1').get().slug,
      LEGACY.resRulesProxy,
    );
  } finally {
    backupDb.close();
  }
}

test.after(() => {
  for (const item of fixtures) cleanupFixture(item);
});

test('dry-run 只读：计数完整、DB 与文件零写入、marker 状态正确', () => {
  const { dir, dbPath } = fixture();
  const beforeSha = fileSha256(dbPath);
  const beforeStat = fs.statSync(dbPath);
  const result = run(['--db', dbPath, '--json']);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.mode, 'dry-run');
  assert.equal(output.summary.objects, 25);
  assert.equal(output.summary.update, 25);
  assert.equal(output.summary.keep, 0);
  assert.equal(output.summary.resources, 8);
  assert.equal(output.summary.aggregates, 9);
  assert.equal(output.summary.hidden_aggregates, 1);
  assert.equal(output.summary.mcp_servers, 2);
  assert.equal(output.summary.mcp_aggregations, 2);
  assert.equal(output.summary.mcp_members, 3);
  assert.equal(output.summary.family, 1);
  assert.equal(output.summary.tool_scope_rewritten, 3);
  assert.equal(output.summary.tool_scope_unmatched, 1);
  assert.equal(output.database.integrity, 'ok');
  assert.equal(output.database.foreign_keys, 'ok');
  assert.equal(output.database.sha256_before, beforeSha);
  assert.equal(output.database.sha256_after, beforeSha);
  assert.equal(output.marker_present, false);
  assert.equal(output.apply_allowed, true);
  assert.equal(fileSha256(dbPath), beforeSha);
  assert.equal(fs.statSync(dbPath).mtimeMs, beforeStat.mtimeMs);
  assert.deepEqual(reportFiles(dir), []);
  assert.deepEqual(backupDirs(dir), []);
  for (const value of Object.values(LEGACY)) {
    if (typeof value === 'string' && value.length > 6) {
      assert.ok(!result.stdout.includes(value), 'stdout 不得包含旧 slug/token/名称');
    }
  }
});

test('计划：全量 update、前缀/格式/命名空间不交、hidden 与 family 标记', () => {
  const { dbPath } = fixture();
  const snapshot = readRerandomSnapshot(dbPath);
  assert.equal(snapshot.plan.entries.length, 25);
  assert.ok(snapshot.plan.entries.every((entry) => entry.action === 'update'));
  assert.ok(snapshot.plan.entries.every((entry) => entry.new_slug !== entry.old_slug));
  for (const entry of snapshot.plan.entries) {
    assertFormat(entry.new_slug, expectedPrefix(entry));
  }
  const shared = snapshot.plan.entries.filter((entry) =>
    ['resources', 'aggregates'].includes(entry.table),
  );
  assert.equal(shared.filter((entry) => entry.hidden).length, 1);
  const namespace = snapshot.plan.namespaces.resource_aggregate;
  assertNoOverlap(namespace.old, namespace.new);
  assert.equal(namespace.old.size, 17);
  assert.equal(namespace.new.size, 17);
  for (const entry of snapshot.plan.entries.filter(
    (item) => item.table === 'mcp_aggregation_servers',
  )) {
    const group = snapshot.plan.namespaces.mcp_members[entry.aggregation_id];
    assertNoOverlap(group.old, group.new);
  }
  const familyEntry = snapshot.plan.entries.find((entry) => entry.table === 'settings');
  assert.equal(familyEntry.old_slug, LEGACY.family);
  assert.match(familyEntry.new_slug, /^status-[a-z0-9]{8}$/);
  assert.equal(snapshot.plan.namespaces.family.new.size, 1);
});

test('计划：随机碰撞重试且不会回落成确定性值', () => {
  const values = ['aaaaaaaa', 'aaaaaaaa', 'bbbbbbbb'];
  let calls = 0;
  const randomSuffix = () => {
    calls += 1;
    const value = values.shift();
    assert.ok(value, '随机源不应被额外调用');
    return value;
  };
  const source = {
    resources: [],
    aggregates: [],
    mcpServers: [
      { id: 1, slug: 'old-one' },
      { id: 2, slug: 'old-two' },
    ],
    mcpAggregations: [],
    mcpMembers: [],
    family: { present: false, oldSlug: '', enabled: false },
  };
  const { entries } = planRerandomFromSource(source, { randomSuffix });
  assert.equal(entries.length, 2);
  assert.equal(entries[0].new_slug, 'mcp-aaaaaaaa');
  assert.equal(entries[1].new_slug, 'mcp-bbbbbbbb');
  assert.equal(calls, 3);
  for (const entry of entries) {
    assert.notEqual(entry.new_slug, entry.old_slug);
    assert.ok(!/^mcp-\d+$/.test(entry.new_slug), '不得回落为确定性 id');
  }
});

test('report 模式：0600 旧→新清单、字段完整、只读且脱敏', () => {
  const { dir, dbPath } = fixture();
  const beforeSha = fileSha256(dbPath);
  const beforeDigest = businessDigest(dbPath);
  const result = run(['--report', '--db', dbPath, '--json']);
  assert.equal(result.status, 0, result.stderr);
  const files = reportFiles(dir);
  assert.equal(files.length, 1);
  assert.equal(modeOf(files[0]), '600');
  assert.equal(modeOf(reportMarkdown(files[0])), '600');
  const report = readReport(files[0]);
  assert.equal(report.schema, 'subdeck.slug-rerandom');
  assert.equal(report.version, 1);
  assert.equal(report.mode, 'report');
  assert.equal(report.entries.length, 25);
  assert.equal(report.summary.update, 25);
  assert.equal(report.marker.written, false);
  assert.equal(report.marker.present_before, false);
  assert.equal(report.database.sha256_after, beforeSha);
  assert.ok(report.entries.every((entry) => entry.old_path !== undefined));
  const ai = report.entries.find((entry) => entry.kind === 'ai_model');
  assert.equal(ai.old_path, null);
  assert.equal(ai.new_path, null);
  assert.equal(ai.client_action, '无需改动');
  const hidden = report.entries.find((entry) => entry.hidden);
  assert.equal(hidden.kind, 'substore');
  assert.equal(hidden.old_path, `/sub/${hidden.old_slug}.yaml`);
  assert.equal(hidden.new_path, `/sub/${hidden.new_slug}.yaml`);
  assert.equal(report.mcp_tool_prefix_changes.length, 3);
  assert.equal(report.mcp_tool_scope_rewrites.length, 3);
  assert.equal(report.warnings.length, 1);
  assert.equal(fileSha256(dbPath), beforeSha);
  assert.equal(businessDigest(dbPath), beforeDigest);
  assert.deepEqual(backupDirs(dir), []);
  const text =
    fs.readFileSync(files[0], 'utf8') + fs.readFileSync(reportMarkdown(files[0]), 'utf8');
  for (const secret of [
    'Synthetic',
    LEGACY.resourceToken,
    LEGACY.aggregateToken,
    LEGACY.tokenHash,
    LEGACY.subscriptionSecret,
    LEGACY.familyCipher,
  ]) {
    assert.ok(!text.includes(secret), `报告不得包含名称/Token/密钥：${secret}`);
  }
});

test('旧→新链接矩阵：各对象类型生成正确路径与客户端动作', () => {
  const { dir, dbPath } = fixture();
  const result = run(['--report', '--db', dbPath]);
  assert.equal(result.status, 0, result.stderr);
  const report = readReport(reportFiles(dir)[0]);
  const byId = new Map(report.entries.map((entry) => [`${entry.table}/${entry.id}`, entry]));
  const resource = (id) => byId.get(`resources/${id}`);
  assert.equal(resource(1).old_path, `/rules/proxy/${LEGACY.resRulesProxy}.list`);
  assert.equal(resource(2).old_path, `/rules/replacerule/${LEGACY.resRulesReplace}.json`);
  assert.equal(resource(3).old_path, `/rules/tocrule/${LEGACY.resRulesToc}.json`);
  assert.equal(resource(4).old_path, `/tvbox/${LEGACY.resTvbox}.json`);
  assert.equal(resource(5).old_path, `/booksource/${LEGACY.resBook}.json`);
  assert.equal(resource(6).old_path, `/opml/${LEGACY.resOpml}.xml`);
  assert.equal(resource(7).old_path, `/raw/${LEGACY.resRaw}.txt`);
  assert.equal(resource(8).old_path, null);
  const aggregate = (id) => byId.get(`aggregates/${id}`);
  assert.equal(aggregate(1).old_path, `/sub/${LEGACY.aggSub}.yaml`);
  assert.equal(aggregate(3).old_path, `/rules/proxy/${LEGACY.aggRulesProxy}.list`);
  assert.equal(aggregate(4).old_path, `/rules/replacerule/${LEGACY.aggRulesReplace}.json`);
  assert.equal(aggregate(5).old_path, `/rules/tocrule/${LEGACY.aggRulesToc}.json`);
  assert.equal(aggregate(6).old_path, `/tvbox/${LEGACY.aggTvbox}.json`);
  assert.equal(aggregate(7).old_path, `/booksource/${LEGACY.aggBook}.json`);
  assert.equal(aggregate(8).old_path, `/profile/${LEGACY.aggProfile}.yaml`);
  assert.equal(aggregate(9).old_path, `/cc/${LEGACY.aggAi}`);
  assert.equal(byId.get('mcp_servers/1').old_path, `/mcp/s/${LEGACY.mcpServerOne}`);
  assert.equal(byId.get('mcp_aggregations/1').old_path, `/mcp/g/${LEGACY.mcpAggOne}`);
  assert.equal(byId.get('mcp_aggregation_servers/1').old_path, null);
  assert.equal(
    byId.get('mcp_aggregation_servers/1').client_action,
    '更新 Claude Code/CC Switch MCP 地址并重新拉取工具列表',
  );
  assert.equal(byId.get('settings/null').old_path, `/status/${LEGACY.family}`);
  for (const entry of report.entries) {
    assert.match(entry.new_path || '', /^\/|^$/);
    if (entry.old_path) assert.equal(entry.new_path.includes(entry.old_slug), false);
  }
});

test('apply：备份、单事务、slug/缓存/Token/报告/行数/schema 全部符合契约', () => {
  const { dir, dbPath } = fixture();
  const before = readRerandomState(dbPath);
  const beforeSlugs = slugsOf(before);
  const beforeCounts = rowCounts(dbPath);
  const beforeSchema = schemaHash(dbPath);
  const beforeBusiness = businessDigest(dbPath);
  const beforeCredential = credentialDigest(dbPath);
  const beforeSha = fileSha256(dbPath);
  const secretBefore = fileSha256(path.join(dir, 'secret.key'));
  const result = run(applyArgs(dbPath, ['--json']));
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.summary.objects, 25);
  assert.equal(output.summary.update, 25);
  assert.equal(output.summary.keep, 0);
  assert.equal(output.marker_present, true);
  assert.equal(output.marker_valid, true);
  assert.equal(output.marker_objects, 25);
  assert.equal(output.marker_forced, false);
  assert.equal(output.database.sha256_after, fileSha256(dbPath));

  const after = readRerandomState(dbPath);
  assertChangedAndDisjoint(beforeSlugs, slugsOf(after), 'apply');
  assert.equal(businessDigest(dbPath), beforeBusiness);
  assert.equal(credentialDigest(dbPath), beforeCredential);
  assert.equal(schemaHash(dbPath), beforeSchema);
  assert.equal(fileSha256(path.join(dir, 'secret.key')), secretBefore);
  assert.deepEqual(rowCounts(dbPath), {
    ...beforeCounts,
    settings: beforeCounts.settings + 1,
  });
  assertIntegrity(dbPath);
  assertCachesInvalidated(after, before);
  assertToolScopesRewritten(after);
  const marker = assertMarkerAfterApply(after);
  assertApplyReport(dir, dbPath, beforeSha, after, marker);
  assertBackupArtifacts(dir, beforeSha);
  for (const secret of [
    LEGACY.resRulesProxy,
    LEGACY.memberOne,
    LEGACY.tokenHash,
    LEGACY.resourceToken,
  ]) {
    assert.ok(!result.stdout.includes(secret), 'stdout 不得包含真实值');
  }
});

test('重复 apply 被 marker 拒绝；dry-run 只读；force 再次全量变化', () => {
  const { dir, dbPath } = fixture();
  assert.equal(run(applyArgs(dbPath)).status, 0);
  const first = readRerandomState(dbPath);
  const firstSlugs = slugsOf(first);
  const firstMarker = JSON.parse(
    first.settings.find((row) => row.key === 'slug_rerandom_marker').value,
  );
  const firstReport = reportFiles(dir)[0];
  const firstBackup = backupDirs(dir)[0];
  const shaAfterFirst = fileSha256(dbPath);

  const blocked = run(applyArgs(dbPath));
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /SLUG_RERANDOM_ALREADY_APPLIED/);
  assert.equal(fileSha256(dbPath), shaAfterFirst);
  assert.equal(reportFiles(dir).length, 1);
  assert.equal(backupDirs(dir).length, 1);

  const dry = run(['--dry-run', '--db', dbPath, '--json']);
  assert.equal(dry.status, 0, dry.stderr);
  const dryOutput = JSON.parse(dry.stdout);
  assert.equal(dryOutput.marker_present, true);
  assert.equal(dryOutput.marker_valid, true);
  assert.equal(dryOutput.apply_allowed, false);
  assert.equal(dryOutput.summary.update, 0);
  assert.equal(fileSha256(dbPath), shaAfterFirst);

  const reportBlocked = run(['--report', '--db', dbPath]);
  assert.notEqual(reportBlocked.status, 0);
  assert.match(reportBlocked.stderr, /SLUG_RERANDOM_ALREADY_APPLIED/);
  assert.equal(reportFiles(dir).length, 1);

  const settingsAfterFirst = rowCounts(dbPath).settings;
  const forced = run(applyArgs(dbPath, ['--force-rerandom']));
  assert.equal(forced.status, 0, forced.stderr);
  const second = readRerandomState(dbPath);
  assertChangedAndDisjoint(firstSlugs, slugsOf(second), 'force');
  const secondMarker = JSON.parse(
    second.settings.find((row) => row.key === 'slug_rerandom_marker').value,
  );
  assert.notEqual(secondMarker.run_id, firstMarker.run_id);
  assert.equal(secondMarker.forced, true);
  assert.equal(secondMarker.summary.objects, 25);
  assert.equal(rowCounts(dbPath).settings, settingsAfterFirst);
  assert.equal(reportFiles(dir).length, 2);
  assert.ok(fs.existsSync(firstReport));
  assert.equal(backupDirs(dir).length, 2);
  assert.ok(fs.existsSync(firstBackup));

  const forceDry = run(['--dry-run', '--force-rerandom', '--db', dbPath, '--json']);
  assert.equal(forceDry.status, 0, forceDry.stderr);
  const forceOutput = JSON.parse(forceDry.stdout);
  assert.equal(forceOutput.apply_allowed, true);
  assert.equal(forceOutput.summary.update, 25);
});

test('marker 损坏时 fail-safe：dry-run 只读提示，apply/report 拒绝，force 可恢复', () => {
  const { dbPath } = fixture();
  assert.equal(run(applyArgs(dbPath)).status, 0);
  const rw = new Database(dbPath);
  rw.prepare("UPDATE settings SET value = '{broken' WHERE key = 'slug_rerandom_marker'").run();
  rw.close();

  const sha = fileSha256(dbPath);
  const dry = run(['--dry-run', '--db', dbPath, '--json']);
  assert.equal(dry.status, 0, dry.stderr);
  const output = JSON.parse(dry.stdout);
  assert.equal(output.marker_present, true);
  assert.equal(output.marker_valid, false);
  assert.equal(output.apply_allowed, false);
  assert.equal(output.summary.update, 0);
  assert.equal(fileSha256(dbPath), sha);

  const apply = run(applyArgs(dbPath));
  assert.notEqual(apply.status, 0);
  assert.match(apply.stderr, /SLUG_RERANDOM_ALREADY_APPLIED/);
  assert.equal(fileSha256(dbPath), sha);

  const forced = run(applyArgs(dbPath, ['--force-rerandom']));
  assert.equal(forced.status, 0, forced.stderr);
  const marker = JSON.parse(
    readRerandomState(dbPath).settings.find((row) => row.key === 'slug_rerandom_marker').value,
  );
  assert.equal(marker.schema, 'subdeck.slug-rerandom-marker');
  assert.equal(marker.forced, true);
});

test('注入失败回滚：DB 逐字节恢复、无 marker、无报告、备份有效', () => {
  for (const point of ['after-first-slug-update', 'before-marker-write', 'before-commit']) {
    const { dir, dbPath } = fixture();
    const beforeSha = fileSha256(dbPath);
    const beforeCounts = rowCounts(dbPath);
    const result = run(applyArgs(dbPath, [`--inject-failure=${point}`]), {
      env: { SUBDECK_MIGRATION_TEST: '1' },
    });
    assert.notEqual(result.status, 0, point);
    assert.match(result.stderr, new RegExp(point));
    assert.equal(fileSha256(dbPath), beforeSha, `${point} 必须回滚数据库`);
    assert.deepEqual(rowCounts(dbPath), beforeCounts);
    assert.ok(
      !readRerandomState(dbPath).settings.some((row) => row.key === 'slug_rerandom_marker'),
    );
    assert.deepEqual(reportFiles(dir), []);
    assert.deepEqual(tempReportFiles(dir), []);
    const dirs = backupDirs(dir);
    assert.equal(dirs.length, 1, '备份应保留');
    const manifest = JSON.parse(fs.readFileSync(path.join(dirs[0], 'manifest.json'), 'utf8'));
    assert.equal(manifest.source.sha256, beforeSha);
    assert.equal(manifest.integrity.integrity, 'ok');
    assert.equal(modeOf(dirs[0]), '700');
  }
});

test('after-commit：marker/DB 已迁移、临时报告保留，recover 补落盘且不再写 DB', () => {
  const { dir, dbPath } = fixture();
  const result = run(applyArgs(dbPath, ['--inject-failure=after-commit']), {
    env: { SUBDECK_MIGRATION_TEST: '1' },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /提交已完成但 提交后目标复核前失败/);
  assert.match(result.stderr, /--recover/);
  assert.ok(readRerandomState(dbPath).settings.some((row) => row.key === 'slug_rerandom_marker'));
  // N7：事务内已用 wx 独占占位最终 JSON/Markdown（空文件），失败后保留等 recover。
  const placeholders = reportFiles(dir);
  assert.equal(placeholders.length, 1);
  assert.equal(fs.statSync(placeholders[0]).size, 0);
  const temps = tempReportFiles(dir);
  assert.equal(temps.length, 2);
  for (const filePath of temps) assert.equal(modeOf(filePath), '600');
  const shaAfterCommit = fileSha256(dbPath);

  const recovered = run(['--recover', '--db', dbPath, '--db-kind', 'copy', '--json']);
  assert.equal(recovered.status, 0, recovered.stderr);
  const output = JSON.parse(recovered.stdout);
  assert.equal(output.mode, 'recover');
  assert.equal(output.report_path.endsWith('.json'), true);
  assert.equal(fileSha256(dbPath), shaAfterCommit);
  assert.deepEqual(tempReportFiles(dir), []);
  const files = reportFiles(dir);
  assert.equal(files.length, 1);
  assert.equal(modeOf(files[0]), '600');
  assert.ok(fs.statSync(files[0]).size > 0, 'recover 必须把空占位补成完整报告');
  const report = readReport(files[0]);
  assert.equal(report.database.sha256_after, shaAfterCommit);
  assert.equal(report.entries.length, 25);

  const again = run(['--recover', '--db', dbPath, '--db-kind', 'copy']);
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /未找到待恢复/);

  const applyAgain = run(applyArgs(dbPath));
  assert.notEqual(applyAgain.status, 0);
  assert.match(applyAgain.stderr, /SLUG_RERANDOM_ALREADY_APPLIED/);
});

test('N9：JSON 已落盘、Markdown 失败时保留最终 JSON，recover 补齐 Markdown', () => {
  const { dir, dbPath } = fixture();
  const result = run(applyArgs(dbPath, ['--inject-failure=after-json-finalize']), {
    env: { SUBDECK_MIGRATION_TEST: '1' },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Markdown 报告落盘失败/);
  assert.match(result.stderr, /当前保留：最终 JSON=/);
  assert.equal(/临时 JSON=/.test(result.stderr), false, '错误信息不得指向已改名的临时 JSON');
  const finals = reportFiles(dir);
  assert.equal(finals.length, 1);
  assert.ok(fs.statSync(finals[0]).size > 0, '最终 JSON 必须已落盘');
  const finalJsonSha = fileSha256(finals[0]);
  const report = readReport(finals[0]);
  assert.equal(report.mode, 'apply');
  const tempMarkdown = tempReportFiles(dir).find((filePath) =>
    path.basename(filePath).includes('.md.tmp-'),
  );
  assert.ok(tempMarkdown, 'Markdown 临时报告必须保留');

  const recovered = run(['--recover', '--db', dbPath, '--db-kind', 'copy', '--json']);
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.equal(fileSha256(finals[0]), finalJsonSha, 'recover 不得改写已落盘的最终 JSON');
  assert.deepEqual(tempReportFiles(dir), []);
  const markdownPath = finals[0].replace(/\.json$/, '.md');
  assert.ok(fs.statSync(markdownPath).size > 0, 'recover 必须补齐 Markdown');
  assert.equal(modeOf(markdownPath), '600');
});

test('N13：--report 落盘失败 all-or-nothing 清理且不误导 --recover', () => {
  const { dir, dbPath } = fixture();
  const shaBefore = fileSha256(dbPath);
  const result = run(
    [
      '--report',
      '--db',
      dbPath,
      '--db-kind',
      'copy',
      '--json',
      '--inject-failure=after-json-finalize',
    ],
    { env: { SUBDECK_MIGRATION_TEST: '1' } },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /报告未完成，已清理本次产物；数据库未迁移，请重跑 --report/);
  assert.equal(
    /运行 --recover|--recover --db/.test(result.stderr),
    false,
    'report 失败不得建议 --recover',
  );
  assert.deepEqual(listFiles(dir, /^\.?slug-rerandom-/), [], '不得留下 report 半成品');
  assert.equal(fileSha256(dbPath), shaBefore, 'report 失败不得写数据库');
  assert.deepEqual(backupDirs(dir), []);
  assert.equal(
    readRerandomState(dbPath).settings.some((row) => row.key === 'slug_rerandom_marker'),
    false,
  );

  const applied = run(applyArgs(dbPath), { env: { SUBDECK_MIGRATION_TEST: '1' } });
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(/上次 apply 提交后未落盘/.test(applied.stderr), false);
  assert.equal(/运行 --recover/.test(applied.stderr), false);
  assert.equal(reportFiles(dir).length, 1);
});

test('N13：recover 遇到 report 模式残留时明确拒绝且零改名零删除', () => {
  const { dir, dbPath } = fixture();
  const shaBefore = fileSha256(dbPath);
  const reportBody = {
    schema: 'subdeck.slug-rerandom',
    version: 1,
    mode: 'report',
    entries: [],
    summary: { objects: 0 },
  };
  const tempJson = path.join(dir, '.slug-rerandom-20260101000000000.json.tmp-1-n13a');
  fs.writeFileSync(tempJson, `${JSON.stringify(reportBody, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(tempJson, 0o600);

  const rejected = run(['--recover', '--db', dbPath, '--db-kind', 'copy']);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /RECOVER_REPORT_MODE/);
  assert.match(rejected.stderr, /报告 JSON 可继续作为 --plan，Markdown 需重跑 --report/);
  assert.equal(rejected.stderr.includes('临时 R3 报告格式不正确'), false);
  assert.equal(fs.existsSync(tempJson), true, 'recover 不得删除 report 残留');
  assert.equal(fileSha256(dbPath), shaBefore, 'recover 拒绝时不得写数据库');

  fs.unlinkSync(tempJson);
  const finalJson = path.join(dir, 'slug-rerandom-20260101000000001.json');
  const tempMd = path.join(dir, '.slug-rerandom-20260101000000001.md.tmp-1-n13b');
  fs.writeFileSync(finalJson, `${JSON.stringify(reportBody, null, 2)}\n`, { mode: 0o600 });
  fs.writeFileSync(tempMd, '# report\n', { mode: 0o600 });
  fs.chmodSync(finalJson, 0o600);
  fs.chmodSync(tempMd, 0o600);
  const beforeList = fs.readdirSync(dir).sort();

  const rejectedFinal = run(['--recover', '--db', dbPath, '--db-kind', 'copy']);
  assert.notEqual(rejectedFinal.status, 0);
  assert.match(rejectedFinal.stderr, /报告 JSON 可继续作为 --plan，Markdown 需重跑 --report/);
  assert.deepEqual(fs.readdirSync(dir).sort(), beforeList, 'recover 不得改名或删除任何文件');
  assert.equal(fileSha256(dbPath), shaBefore);
});

test('N13：遗留 report 模式临时文件只提示重跑 report，后续 apply 不误报 recover', () => {
  const { dir, dbPath } = fixture();
  const tempJson = path.join(dir, '.slug-rerandom-20260101000000000.json.tmp-1-n13c');
  const body = { schema: 'subdeck.slug-rerandom', version: 1, mode: 'report', entries: [] };
  fs.writeFileSync(tempJson, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(tempJson, 0o600);

  const applied = run(applyArgs(dbPath), { env: { SUBDECK_MIGRATION_TEST: '1' } });
  assert.equal(applied.status, 0, applied.stderr);
  assert.match(applied.stderr, /report 未完成，可清理并重跑 --report，不要运行 --recover/);
  assert.equal(/上次 apply 提交后未落盘/.test(applied.stderr), false);
  assert.equal(fs.existsSync(tempJson), true, 'apply 不得删除遗留临时文件');
});

test('recover 拒绝权限/属主不可信的临时报告，修复后才继续', () => {
  const { dir, dbPath } = fixture();
  const result = run(applyArgs(dbPath, ['--inject-failure=after-commit']), {
    env: { SUBDECK_MIGRATION_TEST: '1' },
  });
  assert.notEqual(result.status, 0);
  const tempJson = tempReportFiles(dir).find((filePath) =>
    path.basename(filePath).includes('.json.tmp-'),
  );
  assert.ok(tempJson);

  fs.chmodSync(tempJson, 0o644);
  const badMode = run(['--recover', '--db', dbPath, '--db-kind', 'copy']);
  assert.notEqual(badMode.status, 0);
  assert.match(badMode.stderr, /RECOVER_REPORT_UNTRUSTED/);
  assert.equal(fs.existsSync(tempJson), true, '拒绝后不得删除临时报告');

  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    fs.chownSync(tempJson, 65534, 65534);
    const badOwner = run(['--recover', '--db', dbPath, '--db-kind', 'copy']);
    assert.notEqual(badOwner.status, 0);
    assert.match(badOwner.stderr, /RECOVER_REPORT_UNTRUSTED/);
    fs.chownSync(tempJson, process.getuid(), process.getgid());
  }

  fs.chmodSync(tempJson, 0o600);
  const recovered = run(['--recover', '--db', dbPath, '--db-kind', 'copy']);
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.equal(reportFiles(dir).length, 1);
});

test('空库 apply 为 no-op：不写 marker、不生成备份/报告', () => {
  const { dir, dbPath } = fixture({ empty: true });
  const beforeSha = fileSha256(dbPath);
  const result = run(applyArgs(dbPath, ['--json']));
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.noop, true);
  assert.equal(output.summary.objects, 0);
  assert.equal(output.marker_present, false);
  assert.equal(fileSha256(dbPath), beforeSha);
  assert.deepEqual(reportFiles(dir), []);
  assert.deepEqual(backupDirs(dir), []);
  const state = readRerandomState(dbPath);
  assert.ok(!state.settings.some((row) => row.key === 'slug_rerandom_marker'));
});

test('旧 P8-R1 入口：R3 marker 后拒绝 apply，dry-run/report 只读提示', () => {
  const { dir, dbPath } = fixture();
  assert.equal(run(applyArgs(dbPath)).status, 0);
  const sha = fileSha256(dbPath);
  const reportsBefore = reportFiles(dir).length;
  const backupsBefore = backupDirs(dir).length;
  const oldApply = run(['--apply', '--db', dbPath, '--db-kind', 'copy'], { script: OLD_SCRIPT });
  assert.notEqual(oldApply.status, 0);
  assert.match(oldApply.stderr, /SLUG_RERANDOM_ALREADY_APPLIED/);
  assert.equal(fileSha256(dbPath), sha);
  assert.equal(reportFiles(dir).length, reportsBefore);
  assert.equal(backupDirs(dir).length, backupsBefore);
  assert.deepEqual(oldReportFiles(dir), []);
  assert.ok(!fs.existsSync(path.join(dir, 'secrets')));

  const oldDry = run(['--dry-run', '--db', dbPath, '--json'], { script: OLD_SCRIPT });
  assert.equal(oldDry.status, 0, oldDry.stderr);
  assert.match(oldDry.stderr, /已执行 R3，旧入口不得再 apply，旧 plan\/报告恢复不再适用/);
  assert.equal(JSON.parse(oldDry.stdout).rerandom_applied, true);
  assert.equal(fileSha256(dbPath), sha);
  assert.deepEqual(oldReportFiles(dir), []);
  assert.ok(!fs.existsSync(path.join(dir, 'secrets')));

  const oldReport = run(['--report', '--db', dbPath], { script: OLD_SCRIPT });
  assert.equal(oldReport.status, 0, oldReport.stderr);
  assert.equal(fileSha256(dbPath), sha);
  assert.equal(oldReportFiles(dir).length, 1);
  assert.ok(!fs.existsSync(path.join(dir, 'secrets')));
});

function makeReviewedPlan(dbPath) {
  const report = run(['--report', '--db', dbPath, '--json']);
  assert.equal(report.status, 0, report.stderr);
  const output = JSON.parse(report.stdout);
  assert.match(output.plan_sha256, /^[a-f0-9]{64}$/);
  return { path: output.report_path, sha: output.plan_sha256 };
}

test('生产门禁：默认/显式 --db/--db-kind prod 都须双确认，且 apply 必须有 --plan', () => {
  const { dir, dbPath } = fixture();
  const beforeSha = fileSha256(dbPath);
  for (const args of [
    ['--apply', '--json'],
    ['--apply', '--db', dbPath, '--json'],
    ['--apply', '--db', dbPath, '--db-kind', 'prod', '--json'],
  ]) {
    const denied = run(args, { env: { DATA_DIR: dir } });
    assert.notEqual(denied.status, 0, args.join(' '));
    assert.match(denied.stderr, /双重确认|--plan/);
    assert.equal(fileSha256(dbPath), beforeSha);
    assert.deepEqual(backupDirs(dir), []);
  }

  const plan = makeReviewedPlan(dbPath);
  const confirmedNoPlan = run(['--apply', '--confirm-production', '--json'], {
    env: { DATA_DIR: dir, SUBDECK_MIGRATION_CONFIRM_PRODUCTION: '1' },
  });
  assert.notEqual(confirmedNoPlan.status, 0);
  assert.match(confirmedNoPlan.stderr, /--plan/);
  assert.equal(fileSha256(dbPath), beforeSha);

  // 生产目标不自动 chmod 共享数据目录，只给 REPORT_DIR_MODE 警告。
  fs.chmodSync(dir, 0o755);
  const confirmed = run(
    [
      '--apply',
      '--confirm-production',
      '--plan',
      plan.path,
      '--plan-sha256',
      plan.sha,
      '--db-kind',
      'prod',
      '--json',
    ],
    { env: { DATA_DIR: dir, SUBDECK_MIGRATION_CONFIRM_PRODUCTION: '1' } },
  );
  assert.equal(confirmed.status, 0, confirmed.stderr);
  const confirmedOutput = JSON.parse(confirmed.stdout);
  assert.equal(confirmedOutput.plan_source, 'reviewed_report');
  assert.equal(modeOf(dir), '755');
  assert.equal(
    confirmedOutput.warnings.some((warning) => warning.code === 'REPORT_DIR_MODE'),
    true,
  );
  assert.notEqual(fileSha256(dbPath), beforeSha);
});

test('生产门禁：--db-kind copy 不需要双确认，但仍校验真实 inode 别名', () => {
  const { dbPath } = fixture();
  const plan = makeReviewedPlan(dbPath);
  const copyApply = run([
    '--apply',
    '--db',
    dbPath,
    '--db-kind',
    'copy',
    '--plan',
    plan.path,
    '--json',
  ]);
  assert.equal(copyApply.status, 0, copyApply.stderr);

  const second = fixture();
  const secondPlan = makeReviewedPlan(second.dbPath);
  const hardlink = path.join(second.dir, 'alias.db');
  fs.linkSync(second.dbPath, hardlink);
  const aliasArgs = ['--apply', '--db', hardlink, '--db-kind', 'copy', '--plan', secondPlan.path];
  const denied = run([...aliasArgs, '--json'], { env: { DATA_DIR: second.dir } });
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /双重确认/);

  const protectedRun = run([...aliasArgs, '--json'], {
    env: { SUBDECK_REALTEST_DIR: second.dir },
  });
  assert.notEqual(protectedRun.status, 0);
  assert.match(protectedRun.stderr, /真库母本/);

  const allowed = run(
    [...aliasArgs, '--plan-sha256', secondPlan.sha, '--confirm-production', '--json'],
    {
      env: {
        DATA_DIR: second.dir,
        SUBDECK_MIGRATION_CONFIRM_PRODUCTION: '1',
      },
    },
  );
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.equal(JSON.parse(allowed.stdout).database.kind, 'prod');
});

test('apply 拒绝符号链接目标', () => {
  const { dir, dbPath } = fixture();
  const linkPath = path.join(dir, 'link.db');
  fs.symlinkSync(dbPath, linkPath);
  const beforeSha = fileSha256(dbPath);
  const result = run(applyArgs(linkPath));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /符号链接/);
  assert.equal(fileSha256(dbPath), beforeSha);
  assert.deepEqual(backupDirs(dir), []);
});

test('tool_scope 无效 JSON：保留原值并计入 warning，不阻止迁移', () => {
  const { dir, dbPath } = fixture();
  const rw = new Database(dbPath);
  rw.prepare("UPDATE mcp_tokens SET tool_scope = 'not-json' WHERE id = 1").run();
  rw.close();
  const result = run(applyArgs(dbPath, ['--json']));
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.summary.tool_scope_unmatched, 0);
  const report = readReport(reportFiles(dir)[0]);
  assert.ok(report.warnings.some((warning) => warning.code === 'TOOL_SCOPE_INVALID'));
  const token = readRerandomState(dbPath).tokens.find((row) => row.id === 1);
  assert.equal(token.tool_scope, 'not-json');
});

test('家庭状态页：空值且停用不计入对象，空值且启用生成 status', () => {
  const { dbPath } = fixture();
  const rw = new Database(dbPath);
  rw.prepare("UPDATE settings SET value = '' WHERE key = 'family_status_page_slug'").run();
  rw.prepare("UPDATE settings SET value = '0' WHERE key = 'family_status_page_enabled'").run();
  rw.close();
  const disabled = readRerandomSnapshot(dbPath);
  assert.equal(disabled.plan.entries.filter((entry) => entry.table === 'settings').length, 0);
  assert.equal(disabled.plan.entries.length, 24);

  const result = run(applyArgs(dbPath, ['--json']));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).summary.family, 0);
  assert.equal(
    readRerandomState(dbPath).settings.find((row) => row.key === 'family_status_page_slug').value,
    '',
  );

  const enabled = fixture();
  const rw2 = new Database(enabled.dbPath);
  rw2.prepare("UPDATE settings SET value = '' WHERE key = 'family_status_page_slug'").run();
  rw2.prepare("UPDATE settings SET value = '1' WHERE key = 'family_status_page_enabled'").run();
  rw2.close();
  const applied = run(applyArgs(enabled.dbPath, ['--json']));
  assert.equal(applied.status, 0, applied.stderr);
  assert.match(
    readRerandomState(enabled.dbPath).settings.find((row) => row.key === 'family_status_page_slug')
      .value,
    /^status-[a-z0-9]{8}$/,
  );
});

test('report 的 hidden 字段在 enrichEntries 中保留', () => {
  const { dbPath } = fixture();
  const snapshot = readRerandomSnapshot(dbPath);
  const enriched = enrichEntries(snapshot.plan.entries);
  assert.equal(enriched.filter((entry) => entry.hidden === true).length, 1);
  assert.equal(enriched.filter((entry) => entry.hidden === false).length, 8);
  assert.ok(
    enriched.filter((entry) => entry.table === 'resources').every((entry) => !('hidden' in entry)),
  );
});
