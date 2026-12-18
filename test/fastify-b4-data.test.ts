/*
 * B4-AC-08 数据与隔离：3.0 baseline、2.10.2 夹具资产保留/派生表重置、
 * 双 DATA_DIR（数据/限流/缓存/短链）隔离、poison DATA_DIR、B4 import 图。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Database } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { initDb } from '../src/platform/db.js';
import { decryptCiphertext } from '../src/platform/crypto.js';
import { buildApp } from '../src/composition/fastify-app.js';
import { defaultAgentAssetRoots } from '../src/composition/b4-services.js';
import { createFixture, sha256File } from './fixtures/2.10.2/seed.ts';
import {
  closeB4,
  createB4App,
  json,
  requestWith,
  setupAdmin,
  tableCount,
} from './helpers/b4-app.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
type Fixture = ReturnType<typeof createFixture>;
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  contentType?: string;
};
type B4Context = Omit<Awaited<ReturnType<typeof createB4App>>, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
};
// B6a 入口切换授权修改 server.js / src/app.js / src/platform（data-root 策略）/
// web 页面 / public 构建产物 / package scripts；旧 HTTP 与旧 DB 仍冻结到 B7。
const OLD_HTTP_PATHS = [
  'src/http/server.js',
  'src/http/router.js',
  'src/http/routes',
  'src/http/static.js',
  'src/http/body.js',
  'src/http/response.js',
  'src/http/middleware',
  'src/db',
  'src/db.js',
  'src/infra/crypto.js',
  'src/infra/paths.js',
  'src/shared/agent-version.ts',
  'src/platform/migrations',
];

function makeTempDir(prefix = 'subdeck-b4-data-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  return dir;
}

function run(command: string, args: string[]) {
  return spawnSync(command, args, { cwd: ROOT, encoding: 'utf8' });
}

function tableNames(db: Database) {
  return (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
}

function columns(db: Database, table: string) {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
    (row) => row.name,
  );
}

// 批次 10j：单行查询必有结果；缺失即失败（与直接解引用等价的显式守卫）。
function requireRow(db: Database, sql: string, ...params: Array<string | number>) {
  const row = db.prepare(sql).get(...params);
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}

function assertBaseline(db: Database) {
  const tables = tableNames(db);
  assert.equal(tables.length, 58, tables.join(','));
  assert.ok(tables.includes('schema_migrations'));
  assert.equal(
    tables.some((name) => name.startsWith('b4_') || name.startsWith('family_')),
    false,
  );
  assert.deepEqual(columns(db, 'hosts'), [
    'id',
    'name',
    'name_key',
    'group_name',
    'token_cipher',
    'token_hash',
    'token_hint',
    'expires_at',
    'tags',
    'last_seen_at',
    'last_seen_ms',
    'last_ts',
    'last_sample_json',
    'last_agent_version',
    'last_rotated_at',
    'auto_update',
    'last_upgrade_status',
    'last_upgrade_from',
    'last_upgrade_to',
    'last_upgrade_error',
    'last_upgrade_at',
    'created_at',
    'updated_at',
    'alert_enabled',
    'alert_cpu_pct',
    'alert_memory_pct',
    'alert_disk_pct',
    'alert_load_per_core',
    'alert_duration_minutes',
    'alert_enabled_at_ms',
    'offline_notified',
    'offline_suppressed',
    'offline_notice_at_ms',
    'offline_attempt_at_ms',
  ]);
  assert.equal(columns(db, 'service_monitors').length, 31);
  assert.ok(columns(db, 'host_samples').includes('received_ms'));
  assert.ok(columns(db, 'host_install_links').includes('used_ms'));
  assert.ok(columns(db, 'service_heartbeats').includes('checked_at'));
  const integrity = requireRow(db, 'PRAGMA integrity_check');
  assert.equal(Object.values(integrity)[0], 'ok');
}

function migrateFixture(fixture: Fixture, target: string) {
  const result = run(process.execPath, [
    'dist/scripts/migrate-2.10.2-to-3.0.js',
    '--source-db',
    fixture.dbPath,
    '--key-file',
    fixture.keyPath,
    '--data-dir',
    target,
  ]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  fs.copyFileSync(fixture.keyPath, path.join(target, 'secret.key'));
  fs.chmodSync(path.join(target, 'secret.key'), 0o600);
}

function assertMigratedRows(db: Database, fixture: Fixture) {
  const host = requireRow(db, 'SELECT * FROM hosts WHERE id = 1');
  assert.equal(host.name, 'Fixture Host');
  assert.equal(host.auto_update, 1);
  assert.equal(
    decryptCiphertext(fixture.key, host.token_cipher as string),
    'fixture-host-token-sentinel',
  );
  const monitor = requireRow(db, 'SELECT * FROM service_monitors WHERE id = 1');
  assert.equal(monitor.status, 'up');
  assert.equal(
    decryptCiphertext(fixture.key, monitor.target_cipher as string),
    'https://status.example.test/health',
  );
  assert.equal(
    decryptCiphertext(fixture.key, monitor.target_summary_cipher as string),
    'status.example.test',
  );
  assert.equal(
    decryptCiphertext(
      fixture.key,
      requireRow(db, "SELECT value FROM settings WHERE key = 'monitor_status_page_token_cipher'")
        .value as string,
    ),
    'fixture-status-page-token',
  );
  for (const table of ['host_samples', 'host_install_links', 'service_heartbeats']) {
    assert.equal(tableCount(db, table), 0, `${table} 必须按 B2 reset`);
  }
  assert.ok(tableCount(db, 'audit_logs') > 0, '审计历史保留');
}

test('空 3.0 baseline：49 表、无新增表/列、integrity ok', () => {
  const dir = makeTempDir();
  try {
    const { db } = initDb({ dataDir: dir });
    try {
      assertBaseline(db);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('2.10.2 夹具迁移：资产保留、派生表重置、B4 API 可读且可删级联', async () => {
  const fixture = createFixture();
  const target = makeTempDir();
  const sourceSha = sha256File(fixture.dbPath);
  let app = null;
  let db = null;
  try {
    migrateFixture(fixture, target);
    ({ db } = initDb({ dataDir: target }));
    assertBaseline(db);
    assertMigratedRows(db, fixture);

    app = await buildApp({ db, dataDir: target });
    const { cookie } = await setupAdmin(app);
    const request = requestWith(app, cookie);

    const hosts = json(await request('GET', '/api/v1/hosts'));
    assert.equal(hosts.data.length, 1);
    const host = hosts.data[0];
    assert.equal(host.name, 'Fixture Host');
    assert.equal(host.autoUpdate, true);
    assert.equal(host.lastUpgrade.result, 'success');
    assert.equal(host.lastUpgrade.from, '2.9.2');
    assert.equal(host.tokenHint, 'hk_••••inel');
    assert.equal(Object.hasOwn(host, 'token'), false);
    assert.deepEqual(host.series.down.length, 60);

    const revealed = json(await request('POST', '/api/v1/hosts/1/secrets/token/reveal'));
    assert.equal(revealed.data.token, 'fixture-host-token-sentinel');

    const monitors = json(await request('GET', '/api/v1/monitors'));
    assert.equal(monitors.data.length, 1);
    assert.equal(monitors.data[0].name, 'Fixture Monitor');
    assert.equal(monitors.data[0].availability24h, null, '心跳重置后可用率为空');
    assert.deepEqual(monitors.data[0].heartbeats, []);
    const targetReveal = json(await request('POST', '/api/v1/monitors/1/secrets/target/reveal'));
    assert.equal(targetReveal.data.target, 'https://status.example.test/health');

    const deletedHost = await request('DELETE', '/api/v1/hosts/1?confirmName=Fixture%20Host');
    assert.equal(deletedHost.statusCode, 204, deletedHost.payload);
    assert.equal(tableCount(db, 'host_samples'), 0);
    assert.equal(tableCount(db, 'host_install_links'), 0);
    const deletedMonitor = await request(
      'DELETE',
      '/api/v1/monitors/1?confirmName=Fixture%20Monitor',
    );
    assert.equal(deletedMonitor.statusCode, 204, deletedMonitor.payload);
    assert.equal(tableCount(db, 'service_heartbeats'), 0);
    assert.equal(sha256File(fixture.dbPath), sourceSha, '迁移源库 SHA 不得变化');
  } finally {
    if (app) await app.close?.();
    try {
      db?.close();
    } catch {
      /* 已关闭 */
    }
    fs.rmSync(target, { recursive: true, force: true });
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  }
});

async function assertPoisonIsolation(alpha: B4Context, poison: string) {
  const savedDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = poison;
  try {
    const created = await alpha.request('POST', '/api/v1/hosts', {
      body: { name: 'alpha-host-2' },
    });
    assert.equal(created.statusCode, 201, created.payload);
  } finally {
    if (savedDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = savedDataDir;
  }
  assert.equal(fs.readdirSync(poison).length, 0, 'poison DATA_DIR 不得被创建文件');
  assert.equal(
    Number(requireRow(alpha.db, "SELECT COUNT(*) AS n FROM hosts WHERE name = 'alpha-host-2'").n),
    1,
    '写入必须落在注入的 alpha 库',
  );
}

test('双 DATA_DIR：数据、短链、限流桶互不共享；poison DATA_DIR 不被读写', async (t) => {
  const alpha: B4Context = await createB4App();
  const bravo: B4Context = await createB4App();
  const poison = makeTempDir('subdeck-b4-poison-');
  t.after(async () => {
    await closeB4(alpha);
    await closeB4(bravo);
    fs.rmSync(poison, { recursive: true, force: true });
  });

  const created = json(
    await alpha.request('POST', '/api/v1/hosts', { body: { name: 'alpha-host' } }),
  ).data;
  assert.equal(created.name, 'alpha-host');
  assert.deepEqual(json(await bravo.request('GET', '/api/v1/hosts')).data, []);
  assert.equal(
    Number(requireRow(bravo.db, 'SELECT COUNT(*) AS n FROM hosts').n),
    0,
    'A 写入不得进入 B',
  );

  const link = json(
    await alpha.request('POST', `/api/v1/hosts/${created.id}/actions/install-link`, {
      body: { base: 'https://example.test' },
    }),
  ).data;
  const linkPath = new URL(link.url).pathname;
  assert.equal((await alpha.request('GET', linkPath)).statusCode, 200);
  assert.equal((await bravo.request('GET', linkPath)).statusCode, 404, 'B 不可兑换 A 的短链');

  // 限流桶每实例独立：A 用满短链 30/min 后，B 同路径仍不是 429。
  // 4.1 起旧 /i/<id> 已 404，短链兑换入口改为 /install/<id>。
  for (let index = 0; index < 30; index += 1) {
    await alpha.request('GET', '/install/aaaaaaaaaaaaaaaa');
  }
  const alphaLimited = await alpha.request('GET', '/install/aaaaaaaaaaaaaaaa');
  assert.equal(alphaLimited.statusCode, 429, alphaLimited.payload);
  const bravoNotLimited = await bravo.request('GET', '/install/aaaaaaaaaaaaaaaa');
  assert.equal(bravoNotLimited.statusCode, 404, 'B 的桶不得被 A 耗尽');
  assert.equal(
    alphaLimited.headers['retry-after'],
    String(Math.ceil(Number(alphaLimited.headers['retry-after']))),
  );

  await assertPoisonIsolation(alpha, poison);
});

test('无 key 的新实例不生成 secret.key：管理写 503、列表仍可用', async (t) => {
  const context: B4Context = await createB4App({ withSecretKey: false });
  t.after(() => closeB4(context));
  assert.equal(fs.existsSync(path.join(context.dir, 'secret.key')), false);
  const list = await context.request('GET', '/api/v1/hosts');
  assert.equal(list.statusCode, 200, list.payload);
  const created = await context.request('POST', '/api/v1/hosts', { body: { name: 'no-key' } });
  assert.equal(created.statusCode, 503, created.payload);
  assert.equal(json(created).error.code, 'unavailable');
  assert.equal(fs.existsSync(path.join(context.dir, 'secret.key')), false, '不得生成新 key');
});

// ---- import 图：B4 新文件不得 import 旧 db/crypto/paths/logs/auth/通知/旧 HTTP/旧监控单例 ----

function listFiles(dir: string): string[] {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else if (entry.isFile() && (entry.name.endsWith('.js') || entry.name.endsWith('.ts')))
      out.push(full);
  }
  return out;
}

function b4Roots() {
  const roots = [path.join(ROOT, 'src/composition/b4-services.ts')];
  // 批次 7c：8 个 b4 路由根迁 .ts；过滤必须同时收 .ts，不得静默扫到 0 个根。
  for (const file of fs
    .readdirSync(path.join(ROOT, 'src/http/fastify/routes'))
    .filter((name) => name.startsWith('b4-') && (name.endsWith('.js') || name.endsWith('.ts')))) {
    roots.push(path.join(ROOT, 'src/http/fastify/routes', file));
  }
  for (const file of fs
    .readdirSync(path.join(ROOT, 'src/http/fastify/contracts'))
    .filter((name) => name.startsWith('b4-') && (name.endsWith('.js') || name.endsWith('.ts')))) {
    roots.push(path.join(ROOT, 'src/http/fastify/contracts', file));
  }
  roots.push(...listFiles(path.join(ROOT, 'src/modules/b4')));
  return roots;
}

function collectImports(source: string) {
  const specifiers = [];
  const pattern = /(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]/g;
  let match;
  while ((match = pattern.exec(source))) specifiers.push(match[1]);
  if (/import\s*\(\s*['"]/.test(source)) specifiers.push('__dynamic__');
  return specifiers;
}

function resolveLocal(fromFile: string, specifier: string) {
  if (!specifier.startsWith('.')) return null;
  const resolved = path.resolve(path.dirname(fromFile), specifier);
  if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) return resolved;
  if (fs.existsSync(`${resolved}.js`)) return `${resolved}.js`;
  // TS ESM 写法：源码 `./x.js` 在磁盘上是 `./x.ts`；漏掉会让图在 shared 边界静默截断。
  if (/\.js$/.test(resolved) && fs.existsSync(resolved.replace(/\.js$/, '.ts'))) {
    return resolved.replace(/\.js$/, '.ts');
  }
  return null;
}

function isForbidden(rel: string) {
  if (
    [
      'src/db.js',
      'src/infra/crypto.js',
      'src/infra/paths.js',
      'src/logs.js',
      'src/auth.js',
      'src/notifications.js',
      'src/http/server.js',
      'src/http/router.js',
      'src/http/static.js',
      'src/http/body.js',
      'src/http/response.js',
    ].includes(rel)
  ) {
    return true;
  }
  if (rel.startsWith('src/http/routes/') || rel.startsWith('src/http/middleware/')) return true;
  return [
    'src/modules/monitor-hosts/store.js',
    'src/modules/monitor-hosts/token.js',
    'src/modules/monitor-hosts/report.js',
    'src/modules/monitor-hosts/install-link.js',
    'src/modules/monitor-hosts/handlers.js',
    'src/modules/monitor-hosts/index.js',
    'src/modules/monitor-services/store.js',
    'src/modules/monitor-services/index.js',
    'src/modules/monitor-services/handlers.js',
    'src/modules/monitor-services/secret-key.js',
    'src/modules/monitor-services/public-status-page-legacy.js',
    'src/modules/monitor-services/notify.js',
    'src/modules/monitor-services/scheduler.js',
    'src/modules/vm-metrics/service.ts',
    'src/modules/vm-metrics/writer.ts',
    'src/modules/vm-metrics/handlers.ts',
  ].includes(rel);
}

function assertB4ContractRoots(roots: string[]) {
  // 批次 7a：7 个 b4 contracts 迁 .ts 后必须仍作为根进入 import 图（不得缩水）。
  const b4ContractRoots = roots
    .map((file) => path.relative(ROOT, file).split(path.sep).join('/'))
    .filter((rel) => rel.startsWith('src/http/fastify/contracts/b4-') && rel.endsWith('.ts'))
    .sort();
  assert.deepEqual(
    b4ContractRoots,
    [
      'src/http/fastify/contracts/b4-common-contracts.ts',
      'src/http/fastify/contracts/b4-hosts-contracts.ts',
      'src/http/fastify/contracts/b4-hosts-routes-contracts.ts',
      'src/http/fastify/contracts/b4-maintenance-contracts.ts',
      'src/http/fastify/contracts/b4-monitors-contracts.ts',
      'src/http/fastify/contracts/b4-status-events-contracts.ts',
      'src/http/fastify/contracts/b4-status-pages-contracts.ts',
    ],
    '7 个 b4 contracts .ts 必须全部作为 import 图根',
  );
  // 批次 7c：8 个 b4 路由根迁 .ts 后必须仍作为根（不得因 .js→.ts 静默扫到 0 个）。
  const b4RouteRoots = roots
    .map((file) => path.relative(ROOT, file).split(path.sep).join('/'))
    .filter((rel) => rel.startsWith('src/http/fastify/routes/b4-'))
    .sort();
  assert.deepEqual(
    b4RouteRoots,
    [
      'src/http/fastify/routes/b4-external-helpers.ts',
      'src/http/fastify/routes/b4-external-routes.ts',
      'src/http/fastify/routes/b4-hosts-routes.ts',
      'src/http/fastify/routes/b4-maintenance-routes.ts',
      'src/http/fastify/routes/b4-monitors-routes.ts',
      'src/http/fastify/routes/b4-route-utils.ts',
      'src/http/fastify/routes/b4-status-events-routes.ts',
      'src/http/fastify/routes/b4-status-pages-routes.ts',
    ],
    '8 个 b4 路由根（.ts）必须全部作为 import 图根',
  );
}

function assertB4GraphSeen(seen: Set<string>) {
  assert.ok(seen.size > 20, `扫描文件过少：${seen.size}`);
  // 允许复用的纯规则必须在图中出现，证明没有复制第二套规则。
  for (const allowed of [
    'src/modules/monitor-hosts/validation.ts',
    'src/modules/monitor-hosts/install-command.ts',
    'src/modules/monitor-hosts/install-script.ts',
    'src/modules/monitor-hosts/offline-package.ts',
    'src/modules/monitor-services/validation.ts',
    'src/modules/monitor-services/public-status-page.ts',
    'src/modules/vm-metrics/query-range.ts',
    'src/modules/vm-metrics/cache.ts',
  ]) {
    assert.ok(seen.has(allowed), `未复用纯规则 ${allowed}`);
  }
}

test('B4 import 图 0 命中旧 db/crypto/paths/logs/auth/通知/旧 HTTP/旧监控单例', () => {
  const roots = b4Roots();
  assertB4ContractRoots(roots);
  const seen: Set<string> = new Set();
  const queue = [...roots];
  const forbidden = [];
  const nodeHttp = [];
  const unresolved = [];
  while (queue.length) {
    const file = queue.shift();
    assert.ok(file, 'import 队列为空');
    const rel = path.relative(ROOT, file).split(path.sep).join('/');
    if (seen.has(rel)) continue;
    seen.add(rel);
    if (isForbidden(rel)) {
      forbidden.push(rel);
      continue;
    }
    const source = fs.readFileSync(file, 'utf8');
    if (/from\s+['"]node:http['"]/.test(source)) nodeHttp.push(rel);
    for (const specifier of collectImports(source)) {
      if (specifier === '__dynamic__') {
        forbidden.push(`${rel} -> dynamic import`);
        continue;
      }
      const next = resolveLocal(file, specifier);
      if (next) queue.push(next);
      else if (specifier.startsWith('.')) unresolved.push(`${rel} -> ${specifier}`);
    }
  }
  assert.deepEqual(forbidden, [], `B4 import 图命中旧模块：\n${forbidden.join('\n')}`);
  assert.deepEqual(nodeHttp, [], `B4 新文件不得使用 node:http：\n${nodeHttp.join('\n')}`);
  // 批次 2：相对 .js 说明符必须能解析到磁盘 .ts，否则图会在 shared 边界静默截断。
  assert.deepEqual(
    unresolved,
    [],
    `B4 import 图存在无法解析的相对 import：\n${unresolved.join('\n')}`,
  );
  assert.ok(
    [...seen].some((rel) => rel.startsWith('src/shared/') && rel.endsWith('.ts')),
    'B4 import 图必须到达 shared 顶层 .ts（证明未被 rename 截断）',
  );
  assert.equal(
    seen.has('src/infra/public-url.ts'),
    false,
    'B4 不得加载旧 infra/public-url.ts；公开 URL 由组合根注入 seam',
  );
  assertB4GraphSeen(seen);
});

test('公开 URL seam：upgrade 模块不 import 旧 infra/public-url.ts（C5）', () => {
  const upgradeSource = fs.readFileSync(
    path.join(ROOT, 'src/modules/b4/report/upgrade.ts'),
    'utf8',
  );
  assert.doesNotMatch(upgradeSource, /from\s+['"][^'"]*infra\/(?:public-url|client-ip)\.(?:js|ts)/);
  assert.match(upgradeSource, /publicUrl\.resolvePublicUrl/, '应通过注入 seam 调用公开 URL 解析');
});

test('HOST_AGENT_ASSET_DIR：拒绝相对路径，绝对路径归一化后作为只读回退根（C10）', () => {
  assert.throws(
    () =>
      defaultAgentAssetRoots({
        staticRoot: '/srv/subdeck/public',
        env: { HOST_AGENT_ASSET_DIR: 'relative/agent' },
      }),
    /HOST_AGENT_ASSET_DIR 必须是绝对路径/,
  );
  assert.throws(
    () => defaultAgentAssetRoots({ env: { HOST_AGENT_ASSET_DIR: './agent' } }),
    /HOST_AGENT_ASSET_DIR 必须是绝对路径/,
  );
  assert.deepEqual(
    defaultAgentAssetRoots({
      staticRoot: '/srv/subdeck/public',
      env: { HOST_AGENT_ASSET_DIR: '/data/agent-assets/' },
    }),
    ['/srv/subdeck/public/agent', '/data/agent-assets'],
  );
  assert.deepEqual(defaultAgentAssetRoots({ env: {} }), []);
  assert.deepEqual(defaultAgentAssetRoots({ env: { HOST_AGENT_ASSET_DIR: '  ' } }), []);
});

test('AC-10 边界：旧 HTTP/入口路径不存在；依赖白名单', () => {
  // B7 只删除旧 HTTP/旧 DB；src/infra/{crypto,paths}、shared/agent-version 与
  // src/platform/migrations 按 01 §5.1 保留，不在“必须不存在”清单内。
  const removed = OLD_HTTP_PATHS.filter(
    (rel) => rel.startsWith('src/http/') || rel === 'src/db' || rel === 'src/db.js',
  );
  for (const rel of removed) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), false, `${rel} 必须不存在`);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), [
    '@fastify/cookie',
    '@fastify/cors',
    '@fastify/csrf-protection',
    '@fastify/env',
    '@fastify/error',
    '@fastify/etag',
    '@fastify/helmet',
    '@fastify/multipart',
    '@fastify/rate-limit',
    '@fastify/request-context',
    '@fastify/static',
    'fastify',
    'nodemailer',
    'pino',
    'undici',
  ]);
  const listed = run('npm', ['ls', '--omit=dev', '--depth=0', '--json']);
  assert.equal(listed.status, 0, listed.stderr);
  const parsed = JSON.parse(listed.stdout);
  assert.deepEqual(Object.keys(parsed.dependencies || {}).sort(), [
    '@fastify/cookie',
    '@fastify/cors',
    '@fastify/csrf-protection',
    '@fastify/env',
    '@fastify/error',
    '@fastify/etag',
    '@fastify/helmet',
    '@fastify/multipart',
    '@fastify/rate-limit',
    '@fastify/request-context',
    '@fastify/static',
    'fastify',
    'nodemailer',
    'pino',
    'undici',
  ]);
});
