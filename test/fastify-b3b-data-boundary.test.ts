/*
 * B3b-AC-11 数据与边界：3.0 empty baseline、2.10.2 夹具迁移资产保持、
 * 双 DATA_DIR 隔离、旧 HTTP/旧 DB 已删除、新代码 import 图无旧 db/crypto/门面。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Database } from 'node:sqlite';
import { initDb } from '../src/platform/db.js';
import { decryptCiphertext } from '../src/platform/crypto.js';
import { buildApp } from '../src/composition/fastify-app.js';
import { createFixture, sha256File } from './fixtures/2.10.2/seed.ts';
import { createB3bApp, closeB3b, json, setupAdmin, requestWith } from './helpers/b3b-app.ts';
import {
  seedAggregate,
  seedChannel,
  seedResource,
  seedSubscriptionState,
} from './helpers/b3b-seed.ts';
import { startSubstoreStub } from './helpers/b3b-stubs.ts';
import { FULL_CHAIN_TABLE_COUNT } from './helpers/structure-baseline.ts';

type B3bContext = Awaited<ReturnType<typeof createB3bApp>>;
type Db = ReturnType<typeof initDb>['db'];
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  ifMatch?: string;
  contentType?: string;
};
type Request = (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string;
};
type Context = Omit<B3bContext, 'request' | 'app'> & {
  request: Request;
  app: B3bContext['app'] & { inject: (options: InjectOptions) => Promise<HttpResult> };
};
type Fixture = { dir: string; dbPath: string; keyPath: string; key: Buffer };
type ImportGraph = { checked: string[]; forbidden: string[] };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LEGACY_HTTP_PATHS = [
  'src/http/server.js',
  'src/http/router.js',
  'src/http/routes',
  'src/http/static.js',
  'src/http/body.js',
  'src/http/response.js',
  'src/http/middleware',
  'src/db.js',
  'src/db',
];

function makeTempDir(prefix = 'subdeck-b3b-data-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  return dir;
}

function run(command: string, args: string[]) {
  return spawnSync(command, args, { cwd: ROOT, encoding: 'utf8' });
}

function tableNames(db: Db) {
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => row.name) as string[];
}

function columns(db: Db, table: string) {
  return db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((row) => row.name) as string[];
}

function assertBaseline(db: Db) {
  const tables = tableNames(db);
  assert.equal(tables.length, FULL_CHAIN_TABLE_COUNT, tables.join(','));
  assert.ok(tables.includes('schema_migrations'));
  assert.equal(
    tables.some((name) => name.startsWith('family_')),
    false,
  );
  assert.equal(columns(db, 'resources').includes('ai_key'), false);
  assert.equal(columns(db, 'resources').includes('access_token'), false);
  assert.equal(
    columns(db, 'aggregates').some((name) => name.startsWith('cached_')),
    false,
  );
  assert.ok(columns(db, 'audit_logs').includes('request_id'));
  assert.ok(columns(db, 'access_logs').includes('request_id'));
  const integrity = db.prepare('PRAGMA integrity_check').get();
  assert.ok(integrity);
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

test('空 3.0 baseline：db-migrate apply 幂等、49 表、无 legacy 列、integrity ok', () => {
  const dir = makeTempDir();
  try {
    const first = run(process.execPath, ['dist/scripts/db-migrate.js', 'apply', '--data-dir', dir]);
    assert.equal(first.status, 0, first.stderr || first.stdout);
    const second = run(process.execPath, [
      'dist/scripts/db-migrate.js',
      'apply',
      '--data-dir',
      dir,
    ]);
    assert.equal(second.status, 0, second.stderr || second.stdout);
    const db = new Database(path.join(dir, 'subdeck.db'));
    try {
      assertBaseline(db);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function assertMigratedAssets(db: Db, fixture: Fixture) {
  const resources = db.prepare('SELECT id, slug, kind FROM resources ORDER BY id').all();
  assert.deepEqual(
    resources.map((row) => [Number(row.id), row.slug]),
    [
      [1, 'fixture-rules'],
      [2, 'fixture-ai'],
    ],
  );
  const aggregate = db
    .prepare('SELECT id, slug, access_token FROM aggregates ORDER BY id LIMIT 1')
    .get();
  assert.ok(aggregate);
  assert.equal(Number(aggregate.id), 1);
  assert.equal(aggregate.slug, 'fixture-aggregate');
  assert.equal(aggregate.access_token, 'fix-agg');
  const keyRow = db
    .prepare('SELECT key_cipher, key_prefix FROM ai_upstream_keys WHERE resource_id = 2')
    .get() as { key_prefix: string; key_cipher: string } | undefined;
  assert.ok(keyRow);
  assert.equal(keyRow.key_prefix, 'fixt');
  assert.equal(decryptCiphertext(fixture.key, keyRow.key_cipher), 'fixture-upstream-key-sentinel');
  const enabledRow = db
    .prepare("SELECT enabled FROM subscription_states WHERE name = 'Fixture Sub'")
    .get();
  assert.ok(enabledRow);
  assert.equal(enabledRow.enabled, 1);
  assert.ok(
    db
      .prepare("SELECT secret_encrypted FROM subscription_access_tokens WHERE name = 'Fixture Sub'")
      .get(),
  );
  assert.ok(db.prepare('SELECT config_encrypted FROM notification_channels WHERE id = 1').get());
  assert.ok(db.prepare('SELECT payload_encrypted FROM resource_versions WHERE id = 1').get());
  assert.equal(
    db.prepare("SELECT name FROM sqlite_master WHERE name = 'family_services'").get(),
    undefined,
  );
}

async function assertMigratedApi(request: Request) {
  const resourceList = await request('GET', '/api/v1/resources');
  assert.equal(resourceList.statusCode, 200, resourceList.payload);
  assert.ok(
    json(resourceList).data.some((item: { slug: string }) => item.slug === 'fixture-rules'),
  );
  const resource = await request('GET', '/api/v1/resources/1');
  assert.equal(resource.statusCode, 200, resource.payload);
  assert.equal(json(resource).data.slug, 'fixture-rules');
  assert.equal(Object.hasOwn(json(resource).data, 'accessToken'), false);
  const aggregateList = await request('GET', '/api/v1/aggregates');
  assert.equal(aggregateList.statusCode, 200, aggregateList.payload);
  const item = json(aggregateList).data.find(
    (entry: { slug: string }) => entry.slug === 'fixture-aggregate',
  );
  assert.equal(item.hasAccessToken, true);
  assert.equal(Object.hasOwn(item, 'accessToken'), false);
  const subscriptions = await request('GET', '/api/v1/subscriptions');
  assert.equal(subscriptions.statusCode, 200, subscriptions.payload);
  const sub = json(subscriptions).data.find(
    (entry: { name: string }) => entry.name === 'Fixture Sub',
  );
  assert.equal(sub.hasAccessToken, true);
  assert.match(sub.id, /^sub_[A-Za-z0-9_-]{43}$/);
  const overview = await request('GET', '/api/v1/subscriptions/overview');
  assert.equal(json(overview).data.configured, true);
  const channels = await request('GET', '/api/v1/notification-channels');
  assert.equal(channels.statusCode, 200, channels.payload);
  const channel = json(channels).data[0];
  assert.equal(channel.name, 'Fixture Channel');
  assert.equal(channel.maskedTarget, 'https://hooks.example.test/****');
  assert.equal(Object.hasOwn(channel, 'config'), false);
  const deliveries = await request('GET', '/api/v1/notification-deliveries');
  assert.deepEqual(json(deliveries).data, []);
}

test('2.10.2 夹具迁移：ID/slug/token/密文/订阅名保持，API 可读且不返回 legacy 字段', async (t) => {
  const fixture = createFixture();
  const target = makeTempDir();
  const sourceSha = sha256File(fixture.dbPath);
  let ctx = null;
  try {
    migrateFixture(fixture, target);
    const { db } = initDb({ dataDir: target });
    assertBaseline(db);
    assertMigratedAssets(db, fixture);
    const stub = await startSubstoreStub({ subscriptions: [{ name: 'Fixture Sub' }] });
    t.after(() => stub.close());
    const app = await buildApp({ db, dataDir: target, substoreBaseUrl: stub.url });
    ctx = { app, db };
    const { cookie } = await setupAdmin(app);
    await assertMigratedApi(requestWith(app, cookie));
    assert.equal(sha256File(fixture.dbPath), sourceSha, '迁移源库 SHA 不得变化');
  } finally {
    if (ctx?.app.close) await ctx.app.close();
    try {
      ctx?.db?.close();
    } catch {
      /* 已关闭 */
    }
    fs.rmSync(target, { recursive: true, force: true });
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test('双 DATA_DIR 隔离：A 写入不可见 B；poison DATA_DIR 不被读写', async (t) => {
  const alpha = (await createB3bApp()) as Context;
  const bravo = (await createB3bApp()) as Context;
  const poison = makeTempDir('subdeck-b3b-poison-');
  t.after(async () => {
    await closeB3b(alpha);
    await closeB3b(bravo);
    fs.rmSync(poison, { recursive: true, force: true });
  });
  seedResource(alpha.db, { slug: 'alpha-resource', name: 'Alpha Resource' });
  seedAggregate(alpha.db, { slug: 'alpha-aggregate', name: 'Alpha Aggregate' });
  seedSubscriptionState(alpha.db, 'Alpha Sub');
  assert.ok(alpha.key);
  seedChannel(alpha.db, alpha.key, { name: 'Alpha Channel' });
  const savedDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = poison;
  try {
    const created = await alpha.request('POST', '/api/v1/resources', {
      body: { name: 'Alpha Created', kind: 'rules', content: 'DOMAIN,a.test,PROXY' },
    });
    assert.equal(created.statusCode, 201, created.payload);
  } finally {
    if (savedDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = savedDataDir;
  }
  assert.equal(fs.readdirSync(poison).length, 0, 'poison DATA_DIR 不得被创建文件');
  const alphaList = json(await alpha.request('GET', '/api/v1/resources')).data.map(
    (r: { slug: string }) => r.slug,
  );
  const bravoList = json(await bravo.request('GET', '/api/v1/resources')).data;
  assert.ok(alphaList.includes('alpha-resource'));
  const alphaCount = alpha.db
    .prepare("SELECT COUNT(*) AS n FROM resources WHERE name = 'Alpha Created'")
    .get();
  assert.ok(alphaCount);
  assert.equal(alphaCount.n, 1, '写入必须落在注入的 alpha 库');
  const bravoCount = bravo.db
    .prepare("SELECT COUNT(*) AS n FROM resources WHERE name = 'Alpha Created'")
    .get();
  assert.ok(bravoCount);
  assert.equal(bravoCount.n, 0);
  assert.deepEqual(bravoList, []);
  assert.deepEqual(json(await bravo.request('GET', '/api/v1/aggregates')).data, []);
  assert.deepEqual(json(await bravo.request('GET', '/api/v1/notification-channels')).data, []);
  const crossChannel = await bravo.request('DELETE', '/api/v1/notification-channels/1');
  assert.equal(crossChannel.statusCode, 404);
});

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

function scanImportGraph(
  roots: string[],
  { allowDynamic = false }: { allowDynamic?: boolean } = {},
): ImportGraph {
  const seen: Set<string> = new Set();
  const queue = [...roots];
  const forbidden = [];
  const FORBIDDEN_TARGETS = [
    '/src/db.js',
    '/src/infra/crypto.js',
    '/src/infra/paths.js',
    '/src/resources.js',
    '/src/aggregates.js',
    '/src/profile.js',
    '/src/substore.js',
    '/src/versions.js',
    '/src/notifications.js',
    '/src/resource-import.js',
    '/src/rule-formats.js',
    '/src/tvbox-checks.js',
    '/src/aggregate-versions.js',
    '/src/ai-gateway.js',
  ];
  while (queue.length) {
    const file = queue.shift();
    if (file === undefined) break;
    const rel = path.relative(ROOT, file).split(path.sep).join('/');
    if (seen.has(rel)) continue;
    seen.add(rel);
    if (FORBIDDEN_TARGETS.some((target) => `/${rel}`.endsWith(target))) {
      forbidden.push(rel);
      continue;
    }
    const source = fs.readFileSync(file, 'utf8');
    for (const specifier of collectImports(source)) {
      if (specifier === '__dynamic__') {
        // B1 的默认 auth 懒加载是唯一的动态 import；allowDynamic 只用于静态度量装配根。
        if (!allowDynamic) forbidden.push(`${rel} -> dynamic import`);
        continue;
      }
      const next = resolveLocal(file, specifier);
      if (next) queue.push(next);
    }
  }
  return { checked: [...seen], forbidden };
}

const B3B_TS = [
  'src/modules/b3b/notifications/channels.ts',
  'src/modules/b3b/notifications/delivery.ts',
  'src/modules/b3b/notifications/delivery/deliver.ts',
  'src/modules/b3b/notifications/delivery/errors.ts',
  'src/modules/b3b/notifications/delivery/request.ts',
  'src/modules/b3b/notifications/delivery/timing.ts',
  'src/modules/b3b/notifications/normalize/index.ts',
  'src/modules/b3b/notifications/normalize/readers.ts',
  'src/modules/b3b/notifications/repository.ts',
  'src/modules/b3b/notifications/service.ts',
  'src/modules/b3b/subscriptions/engine.ts',
  'src/modules/b3b/subscriptions/input.ts',
  'src/modules/b3b/subscriptions/links.ts',
  'src/modules/b3b/subscriptions/repository.ts',
  'src/modules/b3b/subscriptions/service.ts',
  'src/modules/b3b/subscriptions/views.ts',
  'src/modules/b3b/crypto.ts',
  'src/modules/b3b/etag.ts',
  'src/modules/b3b/pagination.ts',
  'src/modules/b3b/service.ts',
  'src/modules/b3b/settings.ts',
  'src/modules/b3b/subscription-id.ts',
  'src/modules/b3b/substore-client.ts',
  'src/modules/b3b/text.ts',
  'src/modules/b3b/aggregates/access-keys/auth.ts',
  'src/modules/b3b/aggregates/access-keys/budget.ts',
  'src/modules/b3b/aggregates/access-keys/migrate.ts',
  'src/modules/b3b/aggregates/access-keys/model.ts',
  'src/modules/b3b/aggregates/access-keys/repository.ts',
  'src/modules/b3b/aggregates/access-keys/service.ts',
  'src/modules/b3b/aggregates/access-keys/support.ts',
  'src/modules/b3b/aggregates/bind.ts',
  'src/modules/b3b/aggregates/config-build/collection-core.ts',
  'src/modules/b3b/aggregates/config-build/file-content-core.ts',
  'src/modules/b3b/aggregates/config-build/generate-core.ts',
  'src/modules/b3b/aggregates/config-build/preview-core.ts',
  'src/modules/b3b/aggregates/config-build/rules-content-core.ts',
  'src/modules/b3b/aggregates/config-build/yaml.ts',
  'src/modules/b3b/aggregates/content.ts',
  'src/modules/b3b/aggregates/gateway.ts',
  'src/modules/b3b/aggregates/links.ts',
  'src/modules/b3b/aggregates/normalize.ts',
  'src/modules/b3b/aggregates/preview.ts',
  'src/modules/b3b/aggregates/repository-data.ts',
  'src/modules/b3b/aggregates/repository.ts',
  'src/modules/b3b/aggregates/service-mutations.ts',
  'src/modules/b3b/aggregates/service-profile.ts',
  'src/modules/b3b/aggregates/service.ts',
  'src/modules/b3b/aggregates/versions.ts',
  'src/modules/b3b/aggregates/version-content.ts',
  'src/modules/b3b/aggregates/version-merge.ts',
  'src/modules/b3b/aggregates/version-repository.ts',
  'src/modules/b3b/aggregates/version-restore.ts',
  'src/modules/b3b/aggregates/views.ts',
  // 批次 5d：aggregates node-stats 12 + normalize 11 + stats 3 + tvbox-index 3。
  'src/modules/b3b/aggregates/node-stats/decision.ts',
  'src/modules/b3b/aggregates/node-stats/parse-singbox.ts',
  'src/modules/b3b/aggregates/node-stats/parse-yaml.ts',
  'src/modules/b3b/aggregates/node-stats/parser.ts',
  'src/modules/b3b/aggregates/node-stats/payload.ts',
  'src/modules/b3b/aggregates/node-stats/record.ts',
  'src/modules/b3b/aggregates/node-stats/regions.ts',
  'src/modules/b3b/aggregates/node-stats/repository.ts',
  'src/modules/b3b/aggregates/node-stats/sequence.ts',
  'src/modules/b3b/aggregates/node-stats/service.ts',
  'src/modules/b3b/aggregates/node-stats/summarize.ts',
  'src/modules/b3b/aggregates/node-stats/view.ts',
  'src/modules/b3b/aggregates/normalize/ai-weights.ts',
  'src/modules/b3b/aggregates/normalize/ai.ts',
  'src/modules/b3b/aggregates/normalize/book-source.ts',
  'src/modules/b3b/aggregates/normalize/common.ts',
  'src/modules/b3b/aggregates/normalize/constants.ts',
  'src/modules/b3b/aggregates/normalize/core.ts',
  'src/modules/b3b/aggregates/normalize/file.ts',
  'src/modules/b3b/aggregates/normalize/profile.ts',
  'src/modules/b3b/aggregates/normalize/rules.ts',
  'src/modules/b3b/aggregates/normalize/substore.ts',
  'src/modules/b3b/aggregates/normalize/tvbox.ts',
  'src/modules/b3b/aggregates/stats/formats.ts',
  'src/modules/b3b/aggregates/stats/rows.ts',
  'src/modules/b3b/aggregates/stats/stats.ts',
  'src/modules/b3b/aggregates/tvbox-index/build.ts',
  'src/modules/b3b/aggregates/tvbox-index/entries.ts',
  'src/modules/b3b/aggregates/tvbox-index/resources.ts',
  // 批次 5e：resources 顶层 21 个可达 .ts（导入/CRUD/版本/AI/TVBox/公开内容/窗口）。
  'src/modules/b3b/resources/ai.ts',
  'src/modules/b3b/resources/availability.ts',
  'src/modules/b3b/resources/constants.ts',
  'src/modules/b3b/resources/content.ts',
  'src/modules/b3b/resources/import-preview.ts',
  'src/modules/b3b/resources/import.ts',
  'src/modules/b3b/resources/intervals.ts',
  'src/modules/b3b/resources/key-change.ts',
  'src/modules/b3b/resources/live-parse.ts',
  'src/modules/b3b/resources/normalize.ts',
  'src/modules/b3b/resources/operations.ts',
  'src/modules/b3b/resources/repository.ts',
  'src/modules/b3b/resources/service.ts',
  'src/modules/b3b/resources/tvbox.ts',
  'src/modules/b3b/resources/validation-message-rules.ts',
  'src/modules/b3b/resources/validation-message.ts',
  'src/modules/b3b/resources/validation.ts',
  'src/modules/b3b/resources/version-diff.ts',
  'src/modules/b3b/resources/versions-service.ts',
  'src/modules/b3b/resources/versions.ts',
  'src/modules/b3b/resources/view.ts',
  'src/modules/b3b/resources/window.ts',
  'src/modules/b3b/resources/write.ts',
  // 批次 5f：resources 子目录 ai-config 10 + normalize 6 + versions 6（全部可达）。
  'src/modules/b3b/resources/ai-config/common.ts',
  'src/modules/b3b/resources/ai-config/endpoint-fields.ts',
  'src/modules/b3b/resources/ai-config/endpoints.ts',
  'src/modules/b3b/resources/ai-config/model-config.ts',
  'src/modules/b3b/resources/ai-config/model-endpoints.ts',
  'src/modules/b3b/resources/ai-config/model-fields.ts',
  'src/modules/b3b/resources/ai-config/models.ts',
  'src/modules/b3b/resources/ai-config/pricing-number.ts',
  'src/modules/b3b/resources/ai-config/pricing.ts',
  'src/modules/b3b/resources/ai-config/type-config-specs.ts',
  'src/modules/b3b/resources/normalize/ai-model.ts',
  'src/modules/b3b/resources/normalize/checks.ts',
  'src/modules/b3b/resources/normalize/documents.ts',
  'src/modules/b3b/resources/normalize/fields.ts',
  'src/modules/b3b/resources/normalize/index.ts',
  'src/modules/b3b/resources/normalize/tvbox.ts',
  'src/modules/b3b/resources/versions/diff.ts',
  'src/modules/b3b/resources/versions/payload.ts',
  'src/modules/b3b/resources/versions/redact.ts',
  'src/modules/b3b/resources/versions/restore.ts',
  'src/modules/b3b/resources/versions/shared.ts',
  'src/modules/b3b/resources/versions/summary.ts',
];

// 批次 5e（06-decision-01 第 2 项）：resources 顶层 23/23 已迁 .ts，但
// context.ts（AI 助手 prompt 上下文）与 kind-info.ts 只被 ai-assistant/prompt.js 引用，
// 不在 b3b composition/routes 导入图内；批次 5f 后可达 121/123，两个文件单独登记、不伪造 import 边。
const B3B_TS_UNREACHABLE = [
  'src/modules/b3b/resources/context.ts',
  'src/modules/b3b/resources/kind-info.ts',
];

function assertB3bTsReachable(checked: string[]) {
  for (const rel of B3B_TS_UNREACHABLE) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `${rel} 必须存在（迁移总数 123 的一部分）`);
    assert.equal(
      checked.includes(rel),
      false,
      `${rel} 不在 b3b composition/routes 导入图（不得硬塞）`,
    );
  }
  for (const rel of B3B_TS) {
    assert.ok(checked.includes(rel), `B3b import 图必须到达 ${rel}`);
  }
}

test('新代码 import 图无旧 db/crypto/paths/门面；旧 HTTP/旧 DB 路径不存在', () => {
  const roots = [
    'src/composition/b3b-services.ts',
    'src/http/fastify/routes/resources-routes.ts',
    'src/http/fastify/routes/aggregates-routes.ts',
    'src/http/fastify/routes/subscriptions-routes.ts',
    'src/http/fastify/routes/notifications-routes.ts',
  ].map((rel) => path.join(ROOT, rel));
  const { checked, forbidden } = scanImportGraph(roots);
  assert.ok(checked.length > 40, `扫描文件过少：${checked.length}`);
  assert.deepEqual(forbidden, []);
  // 批次 2：相对 .js 说明符必须解析到 shared 顶层 .ts，证明图未在 shared 边界截断。
  assert.ok(
    checked.some((rel) => rel.startsWith('src/shared/') && rel.endsWith('.ts')),
    'B3b import 图必须到达 shared 顶层 .ts',
  );
  // 批次 3a：B3b 闭包必须可达 protocol/index.ts（不伪造边，按实际 import 取证）。
  assert.ok(
    checked.includes('src/shared/ai/protocol/index.ts'),
    'B3b import 图必须到达 src/shared/ai/protocol/index.ts',
  );
  // 批次 3b：B3b 闭包必须可达 pricing/index.ts 与 holidays/index.ts（经 ai-config → pricing → variables）。
  assert.ok(
    checked.includes('src/shared/ai/pricing/index.ts'),
    'B3b import 图必须到达 src/shared/ai/pricing/index.ts',
  );
  assert.ok(
    checked.includes('src/shared/ai/holidays/index.ts'),
    'B3b import 图必须到达 src/shared/ai/holidays/index.ts',
  );
  // 批次 3c：B3b 闭包实际可达 models/model-pricing/budget-config/aggregate-targets/billable-request
  // （.js 说明符解析到同路径 .ts；budget-forecast 无实际 import 边，不造生产 import）。
  for (const rel of [
    'src/shared/ai/models.ts',
    'src/shared/ai/model-pricing.ts',
    'src/shared/ai/budget-config.ts',
    'src/shared/ai/aggregate-targets.ts',
    'src/shared/ai/billable-request.ts',
  ]) {
    assert.ok(checked.includes(rel), `B3b import 图必须到达 ${rel}`);
  }
  // 批次 5b/5c/5d/5e/5f：b3b 121 个可达 .ts 必须在导入图中可达（清单见模块级 B3B_TS）；
  // 其余 2 个（resources/context、kind-info）单独登记为不可达，迁移总数 123 由 pilot 守。
  assertB3bTsReachable(checked);
  // 装配根静态 import 图同样不得携带旧 db/crypto/paths/门面；
  // B7 起 auth 只接受注入，不再有懒加载旧门面的动态 import。
  const composition = scanImportGraph([path.join(ROOT, 'src/composition/fastify-app.ts')]);
  assert.ok(composition.checked.length > checked.length, '装配根扫描范围应覆盖 B3b');
  assert.deepEqual(composition.forbidden, []);
  for (const rel of LEGACY_HTTP_PATHS) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), false, `${rel} 必须不存在`);
  }
  for (const rel of checked) {
    const source = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(/from\s+['"].*src\/db\.js['"]/.test(source), false, rel);
    assert.equal(/from\s+['"].*infra\/crypto\.js['"]/.test(source), false, rel);
    assert.equal(/from\s+['"].*infra\/paths\.js['"]/.test(source), false, rel);
  }
});
