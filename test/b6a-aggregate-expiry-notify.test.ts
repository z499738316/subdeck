/*
 * 4.5.0 聚合/MCP 聚合到期提醒（AC-05、AC-07、AC-08）。
 * 直接驱动到期扫描（runAggregateExpiryCycle）与记录型 dispatch；不真实外发。
 * 非订阅聚合断言停用行为与审计不变；订阅聚合到期不停用并返回占位订阅；正文不含 slug。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { NotifyPayload } from '../src/modules/b6a/monitor-notify.js';

process.env.VM_ENABLED = '0';

const { initDb } = await import('../src/platform/db.js');
const { generateSecretKey } = await import('../src/platform/crypto.js');
const { createB3bCrypto } = await import('../src/modules/b3b/crypto.js');
const { createNotificationDispatcher } = await import('../src/modules/b6a/notifications.js');
const { runAggregateExpiringNotices } = await import('../src/modules/b6a/expiry-notices.js');
const { runAggregateExpiryCycle } = await import('../src/modules/b6a/tasks.js');
const { seedAggregate } = await import('./helpers/b3b-seed.ts');

type World = ReturnType<typeof createWorld>;
type CycleOptions = NonNullable<Parameters<typeof runAggregateExpiryCycle>[0]>;
type Dispatch = NonNullable<CycleOptions['dispatch']>;
type CycleContext = CycleOptions & {
  audits: Array<{ action: string }>;
  closeAll: string[];
  closed: Array<{ type: string; id: number; reason: string }>;
  log: { warn: () => void };
};
type ExpiryPayload = {
  eventType: string;
  objectName: string;
  title: string;
  message: string;
  onSettled?: ((outcome: { delivered?: boolean }) => void) | null;
};
type SeedOverrides = {
  name?: string;
  slug?: string;
  enabled?: number;
  expiresAt?: string | null;
  kind?: string;
};
type CtxExtra = { reminderDays?: number };
type AggregateRow = { name: string; enabled: number };

const DAY = 24 * 60 * 60 * 1000;
const BASE = Date.UTC(2026, 11, 7);
let sequence = 0;

function uniqueName(label: string) {
  sequence += 1;
  return `ALERT-AGG-${process.pid}-${sequence}-${label}`;
}

function createWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aggregate-notice-'));
  fs.chmodSync(dir, 0o700);
  const keyPath = path.join(dir, 'secret.key');
  const key = generateSecretKey(keyPath);
  const { db } = initDb({ dataDir: dir });
  return {
    dir,
    key,
    keyPath,
    db,
    cleanup() {
      try {
        db.close();
      } catch {
        /* ignore */
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function iso(ms: number) {
  return new Date(ms).toISOString();
}

function seedAgg(world: World, overrides: SeedOverrides = {}) {
  return seedAggregate(world.db, {
    name: overrides.name || uniqueName('agg'),
    slug: overrides.slug || `alert-agg-${process.pid}-${++sequence}`,
    kind: overrides.kind ?? 'rules',
    enabled: overrides.enabled ?? 1,
    expires_at: overrides.expiresAt ?? null,
  });
}

function seedMcpAgg(world: World, overrides: SeedOverrides = {}) {
  const info = world.db
    .prepare(
      `INSERT INTO mcp_aggregations (name, slug, enabled, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      overrides.name || uniqueName('mcp-agg'),
      overrides.slug || `alert-mcp-${process.pid}-${++sequence}`,
      overrides.enabled ?? 1,
      overrides.expiresAt ?? null,
      iso(BASE),
      iso(BASE),
    );
  return Number(info.lastInsertRowid);
}

function aggRow(world: World, id: number) {
  return world.db.prepare('SELECT * FROM aggregates WHERE id = ?').get(Number(id)) as AggregateRow;
}

function auditRows(ctx: CycleContext, action: string) {
  return ctx.audits.filter((entry) => entry.action === action);
}

function makeCtx(world: World, dispatch: Dispatch, extra: CtxExtra = {}) {
  const audits: Array<{ action: string }> = [];
  const closeAll: string[] = [];
  const closed: Array<{ type: string; id: number; reason: string }> = [];
  return {
    db: world.db,
    dispatch,
    clock: () => BASE,
    log: { warn() {} },
    services: {
      settingsService: {
        readAggregateExpiryReminderDays: (): unknown => extra.reminderDays ?? 7,
      },
      auditWriter: {
        write: (entry: { action: string }): unknown => audits.push(entry),
      },
      b5b: {
        gateway: {
          state: {
            closeAll: (reason: string): unknown => closeAll.push(reason),
            closeForEndpoint: (type: string, id: number, reason: string): unknown =>
              closed.push({ type, id: Number(id), reason }),
          },
        },
      },
    },
    audits,
    closeAll,
    closed,
  } as CycleContext;
}

function recorder({ delivered = true }: { delivered?: boolean } = {}) {
  const calls: ExpiryPayload[] = [];
  const state = { delivered };
  const dispatch = (payload: NotifyPayload) => {
    // 边界：派发 seam 的负载由生产侧构造；测试记录视图在这里收窄。
    calls.push(payload as ExpiryPayload);
    Promise.resolve().then(() => payload.onSettled?.({ delivered: state.delivered }));
    return { matched: 1, queued: 1 };
  };
  return { dispatch, calls, state };
}

/** 边界：dispatcher seam 接受 SQL 值；该列运行期恒为 TEXT，按字符串解密。 */
function notificationCrypto(world: World) {
  const crypto = createB3bCrypto(world.keyPath);
  return {
    decryptSecret: (payload: unknown) => crypto.decryptSecret(String(payload)),
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

function eventsOf(calls: ExpiryPayload[], eventType: string) {
  return calls.filter((payload) => payload.eventType === eventType);
}

test('AC-05 默认 7 天：B/C/G 临期、A 不发、D 停用并到期通知、E/F 不发', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const a = seedAgg(world, { expiresAt: iso(BASE + 8 * DAY) });
  const b = seedAgg(world, { expiresAt: iso(BASE + 7 * DAY) });
  const c = seedAgg(world, { expiresAt: iso(BASE + 3 * DAY) });
  const d = seedAgg(world, { expiresAt: iso(BASE - DAY) });
  const e = seedAgg(world, { enabled: 0, expiresAt: iso(BASE + 3 * DAY) });
  const f = seedAgg(world, { expiresAt: null });
  const g = seedMcpAgg(world, { expiresAt: iso(BASE + 5 * DAY) });

  const rec = recorder();
  const ctx = makeCtx(world, rec.dispatch);
  runAggregateExpiryCycle(ctx, BASE);
  await flush();
  const expiring = eventsOf(rec.calls, 'aggregate_expiring');
  assert.equal(expiring.length, 3);
  const names = expiring.map((call) => call.objectName);
  assert.ok(names.includes(aggRow(world, b).name));
  assert.ok(names.includes(aggRow(world, c).name));
  assert.ok(!names.includes(aggRow(world, a).name), '8 天不发送');
  assert.ok(!names.includes(aggRow(world, e).name), '手动停用不发');
  assert.ok(
    expiring.some((call) => call.message.includes('对象类型：MCP 聚合')),
    'MCP 聚合类型',
  );
  assert.equal(Number(aggRow(world, d).enabled), 0, 'D 到期自动停用');
  const expired = eventsOf(rec.calls, 'aggregate_expired');
  assert.equal(expired.length, 1);
  assert.equal(expired[0].objectName, aggRow(world, d).name);
  assert.match(expired[0].message, /原公开链接已失效/);
  assert.equal(Number(aggRow(world, f).enabled), 1);
  assert.equal(Number(aggRow(world, e).enabled), 0);
  assert.equal(auditRows(ctx, 'aggregate.expire').length, 1);
  assert.ok(g > 0);
});

test('AC-05 重复扫描不重复；B 6 天不重复；C 续期后重新计档', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  seedAgg(world, { expiresAt: iso(BASE + 7 * DAY) });
  const c = seedAgg(world, { expiresAt: iso(BASE + 3 * DAY) });
  const d = seedAgg(world, { expiresAt: iso(BASE - DAY) });
  const rec = recorder();
  const ctx = makeCtx(world, rec.dispatch);
  runAggregateExpiryCycle(ctx, BASE);
  await flush();
  assert.equal(eventsOf(rec.calls, 'aggregate_expiring').length, 2);
  assert.equal(eventsOf(rec.calls, 'aggregate_expired').length, 1);

  runAggregateExpiryCycle(ctx, BASE);
  runAggregateExpiryCycle(ctx, BASE);
  await flush();
  assert.equal(eventsOf(rec.calls, 'aggregate_expiring').length, 2, '重复扫描不重复');
  assert.equal(eventsOf(rec.calls, 'aggregate_expired').length, 1, '只停用/通知一次');
  assert.equal(auditRows(ctx, 'aggregate.expire').length, 1);

  // B 随时间从 7 天走到 6 天（到期时间不变）：不重复。
  const next = BASE + DAY;
  runAggregateExpiryCycle(ctx, next);
  await flush();
  assert.equal(eventsOf(rec.calls, 'aggregate_expiring').length, 2);

  // C 续期到 30 天：不发；再推进到新的 7 天档：按新到期时间再发一次。
  world.db
    .prepare('UPDATE aggregates SET expires_at = ? WHERE id = ?')
    .run(iso(next + 30 * DAY), c);
  runAggregateExpiryCycle(ctx, next);
  await flush();
  assert.equal(eventsOf(rec.calls, 'aggregate_expiring').length, 2);
  world.db
    .prepare('UPDATE aggregates SET expires_at = ? WHERE id = ?')
    .run(iso(next + 7 * DAY - 60_000), c);
  runAggregateExpiryCycle(ctx, next);
  await flush();
  assert.equal(eventsOf(rec.calls, 'aggregate_expiring').length, 3, '续期后重新计档');
  assert.equal(Number(aggRow(world, d).enabled), 0);
});

test('AC-05 提前天数改为 14：A（8 天）与新 H（10 天）各一次，已发过的不重复', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const a = seedAgg(world, { expiresAt: iso(BASE + 8 * DAY) });
  const b = seedAgg(world, { expiresAt: iso(BASE + 7 * DAY) });
  const rec = recorder();
  const ctx = makeCtx(world, rec.dispatch, { reminderDays: 7 });
  runAggregateExpiryCycle(ctx, BASE);
  await flush();
  assert.equal(eventsOf(rec.calls, 'aggregate_expiring').length, 1);
  assert.ok(
    !eventsOf(rec.calls, 'aggregate_expiring').some(
      (call) => call.objectName === aggRow(world, a).name,
    ),
  );

  const h = seedAgg(world, { expiresAt: iso(BASE + 10 * DAY) });
  const wide = makeCtx(world, rec.dispatch, { reminderDays: 14 });
  runAggregateExpiryCycle(wide, BASE);
  await flush();
  const expiring = eventsOf(rec.calls, 'aggregate_expiring');
  assert.equal(expiring.length, 3, 'A 与 H 进入窗口；B 不重复');
  assert.ok(expiring.some((call) => call.objectName === aggRow(world, a).name));
  assert.ok(expiring.some((call) => call.objectName === aggRow(world, h).name));
  assert.equal(expiring.filter((call) => call.objectName === aggRow(world, b).name).length, 1);
});

test('AC-05 手动停用期间不发；重新启用且未到期时恢复提醒', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const e = seedAgg(world, { enabled: 0, expiresAt: iso(BASE + 3 * DAY) });
  const rec = recorder();
  const ctx = makeCtx(world, rec.dispatch);
  runAggregateExpiryCycle(ctx, BASE);
  await flush();
  assert.equal(eventsOf(rec.calls, 'aggregate_expiring').length, 0);
  world.db.prepare('UPDATE aggregates SET enabled = 1 WHERE id = ?').run(e);
  runAggregateExpiryCycle(ctx, BASE);
  await flush();
  assert.equal(eventsOf(rec.calls, 'aggregate_expiring').length, 1);
});

test('AC-07 无订阅渠道：不写投递、不报错；停用与审计照旧', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const k = seedAgg(world, { expiresAt: iso(BASE - DAY) });
  const dispatcher = createNotificationDispatcher({
    db: world.db,
    crypto: notificationCrypto(world),
  });
  const ctx = makeCtx(world, dispatcher.dispatch);
  runAggregateExpiryCycle(ctx, BASE);
  await dispatcher.flush(5000);
  assert.equal(Number(aggRow(world, k).enabled), 0);
  assert.equal(auditRows(ctx, 'aggregate.expire').length, 1);
  assert.equal(world.db.prepare('SELECT COUNT(*) AS c FROM notification_deliveries').get()?.c, 0);
});

test('AC-05/07 MCP 聚合到期：按端点关流与审计不变；正文不含 slug 与 token', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const slug = `alert-secret-slug-${process.pid}-${++sequence}`;
  const id = seedMcpAgg(world, { slug, expiresAt: iso(BASE - DAY) });
  const rec = recorder();
  const ctx = makeCtx(world, rec.dispatch);
  runAggregateExpiryCycle(ctx, BASE);
  await flush();
  assert.deepEqual(ctx.closed, [{ type: 'aggregation', id, reason: 'endpoint_disabled' }]);
  assert.deepEqual(ctx.closeAll, [], '扫描路径不得调用 closeAll');
  assert.equal(auditRows(ctx, 'mcp.aggregation_expire').length, 1);
  const expired = eventsOf(rec.calls, 'aggregate_expired');
  assert.equal(expired.length, 1);
  assert.match(expired[0].message, /对象类型：MCP 聚合/);
  for (const forbidden of [slug, 'http', 'hk_', 'token']) {
    assert.equal(expired[0].message.includes(forbidden), false, `正文不得含 ${forbidden}`);
    assert.equal(expired[0].title.includes(forbidden), false, `标题不得含 ${forbidden}`);
  }
  assert.equal(
    world.db.prepare('SELECT enabled FROM mcp_aggregations WHERE id = ?').get(id)?.enabled,
    0,
  );
});

test('AC-05/07 同轮多个 MCP 聚合到期：各自只关闭自身端点，不调用 closeAll', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const a = seedMcpAgg(world, { expiresAt: iso(BASE - DAY) });
  const b = seedMcpAgg(world, { expiresAt: iso(BASE - DAY) });
  const alive = seedMcpAgg(world, { expiresAt: iso(BASE + DAY) });
  const rec = recorder();
  const ctx = makeCtx(world, rec.dispatch);
  runAggregateExpiryCycle(ctx, BASE);
  await flush();
  assert.deepEqual(
    [...ctx.closed].sort((left, right) => left.id - right.id),
    [
      { type: 'aggregation', id: a, reason: 'endpoint_disabled' },
      { type: 'aggregation', id: b, reason: 'endpoint_disabled' },
    ],
  );
  assert.equal(
    ctx.closed.some((item) => item.id === alive),
    false,
    '未到期聚合不被误关',
  );
  assert.deepEqual(ctx.closeAll, []);
  assert.equal(auditRows(ctx, 'mcp.aggregation_expire').length, 2);
  assert.equal(eventsOf(rec.calls, 'aggregate_expired').length, 2);
});

test('AC-05 到期通知每记录每到期时间一次：重新启用再停用不重复', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const row = seedAgg(world, { expiresAt: iso(BASE - DAY) });
  const rec = recorder();
  const ctx = makeCtx(world, rec.dispatch);
  runAggregateExpiryCycle(ctx, BASE);
  await flush();
  assert.equal(eventsOf(rec.calls, 'aggregate_expired').length, 1);
  world.db.prepare('UPDATE aggregates SET enabled = 1 WHERE id = ?').run(row);
  runAggregateExpiryCycle(ctx, BASE + 60_000);
  await flush();
  assert.equal(eventsOf(rec.calls, 'aggregate_expired').length, 1, '同一到期时间只通知一次');
  assert.equal(auditRows(ctx, 'aggregate.expire').length, 2, '停用动作本身各一次');
});

test('AC-07 投递失败：业务只停用一次，不重复通知', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const row = seedAgg(world, { expiresAt: iso(BASE - DAY) });
  const failing = recorder({ delivered: false });
  const ctx = makeCtx(world, failing.dispatch);
  runAggregateExpiryCycle(ctx, BASE);
  await flush();
  for (let index = 0; index < 5; index += 1) runAggregateExpiryCycle(ctx, BASE + index * 1000);
  await flush();
  assert.equal(Number(aggRow(world, row).enabled), 0);
  assert.equal(eventsOf(failing.calls, 'aggregate_expired').length, 1);
  assert.equal(auditRows(ctx, 'aggregate.expire').length, 1);

  // 已停用行不再补发。
  const dispatcher = createNotificationDispatcher({
    db: world.db,
    crypto: notificationCrypto(world),
  });
  const again = makeCtx(world, dispatcher.dispatch);
  runAggregateExpiryCycle(again, BASE + 60_000);
  await dispatcher.flush(5000);
  assert.equal(
    world.db
      .prepare(
        "SELECT COUNT(*) AS c FROM notification_deliveries WHERE event_type = 'aggregate_expired'",
      )
      .get()?.c,
    0,
  );
});

test('F-01 同刻批量到期：单 tick 最多 20 条到期通知，下一轮补足', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  for (let index = 0; index < 18; index += 1) {
    seedAgg(world, { expiresAt: iso(BASE - DAY) });
  }
  for (let index = 0; index < 7; index += 1) {
    seedMcpAgg(world, { expiresAt: iso(BASE - DAY) });
  }
  const rec = recorder();
  const ctx = makeCtx(world, rec.dispatch);
  runAggregateExpiryCycle(ctx, BASE);
  await flush();
  assert.equal(eventsOf(rec.calls, 'aggregate_expired').length, 20, '单 tick 最多 20 条');
  assert.equal(auditRows(ctx, 'aggregate.expire').length, 18, '停用不受通知上限影响');
  assert.equal(auditRows(ctx, 'mcp.aggregation_expire').length, 7);
  assert.equal(
    world.db.prepare('SELECT COUNT(*) AS c FROM aggregates WHERE enabled = 0').get()?.c,
    18,
  );
  assert.equal(
    world.db.prepare('SELECT COUNT(*) AS c FROM mcp_aggregations WHERE enabled = 0').get()?.c,
    7,
  );

  runAggregateExpiryCycle(ctx, BASE + 15_000);
  await flush();
  const expired = eventsOf(rec.calls, 'aggregate_expired');
  assert.equal(expired.length, 25, '下一轮补足剩余 5 条');
  assert.equal(new Set(expired.map((call) => call.objectName)).size, 25, '每条只通知一次');

  runAggregateExpiryCycle(ctx, BASE + 30_000);
  await flush();
  assert.equal(eventsOf(rec.calls, 'aggregate_expired').length, 25, '不重复通知');
});

test('订阅聚合到期：不自动停用，通知与审计各一次，续期后重新计档', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const row = seedAgg(world, { kind: 'substore', expiresAt: iso(BASE - DAY) });
  const rec = recorder();
  const ctx = makeCtx(world, rec.dispatch);
  runAggregateExpiryCycle(ctx, BASE);
  await flush();
  assert.equal(Number(aggRow(world, row).enabled), 1, '订阅聚合到期不自动停用');
  const expired = eventsOf(rec.calls, 'aggregate_expired');
  assert.equal(expired.length, 1);
  assert.match(expired[0].message, /当前订阅已到期停止/);
  assert.match(expired[0].message, /续期后自动恢复访问/);
  assert.equal(auditRows(ctx, 'aggregate.expire').length, 1);

  runAggregateExpiryCycle(ctx, BASE + 15_000);
  await flush();
  assert.equal(eventsOf(rec.calls, 'aggregate_expired').length, 1, '同一到期时间只通知一次');
  assert.equal(auditRows(ctx, 'aggregate.expire').length, 1, '不重复审计');

  world.db
    .prepare('UPDATE aggregates SET expires_at = ? WHERE id = ?')
    .run(iso(BASE + 10 * DAY), row);
  runAggregateExpiryCycle(ctx, BASE + 15_000);
  const state = world.db
    .prepare('SELECT COUNT(*) AS c FROM aggregate_expiry_notice_state WHERE aggregate_id = ?')
    .get(row) as { c: number };
  assert.equal(Number(state.c), 0, '续期清理旧到期去重状态');
  world.db.prepare('UPDATE aggregates SET expires_at = ? WHERE id = ?').run(iso(BASE + 5_000), row);
  runAggregateExpiryCycle(ctx, BASE + 20_000);
  await flush();
  assert.equal(eventsOf(rec.calls, 'aggregate_expired').length, 2, '新到期时间重新通知');
  assert.equal(auditRows(ctx, 'aggregate.expire').length, 2);
});

test('订阅聚合临期通知提示占位节点', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  seedAgg(world, { kind: 'substore', expiresAt: iso(BASE + 3 * DAY) });
  const rec = recorder();
  runAggregateExpiringNotices({
    db: world.db,
    dispatch: rec.dispatch,
    nowMs: BASE,
    reminderDays: 7,
    log: { warn() {} },
  });
  await flush();
  assert.equal(rec.calls.length, 1);
  assert.match(rec.calls[0].message, /到期占位节点/);
});

test('expiring 通知构造：剩余天数与续期提示正确', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  seedAgg(world, { expiresAt: iso(BASE + 3 * DAY) });
  const rec = recorder();
  runAggregateExpiringNotices({
    db: world.db,
    dispatch: rec.dispatch,
    nowMs: BASE,
    reminderDays: 7,
    log: { warn() {} },
  });
  await flush();
  assert.equal(rec.calls.length, 1);
  assert.match(rec.calls[0].message, /剩余天数：3 天/);
  assert.match(rec.calls[0].message, /请在到期前续期/);
  assert.match(rec.calls[0].message, /对象类型：聚合/);
});
