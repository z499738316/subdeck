/* B3c-AC-08/AC-10：baseline 49 表、双 DATA_DIR 隔离、import 图、边界 diff、只读 GET。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Database } from 'node:sqlite';
import type { TestContext } from 'node:test';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { initDb } from '../src/platform/db.js';
import { closeB3c, createB3cApp, json, makeTempDir, waitFor } from './helpers/b3c-app.ts';
import { createFetchStub, createSubstoreStub, responseText } from './helpers/b3c-stubs.ts';
import { bookSource, seedBookSourceResource, seedUsageCounter } from './helpers/b3c-seed.ts';
import {
  assertLockfileDependencies,
  assertRuntimeDependencyGovernance,
} from './helpers/runtime-deps.ts';
import { FULL_CHAIN_TABLE_COUNT } from './helpers/structure-baseline.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AI_TOP_LEVEL_FILES = [
  'src/shared/ai/models.ts',
  'src/shared/ai/model-pricing.ts',
  'src/shared/ai/budget-config.ts',
  'src/shared/ai/budget-forecast.ts',
  'src/shared/ai/aggregate-targets.ts',
  'src/shared/ai/billable-request.ts',
];
// 批次 5h：b3c 递归 51/51 全部 .ts 必须可达（b3c 收口）。
const B3C_MIGRATED_FILES = [
  'src/modules/b3c/book-source/challenge.ts',
  'src/modules/b3c/book-source/constants.ts',
  'src/modules/b3c/book-source/execute.ts',
  'src/modules/b3c/book-source/export.ts',
  'src/modules/b3c/book-source/fetch.ts',
  'src/modules/b3c/book-source/notify.ts',
  'src/modules/b3c/book-source/outcome.ts',
  'src/modules/b3c/book-source/probe.ts',
  'src/modules/b3c/book-source/rows.ts',
  'src/modules/b3c/book-source/run.ts',
  'src/modules/b3c/book-source/service.ts',
  'src/modules/b3c/book-source/single.ts',
  'src/modules/b3c/book-source/universe.ts',
  'src/modules/b3c/book-source/views.ts',
  'src/modules/b3c/subscription/directory.ts',
  'src/modules/b3c/subscription/helpers.ts',
  'src/modules/b3c/subscription/item.ts',
  'src/modules/b3c/subscription/notify.ts',
  'src/modules/b3c/subscription/probe.ts',
  'src/modules/b3c/subscription/rows.ts',
  'src/modules/b3c/subscription/run.ts',
  'src/modules/b3c/subscription/service.ts',
  'src/modules/b3c/subscription/views.ts',
  'src/modules/b3c/ai/models.ts',
  'src/modules/b3c/ai/service.ts',
  'src/modules/b3c/ai/usage-export.ts',
  'src/modules/b3c/ai/usage.ts',
  'src/modules/b3c/ai/usage-keys.ts',
  'src/modules/b3c/check-run-view.ts',
  'src/modules/b3c/check-runs/service.ts',
  'src/modules/b3c/hash.ts',
  'src/modules/b3c/ids.ts',
  'src/modules/b3c/repository.ts',
  'src/modules/b3c/safe-url.ts',
  'src/modules/b3c/settings.ts',
  'src/modules/b3c/tvbox/channel-sample.ts',
  'src/modules/b3c/tvbox/constants.ts',
  'src/modules/b3c/tvbox/execute.ts',
  'src/modules/b3c/tvbox/fetch-domain.ts',
  'src/modules/b3c/tvbox/fetch.ts',
  'src/modules/b3c/tvbox/judge.ts',
  'src/modules/b3c/tvbox/live-parse.ts',
  'src/modules/b3c/tvbox/notify.ts',
  'src/modules/b3c/tvbox/outcome.ts',
  'src/modules/b3c/tvbox/preview.ts',
  'src/modules/b3c/tvbox/probe.ts',
  'src/modules/b3c/tvbox/rows.ts',
  'src/modules/b3c/tvbox/run.ts',
  'src/modules/b3c/tvbox/service.ts',
  'src/modules/b3c/tvbox/summary.ts',
  'src/modules/b3c/tvbox/targets.ts',
  'src/modules/b3c/tvbox/universe.ts',
];
const CHECK_TABLES = [
  'subscription_checks',
  'book_source_check_runs',
  'book_source_checks',
  'tvbox_check_runs',
  'tvbox_checks',
  'tvbox_live_channels',
];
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
type B3cContext = Omit<Awaited<ReturnType<typeof createB3cApp>>, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
};

function tableNames(db: Database) {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((row) => row.name)
    .sort();
}

async function makeApp(
  t: TestContext,
  dir: string,
  options: Record<string, unknown> = {},
): Promise<B3cContext> {
  const ctx = await createB3cApp({
    dataDir: dir,
    substoreClient: createSubstoreStub([]),
    fetchImpl: createFetchStub(() => responseText('ok')).fetchImpl,
    ...options,
  });
  t.after(() => closeB3c(ctx));
  return ctx;
}

function localImports(file: string, seen: Set<string>): void {
  if (seen.has(file)) return;
  seen.add(file);
  const source = fs.readFileSync(file, 'utf8');
  const specs = [
    ...source.matchAll(/^\s*(?:import|export)[\s\S]*?from\s+['"]([^'"]+)['"]/gm),
    ...source.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm),
    ...source.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g),
  ].map((match) => match[1]);
  for (const spec of specs) {
    if (!spec.startsWith('.')) continue;
    const resolved = path.resolve(path.dirname(file), spec);
    if (fs.existsSync(resolved)) localImports(resolved, seen);
    // TS ESM 写法：源码 `./x.js` 在磁盘上是 `./x.ts`；漏掉会让图在 shared 边界静默截断。
    else if (/\.js$/.test(resolved) && fs.existsSync(resolved.replace(/\.js$/, '.ts'))) {
      localImports(resolved.replace(/\.js$/, '.ts'), seen);
    }
  }
}

test('baseline 50 表 + 体检表初始 0 行 + 不新增表', async (t) => {
  const dir = makeTempDir();
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(tableNames(db).length, FULL_CHAIN_TABLE_COUNT);
  assert.equal(tableNames(db).includes('check_runs'), false);
  for (const table of CHECK_TABLES) {
    const countRow = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get();
    assert.ok(countRow);
    assert.equal(Number(countRow.n), 0, table);
  }
  const deliveryRow = db.prepare('SELECT COUNT(*) AS n FROM notification_deliveries').get();
  assert.ok(deliveryRow);
  assert.equal(Number(deliveryRow.n), 0);
});

test('双 DATA_DIR：A 的作业/导出在 B 不可见，A ID 在 B 404，表集合不变', async (t) => {
  const dirA = makeTempDir('subdeck-b3c-a-');
  const dirB = makeTempDir('subdeck-b3c-b-');
  t.after(() => {
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  });
  const a = await makeApp(t, dirA);
  const b = await makeApp(t, dirB);
  seedBookSourceResource(a.db, {
    name: 'A 合集',
    sources: [bookSource('A 源', 'https://a.example.test/s')],
  });
  seedBookSourceResource(b.db, {
    name: 'B 合集',
    sources: [bookSource('B 源', 'https://b.example.test/s')],
  });
  const createA = await a.request('POST', '/api/v1/check-runs', {
    body: { type: 'book-source', scope: { mode: 'all' } },
  });
  assert.equal(createA.statusCode, 202, createA.payload);
  const idA = json(createA).data.id;
  await waitFor(async () => {
    const body = json(await a.request('GET', `/api/v1/check-runs/${idA}`)).data;
    return body.status === 'finished' ? body : null;
  });
  const exportA = await a.request('GET', `/api/v1/check-runs/${idA}/export?format=csv`);
  assert.equal(exportA.statusCode, 200, exportA.payload);

  assert.deepEqual(json(await b.request('GET', '/api/v1/check-runs')).data, []);
  assert.equal(json(await b.request('GET', '/api/v1/book-source-checks')).data.length, 1);
  assert.equal(json(await b.request('GET', '/api/v1/book-source-checks')).data[0].name, 'B 源');
  assert.equal((await b.request('GET', `/api/v1/check-runs/${idA}`)).statusCode, 404);
  assert.equal(
    (await b.request('GET', `/api/v1/check-runs/${idA}/export?format=csv`)).statusCode,
    404,
  );

  const createB = await b.request('POST', '/api/v1/check-runs', {
    body: { type: 'book-source', scope: { mode: 'all' } },
  });
  const idB = json(createB).data.id;
  assert.equal((await a.request('GET', `/api/v1/check-runs/${idB}`)).statusCode, 404);

  const createAudit = a.db
    .prepare("SELECT request_id FROM audit_logs WHERE action = 'check_run.create'")
    .get();
  assert.ok(createAudit);
  assert.ok(createAudit.request_id);
  assert.equal(createA.headers['x-request-id'], createAudit.request_id);
  const aDeliveryRow = a.db.prepare('SELECT COUNT(*) AS n FROM notification_deliveries').get();
  assert.ok(aDeliveryRow);
  assert.equal(Number(aDeliveryRow.n), 0);
  assert.equal(tableNames(a.db).length, FULL_CHAIN_TABLE_COUNT);
  assert.equal(tableNames(b.db).length, FULL_CHAIN_TABLE_COUNT);
});

test('GET /ai/usage 只读：不删不改计数、不写 aggregates/resources/settings', async (t) => {
  const dir = makeTempDir('subdeck-b3c-ai-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ctx = await makeApp(t, dir);
  const now = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  ctx.db
    .prepare(
      `INSERT INTO aggregates (slug, name, collection, kind, config, created_at, updated_at)
       VALUES ('a', 'A', 'x', 'ai', ?, '2026-01-01', '2026-01-01')`,
    )
    .run(JSON.stringify({ budget: { enabled: true, dailyCost: 1 } }));
  const aggregateRow = ctx.db.prepare('SELECT id FROM aggregates').get();
  assert.ok(aggregateRow);
  const aggregateId = Number(aggregateRow.id);
  seedUsageCounter(ctx.db, { scopeId: aggregateId, periodKey: now, values: { cost: 1 } });
  seedUsageCounter(ctx.db, { scopeId: aggregateId, periodKey: '2024-01-01', values: { cost: 9 } });
  const snapshot = ctx.db.prepare('SELECT * FROM ai_usage_counters ORDER BY period_key').all();
  const settings = ctx.db.prepare('SELECT * FROM settings ORDER BY key').all();
  const resources = ctx.db.prepare('SELECT * FROM resources ORDER BY id').all();
  const res = await ctx.request('GET', '/api/v1/ai/usage');
  assert.equal(res.statusCode, 200, res.payload);
  assert.deepEqual(
    ctx.db.prepare('SELECT * FROM ai_usage_counters ORDER BY period_key').all(),
    snapshot,
  );
  assert.deepEqual(ctx.db.prepare('SELECT * FROM settings ORDER BY key').all(), settings);
  assert.deepEqual(ctx.db.prepare('SELECT * FROM resources ORDER BY id').all(), resources);
});

// 批次 5g：23 个 b3c 子目录 .ts 必须全部可达（roots 收 .ts，不静默缩水）。
function assertTargetsReachable(reached: string[], targets: string[]) {
  for (const targetRel of targets) {
    assert.ok(reached.includes(targetRel), `B3c import 图必须到达 ${targetRel}`);
  }
}

test('import 图：新组合根/路由/服务不命中旧 db/crypto/paths/门面/AI 服务', () => {
  const roots = [
    'src/composition/b3c-services.ts',
    'src/http/fastify/routes/b3c-check-runs-routes.ts',
    'src/http/fastify/routes/b3c-check-view-routes.ts',
    'src/http/fastify/routes/b3c-ai-routes.ts',
    ...fs
      .readdirSync(path.join(ROOT, 'src/modules/b3c'), { recursive: true })
      // 批次 5g：roots 必须同时收 .ts，否则 book-source/subscription 23 个文件在 import 图静默消失。
      .filter((name) => {
        const text = String(name);
        return text.endsWith('.js') || text.endsWith('.ts');
      })
      .map((name) => path.join('src/modules/b3c', String(name))),
  ];
  const seen: Set<string> = new Set();
  for (const root of roots) localImports(path.join(ROOT, root), seen);
  const forbidden = [
    'src/db.js',
    'src/infra/crypto.js',
    'src/infra/paths.js',
    'src/subscription-checks.js',
    'src/book-source-checks.js',
    'src/tvbox-checks.js',
    'src/notifications.js',
    'src/modules/ai-gateway/service.js',
    'src/modules/ai-gateway/usage/report.js',
    'src/modules/ai-gateway/usage/counters.js',
    'src/modules/ai-gateway/usage/budget.js',
    'src/modules/ai-gateway/fetch-models.js',
    'src/modules/ai-gateway/upstream-keys.js',
  ];
  const rel = (file: string) => path.relative(ROOT, file).split(path.sep).join('/');
  const hits = [...seen].map(rel).filter((file) => forbidden.includes(file));
  assert.deepEqual(hits, []);
  assert.ok([...seen].length > 20);
  // 批次 2：相对 .js 说明符必须解析到 shared 顶层 .ts，证明图未在 shared 边界截断。
  assert.ok(
    [...seen].map(rel).some((file) => file.startsWith('src/shared/') && file.endsWith('.ts')),
    'B3c import 图必须到达 shared 顶层 .ts',
  );
  // 批次 3a：B3c 闭包必须可达 protocol/index.ts（不伪造边，按实际 import 取证）。
  assert.ok(
    [...seen].map(rel).includes('src/shared/ai/protocol/index.ts'),
    'B3c import 图必须到达 src/shared/ai/protocol/index.ts',
  );
  // 批次 3b：B3c 闭包必须可达 pricing/index.ts 与 holidays/index.ts（经 ai-config → pricing → variables）。
  assert.ok(
    [...seen].map(rel).includes('src/shared/ai/pricing/index.ts'),
    'B3c import 图必须到达 src/shared/ai/pricing/index.ts',
  );
  assert.ok(
    [...seen].map(rel).includes('src/shared/ai/holidays/index.ts'),
    'B3c import 图必须到达 src/shared/ai/holidays/index.ts',
  );
  // 批次 3c：B3c 闭包实际可达 ai 顶层 6 个 .ts（.js 说明符解析到同路径 .ts）。
  const reached = [...seen].map(rel);
  assertTargetsReachable(reached, AI_TOP_LEVEL_FILES);
  assertTargetsReachable(reached, B3C_MIGRATED_FILES);
});

test('B7：旧 HTTP/旧 DB 路径不存在；package 依赖治理不变', () => {
  // B7 删除旧 HTTP/旧 DB；src/infra/{crypto,paths} 按 01 §5.1 保留并受 import 图守卫约束。
  const removed = [
    'src/http/routes',
    'src/http/server.js',
    'src/http/router.js',
    'src/http/static.js',
    'src/http/body.js',
    'src/http/response.js',
    'src/http/middleware',
    'src/db.js',
    'src/db',
  ];
  for (const rel of removed) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), false, `${rel} 必须不存在`);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  assertRuntimeDependencyGovernance(pkg, 'package.json');
  assertLockfileDependencies(pkg, lock, 'package-lock.json');
});

test('app.close 后临时目录可删除且无 secret.key 外泄', async () => {
  const dir = makeTempDir('subdeck-b3c-clean-');
  const ctx = await createB3cApp({
    dataDir: dir,
    substoreClient: createSubstoreStub([]),
    fetchImpl: createFetchStub(() => responseText('ok')).fetchImpl,
  });
  assert.ok(fs.existsSync(path.join(dir, 'secret.key')));
  await closeB3c({ ...ctx, ownsDir: false });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(fs.existsSync(dir), false);
});
