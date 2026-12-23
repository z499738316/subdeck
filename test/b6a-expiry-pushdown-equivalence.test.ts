/*
 * AC-05 A4 到期扫描下推等价性（批 2）：
 * - 整个文件固定在非 UTC 进程时区（America/New_York）运行：必须在任何 import 之前
 *   设置 TZ 再动态 import 被测模块（避免时区相关 helper 被缓存），a–l 矩阵在此
 *   时区下整体复跑（ISO-Z 文本两种时区结论一致；无时区文本按进程时区解析的差异
 *   行单独断言）；UTC 口径由既有 test/b6a-aggregate-expiry-notify.test.ts 回归覆盖。
 * - 矩阵逐行断言改造前后处理结果一致；派发用记录型替身，不真实外发。
 * - 明示不等价项（裁决四）：checked 计数语义（候选行数）、候选超上限时轮内派发顺序、
 *   prune 覆盖面放宽（启用 + expires_at 非空全集，含 JS 不可解析行）。
 *   最后一项由「prune 覆盖面放宽」用例锁定新口径，改造前该用例预期失败。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { NotifyPayload } from '../src/modules/b6a/monitor-notify.js';

process.env.TZ = 'America/New_York';
process.env.VM_ENABLED = '0';

const { initDb } = await import('../src/platform/db.js');
const { generateSecretKey } = await import('../src/platform/crypto.js');
const { runAggregateExpiringNotices } = await import('../src/modules/b6a/expiry-notices.js');
const { runAggregateExpiryCycle } = await import('../src/modules/b6a/tasks.js');
const { EXPIRY_NOTICE_RETRY_MS } = await import('../src/modules/b6a/expiry-notices.js');
const { seedAggregate } = await import('./helpers/b3b-seed.ts');

type World = ReturnType<typeof createWorld>;
type CycleOptions = NonNullable<Parameters<typeof runAggregateExpiryCycle>[0]>;
type Dispatch = NonNullable<CycleOptions['dispatch']>;
type CycleContext = CycleOptions & {
  audits: Array<{ action: string; detail?: Record<string, unknown> }>;
  closed: Array<{ type: string; id: number; reason: string }>;
  log: { warn: () => void };
};
type ExpiryPayload = {
  eventType: string;
  objectName: string;
  title: string;
  message: string;
};
type SeedOverrides = {
  name?: string;
  slug?: string;
  enabled?: number;
  expiresAt?: string | null;
  kind?: string;
};

const DAY = 24 * 60 * 60 * 1000;
const BASE = Date.UTC(2026, 11, 7);
let sequence = 0;

function uniqueName(label: string) {
  sequence += 1;
  return `PUSHDOWN-${process.pid}-${sequence}-${label}`;
}

function createWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-expiry-pushdown-'));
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
    slug: overrides.slug || `pushdown-agg-${process.pid}-${++sequence}`,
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
      overrides.slug || `pushdown-mcp-${process.pid}-${++sequence}`,
      overrides.enabled ?? 1,
      overrides.expiresAt ?? null,
      iso(BASE),
      iso(BASE),
    );
  return Number(info.lastInsertRowid);
}

function aggRow(world: World, id: number) {
  return world.db.prepare('SELECT * FROM aggregates WHERE id = ?').get(Number(id)) as {
    name: string;
    enabled: number;
    expires_at: string | null;
  };
}

function makeCtx(world: World, dispatch: Dispatch, reminderDays = 7) {
  const audits: Array<{ action: string; detail?: Record<string, unknown> }> = [];
  const closed: Array<{ type: string; id: number; reason: string }> = [];
  return {
    db: world.db,
    dispatch,
    clock: () => BASE,
    log: { warn() {} },
    services: {
      settingsService: { readAggregateExpiryReminderDays: (): unknown => reminderDays },
      auditWriter: {
        write: (entry: { action: string; detail?: Record<string, unknown> }): unknown =>
          audits.push(entry),
      },
      b5b: {
        gateway: {
          state: {
            closeForEndpoint: (type: string, id: number, reason: string): unknown =>
              closed.push({ type, id: Number(id), reason }),
          },
        },
      },
    },
    audits,
    closed,
  } as CycleContext;
}

function recorder({ delivered = true }: { delivered?: boolean } = {}) {
  const calls: ExpiryPayload[] = [];
  const state = { delivered };
  const dispatch = (payload: NotifyPayload) => {
    calls.push(payload as ExpiryPayload);
    Promise.resolve().then(() => payload.onSettled?.({ delivered: state.delivered }));
    return { matched: 1, queued: 1 };
  };
  return { dispatch, calls, state };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

function eventsOf(calls: ExpiryPayload[], eventType: string, name?: string) {
  return calls.filter(
    (call) => call.eventType === eventType && (name === undefined || call.objectName === name),
  );
}

function auditRows(ctx: CycleContext, action: string) {
  return ctx.audits.filter((entry) => entry.action === action);
}

function auditCountFor(ctx: CycleContext, action: string, id: number): number {
  return auditRows(ctx, action).filter(
    (entry) => Number((entry as { targetId?: number }).targetId) === Number(id),
  ).length;
}

function expiredStateCount(world: World, id: number): number {
  return Number(
    world.db
      .prepare(
        "SELECT COUNT(*) AS c FROM aggregate_expiry_notice_state WHERE aggregate_id = ? AND kind = 'expired'",
      )
      .get(Number(id))?.c,
  );
}

function enabledOf(world: World, id: number): number {
  return Number(aggRow(world, id).enabled);
}

function nameOf(world: World, id: number): string {
  return aggRow(world, id).name;
}

test('矩阵 a/c/d/e：到期面停用/审计/到期通知与毫秒边界（非 UTC 时区）', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  // a 已过 1 天启用；c 恰等于当前时刻；d 当前时刻后 1 毫秒；e 已过 1 天但已停用。
  const a = seedAgg(world, { expiresAt: iso(BASE - DAY) });
  const c = seedAgg(world, { expiresAt: iso(BASE) });
  const d = seedAgg(world, { expiresAt: iso(BASE + 1) });
  const e = seedAgg(world, { enabled: 0, expiresAt: iso(BASE - DAY) });

  const rec = recorder();
  const ctx = makeCtx(world, rec.dispatch);
  runAggregateExpiryCycle(ctx, BASE);
  await flush();

  // a：自动停用 + 恰 1 条到期审计 + 登记 1 条到期通知待发 + 派发 1 条。
  assert.equal(enabledOf(world, a), 0, 'a 自动停用');
  assert.equal(auditCountFor(ctx, 'aggregate.expire', a), 1, 'a 恰 1 条到期审计');
  assert.equal(expiredStateCount(world, a), 1, 'a 登记 1 条到期通知待发');
  assert.equal(eventsOf(rec.calls, 'aggregate_expired', nameOf(world, a)).length, 1);

  // c：恰等于当前时刻 → 边界命中自动停用（at <= now）。
  assert.equal(enabledOf(world, c), 0, 'c 边界命中停用');
  assert.equal(eventsOf(rec.calls, 'aggregate_expired', nameOf(world, c)).length, 1);

  // d：当前时刻后 1 毫秒 → 到期面不处理（at > now），临期面发提醒且剩余 1 天。
  assert.equal(enabledOf(world, d), 1, 'd 不停用');
  assert.equal(eventsOf(rec.calls, 'aggregate_expired', nameOf(world, d)).length, 0);
  const dExpiring = eventsOf(rec.calls, 'aggregate_expiring', nameOf(world, d));
  assert.equal(dExpiring.length, 1, 'd 临期提醒');
  assert.match(dExpiring[0].message, /剩余天数：1 天/, 'd 剩余天数显示 1 天');

  // e：已停用行不处理、不审计、无任何通知。
  assert.equal(enabledOf(world, e), 0);
  assert.equal(auditCountFor(ctx, 'aggregate.expire', e), 0, 'e 不审计');
  assert.equal(eventsOf(rec.calls, 'aggregate_expiring', nameOf(world, e)).length, 0);
  assert.equal(eventsOf(rec.calls, 'aggregate_expired', nameOf(world, e)).length, 0);

  // 复跑：已发送过的行不重发，停用动作不重复（a/c 各恰一次）。
  const before = rec.calls.length;
  runAggregateExpiryCycle(ctx, BASE);
  await flush();
  assert.equal(rec.calls.length, before, '复跑不重发');
  assert.equal(auditRows(ctx, 'aggregate.expire').length, 2, '停用动作各恰一次（a/c）');
});

test('矩阵 b + j：未到期的临期行提醒一次、复跑不重发；到期面不触碰', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  // b 还有 1 天；j 当前时刻后 1 毫秒（剩余 1 天）。
  const b = seedAgg(world, { expiresAt: iso(BASE + DAY) });
  const j = seedAgg(world, { expiresAt: iso(BASE + 1) });

  const rec = recorder();
  const ctx = makeCtx(world, rec.dispatch);
  runAggregateExpiryCycle(ctx, BASE);
  await flush();

  for (const row of [b, j]) {
    assert.equal(enabledOf(world, row), 1, `${nameOf(world, row)} 不停用`);
    assert.equal(auditCountFor(ctx, 'aggregate.expire', row), 0, '无到期审计');
    assert.equal(eventsOf(rec.calls, 'aggregate_expired', nameOf(world, row)).length, 0);
    assert.equal(
      eventsOf(rec.calls, 'aggregate_expiring', nameOf(world, row)).length,
      1,
      '临期提醒一次',
    );
  }
  assert.match(
    eventsOf(rec.calls, 'aggregate_expiring', nameOf(world, j))[0].message,
    /剩余天数：1 天/,
    'j 剩余天数显示 1 天',
  );

  runAggregateExpiryCycle(ctx, BASE);
  await flush();
  for (const row of [b, j]) {
    assert.equal(
      eventsOf(rec.calls, 'aggregate_expiring', nameOf(world, row)).length,
      1,
      '下一轮不重发',
    );
  }
});

test('矩阵 f + MCP 同结论：订阅聚合不停用仅通知；MCP 到期关流/审计/临期/不可解析', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const f = seedAgg(world, { kind: 'substore', expiresAt: iso(BASE - DAY) });
  const mcpExpired = seedMcpAgg(world, { expiresAt: iso(BASE - DAY) });
  // mcpWindow：MCP 临期行（剩余 3 天），下方按「对象类型：MCP 聚合」聚合断言。
  seedMcpAgg(world, { expiresAt: iso(BASE + 3 * DAY) });
  const mcpUnparsed = seedMcpAgg(world, { expiresAt: 'not-a-date' });

  const rec = recorder();
  const ctx = makeCtx(world, rec.dispatch);
  runAggregateExpiryCycle(ctx, BASE);
  await flush();

  // f：订阅聚合到期不自动停用，仅登记通知与审计各一次。
  assert.equal(Number(aggRow(world, f).enabled), 1, 'f 订阅聚合不停用');
  assert.equal(eventsOf(rec.calls, 'aggregate_expired', aggRow(world, f).name).length, 1);
  assert.match(
    eventsOf(rec.calls, 'aggregate_expired', aggRow(world, f).name)[0].message,
    /当前订阅已到期停止/,
  );
  assert.equal(auditRows(ctx, 'aggregate.expire').length, 1, 'f 仅登记通知与审计');

  // MCP 聚合：到期停用 + 关流 + 到期审计；临期提醒；不可解析文本静默忽略。
  assert.equal(
    world.db.prepare('SELECT enabled FROM mcp_aggregations WHERE id = ?').get(mcpExpired)?.enabled,
    0,
    'MCP 到期自动停用',
  );
  assert.deepEqual(ctx.closed, [
    { type: 'aggregation', id: mcpExpired, reason: 'endpoint_disabled' },
  ]);
  assert.equal(auditRows(ctx, 'mcp.aggregation_expire').length, 1);
  assert.equal(
    eventsOf(rec.calls, 'aggregate_expired').filter((call) =>
      call.message.includes('对象类型：MCP 聚合'),
    ).length,
    1,
    'MCP 到期通知一条',
  );
  assert.equal(
    eventsOf(rec.calls, 'aggregate_expiring').filter((call) =>
      call.message.includes('对象类型：MCP 聚合'),
    ).length,
    1,
    'MCP 临期提醒一条',
  );
  assert.equal(
    world.db.prepare('SELECT enabled FROM mcp_aggregations WHERE id = ?').get(mcpUnparsed)?.enabled,
    1,
    'l：MCP 不可解析文本不处理',
  );
});

test('矩阵 g/h/i：临期窗口边界（首轮一次、复跑不重发、7 天整发、多 1ms 不发）', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const g = seedAgg(world, { expiresAt: iso(BASE + 3 * DAY) });
  const h = seedAgg(world, { expiresAt: iso(BASE + 7 * DAY) });
  const i = seedAgg(world, { expiresAt: iso(BASE + 7 * DAY + 1) });

  const rec = recorder();
  const ctx = makeCtx(world, rec.dispatch);
  runAggregateExpiryCycle(ctx, BASE);
  await flush();

  const gCalls = eventsOf(rec.calls, 'aggregate_expiring', aggRow(world, g).name);
  assert.equal(gCalls.length, 1, 'g 首轮发 1 次临期提醒');
  assert.match(gCalls[0].message, /剩余天数：3 天/);
  assert.equal(
    eventsOf(rec.calls, 'aggregate_expiring', aggRow(world, h).name).length,
    1,
    'h 7 天整发',
  );
  assert.equal(
    eventsOf(rec.calls, 'aggregate_expiring', aggRow(world, i).name).length,
    0,
    'i 多 1ms 不发',
  );

  runAggregateExpiryCycle(ctx, BASE);
  await flush();
  assert.equal(
    eventsOf(rec.calls, 'aggregate_expiring', aggRow(world, g).name).length,
    1,
    'g 下一轮不重发',
  );
  assert.equal(
    eventsOf(rec.calls, 'aggregate_expiring', aggRow(world, h).name).length,
    1,
    'h 不重发',
  );
  assert.equal(
    eventsOf(rec.calls, 'aggregate_expiring', aggRow(world, i).name).length,
    0,
    'i 仍不发',
  );
  // h 行不因进入窗口而被停用或审计。
  assert.equal(Number(aggRow(world, h).enabled), 1);
  assert.equal(auditRows(ctx, 'aggregate.expire').length, 0);
});

test('矩阵 k：续期 300 天后旧到期时间去重状态被清理（远离临期也必须清理）', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const k = seedAgg(world, { expiresAt: iso(BASE - DAY) });
  const kMcp = seedMcpAgg(world, { expiresAt: iso(BASE - DAY) });

  const rec = recorder();
  const ctx = makeCtx(world, rec.dispatch);
  runAggregateExpiryCycle(ctx, BASE);
  await flush();
  assert.equal(Number(aggRow(world, k).enabled), 0);
  assert.equal(
    world.db
      .prepare(
        "SELECT COUNT(*) AS c FROM aggregate_expiry_notice_state WHERE aggregate_id = ? AND kind = 'expired'",
      )
      .get(Number(k))?.c,
    1,
    '旧到期时间状态行存在',
  );
  assert.equal(
    world.db
      .prepare(
        "SELECT COUNT(*) AS c FROM mcp_aggregate_expiry_notice_state WHERE aggregation_id = ? AND kind = 'expired'",
      )
      .get(kMcp)?.c,
    1,
  );

  // 续期到 300 天并重新启用：远离临期，旧去重状态仍必须清理（集合级 prune）。
  world.db
    .prepare('UPDATE aggregates SET expires_at = ?, enabled = 1 WHERE id = ?')
    .run(iso(BASE + 300 * DAY), Number(k));
  world.db
    .prepare('UPDATE mcp_aggregations SET expires_at = ?, enabled = 1 WHERE id = ?')
    .run(iso(BASE + 300 * DAY), kMcp);
  runAggregateExpiryCycle(ctx, BASE);
  await flush();
  assert.equal(
    world.db
      .prepare('SELECT COUNT(*) AS c FROM aggregate_expiry_notice_state WHERE aggregate_id = ?')
      .get(Number(k))?.c,
    0,
    'k：普通聚合旧状态行被清理',
  );
  assert.equal(
    world.db
      .prepare(
        'SELECT COUNT(*) AS c FROM mcp_aggregate_expiry_notice_state WHERE aggregation_id = ?',
      )
      .get(kMcp)?.c,
    0,
    'k：MCP 旧状态行被清理',
  );
  assert.equal(
    eventsOf(rec.calls, 'aggregate_expired', aggRow(world, k).name).length,
    1,
    '旧行不重复通知',
  );
});

test('矩阵 l + T10/T11：空值/不可解析/注入文本静默忽略；RFC2822（JS 可解析、SQLite 不可解析）按 JS 结论', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const lEmpty = seedAgg(world, { expiresAt: '' });
  const lNull = seedAgg(world, { expiresAt: null });
  const lGarbage = seedAgg(world, { expiresAt: '不是日期' });
  const lInject = seedAgg(world, { expiresAt: "'; DROP TABLE aggregates; --" });
  // RFC 2822：JS Date.parse 可解析、SQLite julianday 返回 NULL（T10 必测数据）。
  const rfcExpired = seedAgg(world, { expiresAt: new Date(BASE - DAY).toUTCString() });
  const rfcWindow = seedAgg(world, { expiresAt: new Date(BASE + 3 * DAY).toUTCString() });

  const rec = recorder();
  const ctx = makeCtx(world, rec.dispatch);
  runAggregateExpiryCycle(ctx, BASE);
  await flush();

  // l：空串/空值/不可解析文本不处理、不提醒、不报错。
  for (const row of [lEmpty, lNull, lGarbage, lInject]) {
    assert.equal(Number(aggRow(world, row).enabled), 1, `l(${row}) 不停用`);
    assert.equal(eventsOf(rec.calls, 'aggregate_expiring', aggRow(world, row).name).length, 0);
    assert.equal(eventsOf(rec.calls, 'aggregate_expired', aggRow(world, row).name).length, 0);
  }
  for (const row of [lEmpty, lNull, lGarbage, lInject]) {
    assert.equal(
      auditRows(ctx, 'aggregate.expire').filter(
        (entry) => Number((entry as { targetId?: number }).targetId) === Number(row),
      ).length,
      0,
      `l(${row}) 无到期审计`,
    );
  }

  // T11：注入文本只作为数据比较/进候选后忽略，不得被执行。
  const total = world.db.prepare('SELECT COUNT(*) AS c FROM aggregates').get()?.c;
  assert.ok(Number(total) >= 5, 'aggregates 表未被破坏');

  // RFC 2822 已过期 → 停用 + 审计 + 到期通知（按 JS 结论）。
  assert.equal(Number(aggRow(world, rfcExpired).enabled), 0, 'RFC2822 已过期行停用');
  assert.equal(
    auditRows(ctx, 'aggregate.expire').filter(
      (entry) => Number((entry as { targetId?: number }).targetId) === Number(rfcExpired),
    ).length,
    1,
  );
  assert.equal(eventsOf(rec.calls, 'aggregate_expired', aggRow(world, rfcExpired).name).length, 1);
  // RFC 2822 还有 3 天 → 临期提醒一次（按 JS 结论）。
  assert.equal(eventsOf(rec.calls, 'aggregate_expiring', aggRow(world, rfcWindow).name).length, 1);
  assert.match(
    eventsOf(rec.calls, 'aggregate_expiring', aggRow(world, rfcWindow).name)[0].message,
    /剩余天数：3 天/,
  );
});

test('T10 非 UTC 差异行：无时区空格分隔文本按进程时区（America/New_York）的 JS 结论处理', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  // SQLite 按 UTC 解析为 BASE-1h（已到期）；JS 在 New_York 按 EST 解析为 BASE+4h（未到期）。
  // 候选谓词对该形态一律放行进候选，最终由 JS 终审：不得被 SQL 的 UTC 口径误停用。
  const spaceFuture = seedAgg(world, { expiresAt: '2026-12-06 23:00:00' });
  // 带时区偏移的 ISO 文本：JS 按偏移解析为 BASE+1h；SQLite 也能解析但形态不符 GLOB → 进候选。
  const offsetFuture = seedAgg(world, { expiresAt: '2026-12-06T20:00:00-05:00' });

  const rec = recorder();
  const ctx = makeCtx(world, rec.dispatch);
  runAggregateExpiryCycle(ctx, BASE);
  await flush();

  assert.equal(Number(aggRow(world, spaceFuture).enabled), 1, '空格分隔文本不被 SQL 误停用');
  assert.equal(eventsOf(rec.calls, 'aggregate_expired', aggRow(world, spaceFuture).name).length, 0);
  assert.equal(
    eventsOf(rec.calls, 'aggregate_expiring', aggRow(world, spaceFuture).name).length,
    1,
    '按 JS 口径发临期提醒（剩余 1 天）',
  );
  assert.equal(Number(aggRow(world, offsetFuture).enabled), 1, '带偏移文本不被误停用');
  assert.equal(
    eventsOf(rec.calls, 'aggregate_expiring', aggRow(world, offsetFuture).name).length,
    1,
  );
});

test('退避与重试：已发送不重发；投递失败 30 分钟退避内不重试、超过后重试', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  seedAgg(world, { expiresAt: iso(BASE + 3 * DAY) });
  const rec = recorder({ delivered: false });
  const ctx = makeCtx(world, rec.dispatch);
  runAggregateExpiryCycle(ctx, BASE);
  await flush();
  assert.equal(rec.calls.length, 1, '首轮尝试一次');

  // 退避内（30 分钟）复扫不重试。
  runAggregateExpiryCycle(ctx, BASE + 60_000);
  await flush();
  runAggregateExpiryCycle(ctx, BASE + 20 * 60_000);
  await flush();
  assert.equal(rec.calls.length, 1, '退避内不重试');

  // 超过退避窗口后重试。
  runAggregateExpiryCycle(ctx, BASE + EXPIRY_NOTICE_RETRY_MS + 60_000);
  await flush();
  assert.equal(rec.calls.length, 2, '超过退避后重试一次');
  assert.equal(
    world.db
      .prepare(
        "SELECT COUNT(*) AS c FROM aggregate_expiry_notice_state WHERE kind = 'expiring' AND sent_at <> ''",
      )
      .get()?.c,
    0,
    '投递失败不写 sent_at',
  );
});

test('prune 覆盖面放宽（明示不等价项）：启用 + expires_at 非空全集清理旧键，含 JS 不可解析行', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  // 不可解析 expires_at 的启用行：旧行为（候选内且 JS 可解析才 prune）不会清理其旧键，
  // 新集合级 prune 覆盖全集（改造前本用例预期失败，属裁决四明示放宽项）。
  const row = seedAgg(world, { expiresAt: '不是日期' });
  world.db
    .prepare(
      `INSERT INTO aggregate_expiry_notice_state
         (aggregate_id, expires_at, kind, last_attempt_at, sent_at)
       VALUES (?, ?, 'expiring', ?, '')`,
    )
    .run(Number(row), iso(BASE + 2 * DAY), iso(BASE));
  const staleBefore = world.db
    .prepare('SELECT COUNT(*) AS c FROM aggregate_expiry_notice_state WHERE aggregate_id = ?')
    .get(Number(row))?.c;
  assert.equal(Number(staleBefore), 1);

  runAggregateExpiringNotices({
    db: world.db,
    dispatch: recorder().dispatch,
    nowMs: BASE,
    reminderDays: 7,
    log: { warn() {} },
  });
  assert.equal(
    world.db
      .prepare('SELECT COUNT(*) AS c FROM aggregate_expiry_notice_state WHERE aggregate_id = ?')
      .get(Number(row))?.c,
    0,
    '不可解析行的旧去重状态被集合级清理',
  );
});
