import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { PRIVATE_DIRS, privateDirViolation } from '../scripts/lib/layer-check.js';

/*
 * S6-6 归属静态断言（方案 A+）：
 * - 根门面仅 re-export、≤100 行、无 SQL/逻辑；
 * - SQL 只在 src/db/aggregate-versions.js，11 处 .prepare 与 base SQL 归一化逐字一致；
 * - 业务域只在 src/modules/aggregate-versions/，经 ../../db.js 取数；
 * - PRIVATE_DIRS 新增条目 owner 正确、src/db.js 仍是 db 目录唯一门面；
 * - 12 导出名称/typeof/arity 与常量值与 base 一致。
 * 本文件只读源码 + 临时 DATA_DIR 动态 import，不碰仓库 data/。
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT_FACADE = path.join(ROOT, 'src/aggregate-versions.js');
const DB_SUBDOMAIN = path.join(ROOT, 'src/db/aggregate-versions.js');
const DOMAIN_DIR = path.join(ROOT, 'src/modules/aggregate-versions');

const read = (file) => fs.readFileSync(file, 'utf8');
const normalizeSql = (text) => text.replace(/\s+/g, ' ').trim();

function listJsFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listJsFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function importSpecifiers(source) {
  const specs = [];
  const pattern = /(?:^|[^\w$.])(?:import|export)\s[^;]*?from\s+['"]([^'"]+)['"]/g;
  for (const match of source.matchAll(pattern)) specs.push(match[1]);
  const bare = /(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g;
  for (const match of source.matchAll(bare)) specs.push(match[1]);
  return specs;
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

// base `ff893e9:src/aggregate-versions.js` 的 11 处 SQL（去换行/多余空白后冻结）。
const BASE_SQL = [
  'SELECT * FROM aggregate_versions WHERE aggregate_id = ? ORDER BY version_no DESC LIMIT 1',
  'SELECT * FROM aggregate_versions WHERE aggregate_id = ? AND content_hash = ? ORDER BY version_no DESC LIMIT 1',
  'INSERT INTO aggregate_versions (aggregate_id, version_no, created_at, actor, source, content_bytes, content_hash, summary, config_json, restored_from_version_no) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  'SELECT * FROM aggregate_versions WHERE id = ?',
  'SELECT COUNT(*) AS count FROM aggregate_versions WHERE aggregate_id = ?',
  'SELECT * FROM aggregate_versions WHERE aggregate_id = ? ORDER BY version_no DESC LIMIT ? OFFSET ?',
  'SELECT * FROM aggregate_versions WHERE id = ? AND aggregate_id = ?',
  'SELECT * FROM aggregate_versions WHERE aggregate_id = ? ORDER BY version_no DESC',
  'SELECT id, version_no, created_at FROM aggregate_versions WHERE aggregate_id = ? ORDER BY version_no DESC',
  'DELETE FROM aggregate_versions WHERE id IN (',
];

const EXPECTED_EXPORTS = {
  AGGREGATE_VERSION_NOTE: { type: 'string' },
  AGGREGATE_VERSION_SOURCES: { type: 'object' },
  AGGREGATE_VERSION_SOURCE_LABELS: { type: 'object' },
  cleanupAggregateVersions: { type: 'function', length: 1 },
  cleanupAllAggregateVersions: { type: 'function', length: 0 },
  diffAggregateVersions: { type: 'function', length: 3 },
  listAggregateVersions: { type: 'function', length: 1 },
  recordAggregateVersion: { type: 'function', length: 1 },
  recordAggregateVersionSafe: { type: 'function', length: 1 },
  restoreAggregateVersion: { type: 'function', length: 2 },
  startAggregateVersionRetention: { type: 'function', length: 0 },
  stopAggregateVersionRetention: { type: 'function', length: 0 },
};

test('根门面 ≤100 行且语句仅为 import / re-export / export const 字面量', () => {
  const source = read(ROOT_FACADE);
  const lines = source.split('\n').length - 1;
  assert.ok(lines <= 100, `src/aggregate-versions.js 实际 ${lines} 行`);
  const stripped = stripComments(source).trim();
  assert.match(
    stripped,
    /^(?:export \{[\s\S]*?\} from '[^']+';?\s*)+$/,
    '根门面只允许 export { … } from 形式',
  );
  assert.doesNotMatch(
    stripped,
    /\bfunction\b|=>|\bclass\b|\bif\s*\(|\bfor\s*\(|\bwhile\s*\(|\btry\s*\{|\blet\b|\bvar\b|\.prepare\(|db\.|node:sqlite|trackAccess\(/,
    '根门面不得含逻辑/SQL/DB 访问',
  );
});

test('根门面与新业务域 0 处 SQL/DB 访问', () => {
  const files = [ROOT_FACADE, ...listJsFiles(DOMAIN_DIR)];
  for (const file of files) {
    const source = read(file);
    assert.doesNotMatch(source, /\.prepare\(/, `${path.relative(ROOT, file)} 含 .prepare(`);
    assert.doesNotMatch(source, /db\.exec\(/, `${path.relative(ROOT, file)} 含 db.exec(`);
    assert.doesNotMatch(source, /node:sqlite/, `${path.relative(ROOT, file)} 含 node:sqlite`);
    assert.doesNotMatch(source, /\bDatabase\b/, `${path.relative(ROOT, file)} 含 Database`);
    assert.doesNotMatch(source, /trackAccess\(/, `${path.relative(ROOT, file)} 含 trackAccess(`);
  }
});

test('db 子域 11 处 .prepare、3 次事务，SQL 归一化与 base 逐字一致', () => {
  const source = read(DB_SUBDOMAIN);
  const prepareCount = (source.match(/\.prepare\(/g) || []).length;
  assert.equal(prepareCount, 11, `src/db/aggregate-versions.js .prepare 实际 ${prepareCount} 处`);
  const normalized = normalizeSql(source);
  for (const sql of BASE_SQL) {
    assert.ok(normalized.includes(sql), `SQL 与 base 不一致：${sql}`);
  }
  const count = (pattern) => (source.match(pattern) || []).length;
  assert.equal(count(/db\.exec\('BEGIN IMMEDIATE'\)/g), 1, 'BEGIN IMMEDIATE 次数');
  assert.equal(count(/db\.exec\('COMMIT'\)/g), 1, 'COMMIT 次数');
  assert.equal(count(/db\.exec\('ROLLBACK'\)/g), 1, 'ROLLBACK 次数');
  assert.match(source, /\.map\(\(\) => '\?'\)\.join\(','\)/, 'IN 占位符生成方式');
});

test('db 子域无业务倒置依赖，业务域只经 ../../db.js 取数', () => {
  const allowedDomainTargets = new Set(
    [
      'src/db.js',
      'src/aggregates.js',
      'src/profile.js',
      'src/settings.js',
      'src/errors.js',
      'src/infra/logger.js',
      // S6-Opt-5 D3：parsePositiveInt 收敛到 src/shared/number.js（shared 为最下层，非业务域）。
      'src/shared/number.js',
    ].map((rel) => path.join(ROOT, rel)),
  );
  for (const file of listJsFiles(DOMAIN_DIR)) {
    for (const spec of importSpecifiers(read(file))) {
      assert.ok(spec.startsWith('.'), `${path.relative(ROOT, file)} 非相对 import：${spec}`);
      assert.doesNotMatch(
        spec,
        /(?:^|\/)db\//,
        `${path.relative(ROOT, file)} 直连 db 子目录：${spec}`,
      );
      const target = path.resolve(path.dirname(file), spec);
      const insideDomain = target === DOMAIN_DIR || target.startsWith(`${DOMAIN_DIR}${path.sep}`);
      assert.ok(
        insideDomain || allowedDomainTargets.has(target),
        `${path.relative(ROOT, file)} 越界 import：${spec}`,
      );
    }
  }
  const dbSpecs = importSpecifiers(read(DB_SUBDOMAIN));
  assert.deepEqual(dbSpecs, ['./connection.js'], 'db 子域只 import ./connection.js');
});

test('私有目录归属：新域 importer 仅根门面，db 子域 importer 仅 src/db.js', () => {
  const sources = [...listJsFiles(path.join(ROOT, 'src')), path.join(ROOT, 'server.js')];
  const importersOf = (privateDir) => {
    const found = new Set();
    for (const file of sources) {
      for (const spec of importSpecifiers(read(file))) {
        if (!spec.startsWith('.')) continue;
        const target = path.resolve(path.dirname(file), spec);
        if (target === privateDir || target.startsWith(`${privateDir}${path.sep}`)) {
          const inside = file === privateDir || file.startsWith(`${privateDir}${path.sep}`);
          if (!inside) found.add(path.relative(ROOT, file));
        }
      }
    }
    return [...found].sort();
  };
  assert.deepEqual(importersOf(DOMAIN_DIR), ['src/aggregate-versions.js']);
  assert.deepEqual(importersOf(path.join(ROOT, 'src/db')), ['src/db.js']);
});

test('PRIVATE_DIRS 含新域条目（owner 根门面）且 src/db/ owner 不变', () => {
  const entry = PRIVATE_DIRS.find((item) => item.dir === 'src/modules/aggregate-versions/');
  assert.deepEqual(entry, {
    dir: 'src/modules/aggregate-versions/',
    owner: 'src/aggregate-versions.js',
  });
  // S6-6 实测 52→53；S6-6b-1 53→60；S6-6b-2 60→64；S6-6b-3 新增 5 个目录后 64→69（后续批次同步更新本断言）。
  assert.equal(PRIVATE_DIRS.length, 65);
  assert.equal(PRIVATE_DIRS.find((item) => item.dir === 'src/db/')?.owner, 'src/db.js');
  assert.equal(
    privateDirViolation('src/aggregate-versions.js', 'src/modules/aggregate-versions/shared.js'),
    null,
  );
  assert.notEqual(
    privateDirViolation(
      'src/modules/aggregates/crud.js',
      'src/modules/aggregate-versions/shared.js',
    ),
    null,
  );
});

test('src/db.js 仅做 re-export；包装函数与模块级启动调用在 src/db/bootstrap.js', () => {
  const source = read(path.join(ROOT, 'src/db.js'));
  assert.match(source, /from '\.\/db\/aggregate-versions\.js';/);
  assert.match(source, /from '\.\/db\/bootstrap\.js';/);
  assert.doesNotMatch(source, /function migrateAiModelTypes\(/);
  assert.doesNotMatch(source, /runMigrations\(DB_BOOT_DEPS\)/);
  const bootstrap = read(path.join(ROOT, 'src/db/bootstrap.js'));
  assert.match(bootstrap, /function migrateAiModelTypes\(/);
  assert.match(bootstrap, /runMigrations\(DB_BOOT_DEPS\)/);
  assert.ok(
    bootstrap.indexOf('runMigrations(DB_BOOT_DEPS)') >
      bootstrap.indexOf('function migrateAiModelTypes('),
    '模块级启动调用应在包装函数之后',
  );
});

test('12 导出名称/typeof/arity 与常量值与 base 一致，导入无版本写入', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-av-'));
  const previousDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dir;
  try {
    const mod = await import('../src/aggregate-versions.js');
    const { db } = await import('../src/db.js');
    try {
      assert.deepEqual(Object.keys(mod).sort(), Object.keys(EXPECTED_EXPORTS).sort());
      for (const [name, expected] of Object.entries(EXPECTED_EXPORTS)) {
        assert.equal(typeof mod[name], expected.type, `${name} typeof`);
        if (expected.type === 'function') {
          assert.equal(mod[name].length, expected.length, `${name} arity`);
        }
      }
      assert.deepEqual(mod.AGGREGATE_VERSION_SOURCES, ['manual', 'restore']);
      assert.deepEqual(mod.AGGREGATE_VERSION_SOURCE_LABELS, { manual: '保存', restore: '恢复' });
      assert.equal(
        mod.AGGREGATE_VERSION_NOTE,
        '版本只保存整包配置快照，不含访问密钥；恢复后会按当前成员重新生成。',
      );
      const row = db.prepare('SELECT COUNT(*) AS count FROM aggregate_versions').get();
      assert.equal(Number(row.count), 0, '导入根门面不得写入版本');
    } finally {
      db.close();
    }
  } finally {
    if (previousDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previousDataDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
