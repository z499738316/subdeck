import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Database } from 'node:sqlite';
import {
  aggregateRoutes,
  buildStartupEnv,
  bundleStats,
  collectDbBaseline,
  cutoffIso,
  openReadOnlyDb,
  parseArgs,
  parseStartupTrace,
  percentile,
  routeTemplate,
  staticImportClosure,
  staticSpecifiers,
  summarize,
} from '../scripts/perf-baseline.mjs';

/*
 * S6-Opt-2 基线脚本纯函数 / 夹具单测：不联网、不启动常驻服务、不写仓库 data/。
 * db 用例在系统临时目录建合成库，并在输出中断言 sentinel IP / UA / slug / target / detail 不出现。
 */
const SENTINEL_IP = '203.0.113.9';
const SENTINEL_UA = 'SENTINEL-UA/1.0';
const SENTINEL_SLUG = 'sentinel-slug-0123456789abcdef';
const SENTINEL_TARGET = 'sentinel-target-name';
const SENTINEL_DETAIL = '{"secret":"sentinel-detail"}';
const SENSITIVE_ENV = {
  HOST: '0.0.0.0',
  PORT: '8787',
  DATA_DIR: '/tmp/real-data',
  PROXY_SOCKET: '/run/subdeck.sock',
  PROXY_SECRET: 'proxy-secret',
  TRUST_PROXY: '1.2.3.4',
  ADMIN_PASSWORD: 'admin-pass',
  ADMIN_USERNAME: 'admin',
  NODE_OPTIONS: '--require ./hook.js',
  FEISHU_APP_SECRET: 'feishu-secret',
  SUB_DECK_HOLIDAY_SCHEDULER: '1',
  PATH: '/usr/bin:/bin',
};

function withTempDir(prefix, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

const ACCESS_LOGS_DDL = `
  CREATE TABLE access_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    kind TEXT NOT NULL,
    target_type TEXT NOT NULL DEFAULT '',
    target_id INTEGER,
    target_name TEXT NOT NULL DEFAULT '',
    slug TEXT NOT NULL DEFAULT '',
    variant TEXT NOT NULL DEFAULT '',
    method TEXT NOT NULL DEFAULT '',
    path TEXT NOT NULL DEFAULT '',
    status INTEGER NOT NULL DEFAULT 0,
    bytes INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    ip TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '{}',
    model TEXT NOT NULL DEFAULT '',
    upstream_model TEXT NOT NULL DEFAULT '',
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    is_stream INTEGER NOT NULL DEFAULT 0,
    first_byte_ms INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX idx_access_logs_created ON access_logs(created_at DESC, id DESC);
  CREATE INDEX idx_access_logs_kind_created ON access_logs(kind, created_at DESC, id DESC);
  CREATE INDEX idx_access_logs_target_created ON access_logs(target_type, target_id, created_at DESC, id DESC);
  CREATE INDEX idx_access_logs_kind_model ON access_logs(kind, model);
`;

// S6-Opt-3 迁移前的旧索引定义（负向自证：旧库仍会出现 ORDER BY 临时 B 树）。
const LEGACY_ACCESS_LOGS_DDL = ACCESS_LOGS_DDL.replace(
  'CREATE INDEX idx_access_logs_created ON access_logs(created_at DESC, id DESC);',
  'CREATE INDEX idx_access_logs_created ON access_logs(created_at DESC);',
)
  .replace(
    'CREATE INDEX idx_access_logs_kind_created ON access_logs(kind, created_at DESC, id DESC);',
    'CREATE INDEX idx_access_logs_kind_created ON access_logs(kind, created_at DESC);',
  )
  .replace(
    'CREATE INDEX idx_access_logs_target_created ON access_logs(target_type, target_id, created_at DESC, id DESC);',
    'CREATE INDEX idx_access_logs_target_created ON access_logs(target_type, target_id, created_at DESC);',
  );

function insertRows(db, sql, rows) {
  const statement = db.prepare(sql);
  for (const row of rows) statement.run(...row);
}

const INSERT_SQL = `INSERT INTO access_logs
  (created_at, kind, target_name, slug, method, path, status, duration_ms,
   model, is_stream, first_byte_ms, ip, user_agent, detail)
 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

// AI 行：[created_at, kind, target_name, slug, method, path, status, duration_ms, model, is_stream, first_byte_ms]
function aiRows() {
  const rows = [];
  for (let index = 0; index < 12; index += 1) {
    rows.push([
      '2026-11-20T10:00:00.000Z',
      'ai',
      SENTINEL_TARGET,
      SENTINEL_SLUG,
      'POST',
      `/cc/${SENTINEL_SLUG}/v1/messages`,
      index === 0 ? 500 : 200,
      20 + index,
      index % 2 === 0 ? 'model-a' : 'model-b',
      index % 2,
      index === 11 ? 0 : 100 + index,
    ]);
  }
  return rows;
}

// 非 AI 行：[created_at, kind, target_name, slug, method, path, status, duration_ms]
function routeRows() {
  const rows = [];
  for (let index = 0; index < 12; index += 1) {
    rows.push([
      '2026-11-21T10:00:00.000Z',
      'subscription',
      SENTINEL_TARGET,
      SENTINEL_SLUG,
      'GET',
      `/sub/${SENTINEL_SLUG}.yaml`,
      index === 0 ? 404 : 200,
      100 + index * 10,
    ]);
  }
  for (let index = 0; index < 9; index += 1) {
    rows.push([
      '2026-11-21T11:00:00.000Z',
      'tvbox',
      SENTINEL_TARGET,
      SENTINEL_SLUG,
      'GET',
      `/tvbox/${SENTINEL_SLUG}.json`,
      200,
      10 + index,
    ]);
  }
  for (let index = 0; index < 10; index += 1) {
    rows.push([
      '2026-11-21T12:00:00.000Z',
      'raw',
      SENTINEL_TARGET,
      SENTINEL_SLUG,
      'GET',
      `/unknown/${SENTINEL_SLUG}`,
      200,
      5,
    ]);
  }
  return rows;
}

function sensitiveTail() {
  return [SENTINEL_IP, SENTINEL_UA, SENTINEL_DETAIL];
}

function createSyntheticDb(dir, ddl = ACCESS_LOGS_DDL) {
  const dbPath = path.join(dir, 'subdeck.db');
  const db = new Database(dbPath);
  db.exec(ddl);
  const rows = [
    ...aiRows().map((row) => [...row, ...sensitiveTail()]),
    ...routeRows().map((row) => [...row, '', 0, 0, ...sensitiveTail()]),
  ];
  insertRows(db, INSERT_SQL, rows);
  db.close();
  return dbPath;
}

test('percentile 与 summarize 使用 nearest-rank 口径', () => {
  const sorted = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  assert.equal(percentile(sorted, 50), 5);
  assert.equal(percentile(sorted, 95), 10);
  assert.equal(percentile(sorted, 99), 10);
  assert.equal(percentile([], 50), null);
  assert.deepEqual(summarize([]), {
    samples: 0,
    p50: null,
    p95: null,
    p99: null,
    max: null,
    avg: null,
  });
  assert.deepEqual(summarize([10, 20, 30]), {
    samples: 3,
    p50: 20,
    p95: 30,
    p99: 30,
    max: 30,
    avg: 20,
  });
});

test('routeTemplate 覆盖已知公开路径、query、尾斜杠与未知长段', () => {
  const cases = [
    ['/status/abc', '/status/:slug'],
    ['/profile/abc.yaml', '/profile/:slug.yaml'],
    ['/sub/abc', '/sub/:slug'],
    // 旧 .yaml 行（历史日志）按新口径归 /sub/:slug，不再保留 /sub/:slug.yaml 模板。
    ['/sub/abc.yaml', '/sub/:slug'],
    ['/sub/abc.yml', '/sub/:slug'],
    ['/rules/proxy/abc.list', '/rules/proxy/:slug.<fmt>'],
    ['/rules/proxy/abc.sing-box.json', '/rules/proxy/:slug.<fmt>'],
    ['/rules/proxy/abc.adguard.txt', '/rules/proxy/:slug.<fmt>'],
    ['/rules/replacerule/abc.json', '/rules/replacerule/:slug.json'],
    ['/rules/tocrule/abc.json', '/rules/tocrule/:slug.json'],
    ['/tvbox/abc.json', '/tvbox/:slug.json'],
    ['/booksource/abc.json', '/booksource/:slug.json'],
    ['/opml/abc.xml', '/opml/:slug.xml'],
    ['/raw/abc.txt', '/raw/:slug.txt'],
    ['/cc/abc', '/cc/:slug'],
    ['/cc/abc/v1/messages', '/cc/:slug/v1/messages'],
    ['/v1/videos/sdv1.abc.def', '/v1/videos/:signed'],
    ['/v1/videos/[signed]/content', '/v1/videos/:signed'],
    ['/mcp/s/abc', '/mcp/:scope/:slug'],
    ['/sub/abc?token=secret', '/sub/:slug'],
    ['/sub/abc///', '/sub/:slug'],
    ['/', '/'],
    ['/unknown/short-segment', '/unknown/short-segment'],
    [`/unknown/${SENTINEL_SLUG}`, '/unknown/:id'],
    ['/sub/ab\u0000cd', '/sub/:slug'],
    ['/unknown/ab\u0000cd', '/unknown/abcd'],
  ];
  for (const [input, expected] of cases) assert.equal(routeTemplate(input), expected, input);
});

test('aggregateRoutes 先模板化再聚合、n>=10 过滤、错误计数并按 p95 降序', () => {
  const rows = [
    ...Array.from({ length: 12 }, (_, index) => ({
      kind: 'subscription',
      method: 'GET',
      path: `/sub/${SENTINEL_SLUG}.yaml`,
      status: index === 0 ? 500 : 200,
      duration_ms: 100 + index * 10,
    })),
    { kind: 'tvbox', method: 'GET', path: '/tvbox/small.json', status: 200, duration_ms: 5 },
  ];
  const result = aggregateRoutes(rows);
  assert.equal(result.filtered, 1);
  assert.equal(result.top.length, 1);
  const [route] = result.top;
  assert.equal(route.route, '/sub/:slug');
  assert.equal(route.count, 12);
  assert.equal(route.errors, 1);
  assert.equal(route.max, 210);
  assert.equal(route.samples, 12);
  assert.ok(!JSON.stringify(result).includes(SENTINEL_SLUG));
});

test('buildStartupEnv 只保留安全变量并显式绑定回环与临时目录', () => {
  const env = buildStartupEnv(SENSITIVE_ENV, { port: 23456, dataDir: '/tmp/perf-data' });
  for (const key of [
    'PROXY_SOCKET',
    'PROXY_SECRET',
    'TRUST_PROXY',
    'ADMIN_PASSWORD',
    'ADMIN_USERNAME',
    'NODE_OPTIONS',
    'FEISHU_APP_SECRET',
  ]) {
    assert.equal(env[key], undefined, `${key} 必须被清理`);
  }
  assert.equal(env.HOST, '127.0.0.1');
  assert.equal(env.PORT, '23456');
  assert.equal(env.DATA_DIR, '/tmp/perf-data');
  assert.equal(env.SUB_DECK_HOLIDAY_SCHEDULER, '0');
  assert.equal(env.PATH, '/usr/bin:/bin');
});

test('parseArgs 解析四模式、默认值与 DB_PATH/DATA_DIR 回退', () => {
  assert.deepEqual(parseArgs(['startup'], {}), {
    mode: 'startup',
    runs: 5,
    dir: 'public/assets',
    entry: 'resources-page-*.js',
    dbPath: '',
    days: 30,
    trace: false,
  });
  assert.equal(parseArgs(['startup', '--runs', '3'], {}).runs, 3);
  assert.equal(parseArgs(['startup', '--runs', '3', '--trace'], {}).trace, true);
  assert.equal(parseArgs(['bundle'], {}).dir, 'public/assets');
  assert.equal(parseArgs(['bundle', '--dir', '/tmp/assets'], {}).dir, '/tmp/assets');
  assert.equal(
    parseArgs(['closure', '--dir', '/tmp/assets', '--entry', 'logs-page-*.js'], {}).entry,
    'logs-page-*.js',
  );
  assert.equal(parseArgs(['db', '--db', '/tmp/x.db', '--days', '7'], {}).days, 7);
  assert.equal(parseArgs(['db', '--db', '/tmp/x.db'], {}).dbPath, path.resolve('/tmp/x.db'));
  assert.equal(parseArgs(['db'], { DB_PATH: '/tmp/env.db' }).dbPath, path.resolve('/tmp/env.db'));
  assert.equal(
    parseArgs(['db'], { DATA_DIR: '/tmp/data' }).dbPath,
    path.resolve('/tmp/data/subdeck.db'),
  );
  assert.equal(parseArgs(['db'], {}).dbPath, '/data/subdeck.db');
  const bad = [
    ['startup', '--runs', '0'],
    ['startup', '--runs', '21'],
    ['startup', '--runs', 'abc'],
    ['db', '--days', '0'],
    ['db', '--days', '366'],
    ['startup', '--wat'],
    ['startup', '--runs'],
    ['bundle', '--trace'],
    ['nope'],
  ];
  for (const argv of bad) assert.throws(() => parseArgs(argv, {}), /用法：/);
});

test('parseStartupTrace 只解析固定格式的阶段行', () => {
  const output = [
    '  Sub-Deck v2.5.12 已启动',
    '[startup-trace] ensureAdminPassword 12.34ms',
    '[startup-trace] listen 0.5ms',
    '[startup-trace] bad-name 1ms',
    '[startup-trace] total 88ms',
    '[startup-trace] ensureMcpProfiles not-a-numberms',
  ].join('\n');
  assert.deepEqual(parseStartupTrace(output), {
    ensureAdminPassword: 12.34,
    listen: 0.5,
    total: 88,
  });
  assert.deepEqual(parseStartupTrace(''), {});
});

test('staticSpecifiers 只取静态 import/export-from，跳过动态 import()', () => {
  const source =
    'import{a}from"./chunk-a.js";export{b}from"./chunk-b.js";import"./chunk-c.js";' +
    'const lazy=()=>import("./chart-panel-dyn.js");import("./lang-json-dyn.js");' +
    'const text="from \\"./not-an-import.js\\"";';
  assert.deepEqual(staticSpecifiers(source).sort(), [
    './chunk-a.js',
    './chunk-b.js',
    './chunk-c.js',
  ]);
});

function writeClosureFixture(dir) {
  fs.writeFileSync(
    path.join(dir, 'resources-page-abc.js'),
    'import{a}from"./chunk-a.js";export{b}from"./chunk-b.js";import("./chart-panel-dyn.js");',
  );
  fs.writeFileSync(path.join(dir, 'chunk-a.js'), 'import"./chunk-c.js";'.padEnd(80, ' '));
  fs.writeFileSync(path.join(dir, 'chunk-b.js'), 'b'.repeat(120));
  fs.writeFileSync(path.join(dir, 'chunk-c.js'), 'c'.repeat(40));
  fs.writeFileSync(path.join(dir, 'chart-panel-dyn.js'), 'd'.repeat(10_000));
  fs.writeFileSync(path.join(dir, 'unrelated.js'), 'u'.repeat(50));
}

test('staticImportClosure 汇总静态闭包、跳过动态 import 与符号链接', () => {
  withTempDir('subdeck-perf-test-closure-', (dir) => {
    writeClosureFixture(dir);
    const closure = staticImportClosure(dir);
    assert.deepEqual(closure.entries, ['resources-page-abc.js']);
    assert.deepEqual(closure.files.map((file) => file.file).sort(), [
      'chunk-a.js',
      'chunk-b.js',
      'chunk-c.js',
      'resources-page-abc.js',
    ]);
    assert.equal(closure.fileCount, 4);
    assert.equal(
      closure.rawBytes,
      closure.files.reduce((sum, file) => sum + file.raw, 0),
    );
    assert.ok(!JSON.stringify(closure).includes('chart-panel-dyn'));
    assert.throws(
      () => staticImportClosure(dir, { entryPattern: 'missing-*.js' }),
      /closure_entry_missing/,
    );

    const outside = path.join(os.tmpdir(), `subdeck-perf-closure-sentinel-${process.pid}.js`);
    fs.writeFileSync(outside, 'sentinel');
    fs.symlinkSync(outside, path.join(dir, 'link.js'));
    fs.writeFileSync(path.join(dir, 'resources-page-link.js'), 'import"./link.js";');
    try {
      assert.throws(
        () => staticImportClosure(dir, { entryPattern: 'resources-page-link.js' }),
        /closure_symlink/,
      );
    } finally {
      fs.rmSync(outside, { force: true });
    }
  });
});

test('collectDbBaseline 旧索引负向自证：ORDER BY 仍出现临时 B 树', () => {
  withTempDir('subdeck-perf-test-legacy-', (dir) => {
    const dbPath = createSyntheticDb(dir, LEGACY_ACCESS_LOGS_DDL);
    const report = collectDbBaseline(dbPath, { now: Date.parse('2026-11-25T00:00:00.000Z') });
    assert.equal(report.indexes.length, 4);
    assert.ok(
      report.queryPlans.some((plan) =>
        plan.plan.some((line) => line.includes('USE TEMP B-TREE FOR LAST TERM OF ORDER BY')),
      ),
      '旧索引下排序查询必须出现临时 B 树，证明新断言有效',
    );
  });
});

test('bundleStats 统计 js/css、跳过符号链接并给出入口', () => {
  withTempDir('subdeck-perf-test-bundle-', (dir) => {
    fs.writeFileSync(path.join(dir, 'index-abc.js'), 'a'.repeat(300));
    fs.writeFileSync(path.join(dir, 'chunk-vendor.js'), 'b'.repeat(200));
    fs.writeFileSync(path.join(dir, 'index-def.css'), 'c'.repeat(100));
    fs.writeFileSync(path.join(dir, 'logo.png'), 'not counted');
    fs.mkdirSync(path.join(dir, 'nested'));
    fs.writeFileSync(path.join(dir, 'nested', 'hidden.js'), 'nested');
    const outside = path.join(os.tmpdir(), `subdeck-perf-sentinel-${process.pid}.js`);
    fs.writeFileSync(outside, 'sentinel');
    fs.symlinkSync(outside, path.join(dir, 'link.js'));
    try {
      const stats = bundleStats(dir);
      assert.equal(stats.fileCount, 3);
      assert.equal(stats.rawBytes, 600);
      assert.ok(stats.gzipBytes > 0);
      assert.equal(stats.top[0].file, 'index-abc.js');
      assert.deepEqual(stats.entries.map((entry) => entry.file).sort(), [
        'index-abc.js',
        'index-def.css',
      ]);
      const text = JSON.stringify(stats);
      assert.ok(!text.includes('link.js'));
      assert.ok(!text.includes('nested'));
    } finally {
      fs.rmSync(outside, { force: true });
    }
  });
});

test('openReadOnlyDb 只接受普通文件并拒绝符号链接', () => {
  withTempDir('subdeck-perf-test-open-', (dir) => {
    const dbPath = createSyntheticDb(dir);
    const db = openReadOnlyDb(dbPath);
    const row = db.prepare('PRAGMA query_only').get();
    assert.equal(Number(row.query_only), 1);
    db.close();
    const linkPath = path.join(dir, 'link.db');
    fs.symlinkSync(dbPath, linkPath);
    assert.throws(() => openReadOnlyDb(linkPath), /db_symlink/);
    assert.throws(() => openReadOnlyDb(dir), /db_unreadable/);
    assert.throws(() => openReadOnlyDb(path.join(dir, 'missing.db')), /db_unreadable/);
  });
});

test('collectDbBaseline 只读聚合合成库且输出不含 sentinel 敏感值', () => {
  withTempDir('subdeck-perf-test-db-', (dir) => {
    const dbPath = createSyntheticDb(dir);
    const before = sha256File(dbPath);
    const report = collectDbBaseline(dbPath, {
      days: 30,
      now: Date.parse('2026-11-25T00:00:00.000Z'),
    });
    assert.equal(sha256File(dbPath), before, '只读采集前后库文件哈希必须不变');
    assert.equal(report.db.file, 'subdeck.db');
    assert.equal(report.cutoff, cutoffIso(30, Date.parse('2026-11-25T00:00:00.000Z')));
    assert.equal(report.windowRows, 43);
    assert.equal(report.totalRows, 43);
    assert.equal(report.indexes.length, 4);
    assert.ok(report.queryPlans.length >= 5);
    for (const plan of report.queryPlans) assert.ok(plan.plan.length > 0, plan.sql);
    // S6-Opt-3：排序索引带 id DESC 后，ORDER BY created_at DESC, id DESC 不再需要临时 B 树。
    for (const plan of report.queryPlans) {
      assert.ok(
        !plan.plan.some((line) => line.includes('USE TEMP B-TREE')),
        `${plan.sql} 不应出现 TEMP B-TREE：${plan.plan.join(' / ')}`,
      );
    }
    const subRoute = report.routes.top.find((row) => row.route === '/sub/:slug');
    assert.ok(subRoute, 'n>=10 的路由必须进入 TOP');
    assert.equal(subRoute.count, 12);
    assert.equal(subRoute.errors, 1);
    assert.equal(report.routes.filtered, 1, '/tvbox 只有 9 条，应被 n>=10 过滤');
    const routes = report.routes.top.map((row) => row.route);
    assert.ok(routes.includes('/cc/:slug/v1/messages'));
    assert.ok(routes.includes('/unknown/:id'));
    for (let index = 1; index < report.routes.top.length; index += 1) {
      assert.ok(report.routes.top[index - 1].p95 >= report.routes.top[index].p95, '按 p95 降序');
    }
    assert.equal(report.aiFirstByte.totalAiRows, 12);
    assert.equal(report.aiFirstByte.zeroFirstByteRows, 1);
    assert.equal(report.aiFirstByte.overall.samples, 11);
    assert.equal(report.aiFirstByte.stream.samples + report.aiFirstByte.nonStream.samples, 11);
    assert.ok(report.aiFirstByte.modelTop.length >= 1);
    const text = JSON.stringify(report);
    for (const sentinel of [
      SENTINEL_IP,
      SENTINEL_UA,
      SENTINEL_SLUG,
      SENTINEL_TARGET,
      'sentinel-detail',
    ]) {
      assert.ok(!text.includes(sentinel), `输出不得包含 ${sentinel}`);
    }
    assert.ok(!text.includes(dir), '输出不得包含库文件绝对路径');
  });
});

test('collectDbBaseline 在缺少 AI 列时如实标注不可测', () => {
  withTempDir('subdeck-perf-test-nocols-', (dir) => {
    const dbPath = path.join(dir, 'subdeck.db');
    const db = new Database(dbPath);
    db.exec(`CREATE TABLE access_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      kind TEXT NOT NULL,
      method TEXT NOT NULL DEFAULT '',
      path TEXT NOT NULL DEFAULT '',
      status INTEGER NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL DEFAULT 0
    )`);
    db.close();
    const report = collectDbBaseline(dbPath, { now: Date.parse('2026-11-25T00:00:00.000Z') });
    assert.deepEqual(report.aiFirstByte, { unavailable: true, reason: 'missing_columns' });
    assert.equal(report.windowRows, 0);
  });
});
