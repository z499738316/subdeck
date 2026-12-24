import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import * as sqlite from 'node:sqlite';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as espree from 'espree';
import { parser as typescriptParser } from 'typescript-eslint';
import { dirTs, dirTopTs } from './helpers/structure-baseline.ts';

/*
 * Node 26 `node:sqlite` 语义回归（22.20 → 26.13 差异）。
 *
 * 本项目只支持 Node 26.13+，因此这里直接断言 26 的行为：
 * - 类名为 Database / Statement，运行代码不再引用废弃别名；
 * - undefined 绑定写 NULL、boolean 绑定写 1/0；
 * - 空 SQL prepare、关闭后使用语句、未知命名参数抛 ERR_INVALID_*；
 * - 备份仍走 `VACUUM INTO ?` + `PRAGMA integrity_check`。
 *
 * 静态审计覆盖 src/server/scripts/tools/test：sqlite 调用点不得显式传
 * undefined/void、不得使用可选链结果、不得传布尔字面量，避免 22 → 26
 * “原来抛错、现在静默写 NULL”的隐患。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_DIRS = ['src', 'scripts', 'tools', 'test'];
const SCAN_FILES = ['server.ts'];
const SQLITE_METHODS = new Set(['run', 'get', 'all', 'iterate']);
const LEGACY_DATABASE = ['Database', 'Sync'].join('');
const LEGACY_STATEMENT = ['Statement', 'Sync'].join('');

const sqliteModule: { Database: unknown; Statement?: unknown } = sqlite;
const Statement = sqliteModule.Statement;

type AstNode = {
  type: string;
  start: number;
  callee?: AstNode;
  computed?: boolean;
  property?: AstNode;
  object?: AstNode;
  init?: AstNode;
  id?: AstNode;
  name?: string;
  value?: unknown;
  operator?: string;
  arguments?: AstNode[];
};

type CodedError = { code?: string; errcode?: number };

type SqlStatement = {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Array<Record<string, unknown>>;
  iterate(...params: unknown[]): Iterable<Record<string, unknown>>;
  close?: () => void;
};

type ScriptParser = {
  parseForESLint(
    code: string,
    options: { ecmaVersion: string; sourceType: string; range: boolean; loc: boolean },
  ): { ast: unknown };
};

function collectSourceFiles(): string[] {
  const files = [...SCAN_FILES];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(rel);
      else if (/\.(m?js|ts)$/.test(entry.name) && rel !== 'test/node26-sqlite-semantics.test.ts') {
        files.push(rel);
      }
    }
  };
  for (const dir of SCAN_DIRS) walk(dir);
  return files;
}

function parse(rel: string): { source: string; ast: unknown } {
  const source = fs.readFileSync(path.join(root, rel), 'utf8');
  if (rel.endsWith('.ts')) {
    return {
      source,
      ast: (typescriptParser as ScriptParser).parseForESLint(source, {
        ecmaVersion: 'latest',
        sourceType: 'module',
        range: true,
        loc: true,
      }).ast,
    };
  }
  return { source, ast: espree.parse(source, { ecmaVersion: 'latest', sourceType: 'module' }) };
}

function walkAst(node: unknown, visit: (node: AstNode) => void): void {
  if (!node || typeof (node as AstNode).type !== 'string') return;
  visit(node as AstNode);
  for (const [key, value] of Object.entries<unknown>(node as AstNode)) {
    if (['loc', 'range', 'start', 'end'].includes(key)) continue;
    if (Array.isArray(value)) {
      for (const child of value) walkAst(child, visit);
    } else if (value && typeof (value as AstNode).type === 'string') {
      walkAst(value, visit);
    }
  }
}

function isPrepareCall(node: AstNode | null | undefined): boolean {
  if (!node || node.type !== 'CallExpression') return false;
  const callee = node.callee;
  if (!callee || callee.type !== 'MemberExpression' || callee.computed) return false;
  return callee.property?.name === 'prepare';
}

function lineOf(source: string, node: AstNode): number {
  return source.slice(0, node.start).split('\n').length;
}

test('运行代码与测试只使用 Database / Statement，不残留旧类名', () => {
  assert.equal(typeof Database, 'function');
  assert.equal(typeof Statement, 'function');
  for (const rel of collectSourceFiles()) {
    const source = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.ok(!source.includes(LEGACY_DATABASE), `${rel} 仍引用 ${LEGACY_DATABASE}`);
    assert.ok(!source.includes(LEGACY_STATEMENT), `${rel} 仍引用 ${LEGACY_STATEMENT}`);
  }
});

test('sqlite 调用点不显式传 undefined/void/可选链/布尔字面量', () => {
  const offenders: string[] = [];
  for (const rel of collectSourceFiles()) {
    const { source, ast } = parse(rel);
    const statements = new Set();
    walkAst(ast, (node) => {
      if (node.type !== 'VariableDeclarator') return;
      const id = node.id;
      if (!id || id.type !== 'Identifier' || !isPrepareCall(node.init)) return;
      statements.add(id.name);
    });
    walkAst(ast, (node) => {
      if (node.type !== 'CallExpression') return;
      const callee = node.callee;
      if (!callee || callee.type !== 'MemberExpression' || callee.computed) return;
      const method = callee.property?.name;
      if (!method || !SQLITE_METHODS.has(method)) return;
      const target = callee.object;
      if (!target) return;
      const fromPrepare = isPrepareCall(target);
      const fromVariable = target.type === 'Identifier' && statements.has(target.name);
      if (!fromPrepare && !fromVariable) return;
      const args = node.arguments;
      if (!args) return;
      for (const arg of args) {
        const risky =
          (arg.type === 'Identifier' && arg.name === 'undefined') ||
          (arg.type === 'UnaryExpression' && arg.operator === 'void') ||
          arg.type === 'ChainExpression' ||
          (arg.type === 'Literal' && typeof arg.value === 'boolean');
        if (risky) offenders.push(`${rel}:${lineOf(source, node)} .${method}(${arg.type})`);
      }
    });
  }
  assert.deepEqual(offenders, []);
});

test('批次 4a/4b/4c/5a/5b/5c/5d/5e/5f/5g/5h/6a/6b/6c/6d/6e/10b/10c/10d/10e/10f/10g/10h：auth 10 + settings 9 + audit-detail 6 + logs 13 + profile 14 + holidays 14 + b4 20 + b3b 123 + b3c 51 + b5a 10 + b5b/mcp 递归 47 + b6a 递归 23 + ai-gateway 62 + ai-assistant 8 + ai-tools 42 + backup 18 + tvbox 17 + vm-metrics 9 个 .ts 进入 sqlite 语义扫描集合', () => {
  const scanned = new Set(collectSourceFiles());
  for (const [dir, expected] of [
    ['auth', dirTs('src/modules/auth')],
    ['settings', dirTs('src/modules/settings')],
    ['audit-detail', dirTs('src/modules/audit-detail')],
    ['logs', dirTs('src/modules/logs')],
    ['profile', dirTs('src/modules/profile')],
    ['holidays', dirTs('src/modules/holidays')],
    ['b4', dirTs('src/modules/b4')],
    ['b3b', dirTs('src/modules/b3b')],
    ['b3c', dirTs('src/modules/b3c')],
    ['b5a', dirTs('src/modules/b5a')],
    ['b5b/mcp', dirTs('src/modules/b5b/mcp')],
    ['b6a', dirTs('src/modules/b6a')],
    ['ai-gateway', dirTs('src/modules/ai-gateway')],
    ['ai-assistant', dirTs('src/modules/ai-assistant')],
    ['ai-tools', dirTs('src/modules/ai-tools')],
    ['backup', dirTs('src/modules/backup')],
    ['tvbox', dirTs('src/modules/tvbox')],
    ['vm-metrics', dirTs('src/modules/vm-metrics')],
    ['monitor-services', dirTs('src/modules/monitor-services')],
    ['legado', dirTs('src/modules/legado')],
    ['notifications', dirTs('src/modules/notifications')],
    ['monitor-hosts', dirTs('src/modules/monitor-hosts')],
    ['rule-formats', dirTs('src/modules/rule-formats')],
    ['proxy', dirTs('src/modules/proxy')],
    ['plugin-host', dirTs('src/modules/plugin-host')],
  ] as Array<[string, number]>) {
    const files = fs
      .readdirSync(path.join(root, 'src/modules', dir), { recursive: true })
      .map((entry) => String(entry).split(path.sep).join('/'))
      .filter((rel) => rel.endsWith('.ts') && !path.basename(rel).startsWith('__probe'))
      .sort();
    assert.equal(files.length, expected, `src/modules/${dir} 必须 ${expected} 个 .ts`);
    for (const rel of files) {
      const fullRel = path.join('src', 'modules', dir, rel).split(path.sep).join('/');
      assert.ok(scanned.has(fullRel), `${fullRel} 必须进入 sqlite 语义扫描集合`);
    }
  }
  assertSqliteHttpFamiliesScanned(scanned);
  assertInfraCompositionEntryScanned(scanned);
});

test('构造默认值与读取类型：外键开启、返回对象、BLOB 为 Uint8Array', () => {
  const db = new Database(':memory:');
  try {
    assert.equal(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys, 1);
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, value)');
    const insert: SqlStatement = db.prepare('INSERT INTO t (value) VALUES (?)');
    insert.run(null);
    insert.run(42);
    insert.run(123n);
    insert.run('text');
    insert.run(new Uint8Array([1, 2, 3]));
    insert.run(new Uint8Array([4, 5]).buffer);
    insert.run(new DataView(new Uint8Array([6, 7]).buffer));
    const rows = db.prepare('SELECT id, value FROM t ORDER BY id').all();
    assert.deepEqual(
      rows.map((row) => row.value),
      [
        null,
        42,
        123,
        'text',
        new Uint8Array([1, 2, 3]),
        new Uint8Array([4, 5]),
        new Uint8Array([6, 7]),
      ],
    );
    assert.equal(Array.isArray(rows[0]), false, 'returnArrays 默认关闭');
  } finally {
    db.close();
  }
});

test('undefined 与 boolean 绑定：写 NULL / 1、0，不再抛错', () => {
  const db = new Database(':memory:');
  try {
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, flag, note)');
    const insert: SqlStatement = db.prepare('INSERT INTO t (flag, note) VALUES (?, ?)');
    insert.run(undefined, undefined);
    insert.run(true, false);
    const rows = db.prepare('SELECT flag, note FROM t ORDER BY id').all();
    assert.deepEqual({ ...rows[0] }, { flag: null, note: null });
    assert.deepEqual({ ...rows[1] }, { flag: 1, note: 0 });
    assert.equal(typeof rows[1].flag, 'number');
  } finally {
    db.close();
  }
});

test('命名参数：$、:、@ 与 bare key 可用，未知参数抛 ERR_INVALID_STATE', () => {
  const db = new Database(':memory:');
  try {
    assert.equal(db.prepare('SELECT :value AS v').get({ value: 7 })?.v, 7);
    assert.equal(db.prepare('SELECT @value AS v').get({ value: 8 })?.v, 8);
    assert.equal(db.prepare('SELECT $value AS v').get({ value: 9 })?.v, 9);
    assert.equal(db.prepare('SELECT :value + :value AS v').get({ value: 5 })?.v, 10);
    assert.throws(
      () => db.prepare('SELECT :value AS v').get({ value: 1, extra: 2 }),
      (error: CodedError) => error.code === 'ERR_INVALID_STATE',
    );
    const lenient = new Database(':memory:', { allowUnknownNamedParameters: true });
    try {
      assert.equal(lenient.prepare('SELECT :value AS v').get({ value: 1, extra: 2 })?.v, 1);
    } finally {
      lenient.close();
    }
  } finally {
    db.close();
  }
});

test('返回值形态：run/get/all/iterate 与 lastInsertRowid', () => {
  const db = new Database(':memory:');
  try {
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, value TEXT)');
    const result = db.prepare('INSERT INTO t (value) VALUES (?)').run('a');
    assert.deepEqual(result, { changes: 1, lastInsertRowid: 1 });
    assert.equal(typeof result.lastInsertRowid, 'number');
    assert.equal(db.prepare('SELECT * FROM t WHERE id = ?').get(99), undefined);
    assert.deepEqual(db.prepare('SELECT * FROM t WHERE id = ?').all(99), []);
    const seen = [];
    for (const row of db.prepare('SELECT value FROM t').iterate()) seen.push(row.value);
    assert.deepEqual(seen, ['a']);
  } finally {
    db.close();
  }
});

test('读取范围：默认 number，超安全整数抛 ERR_OUT_OF_RANGE，readBigInts 返回 BigInt', () => {
  const db = new Database(':memory:');
  try {
    assert.equal(db.prepare('SELECT 1 AS n, 1.5 AS r').get()?.n, 1);
    assert.equal(db.prepare('SELECT 1 AS n, 1.5 AS r').get()?.r, 1.5);
    assert.throws(
      () => db.prepare('SELECT 9223372036854775807 AS n').get(),
      (error: CodedError) => error.code === 'ERR_OUT_OF_RANGE',
    );
  } finally {
    db.close();
  }
  const big = new Database(':memory:', { readBigInts: true });
  try {
    assert.equal(big.prepare('SELECT 1 AS n').get()?.n, 1n);
  } finally {
    big.close();
  }
});

test('事务：BEGIN IMMEDIATE / ROLLBACK / isTransaction 与异常回滚', () => {
  const db = new Database(':memory:');
  try {
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, value TEXT)');
    db.exec('BEGIN IMMEDIATE');
    assert.equal(db.isTransaction, true);
    db.prepare('INSERT INTO t (value) VALUES (?)').run('pending');
    db.exec('ROLLBACK');
    assert.equal(db.isTransaction, false);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM t').get()?.count, 0);
    assert.throws(() => {
      db.exec('BEGIN IMMEDIATE');
      db.prepare('INSERT INTO t (value) VALUES (?)').run('rollback');
      throw new Error('boom');
    }, /boom/);
    db.exec('ROLLBACK');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM t').get()?.count, 0);
  } finally {
    db.close();
  }
});

test('空 SQL、关闭语义与错误码：按 Node 26 行为直接断言', () => {
  const db = new Database(':memory:');
  assert.throws(
    () => db.prepare('   '),
    (error: CodedError) => error.code === 'ERR_INVALID_ARG_VALUE',
  );
  const statement: SqlStatement = db.prepare('SELECT 1 AS n');
  assert.equal(statement.get()?.n, 1);
  const closeStatement = statement.close;
  assert.ok(closeStatement, 'Statement 关停方法必须存在');
  closeStatement.call(statement);
  assert.throws(
    () => closeStatement.call(statement),
    (error: CodedError) => error.code === 'ERR_INVALID_STATE',
  );
  assert.throws(
    () => statement.get(),
    (error: CodedError) => error.code === 'ERR_INVALID_STATE',
  );
  db.function('close_during_exec', () => {
    db.close();
    return 1;
  });
  assert.throws(
    () => db.prepare('SELECT close_during_exec() AS v').get(),
    (error: CodedError) => error.code === 'ERR_INVALID_STATE',
  );
  db.close();
  assert.throws(
    () => db.close(),
    (error: CodedError) => error.code === 'ERR_INVALID_STATE',
  );
  assert.throws(
    () => db.prepare('SELECT 1'),
    (error: CodedError) => error.code === 'ERR_INVALID_STATE',
  );
});

test('备份路径：VACUUM INTO 参数绑定 + integrity_check + 只读打开', (t: TestContext) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-node26-sqlite-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, 'source.db');
  const backupPath = path.join(dir, 'backup.db');
  const db = new Database(dbPath);
  try {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, value TEXT)');
    db.prepare('INSERT INTO t (value) VALUES (?)').run('snapshot');
    db.exec('PRAGMA wal_checkpoint(FULL)');
    db.prepare('VACUUM INTO ?').run(backupPath);
  } finally {
    db.close();
  }
  const copy = new Database(backupPath, { readOnly: true });
  try {
    assert.equal(copy.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
    assert.equal(copy.prepare('SELECT value FROM t WHERE id = 1').get()?.value, 'snapshot');
  } finally {
    copy.close();
  }
});

test('默认 timeout=0 写锁竞争立即失败，timeout 选项按毫秒等待', (t: TestContext) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-node26-timeout-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, 'locked.db');
  const holder = new Database(dbPath);
  t.after(() => holder.close());
  holder.exec('CREATE TABLE t (value INTEGER)');
  holder.exec('BEGIN IMMEDIATE');

  const immediate = new Database(dbPath);
  try {
    const startedAt = Date.now();
    assert.throws(
      () => immediate.prepare('INSERT INTO t (value) VALUES (?)').run(1),
      (error: CodedError) => error.code === 'ERR_SQLITE_ERROR' && error.errcode === 5,
    );
    assert.ok(Date.now() - startedAt < 100, '默认 timeout=0 不应等待锁');
  } finally {
    immediate.close();
  }

  const waiting = new Database(dbPath, { timeout: 150 });
  try {
    const startedAt = Date.now();
    assert.throws(
      () => waiting.prepare('INSERT INTO t (value) VALUES (?)').run(1),
      (error: CodedError) => error.code === 'ERR_SQLITE_ERROR' && error.errcode === 5,
    );
    assert.ok(Date.now() - startedAt >= 120, 'timeout=150 应至少等待约 120ms');
  } finally {
    waiting.close();
  }
});

// contracts 50 + routes 42 + fastify 顶层 22 进入 sqlite 语义扫描集合（批次 7a/7b/7c/7d/7e）。
function assertInfraCompositionEntryScanned(scanned: Set<string>) {
  // 批次 7f：infra 11 + composition 8 + entry 1 进入 sqlite 语义扫描集合。
  for (const [dir, expected] of [
    ['src/infra', dirTs('src/infra')],
    ['src/composition', dirTs('src/composition')],
    ['src/entry', dirTs('src/entry')],
  ] as Array<[string, number]>) {
    const files = fs
      .readdirSync(path.join(root, dir))
      .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
      .sort();
    assert.equal(files.length, expected, `${dir} 必须 ${expected} 个 .ts（批次 7f）`);
    for (const name of files) {
      assert.ok(scanned.has(`${dir}/${name}`), `${dir}/${name} 必须进入 sqlite 语义扫描集合`);
    }
  }
}

function assertSqliteHttpFamiliesScanned(scanned: Set<string>) {
  const contractsTs = fs
    .readdirSync(path.join(root, 'src/http/fastify/contracts'))
    .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
    .sort();
  assert.equal(
    contractsTs.length,
    dirTs('src/http/fastify/contracts'),
    'contracts 必须恰为 54 个 .ts（含 L2 5 个）',
  );
  for (const name of contractsTs) {
    const rel = `src/http/fastify/contracts/${name}`;
    assert.ok(scanned.has(rel), `${rel} 必须进入 sqlite 语义扫描集合`);
  }
  const routesTs = fs
    .readdirSync(path.join(root, 'src/http/fastify/routes'))
    .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
    .sort();
  assert.equal(
    routesTs.length,
    dirTs('src/http/fastify/routes'),
    'routes 必须恰为 46 个 .ts（含 L2 4 个）',
  );
  for (const name of routesTs) {
    const rel = `src/http/fastify/routes/${name}`;
    assert.ok(scanned.has(rel), `${rel} 必须进入 sqlite 语义扫描集合`);
  }
  const fastifyTopTs = fs
    .readdirSync(path.join(root, 'src/http/fastify'), { withFileTypes: true })
    .filter(
      (entry) => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.startsWith('__probe'),
    )
    .map((entry) => entry.name)
    .sort();
  assert.equal(
    fastifyTopTs.length,
    dirTopTs('src/http/fastify'),
    'fastify 顶层必须恰为 22 个 .ts（批次 7e 收口）',
  );
  for (const name of fastifyTopTs) {
    const rel = `src/http/fastify/${name}`;
    assert.ok(scanned.has(rel), `${rel} 必须进入 sqlite 语义扫描集合`);
  }
}
