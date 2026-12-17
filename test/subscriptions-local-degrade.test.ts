/*
 * B3 订阅本地降级可靠性（AC-13 / R22）：
 * - 引擎不可达/未配置：本地可定位订阅读写启停成功并带降级提示，编辑 503 不半写；
 * - 删除本地降级完成 + 待清理标记/响应头，恢复后对账清理、同名重建不误删；
 * - 引擎可达但删除失败（非 404）保留待清理，404 视为完成；未知 ID 503。
 * 临时 DATA_DIR + 本机 Sub-Store 桩；不访问外网/生产。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import {
  auditRows,
  closeB3b,
  createB3bApp,
  hiddenAggregateCount,
  json,
  tableCount,
} from './helpers/b3b-app.ts';
import { startSubstoreStub } from './helpers/b3b-stubs.ts';
import { subscriptionIdForName } from '../src/modules/b3b/subscription-id.js';
import { insertCheckRow } from '../src/modules/b3c/subscription/rows.js';
import {
  readPendingCleanup,
  writePendingCleanup,
} from '../src/modules/b3b/subscriptions/repository.js';
import {
  seedAggregate,
  seedSubscriptionAccessToken,
  seedSubscriptionState,
} from './helpers/b3b-seed.ts';

type BaseContext = Awaited<ReturnType<typeof createB3bApp>>;
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  ifMatch?: string | string[];
};
type Context = Omit<BaseContext, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
};

const PENDING_KEY = 'subscription_engine_cleanup_v1';

function idOf(name: string) {
  return subscriptionIdForName(name);
}

function secretRow(ctx: Context, table: string, name: string) {
  return ctx.db.prepare(`SELECT * FROM ${table} WHERE name = ?`).get(name);
}

function destructiveRequests(requests: Array<{ method: string | undefined; path: string }>) {
  return requests.filter((item) => item.method !== 'GET' && item.method !== 'HEAD');
}

function pendingMeta(ctx: Context): string {
  const row = ctx.db.prepare('SELECT value FROM app_meta WHERE key = ?').get(PENDING_KEY) as
    { value: string } | undefined;
  return row?.value || '';
}

async function setup(t: TestContext) {
  const stub = await startSubstoreStub({ subscriptions: [] });
  const ctx = (await createB3bApp({ substoreBaseUrl: stub.url })) as Context;
  t.after(async () => {
    await closeB3b(ctx);
    await stub.close();
  });
  return { ctx, stub };
}

async function createSubscription(ctx: Context, name: string, token: string) {
  const res = await ctx.request('POST', '/api/v1/subscriptions', {
    body: {
      name,
      source: 'remote',
      url: `https://sub.example.test/${encodeURIComponent(name)}`,
      accessToken: token,
    },
  });
  assert.equal(res.statusCode, 201, res.payload);
  return json(res).data.subscription;
}

async function createProfileSignal(ctx: Context, name: string) {
  const res = await ctx.request('POST', '/api/v1/aggregates', {
    body: {
      name,
      slug: `profile-${name.toLowerCase()}`,
      kind: 'profile',
      accessToken: 'profile-token-r22-0001',
      config: {
        subscriptions: [name],
        rules: [],
        groups: [
          { name: 'AUTO', type: 'url-test', members: [{ type: 'subscription', name }] },
          {
            name: 'PROXY',
            type: 'select',
            members: [
              { type: 'group', name: 'AUTO' },
              { type: 'builtin', name: 'DIRECT' },
            ],
          },
        ],
        settings: {},
        final: 'PROXY',
      },
    },
  });
  assert.equal(res.statusCode, 201, res.payload);
  return json(res).data.aggregate.id as number;
}

async function setupLocalDegrade(t: TestContext) {
  const { ctx, stub } = await setup(t);
  const tokenA = 'token-a-0123456789';
  const subA = await createSubscription(ctx, 'A', tokenA);
  const linkA = await ctx.request('POST', `/api/v1/subscriptions/${subA.id}/actions/create-link`, {
    body: {},
  });
  assert.equal(linkA.statusCode, 200, linkA.payload);
  const linkId = Number(json(linkA).data.link.id);
  await ctx.request('PUT', `/api/v1/subscriptions/${subA.id}/enabled`, {
    body: { enabled: true },
  });
  const profileId = await createProfileSignal(ctx, 'A');
  const aggregateRes = await ctx.request('POST', '/api/v1/aggregates', {
    body: { name: 'Ref A', slug: 'ref-a', kind: 'substore', config: { subscriptions: ['A'] } },
  });
  assert.equal(aggregateRes.statusCode, 201, aggregateRes.payload);
  const refAggId = json(aggregateRes).data.aggregate.id as number;
  ctx.db
    .prepare(
      `INSERT INTO subscription_content_cache (aggregate_id, format_id, signature, content, cached_at)
       VALUES (?, 'mihomo', 'sig', 'cached', ?)`,
    )
    .run(refAggId, new Date().toISOString());
  ctx.db
    .prepare(
      `INSERT INTO subscription_checks (subscription_name, status, checked_at, created_at)
       VALUES ('A', 'ok', ?, ?)`,
    )
    .run(new Date().toISOString(), new Date().toISOString());
  stub.state.failure = { status: 500, body: 'engine down' };
  stub.requests.splice(0);
  return { ctx, stub, subA, tokenA, linkId, profileId, refAggId };
}

async function assertLocalDeletePending(
  scenario: Awaited<ReturnType<typeof setupLocalDegrade>>,
): Promise<void> {
  const { ctx, stub, subA, tokenA, linkId, profileId, refAggId } = scenario;
  // 删除 A（引擎不可达）：本地完成 + 待清理头，不丢其它配置/引用。
  stub.requests.splice(0);
  const refRowBefore = ctx.db
    .prepare('SELECT config, revision FROM aggregates WHERE id = ?')
    .get(refAggId);
  const removed = await ctx.request('DELETE', `/api/v1/subscriptions/${subA.id}`);
  assert.equal(removed.statusCode, 204, removed.payload);
  assert.equal(removed.headers['x-subdeck-engine-sync'], 'pending');
  assert.equal(secretRow(ctx, 'subscription_states', 'A'), undefined);
  assert.equal(secretRow(ctx, 'subscription_access_tokens', 'A'), undefined);
  assert.equal(
    (
      ctx.db
        .prepare("SELECT COUNT(*) AS n FROM subscription_checks WHERE subscription_name = 'A'")
        .get() as { n: number }
    ).n,
    0,
  );
  assert.equal(ctx.db.prepare('SELECT * FROM aggregates WHERE id = ?').get(linkId), undefined);
  assert.equal(hiddenAggregateCount(ctx.db), 0);
  const profile = ctx.db.prepare('SELECT config FROM aggregates WHERE id = ?').get(profileId) as {
    config: string;
  };
  const profileConfig = JSON.parse(profile.config) as {
    subscriptions: unknown[];
    groups: Array<{ members: Array<{ name: string }> }>;
  };
  assert.deepEqual(profileConfig.subscriptions, []);
  assert.equal(
    profileConfig.groups.some((group) => group.members.some((member) => member.name === 'A')),
    false,
  );
  assert.deepEqual(
    ctx.db.prepare('SELECT config, revision FROM aggregates WHERE id = ?').get(refAggId),
    refRowBefore,
    '普通订阅聚合成员引用/revision 保持原样',
  );
  const cacheLeft = ctx.db
    .prepare('SELECT COUNT(*) AS n FROM subscription_content_cache WHERE aggregate_id = ?')
    .get(refAggId) as { n: number };
  assert.equal(cacheLeft.n, 0, '引用聚合快照清空');
  assert.deepEqual(destructiveRequests(stub.requests), [], '不可达时不得发破坏性请求');
  const pending = pendingMeta(ctx);
  assert.ok(pending.includes('A'));
  assert.ok(!pending.includes(tokenA));
  assert.ok(!pending.includes('https://'));
  const deleteAudit = auditRows(ctx.db, 'subscription.delete').at(-1);
  assert.ok(deleteAudit);
  assert.equal(JSON.parse(deleteAudit.detail).engineSync, 'pending');
  assert.ok(!String(deleteAudit.detail).includes(tokenA));
}

test('AC-13 引擎不可达时启停本地成功并返回降级提示与本地概览', async (t) => {
  const scenario = await setupLocalDegrade(t);
  const { ctx, stub, subA, linkId } = scenario;
  // 启停 A：本地成功 + 明确降级提示；只读探测，不发破坏性请求。
  const toggled = await ctx.request('PUT', `/api/v1/subscriptions/${subA.id}/enabled`, {
    body: { enabled: false },
  });
  assert.equal(toggled.statusCode, 200, toggled.payload);
  const toggledSub = json(toggled).data.subscription;
  assert.equal(toggledSub.enabled, false);
  assert.equal(toggledSub.link.id, linkId);
  assert.equal(toggledSub.hasAccessToken, true);
  assert.deepEqual(json(toggled).data.warnings, ['engine_unavailable_local_only']);
  const stateRow = secretRow(ctx, 'subscription_states', 'A') as {
    name: string;
    enabled: number;
  };
  assert.equal(stateRow.name, 'A');
  assert.equal(stateRow.enabled, 0);
  assert.deepEqual(destructiveRequests(stub.requests), []);
  const enableAudits = auditRows(ctx.db, 'subscription.disable');
  assert.equal(enableAudits.length, 1);
  assert.equal(JSON.parse(enableAudits[0].detail).localOnly, true);

  // 概览：引擎不可达仍返回本地可显示项与本地状态字段。
  const overview = await ctx.request('GET', '/api/v1/subscriptions/overview');
  assert.equal(overview.statusCode, 200, overview.payload);
  const ov = json(overview).data;
  assert.equal(ov.configured, true);
  assert.equal(ov.reachable, false);
  assert.equal(ov.error, '无法连接订阅引擎');
  assert.ok(
    ov.subscriptions.some(
      (item: { name: string; enabled: boolean }) => item.name === 'A' && item.enabled === false,
    ),
  );
});

test('AC-13 引擎不可达时编辑 503 不半写；未知 ID 操作 503 不写状态', async (t) => {
  const scenario = await setupLocalDegrade(t);
  const { ctx, stub, subA, linkId, profileId } = scenario;
  // 编辑 A：明确可恢复 503，不半写任何本地状态/令牌/隐藏链接/审计。
  const beforeEdit = {
    state: secretRow(ctx, 'subscription_states', 'A'),
    token: secretRow(ctx, 'subscription_access_tokens', 'A'),
    hidden: ctx.db.prepare('SELECT * FROM aggregates WHERE id = ?').get(linkId),
    profile: ctx.db.prepare('SELECT config, revision FROM aggregates WHERE id = ?').get(profileId),
    audits: tableCount(ctx.db, 'audit_logs'),
  };
  const edit = await ctx.request('PUT', `/api/v1/subscriptions/${subA.id}`, {
    body: { displayName: 'Should Not Save', url: 'https://sub.example.test/changed' },
  });
  assert.equal(edit.statusCode, 503, edit.payload);
  assert.equal(json(edit).error.code, 'unavailable');
  assert.match(json(edit).error.message, /订阅引擎不可达/);
  assert.match(json(edit).error.message, /修改未保存/);
  assert.deepEqual(secretRow(ctx, 'subscription_states', 'A'), beforeEdit.state);
  assert.deepEqual(secretRow(ctx, 'subscription_access_tokens', 'A'), beforeEdit.token);
  assert.deepEqual(
    ctx.db.prepare('SELECT * FROM aggregates WHERE id = ?').get(linkId),
    beforeEdit.hidden,
  );
  assert.deepEqual(
    ctx.db.prepare('SELECT config, revision FROM aggregates WHERE id = ?').get(profileId),
    beforeEdit.profile,
  );
  assert.equal(tableCount(ctx.db, 'audit_logs'), beforeEdit.audits);
  assert.deepEqual(destructiveRequests(stub.requests), []);

  // 未知 ID：启停/编辑/删除均 503，不写状态。
  const unknownId = idOf('unknown-sub');
  const statesBefore = tableCount(ctx.db, 'subscription_states');
  for (const [method, url, body] of [
    ['PUT', `/api/v1/subscriptions/${unknownId}/enabled`, { enabled: true }],
    ['PUT', `/api/v1/subscriptions/${unknownId}`, { displayName: 'x' }],
    ['DELETE', `/api/v1/subscriptions/${unknownId}`, undefined],
  ] as Array<[string, string, unknown]>) {
    const res = await ctx.request(method, url, body === undefined ? {} : { body });
    assert.equal(res.statusCode, 503, `${method} ${url}: ${res.payload}`);
    assert.equal(json(res).error.code, 'unavailable');
  }
  assert.equal(tableCount(ctx.db, 'subscription_states'), statesBefore);
  assert.deepEqual(destructiveRequests(stub.requests), []);
});

test('AC-13 引擎不可达删除本地完成并待清理；恢复后同名重建不误删', async (t) => {
  const scenario = await setupLocalDegrade(t);
  const { ctx, stub } = scenario;
  await assertLocalDeletePending(scenario);
  // 引擎恢复后同名重建：先清理旧引擎副本，不误删新建同名订阅。
  stub.state.failure = null;
  stub.requests.splice(0);
  const recreated = await ctx.request('POST', '/api/v1/subscriptions', {
    body: {
      name: 'A',
      displayName: 'A Recreated',
      source: 'remote',
      url: 'https://sub.example.test/recreated',
      accessToken: 'new-token-a-0123456789',
    },
  });
  assert.equal(recreated.statusCode, 201, recreated.payload);
  const engineA = stub.state.subscriptions.filter((item) => item.name === 'A');
  assert.equal(engineA.length, 1, '旧待清理不得误删同名新建');
  assert.equal(engineA[0].url, 'https://sub.example.test/recreated');
  const deleteRequests = stub.requests.filter(
    (item) => item.method === 'DELETE' && item.path === '/api/sub/A',
  );
  assert.equal(deleteRequests.length, 1, '恢复后先清理旧引擎副本再创建');
  assert.equal(pendingMeta(ctx), '');
  const overviewAfter = await ctx.request('GET', '/api/v1/subscriptions/overview');
  assert.equal(overviewAfter.statusCode, 200, overviewAfter.payload);
  const names = json(overviewAfter).data.subscriptions.map((item: { name: string }) => item.name);
  assert.ok(names.includes('A'));
  assert.ok(
    !stub.requests.some(
      (item) =>
        item.method === 'DELETE' &&
        item.path === '/api/sub/A' &&
        stub.state.subscriptions.length === 0,
    ),
  );

  // 引擎恢复后本地启停状态保持，不被引擎数据覆盖。
  const disabledAgain = await ctx.request('PUT', `/api/v1/subscriptions/${idOf('A')}/enabled`, {
    body: { enabled: false },
  });
  assert.equal(disabledAgain.statusCode, 200, disabledAgain.payload);
  const listAfter = await ctx.request('GET', '/api/v1/subscriptions');
  assert.equal(listAfter.statusCode, 200, listAfter.payload);
  const listed = json(listAfter).data.find((item: { name: string }) => item.name === 'A');
  assert.ok(listed);
  assert.equal(listed.enabled, false);
});

test('AC-13 引擎可达但删除 404 视为完成；删除 500 保留待清理并在恢复后对账', async (t) => {
  const { ctx, stub } = await setup(t);
  await createSubscription(ctx, 'C', 'token-c-0123456789');
  await createSubscription(ctx, 'D', 'token-d-0123456789');
  await ctx.request('PUT', `/api/v1/subscriptions/${idOf('C')}/enabled`, {
    body: { enabled: true },
  });
  // 删除 404：引擎列表/删除均不存在该副本（本地有记录）→ 本地完成且不标 pending。
  stub.state.subscriptions = stub.state.subscriptions.filter((item) => item.name !== 'D');
  stub.requests.splice(0);
  const deletedD = await ctx.request('DELETE', `/api/v1/subscriptions/${idOf('D')}`);
  assert.equal(deletedD.statusCode, 204, deletedD.payload);
  assert.equal(deletedD.headers['x-subdeck-engine-sync'], undefined);
  assert.equal(secretRow(ctx, 'subscription_access_tokens', 'D'), undefined);
  assert.equal(pendingMeta(ctx), '');
  assert.equal(
    stub.requests.some((item) => item.method === 'DELETE' && item.path === '/api/sub/D'),
    false,
    '引擎已无副本时 404 视为完成',
  );
  // 引擎可达但 DELETE 返回 500：本地完成 + 待清理头；引擎恢复后对账清理。
  stub.state.failure = {
    status: 500,
    body: 'delete failed',
    method: 'DELETE',
    pathPrefix: '/api/sub/',
  };
  const deletedC = await ctx.request('DELETE', `/api/v1/subscriptions/${idOf('C')}`);
  assert.equal(deletedC.statusCode, 204, deletedC.payload);
  assert.equal(deletedC.headers['x-subdeck-engine-sync'], 'pending');
  assert.equal(secretRow(ctx, 'subscription_states', 'C'), undefined);
  assert.equal(secretRow(ctx, 'subscription_access_tokens', 'C'), undefined);
  assert.ok(
    stub.state.subscriptions.some((item) => item.name === 'C'),
    '引擎副本暂留',
  );
  assert.ok(pendingMeta(ctx).includes('C'));
  stub.state.failure = null;
  stub.requests.splice(0);
  const list = await ctx.request('GET', '/api/v1/subscriptions');
  assert.equal(list.statusCode, 200, list.payload);
  assert.ok(
    stub.requests.some((item) => item.method === 'DELETE' && item.path === '/api/sub/C'),
    '恢复后对账删除待清理引擎副本',
  );
  assert.equal(
    stub.state.subscriptions.some((item) => item.name === 'C'),
    false,
  );
  assert.equal(
    json(list).data.some((item: { name: string }) => item.name === 'C'),
    false,
  );
  assert.equal(pendingMeta(ctx), '');
  // 引擎可达但未知 ID：保持 404。
  const unknown = await ctx.request('DELETE', `/api/v1/subscriptions/${idOf('never')}`);
  assert.equal(unknown.statusCode, 404, unknown.payload);
});

function checkRowCount(ctx: Context, name: string): number {
  return Number(
    (
      ctx.db
        .prepare('SELECT COUNT(*) AS n FROM subscription_checks WHERE subscription_name = ?')
        .get(name) as { n: number }
    ).n,
  );
}

type DegradeStub = Awaited<ReturnType<typeof setup>>['stub'];

async function assertPendingHiddenFromB3c(
  ctx: Context,
  stub: DegradeStub,
  subscriptionId: string,
): Promise<void> {
  stub.requests.splice(0);
  const overview = await ctx.request('GET', '/api/v1/subscription-checks/overview');
  assert.equal(overview.statusCode, 200, overview.payload);
  assert.deepEqual(json(overview).data, []);
  assert.equal(json(overview).meta.summary.total, 0);
  const detail = await ctx.request('GET', `/api/v1/subscription-checks/${subscriptionId}`);
  assert.equal(detail.statusCode, 404, detail.payload);
  const emptyRun = await ctx.request('POST', '/api/v1/check-runs', {
    body: { type: 'subscription', scope: { mode: 'all' } },
  });
  assert.equal(emptyRun.statusCode, 409, emptyRun.payload);
  assert.equal(json(emptyRun).error.code, 'check_scope_empty');
  const selectedRun = await ctx.request('POST', '/api/v1/check-runs', {
    body: { type: 'subscription', scope: { mode: 'selected', subscriptionIds: [subscriptionId] } },
  });
  assert.equal(selectedRun.statusCode, 422, selectedRun.payload);
  const inserted = insertCheckRow(ctx.db, {
    name: 'A',
    displayName: 'A',
    trigger: 'check_run',
    status: 'ok',
    errorKind: '',
    host: '',
    contentType: '',
    signature: 'sig-pending',
    userinfo: { upload: null, download: null, total: null, expire: null, userinfoPresent: false },
  });
  assert.equal(inserted, 0);
  assert.equal(checkRowCount(ctx, 'A'), 0, '待清理名称不得写体检记录复活本地订阅');
  ctx.db
    .prepare(
      `INSERT INTO subscription_checks (subscription_name, status, checked_at, created_at)
       VALUES ('A', 'ok', ?, ?)`,
    )
    .run(new Date().toISOString(), new Date().toISOString());
}

async function assertPendingRecovered(ctx: Context, stub: DegradeStub): Promise<void> {
  stub.state.failure = null;
  stub.requests.splice(0);
  const recovered = await ctx.request('GET', '/api/v1/subscription-checks/overview');
  assert.equal(recovered.statusCode, 200, recovered.payload);
  assert.deepEqual(json(recovered).data, []);
  assert.ok(
    stub.requests.some((item) => item.method === 'DELETE' && item.path === '/api/sub/A'),
    '恢复后先对账删除待清理引擎副本',
  );
  assert.equal(
    stub.state.subscriptions.some((item) => item.name === 'A'),
    false,
  );
  assert.equal(pendingMeta(ctx), '');
  assert.equal(checkRowCount(ctx, 'A'), 0);
  assert.equal(secretRow(ctx, 'subscription_states', 'A'), undefined);
  assert.equal(secretRow(ctx, 'subscription_access_tokens', 'A'), undefined);
}

test('SEC-B3-06 待清理已删订阅在 b3c 概览/详情/体检前对账过滤，恢复后清理且不复活', async (t) => {
  const { ctx, stub } = await setup(t);
  const subA = await createSubscription(ctx, 'A', 'token-a-pending-0123456789');
  const initial = await ctx.request('GET', '/api/v1/subscription-checks/overview');
  assert.equal(initial.statusCode, 200, initial.payload);
  assert.deepEqual(
    json(initial).data.map((item: { name: string }) => item.name),
    ['A'],
  );
  stub.state.failure = {
    status: 500,
    body: 'delete failed',
    method: 'DELETE',
    pathPrefix: '/api/sub/',
  };
  const removed = await ctx.request('DELETE', `/api/v1/subscriptions/${subA.id}`);
  assert.equal(removed.statusCode, 204, removed.payload);
  assert.equal(removed.headers['x-subdeck-engine-sync'], 'pending');
  assert.ok(stub.state.subscriptions.some((item) => item.name === 'A'));
  assert.ok(pendingMeta(ctx).includes('A'));
  await assertPendingHiddenFromB3c(ctx, stub, subA.id);
  await assertPendingRecovered(ctx, stub);
});

test('SEC-B3-06 待删名单上限有界：保留最近 2000 项', async (t) => {
  const { ctx } = await setup(t);
  const names = Array.from(
    { length: 2005 },
    (_, index) => `pending-${String(index + 1).padStart(4, '0')}`,
  );
  writePendingCleanup(ctx.db, { names, hiddenIds: [] }, new Date().toISOString());
  const state = readPendingCleanup(ctx.db);
  assert.equal(state.names.length, 2000);
  assert.equal(state.names[0], 'pending-0006');
  assert.equal(state.names[state.names.length - 1], 'pending-2005');
});

type ReconcileResult = { reachable: boolean; removed: number; pending: boolean };

async function runReconcileAll(ctx: Context): Promise<ReconcileResult> {
  const services = (
    ctx.app as unknown as {
      services?: { b3b?: { subscriptions?: { reconcileAll?: () => Promise<ReconcileResult> } } };
    }
  ).services;
  const reconcile = services?.b3b?.subscriptions?.reconcileAll;
  assert.equal(typeof reconcile, 'function', '缺少 subscriptions.reconcileAll');
  return (reconcile as () => Promise<ReconcileResult>)();
}

function seedGhostSubscription(ctx: Context, name: string, slug: string, token: string): void {
  seedSubscriptionState(ctx.db, name, 1);
  seedSubscriptionAccessToken(ctx.db, ctx.key as Buffer, name, token);
  ctx.db
    .prepare(
      `INSERT INTO subscription_checks (subscription_name, status, checked_at, created_at)
       VALUES (?, 'ok', ?, ?)`,
    )
    .run(name, new Date().toISOString(), new Date().toISOString());
  if (slug) {
    seedAggregate(ctx.db, {
      slug,
      name: `${slug} · 订阅链接`,
      kind: 'substore',
      hidden: 1,
      config: JSON.stringify({ subscriptions: [name] }),
    });
  }
}

function ghostStateExists(ctx: Context, name: string): boolean {
  return Boolean(secretRow(ctx, 'subscription_states', name));
}

function ghostCheckCount(ctx: Context, name: string): number {
  return Number(
    (
      ctx.db
        .prepare('SELECT COUNT(*) AS n FROM subscription_checks WHERE subscription_name = ?')
        .get(name) as { n: number }
    ).n,
  );
}

test('AC-05 引擎可达对账：清理幽灵 state/token/隐藏链接/体检记录，保留引擎存在订阅', async (t) => {
  const { ctx, stub } = await setup(t);
  stub.state.subscriptions = [
    { name: 'live', source: 'remote', url: 'https://sub.example.test/live' },
  ];
  seedSubscriptionState(ctx.db, 'live', 1);
  seedGhostSubscription(ctx, 'ghost', 'ghost-link-1', 'ghost-token-0123456789');
  const result = await runReconcileAll(ctx);
  assert.equal(result.reachable, true);
  assert.ok(result.removed >= 1);
  assert.equal(ghostStateExists(ctx, 'ghost'), false, '幽灵 state 清理');
  assert.equal(secretRow(ctx, 'subscription_access_tokens', 'ghost'), undefined, '幽灵 token 清理');
  assert.equal(ghostCheckCount(ctx, 'ghost'), 0, '幽灵体检记录清理');
  assert.equal(
    Number(
      (
        ctx.db
          .prepare("SELECT COUNT(*) AS n FROM aggregates WHERE slug = 'ghost-link-1'")
          .get() as {
          n: number;
        }
      ).n,
    ),
    0,
    '幽灵隐藏链接聚合清理',
  );
  assert.equal(ghostStateExists(ctx, 'live'), true, '引擎存在订阅保留');
});

test('AC-05 引擎不可达对账：零删除零异常，保留本地幽灵与待清理状态', async (t) => {
  const { ctx, stub } = await setup(t);
  seedGhostSubscription(ctx, 'ghost-down', 'ghost-down-link', 'ghost-down-token-012345');
  stub.state.failure = { status: 500, body: 'engine down' };
  const result = await runReconcileAll(ctx);
  assert.equal(result.reachable, false);
  assert.equal(result.removed, 0);
  assert.equal(ghostStateExists(ctx, 'ghost-down'), true, '不可达不得删除 state');
  assert.ok(secretRow(ctx, 'subscription_access_tokens', 'ghost-down'), '不可达不得删除 token');
  assert.equal(ghostCheckCount(ctx, 'ghost-down'), 1, '不可达不得删除体检');
  assert.equal(
    Number(
      (
        ctx.db
          .prepare("SELECT COUNT(*) AS n FROM aggregates WHERE slug = 'ghost-down-link'")
          .get() as { n: number }
      ).n,
    ),
    1,
    '不可达不得删除隐藏链接',
  );
});

test('AC-05 多成员隐藏聚合幽灵清理：只移除幽灵成员并保留有效订阅与聚合', async (t) => {
  const { ctx, stub } = await setup(t);
  stub.state.subscriptions = [
    { name: 'live', source: 'remote', url: 'https://sub.example.test/live' },
  ];
  seedSubscriptionState(ctx.db, 'live', 1);
  seedSubscriptionAccessToken(ctx.db, ctx.key as Buffer, 'live', 'live-token-0123456789');
  seedGhostSubscription(ctx, 'ghost-member', '', 'ghost-member-token-0123');
  const hiddenId = seedAggregate(ctx.db, {
    slug: 'multi-hidden-link',
    name: '多成员隐藏链接',
    kind: 'substore',
    hidden: 1,
    config: JSON.stringify({ subscriptions: ['live', 'ghost-member'] }),
    access_token: 'multi-hidden-token-0001',
  });
  const keysBefore = tableCount(ctx.db, 'aggregate_access_keys');
  const result = await runReconcileAll(ctx);
  assert.equal(result.reachable, true);
  assert.ok(result.removed >= 1);
  const row = ctx.db
    .prepare('SELECT id, config, revision FROM aggregates WHERE id = ?')
    .get(hiddenId) as { id: number; config: string; revision: number } | undefined;
  assert.ok(row, '同时引用有效订阅的隐藏聚合不得整删');
  const config = JSON.parse(row.config) as { subscriptions: string[] };
  assert.deepEqual(config.subscriptions, ['live'], '仅移除幽灵成员');
  assert.equal(row.revision, 2, '配置变更递增 revision');
  assert.equal(tableCount(ctx.db, 'aggregate_access_keys'), keysBefore, '保留隐藏链接密钥');
  assert.equal(ghostStateExists(ctx, 'ghost-member'), false);
  assert.equal(
    Number(
      (
        ctx.db
          .prepare(
            "SELECT COUNT(*) AS n FROM aggregates WHERE hidden = 1 AND config LIKE '%ghost-member%'",
          )
          .get() as { n: number }
      ).n,
    ),
    0,
  );
  assert.equal(
    stub.requests.some(
      (item) =>
        item.method === 'DELETE' && item.path === `/api/collection/__subdeck_agg_${hiddenId}`,
    ),
    false,
    '不得删除仍有有效成员的隐藏聚合引擎集合',
  );
});

test('AC-05 幽灵隐藏链接引擎集合清理失败：pending 保留并在下次对账重试成功', async (t) => {
  const { ctx, stub } = await setup(t);
  stub.state.subscriptions = [
    { name: 'live', source: 'remote', url: 'https://sub.example.test/live' },
  ];
  seedSubscriptionState(ctx.db, 'live', 1);
  seedSubscriptionAccessToken(ctx.db, ctx.key as Buffer, 'live', 'live-token-0123456789');
  seedGhostSubscription(ctx, 'ghost-pending', 'ghost-pending-link', 'ghost-pending-token-0123');
  const hidden = ctx.db
    .prepare("SELECT id FROM aggregates WHERE slug = 'ghost-pending-link'")
    .get() as { id: number };
  stub.requests.splice(0);
  stub.state.failure = { method: 'DELETE', pathPrefix: '/api/collection/', status: 500 };
  const first = await runReconcileAll(ctx);
  assert.equal(first.reachable, true);
  assert.ok(first.pending, '失败后保留 pending');
  const pending = pendingMeta(ctx);
  assert.ok(pending.includes(String(hidden.id)), 'pending 记录失败的隐藏集合 id');
  assert.equal(
    Number(
      (
        ctx.db.prepare('SELECT COUNT(*) AS n FROM aggregates WHERE id = ?').get(hidden.id) as {
          n: number;
        }
      ).n,
    ),
    0,
    '本地幽灵隐藏聚合已删除',
  );
  stub.state.failure = null;
  stub.requests.splice(0);
  const retry = await runReconcileAll(ctx);
  assert.equal(retry.pending, false, '重试后 pending 清空');
  assert.equal(pendingMeta(ctx), '');
  assert.equal(
    stub.requests.some(
      (item) =>
        item.method === 'DELETE' && item.path === `/api/collection/__subdeck_agg_${hidden.id}`,
    ),
    true,
    '重试时清理引擎集合',
  );
});
